import prisma from '@/lib/prisma';
import { neon } from '@neondatabase/serverless';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { feedbackKey } from '@/lib/feedback/server';

export const HOUR = 3600 * 1000;
const CACHE_PREFIX = 'cache:';
const DEFAULT_PORTAL_STORE_URL = 'https://oc-rbecentis.vercel.app/api/portal-settings';
const REMOTE_TTL_MS = 8_000;

export type SettingsBackend = 'neon' | 'prisma_postgres' | 'remote_portal_store' | 'sqlite_local';

export interface WriteSettingResult {
  ok: boolean;
  shared: boolean;
  backend: SettingsBackend;
  error?: string;
}

export interface SettingsStorageInfo {
  shared: boolean;
  backend: SettingsBackend;
  portalId: string;
  lastError?: string;
}

type NeonSql = ReturnType<typeof neon<false, false>>;
let neonCache: { url: string; sql: NeonSql; ready: Promise<void> } | null = null;
let lastStorageError: string | undefined;

// Pequeña caché en memoria por clave para el almacén remoto (se invalida al instante al escribir)
const remoteMemCache = new Map<string, { raw: string | null; expiresAt: number }>();

function isPostgresUrl(url: string | undefined): url is string {
  return Boolean(url && /^postgres(?:ql)?:\/\//i.test(url.trim()));
}

/** En OCR-balinvest Prisma usa SQLite (efímero en Vercel), por lo que el almacenamiento compartido usa Neon o el almacén remoto. */
export function isPrismaPostgres(): boolean {
  return false;
}

/** Busca cualquier URL de PostgreSQL/Neon configurada para ajustes compartidos. */
function getDirectPostgresUrl(): string | null {
  const candidates = [
    process.env.MEMORIA_DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_URL_NON_POOLING,
    process.env.NEON_DATABASE_URL,
    process.env.STORAGE_DATABASE_URL,
    process.env.DATABASE_URL,
  ];
  for (const c of candidates) {
    if (isPostgresUrl(c)) return c.trim();
  }
  return null;
}

function getPortalStoreEndpoint(): string {
  const explicit = process.env.PORTAL_STORE_URL?.trim();
  if (explicit) return explicit;
  const fb = process.env.FEEDBACK_URL?.trim();
  if (fb) {
    try {
      const u = new URL(fb);
      return `${u.origin}/api/portal-settings`;
    } catch {}
  }
  return DEFAULT_PORTAL_STORE_URL;
}

function getPortalStoreKey(): string {
  return (process.env.PORTAL_STORE_KEY || feedbackKey()).trim();
}

function deriveAesKey(): Buffer {
  return createHash('sha256').update(`${getPortalStoreKey()}|portal-store-v1`).digest();
}

function sealRemoteValue(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveAesKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function openRemoteValue(raw: string): string {
  if (!raw.startsWith('enc:v1:')) return raw;
  const parts = raw.split(':');
  if (parts.length !== 5) return raw;
  const iv = Buffer.from(parts[2], 'base64');
  const tag = Buffer.from(parts[3], 'base64');
  const enc = Buffer.from(parts[4], 'base64');
  const decipher = createDecipheriv('aes-256-gcm', deriveAesKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

/**
 * Identificador estable y normalizado del portal/despliegue actual.
 * Aísla cada cliente/plataforma Vercel aunque compartan base de datos.
 */
export async function resolvePortalId(): Promise<string> {
  const fromEnv = (
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.VERCEL_PROJECT_ID ||
    ''
  )
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
  if (fromEnv) return fromEnv;

  try {
    const { headers } = await import('next/headers');
    const h = await headers();
    const host = (h.get('x-forwarded-host') || h.get('host') || '')
      .trim()
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/\/.*$/, '')
      .replace(/:\d+$/, '');
    if (host) return host;
  } catch {}

  return 'local';
}

function canUseRemotePortalStore(portalId: string): boolean {
  if (process.env.PORTAL_STORE_DISABLED === 'true') return false;
  if (!process.env.VERCEL && !process.env.PORTAL_STORE_URL) return false;
  const endpoint = getPortalStoreEndpoint();
  try {
    const targetHost = new URL(endpoint).host.toLowerCase().replace(/^www\./, '');
    if (targetHost === portalId) return false;
  } catch {}
  return true;
}

function getNeonSettingsDb(): { sql: NeonSql; ready: Promise<void> } | null {
  const url = getDirectPostgresUrl();
  if (!url) return null;
  if (neonCache?.url === url) return neonCache;
  const sql = neon(url);
  const ready = (async () => {
    await sql`
      create table if not exists app_settings (
        key        text primary key,
        value      text not null,
        updated_at timestamptz not null default now()
      )`;
  })();
  ready.catch(() => {
    if (neonCache?.ready === ready) neonCache = null;
  });
  neonCache = { url, sql, ready };
  return neonCache;
}

async function readRemoteSettingRaw(portalId: string, dbKey: string): Promise<string | null> {
  const cacheKey = `${portalId}|${dbKey}`;
  const hit = remoteMemCache.get(cacheKey);
  if (hit && Date.now() < hit.expiresAt) return hit.raw;

  const endpoint = getPortalStoreEndpoint();
  const url = `${endpoint}?portal=${encodeURIComponent(portalId)}&key=${encodeURIComponent(dbKey)}`;
  const res = await fetch(url, {
    headers: { 'x-portal-key': getPortalStoreKey(), Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Portal store GET ${res.status}`);
  }
  const data = (await res.json()) as { ok?: boolean; found?: boolean; value?: string | null };
  const plain = data.found && typeof data.value === 'string' ? openRemoteValue(data.value) : null;
  remoteMemCache.set(cacheKey, { raw: plain, expiresAt: Date.now() + REMOTE_TTL_MS });
  return plain;
}

async function writeRemoteSettingRaw(portalId: string, dbKey: string, plainJson: string): Promise<void> {
  const endpoint = getPortalStoreEndpoint();
  const sealed = sealRemoteValue(plainJson);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-portal-key': getPortalStoreKey(),
    },
    body: JSON.stringify({ portal: portalId, key: dbKey, value: sealed }),
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Portal store POST ${res.status}: ${errText.slice(0, 160)}`);
  }
  remoteMemCache.set(`${portalId}|${dbKey}`, { raw: plainJson, expiresAt: Date.now() + REMOTE_TTL_MS });
}

async function listRemoteSettingsByPrefixRaw(portalId: string, dbPrefix: string): Promise<Array<{ key: string; raw: string }>> {
  const endpoint = getPortalStoreEndpoint();
  const url = `${endpoint}?portal=${encodeURIComponent(portalId)}&prefix=${encodeURIComponent(dbPrefix)}`;
  const res = await fetch(url, {
    headers: { 'x-portal-key': getPortalStoreKey(), Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Portal store LIST ${res.status}`);
  }
  const data = (await res.json()) as { ok?: boolean; items?: Array<{ key: string; value: string }> };
  return (data.items || []).map((it) => ({
    key: it.key,
    raw: openRemoteValue(it.value),
  }));
}

export async function getSettingsStorageInfo(): Promise<SettingsStorageInfo> {
  const portalId = await resolvePortalId();
  if (getDirectPostgresUrl()) {
    const db = getNeonSettingsDb();
    if (db) {
      return { shared: true, backend: 'neon', portalId, lastError: lastStorageError };
    }
  }
  if (canUseRemotePortalStore(portalId)) {
    return { shared: true, backend: 'remote_portal_store', portalId, lastError: lastStorageError };
  }
  return { shared: false, backend: 'sqlite_local', portalId, lastError: lastStorageError };
}

export async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const dbKey = 'setting:' + key;

  // 1. PostgreSQL directo (Neon / MEMORIA_DATABASE_URL / POSTGRES_URL)
  try {
    const db = getNeonSettingsDb();
    if (db) {
      await db.ready;
      const rows = (await db.sql`select value from app_settings where key = ${dbKey} limit 1`) as Array<{ value?: unknown }>;
      const raw = rows?.[0]?.value;
      if (typeof raw === 'string') return JSON.parse(raw) as T;
    }
  } catch (e) {
    lastStorageError = (e as Error)?.message;
    console.warn(`Neon readSetting fallback for ${key}:`, lastStorageError);
  }

  // 2. Almacén compartido remoto cifrado (para despliegues OCR-balinvest en Vercel sin Neon propio o si Neon falla)
  const portalId = await resolvePortalId();
  if (canUseRemotePortalStore(portalId)) {
    try {
      const raw = await readRemoteSettingRaw(portalId, dbKey);
      if (typeof raw === 'string') return JSON.parse(raw) as T;
    } catch (e) {
      lastStorageError = (e as Error)?.message;
      console.warn(`Remote portal store readSetting fallback for ${key}:`, lastStorageError);
    }
  }

  // 3. Respaldo SQLite local
  try {
    const row = await prisma.apiConfig.findUnique({ where: { key: dbKey } });
    if (!row?.config) return fallback;
    return JSON.parse(row.config) as T;
  } catch {
    return fallback;
  }
}

export async function writeSetting(key: string, value: unknown): Promise<WriteSettingResult> {
  const dbKey = 'setting:' + key;
  const config = JSON.stringify(value);
  let shared = false;
  let backend: SettingsBackend = 'sqlite_local';
  let errorMsg: string | undefined;

  // 1. PostgreSQL directo (Neon / MEMORIA_DATABASE_URL / POSTGRES_URL)
  try {
    const db = getNeonSettingsDb();
    if (db) {
      await db.ready;
      await db.sql`
        insert into app_settings (key, value, updated_at)
        values (${dbKey}, ${config}, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()`;
      shared = true;
      backend = 'neon';
      lastStorageError = undefined;
    }
  } catch (e) {
    errorMsg = (e as Error)?.message;
    lastStorageError = errorMsg;
    console.warn(`Neon writeSetting fallback for ${key}:`, errorMsg);
  }

  // 2. Si aún no se guardó en BD compartida (despliegue Vercel sin Neon/Postgres), guardar en almacén remoto cifrado
  if (!shared) {
    const portalId = await resolvePortalId();
    if (canUseRemotePortalStore(portalId)) {
      try {
        await writeRemoteSettingRaw(portalId, dbKey, config);
        shared = true;
        backend = 'remote_portal_store';
        errorMsg = undefined;
        lastStorageError = undefined;
      } catch (e) {
        errorMsg = (e as Error)?.message;
        lastStorageError = errorMsg;
        console.warn(`Remote portal store writeSetting failed for ${key}:`, errorMsg);
      }
    }
  }

  // 3. Respaldo SQLite local
  try {
    await prisma.apiConfig.upsert({
      where: { key: dbKey },
      update: { config },
      create: { key: dbKey, url: '', config },
    });
  } catch (e) {
    console.error(`Error saving setting ${key}:`, e);
  }

  return { ok: shared || backend === 'sqlite_local', shared, backend, error: errorMsg };
}

export async function listSettingsByPrefix<T>(prefix: string): Promise<Record<string, T>> {
  const dbPrefix = 'setting:' + prefix;
  const out: Record<string, T> = {};

  const mergeEntry = (fullKey: string, raw: string) => {
    if (!fullKey.startsWith(dbPrefix)) return;
    try {
      const shortKey = fullKey.slice(dbPrefix.length);
      out[shortKey] = JSON.parse(raw) as T;
    } catch {}
  };

  // 1. SQLite local (base)
  try {
    const rows = await prisma.apiConfig.findMany({ where: { key: { startsWith: dbPrefix } } });
    for (const r of rows) {
      if (r.config) mergeEntry(r.key, r.config);
    }
  } catch {}

  // 2. Almacén remoto si aplica
  const portalId = await resolvePortalId();
  if (canUseRemotePortalStore(portalId)) {
    try {
      const items = await listRemoteSettingsByPrefixRaw(portalId, dbPrefix);
      for (const it of items) mergeEntry(it.key, it.raw);
    } catch {}
  }

  // 3. Neon directo (máxima prioridad si existe)
  try {
    const db = getNeonSettingsDb();
    if (db) {
      await db.ready;
      const likePattern = `${dbPrefix}%`;
      const rows = (await db.sql`select key, value from app_settings where key like ${likePattern}`) as Array<{ key?: unknown; value?: unknown }>;
      for (const r of rows) {
        if (typeof r.key === 'string' && typeof r.value === 'string') {
          mergeEntry(r.key, r.value);
        }
      }
    }
  } catch {}

  return out;
}

export async function cached<T>(
  key: string,
  maxAgeMs: number,
  compute: () => Promise<T>,
  force = false
): Promise<T> {
  const dbKey = CACHE_PREFIX + key;
  if (!force) {
    try {
      const row = await prisma.apiConfig.findUnique({ where: { key: dbKey } });
      if (row?.config) {
        const isFresh = Date.now() - row.updatedAt.getTime() < maxAgeMs;
        if (isFresh) {
          return JSON.parse(row.config) as T;
        }
      }
    } catch {
      // Si falla la lectura, recalculamos
    }
  }

  const value = await compute();
  try {
    const config = JSON.stringify(value);
    await prisma.apiConfig.upsert({
      where: { key: dbKey },
      update: { config },
      create: { key: dbKey, url: '', config },
    });
  } catch (e) {
    console.error(`Error storing cache for ${key}:`, e);
  }
  return value;
}
