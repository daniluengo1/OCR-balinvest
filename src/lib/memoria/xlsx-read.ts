/*
 * Lector mínimo de libros Excel (.xlsx / .xlsm): devuelve, por hoja, las filas con el valor de
 * cada celda (el resultado ya calculado de las fórmulas). Sin dependencias de navegador ni de
 * Node, para usarlo en la pantalla y en los scripts. No ejecuta macros ni fórmulas.
 */
import { strFromU8, unzipSync } from "fflate";

/** Fila de una hoja: número de fila (r) y valores por letra de columna (A, B, C…). */
export type XRow = { r: number; [col: string]: string | number };
export type XSheets = Record<string, XRow[]>;

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
/** Texto de un <si> o <is>: une todos los <t>, también los de texto enriquecido. */
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join("");

const MAX_BYTES = 30 * 1024 * 1024;

/**
 * @param data contenido del fichero
 * @param only filtro opcional de hojas por nombre (para no leer las que no interesan)
 */
export function readXlsx(data: Uint8Array, only?: (sheet: string) => boolean): XSheets {
  let total = 0;
  const files = unzipSync(data, {
    filter: (f) => {
      const want = f.name === "xl/workbook.xml" || f.name === "xl/_rels/workbook.xml.rels" || f.name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(f.name);
      if (want) total += f.originalSize;
      if (total > MAX_BYTES) throw new Error("El fitxer Excel és massa gran");
      return want;
    },
  });
  const wb = files["xl/workbook.xml"];
  if (!wb) throw new Error("No és un fitxer Excel (.xlsx / .xlsm)");

  const rels = new Map<string, string>();
  for (const m of strFromU8(files["xl/_rels/workbook.xml.rels"] ?? new Uint8Array()).matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) rels.set(id, target.replace(/^\/?(xl\/)?/, "xl/"));
  }
  const shared = [...strFromU8(files["xl/sharedStrings.xml"] ?? new Uint8Array()).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));

  const out: XSheets = {};
  for (const m of strFromU8(wb).matchAll(/<sheet\b[^>]*>/g)) {
    const name = decode(attr(m[0], "name") ?? "");
    const rid = attr(m[0], "r:id");
    const path = rid && rels.get(rid);
    if (!name || !path || !files[path] || (only && !only(name))) continue;
    const rows: XRow[] = [];
    for (const rm of strFromU8(files[path]).matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const row: XRow = { r: Number(attr(rm[1], "r")) };
      for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(cm[1], "r");
        const body = cm[2] ?? "";
        if (!ref) continue;
        const col = ref.replace(/\d+$/, "");
        const type = attr(cm[1], "t");
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let value: string | number | undefined;
        if (type === "s") value = v !== undefined ? shared[Number(v)] : undefined;
        else if (type === "inlineStr") value = texts(body);
        else if (type === "str") value = v !== undefined ? decode(v) : undefined;
        else if (type === "b" || type === "e") value = undefined;
        else if (v !== undefined && v !== "") value = Number(v);
        if (value === undefined || value === "" || (typeof value === "number" && !Number.isFinite(value))) continue;
        row[col] = typeof value === "string" ? value.trim() : value;
      }
      if (Object.keys(row).length > 1) rows.push(row);
    }
    out[name] = rows;
  }
  return out;
}
