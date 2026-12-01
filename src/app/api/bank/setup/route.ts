import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { getBankAccounts, getJournals, withBankUsage } from '@/lib/bank/bc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Cuentas bancarias y diarios generales de la empresa activa
export async function GET(req: NextRequest) {
  try {
    const company = req.nextUrl.searchParams.get('company') || undefined;
    const ctx = await getBcContext(company);
    const [banks, journals] = await Promise.all([getBankAccounts(ctx), getJournals(ctx)]);
    const bankAccounts = await withBankUsage(ctx, banks);
    const preferred = journals.find((j) => /^(GENERICO|GENERAL|DEFAULT|PREDET)/i.test(j.code)) || journals[0];
    return NextResponse.json({ company: ctx.companyName, bankAccounts, journals, defaultJournalId: preferred?.id || '' });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'No se pudo conectar con Business Central' }, { status: 500 });
  }
}
