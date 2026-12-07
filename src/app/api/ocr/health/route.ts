import { NextResponse } from 'next/server';
import { ocrSelfTest } from '@/lib/ocr';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Comprueba que el OCR de PDF escaneados funciona en el servidor (canvas + Tesseract). No lee ni devuelve datos.
export async function GET() {
  return NextResponse.json(await ocrSelfTest());
}
