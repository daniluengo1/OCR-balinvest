"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { getActiveBcConnection, getLedger } from "@/lib/bc/ledger-fetch";
import { isLang } from "@/lib/i18n";
import { companyKey, saveValue } from "@/lib/memoria/store";

const validYear = (y: number) => Number.isInteger(y) && y >= 2000 && y <= 2100;

/** Guarda un campo o celda de la memoria (null = borrar y volver al valor calculado). */
export async function saveFieldAction(
  year: number,
  field: string,
  value: unknown,
): Promise<{ ok: boolean; error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Sessió no autenticada" };
  const conn = await getActiveBcConnection();
  if (!conn?.companyId) return { ok: false, error: "No hi ha empresa seleccionada" };
  if (!validYear(year)) return { ok: false, error: "Exercici no vàlid" };
  if (typeof field !== "string" || !/^[a-z0-9_.]+$/i.test(field) || field.length > 200)
    return { ok: false, error: "Camp no vàlid" };
  const ok =
    value === null ||
    ["string", "number", "boolean"].includes(typeof value) ||
    (Array.isArray(value) && value.every((v) => typeof v === "string"));
  if (!ok) return { ok: false, error: "Valor no vàlid" };
  try {
    await saveValue(companyKey(conn), year, field, value);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Vuelve a descargar la contabilidad de BC y actualiza la copia guardada. */
export async function refreshLedgerAction(
  year: number,
): Promise<{ ok: boolean; error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Sessió no autenticada" };
  const conn = await getActiveBcConnection();
  if (!conn?.companyId) return { ok: false, error: "No hi ha empresa seleccionada" };
  if (!validYear(year)) return { ok: false, error: "Exercici no vàlid" };
  try {
    await getLedger(conn, companyKey(conn), conn.companyId, year, true);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Cambia el idioma de la aplicación y de los documentos. */
export async function setLangAction(lang: string): Promise<void> {
  if (!isLang(lang)) return;
  (await cookies()).set("lang", lang, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  revalidatePath("/", "layout");
}
