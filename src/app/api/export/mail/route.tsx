import { renderToBuffer } from "@react-pdf/renderer";
import { getLang } from "@/lib/lang-server";
import { getMailSettings, parseAddresses, sendMail, type Attachment } from "@/lib/mail";
import { MemoriaPdf, type PdfPart } from "@/lib/memoria/pdf";
import { markActive } from "@/app/_informe/seguiment";
import { fileName, loadReport } from "../load";

export const maxDuration = 60;

/** GET /api/export/mail → ¿está configurado el envío? (y desde qué dirección se envía). */
export async function GET() {
  const c = (await getMailSettings())?.settings;
  return Response.json({ configured: Boolean(c), from: c ? (c.fromName ? `${c.fromName} <${c.fromAddress}>` : c.fromAddress) : "" });
}

type Body = { any?: unknown; view?: unknown; attach?: unknown; to?: unknown; cc?: unknown; subject?: unknown; body?: unknown };

/**
 * POST /api/export/mail → envía los comptes anuals en PDF por correo.
 * attach: "this" = el informe que se está viendo (view), "all" = B1+B2+B3 en un PDF, "sep" = tres PDF.
 */
export async function POST(req: Request) {
  const mail = (await getMailSettings())?.settings;
  if (!mail) return Response.json({ ok: false, error: "L'enviament de correu no està configurat" }, { status: 400 });
  let b: Body;
  try {
    b = (await req.json()) as Body;
  } catch {
    return Response.json({ ok: false, error: "Petició no vàlida" }, { status: 400 });
  }
  const year = Number(b.any);
  const view = b.view === "b1" || b.view === "b2" || b.view === "b3" ? b.view : null;
  const attach = b.attach === "this" || b.attach === "all" || b.attach === "sep" ? b.attach : null;
  const to = typeof b.to === "string" ? parseAddresses(b.to, 10) : null;
  const cc = typeof b.cc === "string" ? parseAddresses(b.cc, 10) : null;
  const subject = typeof b.subject === "string" ? b.subject.replace(/[\r\n]+/g, " ").trim() : "";
  const text = typeof b.body === "string" ? b.body : "";
  if (!view || !attach) return Response.json({ ok: false, error: "Petició no vàlida" }, { status: 400 });
  if (!to?.length) return Response.json({ ok: false, error: "Adreça de destinació no vàlida" }, { status: 400 });
  if (!cc) return Response.json({ ok: false, error: "Adreça en còpia no vàlida" }, { status: 400 });
  if (!subject || subject.length > 200 || text.length > 10000) return Response.json({ ok: false, error: "Assumpte o missatge no vàlids" }, { status: 400 });

  try {
    const { doc, saved } = await loadReport(year, await getLang());
    const groups: PdfPart[][] = attach === "this" ? [[view]] : attach === "all" ? [["b1", "b2", "b3"]] : [["b1"], ["b2"], ["b3"]];
    const attachments: Attachment[] = [];
    for (const parts of groups) {
      const content = await renderToBuffer(<MemoriaPdf doc={doc} saved={saved} parts={parts} />);
      const prefix = parts.length === 3 ? "CCAA" : `805${parts[0].toUpperCase()}`;
      attachments.push({ filename: fileName(prefix, year, doc.company, "pdf"), content });
    }
    await sendMail({ to, cc, subject, text, attachments }, mail);
    // Enviada por correo: generada, validada y enviada
    await markActive(year, "enviada");
    return Response.json({ ok: true, to, files: attachments.map((a) => a.filename) });
  } catch (err) {
    console.error("[export/mail]", err);
    return Response.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
