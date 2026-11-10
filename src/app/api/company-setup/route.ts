import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getBcContext } from '@/lib/bcClient';
import { getCompanyFiscalSetup, saveCompanyFiscalSetup, FiscalRegime, CompanyFiscalSetup } from '@/lib/companySetup';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const getAll = url.searchParams.get('all') === 'true';

    // 1. Carga masiva eficiente (1 sola consulta SQL a la base de datos)
    if (getAll) {
      const rows = await prisma.apiConfig.findMany({
        where: { key: { startsWith: 'setting:company-fiscal:' } },
      });
      const setups: Record<string, CompanyFiscalSetup> = {};
      for (const r of rows) {
        try {
          const compName = r.key.replace('setting:company-fiscal:', '');
          if (r.config) {
            const parsed = JSON.parse(r.config);
            setups[compName] = parsed;
          }
        } catch {}
      }
      return NextResponse.json({ ok: true, setups });
    }

    const company = url.searchParams.get('company') || req.cookies.get('empresa_activa')?.value || undefined;
    if (!company) {
      return NextResponse.json({ ok: false, error: 'Empresa no especificada' }, { status: 400 });
    }

    // 2. Comprobar primero en base de datos para responder en <5ms sin llamar a BC
    const dbRow = await prisma.apiConfig.findUnique({
      where: { key: `setting:company-fiscal:${company}` },
    });
    if (dbRow?.config) {
      try {
        const setup = JSON.parse(dbRow.config);
        return NextResponse.json({ ok: true, setup });
      } catch {}
    }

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
