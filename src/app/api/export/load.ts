import { getCurrentUser } from "@/lib/auth";
import { getActiveBcConnection, getLedger } from "@/lib/bc/ledger-fetch";
import type { Lang } from "@/lib/i18n";
import { buildMemoria } from "@/lib/memoria/definition";
import { Ledger } from "@/lib/memoria/ledger";
import { companyKey, loadValues } from "@/lib/memoria/store";

/** Carga la memoria calculada (desde la caché de BC) y los valores manuales guardados. */
export async function loadReport(year: number, lang: Lang) {
  const user = await getCurrentUser();
  if (!user) throw new Error("Sessió no autenticada");
  const conn = await getActiveBcConnection();
  if (!conn?.companyId) throw new Error("No hi ha cap empresa seleccionada");
  if (!Number.isInteger(year) || year < 2000 || year > 2100)
    throw new Error("Exercici no vàlid");
  const key = companyKey(conn);
  const [data, saved] = await Promise.all([
    getLedger(conn, key, conn.companyId, year),
    loadValues(key, year),
  ]);
  const doc = buildMemoria(
    new Ledger(data.entries, data.accounts),
    year,
    data.info,
    lang,
  );
  return { doc, saved };
}

/** Nombre de fichero seguro: "805B3-2025-MORFA_SL.xml". */
export const fileName = (
  prefix: string,
  year: number,
  company: string,
  ext: string,
) =>
  `${prefix}-${year}-${company
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")}.${ext}`;
