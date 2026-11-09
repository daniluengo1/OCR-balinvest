/**
 * Módulo de Caza y Conciliación de Albaranes y Pedidos de Compra con Facturas (OCR)
 * Soporta casación directa por:
 * 1. Nº de albarán interno de BC (Document No.)
 * 2. Nº de albarán del proveedor (Vendor Shipment No.)
 * 3. Nº de pedido de compra del cliente (Order No. / Pedido Cliente / Su Pedido)
 */

export interface PendingReceiptLine {
  id: string;
  receiptNo: string;
  lineNo: number;
  vendorNo: string;
  orderNo?: string;
  vendorShipmentNo?: string;
  yourReference?: string;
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
  detectedOrderNumbers: string[];
  matchedReceiptLines: PendingReceiptLine[];
  invoiceExpectedNet: number;
  receiptsTotalNet: number;
  difference: number;
  tolerance: number;
  matchedVia: 'RECEIPT' | 'ORDER' | 'BOTH' | 'NONE';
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
    /(?:albar[áa]n(?:es)?|alb\.?|n[ºo]\.?\s*alb\.?|ref\.?\s*alb\.?|nota\s+de\s+entrega|delivery\s*note|d\.?n\.?)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,25})/gi,
    /(?:su\s+albar[áa]n|vuestro\s+albar[áa]n|n\/\s*albar[áa]n)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,25})/gi,
    /(?:seg[úu]n\s+albar[áa]n|s\/\s*alb\.?)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,25})/gi,
    /(?:packing\s*list|despacho|remisi[oó]n)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,25})/gi,
  ];

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate && candidate.length >= 3 && !/^(de|del|fecha|para|cliente|total|iva|pago|vencimiento)$/i.test(candidate)) {
        found.add(candidate.toUpperCase());
      }
    }
  }

  // Búsqueda de listas de albaranes separados por comas o barras (ej. "Albaranes: 261018, 261019, 261020")
  const multiPattern = /(?:albaranes|albs\.?)\s*[:#.-]?\s*([0-9A-Z\s,/-]{4,80})/gi;
  let multiMatch;
  while ((multiMatch = multiPattern.exec(text)) !== null) {
    const rawList = multiMatch[1] || '';
    const parts = rawList.split(/[,;\s]+/).map(p => p.trim().toUpperCase());
    for (const p of parts) {
      if (/^[A-Z0-9-]{3,20}$/.test(p) && !/^(Y|E|CON|DEL|DE|PAG|FECHA)$/i.test(p)) {
        found.add(p);
      }
    }
  }

  return Array.from(found);
}

/**
 * 2. Extrae posibles números de pedido de compra (Order No. / Pedido Cliente / Su Pedido) del texto OCR
 * Ejemplo: "Pedido Cliente: PC-12282", "Su Pedido: PO-9921", "Nº Pedido: PC-1234"
 */
export function extractOrderReferences(text: string): string[] {
  if (!text) return [];

  const found = new Set<string>();

  const patterns = [
    /(?:pedido\s+cliente|su\s+pedido|vuestro\s+pedido|n\/\s*pedido|n[ºo]\.?\s*pedido|ref\.?\s*pedido|pedido\s*compra|pedido\s*de\s*compra)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,25})/gi,
    /(?:purchase\s*order|customer\s*order|your\s*order|order\s*ref(?:erence)?|p\.?o\.?\s*(?:no\.?|#)?)\s*[:#.-]?\s*([A-Za-z0-9\/-]{3,25})/gi,
    /\b(PC[-/]?\d{3,8})\b/gi, // Formato específico común de Pedidos de Compra (ej. PC-12282)
    /\b(OC[-/]?\d{3,8})\b/gi, // Orden de Compra
  ];

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate && candidate.length >= 3 && !/^(de|del|fecha|para|cliente|total|iva|web|b2b)$/i.test(candidate)) {
        found.add(candidate.toUpperCase());
      }
    }
  }

  return Array.from(found);
}

/**
 * 3. Valida la coincidencia entre los albaranes/pedidos encontrados en BC y los importes de la factura
 */
export function validateReceiptsWithInvoice(
  invoiceExpectedNet: number,
  detectedReceipts: string[],
  pendingLines: PendingReceiptLine[],
  tolerance = 0.05,
  detectedOrders: string[] = []
): ReceiptMatchResult {
  const norm = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const stripZeros = (s: string) => norm(s).replace(/^0+/, '');

  const receiptNorms = new Set(detectedReceipts.map(norm));
  const receiptNoZeros = new Set(detectedReceipts.map(stripZeros).filter(Boolean));

  const orderNorms = new Set(detectedOrders.map(norm));
  const orderNoZeros = new Set(detectedOrders.map(stripZeros).filter(Boolean));

  let matchedViaReceipt = false;
  let matchedViaOrder = false;

  // Filtrar líneas de albarán pendientes que coincidan por:
  // 1. Nº de albarán del proveedor (Vendor Shipment No.)
  // 2. Nº de documento de albarán interno de BC (Document No.)
  // 3. Nº de pedido de compra del cliente (Order No.)
  const matchedLines = pendingLines.filter(line => {
    if (line.qtyPendingInvoice <= 0) return false;

    const docNorm = line.receiptNo ? norm(line.receiptNo) : '';
    const docNoZero = docNorm ? stripZeros(docNorm) : '';

    const shipNorm = line.vendorShipmentNo ? norm(line.vendorShipmentNo) : '';
    const shipNoZero = shipNorm ? stripZeros(shipNorm) : '';

    const orderNorm = line.orderNo ? norm(line.orderNo) : '';
    const orderNoZero = orderNorm ? stripZeros(orderNorm) : '';

    const matchShip = (shipNorm && receiptNorms.has(shipNorm)) || (shipNoZero && receiptNoZeros.has(shipNoZero));
    const matchDoc = (docNorm && receiptNorms.has(docNorm)) || (docNoZero && receiptNoZeros.has(docNoZero));
    const matchOrder = (orderNorm && (orderNorms.has(orderNorm) || receiptNorms.has(orderNorm))) ||
                       (orderNoZero && (orderNoZeros.has(orderNoZero) || receiptNoZeros.has(orderNoZero)));

    if (matchShip || matchDoc) matchedViaReceipt = true;
    if (matchOrder) matchedViaOrder = true;

    return matchShip || matchDoc || matchOrder;
  });

  const matchedVia = matchedViaReceipt && matchedViaOrder
    ? 'BOTH'
    : matchedViaOrder
    ? 'ORDER'
    : matchedViaReceipt
    ? 'RECEIPT'
    : 'NONE';

  if (matchedLines.length === 0) {
    const hasDetected = detectedReceipts.length > 0 || detectedOrders.length > 0;
    const detectedSummary = [
      ...detectedReceipts.map(r => `Albarán ${r}`),
      ...detectedOrders.map(o => `Pedido ${o}`),
    ].join(', ');

    return {
      isMatch: false,
      status: 'NOT_FOUND',
      detectedReceiptNumbers: detectedReceipts,
      detectedOrderNumbers: detectedOrders,
      matchedReceiptLines: [],
      invoiceExpectedNet,
      receiptsTotalNet: 0,
      difference: invoiceExpectedNet,
      tolerance,
      matchedVia: 'NONE',
      message: hasDetected
        ? `Se detectaron referencias (${detectedSummary}), pero no se encontraron líneas de albarán pendientes de facturar en Business Central.`
        : 'No se detectaron números de albarán ni de pedido en la factura.',
    };
  }

  // Sumar importe total neto de las líneas encontradas
  const receiptsTotalNet = Math.round(
    matchedLines.reduce((acc, l) => acc + (l.linePendingAmount || (l.qtyPendingInvoice * l.directUnitCost)), 0) * 100
  ) / 100;

  const difference = Math.round(Math.abs(receiptsTotalNet - invoiceExpectedNet) * 100) / 100;
  const isMatch = difference <= tolerance;

  // Lista de albaranes únicos identificados
  const distinctReceipts = Array.from(new Set(matchedLines.map(l => l.receiptNo).filter(Boolean)));
  const distinctOrders = Array.from(new Set(matchedLines.map(l => l.orderNo).filter(Boolean)));

  let msg = '';
  if (isMatch) {
    if (matchedVia === 'ORDER') {
      msg = `✅ Coincidencia exacta por Pedido de Compra (${distinctOrders.join(', ')}): Se encontraron los albaranes (${distinctReceipts.join(', ')}) por un total de ${receiptsTotalNet} € (coincide con la factura). Listo para liquidar.`;
    } else {
      msg = `✅ Coincidencia exacta de albaranes: El importe (${receiptsTotalNet} €) coincide con la factura (${invoiceExpectedNet} €). Listo para facturar.`;
    }
  } else {
    msg = `⚠️ Diferencia de importes: El total de los albaranes (${receiptsTotalNet} €) difiere del neto de la factura (${invoiceExpectedNet} €) en ${difference} €. Revisa las líneas antes de liquidar.`;
  }

  return {
    isMatch,
    status: isMatch ? 'EXACT_MATCH' : 'AMOUNT_MISMATCH',
    detectedReceiptNumbers: detectedReceipts,
    detectedOrderNumbers: detectedOrders,
    matchedReceiptLines: matchedLines,
    invoiceExpectedNet,
    receiptsTotalNet,
    difference,
    tolerance,
    matchedVia,
    message: msg,
  };
}

/**
 * 4. Invoca la acción de Business Central para generar la factura desde los albaranes seleccionados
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
