import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { getBcDeferralTemplates } from '@/lib/bcDeferrals';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || req.cookies.get('empresa_activa')?.value || undefined;
    const force = url.searchParams.get('refresh') === 'true';

    const ctx = await getBcContext(company);
    const data = await getBcDeferralTemplates(ctx, force);

    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
    });
  } catch (error: any) {
    console.error('Error in /api/deferrals:', error);
    return NextResponse.json(
      {
        templates: [],
        error: error.message || 'Error al obtener códigos de fraccionamiento de Business Central',
      },
      { status: 500 }
    );
  }
}
