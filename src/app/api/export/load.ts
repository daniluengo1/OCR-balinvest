import type { Lang } from "@/lib/i18n";
import { getReportSource, loadReportData } from "@/app/_informe/source";

/** Carga la memoria calculada (desde la caché de BC) y los valores manuales guardados. */
export async function loadReport(year: number, lang: Lang) {
  const src = await getReportSource();
  if (!src) throw new Error("No hi ha cap empresa seleccionada");
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error("Exercici no vàlid");
  const { doc, saved } = await loadReportData(src, year, lang);
  return { doc, saved };
}

/** Nombre de fichero seguro: "805B3-2025-MORFA_SL.xml". */
export const fileName = (prefix: string, year: number, company: string, ext: string) =>
  `${prefix}-${year}-${company.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "")}.${ext}`;
