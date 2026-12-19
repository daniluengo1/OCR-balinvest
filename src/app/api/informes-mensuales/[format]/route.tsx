import { renderToBuffer } from "@react-pdf/renderer";
import { carregarInforme } from "@/app/informes-mensuales/load";
import { informeXlsx } from "@/lib/informes/excel";
import { calcula, llegirOpcions, nomFitxer } from "@/lib/informes/informe";
import { InformePdf } from "@/lib/informes/pdf";
import { getLang } from "@/lib/lang-server";

export const maxDuration = 60;

const TIPUS = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** GET /api/informes-mensuales/pdf|xlsx?any=2026&mes=9&vista=mensual|trimestral&bal=mes|any&data=AAAA-MM-DD → informe mensual. */
export async function GET(req: Request, { params }: { params: Promise<{ format: string }> }) {
  const { format } = await params;
  if (format !== "pdf" && format !== "xlsx") return new Response("Format no vàlid", { status: 404 });
  const q = new URL(req.url).searchParams;
  try {
    const r = await carregarInforme(llegirOpcions((k) => q.get(k)), await getLang());
    if ("motiu" in r) return new Response("No hi ha cap empresa de Business Central seleccionada", { status: 400 });
    const inf = calcula(r.base, r.canvis);
    const buf = format === "pdf" ? await renderToBuffer(<InformePdf inf={inf} />) : informeXlsx(inf);
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": TIPUS[format],
        "Content-Disposition": `attachment; filename="${nomFitxer(inf, format)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[informes-mensuales]", err);
    return new Response(err instanceof Error ? err.message : String(err), { status: 400 });
  }
}
