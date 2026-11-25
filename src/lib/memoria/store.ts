import prisma from "@/lib/prisma";
import type { SavedValues } from "./types";

/* Valores introducidos a mano en la memoria (tabla memoria_values). */

export const companyKey = (conn: {
  tenantId: string;
  environment: string;
  companyId?: string;
}) => `${conn.tenantId}|${conn.environment}|${conn.companyId}`;

const memFallback = new Map<string, unknown>();
let tableEnsured = false;

async function ensureTable() {
  if (tableEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS memoria_values (
      company_key TEXT NOT NULL,
      fiscal_year INTEGER NOT NULL,
      field_key   TEXT NOT NULL,
      value       TEXT NOT NULL,
      updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (company_key, fiscal_year, field_key)
    )
  `);
  tableEnsured = true;
}

function parseStoredValue(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function loadValues(key: string, year: number): Promise<SavedValues> {
  const out: SavedValues = {};
  const prefix = `${key}::${year}::`;
  for (const [k, v] of memFallback) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  try {
    await ensureTable();
    const rows = await prisma.memoriaValue.findMany({
      where: { companyKey: key, fiscalYear: year },
      select: { fieldKey: true, value: true },
    });
    for (const r of rows) {
      out[r.fieldKey] = parseStoredValue(r.value);
    }
  } catch (err) {
    console.warn("[memoria/store] loadValues fallback:", (err as Error).message);
  }
  return out;
}

export async function saveValue(
  key: string,
  year: number,
  field: string,
  value: unknown,
): Promise<void> {
  const mKey = `${key}::${year}::${field}`;
  if (value === null || value === undefined) {
    memFallback.delete(mKey);
    try {
      await ensureTable();
      await prisma.memoriaValue.deleteMany({
        where: { companyKey: key, fiscalYear: year, fieldKey: field },
      });
    } catch (err) {
      console.warn("[memoria/store] delete fallback:", (err as Error).message);
    }
    return;
  }
  memFallback.set(mKey, value);
  const serialized = JSON.stringify(value);
  try {
    await ensureTable();
    await prisma.memoriaValue.upsert({
      where: {
        companyKey_fiscalYear_fieldKey: {
          companyKey: key,
          fiscalYear: year,
          fieldKey: field,
        },
      },
      create: {
        companyKey: key,
        fiscalYear: year,
        fieldKey: field,
        value: serialized,
      },
      update: {
        value: serialized,
        updatedAt: new Date(),
      },
    });
  } catch (err) {
    console.warn("[memoria/store] saveValue fallback:", (err as Error).message);
  }
}

/** Guarda varios valores de golpe (p. ej. una importación de Excel). null = borrar. */
export async function saveValues(
  key: string,
  year: number,
  entries: [string, unknown][],
): Promise<void> {
  if (!entries.length) return;
  for (const [field, value] of entries) {
    const mKey = `${key}::${year}::${field}`;
    if (value === null || value === undefined) memFallback.delete(mKey);
    else memFallback.set(mKey, value);
  }
  const del = entries.filter(([, v]) => v === null || v === undefined).map(([k]) => k);
  const put = entries.filter(([, v]) => v !== null && v !== undefined);
  try {
    await ensureTable();
    await prisma.$transaction([
      ...(del.length
        ? [prisma.memoriaValue.deleteMany({ where: { companyKey: key, fiscalYear: year, fieldKey: { in: del } } })]
        : []),
      ...put.map(([field, value]) =>
        prisma.memoriaValue.upsert({
          where: { companyKey_fiscalYear_fieldKey: { companyKey: key, fiscalYear: year, fieldKey: field } },
          create: { companyKey: key, fiscalYear: year, fieldKey: field, value: JSON.stringify(value) },
          update: { value: JSON.stringify(value), updatedAt: new Date() },
        }),
      ),
    ]);
  } catch (err) {
    console.warn("[memoria/store] saveValues fallback:", (err as Error).message);
  }
}
