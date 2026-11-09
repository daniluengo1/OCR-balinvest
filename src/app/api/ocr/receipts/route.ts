import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getBcContext, getEffectiveBcConfig } from '@/lib/bcClient';
import {
  extractDeliveryNoteReferences,
  extractOrderReferences,
  validateReceiptsWithInvoice,
  createInvoiceFromReceiptsBC,
  PendingReceiptLine,
} from '@/lib/receiptMatcher';
import { attachFile, bcRequest } from '@/lib/bcWrite';
import { logAction } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/ocr/receipts?vendorNo=XXXX&invoiceNet=123.45&text=...
 * Obtiene las líneas de albarán de compra para un proveedor en Business Central.
 * Si se detectan pedidos de compra (ej. PC-12282 o PC26 00637), busca exhaustivamente
 * todos los albaranes de dicho pedido en BC.
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const vendorNo = url.searchParams.get('vendorNo') || '';
    const invoiceNet = parseFloat(url.searchParams.get('invoiceNet') || '0');
    const text = url.searchParams.get('text') || '';

    if (!vendorNo) {
      return NextResponse.json({ ok: false, error: 'Debe indicar el código de proveedor (vendorNo).' }, { status: 400 });
    }

    const cookieStore = await cookies();
    const company = cookieStore.get('empresa_activa')?.value || cookieStore.get('craze_selected_company')?.value || '';
    const ctx = await getBcContext(company);
    const config = await getEffectiveBcConfig();

    // Extraer referencias de albarán y de pedido de compra del texto OCR
    const detectedNumbers = extractDeliveryNoteReferences(text);
    const detectedOrders = extractOrderReferences(text);

    // Endpoint de la extensión AL en BC
    const rootUrl = `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${config.environment || 'Production'}`;
    const baseLinesUrl = `${rootUrl}/api/antigravity/purchases/v1.0/companies(${ctx.companyId})/purchRcptLines`;

    let allFetchedLines: any[] = [];
    let extensionInstalled = true;

    // Helper para mapear registros crudos de BC
    const mapLine = (l: any): PendingReceiptLine => ({
      id: l.id,
      receiptNo: l.receiptNo,
      lineNo: l.lineNo,
      vendorNo: l.buyFromVendorNo || l.vendorNo,
      orderNo: l.orderNo,
      vendorShipmentNo: l.vendorShipmentNo,
      yourReference: l.yourReference,
      itemType: l.itemType,
      itemNo: l.itemNo,
      description: l.description,
      quantityReceived: l.quantityReceived,
      quantityInvoiced: l.quantityInvoiced,
      qtyPendingInvoice: l.qtyPendingInvoice,
      unitOfMeasure: l.unitOfMeasure,
      directUnitCost: l.directUnitCost,
      linePendingAmount: l.linePendingAmount,
      postingDate: l.postingDate,
    });

    try {
      const fetchHeaders = {
        Authorization: `Bearer ${ctx.token}`,
        Accept: 'application/json',
        Prefer: 'odata.maxpagesize=1000',
      };

      // 1. Si tenemos pedidos detectados (ej. PC-12282, 12282), buscar directamente por orderNo
      // para garantizar que devuelva TODOS los albaranes de ese pedido (ej. AC32195 y AC32235)
      if (detectedOrders.length > 0) {
        const orderVariants = new Set<string>();
        for (const ord of detectedOrders) {
          orderVariants.add(ord);
          if (ord.startsWith('PC-')) {
            orderVariants.add(ord.replace('PC-', ''));
            orderVariants.add(ord.replace('-', ''));
          }
          if (ord.includes(' ')) {
            orderVariants.add(ord.replace(/\s+/g, '-'));
            orderVariants.add(ord.replace(/\s+/g, ''));
          }
        }

        const orderFilters = Array.from(orderVariants)
          .map(o => `orderNo eq '${encodeURIComponent(o)}'`)
          .join(' or ');

        const orderQueryUrl = `${baseLinesUrl}?$filter=buyFromVendorNo eq '${encodeURIComponent(vendorNo)}' and (${orderFilters})`;

        try {
          const orderRes = await fetch(orderQueryUrl, { headers: fetchHeaders, cache: 'no-store' });
          if (orderRes.ok) {
            const orderData = await orderRes.json();
            allFetchedLines.push(...(orderData.value || []));
          }
        } catch (e: any) {
          console.warn('Aviso en consulta por orderNo en BC:', e.message);
        }
      }

      // 2. Consulta adicional de los albaranes más recientes del proveedor (ordenados desc)
      const recentQueryUrl = `${baseLinesUrl}?$filter=buyFromVendorNo eq '${encodeURIComponent(vendorNo)}'&$orderby=receiptNo desc&$top=150`;
      try {
        const recentRes = await fetch(recentQueryUrl, { headers: fetchHeaders, cache: 'no-store' });
        if (recentRes.ok) {
          const recentData = await recentRes.json();
          allFetchedLines.push(...(recentData.value || []));
        } else if (recentRes.status === 404) {
          extensionInstalled = false;
        }
      } catch (e: any) {
        console.warn('Aviso en consulta de albaranes recientes de BC:', e.message);
      }
    } catch (e: any) {
      console.warn('Excepción consultando purchRcptLines:', e.message);
      extensionInstalled = false;
    }

    // Deduplicar registros obtenidos de BC por ID
    const uniqueMap = new Map<string, PendingReceiptLine>();
    for (const raw of allFetchedLines) {
      if (raw.id && !uniqueMap.has(raw.id)) {
        uniqueMap.set(raw.id, mapLine(raw));
      }
    }

    const allLinesList = Array.from(uniqueMap.values());

    // Albaranes del mismo pedido que ya fueron facturados previamente (qtyPendingInvoice <= 0)
    const alreadyInvoicedReceipts: string[] = [];
    if (detectedOrders.length > 0) {
      const orderNorms = new Set(detectedOrders.map(o => o.toUpperCase().replace(/[^A-Z0-9]/g, '')));
      for (const l of allLinesList) {
        const oNorm = (l.orderNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (oNorm && orderNorms.has(oNorm) && l.qtyPendingInvoice <= 0) {
          if (l.receiptNo && !alreadyInvoicedReceipts.includes(l.receiptNo)) {
            alreadyInvoicedReceipts.push(l.receiptNo);
          }
        }
      }
    }

    // Validar coincidencia de importes y albaranes / pedidos
    const validation = validateReceiptsWithInvoice(invoiceNet, detectedNumbers, allLinesList, 0.05, detectedOrders);

    return NextResponse.json({
      ok: true,
      extensionInstalled,
      vendorNo,
      invoiceNet,
      detectedNumbers,
      detectedOrders,
      alreadyInvoicedReceipts,
      matchedCount: validation.matchedReceiptLines.length,
      allPendingReceipts: allLinesList.filter(l => l.qtyPendingInvoice > 0),
      validation,
    });
  } catch (error: any) {
    console.error('Error en GET /api/ocr/receipts:', error);
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

/**
 * POST /api/ocr/receipts
 * Crea una factura de compra en Business Central a partir de los albaranes de compra conciliados
 */
export async function POST(req: Request) {
  try {
    const cookieStore = await cookies();
    const company = cookieStore.get('empresa_activa')?.value || cookieStore.get('craze_selected_company')?.value || '';
    const ctx = await getBcContext(company);
    const config = await getEffectiveBcConfig();

    const form = await req.formData();
    const vendorNo = String(form.get('vendorNo') || '').trim();
    const vendorInvoiceNo = String(form.get('vendorInvoiceNo') || '').trim();
    const postingDate = String(form.get('postingDate') || '').trim();
    const documentDate = String(form.get('documentDate') || postingDate).trim();
    const expectedNetAmount = parseFloat(String(form.get('expectedNetAmount') || '0'));
    const tolerance = parseFloat(String(form.get('tolerance') || '0.05'));
    const autoPost = form.get('autoPost') === 'true';

    let receiptNumbers: string[] = [];
    try {
      const rawReceipts = form.get('receiptNumbers');
      if (typeof rawReceipts === 'string') {
        receiptNumbers = JSON.parse(rawReceipts);
      }
    } catch {
      receiptNumbers = [];
    }

    if (!vendorNo || !vendorInvoiceNo) {
      return NextResponse.json({ ok: false, error: 'Proveedor y Nº de Factura son obligatorios.' }, { status: 400 });
    }

    if (!receiptNumbers.length) {
      return NextResponse.json({ ok: false, error: 'Debes indicar al menos un número de albarán para facturar.' }, { status: 400 });
    }

    const rootUrl = `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${config.environment || 'Production'}`;
    const apiBaseUrl = `${rootUrl}/api/antigravity/purchases/v1.0/companies(${ctx.companyId})`;

    // Llamar a la acción AL en BC (ahora enlazada a una entidad para evitar error OData de collection URI)
    const result = await createInvoiceFromReceiptsBC(apiBaseUrl, ctx.token, {
      vendorNo,
      vendorInvoiceNo,
      postingDate,
      documentDate,
      receiptNumbers,
      expectedNetAmount,
      tolerance,
      autoPost,
    });

    const invoiceNo = result.invoiceNo || result.no || result.documentNo || '';
    const invoiceId = result.id || result.invoiceId || '';

    // Si se adjunta PDF, subirlo a la factura creada
    const pdfFile = form.get('pdf');
    if (pdfFile instanceof File && invoiceNo) {
      try {
        let targetId = invoiceId;
        if (!targetId) {
          const invRes = await bcRequest('GET', `${ctx.apiBase}/purchaseInvoices?$filter=number eq '${encodeURIComponent(invoiceNo)}'`, ctx.token);
          if (invRes?.value?.[0]?.id) {
            targetId = invRes.value[0].id;
          }
        }

        if (targetId) {
          const pdfBytes = new Uint8Array(await pdfFile.arrayBuffer());
          await attachFile(ctx, targetId, { name: pdfFile.name, data: pdfBytes }, 'Purchase Invoice');
        }
      } catch (attErr: any) {
        console.warn('Aviso adjuntando PDF a la factura de albaranes creada:', attErr.message);
      }
    }

    await logAction(
      'OCR: Factura creada desde albaranes de compra',
      `Factura ${invoiceNo} · Proveedor ${vendorNo} · Albaranes: ${receiptNumbers.join(', ')} · Total: ${expectedNetAmount} €`
    );

    return NextResponse.json({
      ok: true,
      invoiceNo,
      result,
      message: `✅ Factura ${invoiceNo} creada con éxito en Business Central vinculada a los albaranes: ${receiptNumbers.join(', ')}.`,
    });
  } catch (error: any) {
    console.error('Error en POST /api/ocr/receipts:', error);
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
