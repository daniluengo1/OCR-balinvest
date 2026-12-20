"use client";

import { useCallback, useEffect, useState } from "react";
import { btnPrimary, btnSecondary, IconMail } from "@/app/ui";
import { t as ti, type TKey } from "@/lib/i18n";
import { tr, type Informe } from "@/lib/informes/informe";
import { Modal } from "./modal";
import { tipusInforme, type TipusInforme } from "./tipus";

type Props = { inf: Informe; sid: string; /** Espera a que se guarden los cambios manuales. */ abans: () => Promise<void> };
const inputCls = "w-full rounded border border-zinc-300 bg-white px-2 py-1.5 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";

/** Envío del informe por correo, como en Comptes Anuals. */
export function CorreuButton(p: Props) {
  const [obert, setObert] = useState(false);
  const tanca = useCallback(() => setObert(false), []);
  return (
    <>
      <button type="button" className={btnSecondary} onClick={() => setObert(true)}>
        <IconMail /> {ti(p.inf.lang, "mailSend")}
      </button>
      {obert && <CorreuDialeg {...p} tanca={tanca} />}
    </>
  );
}

function CorreuDialeg({ inf, sid, abans, tanca }: Props & { tanca: () => void }) {
  const { lang, empresa, op } = inf;
  const t = tr(lang);
  const ts = (k: TKey, vars?: Record<string, string | number>) => ti(lang, k, vars);
  const titolMin = inf.titol.charAt(0).toLowerCase() + inf.titol.slice(1);
  const [estat, setEstat] = useState<{ configured: boolean; from: string } | null>(null);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState(`${inf.titol} · ${empresa}`.slice(0, 200));
  const [body, setBody] = useState(t(`Bon dia,\n\nUs adjuntem l’${titolMin} de ${empresa}.\n\nSalutacions cordials,`, `Buenos días,\n\nOs adjuntamos el ${titolMin} de ${empresa}.\n\nUn cordial saludo,`));
  const [adjunt, setAdjunt] = useState<"pdf" | "xlsx" | "tots">("pdf");
  const [tipus, setTipus] = useState<TipusInforme>("complet");
  const [enviant, setEnviant] = useState(false);
  const [resultat, setResultat] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fetch("/api/export/mail")
      .then((r) => r.json())
      .then(setEstat)
      .catch(() => setEstat({ configured: false, from: "" }));
  }, []);

  const envia = async () => {
    setEnviant(true);
    setResultat(null);
    try {
      await abans();
      const r = await fetch("/api/informes-mensuales/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op, sid, adjunt, tipus, to, cc, subject, body }),
      });
      const j = (await r.json()) as { ok: boolean; error?: string; to?: string[] };
      setResultat(j.ok ? { ok: true, text: ts("mailSent", { to: (j.to ?? []).join(", ") }) } : { ok: false, text: j.error ?? "Error" });
    } catch (e) {
      setResultat({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setEnviant(false);
    }
  };

  return (
    <Modal
      titol={t("Enviar l’informe mensual per correu", "Enviar el informe mensual por correo")}
      tanca={tanca}
      textTanca={ts("close")}
      peu={
        <>
          {resultat && (
            <span role="status" className={`mr-auto text-xs ${resultat.ok ? "text-emerald-700" : "text-red-700"}`}>
              {resultat.text}
            </span>
          )}
          <button type="button" className={btnSecondary} onClick={tanca}>
            {resultat?.ok ? ts("close") : ts("xlCancel")}
          </button>
          <button type="button" className={btnPrimary} disabled={!estat?.configured || enviant || !to.trim() || resultat?.ok} onClick={envia}>
            <IconMail /> {enviant ? t("Generant i enviant…", "Generando y enviando…") : ts("mailSendBtn")}
          </button>
        </>
      }
    >
      {estat && !estat.configured && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">{ts("mailNotConfigured")}</p>}
      {inf.quadres.length > 0 && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800 ring-1 ring-red-200">
          ⚠ {t("L’informe no quadra: revisa els avisos abans d’enviar-lo.", "El informe no cuadra: revisa los avisos antes de enviarlo.")}
        </p>
      )}
      {estat?.from && (
        <p className="text-xs text-zinc-500">
          {ts("mailFrom")}: <span className="font-medium text-zinc-700">{estat.from}</span>
        </p>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{ts("mailTo")}</span>
        <input className={inputCls} type="text" inputMode="email" autoComplete="email" placeholder="nom@domini.ad" value={to} onChange={(e) => setTo(e.target.value)} />
        <span className="text-[11px] text-zinc-400">{ts("mailAddrHint")}</span>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{ts("mailCc")}</span>
        <input className={inputCls} type="text" inputMode="email" value={cc} onChange={(e) => setCc(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{ts("mailSubject")}</span>
        <input className={inputCls} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{ts("mailBody")}</span>
        <textarea className={`${inputCls} min-h-40 [field-sizing:content]`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={10000} />
      </label>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-medium text-zinc-600">{ts("mailAttach")}</legend>
        {(
          [
            ["pdf", "PDF"],
            ["xlsx", "Excel"],
            ["tots", t("PDF i Excel", "PDF y Excel")],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="inline-flex items-center gap-2">
            <input type="radio" name="adjunt" checked={adjunt === v} onChange={() => setAdjunt(v)} />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-medium text-zinc-600">{t("Quin informe", "Qué informe")}</legend>
        {tipusInforme(lang).map((x) => (
          <label key={x.id} className="inline-flex items-baseline gap-2">
            <input type="radio" name="tipus" checked={tipus === x.id} onChange={() => setTipus(x.id)} />
            <span>
              {x.nom} <span className="text-xs text-zinc-500">· {x.que}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}
