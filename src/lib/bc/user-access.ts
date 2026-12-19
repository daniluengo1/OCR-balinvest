import "server-only";
import { after } from "next/server";
import { getBcContext } from "@/lib/bcClient";
import { loadValues, saveValues } from "@/lib/memoria/store";

/*
 * Limitar empresas por usuario de BC (Setup › «Limitar empresas por usuario»).
 *
 * Se leen de BC (solo lectura, API de automatización) los usuarios y sus permisos; cada permiso
 * lleva la empresa a la que se aplica (sin empresa = todas). Con eso se sabe qué empresas ve
 * cada usuario en BC. La lista se guarda en la base de datos (memoria_values, clave
 * «bc-access|<tenant>|<entorno>», ejercicio 0) y se vuelve a leer de BC una vez al día o al pulsar
 * «Actualizar ahora» en Setup.
 *
 * La limitación está DESACTIVADA por defecto. Activada, solo se aplica cuando se sabe quién es el
 * usuario (cookie USER_EMAIL_COOKIE, que pondrá el login cuando exista): sin usuario conocido,
 * la lista de empresas no cambia.
 */

export type BcAccessUser = {
  id: string;
  userName: string;
  displayName: string;
  email: string;
  enabled: boolean;
  /** Tiene algún permiso sin empresa: ve todas. */
  all: boolean;
  /** Nombres de las empresas de BC a las que tiene acceso (si no las ve todas). */
  companies: string[];
};

export type BcAccessData = {
  fetchedAt: string;
  tenantId: string;
  environment: string;
  totalCompanies: number;
  users: BcAccessUser[];
};

/** Cookie con el email del usuario de la app (la pondrá el login). */
export const USER_EMAIL_COOKIE = "bc_user_email";
const MAX_AGE = 24 * 3600 * 1000;
const FIELD_DATA = "data";
const FIELD_ON = "limit";

const keyOf = (tenantId: string, environment: string) => `bc-access|${tenantId}|${environment}`;

async function bcGetAll<T>(token: string, url: string): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = url;
  while (next) {
    let res: Response | undefined;
    for (let i = 0; i < 4; i++) {
      res = await fetch(next, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store" });
      if (res.status !== 429) break;
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
    const body = (await res!.json().catch(() => ({}))) as { value?: T[]; "@odata.nextLink"?: string; error?: { message?: string } };
    if (!res!.ok) throw new Error(`Business Central (${res!.status}): ${body.error?.message ?? "error"}`);
    out.push(...(body.value ?? []));
    next = body["@odata.nextLink"];
  }
  return out;
}

/** Lee de BC los usuarios y las empresas a las que tiene acceso cada uno. */
async function fetchFromBc(): Promise<BcAccessData> {
  const ctx = await getBcContext();
  const root = `https://api.businesscentral.dynamics.com/v2.0/${ctx.tenantId}/${ctx.environment}`;
  const companies = await bcGetAll<{ id: string; name: string }>(ctx.token, `${root}/api/v2.0/companies?$select=id,name`);
  const auto = `${root}/api/microsoft/automation/v2.0/companies(${ctx.companyId || companies[0]?.id})`;
  const users = await bcGetAll<{ userSecurityId: string; userName: string; displayName: string; state: string; contactEmail?: string }>(ctx.token, `${auto}/users`);
  const out: BcAccessUser[] = [];
  let i = 0;
  const worker = async () => {
    while (i < users.length) {
      const u = users[i++];
      const perms = await bcGetAll<{ company: string }>(ctx.token, `${auto}/users(${u.userSecurityId})/userPermissions?$select=company`);
      const all = perms.some((p) => !p.company);
      out.push({
        id: u.userSecurityId,
        userName: u.userName,
        displayName: u.displayName || "",
        email: (u.contactEmail || "").trim().toLowerCase(),
        enabled: u.state === "Enabled",
        all,
        companies: all ? [] : [...new Set(perms.map((p) => p.company))].sort((a, b) => a.localeCompare(b, "es")),
      });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  out.sort((a, b) => a.userName.localeCompare(b.userName, "es"));
  return { fetchedAt: new Date().toISOString(), tenantId: ctx.tenantId, environment: ctx.environment, totalCompanies: companies.length, users: out };
}

async function scopeKey(): Promise<string> {
  const ctx = await getBcContext();
  return keyOf(ctx.tenantId, ctx.environment);
}

// Copia en memoria (5 min) para no ir a la base de datos en cada carga de la lista de empresas.
let mem: { key: string; at: number; on: boolean; data: BcAccessData | null } | null = null;
const MEM_TTL = 5 * 60 * 1000;

async function loadStored(force = false): Promise<{ key: string; on: boolean; data: BcAccessData | null }> {
  if (!force && mem && Date.now() - mem.at < MEM_TTL) return mem;
  const key = await scopeKey();
  const v = await loadValues(key, 0);
  const data = (v[FIELD_DATA] as BcAccessData | undefined) ?? null;
  mem = { key, at: Date.now(), on: v[FIELD_ON] === true, data };
  return mem;
}

const stale = (d: BcAccessData | null) => !d || Date.now() - Date.parse(d.fetchedAt) > MAX_AGE;

/** Vuelve a leer de BC y guarda (si ya se está leyendo, espera a esa lectura). */
let inFlight: Promise<BcAccessData> | null = null;
export function refreshBcAccess(): Promise<BcAccessData> {
  inFlight ??= doRefresh().finally(() => (inFlight = null));
  return inFlight;
}
async function doRefresh(): Promise<BcAccessData> {
  const data = await fetchFromBc();
  const key = keyOf(data.tenantId, data.environment);
  await saveValues(key, 0, [[FIELD_DATA, data]]);
  if (mem?.key === key) mem = { ...mem, at: Date.now(), data };
  return data;
}

/** Estado para Setup: interruptor y lista (se refresca si tiene más de un día o si se pide). */
export async function getBcAccess(refresh = false): Promise<{ enabled: boolean; data: BcAccessData | null }> {
  const s = await loadStored(true);
  const data = refresh || stale(s.data) ? await refreshBcAccess() : s.data;
  return { enabled: s.on, data };
}

export async function setBcAccessEnabled(on: boolean): Promise<void> {
  const key = await scopeKey();
  await saveValues(key, 0, [[FIELD_ON, on || null]]);
  mem = null;
}

/** Empresas que ve en BC un usuario (por email o nombre de usuario); null = todas. */
export function allowedCompanies(data: BcAccessData, who: string): Set<string> | null {
  const w = who.trim().toLowerCase();
  const u = data.users.find((x) => x.enabled && (x.email === w || x.userName.toLowerCase() === w));
  if (!u) return new Set();
  return u.all ? null : new Set(u.companies);
}

/**
 * Lista de empresas de la app para el usuario actual. Desactivado (por defecto) o sin usuario
 * conocido: la lista no cambia. Además, si la lista de permisos tiene más de un día, se vuelve a
 * leer de BC después de responder (no retrasa la carga).
 */
let lastTry = 0;
export async function limitCompaniesForUser<T extends { name: string }>(companies: T[], userEmail: string | undefined): Promise<T[]> {
  let s: Awaited<ReturnType<typeof loadStored>>;
  try {
    s = await loadStored();
  } catch {
    return companies;
  }
  if (stale(s.data) && Date.now() - lastTry > 3600 * 1000) {
    lastTry = Date.now(); // si BC falla (p. ej. sin permiso), no se reintenta en cada carga
    after(() => refreshBcAccess().catch((e) => console.warn("[bc-access] actualización diaria:", e instanceof Error ? e.message : e)));
  }
  if (!s.on || !s.data || !userEmail) return companies;
  const allowed = allowedCompanies(s.data, userEmail);
  return allowed ? companies.filter((c) => allowed.has(c.name)) : companies;
}
