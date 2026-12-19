import { NextRequest, NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';
import { resolveActiveScope, getPortalScopeId } from '@/lib/bcClient';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';

async function getModuleScopePrefix(): Promise<string> {
  try {
    const scope = await resolveActiveScope();
    if (scope.activeClientId) return `client:${scope.activeClientId}:`;
  } catch {}
  const portalId = await getPortalScopeId();
  return `portal:${portalId}:`;
}

interface LocalModulesConfig {
  enable_ordenes_pago?: boolean;
  enable_comptes_anuals?: boolean;
  enable_informes_mensuales?: boolean;
}

function getLocalConfigFile(): LocalModulesConfig {
  try {
    const configPath = path.join(process.cwd(), 'src', 'config', 'modulesConfig.json');
    if (fs.existsSync(configPath)) {
      const data = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      return {
        enable_ordenes_pago:
          typeof data.enable_ordenes_pago === 'boolean'
            ? data.enable_ordenes_pago
            : typeof data.enableOrdenesPago === 'boolean'
              ? data.enableOrdenesPago
              : undefined,
        enable_comptes_anuals:
          typeof data.enable_comptes_anuals === 'boolean'
            ? data.enable_comptes_anuals
            : typeof data.enableComptesAnuals === 'boolean'
              ? data.enableComptesAnuals
              : undefined,
        enable_informes_mensuales:
          typeof data.enable_informes_mensuales === 'boolean'
            ? data.enable_informes_mensuales
            : typeof data.enableInformesMensuales === 'boolean'
              ? data.enableInformesMensuales
              : undefined,
      };
    }
  } catch {}
  return {};
}

function saveLocalConfigFile(patch: LocalModulesConfig) {
  try {
    const configDir = path.join(process.cwd(), 'src', 'config');
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    const configPath = path.join(configDir, 'modulesConfig.json');
    let current: any = {};
    if (fs.existsSync(configPath)) {
      try {
        current = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      } catch {}
    }
    if (typeof patch.enable_ordenes_pago === 'boolean') {
      current.enable_ordenes_pago = patch.enable_ordenes_pago;
    }
    if (typeof patch.enable_comptes_anuals === 'boolean') {
      current.enable_comptes_anuals = patch.enable_comptes_anuals;
    }
    if (typeof patch.enable_informes_mensuales === 'boolean') {
      current.enable_informes_mensuales = patch.enable_informes_mensuales;
    }
    fs.writeFileSync(configPath, JSON.stringify(current, null, 2), 'utf-8');
  } catch {}
}

export async function GET(req: NextRequest) {
  try {
    // 1. Mirar cookies en la petición entrante
    const cookieVal = req.cookies.get('enable_ordenes_pago')?.value;
    let fromCookie: boolean | null = null;
    if (cookieVal === 'true') fromCookie = true;
    if (cookieVal === 'false') fromCookie = false;

    const cookieComptes = req.cookies.get('enable_comptes_anuals')?.value;
    let fromCookieComptes: boolean | null = null;
    if (cookieComptes === 'true') fromCookieComptes = true;
    if (cookieComptes === 'false') fromCookieComptes = false;
    const cookieInformes = req.cookies.get('enable_informes_mensuales')?.value;
    let fromCookieInformes: boolean | null = null;
    if (cookieInformes === 'true') fromCookieInformes = true;
    if (cookieInformes === 'false') fromCookieInformes = false;

    // 2. Mirar en archivo local
    const fromFile = getLocalConfigFile();

    // 3. Mirar en base de datos compartida (aislada por cliente/portal, con fallback a claves anteriores)
    const prefix = await getModuleScopePrefix();
    let fromDb: boolean | null = null;
    let fromDbComptes: boolean | null = null;
    let fromDbInformes: boolean | null = null;
    let fromDbExtractos: boolean | null = null;
    let hasScopedOrd = false;
    let hasScopedComp = false;
    let hasScopedInf = false;
    let hasScopedExt = false;
    try {
      const [sOrd, sComp, sInf, sExt] = await Promise.all([
        readSetting<boolean | null>(`${prefix}enable_ordenes_pago`, null),
        readSetting<boolean | null>(`${prefix}enable_comptes_anuals`, null),
        readSetting<boolean | null>(`${prefix}enable_informes_mensuales`, null),
        readSetting<boolean | null>(`${prefix}enable_extractos_bancarios`, null),
      ]);
      hasScopedOrd = sOrd !== null;
      hasScopedComp = sComp !== null;
      hasScopedInf = sInf !== null;
      hasScopedExt = sExt !== null;
      fromDb = sOrd !== null ? sOrd : await readSetting<boolean | null>('enable_ordenes_pago', null);
      fromDbComptes = sComp !== null ? sComp : await readSetting<boolean | null>('enable_comptes_anuals', null);
      fromDbInformes = sInf !== null ? sInf : await readSetting<boolean | null>('enable_informes_mensuales', null);
      fromDbExtractos = sExt !== null ? sExt : await readSetting<boolean | null>('enable_extractos_bancarios', null);
    } catch {}

    // Resolver valor efectivo (prioridad a la BD compartida del portal/empresa para que todos los usuarios vean lo mismo)
    let enableOrdenesPago = false;
    if (fromDb !== null) {
      enableOrdenesPago = fromDb;
    } else if (fromCookie !== null) {
      enableOrdenesPago = fromCookie;
    } else if (typeof fromFile.enable_ordenes_pago === 'boolean') {
      enableOrdenesPago = fromFile.enable_ordenes_pago;
    }

    let enableComptesAnuals = false;
    if (fromDbComptes !== null) {
      enableComptesAnuals = fromDbComptes;
    } else if (fromCookieComptes !== null) {
      enableComptesAnuals = fromCookieComptes;
    } else if (typeof fromFile.enable_comptes_anuals === 'boolean') {
      enableComptesAnuals = fromFile.enable_comptes_anuals;
    }
    let enableInformesMensuales = false;
    if (fromDbInformes !== null) {
      enableInformesMensuales = fromDbInformes;
    } else if (fromCookieInformes !== null) {
      enableInformesMensuales = fromCookieInformes;
    } else if (typeof fromFile.enable_informes_mensuales === 'boolean') {
      enableInformesMensuales = fromFile.enable_informes_mensuales;
    }

    // Extractos bancarios: activado por defecto (ya estaba en el menú antes de ser opcional)
    const cookieExtractos = req.cookies.get('enable_extractos_bancarios')?.value;
    const fromCookieExtractos = cookieExtractos === 'true' ? true : cookieExtractos === 'false' ? false : null;
    let enableExtractos = true;
    if (fromDbExtractos !== null) enableExtractos = fromDbExtractos;
    else if (fromCookieExtractos !== null) enableExtractos = fromCookieExtractos;

    // Auto-promoción: si el portal aún no tenía guardado el módulo en el almacén compartido pero
    // el usuario ya lo tenía configurado en cookie, promoverlo para el resto de usuarios.
    try {
      if (!hasScopedOrd && fromCookie !== null) {
        await writeSetting(`${prefix}enable_ordenes_pago`, fromCookie);
      }
      if (!hasScopedComp && fromCookieComptes !== null) {
        await writeSetting(`${prefix}enable_comptes_anuals`, fromCookieComptes);
      }
      if (!hasScopedInf && fromCookieInformes !== null) {
        await writeSetting(`${prefix}enable_informes_mensuales`, fromCookieInformes);
      }
      if (!hasScopedExt && fromCookieExtractos !== null) {
        await writeSetting(`${prefix}enable_extractos_bancarios`, fromCookieExtractos);
      }
    } catch {}

    const hasStored =
      hasScopedOrd ||
      hasScopedComp ||
      hasScopedInf ||
      hasScopedExt ||
      fromDb !== null ||
      fromDbComptes !== null ||
      fromDbInformes !== null ||
      fromDbExtractos !== null;

    const res = NextResponse.json(
      {
        ok: true,
        hasStored,
        enableOrdenesPago,
        enableComptesAnuals,
        enableInformesMensuales,
        enableExtractos,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );

    if (enableOrdenesPago) {
      res.cookies.set('enable_ordenes_pago', 'true', {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
      });
    }
    if (enableComptesAnuals) {
      res.cookies.set('enable_comptes_anuals', 'true', {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
      });
    }
    if (enableInformesMensuales) {
      res.cookies.set('enable_informes_mensuales', 'true', {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
      });
    }

    return res;
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const prefix = await getModuleScopePrefix();
    const patch: LocalModulesConfig = {};

    if (typeof body.enableOrdenesPago === 'boolean') {
      patch.enable_ordenes_pago = body.enableOrdenesPago;
      await writeSetting(`${prefix}enable_ordenes_pago`, body.enableOrdenesPago);
    }
    if (typeof body.enableComptesAnuals === 'boolean') {
      patch.enable_comptes_anuals = body.enableComptesAnuals;
      await writeSetting(`${prefix}enable_comptes_anuals`, body.enableComptesAnuals);
    }
    if (typeof body.enableInformesMensuales === 'boolean') {
      patch.enable_informes_mensuales = body.enableInformesMensuales;
      await writeSetting(`${prefix}enable_informes_mensuales`, body.enableInformesMensuales);
    }
    const extractos = typeof body.enableExtractos === 'boolean' ? (body.enableExtractos as boolean) : undefined;
    if (extractos !== undefined) await writeSetting(`${prefix}enable_extractos_bancarios`, extractos);

    saveLocalConfigFile(patch);
    const current = getLocalConfigFile();

    const enableOrdenesPago =
      typeof patch.enable_ordenes_pago === 'boolean'
        ? patch.enable_ordenes_pago
        : Boolean(current.enable_ordenes_pago);
    const enableComptesAnuals =
      typeof patch.enable_comptes_anuals === 'boolean'
        ? patch.enable_comptes_anuals
        : Boolean(current.enable_comptes_anuals);
    const enableInformesMensuales =
      typeof patch.enable_informes_mensuales === 'boolean'
        ? patch.enable_informes_mensuales
        : Boolean(current.enable_informes_mensuales);

    const res = NextResponse.json({
      ok: true,
      enableOrdenesPago,
      enableComptesAnuals,
      enableInformesMensuales,
    });

    if (typeof patch.enable_ordenes_pago === 'boolean') {
      res.cookies.set('enable_ordenes_pago', String(patch.enable_ordenes_pago), {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
      });
    }
    if (extractos !== undefined) {
      res.cookies.set('enable_extractos_bancarios', String(extractos), { path: '/', maxAge: 365 * 24 * 60 * 60, sameSite: 'lax' });
    }
    if (typeof patch.enable_comptes_anuals === 'boolean') {
      res.cookies.set('enable_comptes_anuals', String(patch.enable_comptes_anuals), {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
      });
    }
    if (typeof patch.enable_informes_mensuales === 'boolean') {
      res.cookies.set('enable_informes_mensuales', String(patch.enable_informes_mensuales), {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
      });
    }

    return res;
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
