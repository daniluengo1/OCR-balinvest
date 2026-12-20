import { getReportSource } from "@/app/_informe/source";
import { getActiveBcConnection } from "@/lib/bc/ledger-fetch";
import type { Lang } from "@/lib/i18n";
import { buildBase, CAMP_VALID, type Base, type Canvis, type Opcions } from "@/lib/informes/informe";
import { esSaldosAny, Saldos } from "@/lib/informes/saldos";
import { esTercers, type Tercers } from "@/lib/informes/tercers";
import { tercersBc } from "@/lib/informes/tercers-bc";
import { Ledger } from "@/lib/memoria/ledger";
import { excelInfo, NEW_SLOT, REGISTRY_YEAR, TEMP_SLOT } from "@/lib/memoria/sin-bc";
import { loadValues, saveValue } from "@/lib/memoria/store";
import { CAMP_SALDOS, campTercers, clauInforme, prefix, sidDe } from "./claus";

export type Carrega =
  | { base: Base; canvis: Canvis; fetchedAt: string; sourceId: string }
  /** sense-desar: empresa sin BC sin elegir o importada «sin guardar». */
  | { motiu: "sense-empresa" | "sense-desar" }
  /** Empresa sin BC sin saldos importados del mes pedido (`mesos`: los que sí tiene ese año). */
  | { motiu: "sense-dades"; sourceId: string; empresa: string; mesos: number[] };

/** Pendientes de BC en la fecha de cierre. Se guardan con la fecha de la contabilidad leída: «Actualizar» los vuelve a pedir. */
async function pendentsBc(companyId: string, clau: string, op: Opcions, tancament: string, fetchedAt: string, desat: unknown): Promise<Tercers> {
  const d = desat as { de?: string; t?: unknown } | undefined;
  if (d?.de === fetchedAt && esTercers(d.t)) return d.t;
  const ctx = await getActiveBcConnection();
  if (ctx?.companyId !== companyId) return { clients: null, proveidors: null };
  const t = await tercersBc(ctx, tancament);
  if (t.clients && t.proveidors) await saveValue(clau, op.any, campTercers(op.mes), { de: fetchedAt, t }).catch(() => {});
  return t;
}

/**
 * Datos del informe de la empresa activa y sus cambios manuales. De BC, la misma copia de la contabilidad que
 * Comptes Anuals; de una empresa sin BC, el balance de sumas y saldos importado.
 */
export async function carregarInforme(op: Opcions, lang: Lang): Promise<Carrega> {
  const src = await getReportSource();
  if (!src) return { motiu: "sense-empresa" };
  if (src.kind === "excel" && (src.slot === NEW_SLOT || src.slot === TEMP_SLOT)) return { motiu: "sense-desar" };
  const clau = clauInforme(src.key);

  let desats: Record<string, unknown>;
  let dades: { base: Base; fetchedAt: string };
  if (src.kind === "bc") {
    const [d, v] = await Promise.all([src.ledger(op.any), loadValues(clau, op.any)]);
    desats = v;
    const base = buildBase(new Ledger(d.entries, d.accounts), d.info, op, lang);
    dades = { base: { ...base, tercers: await pendentsBc(src.id, clau, op, base.dates[0], d.fetchedAt, v[campTercers(op.mes)]) }, fetchedAt: d.fetchedAt };
  } else {
    const [act, ant, reg, memoria] = await Promise.all([loadValues(clau, op.any), loadValues(clau, op.any - 1), loadValues(src.key, REGISTRY_YEAR), loadValues(src.key, op.any)]);
    desats = act;
    const info = excelInfo({ ...memoria, ...reg });
    const s = new Saldos([act[CAMP_SALDOS], ant[CAMP_SALDOS]].filter(esSaldosAny));
    const any = s.de(op.any);
    if (!any?.mesos.includes(op.mes)) return { motiu: "sense-dades", sourceId: sidDe(src), empresa: info.name, mesos: any?.mesos ?? [] };
    const base = buildBase(s, info, op, lang);
    const tercers = (act[campTercers(op.mes)] as { t?: unknown } | undefined)?.t;
    dades = { base: { ...base, tercers: esTercers(tercers) ? tercers : undefined, fitxer: any.fitxer, avisos: [...base.avisos, ...s.avisos(op, lang)] }, fetchedAt: any.data };
  }

  const pre = prefix(op.mes);
  const canvis: Canvis = {};
  for (const [k, v] of Object.entries(desats)) {
    const camp = k.slice(pre.length);
    if (k.startsWith(pre) && CAMP_VALID.test(camp) && typeof v === "number") canvis[camp] = v;
  }
  return { ...dades, canvis, sourceId: sidDe(src) };
}
