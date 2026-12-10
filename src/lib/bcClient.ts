import prisma from '@/lib/prisma';
import { readSetting, writeSetting, resolvePortalId, type WriteSettingResult } from '@/lib/cache';

export type BcContext = {
  token: string;
  tenantId: string;
  environment: string;
  companyId: string;
  companyName: string;          // Nombre exacto de la empresa en BC
  apiBase: string;              // API estándar v2.0, con /companies(id)
  customApiBase: string;        // API custom si existe
  odataCompanyBase: string;     // ODataV4, con /Company('nombre')
  root: string;
  subtenantId?: string;
  subtenantLabel?: string;
};

export interface BcSubtenantConfig {
  id: string;
  label: string;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  environment: string;
}

export interface BcCompanyRecord {
  id: string;
  name: string;
  displayName: string;
  subtenantId?: string;
  subtenantLabel?: string;
}

export interface ActiveScopeInfo {
  scopeKey: string;          // 'client:<id>' o 'global'
  activeClientId?: string;
  activeClientName?: string;
  tenantId?: string;
  isAdminPanel: boolean;
}

export interface SharedPortalBcConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  environment: string;
  companyId?: string;
  updatedAt?: string;
}

/**
 * Identificador estable del portal/despliegue actual para aislar datos cuando varios
 * proyectos Vercel comparten una misma base de datos Neon o el almacén compartido.
 */
export async function getPortalScopeId(): Promise<string> {
  return resolvePortalId();
}

export async function getSharedPortalBcConfig(): Promise<SharedPortalBcConfig | null> {
  try {
    const portalId = await getPortalScopeId();
    const stored = await readSetting<SharedPortalBcConfig | null>(`bc_config:portal:${portalId}`, null);
    if (stored && stored.tenantId && stored.clientId && stored.clientSecret) {
      return stored;
    }
  } catch {}
  return null;
}

export async function saveSharedPortalBcConfig(cfg: SharedPortalBcConfig): Promise<WriteSettingResult> {
  const portalId = await getPortalScopeId();
  return writeSetting(`bc_config:portal:${portalId}`, {
    tenantId: cfg.tenantId.trim(),
    clientId: cfg.clientId.trim(),
    clientSecret: cfg.clientSecret.trim(),
    environment: (cfg.environment || DEFAULT_ENVIRONMENT).trim(),
    companyId: (cfg.companyId || '').trim(),
    updatedAt: new Date().toISOString(),
  });
}

/** Devuelve el prefijo de ámbito compartido (`client:<id>:` en multi-cliente o `portal:<host>:` en portal único). */
export async function getSharedSettingPrefix(): Promise<string> {
  const scope = await resolveActiveScope();
  if (scope.activeClientId) return `client:${scope.activeClientId}:`;
  const portalId = await getPortalScopeId();
  return `portal:${portalId}:`;
}

// Caché en memoria de tokens OAuth (~45 min) por tenantId+clientId para acelerar multi-subtenant
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

// Obtiene el token OAuth 2.0 mediante Microsoft Entra ID
export async function getAccessToken(tenantId: string, clientId: string, clientSecret: string): Promise<string> {
  const cacheKey = `${tenantId.trim()}|${clientId.trim()}|${clientSecret.trim().slice(0, 8)}`;
  const cachedTok = tokenCache.get(cacheKey);
  if (cachedTok && Date.now() < cachedTok.expiresAt) {
    return cachedTok.token;
  }

  const tokenEndpoint = `https://login.microsoftonline.com/${tenantId.trim()}/oauth2/v2.0/token`;

  const params = new URLSearchParams();
  params.append('client_id', clientId.trim());
  params.append('client_secret', clientSecret.trim());
  params.append('grant_type', 'client_credentials');
  params.append('scope', 'https://api.businesscentral.dynamics.com/.default');

  const res = await fetch(tokenEndpoint, {
    method: 'POST',
    body: params,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  if (!res.ok) {
    const errorText = await res.text();
    let errorDetail = errorText;
    try {
      const parsed = JSON.parse(errorText);
      errorDetail = parsed.error_description || parsed.error || errorText;
    } catch {}
    throw new Error(`Error de autenticación en Microsoft Entra ID (${res.status}): ${errorDetail}`);
  }

  const data = await res.json();
  const expiresInSec = Math.max(300, Number(data.expires_in || 3600) - 300);
  tokenCache.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + expiresInSec * 1000 });
  return data.access_token;
}

/**
 * Resuelve el ámbito activo (cliente dedicado en BeCentis o instancia global en Balinvest)
 * SIN lanzar error si falta el Client Secret, para que Setup, Logo/Branding y Subtenants
 * funcionen de forma idéntica a los IDs de conexión para TODOS los usuarios de la empresa.
 */
export async function resolveActiveScope(): Promise<ActiveScopeInfo> {
  try {
    // @ts-ignore
    const authMod = await import('@/lib/auth').catch(() => null);
    const user = authMod && typeof authMod.getCurrentUser === 'function' ? await authMod.getCurrentUser() : null;
    const p = prisma as any;

    if (user?.role === 'ADMIN' && p.user) {
      const { cookies } = await import('next/headers');
      const cookieStore = await cookies();
      const adminActiveClientId = cookieStore.get('admin_active_client_id')?.value;
      if (adminActiveClientId && adminActiveClientId !== 'GLOBAL') {
        const clientUser = await p.user.findUnique({ where: { id: adminActiveClientId } });
        if (clientUser) {
          return {
            scopeKey: `client:${clientUser.id}`,
            activeClientId: clientUser.id,
            activeClientName: clientUser.name,
            tenantId: clientUser.bcTenantId?.trim() || undefined,
            isAdminPanel: false,
          };
        }
      }
      return { scopeKey: 'global', isAdminPanel: true };
    }

    if (user && user.role !== 'ADMIN' && p.user) {
      const allowedClients: any[] = [];
      const seenIds = new Set<string>();
      const pushClient = (c: any) => {
        if (c && c.id && !seenIds.has(c.id)) {
          seenIds.add(c.id);
          allowedClients.push(c);
        }
      };

      if (user.bcTenantId && user.bcClientId) pushClient(user);
      if (p.userClientAccess) {
        try {
          const accesses = await p.userClientAccess.findMany({
            where: { userId: user.id },
            include: { client: true },
            orderBy: { createdAt: 'asc' },
          });
          for (const a of accesses || []) {
            if (a.client) pushClient(a.client);
          }
        } catch {}
      }
      if (user.clientAccountId && !seenIds.has(user.clientAccountId)) {
        const parent = await p.user.findUnique({ where: { id: user.clientAccountId } });
        if (parent) pushClient(parent);
      }

      if (allowedClients.length > 0) {
        let selectedClient = allowedClients[0];
        try {
          const { cookies } = await import('next/headers');
          const cookieStore = await cookies();
          const preferredId = cookieStore.get('user_active_client_id')?.value;
          if (preferredId) {
            const matched = allowedClients.find((c) => c.id === preferredId);
            if (matched) selectedClient = matched;
          }
        } catch {}
        return {
          scopeKey: `client:${selectedClient.id}`,
          activeClientId: selectedClient.id,
          activeClientName: selectedClient.name,
          tenantId: selectedClient.bcTenantId?.trim() || undefined,
          isAdminPanel: false,
        };
      }

      return {
        scopeKey: `client:${user.id}`,
        activeClientId: user.id,
        activeClientName: user.name,
        tenantId: user.bcTenantId?.trim() || undefined,
        isAdminPanel: false,
      };
    }
  } catch {}

  let fallbackTenant = process.env.BC_TENANT_ID?.trim() || undefined;
  if (!fallbackTenant) {
    try {
      const cfg = await prisma.businessCentralConfig.findUnique({ where: { id: 1 } });
      if (cfg?.tenantId) fallbackTenant = cfg.tenantId.trim();
    } catch {}
  }
  return { scopeKey: 'global', tenantId: fallbackTenant, isAdminPanel: false };
}

function readLocalSubtenants(): BcSubtenantConfig[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path');
    const fp = path.join(process.cwd(), 'src', 'config', 'bcSubtenants.json');
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function saveLocalSubtenants(list: BcSubtenantConfig[]) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path');
    const dir = path.join(process.cwd(), 'src', 'config');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'bcSubtenants.json'), JSON.stringify(list, null, 2), 'utf-8');
  } catch {}
}

export async function getSubtenantsForScope(scope?: ActiveScopeInfo): Promise<BcSubtenantConfig[]> {
  const s = scope || (await resolveActiveScope());
  if (s.isAdminPanel) return [];

  if (s.activeClientId) {
    const list = await readSetting<BcSubtenantConfig[] | null>(`bc_subtenants:${s.scopeKey}`, null);
    if (Array.isArray(list)) return list;
  }

  if (!s.activeClientId) {
    const portalId = await getPortalScopeId();
    const byPortal = await readSetting<BcSubtenantConfig[] | null>(`bc_subtenants:portal:${portalId}`, null);
    if (Array.isArray(byPortal)) return byPortal;
  }

  if (s.tenantId) {
    const byTenant = await readSetting<BcSubtenantConfig[] | null>(`bc_subtenants:tenant:${s.tenantId}`, null);
    if (Array.isArray(byTenant) && byTenant.length > 0) return byTenant;
  }

  if (s.scopeKey === 'global') {
    const list = await readSetting<BcSubtenantConfig[] | null>(`bc_subtenants:global`, null);
    if (Array.isArray(list) && list.length > 0) return list;
    const local = readLocalSubtenants();
    if (local.length > 0) return local;
  }
  return [];
}

export async function saveSubtenantsForScope(list: BcSubtenantConfig[], scope?: ActiveScopeInfo): Promise<WriteSettingResult> {
  const s = scope || (await resolveActiveScope());
  const portalId = !s.activeClientId ? await getPortalScopeId() : null;
  const primaryKey = s.activeClientId
    ? `bc_subtenants:${s.scopeKey}`
    : `bc_subtenants:portal:${portalId}`;
  const result = await writeSetting(primaryKey, list);
  if (s.tenantId) {
    await writeSetting(`bc_subtenants:tenant:${s.tenantId}`, list);
  }
  if (!s.activeClientId) {
    saveLocalSubtenants(list);
  }
  invalidateBcCompaniesCache();
  return result;
}

export const DEFAULT_TENANT_ID = 'e9cf8bf3-1d78-4f23-94f9-9a494d01dc4e';
export const DEFAULT_CLIENT_ID = '6b5e0661-54fc-407e-8c2b-b447b79a9a23';
export const DEFAULT_ENVIRONMENT = 'PRODSTR';

// Guarda la configuración en archivo local/repo para persistencia garantizada
export async function saveBcConfigLocally(tenantId: string, clientId: string, clientSecret: string, environment: string, companyId?: string) {
  try {
    const fs = await import('fs');
    const path = await import('path');
    const configDir = path.join(process.cwd(), 'src', 'config');
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    const filePath = path.join(configDir, 'bcCredentials.json');
    let current: any = {};
    if (fs.existsSync(filePath)) {
      try { current = JSON.parse(fs.readFileSync(filePath, 'utf-8')); } catch {}
    }
    const updated = {
      tenantId: (tenantId || current.tenantId || DEFAULT_TENANT_ID).trim(),
      clientId: (clientId || current.clientId || DEFAULT_CLIENT_ID).trim(),
      clientSecret: clientSecret ? clientSecret.trim() : (current.clientSecret || ''),
      environment: (environment || current.environment || DEFAULT_ENVIRONMENT).trim(),
      companyId: companyId || current.companyId || '',
    };
    fs.writeFileSync(filePath, JSON.stringify(updated, null, 2), 'utf-8');
  } catch (e: any) {
    console.warn('Aviso: no se pudo escribir bcCredentials.json en disco:', e.message);
  }
}

// Obtiene la configuración efectiva (prioridad: credenciales del usuario autenticado -> variables de entorno -> cookies -> archivo JSON -> BD -> defaults)
export async function getEffectiveBcConfig() {
  let userTenant = '';
  let userClient = '';
  let userSecret = '';
  let userEnv = '';
  let userCompany = '';
  let activeClientName = '';

  try {
    // @ts-ignore
    const authMod = await import('@/lib/auth').catch(() => null);
    const user = authMod && typeof authMod.getCurrentUser === 'function' ? await authMod.getCurrentUser() : null;
    let targetUser = user;
    const p = prisma as any;

    // Si el usuario es ADMIN, comprobar qué cliente tiene activo
    if (user?.role === 'ADMIN' && p.user) {
      const { cookies } = await import('next/headers');
      const cookieStore = await cookies();
      const adminActiveClientId = cookieStore.get('admin_active_client_id')?.value;

      if (adminActiveClientId && adminActiveClientId !== 'GLOBAL') {
        const clientUser = await p.user.findUnique({
          where: { id: adminActiveClientId },
        });
        if (clientUser) {
          targetUser = clientUser;
          activeClientName = clientUser.name;
        }
      } else if (!adminActiveClientId) {
        // Por defecto para el Admin: si hay un cliente con BC dedicado, conectarse automáticamente a él
        const firstClient = await p.user.findFirst({
          where: {
            role: 'USER',
            bcTenantId: { not: null },
            bcClientId: { not: null },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (firstClient) {
          targetUser = firstClient;
          activeClientName = firstClient.name;
        }
      }
    }

    // Si el usuario pertenece a una cuenta cliente (sub-usuario), heredar credenciales del cliente titular
    if (targetUser?.clientAccountId && p.user) {
      const parent = await p.user.findUnique({
        where: { id: targetUser.clientAccountId },
      });
      if (parent) {
        targetUser = parent;
        activeClientName = parent.name;
      }
    }

    if (targetUser) {
      if (targetUser.bcTenantId) userTenant = targetUser.bcTenantId.trim();
      if (targetUser.bcClientId) userClient = targetUser.bcClientId.trim();
      if (targetUser.bcClientSecret) userSecret = targetUser.bcClientSecret.trim();
      if (targetUser.bcEnvironment) userEnv = targetUser.bcEnvironment.trim();
      if (targetUser.bcCompanyId) userCompany = targetUser.bcCompanyId.trim();
      if (targetUser !== user) {
        activeClientName = targetUser.name;
      }
    }
  } catch (err: any) {
    console.warn('Aviso obteniendo usuario para BC config:', err.message);
  }

  // Si tenemos configuración de cliente o usuario con instancia dedicada:
  if (userTenant && userClient) {
    if (!userSecret) {
      throw new Error(
        `La instancia de Business Central de "${activeClientName || 'este cliente'}" tiene asignado el Tenant ID (${userTenant}) pero falta el Client Secret en su configuración. Por favor, edita el usuario en Gestión de Usuarios y guarda el Client Secret.`
      );
    }

    let activeCookieCompany = '';
    try {
      const { cookies } = await import('next/headers');
      const cookieStore = await cookies();
      activeCookieCompany = cookieStore.get('empresa_activa')?.value || cookieStore.get('bc_company_id')?.value || cookieStore.get('craze_selected_company')?.value || '';
    } catch {}

    return {
      tenantId: userTenant,
      clientId: userClient,
      clientSecret: userSecret,
      environment: userEnv || DEFAULT_ENVIRONMENT,
      companyId: activeCookieCompany || userCompany || '',
      isDedicated: true,
      hasSharedConfig: true,
      activeClientName: activeClientName || undefined,
    };
  }

  // De lo contrario, usar variables de entorno o valores por defecto
  let cookieTenant = '';
  let cookieClient = '';
  let cookieSecret = '';
  let cookieEnv = '';
  let cookieCompany = '';

  try {
    const { cookies } = await import('next/headers');
    const cookieStore = await cookies();
    cookieTenant = cookieStore.get('bc_tenant_id')?.value || '';
    cookieClient = cookieStore.get('bc_client_id')?.value || '';
    cookieSecret = cookieStore.get('bc_client_secret')?.value || '';
    cookieEnv = cookieStore.get('bc_environment')?.value || '';
    cookieCompany = cookieStore.get('bc_company_id')?.value || cookieStore.get('empresa_activa')?.value || '';
  } catch {}

  let fileConfig: any = null;
  try {
    const fs = await import('fs');
    const path = await import('path');
    const fPath = path.join(process.cwd(), 'src', 'config', 'bcCredentials.json');
    if (fs.existsSync(fPath)) {
      fileConfig = JSON.parse(fs.readFileSync(fPath, 'utf-8'));
    }
  } catch {}

  let portalConfig: SharedPortalBcConfig | null = null;
  try {
    portalConfig = await getSharedPortalBcConfig();
  } catch {}

  let config: any = null;
  try {
    config = await prisma.businessCentralConfig.findUnique({ where: { id: 1 } });
  } catch (err: any) {
    console.warn('Advertencia leyendo config de BC de la BD:', err.message);
  }

  // Prioridad: configuración compartida del portal en BD (guardada una vez en Setup para todos los usuarios)
  // -> variables de entorno -> cookies del navegador -> tabla SQLite/Postgres local -> archivo JSON -> defaults
  const tenantId = (portalConfig?.tenantId || process.env.BC_TENANT_ID || cookieTenant || config?.tenantId || fileConfig?.tenantId || DEFAULT_TENANT_ID).trim();
  const clientId = (portalConfig?.clientId || process.env.BC_CLIENT_ID || cookieClient || config?.clientId || fileConfig?.clientId || DEFAULT_CLIENT_ID).trim();
  const clientSecret = (portalConfig?.clientSecret || process.env.BC_CLIENT_SECRET || cookieSecret || config?.clientSecret || fileConfig?.clientSecret || '').trim();
  const environment = (portalConfig?.environment || process.env.BC_ENVIRONMENT || cookieEnv || config?.environment || fileConfig?.environment || DEFAULT_ENVIRONMENT).trim();
  const companyId = (cookieCompany || process.env.BC_COMPANY_ID || portalConfig?.companyId || config?.companyId || fileConfig?.companyId || '').trim();

  const hasSharedConfig = Boolean(portalConfig?.clientSecret || process.env.BC_CLIENT_SECRET);
  return { tenantId, clientId, clientSecret, environment, companyId, isDedicated: false, hasSharedConfig };
}

type BcPool = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  environment: string;
  subtenantId?: string;
  subtenantLabel?: string;
};

type CachedPoolCompany = BcCompanyRecord & { pool: BcPool };

const cachedDirectories = new Map<string, { items: CachedPoolCompany[]; timestamp: number }>();

export function invalidateBcCompaniesCache() {
  cachedDirectories.clear();
}

async function fetchPoolCompanies(pool: BcPool): Promise<CachedPoolCompany[]> {
  const token = await getAccessToken(pool.tenantId, pool.clientId, pool.clientSecret);
  const environment = pool.environment || DEFAULT_ENVIRONMENT;
  const root = `https://api.businesscentral.dynamics.com/v2.0/${pool.tenantId}/${environment}`;
  const res = await fetch(`${root}/api/v2.0/companies`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`No se pudieron obtener las empresas de BC (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  return (data.value || []).map((c: any) => ({
    id: c.id,
    name: c.name,
    displayName: c.displayName || c.name,
    ...(pool.subtenantId ? { subtenantId: pool.subtenantId, subtenantLabel: pool.subtenantLabel } : {}),
    pool,
  }));
}

async function getAllPoolCompanies(forceRefresh = false): Promise<{
  config: Awaited<ReturnType<typeof getEffectiveBcConfig>>;
  items: CachedPoolCompany[];
}> {
  const config = await getEffectiveBcConfig();
  if (!config.tenantId || !config.clientId || !config.clientSecret) {
    return { config, items: [] };
  }

  const scope = await resolveActiveScope();
  const subtenants = await getSubtenantsForScope(scope);
  const pools: BcPool[] = [
    {
      tenantId: config.tenantId,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      environment: config.environment || DEFAULT_ENVIRONMENT,
    },
    ...subtenants
      .filter((s) => s.tenantId && s.clientId && s.clientSecret)
      .map((s) => ({
        tenantId: s.tenantId.trim(),
        clientId: s.clientId.trim(),
        clientSecret: s.clientSecret.trim(),
        environment: (s.environment || DEFAULT_ENVIRONMENT).trim(),
        subtenantId: s.id,
        subtenantLabel: s.label || s.environment || 'Subtenant',
      })),
  ];

  const dirKey = `${scope.scopeKey}|${pools.map((p) => `${p.tenantId}:${p.environment}:${p.subtenantId || 'main'}`).join('|')}`;
  const now = Date.now();
  const hit = cachedDirectories.get(dirKey);
  if (!forceRefresh && hit && now - hit.timestamp < 5 * 60 * 1000) {
    return { config, items: hit.items };
  }

  const settled = await Promise.allSettled(pools.map((pool) => fetchPoolCompanies(pool)));
  const primaryResult = settled[0];
  if (primaryResult && primaryResult.status === 'rejected') {
    // Si falla el tenant principal y tampoco hay ningún subtenant sano, propagar el error
    const anySubOk = settled.slice(1).some((r) => r.status === 'fulfilled');
    if (!anySubOk) {
      throw primaryResult.reason;
    }
    console.warn('Aviso: falló lectura de empresas del tenant principal:', primaryResult.reason?.message);
  }

  const items: CachedPoolCompany[] = [];
  for (let i = 0; i < settled.length; i++) {
    const r = settled[i];
    if (r.status === 'fulfilled') {
      items.push(...r.value);
    } else if (i > 0) {
      console.warn(`Aviso: falló lectura de empresas del subtenant "${pools[i].subtenantLabel}":`, r.reason?.message);
    }
  }

  cachedDirectories.set(dirKey, { items, timestamp: now });
  return { config, items };
}

// Obtiene la lista unificada de empresas registradas en Business Central (tenant principal + subtenants, caché 5 min)
export async function getBcCompanies(forceRefresh = false): Promise<BcCompanyRecord[]> {
  const { items } = await getAllPoolCompanies(forceRefresh);
  return items.map(({ id, name, displayName, subtenantId, subtenantLabel }) => ({
    id,
    name,
    displayName,
    ...(subtenantId ? { subtenantId, subtenantLabel } : {}),
  }));
}

// Prepara token y URLs base de BC para la empresa seleccionada (enrutando automáticamente al tenant o subtenant correcto)
export async function getBcContext(companyName?: string): Promise<BcContext> {
  const { config, items: companies } = await getAllPoolCompanies(false);
  if (!config.tenantId || !config.clientId || !config.clientSecret) {
    throw new Error('La configuración de Business Central está incompleta. Por favor, introduce el Client ID y Client Secret en Ajustes o Variables de Entorno.');
  }
  if (!companies.length) {
    throw new Error('No se encontraron empresas en este entorno de Business Central.');
  }

  // Prioridad para identificar la empresa destino:
  // 1. Parámetro companyName explícito
  // 2. Cookie 'empresa_activa', 'bc_company_id' o 'craze_selected_company'
  // 3. config.companyId (BD o usuario)
  let targetName = (companyName || '').trim();
  if (!targetName) {
    try {
      const { cookies } = await import('next/headers');
      const cookieStore = await cookies();
      targetName = (
        cookieStore.get('empresa_activa')?.value ||
        cookieStore.get('bc_company_id')?.value ||
        cookieStore.get('craze_selected_company')?.value ||
        ''
      ).trim();
    } catch {}
  }
  if (!targetName && config.companyId) {
    targetName = config.companyId.trim();
  }

  const norm = (s: string) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const searchNorm = targetName ? norm(targetName) : '';

  let company: CachedPoolCompany | undefined;

  if (targetName) {
    // 1. Coincidencia EXACTA por ID, name o displayName (insensible a mayúsculas/minúsculas)
    company =
      companies.find((c) => c.id.toLowerCase() === targetName.toLowerCase()) ||
      companies.find((c) => c.name.toLowerCase() === targetName.toLowerCase() || c.displayName?.toLowerCase() === targetName.toLowerCase());

    // 2. Coincidencia EXACTA normalizada (sin tildes ni símbolos)
    if (!company) {
      company = companies.find((c) => norm(c.name) === searchNorm || norm(c.displayName || '') === searchNorm);
    }

    // 3. Coincidencia por subcadena bidireccional (ej. 'hereu' en 'HEREUS VILA AMIGO')
    if (!company && searchNorm.length >= 3) {
      company = companies.find(
        (c) =>
          norm(c.name).includes(searchNorm) ||
          searchNorm.includes(norm(c.name)) ||
          norm(c.displayName || '').includes(searchNorm)
      );
    }

    // 4. Coincidencia por prefijo (startsWith)
    if (!company) {
      company = companies.find((c) => norm(c.name).startsWith(searchNorm) || searchNorm.startsWith(norm(c.name)));
    }
  }

  // 5. Si no coincidió o no venía empresa, intentar con la de la configuración
  if (!company) {
    const configTarget = config.companyId ? config.companyId.trim() : '';
    const configNorm = norm(configTarget);
    if (configTarget) {
      company = companies.find(
        (c) =>
          c.name.toLowerCase() === configTarget.toLowerCase() ||
          c.displayName?.toLowerCase() === configTarget.toLowerCase() ||
          c.id.toLowerCase() === configTarget.toLowerCase() ||
          norm(c.name) === configNorm ||
          norm(c.displayName || '') === configNorm ||
          (configNorm.length >= 3 && norm(c.name).includes(configNorm))
      );
    }
  }

  // 6. Último recurso: primera empresa de la lista
  if (!company) {
    company = companies[0];
  }

  const pool = company.pool;
  const token = await getAccessToken(pool.tenantId, pool.clientId, pool.clientSecret);
  const environment = pool.environment || DEFAULT_ENVIRONMENT;
  const root = `https://api.businesscentral.dynamics.com/v2.0/${pool.tenantId}/${environment}`;
  const escapedName = company.name.replace(/'/g, "''");
  return {
    token,
    tenantId: pool.tenantId,
    environment,
    companyId: company.id,
    companyName: company.name,
    apiBase: `${root}/api/v2.0/companies(${company.id})`,
    customApiBase: `${root}/api/craze/integrations/v1.0/companies(${company.id})`,
    odataCompanyBase: `${root}/ODataV4/Company('${encodeURIComponent(escapedName).replace(/%2C/gi, ',')}')`,
    root,
    ...(pool.subtenantId ? { subtenantId: pool.subtenantId, subtenantLabel: pool.subtenantLabel } : {}),
  };
}

// Descarga todas las páginas de una consulta OData (con paginación)
export async function bcFetchAll(url: string, token: string, timeoutMs = 45000): Promise<any[]> {
  let nextUrl: string | null = url;
  const results: any[] = [];
  let pages = 0;

  while (nextUrl && pages < 200) {
    pages++;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res: Response = await fetch(nextUrl, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', Prefer: 'odata.maxpagesize=20000' },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`Consulta a BC fallida (${res.status}): ${await res.text()}`);
      const data: any = await res.json();
      if (Array.isArray(data.value)) results.push(...data.value);
      const newNext: string | null = data['@odata.nextLink'] || null;
      nextUrl = newNext === nextUrl ? null : newNext;
    } catch (error: any) {
      if (error.name === 'AbortError') {
        throw new Error(`Business Central tardó más de ${timeoutMs / 1000} segundos en responder.`);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }
  return results;
}

// Construye una URL OData con parámetros ($filter, $select...) codificados
export function odataUrl(base: string, params: Record<string, string | undefined>): string {
  const query = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join('&');
  return query ? `${base}?${query}` : base;
}