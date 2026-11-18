import { NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const key =
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      (await readSetting<string>('ocr:gemini_api_key', ''));

    const hasKey = Boolean(key && key.trim().length > 10);
    const keyMasked = hasKey
      ? `${key.slice(0, 6)}...${key.slice(-4)}`
      : '';

    return NextResponse.json({ hasKey, keyMasked, apiKey: key || '' });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { apiKey, test } = await req.json();
    const cleanKey = String(apiKey || '').trim();

    if (test && cleanKey) {
      // Probar la clave realizando una consulta mínima
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${cleanKey}`;
      const testRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'ping' }] }],
        }),
      });
      if (!testRes.ok) {
        const errText = await testRes.text().catch(() => '');
        return NextResponse.json(
          { error: `Clave API de Gemini rechazada por Google (${testRes.status}): ${errText.slice(0, 150)}` },
          { status: 400 }
        );
      }
    }

    await writeSetting('ocr:gemini_api_key', cleanKey);

    return NextResponse.json({
      ok: true,
      hasKey: Boolean(cleanKey.length > 10),
      keyMasked: cleanKey.length > 10 ? `${cleanKey.slice(0, 6)}...${cleanKey.slice(-4)}` : '',
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
