// Motor de conciliación y sugerencias para extractos bancarios.
// Funciones puras (sin llamadas a BC) para poder probarlas con datos guardados.
import type { StatementMovement } from './parse';

export type CounterType = 'G/L Account' | 'Vendor' | 'Customer' | 'Bank Account' | 'Employee' | 'Fixed Asset';

export interface Counterpart {
  type: CounterType;
  no: string;
  name?: string;
}

// Movimiento de banco ya registrado en BC, con la contrapartida con la que se registró
export interface HistoryEntry {
  entryNo: number;
  transactionNo?: number;
  bankNo: string;
  date: string;
  documentNo: string;
  description: string;
  amount: number;
  counter?: Counterpart;
  // En BC se repartió entre varias contrapartidas (p. ej. una remesa de recibos)
  splitCount?: number;
  reversed?: boolean;
  // Viene de otra empresa de la que se aprende (solo se usan sus cuentas contables)
  fromCompany?: string;
}

// Lo que liquidó en BC un movimiento de proveedor/cliente registrado desde el banco
export interface AppliedInfo {
  partyType: 'Vendor' | 'Customer';
  partyNo: string;
  amount: number; // importe del cobro/pago en el movimiento de proveedor/cliente (signo de BC)
  remaining: number; // lo que de él sigue abierto (a cuenta)
  docs: { documentType: string; documentNo: string; externalDocNo?: string; date: string; amount: number; shared: boolean }[];
  // Remesa que en BC no se puede separar por movimiento del banco: es el asiento entero
  batch?: boolean;
  description?: string; // descripción del cobro/pago en BC
}

// Cómo liquida en BC cada proveedor/cliente (aprendido de sus cobros/pagos desde el banco).
// Clave «Vendor|P00030»; «Vendor|*» y «Customer|*» llevan la plantilla general de la empresa.
export interface PartyProfile {
  n: number; // cobros/pagos vistos
  same: number; // liquidan un documento por el mismo importe
  partial: number; // liquidan en parte un documento
  multi: number; // liquidan varios documentos a la vez
  aCuenta: number; // no liquidan nada (quedan a cuenta)
  template?: string; // descripción, p. ej. «PAG. {ext}» ({ext} = nº doc. externo, {doc} = nº documento)
  templateUses?: number;
}

export function buildProfiles(list: AppliedInfo[]): Record<string, PartyProfile> {
  const out: Record<string, PartyProfile> = {};
  const tpls = new Map<string, Map<string, number>>();
  const singles = new Map<string, number>();
  const bump = (key: string, tpl: string) => {
    if (!tpls.has(key)) tpls.set(key, new Map());
    const m = tpls.get(key)!;
    m.set(tpl, (m.get(tpl) || 0) + 1);
  };
  for (const a of list) {
    const key = `${a.partyType}|${a.partyNo}`;
    const p = (out[key] ||= { n: 0, same: 0, partial: 0, multi: 0, aCuenta: 0 });
    p.n++;
    if (!a.docs.length) {
      if (Math.abs(a.remaining - a.amount) < 0.005) p.aCuenta++;
      continue;
    }
    if (a.docs.length > 1) {
      p.multi++;
      continue;
    }
    const d = a.docs[0];
    if (Math.abs(d.amount + a.amount) < 0.005) p.same++;
    else p.partial++;
    // Plantilla de descripción: lo que va delante del nº de documento externo (o del nº de documento)
    const typeKey = `${a.partyType}|*`;
    singles.set(key, (singles.get(key) || 0) + 1);
    singles.set(typeKey, (singles.get(typeKey) || 0) + 1);
    const desc = (a.description || '').trim();
    const up = desc.toUpperCase();
    let tpl: string | undefined;
    const ext = (d.externalDocNo || '').trim();
    if (ext && up.endsWith(ext.toUpperCase()) && desc.length > ext.length) tpl = desc.slice(0, desc.length - ext.length) + '{ext}';
    else if (d.documentNo && up.endsWith(d.documentNo.toUpperCase()) && desc.length > d.documentNo.length) tpl = desc.slice(0, desc.length - d.documentNo.length) + '{doc}';
    if (tpl) {
      bump(key, tpl);
      bump(typeKey, tpl);
    }
  }
  for (const [key, m] of tpls) {
    const [tpl, uses] = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
    if (uses < 2 || uses / (singles.get(key) || 1) < 0.4) continue;
    (out[key] ||= { n: 0, same: 0, partial: 0, multi: 0, aCuenta: 0 }).template = tpl;
    out[key].templateUses = uses;
  }
  return out;
}

// Solo para facturas y abonos (la plantilla se aprende de ellos); para pagos/devoluciones, nada
export function fillTemplate(tpl: string, d: { documentType: string; documentNo: string; externalDocNo?: string }): string | undefined {
  if (!/invoice|credit/i.test(d.documentType)) return undefined;
  return tpl.replace('{ext}', d.externalDocNo || d.documentNo).replace('{doc}', d.documentNo).slice(0, 100);
}

export function templateFor(profiles: Record<string, PartyProfile> | undefined, type: string, no: string) {
  return profiles?.[`${type}|${no}`]?.template || profiles?.[`${type}|*`]?.template;
}

// Línea que ya está en el diario sin registrar
export interface JournalLineInfo {
  id: string;
  date: string;
  documentNo: string;
  description: string;
  bankAmount: number; // efecto en el banco
  counter?: Counterpart;
  appliesTo?: { documentType: string; documentNo: string };
}

export const openDocKey = (d: { partyType: string; partyNo: string; documentType: string; documentNo: string }) =>
  `${d.partyType}|${d.partyNo}|${d.documentType}|${d.documentNo}`;

export interface OpenDoc {
  partyType: 'Vendor' | 'Customer';
  partyNo: string;
  partyName: string;
  documentType: string;
  documentNo: string;
  externalDocNo?: string;
  date: string;
  remaining: number; // signo de BC: proveedor negativo (le debemos), cliente positivo
}

export interface Party {
  type: 'Vendor' | 'Customer' | 'Bank Account' | 'Employee';
  no: string;
  name: string;
  iban?: string;
}

// Regla aprendida al enviar líneas al diario o al ver un movimiento ya registrado
export interface LearnedRule {
  sig: string; // firma del concepto del banco
  bankNo: string;
  sign: 1 | -1;
  counter: Counterpart;
  description?: string;
  count: number;
  confirmed: boolean; // true = la eligió el usuario al enviar al diario
  last: string;
  refs?: string[]; // movimientos de BC ya contados
}

export interface Suggestion {
  counter: Counterpart;
  description: string;
  confidence: 'alta' | 'media' | 'baja';
  score: number;
  reason: string;
  appliesTo?: { documentType: string; documentNo: string };
}

export type MovementStatus = 'registrado' | 'en_diario' | 'pendiente' | 'cerrado';

export interface ClosedMovement {
  id: string;
  date: string;
  amount: number;
  description: string;
  closedAt: string;
  note?: string;
}

export interface AnalyzedMovement extends StatementMovement {
  status: MovementStatus;
  closed?: {
    closedAt: string;
    note?: string;
  };
  match?: {
    entryNo?: number;
    entryNos?: number[]; // si en BC está repartido en varios movimientos (o varios del banco en uno)
    group?: string;
    journalLineId?: string;
    date: string;
    documentNo: string;
    description: string;
    counter?: Counterpart;
    // Contra qué liquidó en BC el cobro/pago de proveedor o cliente (deducido de la fecha de cierre)
    applied?: AppliedInfo[];
  };
  suggestion?: Suggestion;
  alternatives?: Suggestion[];
  note?: string;
  offsetWith?: string; // id del movimiento pendiente con el que se anula (recibo y devolución)
}

// ---------- Texto ----------

const STOP = new Set(
  'de del la las el els les los lo i y a al en per por para amb con the of and to from sa sl slu sau sas sarl ltd limited gmbh srl inc co cia nº no num ref sr sra'.split(' ')
);

export function normText(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function tokens(s: string): string[] {
  return normText(s)
    .split(' ')
    .filter((t) => t.length >= 2 && !STOP.has(t) && !/^\d+$/.test(t) && !/\d{4,}/.test(t));
}

export function signature(s: string): string {
  return [...new Set(tokens(s))].sort().join(' ');
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

class Tfidf {
  private df = new Map<string, number>();
  private n = 0;
  add(toks: string[]) {
    this.n++;
    for (const t of new Set(toks)) this.df.set(t, (this.df.get(t) || 0) + 1);
  }
  vec(toks: string[]): Map<string, number> {
    const v = new Map<string, number>();
    for (const t of toks) v.set(t, (v.get(t) || 0) + 1);
    let norm2 = 0;
    for (const [t, tf] of v) {
      const w = tf * Math.log(1 + (this.n + 1) / ((this.df.get(t) || 0) + 1));
      v.set(t, w);
      norm2 += w * w;
    }
    const nn = Math.sqrt(norm2) || 1;
    for (const [t, w] of v) v.set(t, w / nn);
    return v;
  }
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let s = 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const [t, w] of small) {
    const o = big.get(t);
    if (o) s += w * o;
  }
  return s;
}

// Palabras bancarias que no dicen a quién ni por qué: dos conceptos no se parecen solo por compartirlas
const GENERIC = new Set(
  'transferencia transf transfer traspas rebut rebuts rebuda rebudes recibida recibidas emesa recibo domiciliat domiciliado dom pagament pago pag ingres ingreso efe liquidacio liquidacion credit credito debit debito col lectiu colectivo recepcio immediata inmediata banca online emissio emision bancs and abonament abono cobrament cobro carrec cargo ordre orden permanent compte cuenta operacio operacion moviment movimiento return incoming payment fra factura'.split(' ')
);
function sharesInformative(a: Set<string>, b: Set<string>): boolean {
  for (const t of a) if (b.has(t) && !GENERIC.has(t) && t.length >= 3) return true;
  return false;
}

// Tipos de contrapartida que se pueden elegir en la pantalla
const SUGGESTABLE = new Set<CounterType>(['G/L Account', 'Vendor', 'Customer', 'Bank Account', 'Employee']);

// Conceptos bancarios habituales → grupo del plan de cuentas (sign: 1 entrada, -1 salida)
const BASE_RULES: Array<{ re: RegExp; sign: 1 | -1; prefixes: string[]; label: string; prefer?: RegExp }> = [
  { re: /n[oò]min|salari|n[oó]mina/i, sign: -1, prefixes: ['465', '640'], label: 'nòmines' },
  { re: /\bcass\b|seguretat social|seguridad social/i, sign: -1, prefixes: ['476'], label: 'CASS' },
  { re: /interess|inter[eé]s|intereses/i, sign: -1, prefixes: ['662', '669'], label: 'interessos' },
  { re: /interess|inter[eé]s|intereses/i, sign: 1, prefixes: ['769'], label: 'interessos' },
  { re: /quota pr[eé]stec|cuota pr[eé]stamo|pr[eé]stec|pr[eé]stamo/i, sign: -1, prefixes: ['520', '170'], label: 'quota de préstec' },
  { re: /comissi|comisi[oó]n|despeses banc|gastos banc|manteniment/i, sign: -1, prefixes: ['626'], label: 'comissions bancàries' },
  { re: /assegur|asegur|seguro/i, sign: -1, prefixes: ['625'], label: 'assegurances' },
  { re: /telecom|tel[eè]fon|m[oò]bil/i, sign: -1, prefixes: ['628'], label: 'telèfon', prefer: /tel[eè]f|telecom/i },
  { re: /\bfeda\b|electric|aig[uü]es|subministr|suministr/i, sign: -1, prefixes: ['628'], label: 'subministraments', prefer: /electr|llum|energ|subministr|suministr/i },
  { re: /lloguer|alquiler|arrendament/i, sign: -1, prefixes: ['621'], label: 'lloguers' },
  { re: /\bigi\b|\birpf\b|\bimpost|impuesto|govern (d.?)?andorra|duana|aduana/i, sign: -1, prefixes: ['475'], label: 'impostos' },
  { re: /liquidaci[oó] targetes|targ\.? ?cr[eè]d|\bt\.? ?cre\b|\btpv\b|comer[cç]os cedents|ingr[eé]s.*seguriser/i, sign: 1, prefixes: ['555'], label: 'cobraments amb targeta / efectiu (partides pendents d’aplicació)' },
];

const dayDiff = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
const cents = (n: number) => Math.round(n * 100);
const counterKey = (c: Counterpart) => `${c.type}|${c.no}`;

// ---------- 1. Detectar lo que ya está registrado ----------

export interface MatchOptions {
  daysBefore: number; // BC puede tener la fecha antes que el banco
  daysAfter: number; // ...o después (fecha valor, registro tardío)
}

// Empareja cada movimiento del extracto con un movimiento de banco de BC del mismo importe
// y fecha cercana (operación o valor). Se asignan primero las parejas más claras, y cada
// movimiento de BC solo se usa una vez.
/**
 * Veces que una suma saldría por casualidad: combinaciones de hasta k movimientos repartidas entre los importes
 * (en céntimos) que pueden sumar. Con 22 movimientos y grupos de 9 siempre sale alguna.
 */
function chanceOfSum(values: number[], k: number): number {
  let combos = 0;
  let c = 1;
  for (let i = 1; i <= Math.min(k, values.length); i++) {
    c = (c * (values.length - i + 1)) / i;
    combos += c;
  }
  const top = values.map(Math.abs).sort((a, b) => b - a).slice(0, k);
  return combos / Math.max(1, top.reduce((s, v) => s + v, 0));
}

/** Subconjunto más pequeño que suma el total y que no puede ser casualidad (o null). */
function credibleSum(values: number[], target: number, maxK: number): number[] | null {
  for (let k = 1; k <= Math.min(maxK, values.length); k++) {
    // Todos los candidatos juntos no es elegir entre combinaciones: siempre es creíble
    if (k < values.length && chanceOfSum(values, k) > 0.02) continue;
    const sub = subsetSum(values, target, k, k);
    if (sub) return sub;
  }
  return null;
}

/** Movimiento del banco que el usuario ha dicho que no es ese apunte de BC («No es este»). */
export type RejectedMatch = { id: string; entryNos: number[] };

/** `rejected`: no se vuelven a casar con esos apuntes, pero sí con otros (p. ej. cuando ya se ha registrado). */
export function matchRegistered(
  movements: StatementMovement[],
  bankEntries: HistoryEntry[],
  journal: JournalLineInfo[],
  opts: MatchOptions = { daysBefore: 7, daysAfter: 20 },
  rejected: RejectedMatch[] = []
): Map<string, AnalyzedMovement['match'] & { kind: 'registrado' | 'en_diario' }> {
  const bans = new Map<string, Set<number>>(rejected.map((r) => [r.id, new Set(r.entryNos)]));
  const result = new Map<string, AnalyzedMovement['match'] & { kind: 'registrado' | 'en_diario' }>();
  const tf = new Tfidf();
  for (const e of bankEntries) tf.add(tokens(e.description));
  for (const m of movements) tf.add(tokens(m.description));

  type Pair = { m: StatementMovement; i: number; score: number; src: 'bc' | 'jnl' };
  const pairs: Pair[] = [];
  const byAmount = new Map<number, number[]>();
  bankEntries.forEach((e, i) => {
    if (e.reversed) return;
    const k = cents(e.amount);
    if (!byAmount.has(k)) byAmount.set(k, []);
    byAmount.get(k)!.push(i);
  });
  const jByAmount = new Map<number, number[]>();
  journal.forEach((j, i) => {
    const k = cents(j.bankAmount);
    if (!jByAmount.has(k)) jByAmount.set(k, []);
    jByAmount.get(k)!.push(i);
  });

  const score = (m: StatementMovement, date: string, desc: string) => {
    const dates = [m.date, m.valueDate].filter(Boolean) as string[];
    let best = Infinity;
    for (const d of dates) {
      const diff = dayDiff(date, d); // >0: BC después del banco
      if (diff < -opts.daysBefore || diff > opts.daysAfter) continue;
      best = Math.min(best, Math.abs(diff));
    }
    if (best === Infinity) return -1;
    const sim = cosine(tf.vec(tokens(m.description)), tf.vec(tokens(desc)));
    return 1 / (1 + best) + sim * 0.5;
  };

  for (const m of movements) {
    const k = cents(m.amount);
    for (const i of byAmount.get(k) || []) {
      if (bans.get(m.id)?.has(bankEntries[i].entryNo)) continue;
      const s = score(m, bankEntries[i].date, bankEntries[i].description);
      if (s >= 0) pairs.push({ m, i, score: s, src: 'bc' });
    }
    for (const i of jByAmount.get(k) || []) {
      const s = score(m, journal[i].date, journal[i].description);
      if (s >= 0) pairs.push({ m, i, score: s - 0.001, src: 'jnl' });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const usedBc = new Set<number>();
  const usedJ = new Set<number>();
  // Los apuntes rechazados quedan sueltos: se reservan hasta el final para que no descasen a los demás
  const loose = new Set(rejected.flatMap((r) => r.entryNos));
  const held = new Set(bankEntries.flatMap((e, i) => (loose.has(e.entryNo) ? [i] : [])));
  const oneToOne = (hold: Set<number>) => {
    for (const p of pairs) {
      if (result.has(p.m.id)) continue;
      if (p.src === 'bc') {
        if (usedBc.has(p.i) || hold.has(p.i)) continue;
        usedBc.add(p.i);
        const e = bankEntries[p.i];
        result.set(p.m.id, { kind: 'registrado', entryNo: e.entryNo, date: e.date, documentNo: e.documentNo, description: e.description, counter: e.counter });
      } else {
        if (usedJ.has(p.i)) continue;
        usedJ.add(p.i);
        const j = journal[p.i];
        result.set(p.m.id, { kind: 'en_diario', journalLineId: j.id, date: j.date, documentNo: j.documentNo, description: j.description, counter: j.counter });
      }
    }
  };
  oneToOne(held);
  // Fase 2: no siempre es 1 a 1. Con lo que queda se buscan combinaciones del mismo día
  if (held.size) {
    const banned = movements.filter((m) => bans.has(m.id));
    const others = movements.filter((m) => !bans.has(m.id));
    for (const i of held) usedBc.add(i);
    groupMatch(others, bankEntries, usedBc, result);
    groupMatch(banned, bankEntries, usedBc, result);
    for (const i of held) usedBc.delete(i);
    oneToOne(new Set());
    groupMatch(others, bankEntries, usedBc, result);
  } else {
    groupMatch(movements, bankEntries, usedBc, result);
  }
  return result;
}

type MatchMap = Map<string, AnalyzedMovement['match'] & { kind: 'registrado' | 'en_diario' }>;

// Índices de un subconjunto (de minK a maxK elementos) cuya suma es exactamente target (en céntimos)
export function subsetSum(values: number[], target: number, minK: number, maxK: number, budget = 300000): number[] | null {
  const n = values.length;
  if (n < minK) return null;
  let steps = 0;
  const pick: number[] = [];
  const dfs = (start: number, sum: number): number[] | null => {
    if (++steps > budget) return null;
    if (pick.length >= minK && sum === target) return [...pick];
    if (pick.length === maxK) return null;
    for (let i = start; i < n; i++) {
      pick.push(i);
      const r = dfs(i + 1, sum + values[i]);
      pick.pop();
      if (r) return r;
    }
    return null;
  };
  return dfs(0, 0);
}

function groupMatch(movements: StatementMovement[], entries: HistoryEntry[], usedBc: Set<number>, result: MatchMap) {
  const free = () => entries.map((e, i) => ({ e, i })).filter((x) => !usedBc.has(x.i) && !x.e.reversed);
  const eur = (n: number) => n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const set = (ms: StatementMovement[], es: Array<{ e: HistoryEntry; i: number }>, group: string) => {
    for (const x of es) usedBc.add(x.i);
    const first = es[0].e;
    const counters = new Set(es.map((x) => (x.e.counter ? counterKey(x.e.counter) : '')));
    for (const m of ms) {
      result.set(m.id, {
        kind: 'registrado',
        entryNo: first.entryNo,
        entryNos: es.map((x) => x.e.entryNo),
        date: first.date,
        documentNo: [...new Set(es.map((x) => x.e.documentNo))].join(', '),
        description: es.length === 1 ? first.description : es.map((x) => `${x.e.description} (${eur(x.e.amount)})`).join(' + '),
        counter: counters.size === 1 ? first.counter : undefined,
        group,
      });
    }
  };
  const daysOf = (m: StatementMovement) => [...new Set([m.date, m.valueDate].filter(Boolean) as string[])];

  // A) Un movimiento del banco = varios de BC del mismo día (en BC se desglosó)
  for (const m of [...movements].filter((m) => !result.has(m.id)).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))) {
    for (const d of daysOf(m)) {
      const cands = free().filter((x) => x.e.date === d);
      const sub = subsetSum(cands.map((x) => cents(x.e.amount)), cents(m.amount), 2, 8);
      if (sub) {
        set([m], sub.map((k) => cands[k]), `1 movimiento del banco = ${sub.length} en BC (desglosado)`);
        break;
      }
    }
  }

  // B) Varios movimientos del banco = uno de BC (en BC se agruparon)
  for (const x of free()) {
    const cands = movements.filter((m) => !result.has(m.id) && daysOf(m).includes(x.e.date));
    const sub = subsetSum(cands.map((m) => cents(m.amount)), cents(x.e.amount), 2, 8);
    if (sub) set(sub.map((k) => cands[k]), [x], `${sub.length} movimientos del banco = 1 en BC (agrupados)`);
  }

  // C) Lo que queda de un día: si el total del banco coincide con el total en BC, es lo mismo repartido distinto
  const byDay = new Map<string, StatementMovement[]>();
  for (const m of movements) if (!result.has(m.id)) byDay.set(m.date, [...(byDay.get(m.date) || []), m]);
  for (const [d, ms] of byDay) {
    const es = free().filter((x) => x.e.date === d);
    if (!es.length) continue;
    const sumM = ms.reduce((s, m) => s + cents(m.amount), 0);
    const sumE = es.reduce((s, x) => s + cents(x.e.amount), 0);
    if (sumM === sumE && sumM !== 0) set(ms, es, `${ms.length} del banco = ${es.length} en BC (mismo total del día)`);
  }

  // D) Lo que queda de un día en BC = varios del banco en días cercanos (p. ej. una remesa que el
  //    banco abona entre el día 2 y el 3 y en BC está toda el día 2)
  const bcDays = new Map<string, Array<{ e: HistoryEntry; i: number }>>();
  for (const x of free()) bcDays.set(x.e.date, [...(bcDays.get(x.e.date) || []), x]);
  for (const [d, es] of bcDays) {
    const live = es.filter((x) => !usedBc.has(x.i));
    if (!live.length) continue;
    const total = live.reduce((s, x) => s + cents(x.e.amount), 0);
    if (!total) continue;
    const cands = movements.filter((m) => !result.has(m.id) && daysOf(m).some((md) => Math.abs(dayDiff(md, d)) <= 4));
    const sub = credibleSum(cands.map((m) => cents(m.amount)), total, 10);
    if (sub) set(sub.map((k) => cands[k]), live, `${sub.length} del banco (días cercanos) = ${live.length} en BC del ${d.split('-').reverse().join('/')}`);
  }

  // D2) Igual, pero repartido en dos o tres días también en BC (remesas que van del día 1 al 2)
  const days = [...new Set(free().map((x) => x.e.date))].sort();
  for (let a = 0; a < days.length; a++) {
    for (let span = 2; span <= 3 && a + span - 1 < days.length; span++) {
      const win = days.slice(a, a + span);
      if (dayDiff(win[win.length - 1], win[0]) > 4) break;
      const live = free().filter((x) => win.includes(x.e.date));
      const total = live.reduce((s, x) => s + cents(x.e.amount), 0);
      if (!live.length || !total) continue;
      const cands = movements.filter((m) => !result.has(m.id) && daysOf(m).some((md) => dayDiff(md, win[0]) >= -2 && dayDiff(md, win[win.length - 1]) <= 4));
      const sub = credibleSum(cands.map((m) => cents(m.amount)), total, 10);
      if (sub) {
        set(sub.map((k) => cands[k]), live, `${sub.length} del banco = ${live.length} en BC (mismo total del ${win[0].split('-').reverse().join('/')} al ${win[win.length - 1].split('-').reverse().join('/')})`);
        break;
      }
    }
  }

  // F) Corregido después en BC: un movimiento de BC del mismo concepto (±7 días) más una
  //    regularización posterior (hasta 15 días, máx. 3 apuntes) suman lo del banco.
  //    P. ej. banco 706,59 = BC 705,44 (Beatriz Moreno, 22/01) + 1,15 (Regularització 31/01)
  for (const m of movements.filter((m) => !result.has(m.id))) {
    const mSet = new Set(tokens(m.description));
    const base = free().find(
      (x) =>
        Math.sign(x.e.amount) === Math.sign(m.amount) &&
        daysOf(m).some((md) => Math.abs(dayDiff(md, x.e.date)) <= 7) &&
        sharesInformative(mSet, new Set(tokens(x.e.description)))
    );
    if (!base) continue;
    const rest = cents(m.amount) - cents(base.e.amount);
    if (!rest) continue;
    const later = free().filter((x) => x.i !== base.i && dayDiff(x.e.date, base.e.date) >= 0 && dayDiff(x.e.date, base.e.date) <= 15);
    const sub = subsetSum(later.map((x) => cents(x.e.amount)), rest, 1, 3);
    if (sub) set([m], [base, ...sub.map((k) => later[k])], `1 del banco = ${sub.length + 1} en BC (corregido después con una regularización)`);
  }

  // E) El mismo movimiento con fechas más separadas o con céntimos de diferencia (redondeos),
  //    solo si el concepto lo confirma (comparten una referencia o un nombre)
  for (const m of movements.filter((m) => !result.has(m.id))) {
    const mSet = new Set(tokens(m.description));
    const mDigits = (m.description.match(/\d{4,}/g) || []).map((s) => s.replace(/^0+/, ''));
    const hit = free().find((x) => {
      const diff = Math.abs(cents(x.e.amount) - cents(m.amount));
      const maxDays = diff === 0 ? 15 : 7;
      return (
        diff <= 5 &&
        Math.sign(x.e.amount) === Math.sign(m.amount) &&
        daysOf(m).some((md) => Math.abs(dayDiff(md, x.e.date)) <= maxDays) &&
        (sharesInformative(mSet, new Set(tokens(x.e.description))) || mDigits.some((dg) => dg.length >= 3 && `${x.e.description} ${x.e.documentNo}`.includes(dg)))
      );
    });
    if (hit) {
      const diff = Math.abs(hit.e.amount - m.amount);
      set([m], [hit], diff >= 0.005 ? `mismo movimiento con ${eur(diff)} € de diferencia (redondeo)` : `mismo movimiento con fecha distinta en BC (${hit.e.date.split('-').reverse().join('/')})`);
    }
  }
}

// ---------- 2. Aprender y sugerir ----------

export interface LearnInput {
  bankNo: string;
  history: HistoryEntry[]; // todos los bancos de la empresa
  rules: LearnedRule[];
  parties: Party[];
  openDocs: OpenDoc[];
  // Cómo liquida en BC cada proveedor/cliente (de sus cobros/pagos ya registrados)
  profiles?: Record<string, PartyProfile>;
  // Pares extracto ↔ BC encontrados en esta importación (el mejor ejemplo de cómo se registra)
  pairs: Array<{ movement: StatementMovement; entry: HistoryEntry }>;
  // Plan de cuentas de la empresa: nombres y reglas básicas cuando no hay histórico
  glAccounts?: Array<{ no: string; name: string }>;
}

const LEGAL = /\b(s\.?\s?a\.?\s?u?|s\.?\s?l\.?\s?u?|sau|slu|sas|sarl|ltd|limited|gmbh|srl|inc|s\.?\s?coop)\b\.?/gi;

function partyTokens(name: string): string[] {
  return tokens(name.replace(LEGAL, ' ')).filter((t) => t.length >= 3);
}

// Reutiliza la descripción de un movimiento parecido de BC adaptada al nuevo movimiento:
// cambia mes/año («REMESA 04-2024» → «REMESA 01-2026») y quita números de factura antiguos
// que no salen en el concepto del banco («PAG.FRA.60143 CASANETA» → «PAG.FRA. CASANETA»).
function adaptDescription(desc: string, fromDate: string, toDate: string, bankText: string): string {
  const [fy, fm] = fromDate.split('-');
  const [ty, tm] = toDate.split('-');
  let out = desc;
  if (fy !== ty || fm !== tm) {
    out = out
      .replace(new RegExp(`\\b${fm}([-/.])${fy}\\b`, 'g'), `${tm}$1${ty}`)
      .replace(new RegExp(`\\b${fm}([-/.])${fy.slice(2)}\\b`, 'g'), `${tm}$1${ty.slice(2)}`)
      .replace(new RegExp(`\\b${fy}([-/.])${fm}\\b`, 'g'), `${ty}$1${tm}`);
  }
  const inBank = normText(bankText);
  out = out.replace(/(?<![\d/-])\d{4,}(?![\d/-])/g, (n) => (inBank.includes(n) ? n : ''));
  return cleanBankText(out.replace(/\s+([.,;])/g, '$1')) || cleanBankText(bankText);
}

export function cleanBankText(s: string): string {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 100);
}

type HistItem = { e: HistoryEntry; v: Map<string, number>; set: Set<string> };
type PairItem = { v: Map<string, number>; set: Set<string>; entry: HistoryEntry; movement: StatementMovement };

export class Suggester {
  private tf = new Tfidf();
  private hist: HistItem[] = [];
  private pairs: PairItem[] = [];
  private partyIdx: Array<{ p: Party; toks: string[] }> = [];
  private names = new Map<string, string>();

  constructor(private input: LearnInput) {
    for (const e of input.history) this.tf.add(tokens(e.description));
    for (const p of input.pairs) this.tf.add(tokens(p.movement.description));
    this.hist = input.history
      .filter((e) => e.counter && !e.reversed)
      .map((e) => ({ e, v: this.tf.vec(tokens(e.description)), set: new Set(tokens(e.description)) }));
    this.pairs = input.pairs
      .filter((p) => p.entry.counter)
      .map((p) => ({ ...p, v: this.tf.vec(tokens(p.movement.description)), set: new Set(tokens(p.movement.description)) }));
    for (const p of input.parties) {
      const toks = partyTokens(p.name);
      if (toks.length) this.partyIdx.push({ p, toks });
      this.names.set(`${p.type}|${p.no}`, p.name);
    }
    for (const a of input.glAccounts || []) this.names.set(`G/L Account|${a.no}`, a.name);
  }

  // Cuenta de registro que empieza por el prefijo (la subcuenta más baja si hay varias)
  private accountFor(prefixes: string[], prefer?: RegExp): { no: string; name: string } | undefined {
    const gl = this.input.glAccounts || [];
    for (const p of prefixes) {
      let cands = gl.filter((a) => a.no.startsWith(p));
      if (!cands.length) continue;
      if (prefer && cands.some((a) => prefer.test(a.name))) cands = cands.filter((a) => prefer.test(a.name));
      const sub = cands.filter((a) => a.no.length > p.length);
      return (sub.length ? sub : cands).sort((a, b) => a.no.localeCompare(b.no, undefined, { numeric: true }))[0];
    }
    return undefined;
  }

  nameOf(c: Counterpart): string | undefined {
    return c.name || this.names.get(counterKey(c));
  }

  suggest(m: StatementMovement, usedDocs?: Set<string>): Suggestion[] {
    const sign: 1 | -1 = m.amount >= 0 ? 1 : -1;
    const mToks = tokens(m.description);
    const mSet = new Set(mToks);
    const mVec = this.tf.vec(mToks);
    const sig = signature(m.description);
    const cands = new Map<string, Suggestion>();
    const add = (s: Suggestion) => {
      const k = counterKey(s.counter);
      const prev = cands.get(k);
      if (!prev) {
        cands.set(k, s);
        return;
      }
      // Varias fuentes que coinciden refuerzan la sugerencia
      const best = prev.score >= s.score ? prev : s;
      const other = best === prev ? s : prev;
      cands.set(k, {
        ...best,
        appliesTo: best.appliesTo || other.appliesTo,
        score: Math.min(0.99, best.score + other.score * 0.15),
        reason: best.reason.includes(other.reason) ? best.reason : `${best.reason} · ${other.reason}`,
      });
    };

    // a) Reglas aprendidas (las confirmadas por el usuario pesan más)
    for (const r of this.input.rules) {
      if (r.sign !== sign) continue;
      if (r.sig !== sig && !sharesInformative(mSet, new Set(r.sig.split(' ')))) continue;
      const sim = r.sig === sig ? 1 : jaccard(new Set(r.sig.split(' ')), mSet);
      if (sim < 0.6) continue;
      const sameBank = r.bankNo === this.input.bankNo ? 1 : 0.93;
      const base = r.confirmed ? 0.95 : 0.85;
      add({
        counter: r.counter,
        description: r.description || cleanBankText(m.description),
        score: base * sim * sameBank,
        confidence: 'media',
        reason: r.confirmed
          ? `Lo elegiste ${r.count === 1 ? 'una vez' : `${r.count} veces`} para este concepto`
          : `Así se registró ${r.count === 1 ? 'una vez' : `${r.count} veces`} este concepto en BC`,
      });
    }

    // b) Movimientos de este mismo extracto que ya están en BC
    {
      const votes = new Map<string, { sim: number; n: number; p: PairItem }>();
      for (const p of this.pairs) {
        if (Math.sign(p.movement.amount) !== sign) continue;
        if (!sharesInformative(mSet, p.set)) continue;
        const sim = Math.max(cosine(mVec, p.v), jaccard(mSet, p.set));
        if (sim < 0.55) continue;
        const k = counterKey(p.entry.counter!);
        const v = votes.get(k);
        if (!v || sim > v.sim) votes.set(k, { sim, n: (v?.n || 0) + 1, p });
        else v.n++;
      }
      for (const { sim, n, p } of votes.values()) {
        add({
          counter: p.entry.counter!,
          description: adaptDescription(p.entry.description, p.entry.date, m.date, m.description),
          score: 0.9 * sim,
          confidence: 'media',
          reason: `En este extracto, ${n === 1 ? 'un movimiento parecido ya está' : `${n} movimientos parecidos ya están`} en BC así`,
        });
      }
    }

    // c) Histórico de BC: vecinos más parecidos por concepto, con el mismo signo
    {
      const neigh: Array<{ sim: number; h: HistItem }> = [];
      for (const h of this.hist) {
        if (Math.sign(h.e.amount) !== sign) continue;
        if (!sharesInformative(mSet, h.set)) continue;
        let sim = Math.max(cosine(mVec, h.v), jaccard(mSet, h.set) * 0.9);
        if (sim < 0.3) continue;
        if (h.e.fromCompany) sim *= 0.9;
        else if (h.e.bankNo === this.input.bankNo) sim *= 1.05;
        if (cents(h.e.amount) === cents(m.amount)) sim *= 1.1;
        neigh.push({ sim: Math.min(sim, 1), h });
      }
      neigh.sort((a, b) => b.sim - a.sim);
      const top = neigh.slice(0, 12);
      const total = top.reduce((s, x) => s + x.sim, 0) || 1;
      const agg = new Map<string, { w: number; n: number; best: (typeof top)[number] }>();
      for (const x of top) {
        const k = counterKey(x.h.e.counter!);
        const a = agg.get(k);
        if (!a) agg.set(k, { w: x.sim, n: 1, best: x });
        else {
          a.w += x.sim;
          a.n++;
        }
      }
      for (const { w, n, best } of agg.values()) {
        const share = w / total;
        add({
          counter: best.h.e.counter!,
          description: adaptDescription(best.h.e.description, best.h.e.date, m.date, m.description),
          score: 0.85 * best.sim * (0.55 + 0.45 * share),
          confidence: 'media',
          reason: `Parecido a ${n === 1 ? `«${best.h.e.description}» (${best.h.e.date})` : `${n} movimientos de BC como «${best.h.e.description}»`}${best.h.e.fromCompany ? ` en ${best.h.e.fromCompany}` : ''}`,
        });
      }
    }

    // d) Nombre de proveedor/cliente/banco dentro del concepto del banco
    const namedParties: Party[] = [];
    for (const { p, toks } of this.partyIdx) {
      const hit = toks.filter((t) => mSet.has(t)).length;
      const ok = toks.length === 1 ? hit === 1 && toks[0].length >= 4 : hit >= Math.max(2, Math.ceil(toks.length * 0.75));
      if (!ok) continue;
      namedParties.push(p);
      if (p.type === 'Employee') continue;
      // El sentido tiene que encajar: a un proveedor se le paga, de un cliente se cobra
      const fits = p.type === 'Bank Account' || (p.type === 'Vendor' ? sign < 0 : sign > 0);
      add({
        counter: { type: p.type, no: p.no, name: p.name },
        description: cleanBankText(`${sign < 0 ? 'PAG.' : 'COBR.'} ${p.name}`),
        score: (fits ? 0.72 : 0.45) * (hit / toks.length),
        confidence: 'media',
        reason: `El concepto menciona a ${p.name}`,
      });
    }

    // e) Facturas pendientes con el mismo importe (si además coincide el nombre, casi seguro)
    {
      // Mismo signo que en el banco: pago de 100 (−100) ↔ factura de proveedor con pendiente −100;
      // cobro de 100 (+100) ↔ factura de cliente con pendiente +100
      const target = cents(m.amount);
      const normDesc = normText(m.description);
      const same = this.input.openDocs
        .filter((d) => cents(d.remaining) === target && (sign < 0 ? d.partyType === 'Vendor' : d.partyType === 'Customer'))
        .filter((d) => !usedDocs?.has(openDocKey(d)))
        .sort((a, b) => a.date.localeCompare(b.date) || a.documentNo.localeCompare(b.documentNo));
      const mentionsDoc = (d: OpenDoc) => {
        const ext = d.externalDocNo ? normText(d.externalDocNo) : '';
        const doc = d.documentNo ? normText(d.documentNo) : '';
        return (ext.length >= 4 && normDesc.includes(ext)) || (doc.length >= 4 && normDesc.includes(doc));
      };
      // Agrupar por tercero para no machacar la mejor factura de un mismo tercero con otra
      const bestByParty = new Map<string, { d: OpenDoc; docInText: boolean; named: boolean }>();
      for (const d of same) {
        const k = `${d.partyType}|${d.partyNo}`;
        const docInText = mentionsDoc(d);
        const named = namedParties.some((p) => p.type === d.partyType && p.no === d.partyNo);
        const prev = bestByParty.get(k);
        if (!prev || (docInText && !prev.docInText)) {
          bestByParty.set(k, { d, docInText, named });
        }
      }
      const unique = bestByParty.size === 1;
      for (const { d, docInText, named } of bestByParty.values()) {
        add({
          counter: { type: d.partyType, no: d.partyNo, name: d.partyName },
          description: (() => {
            const tpl = templateFor(this.input.profiles, d.partyType, d.partyNo);
            return (tpl && fillTemplate(tpl, d)) || cleanBankText(`${sign < 0 ? 'PAG.FRA.' : 'COBR.FRA.'}${d.externalDocNo || d.documentNo} ${d.partyName}`);
          })(),
          score: docInText ? 0.99 : named ? 0.97 : unique ? 0.6 : 0.4,
          confidence: 'media',
          reason: `Factura pendiente ${d.externalDocNo || d.documentNo} de ${d.partyName} por el mismo importe`,
          appliesTo: { documentType: d.documentType, documentNo: d.documentNo },
        });
      }
    }

    // f) Reglas básicas por concepto (plan de cuentas andorrano), solo como último recurso
    for (const r of BASE_RULES) {
      if (r.sign !== sign || !r.re.test(m.description)) continue;
      const acc = this.accountFor(r.prefixes, r.prefer);
      if (!acc) continue;
      add({
        counter: { type: 'G/L Account', no: acc.no, name: acc.name },
        description: cleanBankText(m.description),
        score: 0.42,
        confidence: 'baja',
        reason: `Regla general: «${r.label}» suele ir a la ${acc.no.slice(0, 3)}`,
      });
      break;
    }

    const list = [...cands.values()]
      .filter((s) => SUGGESTABLE.has(s.counter.type) && !(s.counter.type === 'Bank Account' && s.counter.no === this.input.bankNo))
      .map((s) => ({ ...s, counter: { ...s.counter, name: this.nameOf(s.counter) } }))
      .sort((a, b) => b.score - a.score);
    for (const s of list) {
      s.confidence = s.score >= 0.75 ? 'alta' : s.score >= 0.5 ? 'media' : 'baja';
      // Proveedor/cliente sugerido por otra vía: si tiene una factura pendiente por el mismo importe, se liquida
      if (s.counter.type === 'Vendor' || s.counter.type === 'Customer') this.applyLearned(m, s, usedDocs);
    }
    return list.slice(0, 4);
  }

  // Qué documento liquida, según lo que hace en BC este proveedor/cliente, y descripción como en BC
  private applyLearned(m: StatementMovement, s: Suggestion, usedDocs?: Set<string>) {
    const prof = this.input.profiles?.[`${s.counter.type}|${s.counter.no}`];
    const who = s.counter.type === 'Vendor' ? 'este proveedor' : 'este cliente';
    const normDesc = normText(m.description);
    const docs = this.input.openDocs
      .filter((d) => d.partyType === s.counter.type && d.partyNo === s.counter.no && Math.sign(d.remaining) === Math.sign(m.amount))
      .filter((d) => !usedDocs?.has(openDocKey(d)))
      .sort((a, b) => a.date.localeCompare(b.date) || a.documentNo.localeCompare(b.documentNo));
    const note = (t: string) => {
      if (!s.reason.includes(t)) s.reason = `${s.reason} · ${t}`;
    };
    const share = (k: number) => (prof && prof.n >= 3 ? k / prof.n : 0);
    if (s.appliesTo && usedDocs?.has(openDocKey({ partyType: s.counter.type, partyNo: s.counter.no, ...s.appliesTo }))) {
      s.appliesTo = undefined;
    }
    if (!s.appliesTo) {
      const exact = docs.filter((d) => cents(d.remaining) === cents(m.amount));
      const bigger = docs.filter((d) => /invoice|credit/i.test(d.documentType) && Math.abs(d.remaining) > Math.abs(m.amount) + 0.005);
      const sub = docs.length >= 2 && docs.length <= 25 ? subsetSum(docs.map((d) => cents(d.remaining)), cents(m.amount), 2, 6) : null;
      if (exact.length >= 1) {
        // Si varias facturas tienen el mismo importe, priorizar la mencionada en el concepto; si no, la más antigua libre
        const mentioned = exact.find((d) => {
          const ext = d.externalDocNo ? normText(d.externalDocNo) : '';
          const doc = d.documentNo ? normText(d.documentNo) : '';
          return (ext.length >= 4 && normDesc.includes(ext)) || (doc.length >= 4 && normDesc.includes(doc));
        });
        const chosen = mentioned || exact[0];
        s.appliesTo = { documentType: chosen.documentType, documentNo: chosen.documentNo };
      } else if (prof && share(prof.partial) >= 0.5 && bigger.length) {
        s.appliesTo = { documentType: bigger[0].documentType, documentNo: bigger[0].documentNo };
        note(`En BC ${who} se liquida en parte contra una factura abierta (${prof.partial} de ${prof.n} veces): se propone la más antigua`);
      } else if (sub) {
        const list = sub.map((i) => docs[i].externalDocNo || docs[i].documentNo).join(' + ');
        note(
          `Coincide con la suma de ${sub.length} documentos pendientes (${list})${prof?.multi ? `; en BC ${who} ya ha liquidado varios a la vez ${prof.multi} veces` : ''}: en BC hay que liquidarlos juntos`
        );
      } else if (prof && share(prof.aCuenta) >= 0.5) {
        note(`En BC ${who} suele quedar a cuenta (${prof.aCuenta} de ${prof.n} veces)`);
      } else if (prof && share(prof.same) >= 0.5) {
        const amt = Math.abs(m.amount).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        note(`En BC ${who} se liquida factura a factura (${prof.same} de ${prof.n} veces), pero no hay ninguna pendiente de ${amt} €: puede que falte registrar la factura`);
      }
    }
    if (s.appliesTo) {
      const d = docs.find((x) => x.documentType === s.appliesTo!.documentType && x.documentNo === s.appliesTo!.documentNo);
      if (prof && prof.same >= 2 && d && cents(d.remaining) === cents(m.amount)) note(`En BC ${who} se liquida factura a factura (${prof.same} de ${prof.n} veces)`);
      const tpl = templateFor(this.input.profiles, s.counter.type, s.counter.no);
      const desc = tpl && d ? fillTemplate(tpl, d) : undefined;
      if (desc) s.description = desc;
    }
  }
}

// Nota para los movimientos que en BC se suelen registrar repartidos (remesas, nóminas...)
export function splitNote(m: StatementMovement, history: HistoryEntry[]): string | undefined {
  const mSet = new Set(tokens(m.description));
  const similar = history.filter((h) => h.splitCount && h.splitCount > 1 && Math.sign(h.amount) === Math.sign(m.amount) && jaccard(mSet, new Set(tokens(h.description))) >= 0.5);
  if (similar.length < 1) return undefined;
  const avg = Math.round(similar.reduce((s, h) => s + (h.splitCount || 0), 0) / similar.length);
  return `En BC, movimientos parecidos se repartieron entre ~${avg} contrapartidas (p. ej. «${similar[0].description}»). Revísalo antes de enviarlo.`;
}

// Actualiza las reglas aprendidas con lo que el usuario envía o con lo que ya estaba en BC
export function learnRules(
  rules: LearnedRule[],
  items: Array<{ bankNo: string; text: string; amount: number; counter: Counterpart; description?: string; confirmed: boolean; date: string; ref?: string }>,
  max = 3000
): LearnedRule[] {
  const out = rules.map((r) => ({ ...r }));
  for (const it of items) {
    const sig = signature(it.text);
    if (!sig) continue;
    const sign: 1 | -1 = it.amount >= 0 ? 1 : -1;
    const ex = out.find((r) => r.sig === sig && r.bankNo === it.bankNo && r.sign === sign && counterKey(r.counter) === counterKey(it.counter));
    if (ex) {
      // Un mismo movimiento de BC visto en dos importaciones no cuenta dos veces
      if (it.ref && ex.refs?.includes(it.ref)) continue;
      if (it.ref) ex.refs = [...(ex.refs || []), it.ref].slice(-30);
      ex.count++;
      ex.last = it.date > ex.last ? it.date : ex.last;
      ex.confirmed = ex.confirmed || it.confirmed;
      if (it.description && it.confirmed) ex.description = it.description;
    } else {
      out.push({ sig, bankNo: it.bankNo, sign, counter: it.counter, description: it.description, count: 1, confirmed: it.confirmed, last: it.date, refs: it.ref ? [it.ref] : undefined });
    }
  }
  out.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.last.localeCompare(a.last));
  return out.slice(0, max);
}
