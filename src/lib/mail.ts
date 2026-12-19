import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { loadStoredMail } from "./mail-store";

/*
 * Envío de correo de los comptes anuals.
 *
 * La configuración se guarda desde la app (Configuració → Correu d'enviament) y, si no hay,
 * se toma de variables de entorno. Dos formas de enviar:
 *  - "m365": Microsoft 365 / Exchange Online con Microsoft Graph (registro de aplicación de
 *    Entra con el permiso de aplicación Mail.Send, idealmente limitado a ese buzón).
 *  - "smtp": cualquier servidor SMTP (Gmail con contraseña de aplicación, etc.).
 *
 * Variables de entorno (alternativa a la configuración en la app):
 *   MAIL_PROVIDER=m365|smtp, MAIL_FROM, MAIL_FROM_NAME, MAIL_REPLY_TO, MAIL_BCC,
 *   MAIL_TENANT_ID, MAIL_CLIENT_ID, MAIL_CLIENT_SECRET            (m365)
 *   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS                     (smtp)
 */

export type MailSettings = {
  provider: "m365" | "smtp";
  fromAddress: string;
  fromName?: string;
  replyTo?: string;
  bcc?: string;
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
};

/** Lo que se puede enseñar en pantalla: sin contraseñas ni secretos. */
export type MailSettingsView = Omit<MailSettings, "clientSecret" | "smtpPass"> & { secretSet: boolean };

export const SECRET_FIELDS = ["clientSecret", "smtpPass"] as const;

const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const isEmail = (s: string) => s.length <= 254 && EMAIL.test(s);

/* ----------------------------- cifrado en reposo ----------------------------- */

function key(): Buffer {
  // SESSION_SECRET si existe (recomendado); si no, una clave fija de la app.
  return createHash("sha256").update(process.env.SESSION_SECRET || process.env.MAIL_SETTINGS_KEY || "comptes-anuals:mail-settings").digest();
}
export function sealSettings(s: MailSettings): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(s), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64url");
}
export function openSettings(value: string | null | undefined): MailSettings | null {
  if (!value) return null;
  try {
    const raw = Buffer.from(value, "base64url");
    const d = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    const s = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8")) as MailSettings;
    return validateSettings(s) ? null : s;
  } catch {
    return null;
  }
}

/* -------------------------------- configuración -------------------------------- */

export function envMailSettings(): MailSettings | null {
  const e = process.env;
  const provider = e.MAIL_PROVIDER === "m365" || (!e.MAIL_PROVIDER && e.MAIL_TENANT_ID) ? "m365" : "smtp";
  const s: MailSettings = {
    provider,
    fromAddress: (e.MAIL_FROM || e.SMTP_USER || "").replace(/^.*<([^>]+)>.*$/, "$1").trim(),
    fromName: e.MAIL_FROM_NAME?.trim() || undefined,
    replyTo: e.MAIL_REPLY_TO?.trim() || undefined,
    bcc: e.MAIL_BCC?.trim() || undefined,
    tenantId: e.MAIL_TENANT_ID?.trim(),
    clientId: e.MAIL_CLIENT_ID?.trim(),
    clientSecret: e.MAIL_CLIENT_SECRET,
    smtpHost: e.SMTP_HOST?.trim(),
    smtpPort: Number(e.SMTP_PORT || 587),
    smtpUser: e.SMTP_USER?.trim(),
    smtpPass: e.SMTP_PASS,
  };
  return validateSettings(s) ? null : s;
}

/** Configuración efectiva: la guardada en la app y, si no hay, la de las variables de entorno. */
export async function getMailSettings(): Promise<{ settings: MailSettings; source: "app" | "env" } | null> {
  const stored = await loadStoredMail().catch(() => null);
  if (stored) return { settings: stored, source: "app" };
  const env = envMailSettings();
  return env ? { settings: env, source: "env" } : null;
}

/** Devuelve el error (en catalán) o null si la configuración es completa y válida. */
export function validateSettings(s: Partial<MailSettings> | null | undefined): string | null {
  if (!s || (s.provider !== "m365" && s.provider !== "smtp")) return "Tria el proveïdor de correu";
  if (!s.fromAddress || !isEmail(s.fromAddress)) return "L'adreça del remitent no és vàlida";
  if (s.replyTo && !isEmail(s.replyTo)) return "L'adreça de resposta no és vàlida";
  if (s.bcc && !isEmail(s.bcc)) return "L'adreça de còpia oculta no és vàlida";
  if (s.fromName && (s.fromName.length > 100 || /[\r\n<>"]/.test(s.fromName))) return "El nom del remitent no és vàlid";
  if (s.provider === "m365") {
    const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!s.tenantId || !(guid.test(s.tenantId) || /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.tenantId))) return "El Tenant ID no és vàlid";
    if (!s.clientId || !guid.test(s.clientId)) return "El Client ID no és vàlid";
    if (!s.clientSecret) return "Falta el secret de l'aplicació";
  } else {
    if (!s.smtpHost || !/^[a-z0-9.-]+$/i.test(s.smtpHost)) return "El servidor SMTP no és vàlid";
    if (!Number.isInteger(s.smtpPort) || s.smtpPort! < 1 || s.smtpPort! > 65535) return "El port SMTP no és vàlid";
  }
  return null;
}

export function viewOf(s: MailSettings): MailSettingsView {
  const { clientSecret, smtpPass, ...rest } = s;
  return { ...rest, secretSet: Boolean(s.provider === "m365" ? clientSecret : smtpPass) };
}

/* ------------------------------------ envío ------------------------------------ */

export type Attachment = { filename: string; content: Buffer; contentType?: string };
export type Message = { to: string[]; cc: string[]; subject: string; text: string; attachments: Attachment[] };

export async function sendMail(m: Message, s: MailSettings): Promise<void> {
  if (s.provider === "m365") return sendGraph(m, s);
  const transport = nodemailer.createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpPort === 465,
    auth: s.smtpUser ? { user: s.smtpUser, pass: s.smtpPass } : undefined,
    // Sin acceso a ficheros ni URLs desde el contenido del mensaje.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  await transport.sendMail({
    from: s.fromName ? { name: s.fromName, address: s.fromAddress } : s.fromAddress,
    replyTo: s.replyTo,
    to: m.to,
    cc: m.cc.length ? m.cc : undefined,
    bcc: s.bcc,
    subject: m.subject,
    text: m.text,
    attachments: m.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType || "application/pdf" })),
  });
}

/** Microsoft Graph: token de aplicación (client credentials) + users/{buzón}/sendMail. Queda en Elementos enviados. */
async function sendGraph(m: Message, s: MailSettings): Promise<void> {
  const tokenRes = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(s.tenantId!)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: s.clientId!, client_secret: s.clientSecret!, scope: "https://graph.microsoft.com/.default" }),
    cache: "no-store",
  });
  const tok = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!tok.access_token) throw new Error(`Microsoft 365 no ha acceptat les credencials: ${(tok.error_description ?? tokenRes.statusText).split(/\r?\n| Trace ID/)[0]}`);
  const addr = (address: string) => ({ emailAddress: { address } });
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(s.fromAddress)}/sendMail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tok.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        subject: m.subject,
        body: { contentType: "Text", content: m.text },
        from: { emailAddress: { address: s.fromAddress, name: s.fromName || undefined } },
        toRecipients: m.to.map(addr),
        ccRecipients: m.cc.map(addr),
        bccRecipients: s.bcc ? [addr(s.bcc)] : [],
        replyTo: s.replyTo ? [addr(s.replyTo)] : [],
        attachments: m.attachments.map((a) => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.filename, contentType: a.contentType || "application/pdf", contentBytes: a.content.toString("base64") })),
      },
      saveToSentItems: true,
    }),
    cache: "no-store",
  });
  if (res.status !== 202) {
    const err = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    const hint = res.status === 403 ? " (l'aplicació no té el permís Mail.Send sobre aquest buzó)" : res.status === 404 ? " (no es troba el buzó)" : "";
    throw new Error(`Microsoft 365 no ha enviat el correu (${res.status})${hint}: ${err.error?.message ?? res.statusText}`);
  }
}

/** Direcciones separadas por comas o punto y coma; devuelve null si alguna no es válida. */
export function parseAddresses(s: string, max: number): string[] | null {
  const list = s
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (list.length > max) return null;
  // Solo direcciones simples «nom@domini.tld» (sin nombres, comentarios ni grupos).
  return list.every(isEmail) ? list : null;
}
