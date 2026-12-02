"use client";

import { useEffect, useState } from "react";
import { t as tr, type Lang, type TKey } from "@/lib/i18n";

/*
 * Tarjeta de configuración del correo desde el que se envían los comptes anuals.
 * Habla con /api/mail-config. Los secretos nunca vuelven del servidor: un campo vacío los conserva.
 */

type View = {
  provider: "m365" | "smtp";
  fromAddress: string;
  fromName?: string;
  replyTo?: string;
  bcc?: string;
  tenantId?: string;
  clientId?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  secretSet: boolean;
};
type Form = { provider: "m365" | "smtp"; fromAddress: string; fromName: string; replyTo: string; bcc: string; tenantId: string; clientId: string; clientSecret: string; smtpHost: string; smtpPort: string; smtpUser: string; smtpPass: string };

const empty: Form = { provider: "m365", fromAddress: "", fromName: "", replyTo: "", bcc: "", tenantId: "", clientId: "", clientSecret: "", smtpHost: "", smtpPort: "587", smtpUser: "", smtpPass: "" };
const toForm = (v: View | null): Form =>
  v
    ? { ...empty, provider: v.provider, fromAddress: v.fromAddress, fromName: v.fromName ?? "", replyTo: v.replyTo ?? "", bcc: v.bcc ?? "", tenantId: v.tenantId ?? "", clientId: v.clientId ?? "", smtpHost: v.smtpHost ?? "", smtpPort: String(v.smtpPort ?? 587), smtpUser: v.smtpUser ?? "" }
    : empty;

/** endpoint/title/desc: para usar la misma tarjeta con otra configuración (p. ej. los avisos de feedback). */
export function MailSettingsCard({ lang, className = "max-w-2xl", endpoint = "/api/mail-config", title, desc }: { lang: Lang; className?: string; endpoint?: string; title?: string; desc?: string }) {
  const t = (k: TKey, vars?: Record<string, string | number>) => tr(lang, k, vars);
  const [loaded, setLoaded] = useState(false);
  const [denied, setDenied] = useState(false);
  const [source, setSource] = useState<"app" | "env" | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [f, setF] = useState<Form>(empty);
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = (j: { source?: "app" | "env" | null; settings?: View | null }) => {
    setSource(j.source ?? null);
    setView(j.settings ?? null);
    setF(toForm(j.settings ?? null));
  };

  useEffect(() => {
    fetch(endpoint)
      .then(async (r) => {
        if (r.status === 403) return setDenied(true);
        apply(await r.json());
      })
      .catch(() => setMsg({ ok: false, text: "Error" }))
      .finally(() => setLoaded(true));
  }, [endpoint]);

  async function call(action: "save" | "test" | "delete") {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, settings: { ...f, smtpPort: Number(f.smtpPort) }, to: testTo }),
      });
      const j = (await r.json()) as { ok: boolean; error?: string; source?: "app" | "env" | null; settings?: View | null };
      if (!j.ok) return setMsg({ ok: false, text: j.error ?? "Error" });
      if (action === "test") setMsg({ ok: true, text: t("mcTestOk", { to: testTo }) });
      else {
        apply(j);
        setMsg({ ok: true, text: action === "save" ? t("mcSaved") : "OK" });
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const input = "w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";
  const label = "flex flex-col gap-1 text-xs font-medium text-zinc-600";
  const keepSecret = view?.secretSet && view.provider === f.provider;
  const from = view ? (view.fromName ? `${view.fromName} <${view.fromAddress}>` : view.fromAddress) : "";

  return (
    <section className={`flex w-full flex-col gap-4 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm ${className}`}>
      <div>
        <h2 className="text-base font-semibold text-zinc-900">{title ?? t("mcTitle")}</h2>
        <p className="mt-0.5 text-sm text-zinc-500">{desc ?? t("mcDesc")}</p>
      </div>
      {!loaded ? (
        <p className="text-sm text-zinc-400">…</p>
      ) : denied ? (
        <p className="text-sm text-amber-800">{t("mcNoAccess")}</p>
      ) : (
        <>
          <p
            className={`rounded-md px-3 py-2 text-sm ring-1 ${source ? "bg-emerald-50 text-emerald-900 ring-emerald-200" : "bg-amber-50 text-amber-900 ring-amber-200"}`}
          >
            {source === "app" ? t("mcStatusApp", { from }) : source === "env" ? t("mcStatusEnv", { from }) : t("mcStatusNone")}
          </p>

          <label className={label}>
            {t("mcProvider")}
            <select className={input} value={f.provider} onChange={set("provider")}>
              <option value="m365">{t("mcM365")}</option>
              <option value="smtp">{t("mcSmtp")}</option>
            </select>
            <span className="font-normal text-zinc-500">{f.provider === "m365" ? t("mcM365Help") : t("mcSmtpHelp")}</span>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className={label}>
              {t("mcFrom")}
              <input className={input} type="email" placeholder="comptes@empresa.ad" value={f.fromAddress} onChange={set("fromAddress")} />
            </label>
            <label className={label}>
              {t("mcFromName")}
              <input className={input} placeholder="Comptes anuals" value={f.fromName} onChange={set("fromName")} maxLength={100} />
            </label>
            <label className={label}>
              {t("mcReplyTo")}
              <input className={input} type="email" value={f.replyTo} onChange={set("replyTo")} />
            </label>
            <label className={label}>
              {t("mcBcc")}
              <input className={input} type="email" value={f.bcc} onChange={set("bcc")} />
            </label>
          </div>

          {f.provider === "m365" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className={label}>
                Tenant ID
                <input className={`${input} font-mono text-xs`} value={f.tenantId} onChange={set("tenantId")} placeholder="00000000-0000-0000-0000-000000000000" />
              </label>
              <label className={label}>
                Client ID
                <input className={`${input} font-mono text-xs`} value={f.clientId} onChange={set("clientId")} placeholder="00000000-0000-0000-0000-000000000000" />
              </label>
              <label className={`${label} sm:col-span-2`}>
                {t("mcSecret")}
                <input className={`${input} font-mono text-xs`} type="password" autoComplete="new-password" value={f.clientSecret} onChange={set("clientSecret")} placeholder={keepSecret ? t("mcKeep") : ""} />
              </label>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <label className={`${label} sm:col-span-3`}>
                {t("mcHost")}
                <input className={input} value={f.smtpHost} onChange={set("smtpHost")} placeholder="smtp.gmail.com" />
              </label>
              <label className={label}>
                {t("mcPort")}
                <input className={input} inputMode="numeric" value={f.smtpPort} onChange={set("smtpPort")} />
              </label>
              <label className={`${label} sm:col-span-2`}>
                {t("mcUser")}
                <input className={input} autoComplete="off" value={f.smtpUser} onChange={set("smtpUser")} />
              </label>
              <label className={`${label} sm:col-span-2`}>
                {t("mcPass")}
                <input className={input} type="password" autoComplete="new-password" value={f.smtpPass} onChange={set("smtpPass")} placeholder={keepSecret ? t("mcKeep") : ""} />
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-2 border-t border-zinc-100 pt-4">
            <button type="button" disabled={busy} onClick={() => call("save")} className="inline-flex items-center rounded-md bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50">
              {busy ? t("mcWorking") : t("mcSave")}
            </button>
            <label className={`${label} min-w-48 flex-1`}>
              {t("mcTestTo")}
              <input className={input} type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="nom@domini.ad" />
            </label>
            <button
              type="button"
              disabled={busy || !testTo.trim()}
              onClick={() => call("test")}
              className="inline-flex items-center rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 shadow-sm hover:bg-zinc-50 disabled:opacity-50"
            >
              {t("mcTest")}
            </button>
          </div>
          {msg && <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}
          {source === "app" && (
            <button type="button" disabled={busy} onClick={() => confirm(t("mcDeleteConfirm")) && call("delete")} className="self-start text-xs font-medium text-zinc-500 hover:text-red-700">
              {t("mcDelete")}
            </button>
          )}
        </>
      )}
    </section>
  );
}
