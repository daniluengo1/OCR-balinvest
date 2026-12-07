"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { isLang } from "@/lib/i18n";
import { isSlot } from "@/lib/memoria/sin-bc";
import { loadValues, saveValue, saveValues } from "@/lib/memoria/store";
import type { SavedValues } from "@/lib/memoria/types";
import { excelKeyFor, getReportSource, setExcelSlot } from "./source";

const validYear = (y: number) => Number.isInteger(y) && y >= 2000 && y <= 2100;
const validField = (f: unknown) => typeof f === "string" && /^[a-z0-9_.]+$/i.test(f) && f.length <= 200;
const validValue = (v: unknown) =>
  v === null || ["string", "number", "boolean"].includes(typeof v) || (Array.isArray(v) && v.length <= 5000 && v.every((x) => typeof x === "string"));
const fail = (err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) });

/** Guarda un campo o celda de la memoria (null = borrar y volver al valor calculado). */
/** El cambio se hizo con otra empresa abierta (se ha cambiado de empresa, quizá en otra pestaña): no se guarda en la actual. */
const OTHER_COMPANY = "Aquest canvi no s’ha desat: l’empresa oberta ja no és la d’aquesta pàgina. Recarrega la pàgina.";

/** sid: empresa en la que se hizo el cambio (la que tenía abierta el editor). */
export async function saveFieldAction(year: number, field: string, value: unknown, sid?: string): Promise<{ ok: boolean; error?: string }> {
  const src = await getReportSource();
  if (!src) return { ok: false, error: "No hi ha empresa seleccionada" };
  if (sid !== undefined && src.id !== sid) return { ok: false, error: OTHER_COMPANY };
  if (!validYear(year)) return { ok: false, error: "Exercici no vàlid" };
  if (!validField(field)) return { ok: false, error: "Camp no vàlid" };
  if (!validValue(value)) return { ok: false, error: "Valor no vàlid" };
  try {
    await saveValue(src.key, year, field, value);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/**
 * Guarda varios campos de golpe (importación de Excel). Mismas reglas que saveFieldAction.
 * slot: en una empresa sin BC, la empresa del Excel importado (pasa a ser la empresa abierta).
 */
export async function saveFieldsAction(year: number, entries: [string, unknown][], slot?: string, sid?: string): Promise<{ ok: boolean; error?: string }> {
  const src = await getReportSource();
  if (!src) return { ok: false, error: "No hi ha empresa seleccionada" };
  if (sid !== undefined && src.id !== sid) return { ok: false, error: OTHER_COMPANY };
  if (!validYear(year)) return { ok: false, error: "Exercici no vàlid" };
  if (!Array.isArray(entries) || entries.length > 5000) return { ok: false, error: "Massa valors" };
  for (const e of entries) {
    if (!Array.isArray(e) || e.length !== 2 || !validField(e[0]) || !validValue(e[1])) return { ok: false, error: "Valor no vàlid" };
  }
  try {
    let key = src.key;
    if (slot !== undefined) {
      if (src.kind !== "excel" || !isSlot(slot)) return { ok: false, error: "Empresa no vàlida" };
      await setExcelSlot(slot);
      key = await excelKeyFor(slot);
    }
    await saveValues(key, year, entries);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Valores guardados de una empresa sin BC (para importar su Excel encima de lo que ya tenía). */
export async function loadExcelSlotAction(year: number, slot: string): Promise<{ ok: boolean; saved?: SavedValues; error?: string }> {
  const src = await getReportSource();
  if (src?.kind !== "excel" || !validYear(year) || !isSlot(slot)) return { ok: false, error: "Empresa no vàlida" };
  try {
    return { ok: true, saved: await loadValues(await excelKeyFor(slot), year) };
  } catch (err) {
    return fail(err);
  }
}

/** Vuelve a descargar la contabilidad de BC y actualiza la copia guardada. */
export async function refreshLedgerAction(year: number): Promise<{ ok: boolean; error?: string }> {
  const src = await getReportSource();
  if (src?.kind !== "bc") return { ok: false, error: "No hi ha empresa de Business Central seleccionada" };
  if (!validYear(year)) return { ok: false, error: "Exercici no vàlid" };
  try {
    await src.ledger(year, true);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Torna a carregar la pàgina (després d'obrir una altra empresa sense BC). */
export async function reloadReportAction(): Promise<void> {
  revalidatePath("/", "layout");
}

/** Cambia el idioma de la aplicación y de los documentos. */
export async function setLangAction(lang: string): Promise<void> {
  if (!isLang(lang)) return;
  (await cookies()).set("lang", lang, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  revalidatePath("/", "layout");
}
