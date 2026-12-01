import { NextRequest, NextResponse } from 'next/server';
import { readFeedbackForm } from '@/lib/feedback/server';
import { deliverFeedback } from '@/lib/feedback/sink';
import { getEffectiveBcConfig } from '@/lib/bcClient';

/* Recibe el feedback de una factura del OCR (compra/venta). Mismo fichero en las dos apps:
 * lo que cambia es deliverFeedback (src/lib/feedback/sink.ts). */

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  let fd: FormData;
  try {
    fd = await req.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'No se ha podido leer el envío (¿demasiado grande?).' }, { status: 400 });
  }
  const { meta, files, error } = await readFeedbackForm(fd);
  if (!meta) return NextResponse.json({ ok: false, error }, { status: 400 });
  // Entorno de BC desde donde se envía: lo decide el servidor, no lo que diga el navegador
  meta.bcTenantId = meta.bcEnvironment = meta.clientName = undefined;
  try {
    const cfg = (await getEffectiveBcConfig()) as { tenantId?: string; clientId?: string; clientSecret?: string; environment?: string; activeClientName?: string };
    // Sin secreto no hay conexión: tenant/entorno serían los valores por defecto, no los reales
    const connected = Boolean(cfg.tenantId && cfg.clientId && cfg.clientSecret);
    meta.bcTenantId = connected ? cfg.tenantId : undefined;
    meta.bcEnvironment = connected ? cfg.environment || undefined : undefined;
    meta.clientName = cfg.activeClientName || undefined;
  } catch (err) {
    console.warn('[feedback] entorno BC:', (err as Error).message);
  }
  try {
    const r = await deliverFeedback(req, meta, files);
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  } catch (err) {
    console.error('[feedback]', err);
    return NextResponse.json({ ok: false, error: 'No se ha podido guardar el feedback: ' + (err as Error).message }, { status: 500 });
  }
}
