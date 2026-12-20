import { generaFitxers } from "@/app/informes-mensuales/fitxers";
import { llegirOpcions } from "@/lib/informes/informe";
import { getLang } from "@/lib/lang-server";

export const maxDuration = 60;

/** GET /api/informes-mensuales/pdf|xlsx?any=2026&mes=9&vista=mensual|trimestral&bal=mes|any&data=AAAA-MM-DD&tipus=senzill|complet → informe mensual. */
export async function GET(req: Request, { params }: { params: Promise<{ format: string }> }) {
  const { format } = await params;
  if (format !== "pdf" && format !== "xlsx") return new Response("Format no vàlid", { status: 404 });
  const q = new URL(req.url).searchParams;
  try {
    const [f] = await generaFitxers(llegirOpcions((k) => q.get(k)), await getLang(), [format], q.get("tipus") !== "senzill");
    return new Response(new Uint8Array(f.buf), {
      headers: { "Content-Type": f.tipus, "Content-Disposition": `attachment; filename="${f.nom}"`, "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[informes-mensuales]", err);
    return new Response(err instanceof Error ? err.message : String(err), { status: 400 });
  }
}
