/*
 * Texto por secciones editable (nota 4: normes de registre i valoració).
 *
 * Cada sección tiene un título y un cuerpo en texto plano con un formato mínimo, el mismo que
 * se edita en pantalla:
 *   - una línea = un párrafo
 *   - «**Text**»   → subtítulo en negrita        - «*Text*» → subtítulo en cursiva
 *   - «- text»     → viñeta                      - «1. text» → lista numerada
 *   - «A | B»      → fila de tabla (la primera fila del grupo es la cabecera)
 *
 * Valores guardados (además de los de siempre):
 *   <id>.<sección>.off   true  → la sección se omite (y las siguientes se renumeran)
 *   <id>.<sección>.title texto → título cambiado
 *   <id>.<sección>.text  texto → cuerpo cambiado
 */
import type { Block, SavedValues, SectionsBlock } from "./types";

type Simple = Extract<Block, { t: "p" | "bullets" | "numbered" | "static" }>;

/** Cuerpo en el formato editable a partir de bloques (para el texto por defecto). */
export function toBody(blocks: Simple[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.t === "p") out.push(b.style === "bold" ? `**${b.text}**` : b.style === "italic" ? `*${b.text}*` : b.text);
    else if (b.t === "bullets") out.push(...b.items.map((x) => `- ${x}`));
    else if (b.t === "numbered") out.push(...b.items.map((x, i) => `${i + 1}. ${x}`));
    else if (b.t === "static") out.push([b.head, ...b.rows].map((r) => r.join(" | ")).join("\n"));
  }
  return out.join("\n");
}

/** Bloques a partir del cuerpo editable. */
export function parseBody(body: string): Simple[] {
  const out: Simple[] = [];
  const last = () => out[out.length - 1];
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let m: RegExpMatchArray | null;
    if (line.includes("|")) {
      const cells = raw.split("|").map((x) => x.trim());
      const prev = last();
      if (prev?.t === "static") prev.rows.push(cells);
      else out.push({ t: "static", head: cells, rows: [] });
    } else if ((m = line.match(/^- +(.*)$/))) {
      const prev = last();
      if (prev?.t === "bullets") prev.items.push(m[1]);
      else out.push({ t: "bullets", items: [m[1]] });
    } else if ((m = line.match(/^\d+[.)] +(.*)$/))) {
      const prev = last();
      if (prev?.t === "numbered") prev.items.push(m[1]);
      else out.push({ t: "numbered", items: [m[1]] });
    } else if ((m = line.match(/^\*\*(.+)\*\*$/))) out.push({ t: "p", text: m[1], style: "bold" });
    else if ((m = line.match(/^\*(.+)\*$/))) out.push({ t: "p", text: m[1], style: "italic" });
    else out.push({ t: "p", text: line });
  }
  return out;
}

export const secKey = (b: SectionsBlock, key: string, what: "off" | "title" | "text") => `${b.id}.${key}.${what}`;

/** Valor guardado con la plantilla elegida (sin valor = la primera). */
export const templateKey = (b: SectionsBlock) => `${b.id}.plantilla`;

/** Plantilla elegida (su clave) y sus secciones por defecto. */
export function activeTemplate(b: SectionsBlock, saved: SavedValues): { key: string | null; items: SectionsBlock["items"] } {
  const chosen = saved[templateKey(b)];
  const tpl = b.templates?.find((x) => x.key === chosen) ?? b.templates?.[0];
  return tpl ? { key: tpl.key, items: tpl.items } : { key: null, items: b.items };
}

/** Valores guardados para cambiar de plantilla: borra lo editado u omitido en cualquiera de ellas. */
export function templateChanges(b: SectionsBlock, saved: SavedValues, key: string): [string, unknown][] {
  const keys = new Set([...b.items, ...(b.templates ?? []).flatMap((x) => x.items)].map((x) => x.key));
  const out: [string, unknown][] = [];
  for (const k of keys) for (const w of ["off", "title", "text"] as const) if (secKey(b, k, w) in saved) out.push([secKey(b, k, w), null]);
  out.push([templateKey(b), key === b.templates?.[0]?.key ? null : key]);
  return out;
}

export type SectionState = { key: string; num: string | null; title: string; body: string; off: boolean; edited: boolean; defTitle: string };

/** Estado de cada sección con su número (las omitidas no cuentan para la numeración). */
export function sectionStates(b: SectionsBlock, saved: SavedValues): SectionState[] {
  let n = 0;
  return activeTemplate(b, saved).items.map((it) => {
    const off = saved[secKey(b, it.key, "off")] === true;
    const st = saved[secKey(b, it.key, "title")];
    const sb = saved[secKey(b, it.key, "text")];
    const title = typeof st === "string" ? st : it.title;
    const body = typeof sb === "string" ? sb : it.body;
    const num = it.title === "" || off ? null : `${b.note}.${++n}`;
    return { key: it.key, num, title, body, off, edited: typeof st === "string" || typeof sb === "string", defTitle: it.title };
  });
}

/** Bloques que se ven (pantalla, PDF y XML): sin las secciones omitidas y con los números corridos. */
export function expandSections(b: SectionsBlock, saved: SavedValues): Block[] {
  return sectionStates(b, saved).flatMap((s): Block[] =>
    s.off ? [] : [...(s.num ? [{ t: "h", text: `${s.num}. ${s.title}` } as Block] : []), ...parseBody(s.body)],
  );
}

/** Bloques de una nota con las secciones ya desplegadas. */
export const expandBlocks = (blocks: Block[], saved: SavedValues): Block[] => blocks.flatMap((b) => (b.t === "sections" ? expandSections(b, saved) : [b]));
