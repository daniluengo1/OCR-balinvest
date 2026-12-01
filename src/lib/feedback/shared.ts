/*
 * Feedback del OCR (compra/venta): lo que un usuario nos envía cuando la app lee mal una factura.
 *
 * Mismo fichero en OCR-balinvest y OCRbecentis. Todo acaba en la base de datos de OCRbecentis:
 *  - OCRbecentis lo guarda directamente (src/lib/feedback/sink.ts → store.ts);
 *  - los despliegues de OCR-balinvest (sin base de datos persistente) lo reenvían a
 *    OCRbecentis /api/feedback/ingest con la clave FEEDBACK_KEY.
 *
 * Se envía como multipart/form-data:
 *   meta        JSON con FeedbackMeta
 *   invoice     el PDF de la factura (opcional, uno)
 *   screenshot  capturas de pantalla (0..MAX_SCREENSHOTS)
 */

export type FeedbackKind = 'COMPRA' | 'VENTA';
export type FeedbackStatus = 'PENDIENTE' | 'REVISADO' | 'RESUELTO' | 'DESCARTADO';
export const FEEDBACK_STATUSES: FeedbackStatus[] = ['PENDIENTE', 'REVISADO', 'RESUELTO', 'DESCARTADO'];

export type FeedbackMeta = {
  kind: FeedbackKind;
  comment: string;
  /** Qué ha leído mal: claves de FEEDBACK_AREAS */
  areas?: string[];
  reporterName?: string;
  reporterEmail?: string;
  companyId?: string;
  companyName?: string;
  /** Entorno de BC desde donde se envía; lo pone el servidor (getEffectiveBcConfig), no el navegador */
  bcTenantId?: string;
  bcEnvironment?: string;
  /** Cliente activo en OCRbecentis (multi-cliente) */
  clientName?: string;
  fileName?: string;
  invoiceNo?: string;
  partyNo?: string;
  partyName?: string;
  /** Lo que leyó la app del PDF (propuesta, proveedor/cliente, avisos, texto leído…) */
  detected?: unknown;
  /** Cómo estaba el formulario en pantalla al enviar el feedback (lo que el usuario corrigió) */
  form?: unknown;
  /** Resultado del envío a BC, si lo hubo (documento creado o error) */
  result?: unknown;
  pageUrl?: string;
  /** App/despliegue de origen; lo pone el servidor, no el navegador */
  source?: string;
};

export const FEEDBACK_AREAS: { key: string; label: string }[] = [
  { key: 'party', label: 'Proveedor / cliente' },
  { key: 'number', label: 'Nº de factura' },
  { key: 'dates', label: 'Fechas' },
  { key: 'amounts', label: 'Importes / totales' },
  { key: 'tax', label: 'IVA / IGI' },
  { key: 'lines', label: 'Líneas / cuentas' },
  { key: 'split', label: 'Separación de facturas' },
  { key: 'bc', label: 'Error al enviar a BC' },
  { key: 'other', label: 'Otro' },
];

/** Vercel no acepta peticiones de más de 4,5 MB: dejamos margen para el multipart. */
export const MAX_TOTAL_BYTES = 4_200_000;
export const MAX_SCREENSHOTS = 8;
export const MAX_COMMENT = 5000;
export const MAX_RAW_TEXT = 15000;
const MAX_JSON = 400_000;

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined) || undefined;

/** Limpia y acota lo que llega del navegador (o de otro despliegue). Devuelve un error si no es válido. */
export function sanitizeMeta(raw: unknown): { meta?: FeedbackMeta; error?: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Faltan los datos del feedback.' };
  const r = raw as Record<string, unknown>;
  const kind = r.kind === 'VENTA' ? 'VENTA' : r.kind === 'COMPRA' ? 'COMPRA' : null;
  if (!kind) return { error: 'Tipo de factura no válido.' };
  const comment = str(r.comment, MAX_COMMENT);
  if (!comment) return { error: 'Escribe un comentario con lo que la app ha detectado mal.' };
  const json = (v: unknown) => {
    if (v == null) return undefined;
    try {
      const s = JSON.stringify(v);
      return s.length <= MAX_JSON ? JSON.parse(s) : { truncated: true, preview: s.slice(0, 20000) };
    } catch {
      return undefined;
    }
  };
  return {
    meta: {
      kind,
      comment,
      areas: Array.isArray(r.areas) ? r.areas.filter((a): a is string => typeof a === 'string' && FEEDBACK_AREAS.some(x => x.key === a)) : undefined,
      reporterName: str(r.reporterName, 120),
      reporterEmail: str(r.reporterEmail, 200),
      companyId: str(r.companyId, 120),
      companyName: str(r.companyName, 200),
      bcTenantId: str(r.bcTenantId, 80),
      bcEnvironment: str(r.bcEnvironment, 80),
      clientName: str(r.clientName, 200),
      fileName: str(r.fileName, 300),
      invoiceNo: str(r.invoiceNo, 120),
      partyNo: str(r.partyNo, 60),
      partyName: str(r.partyName, 200),
      detected: json(r.detected),
      form: json(r.form),
      result: json(r.result),
      pageUrl: str(r.pageUrl, 500),
      source: str(r.source, 120),
    },
  };
}

/** Recorta el texto leído del PDF antes de enviarlo (puede ser muy largo). */
export function trimRawText(t: unknown): string | undefined {
  if (typeof t !== 'string' || !t) return undefined;
  return t.length > MAX_RAW_TEXT ? t.slice(0, MAX_RAW_TEXT) + '\n…[recortado]' : t;
}
