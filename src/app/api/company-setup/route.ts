import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import {
  getCompanyFiscalSetup,
  saveCompanyFiscalSetup,
  saveAllCompaniesFiscalSetup,
  getDefaultCountry,
  listAllCompanyFiscalSetups,
  getStoredCompanyFiscalSetup,
  FiscalRegime,
} from '@/lib/companySetup';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const getAll = url.searchParams.get('all') === 'true';

    // 1. Carga masiva eficiente desde el almacén compartido del portal/cliente
    if (getAll) {
      const [defaultCountry, setups] = await Promise.all([
        getDefaultCountry(),
        listAllCompanyFiscalSetups(),
      ]);
      return NextResponse.json({ ok: true, setups, defaultCountry }, { headers: { 'Cache-Control': 'no-store' } });
    }

    const company = url.searchParams.get('company') || req.cookies.get('empresa_activa')?.value || undefined;
    if (!company) {
      return NextResponse.json({ ok: false, error: 'Empresa no especificada' }, { status: 400 });
    }

    // 2. Comprobar primero en el almacén compartido para responder sin llamar a BC
    const stored = await getStoredCompanyFiscalSetup(company);
    if (stored) {
      return NextResponse.json({ ok: true, setup: stored }, { headers: { 'Cache-Control': 'no-store' } });
    }

    const ctx = await getBcContext(company);
    const setup = await getCompanyFiscalSetup(ctx);
    return NextResponse.json({ ok: true, setup }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    // Actualización masiva de todas las empresas
    if (body.all) {
      const { country, companies } = body;
      if (!country || (country !== 'ES' && country !== 'AD')) {
        return NextResponse.json({ ok: false, error: 'Se requiere país válido (ES o AD).' }, { status: 400 });
      }
      const setups = await saveAllCompaniesFiscalSetup(
        Array.isArray(companies) ? companies : [],
        country as FiscalRegime
      );
      return NextResponse.json({ ok: true, setups, defaultCountry: country });
    }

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
