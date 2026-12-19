import { listInformesSeg, setEnviat, setTipus } from "@/app/informes-mensuales/seguiment/dades";
import { isEnviament } from "@/lib/informes/seguiment";

export const maxDuration = 60;

const validYear = (y: number) => Number.isInteger(y) && y >= 2000 && y <= 2100;
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** GET ?any=2026[&refresh=1] → envío de los informes mensuales de todas las empresas. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const year = Number(params.get("any"));
  if (!validYear(year)) return Response.json({ error: "Exercici no vàlid" }, { status: 400 });
  try {
    return Response.json(await listInformesSeg(year, params.get("refresh") === "1"));
  } catch (e) {
    return Response.json({ error: text(e) }, { status: 500 });
  }
}

/** POST { key, any, mes, on } marca o desmarca un mes; { key, tipus } cambia el tipo de envío de la empresa. */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { key?: unknown; any?: unknown; mes?: unknown; on?: unknown; tipus?: unknown } | null;
  if (!b || typeof b.key !== "string") return Response.json({ error: "Petició no vàlida" }, { status: 400 });
  try {
    if (isEnviament(b.tipus)) {
      await setTipus(b.key, b.tipus);
      return Response.json({ tipus: b.tipus });
    }
    const [year, mes] = [Number(b.any), Number(b.mes)];
    if (!validYear(year) || !Number.isInteger(mes) || mes < 1 || mes > 12 || typeof b.on !== "boolean") return Response.json({ error: "Petició no vàlida" }, { status: 400 });
    return Response.json({ data: await setEnviat(year, b.key, mes, b.on) });
  } catch (e) {
    return Response.json({ error: text(e) }, { status: 400 });
  }
}
