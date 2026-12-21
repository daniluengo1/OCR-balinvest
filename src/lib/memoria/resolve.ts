import type { Block, MemoriaDoc, Row, SavedValues, TableBlock } from "./types";

/*
 * Resuelve el valor efectivo de cada celda de la memoria:
 * total/fórmula → valor editado a mano → tabla derivada → valor calculado desde BC.
 */

const r2 = (x: number) => Math.round(x * 100) / 100;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const cellKey = (tid: string, rk: string, ck: string) => `${tid}.${rk}.${ck}`;
/** Clave donde se guarda la nota de una línea del Balanç o la PiG cuando se cambia (a mano o desde el Excel). */
export const noteKey = (tid: string, rk: string) => `${tid}.${rk}.__note`;
/** Nota efectiva de una línea: la guardada (aunque sea vacía) o, si no, la de la plantilla. */
export const noteOf = (saved: SavedValues, tid: string, row: Row): string => {
  const s = saved[noteKey(tid, row.key)];
  return typeof s === "string" ? s : (row.note ?? "");
};

export function tablesOf(doc: MemoriaDoc): Map<string, TableBlock> {
  const m = new Map<string, TableBlock>();
  for (const n of [...doc.forms, ...doc.notes]) for (const b of n.blocks) if (b.t === "table") m.set(b.id, b);
  return m;
}

/** Filas quitadas a mano de una tabla lista (`<tabla>.__hide`). */
export const hiddenRows = (t: TableBlock, saved: SavedValues): string[] => {
  const h = saved[`${t.id}.__hide`];
  return t.addRows && Array.isArray(h) ? (h as string[]) : [];
};

/** Filas de una tabla incluyendo las añadidas a mano (antes de la fila de total) y sin las quitadas. */
export function rowsOf(t: TableBlock, saved: SavedValues): Row[] {
  const added = saved[`${t.id}.__rows`];
  const hide = hiddenRows(t, saved);
  const visible = (rows: Row[]) => (hide.length ? rows.filter((r) => r.key === t.totalRow || !hide.includes(r.key)) : rows);
  if (!t.addRows || !Array.isArray(added) || !added.length) return visible(t.rows);
  const extra: Row[] = (added as string[]).map((key) => ({ key, label: "", labelInput: true, manual: true }));
  const i = t.totalRow ? t.rows.findIndex((r) => r.key === t.totalRow) : -1;
  return visible(i < 0 ? [...t.rows, ...extra] : [...t.rows.slice(0, i), ...extra, ...t.rows.slice(i)]);
}

/** ¿La celda es calculada (no editable)? */
export function isComputed(t: TableBlock, row: Row, colKey: string): boolean {
  const col = t.cols.find((c) => c.key === colKey);
  return Boolean(row.sumOf || row.formula || row.key === t.totalRow || row.style === "header" || col?.sumOf);
}

export function makeResolver(doc: MemoriaDoc, saved: SavedValues) {
  const tables = tablesOf(doc);
  const memo = new Map<string, number>();

  function num(tid: string, rk: string, ck: string): number {
    const key = cellKey(tid, rk, ck);
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    memo.set(key, 0); // evita ciclos
    const v = compute(tid, rk, ck);
    memo.set(key, v);
    return v;
  }

  function compute(tid: string, rk: string, ck: string): number {
    const t = tables.get(tid);
    if (!t) return 0;
    const rows = rowsOf(t, saved);
    const row = rows.find((r) => r.key === rk);
    const col = t.cols.find((c) => c.key === ck);
    if (!row || !col) return 0;

    if (row.key === t.totalRow) {
      return r2(rows.filter((r) => r.key !== rk && (!r.style || r.style === "indent")).reduce((a, r) => a + num(tid, r.key, ck), 0));
    }
    if (row.sumOf) return r2(row.sumOf.reduce((a, k) => a + num(tid, k, ck), 0));
    if (row.formula) {
      const f = row.formula;
      if (f.op === "sum") return r2(f.terms.reduce((a, k) => (k.startsWith("-") ? a - num(tid, k.slice(1), ck) : a + num(tid, k, ck)), 0));
      // b es una minoración: se resta su importe tanto si se informa en positivo como en negativo (deduccions del Excel: −1.561,45).
      if (f.op === "sub") return r2(num(tid, f.a, ck) - Math.abs(num(tid, f.b, ck)));
      if (f.op === "taxbase") return r2((Math.max(num(tid, f.a, ck), 0) * num(tid, f.rate, ck)) / 100);
    }
    if (col.sumOf) return r2(col.sumOf.reduce((a, k) => a + num(tid, rk, k), 0));

    const s = saved[cellKey(tid, rk, ck)];
    if (isNum(s)) return s;
    if (t.derive) return r2(t.derive.reduce((a, dt) => a + num(dt, rk, ck), 0));
    const v = row.cells?.[ck]?.v;
    return isNum(v) ? v : 0;
  }

  function text(tid: string, rk: string, ck: string): string {
    const s = saved[cellKey(tid, rk, ck)];
    if (typeof s === "string") return s;
    const v = tables.get(tid)?.rows.find((r) => r.key === rk)?.cells?.[ck]?.v;
    return typeof v === "string" ? v : "";
  }

  /** Valor calculado desde BC (sin ediciones manuales), para mostrar el original. */
  function original(tid: string, rk: string, ck: string): number | undefined {
    const t = tables.get(tid);
    const v = t?.rows.find((r) => r.key === rk)?.cells?.[ck]?.v;
    if (isNum(v)) return v;
    if (t?.derive) return undefined;
    return undefined;
  }

  return { num, text, original, tables };
}

/**
 * Sustituye {N}, {N1}, {N+1}, {empresa} y {id.de.campo} en los textos.
 * `empty`: texto para campos sin rellenar ("…" en pantalla para ver lo que falta; "" en el PDF).
 */
export function fillText(text: string, doc: MemoriaDoc, field: (id: string) => string, empty = "…"): string {
  return text
    .replace(/\{N\+1\}/g, String(doc.year + 1))
    .replace(/\{N1\}/g, String(doc.year - 1))
    .replace(/\{N\}/g, String(doc.year))
    .replace(/\{empresa\}/g, doc.company)
    .replace(/\{([a-z0-9_.]+)\}/gi, (_, id: string) => field(id) || empty);
}

/** Texto por defecto de un textarea: el de la plantilla elegida en la nota 4 o, si no tiene, def. */
export function textareaDef(b: Extract<Block, { t: "textarea" }>, saved: SavedValues): string | undefined {
  const tpl = saved["n4.plantilla"];
  return (typeof tpl === "string" ? b.tplDef?.[tpl] : undefined) ?? b.def;
}

/** Valor por defecto (plantilla) de un campo de texto, buscando en todos los bloques. */
export function findDefault(doc: MemoriaDoc, id: string, saved: SavedValues = {}): string | undefined {
  for (const n of [...doc.forms, ...doc.notes])
    for (const b of n.blocks) {
      if (b.t === "fields") {
        const f = b.items.find((x) => x.id === id);
        if (f) return f.def;
      }
      if (b.t === "textarea" && b.id === id) return textareaDef(b, saved);
      if (b.t === "yesno" && b.detail?.id === id) return b.detail.def;
    }
  return undefined;
}

/** Texto efectivo de un campo: lo guardado o, si no, su valor por defecto con los marcadores sustituidos. */
export function fieldText(doc: MemoriaDoc, saved: SavedValues, id: string): string {
  const s = saved[id];
  if (typeof s === "string") return s;
  const d = findDefault(doc, id, saved);
  return d ? fillText(d, doc, () => "") : "";
}
