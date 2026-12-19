import { getReportSource } from "@/app/_informe/source";
import type { Lang } from "@/lib/i18n";
import { buildInforme, type Informe, type Opcions } from "@/lib/informes/informe";
import { Ledger } from "@/lib/memoria/ledger";

export type Carrega = { inf: Informe; fetchedAt: string; sourceId: string } | { motiu: "sense-empresa" | "sense-bc" };

/** Informe de la empresa activa, con la misma copia de la contabilidad de BC que Comptes Anuals. */
export async function carregarInforme(op: Opcions, lang: Lang): Promise<Carrega> {
  const src = await getReportSource();
  if (!src) return { motiu: "sense-empresa" };
  if (src.kind !== "bc") return { motiu: "sense-bc" };
  const d = await src.ledger(op.any);
  return { inf: buildInforme(new Ledger(d.entries, d.accounts), d.info, op, lang), fetchedAt: d.fetchedAt, sourceId: src.id };
}
