import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import prisma from '@/lib/prisma';
import { getBcContext } from '@/lib/bcClient';
import { searchVendors } from '@/lib/ocr';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const companyParam = url.searchParams.get('company');
    const headerCompany = req.headers.get('x-bc-company');
    const cookieStore = await cookies();
    const company = companyParam || headerCompany || cookieStore.get('empresa_activa')?.value || cookieStore.get('craze_selected_company')?.value || '';
    const term = url.searchParams.get('q') || '';
    const refresh = url.searchParams.get('refresh') === 'true';

    const ctx = await getBcContext(company || undefined);

    if (refresh) {
      try {
        await prisma.apiConfig.delete({ where: { key: `cache:ocr:vendors:${ctx.companyName}` } }).catch(() => {});
      } catch {}
    }

    const vendors = await searchVendors(ctx, term, refresh);

    return NextResponse.json({
      ok: true,
      vendors,
      count: vendors.length,
      companyName: ctx.companyName,
      companyId: ctx.companyId,
    });
  } catch (error: any) {
    console.error('Error en /api/ocr/vendors:', error.message);
    return NextResponse.json({ ok: false, error: error.message, vendors: [] }, { status: 500 });
  }
}
