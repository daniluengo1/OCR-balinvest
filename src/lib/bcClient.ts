import prisma from '@/lib/prisma';

export type BcContext = {
  token: string;
  companyId: string;
  companyName: string;          // Nombre exacto de la empresa en BC
  apiBase: string;              // API estándar v2.0, con /companies(id)
  customApiBase: string;        // API custom si existe
  odataCompanyBase: string;     // ODataV4, con /Company('nombre')
  root: string;
};

// Obtiene el token OAuth 2.0 mediante Microsoft Entra ID
export async function getAccessToken(tenantId: string, clientId: string, clientSecret: string): Promise<string> {
  const tokenEndpoint = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
  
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
  return data.access_token;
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

  try {
    const { getCurrentUser } = await import('@/lib/auth');
    const user = await getCurrentUser();
    if (user) {
      if (user.bcTenantId) userTenant = user.bcTenantId.trim();
      if (user.bcClientId) userClient = user.bcClientId.trim();
      if (user.bcClientSecret) userSecret = user.bcClientSecret.trim();
      if (user.bcEnvironment) userEnv = user.bcEnvironment.trim();
      if (user.bcCompanyId) userCompany = user.bcCompanyId.trim();
    }
  } catch {}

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
    const filePath = path.join(process.cwd(), 'src', 'config', 'bcCredentials.json');
    if (fs.existsSync(filePath)) {
      fileConfig = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch {}

  let config: any = null;
  try {
    config = await prisma.businessCentralConfig.findUnique({ where: { id: 1 } });
  } catch (err: any) {
    console.warn('Advertencia leyendo config de BC de la BD:', err.message);
  }

  // Prioridad: 1. Configuración de Business Central en la ficha del usuario autenticado (SaaS multi-empresa) -> 2. Variables de entorno (Vercel) -> 3. Cookies de sesión -> 4. Archivo JSON persistente -> 5. Base de datos -> 6. Valores por defecto
  const tenantId = (userTenant || process.env.BC_TENANT_ID || cookieTenant || config?.tenantId || fileConfig?.tenantId || DEFAULT_TENANT_ID).trim();
  const clientId = (userClient || process.env.BC_CLIENT_ID || cookieClient || config?.clientId || fileConfig?.clientId || DEFAULT_CLIENT_ID).trim();
  const clientSecret = (userSecret || process.env.BC_CLIENT_SECRET || cookieSecret || config?.clientSecret || fileConfig?.clientSecret || '').trim();
  const environment = (userEnv || process.env.BC_ENVIRONMENT || cookieEnv || config?.environment || fileConfig?.environment || DEFAULT_ENVIRONMENT).trim();
  const companyId = (userCompany || process.env.BC_COMPANY_ID || cookieCompany || config?.companyId || fileConfig?.companyId || '').trim();

  return { tenantId, clientId, clientSecret, environment, companyId };
}

// Obtiene la lista de empresas registradas en Business Central
export async function getBcCompanies(): Promise<Array<{ id: string; name: string; displayName: string }>> {
  const config = await getEffectiveBcConfig();
  if (!config.tenantId || !config.clientId || !config.clientSecret) {
    return [];
  }

  const token = await getAccessToken(config.tenantId, config.clientId, config.clientSecret);
  const root = `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${config.environment || 'Production'}`;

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
  }));
}

// Prepara token y URLs base de BC para la empresa seleccionada
export async function getBcContext(companyName?: string): Promise<BcContext> {
  const config = await getEffectiveBcConfig();
  if (!config.tenantId || !config.clientId || !config.clientSecret) {
    throw new Error('La configuración de Business Central está incompleta. Por favor, introduce el Client ID y Client Secret en Ajustes o Variables de Entorno.');
  }

  const token = await getAccessToken(config.tenantId, config.clientId, config.clientSecret);
  const root = `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${config.environment || 'Production'}`;

  const compRes = await fetch(`${root}/api/v2.0/companies`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  });

  if (!compRes.ok) {
    throw new Error(`No se pudieron obtener las empresas de BC (${compRes.status}): ${await compRes.text()}`);
  }

  const compData = await compRes.json();
  const companies: any[] = compData.value || [];
  if (!companies.length) {
    throw new Error('No se encontraron empresas en este entorno de Business Central.');
  }

  const norm = (s: string) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const searchNorm = companyName ? norm(companyName) : '';

  let company = companyName
    ? companies.find((c: any) => {
        const cNameNorm = norm(c.name);
        const cDispNorm = norm(c.displayName || '');
        return c.name.toLowerCase() === companyName.toLowerCase() ||
          c.displayName?.toLowerCase() === companyName.toLowerCase() ||
          cNameNorm === searchNorm ||
          cDispNorm === searchNorm ||
          (searchNorm.length > 3 && (cNameNorm.includes(searchNorm) || searchNorm.includes(cNameNorm))) ||
          (searchNorm.length > 3 && (cDispNorm.includes(searchNorm) || searchNorm.includes(cDispNorm)));
      })
    : null;

  // Si no se especifica o no coincide, usar la guardada en config o la primera disponible
  if (!company) {
    const configNorm = norm(config.companyId || '');
    company = companies.find((c: any) => norm(c.name) === configNorm || norm(c.displayName || '') === configNorm) || companies[0];
  }

  const escapedName = company.name.replace(/'/g, "''");
  return {
    token,
    companyId: company.id,
    companyName: company.name,
    apiBase: `${root}/api/v2.0/companies(${company.id})`,
    customApiBase: `${root}/api/craze/integrations/v1.0/companies(${company.id})`,
    odataCompanyBase: `${root}/ODataV4/Company('${encodeURIComponent(escapedName)}')`,
    root,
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