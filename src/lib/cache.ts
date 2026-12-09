import prisma from '@/lib/prisma';

export const HOUR = 3600 * 1000;
const CACHE_PREFIX = 'cache:';

type NeonRunner = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;
let neonCache: { url: string; sql: NeonRunner; ready: Promise<void> } | null = null;

async function getNeonSettingsDb(): Promise<{ sql: NeonRunner; ready: Promise<void> } | null> {
  const url = process.env.MEMORIA_DATABASE_URL?.trim();
  if (!url) return null;
  if (neonCache?.url === url) return neonCache;
  try {
    // Carga dinámica para que funcione en despliegues con @neondatabase/serverless sin romper los que solo usan Prisma Postgres.
    const modName = '@neondatabase/serverless';
    const mod = await import(/* webpackIgnore: true */ modName);
    const neonFn = mod?.neon;
    if (typeof neonFn !== 'function') return null;
    const sql: NeonRunner = neonFn(url);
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
  } catch {
    return null;
  }
}

export async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const dbKey = 'setting:' + key;
  try {
    const db = await getNeonSettingsDb();
    if (db) {
      await db.ready;
      const rows = await db.sql`select value from app_settings where key = ${dbKey} limit 1`;
      const raw = rows?.[0]?.value;
      if (typeof raw === 'string') return JSON.parse(raw) as T;
    }
  } catch (e) {
    console.warn(`Neon readSetting fallback for ${key}:`, (e as Error)?.message);
  }

  try {
    const row = await prisma.apiConfig.findUnique({ where: { key: dbKey } });
    if (!row?.config) return fallback;
    return JSON.parse(row.config) as T;
  } catch {
    return fallback;
  }
}

export async function writeSetting(key: string, value: unknown) {
  const dbKey = 'setting:' + key;
  const config = JSON.stringify(value);

  try {
    const db = await getNeonSettingsDb();
    if (db) {
      await db.ready;
      await db.sql`
        insert into app_settings (key, value, updated_at)
        values (${dbKey}, ${config}, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()`;
    }
  } catch (e) {
    console.warn(`Neon writeSetting fallback for ${key}:`, (e as Error)?.message);
  }

  try {
    await prisma.apiConfig.upsert({
      where: { key: dbKey },
      update: { config },
      create: { key: dbKey, url: '', config },
    });
  } catch (e) {
    console.error(`Error saving setting ${key}:`, e);
  }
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