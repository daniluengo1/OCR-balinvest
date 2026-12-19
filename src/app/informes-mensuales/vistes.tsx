"use client";

import { useState } from "react";
import { Card } from "@/app/ui";
import { fmt, fmtPct, textos, variacio, type Fila, type Informe, type Taula } from "@/lib/informes/informe";

type Col = { titol: string; valor: (f: Fila) => string; sep?: boolean; fort?: boolean };

const simples = (t: Taula): Col[] => t.cols.map((c, i) => ({ titol: c, fort: i === t.cols.length - 1, valor: (f) => fmt(t.v[f.key]?.[i]) }));
const parell = (t: Taula, a: number, T: ReturnType<typeof textos>, sep = false): Col[] => {
  const dif = (f: Fila) => variacio(t.v[f.key]?.[a] ?? null, t.v[f.key]?.[a + 1] ?? null);
  return [
    { titol: t.cols[a], sep, valor: (f) => fmt(t.v[f.key]?.[a]) },
    { titol: t.cols[a + 1], valor: (f) => fmt(t.v[f.key]?.[a + 1]) },
    { titol: T.varE, valor: (f) => fmt(dif(f)[0]) },
    { titol: T.varP, valor: (f) => fmtPct(dif(f)[1]) },
  ];
};

function TaulaHtml({ titol, files, cols }: { titol: string; files: Fila[]; cols: Col[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs tabular-nums">
        <thead>
          <tr className="bg-[#2F406C] text-white">
            <th className="sticky left-0 min-w-56 bg-[#2F406C] px-2 py-2 text-left font-semibold">{titol}</th>
            {cols.map((c, i) => (
              <th key={i} className={`px-2 py-2 text-right font-semibold whitespace-nowrap ${c.fort ? "sticky right-0 bg-[#2F406C]" : ""} ${c.sep ? "border-l-8 border-white" : ""}`}>{c.titol}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {files.map((f) => {
            const total = f.style === "total";
            const fons = total ? "bg-[#E4E8F0]" : "bg-white";
            return (
              <tr key={f.key} className={`${fons} ${total || f.style === "sub" || f.style === "head" ? "font-semibold text-zinc-900" : "text-zinc-700"} ${total ? "border-t border-[#2F406C]" : "border-t border-zinc-100"}`}>
                <td className={`sticky left-0 ${fons} py-1 pr-2 ${f.style === "indent" ? "pl-6" : "pl-2"} ${f.gap ? "pt-3" : ""}`}>{f.label}</td>
                {cols.map((c, i) => (
                  <td key={i} className={`px-2 py-1 text-right whitespace-nowrap ${f.gap ? "pt-3" : ""} ${c.fort ? `sticky right-0 ${fons} font-semibold` : ""} ${c.sep ? "border-l-8 border-white" : ""}`}>
                    {f.style === "head" ? "" : c.valor(f)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Vistes({ inf }: { inf: Informe }) {
  const T = textos(inf.lang);
  const { any } = inf.op;
  const tabs = [`${T.pigCurt} ${any}`, `${T.pigCurt} ${any - 1}`, T.comparativa, T.balanc];
  const [tab, setTab] = useState(0);
  return (
    <Card>
      <div className="mb-4 flex flex-wrap gap-1 border-b border-zinc-200" role="tablist">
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
      {tab === 0 && <TaulaHtml titol={`${T.pig} ${any}`} files={inf.pig.files} cols={simples(inf.pig)} />}
      {tab === 1 && <TaulaHtml titol={`${T.pig} ${any - 1}`} files={inf.pigAnt.files} cols={simples(inf.pigAnt)} />}
      {tab === 2 && <TaulaHtml titol={T.pig} files={inf.comp.files} cols={[...parell(inf.comp, 0, T), ...parell(inf.comp, 2, T, true)]} />}
      {tab === 3 && (
        <div className="grid gap-6 2xl:grid-cols-2">
          <TaulaHtml titol={T.actiu} files={inf.actiu.files} cols={parell(inf.actiu, 0, T)} />
          <TaulaHtml titol={T.passiu} files={inf.passiu.files} cols={parell(inf.passiu, 0, T)} />
        </div>
      )}
      <p className="mt-3 text-[11px] text-zinc-500">{`${T.euros}. ${tab === 3 ? T.notaPendent : T.notaCash}`}</p>
    </Card>
  );
}
