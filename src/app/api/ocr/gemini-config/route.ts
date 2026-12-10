import { NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';
import { getSharedSettingPrefix } from '@/lib/bcClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const prefix = await getSharedSettingPrefix();
    const scopedKey = await readSetting<string>(`${prefix}ocr:gemini_api_key`, '');
    const legacyKey = scopedKey ? '' : await readSetting<string>('ocr:gemini_api_key', '');
    const key =
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      scopedKey ||
      legacyKey;

    const hasKey = Boolean(key && key.trim().length > 10);
    const keyMasked = hasKey
      ? `${key.slice(0, 6)}...${key.slice(-4)}`
      : '';

    return NextResponse.json({ hasKey, keyMasked, apiKey: key || '' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { apiKey, test } = await req.json();
    const cleanKey = String(apiKey || '').trim();

    if (test && cleanKey) {
      // Probar la clave consultando los modelos disponibles en Google AI Studio
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?key=${cleanKey}`;
      const testRes = await fetch(endpoint);
      if (!testRes.ok) {
        const errJson = await testRes.json().catch(() => ({}));
        const errMsg = errJson?.error?.message || `Error HTTP ${testRes.status}`;
        return NextResponse.json(
          { error: `Clave API de Gemini rechazada por Google (${testRes.status}): ${errMsg}` },
          { status: 400 }
        );
      }
      const data = await testRes.json();
      const hasContentModels = Array.isArray(data.models) && data.models.some((m: any) => m.supportedGenerationMethods?.includes('generateContent'));
      if (!hasContentModels) {
        return NextResponse.json(
          { error: 'La clave es válida, pero no tiene permisos para generar contenido en Google AI Studio.' },
          { status: 400 }
        );
      }
    }

    const prefix = await getSharedSettingPrefix();
    await writeSetting(`${prefix}ocr:gemini_api_key`, cleanKey);

    return NextResponse.json({
      ok: true,
      hasKey: Boolean(cleanKey.length > 10),
      keyMasked: cleanKey.length > 10 ? `${cleanKey.slice(0, 6)}...${cleanKey.slice(-4)}` : '',
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
