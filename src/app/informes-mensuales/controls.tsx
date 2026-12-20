"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition, type ReactNode } from "react";
import { refreshLedgerAction, setLangAction } from "@/app/_informe/actions";
import { btnPrimary, btnSecondary, IconDownload, IconRefresh } from "@/app/ui";
import type { Lang } from "@/lib/i18n";
import { dataCurta, mesos, tr, type Opcions } from "@/lib/informes/informe";
import { Modal } from "./modal";
import { tipusInforme, type TipusInforme } from "./tipus";

const camp = "rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-xs text-zinc-800 shadow-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";

function Camp({ nom, children }: { nom: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">{nom}</span>
      {children}
    </label>
  );
}

/** Grupo de botones excluyentes (tipo de PiG, idioma). */
function Tria<V extends string>({ nom, valor, opcions, onTria, disabled }: { nom: string; valor: V; opcions: [V, string][]; onTria: (v: V) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-1" role="group" aria-label={nom}>
      <span className="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">{nom}</span>
      <div className="inline-flex overflow-hidden rounded-md border border-zinc-300 text-xs">
        {opcions.map(([v, label], i) => (
          <button
            key={v}
            type="button"
            disabled={disabled}
            aria-pressed={v === valor}
            onClick={() => v !== valor && onTria(v)}
            className={`px-2.5 py-1.5 font-semibold transition ${i ? "border-l border-zinc-300" : ""} ${v === valor ? "text-white" : "bg-white text-zinc-600 hover:bg-zinc-50"}`}
            style={v === valor ? { backgroundColor: "var(--brand-accent)" } : undefined}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Controls({ op, lang, anyActual, fetchedAt, disponible, abans, fitxer, importa, correu }: { op: Opcions; lang: Lang; anyActual: number; fetchedAt: string; disponible: boolean; /** Se espera antes de descargar (cambios manuales guardándose). */ abans?: () => Promise<void>; /** Excel del que salen los datos (empresa sin BC) y botones para importarlo. */ fitxer?: string; importa?: ReactNode; correu?: ReactNode }) {
  const t = tr(lang);
  const router = useRouter();
  const [pendent, start] = useTransition();
  const [baixant, setBaixant] = useState<"pdf" | "xlsx" | null>(null);
  const [error, setError] = useState("");
  // Formato pedido, a la espera de elegir entre el informe sencillo y el completo
  const [tria, setTria] = useState<"pdf" | "xlsx" | null>(null);
  const tancaTria = useCallback(() => setTria(null), []);
  const anys = Array.from({ length: 6 }, (_, i) => anyActual - i);
  if (!anys.includes(op.any)) anys.push(op.any);

  const query = (o: Opcions) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
  const canvia = (c: Partial<Opcions>) => start(() => router.replace(`/informes-mensuales?${query({ ...op, ...c })}`, { scroll: false }));
  const idioma = (l: Lang) =>
    start(async () => {
      await setLangAction(l);
      router.refresh();
    });
  const actualitza = () =>
    start(async () => {
      setError("");
      const r = await refreshLedgerAction(op.any);
      if (!r.ok) setError(r.error ?? "Error");
      else router.refresh();
    });
  const baixa = async (format: "pdf" | "xlsx", tipus: TipusInforme) => {
    setTria(null);
    setBaixant(format);
    setError("");
    try {
      await abans?.();
      const res = await fetch(`/api/informes-mensuales/${format}?${query(op)}&tipus=${tipus}`);
      if (!res.ok) throw new Error(await res.text());
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ?? `informe.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBaixant(null);
    }
  };
  const ocupat = pendent || baixant !== null;

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex flex-wrap items-end gap-4">
        <Camp nom={t("Mes de tancament", "Mes de cierre")}>
          <select className={camp} value={op.mes} disabled={pendent} onChange={(e) => canvia({ mes: Number(e.target.value) })}>
            {mesos(lang).map((m, i) => (
              <option key={m} value={i + 1}>{m}</option>
            ))}
          </select>
        </Camp>
        <Camp nom={t("Exercici", "Ejercicio")}>
          <select className={camp} value={op.any} disabled={pendent} onChange={(e) => canvia({ any: Number(e.target.value) })}>
            {anys.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </Camp>
        <Tria
          nom={t("PiG", "PyG")}
          valor={op.vista}
          disabled={pendent}
          opcions={[["mensual", t("Mensual", "Mensual")], ["trimestral", t("Trimestral", "Trimestral")]]}
          onTria={(vista) => canvia({ vista })}
        />
        <Camp nom={t("Comparar el balanç amb", "Comparar el balance con")}>
          <select className={camp} value={op.bal} disabled={pendent} onChange={(e) => canvia({ bal: e.target.value === "any" ? "any" : "mes" })}>
            <option value="mes">{`${mesos(lang)[op.mes - 1]} ${op.any - 1}`}</option>
            {(op.mes !== 12 || op.bal === "any") && <option value="any">{`31/12/${op.any - 1}`}</option>}
          </select>
        </Camp>
        <Camp nom={t("Data de l’informe", "Fecha del informe")}>
          <input key={op.data} type="date" className={camp} defaultValue={op.data} disabled={pendent} onBlur={(e) => e.target.value && e.target.value !== op.data && canvia({ data: e.target.value })} />
        </Camp>
        <Tria nom={t("Idioma", "Idioma")} valor={lang} disabled={pendent} opcions={[["ca", "Català"], ["es", "Español"]]} onTria={idioma} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {correu}
          <button type="button" className={btnPrimary} disabled={!disponible || ocupat} onClick={() => setTria("pdf")}>
            <IconDownload /> {baixant === "pdf" ? t("Generant…", "Generando…") : "PDF"}
          </button>
          <button type="button" className={btnPrimary} disabled={!disponible || ocupat} onClick={() => setTria("xlsx")}>
            <IconDownload /> {baixant === "xlsx" ? t("Generant…", "Generando…") : "Excel"}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500">
        {fetchedAt && <span suppressHydrationWarning>{`${fitxer ? `${fitxer} · ${t("importat el", "importado el")}` : t("Dades de BC del", "Datos de BC del")} ${dataCurta(fetchedAt.slice(0, 10))}, ${new Date(fetchedAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`}</span>}
        {importa}
        {disponible && !importa && (
          <button type="button" className={btnSecondary} disabled={ocupat} onClick={actualitza} title={t("Torna a descarregar la comptabilitat de Business Central", "Vuelve a descargar la contabilidad de Business Central")}>
            <IconRefresh /> {t("Actualitzar", "Actualizar")}
          </button>
        )}
        {pendent && <span>{t("Carregant…", "Cargando…")}</span>}
        {error && <span className="text-red-700">{error}</span>}
      </div>
      {tria && (
        <Modal
          titol={t(`Exportar a ${tria === "pdf" ? "PDF" : "Excel"}: quin informe vols?`, `Exportar a ${tria === "pdf" ? "PDF" : "Excel"}: ¿qué informe quieres?`)}
          tanca={tancaTria}
          textTanca={t("Tancar", "Cerrar")}
          peu={
            <button type="button" className={btnSecondary} onClick={tancaTria}>
              {t("Cancel·lar", "Cancelar")}
            </button>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {tipusInforme(lang).map((x) => (
              <button key={x.id} type="button" onClick={() => baixa(tria, x.id)} className="rounded-lg border border-zinc-300 p-4 text-left transition hover:border-indigo-500 hover:bg-indigo-50">
                <span className="block text-sm font-semibold text-zinc-900">{x.nom}</span>
                <span className="mt-1 block text-xs text-zinc-600">{x.que}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
