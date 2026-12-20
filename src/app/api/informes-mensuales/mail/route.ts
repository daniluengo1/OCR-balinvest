import { generaFitxers, type Format } from "@/app/informes-mensuales/fitxers";
import { llegirOpcions } from "@/lib/informes/informe";
import { getLang } from "@/lib/lang-server";
import { getMailSettings, parseAddresses, sendMail } from "@/lib/mail";

export const maxDuration = 60;

const ADJUNTS = new Map<unknown, Format[]>([
  ["pdf", ["pdf"]],
  ["xlsx", ["xlsx"]],
  ["tots", ["pdf", "xlsx"]],
]);

/**
 * POST → envía el informe mensual por correo, con la configuración de correo de Comptes Anuals
 * (GET /api/export/mail dice si está configurada). op: opciones del informe; adjunt: pdf, xlsx o tots (los dos); tipus: senzill o complet.
 */
export async function POST(req: Request) {
  const error = (text: string) => Response.json({ ok: false, error: text }, { status: 400 });
  const mail = (await getMailSettings())?.settings;
  if (!mail) return error("L'enviament de correu no està configurat");
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const formats = ADJUNTS.get(b?.adjunt);
  if (!b || !formats || typeof b.op !== "object" || !b.op || typeof b.sid !== "string") return error("Petició no vàlida");
  const to = typeof b.to === "string" ? parseAddresses(b.to, 10) : null;
  const cc = typeof b.cc === "string" ? parseAddresses(b.cc, 10) : null;
  const subject = typeof b.subject === "string" ? b.subject.replace(/[\r\n]+/g, " ").trim() : "";
  const text = typeof b.body === "string" ? b.body : "";
  if (!to?.length) return error("Adreça de destinació no vàlida");
  if (!cc) return error("Adreça en còpia no vàlida");
  if (!subject || subject.length > 200 || text.length > 10000) return error("Assumpte o missatge no vàlids");
  try {
    const op = b.op as Record<string, unknown>;
    const fitxers = await generaFitxers(llegirOpcions((k) => (op[k] === undefined ? null : String(op[k]))), await getLang(), formats, b.tipus !== "senzill", b.sid);
    await sendMail({ to, cc, subject, text, attachments: fitxers.map((f) => ({ filename: f.nom, content: f.buf, contentType: f.tipus })) }, mail);
    return Response.json({ ok: true, to, files: fitxers.map((f) => f.nom) });
  } catch (err) {
    console.error("[informes-mensuales/mail]", err);
    return error(err instanceof Error ? err.message : String(err));
  }
}
