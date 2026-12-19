import { NextRequest, NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';
import { resolveActiveScope, getPortalScopeId } from '@/lib/bcClient';
import { STRATEGOS_LOGO, isStrategosPortal } from '@/lib/strategosLogo';

export const dynamic = 'force-dynamic';

export type ThemeMode = 'day' | 'night' | 'bam';
export type LogoSize = 'md' | 'lg' | 'xl';

export interface BrandingSettings {
  logoDataUrl: string | null;
  logoInvertDark: boolean;
  logoSize: LogoSize;
  topBarColor: string;
  themeMode: ThemeMode;
  /** Strategos: ya se puso el logo de BC una vez; si luego lo cambian en Setup, se respeta. */
  bcLogoApplied?: boolean;
}

const DEFAULT_BRANDING: BrandingSettings = {
  logoDataUrl: null,
  logoInvertDark: false,
  logoSize: 'lg',
  topBarColor: '#4f46e5',
  themeMode: 'day',
};

const VALID_HEX = /^#[0-9a-fA-F]{6}$/;
const VALID_DATA_URL = /^data:image\/(png|jpeg|jpg|webp|svg\+xml)(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/=\s]+$/;
const MAX_LOGO_CHARS = 900_000;

function readLocalBranding(): BrandingSettings | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path');
    const fp = path.join(process.cwd(), 'src', 'config', 'brandingConfig.json');
    if (fs.existsSync(fp)) {
      return JSON.parse(fs.readFileSync(fp, 'utf-8'));
    }
  } catch {}
  return null;
}

function saveLocalBranding(b: BrandingSettings) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path');
    const dir = path.join(process.cwd(), 'src', 'config');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'brandingConfig.json'), JSON.stringify(b, null, 2), 'utf-8');
  } catch {}
}

function sanitize(raw: unknown): BrandingSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const mode = obj.themeMode === 'night' || obj.themeMode === 'bam' || obj.themeMode === 'day' ? obj.themeMode : DEFAULT_BRANDING.themeMode;
  const color =
    typeof obj.topBarColor === 'string' && VALID_HEX.test(obj.topBarColor.trim())
      ? obj.topBarColor.trim().toLowerCase()
      : DEFAULT_BRANDING.topBarColor;
  const logo =
    typeof obj.logoDataUrl === 'string' && obj.logoDataUrl.length <= MAX_LOGO_CHARS && VALID_DATA_URL.test(obj.logoDataUrl)
      ? obj.logoDataUrl
      : null;
  const logoInvertDark = Boolean(obj.logoInvertDark);
  const logoSize: LogoSize = obj.logoSize === 'md' || obj.logoSize === 'xl' || obj.logoSize === 'lg' ? obj.logoSize : DEFAULT_BRANDING.logoSize;
  return {
    logoDataUrl: logo,
    logoInvertDark,
    logoSize,
    topBarColor: color,
    themeMode: mode,
    ...(obj.bcLogoApplied === true ? { bcLogoApplied: true } : {}),
  };
}

export async function GET() {
  try {
    // Misma resolución que los IDs de conexión de BC: todos los usuarios de una empresa/cliente comparten el mismo logo y apariencia
    const scope = await resolveActiveScope();
    const portalId = !scope.activeClientId ? await getPortalScopeId() : null;
    let stored: BrandingSettings | null = null;

    if (scope.activeClientId) {
      stored =
        (await readSetting<BrandingSettings | null>(`branding:client:${scope.activeClientId}`, null)) ||
        // Compatibilidad con la clave anterior basada en cookie
        (await readSetting<BrandingSettings | null>(`branding:${scope.activeClientId}`, null));
    } else if (portalId) {
      stored = await readSetting<BrandingSettings | null>(`branding:portal:${portalId}`, null);
    }

    if (!stored && scope.tenantId) {
      stored = await readSetting<BrandingSettings | null>(`branding:tenant:${scope.tenantId}`, null);
    }

    if (!stored) {
      stored = (await readSetting<BrandingSettings | null>('branding:global', null)) || readLocalBranding();
    }

    // Strategos: cambia una sola vez el logo guardado (se veía difuminado) por el de Información de empresa de BC.
    if (portalId && stored?.logoDataUrl && !stored.bcLogoApplied && isStrategosPortal(portalId)) {
      stored = { ...stored, logoDataUrl: STRATEGOS_LOGO, logoInvertDark: true, bcLogoApplied: true };
      await writeSetting(`branding:portal:${portalId}`, sanitize(stored));
    }

    const branding = sanitize(stored);
    return NextResponse.json(
      {
        ok: true,
        hasStored: Boolean(stored),
        branding,
        scopeKey: scope.scopeKey,
        clientName: scope.activeClientName || null,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: any) {
    return NextResponse.json({ ok: true, hasStored: false, branding: DEFAULT_BRANDING, warning: err?.message });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (typeof body?.logoDataUrl === 'string' && body.logoDataUrl.length > MAX_LOGO_CHARS) {
      return NextResponse.json({ ok: false, error: 'El logotipo es demasiado grande (máximo ~320 KB).' }, { status: 400 });
    }
    if (typeof body?.logoDataUrl === 'string' && body.logoDataUrl.length > 0 && !VALID_DATA_URL.test(body.logoDataUrl)) {
      return NextResponse.json({ ok: false, error: 'Formato de imagen no admitido. Usa PNG, SVG, JPG o WebP.' }, { status: 400 });
    }

    const scope = await resolveActiveScope();
    const portalId = !scope.activeClientId ? await getPortalScopeId() : null;
    // En despliegues single-tenant con Neon compartido (MEMORIA_DATABASE_URL), aislar por portalId para que cada portal tenga su propio logo y tema compartido por todos sus usuarios
    const primaryKey = scope.activeClientId
      ? `branding:client:${scope.activeClientId}`
      : `branding:portal:${portalId}`;
    const current =
      (await readSetting<BrandingSettings | null>(primaryKey, null)) ||
      (scope.tenantId ? await readSetting<BrandingSettings | null>(`branding:tenant:${scope.tenantId}`, null) : null) ||
      (await readSetting<BrandingSettings | null>('branding:global', null));

    const merged = sanitize({
      ...(current || DEFAULT_BRANDING),
      ...body,
    });

    // Guardar en la configuración de la empresa/portal para que TODOS sus usuarios lo reciban automáticamente
    await writeSetting(primaryKey, merged);
    if (scope.tenantId) {
      await writeSetting(`branding:tenant:${scope.tenantId}`, merged);
    }
    if (!scope.activeClientId) {
      saveLocalBranding(merged);
    }

    return NextResponse.json({
      ok: true,
      hasStored: true,
      branding: merged,
      scopeKey: scope.scopeKey,
      clientName: scope.activeClientName || null,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Error guardando la apariencia' }, { status: 500 });
  }
}
