import { renderToBuffer } from "@react-pdf/renderer";
import { getLang } from "@/lib/lang-server";
import { MemoriaPdf, type PdfPart } from "@/lib/memoria/pdf";
import { markActive } from "@/app/_informe/seguiment";
import { fileName, loadReport } from "../load";

export const maxDuration = 60;

/** GET /api/export/pdf?any=2025&part=all|b1|b2|b3 → PDF de los comptes anuals. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const year = Number(url.searchParams.get("any"));
  const part = url.searchParams.get("part") ?? "all";
  const parts: PdfPart[] =
    part === "b1" || part === "b2" || part === "b3" ? [part] : ["b1", "b2", "b3"];
  try {
    const { doc, saved } = await loadReport(year, await getLang());
    const notes = (url.searchParams.get("notes") ?? "")
      .split(",")
      .map(Number)
      .filter((n) => n > 0);
    const buf = await renderToBuffer(
      <MemoriaPdf doc={doc} saved={saved} parts={parts} notes={notes} />,
    );
    const prefix = parts.length === 3 ? "CCAA" : `805${parts[0].toUpperCase()}`;
    await markActive(year, "validada");
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${fileName(prefix, year, doc.company, "pdf")}"`,
      },
    });
  } catch (err) {
    console.error("[export/pdf]", err);
    return new Response(err instanceof Error ? err.message : String(err), {
      status: 400,
    });
  }
}
