import { renderToBuffer } from "@react-pdf/renderer";
import type { Lang } from "@/lib/i18n";
import { informeXlsx } from "@/lib/informes/excel";
import { calcula, nomFitxer, type Opcions } from "@/lib/informes/informe";
import { InformePdf } from "@/lib/informes/pdf";
import { carregarInforme } from "./load";

const TIPUS = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
export type Format = keyof typeof TIPUS;

/** Genera el informe de la empresa activa en los formatos pedidos (descarga y correo). `complet`: false = informe sencillo, sin resumen, gráficos ni saldos de terceros. `sid`: empresa que tenía abierta la pantalla. */
export async function generaFitxers(op: Opcions, lang: Lang, formats: Format[], complet: boolean, sid?: string): Promise<{ nom: string; tipus: string; buf: Buffer }[]> {
  const r = await carregarInforme(op, lang);
  if (!("base" in r)) throw new Error("No hi ha dades de l’empresa activa per a aquest informe / No hay datos de la empresa activa para este informe");
  if (sid !== undefined && sid !== r.sourceId) throw new Error("L’empresa oberta ja no és la d’aquesta pàgina. Recarrega-la. / La empresa abierta ya no es la de esta página. Recárgala.");
  const inf = calcula(r.base, r.canvis);
  return Promise.all(
    formats.map(async (f) => ({ nom: nomFitxer(inf, f), tipus: TIPUS[f], buf: f === "pdf" ? await renderToBuffer(<InformePdf inf={inf} complet={complet} />) : Buffer.from(informeXlsx(inf, complet)) })),
  );
}
