import { gunzipSync, gzipSync } from "node:zlib";
import prisma from "@/lib/prisma";
import { getBcContext, type BcContext } from "@/lib/bcClient";
import { memoriaDb } from "@/lib/memoria/memoria-db";
import type { AccountInfo, GlEntry } from "@/lib/memoria/ledger";

/*
 * Datos de BC que necesita la memoria:
 * - Movimientos contables (servicio OData G_LEntries, incluye el código de origen).
 * - Plan de cuentas (API v2.0 accounts) y datos de la empresa (companyInformation).
 * Se guardan comprimidos en la tabla ledger_cache (por empresa y ejercicio) y solo se vuelven
 * a descargar de BC cuando no hay copia o cuando el usuario pulsa «Actualitzar».
 */

export type CompanyInfo = {
  name: string;
  nrt: string;
  email: string;
  phone: string;
  address: string;
  address2: string;
  city: string;
  postalCode: string;
  /** Parròquia (en BC: state / County). */
  state?: string;
  /** Solo disponibles con la página completa Company Information (OData), si hay permiso. */
  registrationNo?: string;
  activity?: string;
  /** Persona de contacto (Company Information › Contact Person). */
  contactPerson?: string;
  /** Error de BC al leer la ficha completa (p. ej. 403 por permisos): esos campos no se han podido leer. */
  fullError?: string;
};

export type LedgerData = {
  entries: GlEntry[];
  accounts: AccountInfo[];
  info: CompanyInfo;
  fetchedAt: string;
};

export async function getActiveBcConnection(companyName?: string): Promise<BcContext | null> {
  try {
    const ctx = await getBcContext(companyName);
    if (!ctx.tenantId || !ctx.companyId) return null;
    return ctx;
  } catch {
    return null;
  }
}

async function getAll<T>(token: string, url: string): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = url;
  while (next) {
    let res: Response | undefined;
    for (let i = 0; i < 4; i++) {
      res = await fetch(next, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          Prefer: "odata.maxpagesize=5000",
        },
        cache: "no-store",
      });
      if (res.status !== 429) break;
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
    const body = (await res!.json().catch(() => ({}))) as {
      value?: T[];
      "@odata.nextLink"?: string;
      error?: { message?: string };
    };
    if (!res!.ok) {
      throw new Error(`Business Central (${res!.status}): ${body.error?.message ?? "error"}`);
    }
    out.push(...(body.value ?? []));
    next = body["@odata.nextLink"];
  }
  return out;
}

export async function fetchFromBc(ctx: BcContext, year: number): Promise<LedgerData> {
  const { co, company, api, odataBase } = await findCompany(ctx);

  const [gl, accounts, info] = await Promise.all([
    getAll<{
      G_L_Account_No: string;
      Posting_Date: string;
      Document_No: string;
      Source_Code: string;
      Amount: number;
    }>(
      ctx.token,
      `${odataBase}/${company}/G_LEntries?$select=G_L_Account_No,Posting_Date,Document_No,Source_Code,Amount&$filter=Posting_Date le ${year}-12-31`,
    ),
    getAll<{ number: string; displayName: string }>(
      ctx.token,
      `${api}/accounts?$select=number,displayName`,
    ),
    readCompanyInfo(ctx, co, company, api, odataBase),
  ]);

  return {
    entries: gl.map((e) => ({
      acc: e.G_L_Account_No,
      date: e.Posting_Date,
      doc: e.Document_No,
      src: e.Source_Code ?? "",
      amt: e.Amount,
    })),
    accounts: accounts.map((a) => ({ no: a.number, name: a.displayName })),
    info,
    fetchedAt: new Date().toISOString(),
  };
}

type BcCompany = { id: string; name: string; displayName: string };

async function findCompany(ctx: BcContext) {
  const rootBase = `https://api.businesscentral.dynamics.com/v2.0/${ctx.tenantId}/${ctx.environment}`;
  const apiBase = `${rootBase}/api/v2.0`;
  const odataBase = `${rootBase}/ODataV4`;

  const companies = await getAll<BcCompany>(
    ctx.token,
    `${apiBase}/companies?$select=id,name,displayName`,
  );
  const co: BcCompany = companies.find((c) => c.id === ctx.companyId) ?? {
    id: ctx.companyId,
    name: ctx.companyName,
    displayName: ctx.companyName,
  };
  const company = `Company('${encodeURIComponent(co.name.replace(/'/g, "''"))}')`;
  const api = `${apiBase}/companies(${ctx.companyId})`;
  return { co, company, api, odataBase };
}

/** Datos de la empresa (Información de la empresa). Se leen siempre de BC, aunque los movimientos salgan de la caché. */
async function readCompanyInfo(
  ctx: BcContext,
  co: BcCompany,
  company: string,
  api: string,
  odataBase: string,
): Promise<CompanyInfo> {
  const ci = (await getAll<Record<string, string>>(ctx.token, `${api}/companyInformation`))[0] ?? {};
  // Página completa Company Information (más campos). Hoy da 403 por el permiso de la tabla
  // 7218698 de la extensión de nóminas; si se habilita, se aprovechan sus datos.
  let fullError = "";
  const full = await getAll<Record<string, string>>(
    ctx.token,
    `${odataBase}/${company}/CompanyInformation`,
  )
    .then((r) => r[0] ?? {})
    .catch((e: unknown) => {
      fullError = e instanceof Error ? e.message : String(e);
      return {} as Record<string, string>;
    });

  return {
    name: ci.displayName || co.displayName || co.name,
    nrt: ci.taxRegistrationNumber || full.VAT_Registration_No || "",
    email: ci.email || full.E_Mail || "",
    phone: ci.phoneNumber || full.Phone_No || "",
    address: ci.addressLine1 || full.Address || "",
    address2: ci.addressLine2 || full.Address_2 || "",
    city: ci.city || full.City || "",
    postalCode: ci.postalCode || full.Post_Code || "",
    state: ci.state || full.County || "",
    registrationNo: full.Registration_No || "",
    activity: [full.Industrial_Classification, full.CNAE_Description].filter(Boolean).join(" - "),
    contactPerson: full.Contact_Person || "",
    fullError: fullError || undefined,
  };
}

/** Sustituye los datos de la empresa de la copia guardada por los actuales de BC; si BC falla, se queda la copia. */
async function withFreshInfo(ctx: BcContext, data: LedgerData): Promise<LedgerData> {
  try {
    const { co, company, api, odataBase } = await findCompany(ctx);
    return { ...data, info: await readCompanyInfo(ctx, co, company, api, odataBase) };
  } catch (e) {
    console.warn("[ledger-cache] datos de la empresa de la copia guardada:", e instanceof Error ? e.message : e);
    return data;
  }
}

/* --------------------------- caché en Postgres --------------------------- */

const memCacheFallback = new Map<string, string>();
let cacheTableEnsured = false;

async function ensureCacheTable() {
  if (cacheTableEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS ledger_cache (
      company_key TEXT NOT NULL,
      fiscal_year INTEGER NOT NULL,
      data        TEXT NOT NULL,
      entries     INTEGER NOT NULL,
      fetched_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (company_key, fiscal_year)
    )
  `);
  cacheTableEnsured = true;
}

// Formato compacto: movimientos como arrays [cuenta, fecha, documento, origen, importe].
function pack(d: LedgerData): string {
  const compact = {
    ...d,
    entries: d.entries.map((e) => [e.acc, e.date, e.doc, e.src, e.amt]),
  };
  return gzipSync(JSON.stringify(compact)).toString("base64");
}

function unpack(s: string): LedgerData {
  const c = JSON.parse(gunzipSync(Buffer.from(s, "base64")).toString("utf8"));
  return {
    ...c,
    entries: (c.entries as [string, string, string, string, number][]).map(
      ([acc, date, doc, src, amt]) => ({ acc, date, doc, src, amt }),
    ),
  };
}

/**
 * Devuelve la contabilidad de la empresa hasta el 31/12 del ejercicio.
 * Usa la copia guardada salvo que `refresh` sea true o no exista; los datos de la empresa
 * se leen siempre de BC (pocas llamadas y cambian sin que nadie pulse «Actualitzar»).
 */
export async function getLedger(
  ctx: BcContext,
  companyKey: string,
  _companyId: string,
  year: number,
  refresh = false,
): Promise<LedgerData> {
  // Con MEMORIA_DATABASE_URL, caché común en PostgreSQL (si no, cada servidor de Vercel tendría la suya).
  const db = memoriaDb();
  if (db) {
    await db.ready;
    if (!refresh) {
      const rows = (await db.sql`select data from ledger_cache where company_key = ${companyKey} and fiscal_year = ${year}`) as { data: string }[];
      if (rows[0]) return withFreshInfo(ctx, unpack(rows[0].data));
    }
    const fresh = await fetchFromBc(ctx, year);
    await db.sql`
      insert into ledger_cache (company_key, fiscal_year, data, entries, fetched_at)
      values (${companyKey}, ${year}, ${pack(fresh)}, ${fresh.entries.length}, ${fresh.fetchedAt})
      on conflict (company_key, fiscal_year)
      do update set data = excluded.data, entries = excluded.entries, fetched_at = excluded.fetched_at`;
    return fresh;
  }

  const mKey = `${companyKey}::${year}`;
  if (!refresh) {
    try {
      await ensureCacheTable();
      const row = await prisma.ledgerCache.findUnique({
        where: { companyKey_fiscalYear: { companyKey, fiscalYear: year } },
        select: { data: true },
      });
      if (row?.data) return withFreshInfo(ctx, unpack(row.data));
    } catch (err) {
      console.warn("[ledger-cache] read fallback:", (err as Error).message);
    }
    const mem = memCacheFallback.get(mKey);
    if (mem) return withFreshInfo(ctx, unpack(mem));
  }

  const data = await fetchFromBc(ctx, year);
  const packed = pack(data);
  memCacheFallback.set(mKey, packed);

  try {
    await ensureCacheTable();
    await prisma.ledgerCache.upsert({
      where: { companyKey_fiscalYear: { companyKey, fiscalYear: year } },
      create: {
        companyKey,
        fiscalYear: year,
        data: packed,
        entries: data.entries.length,
        fetchedAt: new Date(data.fetchedAt),
      },
      update: {
        data: packed,
        entries: data.entries.length,
        fetchedAt: new Date(data.fetchedAt),
      },
    });
  } catch (err) {
    console.warn("[ledger-cache] write fallback:", (err as Error).message);
  }

  return data;
}
