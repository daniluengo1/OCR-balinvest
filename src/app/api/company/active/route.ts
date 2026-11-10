import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import prisma from '@/lib/prisma';
import { saveBcConfigLocally } from '@/lib/bcClient';

export const dynamic = 'force-dynamic';

// Guarda la empresa activa tanto en BD (BusinessCentralConfig y Usuario) como en Cookies HTTP
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const company = (body.company || '').trim();

    if (!company) {
      return NextResponse.json({ ok: false, error: 'Nombre de empresa requerido' }, { status: 400 });
    }

    // 1. Actualizar en BusinessCentralConfig en base de datos
    try {
      await prisma.businessCentralConfig.upsert({
        where: { id: 1 },
        update: { companyId: company },
        create: { id: 1, companyId: company },
      });
    } catch (e: any) {
      console.warn('Aviso guardando company en BD:', e.message);
    }

    // 2. Si hay usuario autenticado, actualizar su empresa activa
    try {
      // @ts-ignore
      const authMod = await import('@/lib/auth').catch(() => null);
      const user = authMod && typeof authMod.getCurrentUser === 'function' ? await authMod.getCurrentUser() : null;
      const p = prisma as any;
      if (user?.id && p.user && typeof p.user.update === 'function') {
        await p.user.update({
          where: { id: user.id },
          data: { bcCompanyId: company },
        });
      }
    } catch {}

    // 3. Guardar en archivo local
    try {
      const config = await prisma.businessCentralConfig.findUnique({ where: { id: 1 } });
      if (config) {
        await saveBcConfigLocally(config.tenantId, config.clientId, config.clientSecret, config.environment, company);
      }
    } catch {}

    // 4. Configurar cookies duraderas
    const res = NextResponse.json({ ok: true, company });
    const cookieOpts = {
      path: '/',
      maxAge: 315360000, // 10 años
      sameSite: 'lax' as const,
    };

    res.cookies.set('empresa_activa', company, cookieOpts);
    res.cookies.set('bc_company_id', company, { ...cookieOpts, httpOnly: true });
    res.cookies.set('craze_selected_company', company, cookieOpts);

    return res;
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

export async function GET() {
  try {
    const cookieStore = await cookies();
    const cookieComp = cookieStore.get('empresa_activa')?.value || cookieStore.get('bc_company_id')?.value;

    let dbComp = '';
    try {
      const config = await prisma.businessCentralConfig.findUnique({ where: { id: 1 } });
      dbComp = config?.companyId || '';
    } catch {}

    const company = cookieComp || dbComp || '';
    return NextResponse.json({ ok: true, company });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
