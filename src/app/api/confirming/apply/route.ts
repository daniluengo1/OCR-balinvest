import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { updateCustomerLedgerEntryInBc, attachPdfToMovement, ConfirmingUpdateItem } from '@/lib/confirmingOrders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { items, company, pdfBase64, pdfFileName } = body as {
      items: ConfirmingUpdateItem[];
      company?: string;
      pdfBase64?: string;
      pdfFileName?: string;
    };

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'No se han indicado movimientos para actualizar' }, { status: 400 });
    }

    const ctx = await getBcContext(company);

    let pdfBytes: Uint8Array | null = null;
    if (pdfBase64) {
      try {
        const buffer = Buffer.from(pdfBase64, 'base64');
        pdfBytes = new Uint8Array(buffer);
      } catch (e) {
        console.error('Error decodificando pdfBase64:', e);
      }
    }

    const results: Array<{
      entryNo: number;
      documentNo: string;
      success: boolean;
      customFieldsUpdated: boolean;
      dueDateUpdated: boolean;
      serviceUsed?: string;
      customKeysFound?: string[];
      rawRecordSample?: Record<string, any>;
      verifiedValues?: Record<string, any>;
      attached?: boolean;
      attachmentError?: string;
      error?: string;
    }> = [];

    const processOne = async (item: ConfirmingUpdateItem) => {
      const res = await updateCustomerLedgerEntryInBc(ctx, item);

      // Si el movimiento se actualizó y tenemos el archivo PDF, adjuntarlo a la factura en BC
      let attached = false;
      let attachmentError: string | undefined = undefined;

      if (res.success && pdfBytes && pdfFileName) {
        const attRes = await attachPdfToMovement(ctx, item.documentNo, pdfFileName, pdfBytes);
        attached = attRes.success;
        if (!attRes.success) {
          attachmentError = attRes.error;
        }
      }

      return {
        entryNo: item.entryNo,
        documentNo: item.documentNo,
        success: res.success,
        customFieldsUpdated: res.customFieldsUpdated,
        dueDateUpdated: res.dueDateUpdated,
        serviceUsed: res.serviceUsed,
        customKeysFound: res.customKeysFound,
        rawRecordSample: res.rawRecordSample,
        verifiedValues: res.verifiedValues,
        attached,
        attachmentError,
        error: res.error,
      };
    };

    // Procesar primero el primer elemento para cachear el endpoint ganador y luego lotes de 4 en paralelo (remesas grandes como BBVA)
    if (items.length > 0) {
      results.push(await processOne(items[0]));
    }
    const CONCURRENCY = 4;
    for (let i = 1; i < items.length; i += CONCURRENCY) {
      const batch = items.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(batch.map(processOne));
      results.push(...batchResults);
    }

    const fullySuccessCount = results.filter(r => r.success && r.customFieldsUpdated).length;
    const partialCount = results.filter(r => r.dueDateUpdated && !r.customFieldsUpdated).length;
    const failCount = results.length - fullySuccessCount;
    const sampleRecord = results.find(r => r.rawRecordSample)?.rawRecordSample;
    const sampleCustomKeys = results.find(r => r.customKeysFound && r.customKeysFound.length > 0)?.customKeysFound || [];
    const attachedCount = results.filter(r => r.attached).length;

    return NextResponse.json({
      success: fullySuccessCount === results.length,
      allCustomFieldsUpdated: fullySuccessCount === results.length,
      total: results.length,
      successCount: fullySuccessCount,
      partialCount,
      failCount,
      attachedCount,
      rawRecordSample: sampleRecord,
      customKeysFound: sampleCustomKeys,
      results,
    });
  } catch (err: any) {
    console.error('Error aplicando orden de pago en BC:', err);
    return NextResponse.json({ error: err.message || 'Error actualizando movimientos en Business Central' }, { status: 500 });
  }
}
