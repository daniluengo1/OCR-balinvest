import { cookies } from "next/headers";
import { getBcCompanies } from "@/lib/bcClient";
import { getActiveBcConnection, getLedger } from "@/lib/bc/ledger-fetch";
import type { Lang } from "@/lib/i18n";
import { buildMemoria } from "@/lib/memoria/definition";
import { Ledger } from "@/lib/memoria/ledger";
import { EXCEL_SLOT_COOKIE, NEW_SLOT, REGISTRY_YEAR, SIN_BC, excelInfo, isSlot } from "@/lib/memoria/sin-bc";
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
    return { kind: "excel", key: await excelKeyFor(slot), id: `excel-${slot}`, slot };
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

/** Clave de guardado de una empresa sin BC (en apps con varios clientes, separada por cliente). */
export async function excelKeyFor(slot: string): Promise<string> {
  return `${await excelKeyPrefix()}${slot}`;
}

/**
 * Prefijo de las claves de las empresas sin BC: «excel|<proyecto>~<empresa>». Los 6 proyectos de
 * Vercel comparten la base de datos (MEMORIA_DATABASE_URL), así que cada uno ve solo las suyas.
 */
export async function excelKeyPrefix(): Promise<string> {
  const project = (process.env.VERCEL_PROJECT_PRODUCTION_URL || "local").replace(/\.vercel\.app$/, "").replace(/[^a-z0-9-]/gi, "");
  return `excel|${project}~`;
}

/** Seguimiento: empresas de BC de la conexión activa y cómo leer el NRT de cada una. */
export async function getTrackingScope(): Promise<TrackingScope | null> {
  const ctx = await getActiveBcConnection();
  if (!ctx?.tenantId) return null;
  const companies = await getBcCompanies();
  return {
    scopeId: `${ctx.tenantId}|${ctx.environment}`,
    companies: companies.map((c) => ({ id: c.id, name: c.displayName || c.name })),
    keyOf: (id) => companyKey({ tenantId: ctx.tenantId, environment: ctx.environment, companyId: id }),
    fetchNrt: async (id) => {
      const res = await fetch(`${ctx.root}/api/v2.0/companies(${id})/companyInformation`, {
        headers: { Authorization: `Bearer ${ctx.token}`, Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`BC ${res.status}`);
      const j = (await res.json()) as { value?: { taxRegistrationNumber?: string }[] };
      return j.value?.[0]?.taxRegistrationNumber || "";
    },
  };
}

export type TrackingScope = {
  scopeId: string;
  companies: { id: string; name: string }[];
  keyOf: (companyId: string) => string;
  fetchNrt: (companyId: string) => Promise<string>;
};

/** Documento calculado y valores guardados de la empresa activa. */
export async function loadReportData(src: ReportSource, year: number, lang: Lang) {
  if (src.kind === "excel") {
    // Nombre y NRT guardados con la empresa (p. ej. creada a mano) si el ejercicio todavía no los tiene.
    const [saved, reg] = await Promise.all([loadValues(src.key, year), loadValues(src.key, REGISTRY_YEAR)]);
    return { doc: buildMemoria(new Ledger([], []), year, excelInfo({ ...reg, ...saved }), lang), saved, fetchedAt: "" };
  }
  const [data, saved] = await Promise.all([src.ledger(year), loadValues(src.key, year)]);
  return { doc: buildMemoria(new Ledger(data.entries, data.accounts), year, data.info, lang), saved, fetchedAt: data.fetchedAt };
}
