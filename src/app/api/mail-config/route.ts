import { getMailSettings, SECRET_FIELDS, sendMail, validateSettings, viewOf, type MailSettings } from "@/lib/mail";
import { canManageMail, saveStoredMail } from "@/lib/mail-store";

export const maxDuration = 30;

const deny = () => Response.json({ ok: false, error: "Només un administrador pot configurar el correu" }, { status: 403 });

/** GET /api/mail-config → configuración actual del correo de envío (sin secretos). */
export async function GET() {
  if (!(await canManageMail())) return deny();
  const cur = await getMailSettings();
  return Response.json({ ok: true, source: cur?.source ?? null, settings: cur ? viewOf(cur.settings) : null });
}

const str = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Configuración recibida del formulario; los secretos vacíos conservan los guardados. */
function fromBody(b: Record<string, unknown>, prev: MailSettings | null): MailSettings {
  const provider = b.provider === "m365" ? "m365" : "smtp";
  const s: MailSettings = {
    provider,
    fromAddress: str(b.fromAddress, 254),
    fromName: str(b.fromName, 100) || undefined,
    replyTo: str(b.replyTo, 254) || undefined,
    bcc: str(b.bcc, 254) || undefined,
    tenantId: provider === "m365" ? str(b.tenantId, 100) : undefined,
    clientId: provider === "m365" ? str(b.clientId, 100) : undefined,
    clientSecret: provider === "m365" ? str(b.clientSecret, 500) : undefined,
    smtpHost: provider === "smtp" ? str(b.smtpHost, 253) : undefined,
    smtpPort: provider === "smtp" ? Number(b.smtpPort) || 587 : undefined,
    smtpUser: provider === "smtp" ? str(b.smtpUser, 254) || undefined : undefined,
    smtpPass: provider === "smtp" ? (typeof b.smtpPass === "string" ? b.smtpPass.slice(0, 500) : "") : undefined,
  };
  for (const f of SECRET_FIELDS) if (!s[f] && prev?.provider === s.provider) s[f] = prev[f];
  return s;
}

/**
 * POST /api/mail-config
 *   { action: "save", settings }            → guarda (cifrado)
 *   { action: "test", settings, to }        → envía un correo de prueba sin guardar
 *   { action: "delete" }                    → borra la configuración guardada
 */
export async function POST(req: Request) {
  if (!(await canManageMail())) return deny();
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: "Petició no vàlida" }, { status: 400 });
  }
  try {
    if (body.action === "delete") {
      await saveStoredMail(null);
      const cur = await getMailSettings();
      return Response.json({ ok: true, source: cur?.source ?? null, settings: cur ? viewOf(cur.settings) : null });
    }
    const prev = (await getMailSettings())?.settings ?? null;
    const s = fromBody((body.settings ?? {}) as Record<string, unknown>, prev);
    const invalid = validateSettings(s);
    if (invalid) return Response.json({ ok: false, error: invalid }, { status: 400 });

    if (body.action === "test") {
      const to = str(body.to, 254);
      if (!validateSettings({ ...s, fromAddress: to })) {
        await sendMail(
          {
            to: [to],
            cc: [],
            subject: "Prova de correu · Comptes anuals",
            text: `Aquest és un correu de prova enviat des de la configuració dels comptes anuals.\n\nSi l'has rebut, l'enviament des de ${s.fromAddress} funciona correctament.`,
            attachments: [],
          },
          s,
        );
        return Response.json({ ok: true });
      }
      return Response.json({ ok: false, error: "L'adreça de prova no és vàlida" }, { status: 400 });
    }

    if (body.action === "save") {
      await saveStoredMail(s);
      return Response.json({ ok: true, source: "app", settings: viewOf(s) });
    }
    return Response.json({ ok: false, error: "Acció no vàlida" }, { status: 400 });
  } catch (err) {
    console.error("[mail-config]", err);
    return Response.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
