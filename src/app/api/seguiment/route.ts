import { listSeguiment, setSeguiment } from "@/app/_informe/seguiment";
import { isSegStatus } from "@/lib/memoria/seguiment";

export const maxDuration = 60;

const validYear = (y: number) => Number.isInteger(y) && y >= 2000 && y <= 2100;

/** GET /api/seguiment?any=2025[&refresh=1] → estado de los comptes anuals de todas las empresas. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const year = Number(params.get("any"));
  if (!validYear(year)) return Response.json({ error: "Exercici no vàlid" }, { status: 400 });
  try {
    return Response.json(await listSeguiment(year, params.get("refresh") === "1"));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

/** POST { any, key, status, on } → marca o desmarca un estado. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { any?: number; key?: string; status?: string; on?: boolean } | null;
  const year = Number(body?.any);
  if (!body || !validYear(year) || typeof body.key !== "string" || !isSegStatus(body.status) || typeof body.on !== "boolean") {
    return Response.json({ error: "Petició no vàlida" }, { status: 400 });
  }
  try {
    return Response.json({ row: await setSeguiment(year, body.key, body.status, body.on) });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
