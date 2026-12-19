"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import { btnPrimary, btnSecondary, IconDownload, IconUpload } from "@/app/ui";
import type { Lang } from "@/lib/i18n";
import { buildBase, calcula, fmt, mesos, tr, type Opcions } from "@/lib/informes/informe";
import { aSaldos, llegirSaldos, plantillaSaldos, Saldos, type Lectura, type Mode } from "@/lib/informes/saldos";
import { readXlsx } from "@/lib/memoria/xlsx-read";
import { saveSaldosAction } from "./actions";
import { Modal } from "./modal";

/** Importación del balance de sumas y saldos por mes (empresa sin BC), con vista previa antes de guardar. */
export function ImportaSaldos({ op, lang, sid, principal }: { op: Opcions; lang: Lang; sid: string; principal?: boolean }) {
  const t = tr(lang);
  const input = useRef<HTMLInputElement>(null);
  const [fitxer, setFitxer] = useState<{ nom: string; lectura: Lectura } | null>(null);
  const [error, setError] = useState("");
  const tanca = useCallback(() => setFitxer(null), []);

  const obre = async (f: File) => {
    setError("");
    try {
      const dades = new Uint8Array(await f.arrayBuffer());
      setFitxer({ nom: f.name, lectura: llegirSaldos(readXlsx(dades), lang) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      // Para poder volver a elegir el mismo fichero
      if (input.current) input.current.value = "";
    }
  };
  const plantilla = () => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(plantillaSaldos(op.any, mesos(lang), lang))], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `Plantilla-saldos-${op.any}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        ref={input}
        type="file"
        accept=".xlsx,.xlsm"
        className="hidden"
        aria-label={t("Balanç de sumes i saldos", "Balance de sumas y saldos")}
        onChange={(e) => e.target.files?.[0] && obre(e.target.files[0])}
      />
      <button type="button" className={principal ? btnPrimary : btnSecondary} onClick={() => input.current?.click()}>
        <IconUpload /> {t("Importar balanç de sumes i saldos", "Importar balance de sumas y saldos")}
      </button>
      <button type="button" className={btnSecondary} onClick={plantilla}>
        <IconDownload /> Plantilla
      </button>
      {error && (
        <span role="alert" className="text-xs text-red-700">
          {error}
        </span>
      )}
      {fitxer && <VistaPrevia {...fitxer} op={op} lang={lang} sid={sid} tanca={tanca} />}
    </div>
  );
}

function VistaPrevia({ nom, lectura, op, lang, sid, tanca }: { nom: string; lectura: Lectura; op: Opcions; lang: Lang; sid: string; tanca: () => void }) {
  const t = tr(lang);
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(lectura.mode);
  const [any, setAny] = useState(op.any);
  const [desant, setDesant] = useState(false);
  const [error, setError] = useState("");
  const senseAny = lectura.anys.some((x) => x.any === null);
  const r = useMemo(() => aSaldos(lectura, mode, any, nom, lang), [lectura, mode, any, nom, lang]);
  // Cifras del último mes de cada año, para ver si se ha leído bien
  const resums = useMemo(
    () =>
      r.anys.map((s) => {
        const mes = s.mesos[s.mesos.length - 1];
        const base = buildBase(new Saldos(r.anys), { name: "", nrt: "" }, { ...op, any: s.any, mes, vista: "mensual", bal: "any" }, lang);
        const inf = calcula(base);
        return { any: s.any, mes, n: s.comptes.length, resultat: inf.pig.v.rex[12], actiu: inf.actiu.v.total[0], passiu: inf.passiu.v.total[0], avisos: base.avisos };
      }),
    [r, op, lang],
  );
  const avisos = [...r.avisos, ...new Set(resums.flatMap((x) => x.avisos))];
  const anysTxt = r.anys.map((x) => x.any).join(", ");

  const desa = async () => {
    setDesant(true);
    setError("");
    const res = await saveSaldosAction(sid, r.anys).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    if (!res.ok) {
      setDesant(false);
      setError(res.error ?? "Error");
      return;
    }
    // Abre un mes con datos: el elegido, si está, o el último importado
    const s = r.anys.find((x) => x.any === op.any) ?? r.anys.reduce((a, b) => (b.any > a.any ? b : a));
    const mes = s.mesos.includes(op.mes) ? op.mes : s.mesos[s.mesos.length - 1];
    tanca();
    const url = `/informes-mensuales?${new URLSearchParams({ any: String(s.any), mes: String(mes), vista: op.vista, bal: op.bal, data: op.data })}`;
    // Uno u otro: un refresh justo después de un replace lo cancela
    if (url === window.location.pathname + window.location.search) router.refresh();
    else router.replace(url, { scroll: false });
  };

  return (
    <Modal
      titol={t("Importar balanç de sumes i saldos", "Importar balance de sumas y saldos")}
      tanca={tanca}
      textTanca={t("Tancar", "Cerrar")}
      peu={
        <>
          {error && <span className="mr-auto text-xs text-red-700">{error}</span>}
          <button type="button" className={btnSecondary} onClick={tanca}>
            {t("Cancel·lar", "Cancelar")}
          </button>
          <button type="button" className={btnPrimary} disabled={desant || r.errors.length > 0} onClick={desa}>
            {desant ? t("Desant…", "Guardando…") : t("Importar", "Importar")}
          </button>
        </>
      }
    >
      <p className="font-medium text-zinc-900">{nom}</p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-medium text-zinc-600">{t("L’import de cada mes és", "El importe de cada mes es")}</legend>
        {(
          [
            ["saldo", t("El saldo a final de mes (acumulat)", "El saldo a fin de mes (acumulado)")],
            ["moviment", t("El moviment del mes", "El movimiento del mes")],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="inline-flex items-center gap-2">
            <input type="radio" name="mode" checked={mode === v} onChange={() => setMode(v)} />
            {label}
            {v === lectura.mode && <span className="text-xs text-zinc-400">({t("detectat", "detectado")})</span>}
          </label>
        ))}
      </fieldset>
      {senseAny && (
        <label className="flex items-center gap-2">
          <span className="text-xs font-medium text-zinc-600">{t("Exercici de les dades", "Ejercicio de los datos")}</span>
          <select className="rounded border border-zinc-300 bg-white px-2 py-1" value={any} onChange={(e) => setAny(Number(e.target.value))}>
            {[1, 0, -1, -2, -3].map((d) => (
              <option key={d} value={op.any + d}>
                {op.any + d}
              </option>
            ))}
          </select>
        </label>
      )}
      <table className="w-full border-collapse text-xs tabular-nums">
        <thead>
          <tr className="border-b border-zinc-300 text-right text-zinc-500">
            <th className="py-1.5 pr-2 text-left font-semibold">{t("Últim mes", "Último mes")}</th>
            <th className="px-2 font-semibold">{t("Comptes", "Cuentas")}</th>
            <th className="px-2 font-semibold">{t("Resultat", "Resultado")}</th>
            <th className="px-2 font-semibold">{t("Total actiu", "Total activo")}</th>
            <th className="pl-2 font-semibold">{t("Patrimoni net i passiu", "Patrimonio neto y pasivo")}</th>
          </tr>
        </thead>
        <tbody>
          {resums.map((x) => (
            <tr key={x.any} className="border-b border-zinc-100 text-right">
              <td className="py-1.5 pr-2 text-left font-medium text-zinc-900">{`${mesos(lang)[x.mes - 1]} ${x.any}`}</td>
              <td className="px-2">{x.n}</td>
              <td className="px-2">{fmt(x.resultat)}</td>
              <td className="px-2">{fmt(x.actiu)}</td>
              <td className="pl-2">{fmt(x.passiu)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.errors.map((e) => (
        <p key={e} className="rounded-lg bg-red-50 px-3 py-2 text-red-800 ring-1 ring-red-200">
          {e}
        </p>
      ))}
      {avisos.map((a) => (
        <p key={a} className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">
          ⚠ {a}
        </p>
      ))}
      <p className="text-xs text-zinc-500">
        {t(
          `Se substitueixen les dades importades abans de ${anysTxt}. Els canvis fets a mà a l’informe es mantenen.`,
          `Se sustituyen los datos importados antes de ${anysTxt}. Los cambios hechos a mano en el informe se mantienen.`,
        )}
      </p>
    </Modal>
  );
}
