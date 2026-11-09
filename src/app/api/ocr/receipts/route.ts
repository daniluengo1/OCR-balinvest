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
 * Obtiene las líneas de albarán pendientes de facturar para un proveedor y valida su coincidencia con la factura.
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

    // Endpoint de la extensión AL en BC
    const rootUrl = `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${config.environment || 'Production'}`;
    const purchRcptLinesUrl = `${rootUrl}/api/antigravity/purchases/v1.0/companies(${ctx.companyId})/purchRcptLines?$filter=buyFromVendorNo eq '${encodeURIComponent(vendorNo)}'`;

    let pendingLines: PendingReceiptLine[] = [];
    let extensionInstalled = true;

    try {
      const res = await fetch(purchRcptLinesUrl, {
        headers: {
          Authorization: `Bearer ${ctx.token}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      });

      if (res.ok) {
        const data = await res.json();
        pendingLines = (data.value || []).map((l: any) => ({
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
        }));
      } else if (res.status === 404) {
        extensionInstalled = false;
      } else {
        const errText = await res.text();
        console.warn('Error consultando purchRcptLines de BC:', errText);
      }
    } catch (e: any) {
      console.warn('Excepción consultando purchRcptLines:', e.message);
      extensionInstalled = false;
    }

    // Extraer referencias de albarán y de pedido de compra del texto OCR
    const detectedNumbers = extractDeliveryNoteReferences(text);
    const detectedOrders = extractOrderReferences(text);

    // Validar coincidencia de importes y albaranes / pedidos
    const validation = validateReceiptsWithInvoice(invoiceNet, detectedNumbers, pendingLines, 0.05, detectedOrders);

    return NextResponse.json({
      ok: true,
      extensionInstalled,
      vendorNo,
      invoiceNet,
      detectedNumbers,
      detectedOrders,
      matchedCount: validation.matchedReceiptLines.length,
      allPendingReceipts: pendingLines,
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

    // Llamar a la acción AL en BC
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
        // Si no tenemos el SystemId directo, buscar el id de la factura por número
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
