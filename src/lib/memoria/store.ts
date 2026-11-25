import prisma from "@/lib/prisma";
import type { SavedValues } from "./types";

/* Valores introducidos a mano en la memoria (tabla memoria_values, ver scripts/db-setup.mjs). */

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
      company_key text NOT NULL,
      fiscal_year integer NOT NULL,
      field_key   text NOT NULL,
      value       jsonb NOT NULL,
      updated_at  timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (company_key, fiscal_year, field_key)
    )
  `);
  tableEnsured = true;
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
      out[r.fieldKey] = r.value;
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
        value: value as any,
      },
      update: {
        value: value as any,
        updatedAt: new Date(),
      },
    });
  } catch (err) {
    console.warn("[memoria/store] saveValue fallback:", (err as Error).message);
  }
}
