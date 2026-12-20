import { Document, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import type { FilaPdf } from './excel-movimientos';

export type DatosPdf = { empresa: string; banco: string; periodo: string; vista: string; filas: FilaPdf[]; totales: { n: number; entradas: number; salidas: number } };

const AZUL = '#2f406c';
const s = StyleSheet.create({
  page: { paddingTop: 28, paddingBottom: 34, paddingHorizontal: 28, fontSize: 7, fontFamily: 'Helvetica', color: '#18181b' },
  fila: { flexDirection: 'row', borderBottomWidth: 0.5, borderColor: '#e4e4e7', paddingVertical: 2.5 },
  cab: { flexDirection: 'row', backgroundColor: AZUL, color: '#fff', fontFamily: 'Helvetica-Bold', paddingVertical: 3.5 },
  pie: { position: 'absolute', bottom: 16, left: 28, right: 28, flexDirection: 'row', justifyContent: 'space-between', color: '#71717a', fontSize: 6.5 },
});
// Helvetica estándar solo tiene Latin-1
const san = (x: string) => x.replace(/[^\u0000-ÿ€’‘“”–—•…·]/g, ' ');
const eur = (n: number | null) => (n === null ? '' : n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' as any }));
const COLS: Array<{ t: string; w: number; r?: boolean; v: (f: FilaPdf) => string }> = [
  { t: 'Fecha', w: 46, v: (f) => f.fecha },
  { t: 'Concepto del banco', w: 196, v: (f) => f.concepto },
  { t: 'Importe', w: 58, r: true, v: (f) => eur(f.importe) },
  { t: 'Estado', w: 60, v: (f) => f.estado },
  { t: 'Cuenta', w: 150, v: (f) => f.cuenta },
  { t: 'Línea', w: 54, r: true, v: (f) => eur(f.linea) },
  { t: 'Descripción · Nº documento · Dimensiones', w: 150, v: (f) => f.detalle },
  { t: 'Liquida', w: 72, v: (f) => f.liquida },
];

export function MovimientosPdf({ d }: { d: DatosPdf }) {
  const fila = (estilo: (typeof s)['fila'] | (typeof s)['cab'], v: (c: (typeof COLS)[number]) => string, key?: number) => (
    <View key={key} style={estilo} wrap={false} fixed={key === undefined}>
      {COLS.map((c) => (
        <Text key={c.t} style={{ width: c.w, paddingHorizontal: 3, textAlign: c.r ? 'right' : 'left' }}>
          {san(v(c))}
        </Text>
      ))}
    </View>
  );
  return (
    <Document title={`Movimientos ${d.banco} · ${d.empresa}`} language="es">
      <Page size="A4" orientation="landscape" style={s.page}>
        <Text style={{ fontSize: 13, fontFamily: 'Helvetica-Bold', color: AZUL }}>{san(d.empresa)}</Text>
        <Text style={{ fontSize: 9, marginTop: 3, marginBottom: 8, color: '#52525b' }}>
          {san(`${d.banco} · ${d.periodo} · ${d.vista}: ${d.totales.n} movimientos · Entradas ${eur(d.totales.entradas)} € · Salidas ${eur(d.totales.salidas)} €`)}
        </Text>
        {fila(s.cab, (c) => c.t)}
        {d.filas.map((f, i) => fila(s.fila, (c) => c.v(f), i))}
        <View style={s.pie} fixed>
          <Text>{san(`Propuesta de conciliación bancaria · ${d.empresa}`)}</Text>
          <Text render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
