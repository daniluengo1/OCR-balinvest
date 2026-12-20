// Convierte las operaciones de una remesa en líneas del diario: busca el cliente o proveedor y la factura.
import type { CounterType, PickerOptions } from '@/components/CounterpartPicker';
import { normText, tokens, type AnalyzedMovement } from './engine';
import { LIQUIDABLE, docKey, fmtInputAmt, newSplitId, porEnviar, r2, type Draft, type OpenDocLite, type SplitLine } from './extracto';
import type { LineaRemesa, Remesa } from './remesa';

export type LineaCasada = { linea: LineaRemesa; type: CounterType; no: string; doc?: OpenDocLite; como: string; segura: boolean };

const mismo = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** Parecido entre dos nombres (0 a 1): palabras en común sobre las del más corto, con prefijos por si el banco recorta. */
function parecido(a: string, b: string): number {
  const [x, y] = [[...new Set(tokens(a))], [...new Set(tokens(b))]];
  if (!x.length || !y.length) return 0;
  const [corto, largo] = x.length <= y.length ? [x, y] : [y, x];
  const hay = corto.filter((t) => largo.some((u) => u === t || (Math.min(t.length, u.length) >= 4 && (u.startsWith(t) || t.startsWith(u))))).length;
  // Una sola palabra en común de un nombre largo no basta («PEREZ»)
  const puntos = hay / corto.length;
  return corto.length === 1 && largo.length > 2 ? puntos * 0.7 : puntos - Math.min(0.15, (largo.length - corto.length) * 0.03);
}

export function casaRemesa(lineas: LineaRemesa[], signo: 1 | -1, o: PickerOptions, openDocs: OpenDocLite[], usadas: Set<string> = new Set()): LineaCasada[] {
  const type: CounterType = signo < 0 ? 'Vendor' : 'Customer';
  const partes = type === 'Vendor' ? o.vendors : o.customers;
  const docs = openDocs.filter((d) => d.partyType === type && LIQUIDABLE.test(d.documentType));
  const usados = new Set(usadas);
  const k = (d: OpenDocLite) => docKey(d.partyType, d.partyNo, d);
  const toma = (d?: OpenDocLite) => {
    if (d) usados.add(k(d));
    return d;
  };
  const nombreDe = new Map(partes.map((p) => [p.no, p.name]));
  return lineas.map((linea): LineaCasada => {
    const importe = r2(linea.importe * signo);
    const libres = docs.filter((d) => !usados.has(k(d)) && Math.sign(d.remaining) === Math.sign(importe));
    const texto = ` ${normText(linea.texto)} `;
    const citada = (n?: string) => {
      const z = normText(n || '');
      return z.length >= 4 && /\d/.test(z) && texto.includes(` ${z} `);
    };
    const porNombre = linea.nombre
      ? partes.map((p) => ({ p, s: parecido(linea.nombre, p.name) })).filter((x) => x.s >= 0.6).sort((a, b) => b.s - a.s)
      : [];
    const unico = porNombre.length && (porNombre.length === 1 || porNombre[0].s - porNombre[1].s >= 0.05) ? porNombre[0] : undefined;

    // 1. La factura citada en el texto (el nombre tiene que ser compatible)
    const citadas = libres.filter((d) => citada(d.documentNo) || citada(d.externalDocNo));
    const compat = citadas.filter((d) => !linea.nombre || parecido(linea.nombre, nombreDe.get(d.partyNo) || '') >= 0.5);
    const doc1 = compat.find((d) => mismo(d.remaining, importe)) || (compat.length === 1 ? compat[0] : undefined);
    if (doc1) return { linea, type, no: doc1.partyNo, doc: toma(doc1), como: mismo(doc1.remaining, importe) ? 'Por nº de factura e importe' : 'Por nº de factura; el importe no coincide', segura: mismo(doc1.remaining, importe) };

    // 2. El cliente o proveedor por su nombre y, si tiene una sola factura de ese importe, esa
    if (unico) {
      const suyas = libres.filter((d) => d.partyNo === unico.p.no && mismo(d.remaining, importe));
      const doc = suyas.length === 1 ? toma(suyas[0]) : undefined;
      return { linea, type, no: unico.p.no, doc, como: doc ? 'Por nombre e importe' : suyas.length > 1 ? `Por nombre; tiene ${suyas.length} facturas de este importe, elige cuál` : 'Por nombre; sin factura de este importe', segura: Boolean(doc) && unico.s >= 0.8 };
    }
    if (porNombre.length > 1) return { linea, type, no: '', como: `Hay ${porNombre.length} nombres parecidos: elige uno`, segura: false };

    // 3. Solo por importe, y solo si no se ha podido leer el nombre
    const iguales = linea.nombre ? [] : libres.filter((d) => mismo(d.remaining, importe));
    if (iguales.length === 1) return { linea, type, no: iguales[0].partyNo, doc: toma(iguales[0]), como: 'Solo por el importe: compruébalo', segura: false };
    return { linea, type, no: '', como: linea.nombre ? `${type === 'Vendor' ? 'Proveedor' : 'Cliente'} no encontrado en BC` : 'Sin nombre en el PDF: elige la cuenta', segura: false };
  });
}

/** Movimientos por registrar que pueden ser esta remesa, el mejor primero. */
export function movimientosDeRemesa(r: Remesa, movs: AnalyzedMovement[], drafts: Record<string, Draft>): AnalyzedMovement[] {
  const total = r.total ?? r.suma;
  const dias = (m: AnalyzedMovement) => (r.fecha ? Math.abs(Date.parse(m.date) - Date.parse(r.fecha)) / 86400000 : 0);
  const signo = r.tipo === 'cobro' ? 1 : r.tipo === 'pago' ? -1 : 0;
  return movs
    .filter((m) => m.status === 'pendiente' && drafts[m.id] && !drafts[m.id].sent && mismo(Math.abs(porEnviar(m, drafts[m.id])), total))
    .sort((a, b) => Number(Math.sign(b.amount) === signo) - Number(Math.sign(a.amount) === signo) || dias(a) - dias(b));
}

/** El desglose del movimiento con una línea por operación; si no cuadra con el banco, añade la diferencia para que se le ponga cuenta. */
export function desgloseRemesa(m: AnalyzedMovement, d: Draft, casadas: LineaCasada[], fichero: string): Draft {
  const signo = m.amount < 0 ? -1 : 1;
  const splits: SplitLine[] = casadas.map((c) => ({
    id: newSplitId(),
    type: c.type,
    no: c.no,
    amount: fmtInputAmt(c.linea.importe * signo),
    description: (c.doc?.applyDescription || [c.linea.nombre, c.linea.referencia].filter(Boolean).join(' · ') || d.description).slice(0, 100),
    documentNo: d.documentNo,
    appliesTo: c.doc ? { documentType: c.doc.documentType, documentNo: c.doc.documentNo } : undefined,
    dims: d.dims,
    nota: `${c.linea.nombre || 'Sin nombre'}${c.linea.referencia ? ` · ${c.linea.referencia}` : ''} — ${c.como}`,
  }));
  const resto = r2(porEnviar(m, d) - casadas.reduce((a, c) => a + r2(c.linea.importe * signo), 0));
  if (Math.abs(resto) >= 0.005)
    splits.push({ id: newSplitId(), type: 'G/L Account', no: '', amount: fmtInputAmt(resto), description: 'Diferencia de la remesa (comisión o gastos)', documentNo: d.documentNo, dims: d.dims, nota: 'Diferencia entre el banco y la suma de la remesa: ponle cuenta' });
  const aviso = `Desglosado con la remesa ${fichero}`;
  if (splits.length === 1 && !d.enviado) {
    const [u] = splits;
    return { ...d, type: u.type, no: u.no, description: u.description, appliesTo: u.appliesTo, splits: undefined, selected: true, editado: true, aviso, error: undefined };
  }
  return { ...d, splits, selected: true, editado: true, aviso, error: undefined };
}
