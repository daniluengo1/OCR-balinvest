import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { getBcContext } from '@/lib/bcClient';
import { readSetting, writeSetting } from '@/lib/cache';
import { quien } from '@/lib/bank/quien';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Conciliación en curso: una por empresa y cuenta bancaria, compartida por todos los que usan la app.
// Los extractos se guardan una vez (troceados) y lo elegido en pantalla en cada cambio.
type Guardada = {
  rev: string;
  savedAt: string;
  by?: string;
  files: Array<{ name: string; type: string }>;
  trozos: number;
  filesRev: string;
  resumen: { desde: string; hasta: string; total: number; pendientes: number; tocados: number };
  estado: string; // JSON comprimido en base64
};
const TROZO = 900_000; // el almacén compartido admite 1,5 M de caracteres por valor, ya cifrado
const MAX_FICHEROS = 8_000_000;

const pack = (s: string) => gzipSync(s).toString('base64');
const unpack = (s: string) => gunzipSync(Buffer.from(s, 'base64')).toString('utf8');
const publica = (g: Guardada) => ({ rev: g.rev, savedAt: g.savedAt, by: g.by, files: g.files.map((f) => f.name), resumen: g.resumen });

async function clave(company: string | null, bankNo: string | null) {
  if (!bankNo) throw new Error('Falta la cuenta bancaria.');
  const ctx = await getBcContext(company || undefined);
  return `bank_wip:${ctx.tenantId}:${ctx.companyName}:${bankNo}`;
}
async function escribe(key: string, value: unknown) {
  const r = await writeSetting(key, value);
  // En Vercel el disco es temporal: sin almacén compartido se perdería. En local se comprueba leyéndolo
  const perdido = !r.shared && (process.env.VERCEL || JSON.stringify(await readSetting<unknown>(key, undefined)) !== JSON.stringify(value));
  if (!r.ok || perdido) throw new Error(`No se ha podido guardar la conciliación${r.error ? `: ${r.error}` : ''}.`);
}

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    const key = await clave(q.get('company'), q.get('bankNo'));
    const g = await readSetting<Guardada | null>(key, null);
    if (!g) return NextResponse.json({ wip: null });
    if (!q.get('full')) return NextResponse.json({ wip: publica(g) });
    if (q.get('full') === 'estado') return NextResponse.json({ wip: publica(g), estado: JSON.parse(unpack(g.estado)) });
    const partes = await Promise.all(Array.from({ length: g.trozos }, (_, i) => readSetting<{ rev: string; d: string } | null>(`${key}:f${i}`, null)));
    if (partes.some((p) => p?.rev !== g.filesRev)) throw new Error('El extracto guardado está incompleto: vuelve a importarlo. Lo que habías elegido se conservará.');
    const datos = JSON.parse(unpack(partes.map((p) => p!.d).join(''))) as string[];
    return NextResponse.json({ wip: publica(g), estado: JSON.parse(unpack(g.estado)), files: g.files.map((f, i) => ({ ...f, data: datos[i] })) });
  } catch (e: any) {
    console.error('[bank/wip]', e);
    return NextResponse.json({ error: e?.message || 'Error leyendo la conciliación guardada' }, { status: 500 });
  }
}

// FormData: company, bankNo, rev (la que se tiene; vacía si es nueva), forzar, estado (JSON), resumen (JSON) y, la primera vez, files
export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const key = await clave(form.get('company') as string, form.get('bankNo') as string);
    const previa = await readSetting<Guardada | null>(key, null);
    const rev = String(form.get('rev') || '');
    // Otra persona (u otra pestaña) ha guardado después: se pregunta antes de pisarlo
    if (previa && previa.rev !== rev && form.get('forzar') !== 'true') return NextResponse.json({ conflicto: publica(previa) }, { status: 409 });
    const estado = String(form.get('estado') || '');
    const resumen = JSON.parse(String(form.get('resumen') || 'null')) as Guardada['resumen'];
    JSON.parse(estado);
    const files = form.getAll('files').filter((f): f is File => f instanceof File);
    let { trozos, filesRev, files: meta } = previa || { trozos: 0, filesRev: '', files: [] };
    if (files.length) {
      const datos = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer()).toString('base64')));
      const z = pack(JSON.stringify(datos));
      if (z.length > MAX_FICHEROS) throw new Error('El extracto es demasiado grande para guardarlo.');
      filesRev = randomUUID();
      trozos = Math.ceil(z.length / TROZO);
      for (let i = 0; i < trozos; i++) await escribe(`${key}:f${i}`, { rev: filesRev, d: z.slice(i * TROZO, (i + 1) * TROZO) });
      meta = files.map((f) => ({ name: f.name, type: f.type }));
    } else if (!previa) return NextResponse.json({ faltanFicheros: true }, { status: 409 });
    const g: Guardada = { rev: randomUUID(), savedAt: new Date().toISOString(), by: await quien(), files: meta, trozos, filesRev, resumen, estado: pack(estado) };
    await escribe(key, g);
    return NextResponse.json({ wip: publica(g) });
  } catch (e: any) {
    console.error('[bank/wip]', e);
    return NextResponse.json({ error: e?.message || 'Error guardando la conciliación' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    const key = await clave(q.get('company'), q.get('bankNo'));
    const g = await readSetting<Guardada | null>(key, null);
    await escribe(key, null);
    for (let i = 0; i < (g?.trozos || 0); i++) await escribe(`${key}:f${i}`, null);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error('[bank/wip]', e);
    return NextResponse.json({ error: e?.message || 'Error borrando la conciliación guardada' }, { status: 500 });
  }
}
