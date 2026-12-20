/*
 * Motor de cálculo sobre los movimientos contables (G/L entries) de BC.
 * Es código puro (sin acceso a BC ni a Next) para poder usarlo también en scripts de validación.
 *
 * Convención de importes: los de BC (debe positivo, haber negativo).
 * Prefijos de cuenta: "21" incluye todas las cuentas que empiezan por 21; "!529" excluye.
 */

export type GlEntry = {
  acc: string; // nº de cuenta
  date: string; // AAAA-MM-DD
  doc: string; // nº de documento
  src: string; // código de origen
  amt: number; // importe (debe + / haber −)
};

export type AccountInfo = { no: string; name: string };

export type Movement = { ini: number; deb: number; cre: number; tra: number; fin: number };

const r2 = (x: number) => Math.round(x * 100) / 100;

export function matches(acc: string, prefixes: string[]): boolean {
  let hit = false;
  for (const p of prefixes) {
    if (p.startsWith("!")) {
      if (acc.startsWith(p.slice(1))) return false;
    } else if (acc.startsWith(p)) hit = true;
  }
  return hit;
}

/** Asiento de apertura del primer ejercicio cargado en BC (forma parte del saldo inicial). */
const isOpening = (e: GlEntry) =>
  e.date.endsWith("-01-01") && /OBERTURA|APERTURA|INICIAL|OPENING/i.test(e.doc);

/** Código de origen de la regularización (cierre de la cuenta de resultados contra la 129). */
const CLOSING_SRC = /REGUL|CIERR|TANCA|TANC|CLSINC|CLOSING|CLOSE/i;

const isPyg = (acc: string) => acc.startsWith("6") || acc.startsWith("7");

export class Ledger {
  /** Documentos de regularización (año + nº documento). Se excluyen enteros, incluidos sus retrocesos. */
  private closingDocs: Set<string>;

  constructor(
    private entries: GlEntry[],
    private accounts: AccountInfo[] = [],
  ) {
    this.closingDocs = new Set(entries.filter((e) => CLOSING_SRC.test(e.src)).map((e) => `${e.date.slice(0, 4)}|${e.doc}`));
    // También detectar regularizaciones registradas con código de origen genérico (p. ej. DIARIO/GENJNL):
    // un documento del 31/12 que mueve simultáneamente la 129 y cuentas de los grupos 6 o 7.
    const dec31 = new Map<string, { has129: boolean; hasPyg: boolean }>();
    for (const e of entries) {
      if (!e.date.endsWith("-12-31")) continue;
      const k = `${e.date.slice(0, 4)}|${e.doc}`;
      let st = dec31.get(k);
      if (!st) {
        st = { has129: false, hasPyg: false };
        dec31.set(k, st);
      }
      if (e.acc.startsWith("129")) st.has129 = true;
      else if (isPyg(e.acc)) st.hasPyg = true;
    }
    for (const [k, st] of dec31) {
      if (st.has129 && st.hasPyg) this.closingDocs.add(k);
    }
  }

  /** Asiento de regularización o retroceso de una regularización (mismo documento). */
  private isClosing = (e: GlEntry) => CLOSING_SRC.test(e.src) || this.closingDocs.has(`${e.date.slice(0, 4)}|${e.doc}`);

  /** Saldo acumulado a 31/12 del año `y` (incluye regularización). */
  bal(prefixes: string[], y: number): number {
    const to = `${y}-12-31`;
    let s = 0;
    for (const e of this.entries) if (e.date <= to && matches(e.acc, prefixes)) s += e.amt;
    return r2(s);
  }

  /** Saldo inicial del año `y` (saldo a 31/12 de y−1 + asiento de apertura del 01/01/y). */
  open(prefixes: string[], y: number): number {
    const from = `${y}-01-01`;
    let s = 0;
    for (const e of this.entries)
      if ((e.date < from || (e.date === from && isOpening(e))) && matches(e.acc, prefixes)) s += e.amt;
    return r2(s);
  }

  /** Variación del año `y` sin regularización (para cuentas de PiG). */
  chg(prefixes: string[], y: number): number {
    const p = `${y}-`;
    let s = 0;
    for (const e of this.entries)
      if (e.date.startsWith(p) && !this.isClosing(e) && !isOpening(e) && matches(e.acc, prefixes)) s += e.amt;
    return r2(s);
  }

  /**
   * Movimiento de cada cuenta de PiG por mes (0 = enero) del año `y`, sin regularización.
   * A diferencia de `chg`, incluye los gastos e ingresos registrados en el asiento de apertura del 01/01: BC también los cuenta.
   */
  chgByMonth(y: number): Map<string, number[]> {
    const p = `${y}-`;
    const out = new Map<string, number[]>();
    for (const e of this.entries) {
      if (!isPyg(e.acc) || !e.date.startsWith(p) || this.isClosing(e)) continue;
      const m = out.get(e.acc) ?? new Array<number>(12).fill(0);
      m[Number(e.date.slice(5, 7)) - 1] += e.amt;
      out.set(e.acc, m);
    }
    return out;
  }

  /** Saldo de cada cuenta en una fecha (AAAA-MM-DD, incluida). */
  balAt(date: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const e of this.entries) if (e.date <= date) out.set(e.acc, (out.get(e.acc) ?? 0) + e.amt);
    return out;
  }

  nomDe(acc: string): string {
    return this.accounts.find((a) => a.no === acc)?.name ?? "";
  }

  /** Dividendos a cuenta (557) por mes del año `y`; no cuenta su cancelación al aplicar el resultado (documentos con la 129 o la 12x). */
  dividendsByMonth(y: number): number[] {
    const p = `${y}-`;
    const applied = new Set<string>();
    for (const e of this.entries) if (e.date.startsWith(p) && e.acc.startsWith("12")) applied.add(`${e.date}|${e.doc}`);
    const out = new Array<number>(12).fill(0);
    for (const e of this.entries)
      if (e.date.startsWith(p) && e.acc.startsWith("557") && !isOpening(e) && !applied.has(`${e.date}|${e.doc}`)) out[Number(e.date.slice(5, 7)) - 1] += e.amt;
    return out;
  }

  /** Resultado del ejercicio `y` (positivo = beneficio): grupos 6 y 7 del año sin regularización. */
  res(y: number): number {
    return r2(-this.chg(["6", "7"], y));
  }

  /** Resultado antes de impuestos del ejercicio `y`. */
  resBeforeTax(y: number): number {
    return r2(-this.chg(["6", "7", "!630", "!633", "!638"], y));
  }

  /**
   * Aplicación durante el año `y` del resultado del año anterior: movimientos en las cuentas
   * indicadas dentro de documentos que también mueven la 129 (sin regularización).
   * Devuelve el importe con signo de presentación (haber positivo).
   */
  applied(prefixes: string[], y: number): number {
    const p = `${y}-`;
    const docs = new Set<string>();
    for (const e of this.entries)
      if (e.date.startsWith(p) && !this.isClosing(e) && e.acc.startsWith("129")) docs.add(e.doc);
    let s = 0;
    for (const e of this.entries)
      if (e.date.startsWith(p) && docs.has(e.doc) && !e.acc.startsWith("129") && matches(e.acc, prefixes)) s += e.amt;
    return r2(-s);
  }

  /**
   * Movimientos del año `y` para un grupo de cuentas: saldo inicial, debe, haber, traspasos y final.
   * Un documento se considera traspaso si, dentro de `transferScope`, suma cero y mueve 2+ cuentas.
   */
  mov(prefixes: string[], y: number, transferScope: string[], opts: { charge?: string[]; reversal?: string[] } = {}): Movement {
    const p = `${y}-`;
    const ini = this.open(prefixes, y);
    const byDoc = new Map<string, GlEntry[]>();
    for (const e of this.entries)
      if (e.date.startsWith(p) && !isOpening(e) && !this.isClosing(e) && matches(e.acc, transferScope)) {
        const k = `${e.date}|${e.doc}`;
        (byDoc.get(k) ?? byDoc.set(k, []).get(k)!).push(e);
      }
    // Cuentas de cada documento (todas, no solo las del grupo) para clasificar dotaciones y reversiones.
    const docAcc = opts.charge || opts.reversal ? this.docAccounts(y) : null;
    let deb = 0, cre = 0, tra = 0;
    for (const [k, list] of byDoc) {
      const net = list.reduce((a, e) => a + e.amt, 0);
      const transfer = Math.abs(net) < 0.005 && new Set(list.map((e) => e.acc)).size > 1;
      const accs = docAcc?.get(k) ?? [];
      const isCharge = opts.charge && accs.some((a) => matches(a, opts.charge!));
      const isReversal = opts.reversal && accs.some((a) => matches(a, opts.reversal!));
      for (const e of list) {
        if (!matches(e.acc, prefixes)) continue;
        if (transfer) tra += e.amt;
        else if (isCharge && !isReversal) cre += e.amt; // dotació (neta de correccions)
        else if (isReversal && !isCharge) deb += e.amt; // reversió
        else if (e.amt > 0) deb += e.amt;
        else cre += e.amt;
      }
    }
    return { ini, deb: r2(deb), cre: r2(cre), tra: r2(tra), fin: r2(ini + deb + cre + tra) };
  }

  private docAccCache = new Map<number, Map<string, string[]>>();
  private docAccounts(y: number): Map<string, string[]> {
    const hit = this.docAccCache.get(y);
    if (hit) return hit;
    const m = new Map<string, string[]>();
    for (const e of this.entries)
      if (e.date.startsWith(`${y}-`)) {
        const k = `${e.date}|${e.doc}`;
        (m.get(k) ?? m.set(k, []).get(k)!).push(e.acc);
      }
    this.docAccCache.set(y, m);
    return m;
  }

  /** Saldo a 31/12 sumando solo las cuentas con saldo deudor (o acreedor si sign = −1). */
  balOneSide(prefixes: string[], y: number, side: 1 | -1): number {
    const to = `${y}-12-31`;
    const per = new Map<string, number>();
    for (const e of this.entries)
      if (e.date <= to && matches(e.acc, prefixes)) per.set(e.acc, (per.get(e.acc) ?? 0) + e.amt);
    let s = 0;
    for (const v of per.values()) if (v * side > 0.005) s += v;
    return r2(s);
  }

  /** Cuentas de 3 dígitos con movimiento en los años indicados, con su nombre. */
  groups3(prefixes: string[], years: number[]): { no: string; name: string }[] {
    const set = new Set<string>();
    for (const e of this.entries)
      if (matches(e.acc, prefixes) && years.some((y) => e.date.startsWith(`${y}-`))) set.add(e.acc.slice(0, 3));
    return [...set].sort().map((no) => ({ no, name: this.accounts.find((a) => a.no === no)?.name ?? no }));
  }

  /** Cuentas con algún movimiento hasta el 31/12 del último año indicado. */
  accountsWithActivity(years: number[]): AccountInfo[] {
    const to = `${Math.max(...years)}-12-31`;
    const set = new Set<string>();
    for (const e of this.entries) if (e.date <= to) set.add(e.acc);
    return [...set].sort().map((no) => ({ no, name: this.accounts.find((a) => a.no === no)?.name ?? "" }));
  }

  /** ¿Hay movimientos de PiG sin regularizar en el año? (informativo) */
  hasPyg(y: number): boolean {
    return this.entries.some((e) => e.date.startsWith(`${y}-`) && isPyg(e.acc));
  }
}
