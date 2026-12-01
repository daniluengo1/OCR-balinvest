// Lectura en BC de lo necesario para conciliar y aprender, y escritura de líneas en el General Journal
import { bcFetchAll, odataUrl, type BcContext } from '@/lib/bcClient';
import { bcRequest } from '@/lib/bcWrite';
import type { AppliedInfo, Counterpart, CounterType, HistoryEntry, JournalLineInfo, OpenDoc, Party } from './engine';

export interface BankAccountInfo {
  number: string;
  name: string;
  iban: string;
  currencyCode: string;
  entries?: number; // movimientos registrados en BC (para distinguir las cuentas que no se usan)
  lastDate?: string;
}

export interface JournalInfo {
  id: string;
  code: string;
  name: string;
  // Contrapartida por defecto de la sección (Bal. Account): la sección «del banco» tiene el banco
  balAccountType?: string;
  balAccountNumber?: string;
}

export interface GlAccountInfo {
  no: string;
  name: string;
}

// La API v2 devuelve los enums codificados: «G_x002F_L_x0020_Account» → «G/L Account»
const enumName = (s: unknown) => String(s ?? '').replace(/_x([0-9a-f]{4})_/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

const isoMinus =(date: string, days: number) => new Date(Date.parse(date) - days * 86400000).toISOString().slice(0, 10);
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function tryFetch<T = any>(url: string, token: string): Promise<T[] | null> {
  try {
    return await bcFetchAll(url, token);
  } catch (e: any) {
    console.warn('[bank] consulta BC no disponible:', url.split('?')[0].split('/').pop(), e?.message?.slice(0, 160));
    return null;
  }
}

export async function getBankAccounts(ctx: BcContext): Promise<BankAccountInfo[]> {
  const rows = await bcFetchAll(`${ctx.apiBase}/bankAccounts`, ctx.token);
  return rows
    .map((b: any) => ({ number: b.number, name: b.displayName || b.number, iban: (b.iban || '').replace(/\s+/g, ''), currencyCode: b.currencyCode || 'EUR' }))
    .sort((a, b) => a.number.localeCompare(b.number));
}

// Cuántos movimientos tiene cada banco en BC y la fecha del último (un número por banco, sin descargarlos)
export async function withBankUsage(ctx: BcContext, banks: BankAccountInfo[]): Promise<BankAccountInfo[]> {
  await Promise.all(
    banks.map(async (b) => {
      try {
        // BankAccountLedgerEntries es una «query» de BC: no admite $orderby. Se pide el recuento y
        // luego el último registro (van por nº de movimiento, así que es el más reciente)
        const get = async (params: Record<string, string>) => {
          const url = odataUrl(`${ctx.odataCompanyBase}/BankAccountLedgerEntries`, { $filter: `Bank_Account_No eq ${q(b.number)}`, $select: 'Posting_Date', ...params });
          const res = await fetch(url, { headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' }, cache: 'no-store' });
          return res.ok ? res.json() : null;
        };
        const first = await get({ $top: '1', $count: 'true' });
        if (!first) return;
        b.entries = Number(first['@odata.count']) || 0;
        if (b.entries > 0) {
          const last = await get({ $skip: String(b.entries - 1), $top: '1' });
          const d = last?.value?.[0]?.Posting_Date || first.value?.[0]?.Posting_Date;
          b.lastDate = d ? String(d).slice(0, 10) : undefined;
        }
      } catch {
        // sin dato: se muestra sin el recuento
      }
    })
  );
  // Primero las que se usan; si no hay dato, se deja el orden de BC
  return [...banks].sort((a, b) => Number((b.entries ?? 1) > 0) - Number((a.entries ?? 1) > 0) || a.number.localeCompare(b.number));
}

// Secciones (batches) del diario general. La API v2 no trae su contrapartida; la página de
// workflow de BC sí (mismo id), así se sabe cuál es la sección de cada banco.
export async function getJournals(ctx: BcContext): Promise<JournalInfo[]> {
  const [rows, wf] = await Promise.all([
    bcFetchAll(`${ctx.apiBase}/journals`, ctx.token),
    tryFetch(odataUrl(`${ctx.odataCompanyBase}/workflowGenJournalBatches`, { $select: 'id,balAccountType,balAccountNumber' }), ctx.token),
  ]);
  const bal = new Map<string, any>((wf || []).map((b: any) => [String(b.id).toLowerCase(), b]));
  return rows.map((j: any) => {
    const b = bal.get(String(j.id).toLowerCase());
    return {
      id: j.id,
      code: j.code,
      name: j.displayName || j.code,
      balAccountType: b?.balAccountNumber ? enumName(b.balAccountType) : undefined,
      balAccountNumber: b?.balAccountNumber || undefined,
    };
  });
}

/** Sección del diario general para un banco (código = nº del banco, contrapartida = el banco). */
export async function createBankBatch(ctx: BcContext, bank: { number: string; name: string }): Promise<JournalInfo> {
  const code = bank.number.slice(0, 10).toUpperCase();
  const existing = (await getJournals(ctx)).find((j) => j.code.toUpperCase() === code);
  if (existing) return existing;
  const created = await bcRequest('POST', `${ctx.apiBase}/journals`, ctx.token, { code, displayName: `Extractes ${bank.name}`.slice(0, 100) });
  let balOk = true;
  try {
    await bcRequest('PATCH', `${ctx.odataCompanyBase}/workflowGenJournalBatches(${created.id})`, ctx.token, {
      balAccountType: 'Bank Account',
      balAccountNumber: bank.number,
    });
  } catch (e) {
    // Sin la contrapartida en la sección también sirve: cada línea ya lleva el banco
    balOk = false;
    console.warn('[bank] sección creada sin contrapartida:', e instanceof Error ? e.message : e);
  }
  return { id: created.id, code: created.code, name: created.displayName || code, ...(balOk ? { balAccountType: 'Bank Account', balAccountNumber: bank.number } : {}) };
}

// Movimientos de banco registrados, con su descripción y contrapartida
export async function fetchBankEntries(
  ctx: BcContext,
  opts: { from: string; to?: string; bankNo?: string }
): Promise<{ entries: HistoryEntry[]; glRows: number }> {
  const parts = [`Posting_Date ge ${opts.from}`];
  if (opts.to) parts.push(`Posting_Date le ${opts.to}`);
  if (opts.bankNo) parts.push(`Bank_Account_No eq ${q(opts.bankNo)}`);
  const filter = parts.join(' and ');

  const [ble, movs] = await Promise.all([
    tryFetch(odataUrl(`${ctx.odataCompanyBase}/BankAccountLedgerEntries`, {
      $filter: filter,
      $select: 'Entry_No,Transaction_No,Bank_Account_No,Posting_Date,Document_No,Amount,Source_Code',
    }), ctx.token),
    // Página «Movs. bancos» publicada para Excel: trae descripción y contrapartida
    tryFetch(odataUrl(`${ctx.odataCompanyBase}/Movs_bancos_Excel`, {
      $filter: filter,
      $select: 'Entry_No,Description,Bal_Account_Type,Bal_Account_No,Reversed',
    }), ctx.token),
  ]);
  if (!ble) throw new Error('No se pueden leer los movimientos de banco de BC (BankAccountLedgerEntries).');
  const extra = new Map<number, any>((movs || []).map((m: any) => [m.Entry_No, m]));

  // Apuntes contables de las mismas transacciones para saber la contrapartida
  const sourceCodes = [...new Set(ble.map((b: any) => b.Source_Code || ''))];
  const glFilter = [`Posting_Date ge ${isoMinus(opts.from, 0)}`];
  if (opts.to) glFilter.push(`Posting_Date le ${opts.to}`);
  if (sourceCodes.length && sourceCodes.length <= 12) glFilter.push(`(${sourceCodes.map((c) => `Source_Code eq ${q(c)}`).join(' or ')})`);
  let gl = await tryFetch(odataUrl(`${ctx.odataCompanyBase}/Movs_contabilidad_Excel`, {
    $filter: glFilter.join(' and '),
    $select: 'Transaction_No,G_L_Account_No,G_L_Account_Name,Description,Amount,Source_Type,Source_No',
  }), ctx.token);
  if (!gl) {
    gl = (await tryFetch(odataUrl(`${ctx.odataCompanyBase}/G_LEntries`, {
      $filter: glFilter.join(' and '),
      $select: 'Transaction_No,G_L_Account_No,G_L_Account_Name,Amount',
    }), ctx.token)) || [];
  }

  const byTxn = new Map<number, any[]>();
  for (const g of gl) {
    if (!byTxn.has(g.Transaction_No)) byTxn.set(g.Transaction_No, []);
    byTxn.get(g.Transaction_No)!.push(g);
  }
  const bankTxn = new Map<number, any[]>();
  for (const b of ble) {
    if (!bankTxn.has(b.Transaction_No)) bankTxn.set(b.Transaction_No, []);
    bankTxn.get(b.Transaction_No)!.push(b);
  }
  // Cuentas contables de los bancos (para no tomarlas como contrapartida)
  const bankGl = new Set<string>();
  for (const g of gl) if (g.Source_Type === 'Bank Account') bankGl.add(g.G_L_Account_No);

  const entries: HistoryEntry[] = ble.map((b: any) => {
    const x = extra.get(b.Entry_No);
    const amount = Number(b.Amount) || 0;
    const rows = byTxn.get(b.Transaction_No) || [];
    let description = x?.Description || '';
    if (!description) {
      const own = rows.find((g) => g.Source_Type === 'Bank Account' && g.Source_No === b.Bank_Account_No && Math.abs(g.Amount - amount) < 0.005);
      description = own?.Description || b.Document_No || '';
    }
    let counter: Counterpart | undefined;
    let splitCount: number | undefined;
    if (x?.Bal_Account_No) {
      counter = { type: enumName(x.Bal_Account_Type) as CounterType, no: x.Bal_Account_No };
    } else {
      const res = counterFromTxn(rows, b, bankGl, (bankTxn.get(b.Transaction_No) || []).length);
      counter = res.counter;
      splitCount = res.splitCount;
    }
    return {
      entryNo: b.Entry_No,
      transactionNo: b.Transaction_No,
      bankNo: b.Bank_Account_No,
      date: String(b.Posting_Date).slice(0, 10),
      documentNo: b.Document_No || '',
      description,
      amount,
      counter,
      splitCount,
      reversed: Boolean(x?.Reversed),
    };
  });
  return { entries, glRows: gl.length };
}

function counterFromTxn(rows: any[], bank: any, bankGl: Set<string>, banksInTxn: number): { counter?: Counterpart; splitCount?: number } {
  const amount = Number(bank.Amount) || 0;
  const others = rows.filter(
    (g) => !(g.Source_Type === 'Bank Account' && g.Source_No === bank.Bank_Account_No) && !(bankGl.has(g.G_L_Account_No) && g.Source_Type !== 'Bank Account')
  );
  const keyOf = (g: any): Counterpart =>
    ['Vendor', 'Customer', 'Employee', 'Bank Account', 'Fixed Asset'].includes(g.Source_Type) && g.Source_No
      ? { type: g.Source_Type, no: g.Source_No }
      : { type: 'G/L Account', no: g.G_L_Account_No, name: g.G_L_Account_Name };
  // 1) Apunte con el importe exacto opuesto
  const exact = others.filter((g) => Math.abs(Number(g.Amount) + amount) < 0.005);
  if (exact.length >= 1) {
    const keys = new Set(exact.map((g) => JSON.stringify([keyOf(g).type, keyOf(g).no])));
    if (keys.size === 1) return { counter: keyOf(exact[0]) };
  }
  // 2) Repartido: se agrupa por contrapartida
  const opp = others.filter((g) => Math.sign(Number(g.Amount)) === -Math.sign(amount));
  const sums = new Map<string, { c: Counterpart; total: number }>();
  for (const g of opp) {
    const c = keyOf(g);
    const k = `${c.type}|${c.no}`;
    const s = sums.get(k) || { c, total: 0 };
    s.total += Math.abs(Number(g.Amount));
    sums.set(k, s);
  }
  if (!sums.size) return {};
  const list = [...sums.values()].sort((a, b) => b.total - a.total);
  if (list.length === 1 && banksInTxn === 1) return { counter: list[0].c };
  const share = list[0].total / (list.reduce((s, x) => s + x.total, 0) || 1);
  if (banksInTxn === 1 && share >= 0.8) return { counter: list[0].c, splitCount: list.length };
  return { splitCount: list.length };
}

// Líneas del diario sin registrar que mueven el banco elegido
export async function getJournalBankLines(ctx: BcContext, journalId: string, bankNo: string): Promise<JournalLineInfo[]> {
  const rows = (await tryFetch(`${ctx.apiBase}/journals(${journalId})/journalLines`, ctx.token)) || [];
  const out: JournalLineInfo[] = [];
  for (const l of rows) {
    const amount = Number(l.amount) || 0;
    const accType = enumName(l.accountType);
    const balType = enumName(l.balanceAccountType);
    let bankAmount: number | null = null;
    let counter: Counterpart | undefined;
    if (accType === 'Bank Account' && l.accountNumber === bankNo) {
      bankAmount = amount;
      if (l.balancingAccountNumber) counter = { type: balType as CounterType, no: l.balancingAccountNumber };
    } else if (balType === 'Bank Account' && l.balancingAccountNumber === bankNo) {
      bankAmount = -amount;
      counter = { type: accType as CounterType, no: l.accountNumber };
    }
    if (bankAmount == null) continue;
    out.push({ id: l.id, date: l.postingDate, documentNo: l.documentNumber || '', description: l.description || '', bankAmount, counter });
  }
  return out;
}

export async function getOpenDocs(ctx: BcContext): Promise<OpenDoc[]> {
  const [ven, cus] = await Promise.all([
    (async () =>
      (await tryFetch(odataUrl(`${ctx.odataCompanyBase}/Movs_proveedores_Excel`, {
        $filter: 'Open eq true',
        $select: 'Vendor_No,Vendor_Name,Document_Type,Document_No,External_Document_No,Posting_Date,Remaining_Amount',
      }), ctx.token)) ||
      (await tryFetch(odataUrl(`${ctx.odataCompanyBase}/VendorLedgerEntries`, {
        $filter: 'Open eq true',
        $select: 'Vendor_No,Vendor_Name,Document_Type,Document_No,Posting_Date,Remaining_Amount',
      }), ctx.token)) ||
      [])(),
    (async () =>
      (await tryFetch(odataUrl(`${ctx.odataCompanyBase}/Cust_LedgerEntries`, {
        $filter: 'Open eq true',
        $select: 'Customer_No,Customer_Name,Document_Type,Document_No,Posting_Date,Remaining_Amount',
      }), ctx.token)) || [])(),
  ]);
  const docs: OpenDoc[] = [];
  for (const v of ven) {
    docs.push({
      partyType: 'Vendor',
      partyNo: v.Vendor_No,
      partyName: v.Vendor_Name || v.Vendor_No,
      documentType: v.Document_Type,
      documentNo: v.Document_No,
      externalDocNo: v.External_Document_No || undefined,
      date: String(v.Posting_Date).slice(0, 10),
      remaining: Number(v.Remaining_Amount) || 0,
    });
  }
  for (const c of cus) {
    docs.push({
      partyType: 'Customer',
      partyNo: c.Customer_No,
      partyName: c.Customer_Name || c.Customer_No,
      documentType: c.Document_Type,
      documentNo: c.Document_No,
      date: String(c.Posting_Date).slice(0, 10),
      remaining: Number(c.Remaining_Amount) || 0,
    });
  }
  return docs.filter((d) => Math.abs(d.remaining) >= 0.005);
}

// Qué liquidó cada cobro/pago de proveedor o cliente registrado en el periodo, por nº de transacción.
// BC no publica «Cerrado por nº mov.»: se deduce de los movimientos del mismo tercero, de signo
// contrario, que se cerraron el mismo día que el cobro/pago.
export async function getAppliedByTxn(ctx: BcContext, from: string, to: string): Promise<Map<number, AppliedInfo[]>> {
  const sel = 'Entry_No,Transaction_No,Posting_Date,Document_Type,Document_No,External_Document_No,Description,Amount,Remaining_Amount,Open,Closed_at_Date';
  // BC no admite «or» entre campos distintos: registrados en el periodo + cerrados en el periodo
  const read = async (page: string, party: string) => {
    const [posted, closed] = await Promise.all(
      ['Posting_Date', 'Closed_at_Date'].map((f) =>
        tryFetch(odataUrl(`${ctx.odataCompanyBase}/${page}`, { $filter: `${f} ge ${from} and ${f} le ${to}`, $select: `${sel},${party}` }), ctx.token)
      )
    );
    if (!posted) return null;
    const byEntry = new Map<number, any>();
    for (const r of [...posted, ...(closed || [])]) byEntry.set(r.Entry_No, r);
    return [...byEntry.values()];
  };
  const [ven, cus] = await Promise.all([read('Movs_proveedores_Excel', 'Vendor_No'), read('Movs_clientes_Excel', 'Customer_No')]);
  const out = new Map<number, AppliedInfo[]>();
  const add = (rows: any[] | null, partyType: 'Vendor' | 'Customer', key: string) => {
    if (!rows) return;
    const byParty = new Map<string, any[]>();
    for (const r of rows) {
      if (!byParty.has(r[key])) byParty.set(r[key], []);
      byParty.get(r[key])!.push(r);
    }
    for (const r of rows) {
      const posted = String(r.Posting_Date).slice(0, 10);
      if (posted < from || posted > to) continue;
      const amount = Number(r.Amount) || 0;
      const remaining = Number(r.Remaining_Amount) || 0;
      const settled = Math.abs(amount - remaining) >= 0.005;
      // Día en que liquidó: el de cierre si está cerrado; si sigue abierto en parte, el de registro
      const day = r.Open ? posted : String(r.Closed_at_Date).slice(0, 10);
      const docs = settled
        ? (byParty.get(r[key]) || [])
            .filter((o) => o.Entry_No !== r.Entry_No && !o.Open && String(o.Closed_at_Date).slice(0, 10) === day && Math.sign(Number(o.Amount)) === -Math.sign(amount))
            .map((o) => ({
              documentType: o.Document_Type || '',
              documentNo: o.Document_No || '',
              externalDocNo: o.External_Document_No || undefined,
              date: String(o.Posting_Date).slice(0, 10),
              amount: Number(o.Amount) || 0,
              shared: false,
            }))
        : [];
      // Si los documentos suman más que el cobro/pago, se liquidaron junto con otros
      const total = docs.reduce((s, d) => s + Math.abs(d.amount), 0);
      if (total > Math.abs(amount - remaining) + 0.005) for (const d of docs) d.shared = true;
      if (!out.has(r.Transaction_No)) out.set(r.Transaction_No, []);
      out.get(r.Transaction_No)!.push({ partyType, partyNo: r[key], amount, remaining, docs, description: r.Description || undefined });
    }
  };
  add(ven, 'Vendor', 'Vendor_No');
  add(cus, 'Customer', 'Customer_No');
  return out;
}

export async function getParties(ctx: BcContext): Promise<{ parties: Party[]; glAccounts: GlAccountInfo[] }> {
  const [vendors, customers, banks, accounts, employees] = await Promise.all([
    tryFetch(`${ctx.apiBase}/vendors?$select=number,displayName,blocked`, ctx.token),
    tryFetch(`${ctx.apiBase}/customers?$select=number,displayName,blocked`, ctx.token),
    tryFetch(`${ctx.apiBase}/bankAccounts?$select=number,displayName,iban`, ctx.token),
    tryFetch(`${ctx.apiBase}/accounts?$filter=accountType eq 'Posting'&$select=number,displayName,directPosting,blocked`, ctx.token),
    tryFetch(`${ctx.apiBase}/employees?$select=number,displayName`, ctx.token),
  ]);
  const parties: Party[] = [
    ...(vendors || []).map((v: any) => ({ type: 'Vendor' as const, no: v.number, name: v.displayName || v.number })),
    ...(customers || []).map((c: any) => ({ type: 'Customer' as const, no: c.number, name: c.displayName || c.number })),
    ...(banks || []).map((b: any) => ({ type: 'Bank Account' as const, no: b.number, name: b.displayName || b.number, iban: b.iban })),
    ...(employees || []).map((e: any) => ({ type: 'Employee' as const, no: e.number, name: e.displayName || e.number })),
  ];
  const glAccounts = (accounts || [])
    .filter((a: any) => a.directPosting !== false && a.blocked !== true)
    .map((a: any) => ({ no: a.number, name: a.displayName || '' }))
    .sort((a, b) => a.no.localeCompare(b.no, undefined, { numeric: true }));
  return { parties, glAccounts };
}

export interface JournalLineToCreate {
  date: string;
  documentNo: string;
  description: string;
  bankAmount: number; // importe del extracto (efecto en el banco)
  counter: Counterpart;
  appliesTo?: { documentType: string; documentNo: string };
}

// Crea la línea con la contrapartida en «Cuenta» y el banco como «Contrapartida» (no se registra)
export async function createJournalLine(ctx: BcContext, journalId: string, bankNo: string, line: JournalLineToCreate) {
  const created = await bcRequest('POST', `${ctx.apiBase}/journals(${journalId})/journalLines`, ctx.token, {
    accountType: line.counter.type,
    accountNumber: line.counter.no,
    postingDate: line.date,
    documentNumber: line.documentNo.slice(0, 20),
    description: line.description.slice(0, 100),
    amount: Math.round(-line.bankAmount * 100) / 100,
    balanceAccountType: 'Bank Account',
    balancingAccountNumber: bankNo,
  });
  let appliedWarning: string | undefined;
  if (line.appliesTo && created?.id) {
    // La API v2 no tiene «Liq. por nº documento»; se rellena por la página de workflow, que sí lo expone
    try {
      await bcRequest('PATCH', `${ctx.odataCompanyBase}/workflowGenJournalLines(${created.id})`, ctx.token, {
        appliesToDocType: line.appliesTo.documentType,
        appliesToDocNumber: line.appliesTo.documentNo,
      });
    } catch (e: any) {
      appliedWarning = `Línea creada, pero no se pudo liquidar con ${line.appliesTo.documentNo}: ${e?.message || e}`;
    }
  }
  return { id: created?.id as string, lineNumber: created?.lineNumber as number, appliedWarning };
}
