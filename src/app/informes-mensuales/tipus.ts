import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/informes/informe";

export type TipusInforme = "senzill" | "complet";

/** Los dos informes que se pueden exportar o enviar. */
export function tipusInforme(lang: Lang): { id: TipusInforme; nom: string; que: string }[] {
  const t = tr(lang);
  return [
    { id: "senzill", nom: t("Senzill", "Sencillo"), que: t("Portada, PiG dels dos exercicis, comparativa i balanç.", "Portada, PyG de los dos ejercicios, comparativa y balance.") },
    { id: "complet", nom: t("Complet", "Completo"), que: t("El senzill més el resum amb gràfics i indicadors i, si n’hi ha dades, els saldos de clients i proveïdors.", "El sencillo más el resumen con gráficos e indicadores y, si hay datos, los saldos de clientes y proveedores.") },
  ];
}
