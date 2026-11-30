import { NEW_SLOT, excelKey } from "@/lib/memoria/sin-bc";
import { SEG_STATUSES, segChanges, segField, type SegRow, type SegStatus } from "@/lib/memoria/seguiment";
import { loadAllValues, loadTrackingRows, loadValues, saveValue, saveValues } from "@/lib/memoria/store";
import type { SavedValues } from "@/lib/memoria/types";
import { getReportSource, getTrackingScope, type TrackingScope } from "./source";

/*
 * Seguimiento de comptes anuals: todas las empresas de BC de la conexión activa y las empresas
 * sin BC importadas de Excel, con su estado (generada / validada / enviada) del ejercicio.
 * Igual en todas las apps; lo propio de cada una está en source.ts (getTrackingScope).
 */

const str = (v: unknown) => (typeof v === "string" ? v : "");
const NRT_MAX_AGE = 30 * 24 * 3600 * 1000;

// NRT de cada empresa de BC, guardado aparte (ejercicio 0) para no pedirlo a BC cada vez
async function nrtMap(scope: TrackingScope, refresh: boolean): Promise<Record<string, string>> {
  const key = `seg-nrt|${scope.scopeId}`;
  const cached = (await loadValues(key, 0).catch(() => ({}) as SavedValues)).map as { at?: string; nrts?: Record<string, string> } | undefined;
  const fresh = !refresh && cached?.at && Date.now() - Date.parse(cached.at) < NRT_MAX_AGE;
  const nrts: Record<string, string> = fresh ? { ...(cached?.nrts || {}) } : {};
  const missing = scope.companies.filter((c) => !(c.id in nrts));
  if (!missing.length) return nrts;
  let i = 0;
  const worker = async () => {
    while (i < missing.length) {
      const c = missing[i++];
      try {
        nrts[c.id] = await scope.fetchNrt(c.id);
      } catch {
        // Sin permiso o error puntual: se vuelve a intentar la próxima vez
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  await saveValue(key, 0, "map", { at: fresh && cached?.at ? cached.at : new Date().toISOString(), nrts }).catch(() => {});
  return nrts;
}

const statusOf = (v: SavedValues) => Object.fromEntries(SEG_STATUSES.map((s) => [s, str(v[segField(s)]) || undefined])) as Partial<Record<SegStatus, string>>;

export async function listSeguiment(year: number, refresh = false): Promise<{ rows: SegRow[]; bcError?: string }> {
  const [scopeRes, tracked, src] = await Promise.all([
    getTrackingScope().then((s) => ({ s }), (e: unknown) => ({ s: null, error: e instanceof Error ? e.message : String(e) })),
    loadTrackingRows(year),
    getReportSource().catch(() => null),
  ]);
  const rows: SegRow[] = [];
  const scope = scopeRes.s;
  if (scope) {
    const nrts = await nrtMap(scope, refresh);
    for (const c of scope.companies) {
      const key = scope.keyOf(c.id);
      const v = tracked.get(key) || {};
      rows.push({ key, name: c.name, nrt: str(v["n1.nrt"]) || nrts[c.id] || "", sinBc: false, current: src?.key === key, ...statusOf(v) });
    }
  }
  // Empresas sin BC: las que tienen algo importado o guardado en ese ejercicio
  for (const [key, v] of tracked) {
    if (!key.startsWith("excel|") || (key === excelKey(NEW_SLOT) && !str(v["n1.nom"]))) continue;
    rows.push({ key, name: str(v["n1.nom"]) || key.slice(6), nrt: str(v["n1.nrt"]), sinBc: true, current: src?.key === key, ...statusOf(v) });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, "ca"));
  return { rows, bcError: scope ? undefined : "error" in scopeRes ? scopeRes.error : undefined };
}

/** Marca o desmarca un estado a mano desde el listado. */
export async function setSeguiment(year: number, key: string, status: SegStatus, on: boolean): Promise<SegRow | null> {
  const scope = await getTrackingScope().catch(() => null);
  const valid = key.startsWith("excel|") || (scope && scope.companies.some((c) => scope.keyOf(c.id) === key));
  if (!valid) throw new Error("Empresa no vàlida");
  const current = await loadAllValues(key, year);
  const changes = segChanges(statusOf(current), status, on, new Date().toISOString());
  await saveValues(key, year, changes);
  const after = { ...current };
  for (const [k, v] of changes) {
    if (v === null) delete after[k];
    else after[k] = v;
  }
  return { key, name: "", nrt: "", sinBc: key.startsWith("excel|"), current: false, ...statusOf(after) };
}

/** Marca automática de la empresa activa: al descargar PDF/XML (generada) o al enviar por correo (las tres). */
export async function markActive(year: number, status: SegStatus): Promise<void> {
  try {
    const src = await getReportSource();
    if (!src) return;
    const current = await loadAllValues(src.key, year);
    await saveValues(src.key, year, segChanges(statusOf(current), status, true, new Date().toISOString()));
  } catch (e) {
    console.warn("[seguiment] no s'ha pogut marcar:", e instanceof Error ? e.message : e);
  }
}
