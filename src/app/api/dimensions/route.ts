import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { getBcDimensions } from '@/lib/bcDimensions';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || req.cookies.get('empresa_activa')?.value || undefined;
    const force = url.searchParams.get('refresh') === 'true';

    const ctx = await getBcContext(company);
    const data = await getBcDimensions(ctx, force);

    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
    });
  } catch (error: any) {
    console.error('Error in /api/dimensions:', error);
    return NextResponse.json({
      dimensions: [],
      error: error.message || 'Error al obtener dimensiones de Business Central',
    }, { status: 500 });
  }
}
