import { neon } from "@neondatabase/serverless";

/*
 * Base de datos PostgreSQL (Neon) de Comptes Anuals: valores de la memoria y caché de BC.
 *
 * En Vercel la base SQLite de la app se copia a /tmp de cada servidor, así que lo guardado en
 * uno no lo ve otro (el editor guardaba y el PDF/XML salían sin esos datos). Con
 * MEMORIA_DATABASE_URL (integración Neon con prefijo MEMORIA, compartida por los 6 proyectos)
 * todo va a una base común. Sin la variable (en local), se sigue usando Prisma/SQLite.
 */

type Sql = ReturnType<typeof neon<false, false>>;
let cached: { url: string; sql: Sql; ready: Promise<void> } | null = null;

/** Conexión a la base de Comptes Anuals, o null si no está configurada. Crea las tablas la primera vez. */
export function memoriaDb(): { sql: Sql; ready: Promise<void> } | null {
  const url = process.env.MEMORIA_DATABASE_URL?.trim();
  if (!url) return null;
  if (cached?.url === url) return cached;
  const sql = neon(url);
  const ready = (async () => {
    await sql`
      create table if not exists memoria_values (
        company_key text not null,
        fiscal_year integer not null,
        field_key   text not null,
        value       jsonb,
        updated_at  timestamptz not null default now(),
        primary key (company_key, fiscal_year, field_key)
      )`;
    await sql`
      create table if not exists ledger_cache (
        company_key text not null,
        fiscal_year integer not null,
        data        text not null,
        entries     integer not null,
        fetched_at  timestamptz not null default now(),
        primary key (company_key, fiscal_year)
      )`;
  })();
  // Si falla (p. ej. la base no responde), el siguiente intento vuelve a probar.
  ready.catch(() => {
    if (cached?.ready === ready) cached = null;
  });
  cached = { url, sql, ready };
  return cached;
}
