import { NextRequest, NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';

interface LocalModulesConfig {
  enable_ordenes_pago?: boolean;
  enable_comptes_anuals?: boolean;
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

    // 2. Mirar en archivo local
    const fromFile = getLocalConfigFile();

    // 3. Mirar en base de datos
    let fromDb: boolean | null = null;
    let fromDbComptes: boolean | null = null;
    try {
      [fromDb, fromDbComptes] = await Promise.all([
        readSetting<boolean | null>('enable_ordenes_pago', null),
        readSetting<boolean | null>('enable_comptes_anuals', null),
      ]);
    } catch {}

    // Resolver valor efectivo
    let enableOrdenesPago = false;
    if (fromCookie !== null) {
      enableOrdenesPago = fromCookie;
    } else if (fromDb !== null) {
      enableOrdenesPago = fromDb;
    } else if (typeof fromFile.enable_ordenes_pago === 'boolean') {
      enableOrdenesPago = fromFile.enable_ordenes_pago;
    }

    let enableComptesAnuals = false;
    if (fromCookieComptes !== null) {
      enableComptesAnuals = fromCookieComptes;
    } else if (fromDbComptes !== null) {
      enableComptesAnuals = fromDbComptes;
    } else if (typeof fromFile.enable_comptes_anuals === 'boolean') {
      enableComptesAnuals = fromFile.enable_comptes_anuals;
    }

    // Extractos bancarios: activado por defecto (ya estaba en el menú antes de ser opcional)
    const cookieExtractos = req.cookies.get('enable_extractos_bancarios')?.value;
    let enableExtractos = true;
    if (cookieExtractos === 'true' || cookieExtractos === 'false') enableExtractos = cookieExtractos === 'true';
    else {
      try {
        const v = await readSetting<boolean | null>('enable_extractos_bancarios', null);
        if (typeof v === 'boolean') enableExtractos = v;
      } catch {}
    }

    const res = NextResponse.json({
      ok: true,
      enableOrdenesPago,
      enableComptesAnuals,
      enableExtractos,
    });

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

    return res;
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const patch: LocalModulesConfig = {};

    if (typeof body.enableOrdenesPago === 'boolean') {
      patch.enable_ordenes_pago = body.enableOrdenesPago;
      await writeSetting('enable_ordenes_pago', body.enableOrdenesPago);
    }
    if (typeof body.enableComptesAnuals === 'boolean') {
      patch.enable_comptes_anuals = body.enableComptesAnuals;
      await writeSetting('enable_comptes_anuals', body.enableComptesAnuals);
    }
    const extractos = typeof body.enableExtractos === 'boolean' ? (body.enableExtractos as boolean) : undefined;
    if (extractos !== undefined) await writeSetting('enable_extractos_bancarios', extractos);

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

    const res = NextResponse.json({
      ok: true,
      enableOrdenesPago,
      enableComptesAnuals,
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

    return res;
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
