import { MAX_DOCUMENTS, MAX_SCREENSHOTS, MAX_TOTAL_BYTES, sanitizeMeta, type FeedbackMeta } from './shared';

/* Solo servidor (usa Buffer). Mismo fichero en OCR-balinvest y OCRbecentis. */

export type FeedbackUpload = { field: 'invoice' | 'screenshot'; name: string; mime: string; data: Buffer };

const IMAGE = /^image\/(png|jpe?g|webp|gif)$/;

/** Lee meta + ficheros de un multipart ya recibido, con los límites de tamaño y tipo. */
export async function readFeedbackForm(fd: FormData): Promise<{ meta?: FeedbackMeta; files: FeedbackUpload[]; error?: string }> {
  let raw: unknown;
  try {
    raw = JSON.parse(String(fd.get('meta') || ''));
  } catch {
    return { files: [], error: 'Datos del feedback ilegibles.' };
  }
  const { meta, error } = sanitizeMeta(raw);
  if (!meta) return { files: [], error };

  const files: FeedbackUpload[] = [];
  let total = 0;
  // Documentos de origen: el PDF de la factura (uno) o los ficheros del extracto bancario (varios)
  const docs = fd.getAll('invoice').filter((f): f is File => typeof f !== 'string' && f.size > 0);
  if (docs.length > MAX_DOCUMENTS) return { files: [], error: `Máximo ${MAX_DOCUMENTS} documentos.` };
  for (const doc of docs) {
    if (meta.kind !== 'EXTRACTO' && doc.type && doc.type !== 'application/pdf' && !IMAGE.test(doc.type)) return { files: [], error: 'La factura tiene que ser un PDF o una imagen.' };
    const data = Buffer.from(await doc.arrayBuffer());
    total += data.length;
    files.push({ field: 'invoice', name: (doc.name || 'documento').slice(0, 300), mime: doc.type || (meta.kind === 'EXTRACTO' ? 'application/octet-stream' : 'application/pdf'), data });
  }
  const shots = fd.getAll('screenshot').filter((f): f is File => typeof f !== 'string' && f.size > 0);
  if (shots.length > MAX_SCREENSHOTS) return { files: [], error: `Máximo ${MAX_SCREENSHOTS} capturas.` };
  for (const s of shots) {
    if (!IMAGE.test(s.type)) return { files: [], error: `«${s.name}» no es una imagen (PNG, JPG, WEBP o GIF).` };
    const data = Buffer.from(await s.arrayBuffer());
    total += data.length;
    files.push({ field: 'screenshot', name: (s.name || 'captura.jpg').slice(0, 300), mime: s.type, data });
  }
  if (total > MAX_TOTAL_BYTES + 200_000) return { files: [], error: 'Los ficheros ocupan demasiado (máx. 4 MB en total).' };
  return { meta, files };
}

/** Rehace el multipart para reenviarlo a OCRbecentis. */
export function toFormData(meta: FeedbackMeta, files: FeedbackUpload[]): FormData {
  const fd = new FormData();
  fd.append('meta', JSON.stringify(meta));
  for (const f of files) fd.append(f.field, new Blob([new Uint8Array(f.data)], { type: f.mime }), f.name);
  return fd;
}

/**
 * Clave compartida entre los despliegues de OCR-balinvest y OCRbecentis para /api/feedback/ingest.
 * Recomendado: poner FEEDBACK_KEY (el mismo valor) en las variables de entorno de Vercel de todos.
 * Si no está, se usa esta clave por defecto (los repositorios son privados; con ella solo se puede
 * añadir feedback, no leerlo).
 */
export function feedbackKey(): string {
  return process.env.FEEDBACK_KEY || 'ocrfb-7d3c9e21a54b4f08b6e2c1d9a0f37e85';
}
