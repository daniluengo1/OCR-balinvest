import type { NextRequest } from 'next/server';
import type { FeedbackMeta } from './shared';
import { feedbackKey, toFormData, type FeedbackUpload } from './server';

/*
 * OCR-balinvest: aquí no hay base de datos persistente (SQLite en /tmp de Vercel), así que el
 * feedback se reenvía a OCRbecentis, que lo guarda y donde se revisa (menú «Feedback OCR», solo ADMIN).
 * FEEDBACK_URL permite apuntar a otro sitio; FEEDBACK_KEY tiene que coincidir con la de OCRbecentis.
 */

const DEFAULT_URL = 'https://oc-rbecentis.vercel.app/api/feedback/ingest';

export async function deliverFeedback(req: NextRequest, meta: FeedbackMeta, files: FeedbackUpload[]): Promise<{ ok: boolean; id?: string; error?: string }> {
  // Sin usuario: el correo del cliente es obligatorio (se le avisa ahí cuando se resuelve).
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((meta.reporterEmail || '').trim())) return { ok: false, error: 'Indica tu correo: te avisaremos cuando esté resuelto.' };
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || process.env.VERCEL_PROJECT_PRODUCTION_URL || 'OCR-balinvest';
  const full: FeedbackMeta = { ...meta, source: host.replace(/:\d+$/, '') };
  const res = await fetch(process.env.FEEDBACK_URL || DEFAULT_URL, {
    method: 'POST',
    headers: { 'x-feedback-key': feedbackKey() },
    body: toFormData(full, files),
    signal: AbortSignal.timeout(25000),
  });
  let json: { ok?: boolean; id?: string; error?: string } = {};
  try {
    json = await res.json();
  } catch {}
  if (!res.ok || !json.ok) return { ok: false, error: json.error || `El servidor de feedback respondió ${res.status}.` };
  return { ok: true, id: json.id };
}
