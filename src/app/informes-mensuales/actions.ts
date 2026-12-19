"use server";

import { getReportSource } from "@/app/_informe/source";
import { CAMP_VALID } from "@/lib/informes/informe";
import { saveValues } from "@/lib/memoria/store";
import { clauInforme, prefix } from "./claus";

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
    if (src?.kind !== "bc" || src.id !== sid)
      return { ok: false, error: "Canvi no desat: l’empresa oberta ja no és la d’aquesta pàgina. Recarrega-la. / Cambio no guardado: la empresa abierta ya no es la de esta página. Recárgala." };
    await saveValues(clauInforme(src.key), any, entries.map(([k, v]) => [prefix(mes) + k, v]));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
