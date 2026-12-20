import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { readSetting, writeSetting } from '@/lib/cache';
import { logAction } from '@/lib/logger';
import type { ClosedMovement, RejectedMatch } from '@/lib/bank/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type InputMovement = {
  id: string;
  date: string;
  amount: number;
  description: string;
  entryNos?: number[]; // «reject»: los apuntes de BC con los que se había casado
};

const MAX_CLOSED = 5000;

// Marca movimientos pendientes como cerrados/cuadrados (para sacarlos de «Por registrar» sin enviarlos a BC)
// o los devuelve a pendientes. Con «reject», lo que la app había dado por registrado en BC por error pasa a
// pendiente y no se vuelve a casar con esos mismos apuntes (sí con otros: p. ej. cuando ya se ha registrado).
export async function POST(req: NextRequest) {
  try {
    const { company, bankNo, action, movements, note } = (await req.json()) as {
      company?: string;
      bankNo: string;
      action: 'close' | 'reopen' | 'reject';
      movements: InputMovement[];
      note?: string;
    };
    if (!bankNo) return NextResponse.json({ error: 'Falta la cuenta bancaria.' }, { status: 400 });
    if (!Array.isArray(movements) || !movements.length) {
      return NextResponse.json({ error: 'No se ha indicado ningún movimiento.' }, { status: 400 });
    }
    if (action !== 'close' && action !== 'reopen' && action !== 'reject') {
      return NextResponse.json({ error: 'Acción no válida.' }, { status: 400 });
    }

    const ctx = await getBcContext(company);
    if (action === 'reject') {
      const rejectedKey = `bank_rejected:${ctx.tenantId}:${ctx.companyName}:${bankNo}`;
      const before = (await readSetting<RejectedMatch[]>(rejectedKey, [])).filter((r) => r?.id && Array.isArray(r.entryNos));
      const byMovement = new Map(before.map((r) => [r.id, r]));
      for (const m of movements) {
        if (!m?.id || !m.entryNos?.length) continue;
        const entryNos = [...new Set([...(byMovement.get(m.id)?.entryNos || []), ...m.entryNos])];
        byMovement.delete(m.id); // al final: los más recientes son los que se conservan
        byMovement.set(m.id, { id: m.id, entryNos });
      }
      await writeSetting(rejectedKey, [...byMovement.values()].slice(-MAX_CLOSED));
      await logAction('Extractos bancarios', `${movements.length} movimiento(s) del banco ${bankNo} marcados como no registrados en BC`, ctx.companyName);
      return NextResponse.json({ ok: true, count: movements.length });
    }
    const key = `bank_closed:${ctx.tenantId}:${ctx.companyName}:${bankNo}`;
    const existing = await readSetting<ClosedMovement[]>(key, []);
    const byId = new Map<string, ClosedMovement>(existing.map((c) => [c.id, c]));
    const now = new Date().toISOString();

    if (action === 'close') {
      for (const m of movements) {
        if (!m?.id) continue;
        byId.set(m.id, {
          id: m.id,
          date: m.date,
          amount: m.amount,
          description: m.description,
          closedAt: now,
          note: note?.trim() || 'Cuadrada manualmente',
        });
      }
    } else {
      for (const m of movements) {
        if (!m?.id) continue;
        byId.delete(m.id);
      }
    }

    const updated = [...byId.values()]
      .sort((a, b) => b.closedAt.localeCompare(a.closedAt))
      .slice(0, MAX_CLOSED);
    await writeSetting(key, updated);

    await logAction(
      'Extractos bancarios',
      action === 'close'
        ? `${movements.length} movimiento(s) del banco ${bankNo} marcados como cuadrados/cerrados`
        : `${movements.length} movimiento(s) del banco ${bankNo} devueltos a pendientes`,
      ctx.companyName
    );

    return NextResponse.json({ ok: true, count: movements.length, closedAt: now });
  } catch (e: any) {
    console.error('[bank/close]', e);
    return NextResponse.json({ error: e?.message || 'Error actualizando movimientos cerrados' }, { status: 500 });
  }
}
