import { NextResponse } from 'next/server';
import { getBcAccess, setBcAccessEnabled } from '@/lib/bc/user-access';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** GET: interruptor y usuarios de BC con sus empresas (se actualiza solo si tiene más de un día). */
export async function GET() {
  try {
    return NextResponse.json(await getBcAccess(false), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

/** POST { refresh: true } → vuelve a leer de BC ahora · POST { enabled: boolean } → interruptor. */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { refresh?: boolean; enabled?: boolean };
    if (typeof body.enabled === 'boolean') await setBcAccessEnabled(body.enabled);
    return NextResponse.json(await getBcAccess(body.refresh === true), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
