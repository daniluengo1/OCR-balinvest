"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { btnPrimary, btnSecondary, IconDownload, IconUpload } from "@/app/ui";
import { fmt, tr, type Informe } from "@/lib/informes/informe";
import { textosResum } from "@/lib/informes/resum";
import { llegirPendents, plantillaPendents, type Costat, type Tercers } from "@/lib/informes/tercers";
import { readXlsx } from "@/lib/memoria/xlsx-read";
import { saveTercersAction } from "./actions";

const th = "px-2 py-2 font-semibold";

function CostatVista({ inf, qui, c }: { inf: Informe; qui: "clients" | "proveidors"; c: Costat }) {
  const T = textosResum(inf);
  const files = [...c.llista, ...(c.altres.n ? [{ nom: T.altres(c.altres.n), pendent: c.altres.pendent, vencut: c.altres.vencut, dies: 0 }] : [])];
  return (
    <section className="min-w-0 space-y-4">
      <h3 className="text-sm font-semibold text-zinc-900">{T[qui]}</h3>
      <table className="w-full border-collapse text-xs tabular-nums">
        <thead>
          <tr className="bg-[#2F406C] text-right text-white">
            <th className={`${th} text-left`}>{T.antiguitat}</th>
            <th className={th}>{T.pendent}</th>
          </tr>
        </thead>
        <tbody>
          {[...T.trams, T.aFavor].map((nom, i) =>
            i === 5 && !c.trams[5] ? null : (
              <tr key={nom} className="border-t border-zinc-100 text-right text-zinc-700">
                <td className="px-2 py-1 text-left">{nom}</td>
                <td className="px-2">{fmt(c.trams[i])}</td>
              </tr>
            ),
          )}
          <tr className="border-t border-[#2F406C] bg-[#E4E8F0] text-right font-semibold text-zinc-900">
            <td className="px-2 py-1 text-left">{T.totalPendent}</td>
            <td className="px-2">{fmt(c.total)}</td>
          </tr>
        </tbody>
      </table>
      {files.length ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs tabular-nums">
            <thead>
              <tr className="bg-[#2F406C] text-right text-white">
                <th className={`${th} text-left`}>{qui === "clients" ? T.client : T.proveidor}</th>
                <th className={th}>{T.pendent}</th>
                <th className={th}>{T.vencut}</th>
                <th className={th}>{T.retard}</th>
              </tr>
            </thead>
            <tbody>
              {files.map((x, i) => (
                <tr key={i} className="border-t border-zinc-100 text-right text-zinc-700">
                  <td className="px-2 py-1 text-left">{x.nom}</td>
                  <td className="px-2">{fmt(x.pendent)}</td>
                  <td className="px-2">{fmt(x.vencut)}</td>
                  <td className="px-2">{x.dies || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-zinc-500">{T.cap}</p>
      )}
    </section>
  );
}

/** Importación de los documentos pendientes a la fecha de cierre (empresa sin BC). */
function ImportaPendents({ inf, sid }: { inf: Informe; sid: string }) {
  const t = tr(inf.lang);
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [ocupat, start] = useTransition();
  const desa = async (x: Tercers | null) => {
    const r = await saveTercersAction(sid, inf.op.any, inf.op.mes, x);
    if (!r.ok) throw new Error(r.error ?? "Error");
    router.refresh();
  };
  const fes = (f: () => Promise<void>) =>
    start(async () => {
      setError("");
      await f().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    });
  const plantilla = () => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(plantillaPendents(inf.lang))], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = t("Plantilla-pendents.xlsx", "Plantilla-pendientes.xlsx");
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  return (
    <div className="space-y-2 text-xs text-zinc-600">
      <p>
        {inf.tercers?.fitxer
          ? `${t("Importat de", "Importado de")} ${inf.tercers.fitxer}.${inf.tercers.ignorades ? ` ⚠ ${inf.tercers.ignorades} ${t("fila/es sense nom, data o import vàlids: no hi compten.", "fila(s) sin nombre, fecha o importe válidos: no cuentan.")}` : ""}`
          : t(
              "Importa un Excel amb els documents pendents a la data de tancament: un full «Clients» i un altre «Proveïdors», amb nom, venciment i pendent. Els abonaments i els cobraments a compte, en negatiu.",
              "Importa un Excel con los documentos pendientes en la fecha de cierre: una hoja «Clientes» y otra «Proveedores», con nombre, vencimiento y pendiente. Los abonos y los cobros a cuenta, en negativo.",
            )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="file"
          accept=".xlsx,.xlsm"
          className="hidden"
          aria-label={t("Documents pendents", "Documentos pendientes")}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f)
              fes(async () => {
                const dades = new Uint8Array(await f.arrayBuffer());
                if (input.current) input.current.value = "";
                await desa(llegirPendents(readXlsx(dades), inf.dates[0], f.name, inf.lang));
              });
          }}
        />
        <button type="button" className={inf.tercers ? btnSecondary : btnPrimary} disabled={ocupat} onClick={() => input.current?.click()}>
          <IconUpload /> {ocupat ? t("Desant…", "Guardando…") : t("Importar pendents", "Importar pendientes")}
        </button>
        <button type="button" className={btnSecondary} onClick={plantilla}>
          <IconDownload /> {t("Plantilla", "Plantilla")}
        </button>
        {inf.tercers && (
          <button type="button" className={btnSecondary} disabled={ocupat} onClick={() => window.confirm(t("Vols treure aquestes dades de l’informe?", "¿Quieres quitar estos datos del informe?")) && fes(() => desa(null))}>
            {t("Treure", "Quitar")}
          </button>
        )}
        {error && (
          <span role="alert" className="text-red-700">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}

export function TercersVista({ inf, sid, esBc }: { inf: Informe; sid: string; esBc: boolean }) {
  const t = tr(inf.lang);
  const x = inf.tercers;
  const T = textosResum(inf);
  return (
    <div className="space-y-5">
      {!esBc && <ImportaPendents inf={inf} sid={sid} />}
      {x && (
        <div className="grid gap-6 xl:grid-cols-2">
          {x.clients && <CostatVista inf={inf} qui="clients" c={x.clients} />}
          {x.proveidors && <CostatVista inf={inf} qui="proveidors" c={x.proveidors} />}
        </div>
      )}
      {esBc && !(x?.clients && x.proveidors) && (
        <p className="text-xs text-amber-800">
          {t(
            `No s’han pogut llegir de Business Central els moviments de ${[!x?.clients && "clients", !x?.proveidors && "proveïdors"].filter(Boolean).join(" ni de ")}. Aquesta part no surt a l’informe. Recarrega la pàgina per tornar-ho a provar.`,
            `No se han podido leer de Business Central los movimientos de ${[!x?.clients && "clientes", !x?.proveidors && "proveedores"].filter(Boolean).join(" ni de ")}. Esa parte no sale en el informe. Recarga la página para volver a intentarlo.`,
          )}
        </p>
      )}
      {x && <p className="text-[11px] text-zinc-500">{T.notaTercers}</p>}
    </div>
  );
}
