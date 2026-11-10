import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { getCompanyFiscalSetup, saveCompanyFiscalSetup, FiscalRegime } from '@/lib/companySetup';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || req.cookies.get('empresa_activa')?.value || undefined;
    const ctx = await getBcContext(company);
    const setup = await getCompanyFiscalSetup(ctx);
    return NextResponse.json({ ok: true, setup });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { company, country } = body;
    if (!company || !country) {
      return NextResponse.json({ ok: false, error: 'Se requiere nombre de empresa y país (ES o AD).' }, { status: 400 });
    }
    const setup = await saveCompanyFiscalSetup(company, country as FiscalRegime);
    return NextResponse.json({ ok: true, setup });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
