import { NextRequest, NextResponse } from 'next/server';
import { getDocumentProxy } from 'unpdf';
import { callGeminiVisionOcr, getGeminiKey, ocrPdfBuffer } from '@/lib/ocr';
import { conCampos, filasDePagina, filasDeTexto, leeRemesa, type FilaTexto, type LineaRemesa, type Remesa } from '@/lib/bank/remesa';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const MAX_PAGINAS = 60;
const completa = (r: Remesa) => r.campos.filter((c) => c.ok).length;

const PROMPT = `This PDF is a bank remittance (a batch of direct debits, transfers, payroll or supplier payments). Return ONLY a JSON object, no markdown:
{"tipo":"cobro"|"pago"|null,"fecha":"YYYY-MM-DD"|null,"total":number|null,"operaciones":number|null,"lineas":[{"nombre":string,"referencia":string,"iban":string,"importe":number}]}
"tipo" is "cobro" if the document issuer collects money and "pago" if it pays. "fecha" is the debit/credit date. "lineas" has every individual operation, in order. "nombre" is the other party. Copy what is printed; use null or "" for anything that is not printed. Never guess.`;

// Segunda lectura con la IA ya configurada en la app, solo si la lectura normal queda incompleta
async function leeConIa(data: Uint8Array): Promise<Remesa | null> {
  const key = await getGeminiKey();
  if (key.length < 10) return null;
  const raw = await callGeminiVisionOcr(data, key, PROMPT, 40000);
  const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  const texto = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 140) : '');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : undefined);
  const lineas: LineaRemesa[] = (Array.isArray(j.lineas) ? j.lineas : [])
    .map((l: any) => ({ nombre: texto(l?.nombre), referencia: texto(l?.referencia), iban: texto(l?.iban).replace(/\s/g, '') || undefined, importe: num(l?.importe) ?? 0, texto: `${texto(l?.nombre)} ${texto(l?.referencia)}` }))
    .filter((l: LineaRemesa) => l.importe);
  return conCampos({
    tipo: j.tipo === 'cobro' || j.tipo === 'pago' ? j.tipo : undefined,
    fecha: /^\d{4}-\d{2}-\d{2}$/.test(j.fecha || '') ? j.fecha : undefined,
    total: num(j.total),
    operaciones: num(j.operaciones),
    lineas,
    suma: Math.round(lineas.reduce((a, l) => a + l.importe, 0) * 100) / 100,
    metodo: 'ia',
  });
}

// Lee una remesa en PDF de cualquier banco. No escribe nada: devuelve las operaciones y qué campos no se han podido leer.
export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const file = form.get('file');
    const importe = Number(form.get('importe')) || undefined;
    if (!(file instanceof File)) return NextResponse.json({ error: 'No se ha subido ningún PDF.' }, { status: 400 });
    const data = new Uint8Array(await file.arrayBuffer());
    if (Buffer.from(data.slice(0, 1024)).indexOf('%PDF') < 0) return NextResponse.json({ error: 'El archivo no es un PDF.' }, { status: 400 });

    const avisos: string[] = [];
    const filas: FilaTexto[] = [];
    let pdf;
    try {
      pdf = await getDocumentProxy(data.slice());
    } catch (e: any) {
      const clave = /password/i.test(e?.message || e?.name || '');
      return NextResponse.json({ error: clave ? 'El PDF está protegido con contraseña: guárdalo sin ella y vuelve a subirlo.' : 'No se ha podido abrir el PDF: puede que esté dañado.' }, { status: 400 });
    }
    if (pdf.numPages > MAX_PAGINAS) avisos.push(`El PDF tiene ${pdf.numPages} páginas y solo se han leído las ${MAX_PAGINAS} primeras.`);
    for (let p = 1; p <= Math.min(pdf.numPages, MAX_PAGINAS); p++) {
      const { items } = await (await pdf.getPage(p)).getTextContent();
      filas.push(...filasDePagina(p, items as any));
    }
    const escaneado = filas.reduce((a, f) => a + f.c.reduce((b, c) => b + c.t.length, 0), 0) < 60;
    let r: Remesa;
    if (escaneado) {
      const max = Math.min(pdf.numPages, 8);
      if (pdf.numPages > max) avisos.push(`Es un escaneado de ${pdf.numPages} páginas y solo se han leído las ${max} primeras.`);
      r = leeRemesa(filasDeTexto(await ocrPdfBuffer(data, max, undefined, avisos)), 'ocr', { importe });
      avisos.push('El PDF es un escaneado: la lectura es menos fiable, revisa nombres e importes.');
    } else r = leeRemesa(filas, 'texto', { importe });

    if (r.campos.some((c) => !c.ok)) {
      try {
        const ia = await leeConIa(data);
        if (ia && completa(ia) > completa(r)) r = ia;
      } catch (e: any) {
        console.warn('[bank/remesa] IA:', e?.message);
      }
    }
    return NextResponse.json({ remesa: r, avisos });
  } catch (e: any) {
    console.error('[bank/remesa]', e);
    return NextResponse.json({ error: e?.message || 'Error leyendo la remesa' }, { status: 500 });
  }
}
