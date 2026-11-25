import nodemailer from "nodemailer";

/*
 * Envío de correo por SMTP (Microsoft 365, Gmail o cualquier servidor SMTP).
 * Se configura con variables de entorno; si faltan, la app no ofrece el envío.
 *   SMTP_HOST      p. ej. smtp.office365.com
 *   SMTP_PORT      587 (STARTTLS, por defecto) o 465 (TLS)
 *   SMTP_USER      usuario del buzón
 *   SMTP_PASS      contraseña (o contraseña de aplicación)
 *   MAIL_FROM      remitente, p. ej. "Comptes anuals <comptes@empresa.ad>" (por defecto, SMTP_USER)
 *   MAIL_REPLY_TO  opcional: dirección de respuesta
 *   MAIL_BCC       opcional: copia oculta de cada envío (p. ej. el propio buzón, para tener constancia)
 */

export type MailConfig = { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string; replyTo?: string; bcc?: string };

export function mailConfig(): MailConfig | null {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim() || undefined;
  const from = process.env.MAIL_FROM?.trim() || user;
  if (!host || !from) return null;
  const port = Number(process.env.SMTP_PORT || 587);
  return {
    host,
    port,
    secure: process.env.SMTP_SECURE === "true" || port === 465,
    user,
    pass: process.env.SMTP_PASS,
    from,
    replyTo: process.env.MAIL_REPLY_TO?.trim() || undefined,
    bcc: process.env.MAIL_BCC?.trim() || undefined,
  };
}

export type Attachment = { filename: string; content: Buffer };

export async function sendMail(m: { to: string[]; cc: string[]; subject: string; text: string; attachments: Attachment[] }): Promise<void> {
  const c = mailConfig();
  if (!c) throw new Error("L'enviament de correu no està configurat (variables SMTP)");
  const transport = nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure,
    auth: c.user ? { user: c.user, pass: c.pass } : undefined,
    // Sin acceso a ficheros ni URLs desde el contenido del mensaje.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  await transport.sendMail({
    from: c.from,
    replyTo: c.replyTo,
    to: m.to,
    cc: m.cc.length ? m.cc : undefined,
    bcc: c.bcc,
    subject: m.subject,
    text: m.text,
    attachments: m.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: "application/pdf" })),
  });
}

/** Direcciones separadas por comas o punto y coma; devuelve null si alguna no es válida. */
export function parseAddresses(s: string, max: number): string[] | null {
  const list = s
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (list.length > max) return null;
  // Solo direcciones simples «nom@domini.tld» (sin nombres, comentarios ni grupos).
  return list.every((x) => /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(x) && x.length <= 254) ? list : null;
}
