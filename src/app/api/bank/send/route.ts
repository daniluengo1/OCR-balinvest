import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { readSetting, writeSetting } from '@/lib/cache';
import { logAction } from '@/lib/logger';
import { getBcDimensions } from '@/lib/bcDimensions';
import { createJournalLine, type JournalLineToCreate, type JournalMeta } from '@/lib/bank/bc';
import { learnRules, type LearnedRule } from '@/lib/bank/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

type Line = Omit<JournalLineToCreate, 'dimensions'> & { dims?: Record<string, string>; movementId: string; splitId?: string; isSplit?: boolean; bankText: string };

// Crea en el diario (General Journal o Diario de pagos) las líneas elegidas (sin registrarlas) y aprende de lo elegido
export async function POST(req: NextRequest) {
  try {
    const { company, bankNo, journalId, journalMeta, lines } = (await req.json()) as {
      company?: string;
      bankNo: string;
      journalId: string;
      journalMeta?: JournalMeta;
      lines: Line[];
    };
    if (!bankNo || !journalId) return NextResponse.json({ error: 'Falta la cuenta bancaria o el diario.' }, { status: 400 });
    if (!Array.isArray(lines) || !lines.length) return NextResponse.json({ error: 'No hay líneas para enviar.' }, { status: 400 });
    for (const l of lines) {
      if (!l.counter?.type || !l.counter?.no) return NextResponse.json({ error: `Falta la contrapartida en «${l.bankText}».` }, { status: 400 });
      if (!l.documentNo) return NextResponse.json({ error: `Falta el nº de documento en «${l.bankText}».` }, { status: 400 });
      if (!Number.isFinite(l.bankAmount) || Math.abs(l.bankAmount) < 0.005) {
        return NextResponse.json({ error: `El importe debe ser distinto de 0 en «${l.bankText}».` }, { status: 400 });
      }
    }

    const ctx = await getBcContext(company);
    // Qué dimensiones son las globales 1 y 2 (solo si alguna línea lleva dimensiones)
    const dimInfo = lines.some((l) => Object.values(l.dims || {}).some(Boolean)) ? (await getBcDimensions(ctx)).dimensions : [];
    const dimensionsOf = (l: Line): JournalLineToCreate['dimensions'] =>
      Object.entries(l.dims || {})
        .filter(([, value]) => value)
        .map(([code, value]) => {
          const d = dimInfo.find((x) => x.code === code);
          return { code, value, ...(d?.isGlobal1 ? { global: 1 as const } : d?.isGlobal2 ? { global: 2 as const } : {}) };
        });
    const results: Array<{
      movementId: string;
      splitId?: string;
      ok: boolean;
      lineNumber?: number;
      documentType?: string;
      appliedDocType?: string;
      appliedDocNo?: string;
      error?: string;
      warning?: string;
    }> = [];
    for (const l of lines) {
      try {
        const r = await createJournalLine(ctx, journalId, bankNo, { ...l, dimensions: dimensionsOf(l) }, journalMeta);
        results.push({
          movementId: l.movementId,
          splitId: l.splitId,
          ok: true,
          lineNumber: r.lineNumber,
          documentType: r.documentType,
          appliedDocType: r.appliedDocType,
          appliedDocNo: r.appliedDocNo,
          warning: r.appliedWarning,
        });
      } catch (e: any) {
        results.push({ movementId: l.movementId, splitId: l.splitId, ok: false, error: e?.message || String(e) });
      }
    }

    const sent = lines.filter((l) =>
      results.find((r) => r.movementId === l.movementId && (l.splitId ? r.splitId === l.splitId : !r.splitId))?.ok
    );
    const singleSent = sent.filter((l) => !l.isSplit);
    if (singleSent.length) {
      const key = `bank_rules:${ctx.tenantId}:${ctx.companyName}`;
      const rules = await readSetting<LearnedRule[]>(key, []);
      await writeSetting(
        key,
        learnRules(
          rules,
          singleSent.map((l) => ({ bankNo, text: l.bankText, amount: l.bankAmount, counter: { type: l.counter.type, no: l.counter.no }, description: l.description, confirmed: true, date: l.date }))
        )
      );
    }
    if (sent.length) {
      const journalLabel = journalMeta?.kind === 'payment' ? 'Diario de pagos' : 'General Journal';
      await logAction('Extractos bancarios', `${sent.length} línea(s) del banco ${bankNo} enviadas al ${journalLabel}`, ctx.companyName);
    }

    const ok = results.filter((r) => r.ok).length;
    return NextResponse.json({ ok, failed: results.length - ok, results });
  } catch (e: any) {
    console.error('[bank/send]', e);
    return NextResponse.json({ error: e?.message || 'Error enviando al diario' }, { status: 500 });
  }
}
