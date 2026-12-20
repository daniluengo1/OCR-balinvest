// Tipos y utilidades de la pantalla «Extractos bancarios» que comparten la tabla, el guardado de la
// conciliación en curso, el Excel de ida y vuelta y las remesas. Sin dependencias de servidor.
import type { CounterType, PickerOptions } from '@/components/CounterpartPicker';
import type { AnalyzedMovement } from './engine';

export type DocRef = { documentType: string; documentNo: string };
/** Dimensiones elegidas: código de la dimensión → código del valor. Vacío = lo que BC ponga por defecto. */
export type Dims = Record<string, string>;
export type DimInfo = { code: string; name: string; values: Array<{ code: string; name: string }> };

export type SplitLine = {
  id: string;
  type: CounterType;
  no: string;
  amount: string; // importe editable con signo del movimiento (ej. -250,00)
  description: string;
  documentNo: string;
  appliesTo?: DocRef;
  dims?: Dims;
  nota?: string; // de dónde sale la línea si viene de una remesa
};

export type SentLineResult = {
  lineNumber?: number;
  type?: CounterType;
  no?: string;
  amount?: number;
  documentType?: string;
  appliedDocType?: string;
  appliedDocNo?: string;
  warning?: string;
};

export type Draft = {
  selected: boolean;
  type: CounterType;
  no: string;
  description: string;
  documentNo: string;
  appliesTo?: DocRef;
  dims?: Dims;
  splits?: SplitLine[];
  sent?: SentLineResult & { lines?: SentLineResult[] };
  /** Parte del movimiento que ya está en el diario (un desglose del que fallaron algunas líneas). */
  enviado?: number;
  error?: string;
  /** Aviso al recuperar la conciliación (p. ej. la factura elegida ya no está pendiente). */
  aviso?: string;
  /** La ha tocado el usuario: al recuperar la conciliación manda sobre la sugerencia. */
  editado?: boolean;
};

export type OpenDocLite = { partyType: 'Vendor' | 'Customer'; partyNo: string; documentType: string; documentNo: string; externalDocNo?: string; date: string; remaining: number; applyDescription?: string };

/** Importe escrito a mano («1.234,56», «1234.56», «-250 €») redondeado a céntimos. */
export const parseSplitAmt = (raw: string): number => {
  const s = String(raw || '').trim().replace(/[€\s]/g, '');
  if (!s) return 0;
  const normalized = s.includes(',') && s.includes('.')
    ? s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
    : s.includes(',')
      ? s.replace(',', '.')
      : s;
  const n = parseFloat(normalized);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

export const r2 = (n: number) => Math.round(n * 100) / 100;
export const fmtInputAmt = (n: number): string => r2(n).toFixed(2).replace('.', ',');
export const newSplitId = () => `sp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
export const eur = (n: number) => n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fdate = (d?: string) => (d ? d.split('-').reverse().join('/') : '');
export const docNoFor = (bankNo: string, date: string) => `${bankNo}-${date.slice(2).replace(/-/g, '')}`.slice(0, 20);
export const docKey = (type: string, no: string, d: DocRef) => `${type}|${no}|${d.documentType}|${d.documentNo}`;

export const LIQUIDABLE = /invoice|credit|payment|refund|factura|abono|pago|reembolso/i;

export const DOC_LABEL = (t: string) =>
  /invoice|factura/i.test(t) ? 'Factura' : /credit|abono/i.test(t) ? 'Abono' : /refund|reembolso/i.test(t) ? 'Devolución' : /payment|pago/i.test(t) ? 'Pago' : t || 'Movimiento';

export const STATUS_LABEL: Record<AnalyzedMovement['status'], string> = { pendiente: 'Por registrar', registrado: 'Ya en BC', en_diario: 'En el diario', cerrado: 'Cerrada' };

/** Factura pendiente del proveedor/cliente por el mismo importe (evita repetir una ya asignada en otra línea). */
export function exactDoc(docs: OpenDocLite[], type: string, no: string, amount: number, usedKeys?: Set<string>) {
  const same = docs
    .filter((d) => d.partyType === type && d.partyNo === no && LIQUIDABLE.test(d.documentType) && Math.round(d.remaining * 100) === Math.round(amount * 100))
    .sort((a, b) => a.date.localeCompare(b.date) || a.documentNo.localeCompare(b.documentNo));
  const free = usedKeys ? same.filter((d) => !usedKeys.has(docKey(d.partyType, d.partyNo, d))) : same;
  return free[0];
}

export function draftFrom(m: AnalyzedMovement, bankNo: string, o: PickerOptions): Draft {
  const s = m.suggestion;
  // Sin sugerencia: proveedor (pagos) o cliente (cobros) si la empresa tiene; si no, cuenta contable
  const party: CounterType = m.amount < 0 ? 'Vendor' : 'Customer';
  const hasParty = (party === 'Vendor' ? o.vendors : o.customers).length > 0;
  const type = (s?.counter.type as CounterType) || (hasParty ? party : 'G/L Account');
  return {
    // No se marcan los que se anulan con otro movimiento (recibo y su devolución)
    selected: Boolean(s && s.confidence !== 'baja') && !m.note?.startsWith('Se anula'),
    type,
    no: s?.counter.no || '',
    description: (s?.description || m.description).slice(0, 100),
    documentNo: docNoFor(bankNo, m.date),
    appliesTo: s?.appliesTo,
  };
}

/** Lo que falta por repartir de un movimiento: su importe menos lo que ya está en el diario. */
export const porEnviar = (m: { amount: number }, d?: Draft) => r2(m.amount - (d?.enviado || 0));

/** Dimensiones con un valor que no existe en BC. */
export const dimsMal = (dims: Dims | undefined, lista: DimInfo[]) =>
  Object.entries(dims || {}).filter(([c, v]) => v && !lista.find((d) => d.code === c)?.values.some((x) => x.code === v)).map(([c]) => c);

/**
 * Al recuperar una conciliación guardada: lo que el usuario había tocado se conserva, y lo demás sale de
 * las sugerencias recién calculadas. Lo que entretanto cambió en BC se avisa en la propia línea.
 */
export function recuperaDrafts(movs: AnalyzedMovement[], nuevos: Record<string, Draft>, guardados: Record<string, Draft>, openDocs: OpenDocLite[]): Record<string, Draft> {
  const abiertos = new Set(openDocs.map((d) => docKey(d.partyType, d.partyNo, d)));
  const out = { ...nuevos };
  for (const m of movs) {
    const g = guardados[m.id];
    if (m.status !== 'pendiente' || !g || (!g.editado && !g.sent && !g.enviado)) continue;
    if (g.sent) {
      out[m.id] = { ...g, selected: false, aviso: 'Se envió al diario, pero ahora BC no lo encuentra ni en el diario ni registrado. Compruébalo antes de volver a enviarlo.' };
      continue;
    }
    const cerradas: string[] = [];
    const limpia = <T extends { type: string; no: string; appliesTo?: DocRef }>(x: T): T => {
      if (!x.appliesTo || abiertos.has(docKey(x.type, x.no, x.appliesTo))) return x;
      cerradas.push(x.appliesTo.documentNo);
      return { ...x, appliesTo: undefined };
    };
    const d = limpia({ ...g, splits: g.splits?.map(limpia) });
    out[m.id] = { ...d, aviso: cerradas.length ? `${cerradas.join(', ')} ya no está pendiente en BC: se ha quitado la liquidación.` : undefined };
  }
  return out;
}
