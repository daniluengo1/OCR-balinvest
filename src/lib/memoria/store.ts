import prisma from "@/lib/prisma";
import { isSegField } from "./seguiment";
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

/** Valores de la memoria (sin los campos de seguimiento, que no forman parte de ella). */
export async function loadValues(key: string, year: number): Promise<SavedValues> {
  const all = await loadAllValues(key, year);
  return Object.fromEntries(Object.entries(all).filter(([k]) => !isSegField(k)));
}

/** Para el seguimiento: estados, nombre y NRT guardados de todas las empresas de un ejercicio. */
export async function loadTrackingRows(year: number): Promise<Map<string, SavedValues>> {
  const out = new Map<string, SavedValues>();
  const put = (key: string, field: string, value: unknown) => {
    if (!out.has(key)) out.set(key, {});
    out.get(key)![field] = value;
  };
  const wanted = (field: string) => isSegField(field) || field === "n1.nom" || field === "n1.nrt";
  for (const [k, v] of memFallback) {
    const [key, y, field] = k.split("::");
    if (Number(y) === year && field && wanted(field)) put(key, field, v);
  }
  try {
    await ensureTable();
    const rows = await prisma.memoriaValue.findMany({
      where: { fiscalYear: year, OR: [{ fieldKey: { startsWith: "__seg." } }, { fieldKey: { in: ["n1.nom", "n1.nrt"] } }] },
      select: { companyKey: true, fieldKey: true, value: true },
    });
    for (const r of rows) put(r.companyKey, r.fieldKey, parseStoredValue(r.value));
  } catch (err) {
    console.warn("[memoria/store] loadTrackingRows fallback:", (err as Error).message);
  }
  return out;
}

/** Valores de una empresa incluidos los de seguimiento. */
export async function loadAllValues(key: string, year: number): Promise<SavedValues> {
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
