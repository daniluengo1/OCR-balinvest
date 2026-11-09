/**
 * Módulo de Caza y Conciliación de Albaranes y Pedidos de Compra con Facturas (OCR)
 * Soporta casación directa por:
 * 1. Nº de pedido de compra del cliente (Order No. / Pedido Cliente / Su Pedido / PC26 00637 / PC-12282)
 * 2. Nº de albarán del proveedor (Vendor Shipment No. / 1.629.836)
 * 3. Nº de albarán interno de BC (Document No.)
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
    /(?:albar[áa]n(?:es)?|alb\.?|n[ºo]\.?\s*alb\.?|ref\.?\s*alb\.?|nota\s+de\s+entrega|delivery\s*note|d\.?n\.?)\s*[:#.-]?\s*([A-Za-z0-9\/.-]{3,25})/gi,
    /(?:su\s+albar[áa]n|vuestro\s+albar[áa]n|n\/\s*albar[áa]n)\s*[:#.-]?\s*([A-Za-z0-9\/.-]{3,25})/gi,
    /(?:seg[úu]n\s+albar[áa]n|s\/\s*alb\.?)\s*[:#.-]?\s*([A-Za-z0-9\/.-]{3,25})/gi,
    /(?:packing\s*list|despacho|remisi[oó]n)\s*[:#.-]?\s*([A-Za-z0-9\/.-]{3,25})/gi,
    // Patrón para tablas de albaranes (ej: "1.629.836 PC26" o líneas de detalle)
    /(?:^|\n)\s*([1-9]\d{0,2}(?:\.\d{3}){1,3})\s+(?:PC|P\.Cli|[A-Z]{2,})/gim,
    // Formato de albarán español con puntos de miles (ej. 1.629.836)
    /\b([1-9]\.\d{3}\.\d{3})\b/g,
  ];

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate && candidate.length >= 3 && !/^(de|del|fecha|para|cliente|total|iva|pago|vencimiento|prt|aran|prt\.aran)$/i.test(candidate)) {
        const clean = candidate.toUpperCase();
        found.add(clean);
        // Si tiene puntos de miles (ej. 1.629.836), añadir también sin puntos por si en BC está "1629836"
        if (clean.includes('.')) {
          found.add(clean.replace(/\./g, ''));
        }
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
      if (/^[A-Z0-9-]{3,20}$/.test(p) && !/^(Y|E|CON|DEL|DE|PAG|FECHA|PRT|ARAN)$/i.test(p)) {
        found.add(p);
      }
    }
  }

  return Array.from(found);
}

/**
 * 2. Extrae posibles números de pedido de compra (Order No. / Pedido Cliente / Su Pedido) del texto OCR
 * Soporta formatos de Balinvest (ej. "PC26 00637", "PC26-00637"), pedidos estándar ("PC-12282", "PO-9921")
 * y abreviaturas como "P.Cli", "Su Pedido", etc.
 * Excluye rigurosamente frases de texto común (ej. "Condiciones de entrega", "Transporte", etc.)
 */
export function extractOrderReferences(text: string): string[] {
  if (!text) return [];

  const found = new Set<string>();

  const stopWords = /^(DE|DEL|FECHA|PARA|CLIENTE|TOTAL|IVA|WEB|B2B|BLT|PRT|ARAN|CONDICIONES|ENTREGA|CONDICIONES DE ENTREGA|STANDARD|INCOTERM|DAP|MADRID|BARCELONA|ENVIO|TRANSPORTE|TRACKING)$/i;

  const patterns = [
    // Pedido Cliente / Su Pedido / P.Cli / Ref. Pedido / Pedido Compra: capturar únicamente el código alfanumérico
    /(?:pedido\s+cliente|p\.?\s*cli(?:ente)?\.?|su\s+pedido|vuestro\s+pedido|n\/\s*pedido|n[ºo]\.?\s*pedido|ref\.?\s*pedido|pedido\s*compra|pedido\s*de\s*compra)\s*[:#.-]?\s*([A-Za-z0-9/-]{3,20}(?:\s+[A-Za-z0-9/-]{2,10})?)/gi,
    /\b(?:purchase\s*order|customer\s*order|your\s*order|order\s*ref(?:erence)?|p\.?o\.?\s*(?:no\.?|#))\s*[:#.-]?\s*([A-Za-z0-9/-]{3,20})/gi,
    // Formato Balinvest: PC26 00637, PC26-00637, PC2600637
    /\b(PC\s*[-/]?\s*\d{2}\s*[-/]?\s*\d{3,6})\b/gi,
    // Formato general de pedido de compra: PC-12282, PC12282
    /\b(PC[-/]?\d{3,8})\b/gi,
    // Orden de compra: OC-XXXXX
    /\b(OC[-/]?\d{3,8})\b/gi,
  ];

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      let candidate = match[1]?.trim();
      if (candidate) {
        candidate = candidate.split(/[\r\n]/)[0].trim();
        const clean = candidate.toUpperCase().trim();
        if (clean.length >= 3 && !stopWords.test(clean) && !clean.includes('CONDICION') && !clean.includes('ENTREGA')) {
          found.add(clean);
          // Variantes con guión y sin espacios:
          if (/\s+/.test(clean)) {
            found.add(clean.replace(/\s+/g, '-'));
            found.add(clean.replace(/\s+/g, ''));
          }
        }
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
  // 1. Nº de pedido de compra del cliente (Order No.) -> PRIORIDAD MÁXIMA
  // 2. Nº de albarán del proveedor (Vendor Shipment No.)
  // 3. Nº de documento de albarán interno de BC (Document No.)
  const matchedLines = pendingLines.filter(line => {
    if (line.qtyPendingInvoice <= 0) return false;

    const docNorm = line.receiptNo ? norm(line.receiptNo) : '';
    const docNoZero = docNorm ? stripZeros(docNorm) : '';

    const shipNorm = line.vendorShipmentNo ? norm(line.vendorShipmentNo) : '';
    const shipNoZero = shipNorm ? stripZeros(shipNorm) : '';

    const orderNorm = line.orderNo ? norm(line.orderNo) : '';
    const orderNoZero = orderNorm ? stripZeros(orderNorm) : '';
    const orderDigits = (line.orderNo || '').replace(/\D/g, '');
    const orderDigitsNoZero = orderDigits.replace(/^0+/, '');

    const matchShip = (shipNorm && receiptNorms.has(shipNorm)) || (shipNoZero && receiptNoZeros.has(shipNoZero));
    const matchDoc = (docNorm && receiptNorms.has(docNorm)) || (docNoZero && receiptNoZeros.has(docNoZero));

    const matchOrder = 
      (orderNorm && (orderNorms.has(orderNorm) || receiptNorms.has(orderNorm))) ||
      (orderNoZero && (orderNoZeros.has(orderNoZero) || receiptNoZeros.has(orderNoZero))) ||
      (orderDigits.length >= 4 && detectedOrders.some(ord => {
        const d = ord.replace(/\D/g, '');
        return d === orderDigits || (orderDigitsNoZero && d === orderDigitsNoZero);
      }));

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

  // Lista de albaranes y pedidos únicos identificados
  const distinctReceipts = Array.from(new Set(matchedLines.map(l => l.receiptNo).filter(Boolean)));
  const distinctOrders = Array.from(new Set(matchedLines.map(l => l.orderNo).filter(Boolean)));
  const distinctShipments = Array.from(new Set(matchedLines.map(l => l.vendorShipmentNo).filter(Boolean)));

  let msg = '';
  if (isMatch) {
    if (matchedVia === 'BOTH') {
      msg = `✅ Coincidencia exacta por Pedido (${distinctOrders.join(', ')}) y Albarán (${(distinctShipments.length ? distinctShipments : distinctReceipts).join(', ')}): Total ${receiptsTotalNet} € coincide con la factura. Listo para liquidar en BC.`;
    } else if (matchedVia === 'ORDER') {
      msg = `✅ Coincidencia exacta por Pedido de Compra (${distinctOrders.join(', ')}): Se encontraron los albaranes correspondientes (${distinctReceipts.join(', ')}) por un total de ${receiptsTotalNet} € (coincide con la factura). Listo para liquidar en BC.`;
    } else {
      msg = `✅ Coincidencia exacta por Albarán (${distinctReceipts.join(', ')}): El importe (${receiptsTotalNet} €) coincide con la factura (${invoiceExpectedNet} €). Listo para facturar en BC.`;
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
 * 4. Invoca la acción de Business Central para generar la factura desde los albaranes seleccionados.
 * Resuelve un ID de entidad válido para ejecutar la bound action en Business Central.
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
  // 1. En Business Central AL, las acciones en páginas API están enlazadas a una entidad (bound action).
  // Obtenemos el ID de cualquier registro existente en receiptInvoiceActions (Purchase Header) para invocar la acción.
  let actionUrl = '';
  try {
    const listRes = await fetch(`${apiBaseUrl}/receiptInvoiceActions?$top=1`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json;odata.metadata=full',
      },
      cache: 'no-store',
    });
    if (listRes.ok) {
      const listData = await listRes.json();
      const firstItem = listData.value?.[0];
      if (firstItem) {
        // Prioridad 1: target directo retornado por Business Central OData
        const navAction =
          firstItem['#Microsoft.NAV.createFromReceipts'] ||
          firstItem['#Microsoft.NAV.CreateFromReceipts'];
        if (navAction?.target) {
          actionUrl = navAction.target;
        } else {
          // Prioridad 2: extraer la clave canónica receiptInvoiceActions(...)
          const entityUri = String(firstItem['@odata.id'] || firstItem['@odata.editLink'] || '');
          const match = entityUri.match(/receiptInvoiceActions\([^)]+\)/);
          if (match) {
            actionUrl = `${apiBaseUrl}/${match[0]}/Microsoft.NAV.createFromReceipts`;
          } else if (firstItem.documentType && firstItem.invoiceNo) {
            const encType = encodeURIComponent(firstItem.documentType);
            const encNo = encodeURIComponent(firstItem.invoiceNo);
            actionUrl = `${apiBaseUrl}/receiptInvoiceActions(documentType='${encType}',invoiceNo='${encNo}')/Microsoft.NAV.createFromReceipts`;
          }
        }
      }
    }
  } catch (err: any) {
    console.warn('Aviso obteniendo entityUri de receiptInvoiceActions:', err.message);
  }

  if (!actionUrl) {
    actionUrl = `${apiBaseUrl}/receiptInvoiceActions/Microsoft.NAV.createFromReceipts`;
  }

  // En Business Central AL [ServiceEnabled], los parámetros OData v4 se serializan en camelCase
  // y cada número de albarán (Code[20]) no debe exceder 20 caracteres.
  const body = {
    vendorNo: payload.vendorNo,
    vendorInvoiceNo: payload.vendorInvoiceNo,
    postingDate: payload.postingDate,
    documentDate: payload.documentDate || payload.postingDate,
    receiptNumbersCsv: payload.receiptNumbers.map((r) => r.trim().substring(0, 20)).join(','),
    expectedNetAmount: payload.expectedNetAmount,
    tolerance: payload.tolerance ?? 0.05,
    autoPost: !!payload.autoPost,
  };

  const res = await fetch(actionUrl, {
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
