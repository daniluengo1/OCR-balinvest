/*
 * Importación de un Excel de notas de la memoria (p. ej. Notes_memòria.xlsm) sobre las tablas
 * de la Memòria (805-B3). Solo se leen las pestañas «Nota N».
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
import { cellKey, isComputed, makeResolver, rowsOf } from "./resolve";
import type { MemoriaDoc, Row, SavedValues, TableBlock } from "./types";
import type { XRow, XSheets } from "./xlsx-read";

/** Claves donde se guarda la importación (junto a los valores manuales). */
export const EXCEL_INFO = "excel.info"; // «fitxer · data · n valors»
export const EXCEL_VALS = "excel.vals"; // ["n6.brut.n.alt.ini=1234.5", …]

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

export function planExcelImport(doc: MemoriaDoc, saved: SavedValues, sheets: XSheets, opts: { zeros?: boolean } = {}): ExcelPlan {
  // Para comparar con BC se usa el valor sin la importación anterior.
  const prev = new Set(excelEntries(saved).map(([k]) => k));
  const base: SavedValues = Object.fromEntries(Object.entries(saved).filter(([k]) => !prev.has(k)));
  const R = makeResolver(doc, base);
  const byNum = new Map<string, TableBlock>();
  for (const t of R.tables.values()) {
    const m = t.title?.trim().match(/^(\d+(?:\.\d+)+)\.?\s/);
    if (m && !t.id.startsWith("b")) byNum.set(m[1], t);
  }
  const plan: ExcelPlan = { cells: [], zeros: [], totals: [], missingSections: [], missingRows: [] };
  const excelTotals: ExcelCell[] = [];

  for (const [sheet, rows] of Object.entries(sheets)) {
    const note = Number(sheet.match(/^Nota\s+(\d+)$/i)?.[1]);
    if (!note) continue;
    // Secciones: fila de cabecera + filas hasta la siguiente cabecera.
    const sections: { num: string; labelCol: number; rows: XRow[] }[] = [];
    for (const row of rows) {
      let opened = false;
      for (const c of ["A", "B"]) {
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
      const nums = sec.rows.filter((r) => Object.entries(r).some(([k, v]) => k !== "r" && typeof v === "number"));
      if (!nums.length) continue;
      const t = byNum.get(sec.num);
      if (!t) {
        if (sec.num.split(".").length > 2) plan.missingSections.push(`${sheet} · ${sec.num}`);
        continue;
      }
      if (t.addRows) continue; // listas con filas añadidas a mano: no se importan
      const tRows = rowsOf(t, base);
      const used = new Set<string>();
      const lab = colAt(sec.labelCol);
      // Celdas de la sección agrupadas por columna: una columna toda a 0 se considera sin rellenar.
      const byCol = new Map<string, ExcelCell[]>();
      for (const xr of nums) {
        const label = xr[lab];
        const hasLabel = typeof label === "string" && norm(label) !== "";
        let row: Row | undefined;
        if (hasLabel) {
          const n = norm(label);
          row =
            tRows.find((r) => !used.has(r.key) && norm(r.label) === n) ??
            tRows.find((r) => !used.has(r.key) && norm(r.label).length > 3 && n.slice(0, 14) === norm(r.label).slice(0, 14)) ??
            (/^total/.test(n) ? tRows.find((r) => !used.has(r.key) && isTotal(t, r) && /^total/.test(norm(r.label))) : undefined);
        } else {
          // Sin texto (filas de una lista fija): la siguiente fila editable.
          row = tRows.find((r) => !used.has(r.key) && !isTotal(t, r));
        }
        if (!row) {
          if (hasLabel && !/^total/.test(norm(label))) plan.missingRows.push(`${sheet} · ${sec.num} · ${String(label).slice(0, 60)}`);
          continue;
        }
        used.add(row.key);
        const first = !hasLabel && typeof label === "number" ? sec.labelCol : sec.labelCol + 1;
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
    }
  }
  // Totales: se comparan con lo que calculará la app una vez aplicada la importación.
  const after = makeResolver(doc, { ...base, ...Object.fromEntries(plan.cells.map((c) => [c.key, c.excel])) });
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
  out.set(EXCEL_VALS, plan.cells.map((c) => `${c.key}=${c.excel}`));
  out.set(EXCEL_INFO, info);
  return [...out];
}

/** Cambios para deshacer la importación: vuelve al valor de BC las celdas que aún tienen el importe del Excel. */
export function removeChanges(saved: SavedValues): [string, unknown][] {
  const out: [string, unknown][] = excelEntries(saved).flatMap(([k, v]) => (saved[k] === v ? [[k, null] as [string, unknown]] : []));
  out.push([EXCEL_VALS, null], [EXCEL_INFO, null]);
  return out;
}
