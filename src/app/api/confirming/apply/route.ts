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
    const results: Array<{ entryNo: number; documentNo: string; success: boolean; error?: string }> = [];

    for (const item of items) {
      const res = await updateCustomerLedgerEntryInBc(ctx, item);
      results.push({
        entryNo: item.entryNo,
        documentNo: item.documentNo,
        success: res.success,
        error: res.error,
      });
    }

    const successCount = results.filter(r => r.success).length;
    const failCount = results.length - successCount;

    return NextResponse.json({
      success: failCount === 0,
      total: results.length,
      successCount,
      failCount,
      results,
    });
  } catch (err: any) {
    console.error('Error aplicando orden de pago en BC:', err);
    return NextResponse.json({ error: err.message || 'Error actualizando movimientos en Business Central' }, { status: 500 });
  }
}
