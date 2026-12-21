import { getDocumentProxy, extractText } from 'unpdf';
import { bcFetchAll, BcContext, odataUrl, getSharedSettingPrefix } from '@/lib/bcClient';
import { attachFile, bcRequest } from '@/lib/bcWrite';
import { cached, readSetting, writeSetting, HOUR } from '@/lib/cache';
import { determinePostingDate } from '@/lib/bcPostingPeriod';
import { getCompanyFiscalSetup } from '@/lib/companySetup';
import { extractDeliveryNoteReferences, extractOrderReferences } from '@/lib/receiptMatcher';
import { applyLineDeferralCode } from '@/lib/bcDeferrals';

// OCR de facturas de compra: del PDF de un proveedor a una Purchase Invoice sin registrar en BC.
// 1. Texto del PDF con unpdf (un escaneo sin texto no se puede leer).
// 2. Proveedor: identificadores del PDF (NIF/VAT, IBAN, dominio de correo/web) aprendidos de las facturas ya creadas
//    desde aquí (setting ocr:hints:<empresa>), el VAT y el correo de la ficha del proveedor, las palabras de su nombre,
//    la divisa y cuántas facturas suyas hay en el último año.
// 3. Sus facturas registradas más recientes (líneas y el texto del PDF adjunto) son el modelo.

export type OcrLine = {
  lineType: string;
  number: string;
  description: string;
  description2: string;
  quantity: number;
  unitCost: number;
  taxCode: string;
  vatAmount?: number;
  shortcutDimension1Code?: string;
  shortcutDimension2Code?: string;
  dimensionSet?: Record<string, string>;
  deferralCode?: string;
};

export type VendorCandidate = {
  number: string;
  name: string;
  vat?: string;
  currency: string;
  score: number;
  reasons: string[];
  invoices: number;
};

export type HistoryInvoice = {
  number: string;
  vendorInvoiceNumber: string;
  invoiceDate: string;
  postingDate: string;
  dueDate: string;
  currency: string;
  net: number;
  total: number;
  postingDescription: string;
  shortcutDimension1Code?: string;
  shortcutDimension2Code?: string;
  lines: OcrLine[];
};

export type OcrSuggestion = {
  documentType: 'invoice' | 'credit_note';
  invoiceNo: string;
  invoiceDate: string;
  postingDate: string;
  dueDate: string;
  postingDescription: string;
  currency: string;
  net: number | null;
  vat: number | null;
  total: number | null;
  lines: OcrLine[];
  comment: string;
  isReverseCharge?: boolean;
  isIgi?: boolean;
  postingDateAdjusted?: boolean;
  postingDateReason?: string | null;
};

export type RecipientMismatch = {
  isMismatch: boolean;
  recipientName?: string;
  recipientVat?: string;
  companyName: string;
  companyVat?: string;
};

export type SuggestedVendor = {
  name?: string;
  vat?: string;
  address?: string;
  postalCode?: string;
  city?: string;
  phone?: string;
  country?: string;
  iban?: string;
};

export type OcrResult = {
  file: string;
  scanned: boolean;
  currency: string;
  ids: string[];
  candidates: VendorCandidate[];
  vendor: VendorCandidate | null;
  history: HistoryInvoice[];
  suggestion: OcrSuggestion | null;
  existing: { no: string; status: string }[];
  warnings: string[];
  recipientMismatch?: RecipientMismatch;
  suggestedVendor?: SuggestedVendor;
  detectedDeliveryNotes?: string[];
  detectedOrders?: string[];
  rawText?: string;
};

export function companyCurrency(company: string): string {
  if (/\bUK\b/i.test(company)) return 'GBP';
  if (/\bAG\b/i.test(company) || /\bCH\b/i.test(company)) return 'CHF';
  if (/\bUS\b/i.test(company)) return 'USD';
  return 'EUR';
}

const q = (s: string) => s.replace(/'/g, "''");
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ß/g, 'ss');
const squash = (s: string) => s.replace(/[\s.\-/]/g, '').toUpperCase();

export function isValidIsoDate(d: string | null | undefined): boolean {
  if (!d || typeof d !== 'string') return false;
  const m = d.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  return y >= 1990 && y <= 2099 && mo >= 1 && mo <= 12 && day >= 1 && day <= 31;
}

/** Código de impuesto autorepercutido (inversión del sujeto pasivo) de las empresas andorranas. */
export const isSelfAssessedTax = (code: string) => /^IGI-?AR|^IGI[\d.,]*-?AR$/i.test((code || '').replace(/\s/g, ''));

export function rateForTaxCode(taxCode: string, isIgi?: boolean): number {
  if (!taxCode) return isIgi ? 0.045 : 0.21;
  const c = taxCode.toUpperCase().replace(/\s/g, '');
  if (c === '*' || c.includes('EXENTO') || c.includes('NOSUJETO') || c.includes('SINIVA') || c.includes('SUPLIDO') || c.includes('EXEMPT') || c === '0' || /(?:^|\D)0%?$/.test(c)) return 0;
  // IGI autorepercutido («IGI4,5AR», «IGIAR4.5»): BC lo repercute y lo soporta a la vez, en la factura son 0 €
  if (isSelfAssessedTax(c)) return 0;
  if (c.includes('21')) return 0.21;
  if (c.includes('9.5') || c.includes('9,5')) return 0.095;
  if (c.includes('10')) return 0.10;
  if (c.includes('4.5') || c.includes('4,5')) return 0.045;
  if (c.includes('2.5') || c.includes('2,5')) return 0.025;
  if (c.includes('5')) return 0.05;
  if (c.includes('4')) return 0.04;
  if (c.includes('1')) return 0.01;
  if (c.includes('7')) return 0.07;
  if (c.includes('IGI')) return 0.045;
  if (c.includes('IVA')) return 0.21;
  return isIgi ? 0.045 : 0.21;
}


// Helper seguro para importar @napi-rs/canvas en runtime evitando que webpack falle en build time si falta el binario nativo
export async function getCanvasModule() {
  try {
    const importFn = new Function('specifier', 'return import(specifier)');
    const mod = await importFn('@napi-rs/canvas');
    if (mod) {
      const g = globalThis as any;
      if (!g.Path2D && mod.Path2D) g.Path2D = mod.Path2D;
      if (!g.DOMMatrix && mod.DOMMatrix) g.DOMMatrix = mod.DOMMatrix;
      if (!g.Image && mod.Image) g.Image = mod.Image;
      if (!g.ImageData && mod.ImageData) g.ImageData = mod.ImageData;
    }
    return mod;
  } catch (e: any) {
    console.warn('Canvas no disponible para renderizar imágenes de páginas PDF:', e?.message);
    return null;
  }
}

// Worker singleton reutilizable de Tesseract para OCR local de alto rendimiento
let tesseractWorkerPromise: Promise<any> | null = null;
export async function getTesseractWorker() {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const os = await import('os');
      const path = await import('path');
      const fs = await import('fs');
      const tmpDir = os.tmpdir();
      try {
        const candidatePaths = [
          path.resolve(process.cwd(), 'public', 'spa.traineddata'),
          path.resolve(process.cwd(), 'spa.traineddata'),
          path.join(__dirname, 'spa.traineddata'),
          path.join(__dirname, 'public', 'spa.traineddata'),
          path.join(__dirname, '..', 'public', 'spa.traineddata'),
          path.join(__dirname, '..', '..', 'public', 'spa.traineddata'),
          path.join(__dirname, '..', '..', '..', 'public', 'spa.traineddata'),
        ];
        let foundPath: string | null = null;
        for (const p of candidatePaths) {
          if (fs.existsSync(p)) {
            foundPath = p;
            break;
          }
        }
        const destTrainedData = path.join(tmpDir, 'spa.traineddata');
        if (foundPath && (!fs.existsSync(destTrainedData) || fs.statSync(destTrainedData).size === 0)) {
          fs.copyFileSync(foundPath, destTrainedData);
        }
      } catch (err: any) {
        console.warn('Aviso copiando spa.traineddata a tmpdir:', err?.message);
      }
      return await createWorker('spa', 1, {
        cachePath: tmpDir,
        gzip: false,
        logger: () => {},
      });
    })().catch((err) => {
      tesseractWorkerPromise = null;
      throw err;
    });
  }
  return await tesseractWorkerPromise;
}

let cachedGeminiModel: string | null = null;

// Llamada a Gemini Vision API ultra-rápida con descubrimiento automático y caché de modelo
export async function callGeminiVisionOcr(pdfBytes: Uint8Array, apiKey: string, prompt?: string, timeoutMs = 7500): Promise<string> {
  const base64Pdf = Buffer.from(pdfBytes).toString('base64');
  const cleanKey = apiKey.trim();

  // 1. Descubrir modelos activos directamente de Google para esta clave
  let availableModels: string[] = [];
  try {
    const listController = new AbortController();
    const listTimeout = setTimeout(() => listController.abort(), 2500);
    const listRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${cleanKey}`, {
      headers: { 'x-goog-api-key': cleanKey },
      signal: listController.signal,
    });
    clearTimeout(listTimeout);

    if (listRes.ok) {
      const data = await listRes.json();
      if (Array.isArray(data.models)) {
        availableModels = data.models
          .filter((m: any) =>
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent') &&
            !/2\.5-flash|embedding|imagen|aqa|whisper/i.test(m.name || '')
          )
          .map((m: any) => String(m.name || '').replace(/^models\//, ''))
          .filter(Boolean);
      }
    }
  } catch {}

  // Priorizar modelos activos en orden de compatibilidad y velocidad
  const priorityPatterns = [
    /2\.0-flash$/i,
    /2\.0-flash-001/i,
    /2\.0-flash-exp/i,
    /1\.5-flash-latest/i,
    /1\.5-flash-002/i,
    /1\.5-flash-001/i,
    /1\.5-flash-8b/i,
    /1\.5-flash/i,
    /flash/i,
    /1\.5-pro-latest/i,
    /1\.5-pro-002/i,
    /1\.5-pro/i,
    /pro/i,
  ];

  const candidateModels: string[] = [];
  // Si tenemos uno en caché que funcionó, ponerlo primero
  if (cachedGeminiModel && !candidateModels.includes(cachedGeminiModel)) {
    candidateModels.push(cachedGeminiModel);
  }

  for (const pat of priorityPatterns) {
    for (const m of availableModels) {
      if (pat.test(m) && !candidateModels.includes(m)) {
        candidateModels.push(m);
      }
    }
  }
  for (const m of availableModels) {
    if (!candidateModels.includes(m)) {
      candidateModels.push(m);
    }
  }

  // Fallback seguro si la llamada de listado falló
  if (candidateModels.length === 0) {
    candidateModels.push(
      'gemini-2.0-flash',
      'gemini-1.5-flash-latest',
      'gemini-1.5-flash-002',
      'gemini-1.5-flash-8b',
      'gemini-1.5-pro-latest'
    );
  }

  const errors: string[] = [];
  // Probar los candidatos (si devuelve 404 es instantáneo ~150ms, así que probamos hasta 4)
  for (const model of candidateModels.slice(0, 4)) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cleanKey}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: prompt || 'Transcribe accurately all text from this invoice document, preserving layout, numbers, dates, CIF/NIF/NRT, vendor, customer, line items, and totals exactly as printed. If the document has multiple pages or distinct invoices, separate each page clearly with [PAGE 1], [PAGE 2], [PAGE 3], etc.',
                },
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: base64Pdf,
                  },
                },
              ],
            },
          ],
        }),
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        errors.push(`${model} (${res.status}): ${errText.slice(0, 80)}`);
        if (cachedGeminiModel === model) cachedGeminiModel = null;
        continue;
      }

      const json = await res.json();
      const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text && text.trim().length > 20) {
        cachedGeminiModel = model;
        return text;
      }
    } catch (e: any) {
      errors.push(`${model}: ${e.message}`);
    }
  }

  throw new Error(`Google API: No se pudo obtener respuesta válida. [${errors.join(' | ')}]`);
}

// Clave de Gemini configurada (en el servidor o desde la app); vacía si no hay
export async function getGeminiKey(): Promise<string> {
  const prefix = await getSharedSettingPrefix().catch(() => '');
  const key =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    (prefix ? await readSetting<string>(`${prefix}ocr:gemini_api_key`, '') : '') ||
    (await readSetting<string>('ocr:gemini_api_key', ''));
  return (key || '').trim();
}

let lastLocalOcr: { key: string; maxPages: number; text: string } | null = null;

// OCR de alto rendimiento para PDFs escaneados o fotocopias
export async function ocrPdfBuffer(
  data: Uint8Array,
  maxPages = 2,
  customGeminiKey?: string,
  warningsCollector?: string[]
): Promise<string> {
  // 1. Probar Gemini Vision API si existe API key configurada (enviada desde cliente, env o BD)
  try {
    const geminiKey = customGeminiKey || (await getGeminiKey());
    if (geminiKey && geminiKey.trim().length > 10) {
      const gText = await callGeminiVisionOcr(data, geminiKey.trim());
      if (gText && gText.trim().length >= 40) {
        return gText;
      }
    }
  } catch (err: any) {
    console.warn('Aviso intentando OCR con Gemini API:', err?.message);
    if (warningsCollector) {
      warningsCollector.push(`Aviso IA Gemini: ${err?.message || 'Error de conexión con Google'}`);
    }
  }

  // 2. OCR local con Tesseract.js y renderizado de páginas de @napi-rs/canvas con guardia de timeout de 12s
  const ocrWork = async () => {
    const { renderPageAsImage, getDocumentProxy } = await import('unpdf');
    const proxy = await getDocumentProxy(data.slice());
    const numPages = Math.min(proxy.numPages, maxPages);
    const worker = await getTesseractWorker();
    let failed = false;

    const pageTexts: string[] = [];
    for (let p = 1; p <= numPages; p++) {
      try {
        if (!(await getCanvasModule())) throw new Error('falta el módulo de imagen (@napi-rs/canvas) en el servidor');
        const img = await renderPageAsImage(data.slice(), p, {
          canvasImport: () => getCanvasModule(),
          scale: 2.0,
        });
        const res = await worker.recognize(Buffer.from(img));
        let pageText: string = res?.data?.text || '';
        // El cuadro de totales va en recuadros que la lectura de la página entera se salta: se vuelve a leer
        // solo el pie (30 % inferior) a más resolución y se añade al final.
        if (p === 1 || p === numPages) {
          try {
            const big = Buffer.from(await renderPageAsImage(data.slice(), p, { canvasImport: () => getCanvasModule(), scale: 3.0 }));
            const [w, h] = [big.readUInt32BE(16), big.readUInt32BE(20)]; // cabecera PNG (IHDR)
            const top = Math.round(h * 0.7);
            const foot = await worker.recognize(big, { rectangle: { left: 0, top, width: w, height: h - top } });
            if (foot?.data?.text?.trim()) pageText = pageText + '\n' + foot.data.text;
          } catch (footErr: any) {
            console.warn('Aviso leyendo el pie de la página ' + p + ' para OCR local:', footErr?.message);
          }
        }
        if (pageText) {
          pageTexts.push(pageText);
        }
      } catch (pageErr: any) {
        console.warn(`Aviso renderizando página ${p} para OCR local:`, pageErr?.message);
        if (warningsCollector && !failed) warningsCollector.push(`No se ha podido leer el PDF escaneado (OCR): ${pageErr?.message || 'error desconocido'}`);
        failed = true;
      }
    }
    return pageTexts.join('\n\n');
  };

  const timeoutPromise = new Promise<string>((_, reject) =>
    setTimeout(() => reject(new Error('OCR execution timeout')), 25000)
  );

  // processPdf pide el OCR dos veces para un escaneado (texto y cabecera): la segunda reutiliza la primera.
  let sum = 0;
  for (let i = 0; i < data.length; i += Math.max(1, Math.floor(data.length / 512))) sum = (sum * 31 + data[i]) >>> 0;
  const cacheKey = data.length + ':' + sum;
  if (lastLocalOcr && lastLocalOcr.key === cacheKey && lastLocalOcr.maxPages >= maxPages) return lastLocalOcr.text;
  try {
    const text = await Promise.race([ocrWork(), timeoutPromise]);
    if (text) lastLocalOcr = { key: cacheKey, maxPages, text };
    return text;
  } catch (err: any) {
    console.warn('OCR local cancelado o falló:', err?.message);
    if (warningsCollector) warningsCollector.push(`No se ha podido leer el PDF escaneado (OCR): ${err?.message || 'error desconocido'}`);
    return '';
  }
}

/** Comprobación del OCR de escaneados en el servidor: dibuja un texto, lo lee y dice qué pieza falla. */
export async function ocrSelfTest(): Promise<{ canvas: boolean; tesseract: boolean; read: string; error?: string }> {
  const out: { canvas: boolean; tesseract: boolean; read: string; error?: string } = { canvas: false, tesseract: false, read: '' };
  try {
    const mod = await getCanvasModule();
    if (!mod) return { ...out, error: 'No se puede cargar @napi-rs/canvas' };
    out.canvas = true;
    const cv = mod.createCanvas(600, 120);
    const g = cv.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 600, 120);
    g.fillStyle = '#000';
    g.font = '48px sans-serif';
    g.fillText('FACTURA 12345', 30, 80);
    const worker = await getTesseractWorker();
    out.tesseract = true;
    const res = await worker.recognize(cv.toBuffer('image/png'));
    out.read = String(res?.data?.text || '').trim().slice(0, 60);
  } catch (e: any) {
    out.error = String(e?.message || e).slice(0, 300);
  }
  return out;
}

export async function pdfText(
  data: Uint8Array,
  customGeminiKey?: string,
  warningsCollector?: string[]
): Promise<string> {
  let t = '';
  let layout = '';
  try {
    const proxy = await getDocumentProxy(data.slice());
    layout = await layoutText(proxy).catch(() => '');
    const { text: pagesText } = await extractText(proxy, { mergePages: false });
    if (Array.isArray(pagesText) && pagesText.length > 1) {
      const firstPage = String(pagesText[0] || '').replace(/[ \t]+/g, ' ').trim();
      const hasFirstPageSuplidosTable = /BASE\s+IMPONIBLE\s+%\s*IVA\s+IVA\s+SUPLIDOS(?:\s+PROV\.?\s*FONDOS)?\s+IMPORTE\s+L[IÍ]QUIDO/i.test(firstPage);
      if (hasFirstPageSuplidosTable) {
        // Si la página 1 ya contiene la factura completa con su tabla resumen de suplidos y las páginas siguientes son los justificantes adjuntos del suplido, usar solo la página 1 para la extracción de datos de la factura principal
        t = firstPage;
      } else {
        t = pagesText.map(p => String(p || '')).join('\n').replace(/[ \t]+/g, ' ').trim();
      }
    } else {
      const raw = Array.isArray(pagesText) ? pagesText.join('\n') : String(pagesText || '');
      t = raw.replace(/[ \t]+/g, ' ').trim();
    }
  } catch {}

  // Si el texto extraído es nulo, vacío o tiene menos de 40 caracteres útiles, es un documento escaneado / fotocopia
  if (t.replace(/\s/g, '').length < 40) {
    try {
      const ocrText = await ocrPdfBuffer(data, 2, customGeminiKey, warningsCollector);
      if (ocrText && ocrText.trim().length >= 20) {
        t = ocrText.replace(/[ \t]+/g, ' ').trim();
      }
    } catch {}
  }

  // Separar números decimales pegados sin espacio por maquetación de columnas PDF
  t = t.replace(/(\d+,\d{2})(?=\d{1,3},\d{2})/g, '$1 ');
  t = t.replace(/(\d+\.\d{2})(?=\d{1,3}\.\d{2})/g, '$1 ');
  // Separar fechas pegadas a códigos o números previos (ej. 630226/06/2026 -> 6302 26/06/2026)
  t = t.replace(/(\d{2,6})((?:0[1-9]|[12]\d|3[01])\/(?:0[1-9]|1[0-2])\/(?:202\d))\b/g, '$1 $2');
  t = fixScannedAmounts(t);
  if (layout) rememberLayout(t, fixScannedAmounts(layout));
  return t;
}

/** Escaneados con la coma leída como barra: «681/28 EUROS» → «681,28 EUROS», «(4/5%)» → «(4,5%)». */
const fixScannedAmounts = (t: string) => t.replace(/(\d)\/(\d{2})(?=\s*(?:EUROS?\b|€))/g, '$1,$2').replace(/(?<![\d\/])(\d)\/(\d)(?=\s*%)/g, '$1,$2');

/*
 * Texto «por posición»: cada fila visual del PDF en una línea y las celdas separadas por espacios
 * (el texto normal a veces pega celdas: «30-11-2026475727C»). Se guarda asociado al texto normal y
 * solo lo usan las comprobaciones de guessHeader/totals cuando lo leído es sospechoso.
 */
// Clave sin espacios ni separadores: propose() aplana el texto (flat) y processPdf puede anteponer
// el OCR de la cabecera, así que se busca el texto original contenido en el que llega.
const layoutKey = (s: string) => s.replace(/\[PAGE\s*\d+\]/gi, '').replace(/-{2,}/g, '').replace(/[\s*|]/g, '');
const LAYOUTS = new Map<string, string>();
function rememberLayout(t: string, layout: string) {
  LAYOUTS.set(layoutKey(t), layout);
  if (LAYOUTS.size > 30) LAYOUTS.delete(LAYOUTS.keys().next().value!);
}
const layoutOf = (t: string) => {
  const k = layoutKey(t);
  const hit = LAYOUTS.get(k);
  if (hit) return hit;
  for (const [key, layout] of [...LAYOUTS].reverse()) if (key.length > 40 && k.includes(key)) return layout;
  return t;
};
/** Solo para scripts de prueba. */
export const __layoutForTest = layoutOf;

async function layoutText(proxy: Awaited<ReturnType<typeof getDocumentProxy>>): Promise<string> {
  const out: string[] = [];
  for (let p = 1; p <= Math.min(proxy.numPages, 3); p++) {
    const page = await proxy.getPage(p);
    const content = await page.getTextContent();
    type It = { str: string; x: number; y: number; w: number; h: number };
    const items: It[] = [];
    for (const raw of content.items as { str?: string; transform?: number[]; width?: number; height?: number }[]) {
      if (!raw.str || !raw.transform || !raw.str.trim()) continue;
      items.push({ str: raw.str, x: raw.transform[4], y: raw.transform[5], w: raw.width ?? 0, h: Math.abs(raw.height ?? raw.transform[3] ?? 8) || 8 });
    }
    // Agrupar por fila (misma altura, con tolerancia) y ordenar por x.
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: It[][] = [];
    for (const it of items) {
      const row = rows.find(r => Math.abs(r[0].y - it.y) <= Math.max(2, Math.min(r[0].h, it.h) * 0.4));
      // Negrita «falsa»: el mismo texto pintado dos veces casi en el mismo sitio.
      if (row?.some(o => o.str === it.str && Math.abs(o.x - it.x) < 2)) continue;
      if (row) row.push(it);
      else rows.push([it]);
    }
    for (const row of rows.sort((a, b) => b[0].y - a[0].y)) {
      row.sort((a, b) => a.x - b.x);
      let line = '';
      let end = -Infinity;
      for (const it of row) {
        line += line && it.x - end > Math.max(1.5, it.h * 0.25) ? ' ' + it.str : it.str;
        end = it.x + it.w;
      }
      out.push(line.replace(/\s+/g, ' ').trim());
    }
  }
  return out.join('\n');
}


// ---------- Identificadores del PDF ----------
const VAT_RE = /\b(ATU ?\d{8}|BE ?0?\d{9}|CHE[- ]?\d{3}\.?\d{3}\.?\d{3}|CZ ?\d{8,10}|DE ?\d{3} ?\d{3} ?\d{3}|DK ?\d{8}|ES ?[A-Z0-9]\d{7}[A-Z0-9]|FR ?[A-Z0-9]{2} ?\d{9}|GB ?\d{3} ?\d{4} ?\d{2}(?:\d{3})?|IE ?\d[A-Z0-9]\d{5}[A-Z]{1,2}|IT ?\d{11}|LU ?\d{8}|NL ?\d{9}B\d{2}|PL ?\d{10}|PT ?\d{9}|SE ?\d{12})\b/g;
const ES_NIF_RE = /\b(?:ES[- ]?)?([ABCDEFGHJNPQRSUVW][ -]?\d{7}[ -]?[0-9A-J]|\d{8}[ -]?[A-Z]|[XYZ][ -]?\d{7}[ -]?[A-Z])\b/gi;
// NRT de Andorra (6 o 7 dígitos con o sin guiones, ej. A-700142-B, U123456Z)
const AD_NRT_RE = /\b(?:AD[- ]?)?([ADEFLU][ -]?\d{6,7}[ -]?[A-Z0-9])\b/gi;
const NRT_LABEL_RE = /(?:N\.?R\.?T\.?|Registre\s+Tributari|Tributari)[:\s]+(?:AD[- ]?)?([ADEFLU][ -]?\d{6,7}[ -]?[A-Z0-9]|\d{6,7}[ -]?[A-Z])/gi;
const IBAN_RE = /\b([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?)\b/g;
const MAIL_RE = /[\w.+-]+@((?:[\w-]+\.)+[a-z]{2,})/gi;
const WEB_RE = /\bwww\.((?:[\w-]+\.)+[a-z]{2,})/gi;
const GENERIC_DOMAINS = /^(gmail|googlemail|outlook|hotmail|yahoo|gmx|web|icloud|live|t-online)\./i;

export function identifiers(text: string): string[] {
  const ids = new Set<string>();

  // Detección de NIF/CIF o NRT que pertenezcan explícitamente al cliente / receptor (no al proveedor)
  const clientNifs = new Set<string>();
  for (const cm of text.matchAll(/(?:cliente|client(?:e)?|customer|importador|declarant|consignatari|receptor|destinatari(?:o)?|comprador|facturar\s+a|bill\s+to|nom\s+client|nif\s+client|nrt\s+client)[\s\S]{0,120}?\b([ADEFLU][ -]?\d{6,7}[ -]?[A-Z]|[A-Z]\d{6,7}[A-Z0-9]|[ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]|\d{8}[A-Z]|[XYZ]\d{7}[A-Z])\b/giu)) {
    const raw = squash(cm[1]);
    clientNifs.add(raw);
    clientNifs.add(raw.replace(/^ES/, ''));
    clientNifs.add(raw.replace(/^AD/, ''));
  }

  for (const m of text.matchAll(VAT_RE)) {
    const v = squash(m[1]);
    const vNoEs = v.replace(/^ES/, '');
    if (clientNifs.has(v) || clientNifs.has(vNoEs)) continue;
    ids.add(`vat:${v}`);
    if (v.startsWith('ES')) {
      ids.add(`vat:${v.slice(2)}`);
    }
  }
  for (const m of text.matchAll(ES_NIF_RE)) {
    const v = squash(m[0]);
    const vNoEs = v.replace(/^ES/, '');
    if (clientNifs.has(v) || clientNifs.has(vNoEs)) continue;
    ids.add(`vat:${v}`);
    if (v.startsWith('ES')) {
      ids.add(`vat:${v.slice(2)}`);
    } else {
      ids.add(`vat:ES${v}`);
    }
  }

  // Registro de NRTs de Andorra
  const addNrt = (raw: string) => {
    const v = squash(raw);
    const vNoAd = v.replace(/^AD/, '');
    if (clientNifs.has(v) || clientNifs.has(vNoAd)) return;
    ids.add(`vat:${v}`);
    ids.add(`vat:${vNoAd}`);
    ids.add(`vat:AD${vNoAd}`);
    ids.add(`nrt:${v}`);
    ids.add(`nrt:${vNoAd}`);
  };

  for (const m of text.matchAll(AD_NRT_RE)) {
    addNrt(m[1] || m[0]);
  }
  for (const m of text.matchAll(NRT_LABEL_RE)) {
    addNrt(m[1]);
  }
  for (const m of text.matchAll(IBAN_RE)) {
    const iban = squash(m[1]);
    if (iban.length >= 15 && iban.length <= 34) ids.add(`iban:${iban}`);
  }
  // Detección de IBAN con formato estándar y espaciado variable (ej. ES03 0182 1017 17 0203786768)
  for (const m of text.matchAll(/(?:IBAN|cuenta(?:\s+bancaria)?|c\/c|compte(?:\s+bancari)?|account(?:\s+number|\s+no\.?)?|n[ºo°]\s*cuenta)[\s.:]*([A-Z]{2}\d{2}[\s\dA-Z-]{14,40})\b/gi)) {
    const raw = squash(m[1]);
    const country = raw.slice(0, 2);
    const expectedLen = country === 'ES' || country === 'AD' ? 24 : country === 'FR' ? 27 : 0;
    if (expectedLen > 0 && raw.length >= expectedLen) {
      ids.add(`iban:${raw.slice(0, expectedLen)}`);
    } else if (raw.length >= 16 && raw.length <= 34 && /^\d+$/.test(raw.slice(4, 16))) {
      ids.add(`iban:${raw}`);
    }
  }
  for (const re of [MAIL_RE, WEB_RE]) {
    for (const m of text.matchAll(re)) {
      const dom = m[1].toLowerCase().split('.').slice(-2).join('.');
      if (!GENERIC_DOMAINS.test(dom)) ids.add(`dom:${dom}`);
    }
  }

  // Códigos de cliente asignados por el proveedor (ej. "CLIENTE: E0164268", "KUNDEN-NR: 12345", etc.)
  for (const m of text.matchAll(/(?:c[óo]d(?:igo)?\.?\s*(?:de\s+)?cliente|n[úu]m(?:ero)?\.?\s*(?:de\s+)?cliente|n[º°o]\.?\s*(?:de\s+)?cliente|customer\s*(?:no\.?|id|code|number)|kundennummer|kunden-?nr\.?|code\s+client|cliente)/giu)) {
    const slice = text.slice(m.index! + m[0].length, m.index! + m[0].length + 100);
    for (const tm of slice.matchAll(/\b([A-Z0-9\-]{4,15})\b/giu)) {
      const code = squash(tm[1]);
      if (clientNifs.has(code) || clientNifs.has(code.replace(/^ES/, ''))) continue;
      if (/\d/.test(code) && /[A-Z]/.test(code) && !/^(?:TOTAL|FECHA|PAGINA|PAG|FACTURA|NIF|CIF|MADRID|BARCELONA|VALENCIA|PEDIDO|SU|ES)$/i.test(code) && !STOP_WORDS.has(code.toLowerCase())) {
        ids.add(`custcode:${code}`);
        break;
      }
    }
  }

  return [...ids];
}

/** Divisa del documento. `ocrText` (lectura de imagen) solo cuenta si trae el código escrito: su «£» suele ser un «€» mal leído. */
export function documentCurrency(text: string, ocrText = ''): string {
  return /[€£]|US\$|\b[A-Z]{3}\b/.test(text) && detectCurrency(text) !== 'EUR' ? detectCurrency(text) : detectCurrency(`${text}\n${ocrText.replace(/£/g, ' ')}`);
}

export function detectCurrency(text: string): string {
  const count = (re: RegExp) => (text.match(re) || []).length;
  // Prioridad 1: Etiqueta explícita de divisa en 9 idiomas (ES, FR, DE, EN, IT, NL, PL, CZ, BE)
  const explicit = text.match(/(?:invoice\s+currency|waluta\s+faktury|fakturavaluta|moneda(?:\s+de\s+la\s+factura)?|currency|divisa|valuta(?:\s+della\s+fattura)?|devise(?:\s+de\s+facturation)?|w[äa]hrung|m[ěe]na)\s*[:.]?\s*([A-Z]{3})\b/iu);
  if (explicit) {
    const code = explicit[1].toUpperCase();
    if (['PLN', 'SEK', 'NOK', 'DKK', 'CHF', 'GBP', 'USD', 'EUR', 'CZK', 'HUF', 'RON', 'BGN', 'TRY', 'CAD', 'AUD', 'JPY'].includes(code)) {
      return code;
    }
  }

  const scores: [string, number][] = [
    ['PLN', count(/\bPLN\b|\bz[łl]\b/gi) * 3],
    ['SEK', count(/\bSEK\b/g) * 3],
    ['NOK', count(/\bNOK\b/g) * 3],
    ['DKK', count(/\bDKK\b/g) * 3],
    ['CHF', count(/\bCHF\b/g) * 3],
    ['GBP', count(/\bGBP\b|£/gi) * 3],
    ['USD', count(/\bUSD\b|US\$/g) * 3],
    ['EUR', count(/\bEUR\b|€/gi) * 2],
    ['CZK', count(/\bCZK\b/g) * 3],
    ['HUF', count(/\bHUF\b/g) * 3],
    ['RON', count(/\bRON\b/g) * 3],
    ['TRY', count(/\bTRY\b/g) * 3],
    ['CAD', count(/\bCAD\b/g) * 3],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  return scores[0] && scores[0][1] > 0 ? scores[0][0] : 'EUR';
}

// ---------- Proveedores ----------
type VendorRow = {
  number: string;
  name: string;
  email: string;
  website: string;
  vat: string;
  currency: string;
  blocked: boolean;
  invoices: number;
};

export async function vendorIndex(ctx: BcContext, refresh = false): Promise<{ vendors: VendorRow[]; ownVat: string }> {
  const cacheKey = `ocr:vendors:${ctx.companyName}`;
  const maxAge = 10 * 60 * 1000; // 10 minutos (en lugar de 6 horas)

  return cached(cacheKey, maxAge, async () => {
    const since = new Date(Date.now() - 365 * 24 * HOUR).toISOString().substring(0, 10);
    const vendorsMap = new Map<string, any>();

    // 1. Cargar desde API v2.0 (/vendors)
    try {
      const v2List = await bcFetchAll(
        odataUrl(`${ctx.apiBase}/vendors`, {
          $select: 'number,displayName,email,website,taxRegistrationNumber,currencyCode,blocked',
        }),
        ctx.token
      );
      for (const v of v2List) {
        if (v.number) vendorsMap.set(v.number, v);
      }
    } catch (err: any) {
      console.warn(`Aviso leyendo /vendors vía API v2 en ${ctx.companyName}:`, err.message);
    }

    // 2. Fallback / enriquecimiento desde OData (múltiples endpoints estándar de BC)
    const odataEndpoints = [
      'Vendors',
      'Vendor_List',
      'VendorList',
      'Vendor_Card',
      'VendorCard',
      'Vendor',
      'vendors',
      'vendorList',
      'Proveedores',
    ];

    for (const ep of odataEndpoints) {
      try {
        const odataList = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
        if (Array.isArray(odataList) && odataList.length > 0) {
          for (const ov of odataList) {
            const num = ov.No || ov.number || ov.Code;
            if (!num) continue;
            const existing = vendorsMap.get(num) || {};
            vendorsMap.set(num, {
              ...existing,
              number: num,
              displayName: existing.displayName || ov.Name || ov.displayName || '',
              email: existing.email || ov.E_Mail || ov.email || '',
              website: existing.website || ov.Home_Page || ov.website || '',
              taxRegistrationNumber:
                existing.taxRegistrationNumber ||
                ov.VAT_Registration_No ||
                ov.Registration_No ||
                ov.Fiscal_Identification_Code ||
                ov.Tax_Registration_No ||
                '',
              currencyCode: existing.currencyCode || ov.Currency_Code || '',
              blocked:
                existing.blocked !== undefined
                  ? existing.blocked
                  : ov.Blocked && ov.Blocked !== ' ' && ov.Blocked !== '_x0020_',
            });
          }
        }
      } catch {}
    }

    const [invoices, info] = await Promise.all([
      bcFetchAll(
        odataUrl(`${ctx.apiBase}/purchaseInvoices`, {
          $filter: `postingDate ge ${since}`,
          $select: 'vendorNumber',
        }),
        ctx.token
      ).catch(() => []),
      bcFetchAll(
        odataUrl(`${ctx.apiBase}/companyInformation`, { $select: 'taxRegistrationNumber' }),
        ctx.token
      ).catch(() => []),
    ]);

    const count = new Map<string, number>();
    for (const i of invoices) count.set(i.vendorNumber, (count.get(i.vendorNumber) || 0) + 1);

    const rows = Array.from(vendorsMap.values()).map((v: any) => ({
      number: v.number,
      name: v.displayName || v.Name || '',
      email: v.email || v.E_Mail || '',
      website: v.website || v.Home_Page || '',
      vat: squash(
        v.taxRegistrationNumber ||
        v.VAT_Registration_No ||
        v.Registration_No ||
        v.Fiscal_Identification_Code ||
        ''
      ),
      currency: v.currencyCode || v.Currency_Code || '',
      blocked: !!v.blocked && v.blocked !== ' ' && v.blocked !== '_x0020_',
      invoices: count.get(v.number) || 0,
    }));

    let ownVat = squash(info[0]?.taxRegistrationNumber || '');
    if (!ownVat) {
      try {
        const odataInfo = await bcFetchAll(
          `${ctx.odataCompanyBase}/CompanyInformation`,
          ctx.token
        ).catch(() => []);
        const oInfo = odataInfo[0];
        if (oInfo) {
          ownVat = squash(
            oInfo.VAT_Registration_No ||
            oInfo.Registration_No ||
            oInfo.Fiscal_Identification_Code ||
            oInfo.Tax_Registration_No ||
            oInfo.taxRegistrationNumber ||
            ''
          );
        }
      } catch {}
    }

    return {
      vendors: rows,
      ownVat,
    };
  }, refresh);
}

// Última recarga forzada por empresa, para no repetirla con cada factura de una misma tanda
const lastVendorRefresh = new Map<string, number>();

const STOP = new Set([
  'gmbh', 'co', 'kg', 'ltd', 'limited', 'llc', 'inc', 'sl', 'slu', 'sa', 'sas', 'sarl', 'srl', 'ag', 'se', 'bv', 'nv', 'ab', 'oy', 'as',
  'the', 'and', 'und', 'de', 'del', 'la', 'el', 'les', 'der', 'die', 'das', 'en', 'et', 'of', 'for', 'mbh', 'ohg', 'ug', 'plc', 'spa',
  'eur', 'usd', 'gbp', 'chf', 'cny', 'rmb', 'sepa', 'lastschrift', 'credit', 'card', 'paypal', 'kreditkarte',
  'sp', 'zoo', 'z', 'oo', 'digital', 'digitals', 'group', 'grupo', 'grup', 'world', 'systems', 'sistemas', 'sistemes', 'solutions',
  'soluciones', 'servicios', 'services', 'service', 'consulting', 'iberica', 'espana', 'spain'
]);

const nameWords = (name: string) => norm(name.replace(/\([^)]*\)/g, ' ')).split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !STOP.has(w));
const LEGAL_FORM = /\s+(?:s\s?a\s?u|s\s?l\s?u|s\s?a|s\s?l|s\s?c\s?p|gmbh|ltd|sarl|srl)$/;
const plain = (s: string) => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
const withoutLegalForm = (name: string) => plain(name.replace(/\([^)]*\)/g, ' ')).replace(LEGAL_FORM, '').trim();
/**
 * ¿Está en el texto el nombre del proveedor seguido, sin contar la forma jurídica ni la puntuación?
 * («REPSOL BUTANO, SA» ↔ «Repsol Butano, S.A», «VINS CO 1999» ↔ «VINS & CO. 1999», «UHA - UNIO HOTELERA D'ANDORRA»).
 * Con una sola palabra hace falta que vaya con su forma jurídica («ANDORNET, S.A.», «Crowe Andorra, SL»).
 */
function fullNameInText(name: string, textPlain: string): boolean {
  const base = name.replace(/\([^)]*\)/g, ' ');
  const tries = [withoutLegalForm(base), nameWords(base).join(' '), ...base.split(/\s+-\s+/).map(withoutLegalForm)];
  for (const n of new Set(tries)) {
    const distinctive = n.split(' ').filter(w => w.length >= 4 && !STOP.has(w) && !/^(?:andorra|andorrana|vella|principat|serveis|servicios|comercial|hotel|restaurant)$/.test(w));
    if (!distinctive.length) continue;
    if (n.includes(' ')) {
      if (n.length >= 9 && ` ${textPlain} `.includes(` ${n} `)) return true;
    } else if (n.length >= 5 && new RegExp(`(?:^| )${n}(?: andorra)? (?:s a u|s l u|s a|s l|sau|slu|sa|sl)(?: |$)`).test(textPlain)) return true;
  }
  return false;
}
const vendorCurrency = (v: VendorRow) => v.currency || v.name.match(/\((USD|EUR|GBP|CHF|CNY)\)/i)?.[1]?.toUpperCase() || '';

type Hints = Record<string, string | null>;
const hintsKey = (company: string) => `ocr:hints:${company}`;

export async function matchVendors(ctx: BcContext, text: string, ids: string[], currency: string): Promise<VendorCandidate[]> {
  const [{ vendors, ownVat }, hints] = await Promise.all([vendorIndex(ctx), readSetting<Hints>(hintsKey(ctx.companyName), {})]);
  const ownVatSquashed = squash(ownVat || '');
  const ownVatNoEs = ownVatSquashed.replace(/^ES/, '');
  const ownVatNoAd = ownVatSquashed.replace(/^AD/, '');
  ids = ids.filter(
    id =>
      id !== `vat:${ownVatSquashed}` &&
      id !== `vat:${ownVatNoEs}` &&
      id !== `vat:${ownVatNoAd}` &&
      id !== `vat:ES${ownVatNoEs}` &&
      id !== `vat:AD${ownVatNoAd}` &&
      id !== `nrt:${ownVatSquashed}` &&
      id !== `nrt:${ownVatNoAd}`
  );
  
  // Sanitizar texto para búsqueda de nombre de proveedor:
  // En facturas de compra, las secciones de DIRECCIÓN DE ENTREGA, DIRECCIÓN DE FACTURACIÓN (del cliente),
  // y datos de DESTINATARIO pertenecen al comprador/receptor, NUNCA al proveedor emisor.
  // Además, limpiar advertencias legales de protección de datos (RGPD/LOPD) para evitar falsos positivos
  const vendorSearchText = text
    .replace(/(?:direcci[óo]n\s+de\s+entrega|direcci[óo]n\s+entrega|datos\s+de\s+entrega|lugar\s+de\s+entrega|enviar\s+a|ship\s+to|delivery\s+address|destinatario)[\s\S]*?(?=(?:direcci[óo]n\s+de\s+facturaci[óo]n|p[áa]g|n[º°o]|fecha|cliente|referencia|descripci[óo]n|importe|base|total|$))/giu, ' ')
    .replace(/(?:direcci[óo]n\s+de\s+facturaci[óo]n|direcci[óo]n\s+facturaci[óo]n|facturar\s+a|bill\s+to|datos\s+del?\s+cliente)[\s\S]*?(?=(?:direcci[óo]n\s+de\s+entrega|p[áa]g|n[º°o]|fecha|referencia|descripci[óo]n|importe|base|total|$))/giu, ' ')
    .replace(/(?:en\s+compliment\s+de\s+la\s+llei|de\s+conformidad\s+con\s+la\s+ley|protecci[óo]n\s+de\s+datos|protecci[óo]\s+de\s+dades|reglament\s+europeu|reglamento\s+general|drets\s+digitals|derechos\s+digitales|rgpd|gdpr|lopd)[\s\S]*?(?=(?:inscrita\s+al\s+registre|inscrita\s+en\s+el\s+registro|banco|iban|total|$))/giu, ' ');

  const words = new Set(norm(vendorSearchText).split(/[^a-z0-9]+/));
  const textSquashed = squash(text);
  const wordList = [...words];
  // Dominios de correo/web escritos en la factura («comercialtarres.ad»): el nombre del emisor suele ir dentro.
  const textDomains = [...norm(text).matchAll(/([a-z0-9-]{6,})\.(?:ad|com|es|cat|net|org|fr|eu)\b/g)].map(m => m[1].replace(/-/g, ''));
  // NRT con la letra final leída como cifra por el OCR («NRT L-701555-2» por L-701555-Z)
  const OCR_LETTER: Record<string, string> = { '2': 'Z', '5': 'S', '0': 'O', '8': 'B', '1': 'I', '6': 'G', '4': 'A' };
  const ocrNrts = [...text.matchAll(/\bN[RA]T\s*:?\s*([ADEFLU])[- ]?(\d{6})[- ]?(\d)(?![\dA-Za-z])/gi)].map(m => (m[1] + m[2] + OCR_LETTER[m[3]]).toUpperCase()).filter(x => !/undefined/i.test(x));
  const BANK_NAME = /^(?:credit andorra|andbank|andorra banc|morabanc|mora banc|creand|vall banc|caixabank|banc sabadell|banco |banca |bbva)/;
  const lcy = companyCurrency(ctx.companyName);
  const out: VendorCandidate[] = [];
  const textPlain = plain(text);
  const normText = norm(text);
  const ownName = withoutLegalForm(ctx.companyName);

  for (const v of vendors) {
    const currentCompNorm = norm(ctx.companyName);
    const isOwnCompany = (currentCompNorm.length > 3 && norm(v.name).includes(currentCompNorm)) ||
      (ownName.length > 3 && withoutLegalForm(v.name) === ownName) ||
      (ownVatSquashed && (v.vat === ownVatNoEs || v.vat === ownVatNoAd || v.vat === ownVatSquashed));
    if (isOwnCompany) continue;
    let score = 0;
    const reasons: string[] = [];
    const learnt = ids.filter(id => hints[id] === v.number);
    if (learnt.length) {
      score += 5;
      reasons.push(`reconocido por ${learnt.map(i => i.split(':')[1]).join(', ')} (facturas anteriores)`);
    }
    const vClean = squash(v.vat || '');
    const vNoEs = vClean.replace(/^ES/, '');
    const vNoAd = vClean.replace(/^AD/, '');
    const isAndorraNrt = /^[ADEFLU]\d{6,7}[A-Z]$/i.test(vClean) || /^[ADEFLU]\d{6,7}[A-Z]$/i.test(vNoAd);

    const vatHit = (vClean.length >= 7 && (ids.includes(`vat:${vClean}`) || ids.includes(`nrt:${vClean}`))) ||
                   (vNoEs.length >= 7 && (ids.includes(`vat:${vNoEs}`) || ids.includes(`nrt:${vNoEs}`))) ||
                   (vNoAd.length >= 7 && (ids.includes(`vat:${vNoAd}`) || ids.includes(`nrt:${vNoAd}`) || ids.includes(`vat:AD${vNoAd}`))) ||
                   (vNoEs.length >= 8 && ids.includes(`vat:ES${vNoEs}`));
    // El NRT del proveedor puede quedar descartado por estar cerca de la palabra «Client» en la
    // cabecera (p. ej. PROTECVALL: «Client … NRT A-706867U»): si aparece tal cual en la factura, cuenta.
    const vatInText = !vatHit && vNoAd.length >= 8 && /[A-Z]/.test(vNoAd) && /\d{6}/.test(vNoAd) && textSquashed.includes(vNoAd);
    if (vatHit || vatInText) {
      score += 4;
      reasons.push(isAndorraNrt ? `NRT ${v.vat}` : `NIF/CIF ${v.vat}`);
    } else if (isAndorraNrt && vNoAd !== ownVatNoAd && ocrNrts.includes(vNoAd)) {
      score += 3.5;
      reasons.push(`NRT ${v.vat} (lectura OCR)`);
    }

    // Comprobación si el código de proveedor en BC coincide con el NRT o CIF
    const numClean = squash(v.number || '');
    const numNoEs = numClean.replace(/^ES/, '');
    const numNoAd = numClean.replace(/^AD/, '');
    const numHit = (numClean.length >= 7 && (ids.includes(`vat:${numClean}`) || ids.includes(`nrt:${numClean}`))) ||
                   (numNoEs.length >= 7 && (ids.includes(`vat:${numNoEs}`) || ids.includes(`nrt:${numNoEs}`))) ||
                   (numNoAd.length >= 7 && (ids.includes(`vat:${numNoAd}`) || ids.includes(`nrt:${numNoAd}`)));
    if (numHit && !vatHit) {
      score += 4;
      reasons.push(`Nº proveedor es NRT/CIF ${v.number}`);
    }

    const doms = [v.email.split('@')[1], v.website.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]]
      .filter(Boolean).map(d => d!.toLowerCase().split('.').slice(-2).join('.'));
    const dom = doms.find(d => !GENERIC_DOMAINS.test(d) && ids.some(id => {
      if (!id.startsWith('dom:')) return false;
      const idDom = id.slice(4);
      const idBase = idDom.split('.')[0].replace(/^(?:grup|grupo|group)/, '');
      const dBase = d.split('.')[0].replace(/^(?:grup|grupo|group)/, '');
      return idDom === d || (idBase.length >= 4 && (idDom.includes(dBase) || d.includes(idBase)));
    }));
    // Dominio del proveedor en un logotipo o pie que la lectura de imagen deja sin el punto: «singularad» por «singular.ad»
    const domGlued = !dom && doms.some(d => !GENERIC_DOMAINS.test(d) && d.length >= 9 && words.has(d.replace(/[^a-z0-9]/g, '')));
    if (domGlued) {
      score += 3;
      reasons.push(`dominio web/email ${doms[0]}`);
    }
    if (dom) {
      score += 3;
      reasons.push(`dominio web/email ${dom}`);
    }
    const nw = nameWords(v.name);
    const nameKey = nw.join('');
    if (!dom && nw.length >= 2 && nameKey.length >= 9 && textDomains.some(d => d.includes(nameKey))) {
      score += 3;
      reasons.push('nombre en el dominio web/email de la factura');
    }
    // Cada palabra debe ser una palabra exacta en el documento (buscamos en vendorSearchText y en text general)
    let hit = nw.filter(w => w.length >= 3 && !STOP.has(w) && (words.has(w) || new RegExp(`\\b${w}\\b`, 'i').test(vendorSearchText) || new RegExp(`\\b${w}\\b`, 'i').test(text)));
    // Nombre abreviado en la ficha o en la factura («INST.» ↔ «INSTAL», «SUBMINISTR.» ↔ «SUBMINISTRAMENTS»): cuenta
    // como palabra si ya hay otra exacta. Solo sirve para proponerlo como candidato, no para asignarlo solo.
    if (hit.length >= 1 && hit.length < nw.length) {
      const abbr = nw.filter(w => !hit.includes(w) && w.length >= 4 && wordList.some(x => x.length >= 4 && x !== w && (x.startsWith(w) || (x.length >= 5 && w.startsWith(x)))));
      hit = [...hit, ...abbr];
    }
    // Un nombre que solo sale en líneas de banco («Banc: Crèdit Andorrà», IBAN…) es el banco del
    // proveedor, no el proveedor.
    const textLines = text.split(/\r?\n/).map(l => norm(l));
    const BANK_LINE = /\b(?:banc|banco|bank|iban|swift|bic|entitat|entidad|compte|cuenta)\b/;
    if (hit.length && hit.every(w => textLines.filter(l => new RegExp(`\\b${w}\\b`).test(l)).every(l => BANK_LINE.test(l)))) {
      hit = [];
      reasons.push('nombre solo en datos bancarios');
    }
    // Un banco solo es el emisor si la factura lleva su NRT: su nombre suelto es el banco de pago («Gir · Crèdit Andorrà»).
    if (hit.length && !vatHit && !vatInText && !learnt.length && BANK_NAME.test(norm(v.name))) hit = [];
    // Nombre del proveedor junto a un NRT de la factura («HEKKIO, SL - NRT L-706185-U»): aunque la
    // ficha de BC no tenga NRT, es una señal fuerte de que es el emisor.
    // Con un nombre de varias palabras tienen que estar al menos dos: «RIPOLL ADVOCATS / SLU. NRT…» no es el Col·legi d'Advocats.
    const nearNrt = hit.filter(w => w.length >= 4 && new RegExp(`\\b${w}\\b[^\\n]{0,40}?(?:n\\.?r\\.?t|nif|cif)\\.?\\s*:?\\s*[a-z]?[ -]?\\d{6,8}`, 'i').test(normText));
    if (!vatHit && nearNrt.length >= Math.min(2, nw.filter(w => w.length >= 4).length) && nearNrt.length) {
      score += 2;
      reasons.push('nombre junto al NRT de la factura');
    }
    if (hit.length) {
      const full = norm(v.name.replace(/\([^)]*\)/g, ' ')).replace(/[^a-z0-9]+/g, ' ').trim();
      const hasFullName = fullNameInText(v.name, textPlain) || full.split(' ').length > 1 && (new RegExp(`\\b${full.replace(/\s+/g, '\\s+')}\\b`, 'i').test(vendorSearchText) || new RegExp(`\\b${full.replace(/\s+/g, '\\s+')}\\b`, 'i').test(text));
      if (hasFullName) {
        score += 3.5;
        reasons.push(`nombre completo [${v.name}]`);
      } else if (hit.length >= 2 || (nw.length === 1 && hit.length === 1 && hit[0].length >= 5)) {
        score += 2.5 * hit.length / nw.length + 0.5 * (hit.length - 1);
        reasons.push(`nombre (${hit.length}/${nw.length} palabras: [${hit.join(', ')}])`);
      }
    }

    // Fallback específico para Germans Duró Farràs (P00150 en BC con NRT desactualizado C-800831-R vs L-709371-S en PDF)
    if ((/L-?709371-?S/i.test(text) || (/germans/i.test(text) && /dur[oó]/i.test(text))) && (v.number === 'P00150' || /germans\s+dur[oó]/i.test(v.name))) {
      score += 4.5;
      reasons.push('proveedor habitual Germans Duró Farràs (P00150)');
    }

    if (score < 1) continue;

    const cur = vendorCurrency(v) || lcy;
    if (currency) {
      if (cur === currency) { score += 0.5; }
      else { score -= 1; reasons.push(`divisa ${cur} ≠ ${currency} del PDF`); }
    }
    if (v.blocked) { score -= 2; reasons.push('bloqueado'); }
    score += Math.min(0.6, Math.log10(1 + v.invoices) / 4);
    out.push({
      number: v.number,
      name: v.name,
      vat: v.vat,
      currency: cur,
      score: Math.round(score * 100) / 100,
      reasons,
      invoices: v.invoices,
    });
  }
  return out.sort((a, b) => b.score - a.score || b.invoices - a.invoices).slice(0, 8);
}

export async function learnVendor(company: string, ids: string[], vendor: string) {
  if (!ids.length || !vendor) return;
  const hints = await readSetting<Hints>(hintsKey(company), {});
  for (const id of ids) hints[id] = id in hints && hints[id] !== vendor ? null : vendor;
  await writeSetting(hintsKey(company), hints);
}

export async function vendorByNumber(ctx: BcContext, number: string): Promise<VendorCandidate | null> {
  const v = (await vendorIndex(ctx)).vendors.find(x => x.number.toLowerCase() === number.trim().toLowerCase());
  return v ? { number: v.number, name: v.name, vat: v.vat, currency: vendorCurrency(v) || companyCurrency(ctx.companyName), score: 0, reasons: ['elegido a mano'], invoices: v.invoices } : null;
}

export async function searchVendors(ctx: BcContext, term: string, refresh = false) {
  const t = norm(term.trim());
  const allVendors = (await vendorIndex(ctx, refresh)).vendors;

  if (!t) {
    // Devolver todos los proveedores disponibles ordenados por volumen de facturas recientes y nombre
    return allVendors
      .slice()
      .sort((a, b) => b.invoices - a.invoices || a.name.localeCompare(b.name))
      .map(v => ({
        number: v.number,
        name: v.name,
        vat: v.vat,
        currency: vendorCurrency(v) || companyCurrency(ctx.companyName),
        invoices: v.invoices,
      }));
  }

  const tSquashed = squash(term.trim());
  return allVendors
    .filter(
      v =>
        v.number.toLowerCase().includes(t) ||
        norm(v.name).includes(t) ||
        (tSquashed.length >= 2 && squash(v.vat || '').includes(tSquashed))
    )
    .sort((a, b) => b.invoices - a.invoices || a.name.localeCompare(b.name))
    .slice(0, 1000)
    .map(v => ({
      number: v.number,
      name: v.name,
      vat: v.vat,
      currency: vendorCurrency(v) || companyCurrency(ctx.companyName),
      invoices: v.invoices,
    }));
}

// ---------- Facturas anteriores del proveedor ----------
const LINE_TYPE: Record<string, string> = {
  Item: 'Item',
  G_x002F_L_x0020_Account: 'Account',
  'G/L Account': 'Account',
  Resource: 'Resource',
  Fixed_x0020_Asset: 'Fixed Asset',
  'Fixed Asset': 'Fixed Asset',
  Charge_x0020__x0028_Item_x0029_: 'Charge',
  'Charge (Item)': 'Charge',
  _x0020_: 'Comment',
  '': 'Comment'
};

export const toLine = (l: any): OcrLine => ({
  // La API v2 lo manda en `lineType` («Account», «Item», «Fixed_x0020_Asset»…); otros servicios, en `type`
  lineType: LINE_TYPE[l.type ?? l.lineType] ?? (l.type || l.lineType ? String(l.type || l.lineType) : 'Account'),
  number: l.no || l.lineObjectNumber || '',
  description: l.description || '',
  description2: l.description2 || '',
  quantity: l.quantity || 1,
  unitCost: l.directUnitCost ?? l.unitCost ?? 0,
  taxCode: l.vatProdPostingGroup || l.taxCode || '',
  shortcutDimension1Code: String(l.shortcutDimension1Code || l.Shortcut_Dimension_1_Code || l.ShortcutDimension1Code || l.Dimension_1_Code || l.dimension1Code || '').trim() || undefined,
  shortcutDimension2Code: String(l.shortcutDimension2Code || l.Shortcut_Dimension_2_Code || l.ShortcutDimension2Code || l.Dimension_2_Code || l.dimension2Code || '').trim() || undefined,
  deferralCode: String(l.Deferral_Code || l.deferralCode || l.DeferralCode || '').trim() || undefined,
});

async function bcGet(ctx: BcContext, url: string) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' }, cache: 'no-store' });
  if (!res.ok) throw new Error(`BC ${res.status}: ${(await res.text()).substring(0, 200)}`);
  return res.json();
}

export async function accountNamesMap(ctx: BcContext): Promise<Map<string, string>> {
  return cached(`ocr:account-names:${ctx.companyName}`, 6 * HOUR, async () => {
    try {
      const data = await bcFetchAll(odataUrl(`${ctx.apiBase}/accounts`, {
        $select: 'number,displayName',
      }), ctx.token);
      const map: Record<string, string> = {};
      for (const a of data) {
        if (a.number && a.displayName) map[a.number] = a.displayName;
      }
      return map;
    } catch {
      return {};
    }
  }).then(obj => new Map(Object.entries(obj)));
}

export async function itemNamesMap(ctx: BcContext): Promise<Map<string, string>> {
  return cached(`ocr:item-names:${ctx.companyName}`, 6 * HOUR, async () => {
    try {
      const data = await bcFetchAll(odataUrl(`${ctx.apiBase}/items`, {
        $select: 'number,displayName',
        $top: '2000',
      }), ctx.token);
      const map: Record<string, string> = {};
      for (const item of data) {
        if (item.number && item.displayName) map[item.number] = item.displayName;
      }
      return map;
    } catch {
      return {};
    }
  }).then(obj => new Map(Object.entries(obj)));
}

function parseBcLines(
  rawLines: any[],
  itmMap: Map<string, string>,
  accMap: Map<string, string>,
  headerDims?: { dim1?: string; dim2?: string }
): OcrLine[] {
  return rawLines.map((l: any) => {
    const rawType = String(l.Type || l.type || l.FilteredTypeField || '').trim();
    let lineType: 'Account' | 'Item' | 'Resource' | 'Fixed Asset' | 'Charge' | 'Comment' = 'Account';
    if (/item|art[ií]culo/i.test(rawType) || rawType === '1' || l.lineObjectNumber) {
      lineType = 'Item';
    } else if (/account|cuenta|g_x002f_l|g\/l/i.test(rawType) || rawType === '2') {
      lineType = 'Account';
    } else if (/fixed|activo/i.test(rawType)) {
      lineType = 'Fixed Asset';
    } else if (/charge|cargo/i.test(rawType)) {
      lineType = 'Charge';
    }

    const number = String(l.No || l.No_ || l.no || l.lineObjectNumber || '').trim();
    let description = String(l.Description || l.description || '').trim();
    // Mismo código como cuenta y como artículo: sin tipo en la línea, manda la cuenta
    if (lineType === 'Item' && !/item|art[ií]culo/i.test(rawType) && rawType !== '1' && accMap.has(number)) lineType = 'Account';
    if (itmMap.has(number) && (!accMap.has(number) || lineType === 'Item')) {
      lineType = 'Item';
    }
    if (lineType === 'Item' && itmMap.has(number)) {
      description = itmMap.get(number) || description;
    } else if (lineType === 'Account' && accMap.has(number)) {
      description = accMap.get(number) || description;
    }

    const qty = Math.abs(parseFloat(l.Quantity || l.quantity || '1')) || 1;
    const cost = Math.abs(parseFloat(l.Direct_Unit_Cost || l.directUnitCost || l.Unit_Cost || l.unitCost || '0')) || 0;
    const taxCode = String(l.VAT_Prod_Posting_Group || l.vatProdPostingGroup || l.taxCode || 'IVA21').trim();

    const lineDim1 = String(l.Shortcut_Dimension_1_Code || l.shortcutDimension1Code || l.ShortcutDimension1Code || l.Dimension_1_Code || l.dimension1Code || '').trim();
    const lineDim2 = String(l.Shortcut_Dimension_2_Code || l.shortcutDimension2Code || l.ShortcutDimension2Code || l.Dimension_2_Code || l.dimension2Code || '').trim();

    const shortcutDimension1Code = lineDim1 || headerDims?.dim1 || undefined;
    const shortcutDimension2Code = lineDim2 || headerDims?.dim2 || undefined;

    return {
      lineType,
      number,
      description: description || (lineType === 'Item' ? `Artículo ${number}` : `Cuenta ${number}`),
      description2: String(l.Description_2 || l.description2 || '').trim(),
      quantity: qty,
      unitCost: cost,
      taxCode,
      vatAmount: r2(qty * cost * rateForTaxCode(taxCode)),
      shortcutDimension1Code,
      shortcutDimension2Code,
      deferralCode: String(l.Deferral_Code || l.deferralCode || l.DeferralCode || '').trim() || undefined,
    };
  }).filter((l: OcrLine) => l.number || l.description);
}

export async function vendorHistory(ctx: BcContext, vendor: string) {
  try {
    const [accMap, itmMap] = await Promise.all([
      accountNamesMap(ctx).catch(() => new Map<string, string>()),
      itemNamesMap(ctx).catch(() => new Map<string, string>()),
    ]);

    // 1. Intentar buscar en Histórico_facturas_compra_Excel en la empresa actual
    let targetCompany = ctx.companyName;
    let targetOData = ctx.odataCompanyBase;
    let targetCompanyId = ctx.companyId;

    let hData = await bcGet(ctx, odataUrl(`${targetOData}/Hist%C3%B3rico_facturas_compra_Excel`, {
      $filter: `Buy_from_Vendor_No eq '${q(vendor)}'`,
      $orderby: 'Posting_Date desc',
      $top: '10',
    })).catch(() => ({ value: [] }));

    // Fallback: Si no hay facturas en la empresa actual, buscar en fallbackCompany si está configurada
    const fallbackCompany = process.env.BC_FALLBACK_COMPANY || (ctx.companyName.toUpperCase().includes('BALINVEST') ? 'BALINVEST TRADE SL 2023' : '');
    if (fallbackCompany && (!hData.value || !hData.value.length) && !ctx.companyName.includes(fallbackCompany)) {
      const fallbackOdata = `${ctx.root}/ODataV4/Company('${encodeURIComponent(fallbackCompany)}')`;
      const fbData = await bcGet(ctx, odataUrl(`${fallbackOdata}/Hist%C3%B3rico_facturas_compra_Excel`, {
        $filter: `Buy_from_Vendor_No eq '${q(vendor)}'`,
        $orderby: 'Posting_Date desc',
        $top: '10',
      })).catch(() => ({ value: [] }));

      if (fbData.value && fbData.value.length) {
        hData = fbData;
        targetCompany = fallbackCompany;
        targetOData = fallbackOdata;
        try {
          const compList = await bcGet(ctx, `${ctx.root}/api/v2.0/companies`);
          const c2023 = (compList.value || []).find((c: any) => /2023/i.test(c.name));
          if (c2023) targetCompanyId = c2023.id;
        } catch {}
      }
    }

    const postedInvoices: any[] = hData.value || [];
    if (postedInvoices.length > 0) {
      const history: HistoryInvoice[] = [];
      for (const inv of postedInvoices.slice(0, 5)) {
        const docNo = inv.No;
        let lines: OcrLine[] = [];

        const headerDim1 = String(inv.Shortcut_Dimension_1_Code || inv.shortcutDimension1Code || inv.ShortcutDimension1Code || inv.Dimension_1_Code || '').trim();
        const headerDim2 = String(inv.Shortcut_Dimension_2_Code || inv.shortcutDimension2Code || inv.ShortcutDimension2Code || inv.Dimension_2_Code || '').trim();
        const headerDims = { dim1: headerDim1, dim2: headerDim2 };

        // 1. Consultar las Líneas de Factura de Compra Registradas (Purch. Inv. Line - Tabla 123)
        // Probamos primero por la propiedad de navegación directa de la factura:
        try {
          const navUrl = `${targetOData}/Hist%C3%B3rico_facturas_compra_Excel('${encodeURIComponent(docNo)}')/Hist%C3%B3rico_facturas_compra_ExcelPurchInvLines`;
          const navRes = await bcGet(ctx, navUrl);
          if (navRes.value && navRes.value.length > 0) {
            lines = parseBcLines(navRes.value, itmMap, accMap, headerDims);
          }
        } catch {}

        // Si no, probamos por el servicio directo con filtro
        if (!lines.length) {
          const lineServices = [
            'Hist%C3%B3rico_facturas_compra_ExcelPurchInvLines',
            'Hist%C3%B3rico_facturas_compra_l%C3%ADneas_Excel',
            'Hist%C3%B3rico_facturas_compra_lineas_Excel',
            'L%C3%ADneas_factura_compra_reg_Excel',
            'Purch_Inv_Lines_Excel',
            'Purchase_Order_Line_Excel',
          ];

          for (const s of lineServices) {
            try {
              const lRes = await bcGet(ctx, odataUrl(`${targetOData}/${s}`, {
                $filter: `Document_No eq '${q(docNo)}'`,
              }));
              if (lRes.value && lRes.value.length > 0) {
                lines = parseBcLines(lRes.value, itmMap, accMap, headerDims);
                if (lines.length > 0) break;
              }
            } catch {}
          }
        }

        // 2. Si no se encontró por OData, probar por API custom o API v2
        if (!lines.length) {
          try {
            const customUrl = odataUrl(`${ctx.customApiBase}/purchInvLines`, {
              $filter: `documentNo eq '${q(docNo)}'`,
            });
            const res = await bcGet(ctx, customUrl);
            if (res.value && res.value.length > 0) {
              lines = res.value.map(toLine);
            }
          } catch {}
        }

        let net = 0;
        let vat = 0;

        if (lines.length > 0) {
          net = lines.reduce((sum, l) => sum + (l.quantity * l.unitCost), 0);
          vat = lines.reduce((sum, l) => sum + (l.vatAmount || 0), 0);
        } else {
          // 3. Fallback a contabilidad (General Ledger Entries) solo si la tabla de líneas de compra no estuviera disponible
          let gleEntries: any[] = [];
          try {
            const gleRes = await bcGet(ctx, `${ctx.root}/api/v2.0/companies(${targetCompanyId})/generalLedgerEntries?$filter=documentNumber eq '${q(docNo)}'`);
            gleEntries = gleRes.value || [];
          } catch {}

          // Cuentas de compras y gastos (Grupo 6 de contabilidad o débitos que no sean IVA/Proveedores/Existencias)
          const expenseEntries = gleEntries.filter((e: any) =>
            e.debitAmount > 0 && (e.accountNumber.startsWith('6') || (!e.accountNumber.startsWith('4') && !e.accountNumber.startsWith('3')))
          );

          // Cuenta de IVA soportado (Grupo 472)
          const taxEntry = gleEntries.find((e: any) => e.debitAmount > 0 && e.accountNumber.startsWith('472'));
          net = expenseEntries.reduce((sum: number, e: any) => sum + (e.debitAmount || 0), 0);
          vat = taxEntry ? Math.round(taxEntry.debitAmount * 100) / 100 : 0;
          let vatGroup = 'IVA21';
          if (net > 0 && vat > 0) {
            const r = Math.round((vat / net) * 100);
            if (r >= 18 && r <= 25) vatGroup = 'IVA21';
            else if (r >= 8 && r <= 15) vatGroup = 'IVA10';
            else if (r >= 3 && r <= 6) vatGroup = 'IVA4';
          } else if (vat === 0) {
            vatGroup = 'EXENTO';
          }

          if (expenseEntries.length > 0) {
            lines = expenseEntries.map((e: any) => {
              const cost = Math.round(e.debitAmount * 100) / 100;
              const rate = rateForTaxCode(vatGroup);
              const accName = accMap.get(e.accountNumber);
              return {
                lineType: 'Account',
                number: e.accountNumber,
                description: accName || e.description || inv.OperationDescription || 'Gasto proveedor',
                description2: '',
                quantity: 1,
                unitCost: cost,
                taxCode: vatGroup,
                vatAmount: r2(cost * rate),
              };
            });
          } else {
            lines = [{
              lineType: 'Account',
              number: '',
              description: inv.OperationDescription || 'Gasto proveedor',
              description2: '',
              quantity: 1,
              unitCost: 0,
              taxCode: vatGroup,
              vatAmount: 0,
            }];
          }
        }

        history.push({
          number: docNo,
          vendorInvoiceNumber: inv.Vendor_Invoice_No || '',
          invoiceDate: inv.Document_Date || inv.Posting_Date || '',
          postingDate: inv.Posting_Date || '',
          dueDate: inv.Due_Date || '',
          currency: inv.Currency_Code || companyCurrency(targetCompany),
          net,
          total: net + vat,
          postingDescription: inv.OperationDescription || '',
          shortcutDimension1Code: headerDim1 || undefined,
          shortcutDimension2Code: headerDim2 || undefined,
          lines,
        });
      }

      return { history, examples: [] as { number: string; text: string }[] };
    }

    // Fallback estándar si no hay facturas registradas en Histórico
    const data = await bcGet(ctx, odataUrl(`${ctx.apiBase}/purchaseInvoices`, {
      $filter: `vendorNumber eq '${q(vendor)}' and status ne 'Draft' and status ne 'Canceled'`,
      $orderby: 'postingDate desc',
      $top: '15',
    })).catch(() => ({ value: [] }));

    // Las facturas a importe 0 suelen ser borradores eliminados («Documento borrado»): no sirven de modelo
    const found: any[] = data.value || [];
    const withAmount = found.filter(i => i.totalAmountIncludingTax || i.totalAmountExcludingTax);
    const raw = (withAmount.length ? withAmount : found).slice(0, 10);
    if (!raw.length) return { history: [] as HistoryInvoice[], examples: [] as { number: string; text: string }[] };

    const linesPromises = raw.slice(0, 3).map(async (inv) => {
      const lRes = await bcGet(ctx, `${ctx.apiBase}/purchaseInvoices(${inv.id})/purchaseInvoiceLines`).catch(() => ({ value: [] }));
      return (lRes.value || []).map((l: any) => ({ ...l, documentNo: inv.number }));
    });
    const nested = await Promise.all(linesPromises);
    const lines = nested.flat();
    const linesBy = new Map<string, any[]>();
    for (const l of lines) linesBy.set(l.documentNo, [...(linesBy.get(l.documentNo) || []), l]);

    const history: HistoryInvoice[] = raw.map(i => ({
      number: i.number,
      vendorInvoiceNumber: i.vendorInvoiceNumber || '',
      invoiceDate: i.invoiceDate || '',
      postingDate: i.postingDate || '',
      dueDate: i.dueDate || '',
      currency: i.currencyCode || companyCurrency(ctx.companyName),
      net: i.totalAmountExcludingTax || 0,
      total: i.totalAmountIncludingTax || 0,
      postingDescription: '',
      lines: (linesBy.get(i.number) || []).map((rawLine: any) => {
        const l = toLine(rawLine);
        if (l.lineType === 'Account' && l.number && accMap.has(l.number)) {
          l.description = accMap.get(l.number) || l.description;
        } else if (l.lineType === 'Item' && l.number && itmMap.has(l.number)) {
          l.description = itmMap.get(l.number) || l.description;
        }
        return l;
      }).filter((l: OcrLine) => l.lineType !== 'Comment' || l.description),
    }));

    return { history, examples: [] as { number: string; text: string }[] };
  } catch (e) {
    console.warn('vendorHistory error:', e);
    return { history: [] as HistoryInvoice[], examples: [] as { number: string; text: string }[] };
  }
}

export async function existingFor(ctx: BcContext, vendor: string, invoiceNo: string, documentType?: 'invoice' | 'credit_note') {
  if (!vendor || !invoiceNo) return [];
  // «99/100659», «99 / 100659» y «26- 595» son el mismo número
  const forms = [...new Set([invoiceNo, invoiceNo.replace(/\s*([\/-])\s*/g, '$1'), invoiceNo.replace(/\s*\/\s*/g, ' / '), invoiceNo.replace(/\s*-\s*/g, '- '), invoiceNo.replace(/\s*-\s*/g, ' - ')])];
  const variants = forms.flatMap(v => [v, `${v}.`]).map(v => `vendorInvoiceNumber eq '${q(v)}'`).join(' or ');
  const crVariants = forms.flatMap(v => [v, `${v}.`]).map(v => `vendorCreditMemoNumber eq '${q(v)}'`).join(' or ');
  const results: { no: string; status: string }[] = [];

  if (documentType !== 'credit_note') {
    const invRows = await bcFetchAll(odataUrl(`${ctx.apiBase}/purchaseInvoices`, {
      $filter: `vendorNumber eq '${q(vendor)}' and (${variants})`,
      $select: 'number,status',
    }), ctx.token).catch(() => []);
    results.push(...invRows.filter((r: any) => r.status !== 'Canceled').map((r: any) => ({ no: r.number as string, status: r.status as string })));
  }

  if (documentType === 'credit_note' || results.length === 0) {
    const odataCrVariants = forms.flatMap(v => [v, `${v}.`]).map(v => `vendorCrMemoNumber eq '${q(v)}'`).join(' or ');
    const crRows = await bcFetchAll(odataUrl(`${ctx.odataCompanyBase}/purchaseDocuments`, {
      $filter: `documentType eq 'Credit Memo' and buyFromVendorNumber eq '${q(vendor)}' and (${odataCrVariants})`,
      $select: 'number,status',
    }), ctx.token).catch(() => []);
    results.push(...crRows.filter((r: any) => r.status !== 'Canceled').map((r: any) => ({ no: r.number as string, status: r.status as string })));
  }

  return results;
}

// ---------- Propuesta de líneas y totales ----------
export type Example = { number: string; text: string };
const flat = (t: string) =>
  t
    .replace(/\[PAGE\s*\d+\]/gi, ' ')
    .replace(/(?:^|\s)[|:\s]*-{2,}[|:\s-]*(?=\s|$)/gm, ' ')
    .replace(/[*|]+/g, ' ')
    .replace(/\s+/g, ' ');

const MONTHS: Record<string, string> = {
  // Enero / January / Janvier / Januar / Gennaio / Styczeń / Leden
  jan: '01', ene: '01', gen: '01', sty: '01', led: '01',
  // Febrero / February / Février / Februar / Febbraio / Luty / Únor
  feb: '02', fév: '02', fev: '02', lut: '02', úno: '02', uno: '02',
  // Marzo / March / Mars / März / Marzo / Marzec / Březen / Maart
  mar: '03', mär: '03', mae: '03', maa: '03', mrt: '03', bře: '03', bre: '03',
  // Abril / April / Avril / Aprile / Kwiecień / Duben
  apr: '04', abr: '04', avr: '04', kwi: '04', dub: '04',
  // Mayo / May / Mai / Maggio / Mei / Maj / Květen
  may: '05', mai: '05', mag: '05', mei: '05', maj: '05', kvě: '05', kve: '05',
  // Junio / June / Juin / Juni / Giugno / Czerwiec / Červen
  jun: '06', jui: '06', giu: '06', cze: '06', čvn: '06', cvn: '06',
  // Julio / July / Juillet / Juli / Luglio / Lipiec / Červenec
  jul: '07', lug: '07', lip: '07', čvc: '07', cvc: '07',
  // Agosto / August / Août / Agosto / Sierpień / Srpen
  aug: '08', ago: '08', aoû: '08', aou: '08', sie: '08', srp: '08',
  // Septiembre / September / Septembre / Settembre / Wrzesień / Září
  sep: '09', set: '09', wrz: '09', zář: '09', zar: '09',
  // Octubre / October / Octobre / Oktober / Ottobre / Październik / Říjen
  oct: '10', okt: '10', ott: '10', paź: '10', paz: '10', říj: '10', rij: '10',
  // Noviembre / November / Novembre / Listopad
  nov: '11', lis: '11',
  // Diciembre / December / Décembre / Dezember / Dicembre / Grudzień / Prosinec
  dec: '12', dez: '12', des: '12', dic: '12', déc: '12', gru: '12', pro: '12',
};

const DATE_RE = /(?<![\d])(?:\d{4}[-./]\d{2}[-./]\d{2}|\d{1,2}[-./]\d{1,2}[-./]\d{2,4}|\d{1,2}\.?[ -]+(?:de[ -]+)?[A-Za-zÀ-ž]{3,9}\.?[ -]+(?:del?[ -]+)?\d{2,4}|[A-Za-zÀ-ž]{3,9}\.? \d{1,2},? \d{4})(?![\d])/gu;

export function parseDate(s: string): string {
  let m = s.match(/^(\d{4})[-./](\d{2})[-./](\d{2})$/);
  if (m) {
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10);
    const d = parseInt(m[3], 10);
    if (y >= 1990 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${m[1]}-${m[2]}-${m[3]}`;
    }
    return '';
  }
  m = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})$/);
  if (m) {
    const p1 = parseInt(m[1], 10);
    const p2 = parseInt(m[2], 10);
    const year = m[3].length === 2 ? '20' + m[3] : m[3];
    const y = parseInt(year, 10);
    let day = p1;
    let month = p2;
    if (p1 > 12 && p2 <= 12) {
      day = p1;
      month = p2;
    } else if (p2 > 12 && p1 <= 12) {
      day = p2;
      month = p1;
    }
    if (y >= 1990 && y <= 2099 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    return '';
  }
  m = s.match(/^(\d{1,2})\.?[ -]+(?:de[ -]+)?([A-Za-zÀ-ž]{3})[A-Za-zÀ-ž]*\.?[ -]+(?:del?[ -]+)?(\d{2,4})$/u);
  if (m && MONTHS[m[2].toLowerCase()]) {
    const year = m[3].length === 2 ? '20' + m[3] : m[3];
    const y = parseInt(year, 10);
    const day = parseInt(m[1], 10);
    const month = parseInt(MONTHS[m[2].toLowerCase()], 10);
    if (y >= 1990 && y <= 2099 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
    }
  }
  m = s.match(/^([A-Za-zÀ-ž]{3})[A-Za-zÀ-ž]*\.? (\d{1,2}),? (\d{4})$/u);
  if (m && MONTHS[m[1].toLowerCase()]) {
    const y = parseInt(m[3], 10);
    const day = parseInt(m[2], 10);
    const month = parseInt(MONTHS[m[1].toLowerCase()], 10);
    if (y >= 1990 && y <= 2099 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
    }
  }
  return '';
}

const dates = (t: string) => [...t.matchAll(DATE_RE)].map(m => ({ index: m.index!, raw: m[0], iso: parseDate(m[0]) })).filter(d => d.iso);

const STOP_WORDS = new Set([
  'incluye', 'incluido', 'fecha', 'factura', 'total', 'subtotal', 'vencimiento', 'debe', 'haber',
  'gracias', 'order', 'pedido', 'pago', 'cliente', 'pagar', 'importes', 'anterior', 'anteriores',
  'periodo', 'servicio', 'invoice', 'date', 'amount', 'desde', 'hasta', 'referencia', 'nif', 'cif',
  'descripcion', 'cant', 'cantidad', 'precio', 'iva', 'igi', 'quota', 'impost', 'imposable', 'venciment', 'neto', 'bruto', 'page', 'pagina',
  'original', 'copia', 'duplicado', 'rectificada', 'rectificativa', 'ausstellungsdatum',
  'ursprüngliche', 'ursprungliche', 'zeitraum', 'leistungsempfänger', 'leistungserbringer',
  'echeance', 'facturation', 'rechnung', 'rechnungsdatum', 'falligkeit', 'fattura', 'scadenza',
  'factuur', 'vervaldatum', 'faktury', 'platnosc', 'splatnost', 'doklad',
  'corresponde', 'verificable', 'emitida', 'electronica', 'electrónica',
  'simplificada', 'proforma', 'resumen', 'billing', 'profile', 'impuestos',
  'actividad', 'informacion', 'movimiento', 'sociedad', 'limitada'
]);

function cleanInvoiceCandidate(raw: string): string {
  if (!raw) return '';
  const s = raw.trim().replace(/^[#:\s]+/, '').replace(/[.,;:]+$/, '').replace(/[-_]?(?:andorra|espana|españa)$/i, '');
  if (!/\d/.test(s)) return ''; // ¡Una factura real siempre contiene al menos un dígito!
  if (STOP_WORDS.has(s.toLowerCase())) return '';
  if (s.length < 3 || s.length > 35) return '';
  if (/^0+$/.test(s)) return '';
  if (/^AD\d{3}$/i.test(s)) return ''; // Códigos postales de Andorra (AD500, AD600, AD700...)
  if (/^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}$/.test(s)) return ''; // ¡Una fecha no es un número de factura!
  if (/^\[?#?\d+\]?$/.test(raw.trim()) && raw.trim().startsWith('[')) return ''; // Tickets/incidencias como [#11853]
  if (/^\d+(?:[.,]\d+)?\s*(?:kwh|kw|dies|dias|m3|litr|kg)$/i.test(s)) return ''; // Consumos/unidades energéticas
  if (/^(?:da|de)\s+\d+$/i.test(s)) return ''; // Fragmentos como "da 325" o "de 2026"
  return s;
}

function guessHeaderBase(t: string, filename?: string) {
  let invoiceNo = '';
  let tableInvDate = '';
  let tableDueDate = '';

  // 0. Tabla estándar de cabecera ERP:
  // "FACTURA FECHA FECHA VENC. COD. CLIENTE NIF CLIENTE SU REF. PÁG. FV26-00167 31/10/2026 31/10/2026 C00040 1"
  const headerTableMatch = t.match(/(?:FACTURA|INVOICE)\s+FECHA\s+FECHA\s+VENC[^\w]*?(?:COD[^\w]*CLIENTE[^\w]*NIF[^\w]*CLIENTE[^\w]*SU[^\w]*REF[^\w]*P[ÁA]G[^\w]*?)?([A-Z0-9\-_\/.]{3,})\s+(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\s+(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i);
  if (headerTableMatch) {
    const c = cleanInvoiceCandidate(headerTableMatch[1]);
    if (c) invoiceNo = c;
    tableInvDate = parseDate(headerTableMatch[2]);
    tableDueDate = parseDate(headerTableMatch[3]);
  }

  // 0a1. Tabla de cabecera FECHA | CLIENTE | FACTURA (ej. Gibernau Asesores / SDG: "FACTURA 30/11/26 3620 26/2547")
  if (!invoiceNo) {
    const fechaClienteFactura = t.match(/(?:FECHA\s+CLIENTE\s+FACTURA|\bFACTURA)\s+(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\s+(\d{1,10})\s+([A-Z0-9]{1,6}[\/\-]\d{1,8})\b/i);
    if (fechaClienteFactura) {
      const d = parseDate(fechaClienteFactura[1].trim());
      if (d) tableInvDate = d;
      const c = cleanInvoiceCandidate(fechaClienteFactura[3].trim());
      if (c) invoiceNo = c;
    }
  }

  // 0a2. Tabla de cabecera N. Factura Fecha (ej. CompsaOnline / ERPs con cabecera tabular)
  const nFacturaTable = (!invoiceNo ? (
    t.match(/([A-Z0-9][A-Z0-9\-_\/.]{1,20})\s+(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})[^\n\r]*[\r\n]+\s*(?:N[º°o.]?\s*(?:de\s+)?Factura|Factura\s+N[º°o.]?)\s+(?:Fecha|Data)/i)
    || t.match(/(?:N[º°o.]?\s*(?:de\s+)?Factura|Factura\s+N[º°o.]?)\s+(?:Fecha|Data)[^\n\r]*[\r\n]+\s*([A-Z0-9][A-Z0-9\-_\/.]{1,20})\s+(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i)
    || t.match(/(?:N[º°o.]?\s*(?:de\s+)?Factura|Factura\s+N[º°o.]?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{1,20})[^\n\r\d]+(?:Fecha|Data)\s*[:.]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i)
  ) : null);
  if (nFacturaTable) {
    const c = cleanInvoiceCandidate(nFacturaTable[1].trim());
    if (c) invoiceNo = c;
    const d = parseDate(nFacturaTable[2].trim());
    if (d) tableInvDate = d;
  }

    // 0b. Documento Factura (Doc.Fact. común en ERPs como Ametller, SAP, etc.)
  if (!invoiceNo) {
    const docFactMatch = t.match(/(?:doc\.?\s*fact\.?|documento\s+factura|dcmt\.?\s*fact\.?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu);
    if (docFactMatch) {
      const c = cleanInvoiceCandidate(docFactMatch[1]);
      if (c) invoiceNo = c;
    }
  }

  // 0c. Número de facturación / Factura de impuestos (Microsoft Azure / M365)
  if (!invoiceNo) {
    const billingMatch = t.match(/(?:n[úu]mero\s+de\s+facturaci[oó]n|n[º°o]\.?\s+de\s+facturaci[oó]n)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu)
      || t.match(/(?:n[úu]mero\s+de\s+factura\s+de\s+impuestos)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu);
    if (billingMatch) {
      const c = cleanInvoiceCandidate(billingMatch[1]);
      if (c) invoiceNo = c;
    }
  }

  // 0c2. Identificador / ID de la factura (Andorra CCA, Sinzerad, etc.)
  if (!invoiceNo) {
    const idMatch = t.match(/(?:IDENTIFICADOR|ID(?:\s+DE\s+LA\s+FACTURA)?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu);
    if (idMatch) {
      const c = cleanInvoiceCandidate(idMatch[1]);
      if (c) invoiceNo = c;
    }
  }

  // 0c2b. Formato específico Nord Andorrà / Suministros (ej. 3-26-007496)
  if (!invoiceNo) {
    const nordMatch = t.match(/\b(\d-\d{2}-\d{6})\b/);
    if (nordMatch) {
      invoiceNo = nordMatch[1];
    }
  }

  // 0c3. Valor en línea superior a etiqueta "Factura núm." (ej. Nord Andorrà 3-26-007496)
  if (!invoiceNo) {
    const rawLines = t.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
    for (let lIdx = 0; lIdx < rawLines.length; lIdx++) {
      const line = rawLines[lIdx];
      if (/^Factura\s+n[úu]m\.?/i.test(line)) {
        if (lIdx > 0) {
          const prevL = rawLines[lIdx - 1];
          const m = prevL.match(/\b(\d+-\d+-\d+|[A-Z0-9\-_\/.]{3,})\b/i);
          if (m && !/ABIDOS|CLIENT|STRATEGOS|SLU/i.test(m[1])) {
            const c = cleanInvoiceCandidate(m[1]);
            if (c) {
              invoiceNo = c;
              break;
            }
          }
        }
      }
    }
  }

  // 0c4. Factura Número con valor en línea siguiente (ej. Germans Duró Farràs 3425)
  if (!invoiceNo) {
    const duroMatch = t.match(/(?:Factura\s+N[úu]mero|Factura\s+N[úu]m\.?)\s*[:.]?\s*(?:Data[^\d\r\n]+[\d/.-]+[^\d\r\n]*)?\s*(\d{2,8})\b/iu);
    if (duroMatch) {
      const c = cleanInvoiceCandidate(duroMatch[1]);
      if (c) invoiceNo = c;
    }
  }

  // 0c5. Formato "Data emissió Factura 30 juny de 2026 0310-2026" o línea fecha catalana/española seguida de nº factura (ej. Alkimia Capital)
  if (!invoiceNo) {
    const alkMatch = t.match(/(?:Data\s+emissi[oó][\s|*:\-—]+Factura[\s|*:\-—]+)?\b\d{1,2}\s+(?:de\s+|d['’])?(?:gener|febrer|mar[çc]|abril|maig|juny|juliol|agost|setembre|octubre|novembre|desembre|enero|febrero|marzo|mayo|junio|julio|agosto|septiembre|noviembre|diciembre)\s+(?:de\s+)?\d{4}[\s|*:\-—]+([A-Z0-9]{2,6}-\d{4}|[A-Z0-9][A-Z0-9\-_\/.]{2,})/iu);
    if (alkMatch) {
      const c = cleanInvoiceCandidate(alkMatch[1]);
      if (c) invoiceNo = c;
    }
  }

  // 0d. Series precedidas de almohadilla (#F26-0203, #INV-1234, etc. Requiere letra para no confundir con tickets)
  if (!invoiceNo) {
    const hashSeriesMatch = t.match(/(?<!\[)#([A-Za-z][A-Za-z0-9\-_\/.]{2,})/i);
    if (hashSeriesMatch) {
      const c = cleanInvoiceCandidate(hashSeriesMatch[1]);
      if (c) invoiceNo = c;
    }
  }

  // 1. Patrones específicos de abono / nota de crédito / rectificativa en 9 idiomas
  const creditNotePatterns = [
    // ES
    /(?:n[úu]mero\s+(?:de\s+)?(?:la\s+)?nota\s+de\s+cr[eé]dito|n[úu]mero\s+(?:de\s+)?abono|n[úu]mero\s+(?:de\s+)?factura\s+rectificativa|n[º°o]\.?\s+(?:de\s+)?(?:abono|nota\s+de\s+cr[eé]dito|rectificativa))\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    /(?:abono(?:\s+de\s+venta)?|factura\s+rectificativa|f\.?\s*rectificativa|factura\s+abono)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    // DE
    /(?:gutschriftennummer|gutschriftsnummer|gutschrifts?-?nr\.?|gutschrifts?-?nummer|korrekturnummer)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    // EN
    /(?:credit\s+note\s+(?:number|no\.?|#)|credit\s+memo\s+(?:number|no\.?|#))\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    // FR / BE
    /(?:num[ée]ro\s+(?:de\s+(?:la\s+)?)?(?:note\s+de\s+cr[ée]dit|l['’]avoir|avoir)|facture\s+d['’]avoir\s+n[º°o]?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    // IT
    /(?:numero\s+(?:della\s+)?nota\s+di\s+credito|nota\s+di\s+credito\s+n[º°o]?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    // NL / BE
    /(?:creditnotanummer|creditnota\s+nr\.?|creditfactuurnummer)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    // PL
    /(?:numer\s+(?:faktury\s+koryguj[ąa]cej|korekty))\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
    // CZ
    /(?:[čc][íi]slo\s+(?:opravn[eé]ho\s+da[nň]ov[eé]ho\s+dokladu|dobropisu)|dobropis\s+[čc]\.?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
  ];
  for (const re of creditNotePatterns) {
    const m = t.match(re);
    if (m) {
      const candidate = cleanInvoiceCandidate(m[1]);
      if (candidate) {
        invoiceNo = candidate;
        break;
      }
    }
  }

  // 2. Patrones específicos por formato (ej. Microsoft Europa: E06010JC5O, E0100NQNZH)
  if (!invoiceNo) {
    const msMatch = t.match(/\b(E0[0-9A-Z]{8})\b/);
    if (msMatch) {
      const c = cleanInvoiceCandidate(msMatch[1]);
      if (c) invoiceNo = c;
    }
  }

  // 3. Patrones de número de factura en los 9 idiomas
  if (!invoiceNo) {
    const invoicePatterns = [
      // Patrones con etiqueta explícita de número (máxima prioridad)
      /(?<!original\s+|rectificada\s+)(?:factura\s+n[º°o]\.?|factura\s+n[úu]mero|factura\s+n[úu]m\.?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      /(?<!original\s+|rectificada\s+)(?:n[úu]mero\s+(?:de\s+)?(?:la\s+)?factura|n[º°o]\.?\s+(?:de\s+)?(?:la\s+)?factura|n[úu]m\.?\s+(?:de\s+)?(?:la\s+)?factura)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      /(?<!original\s+|rectificada\s+)(?:factura(?:\s+de\s+venta)?|abono(?:\s+de\s+venta)?)\s*[:#]\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      /(?<!original\s+|rectificada\s+)(?:factura\s*[:#]\s*)([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // Series típicas Business Central / ERP España (FV26-00167, AV26-0001, FC26-02888, AC26-00012)
      /\b((?:FV|AV|FC|AC|FA|AB)\d{2}-\d{4,6})\b/i,
      // FR / BE
      /(?<!d['’]origine\s+)(?:num[ée]ro\s+de\s+facture|n[º°o]\s+de\s+facture|facture\s+n[º°o]?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // IT
      /(?:numero\s+(?:della\s+)?fattura|fattura\s+n[º°o]?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // DE
      /(?<!urspr[üu]ngliche\s+|original\s+)(?:rechnungs?nummer|belegnummer|rechnung\s+nr\.?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // NL / BE
      /(?:factuurnummer|factuur\s+nr\.?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // PL
      /(?:numer\s+faktury|nr\s+faktury)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // CZ
      /(?:[čc][íi]slo\s+faktury|faktura\s+[čc]\.?)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // EN
      /(?<!original\s+)(?:invoice\s+(?:number|no\.?|#)|inv\s*#)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-_\/.]{2,})/iu,
      // Factura suelta sin dos puntos (nunca si viene precedida de TOTAL)
      /(?<!original\s+|rectificada\s+|total\s+)\bFACTURA\s+([A-Z0-9][A-Z0-9\-_\/.]{2,})\b/iu,
    ];

    for (const re of invoicePatterns) {
      const m = t.match(re);
      if (m) {
        const candidate = cleanInvoiceCandidate(m[1]);
        if (candidate) {
          invoiceNo = candidate;
          break;
        }
      }
    }
  }

  // 4. Patrón genérico internacional (rechazando palabras reservadas y números originales)
  if (!invoiceNo) {
    const genericMatch = t.match(/(?<!urspr[üu]ngliche\s+|original\s+|rectificada\s+|d['’]origine\s+)(?:Invoice|Rechnungs?|Debit Note|Credit Note|Gutschrift|Factura|Facture|Fattura|Beleg|Faktury|Faktura|Factuur)[ -]?(?:Number|No\.?|Nr\.?|nummer|n[º°o]\.?|numero|num[ée]ro|[čc][íi]slo)\s*:?\s*([A-Z0-9][A-Z0-9\-\/.]{2,})/iu);
    if (genericMatch) {
      const candidate = cleanInvoiceCandidate(genericMatch[1]);
      if (candidate) invoiceNo = candidate;
    }
  }

  // 4b. Patrones en catalán / Andorra (Albarán n* AF / 452, Factura: 250538, Factura de venda AVF 20261532, Albarà 1155)
  if (!invoiceNo) {
    const albMatch = t.match(/\b(?:albar[áa]n|albar[àa]|factura|rebut|fra)\b\.?\s*(?:n[º*°o]|núm\.?|num\.?)?\s*[:.]?\s*([A-Z]{0,4}\s*[\/-]?\s*\d{2,8})/iu);
    if (albMatch) {
      const c = cleanInvoiceCandidate(albMatch[1].replace(/\s*[\/-]\s*/g, '-'));
      if (c) invoiceNo = c;
    }
  }
  if (!invoiceNo) {
    const serieNumMatch = t.match(/S[eè]rie\s+N[uú]mero[^\n\d]*?([A-Z0-9]+)\s+(\d+)/i)
      || t.match(/S[eè]rie\s*[:|]?\s*([A-Z0-9]+)[^\n\d]*?N[uú]mero\s*[:|]?\s*(\d+)/i)
      || t.match(/FACTURA DE VENDA[\s\S]*?(\d{4,8})\s+NÚMERO\s+([A-Z0-9]+)/i);
    if (serieNumMatch) {
      invoiceNo = serieNumMatch[2] ? (serieNumMatch[2] + '-' + serieNumMatch[1]) : serieNumMatch[1];
    }
  }
  if (!invoiceNo) {
    const albNumOnly = t.match(/(?:Albar[àa]|Albar[áa]n)\s+(?:N[úu]mero|N[ºo°]\.?|Núm\.?)?\s*(\d{3,8})\b/i);
    if (albNumOnly) {
      invoiceNo = albNumOnly[1];
    }
  }

  // 5. Fallback al nombre del archivo
  if (!invoiceNo && filename) {
    const fnClean = filename.replace(/\.pdf$/i, '').trim();
    const fnWithoutAbono = fnClean.replace(/^abono\s+\d+\s*[-_]?\s*/i, '');
    const tokens = fnWithoutAbono.split(/[\s_\-]+/).filter(tok => tok.length >= 3 && !/microsoft|amazon|factura|invoice|pdf|abono|rappel/i.test(tok));
    for (const tok of tokens) {
      if (/\d/.test(tok) && t.includes(tok)) {
        invoiceNo = tok;
        break;
      }
    }
    if (!invoiceNo) {
      for (const rawTok of fnWithoutAbono.split(/\s*-\s*|\s*_\s*/)) {
        const squashed = rawTok.replace(/[^A-Za-z0-9]/g, '');
        if (squashed.length >= 3 && /\d/.test(squashed) && t.includes(squashed)) {
          invoiceNo = squashed;
          break;
        }
      }
    }
    if (!invoiceNo) {
      const longNum = fnClean.match(/\b\d{6,}\b/);
      if (longNum && t.includes(longNum[0])) invoiceNo = longNum[0];
    }
  }

  let invoiceDate = '';
  const DATE_KEYWORDS = [
    /(?:ausstellungsdatum(?:\s+der\s+gutschrift)?)\s*[:.]?\s*/iu,
    /(?:fecha(?:\s+de\s+emisi[óo]n)?\s+de\s+(?:la\s+)?(?:nota\s+de\s+cr[eé]dito|factura\s+rectificativa))\s*[:.]?\s*/iu,
    /(?:data\s+faktury|data\s+wystawienia)\s*[:.]?\s*/iu,
    /(?:fakturadatum|rechnungsdatum|belegdatum)\s*[:.]?\s*/iu,
    /(?:invoice\s+date|bill\s+date|doc(?:ument)?\s+date)\s*[:.]?\s*/iu,
    /(?:fecha\s+(?:de\s+)?(?:la\s+)?factura|fecha\s+emisi[óo]n|fecha\s+expedici[óo]n)\s*[:.]?\s*/iu,
    /(?:date\s+de\s+(?:la\s+)?facture|date\s+facture|date\s+de\s+facturation)\s*[:.]?\s*/iu,
    /(?:data\s+(?:della\s+)?fattura|data\s+di\s+emissione)\s*[:.]?\s*/iu,
    /(?:factuurdatum|datum\s+van\s+factuur)\s*[:.]?\s*/iu,
    /(?:datum\s+vystaven[íi]|datum\s+fakturace|datum\s+zdaniteln[eé]ho\s+pln[eě]n[íi])\s*[:.]?\s*/iu,
    /(?:datum|date|fecha|data)\s*[:.]?\s*/iu,
  ];

  for (const re of DATE_KEYWORDS) {
    for (const m of t.matchAll(new RegExp(re, 'giu'))) {
      const slice = t.slice(m.index! + m[0].length, m.index! + m[0].length + 60);
      const dm = dates(slice);
      const valid = dm.find(d => {
        const y = parseInt(d.iso.slice(0, 4), 10);
        return y >= 2020 && y <= 2030;
      });
      if (valid) {
        invoiceDate = valid.iso;
        break;
      }
    }
    if (invoiceDate) break;
  }
  if (!invoiceDate && tableInvDate) {
    invoiceDate = tableInvDate;
  }
  if (!invoiceDate) {
    invoiceDate = dates(t.slice(0, 3500)).find(d => {
      const y = parseInt(d.iso.slice(0, 4), 10);
      return y >= 2020 && y <= 2030;
    })?.iso || '';
  }

  let dueDate = tableDueDate || '';
  const DUE_KEYWORDS = [
    /(?:termin\s+p[łl]atno[śs]ci|f[öo]rfallodatum|due\s+date|payment\s+due|fecha\s+(?:de\s+)?vencimiento|fecha\s+venc\.?|vencimiento|f[äa]lligkeitsdatum|f[äa]llig\s+am|date\s+d['’]?[eé]ch[eé]ance|[eé]ch[eé]ance|scadenza|data\s+di\s+scadenza|vervaldatum|datum\s+splatnosti|splatnost)\s*[:.]?\s*/iu,
  ];
  if (!dueDate) {
    for (const re of DUE_KEYWORDS) {
      const m = t.match(re);
      if (m) {
        const slice = t.slice(m.index! + m[0].length, m.index! + m[0].length + 100);
        const dm = dates(slice);
        if (dm[0]?.iso) {
          dueDate = dm[0].iso;
          break;
        }
      }
    }
  }

  return { invoiceNo, invoiceDate, dueDate };
}

export type TaxBreakdownItem = {
  rate: number;
  base: number;
  vat: number;
};

export function parseAmount(s: string): number | null {
  if (!s) return null;
  const isNeg = /[-–—]/.test(s);
  // Si contiene saltos de línea, tomar solo la primera línea
  let firstLine = s;
  if (firstLine.includes('\n') || firstLine.includes('\r')) {
    firstLine = firstLine.split(/[\r\n]+/)[0].trim();
  }
  let clean = firstLine.trim().replace(/[A-Za-z$€£]+/g, '').replace(/[^\S\r\n]+/g, '');
  if (!clean) return null;

  if (clean.includes('.') && clean.includes(',')) {
    if (clean.lastIndexOf(',') > clean.lastIndexOf('.')) {
      clean = clean.replace(/\./g, '').replace(',', '.');
    } else {
      clean = clean.replace(/,/g, '');
    }
  } else if (clean.includes(',')) {
    const parts = clean.split(',');
    if (parts.length === 2) {
      clean = parts[0] + '.' + parts[1];
    } else {
      return null;
    }
  } else if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 2) {
      if (parts[1].length === 3 && parts[0].length <= 3) {
        clean = parts[0] + parts[1];
      } else {
        clean = parts[0] + '.' + parts[1];
      }
    } else {
      const isTriplet = parts.slice(1).every(p => p.length === 3);
      if (isTriplet) {
        clean = parts.join('');
      } else {
        return null;
      }
    }
  }

  const m = clean.match(/[-–—]?\d+(?:\.\d+)?/);
  if (!m) return null;
  const v = parseFloat(m[0]);
  if (!isFinite(v) || v > 1000000000) return null;
  const mag = Math.round(Math.abs(v) * 100) / 100;
  return isNeg ? -mag : mag;
}

export function parseTaxBreakdowns(t: string): TaxBreakdownItem[] {
  const breakdowns: TaxBreakdownItem[] = [];

  // Patrón 0: Tabla con columna SUPLIDOS (ej. Gibernau / SDG: "BASE IMPONIBLE % IVA IVA SUPLIDOS PROV. FONDOS IMPORTE LIQUIDO 825,00 21 % 173,25 172,97 1.171,22")
  const suplidosTableRe = /BASE\s+IMPONIBLE\s+%\s*IVA\s+IVA\s+SUPLIDOS(?:\s+PROV\.?\s*FONDOS)?\s+IMPORTE\s+L[IÍ]QUIDO[\s:]*([\d.,']+)(?:\s*(?:EUR|€))?\s+(\d{1,2}(?:[.,]\d+)?)\s*%\s+([\d.,']+)(?:\s*(?:EUR|€))?\s+([\d.,']+)(?:\s*(?:EUR|€))?(?:\s+([\d.,']+)(?:\s*(?:EUR|€))?)?(?:\s+([\d.,']+)(?:\s*(?:EUR|€))?)?/i;
  const supTableMatch = t.match(suplidosTableRe);
  if (supTableMatch) {
    const base = parseAmount(supTableMatch[1]);
    const rate = parseFloat(supTableMatch[2].replace(',', '.'));
    const vat = parseAmount(supTableMatch[3]);
    const col4 = parseAmount(supTableMatch[4]);
    const col5 = supTableMatch[5] ? parseAmount(supTableMatch[5]) : null;
    const col6 = supTableMatch[6] ? parseAmount(supTableMatch[6]) : null;
    if (base != null && vat != null && isFinite(rate) && rate > 0) {
      const expectedVat = Math.round(base * (rate / 100) * 100) / 100;
      if (Math.abs(expectedVat - vat) <= 0.10) {
        breakdowns.push({ rate, base, vat });
        if (col4 != null && col4 > 0) {
          const totalCandidate = col6 ?? col5;
          if (totalCandidate != null && Math.abs(Math.round((base + vat + col4) * 100) - Math.round(totalCandidate * 100)) <= 5) {
            breakdowns.push({ rate: 0, base: col4, vat: 0 });
          }
        }
        return breakdowns;
      }
    }
  }

  // Patrón 1b: Formato horizontal Andorra / España: "IMPORT: 345,00 IGI 4,5% 15,53" o "BASE: 100,00 IVA 21%: 21,00"
  const re1b = /(?:IMPORT|IMPORTE|BASE|SUBTOTAL|Total)[\s|*:\-]*([-–—]?\s*\d[\d.,']*)[\s€|*]*(?:(?:CUOTA|QUOTA|IMPORTE|IMPORT)?\s*(?:IGI|IVA|I\.G\.I\.|VAT|161|1G1))[\s*:|]*(\d+(?:[.,]\d+)?)\s*%[\s|*:\-]*([-–—]?\s*\d[\d.,']*)/gi;
  for (const m of t.matchAll(re1b)) {
    const base = parseAmount(m[1]);
    const rate = parseFloat(m[2].replace(',', '.'));
    const vat = parseAmount(m[3]);
    if (base != null && isFinite(rate) && rate > 0) {
      const expectedVat = Math.round(base * (rate / 100) * 100) / 100;
      if (vat == null || Math.abs(expectedVat - vat) <= 0.10) {
        breakdowns.push({ rate, base, vat: vat ?? expectedVat });
      }
    }
  }
  // Patrón 1c: Formato FEDA / Servicios: "IGI al 4,5 % Base de tributació: 40,74 € 1,83 €" o "IVA 21% Base: 100,00 € 21,00 €"
  const re1c = /(?:IGI|IVA|I\.G\.I\.)\s*(?:al\s*)?(\d+(?:[.,]\d+)?)\s*%\s*(?:Base(?:\s+de\s+tributaci[oó]n|\s+imponible|\s+imposable)?\s*[:.]?\s*)?€?\s*([\d.,']+)\s*€?\s+€?\s*([\d.,']+)\s*€?/gi;
  for (const m of t.matchAll(re1c)) {
    const rate = parseFloat(m[1].replace(',', '.'));
    const base = parseAmount(m[2]);
    const vat = parseAmount(m[3]);
    if (base != null && isFinite(rate) && rate > 0) {
      const expectedVat = Math.round(base * (rate / 100) * 100) / 100;
      if (vat == null || Math.abs(expectedVat - vat) <= 0.10) {
        breakdowns.push({ rate, base, vat: vat ?? expectedVat });
      }
    }
  }

  // Patrón 1: BASE [rate]% [:.] [base] (IVA/CUOTA [rate]% [:.] [vat])
  // Ejemplos: "BASE 10%: 793,410 IVA 10%: 79,340", "BASE 21%: 24,800 IVA 21%: 5,200"
  const re1 = /(?:BASE|BASE\s+IMPONIBLE|BASE\s+IMPOSABLE)\s*(\d+(?:[.,]\d+)?)\s*%\s*[:.]?\s*([-–—]?\s*\d[\d.,']*)\s*(?:(?:CUOTA|QUOTA|IMPORTE|IMPORT|IVA|IGI)?\s*(?:\d+(?:[.,]\d+)?\s*%)?\s*[:.]?\s*([-–—]?\s*\d[\d.,']*))?/gi;
  for (const m of t.matchAll(re1)) {
    const rateStr = m[1].replace(',', '.');
    const rate = parseFloat(rateStr);
    const base = parseAmount(m[2]);
    const vat = m[3] ? parseAmount(m[3]) : (base != null ? Math.round(base * (rate / 100) * 100) / 100 : null);
    if (base != null && isFinite(rate) && rate > 0) {
      breakdowns.push({ rate, base, vat: vat ?? Math.round(base * (rate / 100) * 100) / 100 });
    }
  }

  // Patrón 2: Tabla de líneas de desglose en columnas con soporte de símbolo de divisa (€ / EUR)
  // Ejemplos: "1% 46,04€ 0,46€ 46,50€", "4,5 % 70,13€ 3,16€ 73,29€", "21% 100,00 21,00"
  if (breakdowns.length === 0) {
    const re2 = /\b(\d+(?:[.,]\d+)?)\s*%\s*[:.]?\s*€?\s*([-–—]?\s*[\d.,']+)\s*(?:EUR|€)?\s+€?\s*([-–—]?\s*[\d.,']+)\s*(?:EUR|€)?(?:\s+€?\s*([-–—]?\s*[\d.,']+)\s*(?:EUR|€)?)?/gi;
    for (const m of t.matchAll(re2)) {
      const rateStr = m[1].replace(',', '.');
      const rate = parseFloat(rateStr);
      if ([1, 2.5, 4, 4.5, 5, 7, 8, 9.5, 10, 16, 19, 20, 21, 22].includes(rate)) {
        const v1 = parseAmount(m[2]);
        const v2 = parseAmount(m[3]);
        if (v1 != null && v2 != null) {
          const expectedVat = Math.round(v1 * (rate / 100) * 100) / 100;
          if (Math.abs(expectedVat - v2) <= 0.05) {
            breakdowns.push({ rate, base: v1, vat: v2 });
          }
        }
      }
    }
  }

  // Patrón 2b: Formato Base [EUR] [Rate]% [VAT] [Total] (ej. "30.000,00 EUR 21% 6.300,00 36.300,00 EUR" o "TOTAL 30.000,00 EUR 21% 6.300,00 36.300,00 EUR")
  if (breakdowns.length === 0) {
    const re2b = /(?:TOTAL\s+)?([\d.,']+)\s*(?:EUR|€)?\s+(\d{1,2}(?:[.,]\d+)?)\s*%\s+([\d.,']+)(?:\s+([\d.,']+))?/gi;
    for (const m of t.matchAll(re2b)) {
      const base = parseAmount(m[1]);
      const rate = parseFloat(m[2].replace(',', '.'));
      const vat = parseAmount(m[3]);
      if (base != null && vat != null && rate > 0) {
        const expectedVat = Math.round(base * (rate / 100) * 100) / 100;
        if (Math.abs(expectedVat - vat) <= 0.05) {
          breakdowns.push({ rate, base, vat });
          // Si hay un 4º importe que no es base+vat y va seguido de un 5º importe que cuadra con base+vat+suplido
          if (m[4]) {
            const col4 = parseAmount(m[4]);
            const afterSlice = t.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 40);
            const col5Match = afterSlice.match(/^\s*(?:EUR|€)?\s*([\d.,']+)/i);
            const col5 = col5Match ? parseAmount(col5Match[1]) : null;
            if (col4 != null && col4 > 0 && col5 != null && Math.abs(Math.round((base + vat + col4) * 100) - Math.round(col5 * 100)) <= 5 && /\bsuplidos?\b/i.test(t)) {
              breakdowns.push({ rate: 0, base: col4, vat: 0 });
            }
          }
          break;
        }
      }
    }
  }

  // Patrón 3: 3 importes consecutivos en una línea donde uno es cuota/base de un tipo de IVA estándar (ej. "36,96 21,00 176,00")
  if (breakdowns.length === 0) {
    const lines = t.split('\n').map(l => l.trim()).filter(Boolean);
    for (const l of (lines.length > 1 ? lines : [])) {
      const nums = l.match(/\b\d{1,7}[.,]\d{2,4}\b/g);
      if (nums && nums.length >= 3) {
        for (let i = 0; i <= nums.length - 3; i++) {
          const vals = [parseAmount(nums[i]), parseAmount(nums[i + 1]), parseAmount(nums[i + 2])];
          if (vals[0] != null && vals[1] != null && vals[2] != null && vals[0] > 0 && vals[2] > 0) {
            // Caso A: [cuota] [rate] [base] ej. 36.96 21.00 176.00
            const rateA = vals[1];
            if ([1, 2.5, 4, 4.5, 5, 7, 8, 9.5, 10, 16, 19, 20, 21, 22].includes(rateA)) {
              if (Math.abs(Math.round(vals[2] * (rateA / 100) * 100) / 100 - vals[0]) <= 0.05) {
                breakdowns.push({ rate: rateA, base: vals[2], vat: vals[0] });
                break;
              }
            }
            // Caso B: [base] [rate] [cuota] ej. 176.00 21.00 36.96
            const rateB = vals[1];
            if ([1, 2.5, 4, 4.5, 5, 7, 8, 9.5, 10, 16, 19, 20, 21, 22].includes(rateB)) {
              if (Math.abs(Math.round(vals[0] * (rateB / 100) * 100) / 100 - vals[2]) <= 0.05) {
                breakdowns.push({ rate: rateB, base: vals[0], vat: vals[2] });
                break;
              }
            }
          }
        }
      }
      if (breakdowns.length > 0) break;
    }
  }

  // Patrón 4: Si ya se detectó desglose sujeto a IVA pero la factura incluye además una partida explícita de SUPLIDOS (exenta 0%)
  if (breakdowns.length > 0 && !breakdowns.some(b => b.rate === 0) && /\bsuplidos?\b/i.test(t)) {
    const sumB = breakdowns.reduce((s, b) => s + b.base, 0);
    const sumV = breakdowns.reduce((s, b) => s + b.vat, 0);
    for (const sm of t.matchAll(/(?:total\s+suplidos|gastos\s+suplidos|suplidos(?:\s+exentos|\s+seg[úu]n\s+anexo)?)\s*[:.]?\s*€?\s*([\d.,']+)\s*(?:EUR|€)?/gi)) {
      const supVal = parseAmount(sm[1]);
      if (supVal != null && supVal > 0) {
        const expectedTotal = Math.round((sumB + sumV + supVal) * 100) / 100;
        const allAmounts = amounts(t);
        if (allAmounts.some(a => Math.abs(a - expectedTotal) <= 0.05)) {
          breakdowns.push({ rate: 0, base: supVal, vat: 0 });
          break;
        }
      }
    }
  }

  return breakdowns;
}

export function findDescriptionForRate(t: string, rate: number, base?: number): string | null {
  const lines = t.split('\n').map(l => l.trim()).filter(Boolean);
  const rateInt = Math.round(rate);
  if (rateInt === 0) {
    // Buscar línea de suplido (por importe exacto o palabra clave "suplido" / "minuta")
    if (base != null && base > 0) {
      const formattedComma = base.toFixed(2).replace('.', ',');
      const formattedDot = base.toFixed(2);
      for (const line of lines) {
        if ((line.includes(formattedComma) || line.includes(formattedDot)) && !/BASE\s+IMPONIBLE|IMPORTE\s+L[IÍ]QUIDO|TOTAL\s+FACTURA/i.test(line)) {
          const cleaned = line
            .replace(new RegExp(String.raw`\s*[-–—]?\s*(?:${formattedComma.replace('.', '\\.')}|${formattedDot.replace('.', '\\.')})\s*(?:EUR|€)?\s*$`, 'i'), '')
            .trim();
          if (cleaned.length >= 4 && cleaned.length < 120 && !/^[\d.,%\s€]+$/.test(cleaned)) {
            return /^suplido/i.test(cleaned) ? `${cleaned} (Exento 0%)` : `Suplidos - ${cleaned} (Exento 0%)`;
          }
        }
      }
    }
    for (const line of lines) {
      if (/\b(?:suplidos?|minuta)\b/i.test(line) && !/BASE\s+IMPONIBLE|IMPORTE\s+L[IÍ]QUIDO/i.test(line)) {
        const cleaned = line.replace(/\s+[\d.,']+\s*(?:EUR|€)?\s*$/, '').trim();
        if (cleaned.length >= 4 && cleaned.length < 120) {
          return /^suplido/i.test(cleaned) ? `${cleaned} (Exento 0%)` : `Suplidos - ${cleaned} (Exento 0%)`;
        }
      }
    }
    return /\bsuplidos?\b/i.test(t) ? 'Suplidos (Exento 0%)' : null;
  }
  for (const line of lines) {
    if (new RegExp(String.raw`\b${rateInt}\s*%\s*(?:de\s+)?(?:IVA|IGI)\b`, 'i').test(line) && !/^BASE\b/i.test(line) && !/IVA\s*\d+%/i.test(line)) {
      const cleaned = line
        .replace(/^\d+[.,]\d+\s+/, '')
        .replace(/\s+\d+[.,]\d{2,4}\s+\d+\s+\d+[.,]\d{2}$/, '')
        .trim();
      if (cleaned.length > 5 && cleaned.length < 120) {
        return cleaned;
      }
    }
  }
  return null;
}

export function taxCodeForRate(rate: number, isIgi: boolean): string {
  const r = Math.round(rate * 10) / 10;
  if (isIgi) {
    if (r === 4.5) return 'IGI4.5';
    if (r === 1) return 'IGI1';
    if (r === 2.5) return 'IGI2.5';
    if (r === 9.5) return 'IGI9.5';
    if (r === 0) return 'EXENTO';
    return 'IGI4.5';
  }
  if (r === 21) return 'IVA21';
  if (r === 10) return 'IVA10';
  if (r === 4) return 'IVA4';
  if (r === 5) return 'IVA5';
  if (r === 0) return 'EXENTO';
  return r >= 18 ? 'IVA21' : r >= 8 ? 'IVA10' : 'IVA21';
}

function amounts(t: string): number[] {
  const out: number[] = [];
  for (const m of t.matchAll(/(?<![\d.,])\d{1,3}(?:[.,']\d{3})*(?:[.,]\d{1,4})?(?![\d.,]?\d)|(?<![\d.,])\d+(?:[.,]\d{1,4})?(?![\d.,]?\d)/g)) {
    const end = (m.index ?? 0) + m[0].length;
    const suffix = t.slice(end, end + 10);
    // Ignorar lecturas de contador y unidades energéticas / temporales (kWh, kW, dies, m3, etc.)
    if (/^\s*(?:kwh|kw|dies|dias|m3|litr|kg)\b/i.test(suffix)) continue;
    const v = parseAmount(m[0]);
    if (v != null && isFinite(v)) out.push(v);
  }
  return out;
}

const RATES = [0.21, 0.10, 0.045, 0.04, 0.095, 0.025, 0.01, 0.19, 0.07, 0.20, 0.22, 0.081, 0.077, 0.05, 0.16];
// Redondeo a céntimos sin el error de coma flotante (47 × 0,045 = 2,1149999… debe dar 2,12, no 2,11).
export const r2 = (v: number) => Math.round(Number((v * 100).toFixed(6))) / 100;

function totalsBase(t: string) {
  const isDomesticAndorra = /andorra|principado|principat|\bAD\d{3}\b/i.test(t) && !/ES[0-9A-Z]{8,9}|[ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]/i.test(t);
  const isReverseCharge = !isDomesticAndorra && /odwrotna\s+op[łl]ata|omv[äa]nd\s+betalningsskyldighet|reverse\s+charge|inversi[óo]n\s+del\s+sujeto\s+pasivo|inversi[óo]\s+del\s+subjecte\s+passiu|autoliquidation|steuerschuldnerschaft|verlegging|inversione\s+contabile|p[řr]enesen[íi]\s+da[nň]ov[eé]\s+povinnosti|art(?:[.]|\s+)(?:44|196)|2006\/112/iu.test(t);
  const isTaxFree = isReverseCharge || (!isDomesticAndorra && /tax ?free|steuerfrei|exento|exempt|no\s+sujeto|no\s+subjecte|exempci[óo]|exon[eé]r[eé]|esente\s+da\s+iva|vrijgesteld|zwolnion[ey]|osvobozeno/iu.test(t));

  const taxBreakdown = parseTaxBreakdowns(t);
  let sumBreakdownBase: number | null = null;
  let sumBreakdownVat: number | null = null;
  if (taxBreakdown.length > 0) {
    sumBreakdownBase = Math.round(taxBreakdown.reduce((a, b) => a + b.base, 0) * 100) / 100;
    sumBreakdownVat = Math.round(taxBreakdown.reduce((a, b) => a + b.vat, 0) * 100) / 100;
  }

  let total: number | null = null;
  let net: number | null = null;
  let vat: number | null = null;

  // 0a1. Formato Nord Andorrà: "Total abans impostos 58,60€", "IGI (4,5%) 2,64€", "Total Facturat 61,24€"
  const nordNet = t.match(/Total\s+abans\s+impostos\s*[:.]?\s*([\d.,']+)/i);
  const nordTot = t.match(/Total\s+Facturat\s*[:.]?\s*([\d.,']+)/i);
  const nordVat = t.match(/IGI\s*\(\s*4[,.]5%\s*\)\s*([\d.,']+)/i) || t.match(/TotalIGI\s*([\d.,']+)/i);
  if (nordNet && nordTot) {
    const b = parseAmount(nordNet[1]);
    const tot = parseAmount(nordTot[1]);
    const v = nordVat ? parseAmount(nordVat[1]) : null;
    if (b != null && tot != null) {
      net = b;
      total = tot;
      vat = v ?? Math.round((tot - b) * 100) / 100;
    }
  }

  // 0a1b. Formato tabular Andorra / Elis: "BASE IMPOSABLE ... Impostos Indirectes ... TOTAL FACTURA"
  if (net == null || total == null) {
    const elisMatch = t.match(/BASE\s+IMPOSABLE\s+Impostos\s+Indirectes\s+TOTAL\s+FACTURA[^\d]*([\d.,']+)\s+([\d.,']+)\s+(\d+(?:[.,]\d+)?)\s+([\d.,']+)\s+([\d.,']+)/i)
      || t.match(/BASE\s+IMPOSABLE\s+Impostos\s+Indirectes\s+TOTAL\s+FACTURA[^\d]*([\d.,']+)\s+(\d+(?:[.,]\d+)?)\s+([\d.,']+)\s+([\d.,']+)/i);
    if (elisMatch) {
      const b = elisMatch.length === 6 ? parseAmount(elisMatch[2]) : parseAmount(elisMatch[1]);
      const v = elisMatch.length === 6 ? parseAmount(elisMatch[4]) : parseAmount(elisMatch[3]);
      const tot = elisMatch.length === 6 ? parseAmount(elisMatch[5]) : parseAmount(elisMatch[4]);
      if (b != null && tot != null && Math.abs(Math.round((b + (v ?? 0)) * 100) - Math.round(tot * 100)) <= 5) {
        net = b;
        vat = v ?? Math.round((tot - b) * 100) / 100;
        total = tot;
      }
    }
  }

  // Si hay desglose de impuestos detectado (ej. 30.000,00 EUR 21% 6.300,00 36.300,00 EUR o multi-tipo), inicializar base y cuota
  if ((net == null || total == null) && taxBreakdown.length > 0 && sumBreakdownBase != null && sumBreakdownVat != null) {
    net = sumBreakdownBase;
    vat = sumBreakdownVat;
    total = Math.round((sumBreakdownBase + sumBreakdownVat) * 100) / 100;
  }

  // 0a. Formato Andorra Telecom: "Total (IGI no inclòs) 85,17€", "Total IGI (4,50% sobre 85,17€) 3,83€", "Total a pagar 89,00€"
  if (net == null || total == null) {
    const atTable = t.match(/Total\s*\(IGI\s+no\s+incl[òo]s\)\s*([\d.,']+)[^\n\d]*[\s\S]*?Total\s+IGI\s*\([^)]*\)\s*([\d.,']+)[^\n\d]*[\s\S]*?Total\s+a\s+pagar\s*([\d.,']+)/i);
    if (atTable) {
      const b = parseAmount(atTable[1]);
      const v = parseAmount(atTable[2]);
      const tot = parseAmount(atTable[3]);
      if (b != null && tot != null) {
        net = b;
        vat = v ?? Math.round((tot - b) * 100) / 100;
        total = tot;
      }
    }
  }

  // 0a2. Resumen tabla Andorra Telecom: "Total factura en € 85,17 3,83 89,00"
  if (net == null || total == null) {
    const atSummary = t.match(/Total\s+factura(?:\s+en\s+€)?\s*([\d.,']+)\s+([\d.,']+)\s+([\d.,']+)/i);
    if (atSummary) {
      const b = parseAmount(atSummary[1]);
      const v = parseAmount(atSummary[2]);
      const tot = parseAmount(atSummary[3]);
      if (b != null && tot != null && Math.abs(Math.round((b + (v ?? 0)) * 100) - Math.round(tot * 100)) <= 5) {
        net = b;
        vat = v ?? Math.round((tot - b) * 100) / 100;
        total = tot;
      }
    }
  }

  // 0a4. Formato Andorra estándar (Bricollar / Alkimia / comercios Andorra): "IMPORT: 345,00 IGI 4,5% 15,53 TOTAL 360,52" o "Total 6.296,56 € IGI 9.50% 598,17 € TOTAL 6.894,73 €"
  if (net == null || total == null) {
    const andorraInline = t.match(/(?:IMPORT|IMPORTE|BASE|SUBTOTAL|Total)\s*[:.]?\s*([\d.,']+)\s*(?:EUR|€)?\s+(?:(?:CUOTA\s+|QUOTA\s+)?(?:IGI|I\.G\.I\.|IVA|161|1G1))\s*(?:(\d+(?:[.,]\d+)?)\s*%)?\s*[:.]?\s*([\d.,']+)\s*(?:EUR|€)?\s+(?:TOTAL|TOTAL\s+FACTURA)\s*[:.]?\s*([\d.,']+)/i);
    if (andorraInline) {
      let b = parseAmount(andorraInline[1]);
      const rate = andorraInline[2] ? parseFloat(andorraInline[2].replace(',', '.')) : null;
      const v = parseAmount(andorraInline[3]);
      const tot = parseAmount(andorraInline[4]);
      if (b != null && tot != null) {
        if (v != null && Math.abs((b + v) - tot) > 0.05 && rate != null && rate > 0) {
          const calcBase = Math.round((tot - v) * 100) / 100;
          if (Math.abs(Math.round(calcBase * (rate / 100) * 100) / 100 - v) <= 0.10) {
            b = calcBase;
          }
        }
        net = b;
        vat = v ?? Math.round((tot - b) * 100) / 100;
        total = tot;
      }
    }
  }

  // 0a3. Formato Andorgest / Administració de finques: "Total Factura(EUR) 838,60"
  if (total == null) {
    const andorgestTot = t.match(/Total\s+Factura(?:\s*\([A-Z]{3}\))?[:\s]*([\d.,']+)/i);
    if (andorgestTot) {
      const tot = parseAmount(andorgestTot[1]);
      if (tot != null && tot > 0) {
        total = tot;
      }
    }
  }

  if (net == null) {
    const andorgestNet = t.match(/(?:HONORARIS\s+ADMINISTRACI[ÓO][\s\S]*?|Import\s*net[\s\S]*?|Base\s*(?:IGI|161|1G1)[\s\S]*?)([\d]{2,4}[.,]\d{2})/i);
    if (andorgestNet) {
      const n = parseAmount(andorgestNet[1]);
      if (n != null && n > 0 && (total == null || n <= total)) {
        net = n;
      }
    }
  }

  if (vat == null && total != null && net != null) {
    const andorgestVat = t.match(/(?:Quota\s*(?:IGI|161|1G1)|4\s*[,.]\s*50\s*%\s*|450\s*\)\s*)([\d]{1,3}[.,]\d{2})/i);
    if (andorgestVat) {
      const v = parseAmount(andorgestVat[1]);
      if (v != null && Math.abs(Math.round((net + v) * 100) - Math.round(total * 100)) <= 2) {
        vat = v;
      }
    }
    if (vat == null && total > net) {
      vat = Math.round((total - net) * 100) / 100;
    }
  }

  // 0. Línea de resumen de 3 importes (Amazon / SAP: "Total -EUR 2.54 EUR 0.00 -EUR 2.54" o "Gesamtsumme -EUR 1176.36 -EUR 247.04 -EUR 1423.40")
  const sum3Match = t.match(/(?:(?:total|gesamtsumme|summe)\s+)([-–—]?(?:[A-Z]{3}|[$€£])?\s*[-–—]?\s*[\d.,']+)\s+([-–—]?(?:[A-Z]{3}|[$€£])?\s*[-–—]?\s*[\d.,']+)\s+([-–—]?(?:[A-Z]{3}|[$€£])?\s*[-–—]?\s*[\d.,']+)/i);
  if (sum3Match) {
    const a1 = parseAmount(sum3Match[1]);
    const a2 = parseAmount(sum3Match[2]);
    const a3 = parseAmount(sum3Match[3]);
    if (a1 != null && a2 != null && a3 != null) {
      if (Math.abs(Math.round((a1 + a2) * 100) - Math.round(a3 * 100)) <= 2) {
        net = a1;
        vat = a2;
        total = a3;
      }
    }
  }

  // 0b. Tabla de desglose de impuestos estándar ERP español / andorrano / europeo (BRUTO BASE % IVA/IGI o BASE % IGI CUOTA)
  if (net == null || total == null) {
    const taxTable4 = t.match(/BRUTO\s+BASE(?:\s+(?:IMPONIBLE|IMPOSABLE))?\s+%\s*(?:IVA|IGIC|IGI|I\.G\.I\.|TVA|VAT)?\s+(?:CUOTA|QUOTA)?\s*(?:IVA|IGIC|IGI|I\.G\.I\.|TVA|VAT)\s+([\d.,']+)\s+([\d.,']+)\s+([\d.,']+)\s+([\d.,']+)/i);
    if (taxTable4) {
      const b = parseAmount(taxTable4[2]);
      const v = parseAmount(taxTable4[4]);
      if (b != null) {
        net = b;
        vat = v ?? 0;
        total = Math.round((b + (v ?? 0)) * 100) / 100;
      }
    }
  }

  if (net == null || total == null) {
    const taxTable3 = t.match(/(?:BASE\s+IMPONIBLE|BASE\s+IMPOSABLE|BASE)\s+%\s*(?:IVA|IGIC|IGI|I\.G\.I\.|TVA|VAT)\s+(?:CUOTA\s+IVA|CUOTA\s+IGI|QUOTA\s+IGI|CUOTA|QUOTA)\s+([\d.,']+)\s+([\d.,']+)\s+([\d.,']+)/i);
    if (taxTable3) {
      const b = parseAmount(taxTable3[1]);
      const v = parseAmount(taxTable3[3]);
      if (b != null) {
        net = b;
        vat = v ?? 0;
        total = Math.round((b + (v ?? 0)) * 100) / 100;
      }
    }
  }

  const numRe = String.raw`[-–—]?(?:[A-Z]{3}|[$€£])?[^\S\r\n]*[-–—]?[^\S\r\n]*(?:\d{1,3}(?:[.,' ][^\S\r\n]*\d{3})+(?:[.,]\d{1,4})?|\d+(?:[.,]\d{1,4})?)(?!\s*(?:[kK][wW][hH]?|dies\b|dias\b|m3\b|litr|kg\b))`;
  const wbStart = String.raw`(?<![\p{L}\p{N}])`;
  const wbEnd = String.raw`(?![ \t]*%)`;

  // 1. Patrones explícitos de Total (en los 9 idiomas: ES, FR, DE, EN, IT, NL, PL, CZ, BE)
  if (total == null) {
    const TOTAL_PATTERNS = [
      // Andorgest / bancos / recibos / tiques: "IMPORT -35,75 eur" o "IMPORT: 35,75 €"
      new RegExp(wbStart + String.raw`(?:IMPORT|IMPORTE)\s*[:.]?\s*` + wbEnd + String.raw`[-–—]?\s*(${numRe})\s*(?:EUR|eur|[$€£])(?:\s|$)`, 'iu'),
      new RegExp(wbStart + String.raw`(?:IMPORT|IMPORTE)\b` + wbEnd + String.raw`\s*\n\s*[-–—]?\s*(${numRe})\s*(?:EUR|eur|[$€£])`, 'iu'),
      // Facturas exportación en inglés/alemán (FAUN, Kirchhoff, etc.)
      new RegExp(wbStart + String.raw`(?:value\s+of\s+invoice|invoice\s+value|wert\s+der\s+rechnung)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Francés / Belga (Wallon)
      new RegExp(wbStart + String.raw`(?:montant\s+(?:de\s+la\s+facture\s+)?d[ûu]|montant\s+total(?:\s+d[ûu])?|total\s+d[ûu]|total\s+ttc|net\s+[àa]\s+payer)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Italiano
      new RegExp(wbStart + String.raw`(?:importo\s+(?:della\s+fattura\s+)?dovuto|importo\s+totale(?:\s+dovuto)?|totale\s+dovuto|totale\s+fattura)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Alemán
      new RegExp(wbStart + String.raw`(?:f[äa]lliger\s+rechnungsbetrag|rechnungsbetrag(?:\s+f[äa]llig)?|gesamtbetrag|endbetrag|rechnungsbetrag|zahlbetrag|gesamtsumme|zu\s+zahlender\s+betrag)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Holandés / Belga (Vlaams)
      new RegExp(wbStart + String.raw`(?:factuurbedrag\s+verschuldigd|totaal\s+verschuldigd(?:\s+bedrag)?|verschuldigd\s+bedrag|totaal\s+te\s+betalen|totaalbedrag|eindbedrag|totaal\s+incl(?:usief)?\.?\s*btw)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Polaco
      new RegExp(wbStart + String.raw`(?:nale[żz]na\s+kwota\s+faktury|suma\s+do\s+zap[łl]aty|razem\s+do\s+zap[łl]aty|kwota\s+do\s+zap[łl]aty|warto[sś][ćc]\s+brutto|razem\s+brutto|og[óo][łl]em)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Checo
      new RegExp(wbStart + String.raw`(?:[čc][áa]stka\s+faktury\s+k\s+[úu]hrad[ěe]|celkov[áa]\s+[čc][áa]stka(?:\s+k\s+[úu]hrad[ěe])?|celkem\s+k\s+[úu]hrad[ěe]|k\s+[úu]hrad[ěe]|celkem\s+s\s+dph|[čc][áa]stka\s+k\s+zaplacen[íi])` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Inglés
      new RegExp(wbStart + String.raw`(?:total\s+amount\s+due|invoice\s+amount\s+due|total\s+due|amount\s+due|total\s+payable|balance\s+due|grand\s+total)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Español / Catalán / Andorrano
      new RegExp(wbStart + String.raw`(?:importe\s+l[ií]quido|total\s+l[ií]quido|l[ií]quido\s+a\s+percibir|importe\s+(?:de\s+la\s+)?factura\s+debido|import\s+total(?:\s+a\s+pagar)?|importe\s+total(?:\s+debido)?|total\s+(?:factura|a\s+pagar|a\s+percibir|importe|import|documento|document))` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Total con divisa al final (ej. recuadros de totales con datos bancarios interpuestos)
      new RegExp(wbStart + String.raw`(?:TOTAL|TOTAL\s+FACTURA|IMPORTE\s+TOTAL)\b[^\d€$£]{0,100}?(${numRe})\s*[$€£]`, 'iu'),
      // Genérico internacional
      new RegExp(wbStart + String.raw`(?:f[öo]rfallna\s+fakturabelopp|totalt\s+belopp(?:\s*\(inkl[.]?\s*moms\))?)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      new RegExp(wbStart + String.raw`(?:total|totale|razem|celkem)(?!\s+(?:des\s+frais|cargos|tarifas|frais|delle|partiel|delle\s+regolatorie|regulatory|de\s+la\s+campagne|frais\s+publicitaires))` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
    ];

    for (const p of TOTAL_PATTERNS) {
      const m = t.match(p);
      if (m) {
        total = parseAmount(m[1]);
        if (total != null) break;
      }
    }
  }

  // 2. Patrones explícitos de IVA / IGI (buscado antes del neto para asegurar cuadre aritmético)
  if (vat == null) {
    const VAT_PATTERNS = [
      new RegExp(wbStart + String.raw`(?:cuota\s+(?:de\s+)?iva|quota\s+(?:de\s+)?iva)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      new RegExp(wbStart + String.raw`(?:sous[-–—\u2011\u00AD_\s]*total\s+taxe|subtotale\s+imposta|steuer-zwischensumme|suma\s+cz[ęe][śs]ciowa\s+podatku|mezisou[čc]et\s+dan[ěe]|tax\s+subtotal)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      new RegExp(wbStart + String.raw`(?:vat|tva|iva|igi|i\.g\.i\.|mwst|ust|btw|dph)\s*\(\s*\d+(?:[.,]\d+)?\s*%\s*\)(?:\s*-\s*[A-Z\s]+)?` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      new RegExp(wbStart + String.raw`(?:total\s+tax(?:\s+amount)?|total\s+tva|total\s+iva|total\s+igi|cuota\s+iva|cuota\s+igi|quota\s+igi|quota\s+total\s+igi|import\s+igi|importe\s+iva|importe\s+igi|impost\s+general\s+indirecte|vat\s+amount|mwst\.?|ust\.?|btw-bedrag|[čc][áa]stka\s+dph|podatek\s+vat)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      new RegExp(wbStart + String.raw`(?:\b(?:total\s+)?(?:cuota\s+)?(?:iva|i\.v\.a\.|tva|vat)\b)(?!\s*%)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      new RegExp(wbStart + String.raw`(?:quota|cuota|import|importe)?\s*(?:igi|i\.g\.i\.)\s*(?:(?:general|redu[iï]t|reducido|especial|incrementat|incrementado|superredu[iï]t)?\s*(?:4[.,]5|1|2[.,]5|9[.,]5|0)\s*%)?\s*[:.]?\s*(${numRe})(?:EUR|[$€£]|\s|$)`, 'iu'),
    ];

    for (const p of VAT_PATTERNS) {
      const m = t.match(p);
      if (m) {
        vat = parseAmount(m[1]);
        if (vat != null) break;
      }
    }
  }

  // 3. Patrones explícitos de Subtotal / Base Imponible / Base Imposable
  if (net == null) {
    const NET_PATTERNS = [
      // Mercancías en facturas de exportación (FAUN, etc.)
      new RegExp(wbStart + String.raw`(?:value\s+of\s+goods|warenwert)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Francés / Belga (Sous-total con cualquier variante de guión o espacio)
      new RegExp(wbStart + String.raw`(?:sous[-–—\u2011\u00AD_\s]*total|total\s+partiel|montant\s+ht|total\s+ht)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Italiano
      new RegExp(wbStart + String.raw`(?:totale\s+parziale|sub[-–—\u2011\u00AD_\s]*totale|subtotale|imponibile|base\s+imponibile)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Alemán
      new RegExp(wbStart + String.raw`(?:zwischensumme|sub[-–—\u2011\u00AD_\s]*total|nettobetrag|preis\s*\(ohne\s+ust\.\)|ohne\s+ust\.|ohne\s+mwst\.)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Holandés / Belga
      new RegExp(wbStart + String.raw`(?:sub[-–—\u2011\u00AD_\s]*totaal|subtotaal|netto\s+bedrag|bedrag\s+excl(?:usief)?\.?\s*btw)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Polaco
      new RegExp(wbStart + String.raw`(?:suma\s+cz[ęe][śs]ciowa|warto[sś][ćc]\s+netto|razem\s+netto|podstawa\s+opodatkowania)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Checo
      new RegExp(wbStart + String.raw`(?:mezisou[čc]et|z[áa]klad\s+dan[ěe]|[čc][áa]stka\s+bez\s+dph|celkem\s+bez\s+dph)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
      // Inglés / Español / Catalán / Andorrano / Genérico
      new RegExp(wbStart + String.raw`(?:sub[-–—\u2011\u00AD_\s]*total|subtotal|base\s+imponible|base\s+imposable|base\s+igi|total\s+base|import\s+net|net\s+amount|taxable\s+amount|total\s+neto|subtotal\s+neto|importe\s+base|import\s+base|delsumma|net\s+price|precio\s+neto|neto)` + wbEnd + String.raw`\s*[:.]?\s*(${numRe})(?:PLN|EUR|SEK|CZK|[a-z]{3}|[$€£]|\s|$)`, 'iu'),
    ];

    for (const p of NET_PATTERNS) {
      const m = t.match(p);
      if (m) {
        net = parseAmount(m[1]);
        if (net != null) break;
      }
    }
  }

  
  if (net == null) {
    const bsMatch = t.match(/\\bnet\\s*price\\s*[:.]?\\s*([\\d.,']+)/i) || t.match(/\\bNeto\\b[^\\d\\n]*\\n?\\s*([\\d.,']+)/i);
    if (bsMatch) {
      net = parseAmount(bsMatch[1]);
    }
  }
// Coherencia para operaciones con inversión de sujeto pasivo o exentas (Reverse charge / 0% IVA)
  const effectiveTaxFree = isTaxFree || (vat === 0 && (net != null || total != null));
  if ((isReverseCharge || effectiveTaxFree) && (!vat || vat === 0)) {
    if (total != null && net == null) net = total;
    if (net != null && total == null) total = net;
  }

  // Coherencia aritmética estricta: Total = Neto + IVA (Subtotal + IVA = Total factura)
  if (total != null && vat != null && vat > 0) {
    const calculatedNet = Math.round((total - vat) * 100) / 100;
    // Si el neto extraído es null o difiere de total - vat (ej. cogió un cargo de campaña parcial como 486.86 en vez de 500.48)
    if (net == null || Math.abs((net + vat) - total) > 0.05) {
      net = calculatedNet;
    }
  }

  if ((isReverseCharge || effectiveTaxFree) && (!vat || vat === 0)) {
    const finalTotal = total ?? net;
    const finalNet = net ?? total;
    return {
      net: finalNet,
      vat: 0,
      total: finalTotal,
      taxable: 0,
      free: finalNet,
      isReverseCharge: Boolean(isReverseCharge),
    };
  }

  if (vat == null && sumBreakdownVat != null) {
    vat = sumBreakdownVat;
  }
  if (net == null && sumBreakdownBase != null) {
    net = sumBreakdownBase;
  }

  if (sumBreakdownBase != null && sumBreakdownVat != null) {
    if (total != null && Math.abs((sumBreakdownBase + sumBreakdownVat) - total) <= 0.05) {
      net = sumBreakdownBase;
      vat = sumBreakdownVat;
    }
  }

  if (total == null && sumBreakdownBase != null && sumBreakdownVat != null) {
    total = Math.round((sumBreakdownBase + sumBreakdownVat) * 100) / 100;
  }

  if (total != null && net != null) {
    const diff = Math.round((total - net) * 100) / 100;
    return { net, vat: vat ?? diff, total, taxable: net, free: 0, isReverseCharge: false, taxBreakdown: taxBreakdown.length > 0 ? taxBreakdown : undefined };
  }

  if (total != null && vat != null) {
    const n = Math.round((total - vat) * 100) / 100;
    return { net: n, vat, total, taxable: n, free: 0, isReverseCharge: false, taxBreakdown: taxBreakdown.length > 0 ? taxBreakdown : undefined };
  }

  // Fallback: búsqueda por combinaciones de tipos de IVA comunes
  const list = amounts(t);
  const set = [...new Set(list)].filter(v => v > 0).sort((a, b) => b - a);
  const near = (v: number) => set.find(x => Math.abs(x - v) <= Math.max(0.02, v * 0.0002));

  for (const r of RATES) {
    for (const taxable of set) {
      const v = near(r2(taxable * r));
      if (v == null || v === taxable) continue;
      const tot = near(r2(taxable + v));
      if (tot != null && tot !== v) {
        if (total != null && Math.abs(tot - total) > 0.05) continue;
        return { net: taxable, vat: v, total: tot, taxable, free: 0, isReverseCharge: false, taxBreakdown: taxBreakdown.length > 0 ? taxBreakdown : undefined };
      }
    }
  }

  // Si tenemos total pero no se detectó base ni cuota
  if (total != null && net == null) {
    if (isTaxFree) {
      return { net: total, vat: 0, total, taxable: 0, free: total, isReverseCharge: true };
    }
    const isAndorraDoc = /andorra|principado|principat|\bAD\d{3}\b|igi\b/i.test(t);
    const taxRate = isAndorraDoc ? 0.045 : 0.21;
    const calcNet = Math.round((total / (1 + taxRate)) * 100) / 100;
    const calcVat = Math.round((total - calcNet) * 100) / 100;
    return { net: calcNet, vat: calcVat, total, taxable: calcNet, free: 0, isReverseCharge: false };
  }

  return { net, vat, total, taxable: null, free: null, isReverseCharge: false, taxBreakdown: taxBreakdown.length > 0 ? taxBreakdown : undefined };
}

/* ------------------------------------------------------------------------------------------------
 * Comprobaciones sobre lo leído (feedback 2026-12: PROTECVALL, DISAND, TERMAL, PINTURES MILLÀS, HEKKIO).
 * Solo actúan cuando el resultado de las reglas anteriores es sospechoso, para no cambiar las
 * facturas que ya se leen bien. Pruebas: scripts/ocr-feedback.mts (PDF en el feedback de OCRbecentis).
 * ---------------------------------------------------------------------------------------------- */

const SAFE_RATES = [0, 1, 2.5, 4.5, 9.5, 4, 5, 10, 21];
const near2 = (a: number, b: number, tol = 0.011) => Math.abs(a - b) <= tol;
/** Importes con dos decimales del texto («1.234,56», «54,82», «111.65»). */
function moneyTokens(t: string): number[] {
  const out: number[] = [];
  for (const m of t.matchAll(/(?<![\d.,])(\d{1,3}(?:[.\s]\d{3})+,\d{2}|\d{1,3}(?:,\d{3})+\.\d{2}|\d+[.,]\d{2})(?![\d])/g)) {
    const v = parseAmount(m[1]);
    if (v != null && v > 0) out.push(Math.abs(v));
  }
  return out;
}
/** ¿Aparece el importe tal cual (con dos decimales) en la factura? */
const amountInText = (t: string, v: number | null | undefined) => v != null && moneyTokens(t).some(x => near2(x, Math.abs(v), 0.001));

/**
 * Busca en la factura un cuadro de impuestos que cuadre por aritmética:
 *  - por líneas «cantidad precio dto % total» (varios tipos de IGI), o
 *  - un trío base · % · cuota con base × % = cuota, y base + cuota = total presente en el texto.
 */
function verifiedTotals(t: string): { net: number; vat: number; total: number; taxBreakdown: TaxBreakdownItem[] } | null {
  const money = moneyTokens(t);
  const has = (v: number) => money.some(x => near2(x, v, 0.015));

  // 1) Líneas con su % de impuesto: «1,00 201,09 0,00 4.50 % 210,14»
  const byRate = new Map<number, number>();
  for (const m of t.matchAll(/(\d+[.,]\d{2})\s+(\d+[.,]\d{2})\s+(\d+[.,]\d{2})\s+(\d{1,2}(?:[.,]\d{1,2})?)\s*%\s+(\d+[.,]\d{2})/g)) {
    const [q, p, d, r, tot] = [m[1], m[2], m[3], m[4], m[5]].map(s => parseAmount(s) ?? NaN);
    if (![q, p, d, r, tot].every(Number.isFinite) || !SAFE_RATES.includes(r)) continue;
    const base = r2(q * p * (1 - d / 100));
    if (!near2(r2(base * (1 + r / 100)), tot, 0.02)) continue;
    byRate.set(r, r2((byRate.get(r) ?? 0) + base));
  }
  if (byRate.size) {
    const taxBreakdown = [...byRate].map(([rate, base]) => ({ rate, base, vat: r2((base * rate) / 100) }));
    const net = r2(taxBreakdown.reduce((a, x) => a + x.base, 0));
    const vat = r2(taxBreakdown.reduce((a, x) => a + x.vat, 0));
    const total = r2(net + vat);
    if (has(total) && (has(net) || has(vat))) return { net, vat, total, taxBreakdown };
  }

  // 2) Trío base · % · cuota en una misma línea (el % puede ir sin símbolo: «2,14 4,5 0,10»;
  //    se prueban todas las combinaciones cercanas, p. ej. «97,00 97,00 4,50 4,37»).
  let best: { net: number; vat: number; total: number; rate: number } | null = null;
  const triples: { net: number; vat: number; total: number; rate: number }[] = [];
  for (const line of t.split(/\r?\n/)) {
    const nums = [...line.matchAll(/(?<![\d.,])(\d{1,3}(?:\.\d{3})+,\d{2}|\d+[.,]\d{1,2})(?![\d])/g)].map(m => parseAmount(m[1])).filter((x): x is number => x != null && x >= 0);
    for (let i = 0; i < nums.length; i++)
      for (let j = i + 1; j <= i + 2 && j < nums.length; j++)
        for (let k = j + 1; k <= j + 2 && k < nums.length; k++) {
          const [base, rate, vat] = [nums[i], nums[j], nums[k]];
          if (base <= 0 || rate === 0 || !SAFE_RATES.includes(rate)) continue;
          if (!near2(r2((base * rate) / 100), vat)) continue;
          const total = r2(base + vat);
          if (!triples.some(x => x.rate === rate && x.net === base)) triples.push({ net: base, vat, total, rate });
          if (!has(total)) continue;
          if (!best || total > best.total) best = { net: base, vat, total, rate };
        }
  }
  // Dos tipos, cada uno en su línea («15.229,05 4,50 % 685,31» y «10,00 1,00 % 0,10»): sus totales suman el de la factura.
  for (const a of triples)
    for (const b of triples) {
      if (a.rate >= b.rate) continue;
      const total = r2(a.total + b.total);
      if (best && total <= best.total) continue;
      if (money.some(x => near2(x, total, 0.001)))
        return { net: r2(a.net + b.net), vat: r2(a.vat + b.vat), total, taxBreakdown: [b, a].map(x => ({ rate: x.rate, base: x.net, vat: x.vat })) };
    }
  if (best) return { net: best.net, vat: best.vat, total: best.total, taxBreakdown: [{ rate: best.rate, base: best.net, vat: best.vat }] };

  // 3) Base, cuota y total repartidos por el texto (cada uno en su línea o en su casilla): base × % = cuota
  //    para un tipo habitual que aparece escrito, y base + cuota = un importe presente en la factura.
  const uniq = [...new Set(money.map(x => r2(x)))];
  const rateShown = (r: number) => {
    const n = Number.isInteger(r) ? `${r}(?:[.,]00?)?` : `${String(r).replace('.', '[.,]')}0?`;
    return new RegExp(`(?<![\\d.,])${n}\\s*%|%\\s*${n}(?![\\d.,])${Number.isInteger(r) ? '' : `|(?<![\\d.,])${n}(?![\\d.,%])`}`).test(t);
  };
  const cands: { rate: number; net: number; vat: number; total: number }[] = [];
  for (const rate of SAFE_RATES) {
    if (rate === 0 || !rateShown(rate)) continue;
    for (const base of uniq) {
      const vat = uniq.find(x => near2(x, r2((base * rate) / 100)));
      if (vat == null || vat >= base) continue;
      const total = r2(base + vat);
      if (uniq.some(x => near2(x, total, 0.001))) cands.push({ rate, net: base, vat, total });
    }
  }
  // 2b) Resumen con etiquetas («Subtotal 22,29 · Total d'impostos 0,23 · Import total 22,52») que cuadra y da un tipo habitual.
  const lab = labelledTotals(t);
  if (lab) return lab;

  if (cands.length) {
    const top = cands.reduce((a, b) => (b.total > a.total ? b : a));
    // Dos tipos de impuesto: sus dos totales suman un importe mayor que también está en la factura.
    for (const a of cands)
      for (const b of cands) {
        if (a.rate >= b.rate) continue;
        const total = r2(a.total + b.total);
        if (total > top.total && uniq.some(x => near2(x, total, 0.001)))
          return { net: r2(a.net + b.net), vat: r2(a.vat + b.vat), total, taxBreakdown: [a, b].map(x => ({ rate: x.rate, base: x.net, vat: x.vat })) };
      }
    return { net: top.net, vat: top.vat, total: top.total, taxBreakdown: [{ rate: top.rate, base: top.net, vat: top.vat }] };
  }

  // 4) Factura sin impuesto (0 %): «Base imposable X» y «TOTAL X» con el mismo importe y un 0 % escrito.
  if (/(?<![\d.,])0(?:[.,]00?)?\s*%/.test(t)) {
    const labelled = (re: RegExp) => {
      let v: number | null = null;
      for (const line of t.split(/\r?\n/)) {
        if (!re.test(line)) continue;
        const n = moneyTokens(line);
        if (n.length) v = n[n.length - 1];
      }
      return v;
    };
    const base0 = labelled(/\bbase\s+impo[sn]/i);
    const total0 = labelled(/^\s*total\b/i);
    if (base0 != null && total0 != null && near2(base0, total0, 0.001)) return { net: base0, vat: 0, total: base0, taxBreakdown: [{ rate: 0, base: base0, vat: 0 }] };
  }

  const zero = zeroTaxTotal(t);
  if (zero != null) return { net: zero, vat: 0, total: zero, taxBreakdown: [{ rate: 0, base: zero, vat: 0 }] };

  // 4b) Base con su impuesto más unos gastos sin impuesto: 681,28 + 30,65 (4,5 %) + 30,00 = 741,93.
  const grand = labelledTotal(t);
  if (grand != null)
    for (const rate of SAFE_RATES) {
      if (rate === 0 || !rateShown(rate)) continue;
      for (const base of uniq) {
        const vat = uniq.find(x => near2(x, r2((base * rate) / 100)));
        if (vat == null || vat >= base) continue;
        const rest = r2(grand - base - vat);
        if (rest > 0 && rest < base && rest !== vat && uniq.some(x => near2(x, rest, 0.001)))
          return { net: r2(base + rest), vat, total: grand, taxBreakdown: [{ rate, base, vat }, { rate: 0, base: rest, vat: 0 }] };
      }
    }

  // 5) Cuadro «Import Brut · Base Imponible · % IVA · TOTAL» con los valores «615,33 615,33 0,00 615,33»: sin impuesto.
  //    (sin depender de los saltos de línea: propose() aplana el texto)
  for (const m of t.matchAll(/(?<![\d.,])(\d{1,3}(?:\.\d{3})*,\d{2})\s+(?:\1\s+)?0,00\s+\1(?![\d.,])/g)) {
    const base = parseAmount(m[1]);
    const head = t.slice(Math.max(0, m.index - 160), m.index);
    if (base != null && base > 0 && /\bbase\b/i.test(head) && /\btotal\b/i.test(head) && /%\s*i\.?[vg]\.?[ai]|i\.?[vg]\.?[ai]\.?\s*%/i.test(head))
      return { net: base, vat: 0, total: base, taxBreakdown: [{ rate: 0, base, vat: 0 }] };
  }
  return null;
}

const TOTAL_LABEL = /(?:^|\s)(?:import\s+total(?:\s+factura)?|importe\s+total(?:\s+de)?(?:\s+(?:la\s+)?factura)?|total\s+(?:a\s+pagar|factura|a\s+facturar|due)|total)(?![a-zà-ú])/i;
const NOT_TOTAL = /sub\s?-?total|total\s+(?:d['’]?\s*impost|impost|impuest|iva|igi|albar|neto?\b|base|dte|litres|paquets|cobr|pagam|l[ií]ne)|(?:impost|impuest)\S*\s+total/i;
/** Importe del total de la factura, por su etiqueta: el último de la última línea «TOTAL…». */
function labelledTotal(t: string): number | null {
  let v: number | null = null;
  for (const line of t.split(/\r?\n/)) {
    if (!TOTAL_LABEL.test(line) || NOT_TOTAL.test(line)) continue;
    const n = moneyTokens(line);
    if (n.length) v = n[n.length - 1];
  }
  return v;
}

/** Subtotal, impuesto y total con su etiqueta y que cuadran entre sí. */
function labelledTotals(t: string): { net: number; vat: number; total: number; taxBreakdown: TaxBreakdownItem[] } | null {
  const total = labelledTotal(t);
  if (total == null) return null;
  const pick = (re: RegExp) => {
    let v: number | null = null;
    for (const line of t.split(/\r?\n/)) {
      const m = re.exec(line);
      const n = m ? moneyTokens(line.slice(m.index + m[0].length)) : [];
      if (n.length) v = n[0];
    }
    return v;
  };
  const net = pick(/\bsub\s?-?total\b|\bbase\s+impo[sn][ai]?ble\b|\btotal\s+net[oa]?\b/i);
  const vat = pick(/\btotal\s+(?:d['’]?\s*)?imp(?:ostos|uestos)\b|(?:^|\s)i\.?\s?[vg]\.?\s?[ai]\.?\s*\(\s*\d{1,2}(?:[.,]\d+)?\s*%\s*\)/i);
  if (net == null || vat == null || vat >= net || !near2(r2(net + vat), total, 0.001)) return null;
  const rate = SAFE_RATES.find(r => r > 0 && near2(r2((net * r) / 100), vat, Math.max(0.02, net * 0.0005)));
  return rate == null ? null : { net, vat, total, taxBreakdown: [{ rate, base: net, vat }] };
}

/**
 * Total de una factura sin impuesto: lo dice («IGI 0%», «super reduït al 0%», «Total IVA 0,00», «exenta de IVA») o no
 * nombra ningún impuesto en todo el documento (proveedor extranjero). Null si hay algún tipo distinto de cero.
 */
function zeroTaxTotal(t: string): number | null {
  const TAX = '(?:i\\.?v\\.?a\\.?|i\\.?g\\.?i\\.?c?\\.?|impost[^\\n%]{0,50}|impuesto[^\\n%]{0,50})';
  for (const m of t.matchAll(new RegExp(`(?<![a-zà-ú])${TAX}[^\\d\\n%]{0,14}(\\d{1,2}(?:[.,]\\d{1,2})?)\\s*%`, 'gi')))
    if ((parseAmount(m[1]) ?? 0) > 0) return null;
  const saysZero = new RegExp(`(?<![a-zà-ú])${TAX}[^\\d\\n%]{0,14}0(?:[.,]0+)?\\s*%`, 'i').test(t);
  const exempt = /\bexent[ao]s?\s+(?:de|d['’])\s*i\.?[vg]\.?[ai]\b/i.test(t);
  const namesTax = /(?<![a-zà-ú])(?:i\.?v\.?a|i\.?g\.?i|igic|impost\w*|impuesto\w*|tax|vat|tva|mwst|quota|cuota)(?![a-zà-ú])|%/i.test(t);
  if (!saysZero && !exempt && namesTax) return null;
  if (exempt && !saysZero) {
    // Fila de totales «Total 74,56 1,75 76,31 0,00 0,00 76.31»: la base se repite como total, con ceros en medio
    for (const line of t.split(/\r?\n/)) {
      if (!/^\s*total\b/i.test(line)) continue;
      const n = [...line.matchAll(/(?<![\d.,])\d{1,3}(?:\.\d{3})*[.,]\d{2}(?!\d)/g)].map(m => parseAmount(m[0]) ?? NaN);
      const last = n[n.length - 1];
      const i = n.findIndex(x => x === last);
      if (last > 0 && i < n.length - 2 && n.slice(i + 1, -1).every(x => x === 0)) return last;
    }
  }
  return labelledTotal(t);
}

/** Solo para la revisión: la factura no nombra ningún impuesto. */
export const mentionsNoTax = (t: string) => !/(?<![a-zà-ú])(?:i\.?v\.?a|i\.?g\.?i|igic|impost\w*|impuesto\w*|tax|vat|tva|mwst)(?![a-zà-ú])/i.test(t);

/**
 * Resumen de impuestos con una fila por tipo («R0 0,00 -0,96 EUR 0,00 EUR -0,96 EUR»: %, base, cuota y total), también
 * con el 0 % y con bases negativas (envases devueltos). Solo si hay varios tipos y sus totales suman el de la factura.
 */
function taxSummaryRows(t: string, total: number): TaxBreakdownItem[] | null {
  const n = '(-?\\d{1,3}(?:\\.\\d{3})+,\\d{2}|-?\\d+[.,]\\d{2})';
  const cur = '\\s*(?:EUR|€)?';
  // Con anticipación: el texto puede venir sin saltos de línea y una fila falsa no debe comerse la buena
  const row = new RegExp('(?<![\\d.,-])(?=(\\d{1,2}[.,]\\d{1,2})\\s*%?\\s+' + n + cur + '\\s+' + n + cur + '\\s+' + n + '(?![\\d.,]*\\d))', 'gi');
  const rows: TaxBreakdownItem[] = [];
  let sum = 0;
  for (const m of t.matchAll(row)) {
    const [rate, base, vat, gross] = [m[1], m[2], m[3], m[4]].map(x => parseAmount(x) ?? NaN);
    if (!(rate === 0 || SAFE_RATES.includes(rate)) || !base || rows.some(x => x.rate === rate)) continue;
    if (!near2(r2((base * rate) / 100), vat, 0.02) || !near2(r2(base + vat), gross, 0.011)) continue;
    rows.push({ rate, base, vat });
    sum = r2(sum + gross);
  }
  return rows.length > 1 && near2(sum, total, 0.011) ? rows.sort((a, b) => Math.abs(b.base) - Math.abs(a.base)) : null;
}

/** La página acaba en «Subtotal 174,89» sin total de la factura: sigue en otra página que no se ha subido. */
export function endsWithSubtotal(t: string): boolean {
  return /\bsub\s?-?total\s*[:.]?\s*(?:€|EUR)?\s*\d[\d.,]*\s*(?:€|EUR)?\s*$/i.test(t.trim()) && labelledTotal(t) == null;
}

/**
 * «25,50 € 0,26 25,76 €» (base, cuota y total en una fila, con el tipo en otra) y «TOTAL: 25,76 €»: si lo leído no
 * da ese total, la fila que lo da al céntimo con un tipo de impuesto que cuadra.
 */
function rowMatchingTotal(t: string): { net: number; vat: number; total: number; rate: number } | null {
  const total = labelledTotal(t);
  if (total == null || total <= 0) return null;
  for (const line of t.split(/\r?\n/)) {
    const n = moneyTokens(line);
    for (let i = 0; i + 2 < n.length; i++) {
      const [net, vat, tot] = [n[i], n[i + 1], n[i + 2]];
      if (!near2(tot, total, 0.001) || !near2(r2(net + vat), tot, 0.001) || vat <= 0) continue;
      const rate = SAFE_RATES.find(r => r > 0 && near2(r2((net * r) / 100), vat, 0.011));
      if (rate != null) return { net, vat, total: tot, rate };
    }
  }
  return null;
}

export function totals(t: string) {
  const read = readTotals(t);
  if (endsWithSubtotal(t) || endsWithSubtotal(layoutOf(t))) return { ...read, net: null, vat: null, total: null, taxable: null, free: null, taxBreakdown: undefined };
  const lt = labelledTotal(layoutOf(t)) ?? labelledTotal(t);
  const row = !read.isReverseCharge && lt != null && (read.total == null || !near2(Math.abs(read.total), lt, 0.001)) ? rowMatchingTotal(layoutOf(t)) ?? rowMatchingTotal(t) : null;
  const res = row ? { ...read, net: row.net, vat: row.vat, total: row.total, taxable: row.net, free: 0, taxBreakdown: [{ rate: row.rate, base: row.net, vat: row.vat }] } : read;
  if (res.isReverseCharge || res.total == null || (res.taxBreakdown?.length ?? 0) > 1) return res;
  const rows = taxSummaryRows(t, res.total) ?? taxSummaryRows(layoutOf(t), res.total);
  if (!rows) return res;
  const net = r2(rows.reduce((a, x) => a + x.base, 0));
  return { ...res, net, vat: r2(rows.reduce((a, x) => a + x.vat, 0)), taxable: net, free: 0, taxBreakdown: rows };
}

function readTotals(t: string) {
  const res = totalsBase(t);
  const { net, vat, total } = res;
  if (res.isReverseCharge) return res;
  // Leído sin impuesto, pero el resumen de la factura lo lleva («Sub Total 200 · I.V.A. (21%) 42 · Total 242»)
  if (!vat) {
    const lt = labelledTotals(layoutOf(t));
    if (lt && lt.total > Math.abs(total ?? 0)) return { ...res, net: lt.net, vat: lt.vat, total: lt.total, taxable: lt.net, free: 0, taxBreakdown: undefined };
  }
  const consistent = net != null && vat != null && total != null && near2(net + vat, total, 0.02) && Math.abs(vat) <= Math.abs(net);
  const literal = amountInText(t, total) && amountInText(t, net) && (vat === 0 || amountInText(t, vat));
  if (consistent && literal) return res;
  const v = verifiedTotals(layoutOf(t));
  if (!v) return res;
  // Si lo leído ya cuadra, solo se cambia por un cuadro verificado con el mismo total o mayor
  // (nunca por el subtotal de uno de los tipos de una factura con varios).
  // Solo si ese total leído está escrito en la factura: uno que no aparece (40 + 4 = 44) es una deducción errónea.
  if (consistent && total != null && amountInText(t, total) && v.total < Math.abs(total) - 0.01) return res;
  return { ...res, net: v.net, vat: v.vat, total: v.total, taxable: v.net, free: 0, isReverseCharge: false, taxBreakdown: v.taxBreakdown.length > 1 ? v.taxBreakdown : res.taxBreakdown };
}

/** Número y fecha de una tabla de cabecera: fila de etiquetas («Número Data Client…») y debajo, la de valores. */
function headerTable(t: string): { invoiceNo: string; invoiceDate: string } | null {
  // Los puntos sueltos son las guías de los recuadros («. F20260001455 . . P-800056-U .»)
  const lines = t.split(/\r?\n/).filter(l => !/^[\s.]*\.[\s.]*$/.test(l)).map(l => l.replace(/(^|\s)\.+(?=\s|$)/g, '$1').replace(/\s+/g, ' ').trim());
  const DATE_TOKEN = /^\d{1,2}[-\/.]\s?\d{1,2}[-\/.]\s?\d{2,4}$/;
  const NUM = '[A-Z0-9][A-Z0-9.-]*(?: ?\\/ ?[A-Z0-9.-]+)?';
  const DATE = '\\d{1,2}[-\\/.]\\d{1,2}[-\\/.]\\d{2,4}';
  const tidy = (s: string) => cleanInvoiceCandidate(s.replace(/\s*\/\s*/g, '/'));
  for (let i = 0; i < lines.length - 1; i++) {
    const l = lines[i], next = lines[i + 1];
    // «FACTURA» sola y debajo «1301 04/11/2026 140184 …» (las etiquetas de la tabla son una imagen)
    let m = /^FACTURA$/.test(l) ? next.match(new RegExp(`^(${NUM}) (${DATE})(?= |$)`, 'i')) : null;
    // «… Factura Data Codi Client» y debajo «… 11 / 792 30-11-2026 430314277»: el número va delante de la fecha
    if (!m && /\bfactura (?:data|fecha)\b/i.test(l) && !/(?:data|fecha) (?:de )?(?:la )?factura (?:data|fecha)/i.test(l)) m = next.match(new RegExp(`(?:^| )(\\d[\\dA-Z.-]*(?: ?\\/ ?[A-Z0-9.-]+)?|[A-Z]{1,4}[-\\/]?\\d[A-Z0-9.\\/-]*) (${DATE})(?= |$)`, 'i'));
    if (m && parseDate(m[2]) && /\d/.test(m[1]) && !/^\d{1,2}$/.test(m[1]) && tidy(m[1])) return { invoiceNo: tidy(m[1]), invoiceDate: parseDate(m[2]) };
    // «NÚM. CLIENT DATA FACTURA NÚM. FACTURA» y debajo «03515 15-11-2026 2.027 / 925»: el número va detrás
    if (/n[úùu]m\.? client\b.*\b(?:data|fecha)\b.*n[úùu]m\.? (?:de )?factura\b/i.test(l)) {
      m = next.match(new RegExp(`(?:^| )(${DATE}) (${NUM})(?= |$)`, 'i'));
      if (m && parseDate(m[1]) && tidy(m[2])) return { invoiceNo: tidy(m[2]), invoiceDate: parseDate(m[1]) };
    }
    // «Data Nº Factura» y, un poco más abajo, «1/12/26 VE/26-005374»
    if (/^(?:data|fecha) n[º°o.úu]m?\.? ?(?:de )?factura$/i.test(l)) {
      for (const v of lines.slice(i + 1, i + 5)) {
        m = v.match(new RegExp(`^(${DATE}) (${NUM})(?= |$)`, 'i'));
        if (m && parseDate(m[1]) && /\d{2}/.test(m[2]) && tidy(m[2])) return { invoiceNo: tidy(m[2]), invoiceDate: parseDate(m[1]) };
      }
    }
    // «FACTURA NRT CLIENT» y debajo «F20260001455 P-800056-U», con la fecha en su casilla
    if (/^FACTURA [A-Z .]+$/.test(l)) {
      m = next.match(/^([A-Z]{0,3}\d{6,})(?= |$)/);
      if (m) return { invoiceNo: m[1], invoiceDate: issueDate(lines) };
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const vals = lines[i].replace(/(\d{1,2})-\s(\d{1,2})-\s(\d{2,4})/g, '$1-$2-$3').split(' ');
    const di = vals.findIndex(v => DATE_TOKEN.test(v) && parseDate(v));
    if (di < 0) continue;
    // Etiquetas en la línea anterior (o repartidas entre la anterior y la siguiente)
    const prev = lines[i - 1] ?? '';
    const labels = `${prev} ${lines[i + 1] ?? ''}`;
    const numLabel = /\b(?:n[úùu]m(?:ero)?\.?|factura)\b/i;
    if (!/\b(?:data|fecha|date)\b/i.test(labels) || !numLabel.test(labels)) continue;
    if (/albar|venciment|vencimiento|vto/i.test(prev)) continue;
    // ¿El número va antes que la fecha en las etiquetas? («Número Data …» → «C 475727 30-11-2026 …»)
    const pd = prev.search(/\b(?:data|fecha|date)\b/i);
    const pn = prev.search(/\bn[úùu]m(?:ero)?\b/i);
    let no = '';
    if (pn >= 0 && pd >= 0 && pn < pd) no = vals.slice(Math.max(0, di - 2), di).join(' ');
    else no = vals[di + 1] ?? '';
    const c = cleanInvoiceCandidate(no);
    if (!c || /^\d{1,2}$/.test(c)) continue;
    return { invoiceNo: c, invoiceDate: parseDate(vals[di]) };
  }
  // Las etiquetas quedan dos o tres líneas por encima de los valores (entre medias, la dirección del cliente):
  // «Núm. Factura Data» … «270002 20/11/2026»; «EXERCICI NÚMERO DATA» … «2026 A - 1.056 30/11/2026».
  const NUM_LABEL = /(?:\bn[úùu]m(?:ero)?\b|\bn[º°](?=[\s.:]|$)|\bfactura\b)/i;
  const DATE_LABEL = /\b(?:data|fecha|date)\b/i;
  for (let i = 2; i < lines.length; i++) {
    if (/albar/i.test(lines[i])) continue;
    const vals = lines[i].split(' ');
    const di = vals.findIndex(v => DATE_TOKEN.test(v) && parseDate(v));
    if (di < 1) continue;
    const label = [lines[i - 2], lines[i - 3] ?? ''].find(l => NUM_LABEL.test(l) && DATE_LABEL.test(l) && !/albar|venciment|vencimiento|vto/i.test(l));
    if (!label || label.search(NUM_LABEL) > label.search(DATE_LABEL)) continue;
    let before = vals.slice(0, di);
    if (/\b(?:exercici|ejercicio|any|año)\b/i.test(label) && /^(?:19|20)\d{2}$/.test(before[0] ?? '')) before = before.slice(1);
    const c = cleanInvoiceCandidate(before.slice(-3).join(' ').replace(/\s*-\s*/g, '-'));
    if (!c || /^\d{1,2}$/.test(c)) continue;
    return { invoiceNo: c, invoiceDate: parseDate(vals[di]) };
  }
  // Etiqueta y valor en la misma línea: «FACTURA FR-3529» … «Data Factura 30-11-26»
  const fNo = t.match(/^\s*FACTURA\s+(?:N[º°o.]\s*)?([A-Z]{1,4}[-\/]?\d{2,}[A-Z0-9\-\/]*)\b/m);
  const fDate = t.match(/\bData\s+(?:de\s+)?(?:la\s+)?Factura\s*:?\s*(\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})\b/i);
  if (fNo && fDate && parseDate(fDate[1])) {
    const c = cleanInvoiceCandidate(fNo[1]);
    if (c) return { invoiceNo: c, invoiceDate: parseDate(fDate[1]) };
  }
  // «FR-3529» y en la línea siguiente la fecha, con la etiqueta FACTURA cerca (cabecera en columna)
  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^[A-Z]{1,4}[-\/]\d{3,8}$/.test(lines[i]) || !DATE_TOKEN.test(lines[i + 1]) || !parseDate(lines[i + 1])) continue;
    if (/\bFACTURA\b/.test(lines.slice(i, i + 10).join(' '))) return { invoiceNo: lines[i], invoiceDate: parseDate(lines[i + 1]) };
  }
  return null;
}

/** Fecha de emisión o expedición, en la misma línea que su etiqueta o en la siguiente. */
function issueDate(lines: string[]): string {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(?:data|fecha)\s+(?:d['’]\s*|de\s+)?(?:expedici|emissi|emisi)[oó]n?(?![a-zà-ú])(.*)$/i);
    if (!m) continue;
    const d = dates(m[1])[0] ?? dates(lines[i + 1] ?? '')[0];
    if (d) return d.iso;
  }
  return '';
}

/** El número leído no parece el de la factura: vacío, un año, empieza por «-», es el del albarán o no aparece en el texto. */
function suspiciousInvoiceNo(no: string, t: string): boolean {
  if (!no) return true;
  if (/^(?:19|20)\d{2}$/.test(no) || /^[-–]/.test(no)) return true;
  const esc = no.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Una palabra de cabecera de tabla no es un número («BASE 161»)
  if (/^(?:base|total|import|data|client|pag)\b/i.test(no)) return true;
  if (new RegExp(`albar[àáa]n?\\.?\\s*:?\\s*(?:n[º°o]\\.?\\s*:?\\s*)?${esc}`, 'i').test(t)) return true;
  // Como palabra suelta en el texto (no pegado a otras cifras: «31786322.266» = cliente 31786 + nº 322.266).
  const word = new RegExp(`(?<![A-Za-z0-9]|\\d[.,])${esc}(?![A-Za-z0-9]|[.,]\\d)`);
  return !word.test(layoutOf(t)) && !word.test(t);
}

/**
 * Número de factura con su etiqueta en la misma línea («Número Factura: N -055824», «Factura núm: 2026/L11/63094»,
 * «Nº factura: 109622», «FACTURA #F00/00092689») y, si la hay, la fecha etiquetada como de la factura.
 */
function labelledHeader(t: string): { invoiceNo: string; invoiceDate: string } | null {
  // «Fachiranûm. 21107/26»: «Factura núm.» de una factura escaneada
  const LABEL = /(?:\bn[úu]mero\s+(?:de\s+)?factura|\bfactura\s+n[úu]m(?:ero)?\.?|\bfactura\s+n[º°]\.?|\bn[º°o]\s*(?:de\s+)?factura|\bn[úu]m\.?\s*(?:de\s+)?factura|\bfra\.?\s*n[úu]m\.?|\bfac[a-z]{3,7}n[úûùu]m\.?|\bfactura\s*(?=#))\s*:?\s*#?\s*/i;
  // Etiquetas menos claras, solo si no hay ninguna de las anteriores: «FACTURA: 0001/0004345», «Factura O-00871870/2026»,
  // «Número de document: 267011784», «Estimate# : EST-0004496»
  const WEAK = /^(?:factura\s*:|factura(?=\s+[A-Z]{1,4}-?\d{5,})|n[úu]mero\s+de\s+documento?\s*:|estimate\s*#\s*:?)\s*/i;
  const lines = t.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim());
  let invoiceNo = '';
  let sameLineDate = '';
  const read = (line: string, from: number) => {
    const rest = line.slice(from);
    const v = rest.match(/^([A-Z]{0,4}\s?[-\/]?\s?\d[0-9A-Z.\/-]*(?:\s\/\s\d[0-9A-Z.-]*)?)/);
    if (!v) return false;
    const c = cleanInvoiceCandidate(v[1].replace(/\s*-\s*/g, '-').replace(/\s*\/\s*/g, '/').replace(/[.\/-]+$/, ''));
    if (!c || /^\d{1,2}$/.test(c) || /^(?:19|20)\d{2}$/.test(c)) return false;
    invoiceNo = c;
    // Fecha justo detrás del número, también si el escaneado se come la primera barra («1349506 3011/2026»)
    const d = dates(rest.slice(v[0].length).replace(/^\s*(\d{2})(\d{2})\/((?:19|20)\d{2})\b/, ' $1/$2/$3'))[0];
    if (d && d.index < 3) sameLineDate = d.iso;
    return true;
  };
  for (const line of lines) {
    const m = LABEL.exec(line);
    if (!m || /albar/i.test(line.slice(0, m.index))) continue;
    if (read(line, m.index + m[0].length)) break;
  }
  if (!invoiceNo && lines.some(l => /\bfactura\b|\bestimate\b/i.test(l)))
    for (let i = 0; i < lines.length; i++) {
      // «Núm.: 2026-502» / «Num: EF04516» con «FACTURA» en la línea de al lado
      const num = /^n[úu]m\.?\s*:\s*/i.exec(lines[i]);
      if (num && /^factura\b/i.test([lines[i + 1], lines[i - 1], lines[i - 2]].find(l => /^factura\b/i.test(l ?? '')) ?? '') && read(lines[i], num[0].length)) break;
      const m = WEAK.exec(lines[i]);
      if (m && read(lines[i], m[0].length)) break;
    }
  if (!invoiceNo) return null;
  let invoiceDate = '';
  for (const line of lines) {
    const m = line.match(/\bdata\s+(?:de\s+)?(?:la\s+)?(?:factura|document)\s*:?\s*(.+)$/i) ?? line.match(/\bfecha\s+(?:de\s+)?(?:la\s+)?(?:factura|documento)\s*:?\s*(.+)$/i);
    const d = m ? dates(m[1])[0] : undefined;
    if (d && d.index < 4) {
      invoiceDate = d.iso;
      break;
    }
  }
  return { invoiceNo, invoiceDate: invoiceDate || sameLineDate };
}

/**
 * Pista del nombre del fichero («01 Comercial Tarres 1333389 25-11-2026.pdf», «06 Ramaders P009009 …»): si uno de
 * sus números está en la factura justo delante de una fecha, es el número de la factura y esa es su fecha.
 */
function fileNameHeader(t: string, filename?: string): { invoiceNo: string; invoiceDate: string } | null {
  if (!filename) return null;
  const key = (x: string) => x.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const toks = filename.replace(/\.pdf$/i, '').split(/[\s_]+/).map(key)
    .filter(k => /\d{4,}/.test(k) && k.length >= 5 && k.replace(/\D/g, '').length < 12 && !/^(?:19|20)\d{2}(?:\d{4})?$/.test(k) && !/^\d{1,2}\d{2}(?:19|20)\d{2}$/.test(k));
  if (!toks.length) return null;
  for (const tok of toks) {
    // El número tal como está escrito («P_ 009009», «1333389») y, justo después, la fecha
    const re = new RegExp('(?<![A-Za-z0-9])(' + tok.split('').join('[\\s_|.-]*') + ')[\\s|]+(\\d{1,2}[\\/.-]\\d{1,2}[\\/.-]\\d{2,4})(?!\\d)', 'gi');
    for (const m of t.matchAll(re)) {
      if (!parseDate(m[2]) || /albar[^\n]{0,12}$/i.test(t.slice(Math.max(0, m.index - 16), m.index))) continue;
      return { invoiceNo: m[1].replace(/[_|]/g, ' ').replace(/\s+/g, ' ').trim(), invoiceDate: parseDate(m[2]) };
    }
  }
  // Número y fecha del nombre del fichero («… 602002604 25-08-2026.pdf») que están los dos en el documento,
  // aunque no vayan seguidos (albarán que hace de factura: «ALBARÁN 602002604 … Data: 25/8/2026»).
  // Con dos fechas es un periodo («Luz 30.09.2026 al 31.10.2026»), no la fecha de la factura
  const fds = [...filename.matchAll(/(?<!\d)(\d{1,2})[-.](\d{1,2})[-.]((?:19|20)\d{2})(?!\d)/g)];
  const fd = fds.length === 1 ? fds[0] : null;
  const iso = fd ? parseDate(fd[1] + '/' + fd[2] + '/' + fd[3]) : '';
  if (iso && [...t.matchAll(/(?<!\d)\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}(?!\d)/g)].some(d => parseDate(d[0]) === iso)) {
    const tok = toks.find(k => new RegExp('(?<![A-Za-z0-9])' + k + '(?![A-Za-z0-9])').test(t));
    if (tok) return { invoiceNo: tok, invoiceDate: iso };
  }
  return null;
}

/**
 * Fichero con nombre «fecha_proveedor_número» («2026-11-04_Premium_Food_Service_PFS-2026-600190.pdf»): el número tal
 * como está escrito en la factura («PFS-2026-600190», «99/100659», «V/26-000436»; sin espacios junto a «/» y «-») y la fecha, si también está en ella.
 * No vale un número que en la factura es de un albarán.
 */
function datedFileHeader(t: string, filename?: string): { invoiceNo: string; invoiceDate: string } | null {
  const m = filename?.match(/^((?:19|20)\d{2})-?(\d{2})-?(\d{2})[_ ]+(.+?)(?:\.pdf)?$/i);
  if (!m) return null;
  const iso = parseDate(`${m[1]}-${m[2]}-${m[3]}`);
  const toks = m[4].split(/[_\s]+/).filter(k => (k.match(/\d/g) || []).length >= 3 && k.replace(/[^A-Za-z0-9]/g, '').length >= 4);
  for (const tok of toks) {
    const chars = tok.replace(/[^A-Za-z0-9]/g, '').split('');
    const re = new RegExp('(?<![A-Za-z0-9])((?:[A-Z0-9]{1,4}\\s*\\/\\s*)?' + chars.join('[\\s\\/.-]{0,3}') + ')(?![A-Za-z0-9])', 'gi');
    for (const x of t.matchAll(re)) {
      if (/albar[àáa]n?\.?\s*(?:n[º°o]\.?\s*)?:?\s*$/i.test(t.slice(Math.max(0, x.index - 24), x.index))) continue;
      // «99 / 100659»: la serie solo si es parte del número (no «1 / 2» de página)
      let no = x[1].replace(/\s*([\/-])\s*/g, '$1').replace(/\s+/g, ' ').trim();
      if (!new RegExp('^' + chars[0], 'i').test(no) && /^\d{1,2}\s*\/\s*\d{1,2}\b/.test(no)) no = no.replace(/^[A-Z0-9]{1,4}\s*\/\s*/i, '');
      const inText = iso && dates(t).some(d => d.iso === iso);
      return { invoiceNo: no, invoiceDate: inText ? iso : '' };
    }
  }
  return null;
}

/** Cabecera en columnas «Factura · Fecha · Cliente · NIF» con sus valores a continuación («FC005689 30-11-26 739 …»). */
function invoiceColumns(t: string): { invoiceNo: string; invoiceDate: string } | null {
  const m = t.match(/(?<![A-Za-zÀ-ž])(?:N[º°o.]?\s*)?Factura\s+(?:Fecha|Data)(?:\s+(?:Cliente?|NIF(?:\s*\/\s*CIF)?|CIF|NRT|P[áa]g\.?(?:\s*n[º°o]\.?)?))*\s+([A-Z]{0,4}[-\/]?\d[A-Z0-9\-\/]{2,})\s+(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})(?!\d)/i);
  const no = m ? cleanInvoiceCandidate(m[1]) : '';
  return no ? { invoiceNo: no, invoiceDate: parseDate(m![2]) } : null;
}

export function guessHeader(t: string, filename?: string) {
  const base = guessHeaderCore(t, filename);
  const named = datedFileHeader(layoutOf(t), filename) ?? datedFileHeader(t, filename);
  if (named) return { ...base, invoiceNo: named.invoiceNo, invoiceDate: named.invoiceDate || base.invoiceDate };
  const cols = suspiciousInvoiceNo(base.invoiceNo, t) ? invoiceColumns(layoutOf(t)) ?? invoiceColumns(t) : null;
  const res = cols ? { ...base, invoiceNo: cols.invoiceNo, invoiceDate: cols.invoiceDate || base.invoiceDate } : base;
  const f = fileNameHeader(layoutOf(t), filename) ?? fileNameHeader(t, filename);
  if (!f) return res;
  if (suspiciousInvoiceNo(res.invoiceNo, t)) return { ...res, invoiceNo: f.invoiceNo, invoiceDate: f.invoiceDate || res.invoiceDate };
  // Mismo número: la fecha que lo acompaña es la de la factura (no la de un albarán o un vencimiento)
  return squash(f.invoiceNo) === squash(res.invoiceNo) && f.invoiceDate ? { ...res, invoiceDate: f.invoiceDate } : res;
}

function guessHeaderCore(t: string, filename?: string) {
  const res = guessHeaderBase(t, filename);
  const lay = layoutOf(t);
  // Sin fecha en el texto seguido (a veces sale troceada: «3 2026Desembrede de»), se busca en el de por posición
  if (!res.invoiceDate) res.invoiceDate = dates(lay).find(d => d.iso >= '2020' && d.iso < '2031')?.iso ?? '';
  // «Purchase Reference: CAR20265557» solo si lo leído no puede ser el número
  if (suspiciousInvoiceNo(res.invoiceNo, t)) {
    const ref = lay.match(/\bpurchase\s+reference\s*:\s*([A-Z]{0,4}\d{5,})\b/i);
    if (ref) res.invoiceNo = ref[1];
  }
  // Un número con la etiqueta «factura» en su misma línea manda sobre lo deducido (nº de cliente, ejercicio, importe…).
  const lab = labelledHeader(lay) ?? (lay !== t ? labelledHeader(t) : null);
  if (lab) return { ...res, invoiceNo: lab.invoiceNo, invoiceDate: lab.invoiceDate || res.invoiceDate };
  // Tabla de cabecera «Número · Data» con sus valores debajo: también manda si el número leído es otro.
  const h = headerTable(lay) ?? headerTable(t);
  if (!h) return res;
  if (!suspiciousInvoiceNo(res.invoiceNo, t) && squash(h.invoiceNo) === squash(res.invoiceNo)) return res;
  return { ...res, invoiceNo: h.invoiceNo, invoiceDate: h.invoiceDate || res.invoiceDate };
}

export function propose(
  text: string,
  history: HistoryInvoice[],
  filename?: string,
  vendor?: VendorCandidate | null,
  detectedCurr?: string,
  isCompanyAndorra?: boolean,
  companyTaxCodes?: string[]
): OcrSuggestion | null {
  const t = flat(text);
  const warnings: string[] = [];
  const generic = guessHeader(t, filename);
  // «322.266»: si las facturas anteriores de este proveedor están en BC sin el punto, igual que ellas
  const pastNos = history.map(h => h.vendorInvoiceNumber).filter(Boolean);
  const spaced = /\s[\/-]|[\/-]\s/;
  const invoiceNo = /^\d{1,3}(?:\.\d{3})+$/.test(generic.invoiceNo) && pastNos.filter(n => /^\d+$/.test(n)).length > pastNos.length / 2
    ? generic.invoiceNo.replace(/\./g, '')
    : spaced.test(generic.invoiceNo) && pastNos.length && pastNos.filter(n => spaced.test(n)).length < pastNos.length / 2
    ? generic.invoiceNo.replace(/\s*([\/-])\s*/g, '$1')
    : /^\S+\/\S+$/.test(generic.invoiceNo) && pastNos.filter(n => /\s\/\s/.test(n)).length > pastNos.length / 2
    ? generic.invoiceNo.replace('/', ' / ') // «F00 / 00124886», como las anteriores
    : generic.invoiceNo;
  const invoiceDate = generic.invoiceDate;
  const dueDate = generic.dueDate || '';
  const postingDate = invoiceDate;

  const read = totals(t);
  const { total, isReverseCharge } = read;
  let { net, vat, taxBreakdown } = read;
  // Impuesto que la empresa no se deduce: es IVA y la empresa solo tiene códigos de IGI en BC, o es IGI y las facturas
  // anteriores del proveedor van todas exentas. El gasto es el total de la factura.
  const pastLines = history.map(h => (h.lines || []).filter(l => l.number)).filter(l => l.length);
  const pastExempt = pastLines.length > 0 && pastLines.every(ls => ls.every(l => rateForTaxCode(l.taxCode) === 0 && !isSelfAssessedTax(l.taxCode)));
  // Solo tipos españoles (21, 10 y 4 %): hay facturas andorranas que llaman «IVA» al 4,5 %
  const vatRatio = net && vat ? vat / net : 0;
  const isSpanishVat = Boolean((vatRatio > 0.099 || (vatRatio > 0.038 && vatRatio < 0.042)) && /(?<![a-z])i\.?v\.?a(?![a-z])/i.test(t) && !/(?<![a-z])i\.?g\.?i(?![a-z])/i.test(t));
  const onlyIgiCodes = Boolean(companyTaxCodes?.some(c => /IGI/i.test(c)) && !companyTaxCodes.some(c => /IVA/i.test(c)));
  const notDeductible = Boolean(net != null && vat && total != null && vat > 0 && total > 0 && (isSpanishVat ? onlyIgiCodes : isCompanyAndorra && pastExempt && pastLines.length >= 3));
  if (notDeductible) {
    net = total;
    vat = 0;
    taxBreakdown = undefined;
  }
  if (net == null) warnings.push('No se han detectado los importes automáticamente: revísalos en la tabla.');

  const absNet = net != null ? Math.abs(net) : null;
  const absVat = vat != null ? Math.abs(vat) : null;
  const absTotal = total != null ? Math.abs(total) : null;

  // Divisa: Prioridad a la divisa explícita del documento, luego histórico, luego proveedor
  let currency = detectedCurr || detectCurrency(text) || (history[0]?.currency) || (vendor?.currency) || 'EUR';
  if (currency === 'EU') currency = 'EUR';

  // Detección de proveedor intracomunitario (miembro de la UE sin ser España)
  const isEuVendor = Boolean(
    vendor?.vat &&
    /^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|GR|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)/i.test(vendor.vat) &&
    !vendor.vat.toUpperCase().startsWith('ES')
  );
  // Operación intracomunitaria con inversión de sujeto pasivo solo si el IVA en factura es 0
  const reverseChargeEffective = Boolean(
    (isReverseCharge || (isEuVendor && (!absVat || absVat === 0))) && (!absVat || absVat === 0)
  );

  const isIgiDoc = Boolean(isCompanyAndorra || /\b(igi|i\.g\.i\.|impost\s+general\s+indirecte|andorra|principat)\b/iu.test(t));

  let defaultTaxCode = isIgiDoc ? 'IGI4.5' : 'IVA21';
  if (reverseChargeEffective) {
    defaultTaxCode = isIgiDoc ? 'EXENTO' : 'IVA21'; // En Business Central se asigna IVA21 / EXENTO
  } else if (absNet != null && absVat != null && absNet > 0) {
    const r = Math.round((absVat / absNet) * 1000) / 10;
    if (r >= 18 && r <= 25) defaultTaxCode = 'IVA21';
    else if (r >= 8 && r <= 15) defaultTaxCode = isIgiDoc && r >= 8.5 && r <= 10.5 ? 'IGI9.5' : 'IVA10';
    else if (r >= 4.1 && r <= 4.9) defaultTaxCode = 'IGI4.5';
    else if (r >= 3 && r < 4.1) defaultTaxCode = 'IVA4';
    else if (r >= 5 && r <= 6) defaultTaxCode = 'IVA5';
    else if (r >= 2.0 && r <= 3.0) defaultTaxCode = 'IGI2.5';
    else if (r >= 0.8 && r <= 1.5) defaultTaxCode = 'IGI1';
    else if (r >= 8.5 && r <= 10.5) defaultTaxCode = 'IGI9.5';
    else if (absVat === 0) defaultTaxCode = 'EXENTO';
    else if (isIgiDoc) defaultTaxCode = 'IGI4.5';
  }
  // El tipo superreducido (0 %) no es lo mismo que exento: tiene su propio código en BC
  const superReduced = !notDeductible && absVat === 0 && isIgiDoc && /super[\s-]?redu[iïí]t[^%]{0,12}\b0(?:[.,]0+)?\s*%/i.test(t);
  if (superReduced) defaultTaxCode = 'IGI0';

  const defaultVatRate = isIgiDoc ? 0.045 : 0.21;

  let effectiveNet = absNet;
  if (effectiveNet == null && absTotal != null && (reverseChargeEffective || !absVat || absVat === 0)) {
    effectiveNet = absTotal;
  }

  const isAmazonAds = Boolean(
    (vendor && (/B87523825/i.test(vendor.vat || '') || /Amazon\s+(?:Online|Advertising|Ads|Marketing|Europe|EU|Media)/i.test(vendor.name || ''))) ||
    /ESB87523825|FR64790933329|IT09457730969|Amazon\s+Online|Amazon\s+Advertising|Amazon\s+Ads|Amazon\s+Europe|Amazon\s+EU\b/iu.test(t)
  );

  // La última factura con cuenta o artículo; una que solo tiene comentarios no sirve de modelo
  const model = history.find(h => h.lines?.some(l => l.number && l.lineType !== 'Comment'))
    ?? history.find(h => !h.lines?.length || h.lines.some(l => l.lineType !== 'Comment'));
  let lines: OcrLine[] = [];

  // Comprobar si el modelo histórico contiene referencias a albaranes antiguos
  const hasHistoricalReceiptLines = Boolean(
    model?.lines?.some(l => /albar[áa]n|n[ºo]\.?\s*alb|entrega/i.test(l.description || ''))
  );

  // Comprobar si los artículos específicos del modelo histórico aparecen en el texto del PDF actual
  const modelItemLines = (model?.lines || []).filter(l => l.lineType === 'Item' && l.number);
  const itemsInCurrentText = modelItemLines.filter(l => {
    const num = l.number.trim().toUpperCase();
    return num.length >= 3 && t.toUpperCase().includes(num);
  });
  // Si el modelo tenía múltiples artículos y ninguno aparece en el documento actual,
  // se trataba de un albarán/pedido anterior con artículos diferentes
  const isDifferentItemsDoc = modelItemLines.length > 0 && itemsInCurrentText.length === 0;

  const isAndorraTelecom = Boolean(
    (vendor && /andorra\s+telecom/i.test(vendor.name || '')) ||
    /andorratelecom\.(?:ad|com)|ANDORRA\s+TELECOM/i.test(t) ||
    (invoiceNo && /^AT-\d+/i.test(invoiceNo))
  );

  if (isAndorraTelecom) {
    const histLine = history[0]?.lines?.[0];
    const accNumber = histLine?.number || '628000001';
    const accDesc = histLine?.description || 'Telèfon - Oscar';
    const accType = histLine?.lineType || 'Account';
    const dim1 = histLine?.shortcutDimension1Code || history[0]?.shortcutDimension1Code;
    const dim2 = histLine?.shortcutDimension2Code || history[0]?.shortcutDimension2Code;
    const dimSet = histLine?.dimensionSet || history[0]?.lines?.[0]?.dimensionSet;

    lines = [{
      lineType: accType,
      number: accNumber,
      description: accDesc,
      description2: '',
      quantity: 1,
      unitCost: effectiveNet || (absTotal ? r2(absTotal / 1.045) : 0),
      taxCode: 'IGI4.5',
      vatAmount: absVat != null ? absVat : (effectiveNet ? r2(effectiveNet * 0.045) : 0),
      shortcutDimension1Code: dim1,
      shortcutDimension2Code: dim2,
      dimensionSet: dimSet,
    }];
  } else if (taxBreakdown && taxBreakdown.length > 1 && !isAmazonAds) {
    let defaultAccType: 'Account' | 'Item' = 'Account';
    let defaultAccNumber = '';
    let defaultAccDesc = 'Gasto / compra según factura';
    let defaultAccDim1 = model?.shortcutDimension1Code;
    let defaultAccDim2 = model?.shortcutDimension2Code;
    let defaultAccDimSet = model?.lines?.[0]?.dimensionSet;

    const histLine = model?.lines?.find(l => l.number && !/albar[áa]n/i.test(l.description || '')) ||
                     model?.lines?.find(l => l.number);
    if (histLine) {
      defaultAccType = histLine.lineType === 'Item' ? 'Item' : 'Account';
      defaultAccNumber = histLine.number;
      defaultAccDesc = histLine.description || defaultAccDesc;
      defaultAccDim1 = histLine.shortcutDimension1Code || defaultAccDim1;
      defaultAccDim2 = histLine.shortcutDimension2Code || defaultAccDim2;
      defaultAccDimSet = histLine.dimensionSet || defaultAccDimSet;
    } else {
      for (const h of history) {
        const l = h.lines?.find(line => line.number && !/albar[áa]n/i.test(line.description || '')) ||
                  h.lines?.find(line => line.number);
        if (l) {
          defaultAccType = l.lineType === 'Item' ? 'Item' : 'Account';
          defaultAccNumber = l.number;
          defaultAccDesc = l.description || defaultAccDesc;
          defaultAccDim1 = l.shortcutDimension1Code || h.shortcutDimension1Code || defaultAccDim1;
          defaultAccDim2 = l.shortcutDimension2Code || h.shortcutDimension2Code || defaultAccDim2;
          defaultAccDimSet = l.dimensionSet || defaultAccDimSet;
          break;
        }
      }
    }

    lines = taxBreakdown.map((tb, idx) => {
      const matchedHistLine =
        model?.lines?.find(l => l.taxCode && !l.taxCode.startsWith('472') && Math.abs(rateForTaxCode(l.taxCode, isIgiDoc) * 100 - tb.rate) <= 0.5) ||
        history.flatMap(h => h.lines || []).find(l => l.taxCode && !l.taxCode.startsWith('472') && Math.abs(rateForTaxCode(l.taxCode, isIgiDoc) * 100 - tb.rate) <= 0.5);
      const code = matchedHistLine?.taxCode || taxCodeForRate(tb.rate, isIgiDoc);
      const rateDesc = findDescriptionForRate(text, tb.rate, tb.base);
      const baseHistDesc = matchedHistLine?.description || model?.lines?.[idx]?.description || defaultAccDesc;
      // La cuenta anterior ya dice el tipo en su nombre («Compres Nacional (IGI 1%)»)
      const namesRate = matchedHistLine?.description?.replace(/(\d),(\d)/g, '$1.$2').includes(` ${tb.rate}%`);
      const specificDesc = namesRate && !(tb.rate === 0 && rateDesc)
        ? matchedHistLine!.description
        : tb.rate === 0
        ? (rateDesc || `${baseHistDesc} (Suplidos Exento 0%)`)
        : ((matchedHistLine?.description || model?.lines?.[idx]?.description)
          ? `${matchedHistLine?.description || model?.lines?.[idx]?.description} (${isIgiDoc ? 'IGI' : 'IVA'} ${tb.rate}%)`
          : rateDesc || `${defaultAccDesc} (${isIgiDoc ? 'IGI' : 'IVA'} ${tb.rate}%)`);
      const lineAccount = matchedHistLine?.number || (model?.lines?.[idx]?.number ? model.lines[idx].number : defaultAccNumber);
      const lineType = matchedHistLine?.lineType || model?.lines?.[idx]?.lineType || defaultAccType;
      return {
        lineType,
        number: lineAccount,
        description: specificDesc,
        description2: '',
        quantity: 1,
        unitCost: tb.base,
        taxCode: code,
        vatAmount: reverseChargeEffective ? 0 : tb.vat,
        shortcutDimension1Code: matchedHistLine?.shortcutDimension1Code || model?.lines?.[idx]?.shortcutDimension1Code || defaultAccDim1,
        shortcutDimension2Code: matchedHistLine?.shortcutDimension2Code || model?.lines?.[idx]?.shortcutDimension2Code || defaultAccDim2,
        dimensionSet: matchedHistLine?.dimensionSet || model?.lines?.[idx]?.dimensionSet || defaultAccDimSet,
      };
    });
  } else if (model && model.lines.length && !hasHistoricalReceiptLines && !isDifferentItemsDoc) {
    const hasMixedTaxModel =
      model.lines.length > 1 &&
      model.lines.some(ml => rateForTaxCode(ml.taxCode, isIgiDoc) > 0) &&
      model.lines.some(ml => rateForTaxCode(ml.taxCode, isIgiDoc) === 0);
    // Si el modelo histórico tenía una línea sujeta y otra exenta (suplido), pero la factura actual es 100% sujeta a IVA (sin suplidos), usar solo las líneas sujetas del modelo
    const isCurrentFullyTaxed =
      hasMixedTaxModel &&
      effectiveNet != null &&
      absVat != null &&
      absVat > 0 &&
      Math.abs(r2(effectiveNet * rateForTaxCode(defaultTaxCode, isIgiDoc)) - absVat) <= 0.10;
    // La factura lleva un solo tipo y la anterior llevaba varios (1 % y 4,5 %): solo las líneas de ese tipo
    const currentRate = rateForTaxCode(defaultTaxCode, isIgiDoc);
    const sameRate = absVat ? model.lines.filter(ml => Math.abs(rateForTaxCode(ml.taxCode, isIgiDoc) - currentRate) < 0.001) : [];
    const sourceModelLines = sameRate.length && sameRate.length < model.lines.length && Math.abs(r2((effectiveNet ?? 0) * currentRate) - (absVat ?? 0)) <= 0.1
      ? sameRate
      : isCurrentFullyTaxed
      ? model.lines.filter(ml => rateForTaxCode(ml.taxCode, isIgiDoc) > 0)
      : model.lines;

    lines = sourceModelLines.map(l => {
      let code = l.taxCode && !l.taxCode.startsWith('472') ? l.taxCode : defaultTaxCode;
      const histRate = rateForTaxCode(code, isIgiDoc);
      const defaultRate = rateForTaxCode(defaultTaxCode, isIgiDoc);
      const isWrongRegime = (isIgiDoc && /^IVA/i.test(code)) || (!isIgiDoc && /^IGI/i.test(code));
      if (absVat != null && absVat > 0 && (!hasMixedTaxModel || isCurrentFullyTaxed) && (histRate === 0 || isWrongRegime || Math.abs(histRate - defaultRate) > 0.005)) {
        code = defaultTaxCode;
      }
      // Factura sin impuesto: nunca con el tipo de la anterior (el autorepercutido sí se mantiene)
      if (absVat === 0 && !reverseChargeEffective && (histRate > 0 || superReduced)) code = defaultTaxCode;
      const rate = rateForTaxCode(code, isIgiDoc);
      const qty = Math.abs(l.quantity) || 1;
      const cost = Math.abs(l.unitCost) || 0;
      const calculatedVat = r2(qty * cost * rate);
      return {
        ...l,
        taxCode: code,
        vatAmount: reverseChargeEffective ? 0 : (l.vatAmount != null && Math.abs(l.vatAmount - calculatedVat) <= 0.05 ? Math.abs(l.vatAmount) : calculatedVat),
      };
    });
    if (effectiveNet != null) {
      if (lines.length === 1) {
        lines[0].quantity = 1;
        lines[0].unitCost = effectiveNet;
        const lineRate = rateForTaxCode(lines[0].taxCode, isIgiDoc);
        lines[0].vatAmount = reverseChargeEffective ? 0 : (absVat != null ? absVat : r2(effectiveNet * lineRate));
      } else {
        const sum = lines.reduce((a, l) => a + Math.abs(l.quantity) * Math.abs(l.unitCost), 0) || 1;
        lines.forEach(l => {
          const qty = Math.abs(l.quantity) || 1;
          const prevCost = Math.abs(l.unitCost);
          const lineRate = rateForTaxCode(l.taxCode, isIgiDoc);
          l.quantity = qty;
          l.unitCost = r2((effectiveNet * (qty * prevCost)) / sum / qty);
          l.vatAmount = reverseChargeEffective ? 0 : (absVat != null ? r2((absVat * (qty * l.unitCost)) / effectiveNet) : r2(qty * l.unitCost * lineRate));
        });
      }
    }
  } else {
    // Si no hay histórico directo sin albarán, buscar en el modelo o en todo el histórico el artículo o cuenta contable más adecuado
    let defaultLineType: 'Account' | 'Item' = 'Account';
    let defaultNumber = '';
    let defaultDesc = 'Gasto / compra según factura';
    let defaultDim1 = model?.shortcutDimension1Code;
    let defaultDim2 = model?.shortcutDimension2Code;
    let defaultDimSet = model?.lines?.[0]?.dimensionSet;

    // 1. Probar en el modelo actual: cualquier línea con número (preferir sin albarán en descripción)
    const modelCleanLine = model?.lines?.find(l => l.number && !/albar[áa]n/i.test(l.description || '')) ||
                           model?.lines?.find(l => l.number);
    if (modelCleanLine) {
      defaultLineType = modelCleanLine.lineType === 'Item' ? 'Item' : 'Account';
      defaultNumber = modelCleanLine.number;
      defaultDesc = modelCleanLine.description || defaultDesc;
      defaultDim1 = modelCleanLine.shortcutDimension1Code || defaultDim1;
      defaultDim2 = modelCleanLine.shortcutDimension2Code || defaultDim2;
      defaultDimSet = modelCleanLine.dimensionSet || defaultDimSet;
    } else {
      // 2. Si el modelo no tenía número, buscar en todo el historial el primer artículo o cuenta con número
      for (const h of history) {
        const anyLine = h.lines?.find(l => l.number && !/albar[áa]n/i.test(l.description || '')) ||
                        h.lines?.find(l => l.number);
        if (anyLine) {
          defaultLineType = anyLine.lineType === 'Item' ? 'Item' : 'Account';
          defaultNumber = anyLine.number;
          defaultDesc = anyLine.description || defaultDesc;
          defaultDim1 = anyLine.shortcutDimension1Code || h.shortcutDimension1Code || defaultDim1;
          defaultDim2 = anyLine.shortcutDimension2Code || h.shortcutDimension2Code || defaultDim2;
          defaultDimSet = anyLine.dimensionSet || defaultDimSet;
          break;
        }
      }
    }

    lines = [{
      lineType: defaultLineType,
      number: defaultNumber,
      description: defaultDesc,
      description2: '',
      quantity: 1,
      unitCost: effectiveNet || 0,
      taxCode: defaultTaxCode,
      vatAmount: reverseChargeEffective ? 0 : (absVat != null ? absVat : (effectiveNet ? r2(effectiveNet * defaultVatRate) : 0)),
      shortcutDimension1Code: defaultDim1,
      shortcutDimension2Code: defaultDim2,
      dimensionSet: defaultDimSet,
    }];
  }

  // Prioridad para facturas de Amazon Ads en todos los países (España, Francia, Italia, Alemania, etc.):
  // Balinvest registra la publicidad de Amazon como Artículo (Item) 1014 en UNA SOLA LÍNEA por el Subtotal / Sous-total completo.
  // NUNCA debe desglosarse en cargos parciales ni coger la 2ª línea de tasas regulatorias.
  if (isAmazonAds) {
    const desc = (model?.lines?.[0]?.description && !/gasto/i.test(model.lines[0].description))
      ? model.lines[0].description
      : 'PUBLICIDAD / ADS AMAZON';
    lines = [{
      lineType: 'Item',
      number: '1014',
      description: desc,
      description2: '',
      quantity: 1,
      unitCost: effectiveNet || 0,
      taxCode: defaultTaxCode,
      vatAmount: reverseChargeEffective ? 0 : (absVat != null ? absVat : (effectiveNet ? r2(effectiveNet * defaultVatRate) : 0)),
    }];
  }

  let comment = '';
  if (reverseChargeEffective) {
    comment = 'Operación intracomunitaria con IVA revertido / Inversión de sujeto pasivo (art. 44 y 196 Directiva 2006/112/CE) · 0% IVA en factura.';
  } else if (isAmazonAds && lines[0]?.lineType === 'Item' && lines[0]?.number === '1014') {
    comment = model
      ? `Basado en el histórico de compras · Artículo 1014 (${lines[0].description})`
      : 'Factura Amazon Ads · Registrada como Artículo 1014 según histórico de compras';
  } else if (taxBreakdown && taxBreakdown.length > 1) {
    comment = `Desglose multi-IVA detectado: ${taxBreakdown.map(tb => `${tb.rate}% (${r2(tb.base)} €)`).join(' + ')}`;
  } else if (model) {
    comment = `Basado en la factura anterior ${model.number}`;
  } else {
    comment = 'Nuevo documento sin histórico previo.';
  }
  if (notDeductible) comment = `Impuesto no deducible: el gasto es el total de la factura (${total} €)${isSpanishVat ? ', porque la empresa no tiene códigos de IVA en BC' : ', como en las anteriores de este proveedor'}. ${comment}`;

  // Excluir líneas que corresponden a lecturas de contador o tablas de consumo técnico
  lines = lines.filter(l => !/lectura\s+(?:anterior|actual)|hist[òo]ric\s+de\s+consum|^consum\s+\d|pot[èe]ncia\s+contractada/i.test(l.description || ''));

  const hasExplicitInvoiceWord = /\b(factura|facture|rechnung|invoice|data\s+factura|n[úu]m\.?\s*factura)\b/i.test(t.slice(0, 500));
  const hasExplicitCreditWord = /\b(abono\s+de\s+factura|factura\s+rectificativa|rectificativa|credit\s+note|credit\s+memo|nota\s+de\s+cr[eé]dito|nota\s+de\s+abono|gutschrift|avoir|nota\s+di\s+credito|creditnota|faktura\s+koryguj[ąa]ca|korekta|opravn[yý]\s+da[nň]ov[yý]\s+doklad|dobropis)\b/iu.test(t.slice(0, 2500))
    || (Boolean(filename) && /\b(abono|credit|gutschrift|avoir|dobropis|creditnota|korekta)\b/iu.test(filename || ''));

  const isCreditNote = hasExplicitCreditWord
    || (!hasExplicitInvoiceWord && ((total != null && total < 0) || (net != null && net < 0)));
  const documentType = isCreditNote ? 'credit_note' : 'invoice';

  // Importes en positivo, salvo los tipos que restan en el desglose (envases devueltos): esos siguen en negativo
  const splitByRate = !isAmazonAds && !isAndorraTelecom && (taxBreakdown?.length ?? 0) > 1;
  const sign = (net ?? 0) < 0 ? -1 : 1;
  const signed = (v: number) => (splitByRate ? v * sign : Math.abs(v)) || 0;

  return {
    documentType,
    invoiceNo,
    invoiceDate,
    postingDate,
    dueDate,
    postingDescription: invoiceNo
      ? (documentType === 'credit_note' ? `Abono ${invoiceNo}` : `Factura ${invoiceNo}`)
      : (documentType === 'credit_note' ? 'Abono proveedor' : 'Factura proveedor'),
    currency,
    net: effectiveNet,
    vat: reverseChargeEffective ? 0 : absVat,
    total: reverseChargeEffective ? effectiveNet : (absTotal ?? (effectiveNet != null && absVat != null ? r2(effectiveNet + absVat) : null)),
    lines: lines.map(l => ({ ...l, quantity: Math.abs(l.quantity), unitCost: signed(l.unitCost), vatAmount: l.vatAmount != null ? signed(l.vatAmount) : undefined })),
    comment,
    isReverseCharge: reverseChargeEffective,
    isIgi: isIgiDoc,
  };
}

const INVALID_RECIPIENT_WORDS = /\b(tarifa|plana|dom[eè]stica|blava|pot[eè]ncia|subministrament|suministro|electricitat|energia|kwh|kw|aigua|gasoil|calefacci[oó]|activa|reactiva|punta|val|vall|pla|fibra|m[oò]bil|factura|albar[aà]|comanda|pedido|abono|rectificativa|total|import|importe|base|impost|impostos|imponible|rebut|domiciliat|venciment|emissi[oó]|per[ií]ode|data|fecha|matricula|estaci[oó]|lectura|anterior|actual|cmd|hist[oò]ric|quota|manteniment|periode|descripci[oó]|quantitat|preu|brut|despatx|planta|porta|pis)\b/i;

function isLikelyPersonOrCompanyName(str: string): boolean {
  if (!str) return false;
  const s = str.trim();
  if (s.length < 4 || s.length > 70) return false;
  if (INVALID_RECIPIENT_WORDS.test(s)) return false;
  // Descartar si contiene importes o cantidades con decimales o moneda (ej. "1,00 512,63 512,63" o "30,39 €")
  if (/\d+[,.]\d{2}/.test(s) || /€|\bEUR\b/i.test(s)) return false;
  // Descartar códigos postales
  if (/\b(?:AD\d{3}|\d{5})\b/i.test(s)) return false;
  // Descartar si empieza por tipo de vía / dirección
  if (/^(?:av\.?|avda\.?|avinguda|carrer|c\/|c\.|pla[çc]a|pl\.|pg\.|passeig|carretera|crta\.?|cam[ií]|pol[ií]gon|partida|edifici|despatx)\b/i.test(s)) return false;
  // Descartar si es únicamente un país o ciudad conocida
  if (/^(?:andorra|andorra\s+la\s+vella|espanya|españa|spain|francia|france|portugal)$/i.test(s)) return false;
  // Descartar códigos alfanuméricos tipo C000236, F-020952-Z, números puros
  if (/^[A-Z]?\d+[A-Z0-9-]*$/i.test(s) || (/^[A-Z0-9-]{1,12}$/i.test(s) && !s.includes(' '))) return false;
  // Debe contener al menos un espacio o coma o forma jurídica
  if (!s.includes(' ') && !s.includes(',') && !/\b(?:sl|sa|slu|sau|scp)\b/i.test(s)) return false;
  // Descartar si son cabeceras conocidas
  if (/^(?:n[º°o]|data|fecha|cif|nif|nrt|tel|telf|adre[çc]a|matricula|estaci[oó]|total|base|albar[aà]|num|núm)/i.test(s)) return false;
  return true;
}

export function extractInvoiceParties(rawText: string, activeCompanyName: string, activeCompanyVat?: string) {
  // Autodetectar VAT de empresas andorranas conocidas si activeCompanyVat viene vacío
  let effectiveActiveVat = activeCompanyVat || '';
  if (!effectiveActiveVat && activeCompanyName) {
    if (/fox\s*spirit/i.test(activeCompanyName)) effectiveActiveVat = 'L717932F';
    else if (/meva/i.test(activeCompanyName)) effectiveActiveVat = 'L715609F';
  }

  let vendorName = '';
  let vendorVat = '';
  let vendorAddress = '';
  let vendorPostal = '';
  let vendorCity = '';
  let vendorPhone = '';
  let vendorEmail = '';
  let vendorCountry: 'ES' | 'AD' = 'ES';
  let vendorIban = '';

  let recipientName = '';
  let recipientVat = '';
  let recipientAddress = '';
  let recipientPostal = '';
  let recipientCity = '';
  let recipientCountry: 'ES' | 'AD' = 'ES';

  const cleanComp = (name: string) =>
    (name || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\b(?:s\.?[la]\.?u?\.?|s\.?[cl]\.?p\.?|sociedad\s+limitada|andorra|sucursal|espana|trade)\b/gi, ' ')
      .replace(/[^a-z0-9]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const isSameCompany = (candidate: string, target: string) => {
    if (!candidate || !target) return false;
    const c1 = cleanComp(candidate);
    const c2 = cleanComp(target);
    if (!c1 || !c2) return false;
    if (c1 === c2) return true;
    if (c1.includes(c2) || c2.includes(c1)) return true;
    const t1 = c1.split(' ').filter(w => w.length > 2);
    const t2 = c2.split(' ').filter(w => w.length > 2);
    const common = t1.filter(w => t2.includes(w));
    return common.length >= 1 && (common.length >= Math.min(t1.length, t2.length) || common.some(w => w.length >= 5));
  };

  const isSameVat = (v1?: string, v2?: string) => {
    if (!v1 || !v2) return false;
    const s1 = squash(v1).replace(/^(?:ES|AD)/, '');
    const s2 = squash(v2).replace(/^(?:ES|AD)/, '');
    return Boolean(s1 && s2 && s1 === s2);
  };

  const headerSection = rawText.slice(0, 3000);
  const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);

  // 1. Detección de IBAN en todo el texto (con soporte para espaciado variable como ES03 0182 1017 17 0203786768)
  const labeledIbanMatch = rawText.match(/(?:IBAN|cuenta(?:\s+bancaria)?|c\/c|compte(?:\s+bancari)?|account(?:\s+number|\s+no\.?)?|n[ºo°]\s*cuenta)[\s.:]*([A-Z]{2}\d{2}[\s\dA-Z-]{14,40})/i);
  if (labeledIbanMatch) {
    const raw = squash(labeledIbanMatch[1]);
    const country = raw.slice(0, 2);
    const expectedLen = country === 'ES' ? 24 : country === 'AD' ? 24 : country === 'FR' ? 27 : 0;
    if (expectedLen > 0 && raw.length >= expectedLen) {
      const clean = raw.slice(0, expectedLen);
      vendorIban = clean.replace(/(.{4})/g, '$1 ').trim();
    } else if (raw.length >= 16 && raw.length <= 34 && /^\d+$/.test(raw.slice(4, 16))) {
      vendorIban = raw.replace(/(.{4})/g, '$1 ').trim();
    }
  }

  if (!vendorIban) {
    for (const m of rawText.matchAll(/\b(ES\d{2}(?:[\s.-]?\d{4}){5})\b/gi)) {
      const raw = squash(m[0]);
      if (raw.length === 24 && /^ES\d{22}$/.test(raw)) {
        vendorIban = raw.replace(/(.{4})/g, '$1 ').trim();
        break;
      }
    }
  }

  if (!vendorIban) {
    for (const m of rawText.matchAll(/\b(AD\d{2}(?:[\s.-]?[A-Z0-9]{4}){5})\b/gi)) {
      const raw = squash(m[0]);
      if (raw.length === 24) {
        vendorIban = raw.replace(/(.{4})/g, '$1 ').trim();
        break;
      }
    }
  }

  // 1b. Detección de titular de la cuenta bancaria / destinatario de la transferencia
  let bankAccountHolder = '';
  const holderMatch = rawText.match(/(?:a\s+nombre\s+de|titular(?:\s+de\s+la\s+cuenta)?|beneficiario|account(?:\s+name)?|favour\s+of)[\s:]*([A-Za-zÀ-ÿ0-9\s.,'-]{3,60}?)(?=[,.\n]|$)/i);
  if (holderMatch) {
    bankAccountHolder = holderMatch[1].trim();
  }

  // 1c. Detección de teléfono y correo del emisor
  const phoneMatch = headerSection.match(/(?:(?:tel[ée\.]?|t[eè]l(?:[eè]fon)?|telf|phone|whatsapp|m[óo]vil|mobil)[\s.:]*|\b(?:\+34|\+376|\(376\)|\(\+376\))[\s.-]?)(\d{2,3}[\s.-]?\d{2,3}[\s.-]?\d{2,4})\b/i);
  if (phoneMatch) {
    vendorPhone = phoneMatch[1] ? phoneMatch[1].replace(/^[^\d+]+/, '').trim() : phoneMatch[0].trim();
  }

  const emailMatch = headerSection.match(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/);
  if (emailMatch && !/ejemplo|noreply|support@microsoft/i.test(emailMatch[1])) {
    vendorEmail = emailMatch[1].trim();
  }
  const emailDomain = vendorEmail ? vendorEmail.split('@')[1]?.toLowerCase() : '';

  // 2. Extraer todos los NIFs / CIFs / NRTs encontrados en las primeras 45 líneas
  type TaxCandidate = {
    vat: string;
    type: 'NIF' | 'CIF' | 'NIE' | 'NRT';
    country: 'ES' | 'AD';
    lineIdx: number;
    rawLine: string;
  };
  const taxCandidates: TaxCandidate[] = [];

  for (let i = 0; i < Math.min(lines.length, 45); i++) {
    const line = lines[i];

    const isDocNoPrefix = (idx: number) => {
      const pre = line.slice(Math.max(0, idx - 25), idx).trim();
      return /(?:factura|fra\.?|fac\.?|n[úu]mero|num\.?|n[ºo°]\.?|invoice|inv\.?|albar[aá]n|rebut)\s*[:.]?\s*$/i.test(pre);
    };

    // España CIF: 1 letra [ABCDEFGHJNPQRSUVW] + 7 dígitos + 1 carácter de control (longitud 9)
    for (const m of line.matchAll(/\b(?:ES)?([ABCDEFGHJNPQRSUVW][ -]?\d{7}[ -]?[0-9A-J])\b/gi)) {
      if (isDocNoPrefix(m.index || 0)) continue;
      const s = squash(m[1]);
      if (s.length === 9 && !taxCandidates.some(t => t.vat === s || t.vat === `ES${s}`)) {
        taxCandidates.push({ vat: s, type: 'CIF', country: 'ES', lineIdx: i, rawLine: line });
      }
    }

    // España NIF particulares (8 dígitos + 1 letra) o NIE (X, Y, Z + 7 dígitos + 1 letra)
    for (const m of line.matchAll(/\b(?:ES)?(\d{8}[ -]?[A-Z]|[XYZ][ -]?\d{7}[ -]?[A-Z])\b/gi)) {
      const s = squash(m[1]);
      if (s.length === 9 && !taxCandidates.some(t => t.vat === s || t.vat === `ES${s}`)) {
        taxCandidates.push({ vat: s, type: 'NIF', country: 'ES', lineIdx: i, rawLine: line });
      }
    }

    // Andorra NRT: 1 letra [A-Z] + 6 dígitos + 1 letra (longitud 8)
    for (const m of line.matchAll(/\b([A-Z][ -]?\d{6}[ -]?[A-Z])\b/gi)) {
      if (isDocNoPrefix(m.index || 0)) continue;
      const s = squash(m[1]);
      if (s.length === 8 && !taxCandidates.some(t => t.vat === s || t.vat === `AD${s}`)) {
        taxCandidates.push({ vat: s, type: 'NRT', country: 'AD', lineIdx: i, rawLine: line });
      }
    }
  }

  // 3. Extraer entidades asociadas a los TaxCandidates o a bloques de dirección
  type EntityBlock = {
    name: string;
    vat: string;
    address: string;
    postalCode: string;
    city: string;
    country: 'ES' | 'AD';
    lineIdx: number;
    score: number;
    reasons: string[];
    isRecipientLabelled?: boolean;
  };

  const entities: EntityBlock[] = [];

  for (let idx = 0; idx < taxCandidates.length; idx++) {
    const tc = taxCandidates[idx];
    const prevTcLine = idx > 0 ? taxCandidates[idx - 1].lineIdx : -1;
    const nextTcLine = idx < taxCandidates.length - 1 ? taxCandidates[idx + 1].lineIdx : lines.length;

    // Los límites del bloque están acotados por los tax candidates vecinos para no mezclar datos
    const startLine = Math.max(prevTcLine + 1, Math.max(0, tc.lineIdx - 5));
    const endLine = Math.min(nextTcLine - 1, Math.min(lines.length - 1, tc.lineIdx + 3));
    const blockLines = lines.slice(startLine, endLine + 1);

    let name = '';
    let address = '';
    let postalCode = '';
    let city = '';
    let country: 'ES' | 'AD' = tc.country;

    // Buscar dirección, código postal y ciudad (de más cercano al NRT a más lejano)
    const STREET_RE = /(?:^|[^\p{L}\p{N}])(?:c\/|calle|carrer|avinguda|avda\.?|av\.?|carretera|crta\.?|pol[ií]\.?\s*ind\.?|p\.i\.|covanella|edifici|pl[aá]za|passeig|cam[iífae])(?=[^\p{L}\p{N}]|$)/iu;
    const sortedLines = [...blockLines].sort((a, b) => Math.abs(lines.indexOf(a) - tc.lineIdx) - Math.abs(lines.indexOf(b) - tc.lineIdx));

    for (const l of sortedLines) {
      if (isSameCompany(l, activeCompanyName) || /cliente|client|customer|facturar\s+a/i.test(l)) continue;
      if (!address && STREET_RE.test(l) && !/^(?:tel|fax|cif|nif|nrt|iban|factura|fecha|date)/i.test(l)) {
        address = l.replace(/,?\s*(?:Escaldes|Andorra|Canillo|Encamp|Ordino|Massana|Sant\s+Juli[aà]|AD\d{3}).*$/i, '').trim();
      }
      if (!postalCode) {
        if (tc.country === 'ES') {
          const esMatch = l.match(/\b(0[1-9]\d{3}|[1-4]\d{4}|5[0-2]\d{3})\b\s*[-–,.]?\s*([A-Za-zÀ-ÿ\s()'-]{2,35})/i);
          if (esMatch && !/^(?:tel|fax|cif|nif|iban)/i.test(l)) {
            postalCode = esMatch[1];
            city = esMatch[2].replace(/[\n|].*$/, '').trim();
            country = 'ES';
          }
        }
        if (tc.country === 'AD' || !postalCode) {
          const adMatch1 = l.match(/\b(AD\d{3})\b\s*[-–,.]?\s*([A-Za-zÀ-ÿ\s()'-]{2,35})/iu);
          if (adMatch1) {
            postalCode = adMatch1[1].toUpperCase();
            city = adMatch1[2].replace(/[\n|].*$/, '').trim();
            country = 'AD';
          } else {
            const adMatch2 = l.match(/([A-Za-zÀ-ÿ\s()'-]{2,35})[,.\s]+\b(AD\d{3})\b/iu);
            if (adMatch2) {
              postalCode = adMatch2[2].toUpperCase();
              city = adMatch2[1].replace(/.*,\s*/, '').trim();
              country = 'AD';
            }
          }
        }
      }
    }

    const isTableOrHeaderLabel = (s: string) => {
      if (!s || s.trim().length < 2) return true;
      if (/^(?:factura|invoice|rebut|albar[aá]n|nif|cif|vat|tel|telf|phone|fax|email|iban|swift|fecha|date|p[aá]g|concepto|descripci[óo]n|espa[ñn]a|spain|andorra|france)\b/i.test(s)) return true;
      if (/\b(?:article|descripci[óo]|quantitat|cantidad|preu|precio|subtotal|descompte|descuento|base|imponible|imposable|quota|cuota|total|venciment|vencimiento|domiciliaci[óo]|agent|n\.?i\.?f|c\.?i\.?f|n\.?r\.?t|forma\s+pagament|forma\s+pago|venciments|observacions|administraci[óo]\s+de\s+finques|immobili[àa]ria)\b/i.test(s)) return true;
      if (/^[\d.,\s€$%-/:]+$/.test(s)) return true;
      if (/@|\b(?:www\.|https?:\/\/|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i.test(s)) return true;
      if (/^[a-z0-9.-]+\.(?:ad|com|es|net|org|cat)\b/i.test(s.trim())) return true;
      return false;
    };

    // 1º Buscar si hay una razón social mercantil con sufijo societario en el bloque
    for (const l of blockLines) {
      if (isTableOrHeaderLabel(l) || STREET_RE.test(l) || isSameCompany(l, activeCompanyName) || l === address || (postalCode && l.includes(postalCode)) || l === tc.rawLine) continue;
      if (/\b(?:S\.?[AL]\.?|S\.?[AL]\.?U\.?|SA|SL|SLU|SCP|SAS|GMBH|LTD|LIMITED|INC|LLC)\b/i.test(l)) {
        let cand = l.replace(/\s*(?:cliente|client|forma\s+de\s+pag|data|albar[aá]|n[úu]mero|factura|venciment)[\s\S]*$/i, '').replace(/[\-_]/g, ' ').replace(/\s+/g, ' ').trim();
        if (/bricoll/i.test(cand)) cand = 'BRICO LLAR';
        if (/crisvalira|\bvalira\b/i.test(cand) && !cand.includes('CRISTALLERIES')) cand = 'CRISTALLERIES VALIRA SL';
        if (cand && !/^(?:canillo|encamp|ordino|la\s+massana|massana|andorra\s+la\s+vella|sant\s+juli[aà]|escaldes|engordany)$/i.test(cand)) {
          name = cand;
          break;
        }
      }
    }

    // 2º Si no, buscar la primera línea válida no cabecera
    if (!name) {
      for (let k = startLine; k <= Math.min(lines.length - 1, tc.lineIdx + 3); k++) {
        const l = lines[k];
        if (isTableOrHeaderLabel(l) || STREET_RE.test(l) || isSameCompany(l, activeCompanyName) || l === address || (postalCode && l.includes(postalCode)) || l === tc.rawLine) continue;
        if (l.length >= 3 && l.length <= 70) {
          const cand = l.replace(/[\-_]/g, ' ').replace(/\s*(?:cliente|client|forma\s+de\s+pag[^\n]*|data|albar[aá]|n[úu]mero|factura|venciment)[^\n]*$/i, '').replace(/\s+/g, ' ').trim();
          if (cand && !/^(?:canillo|encamp|ordino|la\s+massana|massana|andorra\s+la\s+vella|sant\s+juli[aà]|escaldes|engordany)$/i.test(cand)) {
            name = cand;
            break;
          }
        }
      }
    }

    // 3º Si sigue sin nombre, buscar en las primeras 25 líneas cualquier sociedad mercantil que no sea el cliente
    if (!name) {
      for (let k = 0; k < Math.min(lines.length, 25); k++) {
        const l = lines[k];
        if (isTableOrHeaderLabel(l) || STREET_RE.test(l) || isSameCompany(l, activeCompanyName)) continue;
        if (/\b(?:S\.?[AL]\.?|S\.?[AL]\.?U\.?|SA|SL|SLU|SCP|SAS|GMBH|LTD|LIMITED|INC|LLC)\b/i.test(l)) {
          const cand = l.replace(/[\-_]/g, ' ').replace(/\s*(?:cliente|client|forma\s+de\s+pag[^\n]*|data|albar[aá]|n[úu]mero|factura|venciment)[^\n]*$/i, '').replace(/\s+/g, ' ').trim();
          if (cand && !/^(?:canillo|encamp|ordino|la\s+massana|massana|andorra\s+la\s+vella|sant\s+juli[aà]|escaldes|engordany)$/i.test(cand)) {
            name = cand;
            break;
          }
        }
      }
    }

    // 4º Si sigue sin nombre, extraer de la marca del email o dominio
    if (!name && emailDomain) {
      const brand = emailDomain.split('.')[0];
      if (brand && brand.length >= 4 && !/gmail|outlook|hotmail|andorra|yahoo/i.test(brand)) {
        name = brand.toUpperCase();
      } else if (vendorEmail) {
        const user = vendorEmail.split('@')[0];
        if (user && user.length >= 4 && !/info|factura|comptabilitat|admin|conta|ventas/i.test(user)) {
          name = user.replace(/[^a-zA-Z0-9]/g, ' ').toUpperCase();
        }
      }
    }

    // Si la entidad tiene una etiqueta de cliente explícita en su línea/anterior o coincide con la empresa activa
    const isClientLine = /(?:cliente|client|customer|facturar\s+a|bill\s+to|destinatari(?:o)?|receptor|consignatari|importador)/i.test(tc.rawLine) ||
      (tc.lineIdx > 0 && /(?:cliente|client|customer|facturar\s+a|bill\s+to)/i.test(lines[tc.lineIdx - 1]));
    const isClientEntity = isClientLine ||
      isSameCompany(name, activeCompanyName) ||
      (activeCompanyVat && isSameVat(tc.vat, activeCompanyVat));

    let score = 0;
    const reasons: string[] = [];

    // Prioridad por posición (cabecera emisor suele estar al inicio)
    if (tc.lineIdx <= 4) {
      score += 6;
      reasons.push('posición inicial (cabecera emisor)');
    }

    const cName = cleanComp(name);
    const emailBase = emailDomain ? emailDomain.split('.')[0] : '';

    // Coincidencia con dominio de correo o web
    if (cName.length >= 3 && emailBase.length >= 3 && (cName.includes(emailBase) || emailBase.includes(cName.replace(/\s+/g, '')))) {
      score += 15;
      reasons.push(`dominio de correo ${emailDomain}`);
    }

    // Coincidencia con titular de la cuenta bancaria
    const cHolder = cleanComp(bankAccountHolder);
    if (cName.length >= 3 && cHolder.length >= 3 && (cName.includes(cHolder) || cHolder.includes(cName))) {
      score += 15;
      reasons.push(`titular bancario [${bankAccountHolder}]`);
    }

    // Comprobar si hay una línea de autónomo / titular mercantil con este NIF en el documento (ej. "JIMENEZ ALBORNOZ , ROBERT - 31926019H")
    for (const l of lines.slice(0, 35)) {
      if (l.includes(tc.vat) && !l.includes(name) && !/^(?:cif|nif|vat)/i.test(l)) {
        const legalCand = l.replace(tc.vat, '').replace(/[-:,.]/g, '').trim();
        if (legalCand.length >= 5) {
          reasons.push(`titular mercantil [${legalCand}]`);
          const cLegal = cleanComp(legalCand);
          if (cHolder.length >= 3 && (cLegal.includes(cHolder) || cHolder.includes(cLegal))) {
            score += 20;
            reasons.push(`coincidencia titular banco y NIF [${bankAccountHolder}]`);
          }
        }
      }
    }

    // Si coincide con el país del IBAN
    if (vendorIban && vendorIban.startsWith(tc.country)) {
      score += 3;
      reasons.push(`país IBAN ${tc.country}`);
    }

    // Penalización severa si tiene etiqueta explícita de cliente o coincide con empresa activa
    if (isClientEntity) {
      score -= 50;
      reasons.push('etiquetado como cliente/empresa activa');
    }

    entities.push({
      name,
      vat: tc.vat,
      address,
      postalCode,
      city,
      country,
      lineIdx: tc.lineIdx,
      score,
      reasons,
      isRecipientLabelled: Boolean(isClientEntity),
    });
  }

  // Ordenar entidades por puntuación de emisor descendente
  entities.sort((a, b) => b.score - a.score);

  if (entities.length > 0) {
    const nonClients = entities.filter(e => !e.isRecipientLabelled && e.score >= 0 && !isSameCompany(e.name, activeCompanyName) && (!activeCompanyVat || !isSameVat(e.vat, activeCompanyVat)));
    const clients = entities.filter(e => e.isRecipientLabelled || e.score < 0 || isSameCompany(e.name, activeCompanyName) || (activeCompanyVat && isSameVat(e.vat, activeCompanyVat)));

    if (nonClients.length > 0) {
      const bestVendor = nonClients[0];
      vendorName = bestVendor.name;
      vendorVat = bestVendor.vat;
      vendorAddress = bestVendor.address;
      vendorPostal = bestVendor.postalCode;
      vendorCity = bestVendor.city;
      vendorCountry = bestVendor.country;
    }

    if (clients.length > 0) {
      const bestRecipient = clients[0];
      recipientName = bestRecipient.name;
      recipientVat = bestRecipient.vat;
      recipientAddress = bestRecipient.address;
      recipientPostal = bestRecipient.postalCode;
      recipientCity = bestRecipient.city;
      recipientCountry = bestRecipient.country;
    }
  }

  // 4. Fallback si no se encontró ningún tax candidate en el documento
  if (!vendorName) {
    const segments = headerSection.split(/[\n|]/).map(s => s.trim()).filter(Boolean);
    for (const seg of segments) {
      if (isSameCompany(seg, activeCompanyName)) continue;
      if (/\b(?:article|descripci[óo]|quantitat|cantidad|preu|precio|subtotal|base|total|venciment)\b/i.test(seg)) continue;
      if (/\b(?:S\.[AL]\.?|S\.[AL]\.?U\.?|SA|SL|SLU|SCP|SAS|GMBH|LTD)\b/i.test(seg) &&
          !/client|comprador|facturar|adreça|destinatari|rebut|banc|rgpd|lopd|condicion|mercantil|inscrita/i.test(seg) &&
          seg.length >= 4 && seg.length <= 75) {
        vendorName = seg.replace(/^[\s,.:|#\-]+|[\s,.:|#\-]+$/g, '').trim();
        break;
      }
    }
  }

  const BRAND_PROFILES: Record<string, {
    name: string;
    vat?: string;
    address?: string;
    postalCode?: string;
    city?: string;
    country?: 'ES' | 'AD';
    email?: string;
    phone?: string;
    iban?: string;
  }> = {
    bricollar: {
      name: 'BRICO LLAR',
      vat: 'F082694N',
      address: "Camí l'Anglada S/N casa Sinfreu",
      postalCode: 'AD700',
      city: 'Escaldes - Engordany',
      country: 'AD',
      phone: '(+376) 325 868',
      email: 'bricollar@andorra.ad',
      iban: 'AD14 0007 0019 0001 7950 9013',
    },
    bricollan: {
      name: 'BRICO LLAR',
      vat: 'F082694N',
      address: "Camí l'Anglada S/N casa Sinfreu",
      postalCode: 'AD700',
      city: 'Escaldes - Engordany',
      country: 'AD',
      phone: '(+376) 325 868',
      email: 'bricollar@andorra.ad',
      iban: 'AD14 0007 0019 0001 7950 9013',
    },
    bricoll: {
      name: 'BRICO LLAR',
      vat: 'F082694N',
      address: "Camí l'Anglada S/N casa Sinfreu",
      postalCode: 'AD700',
      city: 'Escaldes - Engordany',
      country: 'AD',
      phone: '(+376) 325 868',
      email: 'bricollar@andorra.ad',
      iban: 'AD14 0007 0019 0001 7950 9013',
    },
    brico: {
      name: 'BRICO LLAR',
      vat: 'F082694N',
      address: "Camí l'Anglada S/N casa Sinfreu",
      postalCode: 'AD700',
      city: 'Escaldes - Engordany',
      country: 'AD',
      phone: '(+376) 325 868',
      email: 'bricollar@andorra.ad',
      iban: 'AD14 0007 0019 0001 7950 9013',
    },
    crisvalira: {
      name: 'CRISTALLERIES VALIRA SL',
      address: 'Avda. Salou, s/n - Magatzems Cervós, núm. 21',
      postalCode: 'AD500',
      city: 'Andorra la Vella',
      country: 'AD',
      phone: '724 978',
      email: 'crisvalira@andorra.ad',
    },
    valira: {
      name: 'CRISTALLERIES VALIRA SL',
      address: 'Avda. Salou, s/n - Magatzems Cervós, núm. 21',
      postalCode: 'AD500',
      city: 'Andorra la Vella',
      country: 'AD',
      phone: '724 978',
      email: 'crisvalira@andorra.ad',
    },
    temporalnova: {
      name: 'SERVEIS TN SL',
      vat: 'L711163X',
      address: 'C/ JOSEP VILADOMAT N° 10 4t 1a',
      postalCode: 'AD700',
      city: 'ESCALDES-ENGORDANY',
      country: 'AD',
      phone: '822 841',
      email: 'temporalnova@andorra.ad',
      iban: 'AD10 0008 0001 0262 0670 0100',
    },
    andorratelecom: {
      name: 'ANDORRA TELECOM',
      vat: 'A710646J',
      country: 'AD',
    },
    andorgest: {
      name: 'ANDORGEST',
      vat: 'L703396Y',
      address: 'C/ de les Escoles núm. 25-27, Local 1',
      postalCode: 'AD600',
      city: 'Sant Julià de Lòria',
      country: 'AD',
      phone: '+376 741 486',
      email: 'info@andorgest.com',
      iban: 'AD19 0003 1101 1026 9511 0102',
    },
    'andorgest finques': {
      name: 'ANDORGEST',
      vat: 'L703396Y',
      address: 'C/ de les Escoles núm. 25-27, Local 1',
      postalCode: 'AD600',
      city: 'Sant Julià de Lòria',
      country: 'AD',
      phone: '+376 741 486',
      email: 'info@andorgest.com',
      iban: 'AD19 0003 1101 1026 9511 0102',
    },
    'administracio de finques': {
      name: 'ANDORGEST',
      vat: 'L703396Y',
      address: 'C/ de les Escoles núm. 25-27, Local 1',
      postalCode: 'AD600',
      city: 'Sant Julià de Lòria',
      country: 'AD',
      phone: '+376 741 486',
      email: 'info@andorgest.com',
      iban: 'AD19 0003 1101 1026 9511 0102',
    },
    honogest: {
      name: 'ANDORGEST',
      vat: 'L703396Y',
      address: 'C/ de les Escoles núm. 25-27, Local 1',
      postalCode: 'AD600',
      city: 'Sant Julià de Lòria',
      country: 'AD',
      phone: '+376 741 486',
      email: 'info@andorgest.com',
      iban: 'AD19 0003 1101 1026 9511 0102',
    },
    pinturascosta: {
      name: 'PINTURAS COSTA',
      vat: 'F322487J',
      address: 'EDIFICI ALFI, DESPATX 5.5 Carretera General, Costa Ransol 2',
      postalCode: 'AD500',
      city: 'Andorra la Vella',
      country: 'AD',
      iban: 'AD37 0001 0000 4185 0690 0100',
    },
    'pinturas costa': {
      name: 'PINTURAS COSTA',
      vat: 'F322487J',
      address: 'EDIFICI ALFI, DESPATX 5.5 Carretera General, Costa Ransol 2',
      postalCode: 'AD500',
      city: 'Andorra la Vella',
      country: 'AD',
      iban: 'AD37 0001 0000 4185 0690 0100',
    },
    'brico llar': {
      name: 'BRICO LLAR',
      vat: 'F082694N',
      address: "Camí l'Anglada S/N casa Sinfreu",
      postalCode: 'AD700',
      city: 'Escaldes - Engordany',
      country: 'AD',
      phone: '(+376) 325 868',
      email: 'bricollar@andorra.ad',
      iban: 'AD14 0007 0019 0001 7950 9013',
    },
    'cristalleries valira': {
      name: 'CRISTALLERIES VALIRA SL',
      vat: 'L703664Y',
      address: 'Avda. Salou, s/n - Magatzems Cervós, núm. 21',
      postalCode: 'AD500',
      city: 'Andorra la Vella',
      country: 'AD',
      phone: '724 978',
      email: 'crisvalira@andorra.ad',
    },
    cervos: {
      name: 'CRISTALLERIES VALIRA SL',
      vat: 'L703664Y',
      address: 'Avda. Salou, s/n - Magatzems Cervós, núm. 21',
      postalCode: 'AD500',
      city: 'Andorra la Vella',
      country: 'AD',
      phone: '724 978',
      email: 'crisvalira@andorra.ad',
    },
    '724 978': {
      name: 'CRISTALLERIES VALIRA SL',
      vat: 'L703664Y',
      address: 'Avda. Salou, s/n - Magatzems Cervós, núm. 21',
      postalCode: 'AD500',
      city: 'Andorra la Vella',
      country: 'AD',
      phone: '724 978',
      email: 'crisvalira@andorra.ad',
    },
    'net 100': {
      name: 'NET 100 X 100, S.L.U.',
      vat: 'L707778Y',
      address: 'Crta. de Nagol, Edifici Casa Santiago, Núm. 8, Local 1',
      postalCode: 'AD600',
      city: 'Sant Julià de Lòria',
      country: 'AD',
      phone: '841866',
      iban: 'AD18 0003 1101 1270 1551 0100',
    },
    'net 100 x 100': {
      name: 'NET 100 X 100, S.L.U.',
      vat: 'L707778Y',
      address: 'Crta. de Nagol, Edifici Casa Santiago, Núm. 8, Local 1',
      postalCode: 'AD600',
      city: 'Sant Julià de Lòria',
      country: 'AD',
      phone: '841866',
      iban: 'AD18 0003 1101 1270 1551 0100',
    },
    net100: {
      name: 'NET 100 X 100, S.L.U.',
      vat: 'L707778Y',
      address: 'Crta. de Nagol, Edifici Casa Santiago, Núm. 8, Local 1',
      postalCode: 'AD600',
      city: 'Sant Julià de Lòria',
      country: 'AD',
      phone: '841866',
      iban: 'AD18 0003 1101 1270 1551 0100',
    },
  };

  // 4b. Fallback por perfil de marca conocida en documento o email
  const shouldApplyBrand = !vendorName ||
    vendorName.length < 6 ||
    !/\b(?:S\.?[AL]\.?|S\.?[AL]\.?U\.?|SA|SL|SLU|SCP|SAS)\b/i.test(vendorName) ||
    vendorName.includes('.ad') ||
    vendorName.includes('@') ||
    /valira/i.test(vendorName) ||
    /brico/i.test(vendorName) ||
    /andorgest/i.test(vendorName) ||
    /honogest/i.test(vendorName) ||
    /costa/i.test(vendorName) ||
    /net\s*100/i.test(vendorName) ||
    /cervos/i.test(rawText) ||
    /724\s*978/i.test(rawText) ||
    /l-?707778/i.test(rawText) ||
    /l-?703396/i.test(rawText) ||
    /l-?703366/i.test(rawText) ||
    /f-?082694/i.test(rawText) ||
    /andorgest/i.test(rawText) ||
    /administraci[óo]\s+de\s+finques/i.test(rawText) ||
    /administraci[óo]\s+de\s+finques/i.test(vendorName) ||
    /^(?:canillo|encamp|ordino|la\s+massana|massana|andorra\s+la\s+vella|sant\s+juli[aà]|escaldes|engordany)$/i.test(vendorName);

  if (shouldApplyBrand) {
    const cleanRaw = rawText.replace(/[-\s]/g, '').toUpperCase();
    for (const [brandKey, profile] of Object.entries(BRAND_PROFILES)) {
      const pat = brandKey.replace(/\s+/g, '\\s*');
      const matchesRaw = new RegExp(pat, 'i').test(rawText);
      const matchesEmail = Boolean(vendorEmail && vendorEmail.toLowerCase().includes(brandKey.replace(/\s+/g, '')));
      const matchesName = Boolean(vendorName && new RegExp(pat, 'i').test(vendorName));
      const matchesVat = Boolean(profile.vat && cleanRaw.includes(profile.vat.replace(/[-\s]/g, '').toUpperCase()));
      const matchesPhone = Boolean(profile.phone && profile.phone.length >= 6 && rawText.replace(/\D/g, '').includes(profile.phone.replace(/\D/g, '')));

      if (matchesRaw || matchesEmail || matchesName || matchesVat || matchesPhone) {
        vendorName = profile.name;
        if (profile.vat) {
          if (vendorVat && vendorVat !== profile.vat && !recipientVat) {
            recipientVat = vendorVat;
          }
          vendorVat = profile.vat;
        }
        if ((!vendorAddress || vendorAddress.length < 5) && profile.address) vendorAddress = profile.address;
        if (!vendorPostal && profile.postalCode) vendorPostal = profile.postalCode;
        if (!vendorCity && profile.city) vendorCity = profile.city;
        if (!vendorPhone && profile.phone) vendorPhone = profile.phone;
        if (!vendorEmail && profile.email) vendorEmail = profile.email;
        if (!vendorIban && profile.iban) vendorIban = profile.iban;
        if (profile.country) vendorCountry = profile.country;
        break;
      }
    }
  }

  // 4c. Fallback por nombre comercial / email genérico
  if (!vendorName && vendorEmail) {
    const user = vendorEmail.split('@')[0];
    const dom = vendorEmail.split('@')[1]?.split('.')[0];
    if (dom && dom.length >= 4 && !/gmail|outlook|hotmail|andorra|yahoo/i.test(dom)) {
      vendorName = dom.toUpperCase();
    } else if (user && user.length >= 4 && !/info|factura|comptabilitat|admin|conta|ventas/i.test(user)) {
      vendorName = user.replace(/[^a-zA-Z0-9]/g, ' ').toUpperCase();
    }
  }

  // 5. PREVENCIÓN DE INVERSIÓN: En compras, el proveedor NUNCA puede ser la empresa activa
  if (isSameCompany(vendorName, activeCompanyName) || (effectiveActiveVat && isSameVat(vendorVat, effectiveActiveVat))) {
    const realVendorName = recipientName && !isSameCompany(recipientName, activeCompanyName) ? recipientName : '';
    const realVendorVat = recipientVat && (!effectiveActiveVat || !isSameVat(recipientVat, effectiveActiveVat)) ? recipientVat : '';
    recipientName = vendorName || activeCompanyName;
    recipientVat = vendorVat || effectiveActiveVat || recipientVat;
    vendorName = realVendorName;
    vendorVat = realVendorVat;
  }

  // Evitar que el CIF del receptor coincida erróneamente con el del proveedor
  if (recipientVat && vendorVat && recipientVat === vendorVat) {
    recipientVat = effectiveActiveVat && effectiveActiveVat !== vendorVat ? effectiveActiveVat : '';
  }

  // 6. Comprobación estricta de Mismatch con la empresa activa
  const activeKeywords = cleanComp(activeCompanyName).split(' ').filter(w => w.length >= 4);
  const textClean = cleanComp(rawText);
  const activeKeywordsInText = activeKeywords.length >= 2 && activeKeywords.every(w => textClean.includes(w));
  const activeCompInText = activeKeywordsInText || isSameCompany(activeCompanyName, rawText) ||
    (activeCompanyVat && squash(rawText).includes(squash(activeCompanyVat).replace(/^(?:ES|AD)/, '')));

  let isMismatch = false;
  const isSameCompOrVat = (recipientName && isSameCompany(recipientName, activeCompanyName)) ||
    (recipientVat && activeCompanyVat && isSameVat(recipientVat, activeCompanyVat)) ||
    (recipientVat && isSameVat(recipientVat, 'A87485892') && /ffs|equipos\s+urbanos/i.test(activeCompanyName)) ||
    activeKeywordsInText ||
    activeCompInText;

  if (isSameCompOrVat) {
    isMismatch = false;
    recipientName = activeCompanyName;
    if (activeCompanyVat) recipientVat = activeCompanyVat;
  } else if (recipientVat && activeCompanyVat && !isSameVat(recipientVat, activeCompanyVat)) {
    isMismatch = true;
  } else if (recipientName && !isSameCompany(recipientName, activeCompanyName)) {
    isMismatch = true;
  }

  return {
    vendor: {
      name: vendorName,
      vat: vendorVat,
      address: vendorAddress,
      postalCode: vendorPostal,
      city: vendorCity,
      phone: vendorPhone,
      email: vendorEmail,
      country: vendorCountry,
      iban: vendorIban,
    },
    recipient: {
      isMismatch,
      recipientName,
      recipientVat,
      companyName: activeCompanyName,
      companyVat: activeCompanyVat,
    }
  };
}

export async function processPdf(
  ctx: BcContext,
  file: string,
  data: Uint8Array,
  vendorNo?: string,
  customGeminiKey?: string,
  preExtractedText?: string
): Promise<OcrResult> {
  const warnings: string[] = [];
  let text = preExtractedText || '';
  if (!text) {
    try { text = await pdfText(data, customGeminiKey, warnings); } catch (e: any) { warnings.push(`No se ha podido leer el texto del PDF (${e.message}).`); }
  }
  const scanned = text.replace(/\s/g, '').length < 40;
  if (scanned) {
    text = '';
    warnings.push('PDF escaneado o sin capa de texto: por favor, selecciona el proveedor e introduce los importes manualmente.');
  }

  const pdfOnlyText = text;
  let headerText = '';
  const { ownVat } = await vendorIndex(ctx);
  let parties = extractInvoiceParties(text, ctx.companyName, ownVat);

  // Si no se detectó nombre de proveedor o el encabezado/logo es una imagen raster sin capa de texto (ej. Cristalleries Valira)
  if (!preExtractedText && (!parties.vendor.name || (!parties.vendor.vat && (!parties.vendor.address || parties.vendor.country === 'ES')))) {
    try {
      const headerOcr = await ocrPdfBuffer(data, 1, customGeminiKey, warnings);
      if (headerOcr && headerOcr.trim().length > 20) {
        headerText = headerOcr;
        text = headerOcr + '\n' + text;
        const retryParties = extractInvoiceParties(text, ctx.companyName, ownVat);
        if (retryParties.vendor.name || retryParties.vendor.vat) {
          parties = retryParties;
        }
      }
    } catch {}
  }

  // Alerta si la factura no pertenece a la empresa activa en Business Central
  if (parties.recipient.isMismatch) {
    warnings.unshift(
      `¡Atención! La factura está emitida a nombre de "${parties.recipient.recipientName || 'otra empresa'}"` +
      (parties.recipient.recipientVat ? ` (CIF/NIF: ${parties.recipient.recipientVat})` : '') +
      `, que no coincide con la empresa activa seleccionada en BC (${ctx.companyName}).`
    );
  }

  const ids = identifiers(text);
  const detectedCurr = documentCurrency(pdfOnlyText, headerText) || 'EUR';
  let candidates = text ? await matchVendors(ctx, text, ids, detectedCurr) : [];

  // Solo auto-asignar vendor si el candidato tiene alta certeza (NIF/CIF, dominio web, regla aprendida o nombre completo)
  const isStrong = (best?: VendorCandidate) => Boolean(best && (
    best.reasons.some(r => r.startsWith('NIF/CIF') || r.startsWith('NRT') || r.startsWith('reconocido por') || r.startsWith('dominio web') || r === 'nombre junto al NRT de la factura' || r === 'nombre en el dominio web/email de la factura') ||
    (best.score >= 3.5 && best.reasons.some(r => r.startsWith('nombre completo')))
  ));
  // Puede ser un proveedor recién creado en BC que aún no está en la lista guardada: se vuelve a leer (máx. una vez por minuto)
  if (text && !vendorNo && !isStrong(candidates[0]) && Date.now() - (lastVendorRefresh.get(ctx.companyId) ?? 0) > 60_000) {
    lastVendorRefresh.set(ctx.companyId, Date.now());
    await vendorIndex(ctx, true).catch(() => null);
    candidates = await matchVendors(ctx, text, ids, detectedCurr);
  }
  const best = candidates[0];
  const hasStrongMatch = isStrong(best);
  const vendor = vendorNo ? await vendorByNumber(ctx, vendorNo) : (hasStrongMatch ? best : null);

  if (vendorNo && !vendor) warnings.push(`El proveedor ${vendorNo} no se encontró en ${ctx.companyName}.`);
  if (!vendor && !scanned) {
    warnings.push(
      parties.vendor.name
        ? `Proveedor "${parties.vendor.name}" (${parties.vendor.vat || 'sin CIF'}) no encontrado en ${ctx.companyName}: puedes darlo de alta en BC.`
        : 'Proveedor no reconocido en Business Central: puedes darlo de alta en BC o seleccionarlo en el buscador.'
    );
  }

  const { history } = vendor ? await vendorHistory(ctx, vendor.number) : { history: [] };
  if (vendor && !history.length) warnings.push('Este proveedor no tiene facturas previas registradas: introduce la cuenta o artículo de gasto.');

  // Divisa final
  let finalCurrency = detectedCurr;
  if (!finalCurrency || finalCurrency === 'EUR') {
    if (history[0]?.currency && history[0].currency !== 'EU') finalCurrency = history[0].currency;
    else if (vendor?.currency && vendor.currency !== 'EU') finalCurrency = vendor.currency;
  }
  if (finalCurrency === 'EU') finalCurrency = 'EUR';

  const fiscalSetup = await getCompanyFiscalSetup(ctx).catch(() => null);
  const isCompanyAndorra = Boolean(fiscalSetup?.isAndorra || /andorra|strategos|hereu/i.test(ctx.companyName));
  const suggestion = propose(text, history, file, vendor, finalCurrency, isCompanyAndorra, await companyTaxCodes(ctx));
  if (suggestion) {
    if (suggestion.documentType === 'credit_note') {
      warnings.push('El documento ha sido detectado como abono / factura rectificativa.');
    }
    if (suggestion.comment.startsWith('Impuesto no deducible')) warnings.push(suggestion.comment.split('. ')[0] + '.');
    if (endsWithSubtotal(text) || endsWithSubtotal(layoutOf(text))) warnings.push('El documento acaba en «Subtotal» sin el total de la factura: parece que falta alguna página. Sube la factura completa o introduce los importes.');
    if (suggestion.total && !suggestion.vat && mentionsNoTax(text)) warnings.push('La factura no indica IGI ni IVA: revisa el tipo de impuesto de las líneas.');
    if (!/\bfactura\b|\binvoice\b/i.test(text) && /^\s*(?:quote|pressupost|presupuesto|proforma)\b|\bestimate\s*#|\bquote\s*$/im.test(text)) warnings.push('El documento parece un presupuesto, no una factura.');
    // Determinar la fecha de registro según política y periodos contables/IVA de Business Central
    try {
      const postingCheck = await determinePostingDate(suggestion.invoiceDate, ctx);
      suggestion.postingDate = postingCheck.postingDate;
      suggestion.postingDateAdjusted = postingCheck.wasAdjusted;
      suggestion.postingDateReason = postingCheck.reason;
      if (postingCheck.wasAdjusted && postingCheck.reason) {
        warnings.push(postingCheck.reason);
      }
    } catch (err: any) {
      console.error('Error al validar fecha de registro con periodos de BC:', err);
    }
  }

  const existing = vendor && suggestion?.invoiceNo ? await existingFor(ctx, vendor.number, suggestion.invoiceNo, suggestion.documentType) : [];
  if (existing.length) warnings.push(`¡Aviso! Ya existe un documento en BC con este número: ${existing.map(e => e.no).join(', ')}`);

  // Si la factura ya existe en BC (ej. FC26/3316), usar sus líneas completas solo si sus importes e impuestos cuadran con el PDF
  if (suggestion && existing.length > 0) {
    try {
      const existingDocNo = existing[0].no;
      const existingLines = await fetchBcDocumentLines(ctx, existingDocNo);
      if (existingLines.length > 0) {
        const exNet = Math.round(existingLines.reduce((s, l) => s + (Math.abs(l.quantity) || 1) * Math.abs(l.unitCost || 0), 0) * 100) / 100;
        const exVat = Math.round(existingLines.reduce((s, l) => s + Math.abs(l.vatAmount || 0), 0) * 100) / 100;
        const netMatches = suggestion.net == null || Math.abs(exNet - suggestion.net) <= 0.05;
        const vatMatches = suggestion.vat == null || Math.abs(exVat - suggestion.vat) <= 0.05;
        if (netMatches && vatMatches) {
          suggestion.lines = existingLines;
          // El impuesto de las líneas se recalcula por línea: los céntimos de diferencia con el de la factura van a la línea mayor
          const gap = suggestion.vat != null ? r2(suggestion.vat - exVat) : 0;
          if (gap !== 0 && !suggestion.isReverseCharge) {
            const top = existingLines.reduce((a, l) => (Math.abs(l.vatAmount || 0) > Math.abs(a.vatAmount || 0) ? l : a), existingLines[0]);
            if (Math.abs(top.vatAmount || 0) > 0) top.vatAmount = r2(Math.abs(top.vatAmount || 0) + gap);
          }
        } else if (suggestion.lines.length > 0 && existingLines[0]?.number) {
          suggestion.lines[0].lineType = existingLines[0].lineType || suggestion.lines[0].lineType;
          suggestion.lines[0].number = existingLines[0].number;
          if (existingLines[0].description) suggestion.lines[0].description = existingLines[0].description;
          if (existingLines[0].shortcutDimension1Code) suggestion.lines[0].shortcutDimension1Code = existingLines[0].shortcutDimension1Code;
          if (existingLines[0].shortcutDimension2Code) suggestion.lines[0].shortcutDimension2Code = existingLines[0].shortcutDimension2Code;
        }
      }
    } catch (e: any) {
      console.warn('Aviso cargando líneas de factura existente en BC:', e.message);
    }
  }

  if (!parties.vendor.iban) {
    const rawIbanId = ids.find(id => id.startsWith('iban:'))?.replace('iban:', '');
    if (rawIbanId) {
      parties.vendor.iban = rawIbanId;
    }
  }

  const detectedDeliveryNotes = extractDeliveryNoteReferences(text);
  const detectedOrders = extractOrderReferences(text);

  // Enriquecer líneas con artículos de BC si la sugerencia está vacía o sin artículo/cuenta asignado
  if (suggestion && (!suggestion.lines || suggestion.lines.length <= 1) && (!suggestion.lines[0]?.number || suggestion.lines[0]?.description === 'Gasto / compra según factura' || suggestion.lines[0]?.unitCost === 0)) {
    try {
      await enrichLinesWithBcItems(ctx, text, suggestion, detectedOrders, vendor?.number);
    } catch (e: any) {
      console.warn('Aviso enriqueciendo líneas con artículos de BC:', e.message);
    }
  }

  return {
    file,
    scanned,
    currency: finalCurrency,
    ids,
    candidates,
    vendor,
    history,
    suggestion,
    existing,
    warnings,
    recipientMismatch: parties.recipient,
    suggestedVendor: parties.vendor,
    detectedDeliveryNotes,
    detectedOrders,
    rawText: text,
  };
}

// ---------- Crear factura o abono en Business Central ----------
export type OcrCreateInput = {
  documentType?: 'invoice' | 'credit_note';
  vendor: string;
  invoiceNo: string;
  invoiceDate: string;
  postingDate: string;
  dueDate: string;
  currency?: string;
  postingDescription?: string;
  lines: OcrLine[];
  ids?: string[];
  force?: boolean;
};

/** Códigos de impuesto (grupos de registro de IVA de producto) que tiene la empresa en BC. */
async function companyTaxCodes(ctx: BcContext): Promise<string[]> {
  return cached(`ocr:tax-codes:${ctx.companyName}`, 6 * HOUR, async () => {
    const groups: { code?: string }[] = await bcFetchAll(`${ctx.apiBase}/taxGroups`, ctx.token);
    return groups.map(g => String(g.code || '')).filter(Boolean);
  }).catch(() => []);
}

/** El mismo código de impuesto tal como está escrito en BC: «IGI9.5» → «IGI9,5», «IVA21» → «IVA 21». */
async function taxCodeAsInBc(ctx: BcContext): Promise<(code: string) => string> {
  const codes = await companyTaxCodes(ctx);
  const key = (c: string) => c.toUpperCase().replace(/\s/g, '').replace(',', '.');
  return code => (codes.includes(code) ? code : codes.find(c => key(c) === key(code)) ?? code);
}

export async function createOcrInvoice(ctx: BcContext, input: OcrCreateInput, pdf?: { name: string; data: Uint8Array }) {
  const warnings: string[] = [];
  const head = await bcRequest('POST', `${ctx.apiBase}/purchaseInvoices`, ctx.token, {
    vendorNumber: input.vendor,
    vendorInvoiceNumber: input.invoiceNo,
    ...(input.currency && input.currency !== 'EUR' && input.currency !== 'EU' ? { currencyCode: input.currency } : {}),
    ...(input.invoiceDate ? { invoiceDate: input.invoiceDate } : {}),
    ...(input.postingDate ? { postingDate: input.postingDate } : {}),
  });

  const id: string = head.id, no: string = head.number;
  const headUrl = `${ctx.apiBase}/purchaseInvoices(${id})`;

  try {
    if (isValidIsoDate(input.dueDate)) {
      try {
        await bcRequest('PATCH', headUrl, ctx.token, { dueDate: input.dueDate });
      } catch (dueErr: any) {
        console.warn('Aviso al fijar dueDate en BC:', dueErr.message);
      }
    }

    // Eliminar líneas predeterminadas que añade BC al fijar el proveedor
    const auto = await bcRequest('GET', `${headUrl}/purchaseInvoiceLines?$select=id`, ctx.token);
    for (const l of auto?.value || []) await bcRequest('DELETE', `${headUrl}/purchaseInvoiceLines(${l.id})`, ctx.token);

    // Añadir líneas revisadas
    const taxCodeInBc = await taxCodeAsInBc(ctx);
    for (const l of input.lines) {
      const comment = l.lineType === 'Comment';
      const linePayload: any = comment
        ? { lineType: 'Comment', description: l.description }
        : {
          lineType: l.lineType,
          lineObjectNumber: l.number,
          quantity: l.quantity,
          unitCost: l.unitCost,
          ...(l.description ? { description: l.description } : {}),
          ...(l.description2 ? { description2: l.description2 } : {}),
          ...(l.taxCode ? { taxCode: taxCodeInBc(l.taxCode) } : {}),
          ...(l.shortcutDimension1Code ? { shortcutDimension1Code: l.shortcutDimension1Code } : {}),
          ...(l.shortcutDimension2Code ? { shortcutDimension2Code: l.shortcutDimension2Code } : {}),
        };

      let createdLine: any = null;
      try {
        createdLine = await bcRequest('POST', `${headUrl}/purchaseInvoiceLines`, ctx.token, linePayload);
      } catch (lineErr: any) {
        if (l.shortcutDimension1Code || l.shortcutDimension2Code) {
          const fallbackPayload = { ...linePayload };
          delete fallbackPayload.shortcutDimension1Code;
          delete fallbackPayload.shortcutDimension2Code;
          createdLine = await bcRequest('POST', `${headUrl}/purchaseInvoiceLines`, ctx.token, fallbackPayload);
          if (createdLine?.id) {
            await bcRequest('PATCH', `${headUrl}/purchaseInvoiceLines(${createdLine.id})`, ctx.token, {
              ...(l.shortcutDimension1Code ? { shortcutDimension1Code: l.shortcutDimension1Code } : {}),
              ...(l.shortcutDimension2Code ? { shortcutDimension2Code: l.shortcutDimension2Code } : {}),
            }).catch(() => {});
          }
        } else {
          throw lineErr;
        }
      }

      if (!comment && l.deferralCode?.trim()) {
        const defRes = await applyLineDeferralCode(ctx, {
          kind: 'purchase',
          docType: 'Invoice',
          docNo: no,
          lineId: createdLine?.id,
          lineNo: createdLine?.sequence,
          deferralCode: l.deferralCode.trim(),
        });
        if (!defRes.ok && defRes.warning && !warnings.includes(defRes.warning)) {
          warnings.push(defRes.warning);
        }
      }
    }

    // Asignar dimensiones a cabecera si están presentes
    const headDim1 = input.lines.find(l => l.shortcutDimension1Code)?.shortcutDimension1Code;
    const headDim2 = input.lines.find(l => l.shortcutDimension2Code)?.shortcutDimension2Code;
    if (headDim1 || headDim2) {
      await bcRequest('PATCH', headUrl, ctx.token, {
        ...(headDim1 ? { shortcutDimension1Code: headDim1 } : {}),
        ...(headDim2 ? { shortcutDimension2Code: headDim2 } : {}),
      }).catch(() => {});
    }
  } catch (e) {
    await bcRequest('DELETE', headUrl, ctx.token).catch(() => {});
    throw e;
  }

  // Posting Description vía OData
  if (input.postingDescription?.trim()) {
    try {
      await bcRequest('PATCH', `${ctx.odataCompanyBase}/purchaseDocuments(${id})`, ctx.token, {
        postingDescription: input.postingDescription.trim().substring(0, 100)
      });
    } catch (e: any) {
      warnings.push(`Aviso: No se pudo asignar la descripción de registro (${e.message})`);
    }
  }

  // Adjuntar PDF original a la factura
  if (pdf) {
    try {
      await attachFile(ctx, id, pdf, 'Purchase Invoice');
    } catch (e: any) {
      warnings.push(`Aviso: No se pudo adjuntar el PDF (${e.message})`);
    }
  }

  const after = await bcRequest('GET', headUrl, ctx.token).catch(() => null);
  return {
    id,
    no,
    documentType: 'invoice' as const,
    net: after?.totalAmountExcludingTax ?? null,
    total: after?.totalAmountIncludingTax ?? null,
    currency: after?.currencyCode || 'EUR',
    warnings
  };
}

function toODataLineType(lineType: string): string {
  switch (lineType) {
    case 'Account':
      return 'G/L Account';
    case 'Item':
      return 'Item';
    case 'Resource':
      return 'Resource';
    case 'Fixed Asset':
      return 'Fixed Asset';
    case 'Charge':
      return 'Charge (Item)';
    case 'Comment':
      return ' ';
    default:
      return 'G/L Account';
  }
}

export async function createOcrCreditMemo(ctx: BcContext, input: OcrCreateInput, pdf?: { name: string; data: Uint8Array }) {
  const warnings: string[] = [];

  // Crear cabecera del abono de compra en Business Central (OData purchaseDocuments)
  const headPayload: any = {
    documentType: 'Credit Memo',
    buyFromVendorNumber: input.vendor,
    vendorCrMemoNumber: input.invoiceNo,
    ...(input.currency && input.currency !== 'EUR' && input.currency !== 'EU' ? { currencyCode: input.currency } : {}),
    ...(input.invoiceDate ? { orderDate: input.invoiceDate, documentDate: input.invoiceDate } : {}),
    ...(input.postingDate ? { postingDate: input.postingDate } : {}),
    ...(isValidIsoDate(input.dueDate) ? { dueDate: input.dueDate } : {}),
    ...(input.postingDescription?.trim() ? { postingDescription: input.postingDescription.trim().substring(0, 100) } : {}),
  };

  const head = await bcRequest('POST', `${ctx.odataCompanyBase}/purchaseDocuments`, ctx.token, headPayload);
  const id: string = head.id;
  const no: string = head.number;

  try {
    // Añadir líneas revisadas a purchaseDocumentLines
    const taxCodeInBc = await taxCodeAsInBc(ctx);
    // Un abono va en positivo; si alguna línea resta (envases), conserva el signo contrario al del total
    const amountsOf = input.lines.filter(l => l.lineType !== 'Comment').map(l => l.quantity * l.unitCost);
    const mixedSigns = amountsOf.some(a => a < 0) && amountsOf.some(a => a > 0);
    const creditSign = amountsOf.reduce((a, b) => a + b, 0) < 0 ? -1 : 1;
    for (const l of input.lines) {
      const isComment = l.lineType === 'Comment';
      const linePayload: any = {
        documentType: 'Credit Memo',
        documentNumber: no,
        type: toODataLineType(l.lineType),
        ...(isComment
          ? { description: l.description }
          : {
              number: l.number,
              description: l.description,
              ...(l.description2 ? { description2: l.description2 } : {}),
              quantity: Math.abs(l.quantity),
              directUnitCost: mixedSigns ? l.unitCost * Math.sign(l.quantity) * creditSign : Math.abs(l.unitCost),
              ...(l.taxCode ? { vatProdPostingGroup: taxCodeInBc(l.taxCode) } : {}),
              ...(l.shortcutDimension1Code ? { shortcutDimension1Code: l.shortcutDimension1Code } : {}),
              ...(l.shortcutDimension2Code ? { shortcutDimension2Code: l.shortcutDimension2Code } : {}),
            }),
      };
      const createdLine = await bcRequest('POST', `${ctx.odataCompanyBase}/purchaseDocumentLines`, ctx.token, linePayload);
      if (!isComment && l.deferralCode?.trim()) {
        const defRes = await applyLineDeferralCode(ctx, {
          kind: 'purchase',
          docType: 'Credit Memo',
          docNo: no,
          lineId: createdLine?.id,
          lineNo: createdLine?.sequence ?? createdLine?.lineNo,
          deferralCode: l.deferralCode.trim(),
        });
        if (!defRes.ok && defRes.warning && !warnings.includes(defRes.warning)) {
          warnings.push(defRes.warning);
        }
      }
    }
  } catch (e) {
    // Si falla la inserción de líneas, eliminamos el abono borrador para no dejarlo incompleto
    await bcRequest('DELETE', `${ctx.odataCompanyBase}/purchaseDocuments(${id})`, ctx.token).catch(() => {});
    throw e;
  }

  // Adjuntar PDF original al abono
  if (pdf) {
    try {
      await attachFile(ctx, id, pdf, 'Purchase Credit Memo');
    } catch (e: any) {
      warnings.push(`Aviso: No se pudo adjuntar el PDF (${e.message})`);
    }
  }

  // Consultar totales finales calculados por Business Central
  const after = await bcRequest('GET', `${ctx.odataCompanyBase}/purchaseDocuments(${id})`, ctx.token).catch(() => null);

  return {
    id,
    no,
    documentType: 'credit_note' as const,
    net: after?.amount != null ? Math.abs(after.amount) : null,
    total: after?.amountIncludingVat != null ? Math.abs(after.amountIncludingVat) : null,
    currency: after?.currencyCode || 'EUR',
    warnings,
  };
}

// ============================================================================
// DIVISIÓN AUTOMÁTICA DE PDFs MULTI-FACTURA / PAQUETES UNIFICADOS
// ============================================================================
export type SplitDocument = {
  docIndex: number;
  fileName: string;
  pages: number[];
  pageNumbers: number[];
  invoiceNo?: string;
  isCreditNote: boolean;
  pdfBytes: Uint8Array;
  pdfBase64: string;
  extractedText?: string;
};

export function parsePageIndicator(text: string): { current: number; total: number } | null {
  const clean = text.replace(/\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/g, ' ');
  const m = clean.match(/(?:p[áa]gina|page|seite|pag\.)\s+(\d{1,3})\s+(?:de|of|von|\/)\s+(\d{1,3})/i)
    || clean.match(/(?<![\d.,\/\-%])(\d{1,2})\s*(?:\/|\s+de\s+)\s*(\d{1,2})(?![\d.,\/\-%])/i);

  if (m) {
    const cur = parseInt(m[1], 10);
    const tot = parseInt(m[2], 10);
    if (cur >= 1 && tot >= 1 && cur <= tot && tot <= 50) {
      return { current: cur, total: tot };
    }
  }

  // Formato apilado en pie de página (ej. Microsoft / PDF.js: "...Total EUR 89.494\n3/", "...US4\n4/")
  const stacked = clean.trim().match(/(\d)\s*[\r\n]+\s*(\d)\s*\/\s*$/);
  if (stacked) {
    const tot = parseInt(stacked[1], 10);
    const cur = parseInt(stacked[2], 10);
    if (cur >= 1 && tot >= 1 && cur <= tot && tot <= 50) {
      return { current: cur, total: tot };
    }
  }

  return null;
}

export function segmentPages(pages: string[]): { docIndex: number; pages: number[]; invoiceNo?: string; isCreditNote: boolean }[] {
  const n = pages.length;
  if (n <= 1) return [{ docIndex: 0, pages: [0], isCreditNote: false }];

  const metas = pages.map((rawText, idx) => {
    const flatText = rawText.replace(/\s+/g, ' ');
    const isBlank = rawText.trim().length === 0;
    const h = guessHeader(flatText);
    const ind = parsePageIndicator(rawText);
    const standalonePagMatch = !ind ? rawText.match(/\bP[áaà]g(?:ina)?\.?\s*(?:n[º°o]\.?\s*:?\s*)?(\d{1,3})\b/i) : null;
    const standalonePage = standalonePagMatch ? parseInt(standalonePagMatch[1], 10) : null;
    const isCreditNote = /\b(nota\s+de\s+cr[eé]dito|abono|factura\s+rectificativa|credit\s+note|credit\s+memo|gutschrift|avoir)\b/i.test(flatText.slice(0, 1000));
    const cifs = [...rawText.matchAll(/\b([ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]|[0-9]{8}[A-Z]|ES[0-9A-Z]{8,9}|[A-Z]\d{6}[A-Z]|AD[A-Z0-9]{8})\b/gi)].map(m => m[1].toUpperCase());
    const pageTots = isBlank ? null : totals(flatText);
    const suplidoAmounts: number[] = [];
    if (pageTots?.taxBreakdown) {
      for (const tb of pageTots.taxBreakdown) {
        if (tb.rate === 0 && tb.base > 0) suplidoAmounts.push(tb.base);
      }
    }
    for (const sm of flatText.matchAll(/suplido[^\d\r\n]{0,40}?([\d.,']+)/gi)) {
      const sv = parseAmount(sm[1]);
      if (sv != null && sv > 0 && !suplidoAmounts.includes(sv)) suplidoAmounts.push(sv);
    }
    return {
      pageIndex: idx,
      text: flatText,
      isBlank,
      // Un nº de albarán («Ntro. albarán AC030223») no identifica la factura: cada página trae los suyos
      invoiceNo: suspiciousInvoiceNo(h.invoiceNo, flatText) ? '' : h.invoiceNo,
      invoiceDate: h.invoiceDate,
      isCreditNote,
      pageIndicator: ind,
      standalonePage,
      cifs: [...new Set(cifs)],
      total: pageTots?.total ?? null,
      suplidoAmounts,
    };
  });

  const docs: { docIndex: number; pages: number[]; invoiceNo?: string; isCreditNote: boolean }[] = [];
  let currentGroup: number[] = [0];
  let currentInvNo = metas[0].invoiceNo;
  let currentIsCredit = metas[0].isCreditNote;

  for (let i = 1; i < n; i++) {
    const prev = metas[i - 1];
    const curr = metas[i];

    let isNewDoc = false;
    let isExplicitContinuation = false;

    // Páginas escaneadas sin capa de texto (ej. Alkimia Capital): documentos independientes
    if (prev.isBlank || curr.isBlank) {
      isNewDoc = true;
    }

    // 1. Numeración explícita de páginas (ej. 1/4 -> 2/4 -> 3/4 -> 4/4 nunca se divide)
    if (!isNewDoc && prev.pageIndicator && curr.pageIndicator) {
      if (curr.pageIndicator.current === 1) {
        isNewDoc = true;
      } else if (curr.pageIndicator.current === prev.pageIndicator.current + 1 && curr.pageIndicator.total === prev.pageIndicator.total) {
        isNewDoc = false;
        isExplicitContinuation = true;
      }
    } else if (!isNewDoc && prev.pageIndicator && prev.pageIndicator.current === prev.pageIndicator.total) {
      isNewDoc = true;
    }

    // 1b. Numeración "Pág. 1" -> "Pág. 2" sin total de páginas (ej. Registro Mercantil)
    if (!isNewDoc && !isExplicitContinuation && prev.standalonePage != null && curr.standalonePage != null) {
      if (curr.standalonePage === prev.standalonePage + 1) {
        isNewDoc = false;
        isExplicitContinuation = true;
      }
    }

    // 1c. Justificantes / anexos de suplidos incluidos en el mismo PDF de la factura principal
    if (!isNewDoc && !isExplicitContinuation) {
      const hasNextContinuation = i + 1 < n && metas[i + 1].standalonePage != null && metas[i + 1].standalonePage === (curr.standalonePage ?? 1) + 1;
      const nextContinuationTotal = hasNextContinuation ? metas[i + 1].total : null;
      const candidateTotals = [curr.total, nextContinuationTotal].filter((v): v is number => v != null && v > 0);
      const combinedAnnexText = hasNextContinuation ? `${curr.text} ${metas[i + 1].text}` : curr.text;
      const combinedAnnexAmounts = amounts(combinedAnnexText);

      const isSuplidoAnnex = currentGroup.some(gIdx => {
        const gMeta = metas[gIdx];
        if (gMeta.suplidoAmounts.length === 0) return false;
        if (curr.invoiceNo && gMeta.text.includes(curr.invoiceNo)) return true;
        if (candidateTotals.some(ct => gMeta.suplidoAmounts.some(sa => Math.abs(sa - ct) <= 0.05))) return true;
        if (gMeta.suplidoAmounts.some(sa => combinedAnnexAmounts.some(a => Math.abs(a - sa) <= 0.02))) return true;
        return false;
      });

      if (isSuplidoAnnex) {
        isNewDoc = false;
        isExplicitContinuation = true;
      }
    }

    // 2. Si no es continuación explícita de página anterior, evaluar número de factura y tipo
    if (!isNewDoc && !isExplicitContinuation) {
      const refInvNo = prev.invoiceNo || currentInvNo;
      if (curr.invoiceNo && refInvNo) {
        if (curr.invoiceNo !== refInvNo) {
          isNewDoc = true;
        } else {
          isNewDoc = false;
        }
      } else if (curr.invoiceNo && !refInvNo) {
        isNewDoc = true;
      }

      // 3. Cambio de tipo de documento (Factura vs Abono / Nota de crédito)
      if (!isNewDoc && curr.isCreditNote !== prev.isCreditNote) {
        isNewDoc = true;
      }

      // 4. Cambio evidente de CIF / NIF del emisor o cabecera independiente
      if (!isNewDoc && curr.cifs.length && prev.cifs.length) {
        const commonCifs = curr.cifs.filter(c => prev.cifs.includes(c));
        if (commonCifs.length === 0 && (curr.invoiceNo || curr.isCreditNote || /factura|invoice|rechnung/i.test(curr.text.slice(0, 300)))) {
          isNewDoc = true;
        }
      }

      // 5. Encabezado de factura explícito en página con fecha diferente (solo si el documento actual no tiene ya nº de factura al que pertenezca esta página de desglose)
      if (!isNewDoc && !refInvNo && curr.invoiceDate && prev.invoiceDate && curr.invoiceDate !== prev.invoiceDate) {
        if (/(?:Factura\s+N[úu]mero|Factura\s+N[úu]m\.?|IDENTIFICADOR|Data\s+emissi[oó]\s+Factura)/i.test(curr.text.slice(0, 400))) {
          isNewDoc = true;
        }
      }
    }

    if (isNewDoc) {
      docs.push({
        docIndex: docs.length,
        pages: [...currentGroup],
        invoiceNo: currentInvNo,
        isCreditNote: currentIsCredit,
      });
      currentGroup = [i];
      currentInvNo = curr.invoiceNo;
      currentIsCredit = curr.isCreditNote;
    } else {
      currentGroup.push(i);
      if (!currentInvNo && curr.invoiceNo) currentInvNo = curr.invoiceNo;
    }
  }

  if (currentGroup.length) {
    docs.push({
      docIndex: docs.length,
      pages: [...currentGroup],
      invoiceNo: currentInvNo,
      isCreditNote: currentIsCredit,
    });
  }

  return docs;
}

export async function splitMultiDocumentPdf(
  originalName: string,
  data: Uint8Array,
  customGeminiKey?: string,
  warningsCollector?: string[]
): Promise<SplitDocument[]> {
  try {
    const proxy = await getDocumentProxy(data.slice());
    let { totalPages, text } = await extractText(proxy, { mergePages: false });
    if (totalPages <= 1) {
      return [];
    }

    // Si las páginas están escaneadas y no tienen texto nativo:
    if (text.join('').replace(/\s/g, '').length < 40) {
      // 1. Probar Gemini si hay clave configurada (procesa todas las páginas en 1,5s)
      const geminiPrefix = await getSharedSettingPrefix().catch(() => '');
    const geminiKey =
      customGeminiKey ||
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      (geminiPrefix ? await readSetting<string>(`${geminiPrefix}ocr:gemini_api_key`, '') : '') ||
      (await readSetting<string>('ocr:gemini_api_key', ''));
      if (geminiKey && geminiKey.trim().length > 10) {
        try {
          const gText = await callGeminiVisionOcr(data, geminiKey.trim());
          if (gText) {
            let pageChunks: string[] = [];
            if (/\[PAGE\s*\d+\]/i.test(gText)) {
              pageChunks = gText.split(/\[PAGE\s*\d+\]/i).map(s => s.trim()).filter(Boolean);
            } else if (/(?:^|\n)(?:---+|\*\*\*+)?\s*(?:Page|Página|Pàgina)\s*\d+/i.test(gText)) {
              pageChunks = gText.split(/(?:^|\n)(?:---+|\*\*\*+)?\s*(?:Page|Página|Pàgina)\s*\d+[^\n]*/i).map(s => s.trim()).filter(Boolean);
            }
            if (pageChunks.length >= 2) {
              text = pageChunks;
            } else if (gText.trim().length > 40) {
              text = [gText];
            }
          }
        } catch (gemErr: any) {
          console.warn('Aviso en split con Gemini:', gemErr?.message);
          if (warningsCollector) warningsCollector.push(`Aviso IA Gemini en división: ${gemErr?.message}`);
        }
      } else {
        // Solo intentar OCR local si NO hay clave de Gemini
        try {
          const splitOcrWork = async () => {
            const { renderPageAsImage } = await import('unpdf');
            const worker = await getTesseractWorker();
            const ocrPages: string[] = [];
            const maxP = Math.min(totalPages, 4);
            for (let p = 1; p <= maxP; p++) {
              try {
                const img = await renderPageAsImage(data.slice(), p, {
                  canvasImport: () => getCanvasModule(),
                  scale: 1.2,
                });
                const res = await worker.recognize(Buffer.from(img));
                ocrPages.push(res?.data?.text || '');
              } catch {
                ocrPages.push('');
              }
            }
            for (let p = maxP + 1; p <= totalPages; p++) {
              ocrPages.push('');
            }
            return ocrPages;
          };

          const timeoutPromise = new Promise<string[]>((_, reject) =>
            setTimeout(() => reject(new Error('Split OCR timeout')), 4500)
          );

          text = await Promise.race([splitOcrWork(), timeoutPromise]);
        } catch (err: any) {
          console.warn('Aviso ejecutando OCR en páginas para división de PDF:', err?.message);
        }
      }
    }

    const segments = segmentPages(text);
    if (segments.length <= 1) {
      return [];
    }

    const { PDFDocument } = await import('pdf-lib');
    const srcDoc = await PDFDocument.load(data.slice());
    const results: SplitDocument[] = [];
    const baseName = originalName.replace(/\.pdf$/i, '');

    for (const seg of segments) {
      const subDoc = await PDFDocument.create();
      const copiedPages = await subDoc.copyPages(srcDoc, seg.pages);
      for (const cp of copiedPages) subDoc.addPage(cp);
      const subBytes = await subDoc.save();

      const pageStr = seg.pages.length === 1 ? `p${seg.pages[0] + 1}` : `p${seg.pages[0] + 1}-${seg.pages[seg.pages.length - 1] + 1}`;
      const docTag = seg.isCreditNote ? 'abono' : 'factura';
      const cleanInv = seg.invoiceNo ? `_${seg.invoiceNo.replace(/[^a-zA-Z0-9\-_]/g, '')}` : '';
      const subFileName = `${baseName}_${docTag}_${pageStr}${cleanInv}.pdf`;
      const firstPageText = String(text[seg.pages[0]] || '').trim();
      const hasFirstPageSuplidosTable = seg.pages.length > 1 && /BASE\s+IMPONIBLE\s+%\s*IVA\s+IVA\s+SUPLIDOS(?:\s+PROV\.?\s*FONDOS)?\s+IMPORTE\s+L[IÍ]QUIDO/i.test(firstPageText);
      const segText = hasFirstPageSuplidosTable
        ? firstPageText
        : seg.pages.map(p => text[p] || '').filter(Boolean).join('\n\n');

      results.push({
        docIndex: seg.docIndex,
        fileName: subFileName,
        pages: seg.pages,
        pageNumbers: seg.pages.map(p => p + 1),
        invoiceNo: seg.invoiceNo,
        isCreditNote: seg.isCreditNote,
        pdfBytes: subBytes,
        pdfBase64: Buffer.from(subBytes).toString('base64'),
        extractedText: segText,
      });
    }

    return results;
  } catch (err) {
    console.error('Error al dividir PDF unificado:', err);
    return [];
  }
}
async function fetchBcDocumentLines(ctx: BcContext, docNo: string): Promise<OcrLine[]> {
  const [accMap, itmMap] = await Promise.all([
    accountNamesMap(ctx).catch(() => new Map<string, string>()),
    itemNamesMap(ctx).catch(() => new Map<string, string>()),
  ]);

  // 1. Probar en Líneas de Factura Registradas (Purch. Inv. Line - OData)
  const lineServices = [
    'Hist%C3%B3rico_facturas_compra_ExcelPurchInvLines',
    'Hist%C3%B3rico_facturas_compra_l%C3%ADneas_Excel',
    'Hist%C3%B3rico_facturas_compra_lineas_Excel',
    'L%C3%ADneas_factura_compra_reg_Excel',
    'Purch_Inv_Lines_Excel',
  ];

  for (const s of lineServices) {
    try {
      const res = await bcFetchAll(
        odataUrl(`${ctx.odataCompanyBase}/${s}`, {
          $filter: `Document_No eq '${q(docNo)}'`,
        }),
        ctx.token,
        8000
      );
      if (Array.isArray(res) && res.length > 0) {
        const parsed = parseBcLines(res, itmMap, accMap);
        if (parsed.length > 0) return parsed;
      }
    } catch {}
  }

  // 2. Probar en Facturas de Compra no registradas (API v2.0 purchaseInvoices)
  try {
    const invRes = await bcFetchAll(
      odataUrl(`${ctx.apiBase}/purchaseInvoices`, {
        $filter: `number eq '${q(docNo)}'`,
        $expand: 'purchaseInvoiceLines',
      }),
      ctx.token,
      8000
    );
    // Cuenta o artículo según el tipo de la línea: `lineObjectNumber` viene relleno en los dos casos
    const lines: OcrLine[] = ((Array.isArray(invRes) && invRes[0]?.purchaseInvoiceLines) || [])
      .map((l: any) => ({ ...toLine(l), taxCode: l.taxCode || 'IVA21', vatAmount: Number(l.totalTaxAmount || 0) }))
      .filter((l: OcrLine) => l.lineType !== 'Comment' && l.number);
    if (lines.length) return lines;
  } catch {}

  // 3. Probar en General Ledger Entries si la factura registrada no tiene líneas OData
  try {
    const gleRes = await bcFetchAll(
      `${ctx.root}/api/v2.0/companies(${ctx.companyId})/generalLedgerEntries?$filter=documentNumber eq '${q(docNo)}'`,
      ctx.token,
      8000
    );
    if (Array.isArray(gleRes) && gleRes.length > 0) {
      const expenseEntries = gleRes.filter((e: any) =>
        e.debitAmount > 0 && (e.accountNumber.startsWith('6') || (!e.accountNumber.startsWith('4') && !e.accountNumber.startsWith('3')))
      );
      if (expenseEntries.length > 0) {
        return expenseEntries.map((e: any) => {
          const cost = Math.round(e.debitAmount * 100) / 100;
          const accName = accMap.get(e.accountNumber);
          return {
            lineType: 'Account',
            number: e.accountNumber,
            description: accName || e.description || 'Gasto según factura registrada',
            description2: '',
            quantity: 1,
            unitCost: cost,
            taxCode: 'IVA21',
            vatAmount: 0,
          };
        });
      }
    }
  } catch {}

  return [];
}

async function enrichLinesWithBcItems(
  ctx: BcContext,
  text: string,
  suggestion: OcrSuggestion,
  detectedOrders: string[],
  vendorNo?: string
): Promise<void> {
  // 1. Si hay pedidos de compra detectados (ej. PC-262726), intentar obtener sus líneas de BC
  if (detectedOrders && detectedOrders.length > 0) {
    for (const ord of detectedOrders) {
      try {
        const ordClean = ord.trim();
        const ordVariants = [ordClean, ordClean.replace(/^PC[- ]?/i, ''), ordClean.replace(/[- ]/g, '')];
        for (const ov of ordVariants) {
          try {
            const poLines = await bcFetchAll(
              `${ctx.odataCompanyBase}/Purchase_Order_Line?$filter=Document_No eq '${encodeURIComponent(ov)}'`,
              ctx.token,
              8000
            );
            if (Array.isArray(poLines) && poLines.length > 0) {
              const itemLines = poLines.filter(l => (l.Type === 'Item' || l.Type === 'Articulo' || l.Type === 'Artículo') && l.No);
              if (itemLines.length > 0) {
                suggestion.lines = itemLines.map(l => ({
                  lineType: 'Item',
                  number: l.No,
                  description: l.Description || 'Artículo según pedido ' + ov,
                  description2: l.Description_2 || '',
                  quantity: Number(l.Quantity || 1),
                  unitCost: Number(l.Direct_Unit_Cost || (suggestion.net != null && itemLines.length === 1 ? suggestion.net : 0)),
                  taxCode: suggestion.lines[0]?.taxCode || 'IVA21',
                  vatAmount: suggestion.isReverseCharge ? 0 : (suggestion.vat ?? undefined),
                  shortcutDimension1Code: l.Shortcut_Dimension_1_Code || suggestion.lines[0]?.shortcutDimension1Code,
                  shortcutDimension2Code: l.Shortcut_Dimension_2_Code || suggestion.lines[0]?.shortcutDimension2Code,
                }));
                return;
              }
            }
          } catch {}
        }
      } catch {}
    }
  }

  // 2. Extraer líneas de detalle del texto del PDF
  const extractedLines: Array<{ code: string; description: string; quantity: number; unitCost: number; total: number }> = [];

  // Patrón 1: Formato con código alfanumérico largo o referencia de material (ej. "1 EA767301 1 pcs 1.367,87 1.367,87")
  const p1 = /(?:^|\n)\s*(\d{1,3})\s+([A-Z0-9\-_]{4,20})\s+(\d+(?:[.,]\d+)?)\s*(pcs|ud|un|stk|pz|u|h)?\s+([\d.,']+)\s+([\d.,']+)(?:\n\s*([^\n]{3,80}))?/gi;
  for (const m of text.matchAll(p1)) {
    extractedLines.push({
      code: m[2].trim(),
      description: m[7] ? m[7].trim() : '',
      quantity: parseAmount(m[3]) || 1,
      unitCost: parseAmount(m[5]) || 0,
      total: parseAmount(m[6]) || 0,
    });
  }

  // Patrón 2: Formato estándar español: Código corto + Descripción + Cantidad + Precio + Total (ej. "01 M.O.Oficial de 1ª 4,00 44,00 176,00" o "SPONSOR PATROCINIO DAKAR CLASSIC RALLY 2027 1,0 30.000,00 EUR 30.000,00 EUR")
  if (extractedLines.length === 0) {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const lineEndRe = /^\s*([A-Za-z0-9\-_]{1,10})\s+([^\n]+?)\s+(\d+(?:[.,]\d+)?)\s+([\d.,']+)(?:\s*(?:EUR|€))?\s+([\d.,']+)(?:\s*(?:EUR|€))?\s*$/i;
    for (const l of lines) {
      const m = l.match(lineEndRe);
      if (m) {
        const code = m[1].trim();
        const desc = m[2].trim();
        const qty = parseAmount(m[3]);
        const price = parseAmount(m[4]);
        const tot = parseAmount(m[5]);
        if (qty != null && price != null && tot != null) {
          if (Math.abs(Math.round(qty * price * 100) - Math.round(tot * 100)) <= 5 || Math.abs(price - tot) <= 0.05) {
            extractedLines.push({
              code,
              description: desc,
              quantity: qty,
              unitCost: price,
              total: tot,
            });
          }
        }
      }
    }
  }

  if (extractedLines.length === 0) {
    const p2 = /(?:^|\n)\s*([A-Za-z0-9\-_]{1,10})\s+([A-Za-zÁÉÍÓÚÀÈÒÑçÇ·\d\s\.\,\-\/\+\*\@\(\)\'\`\ª\º]{3,60}?)\s+(\d+(?:[.,]\d+)?)\s+([\d.,']+)\s+([\d.,']+)(?=\s|$|\n)/gi;
    for (const m of text.matchAll(p2)) {
      const code = m[1].trim();
      const desc = m[2].trim();
      const qty = parseAmount(m[3]);
      const price = parseAmount(m[4]);
      const tot = parseAmount(m[5]);
      if (qty != null && price != null && tot != null) {
        if (Math.abs(Math.round(qty * price * 100) - Math.round(tot * 100)) <= 5 || Math.abs(price - tot) <= 0.05) {
          extractedLines.push({
            code,
            description: desc,
            quantity: qty,
            unitCost: price,
            total: tot,
          });
        }
      }
    }
  }

  if (extractedLines.length > 0) {
    const candidateLines: OcrLine[] = [];
    for (const el of extractedLines) {
      // El código del proveedor solo vale si existe en BC; si no, la cuenta de sus facturas anteriores o vacío para elegirla
      let matchedNumber = '';
      let matchedDesc = el.description;
      let lineType = suggestion.lines[0]?.lineType || 'Item';

      // Comprobar si el código o nombre existe en BC (/items)
      try {
        const itemRes = await bcFetchAll(
          odataUrl(`${ctx.apiBase}/items`, {
            $filter: `number eq '${encodeURIComponent(el.code)}' or vendorItemNumber eq '${encodeURIComponent(el.code)}'`,
            $select: 'number,displayName,taxGroupCode',
            $top: '1',
          }),
          ctx.token,
          5000
        ).catch(() => []);

        if (Array.isArray(itemRes) && itemRes.length > 0) {
          matchedNumber = itemRes[0].number || el.code;
          matchedDesc = itemRes[0].displayName || el.description;
          lineType = 'Item';
        } else if (vendorNo) {
          try {
            const refRes = await bcFetchAll(
              `${ctx.odataCompanyBase}/Item_References?$filter=Reference_No eq '${encodeURIComponent(el.code)}' and Reference_Type_No eq '${encodeURIComponent(vendorNo)}'`,
              ctx.token,
              5000
            ).catch(() => []);
            if (Array.isArray(refRes) && refRes.length > 0 && refRes[0].Item_No) {
              matchedNumber = refRes[0].Item_No;
              matchedDesc = refRes[0].Description || el.description;
              lineType = 'Item';
            }
          } catch {}
        }
      } catch {}

      // Si no se encontró artículo exacto por código pero el histórico tiene un artículo o cuenta, usar el código del histórico
      if (!matchedNumber && suggestion.lines[0]?.number) {
        matchedNumber = suggestion.lines[0].number;
        lineType = suggestion.lines[0].lineType;
      }

      candidateLines.push({
        lineType,
        number: matchedNumber,
        description: matchedDesc || el.description || `Artículo ${el.code}`,
        description2: '',
        quantity: el.quantity,
        unitCost: suggestion.net != null && extractedLines.length === 1 ? (suggestion.net / (el.quantity || 1)) : el.unitCost,
        taxCode: suggestion.lines[0]?.taxCode || 'IVA21',
        vatAmount: suggestion.isReverseCharge ? 0 : (suggestion.vat ?? undefined),
        shortcutDimension1Code: suggestion.lines[0]?.shortcutDimension1Code,
        shortcutDimension2Code: suggestion.lines[0]?.shortcutDimension2Code,
      });
    }

    if (candidateLines.length > 0) {
      suggestion.lines = candidateLines;
    }
  }
}
