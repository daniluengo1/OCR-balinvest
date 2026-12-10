import { cookies } from "next/headers";
import prisma from "@/lib/prisma";
import { readSetting, writeSetting } from "@/lib/cache";
import { getSharedSettingPrefix } from "@/lib/bcClient";
import { openSettings, sealSettings, type MailSettings } from "./mail";

/*
 * Dónde se guarda la configuración del correo de envío en esta app (cifrada):
 *  - en el almacén compartido del portal (Neon/Postgres/almacén remoto vía cache.ts),
 *  - en la tabla ApiConfig y cookie duradera como respaldo local.
 */

const KEY = "mail_settings";
const COOKIE = "mail_settings";
const MAX_AGE = 60 * 60 * 24 * 365 * 10;

async function sharedKey(): Promise<string> {
  const prefix = await getSharedSettingPrefix();
  return `${prefix}${KEY}`;
}

export async function loadStoredMail(): Promise<MailSettings | null> {
  try {
    const sk = await sharedKey();
    const sharedSealed = await readSetting<string | null>(sk, null);
    const sShared = openSettings(sharedSealed);
    if (sShared) return sShared;
  } catch (err) {
    console.warn("[mail-store] load shared:", (err as Error).message);
  }
  try {
    const row = await prisma.apiConfig.findUnique({ where: { key: KEY } });
    const s = openSettings(row?.config);
    if (s) return s;
  } catch (err) {
    console.warn("[mail-store] load:", (err as Error).message);
  }
  try {
    return openSettings((await cookies()).get(COOKIE)?.value);
  } catch {
    return null;
  }
}

export async function saveStoredMail(s: MailSettings | null): Promise<void> {
  const sealed = s ? sealSettings(s) : null;
  try {
    const sk = await sharedKey();
    await writeSetting(sk, sealed);
  } catch (err) {
    console.warn("[mail-store] save shared:", (err as Error).message);
  }
  try {
    if (sealed) await prisma.apiConfig.upsert({ where: { key: KEY }, update: { config: sealed }, create: { key: KEY, config: sealed } });
    else await prisma.apiConfig.deleteMany({ where: { key: KEY } });
  } catch (err) {
    console.warn("[mail-store] save:", (err as Error).message);
  }
  try {
    const c = await cookies();
    if (sealed) c.set(COOKIE, sealed, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: MAX_AGE });
    else c.delete(COOKIE);
  } catch {}
}

/** ¿Quién puede ver y cambiar el correo de envío? Esta app no tiene usuarios: cualquiera que entre. */
export async function canManageMail(): Promise<boolean> {
  return true;
}
