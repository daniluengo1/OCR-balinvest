import { NextRequest, NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';

function getLocalConfigFile(): boolean | null {
  try {
    const configPath = path.join(process.cwd(), 'src', 'config', 'modulesConfig.json');
    if (fs.existsSync(configPath)) {
      const data = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (typeof data.enable_ordenes_pago === 'boolean') {
        return data.enable_ordenes_pago;
      }
    }
  } catch {}
  return null;
}

function saveLocalConfigFile(enable: boolean) {
  try {
    const configDir = path.join(process.cwd(), 'src', 'config');
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    const configPath = path.join(configDir, 'modulesConfig.json');
    let current: any = {};
    if (fs.existsSync(configPath)) {
      try { current = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch {}
    }
    current.enable_ordenes_pago = enable;
    fs.writeFileSync(configPath, JSON.stringify(current, null, 2), 'utf-8');
  } catch {}
}

export async function GET(req: NextRequest) {
  try {
    // 1. Mirar cookie en la petición entrante
    const cookieVal = req.cookies.get('enable_ordenes_pago')?.value;
    let fromCookie: boolean | null = null;
    if (cookieVal === 'true') fromCookie = true;
    if (cookieVal === 'false') fromCookie = false;

    // 2. Mirar en archivo local
    const fromFile = getLocalConfigFile();

    // 3. Mirar en base de datos
    let fromDb: boolean | null = null;
    try {
      fromDb = await readSetting<boolean | null>('enable_ordenes_pago', null);
    } catch {}

    // Resolver valor efectivo
    let enableOrdenesPago = false;
    if (fromCookie !== null) {
      enableOrdenesPago = fromCookie;
    } else if (fromDb !== null) {
      enableOrdenesPago = fromDb;
    } else if (fromFile !== null) {
      enableOrdenesPago = fromFile;
    }

    const res = NextResponse.json({ ok: true, enableOrdenesPago });
    
    // Si está habilitado, asegurar cookie de 1 año
    if (enableOrdenesPago) {
      res.cookies.set('enable_ordenes_pago', 'true', {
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
    const enableOrdenesPago = Boolean(body.enableOrdenesPago);

    // 1. Guardar en Base de Datos
    await writeSetting('enable_ordenes_pago', enableOrdenesPago);

    // 2. Guardar en archivo local
    saveLocalConfigFile(enableOrdenesPago);

    const res = NextResponse.json({ ok: true, enableOrdenesPago });

    // 3. Guardar en Cookie de 1 año para persistencia garantizada en Vercel
    res.cookies.set('enable_ordenes_pago', String(enableOrdenesPago), {
      path: '/',
      maxAge: 365 * 24 * 60 * 60,
      sameSite: 'lax',
    });

    return res;
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
