/**
 * Módulo de Caza y Conciliación de Albaranes de Compra con Facturas (OCR)
 * Totalmente desacoplado para uso independiente.
 */

export interface PendingReceiptLine {
  id: string;
  receiptNo: string;
  lineNo: number;
  vendorNo: string;
  orderNo?: string;
  vendorShipmentNo?: string;
  itemType: string;
  itemNo: string;
  description: string;
  quantityReceived: number;
  quantityInvoiced: number;
  qtyPendingInvoice: number;
  unitOfMeasure?: string;
  directUnitCost: number;
  linePendingAmount: number;
  postingDate: string;
}

export interface ReceiptMatchResult {
  isMatch: boolean;
  status: 'EXACT_MATCH' | 'AMOUNT_MISMATCH' | 'NOT_FOUND' | 'PARTIAL_MATCH';
  detectedReceiptNumbers: string[];
  matchedReceiptLines: PendingReceiptLine[];
  invoiceExpectedNet: number;
  receiptsTotalNet: number;
  difference: number;
  tolerance: number;
  message: string;
}

/**
 * 1. Extrae posibles números o referencias de albarán del texto OCR de la factura
 */
export function extractDeliveryNoteReferences(text: string): string[] {
  if (!text) return [];

  const found = new Set<string>();

  // Patrones frecuentes de albarán en facturas españolas e internacionales
  const patterns = [
    /(?:albar[áa]n(?:es)?|alb\.?|n[ºo]\.?\s*alb\.?|ref\.?\s*alb\.?|nota\s+de\s+entrega|delivery\s*note|d\.?n\.?)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,20})/gi,
    /(?:su\s+albar[áa]n|vuestro\s+albar[áa]n|n\/\s*albar[áa]n)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,20})/gi,
    /(?:seg[úu]n\s+albar[áa]n|s\/\s*alb\.?)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,20})/gi,
  ];

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate && candidate.length >= 3 && !/^(de|del|fecha|para|cliente|total|iva)$/i.test(candidate)) {
        found.add(candidate.toUpperCase());
      }
    }
  }

  // Búsqueda de listas de albaranes separados por comas o barras (ej. "Albaranes: 261018, 261019, 261020")
  const multiPattern = /(?:albaranes|albs\.?)\s*[:#.-]?\s*([0-9A-Z\s,/-]{4,60})/gi;
  let multiMatch;
  while ((multiMatch = multiPattern.exec(text)) !== null) {
    const rawList = multiMatch[1] || '';
    const parts = rawList.split(/[,;\s]+/).map(p => p.trim().toUpperCase());
    for (const p of parts) {
      if (/^[A-Z0-9-]{3,15}$/.test(p) && !/^(Y|E|CON|DEL|DE|PAG)$/i.test(p)) {
        found.add(p);
      }
    }
  }

  return Array.from(found);
}

/**
 * 2. Valida la coincidencia entre los albaranes encontrados en BC y los importes de la factura
 */
export function validateReceiptsWithInvoice(
  invoiceExpectedNet: number,
  detectedNumbers: string[],
  pendingLines: PendingReceiptLine[],
  tolerance = 0.05
): ReceiptMatchResult {
  const norm = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const stripZeros = (s: string) => norm(s).replace(/^0+/, '');

  const detectedNorms = new Set(detectedNumbers.map(norm));
  const detectedNoZeros = new Set(detectedNumbers.map(stripZeros).filter(Boolean));

  // Filtrar líneas de albarán que coincidan con los números detectados (por nº albarán de BC o nº albarán de proveedor)
  const matchedLines = pendingLines.filter(line => {
    const docNorm = line.receiptNo ? norm(line.receiptNo) : '';
    const docNoZero = docNorm ? stripZeros(docNorm) : '';

    const shipNorm = line.vendorShipmentNo ? norm(line.vendorShipmentNo) : '';
    const shipNoZero = shipNorm ? stripZeros(shipNorm) : '';

    const matchShip = (shipNorm && detectedNorms.has(shipNorm)) || (shipNoZero && detectedNoZeros.has(shipNoZero));
    const matchDoc = (docNorm && detectedNorms.has(docNorm)) || (docNoZero && detectedNoZeros.has(docNoZero));

    return (matchShip || matchDoc) && line.qtyPendingInvoice > 0;
  });

  if (matchedLines.length === 0) {
    return {
      isMatch: false,
      status: 'NOT_FOUND',
      detectedReceiptNumbers: detectedNumbers,
      matchedReceiptLines: [],
      invoiceExpectedNet,
      receiptsTotalNet: 0,
      difference: invoiceExpectedNet,
      tolerance,
      message: detectedNumbers.length > 0
        ? `Se detectaron números de albarán (${detectedNumbers.join(', ')}), pero no se encontraron líneas pendientes de facturar en Business Central.`
        : 'No se detectaron referencias de albarán en la factura.',
    };
  }

  // Sumar importe total neto de las líneas de albarán encontradas
  const receiptsTotalNet = Math.round(
    matchedLines.reduce((acc, l) => acc + (l.linePendingAmount || (l.qtyPendingInvoice * l.directUnitCost)), 0) * 100
  ) / 100;

  const difference = Math.round(Math.abs(receiptsTotalNet - invoiceExpectedNet) * 100) / 100;
  const isMatch = difference <= tolerance;

  return {
    isMatch,
    status: isMatch ? 'EXACT_MATCH' : 'AMOUNT_MISMATCH',
    detectedReceiptNumbers: detectedNumbers,
    matchedReceiptLines: matchedLines,
    invoiceExpectedNet,
    receiptsTotalNet,
    difference,
    tolerance,
    message: isMatch
      ? `✅ Coincidencia exacta: El importe de los albaranes (${receiptsTotalNet} €) coincide con el importe de la factura (${invoiceExpectedNet} €). Listo para facturar.`
      : `⚠️ Diferencia de importes: El total de los albaranes (${receiptsTotalNet} €) difiere del neto de la factura (${invoiceExpectedNet} €) en ${difference} €. Revisa antes de facturar.`,
  };
}

/**
 * 3. Invoca la acción de Business Central para generar la factura desde los albaranes seleccionados
 */
export async function createInvoiceFromReceiptsBC(
  apiBaseUrl: string,
  token: string,
  payload: {
    vendorNo: string;
    vendorInvoiceNo: string;
    postingDate: string;
    documentDate: string;
    receiptNumbers: string[];
    expectedNetAmount: number;
    tolerance?: number;
    autoPost?: boolean;
  }
) {
  const url = `${apiBaseUrl}/receiptInvoiceActions/Microsoft.NAV.CreateFromReceipts`;

  const body = {
    VendorNo: payload.vendorNo,
    VendorInvoiceNo: payload.vendorInvoiceNo,
    PostingDate: payload.postingDate,
    DocumentDate: payload.documentDate || payload.postingDate,
    ReceiptNumbersCsv: payload.receiptNumbers.join(','),
    ExpectedNetAmount: payload.expectedNetAmount,
    Tolerance: payload.tolerance ?? 0.05,
    AutoPost: !!payload.autoPost,
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  if (!res.ok) {
    let errMsg = text;
    try {
      errMsg = JSON.parse(text).error?.message || text;
    } catch {}
    throw new Error(`Error en Business Central al facturar albaranes: ${errMsg}`);
  }

  try {
    const data = JSON.parse(text);
    return typeof data.value === 'string' ? JSON.parse(data.value) : data.value || data;
  } catch {
    return { rawResponse: text };
  }
}
