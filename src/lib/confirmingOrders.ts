import { extractText, getDocumentProxy } from 'unpdf';
import { BcContext, bcFetchAll, odataUrl } from '@/lib/bcClient';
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

  let customerName = 'Bon Preu, S.A.';
  let customerCode = '1478';
  let customerVat = 'A-08665838';

  if (/BON\s*PREU/i.test(raw)) {
    customerName = 'Bon Preu, S.A.';
    customerCode = '1478';
    customerVat = 'A-08665838';
  }

  // Cuenta bancaria de abono / confirming (ej. ES4121000872530200502694)
  const ibanMatch = raw.match(/\b(ES\d{22})\b/i);
  const bankAccount = ibanMatch ? ibanMatch[1] : undefined;

  // Referencia del documento
  const refMatch = raw.match(/Ref:\s*([^\r\n\/]+(?:\/[^\r\n]+)?)/i);
  const reference = refMatch ? refMatch[1].trim() : undefined;

  // Extracción de líneas de factura:
  // Formato: Document | Data factura | Venciment | Import local | Moneda
  // Ejemplo: F26-102553B 01-07-2026 19-11-2026 46.27 EUR
  const lines: Omit<ConfirmingLine, 'found' | 'amountMatches' | 'amountDiff'>[] = [];
  const today = getTodayIsoDate();

  const rowPattern = /([A-Za-z0-9\-_]+)\s+(\d{2}[-/]\d{2}[-/]\d{4})\s+(\d{2}[-/]\d{2}[-/]\d{4})\s+([\d.,']+)\s*([A-Za-z]{3})?/g;
  let idx = 0;
  for (const m of raw.matchAll(rowPattern)) {
    idx++;
    const fullDocNo = m[1].trim();
    // Limpiar sufijo de versión de albarán/documento (ej. F26-102553B -> F26-102553)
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
      proposedBank: 'CAIXABANK',
    });
  }

  // Buscar total explícito en el documento
  let documentTotal = 0;
  const totalMatch = raw.match(/(?:TOTAL|Total|Import\s+total)?\s*([\d.,']+)(?:\s*EUR)?\s*(?:Registre|Inscrit|P[àa]gina|$)/i);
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

  // Buscar los movimientos abiertos de cliente en BC
  // Intentamos primero con servicios de Page (Customer_Ledger_Entries) o con Query (Cust_LedgerEntries)
  let bcEntries: any[] = [];
  const candidateLookupServices = [
    'Customer_Ledger_Entries',
    'CustLedgerEntriesPage',
    'CustomerLedgerEntries',
    'Movs_Clientes',
    'Cust_LedgerEntries',
  ];

  const qDoc = parsed.lines.map(l => {
    const numOnly = l.cleanDocNo.replace(/^[^\d]+/, '');
    return `Document_No eq '${l.cleanDocNo}' or contains(Document_No, '${numOnly || l.cleanDocNo}')`;
  }).join(' or ');

  const filterWithDoc = `Open eq true${qDoc ? ` and (${qDoc})` : ''}`;
  const filterByCustomer = parsed.customerCode ? `Customer_No eq '${parsed.customerCode}' and Open eq true` : '';

  for (const s of candidateLookupServices) {
    try {
      const url = odataUrl(`${ctx.odataCompanyBase}/${s}`, {
        $filter: filterWithDoc,
        $top: '500',
      });
      const entries = await bcFetchAll(url, ctx.token, 10000).catch(() => []);
      if (entries.length > 0) {
        bcEntries = entries;
        break;
      }
    } catch {}
  }

  // Si no se encontró por filtro de documento, consultar por cliente en los servicios
  if (bcEntries.length === 0 && filterByCustomer) {
    for (const s of candidateLookupServices) {
      try {
        const url = odataUrl(`${ctx.odataCompanyBase}/${s}`, {
          $filter: filterByCustomer,
          $top: '500',
        });
        const entries = await bcFetchAll(url, ctx.token, 10000).catch(() => []);
        if (entries.length > 0) {
          bcEntries = entries;
          break;
        }
      } catch {}
    }
  }

  // Cruzar cada línea del PDF con los movimientos de BC
  let matchedTotal = 0;

  for (const line of parsed.lines) {
    // Buscar coincidencia exacta o por número de factura sin prefijo
    const numOnly = line.cleanDocNo.replace(/^[^\d]+/, '');
    const matched = bcEntries.find((e: any) => {
      const doc = String(e.Document_No || '').trim();
      return doc === line.cleanDocNo || doc === line.fullDocNo || (numOnly && doc.includes(numOnly));
    });

    if (matched) {
      const bcRemainingAmount = Math.abs(parseFloat(matched.Remaining_Amount || matched.Amount || '0'));
      const diff = Math.round(Math.abs(line.amount - bcRemainingAmount) * 100) / 100;
      const amountMatches = diff <= 0.05;

      matchedTotal += bcRemainingAmount;

      lines.push({
        ...line,
        found: true,
        bcEntryNo: matched.Entry_No,
        bcDocumentNo: matched.Document_No,
        bcCustomerNo: matched.Customer_No,
        bcCustomerName: matched.Customer_Name,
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
    customerCode: parsed.customerCode,
    customerName: parsed.customerName,
    customerVat: parsed.customerVat,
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

export async function updateCustomerLedgerEntryInBc(
  ctx: BcContext,
  item: ConfirmingUpdateItem
): Promise<{ success: boolean; entryNo: number; error?: string }> {
  if (!item.entryNo) {
    return { success: false, entryNo: item.entryNo, error: 'Falta Entry_No para actualizar el movimiento' };
  }

  // Lista base de servicios candidatos para Movimientos de Clientes (Page 25 / Page 83)
  const candidateServices = [
    'Customer_Ledger_Entries',
    'CustLedgerEntriesPage',
    'CustomerLedgerEntries',
    'Cust_Entry_Edit',
    'CustEntryEdit',
    'Movs_Clientes',
    'MovsClientes',
    'Movimientos_Clientes',
    'Cust_Ledger_Entries',
    'Cust_LedgerEntries',
  ];

  // 1. Descubrir dinámicamente servicios publicados en el tenant de BC
  let discoveredServices: string[] = [];
  try {
    const rootOdataUrl = ctx.odataCompanyBase.split('/Company(')[0];
    const catalogRes = await fetch(rootOdataUrl, {
      headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
    });
    if (catalogRes.ok) {
      const catalogData = await catalogRes.json();
      const services = (catalogData.value || []) as Array<{ name: string }>;
      const matched = services
        .map(s => s.name)
        .filter(name => /cust|ledger|mov|client|entry|confirm|orden/i.test(name));
      // Priorizar los que NO sean 'Cust_LedgerEntries' (que es la Query de solo lectura)
      discoveredServices = matched.filter(n => n !== 'Cust_LedgerEntries');
    }
  } catch {}

  const servicesToTry = Array.from(new Set([...discoveredServices, ...candidateServices]));

  let detectedQueryOnly = false;
  let lastDetailedError = '';

  for (const s of servicesToTry) {
    try {
      // 2. Probar consultar el registro en este servicio para comprobar si existe y analizar sus campos
      const testUrl = odataUrl(`${ctx.odataCompanyBase}/${s}`, {
        $filter: `Entry_No eq ${item.entryNo}`,
        $top: '1',
      });

      const getRes = await fetch(testUrl, {
        headers: {
          Authorization: `Bearer ${ctx.token}`,
          Accept: 'application/json',
        },
      });

      if (!getRes.ok) {
        continue;
      }

      const getData = await getRes.json().catch(() => null);
      const record = getData?.value?.[0];
      if (!record) {
        continue;
      }

      // 3. Detectar dinámicamente los nombres de campos en este servicio
      const recordKeys = Object.keys(record);

      const dueDateKey = recordKeys.find(k => /^(Due_Date|DueDate|Fecha_Vencimiento|FechaVencimiento)$/i.test(k)) || 'Due_Date';
      const receiptDateKey = recordKeys.find(k => /recep/i.test(k)) || 'Fecha_recepcion';
      const bankKey = recordKeys.find(k => /(banco|bank)/i.test(k)) || 'Banco_cobro';

      const patchBody: Record<string, any> = {
        [dueDateKey]: item.proposedDueDate,
      };
      if (item.proposedReceiptDate) {
        patchBody[receiptDateKey] = item.proposedReceiptDate;
      }
      if (item.proposedBank) {
        patchBody[bankKey] = item.proposedBank;
      }

      const etag = record['@odata.etag'] || '*';

      // 4. Probar los formatos de llamada PATCH de ODataV4
      const patchUrls: string[] = [];
      if (record['@odata.editLink']) {
        const editLink = String(record['@odata.editLink']);
        patchUrls.push(
          editLink.startsWith('http')
            ? editLink
            : `${ctx.odataCompanyBase.split('/Company(')[0]}/${editLink}`
        );
      }
      patchUrls.push(`${ctx.odataCompanyBase}/${s}(${item.entryNo})`);
      patchUrls.push(`${ctx.odataCompanyBase}/${s}(Entry_No=${item.entryNo})`);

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
          return { success: true, entryNo: item.entryNo };
        }

        const errText = await patchRes.text().catch(() => '');

        // Detectar error de permisos (403 o mensaje de permissions)
        if (
          patchRes.status === 403 ||
          /permission|permiso|no tiene permiso|does not have.*permission/i.test(errText)
        ) {
          return {
            success: false,
            entryNo: item.entryNo,
            error: `Permiso denegado en BC (${patchRes.status}): La aplicación API no tiene permisos de modificación sobre la tabla de Movimientos de cliente (TableData 21) o los campos de JSV. En BC, ve a 'Aplicaciones de Microsoft Entra', abre tu app y asígnale el conjunto de permisos 'SUPER' o el de la extensión de JSV. Detalle: ${errText}`,
          };
        }

        // Detectar si la página tiene Editable = No
        if (
          patchRes.status === 400 &&
          /editable|not editable|no es editable/i.test(errText)
        ) {
          lastDetailedError = `La página '${s}' tiene la propiedad 'Editable = No' en Business Central. Para permitir la edición, se debe publicar en Servicios Web la Page 83 (Cust. Entry-Edit / Edición movs. clientes) o una Page con edición activada. Detalle: ${errText}`;
          break;
        }

        // Detectar Query de solo lectura
        if (patchRes.status === 501 || errText.includes('does not support modifying data')) {
          detectedQueryOnly = true;
          lastDetailedError = `El servicio '${s}' es una Query (consulta) de solo lectura en Business Central. Para habilitar la modificación, publica en 'Servicios Web' de BC la Page 25 o Page 83 con el nombre 'Customer_Ledger_Entries'.`;
          break;
        } else if (patchRes.status === 400 && errText.includes('does not exist on type')) {
          // Si alguno de los campos personalizados no existe en esta entidad, intentar actualizar sólo la fecha de vencimiento
          const fallbackBody = { [dueDateKey]: item.proposedDueDate };
          const fallbackRes = await fetch(patchUrl, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${ctx.token}`,
              'Content-Type': 'application/json',
              'If-Match': etag,
              Accept: 'application/json',
            },
            body: JSON.stringify(fallbackBody),
          });

          if (fallbackRes.ok || fallbackRes.status === 204 || fallbackRes.status === 200) {
            return {
              success: true,
              entryNo: item.entryNo,
              error: `Se actualizó la Fecha de Vencimiento (${item.proposedDueDate}), pero los campos personalizados '${receiptDateKey}' y '${bankKey}' no están publicados en el servicio '${s}' de Business Central.`,
            };
          }
          lastDetailedError = `BC (${patchRes.status}): ${errText}`;
        } else {
          lastDetailedError = `BC (${patchRes.status}): ${errText}`;
        }
      }
    } catch (e: any) {
      lastDetailedError = e.message;
    }
  }

  if (detectedQueryOnly && !lastDetailedError.includes('publica')) {
    lastDetailedError = "El servicio 'Cust_LedgerEntries' de Business Central es una Query de solo lectura. Para actualizar estos campos, publica la Page 25 o Page 83 en 'Servicios Web' de BC con el nombre 'Customer_Ledger_Entries'.";
  } else if (!lastDetailedError) {
    lastDetailedError = "No se encontró ningún servicio web editable para Movimientos de Clientes en Business Central. Es necesario dar de alta la Page 25 en 'Servicios Web' de BC con el nombre 'Customer_Ledger_Entries'.";
  }

  return { success: false, entryNo: item.entryNo, error: lastDetailedError };
}
