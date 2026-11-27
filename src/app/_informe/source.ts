import { cookies } from "next/headers";
import { getActiveBcConnection, getLedger } from "@/lib/bc/ledger-fetch";
import type { Lang } from "@/lib/i18n";
import { buildMemoria } from "@/lib/memoria/definition";
import { Ledger } from "@/lib/memoria/ledger";
import { EXCEL_SLOT_COOKIE, NEW_SLOT, SIN_BC, excelInfo, excelKey, isSlot } from "@/lib/memoria/sin-bc";
import { companyKey, loadValues } from "@/lib/memoria/store";

/*
 * De dónde salen los comptes anuals de la empresa activa: de Business Central o, para una empresa
 * sin BC («Sin empresa de BC (Excel)» en la empresa activa), solo de lo importado del Excel.
 * Es la única parte de la pantalla de informes que cambia en cada app.
 */

type Ledgerish = { entries: ConstructorParameters<typeof Ledger>[0]; accounts: ConstructorParameters<typeof Ledger>[1]; info: Parameters<typeof buildMemoria>[2]; fetchedAt: string };

export type ReportSource =
  | { kind: "bc"; key: string; id: string; ledger: (year: number, refresh?: boolean) => Promise<Ledgerish> }
  | { kind: "excel"; key: string; id: string; slot: string };

export async function getReportSource(): Promise<ReportSource | null> {
  const jar = await cookies();
  let active = "";
  try {
    active = decodeURIComponent(jar.get("empresa_activa")?.value ?? "");
  } catch {}
  if (active === SIN_BC) {
    const v = jar.get(EXCEL_SLOT_COOKIE)?.value;
    const slot = isSlot(v) ? v : NEW_SLOT;
    return { kind: "excel", key: excelKey(slot), id: `excel-${slot}`, slot };
  }
  const conn = await getActiveBcConnection();
  if (!conn?.companyId) return null;
  const key = companyKey(conn);
  const companyId = conn.companyId;
  return { kind: "bc", key, id: companyId, ledger: (year, refresh) => getLedger(conn, key, companyId, year, refresh) };
}

/** Abre otra empresa sin BC (la del Excel que se acaba de importar). */
export async function setExcelSlot(slot: string): Promise<void> {
  (await cookies()).set(EXCEL_SLOT_COOKIE, slot, { path: "/", maxAge: 60 * 60 * 24 * 365 * 5, sameSite: "lax", httpOnly: true });
}

/** Documento calculado y valores guardados de la empresa activa. */
export async function loadReportData(src: ReportSource, year: number, lang: Lang) {
  if (src.kind === "excel") {
    const saved = await loadValues(src.key, year);
    return { doc: buildMemoria(new Ledger([], []), year, excelInfo(saved), lang), saved, fetchedAt: "" };
  }
  const [data, saved] = await Promise.all([src.ledger(year), loadValues(src.key, year)]);
  return { doc: buildMemoria(new Ledger(data.entries, data.accounts), year, data.info, lang), saved, fetchedAt: data.fetchedAt };
}
