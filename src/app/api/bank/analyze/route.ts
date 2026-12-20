import { NextRequest, NextResponse } from 'next/server';
import { getBcContext, type BcContext } from '@/lib/bcClient';
import { cached, HOUR, readSetting, writeSetting } from '@/lib/cache';
import { parseStatements } from '@/lib/bank/parse';
import { fetchBankEntries, getAppliedByTxn, getBankAccounts, getJournalBankLines, getOpenDocs, getParties, type JournalMeta } from '@/lib/bank/bc';
import {
  matchRegistered,
  Suggester,
  splitNote,
  subsetSum,
  learnRules,
  buildProfiles,
  fillTemplate,
  templateFor,
  openDocKey,
  normText,
  type PartyProfile,
  type AnalyzedMovement,
  type AppliedInfo,
  type ClosedMovement,
  type HistoryEntry,
  type LearnedRule,
  type RejectedMatch,
} from '@/lib/bank/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const shift = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const HISTORY_MONTHS = 24;

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const company = (form.get('company') as string) || undefined;
    const bankNo = String(form.get('bankNo') || '');
    const journalId = String(form.get('journalId') || '');
    const journalKind = (String(form.get('journalKind') || '') || undefined) as JournalMeta['kind'];
    const journalTemplateName = String(form.get('journalTemplateName') || '') || undefined;
    const journalBatchCode = String(form.get('journalBatchCode') || '') || undefined;
    const journalMeta: JournalMeta | undefined = journalKind ? { kind: journalKind, templateName: journalTemplateName, batchCode: journalBatchCode } : undefined;
    const refresh = form.get('refresh') === 'true';
    const learnFrom = String(form.get('learnFrom') || '') || undefined;
    const files = form.getAll('files').filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
    if (!bankNo) return NextResponse.json({ error: 'Selecciona primero la cuenta bancaria.' }, { status: 400 });
    if (!files.length) return NextResponse.json({ error: 'No se ha subido ningún extracto.' }, { status: 400 });

    // 1. Leer los extractos
    const parsed = parseStatements(await Promise.all(files.map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) }))));
    if (!parsed.movements.length) {
      const why = parsed.files.map((f) => `${f.name}: ${f.error || 'sin movimientos'}`).join(' · ');
      return NextResponse.json({ error: `No se ha encontrado ningún movimiento. ${why}` }, { status: 400 });
    }
    const minDate = parsed.movements[0].date;
    const maxDate = parsed.movements[parsed.movements.length - 1].date;

    // 2. Datos de BC: histórico para aprender (en caché) y datos frescos del periodo
    const ctx = await getBcContext(company);
    const historyFrom = shift(minDate, -HISTORY_MONTHS * 30);
    const learnData = (c: BcContext) =>
      cached(
        `bank:learn:v5:${c.tenantId}:${c.companyName}:${historyFrom.slice(0, 7)}`,
        2 * HOUR,
        async () => {
          const today = new Date().toISOString().slice(0, 10);
          const [{ entries }, { parties, glAccounts }, applied] = await Promise.all([
            fetchBankEntries(c, { from: historyFrom }),
            getParties(c),
            getAppliedByTxn(c, historyFrom, today).catch(() => new Map<number, AppliedInfo[]>()),
          ]);
          // Cómo liquida cada proveedor/cliente lo que se registra desde el banco
          const txns = new Set(entries.map((e) => e.transactionNo));
          const profiles: Record<string, PartyProfile> = buildProfiles([...applied.entries()].filter(([t]) => txns.has(t)).flatMap(([, l]) => l));
          return { entries, parties, glAccounts, profiles, fetchedAt: new Date().toISOString() };
        },
        refresh
      );
    // Otra empresa del mismo BC de la que aprender (útil si esta aún no tiene histórico)
    const lfCtx = learnFrom && learnFrom !== company ? await getBcContext(learnFrom).catch(() => null) : null;
    // getBcContext cae en otra empresa si no encuentra el nombre: solo se usa si es exactamente la pedida
    const learnFromCtx = lfCtx && lfCtx.companyName.toLowerCase() === learnFrom!.toLowerCase() ? lfCtx : null;
    const [learn, fresh, journal, openDocs, banks, rules, other, appliedByTxn, closedList, rejected] = await Promise.all([
      learnData(ctx),
      fetchBankEntries(ctx, { from: shift(minDate, -31), to: shift(maxDate, 45), bankNo }),
      journalId ? getJournalBankLines(ctx, journalId, bankNo, journalMeta) : Promise.resolve([]),
      getOpenDocs(ctx),
      getBankAccounts(ctx),
      readSetting<LearnedRule[]>(`bank_rules:${ctx.tenantId}:${ctx.companyName}`, []),
      learnFromCtx && learnFromCtx.companyId !== ctx.companyId ? learnData(learnFromCtx) : Promise.resolve(null),
      getAppliedByTxn(ctx, shift(minDate, -31), shift(maxDate, 45)).catch(() => new Map<number, AppliedInfo[]>()),
      readSetting<ClosedMovement[]>(`bank_closed:${ctx.tenantId}:${ctx.companyName}:${bankNo}`, []),
      readSetting<RejectedMatch[]>(`bank_rejected:${ctx.tenantId}:${ctx.companyName}:${bankNo}`, []),
    ]);
    const closedById = new Map<string, ClosedMovement>(closedList.map((c) => [c.id, c]));

    const bank = banks.find((b) => b.number === bankNo);
    if (!bank) return NextResponse.json({ error: `La cuenta bancaria ${bankNo} no existe en ${ctx.companyName}.` }, { status: 400 });

    // El histórico en caché se completa con lo recién leído del periodo
    const freshIds = new Set(fresh.entries.map((e) => e.entryNo));
    const history: HistoryEntry[] = [...learn.entries.filter((e) => !freshIds.has(e.entryNo)), ...fresh.entries];
    // De la otra empresa solo sirven las contrapartidas que también existen aquí: cuentas
    // contables del plan de cuentas y bancos con el mismo código (proveedores y clientes son otros)
    let foreignUsed = 0;
    if (other && learnFromCtx) {
      const gl = new Set(learn.glAccounts.map((a) => a.no));
      const bankNos = new Set(banks.map((b) => b.number));
      for (const e of other.entries) {
        const c = e.counter;
        if (!c || e.reversed) continue;
        const ok = (c.type === 'G/L Account' && gl.has(c.no)) || (c.type === 'Bank Account' && bankNos.has(c.no));
        if (!ok) continue;
        history.push({ ...e, entryNo: -1 - foreignUsed, counter: { type: c.type, no: c.no }, fromCompany: learnFromCtx.companyName });
        foreignUsed++;
      }
    }

    // 3. ¿Qué está ya en BC o en el diario?
    const matches = matchRegistered(parsed.movements, fresh.entries, journal, undefined, rejected.filter((r) => r?.id && Array.isArray(r.entryNos)));
    const entryById = new Map(fresh.entries.map((e) => [e.entryNo, e]));
    const pairs = parsed.movements
      .filter((m) => matches.get(m.id)?.kind === 'registrado' && !matches.get(m.id)?.group)
      .map((m) => ({ movement: m, entry: entryById.get(matches.get(m.id)!.entryNo!)! }))
      .filter((p) => p.entry);

    // Pendientes que se anulan entre sí (p. ej. un recibo y su devolución): se emparejan de uno en
    // uno (el primero con el siguiente de importe opuesto en 10 días)
    const pendingList = parsed.movements.filter((m) => !matches.has(m.id) && !closedById.has(m.id));
    const offsetOf = new Map<string, (typeof pendingList)[number]>();
    for (const m of pendingList) {
      if (offsetOf.has(m.id)) continue;
      const o = pendingList.find(
        (x) =>
          x.id !== m.id &&
          !offsetOf.has(x.id) &&
          Math.round((x.amount + m.amount) * 100) === 0 &&
          Math.abs(Date.parse(x.date) - Date.parse(m.date)) <= 10 * 86400000
      );
      if (o) {
        offsetOf.set(m.id, o);
        offsetOf.set(o.id, m);
      }
    }
    const offsetNote = (m: (typeof pendingList)[number]) => {
      const o = offsetOf.get(m.id);
      return o
        ? `Se anula con el movimiento del ${o.date.split('-').reverse().join('/')} (${o.amount.toLocaleString('es-ES', { minimumFractionDigits: 2 })} · «${o.description.slice(0, 50)}»): van a la misma cuenta para que se compensen; quizá no haga falta registrar ninguno de los dos.`
        : undefined;
    };

    // 4. Sugerencias para lo pendiente
    // Se liquidan facturas, abonos, pagos y reembolsos (una devolución liquida el pago que devuelve);
    // no los movimientos sin tipo de documento
    const liquidable = openDocs.filter((d) => /invoice|credit|payment|refund|factura|abono|pago|reembolso/i.test(d.documentType));
    // Qué liquidó en BC cada movimiento ya registrado
    const entryOf = new Map(fresh.entries.map((e) => [e.entryNo, e]));
    const cents = (n: number) => Math.round(n * 100);
    const appliedFor = (entryNos: number[]) => {
      const own = entryNos.map((n) => entryOf.get(n)).filter((e): e is HistoryEntry => Boolean(e));
      const txns = [...new Set(own.map((e) => e.transactionNo).filter((t): t is number => t != null))];
      const list = txns.flatMap((t) => appliedByTxn.get(t) || []);
      if (!list.length) return undefined;
      // Una remesa son varios movimientos de banco en una misma transacción: a cada uno le tocan
      // los cobros/pagos que suman su importe
      const target = -cents(own.reduce((s, e) => s + e.amount, 0));
      if (cents(list.reduce((s, a) => s + a.amount, 0)) === target) return list;
      const sub = list.length <= 30 ? subsetSum(list.map((a) => cents(a.amount)), target, 1, Math.min(list.length, 12)) : null;
      // Si no cuadra al céntimo (p. ej. comisiones de la remesa), se muestra el asiento entero
      return sub ? sub.map((i) => list[i]) : list.map((a) => ({ ...a, batch: true }));
    };
    const profiles = learn.profiles || {};
    const suggester = new Suggester({ bankNo, history, rules, parties: learn.parties, openDocs: liquidable, pairs, glAccounts: learn.glAccounts, profiles });

    // Reserva 1 a 1 de facturas abiertas para que dos movimientos iguales del mismo extracto
    // (p. ej. dos cobros de 10 € del mismo cliente con 2 facturas abiertas) no liquiden la misma factura en BC.
    const openDocMap = new Map(liquidable.map((d) => [openDocKey(d), d]));
    const usedDocs = new Set<string>();
    for (const jl of journal) {
      if (jl.counter && jl.appliesTo && (jl.counter.type === 'Vendor' || jl.counter.type === 'Customer')) {
        const k = openDocKey({ partyType: jl.counter.type, partyNo: jl.counter.no, ...jl.appliesTo });
        const d = openDocMap.get(k);
        if (d && Math.abs(Math.abs(d.remaining) - Math.abs(jl.bankAmount)) < 0.005) usedDocs.add(k);
      }
    }

    // Priorizar movimientos cuyo concepto menciona explícitamente un nº de factura pendiente
    const mentionsAnyOpenDoc = (m: (typeof parsed.movements)[number]) => {
      const nd = normText(m.description);
      const t = cents(m.amount);
      return liquidable.some((d) => {
        if (cents(d.remaining) !== t) return false;
        const ext = d.externalDocNo ? normText(d.externalDocNo) : '';
        const doc = d.documentNo ? normText(d.documentNo) : '';
        return (ext.length >= 4 && nd.includes(ext)) || (doc.length >= 4 && nd.includes(doc));
      });
    };
    const pendingOrder = parsed.movements
      .map((m, idx) => ({ m, idx, explicit: !matches.has(m.id) && !closedById.has(m.id) && mentionsAnyOpenDoc(m) }))
      .filter((x) => !matches.has(x.m.id) && !closedById.has(x.m.id))
      .sort((a, b) => Number(b.explicit) - Number(a.explicit) || a.idx - b.idx);

    const suggestedById = new Map<string, { suggestion?: ReturnType<Suggester['suggest']>[number]; alternatives: ReturnType<Suggester['suggest']> }>();
    for (const { m } of pendingOrder) {
      const [suggestion, ...alternatives] = suggester.suggest(m, usedDocs);
      suggestedById.set(m.id, { suggestion, alternatives });
      if (suggestion?.appliesTo && (suggestion.counter.type === 'Vendor' || suggestion.counter.type === 'Customer')) {
        const k = openDocKey({ partyType: suggestion.counter.type, partyNo: suggestion.counter.no, ...suggestion.appliesTo });
        const d = openDocMap.get(k);
        if (d && cents(d.remaining) === cents(m.amount)) {
          usedDocs.add(k);
        }
      }
    }

    const movements: AnalyzedMovement[] = parsed.movements.map((m) => {
      const match = matches.get(m.id);
      if (match) {
        const { kind, ...rest } = match;
        const applied = kind === 'registrado' ? appliedFor(rest.entryNos || (rest.entryNo ? [rest.entryNo] : [])) : undefined;
        return { ...m, status: kind, match: { ...rest, applied, counter: rest.counter && { ...rest.counter, name: suggester.nameOf(rest.counter) } } };
      }
      const closed = closedById.get(m.id);
      if (closed) {
        const [suggestion, ...alternatives] = suggester.suggest(m);
        return { ...m, status: 'cerrado', closed: { closedAt: closed.closedAt, note: closed.note }, suggestion, alternatives };
      }
      const sug = suggestedById.get(m.id);
      return { ...m, status: 'pendiente', suggestion: sug?.suggestion, alternatives: sug?.alternatives || [], note: offsetNote(m) || splitNote(m, history), offsetWith: offsetOf.get(m.id)?.id };
    });
    // Las dos de una pareja que se anula van a la misma cuenta (la del primer movimiento, el
    // original), sin liquidar facturas: así en BC se compensan
    for (const m of movements) {
      const o = m.offsetWith ? movements.find((x) => x.id === m.offsetWith) : undefined;
      if (!o || m.date > o.date || (m.date === o.date && m.id > o.id)) continue;
      const base = m.suggestion || o.suggestion;
      if (!base) continue;
      const counter = base.counter;
      m.suggestion = { ...base, appliesTo: undefined, description: m.suggestion?.description || m.description.slice(0, 100) };
      o.suggestion = {
        ...base,
        counter,
        appliesTo: undefined,
        description: `ANUL. ${m.suggestion.description}`.slice(0, 100),
        reason: `Misma cuenta que el movimiento del ${m.date.split('-').reverse().join('/')} al que anula`,
      };
    }

    // Lo que está en BC en esas fechas pero no aparece en el extracto (para revisar)
    const usedEntries = new Set([...matches.values()].flatMap((x) => x.entryNos || (x.entryNo ? [x.entryNo] : [])));
    const bcOnly = fresh.entries
      .filter((e) => !usedEntries.has(e.entryNo) && !e.reversed && e.date >= minDate && e.date <= maxDate)
      .map((e) => ({ entryNo: e.entryNo, date: e.date, documentNo: e.documentNo, description: e.description, amount: e.amount }));

    // 5. Aprender de los pares extracto ↔ BC para la próxima vez
    if (pairs.length) {
      const updated = learnRules(
        rules,
        pairs
          .filter((p) => p.entry.counter)
          .map((p) => ({ bankNo, text: p.movement.description, amount: p.movement.amount, counter: p.entry.counter!, description: p.entry.description, confirmed: false, date: p.movement.date, ref: `bc:${p.entry.entryNo}` }))
      );
      await writeSetting(`bank_rules:${ctx.tenantId}:${ctx.companyName}`, updated);
    }

    const warnings: string[] = [];
    if (parsed.iban && bank.iban && parsed.iban !== bank.iban) {
      const other = banks.find((b) => b.iban && b.iban === parsed.iban);
      warnings.push(
        other
          ? `El extracto es de la cuenta ${parsed.iban}, que en BC es ${other.number} (${other.name}), no ${bank.number}.`
          : `El IBAN del extracto (${parsed.iban}) no coincide con el de ${bank.number} en BC (${bank.iban}).`
      );
    }
    for (const f of parsed.files) if (f.error) warnings.push(`${f.name}: ${f.error}`);

    const count = (s: string) => movements.filter((m) => m.status === s).length;
    const withCounter = history.filter((h) => h.counter).length;
    return NextResponse.json({
      company: ctx.companyName,
      bank,
      iban: parsed.iban,
      period: { from: minDate, to: maxDate },
      files: parsed.files,
      duplicatesRemoved: parsed.duplicatesRemoved,
      warnings,
      counts: { total: movements.length, registrado: count('registrado'), en_diario: count('en_diario'), pendiente: count('pendiente'), cerrado: count('cerrado') },
      learning: {
        historyCount: history.length - foreignUsed,
        learnFrom: learnFromCtx && other ? learnFromCtx.companyName : undefined,
        foreignCount: foreignUsed,
        withCounter: withCounter - foreignUsed,
        from: historyFrom,
        fetchedAt: learn.fetchedAt,
        rules: rules.length,
        rulesConfirmed: rules.filter((r) => r.confirmed).length,
        pairs: pairs.length,
        appliedProfiles: Object.keys(profiles).filter((k) => !k.endsWith('|*')).length,
        openDocs: openDocs.length,
        vendors: learn.parties.filter((p) => p.type === 'Vendor').length,
        customers: learn.parties.filter((p) => p.type === 'Customer').length,
      },
      movements,
      bcOnly,
      // Facturas pendientes (proveedores y clientes) para elegir cuál liquida cada línea
      openDocs: liquidable.map((d) => {
        const tpl = templateFor(profiles, d.partyType, d.partyNo);
        return { partyType: d.partyType, partyNo: d.partyNo, documentType: d.documentType, documentNo: d.documentNo, externalDocNo: d.externalDocNo, date: d.date, remaining: d.remaining, applyDescription: (tpl && fillTemplate(tpl, d)) || undefined };
      }),
      options: {
        glAccounts: learn.glAccounts,
        vendors: learn.parties.filter((p) => p.type === 'Vendor').map((p) => ({ no: p.no, name: p.name })),
        customers: learn.parties.filter((p) => p.type === 'Customer').map((p) => ({ no: p.no, name: p.name })),
        banks: banks.filter((b) => b.number !== bankNo).map((b) => ({ no: b.number, name: b.name })),
        employees: learn.parties.filter((p) => p.type === 'Employee').map((p) => ({ no: p.no, name: p.name })),
      },
    });
  } catch (e: any) {
    console.error('[bank/analyze]', e);
    return NextResponse.json({ error: e?.message || 'Error analizando el extracto' }, { status: 500 });
  }
}
