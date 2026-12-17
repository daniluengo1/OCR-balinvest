import { extractText, getDocumentProxy } from 'unpdf';
import { BcContext, bcFetchAll, odataUrl } from '@/lib/bcClient';
import { attachFile } from '@/lib/bcWrite';
import { parseAmount } from '@/lib/ocr';

export type ConfirmingLine = {
  id: string;
  fullDocNo: string;
  cleanDocNo: string;
  invoiceDate: string; // YYYY-MM-DD
  dueDate: string;     // YYYY-MM-DD
  invoiceDateFormatted: string; // DD/MM/YYYY
  dueDateFormatted: string;     // DD/MM/YYYY
  amount: number;
  currency: string;
  
  // BC Match
  found: boolean;
  bcEntryNo?: number;
  bcDocumentNo?: string;
  bcCustomerNo?: string;
  bcCustomerName?: string;
  bcRemainingAmount?: number;
  amountMatches: boolean;
  amountDiff: number;

  // Proposed Updates
  proposedReceiptDate: string; // YYYY-MM-DD
  proposedDueDate: string;     // YYYY-MM-DD
  proposedBank: string;        // 'CAIXABANK'
};

export type ConfirmingDocResult = {
  customerCode: string;
  customerName: string;
  customerVat?: string;
  bankAccount?: string;
  reference?: string;
  lines: ConfirmingLine[];
  documentTotal: number;
  linesTotal: number;
  matchedTotal: number;
  allFound: boolean;
  allAmountsMatch: boolean;
  totalsMatch: boolean;
  canApply: boolean;
  warnings: string[];
};

// Formatea fecha DD-MM-YYYY a YYYY-MM-DD
function toIsoDate(d: string): string {
  if (!d) return '';
  const parts = d.replace(/\//g, '-').split('-');
  if (parts.length === 3) {
    if (parts[0].length === 2 && parts[2].length === 4) {
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    if (parts[0].length === 4) {
      return `${parts[0]}-${parts[1]}-${parts[2]}`;
    }
  }
  return d;
}

// Formatea fecha a DD/MM/YYYY para visualización
function toDisplayDate(d: string): string {
  if (!d) return '';
  const iso = toIsoDate(d);
  const parts = iso.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return d;
}

// Obtiene la fecha de hoy en formato YYYY-MM-DD
export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export async function parseConfirmingPdf(data: Uint8Array): Promise<{
  customerCode: string;
  customerName: string;
  customerVat?: string;
  bankAccount?: string;
  reference?: string;
  lines: Omit<ConfirmingLine, 'found' | 'amountMatches' | 'amountDiff'>[];
  documentTotal: number;
  linesTotal: number;
}> {
  const { text } = await extractText(await getDocumentProxy(data.slice()), { mergePages: true });
  const raw = String(text);

  // Detectar entidad emisora del Confirming (BBVA, Banco Santander o CaixaBank)
  const isBbva = /BANCO\s+BILBAO\s+VIZCAYA\s+ARGENTARIA|\bBBVA\b|bbva\.es|bbva\.info|ANTICIPOSBBVA|FICF_CONT/i.test(raw);
  const isSantander = !isBbva && /SANTANDER|Factoring\s+y\s+Confirming|gruposantander|bancosantander|\bSFC\b/i.test(raw);
  const defaultBank = isBbva ? 'BBVA' : isSantander ? 'SANTANDER' : 'CAIXABANK';

  let customerName = 'Bon Preu, S.A.';
  let customerCode = '1478';
  let customerVat = 'A-08665838';

  if (/BON\s*PREU/i.test(raw)) {
    customerName = 'Bon Preu, S.A.';
    customerCode = '1478';
    customerVat = 'A-08665838';
  } else if (isBbva) {
    // Formato BBVA Confirming (Anexo I / Carta / Contrato):
    // - "DETALLE DE LOS CRÉDITOS A CARGO DE: ID LOGISTICS IBERIA S.A. QUE SE CEDEN A ..."
    // - "frente a ID LOGISTICS IBERIA S.A. en adelante CLIENTE"
    // - "CLIENTE: ID LOGISTICS IBERIA S.A."
    const bbvaClienteMatch =
      raw.match(/DETALLE\s+DE\s+LOS\s+CR[ÉE]DITOS\s+A\s+CARGO\s+DE\s*:\s*([^\r\n]+?)(?=\s+QUE\s+SE\s+CEDEN\s+A\b)/i) ||
      raw.match(/frente\s+a\s+([^\r\n]+?)(?=\s*,?\s*en\s+adelante\s+CLIENTE\b)/i) ||
      raw.match(/\bCLIENTE\s*:\s*([^\r\n]+?)(?=\s+(?:Estimados|Madrid|Barcelona|Valencia|Proveedor\s*:|REFERENCIA\s*:|Bienvenidos)|\r|\n|$)/i);
    if (bbvaClienteMatch) {
      customerName = bbvaClienteMatch[1]
        .trim()
        .replace(/\.{2,}$/, '.')
        .replace(/[\s,]+$/, '');
    } else {
      customerName = '';
    }
    customerCode = '';
    customerVat = '';
  } else {
    // Formato Santander: "Cliente:\nCEPL BARCELONA S.L.U.."
    const clienteMatch = raw.match(/Cliente\s*:\s*([^\r\n]+?)(?=\s*Proveedor\s*:|\r|\n|$)/i);
    if (clienteMatch) {
      customerName = clienteMatch[1]
        .trim()
        .replace(/\.{2,}$/, '.')
        .replace(/[\s,]+$/, '');
      customerCode = '';
      customerVat = '';
    }
  }

  // Cuenta bancaria de abono / confirming (IBAN ES... o C.C.C. de BBVA)
  const ibanMatch = raw.match(/\b(ES\d{2}(?:\s*\d{4}){5})\b/i);
  const cccMatch = !ibanMatch
    ? raw.match(/Banco\s*:\s*(\d{4})\s+Oficina\s*:\s*(\d{4})\s+D\.?C\.?\s*:\s*(\d{2})\s+Cuenta\s*:\s*(\d{10})/i)
    : null;
  const bankAccount = ibanMatch
    ? ibanMatch[1].replace(/\s+/g, '')
    : cccMatch
      ? `${cccMatch[1]}-${cccMatch[2]}-${cccMatch[3]}-${cccMatch[4]}`
      : undefined;

  // Referencia del documento, Nº Contrato (BBVA) o Código Proveedor (Santander)
  const refMatch =
    raw.match(/N[º°o]\s*Contrato\s*:\s*([A-Za-z0-9\-/]+)/i) ||
    raw.match(/\bREFERENCIA\s*:\s*([A-Za-z0-9\-/]+)/i) ||
    raw.match(/Ref:\s*([^\r\n\/]+(?:\/[^\r\n]+)?)/i) ||
    raw.match(/C[óo]d(?:igo)?[\s\-]*Proveedor\s*:\s*([^\r\n]+)/i);
  const reference = refMatch ? refMatch[1].trim() : undefined;

  const lines: Omit<ConfirmingLine, 'found' | 'amountMatches' | 'amountDiff'>[] = [];
  const today = getTodayIsoDate();
  let idx = 0;

  const parseBbvaLines = () => {
    // Formato BBVA Confirming (DOCUMENTO ANEXO I - CESIÓN DE CRÉDITOS):
    // X | NÚMERO FACTURA | (REFERENCIA opcional) | FECHA FACTURA | IMPORTE/ (EUR) | FECHA DE PAGO | NÚMERO DE CESIÓN | (FIN PLAZO VALIDEZ opcional)
    const bbvaCurrencyMatch = raw.match(/IMPORTE\s*\/?\s*\(([A-Z]{3})\)/i);
    const bbvaCurrency = (bbvaCurrencyMatch?.[1] || 'EUR').toUpperCase();
    const bbvaPattern =
      /(?:^|[\s_])((?!\d{2}[-/]\d{2}[-/]\d{4}\b)(?!\d{1,3}\/\d{1,3}\b)(?=[A-Za-z0-9\-_/]*\d)[A-Za-z0-9][A-Za-z0-9\-_/]{2,})(?:[ \t]+(?!\d{2}[-/]\d{2}[-/]\d{4}\b)([A-Za-z0-9\-_/]+))?\s+(\d{2}[-/]\d{2}[-/]\d{4})\s+(-?[\d.]+,\d{2}|-?[\d,]+\.\d{2})\s+(\d{2}[-/]\d{2}[-/]\d{4})(?:\s+(\d{4,12}))?(?:\s+(\d{2}[-/]\d{2}[-/]\d{4}))?/g;

    for (const m of raw.matchAll(bbvaPattern)) {
      const fullDocNo = m[1].trim();
      if (
        !fullDocNo ||
        !/\d/.test(fullDocNo) ||
        /^\d{2}[-/]\d{2}[-/]\d{4}$/.test(fullDocNo) ||
        /^(total|remesa|importe|fecha|numero|n[úu]mero|cesi[óo]n|factura|hasta|tabla)$/i.test(fullDocNo)
      ) {
        continue;
      }
      idx++;
      const cleanDocNo = fullDocNo.replace(/([0-9])[A-Za-z]$/, '$1');
      const invoiceDate = toIsoDate(m[3]);
      const amount = parseAmount(m[4]) || 0;
      const dueDate = toIsoDate(m[5]);

      lines.push({
        id: `line-${idx}-${cleanDocNo}`,
        fullDocNo,
        cleanDocNo,
        invoiceDate,
        dueDate,
        invoiceDateFormatted: toDisplayDate(invoiceDate),
        dueDateFormatted: toDisplayDate(dueDate),
        amount,
        currency: bbvaCurrency,
        proposedReceiptDate: today,
        proposedDueDate: dueDate,
        proposedBank: defaultBank,
      });
    }
  };

  const parseSantanderLines = () => {
    // Formato Santander Factoring y Confirming:
    // Nº Factura | (Ref opcional) | Importe | Moneda | Fecha emisión | Fecha vencimiento
    // Ejemplos:
    //   F26-103662 (2026001404) 9.607,52 EUR 25/11/2026 15/12/2026
    //   26-104176 (2026014171) 1.037,67 EUR 02/11/2026 24/12/2026
    const santanderPattern =
      /([A-Za-z0-9\-_/]+)(?:\s+\(([A-Za-z0-9\-_/]+)\))?\s+(-?[\d.,']+)\s+([A-Za-z]{3})\s+(\d{2}[-/]\d{2}[-/]\d{4})\s+(\d{2}[-/]\d{2}[-/]\d{4})/g;
    for (const m of raw.matchAll(santanderPattern)) {
      const fullDocNo = m[1].trim();
      if (!/\d/.test(fullDocNo) || /^(total|importe|moneda|factura)$/i.test(fullDocNo)) continue;
      idx++;
      const cleanDocNo = fullDocNo.replace(/([0-9])[A-Za-z]$/, '$1');
      const amount = parseAmount(m[3]) || 0;
      const currency = (m[4] || 'EUR').trim();
      const invoiceDate = toIsoDate(m[5]);
      const dueDate = toIsoDate(m[6]);

      lines.push({
        id: `line-${idx}-${cleanDocNo}`,
        fullDocNo,
        cleanDocNo,
        invoiceDate,
        dueDate,
        invoiceDateFormatted: toDisplayDate(invoiceDate),
        dueDateFormatted: toDisplayDate(dueDate),
        amount,
        currency,
        proposedReceiptDate: today,
        proposedDueDate: dueDate,
        proposedBank: defaultBank,
      });
    }
  };

  const parseCaixabankLines = () => {
    // Formato CaixaBank / Bon Preu:
    // Document | Data factura | Venciment | Import local | Moneda
    // Ejemplo: F26-102553B 01-07-2026 19-11-2026 46.27 EUR
    const rowPattern =
      /([A-Za-z0-9\-_]+)\s+(\d{2}[-/]\d{2}[-/]\d{4})\s+(\d{2}[-/]\d{2}[-/]\d{4})\s+(-?[\d.,']+)(?![-/]\d)\s*([A-Za-z]{3})?/g;
    for (const m of raw.matchAll(rowPattern)) {
      const fullDocNo = m[1].trim();
      if (
        !/\d/.test(fullDocNo) ||
        /^(EUR|USD|GBP|CHF|total|importe|factura|document)$/i.test(fullDocNo)
      ) {
        continue;
      }
      idx++;
      const cleanDocNo = fullDocNo.replace(/([0-9])[A-Za-z]$/, '$1');
      const invoiceDate = toIsoDate(m[2]);
      const dueDate = toIsoDate(m[3]);
      const amount = parseAmount(m[4]) || 0;
      const currency = (m[5] || 'EUR').trim();

      lines.push({
        id: `line-${idx}-${cleanDocNo}`,
        fullDocNo,
        cleanDocNo,
        invoiceDate,
        dueDate,
        invoiceDateFormatted: toDisplayDate(invoiceDate),
        dueDateFormatted: toDisplayDate(dueDate),
        amount,
        currency,
        proposedReceiptDate: today,
        proposedDueDate: dueDate,
        proposedBank: defaultBank,
      });
    }
  };

  // Ejecutar primero el parser correspondiente a la entidad detectada, con fallback a los demás
  if (isBbva) {
    parseBbvaLines();
    if (lines.length === 0) parseSantanderLines();
    if (lines.length === 0) parseCaixabankLines();
  } else if (isSantander) {
    parseSantanderLines();
    if (lines.length === 0) parseCaixabankLines();
    if (lines.length === 0) parseBbvaLines();
  } else {
    parseCaixabankLines();
    if (lines.length === 0) parseSantanderLines();
    if (lines.length === 0) parseBbvaLines();
  }

  // Buscar total explícito en el documento
  let documentTotal = 0;
  const bbvaTotalMatch = isBbva ? raw.match(/TOTAL\s+REMESA\s+([\d.,']+)(?:\s*EUR)?/i) : null;
  const santanderTotalMatch = raw.match(/\bTotal\s+([\d.,']+)\s*EUR\b/i);
  const totalMatch =
    bbvaTotalMatch ||
    santanderTotalMatch ||
    raw.match(/(?:TOTAL|Total|Import\s+total)?\s*([\d.,']+)(?:\s*EUR)?\s*(?:Registre|Inscrit|P[àa]gina|$)/i);
  if (totalMatch) {
    documentTotal = parseAmount(totalMatch[1]) || 0;
  }

  const linesTotal = Math.round(lines.reduce((acc, l) => acc + l.amount, 0) * 100) / 100;
  if (documentTotal === 0 || Math.abs(documentTotal - linesTotal) > 1) {
    documentTotal = linesTotal;
  }

  return {
    customerCode,
    customerName,
    customerVat,
    bankAccount,
    reference,
    lines,
    documentTotal,
    linesTotal,
  };
}

export async function matchWithBcCustomerLedgerEntries(
  ctx: BcContext,
  parsed: Awaited<ReturnType<typeof parseConfirmingPdf>>
): Promise<ConfirmingDocResult> {
  const warnings: string[] = [];
  const lines: ConfirmingLine[] = [];

  let resolvedCustomerCode = parsed.customerCode;
  let resolvedCustomerName = parsed.customerName;
  let resolvedCustomerVat = parsed.customerVat;

  const normName = (s: string) =>
    (s || '')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\b(S\.?L\.?U\.?|S\.?L\.?|S\.?A\.?U\.?|S\.?A\.?)\b/g, '')
      .replace(/[^A-Z0-9]/g, '');

  // Si el PDF solo trae el nombre del cliente (ej. formato Santander: "CEPL BARCELONA S.L.U."), resolver cliente en BC
  if (!resolvedCustomerCode && resolvedCustomerName) {
    try {
      const custs = await bcFetchAll(
        odataUrl(`${ctx.apiBase}/customers`, {
          $select: 'number,displayName,taxRegistrationNumber',
          $top: '1000',
        }),
        ctx.token,
        10000,
      ).catch(() => []);
      const targetNorm = normName(resolvedCustomerName);
      if (targetNorm) {
        const foundCust =
          custs.find((c: any) => normName(c.displayName) === targetNorm) ||
          custs.find(
            (c: any) =>
              normName(c.displayName).includes(targetNorm) ||
              targetNorm.includes(normName(c.displayName)),
          );
        if (foundCust) {
          resolvedCustomerCode = foundCust.number || resolvedCustomerCode;
          resolvedCustomerName = foundCust.displayName || resolvedCustomerName;
          resolvedCustomerVat = foundCust.taxRegistrationNumber || resolvedCustomerVat;
        }
      }
    } catch {}
  }

  // Buscar los movimientos abiertos de cliente en BC
  // Intentamos primero con servicios de Page (Customer_Ledger_Entries) o con Query (Cust_LedgerEntries)
  let bcEntries: any[] = [];
  const candidateLookupServices = [
    'custLedgerEntries',
    'CustLedgerEntries',
    'Customer_ledger_entries',
    'Customer_Ledger_Entries',
    'Movs_clientes',
    'Movs_Clientes',
    'CustLedgerEntriesPage',
    'CustomerLedgerEntries',
    'Cust_LedgerEntries',
  ];

  const seenEntryKeys = new Set<string>();
  const addBcEntries = (rows: any[]) => {
    for (const r of rows) {
      const k = String(r.Entry_No ?? r.entryNo ?? r.entryNumber ?? r.id ?? `${r.Document_No || r.documentNo}|${r.Amount || r.amount}`);
      if (!seenEntryKeys.has(k)) {
        seenEntryKeys.add(k);
        bcEntries.push(r);
      }
    }
  };

  let workingService: string | null = null;
  let workingCamel = false;

  // 1. Si ya conocemos el código de cliente (rápido incluso para remesas de 30-100 facturas, evita URLs > 2KB)
  if (resolvedCustomerCode) {
    const custFilters = [
      { flt: `Customer_No eq '${resolvedCustomerCode}' and Open eq true`, camel: false },
      { flt: `customerNo eq '${resolvedCustomerCode}' and open eq true`, camel: true },
    ];
    for (const s of candidateLookupServices) {
      for (const { flt, camel } of custFilters) {
        try {
          const url = odataUrl(`${ctx.odataCompanyBase}/${s}`, {
            $filter: flt,
            $top: '1000',
          });
          const entries = await bcFetchAll(url, ctx.token, 10000).catch(() => []);
          if (entries.length > 0) {
            addBcEntries(entries);
            workingService = s;
            workingCamel = camel;
            break;
          }
        } catch {}
      }
      if (bcEntries.length > 0) break;
    }
  }

  // 2. Comprobar qué facturas faltan por encontrar y consultar en lotes pequeños de 10 (evita HTTP 414 en OData)
  const isLineMatchedInBc = (line: { cleanDocNo: string; fullDocNo: string }) => {
    const numOnly = line.cleanDocNo.replace(/^[^\d]+/, '');
    return bcEntries.some((e: any) => {
      const doc = String(e.Document_No || e.documentNo || '').trim();
      return doc === line.cleanDocNo || doc === line.fullDocNo || (numOnly && doc.includes(numOnly));
    });
  };

  const missingLines = parsed.lines.filter(l => !isLineMatchedInBc(l));
  if (missingLines.length > 0) {
    const CHUNK_SIZE = 10;
    const chunks: Array<typeof missingLines> = [];
    for (let i = 0; i < missingLines.length; i += CHUNK_SIZE) {
      chunks.push(missingLines.slice(i, i + CHUNK_SIZE));
    }

    const buildDocFilter = (batch: typeof missingLines, camel: boolean) => {
      const docField = camel ? 'documentNo' : 'Document_No';
      const openField = camel ? 'open' : 'Open';
      const expr = batch
        .map(l => {
          const numOnly = l.cleanDocNo.replace(/^[^\d]+/, '');
          return `${docField} eq '${l.cleanDocNo}' or contains(${docField}, '${numOnly || l.cleanDocNo}')`;
        })
        .join(' or ');
      return `${openField} eq true and (${expr})`;
    };

    const servicesToTry = workingService ? [workingService] : candidateLookupServices;
    for (const chunk of chunks) {
      let chunkFound = false;
      for (const s of servicesToTry) {
        const camelModes = workingService ? [workingCamel] : [false, true];
        for (const camel of camelModes) {
          try {
            const url = odataUrl(`${ctx.odataCompanyBase}/${s}`, {
              $filter: buildDocFilter(chunk, camel),
              $top: '500',
            });
            const entries = await bcFetchAll(url, ctx.token, 10000).catch(() => []);
            if (entries.length > 0) {
              addBcEntries(entries);
              workingService = s;
              workingCamel = camel;
              chunkFound = true;
              break;
            }
          } catch {}
        }
        if (chunkFound) break;
      }
    }
  }

  // Cruzar cada línea del PDF con los movimientos de BC
  let matchedTotal = 0;

  for (const line of parsed.lines) {
    // Buscar coincidencia exacta o por número de factura sin prefijo
    const numOnly = line.cleanDocNo.replace(/^[^\d]+/, '');
    const matched = bcEntries.find((e: any) => {
      const doc = String(e.Document_No || e.documentNo || '').trim();
      return doc === line.cleanDocNo || doc === line.fullDocNo || (numOnly && doc.includes(numOnly));
    });

    if (matched) {
      const rawRem = matched.Remaining_Amount ?? matched.remainingAmount ?? matched.Amount ?? matched.amount ?? '0';
      const bcRemainingAmount = Math.abs(parseFloat(String(rawRem)));
      const diff = Math.round(Math.abs(line.amount - bcRemainingAmount) * 100) / 100;
      const amountMatches = diff <= 0.05;

      matchedTotal += bcRemainingAmount;

      const bcEntryNo = matched.Entry_No ?? matched.entryNo ?? matched.entryNumber;
      const bcDocumentNo = matched.Document_No || matched.documentNo;
      const bcCustomerNo = matched.Customer_No || matched.customerNo || matched.customerNumber;
      const bcCustomerName = matched.Customer_Name || matched.customerName;

      if (!resolvedCustomerCode && bcCustomerNo) {
        resolvedCustomerCode = bcCustomerNo;
      }
      if (bcCustomerName && (!resolvedCustomerName || resolvedCustomerName === 'Bon Preu, S.A.')) {
        resolvedCustomerName = bcCustomerName;
      }

      lines.push({
        ...line,
        found: true,
        bcEntryNo,
        bcDocumentNo,
        bcCustomerNo,
        bcCustomerName,
        bcRemainingAmount,
        amountMatches,
        amountDiff: diff,
      });
    } else {
      lines.push({
        ...line,
        found: false,
        amountMatches: false,
        amountDiff: line.amount,
      });
      warnings.push(`Documento ${line.fullDocNo} (${line.cleanDocNo}) no encontrado en los movimientos abiertos de Business Central.`);
    }
  }

  // Si obtuvimos el código de cliente desde el movimiento y aún falta su CIF, consultarlo en customers
  if (resolvedCustomerCode && !resolvedCustomerVat) {
    try {
      const custRows = await bcFetchAll(
        odataUrl(`${ctx.apiBase}/customers`, {
          $filter: `number eq '${resolvedCustomerCode}'`,
          $select: 'number,displayName,taxRegistrationNumber',
          $top: '1',
        }),
        ctx.token,
        5000,
      ).catch(() => []);
      if (custRows[0]) {
        resolvedCustomerVat = custRows[0].taxRegistrationNumber || resolvedCustomerVat;
        resolvedCustomerName = custRows[0].displayName || resolvedCustomerName;
      }
    } catch {}
  }

  matchedTotal = Math.round(matchedTotal * 100) / 100;

  const allFound = lines.length > 0 && lines.every(l => l.found);
  const allAmountsMatch = lines.length > 0 && lines.every(l => l.found && l.amountMatches);
  const totalsMatch = Math.abs(parsed.documentTotal - matchedTotal) <= 0.05;
  const canApply = allFound && allAmountsMatch && totalsMatch;

  if (!allFound) {
    warnings.unshift('Faltan movimientos en Business Central: no todas las facturas del confirming están abiertas en BC.');
  }
  if (!totalsMatch) {
    warnings.push(`El total del documento (${parsed.documentTotal.toFixed(2)} €) no coincide con el total encontrado en BC (${matchedTotal.toFixed(2)} €).`);
  }

  return {
    customerCode: resolvedCustomerCode,
    customerName: resolvedCustomerName,
    customerVat: resolvedCustomerVat,
    bankAccount: parsed.bankAccount,
    reference: parsed.reference,
    lines,
    documentTotal: parsed.documentTotal,
    linesTotal: parsed.linesTotal,
    matchedTotal,
    allFound,
    allAmountsMatch,
    totalsMatch,
    canApply,
    warnings,
  };
}

export type ConfirmingUpdateItem = {
  entryNo: number;
  documentNo: string;
  proposedReceiptDate: string; // YYYY-MM-DD
  proposedDueDate: string;     // YYYY-MM-DD
  proposedBank: string;        // 'CAIXABANK'
};

const STANDARD_PAGE25_KEYS = new Set([
  'Entry_No', 'Posting_Date', 'Document_Type', 'Document_No', 'Customer_No',
  'Customer_Name', 'Description', 'Currency_Code', 'Original_Amount', 'Amount',
  'Remaining_Amount', 'Due_Date', 'Pmt_Discount_Date', 'Payment_Method_Code',
  'Open', 'On_Hold', 'Global_Dimension_1_Code', 'Global_Dimension_2_Code',
  'Salesperson_Code', 'User_ID', 'Source_Code', 'Reason_Code', 'External_Document_No',
  'Transaction_No', 'Debit_Amount', 'Credit_Amount', 'Amount_LCY', 'Debit_Amount_LCY',
  'Credit_Amount_LCY', 'Remaining_Amt_LCY', 'Original_Amt_LCY', 'Dimension_Set_ID',
  'IC_Partner_Code', 'Document_Date', 'Pmt_Disc_Tolerance_Date', 'Max_Payment_Tolerance',
  'Accepted_Payment_Tolerance', 'Accepted_Pmt_Disc_Tolerance', 'Amount_to_Apply',
  'Applying_Entry', 'Reversed', 'Reversed_by_Entry_No', 'Reversed_Entry_No',
  'Exported_to_Payment_File', 'Direct_Debit_Mandate_ID', 'Message_to_Recipient',
  'Payment_Reference'
]);

const discoveredCustomApiEndpointsCache = new Map<string, { urls: string[]; ts: number }>();
const workingUpdateEndpointCache = new Map<string, string>();

export async function updateCustomerLedgerEntryInBc(
  ctx: BcContext,
  item: ConfirmingUpdateItem
): Promise<{
  success: boolean;
  entryNo: number;
  error?: string;
  customFieldsUpdated: boolean;
  dueDateUpdated: boolean;
  serviceUsed?: string;
  customKeysFound?: string[];
  rawRecordSample?: Record<string, any>;
  verifiedValues?: Record<string, any>;
  detectedFields?: {
    dueDateKey?: string;
    receiptDateKey?: string;
    bankKey?: string;
  };
}> {
  if (!item.entryNo) {
    return {
      success: false,
      entryNo: item.entryNo,
      error: 'Falta Entry_No para actualizar el movimiento',
      customFieldsUpdated: false,
      dueDateUpdated: false,
    };
  }

  // 1. Recopilar candidatos de endpoints: priorizar el último endpoint exitoso para esta empresa
  const cacheScope = `${ctx.root}|${ctx.companyId}`;
  const candidateEndpointUrls: string[] = [];
  const lastWorking = workingUpdateEndpointCache.get(cacheScope);
  if (lastWorking) {
    candidateEndpointUrls.push(lastWorking);
  }

  // Candidatos prioritarios indicados por el técnico: custLedgerEntries
  candidateEndpointUrls.push(`${ctx.odataCompanyBase}/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.odataCompanyBase}/CustLedgerEntries`);

  // Endpoints API de Business Central (PageType = API) cacheados 10 min para acelerar remesas grandes
  const cachedDisc = discoveredCustomApiEndpointsCache.get(cacheScope);
  if (cachedDisc && Date.now() - cachedDisc.ts < 10 * 60 * 1000) {
    candidateEndpointUrls.push(...cachedDisc.urls);
  } else {
    const discoveredUrls: string[] = [];
    try {
      const apiRoot = `${ctx.root}/api`;
      const res = await fetch(apiRoot, {
        headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        const publishers = (data.value || []) as Array<{ name: string }>;
        for (const pub of publishers) {
          if (pub.name === 'microsoft') continue;
          try {
            const pubRes = await fetch(`${apiRoot}/${pub.name}`, {
              headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
              cache: 'no-store',
            });
            if (pubRes.ok) {
              const pubData = await pubRes.json();
              const groups = (pubData.value || []) as Array<{ name: string }>;
              for (const grp of groups) {
                try {
                  const grpRes = await fetch(`${apiRoot}/${pub.name}/${grp.name}`, {
                    headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
                    cache: 'no-store',
                  });
                  if (grpRes.ok) {
                    const grpData = await grpRes.json();
                    const versions = (grpData.value || []) as Array<{ name: string }>;
                    for (const ver of versions) {
                      discoveredUrls.push(`${apiRoot}/${pub.name}/${grp.name}/${ver.name}/companies(${ctx.companyId})/custLedgerEntries`);
                    }
                  }
                } catch {}
              }
            }
          } catch {}
        }
      }
    } catch {}
    discoveredCustomApiEndpointsCache.set(cacheScope, { urls: discoveredUrls, ts: Date.now() });
    candidateEndpointUrls.push(...discoveredUrls);
  }

  // Rutas API habituales de extensiones AIT / JSV / Craze
  candidateEndpointUrls.push(`${ctx.root}/api/ait/integrations/v1.0/companies(${ctx.companyId})/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.root}/api/ait/api/v1.0/companies(${ctx.companyId})/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.root}/api/ait/v1.0/companies(${ctx.companyId})/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.root}/api/jsv/integrations/v1.0/companies(${ctx.companyId})/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.root}/api/jsv/api/v1.0/companies(${ctx.companyId})/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.root}/api/jsv/v1.0/companies(${ctx.companyId})/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.root}/api/craze/integrations/v1.0/companies(${ctx.companyId})/custLedgerEntries`);
  candidateEndpointUrls.push(`${ctx.root}/api/v2.0/companies(${ctx.companyId})/custLedgerEntries`);

  // Servicios estándar OData comprobados
  candidateEndpointUrls.push(`${ctx.odataCompanyBase}/Customer_ledger_entries`);
  candidateEndpointUrls.push(`${ctx.odataCompanyBase}/Movs_clientes`);
  candidateEndpointUrls.push(`${ctx.odataCompanyBase}/Customer_Ledger_Entries`);
  candidateEndpointUrls.push(`${ctx.odataCompanyBase}/Movs_Clientes`);

  const uniqueEndpoints = Array.from(new Set(candidateEndpointUrls));

  let bestFailureResult: any = null;

  for (const endpointUrl of uniqueEndpoints) {
    try {
      // Extraer nombre legible para logs y visualización
      const endpointName = endpointUrl.split('/').pop()?.split('(')[0] || 'custLedgerEntries';

      // Consultar el registro con múltiples filtros compatibles (entryNo, Entry_No, documentNo)
      const filterQueries = [
        `entryNo eq ${item.entryNo}`,
        `Entry_No eq ${item.entryNo}`,
        `entryNumber eq ${item.entryNo}`,
        `documentNo eq '${item.documentNo}'`,
        `Document_No eq '${item.documentNo}'`,
      ];

      let record: any = null;
      let recordUrlUsed = '';

      for (const f of filterQueries) {
        const sep = endpointUrl.includes('?') ? '&' : '?';
        const qUrl = `${endpointUrl}${sep}$filter=${encodeURIComponent(f)}&$top=1`;
        try {
          const gRes = await fetch(qUrl, {
            headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
            cache: 'no-store',
          });
          if (gRes.ok) {
            const gData = await gRes.json();
            const rec = gData?.value?.[0];
            if (rec) {
              record = rec;
              recordUrlUsed = qUrl;
              break;
            }
          }
        } catch {}
      }

      if (!record) {
        continue;
      }

      // Analizar propiedades del registro devuelto
      const recordKeys = Object.keys(record);
      const customKeysFound = recordKeys.filter(k => !k.startsWith('@') && !STANDARD_PAGE25_KEYS.has(k));
      const sampleRecordToReturn = Object.fromEntries(
        Object.entries(record).filter(([k]) => !k.startsWith('@') && !k.startsWith('Dimension'))
      );

      // 1. Campo Fecha recepción: Priorizar 'receiptDate' (indicado por el técnico) y 'AIT_Receipt_Date'
      const receiptDateKey = recordKeys.find(k => /^receiptDate$/i.test(k))
        || recordKeys.find(k => /^AIT_Receipt_Date$/i.test(k))
        || recordKeys.find(k => /receipt.*date|date.*receipt/i.test(k))
        || recordKeys.find(k => /fecha.*(?:recep|conf|pago|ent|doc_recibido)/i.test(k))
        || recordKeys.find(k => /recep|receipt/i.test(k));

      // 2. Campo Banco cobro: Priorizar 'paymentBank' (indicado por el técnico) y 'AIT_Payment_Bank'
      const bankKey = recordKeys.find(k => /^paymentBank$/i.test(k))
        || recordKeys.find(k => /^AIT_Payment_Bank$/i.test(k))
        || recordKeys.find(k => /payment.*bank|bank.*payment/i.test(k))
        || recordKeys.find(k => /banco.*cobro|cobro.*banco|collection.*bank/i.test(k))
        || recordKeys.find(k => /banco/i.test(k) && !/type|tipo/i.test(k))
        || recordKeys.find(k => /bank/i.test(k) && !/recipient|bal.*acc|account/i.test(k));

      // 3. Campo Fecha vencimiento: Priorizar 'aitDueDate' (indicado por el técnico), 'dueDate', 'AIT_Due_Date', 'Due_Date'
      const aitDueDateKey = recordKeys.find(k => /^aitDueDate$/i.test(k)) || recordKeys.find(k => /^AIT_Due_Date$/i.test(k));
      const standardDueDateKey = recordKeys.find(k => /^dueDate$/i.test(k)) || recordKeys.find(k => /^(Due_Date|DueDate|Fecha_Vencimiento)$/i.test(k));
      const dueDateKey = aitDueDateKey || standardDueDateKey || 'Due_Date';

      // Preparar payload de actualización con SOLO campos que la entidad realmente posea
      const patchBody: Record<string, any> = {};

      if (item.proposedReceiptDate && receiptDateKey) {
        patchBody[receiptDateKey] = item.proposedReceiptDate;
      }

      if (item.proposedBank && bankKey) {
        patchBody[bankKey] = item.proposedBank;
      }

      if (item.proposedDueDate) {
        if (aitDueDateKey && recordKeys.includes(aitDueDateKey)) {
          patchBody[aitDueDateKey] = item.proposedDueDate;
        }
        if (standardDueDateKey && recordKeys.includes(standardDueDateKey) && standardDueDateKey !== aitDueDateKey) {
          patchBody[standardDueDateKey] = item.proposedDueDate;
        }
        if (!aitDueDateKey && !standardDueDateKey && recordKeys.includes('Due_Date')) {
          patchBody['Due_Date'] = item.proposedDueDate;
        }
      }

      const etag = record['@odata.etag'] || '*';

      // Construir URLs de PATCH
      const patchUrls: string[] = [];

      // 1. editLink oficial si está presente
      if (record['@odata.editLink']) {
        const editLink = String(record['@odata.editLink']);
        patchUrls.push(
          editLink.startsWith('http')
            ? editLink
            : `${ctx.root}/${editLink.replace(/^\//, '')}`
        );
      }

      // 2. Por ID (GUID) si es una API page
      if (record.id) {
        patchUrls.push(`${endpointUrl}(${record.id})`);
      }

      // 3. Por entryNo / Entry_No
      patchUrls.push(`${endpointUrl}(${item.entryNo})`);
      patchUrls.push(`${endpointUrl}(entryNo=${item.entryNo})`);
      patchUrls.push(`${endpointUrl}(Entry_No=${item.entryNo})`);

      const uniquePatchUrls = Array.from(new Set(patchUrls));

      for (const patchUrl of uniquePatchUrls) {
        const patchRes = await fetch(patchUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${ctx.token}`,
            'Content-Type': 'application/json',
            'If-Match': etag,
            Accept: 'application/json',
          },
          body: JSON.stringify(patchBody),
        });

        if (patchRes.ok || patchRes.status === 204 || patchRes.status === 200) {
          // VERIFICACIÓN POST-PATCH: Volver a consultar directamente para confirmar el guardado real
          let verifiedDue: any = null;
          let verifiedReceipt: any = null;
          let verifiedBank: any = null;

          try {
            const vRes = await fetch(recordUrlUsed || `${endpointUrl}?$filter=entryNo eq ${item.entryNo}`, {
              headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
              cache: 'no-store',
            });
            if (vRes.ok) {
              const vData = await vRes.json();
              const vRec = vData?.value?.[0];
              if (vRec) {
                verifiedReceipt = receiptDateKey ? vRec[receiptDateKey] : null;
                verifiedBank = bankKey ? vRec[bankKey] : null;
                verifiedDue = (aitDueDateKey && vRec[aitDueDateKey]) || (standardDueDateKey && vRec[standardDueDateKey]) || vRec['Due_Date'] || null;

                const dueMatches = Boolean(verifiedDue && String(verifiedDue).startsWith(item.proposedDueDate));
                const receiptMatches = Boolean(receiptDateKey && verifiedReceipt && String(verifiedReceipt).startsWith(item.proposedReceiptDate));
                const bankMatches = Boolean(bankKey && verifiedBank && String(verifiedBank).toUpperCase() === item.proposedBank.toUpperCase());

                const allSaved = receiptMatches && bankMatches;

                if (allSaved && dueMatches) {
                  workingUpdateEndpointCache.set(cacheScope, endpointUrl);
                  return {
                    success: true,
                    entryNo: item.entryNo,
                    customFieldsUpdated: true,
                    dueDateUpdated: true,
                    serviceUsed: endpointName,
                    customKeysFound,
                    rawRecordSample: sampleRecordToReturn,
                    verifiedValues: {
                      receiptDate: verifiedReceipt,
                      paymentBank: verifiedBank,
                      dueDate: verifiedDue,
                    },
                    detectedFields: {
                      dueDateKey: aitDueDateKey || standardDueDateKey || 'dueDate',
                      receiptDateKey,
                      bankKey,
                    },
                  };
                }
              }
            }
          } catch {}

          // Si respondió 200/204 pero la verificación no confirmó el valor en BD
          const missingMsg: string[] = [];
          if (!receiptDateKey) missingMsg.push('Fecha recepción (receiptDate / AIT_Receipt_Date no detectado)');
          else if (!verifiedReceipt) missingMsg.push(`Fecha recepción ('${receiptDateKey}' devuelto vacío tras guardar)`);

          if (!bankKey) missingMsg.push('Banco cobro (paymentBank / AIT_Payment_Bank no detectado)');
          else if (!verifiedBank) missingMsg.push(`Banco cobro ('${bankKey}' devuelto vacío tras guardar)`);

          if (!bestFailureResult) {
            bestFailureResult = {
              success: false,
              entryNo: item.entryNo,
              customFieldsUpdated: false,
              dueDateUpdated: verifiedDue === item.proposedDueDate,
              serviceUsed: endpointName,
              customKeysFound,
              rawRecordSample: sampleRecordToReturn,
              verifiedValues: { dueDate: verifiedDue, receiptDate: verifiedReceipt, paymentBank: verifiedBank },
              detectedFields: {
                dueDateKey,
                receiptDateKey: receiptDateKey || undefined,
                bankKey: bankKey || undefined,
              },
              error: `BC respondió OK (204), pero los datos no quedaron grabados. Campos pendientes: ${missingMsg.join(', ')}.`,
            };
          }
          continue;
        }

        const errText = await patchRes.text().catch(() => '');

        if (patchRes.status === 400 && errText.includes('does not exist on type')) {
          if (!bestFailureResult) {
            bestFailureResult = {
              success: false,
              entryNo: item.entryNo,
              customFieldsUpdated: false,
              dueDateUpdated: false,
              serviceUsed: endpointName,
              customKeysFound,
              rawRecordSample: sampleRecordToReturn,
              error: `Error en endpoint '${endpointName}': ${errText}`,
            };
          }
          continue;
        }

        if (!bestFailureResult) {
          bestFailureResult = {
            success: false,
            entryNo: item.entryNo,
            customFieldsUpdated: false,
            dueDateUpdated: false,
            serviceUsed: endpointName,
            error: `BC (${patchRes.status}) en '${endpointName}': ${errText}`,
          };
        }
      }
    } catch (e: any) {
      if (!bestFailureResult) {
        bestFailureResult = {
          success: false,
          entryNo: item.entryNo,
          customFieldsUpdated: false,
          dueDateUpdated: false,
          error: e.message,
        };
      }
    }
  }

  return bestFailureResult || {
    success: false,
    entryNo: item.entryNo,
    customFieldsUpdated: false,
    dueDateUpdated: false,
    error: 'No se pudo actualizar el movimiento en Business Central. No se encontró el endpoint custLedgerEntries con los campos indicados.',
  };
}


/**
 * Adjunta el PDF del Confirming a la factura o abono correspondiente en Business Central
 */
export async function attachPdfToMovement(
  ctx: BcContext,
  documentNo: string,
  fileName: string,
  fileBytes: Uint8Array
): Promise<{ success: boolean; target?: string; error?: string }> {
  try {
    const cleanDoc = documentNo.trim();
    const numOnly = cleanDoc.replace(/^[^\d]+/, '');

    // 1. Buscar en facturas de venta (salesInvoices)
    const filters = [
      `number eq '${cleanDoc}'`,
      ...(numOnly && numOnly !== cleanDoc ? [`contains(number, '${numOnly}')`] : []),
    ];

    for (const f of filters) {
      try {
        const u = `${ctx.apiBase}/salesInvoices?$filter=${encodeURIComponent(f)}&$top=1`;
        const res = await fetch(u, {
          headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json();
          const inv = data?.value?.[0];
          if (inv?.id) {
            await attachFile(ctx, inv.id, { name: fileName, data: fileBytes }, 'Sales Invoice');
            return { success: true, target: `Sales Invoice ${inv.number}` };
          }
        }
      } catch {}
    }

    // 2. Buscar en abonos de venta (salesCreditMemos)
    for (const f of filters) {
      try {
        const u = `${ctx.apiBase}/salesCreditMemos?$filter=${encodeURIComponent(f)}&$top=1`;
        const res = await fetch(u, {
          headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json();
          const memo = data?.value?.[0];
          if (memo?.id) {
            await attachFile(ctx, memo.id, { name: fileName, data: fileBytes }, 'Sales Credit Memo');
            return { success: true, target: `Sales Credit Memo ${memo.number}` };
          }
        }
      } catch {}
    }

    return { success: false, error: `No se encontró la factura ${documentNo} en las APIs de venta de BC para adjuntar el PDF.` };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}
