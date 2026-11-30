import { buildXmlEstat } from "@/lib/memoria/xml-estats";
import { buildXml85b3 } from "@/lib/memoria/xml85b3";
import { markActive } from "@/app/_informe/seguiment";
import { fileName, loadReport } from "../load";

export const maxDuration = 60;

/**
 * GET /api/export/xml?any=2025&part=b1|b2|b3 → XML de presentación en e-tràmits (siempre en catalán):
 * b1 = PiG (85B1), b2 = Balanç (85B2), b3 = Memòria (85B3, por defecto).
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const year = Number(params.get("any"));
  const part =
    params.get("part") === "b1"
      ? "b1"
      : params.get("part") === "b2"
        ? "b2"
        : "b3";
  try {
    const { doc, saved } = await loadReport(year, "ca");
    const xml =
      part === "b3"
        ? buildXml85b3(doc, saved).xml
        : buildXmlEstat(part, doc, saved);
    const prefix = { b1: "805B1", b2: "805B2", b3: "805B3" }[part];
    await markActive(year, "generada");
    return new Response(xml, {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName(prefix, year, doc.company, "xml")}"`,
      },
    });
  } catch (err) {
    return new Response(err instanceof Error ? err.message : String(err), {
      status: 400,
    });
  }
}
