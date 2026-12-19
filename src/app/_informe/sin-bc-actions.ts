"use server";

import { refresh } from "next/cache";
import { defaultYear } from "@/lib/i18n";
import { excelSlot } from "@/lib/memoria/excel-import";
import { NEW_SLOT, REGISTRY_YEAR, TEMP_SLOT, isSlot } from "@/lib/memoria/sin-bc";
import { deleteCompanyValues, loadTrackingRows, loadValues, saveValues } from "@/lib/memoria/store";
import type { SavedValues } from "@/lib/memoria/types";
import { excelKeyFor, excelKeyPrefix, getReportSource, setExcelSlot } from "./source";

/*
 * Empresas sin BC guardadas en la app (Empresa activa › Sin empresa de BC). Igual en todas las apps:
 * lo propio de cada una (clave de guardado, empresa activa) está en source.ts.
 */

export type ExcelCompanyItem = { slot: string; name: string; nrt: string };

const str = (v: unknown) => (typeof v === "string" ? v : "");
const fail = (err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) });

/** Empresas sin BC guardadas (las del cliente, si la app separa clientes) y la que está abierta. */
export async function listExcelCompaniesAction(): Promise<{ ok: boolean; items?: ExcelCompanyItem[]; current?: string; error?: string }> {
  try {
    const [prefix, src] = await Promise.all([excelKeyPrefix(), getReportSource()]);
    const y = defaultYear();
    // Las guardadas en la app (ejercicio 0) y, por si son de antes de que existiera esta lista,
    // las que tienen datos importados del ejercicio en curso o del anterior.
    const [reg, cur, prev] = await Promise.all([loadTrackingRows(REGISTRY_YEAR), loadTrackingRows(y), loadTrackingRows(y - 1)]);
    const items = new Map<string, ExcelCompanyItem>();
    for (const rows of [prev, cur, reg]) {
      for (const [key, v] of rows) {
        if (!key.startsWith(prefix)) continue;
        const slot = key.slice(prefix.length);
        if (!isSlot(slot) || slot === TEMP_SLOT || slot === NEW_SLOT || !str(v["n1.nom"])) continue;
        items.set(slot, { slot, name: str(v["n1.nom"]), nrt: str(v["n1.nrt"]) });
      }
    }
    const list = [...items.values()].sort((a, b) => a.name.localeCompare(b.name, "ca"));
    return { ok: true, items: list, current: src?.kind === "excel" ? src.slot : undefined };
  } catch (err) {
    return fail(err);
  }
}

/** Abre una empresa sin BC (NEW_SLOT = ninguna todavía: para importar un Excel nuevo). */
export async function selectExcelCompanyAction(slot: string): Promise<{ ok: boolean; error?: string }> {
  const src = await getReportSource();
  if (src?.kind !== "excel" || !isSlot(slot)) return { ok: false, error: "Empresa no vàlida" };
  await setExcelSlot(slot);
  refresh();
  return { ok: true };
}

/** Guarda la empresa en la lista de empresas sin BC (nombre y NRT). */
export async function registerExcelCompanyAction(slot: string, name: string, nrt: string): Promise<{ ok: boolean; error?: string }> {
  const src = await getReportSource();
  if (src?.kind !== "excel" || !isSlot(slot) || slot === TEMP_SLOT || slot === NEW_SLOT) return { ok: false, error: "Empresa no vàlida" };
  if (!name.trim() || name.length > 200 || nrt.length > 50) return { ok: false, error: "Nom no vàlid" };
  try {
    await saveValues(await excelKeyFor(slot), REGISTRY_YEAR, [
      ["n1.nom", name.trim()],
      ["n1.nrt", nrt.trim() || null],
    ]);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** ¿La empresa ya está guardada en la app? (o tiene datos de antes de que existiera la lista). */
export async function excelCompanySavedAction(slot: string, year: number): Promise<{ ok: boolean; saved?: boolean; error?: string }> {
  const src = await getReportSource();
  if (src?.kind !== "excel" || !isSlot(slot)) return { ok: false, error: "Empresa no vàlida" };
  try {
    const key = await excelKeyFor(slot);
    const [reg, data] = await Promise.all([loadValues(key, REGISTRY_YEAR), loadValues(key, year)]);
    return { ok: true, saved: !!str(reg["n1.nom"]) || Object.keys(data).length > 0 };
  } catch (err) {
    return fail(err);
  }
}

/** Nueva empresa sin BC a partir de la razón social escrita a mano; queda abierta. */
export async function createExcelCompanyAction(name: string): Promise<{ ok: boolean; slot?: string; error?: string }> {
  const nom = name.trim();
  if (!nom || nom.length > 200) return { ok: false, error: "Nom no vàlid" };
  const slot = excelSlot({ name: nom, nrt: "", year: null });
  const r = await registerExcelCompanyAction(slot, nom, "");
  if (!r.ok) return r;
  await setExcelSlot(slot);
  refresh();
  return { ok: true, slot };
}

/**
 * Elimina una empresa sin BC: sale de la lista y se borran todos sus datos guardados de todos los
 * ejercicios (importes del Excel, textos, estados del Seguiment). Si era la abierta, se cierra.
 */
export async function deleteExcelCompanyAction(slot: string): Promise<{ ok: boolean; error?: string }> {
  const src = await getReportSource();
  if (src?.kind !== "excel" || !isSlot(slot) || slot === NEW_SLOT) return { ok: false, error: "Empresa no vàlida" };
  try {
    await deleteCompanyValues(await excelKeyFor(slot));
    if (src.slot === slot) await setExcelSlot(NEW_SLOT);
    refresh();
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Guarda en la app la empresa importada «sin guardar» (copia sus datos del ejercicio a su propia clave). */
export async function saveTempCompanyAction(year: number): Promise<{ ok: boolean; error?: string }> {
  const src = await getReportSource();
  if (src?.kind !== "excel" || src.slot !== TEMP_SLOT || !Number.isInteger(year)) return { ok: false, error: "Empresa no vàlida" };
  try {
    const values: SavedValues = await loadValues(src.key, year);
    const name = str(values["n1.nom"]);
    if (!name) return { ok: false, error: "L’Excel no té el nom de l’empresa" };
    const slot = excelSlot({ name, nrt: str(values["n1.nrt"]), year: null });
    const key = await excelKeyFor(slot);
    await saveValues(key, year, Object.entries(values));
    await saveValues(key, REGISTRY_YEAR, [
      ["n1.nom", name],
      ["n1.nrt", str(values["n1.nrt"]) || null],
    ]);
    await saveValues(src.key, year, Object.keys(values).map((k) => [k, null]));
    await setExcelSlot(slot);
    refresh();
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}
