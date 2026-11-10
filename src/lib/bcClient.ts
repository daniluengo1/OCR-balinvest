import prisma from '@/lib/prisma';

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

  let config: any = null;
  try {
    config = await prisma.businessCentralConfig.findUnique({ where: { id: 1 } });
  } catch (err: any) {
    console.warn('Advertencia leyendo config de BC de la BD:', err.message);
  }

  const tenantId = (process.env.BC_TENANT_ID || cookieTenant || config?.tenantId || fileConfig?.tenantId || DEFAULT_TENANT_ID).trim();
  const clientId = (process.env.BC_CLIENT_ID || cookieClient || config?.clientId || fileConfig?.clientId || DEFAULT_CLIENT_ID).trim();
  const clientSecret = (process.env.BC_CLIENT_SECRET || cookieSecret || config?.clientSecret || fileConfig?.clientSecret || '').trim();
  const environment = (process.env.BC_ENVIRONMENT || cookieEnv || config?.environment || fileConfig?.environment || DEFAULT_ENVIRONMENT).trim();
  const companyId = (cookieCompany || process.env.BC_COMPANY_ID || config?.companyId || fileConfig?.companyId || '').trim();

  return { tenantId, clientId, clientSecret, environment, companyId, isDedicated: false };
}

let cachedCompanies: { data: Array<{ id: string; name: string; displayName: string }>; timestamp: number; tenantId: string } | null = null;

// Obtiene la lista de empresas registradas en Business Central (con caché en memoria de 5 min)
export async function getBcCompanies(forceRefresh = false): Promise<Array<{ id: string; name: string; displayName: string }>> {
  const config = await getEffectiveBcConfig();
  if (!config.tenantId || !config.clientId || !config.clientSecret) {
    return [];
  }

  const now = Date.now();
  if (!forceRefresh && cachedCompanies && cachedCompanies.tenantId === config.tenantId && (now - cachedCompanies.timestamp < 5 * 60 * 1000)) {
    return cachedCompanies.data;
  }

  const token = await getAccessToken(config.tenantId, config.clientId, config.clientSecret);
  const environment = config.environment || DEFAULT_ENVIRONMENT;
  const root = `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${environment}`;

  const res = await fetch(`${root}/api/v2.0/companies`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  });

  if (!res.ok) {
    throw new Error(`No se pudieron obtener las empresas de BC (${res.status}): ${await res.text()}`);
  }

  const data = await res.json();
  const list = (data.value || []).map((c: any) => ({
    id: c.id,
    name: c.name,
    displayName: c.displayName || c.name,
  }));

  cachedCompanies = { data: list, timestamp: now, tenantId: config.tenantId };
  return list;
}

// Prepara token y URLs base de BC para la empresa seleccionada
export async function getBcContext(companyName?: string): Promise<BcContext> {
  const config = await getEffectiveBcConfig();
  if (!config.tenantId || !config.clientId || !config.clientSecret) {
    throw new Error('La configuración de Business Central está incompleta. Por favor, introduce el Client ID y Client Secret en Ajustes o Variables de Entorno.');
  }

  const token = await getAccessToken(config.tenantId, config.clientId, config.clientSecret);
  const environment = config.environment || DEFAULT_ENVIRONMENT;
  const root = `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${environment}`;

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

  let company: any = null;

  if (targetName) {
    // 1. Coincidencia EXACTA por name, displayName o ID (insensible a mayúsculas/minúsculas)
    company = companies.find((c: any) =>
      c.name.toLowerCase() === targetName.toLowerCase() ||
      c.displayName?.toLowerCase() === targetName.toLowerCase() ||
      c.id.toLowerCase() === targetName.toLowerCase()
    );

    // 2. Coincidencia EXACTA normalizada (sin tildes ni símbolos)
    if (!company) {
      company = companies.find((c: any) =>
        norm(c.name) === searchNorm ||
        norm(c.displayName || '') === searchNorm
      );
    }

    // 3. Coincidencia por subcadena bidireccional (ej. 'hereu' en 'HEREUS VILA AMIGO')
    if (!company && searchNorm.length >= 3) {
      company = companies.find((c: any) =>
        norm(c.name).includes(searchNorm) ||
        searchNorm.includes(norm(c.name)) ||
        norm(c.displayName || '').includes(searchNorm)
      );
    }

    // 4. Coincidencia por prefijo (startsWith)
    if (!company) {
      company = companies.find((c: any) =>
        norm(c.name).startsWith(searchNorm) ||
        searchNorm.startsWith(norm(c.name))
      );
    }
  }

  // 5. Si no coincidió o no venía empresa, intentar con la de la configuración
  if (!company) {
    const configTarget = config.companyId ? config.companyId.trim() : '';
    const configNorm = norm(configTarget);
    if (configTarget) {
      company = companies.find((c: any) =>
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

  const escapedName = company.name.replace(/'/g, "''");
  return {
    token,
    tenantId: config.tenantId,
    environment,
    companyId: company.id,
    companyName: company.name,
    apiBase: `${root}/api/v2.0/companies(${company.id})`,
    customApiBase: `${root}/api/craze/integrations/v1.0/companies(${company.id})`,
    odataCompanyBase: `${root}/ODataV4/Company('${encodeURIComponent(escapedName).replace(/%2C/gi, ',')}')`,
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