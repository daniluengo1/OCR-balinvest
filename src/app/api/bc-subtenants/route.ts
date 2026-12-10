import { NextRequest, NextResponse } from 'next/server';
import {
  getAccessToken,
  getEffectiveBcConfig,
  getSubtenantsForScope,
  resolveActiveScope,
  saveSubtenantsForScope,
  type BcSubtenantConfig,
} from '@/lib/bcClient';

export const dynamic = 'force-dynamic';

function publicView(list: BcSubtenantConfig[]) {
  return list.map((s) => ({
    id: s.id,
    label: s.label,
    tenantId: s.tenantId,
    clientId: s.clientId,
    environment: s.environment,
    hasSecret: Boolean(s.clientSecret && s.clientSecret.trim().length > 0),
  }));
}

async function testSubtenantConnection(sub: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  environment: string;
}): Promise<{ companiesCount: number; sampleCompanies: string[] }> {
  const token = await getAccessToken(sub.tenantId, sub.clientId, sub.clientSecret);
  const env = (sub.environment || 'Production').trim();
  const root = `https://api.businesscentral.dynamics.com/v2.0/${sub.tenantId.trim()}/${env}`;
  const res = await fetch(`${root}/api/v2.0/companies`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`No se pudieron leer empresas de BC (${res.status}): ${(await res.text()).slice(0, 220)}`);
  }
  const data = await res.json();
  const list: any[] = data.value || [];
  return {
    companiesCount: list.length,
    sampleCompanies: list.slice(0, 6).map((c) => c.displayName || c.name),
  };
}

export async function GET() {
  try {
    const scope = await resolveActiveScope();
    if (scope.isAdminPanel) {
      return NextResponse.json({ ok: true, subtenants: [], isAdminPanel: true });
    }
    const list = await getSubtenantsForScope(scope);
    return NextResponse.json(
      {
        ok: true,
        subtenants: publicView(list),
        clientName: scope.activeClientName || null,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Error leyendo subtenants' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const scope = await resolveActiveScope();
    if (scope.isAdminPanel) {
      return NextResponse.json(
        { ok: false, error: 'Selecciona primero una empresa cliente en «Vista de Instancia BC» para configurar subtenants.' },
        { status: 400 }
      );
    }

    const body = await req.json();
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `sub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const label = String(body.label || '').trim();
    const tenantId = String(body.tenantId || '').trim();
    const clientId = String(body.clientId || '').trim();
    const environment = String(body.environment || 'Production').trim();
    const rawSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
    const testConnection = body.testConnection !== false;
    const testOnly = Boolean(body.testOnly);

    const existingList = await getSubtenantsForScope(scope);
    const existing = existingList.find((s) => s.id === id);

    // Si el subtenant comparte el mismo Tenant ID y Client ID que la conexión principal y el campo
    // Client Secret se deja vacío, reutilizamos automáticamente el Client Secret principal guardado.
    let inheritedPrimarySecret = '';
    if (!rawSecret && !existing?.clientSecret) {
      try {
        const primary = await getEffectiveBcConfig();
        if (
          primary?.clientSecret &&
          primary.tenantId.trim().toLowerCase() === tenantId.toLowerCase() &&
          primary.clientId.trim().toLowerCase() === clientId.toLowerCase()
        ) {
          inheritedPrimarySecret = primary.clientSecret.trim();
        }
      } catch {}
    }

    const finalSecret = rawSecret || existing?.clientSecret || inheritedPrimarySecret || '';

    if (!label) {
      return NextResponse.json({ ok: false, error: 'Indica un nombre identificador para el subtenant (ej. «Subtenant 2»).' }, { status: 400 });
    }
    if (!tenantId || !clientId || !finalSecret) {
      return NextResponse.json(
        { ok: false, error: 'Debes indicar Tenant ID, Client ID y Client Secret para el subtenant.' },
        { status: 400 }
      );
    }

    let testResult: { companiesCount: number; sampleCompanies: string[] } | null = null;
    if (testConnection || testOnly) {
      try {
        testResult = await testSubtenantConnection({
          tenantId,
          clientId,
          clientSecret: finalSecret,
          environment,
        });
      } catch (e: any) {
        return NextResponse.json(
          { ok: false, error: e?.message || 'Error conectando con el subtenant en Business Central.' },
          { status: 400 }
        );
      }
    }

    if (testOnly) {
      return NextResponse.json({
        ok: true,
        tested: true,
        companiesCount: testResult?.companiesCount ?? 0,
        sampleCompanies: testResult?.sampleCompanies ?? [],
      });
    }

    const record: BcSubtenantConfig = {
      id,
      label,
      tenantId,
      clientId,
      clientSecret: finalSecret,
      environment,
    };

    const nextList = existing
      ? existingList.map((s) => (s.id === id ? record : s))
      : [...existingList, record];

    const saveRes = await saveSubtenantsForScope(nextList, scope);

    return NextResponse.json({
      ok: true,
      subtenants: publicView(nextList),
      savedId: id,
      sharedSaved: saveRes.shared,
      companiesCount: testResult?.companiesCount,
      sampleCompanies: testResult?.sampleCompanies,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Error guardando subtenant' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const scope = await resolveActiveScope();
    if (scope.isAdminPanel) {
      return NextResponse.json({ ok: false, error: 'Selecciona primero una instancia cliente.' }, { status: 400 });
    }
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id')?.trim();
    if (!id) {
      return NextResponse.json({ ok: false, error: 'Falta el parámetro id del subtenant.' }, { status: 400 });
    }

    const existingList = await getSubtenantsForScope(scope);
    const nextList = existingList.filter((s) => s.id !== id);
    await saveSubtenantsForScope(nextList, scope);

    return NextResponse.json({ ok: true, subtenants: publicView(nextList) });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Error eliminando subtenant' }, { status: 500 });
  }
}
