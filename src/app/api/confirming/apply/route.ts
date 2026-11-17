import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { updateCustomerLedgerEntryInBc, ConfirmingUpdateItem } from '@/lib/confirmingOrders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { items, company } = body as { items: ConfirmingUpdateItem[]; company?: string };

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'No se han indicado movimientos para actualizar' }, { status: 400 });
    }

    const ctx = await getBcContext(company);
    const results: Array<{
      entryNo: number;
      documentNo: string;
      success: boolean;
      customFieldsUpdated: boolean;
      dueDateUpdated: boolean;
      serviceUsed?: string;
      customKeysFound?: string[];
      error?: string;
    }> = [];

    for (const item of items) {
      const res = await updateCustomerLedgerEntryInBc(ctx, item);
      results.push({
        entryNo: item.entryNo,
        documentNo: item.documentNo,
        success: res.success,
        customFieldsUpdated: res.customFieldsUpdated,
        dueDateUpdated: res.dueDateUpdated,
        serviceUsed: res.serviceUsed,
        customKeysFound: res.customKeysFound,
        error: res.error,
      });
    }

    const fullySuccessCount = results.filter(r => r.success && r.customFieldsUpdated).length;
    const partialCount = results.filter(r => r.dueDateUpdated && !r.customFieldsUpdated).length;
    const failCount = results.length - fullySuccessCount;

    return NextResponse.json({
      success: fullySuccessCount === results.length,
      allCustomFieldsUpdated: fullySuccessCount === results.length,
      total: results.length,
      successCount: fullySuccessCount,
      partialCount,
      failCount,
      results,
    });
  } catch (err: any) {
    console.error('Error aplicando orden de pago en BC:', err);
    return NextResponse.json({ error: err.message || 'Error actualizando movimientos en Business Central' }, { status: 500 });
  }
}
