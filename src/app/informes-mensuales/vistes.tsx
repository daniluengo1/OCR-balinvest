"use client";

import { useState, type ReactNode } from "react";
import { Card } from "@/app/ui";
import { camp, fmt, fmtPct, llegirImport, textos, tr, variacio, type Fila, type Informe, type Taula } from "@/lib/informes/informe";
import type { Lang } from "@/lib/i18n";
import { textosResum } from "@/lib/informes/resum";
import { ResumVista } from "./resum";
import { TercersVista } from "./tercers";

/** `font`: celda de la tabla que se puede modificar; las demás columnas son cálculos. */
type Col = { titol: string; valor: (f: Fila) => string; sep?: boolean; fort?: boolean; font?: [Taula, number] };

const simples = (t: Taula): Col[] => t.cols.map((c, i) => ({ titol: c, fort: i === t.cols.length - 1, font: [t, i], valor: (f) => fmt(t.v[f.key]?.[i]) }));
const parell = (t: Taula, a: number, T: ReturnType<typeof textos>, sep = false): Col[] => {
  const dif = (f: Fila) => variacio(t.v[f.key]?.[a] ?? null, t.v[f.key]?.[a + 1] ?? null);
  return [
    { titol: t.cols[a], sep, font: [t, a], valor: (f) => fmt(t.v[f.key]?.[a]) },
    { titol: t.cols[a + 1], font: [t, a + 1], valor: (f) => fmt(t.v[f.key]?.[a + 1]) },
    { titol: T.varE, valor: (f) => fmt(dif(f)[0]) },
    { titol: T.varP, valor: (f) => fmtPct(dif(f)[1]) },
  ];
};

/** Importe editable: Intro o salir de la celda lo guarda, Esc lo deja como estaba y vacío vuelve al valor calculado. */
function Cel({ valor, nom, fort, color, lang, onCanvi }: { valor: number; nom: string; fort: boolean; color: string; lang: Lang; onCanvi: (v: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [mal, setMal] = useState(false);
  const text = valor.toFixed(2).replace(".", ",");
  const acaba = () => {
    const d = draft?.trim();
    if (d === undefined || d === text) {
      setDraft(null);
      setMal(false);
      return;
    }
    const n = d === "" ? null : llegirImport(d);
    if (d !== "" && n === null) {
      setMal(true);
      return;
    }
    setDraft(null);
    setMal(false);
    onCanvi(n);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={nom}
      aria-invalid={mal}
      title={mal ? tr(lang)("No és un import vàlid: no s’ha desat", "No es un importe válido: no se ha guardado") : undefined}
      value={draft ?? fmt(valor)}
      onFocus={(e) => {
        if (draft === null) setDraft(text);
        const el = e.currentTarget;
        requestAnimationFrame(() => el.select());
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={acaba}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setDraft(text);
          setMal(false);
        }
      }}
      className={`w-24 rounded border px-1.5 py-0.5 text-right tabular-nums outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 ${fort ? "font-semibold" : ""} ${mal ? "border-red-500 bg-red-50 text-red-800" : color || "border-zinc-300 bg-white"}`}
    />
  );
}

type Edicio = { lang: Lang; edita: boolean; onCanvi: (camp: string, v: number | null) => void };

function TaulaHtml({ titol, files, cols, ed }: { titol: string; files: Fila[]; cols: Col[]; ed: Edicio }) {
  const t = tr(ed.lang);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs tabular-nums">
        <thead>
          <tr className="bg-[#2F406C] text-white">
            <th className="sticky left-0 z-[1] min-w-56 bg-[#2F406C] px-2 py-2 text-left font-semibold">{titol}</th>
            {cols.map((c, i) => (
              <th key={i} className={`px-2 py-2 text-right font-semibold whitespace-nowrap ${c.fort ? "sticky right-0 bg-[#2F406C]" : ""} ${c.sep ? "border-l-8 border-white" : ""}`}>{c.titol}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {files.map((f) => {
            const total = f.style === "total";
            const fons = total ? "bg-[#E4E8F0]" : "bg-white";
            const fort = total || f.style === "sub";
            return (
              <tr key={f.key} className={`${fons} ${fort || f.style === "head" ? "font-semibold text-zinc-900" : "text-zinc-700"} ${total ? "border-t border-[#2F406C]" : "border-t border-zinc-100"}`}>
                <td className={`sticky left-0 z-[1] ${fons} py-1 pr-2 ${f.style === "indent" ? "pl-6" : "pl-2"} ${f.gap ? "pt-3" : ""}`}>{f.label}</td>
                {cols.map((c, i) => {
                  const [taula, col] = c.font ?? [];
                  const v = taula && taula.id ? taula.v[f.key]?.[col!] : null;
                  const orig = taula?.mod[`${f.key}.${col}`];
                  // Rojo: un total que ya no es la suma. Ámbar: un dato de BC cambiado.
                  const color = orig === undefined ? "" : f.sum || c.fort ? "border-red-300 bg-red-100 text-red-900" : "border-amber-300 bg-amber-100 text-amber-900";
                  return (
                    <td
                      key={i}
                      title={orig === undefined ? undefined : `${t("Modificat a mà. Valor calculat", "Modificado a mano. Valor calculado")}: ${fmt(orig)}`}
                      className={`px-2 py-1 text-right whitespace-nowrap ${f.gap ? "pt-3" : ""} ${c.fort ? `sticky right-0 ${fons} font-semibold` : ""} ${c.sep ? "border-l-8 border-white" : ""}`}
                    >
                      {f.style === "head" ? (
                        ""
                      ) : ed.edita && taula && v !== null && v !== undefined ? (
                        <Cel valor={v} nom={`${f.label}, ${c.titol}`} fort={fort || Boolean(c.fort)} color={color} lang={ed.lang} onCanvi={(x) => ed.onCanvi(camp(taula, f.key, col!), x)} />
                      ) : color ? (
                        <span className={`rounded border px-1 ${color}`}>{c.valor(f)}</span>
                      ) : (
                        c.valor(f)
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Vistes({ inf, sid, esBc, edita, onCanvi, barra }: { inf: Informe; sid: string; esBc: boolean; edita: boolean; onCanvi: Edicio["onCanvi"]; barra: ReactNode }) {
  const T = textos(inf.lang);
  const R = textosResum(inf);
  const t = tr(inf.lang);
  const { any, mes, vista } = inf.op;
  const tabs = [R.resum, `${T.pigCurt} ${any}`, `${T.pigCurt} ${any - 1}`, T.comparativa, T.balanc, R.tercers];
  const [tab, setTab] = useState(0);
  const ed: Edicio = { lang: inf.lang, edita, onCanvi };
  // Las celdas a medio escribir son de un informe concreto
  const k = `${inf.empresa}|${any}|${mes}|${vista}|${inf.op.bal}`;
  const ajuda = [
    tab === 0
      ? t("El resum es calcula amb la PiG i el balanç: modifica les dades allà.", "El resumen se calcula con la PyG y el balance: modifica los datos allí.")
      : tab === 5
      ? t("Aquesta part no es modifica a mà.", "Esta parte no se modifica a mano.")
      : tab === 3
      ? t("La comparativa es calcula amb les dues PiG: modifica les dades allà.", "La comparativa se calcula con las dos PyG: modifica los datos allí.")
      : t(
          "Escriu l’import i prem Intro. Els totals es recalculen; si modifiques un total, es queda amb l’import escrit. Deixa la cel·la buida per tornar al valor calculat.",
          "Escribe el importe y pulsa Intro. Los totales se recalculan; si modificas un total, se queda con el importe escrito. Deja la celda vacía para volver al valor calculado.",
        ),
    t(`Els canvis només afecten l’informe de ${inf.titol.replace(/^.*? a /, "")}.`, `Los cambios solo afectan al informe de ${inf.titol.replace(/^.*? a /, "")}.`),
    vista === "trimestral" && (tab === 1 || tab === 2)
      ? t("Els canvis fets per trimestres no passen a la vista mensual; els fets per mesos sí que sumen aquí.", "Los cambios hechos por trimestres no pasan a la vista mensual; los hechos por meses sí suman aquí.")
      : "",
  ].filter(Boolean);
  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200">
        <div className="flex flex-wrap gap-1" role="tablist">
          {tabs.map((nom, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === tab}
              onClick={() => setTab(i)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${i === tab ? "border-[var(--brand-accent)] text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-800"}`}
            >
              {nom}
            </button>
          ))}
        </div>
        <div className="pb-2">{barra}</div>
      </div>
      {edita && <p className="mb-3 rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-600">{ajuda.join(" ")}</p>}
      {tab === 0 && <ResumVista key={k + 4} inf={inf} />}
      {tab === 5 && <TercersVista key={k + 5} inf={inf} sid={sid} esBc={esBc} />}
      {tab === 1 && <TaulaHtml key={k + 0} titol={`${T.pig} ${any}`} files={inf.pig.files} cols={simples(inf.pig)} ed={ed} />}
      {tab === 2 && <TaulaHtml key={k + 1} titol={`${T.pig} ${any - 1}`} files={inf.pigAnt.files} cols={simples(inf.pigAnt)} ed={ed} />}
      {tab === 3 && <TaulaHtml key={k + 2} titol={T.pig} files={inf.comp.files} cols={[...parell(inf.comp, 0, T), ...parell(inf.comp, 2, T, true)]} ed={ed} />}
      {tab === 4 && (
        <div key={k + 3} className="grid gap-6 2xl:grid-cols-2">
          <TaulaHtml titol={T.actiu} files={inf.actiu.files} cols={parell(inf.actiu, 0, T)} ed={ed} />
          <TaulaHtml titol={T.passiu} files={inf.passiu.files} cols={parell(inf.passiu, 0, T)} ed={ed} />
        </div>
      )}
      {tab !== 5 && <p className="mt-3 text-[11px] text-zinc-500">{`${T.euros}. ${tab === 0 ? R.notaDeutes : tab === 4 ? T.notaPendent : T.notaCash}`}</p>}
    </Card>
  );
}
