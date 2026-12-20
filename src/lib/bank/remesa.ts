// Lector genérico de remesas en PDF (recibos, transferencias, nóminas, confirming…). No depende del
// banco: trabaja con la posición del texto en la página y decide qué importes son los del detalle
// buscando los que suman el total. Lo que no encuentra lo declara en `campos`; nunca lo inventa.

export type Trozo = { t: string; x: number; x2: number };
/** Fila de texto de una página, con sus trozos de izquierda a derecha. `y` crece hacia abajo. */
export type FilaTexto = { p: number; y: number; c: Trozo[] };

export type LineaRemesa = { nombre: string; referencia: string; iban?: string; importe: number; /** Todo el texto de la operación, para buscar nº de factura. */ texto: string };
export type CampoId = 'total' | 'fecha' | 'tipo' | 'nombre' | 'importe' | 'referencia';
export type Campo = { id: CampoId; nombre: string; ok: boolean; detalle: string };
export type Remesa = {
  tipo?: 'cobro' | 'pago';
  fecha?: string; // AAAA-MM-DD
  total?: number;
  operaciones?: number; // las que dice el documento
  lineas: LineaRemesa[];
  suma: number;
  campos: Campo[];
  metodo: 'texto' | 'ocr' | 'ia';
};

/** Campos clave: los que hay que poder leer en toda remesa. El IBAN y el nº de operaciones son opcionales. */
export const CAMPOS: Array<{ id: CampoId; nombre: string }> = [
  { id: 'total', nombre: 'Importe total de la remesa' },
  { id: 'fecha', nombre: 'Fecha de cargo o abono' },
  { id: 'tipo', nombre: 'Si son cobros o pagos' },
  { id: 'nombre', nombre: 'Nombre del cliente o proveedor de cada operación' },
  { id: 'importe', nombre: 'Importe de cada operación' },
  { id: 'referencia', nombre: 'Concepto, referencia o nº de factura de cada operación' },
];

const r2 = (n: number) => Math.round(n * 100) / 100;
const cts = (n: number) => Math.round(n * 100);
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

// ---------- Fichas: cada trozo se separa en IBAN, fechas, importes y texto ----------

type Ficha = { k: 'iban' | 'fecha' | 'imp' | 'txt'; t: string; x: number; x2: number; v?: number };
type Fila = { p: number; y: number; f: Ficha[]; txt: string };

const LARGO_IBAN: Record<string, number> = { ES: 24, AD: 24, FR: 27, MC: 27, PT: 25, DE: 22, IT: 27, GB: 22, BE: 16, NL: 18, LU: 20, CH: 21, IE: 22, AT: 20, PL: 28 };
const MESES: Array<[RegExp, number]> = [
  [/^(ene|gen|jan)/, 1], [/^(feb|fev)/, 2], [/^mar/, 3], [/^(abr|apr|avr)/, 4], [/^(may|mai)/, 5], [/^(jun|juin)/, 6],
  [/^(jul|juil)/, 7], [/^(ago|aug|aou)/, 8], [/^(sep|set)/, 9], [/^oct|^okt/, 10], [/^nov/, 11], [/^(dic|des|dec)/, 12],
];
const FECHA = /(?<![\d.,/-])(?:(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})|(\d{4})-(\d{2})-(\d{2})|(\d{1,2})(?:\s+de|\s+d[’']|\s*-)?\s*([a-zç]{3,10})\.?(?:\s+de[l]?|\s*-)?\s*(\d{4}))(?![\d/])/gi;
const IMPORTE = /(?<![\d.,/\w-])([-+−]\s?)?((?:\d{1,3}(?:[.'\u00a0\u202f]\d{3})+|\d+),\d{2}|(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}|\d{1,3}(?:\.\d{3})*(?=\s?(?:€|EUR\b)))(?![\d%/]|[.,]\d|\s?%)(-)?/g;

const fechaIso = (m: RegExpMatchArray): string | null => {
  let [d, mes, a] = [0, 0, 0];
  if (m[4]) [a, mes, d] = [+m[4], +m[5], +m[6]];
  else if (m[7]) {
    const n = norm(m[8]);
    [d, mes, a] = [+m[7], MESES.find(([re]) => re.test(n))?.[1] || 0, +m[9]];
  } else [d, mes, a] = [+m[1], +m[2], +m[3] < 100 ? 2000 + +m[3] : +m[3]];
  if (d < 1 || d > 31 || mes < 1 || mes > 12 || a < 2000 || a > 2100) return null;
  return `${a}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

const valor = (s: string): number => {
  const z = s.replace(/['\u00a0\u202f\s]/g, '');
  if (/,\d{2}$/.test(z)) return +z.replace(/\./g, '').replace(',', '.');
  if (/\.\d{2}$/.test(z)) return +z.replace(/,/g, '');
  return +z.replace(/\./g, '');
};

/** Tramos [inicio, fin) de las cuentas bancarias (también enmascaradas con * o X) dentro de un texto. */
function cuentas(t: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of t.matchAll(/(?<![A-Z0-9])([A-Z]{2})(\d{2}|\*\*)(?=[\s-]?[A-Z0-9*•])/g)) {
    const largo = LARGO_IBAN[m[1]];
    if (!largo || (out.length && m.index < out[out.length - 1][1])) continue;
    let n = 0;
    let i = m.index;
    for (; i < t.length && n < largo; i++) {
      if (/[A-Z0-9*•]/.test(t[i])) n++;
      else if (!/[\s-]/.test(t[i])) break;
    }
    if (n === largo) out.push([m.index, i]);
  }
  for (const m of t.matchAll(/(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{2}[\s-]?\d{10}(?!\d)/g)) if (!out.some(([a, b]) => m.index < b && a < m.index + m[0].length)) out.push([m.index, m.index + m[0].length]);
  return out;
}

function fichas(c: Trozo): Ficha[] {
  const t = c.t;
  const marcas: Array<{ a: number; b: number; k: Ficha['k']; v?: number; t?: string }> = cuentas(t).map(([a, b]) => ({ a, b, k: 'iban' as const }));
  const libre = (a: number, b: number) => !marcas.some((m) => a < m.b && m.a < b);
  for (const m of t.matchAll(FECHA)) {
    const iso = fechaIso(m);
    if (iso && libre(m.index, m.index + m[0].length)) marcas.push({ a: m.index, b: m.index + m[0].length, k: 'fecha', t: iso });
  }
  for (const m of t.matchAll(IMPORTE)) {
    const [a, b] = [m.index, m.index + m[0].length];
    if (!libre(a, b)) continue;
    const neg = Boolean(m[3] || (m[1] && !m[1].startsWith('+')));
    marcas.push({ a, b, k: 'imp', v: r2(valor(m[2]) * (neg ? -1 : 1)) });
  }
  marcas.sort((p, q) => p.a - q.a);
  const ancho = (c.x2 - c.x) / Math.max(1, t.length);
  const out: Ficha[] = [];
  const texto = (a: number, b: number) => {
    const s = t.slice(a, b).replace(/^\s*(€|EUR\b|E\b)\s*/i, '');
    const limpio = s.replace(/\s+/g, ' ').replace(/^[\s|·;:-]+|[\s|·;-]+$/g, '').trim();
    if (limpio && !/^(€|eur|euros?)$/i.test(limpio)) out.push({ k: 'txt', t: limpio, x: c.x + a * ancho, x2: c.x + b * ancho });
  };
  let i = 0;
  for (const m of marcas) {
    texto(i, m.a);
    out.push({ k: m.k, t: m.t ?? t.slice(m.a, m.b).trim(), v: m.v, x: c.x + m.a * ancho, x2: c.x + m.b * ancho });
    i = m.b;
  }
  texto(i, t.length);
  return out;
}

// ---------- Vocabulario ----------

// Palabras que solo salen en etiquetas: una fila de importes hecha solo de ellas es un total o una cabecera
const ETIQUETAS = new Set(
  ('total totales totals subtotal suma sumas sigue segueix import importe importes imports amount sum grand remesa remeses remesas general eur euro euros de del la las el els los les per por a al y i en nº n o num numero nombre nombres ' +
    'operacion operaciones operacio operacions orden ordenes ordre ordres adeudo adeudos adeudat adeudado carrec carrecs cargo cargos cargar carregar abono abonos abonament abonaments abonar abonado recibo recibos rebut rebuts transferencia transferencias transferencies ' +
    'pago pagos pagament pagaments cobro cobros cobrament cobraments liquido liquid neto net bruto brut nominal nominales documento documentos document documents registro registros registre registres pagina page fichero fitxer file control efectivo ' +
    'comision comisiones comissio comissions gasto gastos despeses despesa iva igi vat impuestos impostos correo correu saldo anterior transactions transaction number payments payment collections credito credits nomina nominas nomines lote lot base tipo ordenado ordenat cuota factura facturas factures').split(' '),
);
const COMISION = /^(comisi|comissi|gastos?\b|despes|iva\b|igi\b|vat\b|correo|correu)/;
const ROLES: Array<[RegExp, 'nombre' | 'ref' | 'iban' | 'fecha' | 'imp']> = [
  [/\b(iban|cuenta|compte|account|ccc|c\.c\.c)\b/, 'iban'],
  [/\b(import|importe|amount|nominal|euros?|eur|liquido?)\b/, 'imp'],
  [/\b(fecha|data|date|vencim|vencimiento|venciment|vto)\b/, 'fecha'],
  [/\b(concepte?o?|concept|referenci\w*|reference|ref|facturas?|factures?|invoice|fra|mandato?|document\w*|detalle?|detall|descripcio?n?|remittance|codigo|codi|end.?to.?end)\b/, 'ref'],
  [/\b(nombre|nom|beneficiari\w*|deudor\w*|deutor\w*|titular|clientes?|clients?|librad\w*|lliurat\w*|proveedor\w*|proveidor\w*|pagador\w*|destinatari\w*|debtor|creditor|beneficiary|name|empleado|empleat|ordenante|razon social|rao social)\b/, 'nombre'],
];
const rol = (t: string) => {
  const n = norm(t);
  // «Nombre deudor / Referencia mandato»: si la cabecera junta varias cosas, manda el nombre
  if (ROLES[4][0].test(n) && !/^(numero|nombre) (de )?(operac|rebut|recib|ordr|orden|document|adeud|transf)/.test(n) && !/\b(cuenta|compte|account|iban|ref\w*|codigo|codi|mandat\w*)\b/.test(n)) return 'nombre' as const;
  return ROLES.find(([re]) => re.test(n))?.[1];
};

const palabras = (t: string) => norm(t).split(/[^a-z0-9ºç]+/).filter(Boolean);
const soloEtiquetas = (t: string) => palabras(t).every((w) => ETIQUETAS.has(w) || /^\d{1,5}$/.test(w));
const CLAVE_REF = /^(factur\w*|fra\w*|fact|rec|recibo|rebut|cuota|quota|concepto?|concepte|ref\w*|lloguer|alquiler|nomina|mandato?|n[ºo°.]+|inv\w*|abono|pago|pagament|contrato?|contracte|sepa|core|rcur|frst|ooff|fnal|b2b)\b/i;

// «Etiqueta: valor» dentro de un trozo
const CLAVE_VALOR = /^([^:]{2,45}?)\s*:\s*(.*)$/;

// ---------- Lectura ----------

type Conjunto = { filas: number[]; ficha: Map<number, Ficha> };

export function leeRemesa(entrada: FilaTexto[], metodo: Remesa['metodo'] = 'texto', pista?: { importe?: number }): Remesa {
  let filas: Fila[] = entrada
    .map((r) => ({ p: r.p, y: r.y, f: r.c.flatMap(fichas).sort((a, b) => a.x - b.x), txt: r.c.map((c) => c.t).join(' ').replace(/\s+/g, ' ').trim() }))
    .filter((r) => r.f.length);
  const completo = filas.map((r) => r.txt).join('\n');
  const todas = filas;

  // Cabeceras y pies repetidos en todas las páginas
  if (new Set(filas.map((r) => r.p)).size > 1) {
    const veces = new Map<string, Set<number>>();
    const k = (r: Fila) => `${r.txt.replace(/\d+/g, '#')}`;
    for (const r of filas) veces.set(k(r), (veces.get(k(r)) || new Set()).add(r.p));
    const vista = new Set<string>();
    filas = filas.filter((r) => {
      if (r.f.some((f) => f.k === 'imp') || veces.get(k(r))!.size < 2) return true;
      // La de la primera página se conserva: puede ser la cabecera de la tabla
      if (r.f.length >= 2 && !vista.has(k(r))) {
        vista.add(k(r));
        return true;
      }
      return false;
    });
  }

  const textoDe = (r: Fila) => r.f.filter((f) => f.k === 'txt').map((f) => f.t).join(' ');
  const imps = (r: Fila) => r.f.filter((f) => f.k === 'imp' && f.v);
  const esEtiqueta = (r: Fila) => soloEtiquetas(textoDe(r)) && !r.f.some((f) => f.k === 'iban');

  // Totales: filas solo con palabras de etiqueta y «total», «suma» o «importe», o la etiqueta encima del importe
  const totales: Array<{ v: number; peso: number; fila: number }> = [];
  filas.forEach((r, i) => {
    const t = norm(textoDe(r));
    if (COMISION.test(t)) return;
    for (const f of imps(r)) {
      const antes = norm(r.f.filter((z) => z.k === 'txt' && z.x < f.x).slice(-1)[0]?.t || '');
      const lejos = norm(r.f.filter((z) => z.k === 'txt' && z.x < f.x).map((z) => z.t).join(' '));
      if (COMISION.test(antes)) continue;
      if (soloEtiquetas(lejos) && /\b(total|totals|totales|suma|amount)\b/.test(lejos)) totales.push({ v: Math.abs(f.v!), peso: /remesa|general|total (a|import)|import\w* total|grand/.test(lejos) ? 3 : 2, fila: i });
      else if (soloEtiquetas(antes) && /\b(total|suma|import|importe|amount|nominal)\b/.test(antes)) totales.push({ v: Math.abs(f.v!), peso: /\b(total|remesa)\b/.test(antes) ? 3 : 1, fila: i });
      else {
        const arriba = filas[i - 1];
        const et = arriba && arriba.p === r.p ? arriba.f.find((z) => z.k === 'txt' && z.x < f.x2 + 4 && z.x2 > f.x - 4 && /\b(total|import\w* (de )?(la )?remesa)\b/.test(norm(z.t)) && soloEtiquetas(z.t)) : undefined;
        if (et) totales.push({ v: Math.abs(f.v!), peso: 3, fila: i });
      }
    }
  });
  const filasTotal = new Set(totales.filter((t) => t.peso > 1).map((t) => t.fila));

  // Nº de operaciones que declara el documento
  let operaciones: number | undefined;
  for (const r of todas) {
    const m = norm(r.txt).match(/(?:n[º°o.]*|num\w*|nombre|total|number)\s*(?:total\s*)?(?:de\s+|d[’']|of\s+)?(?:operaci\w*|ordenes|ordres|recibos|rebuts|adeudos|transfer\w*|registros|registres|pagos|pagaments|documentos|documents|cobros|cobraments|transactions|payments)\b[^\d]{0,12}(\d{1,5})(?![\d.,/])/);
    if (m && +m[1] > 0) {
      operaciones = +m[1];
      break;
    }
  }

  // Conjuntos de importes que podrían ser el detalle: por columna (alineados) y por orden dentro de la fila
  const conImporte = filas.map((r, i) => ({ r, i })).filter(({ r, i }) => imps(r).length && !filasTotal.has(i));
  const detalle = conImporte.filter(({ r }) => !esEtiqueta(r) && !COMISION.test(norm(textoDe(r))));
  const etiquetados = conImporte.filter(({ r }) => esEtiqueta(r) && /\b(import|importe|amount|nominal)\b/.test(norm(textoDe(r))));
  const sueltos = conImporte.filter(({ r }) => esEtiqueta(r) && !textoDe(r).trim());
  const conjuntos: Conjunto[] = [];
  const anade = (pares: Array<[number, Ficha]>) => {
    if (!pares.length) return;
    const ficha = new Map<number, Ficha>();
    for (const [i, f] of pares) if (!ficha.has(i)) ficha.set(i, f);
    const c = { filas: [...ficha.keys()].sort((a, b) => a - b), ficha };
    const id = c.filas.map((i) => `${i}:${ficha.get(i)!.x}`).join();
    if (!conjuntos.some((z) => z.filas.map((i) => `${i}:${z.ficha.get(i)!.x}`).join() === id)) conjuntos.push(c);
  };
  for (const base of [detalle, etiquetados, [...detalle, ...sueltos]]) {
    for (const borde of ['x2', 'x'] as const) {
      const grupos: Array<{ x: number; pares: Array<[number, Ficha]> }> = [];
      for (const { r, i } of base)
        for (const f of imps(r)) {
          const g = grupos.find((z) => Math.abs(z.x - f[borde]) <= 6);
          if (g) g.pares.push([i, f]);
          else grupos.push({ x: f[borde], pares: [[i, f]] });
        }
      grupos.forEach((g) => anade(g.pares));
    }
    for (const n of [1, 2]) anade(base.flatMap(({ r, i }): Array<[number, Ficha]> => (imps(r).length >= n ? [[i, imps(r)[imps(r).length - n]]] : [])));
    anade(base.map(({ r, i }): [number, Ficha] => [i, imps(r)[0]]));
  }

  const suma = (c: Conjunto) => r2(c.filas.reduce((a, i) => a + c.ficha.get(i)!.v!, 0));
  const valoresTotal = new Map<number, number>();
  for (const t of totales) valoresTotal.set(cts(t.v), Math.max(valoresTotal.get(cts(t.v)) || 0, t.peso));
  // Un importe cualquiera que coincide con la suma de otros tres o más también es un total, aunque no lo diga
  const sueltosValor = (c: Conjunto) => new Set(filas.flatMap((r, i) => imps(r).filter((f) => c.ficha.get(i) !== f).map((f) => cts(Math.abs(f.v!)))));
  const cierraCon = (c: Conjunto) => {
    const s = Math.abs(cts(suma(c)));
    if (valoresTotal.has(s)) return 40 + valoresTotal.get(s)! * 5;
    if (pista?.importe && s === Math.abs(cts(pista.importe))) return 45;
    if (c.filas.length >= 3 && sueltosValor(c).has(s)) return 35;
    return 0;
  };
  // Si sobran filas (importes del encabezado en la misma columna, una comisión…), se prueba con cada tramo
  // seguido de filas, del más largo al más corto, y quitando una sola
  for (const c of [...conjuntos]) {
    if (c.filas.length < 2 || c.filas.length > 400 || cierraCon(c)) continue;
    const acum = [0];
    for (const i of c.filas) acum.push(acum[acum.length - 1] + cts(c.ficha.get(i)!.v!));
    const n = c.filas.length;
    const tramo = () => {
      for (let largo = n - 1; largo >= 2; largo--)
        for (let a = 0; a + largo <= n; a++) if (valoresTotal.has(Math.abs(acum[a + largo] - acum[a]))) return c.filas.slice(a, a + largo);
    };
    const t = tramo();
    if (t) {
      conjuntos.push({ filas: t, ficha: new Map(t.map((i) => [i, c.ficha.get(i)!])) });
      continue;
    }
    for (const fuera of c.filas) {
      const sin: Conjunto = { filas: c.filas.filter((i) => i !== fuera), ficha: c.ficha };
      if (cierraCon(sin) >= 40) {
        conjuntos.push({ filas: sin.filas, ficha: new Map(sin.filas.map((i) => [i, c.ficha.get(i)!])) });
        break;
      }
    }
  }

  const lineasDe = (c: Conjunto) => montaLineas(filas, c, filasTotal);
  let mejor: { c: Conjunto; puntos: number; lineas: LineaRemesa[] } | undefined;
  for (const c of conjuntos) {
    const lineas = lineasDe(c);
    const n = lineas.length;
    const puntos =
      cierraCon(c) +
      (operaciones === n ? 20 : 0) +
      12 * (lineas.filter((l) => l.nombre).length / n) +
      4 * (lineas.filter((l) => l.referencia).length / n) +
      4 * (lineas.filter((l) => l.iban).length / n) +
      Math.min(n, 20) * 0.3;
    if (!mejor || puntos > mejor.puntos + 1e-9) mejor = { c, puntos, lineas };
  }

  let lineas = mejor?.lineas || [];
  const s = r2(lineas.reduce((a, l) => a + l.importe, 0));
  // Remesas de cargos escritas en negativo
  if (lineas.length && lineas.every((l) => l.importe < 0)) lineas = lineas.map((l) => ({ ...l, importe: -l.importe }));
  else if (s < 0) lineas = lineas.map((l) => ({ ...l, importe: r2(-l.importe) }));
  const sumaFin = r2(lineas.reduce((a, l) => a + l.importe, 0));

  const conTotal = [...totales].sort((a, b) => Number(cts(b.v) === cts(sumaFin)) - Number(cts(a.v) === cts(sumaFin)) || b.peso - a.peso || b.v - a.v)[0];
  const total = conTotal?.v ?? (mejor && lineas.length >= 3 && sueltosValor(mejor.c).has(cts(sumaFin)) ? sumaFin : undefined);

  return conCampos({ tipo: tipoDe(completo), fecha: fechaDe(todas), total, operaciones, lineas, suma: sumaFin, metodo });
}

/** A cada importe del detalle le asigna las filas que hablan de él y saca de ahí nombre, referencia e IBAN. */
function montaLineas(filas: Fila[], c: Conjunto, filasTotal: Set<number>): LineaRemesa[] {
  const idx = c.filas;
  // Cabecera de la tabla: la fila más cercana por encima del primer importe con dos o más títulos conocidos
  let cab = -1;
  for (let i = idx[0] - 1; i >= Math.max(0, idx[0] - 6); i--) {
    const f = filas[i].f;
    if (filas[i].p === filas[idx[0]].p && f.length >= 2 && f.every((z) => z.k === 'txt' && !CLAVE_VALOR.test(z.t)) && new Set(f.map((z) => rol(z.t)).filter(Boolean)).size >= 2) {
      cab = i;
      break;
    }
  }
  const columnas = cab >= 0 ? filas[cab].f.map((f) => ({ x: f.x, x2: f.x2, rol: rol(f.t) })) : [];
  const sirve = (i: number) => i !== cab && !filasTotal.has(i) && !idx.includes(i) && !(cab >= 0 && filas[i].txt === filas[cab].txt) && !(filas[i].f.some((f) => f.k === 'imp') && soloEtiquetas(filas[i].txt.replace(/[\d.,€-]+/g, ' ')));
  const etiqueta = (i: number) => norm(filas[i].f.find((f) => f.k === 'txt')?.t.match(CLAVE_VALOR)?.[1] || '');

  // ¿Las filas sin importe van con el importe de arriba o con el de abajo?
  const huecos: number[][] = idx.map((a, j) => {
    const b = j + 1 < idx.length ? idx[j + 1] : Infinity;
    const out: number[] = [];
    for (let i = a + 1; i < Math.min(b, filas.length); i++) {
      if (filasTotal.has(i)) break;
      if (sirve(i)) out.push(i);
    }
    return out;
  });
  const antes: number[] = [];
  for (let i = idx[0] - 1; i > cab && i >= 0 && filas[i].p === filas[idx[0]].p && antes.length < 8; i--) if (sirve(i)) antes.unshift(i);

  // Filas del hueco que pertenecen a la operación siguiente
  const corte = (a: number, h: number[], b: number): number => {
    if (!h.length) return 0;
    // 1. Si las operaciones tienen etiquetas, cada una empieza donde se repite la primera
    const prim = antes.map((i) => etiqueta(i)).filter(Boolean);
    const inicio = h.findIndex((i) => etiqueta(i) && prim.includes(etiqueta(i)) && prim.indexOf(etiqueta(i)) === Math.min(...h.map((z) => prim.indexOf(etiqueta(z))).filter((z) => z >= 0)));
    if (inicio >= 0) return inicio;
    // 2. Por el espacio en blanco entre filas
    const seq = [a, ...h, b].filter((i) => i < filas.length);
    const saltos = seq.slice(1).map((i, k) => (filas[i].p === filas[seq[k]].p ? filas[i].y - filas[seq[k]].y : -1));
    const orden = [...saltos].sort((p, q) => q - p);
    if (saltos.length >= 2 && orden[0] > 0 && orden[0] > orden[1] * 1.2) return saltos.indexOf(orden[0]);
    if (saltos.includes(-1)) return saltos.indexOf(-1);
    // 3. Si antes del primer importe ya hay filas de datos, el importe cierra la operación
    return cab >= 0 && antes.length >= h.length ? 0 : h.length;
  };
  const bloques: number[][] = idx.map((i) => [i]);
  const salto = idx.slice(0, -1).map((a, j) => corte(a, huecos[j], idx[j + 1]));
  salto.forEach((k, j) => {
    bloques[j].push(...huecos[j].slice(0, k));
    bloques[j + 1].unshift(...huecos[j].slice(k));
  });
  // La primera y la última, con tantas filas como las demás
  const tipico = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
  const trasPrevio = salto.length ? tipico(salto) : 0;
  const delantePrevio = salto.length ? tipico(huecos.slice(0, -1).map((h, j) => h.length - salto[j])) : 0;
  const una = idx.length === 1;
  bloques[0].unshift(...(una ? antes : antes.slice(Math.max(0, antes.length - delantePrevio))));
  bloques[idx.length - 1].push(...huecos[idx.length - 1].slice(0, una ? 4 : trasPrevio));

  return idx.map((fila, j) => {
    const ficha = c.ficha.get(fila)!;
    const campos: Record<'nombre' | 'ref', string[]> = { nombre: [], ref: [] };
    const restos: Ficha[] = [];
    let iban: string | undefined;
    let pendiente: ReturnType<typeof rol> | undefined;
    for (const i of bloques[j]) {
      pendiente = undefined;
      for (const f of filas[i].f) {
        if (f.k === 'iban') {
          iban = iban || f.t.replace(/[\s-]/g, '');
          pendiente = undefined;
          continue;
        }
        if (f.k !== 'txt') {
          pendiente = undefined;
          continue;
        }
        const kv = f.t.match(CLAVE_VALOR);
        const r = kv ? rol(kv[1]) : undefined;
        if (kv && r) {
          if (kv[2] && (r === 'nombre' || r === 'ref')) campos[r].push(kv[2]);
          pendiente = kv[2] ? undefined : r;
          continue;
        }
        if (kv && !kv[2]) continue;
        if (pendiente) {
          if (pendiente === 'nombre' || pendiente === 'ref') campos[pendiente].push(f.t);
          pendiente = undefined;
          continue;
        }
        const col = columnas.length ? columnaDe(columnas, f) : undefined;
        if (col?.rol === 'nombre' || col?.rol === 'ref') {
          if (col.rol === 'nombre' && campos.nombre.length) {
            // El nombre sigue en la fila de debajo; con cifras es otra cosa (una dirección, una cuenta…)
            if (/\d/.test(f.t)) restos.push(f);
            else campos.nombre[0] += ` ${f.t}`;
          }
          else campos[col.rol].push(f.t);
        } else if (!/^\d{1,4}$/.test(f.t)) restos.push(f);
      }
    }
    let nombre = limpiaNombre(campos.nombre[0] || '');
    let ref = campos.ref.filter((t) => !/^\d{1,3}$/.test(t)).join(' · ');
    const hayColNombre = columnas.some((k) => k.rol === 'nombre');
    const extra: string[] = [];
    for (const f of restos) {
      const [n, r] = nombre || (hayColNombre && columnas.length) ? ['', f.t] : parteNombre(f.t);
      if (n) nombre = n;
      if (r) extra.push(r);
    }
    if (!ref) ref = extra.filter((t) => /\d/.test(t) || CLAVE_REF.test(t) || t.length > 3).join(' · ');
    const texto = bloques[j].map((i) => filas[i].txt).join(' ');
    return { nombre, referencia: ref.slice(0, 140), iban, importe: ficha.v!, texto: texto.slice(0, 600) };
  });
}

/** Columna de un texto: la que más se solapa o, si no, la que empieza más cerca. */
function columnaDe(cols: Array<{ x: number; x2: number; rol: ReturnType<typeof rol> }>, f: Ficha) {
  const solape = (k: { x: number; x2: number }) => Math.min(k.x2, f.x2) - Math.max(k.x, f.x);
  // El texto suele alinearse a la izquierda con su título: primero, el título donde empieza
  const empieza = cols.filter((k) => Math.abs(k.x - f.x) <= 8);
  if (empieza.length) return empieza.sort((a, b) => Math.abs(a.x - f.x) - Math.abs(b.x - f.x))[0];
  return [...cols].sort((a, b) => solape(b) - solape(a))[0];
}

const limpiaNombre = (t: string) => {
  const s = t.replace(/^\d{1,5}[\s.-]+(?=\D{3})/, '').replace(/\s+/g, ' ').trim();
  return (s.match(/\p{L}/gu) || []).length >= 3 ? s.slice(0, 100) : '';
};

/** Separa «JUAN PEREZ SL FRA 25/123» en nombre y referencia. */
function parteNombre(t: string): [string, string] {
  const ws = t.replace(/^\d{1,5}[\s.-]+(?=\D{3})/, '').split(' ');
  let k = ws.findIndex((w) => /\d/.test(w) || CLAVE_REF.test(w));
  if (k < 0) k = ws.length;
  const n = ws.slice(0, k).join(' ').replace(/[\s,;:-]+$/, '');
  const ok = (n.match(/\p{L}/gu) || []).length >= 3 && !soloEtiquetas(n);
  return ok ? [n.slice(0, 100), ws.slice(k).join(' ')] : ['', t];
}

function tipoDe(texto: string): Remesa['tipo'] {
  const n = norm(texto);
  const cuenta = (re: RegExp) => (n.match(re) || []).length;
  const cobro = cuenta(/\b(adeudos?( directos?)?|deutors?|deudor(es)?|recibos?|rebuts?|domiciliaci\w*|cobros?|cobraments?|direct debit|mandatos?|mandats?|librados?|lliurats?)\b/g);
  const pago = cuenta(/\b(transferenci\w*|beneficiari\w*|nominas?|nomines|pagos? a proveedor\w*|pagaments?|pagos|credit transfer|empleados?|proveedor(es)?|proveidors?)\b/g);
  return cobro === pago ? undefined : cobro > pago ? 'cobro' : 'pago';
}

function fechaDe(filas: Fila[]): string | undefined {
  const prioridad: RegExp[] = [/\b(cargo|abono|carrec|abonament|cobro|cobrament|ejecucion|execucio|execution|settlement|liquidacion|pago|pagament)\b/, /\b(valor|value)\b/, /\b(operacion|operacio|contable|remesa|proceso)\b/, /\b(vencimiento|venciment|vto)\b/, /\b(fecha|data|date|emision|emissio|presentacion|presentacio)\b/];
  const halladas: Array<{ f: string; p: number }> = [];
  filas.forEach((r, i) => {
    r.f.forEach((f, k) => {
      if (f.k !== 'fecha') return;
      const antes = norm(r.f.slice(0, k).filter((z) => z.k === 'txt').slice(-1)[0]?.t || '');
      const arriba = filas[i - 1]?.p === r.p ? norm(filas[i - 1].f.find((z) => z.k === 'txt' && z.x < f.x2 + 4 && z.x2 > f.x - 4)?.t || '') : '';
      const et = /\b(fecha|data|date|dia|vto)\b/.test(antes) ? antes : /\b(fecha|data|date|vto|vencim\w*)\b/.test(arriba) ? arriba : '';
      const p = et ? prioridad.findIndex((re) => re.test(et)) : -1;
      halladas.push({ f: f.t, p: p < 0 ? 9 : p });
    });
  });
  // Sin ninguna etiqueta, solo vale si en todo el documento hay una única fecha
  const mejor = halladas.sort((a, b) => a.p - b.p)[0];
  if (!mejor) return undefined;
  return mejor.p < 9 || new Set(halladas.map((h) => h.f)).size === 1 ? mejor.f : undefined;
}

const eur = (n: number) => n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Rellena la lista de campos clave: qué se ha leído y qué no. */
export function conCampos(r: Omit<Remesa, 'campos'>): Remesa {
  const n = r.lineas.length;
  const sin = (f: (l: LineaRemesa) => unknown) => r.lineas.map((l, i) => (f(l) ? 0 : i + 1)).filter(Boolean);
  const lista = (xs: number[]) => `${xs.length === 1 ? 'en la operación' : `en ${xs.length} de ${n} operaciones:`} ${xs.slice(0, 8).join(', ')}${xs.length > 8 ? '…' : ''}`;
  const porLinea = (id: CampoId, f: (l: LineaRemesa) => unknown) => {
    if (!n) return { ok: false, detalle: 'No se ha encontrado ninguna operación en el PDF' };
    const faltan = sin(f);
    return faltan.length ? { ok: false, detalle: `No se ha podido leer ${lista(faltan)}` } : { ok: true, detalle: `${n} de ${n}` };
  };
  const cuadra = r.total !== undefined && cts(r.total) === cts(r.suma);
  const estado: Record<CampoId, { ok: boolean; detalle: string }> = {
    total: r.total !== undefined ? { ok: true, detalle: `${eur(r.total)} €` } : { ok: false, detalle: 'No se ha podido leer' },
    fecha: r.fecha ? { ok: true, detalle: r.fecha.split('-').reverse().join('/') } : { ok: false, detalle: 'No se ha podido leer' },
    tipo: r.tipo ? { ok: true, detalle: r.tipo === 'cobro' ? 'Cobros' : 'Pagos' } : { ok: false, detalle: 'El documento no lo deja claro' },
    nombre: porLinea('nombre', (l) => l.nombre),
    importe: !n
      ? { ok: false, detalle: 'No se ha encontrado ninguna operación en el PDF' }
      : r.operaciones !== undefined && r.operaciones !== n
        ? { ok: false, detalle: `El documento dice ${r.operaciones} operaciones y se han leído ${n}` }
        : r.total !== undefined && !cuadra
          ? { ok: false, detalle: `Las ${n} operaciones suman ${eur(r.suma)} € y el total es ${eur(r.total)} €` }
          : { ok: true, detalle: `${n} operaciones, ${eur(r.suma)} €${cuadra ? ', cuadran con el total' : ''}` },
    referencia: porLinea('referencia', (l) => l.referencia),
  };
  return { ...r, campos: CAMPOS.map((c) => ({ ...c, ...estado[c.id] })) };
}

/** Texto corrido (OCR) convertido en filas: la posición es la del carácter, y dos espacios separan columnas. */
export function filasDeTexto(texto: string): FilaTexto[] {
  const out: FilaTexto[] = [];
  let p = 1;
  texto.split(/\r?\n/).forEach((l, y) => {
    if (/^\s*\[PAGE \d+\]/i.test(l)) p = +l.match(/\d+/)![0];
    else if (l.trim()) out.push({ p, y: y * 12, c: [...l.matchAll(/[^\s|](?:[^\s|]|[ ](?=[^\s|]))*/g)].map((m) => ({ t: m[0], x: m.index * 6, x2: (m.index + m[0].length) * 6 })) });
  });
  return out;
}

/** Trozos de texto de pdf.js convertidos en filas. Une los pedazos de una misma palabra o frase. */
export function filasDePagina(p: number, items: Array<{ str: string; transform: number[]; width: number; height: number }>): FilaTexto[] {
  const its = items.filter((i) => i.str?.trim()).map((i) => ({ t: i.str, x: i.transform[4], x2: i.transform[4] + i.width, y: i.transform[5], h: Math.hypot(i.transform[2], i.transform[3]) || i.height || 8 }));
  its.sort((a, b) => b.y - a.y || a.x - b.x);
  const grupos: Array<{ y: number; h: number; xs: typeof its }> = [];
  for (const it of its) {
    const g = grupos[grupos.length - 1];
    if (g && Math.abs(g.y - it.y) <= Math.min(g.h, it.h) * 0.45) g.xs.push(it);
    else grupos.push({ y: it.y, h: it.h, xs: [it] });
  }
  const alto = grupos.length ? grupos[0].y : 0;
  return grupos.map((g) => {
    const c: Trozo[] = [];
    for (const it of g.xs.sort((a, b) => a.x - b.x)) {
      const u = c[c.length - 1];
      const hueco = u ? it.x - u.x2 : 0;
      if (u && hueco <= it.h * 0.75) {
        u.t += (hueco > it.h * 0.12 && !/\s$/.test(u.t) && !/^\s/.test(it.t) ? ' ' : '') + it.t;
        u.x2 = Math.max(u.x2, it.x2);
      } else c.push({ t: it.t, x: it.x, x2: it.x2 });
    }
    return { p, y: alto - g.y, c: c.map((z) => ({ ...z, t: z.t.trim() })).filter((z) => z.t) };
  });
}
