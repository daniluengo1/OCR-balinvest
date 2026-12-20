import { renderToBuffer } from '@react-pdf/renderer';
import { MovimientosPdf, type DatosPdf } from '@/lib/bank/pdf-movimientos';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// PDF con los movimientos tal como están en pantalla (los datos vienen del navegador; aquí solo se maquetan)
export async function POST(req: Request) {
  try {
    const d = (await req.json()) as DatosPdf;
    if (!Array.isArray(d?.filas) || !d.filas.length) return Response.json({ error: 'No hay movimientos para exportar.' }, { status: 400 });
    const buf = await renderToBuffer(<MovimientosPdf d={d} />);
    return new Response(new Uint8Array(buf), { headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' } });
  } catch (e: any) {
    console.error('[bank/pdf]', e);
    return Response.json({ error: e?.message || 'Error generando el PDF' }, { status: 500 });
  }
}
