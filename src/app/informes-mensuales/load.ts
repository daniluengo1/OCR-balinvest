import { getReportSource } from "@/app/_informe/source";
import type { Lang } from "@/lib/i18n";
import { buildBase, CAMP_VALID, type Base, type Canvis, type Opcions } from "@/lib/informes/informe";
import { Ledger } from "@/lib/memoria/ledger";
import { loadValues } from "@/lib/memoria/store";
import { clauInforme, prefix } from "./claus";

export type Carrega = { base: Base; canvis: Canvis; fetchedAt: string; sourceId: string } | { motiu: "sense-empresa" | "sense-bc" };

/** Datos del informe de la empresa activa (misma copia de la contabilidad de BC que Comptes Anuals) y sus cambios manuales. */
export async function carregarInforme(op: Opcions, lang: Lang): Promise<Carrega> {
  const src = await getReportSource();
  if (!src) return { motiu: "sense-empresa" };
  if (src.kind !== "bc") return { motiu: "sense-bc" };
  const [d, desats] = await Promise.all([src.ledger(op.any), loadValues(clauInforme(src.key), op.any)]);
  const pre = prefix(op.mes);
  const canvis: Canvis = {};
  for (const [k, v] of Object.entries(desats)) {
    const camp = k.slice(pre.length);
    if (k.startsWith(pre) && CAMP_VALID.test(camp) && typeof v === "number") canvis[camp] = v;
  }
  return { base: buildBase(new Ledger(d.entries, d.accounts), d.info, op, lang), canvis, fetchedAt: d.fetchedAt, sourceId: src.id };
}
