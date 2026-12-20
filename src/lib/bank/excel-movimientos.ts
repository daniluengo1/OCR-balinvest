// Excel de ida y vuelta de «Extractos bancarios»: se descargan las sugerencias, se corrigen en bloque y
// se vuelve a subir. Cada fila es una línea del diario; un movimiento desglosado son varias filas con el
// mismo Id. Al importar solo cuentan las columnas azules y los movimientos por registrar.
import { escriureXlsx, lletra, type Cella, type Full } from '@/lib/informes/xlsx-write';
import { TYPE_LABEL, type CounterType, type PickerOptions } from '@/components/CounterpartPicker';
import type { AnalyzedMovement } from './engine';
import { DOC_LABEL, STATUS_LABEL, docKey, eur, fdate, fmtInputAmt, newSplitId, parseSplitAmt, porEnviar, r2, type DimInfo, type Dims, type DocRef, type Draft, type OpenDocLite, type SplitLine } from './extracto';

const ID = 'Id (no tocar)';
const COL = { enviar: 'Enviar', tipo: 'Tipo', no: 'Nº cuenta', importe: 'Importe línea', desc: 'Descripción', doc: 'Nº documento', liq: 'Liquida factura' };
const FIJAS = ['Fecha', 'Concepto del banco', 'Importe banco', 'Estado'];
const CAP = 4; // fila de cabeceras
const TIPOS = Object.entries(TYPE_LABEL) as Array<[CounterType, string]>;
const marca = (empresa: string, banco: string) => `Empresa: ${empresa} · Banco: ${banco}`;

export type DatosExcel = { empresa: string; banco: string; movimientos: AnalyzedMovement[]; drafts: Record<string, Draft>; options: PickerOptions; openDocs: OpenDocLite[]; dims: DimInfo[] };

const listas = (o: PickerOptions): Array<[CounterType, Array<{ no: string; name: string }>]> => [
  ['G/L Account', o.glAccounts],
  ['Vendor', o.vendors],
  ['Customer', o.customers],
  ['Bank Account', o.banks],
  ['Employee', o.employees || []],
];

/** Número de serie de Excel de una fecha AAAA-MM-DD. */
const serie = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400000) + 25569;

export function movimientosXlsx({ empresa, banco, movimientos, drafts, options, openDocs, dims }: DatosExcel): Uint8Array {
  const nombres = new Map(listas(options).flatMap(([t, l]) => l.map((x) => [`${TYPE_LABEL[t]}|${x.no}`, x.name] as const)));
  const cab = [...FIJAS, COL.enviar, COL.tipo, COL.no, 'Nombre', COL.importe, COL.desc, COL.doc, COL.liq, ...dims.map((d) => `Dim ${d.code}`), 'Confianza', 'Motivo de la sugerencia', ID];
  const editables = new Set<string>([...Object.values(COL), ...dims.map((d) => `Dim ${d.code}`)]);
  const at = (n: string) => cab.indexOf(n);
  const NUM = '#,##0.00';
  const files: Full['files'] = [
    { alt: 22, c: [{ v: `Movimientos del banco ${banco}`, s: { bold: true, size: 14, color: '2F406C' } }] },
    { c: [{ v: 'Cambia solo las columnas azules de los movimientos «Por registrar» y vuelve a subir el archivo en la app. Para repartir un movimiento en varias líneas, copia la fila entera (con su Id) y ajusta «Importe línea»: la suma tiene que dar el importe del banco.', s: { color: '52525B' } }] },
    { c: [{ v: marca(empresa, banco), s: { color: 'A1A1AA', size: 9 } }] },
    { alt: 30, c: cab.map((n) => ({ v: n, s: { bold: true, color: 'FFFFFF', fill: editables.has(n) ? '4F46E5' : '71717A', wrap: true } })) },
  ];
  for (const m of movimientos) {
    const d = drafts[m.id];
    const editable = m.status === 'pendiente' && d && !d.sent;
    const lineas: Array<{ type?: string; no?: string; importe: number; desc?: string; doc?: string; liq?: string; dims?: Dims }> = editable
      ? d.splits?.length
        ? d.splits.map((s) => ({ ...s, importe: parseSplitAmt(s.amount), desc: s.description, doc: s.documentNo, liq: s.appliesTo?.documentNo }))
        : [{ ...d, importe: m.amount, desc: d.description, doc: d.documentNo, liq: d.appliesTo?.documentNo }]
      : [{ type: d?.sent ? d.type : m.match?.counter?.type, no: d?.sent ? d.no : m.match?.counter?.no, importe: m.amount, desc: m.match?.description || d?.description, doc: m.match?.documentNo || d?.documentNo, dims: d?.dims }];
    for (const l of lineas) {
      const r = files.length + 1;
      const gris = editable ? undefined : { color: '71717A', fill: 'F4F4F5' };
      const tipo = l.type ? TYPE_LABEL[l.type as CounterType] || l.type : '';
      const txt = (v?: string, extra = {}): Cella => ({ v: v || '', s: { num: '@', ...gris, ...extra } });
      const c: Cella[] = [];
      c[0] = { v: serie(m.date), s: { num: 'dd/mm/yyyy', align: 'left', ...gris } };
      c[1] = txt(m.description);
      c[2] = { v: m.amount, s: { num: NUM, ...gris } };
      c[3] = txt(d?.sent ? 'Enviado al diario' : STATUS_LABEL[m.status]);
      c[at(COL.enviar)] = txt(editable ? (d.selected ? 'Sí' : 'No') : '');
      c[at(COL.tipo)] = txt(tipo);
      c[at(COL.no)] = txt(l.no);
      const nombre = nombres.get(`${tipo}|${l.no}`) || m.match?.counter?.name || '';
      // El nombre se recalcula al cambiar el tipo o la cuenta
      c[at('Nombre')] = editable ? { v: nombre, f: `IFERROR(INDEX(Cuentas!$D:$D,MATCH(${lletra(at(COL.tipo))}${r}&"|"&${lletra(at(COL.no))}${r},Cuentas!$A:$A,0)),"")`, s: { color: '52525B' } } : txt(nombre);
      c[at(COL.importe)] = { v: l.importe, s: { num: NUM, ...gris } };
      c[at(COL.desc)] = txt(l.desc);
      c[at(COL.doc)] = txt(l.doc);
      c[at(COL.liq)] = txt(l.liq);
      for (const x of dims) c[at(`Dim ${x.code}`)] = txt(l.dims?.[x.code]);
      c[at('Confianza')] = txt(editable ? m.suggestion?.confidence : '');
      c[at('Motivo de la sugerencia')] = txt(editable ? m.suggestion?.reason : '');
      c[at(ID)] = { v: m.id, s: { color: 'A1A1AA', size: 8, num: '@' } };
      files.push({ c });
    }
  }
  const fin = Math.max(files.length, CAP + 1);
  const rango = (n: string) => `${lletra(at(n))}${CAP + 1}:${lletra(at(n))}${fin}`;
  const ancho: Record<string, number> = { Fecha: 11, 'Concepto del banco': 46, 'Importe banco': 13, Estado: 14, [COL.enviar]: 8, [COL.tipo]: 11, [COL.no]: 14, Nombre: 30, [COL.importe]: 13, [COL.desc]: 40, [COL.doc]: 19, [COL.liq]: 19, Confianza: 11, 'Motivo de la sugerencia': 44, [ID]: 24 };

  const cabHoja = (xs: string[]) => ({ c: xs.map((v): Cella => ({ v, s: { bold: true, color: 'FFFFFF', fill: '2F406C' } })) });
  const cuentas: Full = {
    nom: 'Cuentas',
    amples: [26, 12, 16, 50],
    fixa: 'A2',
    files: [cabHoja(['Clave', 'Tipo', 'Nº cuenta', 'Nombre']), ...listas(options).flatMap(([t, l]) => l.map((x) => ({ c: [`${TYPE_LABEL[t]}|${x.no}`, TYPE_LABEL[t], x.no, x.name].map((v): Cella => ({ v, s: { num: '@' } })) })))],
  };
  const facturas: Full = {
    nom: 'Facturas pendientes',
    amples: [12, 16, 40, 13, 20, 22, 12, 14],
    fixa: 'A2',
    files: [
      cabHoja(['Tipo', 'Nº cuenta', 'Nombre', 'Documento', 'Nº documento', 'Nº externo', 'Fecha', 'Pendiente']),
      ...openDocs.map((d) => {
        const t = TYPE_LABEL[d.partyType];
        return { c: [...[t, d.partyNo, nombres.get(`${t}|${d.partyNo}`) || '', DOC_LABEL(d.documentType), d.documentNo, d.externalDocNo || ''].map((v): Cella => ({ v, s: { num: '@' } })), { v: d.date ? serie(d.date) : '', s: { num: 'dd/mm/yyyy', align: 'left' as const } }, { v: d.remaining, s: { num: NUM } }] };
      }),
    ],
  };
  const maxDim = Math.max(0, ...dims.map((d) => d.values.length));
  const hojaDims: Full = {
    nom: 'Dimensiones',
    amples: dims.flatMap(() => [18, 34]),
    fixa: 'A2',
    files: [cabHoja(dims.flatMap((d) => [`Dim ${d.code}`, d.name])), ...Array.from({ length: maxDim }, (_, i) => ({ c: dims.flatMap((d): Cella[] => [d.values[i]?.code, d.values[i]?.name].map((v) => ({ v: v || '', s: { num: '@' } }))) }))],
  };
  const principal: Full = {
    nom: 'Movimientos',
    amples: cab.map((n) => ancho[n] ?? 16),
    files,
    fixa: `C${CAP + 1}`,
    repeteix: `$${CAP}:$${CAP}`,
    filtre: `A${CAP}:${lletra(cab.length - 1)}${fin}`,
    moltes: true,
    llistes: [
      { rang: rango(COL.enviar), llista: '"Sí,No"' },
      { rang: rango(COL.tipo), llista: `"${TIPOS.map(([, n]) => n).join(',')}"` },
      ...dims.map((d, i) => ({ rang: rango(`Dim ${d.code}`), llista: `Dimensiones!$${lletra(i * 2)}$2:$${lletra(i * 2)}$${d.values.length + 1}` })),
    ],
  };
  return escriureXlsx([principal, cuentas, ...(openDocs.length ? [facturas] : []), ...(dims.length ? [hojaDims] : [])], []);
}

export type Cambio = { id: string; movimiento: AnalyzedMovement; que: string[]; draft: Draft };
export type ResultadoImport = { cambios: Cambio[]; errores: Array<{ fila: number; texto: string }>; iguales: number; noPendientes: number; ajenas: number };
type Fila = unknown[];

/** Posición de las cabeceras si las filas son las de este Excel. */
export function cabeceraMovimientos(filas: Fila[]): number {
  return filas.slice(0, 15).findIndex((f) => f.some((c) => String(c ?? '').trim() === ID));
}

const sinCeros = (s: string) => s.replace(/^0+(?=\d)/, '');
const plano = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();
const nombreLinea = (type: CounterType, no: string) => (no ? `${TYPE_LABEL[type]} ${no}` : 'sin cuenta');

/** Compara el Excel corregido con lo que hay en pantalla. No aplica nada: devuelve los cambios y lo que no se ha entendido. */
export function leeMovimientos(filas: Fila[], x: DatosExcel): ResultadoImport {
  const res: ResultadoImport = { cambios: [], errores: [], iguales: 0, noPendientes: 0, ajenas: 0 };
  const h = cabeceraMovimientos(filas);
  if (h < 0) throw new Error(`Este Excel no es el que se descarga desde esta pantalla: falta la columna «${ID}».`);
  const marcaFichero = filas.slice(0, h).flat().map((c) => String(c ?? '')).find((c) => /^Empresa: .* · Banco: /.test(c));
  if (marcaFichero && marcaFichero !== marca(x.empresa, x.banco)) throw new Error(`Este Excel es de otra conciliación (${marcaFichero}) y en pantalla está «${marca(x.empresa, x.banco)}».`);
  const cab = filas[h].map((c) => String(c ?? '').trim());
  const faltan = Object.values(COL).filter((n) => !cab.includes(n));
  if (faltan.length) throw new Error(`Al Excel le faltan columnas: ${faltan.join(', ')}.`);
  const celda = (f: Fila, n: string) => {
    const v = f[cab.indexOf(n)];
    return v === undefined || v === null ? '' : String(v).trim();
  };
  const movs = new Map(x.movimientos.map((m) => [m.id, m]));
  const grupos = new Map<string, Array<{ f: Fila; n: number }>>();
  filas.slice(h + 1).forEach((f, i) => {
    const n = h + i + 2;
    if (!f.some((c) => String(c ?? '').trim())) return;
    const id = celda(f, ID);
    if (!id) return void res.errores.push({ fila: n, texto: 'La fila no tiene Id. Para añadir una línea, copia entera la fila del movimiento.' });
    if (!movs.has(id)) return void res.ajenas++;
    grupos.set(id, [...(grupos.get(id) || []), { f, n }]);
  });

  for (const [id, g] of grupos) {
    const m = movs.get(id)!;
    const act = x.drafts[id];
    if (m.status !== 'pendiente' || !act || act.sent) {
      res.noPendientes++;
      continue;
    }
    const malas: ResultadoImport['errores'] = [];
    const notas: string[] = [];
    const objetivo = porEnviar(m, act);
    const lineas = g.map(({ f, n }, i): SplitLine => {
      const mal = (texto: string) => malas.push({ fila: n, texto });
      const previa: { type: CounterType; no: string; appliesTo?: DocRef } = act.splits?.[i] || act;
      const tTexto = celda(f, COL.tipo);
      const tipo = TIPOS.find(([, nom]) => plano(nom) === plano(tTexto))?.[0];
      let no = celda(f, COL.no);
      if (!tipo && (tTexto || no)) mal(tTexto ? `El tipo «${tTexto}» no existe. Usa ${TIPOS.map(([, n]) => n).join(', ')}.` : 'Falta el tipo de cuenta.');
      const type = tipo || previa.type;
      if (no && tipo) {
        const lista = listas(x.options).find(([t]) => t === tipo)![1];
        // Excel quita los ceros de delante si se escribe como número
        const ok = lista.find((o) => o.no.toLowerCase() === no.toLowerCase()) || lista.find((o) => /^\d+$/.test(no) && sinCeros(o.no) === sinCeros(no));
        if (!ok) mal(`${TYPE_LABEL[tipo]} ${no} no existe en ${x.empresa} o no se puede usar.`);
        no = ok?.no || no;
      }
      const crudo = f[cab.indexOf(COL.importe)];
      const importe = typeof crudo === 'number' ? r2(crudo) : celda(f, COL.importe) ? parseSplitAmt(celda(f, COL.importe)) : g.length === 1 ? objetivo : 0;
      if (Math.abs(importe) < 0.005) mal('El «Importe línea» está vacío o es 0.');
      const desc = celda(f, COL.desc);
      const doc = celda(f, COL.doc);
      if (desc.length > 100) notas.push('descripción recortada a 100 caracteres');
      if (doc.length > 20) mal(`El nº de documento «${doc}» pasa de 20 caracteres.`);
      const liq = celda(f, COL.liq);
      let appliesTo: DocRef | undefined;
      if (liq) {
        const cands = x.openDocs.filter((d) => d.partyType === type && d.partyNo === no && Math.sign(d.remaining) === Math.sign(importe) && [d.documentNo, d.externalDocNo].some((z) => z && plano(z) === plano(liq)));
        const d = cands.find((z) => Math.abs(z.remaining - importe) < 0.005) || cands[0];
        if (d) appliesTo = { documentType: d.documentType, documentNo: d.documentNo };
        else if (previa.appliesTo?.documentNo === liq && (previa.type !== type || previa.no !== no)) notas.push(`ya no liquida ${liq}, que era de ${nombreLinea(previa.type, previa.no)}`);
        else mal(`${liq} no está pendiente en BC para ${nombreLinea(type, no)} (o es del signo contrario).`);
      }
      const dims: Dims = {};
      for (const d of x.dims) {
        const v = celda(f, `Dim ${d.code}`);
        if (!v) continue;
        const ok = d.values.find((z) => plano(z.code) === plano(v)) || d.values.find((z) => plano(z.name) === plano(v));
        if (ok) dims[d.code] = ok.code;
        else mal(`El valor «${v}» no existe en la dimensión ${d.name}.`);
      }
      return { id: act.splits?.[i]?.id || newSplitId(), type, no, amount: fmtInputAmt(importe), description: desc.slice(0, 100), documentNo: doc, appliesTo, ...(Object.keys(dims).length ? { dims } : {}), ...(act.splits?.[i]?.nota ? { nota: act.splits[i].nota } : {}) };
    });
    const suma = r2(lineas.reduce((a, l) => a + parseSplitAmt(l.amount), 0));
    if (!malas.length && Math.abs(suma - objetivo) >= 0.005)
      malas.push({ fila: g[0].n, texto: `${g.length > 1 ? `Las ${g.length} filas del movimiento suman` : 'El «Importe línea» es'} ${eur(suma)} y ${act.enviado ? 'quedan por enviar' : 'el banco dice'} ${eur(objetivo)}. Para repartirlo, añade filas con el mismo Id hasta que cuadre.` });
    if (malas.length) {
      res.errores.push(...malas);
      continue;
    }
    const selected = g.some(({ f }) => /^(s[ií]?|yes|y|x|1|true|verdadero)$/i.test(celda(f, COL.enviar)));
    const [l0] = lineas;
    const draft: Draft =
      lineas.length > 1 || act.enviado
        ? { ...act, selected, splits: lineas }
        : { ...act, selected, splits: undefined, type: l0.type, no: l0.no, description: l0.description, documentNo: l0.documentNo, appliesTo: l0.appliesTo, dims: l0.dims };
    const que = [...diferencias(act, draft, m), ...notas];
    if (!que.length) res.iguales++;
    else res.cambios.push({ id, movimiento: m, que, draft: { ...draft, editado: true, aviso: undefined, error: undefined } });
  }
  res.errores.sort((a, b) => a.fila - b.fila);
  return res;
}

function diferencias(a: Draft, b: Draft, m: AnalyzedMovement): string[] {
  const out: string[] = [];
  type L = Omit<SplitLine, 'id'>;
  const filas = (d: Draft): L[] => (d.splits?.length ? d.splits : [{ type: d.type, no: d.no, amount: fmtInputAmt(m.amount), description: d.description, documentNo: d.documentNo, appliesTo: d.appliesTo, dims: d.dims }]);
  const [xs, ys] = [filas(a), filas(b)];
  if (a.selected !== b.selected) out.push(b.selected ? 'se marca para enviar' : 'se desmarca');
  if (xs.length !== ys.length) return [...out, ys.length > 1 ? `desglose en ${ys.length} líneas` : 'vuelve a una sola línea'];
  const campo = (nombre: string, f: (l: L) => string) => {
    const cambian = ys.filter((y, i) => f(y) !== f(xs[i]));
    if (!cambian.length) return;
    const i = ys.indexOf(cambian[0]);
    out.push(cambian.length === 1 ? `${nombre}: ${f(xs[i]) || '—'} → ${f(cambian[0]) || '—'}` : `${nombre} en ${cambian.length} líneas`);
  };
  campo('cuenta', (l) => (l.no ? nombreLinea(l.type, l.no) : ''));
  campo('importe', (l) => eur(parseSplitAmt(l.amount)));
  campo('descripción', (l) => l.description);
  campo('nº documento', (l) => l.documentNo);
  campo('liquida', (l) => l.appliesTo?.documentNo || '');
  campo('dimensiones', (l) => Object.entries(l.dims || {}).filter(([, v]) => v).sort().map(([c, v]) => `${c} ${v}`).join(', '));
  return out;
}

/** Filas para el PDF (una por línea del diario), ya como texto. */
export type FilaPdf = { fecha: string; concepto: string; importe: number | null; estado: string; cuenta: string; linea: number | null; detalle: string; liquida: string };
export function filasPdf({ movimientos, drafts, options }: DatosExcel): FilaPdf[] {
  const nombres = new Map<string, string>(listas(options).flatMap(([t, l]) => l.map((x) => [`${t}|${x.no}`, x.name] as const)));
  const cuenta = (t?: string, no?: string, name?: string) => (no ? `${TYPE_LABEL[t as CounterType] || t} ${no} ${name || nombres.get(`${t}|${no}`) || ''}`.trim() : '');
  const detalle = (desc: string, doc: string, dims?: Dims) => [desc, doc, ...Object.entries(dims || {}).filter(([, v]) => v).map(([c, v]) => `${c}: ${v}`)].filter(Boolean).join(' · ');
  return movimientos.flatMap((m): FilaPdf[] => {
    const d = drafts[m.id];
    const base = { fecha: fdate(m.date), concepto: m.description, importe: m.amount, estado: d?.sent ? 'Enviado al diario' : STATUS_LABEL[m.status] };
    if (m.status !== 'pendiente' || !d)
      return [{ ...base, cuenta: cuenta(m.match?.counter?.type, m.match?.counter?.no, m.match?.counter?.name), linea: null, detalle: detalle(m.match?.description || '', m.match?.documentNo || ''), liquida: (m.match?.applied || []).flatMap((a) => a.docs.map((z) => z.documentNo)).slice(0, 6).join(', ') }];
    if (!d.splits?.length) return [{ ...base, cuenta: cuenta(d.type, d.no), linea: null, detalle: detalle(d.description, d.documentNo, d.dims), liquida: d.appliesTo?.documentNo || '' }];
    return d.splits.map((s, i) => ({ ...(i ? { fecha: '', concepto: '', importe: null, estado: '' } : base), cuenta: cuenta(s.type, s.no), linea: parseSplitAmt(s.amount), detalle: detalle(s.description, s.documentNo, s.dims), liquida: s.appliesTo?.documentNo || '' }));
  });
}
