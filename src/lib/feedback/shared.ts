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
 *   invoice     documento de origen: el PDF de la factura o los ficheros del extracto (opcional, 0..MAX_DOCUMENTS)
 *   screenshot  capturas de pantalla (0..MAX_SCREENSHOTS)
 */

export type FeedbackKind = 'COMPRA' | 'VENTA' | 'EXTRACTO';
export const FEEDBACK_KINDS: FeedbackKind[] = ['COMPRA', 'VENTA', 'EXTRACTO'];
export const KIND_LABEL: Record<FeedbackKind, string> = { COMPRA: 'Compra', VENTA: 'Venta', EXTRACTO: 'Extracto' };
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

export const FEEDBACK_AREAS: { key: string; label: string; kinds: FeedbackKind[] }[] = [
  { key: 'party', label: 'Proveedor / cliente', kinds: ['COMPRA', 'VENTA'] },
  { key: 'number', label: 'Nº de factura', kinds: ['COMPRA', 'VENTA'] },
  { key: 'dates', label: 'Fechas', kinds: ['COMPRA', 'VENTA'] },
  { key: 'amounts', label: 'Importes / totales', kinds: ['COMPRA', 'VENTA'] },
  { key: 'tax', label: 'IVA / IGI', kinds: ['COMPRA', 'VENTA'] },
  { key: 'lines', label: 'Líneas / cuentas', kinds: ['COMPRA', 'VENTA'] },
  { key: 'split', label: 'Separación de facturas', kinds: ['COMPRA', 'VENTA'] },
  { key: 'read', label: 'Lectura del fichero', kinds: ['EXTRACTO'] },
  { key: 'match', label: 'Ya en BC / en el diario', kinds: ['EXTRACTO'] },
  { key: 'counter', label: 'Contrapartida propuesta', kinds: ['EXTRACTO'] },
  { key: 'apply', label: 'Liquidación de facturas', kinds: ['EXTRACTO'] },
  { key: 'missing', label: 'Movimientos que faltan o sobran', kinds: ['EXTRACTO'] },
  { key: 'bc', label: 'Error al enviar a BC', kinds: ['COMPRA', 'VENTA', 'EXTRACTO'] },
  { key: 'other', label: 'Otro', kinds: ['COMPRA', 'VENTA', 'EXTRACTO'] },
];

/** Vercel no acepta peticiones de más de 4,5 MB: dejamos margen para el multipart. */
export const MAX_TOTAL_BYTES = 4_200_000;
export const MAX_SCREENSHOTS = 8;
export const MAX_DOCUMENTS = 10;
export const MAX_COMMENT = 5000;
export const MAX_RAW_TEXT = 15000;
const MAX_JSON = 400_000;

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined) || undefined;

/** Limpia y acota lo que llega del navegador (o de otro despliegue). Devuelve un error si no es válido. */
export function sanitizeMeta(raw: unknown): { meta?: FeedbackMeta; error?: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Faltan los datos del feedback.' };
  const r = raw as Record<string, unknown>;
  const kind = FEEDBACK_KINDS.find(k => k === r.kind);
  if (!kind) return { error: 'Tipo de documento no válido.' };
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
