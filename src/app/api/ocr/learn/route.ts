import { NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { learnVendor } from '@/lib/ocr';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const { company, ids, vendor } = await req.json();
    if (!vendor || !Array.isArray(ids) || !ids.length) {
      return NextResponse.json({ ok: false, error: 'Faltan parámetros' }, { status: 400 });
    }
    const ctx = await getBcContext(company);
    await learnVendor(ctx.companyName, ids, vendor);
    return NextResponse.json({ ok: true });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
