"use server";

import { getReportSource } from "@/app/_informe/source";
import { CAMP_VALID } from "@/lib/informes/informe";
import { esSaldosAny, type SaldosAny } from "@/lib/informes/saldos";
import { esTercers, type Tercers } from "@/lib/informes/tercers";
import { NEW_SLOT, TEMP_SLOT } from "@/lib/memoria/sin-bc";
import { saveValue, saveValues } from "@/lib/memoria/store";
import { CAMP_SALDOS, campTercers, clauInforme, prefix, sidDe } from "./claus";

const ALTRA = "Canvi no desat: l’empresa oberta ja no és la d’aquesta pàgina. Recarrega-la. / Cambio no guardado: la empresa abierta ya no es la de esta página. Recárgala.";

/**
 * Guarda cambios manuales de un informe (null = volver al dato de BC).
 * sid: empresa que tenía abierta la pantalla; si ya es otra (cambiada en otra pestaña), no se guarda.
 */
export async function saveInformeAction(any: number, mes: number, sid: string, entries: [string, number | null][]): Promise<{ ok: boolean; error?: string }> {
  const ok =
    Number.isInteger(any) && any >= 2000 && any <= 2100 && Number.isInteger(mes) && mes >= 1 && mes <= 12 && Array.isArray(entries) && entries.length <= 5000 &&
    entries.every((e) => Array.isArray(e) && e.length === 2 && typeof e[0] === "string" && CAMP_VALID.test(e[0]) && (e[1] === null || (typeof e[1] === "number" && Number.isFinite(e[1]))));
  if (!ok) return { ok: false, error: "Valor no vàlid / Valor no válido" };
  try {
    const src = await getReportSource();
    if (!src || sidDe(src) !== sid) return { ok: false, error: ALTRA };
    await saveValues(clauInforme(src.key), any, entries.map(([k, v]) => [prefix(mes) + k, v]));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Guarda los documentos pendientes importados de una empresa sin BC para un cierre (null = quitarlos). */
export async function saveTercersAction(sid: string, any: number, mes: number, x: Tercers | null): Promise<{ ok: boolean; error?: string }> {
  if (!Number.isInteger(any) || any < 2000 || any > 2100 || !Number.isInteger(mes) || mes < 1 || mes > 12 || (x !== null && !esTercers(x))) return { ok: false, error: "Dades no vàlides / Datos no válidos" };
  try {
    const src = await getReportSource();
    if (src?.kind !== "excel" || sidDe(src) !== sid || src.slot === NEW_SLOT || src.slot === TEMP_SLOT) return { ok: false, error: ALTRA };
    await saveValues(clauInforme(src.key), any, [[campTercers(mes), x && { t: x }]]);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Guarda el balance de sumas y saldos importado de una empresa sin BC (sustituye el de los mismos ejercicios). */
export async function saveSaldosAction(sid: string, anys: SaldosAny[]): Promise<{ ok: boolean; error?: string }> {
  if (!Array.isArray(anys) || !anys.length || anys.length > 10 || !anys.every(esSaldosAny)) return { ok: false, error: "Dades no vàlides / Datos no válidos" };
  try {
    const src = await getReportSource();
    if (src?.kind !== "excel" || sidDe(src) !== sid || src.slot === NEW_SLOT || src.slot === TEMP_SLOT) return { ok: false, error: ALTRA };
    for (const s of anys) await saveValue(clauInforme(src.key), s.any, CAMP_SALDOS, s);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
