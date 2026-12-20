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
  kind?: 'general' | 'payment';
  templateName?: string;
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

// Secciones (batches) del diario general y del diario de pagos. La API v2 no trae la contrapartida
// de los diarios generales; la página de workflow de BC sí (mismo id), así se sabe cuál es la sección de cada banco.
export async function getJournals(ctx: BcContext): Promise<JournalInfo[]> {
  const [rows, payRows, wf] = await Promise.all([
    bcFetchAll(`${ctx.apiBase}/journals`, ctx.token),
    tryFetch(`${ctx.apiBase}/vendorPaymentJournals`, ctx.token),
    tryFetch(`${ctx.odataCompanyBase}/workflowGenJournalBatches`, ctx.token),
  ]);
  const bal = new Map<string, any>((wf || []).map((b: any) => [String(b.id).toLowerCase(), b]));
  const out: JournalInfo[] = [];
  const seen = new Set<string>();

  for (const j of rows) {
    const idKey = String(j.id).toLowerCase();
    seen.add(idKey);
    const b = bal.get(idKey);
    out.push({
      id: j.id,
      code: j.code,
      name: j.displayName || j.code,
      kind: 'general',
      templateName: b?.journalTemplateName || undefined,
      balAccountType: b?.balAccountNumber ? enumName(b.balAccountType) : undefined,
      balAccountNumber: b?.balAccountNumber || undefined,
    });
  }

  for (const j of payRows || []) {
    const idKey = String(j.id).toLowerCase();
    if (seen.has(idKey)) continue;
    seen.add(idKey);
    const b = bal.get(idKey);
    const balNo = b?.balAccountNumber || j.balancingAccountNumber || undefined;
    out.push({
      id: j.id,
      code: j.code,
      name: j.displayName || j.code,
      kind: 'payment',
      templateName: b?.journalTemplateName || undefined,
      balAccountType: b?.balAccountNumber ? enumName(b.balAccountType) : balNo ? 'Bank Account' : undefined,
      balAccountNumber: balNo,
    });
  }

  return out;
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

export interface JournalMeta {
  kind?: 'general' | 'payment';
  templateName?: string;
  batchCode?: string;
}

// Líneas del diario sin registrar que mueven el banco elegido
export async function getJournalBankLines(ctx: BcContext, journalId: string, bankNo: string, meta?: JournalMeta): Promise<JournalLineInfo[]> {
  let rows: any[] = [];
  if (meta?.kind === 'payment') {
    if (meta.templateName && meta.batchCode) {
      rows =
        (await tryFetch(
          odataUrl(`${ctx.odataCompanyBase}/workflowGenJournalLines`, {
            $filter: `journalTemplateName eq ${q(meta.templateName)} and journalBatchName eq ${q(meta.batchCode)}`,
          }),
          ctx.token
        )) || [];
    }
    if (!rows.length) {
      const vp = (await tryFetch(`${ctx.apiBase}/vendorPaymentJournals(${journalId})/vendorPayments`, ctx.token)) || [];
      return vp.map((l: any) => ({
        id: l.id,
        date: String(l.postingDate || '').slice(0, 10),
        documentNo: l.documentNumber || '',
        description: l.description || '',
        bankAmount: -(Number(l.amount) || 0),
        counter: l.vendorNumber ? { type: 'Vendor' as CounterType, no: l.vendorNumber } : undefined,
      }));
    }
  } else {
    rows = (await tryFetch(`${ctx.apiBase}/journals(${journalId})/journalLines`, ctx.token)) || [];
  }
  const out: JournalLineInfo[] = [];
  for (const l of rows) {
    const amount = Number(l.amount) || 0;
    const accType = enumName(l.accountType);
    const accNo = l.accountNumber || l.accountNo || '';
    const balType = enumName(l.balanceAccountType ?? l.balAccountType ?? l.balancingAccountType);
    const balNo = l.balancingAccountNumber || l.balAccountNumber || l.balAccountNo || '';
    let bankAmount: number | null = null;
    let counter: Counterpart | undefined;
    if (accType === 'Bank Account' && accNo === bankNo) {
      bankAmount = amount;
      if (balNo) counter = { type: balType as CounterType, no: balNo };
    } else if (balType === 'Bank Account' && balNo === bankNo) {
      bankAmount = -amount;
      counter = { type: accType as CounterType, no: accNo };
    }
    if (bankAmount == null) continue;
    const appType = enumName(l.appliesToDocType || '');
    const appNo = String(l.appliesToDocNumber || l.appliesToDocNo || '').trim();
    out.push({
      id: l.id,
      date: String(l.postingDate || '').slice(0, 10),
      documentNo: l.documentNumber || l.documentNo || '',
      description: l.description || '',
      bankAmount,
      counter,
      ...(appNo ? { appliesTo: { documentType: appType || 'Invoice', documentNo: appNo } } : {}),
    });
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
      (await tryFetch(odataUrl(`${ctx.odataCompanyBase}/Movs_clientes_Excel`, {
        $filter: 'Open eq true',
        $select: 'Customer_No,Customer_Name,Document_Type,Document_No,External_Document_No,Posting_Date,Remaining_Amount',
      }), ctx.token)) ||
      (await tryFetch(odataUrl(`${ctx.odataCompanyBase}/Cust_LedgerEntries`, {
        $filter: 'Open eq true',
        $select: 'Customer_No,Customer_Name,Document_Type,Document_No,Posting_Date,Remaining_Amount',
      }), ctx.token)) ||
      [])(),
  ]);
  const docs: OpenDoc[] = [];
  for (const v of ven) {
    docs.push({
      partyType: 'Vendor',
      partyNo: v.Vendor_No,
      partyName: v.Vendor_Name || v.Vendor_No,
      documentType: enumName(v.Document_Type),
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
      documentType: enumName(c.Document_Type),
      documentNo: c.Document_No,
      externalDocNo: c.External_Document_No || undefined,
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
              documentType: enumName(o.Document_Type || ''),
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

async function listODataServiceNames(ctx: BcContext): Promise<string[]> {
  for (const url of [ctx.odataCompanyBase, `${ctx.root}/ODataV4`]) {
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) continue;
      const json: any = await res.json();
      if (Array.isArray(json?.value)) {
        const names = json.value.map((x: any) => String(x?.name || x?.url || '').trim()).filter(Boolean);
        if (names.length > 0) return Array.from(new Set(names));
      }
    } catch {
      // probar siguiente URL
    }
  }
  return [];
}

async function fetchPostingGlAccounts(ctx: BcContext): Promise<GlAccountInfo[]> {
  // Leer en paralelo API v2.0 /accounts para conocer bloqueadas y directPosting (Page 16 OData no expone Blocked)
  const v2Promise = tryFetch(
    `${ctx.apiBase}/accounts?$select=number,displayName,blocked,directPosting`,
    ctx.token
  );

  // 1. OData Chart of Accounts (Page 16): filtra estrictamente Account_Type = 'Posting' (Tipo mov. = Registro)
  // IMPORTANTE: Page 16 NO tiene columna Blocked en OData (incluir Blocked en $filter o $select provoca HTTP 400).
  const tryOdataService = async (svc: string): Promise<GlAccountInfo[] | null> => {
    const base = `${ctx.odataCompanyBase}/${encodeURIComponent(svc)}`;
    const rows =
      (await tryFetch(
        odataUrl(base, {
          $filter: "Account_Type eq 'Posting' and Direct_Posting eq true",
          $select: 'No,Name',
        }),
        ctx.token
      )) ||
      (await tryFetch(
        odataUrl(base, {
          $filter: "Account_Type eq 'Posting'",
          $select: 'No,Name',
        }),
        ctx.token
      ));
    if (!rows || rows.length === 0) return null;
    return rows
      .map((a: any) => ({ no: String(a.No ?? a.no ?? '').trim(), name: String(a.Name ?? a.name ?? '').trim() }))
      .filter((a) => Boolean(a.no));
  };

  const knownServices = [
    'Plan_de_cuentas',
    'Plan_de_cuentas_Excel',
    'Plan_cuentas_Excel',
    'Chart_of_Accounts',
    'Chart_of_Accounts_Excel',
    'Pla_de_comptes',
    'Pla_de_comptes_Excel',
    'G_L_Accounts',
    'GLAccounts',
    'G_L_Account',
  ];

  let odataPosting: GlAccountInfo[] | null = null;
  for (const svc of knownServices) {
    odataPosting = await tryOdataService(svc);
    if (odataPosting && odataPosting.length > 0) break;
  }

  // Si ninguno de los nombres estándar existe, descubrir dinámicamente el servicio de Plan de cuentas en ODataV4
  if (!odataPosting) {
    const knownLower = new Set(knownServices.map((s) => s.toLowerCase()));
    const allServices = await listODataServiceNames(ctx);
    const discovered = allServices.filter(
      (s) =>
        !knownLower.has(s.toLowerCase()) &&
        /plan.*cuent|pla.*compt|chart.*account|g_?l_?account|cuentas.*contab/i.test(s) &&
        !/entry|entries|movs|ledger|budget|presup|categor|subcat|line|linea|schedule|setup|config/i.test(s)
    );
    for (const svc of discovered) {
      odataPosting = await tryOdataService(svc);
      if (odataPosting && odataPosting.length > 0) break;
    }
  }

  const v2Raw = (await v2Promise) || [];
  const blockedSet = new Set<string>();
  const nonDirectSet = new Set<string>();
  for (const a of v2Raw) {
    const no = String(a?.number || '').trim();
    if (!no) continue;
    if (a.blocked === true) blockedSet.add(no);
    if (a.directPosting === false) nonDirectSet.add(no);
  }

  if (odataPosting && odataPosting.length > 0) {
    return odataPosting
      .filter((a) => !blockedSet.has(a.no) && !nonDirectSet.has(a.no))
      .sort((a, b) => a.no.localeCompare(b.no));
  }

  // 2. Fallback API v2.0 (cuando el entorno BC no tiene ningún servicio OData de Plan de cuentas publicado):
  // En API v2.0 /accounts no existe el campo accountType y muchas cuentas de tipo Mayor (160, 161, 170...)
  // tienen directPosting = true por defecto en la tabla 15 de BC. Eliminamos:
  //   a) bloqueadas y sin registro directo
  //   b) cuentas padre/prefijo de otras subcuentas (ej. 1, 10, 160, 170 si existe 16000001...)
  //   c) cuentas cortas de 1-4 dígitos si el plan contable usa cuentas de registro de >=6 dígitos (PGC España/Andorra)
  const allNos = v2Raw.map((a: any) => String(a?.number || '').trim()).filter(Boolean);
  const longNumericCount = allNos.filter((no) => /^\d{6,}$/.test(no)).length;
  const isPgcLongChart = longNumericCount >= 20;

  // Construir conjunto de prefijos estrictos para detectar cuentas padre/mayor en O(N * L)
  const parentPrefixes = new Set<string>();
  for (const no of allNos) {
    for (let len = 1; len < no.length; len++) {
      parentPrefixes.add(no.slice(0, len));
    }
  }

  const hasDirectFlag = v2Raw.some((a: any) => typeof a.directPosting === 'boolean');
  const filtered = v2Raw.filter((a: any) => {
    const no = String(a?.number || '').trim();
    if (!no) return false;
    if (a.blocked === true) return false;
    if (hasDirectFlag && a.directPosting !== true) return false;
    if (parentPrefixes.has(no)) return false;
    if (isPgcLongChart && /^\d{1,4}$/.test(no)) return false;
    return true;
  });

  return filtered
    .map((a: any) => ({ no: String(a.number).trim(), name: String(a.displayName || '').trim() }))
    .sort((a, b) => a.no.localeCompare(b.no));
}

export async function getParties(ctx: BcContext): Promise<{ parties: Party[]; glAccounts: GlAccountInfo[] }> {
  const [vendors, customers, banks, glAccounts, employees] = await Promise.all([
    tryFetch(`${ctx.apiBase}/vendors?$select=number,displayName,blocked`, ctx.token),
    tryFetch(`${ctx.apiBase}/customers?$select=number,displayName,blocked`, ctx.token),
    tryFetch(`${ctx.apiBase}/bankAccounts?$select=number,displayName,iban`, ctx.token),
    fetchPostingGlAccounts(ctx),
    tryFetch(`${ctx.apiBase}/employees?$select=number,displayName`, ctx.token),
  ]);
  const parties: Party[] = [
    ...(vendors || []).map((v: any) => ({ type: 'Vendor' as const, no: v.number, name: v.displayName || v.number })),
    ...(customers || []).map((c: any) => ({ type: 'Customer' as const, no: c.number, name: c.displayName || c.number })),
    ...(banks || []).map((b: any) => ({ type: 'Bank Account' as const, no: b.number, name: b.displayName || b.number, iban: b.iban })),
    ...(employees || []).map((e: any) => ({ type: 'Employee' as const, no: e.number, name: e.displayName || e.number })),
  ];
  return { parties, glAccounts };
}

export interface JournalLineToCreate {
  date: string;
  documentNo: string;
  description: string;
  bankAmount: number; // importe del extracto (efecto en el banco)
  counter: Counterpart;
  appliesTo?: { documentType: string; documentNo: string };
  // Dimensiones de la línea; `global` = es la dimensión global 1 o 2 de la empresa
  dimensions?: Array<{ code: string; value: string; global?: 1 | 2 }>;
}

function normalizeDocType(raw?: string): string {
  const s = enumName(raw).trim();
  if (/^invoice$|^factura$/i.test(s)) return 'Invoice';
  if (/credit|abono/i.test(s)) return 'Credit Memo';
  if (/payment|pago/i.test(s)) return 'Payment';
  if (/refund|reembolso|devoluci/i.test(s)) return 'Refund';
  return s;
}

// Tipo de documento contable en BC para movimientos de proveedor/cliente desde banco
function journalDocTypeFor(counterType: CounterType, bankAmount: number): 'Payment' | 'Refund' | undefined {
  if (counterType === 'Vendor') return bankAmount < 0 ? 'Payment' : 'Refund';
  if (counterType === 'Customer') return bankAmount > 0 ? 'Payment' : 'Refund';
  return undefined;
}

export interface CreatedJournalLineResult {
  id: string;
  lineNumber: number;
  documentType?: string;
  appliedDocType?: string;
  appliedDocNo?: string;
  appliedWarning?: string;
}

// Dimensiones de una línea recién creada. BC ya pone las de la cuenta por defecto: se cambian esas y se
// añaden las demás. Devuelve las que BC no ha guardado (se comprueba leyéndolas después).
async function setLineDimensions(ctx: BcContext, lineId: string, entity: 'journalLines' | 'vendorPayments', dims: NonNullable<JournalLineToCreate['dimensions']>): Promise<string[]> {
  const url = `${ctx.apiBase}/${entity}(${lineId})/dimensionSetLines`;
  const same = (a: unknown, b: string) => String(a ?? '').trim().toUpperCase() === b.trim().toUpperCase();
  const read = async (): Promise<any[]> => (await bcRequest('GET', url, ctx.token))?.value || [];
  const missing = (rows: any[]) => dims.filter((d) => !rows.some((r) => same(r.code, d.code) && same(r.valueCode, d.value)));
  let error = '';
  let rows: any[] | null = null;
  try {
    rows = await read();
    for (const d of missing(rows)) {
      const cur = rows.find((r) => same(r.code, d.code));
      try {
        if (cur) await bcRequest('PATCH', `${url}(${cur.id})`, ctx.token, { valueCode: d.value });
        else await bcRequest('POST', url, ctx.token, { code: d.code, valueCode: d.value });
      } catch (e: any) {
        error = e?.message || String(e);
      }
    }
    rows = await read();
  } catch (e: any) {
    error = e?.message || String(e);
    rows = null;
  }
  // Si la API no lo admite, las globales también se pueden escribir en la propia línea
  const shortcuts = (rows ? missing(rows) : dims).filter((d) => d.global);
  let viaShortcut: string[] = [];
  if (shortcuts.length) {
    try {
      const l = await bcRequest('PATCH', `${ctx.odataCompanyBase}/workflowGenJournalLines(${lineId})`, ctx.token, Object.fromEntries(shortcuts.map((d) => [`shortcutDimension${d.global}Code`, d.value])));
      viaShortcut = shortcuts.filter((d) => same(l?.[`shortcutDimension${d.global}Code`], d.value)).map((d) => d.code);
    } catch (e: any) {
      error = error || e?.message || String(e);
    }
  }
  const pending = (rows ? missing(rows) : dims).filter((d) => !viaShortcut.includes(d.code));
  if (pending.length && error) console.warn('[bank] dimensiones:', error.slice(0, 200));
  return pending.map((d) => `${d.code} ${d.value}`);
}

// Crea la línea con la contrapartida en «Cuenta» y el banco como «Contrapartida» (no se registra)
export async function createJournalLine(
  ctx: BcContext,
  journalId: string,
  bankNo: string,
  line: JournalLineToCreate,
  meta?: JournalMeta
): Promise<CreatedJournalLineResult> {
  const expectedAmount = Math.round(-line.bankAmount * 100) / 100;
  const docNo = line.documentNo.slice(0, 20);
  const desc = line.description.slice(0, 100);
  const targetDocType = journalDocTypeFor(line.counter.type, line.bankAmount);
  const appliesDocType = line.appliesTo ? normalizeDocType(line.appliesTo.documentType) : undefined;
  const appliesDocNo = line.appliesTo?.documentNo?.trim() || undefined;

  let created: any;
  let createdViaVendorPayment = false;
  let createdViaWorkflow = false;

  if (meta?.kind === 'payment') {
    // Diario de pagos: si es pago a proveedor podemos usar API v2 vendorPayments (nativo de Diario de pagos)
    if (line.counter.type === 'Vendor' && line.bankAmount < 0) {
      try {
        created = await bcRequest('POST', `${ctx.apiBase}/vendorPaymentJournals(${journalId})/vendorPayments`, ctx.token, {
          vendorNumber: line.counter.no,
          postingDate: line.date,
          documentNumber: docNo,
          description: desc,
          amount: expectedAmount,
          ...(appliesDocNo && appliesDocType === 'Invoice' ? { appliesToInvoiceNumber: appliesDocNo } : {}),
        });
        createdViaVendorPayment = true;
      } catch (e: any) {
        console.warn('[bank] vendorPayments fallback a workflowGenJournalLines:', e?.message?.slice(0, 180));
      }
    }
    if (!created) {
      if (!meta.templateName || !meta.batchCode) {
        throw new Error('No se pudo determinar la plantilla/sección del diario de pagos en BC.');
      }
      // Este servicio no numera las líneas: sin número, BC las guarda con el 0 y rechaza la segunda
      const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
      const filter = encodeURIComponent(`journalTemplateName eq ${q(meta.templateName)} and journalBatchName eq ${q(meta.batchCode)}`);
      const last = await bcRequest('GET', `${ctx.odataCompanyBase}/workflowGenJournalLines?$filter=${filter}&$orderby=lineNumber desc&$top=1`, ctx.token);
      created = await bcRequest('POST', `${ctx.odataCompanyBase}/workflowGenJournalLines`, ctx.token, {
        journalTemplateName: meta.templateName,
        journalBatchName: meta.batchCode,
        lineNumber: (Number(last?.value?.[0]?.lineNumber) || 0) + 10000,
        accountType: line.counter.type,
        accountNumber: line.counter.no,
        postingDate: line.date,
        ...(targetDocType ? { documentType: targetDocType } : {}),
        documentNumber: docNo,
        description: desc,
        amount: expectedAmount,
        ...(appliesDocNo && appliesDocType ? { appliesToDocType: appliesDocType, appliesToDocNumber: appliesDocNo } : {}),
      });
      createdViaWorkflow = true;
    }
  } else {
    created = await bcRequest('POST', `${ctx.apiBase}/journals(${journalId})/journalLines`, ctx.token, {
      accountType: line.counter.type,
      accountNumber: line.counter.no,
      postingDate: line.date,
      documentNumber: docNo,
      description: desc,
      amount: expectedAmount,
      balanceAccountType: 'Bank Account',
      balancingAccountNumber: bankNo,
    });
  }

  let appliedWarning: string | undefined;
  let bankWarning: string | undefined;
  let savedDocType: string | undefined = createdViaVendorPayment ? 'Payment' : enumName(created?.documentType || '') || undefined;
  let savedAppliesType: string | undefined = created?.appliesToDocType
    ? enumName(created.appliesToDocType)
    : createdViaVendorPayment && created?.appliesToInvoiceNumber
      ? 'Invoice'
      : undefined;
  let savedAppliesNo: string | undefined = String(created?.appliesToDocNumber || created?.appliesToDocNo || created?.appliesToInvoiceNumber || '').trim() || undefined;

  if (created?.id) {
    const wfUrl = `${ctx.odataCompanyBase}/workflowGenJournalLines(${created.id})`;

    // 1. En el Diario de pagos, poner el banco del extracto como contrapartida
    if (createdViaVendorPayment || createdViaWorkflow) {
      // En dos pasos: si van juntos, BC busca el nº de banco entre las cuentas contables y lo rechaza
      let error = '';
      let saved: any;
      try {
        await bcRequest('PATCH', wfUrl, ctx.token, { balAccountType: 'Bank Account' });
        saved = await bcRequest('PATCH', wfUrl, ctx.token, { balAccountNumber: bankNo });
        if (!saved) saved = await bcRequest('GET', wfUrl, ctx.token);
      } catch (e: any) {
        error = e?.message || String(e);
        console.warn('[bank] banco en el diario de pagos:', error.slice(0, 160));
      }
      if (error || enumName(saved?.balAccountType) !== 'Bank Account' || String(saved?.balAccountNumber ?? '').trim() !== bankNo) {
        bankWarning = `Línea creada, pero BC no guardó el banco ${bankNo} como contrapartida. Ponlo en BC antes de registrar.`;
      }
    }

    // 2. Establecer Tipo documento (Payment / Refund) en movimientos de proveedor/cliente
    //    (la API v2 journalLines no lo expone y lo deja vacío; en BC ayuda a clasificar y liquidar bien)
    if (targetDocType && !createdViaVendorPayment && !createdViaWorkflow) {
      try {
        const patchedType = await bcRequest('PATCH', wfUrl, ctx.token, { documentType: targetDocType });
        if (patchedType?.documentType) savedDocType = enumName(patchedType.documentType);
        else savedDocType = targetDocType;
      } catch (e: any) {
        // No bloqueante: si alguna extensión/regla de BC impide cambiar documentType, seguimos con la liquidación
        console.warn('[bank] no se pudo fijar documentType:', e?.message?.slice(0, 160));
      }
    }

    // 3. Rellenar y VERIFICAR «Liq. por tipo documento» y «Liq. por nº documento»
    if (appliesDocNo && appliesDocType && savedAppliesNo !== appliesDocNo) {
      try {
        let patched = await bcRequest('PATCH', wfUrl, ctx.token, {
          appliesToDocType: appliesDocType,
          appliesToDocNumber: appliesDocNo,
        });
        if (!patched) {
          patched = await bcRequest('GET', wfUrl, ctx.token).catch(() => null);
        }
        let gotNo = String(patched?.appliesToDocNumber ?? patched?.appliesToDocNo ?? '').trim();
        let gotType = patched?.appliesToDocType ? enumName(patched.appliesToDocType) : undefined;

        // Si el esquema expone appliesToDocNo en lugar de appliesToDocNumber, reintentar
        if (gotNo !== appliesDocNo && patched && 'appliesToDocNo' in patched && !('appliesToDocNumber' in patched)) {
          patched = await bcRequest('PATCH', wfUrl, ctx.token, {
            appliesToDocType: appliesDocType,
            appliesToDocNo: appliesDocNo,
          });
          gotNo = String(patched?.appliesToDocNo ?? '').trim();
          gotType = patched?.appliesToDocType ? enumName(patched.appliesToDocType) : gotType;
        }

        // En BC, OnValidate("Applies-to Doc. No.") puede sobrescribir Amount (p. ej. pagos parciales) o Description
        const restore: Record<string, any> = {};
        if (patched?.amount != null && Math.abs(Number(patched.amount) - expectedAmount) > 0.005) {
          restore.amount = expectedAmount;
        }
        if (desc && patched && 'description' in patched && !String(patched.description || '').trim()) {
          restore.description = desc;
        }
        if (Object.keys(restore).length) {
          const restored = await bcRequest('PATCH', wfUrl, ctx.token, restore).catch(() => null);
          if (restored?.appliesToDocNumber || restored?.appliesToDocNo) {
            gotNo = String(restored.appliesToDocNumber ?? restored.appliesToDocNo ?? gotNo).trim();
          }
        }

        if (gotNo === appliesDocNo) {
          savedAppliesNo = gotNo;
          savedAppliesType = gotType || appliesDocType;
          if (patched?.documentType) savedDocType = enumName(patched.documentType);
        } else {
          appliedWarning = `Línea creada, pero BC no guardó «Liq. por nº documento» (${appliesDocNo})${gotNo ? ` (devolvió "${gotNo}")` : ''}. Revísala en BC antes de registrar.`;
        }
      } catch (e: any) {
        appliedWarning = `Línea creada, pero no se pudo liquidar con ${appliesDocNo}: ${e?.message || e}`;
      }
    }
  }

  // 4. Dimensiones, al final: cambiar la liquidación puede recalcular las de la línea
  if (line.dimensions?.length) {
    const noGuardadas = created?.id ? await setLineDimensions(ctx, created.id, createdViaVendorPayment ? 'vendorPayments' : 'journalLines', line.dimensions) : line.dimensions.map((d) => `${d.code} ${d.value}`);
    if (noGuardadas.length) appliedWarning = [appliedWarning, `Línea creada, pero BC no guardó la dimensión ${noGuardadas.join(', ')}. Ponla en BC antes de registrar.`].filter(Boolean).join(' · ');
  }

  return {
    id: created?.id as string,
    lineNumber: (created?.lineNumber ?? created?.lineNo) as number,
    documentType: savedDocType,
    appliedDocType: savedAppliesType,
    appliedDocNo: savedAppliesNo,
    appliedWarning: [bankWarning, appliedWarning].filter(Boolean).join(' · ') || undefined,
  };
}
