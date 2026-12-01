import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { logAction } from '@/lib/logger';
import { createBankBatch, getBankAccounts } from '@/lib/bank/bc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Crea en BC la sección del diario general de un banco (solo cuando el usuario lo pide)
export async function POST(req: NextRequest) {
  try {
    const { company, bankNo } = (await req.json()) as { company?: string; bankNo?: string };
    if (!bankNo) return NextResponse.json({ error: 'Falta la cuenta bancaria.' }, { status: 400 });
    const ctx = await getBcContext(company);
    const bank = (await getBankAccounts(ctx)).find((b) => b.number === bankNo);
    if (!bank) return NextResponse.json({ error: `La cuenta bancaria ${bankNo} no existe en ${ctx.companyName}.` }, { status: 400 });
    const journal = await createBankBatch(ctx, bank);
    await logAction('Extractos bancarios', `Sección del diario general ${journal.code} para el banco ${bankNo}`, ctx.companyName);
    return NextResponse.json({ journal });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'No se pudo crear la sección' }, { status: 500 });
  }
}
