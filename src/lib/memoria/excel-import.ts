/*
 * Importación de un Excel de notas de la memoria (p. ej. Notes_memòria.xlsm) sobre las tablas
 * de la Memòria (805-B3), y de las pestañas PiG y Balanç sobre el 805-B1 y el 805-B2.
 *
 * En cada pestaña, una fila cuyo texto empieza por un número de apartado («6.1.1 Actiu…»)
 * abre una sección, que se empareja con la tabla de la app que tiene ese mismo número.
 * Las filas de la sección se emparejan por su texto (en orden, porque hay textos repetidos)
 * y, si no tienen texto, por posición. Las columnas, por orden a partir de la del texto.
 *
 * El resultado son importes que sustituyen al valor calculado desde BC; el valor de BC se
 * sigue mostrando como información. Los totales no se importan (la app los recalcula), pero
 * se comparan para avisar si no cuadran.
 */
import { countryCode } from "../countries";
import { cellKey, isComputed, makeResolver, noteKey, rowsOf } from "./resolve";
import type { Col, MemoriaDoc, Row, SavedValues, TableBlock } from "./types";
import type { XRow, XSheets } from "./xlsx-read";

/** Claves donde se guarda la importación (junto a los valores manuales). */
export const EXCEL_INFO = "excel.info"; // «fitxer · data · n valors»
export const EXCEL_VALS = "excel.vals"; // ["n6.brut.n.alt.ini=1234.5", …]
/** Nombres de fila y filas añadidas por la importación (para poder quitarlos): ["label:n12.categoria.a700", "row:n12.categoria:xl1"]. */
export const EXCEL_EXTRA = "excel.extra";

export type ExcelCell = { key: string; table: string; title: string; row: string; col: string; excel: number; bc: number };
export type ExcelPlan = {
  /** Importes a guardar (celdas editables emparejadas). */
  cells: ExcelCell[];
  /**
   * Celdas con importe en BC de columnas que en el Excel están todas a 0: se entiende que esa
   * columna no se rellenó y no se importa, salvo que se pida (opts.zeros).
   */
  zeros: ExcelCell[];
  /** Totales del Excel que no coinciden con el total que calculará la app. */
  totals: ExcelCell[];
  /** Apartados del Excel sin tabla equivalente en la app. */
  missingSections: string[];
  /** Filas con importes que no se han podido emparejar. */
  missingRows: string[];
  /** Otros valores a guardar en las tablas lista: nombres de fila y filas añadidas ([clave, valor]). */
  extra: [string, unknown][];
};

const r2 = (x: number) => Math.round(x * 100) / 100;
const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/exercici\s+n-1|ejercicio\s+n-1|exercici\s+\d{4}|ejercicio\s+\d{4}|exercici\s+n\b|ejercicio\s+n\b/g, "exercici")
    .replace(/[^a-z0-9]/g, "");
const SECTION = /^(\d+)((?:\.\d+)+)\.?\s*(.*)$/;
const COLS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const colAt = (i: number) => COLS[i] ?? "";

/** Número de apartado normalizado («6.1.1»), corrigiendo la nota por la de la pestaña. */
function sectionOf(text: unknown, note: number): string | null {
  if (typeof text !== "string") return null;
  const m = text.trim().match(SECTION);
  if (!m) return null;
  return `${note}${m[2]}`;
}

const isTotal = (t: TableBlock, r: Row) => r.key === t.totalRow || Boolean(r.sumOf || r.formula) || r.style === "header";
const hasNumbers = (r: XRow) => Object.entries(r).some(([k, v]) => k !== "r" && typeof v === "number");

/** Parecido entre dos textos normalizados (coeficiente de Dice sobre pares de letras). */
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const pa = pairs(a);
  let common = 0;
  for (const [p, n] of pairs(b)) common += Math.min(n, pa.get(p) ?? 0);
  return (2 * common) / (a.length + b.length - 2);
}
const best = (rows: Row[], n: string): Row | undefined => {
  let top: Row | undefined;
  let score = 0.8;
  for (const r of rows) {
    const s = similarity(norm(r.label), n);
    if (s > score) [top, score] = [r, s];
  }
  return top;
};

/** Cabeceras de los cuadros de vinculadas de la pestaña «Nota 15» → tabla de la app. */
const VINC_HEADS: [RegExp, string, string][] = [
  [/^actiu$/, "n15.vinc.actiu", "Actiu"],
  [/^passiu$/, "n15.vinc.passiu", "Passiu"],
  [/^transaccions amb parts vinculades$/, "n15.vinc.trans", "Transaccions"],
];
/** Columnas de las tablas 8.3 (participadas) por el título de su cabecera en el Excel. */
const GRUP_COLS: [RegExp, string][] = [
  [/^pais/, "pais"],
  [/participacio directa/, "pdir"],
  [/participacio indirecta/, "pind"],
  [/^capital/, "cap"],
  [/^reserves/, "res"],
  [/^resultat/, "rex"],
  [/^dividends/, "div"],
];
/** Celda de plantilla sin rellenar: vacía o solo puntos («..................%»). */
const placeholder = (v: unknown) => typeof v !== "string" || /^[.…\s%]*$/.test(v);
const sheetRows = (sheets: XSheets, name: RegExp) => Object.entries(sheets).find(([k]) => name.test(k.trim()))?.[1];
/** Fila (número) cuyo texto en A o B cumple el patrón; -1 si no hay. */
const headerRow = (rows: XRow[], re: RegExp) => rows.find((r) => re.test(textOf(r.B)) || re.test(textOf(r.A)))?.r ?? -1;
const textOf = (v: unknown) =>
  String(v ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export type ExcelCompany = { name: string; nrt: string; year: number | null };

/** Datos de la empresa de las pestañas PiG / Balanç («Nom o raó social», «NRT», «Exercici econòmic»). */
export function excelCompanyInfo(sheets: XSheets): ExcelCompany | null {
  for (const rows of [sheetRows(sheets, /^pig$/i), sheetRows(sheets, /^balan[cç]$/i)]) {
    if (!rows) continue;
    const val = (re: RegExp) => {
      const r = rows.find((x) => re.test(textOf(x.B)));
      return r ? String(r.C ?? "").trim() : "";
    };
    const name = val(/^nom o rao social/);
    if (!name) continue;
    const years = val(/^exercici economic/).match(/\b(19|20)\d{2}\b/g);
    return { name, nrt: val(/registre tributari|\bnrt\b/), year: years ? Number(years[years.length - 1]) : null };
  }
  return null;
}

/** Identificador de una empresa sin BC a partir de los datos del Excel (para guardar sus valores aparte). */
export const excelSlot = (c: ExcelCompany) =>
  `${c.nrt}-${c.name}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "empresa";

export function planExcelImport(doc: MemoriaDoc, saved: SavedValues, sheets: XSheets, opts: { zeros?: boolean; estats?: boolean; debug?: string[] } = {}): ExcelPlan {
  // Para comparar con BC se usa el valor sin la importación anterior.
  const prev = new Set(excelEntries(saved).map(([k]) => k));
  const base: SavedValues = Object.fromEntries(Object.entries(saved).filter(([k]) => !prev.has(k)));
  const R = makeResolver(doc, base);
  const byNum = new Map<string, TableBlock>();
  for (const t of R.tables.values()) {
    const m = t.title?.trim().match(/^(\d+(?:\.\d+)+)\.?\s/);
    if (m && !t.id.startsWith("b")) byNum.set(m[1], t);
  }
  const plan: ExcelPlan = { cells: [], zeros: [], totals: [], missingSections: [], missingRows: [], extra: [] };
  const excelTotals: ExcelCell[] = [];

  for (const [sheet, rows] of Object.entries(sheets)) {
    const note = Number(sheet.match(/^Nota\s+(\d+)$/i)?.[1]);
    if (!note) continue;
    // Secciones: fila de cabecera + filas hasta la siguiente cabecera.
    const sections: { num: string; labelCol: number; rows: XRow[] }[] = [];
    for (const row of rows) {
      let opened = false;
      for (const c of ["A", "B"]) {
        // Una fila con importes a la derecha es una línea de datos aunque su texto empiece por un
        // número («85.53 Activitats de les escoles…», código CNAE en 12.1.1), no un apartado.
        const from = COLS.indexOf(c) + 1;
        const own = typeof row[c] === "string" && Number(String(row[c]).trim().match(/^\d+/)?.[0]) === note;
        if (!own && Object.entries(row).some(([k, v]) => k !== "r" && COLS.indexOf(k) >= from && typeof v === "number")) continue;
        const num = sectionOf(row[c], note);
        if (num) {
          sections.push({ num, labelCol: COLS.indexOf(c), rows: [] });
          opened = true;
          break;
        }
      }
      if (!opened && sections.length) sections[sections.length - 1].rows.push(row);
    }

    for (const sec of sections) {
      const t = byNum.get(sec.num);
      if (!t) {
        if (sec.num.split(".").length > 2 && sec.rows.some(hasNumbers)) plan.missingSections.push(`${sheet} · ${sec.num}`);
        continue;
      }
      importRows(t, sec.rows, sec.labelCol, sec.labelCol + 1, `${sheet} · ${sec.num}`);
    }

    // Nota 15: cuadros de vinculadas (Actiu / Passiu / Transaccions), sin número de apartado.
    // Texto en A (o B) e importes dos columnas más allá: ejercicio y ejercicio anterior.
    if (note === 15) {
      const groups: { tid: string; name: string; labelCol: number; rows: XRow[] }[] = [];
      for (const row of rows) {
        const head = hasNumbers(row)
          ? undefined
          : ["A", "B"].flatMap((c) => VINC_HEADS.filter(([re]) => re.test(textOf(row[c]))).map(([, tid, name]) => ({ tid, name, labelCol: COLS.indexOf(c), rows: [] as XRow[] })))[0];
        if (head) groups.push(head);
        else if (groups.length) groups[groups.length - 1].rows.push(row);
      }
      for (const g of groups) importRows(R.tables.get(g.tid), g.rows, g.labelCol, g.labelCol + 2, `${sheet} · ${g.name}`);
    }

    if (note === 8) importGrup(rows);
  }

  // Balanç (805-B2) y PiG (805-B1): texto en B, notas en C, ejercicio en D y anterior en E.
  if (opts.estats) {
    const B = COLS.indexOf("B");
    const pig = sheetRows(sheets, /^pig$/i);
    const bal = sheetRows(sheets, /^balan[cç]$/i);
    if (pig) importRows(R.tables.get("b1.pig")!, pig.filter((r) => r.r > headerRow(pig, /compte de perdues i guanys \(abreujat\)|^notes$/)), B, B + 2, "PiG", true);
    if (bal) {
      const split = headerRow(bal, /^patrimoni net i passiu$/);
      const start = headerRow(bal, /^actiu$/);
      importRows(R.tables.get("b2.actiu")!, bal.filter((r) => r.r > start && (split < 0 || r.r < split)), B, B + 2, "Balanç · Actiu", true);
      if (split >= 0) importRows(R.tables.get("b2.passiu")!, bal.filter((r) => r.r > split), B, B + 2, "Balanç · Passiu", true);
    }
  }

  /**
   * 8.3 Empreses del grup, associades i vinculades. La cabecera («8.3.1. Nom o raó social») no está en
   * A/B sino a la derecha de la hoja, y sus columnas no siguen el orden de la app (el Excel no trae
   * «Reserves»): cada columna se localiza por su título. Un bloque por ejercicio.
   */
  function importGrup(rows: XRow[]) {
    const heads = rows.flatMap((row, idx) => {
      const col = COLS.split("").find((c) => /^8\.3\.\d\.? ?nom o rao social/.test(textOf(row[c])));
      return col ? [{ idx, col, row }] : [];
    });
    heads.forEach((h, k) => {
      // Ejercicio del bloque: «Exercici N» / «Exercici N-1» (o el año) en la fila; si no, por orden.
      const mark = Object.entries(h.row).flatMap(([c, v]) => (c === "r" ? [] : [textOf(v).match(/^(?:exercici|ejercicio) (n-1|n|\d{4})$/)?.[1] ?? ""])).find(Boolean);
      const prev = mark ? mark === "n-1" || Number(mark) === doc.year - 1 : k % 2 === 1;
      const t = R.tables.get(prev ? "n8.grup.n1" : "n8.grup.n");
      if (!t) return;
      const colOf = new Map<string, string>();
      for (const [c, v] of Object.entries(h.row)) {
        const key = c === "r" || c === h.col ? undefined : GRUP_COLS.find(([re]) => re.test(textOf(v)))?.[1];
        if (key && !colOf.has(key)) colOf.set(key, c);
      }
      const used = [h.col, ...colOf.values()];
      const end = heads[k + 1]?.idx ?? rows.length;
      // Filas en el orden de columnas de la app (A nombre, B país, C… importes) para la importación de listas.
      const src = new Map<XRow, XRow>();
      for (const row of rows.slice(h.idx + 1, end)) {
        if (used.some((c) => typeof row[c] === "string" && /^\d+\.\d+/.test(String(row[c]).trim()))) break; // otro apartado
        const name = placeholder(row[h.col]) ? "" : String(row[h.col]).trim();
        const x: XRow = { r: row.r, A: name };
        t.cols.forEach((c, i) => {
          const v = row[colOf.get(c.key) ?? ""];
          if (typeof v === "number" && c.kind !== "country" && c.kind !== "text") x[colAt(i + 1)] = v;
        });
        if (name || Object.keys(x).length > 2) src.set(x, row);
      }
      if (!src.size) return;
      const assigned = importList(t, [...src.keys()], 0, 1);
      // El país es texto: se guarda aparte, como código ISO si se reconoce.
      const pais = colOf.get("pais");
      if (assigned && pais)
        for (const [x, r] of assigned) {
          const v = src.get(x)?.[pais];
          if (!placeholder(v)) plan.extra.push([cellKey(t.id, r.key, "pais"), countryCode(String(v))]);
        }
    });
  }

  /** Empareja las filas del Excel con las de una tabla y reparte sus importes por columnas. */
  function importRows(t: TableBlock | undefined, rawRows: XRow[], labelCol: number, firstCol: number, where: string, requireLabel = false) {
    if (!t) return;
    const lab = colAt(labelCol);
    const lastCol = firstCol + t.cols.length - 1;
    // Un año en la columna del texto (14.4.1 Bases negatives: 2015, 2016…) es el nombre de la fila, no un importe.
    const xRows = rawRows.map((r) => {
      const v = r[lab];
      return typeof v === "number" && Number.isInteger(v) && v >= 1990 && v <= 2100 && typeof r[colAt(firstCol)] === "number" ? { ...r, [lab]: String(v) } : r;
    });
    // Solo cuentan los importes de las columnas de la tabla: fuera hay comprobaciones sueltas
    // (p. ej. una fila vacía con dos ceros en G y H no es una línea más de 14.3.1).
    const inTable = (r: XRow) => Object.entries(r).some(([k, v]) => k !== "r" && typeof v === "number" && COLS.indexOf(k) >= labelCol && COLS.indexOf(k) <= lastCol);
    // En el Balanç y la PiG solo cuentan las filas con texto (fuera hay comprobaciones sueltas).
    const nums = xRows.filter((r) => inTable(r) && (!requireLabel || (typeof r[lab] === "string" && norm(r[lab]) !== "")));
    if (!nums.length) return;
    if (t.addRows) return importList(t, nums, labelCol, firstCol);
    const tRows = rowsOf(t, base);
    const used = new Set<string>();
    // Emparejamiento en tres pasadas, para que una errata no se quede la fila de otro texto:
    // 1) textos idénticos (y filas sin texto, por orden); 2) textos parecidos; 3) por posición,
    // cuando entre dos filas ya emparejadas solo queda una fila libre de la app.
    const match = new Map<XRow, Row>();
    const take = (xr: XRow, r: Row | undefined) => {
      if (!r) return;
      match.set(xr, r);
      used.add(r.key);
    };
    const labelOf = (xr: XRow) => (typeof xr[lab] === "string" && norm(xr[lab]) !== "" ? norm(xr[lab]) : null);
    for (const xr of nums) {
      const n = labelOf(xr);
      take(xr, n ? tRows.find((r) => !used.has(r.key) && norm(r.label) === n) : tRows.find((r) => !used.has(r.key) && !isTotal(t, r)));
    }
    for (const xr of nums) {
      const n = labelOf(xr);
      if (!n || match.has(xr)) continue;
      const free = tRows.filter((r) => !used.has(r.key));
      take(
        xr,
        free.find((r) => norm(r.label).length > 3 && n.slice(0, 14) === norm(r.label).slice(0, 14)) ??
          (/^total/.test(n) ? free.find((r) => isTotal(t, r) && /^total/.test(norm(r.label))) : undefined) ??
          // Erratas del Excel («Servies professionals»): el texto más parecido, si se parece bastante.
          best(free, n),
      );
    }
    nums.forEach((xr, i) => {
      if (!labelOf(xr) || match.has(xr)) return;
      const prev = nums.slice(0, i).reverse().find((x) => match.has(x));
      const next = nums.slice(i + 1).find((x) => match.has(x));
      const from = prev ? tRows.indexOf(match.get(prev)!) : -1;
      const to = next ? tRows.indexOf(match.get(next)!) : tRows.length;
      const gap = tRows.slice(from + 1, to).filter((r) => !used.has(r.key) && !isTotal(t, r));
      if (gap.length === 1) take(xr, gap[0]);
    });

    // Balanç y PiG: entre el texto y los importes está la columna «Notes» (nota de la memoria de cada línea).
    const noteCol = requireLabel && firstCol === labelCol + 2 ? colAt(labelCol + 1) : "";
    const noteCells: [Row, unknown][] = [];
    // Celdas de la sección agrupadas por columna: una columna toda a 0 se considera sin rellenar.
    const byCol = new Map<string, ExcelCell[]>();
    for (const xr of nums) {
      const label = xr[lab];
      const hasLabel = labelOf(xr) !== null;
      const row = match.get(xr);
      opts.debug?.push(`${where} | ${String(label ?? '').slice(0, 45)} -> ${row?.key ?? '—'}`);
      if (!row) {
        if (hasLabel && !/^total/.test(norm(label))) plan.missingRows.push(`${where} · ${String(label).slice(0, 60)}`);
        continue;
      }
      used.add(row.key);
      if (noteCol) noteCells.push([row, xr[noteCol]]);
      const first = !hasLabel && typeof label === "number" ? labelCol : firstCol;
      t.cols.forEach((c, i) => {
        if (c.kind === "text" || c.kind === "country") return;
        const raw = xr[colAt(first + i)];
        if (typeof raw !== "number") return;
        // Porcentajes: el Excel los guarda como fracción (0,1 = 10 %).
        const pct = c.kind === "pct" || /%/.test(row!.label);
        const excel = r2(pct && Math.abs(raw) <= 1 && raw !== 0 ? raw * 100 : raw);
        const bc = R.num(t.id, row!.key, c.key);
        const cell: ExcelCell = { key: cellKey(t.id, row!.key, c.key), table: t.id, title: t.title ?? t.id, row: row!.label, col: c.label, excel, bc };
        if (isComputed(t, row!, c.key) || row!.key === t.totalRow) excelTotals.push(cell);
        else (byCol.get(c.key) ?? byCol.set(c.key, []).get(c.key)!).push(cell);
      });
    }
    for (const cells of byCol.values()) {
      const empty = cells.every((c) => c.excel === 0);
      if (!empty || opts.zeros) plan.cells.push(...cells);
      else plan.zeros.push(...cells.filter((c) => Math.abs(c.bc) >= 0.005));
    }
    // Notas: manda el Excel (también cuando deja una línea sin nota), siempre que la columna traiga alguna.
    const notes = noteCells.map(([row, v]) => [row, typeof v === "number" || typeof v === "string" ? String(v).trim() : ""] as const);
    if (notes.some(([, v]) => v))
      for (const [row, v] of notes) {
        const key = noteKey(t.id, row.key);
        if (v !== (row.note ?? "")) plan.extra.push([key, v]);
        else if (typeof base[key] === "string") plan.extra.push([key, null]); // vuelve a la de la plantilla
      }
  }
  /**
   * Tablas lista (categorías, participadas, diferencias…): las filas y sus nombres cambian según la
   * empresa, así que manda el Excel. Primero se emparejan los nombres iguales; el resto, por orden,
   * sobre las filas que quedan (que toman el nombre del Excel) y, si faltan, se añaden filas. Las
   * filas de la app que el Excel ya no trae quedan a 0.
   */
  function importList(t: TableBlock, nums: XRow[], labelCol: number, firstCol: number) {
    const lab = colAt(labelCol);
    const shown = (r: Row) => {
      const v = base[`${t.id}.${r.key}.__label`];
      return typeof v === "string" ? v : r.label;
    };
    // También las filas quitadas a mano: el Excel manda y vuelve a decidir qué filas se ven.
    const hideKey = `${t.id}.__hide`;
    const existing = rowsOf(t, { ...base, [hideKey]: undefined }).filter((r) => !isTotal(t, r));
    // Las líneas de plantilla vacías (sin texto y a cero) no son filas de la lista.
    const blank = (xr: XRow) => norm(xr[lab]) === "" && Object.entries(xr).every(([k, v]) => k === "r" || k === lab || typeof v !== "number" || v === 0);
    let xls = nums.filter((xr) => !/^total/.test(norm(xr[lab])) && !blank(xr));
    let totals = nums.filter((xr) => /^total/.test(norm(xr[lab])));
    if (!xls.length) {
      // Solo trae la fila «Total» (p. ej. 7.2.1, donde el título hace de fila): si la tabla tiene
      // una sola fila, ese total es su importe; si no, no se toca nada.
      if (totals.length !== 1 || existing.length !== 1) return undefined;
      [xls, totals] = [totals, []];
    }
    const assigned = new Map<XRow, Row>();
    const used = new Set<string>();
    for (const xr of xls) {
      const n = norm(xr[lab]);
      const r = n ? existing.find((e) => !used.has(e.key) && norm(shown(e)) === n) : undefined;
      if (r) {
        assigned.set(xr, r);
        used.add(r.key);
      }
    }
    const free = existing.filter((e) => !used.has(e.key));
    const rowsKey = `${t.id}.__rows`;
    const before = Array.isArray(base[rowsKey]) ? (base[rowsKey] as string[]) : [];
    const added = [...before];
    let n = 0;
    const newKey = () => {
      let k: string;
      do k = `xl${++n}`;
      while (added.includes(k) || t.rows.some((r) => r.key === k));
      return k;
    };
    const labels = new Map<string, string>();
    for (const xr of xls) {
      let r = assigned.get(xr);
      if (!r) {
        r = free.shift();
        if (!r) {
          const key = newKey();
          added.push(key);
          r = { key, label: "", labelInput: true, manual: true };
        }
        assigned.set(xr, r);
      }
      const label = typeof xr[lab] === "string" ? String(xr[lab]).trim() : "";
      if (label && !/^total/.test(norm(label)) && label !== shown(r)) labels.set(r.key, label);
    }
    if (added.length !== before.length) plan.extra.push([rowsKey, added]);
    for (const [rk, label] of labels) plan.extra.push([`${t.id}.${rk}.__label`, label]);
    // Filas de la app que el Excel no trae (p. ej. los grupos de BC en 12.1.1): se quitan de la lista.
    const prevHide = Array.isArray(base[hideKey]) ? (base[hideKey] as string[]) : [];
    const hide = free.map((r) => r.key);
    if (hide.join() !== prevHide.join()) plan.extra.push([hideKey, hide.length ? hide : null]);

    const byCol = new Map<string, ExcelCell[]>();
    const push = (r: Row, c: Col, excel: number) => {
      const cell: ExcelCell = { key: cellKey(t.id, r.key, c.key), table: t.id, title: t.title ?? t.id, row: labels.get(r.key) ?? shown(r), col: c.label, excel, bc: R.num(t.id, r.key, c.key) };
      (byCol.get(c.key) ?? byCol.set(c.key, []).get(c.key)!).push(cell);
    };
    const numCols = t.cols.filter((c) => c.kind !== "text" && c.kind !== "country" && !c.sumOf);
    for (const [xr, r] of assigned) {
      const first = typeof xr[lab] === "number" ? labelCol : firstCol;
      t.cols.forEach((c, i) => {
        if (!numCols.includes(c)) return;
        const raw = xr[colAt(first + i)];
        if (typeof raw !== "number") return;
        const pct = c.kind === "pct" || /%/.test(r.label);
        push(r, c, r2(pct && Math.abs(raw) <= 1 && raw !== 0 ? raw * 100 : raw));
      });
    }
    for (const r of free) for (const c of numCols) push(r, c, 0);
    // Si el Excel cambia las filas (nombres o filas quitadas), sus ceros también cuentan: si no, una
    // fila renombrada se quedaría con el importe de BC del grupo que había antes.
    const reshaped = labels.size > 0 || hide.length > 0;
    for (const cells of byCol.values()) {
      const empty = cells.every((c) => c.excel === 0);
      if (!empty || opts.zeros || reshaped) plan.cells.push(...cells);
      else plan.zeros.push(...cells.filter((c) => Math.abs(c.bc) >= 0.005));
    }
    // Fila «Total» del Excel: solo para comparar con el total que calcule la app.
    const tr = t.totalRow ? t.rows.find((r) => r.key === t.totalRow) : undefined;
    if (tr)
      for (const xr of totals)
        t.cols.forEach((c, i) => {
          const raw = xr[colAt(firstCol + i)];
          if (typeof raw === "number" && numCols.includes(c)) excelTotals.push({ key: cellKey(t.id, tr.key, c.key), table: t.id, title: t.title ?? t.id, row: tr.label, col: c.label, excel: r2(raw), bc: 0 });
        });
    return assigned;
  }

  // Totales: se comparan con lo que calculará la app una vez aplicada la importación.
  const after = makeResolver(doc, { ...base, ...Object.fromEntries(plan.extra), ...Object.fromEntries(plan.cells.map((c) => [c.key, c.excel])) });
  for (const c of excelTotals) {
    const [tid, rk, ck] = [c.table, c.key.slice(c.table.length + 1, c.key.lastIndexOf(".")), c.key.slice(c.key.lastIndexOf(".") + 1)];
    const app = after.num(tid, rk, ck);
    if (Math.abs(app - c.excel) >= 0.015) plan.totals.push({ ...c, bc: app });
  }
  return plan;
}

/** Importación guardada: pares [clave de celda, importe del Excel]. */
export function excelEntries(saved: SavedValues): [string, number][] {
  const v = saved[EXCEL_VALS];
  if (!Array.isArray(v)) return [];
  return v.flatMap((s) => {
    const i = typeof s === "string" ? s.lastIndexOf("=") : -1;
    const n = i > 0 ? Number((s as string).slice(i + 1)) : NaN;
    return Number.isFinite(n) ? [[(s as string).slice(0, i), n] as [string, number]] : [];
  });
}

/** Mapa clave de celda → importe del Excel, para marcar en pantalla las celdas que vienen del Excel. */
export const excelMap = (saved: SavedValues) => new Map(excelEntries(saved));

/**
 * Cambios a guardar para aplicar una importación: los importes del Excel como valores de las
 * celdas, más la lista de lo importado. Quita los importes de una importación anterior que no
 * se hayan vuelto a importar (si nadie los ha cambiado a mano).
 */
export function applyChanges(saved: SavedValues, plan: ExcelPlan, info: string): [string, unknown][] {
  const out = new Map<string, unknown>();
  const now = new Set(plan.cells.map((c) => c.key));
  for (const [k, v] of excelEntries(saved)) if (!now.has(k) && saved[k] === v) out.set(k, null);
  for (const c of plan.cells) out.set(c.key, c.excel);
  // Nombres de fila y filas añadidas en las tablas lista.
  const extra: string[] = Array.isArray(saved[EXCEL_EXTRA]) ? [...(saved[EXCEL_EXTRA] as string[])] : [];
  for (const [k, v] of plan.extra) {
    out.set(k, v);
    if (k.endsWith(".__label")) extra.push(`label:${k.slice(0, -".__label".length)}`);
    else if (k.endsWith(".__hide")) extra.push(`hide:${k.slice(0, -".__hide".length)}`);
    else if (k.endsWith(".__rows") && Array.isArray(v)) {
      const tid = k.slice(0, -".__rows".length);
      const prev = Array.isArray(saved[k]) ? (saved[k] as string[]) : [];
      for (const rk of v as string[]) if (!prev.includes(rk)) extra.push(`row:${tid}:${rk}`);
    } else if (typeof v === "string") extra.push(`text:${k}`);
  }
  if (extra.length) out.set(EXCEL_EXTRA, [...new Set(extra)]);
  out.set(EXCEL_VALS, plan.cells.map((c) => `${c.key}=${c.excel}`));
  out.set(EXCEL_INFO, info);
  return [...out];
}

/** Cambios para deshacer la importación: vuelve al valor de BC las celdas que aún tienen el importe del Excel. */
export function removeChanges(saved: SavedValues): [string, unknown][] {
  const out: [string, unknown][] = excelEntries(saved).flatMap(([k, v]) => (saved[k] === v ? [[k, null] as [string, unknown]] : []));
  // Nombres de fila puestos por el Excel y filas que añadió.
  const rows = new Map<string, string[]>();
  for (const e of Array.isArray(saved[EXCEL_EXTRA]) ? (saved[EXCEL_EXTRA] as string[]) : []) {
    if (e.startsWith("label:")) out.push([`${e.slice(6)}.__label`, null]);
    else if (e.startsWith("hide:")) out.push([`${e.slice(5)}.__hide`, null]);
    else if (e.startsWith("text:")) out.push([e.slice(5), null]);
    else if (e.startsWith("row:")) {
      const [, tid, rk] = e.split(":");
      const k = `${tid}.__rows`;
      const list = rows.get(k) ?? (Array.isArray(saved[k]) ? [...(saved[k] as string[])] : []);
      rows.set(k, list.filter((x) => x !== rk));
    }
  }
  for (const [k, list] of rows) out.push([k, list.length ? list : null]);
  out.push([EXCEL_VALS, null], [EXCEL_INFO, null], [EXCEL_EXTRA, null]);
  return out;
}
