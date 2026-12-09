import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getAccessToken,
  getBcCompanies,
  getEffectiveBcConfig,
  saveBcConfigLocally,
  saveSharedPortalBcConfig,
  resolveActiveScope,
  invalidateBcCompaniesCache,
  DEFAULT_TENANT_ID,
  DEFAULT_CLIENT_ID,
  DEFAULT_ENVIRONMENT,
} from '@/lib/bcClient';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const config = await getEffectiveBcConfig();

    let companies: any[] = [];
    let connectionStatus = 'pending';
    let errorMessage = '';

    if (config.tenantId && config.clientId && config.clientSecret) {
      try {
        companies = await getBcCompanies();
        connectionStatus = 'connected';
      } catch (err: any) {
        connectionStatus = 'error';
        errorMessage = err.message;
      }
    }

    return NextResponse.json({
      config: {
        tenantId: config.tenantId,
        clientId: config.clientId,
        clientSecretSet: Boolean(config.clientSecret),
        environment: config.environment,
        companyId: config.companyId,
      },
      connectionStatus,
      errorMessage,
      companies,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { tenantId, clientId, clientSecret, environment, companyId, testOnly, saveOnly } = body;

    let current: any = null;
    try {
      current = await prisma.businessCentralConfig.findUnique({ where: { id: 1 } });
    } catch (e: any) {
      console.warn('Advertencia al consultar BD en bc-config:', e.message);
    }

    const effective = await getEffectiveBcConfig();
    const finalTenant = (tenantId || current?.tenantId || effective.tenantId || DEFAULT_TENANT_ID).trim();
    const finalClient = (clientId || current?.clientId || effective.clientId || DEFAULT_CLIENT_ID).trim();
    const finalSecret = clientSecret ? clientSecret.trim() : (current?.clientSecret || effective.clientSecret || '');
    const activeEnv = (environment?.trim() || effective.environment || DEFAULT_ENVIRONMENT).trim();

    if (!finalTenant || !finalClient || !finalSecret) {
      return NextResponse.json({
        ok: false,
        error: 'Debes proporcionar Tenant ID, Client ID y Client Secret para conectar con Business Central.'
      }, { status: 400 });
    }

    // Helper para guardar configuración compartida en todos los soportes (BD compartida Neon/Postgres, cliente activo y archivo local)
    const persistConfig = async (assignedCompany?: string) => {
      const effectiveCompany = assignedCompany || companyId || (current?.companyId ?? '');

      // 1. Guardar en el cliente activo (entorno multi-cliente) o en el portal compartido (entorno single-tenant/Vercel)
      // para que TODOS los usuarios que entren al portal queden conectados automáticamente sin volver a meter conectores.
      try {
        const scope = await resolveActiveScope();
        const p = prisma as any;
        if (scope.activeClientId && p.user) {
          await p.user.update({
            where: { id: scope.activeClientId },
            data: {
              bcTenantId: finalTenant,
              bcClientId: finalClient,
              bcClientSecret: finalSecret,
              bcEnvironment: activeEnv,
              ...(effectiveCompany ? { bcCompanyId: effectiveCompany } : {}),
            },
          });
        } else {
          await saveSharedPortalBcConfig({
            tenantId: finalTenant,
            clientId: finalClient,
            clientSecret: finalSecret,
            environment: activeEnv,
            companyId: effectiveCompany,
          });
        }
      } catch (sharedErr: any) {
        console.warn('Aviso guardando configuración compartida de BC:', sharedErr?.message);
      }

      // 2. Guardar también en tabla BusinessCentralConfig y archivo local como respaldo
      try {
        await prisma.businessCentralConfig.upsert({
          where: { id: 1 },
          update: {
            tenantId: finalTenant,
            clientId: finalClient,
            clientSecret: finalSecret,
            environment: activeEnv,
            companyId: effectiveCompany,
          },
          create: {
            id: 1,
            tenantId: finalTenant,
            clientId: finalClient,
            clientSecret: finalSecret,
            environment: activeEnv,
            companyId: effectiveCompany,
          }
        });
      } catch (dbErr: any) {
        console.warn('Aviso: no se pudo escribir en SQLite en entorno serverless (Vercel):', dbErr.message);
      }

      await saveBcConfigLocally(finalTenant, finalClient, finalSecret, activeEnv, effectiveCompany);
      invalidateBcCompaniesCache();
    };

    // Helper para adjuntar cookies duraderas (10 años) a la respuesta
    const attachCookies = (res: NextResponse, assignedCompany?: string) => {
      const cookieOpts = {
        httpOnly: true,
        sameSite: 'lax' as const,
        path: '/',
        maxAge: 315360000, // 10 años
      };
      res.cookies.set('bc_tenant_id', finalTenant, cookieOpts);
      res.cookies.set('bc_client_id', finalClient, cookieOpts);
      if (finalSecret) {
        res.cookies.set('bc_client_secret', finalSecret, cookieOpts);
      }
      res.cookies.set('bc_environment', activeEnv, cookieOpts);
      if (assignedCompany || companyId) {
        const comp = assignedCompany || companyId;
        res.cookies.set('bc_company_id', comp, cookieOpts);
        res.cookies.set('empresa_activa', comp, { sameSite: 'lax', path: '/', maxAge: 315360000 });
        res.cookies.set('craze_selected_company', comp, { sameSite: 'lax', path: '/', maxAge: 315360000 });
      }
    };

    // Si solo se solicitó guardar sin probar
    if (saveOnly) {
      await persistConfig();
      const res = NextResponse.json({
        ok: true,
        saved: true,
        message: 'Configuración guardada permanentemente en la aplicación y navegador.',
        config: {
          tenantId: finalTenant,
          clientId: finalClient,
          environment: activeEnv,
          clientSecretSet: true,
        },
      });
      attachCookies(res);
      return res;
    }

    // 1. Probar obtención de token OAuth en Microsoft Entra ID
    let token = '';
    try {
      token = await getAccessToken(finalTenant, finalClient, finalSecret);
    } catch (authErr: any) {
      // Guardar de todos modos para que el usuario no pierda lo escrito
      if (!testOnly) await persistConfig();
      const res = NextResponse.json({
        ok: false,
        saved: true,
        error: authErr.message || 'Error de autenticación con Microsoft Entra ID.',
        config: {
          tenantId: finalTenant,
          clientId: finalClient,
          environment: activeEnv,
          clientSecretSet: true,
        }
      }, { status: 400 });
      if (!testOnly) attachCookies(res);
      return res;
    }

    let tokenClaims: any = {};
    try {
      const parts = token.split('.');
      if (parts.length >= 2) {
        tokenClaims = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8'));
      }
    } catch {}

    // 2. Probar acceso a la API de Business Central y listar empresas
    let root = `https://api.businesscentral.dynamics.com/v2.0/${finalTenant}/${encodeURIComponent(activeEnv)}`;
    let compRes = await fetch(`${root}/api/v2.0/companies`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      cache: 'no-store',
    });

    // Si devuelve 404 NoEnvironment, probar automáticamente variantes comunes de nombres de entorno
    let detectedEnv = activeEnv;
    if (!compRes.ok && compRes.status === 404) {
      const errClone = compRes.clone();
      const errText = await errClone.text();
      if (/NoEnvironment|Environment does not exist/i.test(errText)) {
        const candidates = ['Produccion', 'Producción', 'PROD', 'Production', 'Sandbox', 'Sandbox1', 'Live', 'Test']
          .filter(c => c.toLowerCase() !== activeEnv.toLowerCase());

        for (const candidate of candidates) {
          const testRoot = `https://api.businesscentral.dynamics.com/v2.0/${finalTenant}/${encodeURIComponent(candidate)}`;
          try {
            const probe = await fetch(`${testRoot}/api/v2.0/companies`, {
              headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
              cache: 'no-store',
            });
            if (probe.ok) {
              detectedEnv = candidate;
              compRes = probe;
              root = testRoot;
              break;
            }
          } catch {}
        }
      }
    }

    if (!compRes.ok) {
      const errText = await compRes.text();
      const isNoEnv = /NoEnvironment|Environment does not exist/i.test(errText);
      const isAuthErr = compRes.status === 401;
      const roles: string[] = Array.isArray(tokenClaims?.roles) ? tokenClaims.roles : [];
      
      let helpMsg = '';
      if (isNoEnv) {
        helpMsg = ` El entorno "${detectedEnv}" no existe en este Tenant de Business Central. Revisa el nombre exacto del entorno en la URL de Business Central (ej. https://businesscentral.dynamics.com/<tenant>/<entorno>) o en el Business Central Admin Center (suele ser "Produccion", "Sandbox", "PROD", etc.).`;
      } else if (isAuthErr) {
        if (roles.length === 0) {
          helpMsg = ` [DIAGNÓSTICO: El token de Microsoft Entra NO tiene roles de aplicación de Business Central (roles: vacíos). En Azure Portal (portal.azure.com > Registros de aplicaciones > OCR > Permisos de API), comprueba que hayas agregado "Dynamics 365 Business Central" como "Permisos de aplicación" (Application permissions -> API.ReadWrite.All) y NO como "Permisos delegados", y pulsa el botón "Conceder consentimiento de administrador para..." para que tenga el check verde].`;
        } else {
          helpMsg = ` [DIAGNÓSTICO: El token de Azure tiene roles (${roles.join(', ')}). El rechazo viene de Business Central: comprueba en la Ficha de Aplicación de Microsoft Entra que los permisos no tengan restringida la empresa, añade también el permiso "D365 AUTOMATION", y revisa en la lista de "Usuarios" que el usuario OCR esté habilitado].`;
        }
      } else {
        helpMsg = ` Verifica que la aplicación esté dada de alta en "Aplicaciones de Microsoft Entra" dentro de Business Central.`;
      }

      // Persistir de todos modos para que no se pierdan los datos introducidos
      if (!testOnly) await persistConfig();

      const res = NextResponse.json({
        ok: false,
        saved: true,
        error: `Conexión con Entra ID exitosa, pero Business Central devolvió error ${compRes.status}: ${errText}.${helpMsg}`,
        config: {
          tenantId: finalTenant,
          clientId: finalClient,
          environment: detectedEnv,
          clientSecretSet: true,
        }
      }, { status: 400 });
      if (!testOnly) attachCookies(res);
      return res;
    }

    const compData = await compRes.json();
    const companies = (compData.value || []).map((c: any) => ({
      id: c.id,
      name: c.name,
      displayName: c.displayName || c.name,
    }));

    const selectedCompName = companyId || (companies[0]?.name ?? '');

    // 3. Guardar en base de datos y archivo JSON si no es solo test
    if (!testOnly) {
      await persistConfig(selectedCompName);
    }

    const res = NextResponse.json({
      ok: true,
      saved: true,
      detectedEnvironment: detectedEnv !== environment?.trim() ? detectedEnv : undefined,
      message: detectedEnv !== environment?.trim()
        ? `Conexión verificada con éxito con Business Central (entorno detectado: "${detectedEnv}").`
        : 'Conexión verificada con éxito con Microsoft Dynamics 365 Business Central.',
      companies,
      config: {
        tenantId: finalTenant,
        clientId: finalClient,
        environment: detectedEnv,
        companyId: selectedCompName,
        clientSecretSet: true,
      },
    });

    if (!testOnly) {
      attachCookies(res, selectedCompName);
    }

    return res;
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
