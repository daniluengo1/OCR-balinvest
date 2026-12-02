import * as XLSX from 'xlsx';

// Lector de extractos bancarios (Excel .xls/.xlsx, CSV y Norma 43).
// Cada banco exporta columnas distintas; lo que importa es fecha, concepto e importe.
// Se reconocen las cabeceras en catalán, castellano, inglés y francés.

export interface StatementMovement {
  id: string;
  date: string; // YYYY-MM-DD (fecha de operación)
  valueDate?: string; // YYYY-MM-DD
  description: string;
  amount: number; // positivo = entrada, negativo = salida
  balance?: number;
  sourceFile: string;
}

export interface ParsedStatement {
  movements: StatementMovement[];
  iban?: string;
  currency?: string;
  files: Array<{ name: string; rows: number; error?: string }>;
  duplicatesRemoved: number;
}

type Role = 'date' | 'valueDate' | 'desc' | 'amount' | 'debit' | 'credit' | 'balance' | 'currency' | 'account';

const norm = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function headerRole(raw: unknown): Role | null {
  const h = norm(raw).replace(/[:.]$/, '');
  if (!h || h.length > 65) return null;
  if (/valor|valeur|value/.test(h)) return 'valueDate';
  if (
    /^(data|fecha|date|datum)\b/.test(h) ||
    /^f\.\s*(?:op|oper|contab|mov|emision|fecha)?/.test(h) ||
    /^f\s+(?:op|oper|contab|mov)\b/.test(h) ||
    /\b(?:fecha|data)\b/.test(h) ||
    /booking date|buchungstag/.test(h)
  ) return 'date';
  if (/saldo|balance|solde|\bdisponible\b/.test(h)) return 'balance';
  if (/^(moneda|divisa|currency|devise|waehrung)\b/.test(h)) return 'currency';
  if (/(debit|debe|carrec|cargo|salida).*(credit|haber|abonament|abono|entrada|ingreso)|(credit|haber|abonament|abono|entrada|ingreso).*(debit|debe|carrec|cargo|salida)/.test(h)) return 'amount';
  if (/^(debit|debe|carrec|cargo|cargos|sortida|salida|debito)s?\b/.test(h)) return 'debit';
  if (/^(credit|haber|abonament|abono|abonos|entrada|ingres|ingreso|credito)s?\b/.test(h)) return 'credit';
  if (/\b(import|importe|amount|montant|betrag|quantitat|cantidad)\b|^imp\./.test(h)) return 'amount';
  if (/concept|detall|detalle|descrip|operacio|transacci|libelle|observ|beneficiar|ordenant|remitent|verwendungszweck|movimient|moviment|mas datos|comentari|^text|^referenc/.test(h)) return 'desc';
  if (/^(compte|cuenta|account|iban|auftragskonto)\b/.test(h)) return 'account';
  return null;
}

const IBAN_RE = /\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?)\b/;

function findIban(text: string): string | undefined {
  const m = String(text || '').toUpperCase().match(IBAN_RE);
  if (!m) return undefined;
  const iban = m[1].replace(/\s+/g, '');
  return iban.length >= 15 && iban.length <= 34 ? iban : undefined;
}

// Importe: número de Excel o texto con formato europeo (1.234,56) o internacional (1,234.56)
export function parseAmount(val: unknown): number | null {
  if (val == null || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  let s = String(val).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/-$/.test(s)) {
    neg = true;
    s = s.slice(0, -1);
  }
  s = s.replace(/[€$£\s]|EUR|USD|GBP|CHF/gi, '');
  if (s.includes(',') && s.includes('.')) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  if (!/^[-+]?\d*\.?\d+$/.test(s)) return null;
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -Math.abs(n) : n;
}

const pad = (n: number) => String(n).padStart(2, '0');

// Fecha: número de serie de Excel o texto dd/mm/aaaa, dd.mm.aa, aaaa-mm-dd...
export function parseDate(val: unknown): string | null {
  if (val == null || val === '') return null;
  if (typeof val === 'number') {
    if (val < 20000 || val > 80000) return null;
    const d = XLSX.SSF.parse_date_code(val);
    return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : null;
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}`;
  }
  const s = String(val).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
  if (m) {
    let y = +m[3];
    if (m[3].length === 2) y += 2000;
    return valid(y, +m[2], +m[1]);
  }
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  return null;
}

function valid(y: number, mo: number, d: number): string | null {
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

const SKIP_DESC = /^(saldo anterior|saldo inicial|saldo final|saldo actual|suma (de )?moviments|suma movimientos|total|totales|opening balance|closing balance)\b/i;

interface RawMovement {
  date: string;
  valueDate?: string;
  description: string;
  amount: number;
  balance?: number;
}

// Convierte una tabla (filas de celdas) en movimientos, detectando la fila de cabecera
function rowsToMovements(rows: unknown[][]): { movements: RawMovement[]; iban?: string; currency?: string } {
  let headerIdx = -1;
  let roles: Array<Role | null> = [];
  const maxScan = Math.min(rows.length, 80);

  const isHeaderMatch = (rr: Array<Role | null>) => {
    const has = (x: Role) => rr.includes(x);
    return (has('date') || has('valueDate')) && (has('amount') || (has('debit') && has('credit')));
  };

  for (let r = 0; r < maxScan; r++) {
    const rr = (rows[r] || []).map(headerRole);
    if (isHeaderMatch(rr)) {
      headerIdx = r;
      roles = rr;
      break;
    }
  }

  // Fallback 1: Cabecera dividida en 2 filas contiguas (p. ej. "Fecha" arriba y "Operación / Valor" abajo)
  if (headerIdx === -1) {
    for (let r = 0; r < maxScan - 1; r++) {
      const rowA = rows[r] || [];
      const rowB = rows[r + 1] || [];
      const len = Math.max(rowA.length, rowB.length);
      const combined: Array<Role | null> = [];
      for (let c = 0; c < len; c++) {
        const a = String(rowA[c] ?? '').trim();
        const b = String(rowB[c] ?? '').trim();
        combined.push(headerRole(b) || headerRole(`${a} ${b}`.trim()) || headerRole(a));
      }
      if (isHeaderMatch(combined)) {
        headerIdx = r + 1;
        roles = combined;
        break;
      }
    }
  }

  // Fallback 2: Detección heurística por contenido (cuando el banco usa nombres de columna atípicos o sin cabecera estándar)
  if (headerIdx === -1) {
    for (let r = 0; r < Math.min(rows.length, 80); r++) {
      const row = rows[r] || [];
      const dateCols: number[] = [];
      const numCols: number[] = [];
      const textCols: number[] = [];
      for (let c = 0; c < row.length; c++) {
        const val = row[c];
        if (val == null || String(val).trim() === '') continue;
        if (parseDate(val)) {
          dateCols.push(c);
        } else if (parseAmount(val) != null && !/^[A-Z]{2}\d{2}/i.test(String(val).trim())) {
          numCols.push(c);
        } else if (String(val).trim().length >= 3 && !/^[A-Z]{3}$/.test(String(val).trim())) {
          textCols.push(c);
        }
      }
      if (dateCols.length >= 1 && numCols.length >= 1) {
        headerIdx = r - 1;
        roles = new Array(row.length).fill(null);
        roles[dateCols[0]] = 'date';
        if (dateCols.length >= 2) roles[dateCols[1]] = 'valueDate';
        roles[numCols[0]] = 'amount';
        if (numCols.length >= 2) roles[numCols[numCols.length - 1]] = 'balance';
        for (const tc of textCols) roles[tc] = 'desc';
        break;
      }
    }
  }

  if (headerIdx === -1 && roles.length === 0) {
    const sampleHeaders = rows
      .slice(0, 10)
      .map((r) => (r || []).map((c) => String(c ?? '').trim()).filter(Boolean).slice(0, 8).join(' | '))
      .filter(Boolean)
      .slice(0, 3)
      .join(' // ');
    throw new Error(
      `No se encuentra la fila de cabecera (fecha e importe) en el fichero.${sampleHeaders ? ` Primeras filas detectadas: [${sampleHeaders}]` : ''}`
    );
  }

  const idx = (x: Role) => roles.indexOf(x);
  const descCols = roles.map((x, i) => (x === 'desc' ? i : -1)).filter((i) => i >= 0);
  const rawDateCol = idx('date');
  const rawValueCol = idx('valueDate');
  const dateCol = rawDateCol >= 0 ? rawDateCol : rawValueCol;
  const valueCol = rawDateCol >= 0 ? rawValueCol : -1;
  const amountCol = idx('amount');
  const debitCol = idx('debit');
  const creditCol = idx('credit');
  const balanceCol = idx('balance');
  const currencyCol = idx('currency');
  const accountCol = idx('account');

  let iban: string | undefined;
  let currency: string | undefined;
  for (let r = 0; r < headerIdx; r++) {
    const text = (rows[r] || []).join(' ');
    iban = iban || findIban(text);
    const cur = text.match(/\b(EUR|USD|GBP|CHF)\b/);
    if (cur) currency = currency || cur[1];
  }

  const movements: RawMovement[] = [];
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const date = parseDate(row[dateCol]);
    if (!date) continue;

    const parts: string[] = [];
    for (const c of descCols) {
      const t = String(row[c] ?? '').replace(/\s+/g, ' ').trim();
      if (t && !parts.some((p) => norm(p) === norm(t))) parts.push(t);
    }
    const description = parts.join(' - ');
    if (SKIP_DESC.test(description)) continue;

    let amount: number | null = null;
    if (amountCol >= 0) amount = parseAmount(row[amountCol]);
    if (amount == null && (debitCol >= 0 || creditCol >= 0)) {
      const deb = debitCol >= 0 ? parseAmount(row[debitCol]) : null;
      const cre = creditCol >= 0 ? parseAmount(row[creditCol]) : null;
      if (deb != null || cre != null) amount = (cre ? Math.abs(cre) : 0) - (deb ? Math.abs(deb) : 0);
    }
    if (amount == null || amount === 0) continue;

    if (accountCol >= 0) iban = iban || findIban(String(row[accountCol] ?? ''));
    if (currencyCol >= 0) {
      const c = String(row[currencyCol] ?? '').trim().toUpperCase();
      if (/^[A-Z]{3}$/.test(c)) currency = currency || c;
    }
    const balance = balanceCol >= 0 ? parseAmount(row[balanceCol]) : null;
    movements.push({
      date,
      valueDate: valueCol >= 0 ? parseDate(row[valueCol]) || undefined : undefined,
      description: description || 'Moviment bancari',
      amount: Math.round(amount * 100) / 100,
      balance: balance == null ? undefined : Math.round(balance * 100) / 100,
    });
  }

  // Los bancos suelen listar del más reciente al más antiguo: se deja en orden cronológico
  if (movements.length > 1 && movements[0].date > movements[movements.length - 1].date) movements.reverse();
  return { movements, iban, currency };
}

function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 15);
  let best = ';';
  let bestScore = -1;
  for (const d of [';', ',', '\t', '|']) {
    const counts = lines.map((l) => splitCsvLine(l, d).length);
    const score = counts.filter((c) => c >= 3).length * 10 + Math.max(0, ...counts);
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (c === delimiter && !q) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function decodeText(buf: Buffer): string {
  const utf8 = buf.toString('utf8');
  return utf8.includes('�') ? buf.toString('latin1') : utf8.replace(/^﻿/, '');
}

// Norma 43 (Cuaderno 43 AEB)
function parseNorma43(text: string): { movements: RawMovement[]; iban?: string; currency?: string } {
  const movements: RawMovement[] = [];
  let current: RawMovement | null = null;
  const yymmdd = (s: string) => valid(2000 + +s.slice(0, 2), +s.slice(2, 4), +s.slice(4, 6));
  for (const line of text.split(/\r?\n/)) {
    const code = line.slice(0, 2);
    if (code === '22') {
      if (current) movements.push(current);
      const date = yymmdd(line.slice(10, 16));
      const valueDate = yymmdd(line.slice(16, 22)) || undefined;
      const amt = parseInt(line.slice(28, 42), 10) / 100;
      const amount = line.slice(27, 28) === '1' ? -amt : amt;
      current = date ? { date, valueDate, description: line.slice(52).trim(), amount } : null;
    } else if (code === '23' && current) {
      const extra = line.slice(4).replace(/\s+/g, ' ').trim();
      if (extra) current.description = `${current.description} ${extra}`.trim();
    } else if (code === '33' && current) {
      movements.push(current);
      current = null;
    }
  }
  if (current) movements.push(current);
  return { movements: movements.map((m) => ({ ...m, description: m.description || 'Moviment bancari' })) };
}

// Recalcula el rango real !ref de una hoja Excel cuando el generador bancario (p. ej. BBVA) escribe un <dimension> truncado
function ensureFullSheetRange(ws: XLSX.WorkSheet) {
  let minR = Infinity;
  let maxR = -1;
  let minC = Infinity;
  let maxC = -1;
  for (const key of Object.keys(ws)) {
    if (key[0] === '!') continue;
    const cell = XLSX.utils.decode_cell(key);
    if (cell.r < minR) minR = cell.r;
    if (cell.r > maxR) maxR = cell.r;
    if (cell.c < minC) minC = cell.c;
    if (cell.c > maxC) maxC = cell.c;
  }
  if (maxR >= 0 && maxC >= 0) {
    ws['!ref'] = XLSX.utils.encode_range({
      s: { r: minR, c: minC },
      e: { r: maxR, c: maxC },
    });
  }
}

function parseOne(buf: Buffer, filename: string) {
  const lower = filename.toLowerCase();
  if (/\.(n43|c43|aeb|q43)$/.test(lower)) return parseNorma43(buf.toString('latin1'));
  if (/\.(csv|txt)$/.test(lower)) {
    const text = decodeText(buf);
    if (/^11\d{18}/.test(text) && /\n22/.test(text)) return parseNorma43(text);
    const d = detectDelimiter(text);
    const rows = text.split(/\r?\n/).map((l) => splitCsvLine(l, d));
    return rowsToMovements(rows);
  }
  const wb = XLSX.read(buf, { type: 'buffer', raw: false, cellDates: false });
  let lastError: Error | null = null;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    ensureFullSheetRange(ws);
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: true });
    try {
      const res = rowsToMovements(rows);
      if (res.movements.length) return res;
    } catch (e: any) {
      lastError = e;
    }
  }
  throw lastError || new Error('El fichero no contiene movimientos.');
}

const key = (m: RawMovement) => `${m.date}|${m.amount.toFixed(2)}|${norm(m.description)}|${m.balance ?? ''}`;

// Lee varios ficheros del mismo banco. Si se solapan (p. ej. «del 1 al 25» y «del 25 al 31»),
// los movimientos repetidos se cuentan una sola vez: de cada movimiento idéntico se queda
// el máximo de veces que aparece en un mismo fichero.
export function parseStatements(files: Array<{ name: string; data: Buffer }>): ParsedStatement {
  const perFile: Array<{ name: string; movements: RawMovement[] }> = [];
  const info: ParsedStatement['files'] = [];
  let iban: string | undefined;
  let currency: string | undefined;
  for (const f of files) {
    try {
      const r = parseOne(f.data, f.name);
      perFile.push({ name: f.name, movements: r.movements });
      info.push({ name: f.name, rows: r.movements.length });
      iban = iban || r.iban;
      currency = currency || r.currency;
    } catch (e: any) {
      info.push({ name: f.name, rows: 0, error: e?.message || 'No se pudo leer el fichero' });
    }
  }

  const maxCount = new Map<string, number>();
  for (const f of perFile) {
    const c = new Map<string, number>();
    for (const m of f.movements) c.set(key(m), (c.get(key(m)) || 0) + 1);
    for (const [k, n] of c) maxCount.set(k, Math.max(maxCount.get(k) || 0, n));
  }

  const taken = new Map<string, number>();
  const movements: StatementMovement[] = [];
  let total = 0;
  for (const f of perFile) {
    for (const m of f.movements) {
      total++;
      const k = key(m);
      const n = taken.get(k) || 0;
      if (n >= (maxCount.get(k) || 0)) continue;
      taken.set(k, n + 1);
      movements.push({ ...m, id: `${k}|${n}`, sourceFile: f.name });
    }
  }
  // Orden cronológico estable (dentro de un mismo día se respeta el orden del fichero)
  movements.sort((a, b) => a.date.localeCompare(b.date));
  return { movements, iban, currency, files: info, duplicatesRemoved: total - movements.length };
}
