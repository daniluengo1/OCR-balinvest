import { NextRequest, NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const enableOrdenesPago = await readSetting<boolean>('enable_ordenes_pago', false);
    return NextResponse.json({ ok: true, enableOrdenesPago });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const enableOrdenesPago = Boolean(body.enableOrdenesPago);
    await writeSetting('enable_ordenes_pago', enableOrdenesPago);
    return NextResponse.json({ ok: true, enableOrdenesPago });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
