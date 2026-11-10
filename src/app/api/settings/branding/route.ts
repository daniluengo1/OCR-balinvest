import { NextRequest, NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';

export const dynamic = 'force-dynamic';

export type ThemeMode = 'day' | 'night' | 'bam';

export interface BrandingSettings {
  logoDataUrl: string | null;
  logoInvertDark: boolean;
  topBarColor: string;
  themeMode: ThemeMode;
}

export const DEFAULT_BRANDING: BrandingSettings = {
  logoDataUrl: null,
  logoInvertDark: false,
  topBarColor: '#4f46e5',
  themeMode: 'day',
};

const VALID_HEX = /^#[0-9a-fA-F]{6}$/;
const VALID_DATA_URL = /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const MAX_LOGO_CHARS = 450_000;

function scopeKey(req: NextRequest): string {
  const adminClient = req.cookies.get('admin_active_client_id')?.value?.trim();
  const userClient = req.cookies.get('user_active_client_id')?.value?.trim();
  const id = (adminClient && adminClient !== 'GLOBAL' ? adminClient : null) || userClient || null;
  return id ? `branding:${id}` : 'branding:global';
}

function sanitize(raw: unknown): BrandingSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const mode = obj.themeMode === 'night' || obj.themeMode === 'bam' || obj.themeMode === 'day' ? obj.themeMode : DEFAULT_BRANDING.themeMode;
  const color = typeof obj.topBarColor === 'string' && VALID_HEX.test(obj.topBarColor.trim())
    ? obj.topBarColor.trim().toLowerCase()
    : DEFAULT_BRANDING.topBarColor;
  const logo =
    typeof obj.logoDataUrl === 'string' && obj.logoDataUrl.length <= MAX_LOGO_CHARS && VALID_DATA_URL.test(obj.logoDataUrl)
      ? obj.logoDataUrl
      : null;
  const logoInvertDark = Boolean(obj.logoInvertDark);
  return {
    logoDataUrl: logo,
    logoInvertDark,
    topBarColor: color,
    themeMode: mode,
  };
}

export async function GET(req: NextRequest) {
  try {
    const key = scopeKey(req);
    let stored = await readSetting<BrandingSettings | null>(key, null);
    if (!stored && key !== 'branding:global') {
      stored = await readSetting<BrandingSettings | null>('branding:global', null);
    }
    const branding = sanitize(stored);
    return NextResponse.json({ ok: true, branding }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err: any) {
    return NextResponse.json({ ok: true, branding: DEFAULT_BRANDING, warning: err?.message });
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
    const key = scopeKey(req);
    const current = await readSetting<BrandingSettings | null>(key, null);
    const merged = sanitize({
      ...(current || DEFAULT_BRANDING),
      ...body,
    });
    await writeSetting(key, merged);
    return NextResponse.json({ ok: true, branding: merged });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Error guardando la apariencia' }, { status: 500 });
  }
}
