"use client";

import { useState } from "react";
import { COLOR, fesGrafic } from "@/lib/informes/grafic";
import type { Informe } from "@/lib/informes/informe";
import { canvi, canviInd, eur0, textosResum, valorInd, type Serie } from "@/lib/informes/resum";

const TO = { 1: "text-emerald-700", "-1": "text-red-700", 0: "text-zinc-500" } as const;
const th = "px-2 py-2 font-semibold";

function Grafic({ titol, tipus, serie, etiquetes, anys }: { titol: string; tipus: "barres" | "linies"; serie: Serie; etiquetes: string[]; anys: [number, number] }) {
  const [i, setI] = useState<number | null>(null);
  const g = fesGrafic(tipus, serie, etiquetes, 380, 190, 10);
  const files = i === null ? [] : ([[anys[0], COLOR.act, serie.act[i]], [anys[1], COLOR.ant, serie.ant[i]]] as const).filter((x) => x[2] !== undefined && x[2] !== null);
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-sm font-semibold text-zinc-900">{titol}</figcaption>
      <div className="relative">
        <svg viewBox={`0 0 ${g.w} ${g.h}`} className="h-auto w-full" role="img" aria-label={`${titol}, ${anys[0]} / ${anys[1]}`} onMouseLeave={() => setI(null)}>
          {g.formes.map((f, k) =>
            f.t === "linia" ? (
              <line key={k} x1={f.x1} y1={f.y1} x2={f.x2} y2={f.y2} stroke={f.stroke} strokeWidth={f.w} />
            ) : f.t === "punt" ? (
              <circle key={k} cx={f.x} cy={f.y} r={f.r} fill={f.fill} />
            ) : f.t === "path" ? (
              <path key={k} d={f.d} fill={f.fill ?? "none"} stroke={f.stroke} strokeWidth={f.w} strokeLinejoin="round" strokeLinecap="round" />
            ) : (
              <text key={k} x={f.x} y={f.y} textAnchor={f.ancora} fontSize={10} fill={COLOR.text}>
                {f.text}
              </text>
            ),
          )}
          {g.centres.map((c, k) => (
            <rect key={k} x={c - g.pas / 2} y={0} width={g.pas} height={g.h} fill={k === i ? "#3B5BA9" : "transparent"} fillOpacity={0.07} onMouseEnter={() => setI(k)} />
          ))}
        </svg>
        {i !== null && files.length > 0 && (
          <div
            className="pointer-events-none absolute top-0 z-[1] rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-xs whitespace-nowrap text-zinc-800 shadow-md"
            style={g.centres[i] > g.w / 2 ? { right: `${100 - ((g.centres[i] - g.pas / 2) / g.w) * 100}%` } : { left: `${((g.centres[i] + g.pas / 2) / g.w) * 100}%` }}
          >
            <p className="font-semibold">{etiquetes[i]}</p>
            {files.map(([any, color, v]) => (
              <p key={any} className="flex items-center gap-1.5 tabular-nums">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: color }} />
                {any}: {eur0(v!)}
              </p>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}

export function ResumVista({ inf }: { inf: Informe }) {
  const r = inf.resum;
  const T = textosResum(inf);
  const { any } = inf.op;
  return (
    <div className="space-y-6">
      <div>
        <p className="mb-2 text-sm font-semibold text-zinc-900">{T.acumulat}</p>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {r.xifres.map((x) => {
            const c = canvi(x);
            return (
              <div key={x.key} className="rounded-lg border border-zinc-200 px-3 py-2.5">
                <dt className="text-xs text-zinc-600">{x.nom}</dt>
                <dd>
                  <p className="mt-0.5 text-xl font-semibold text-[#2F406C]">{eur0(x.act)}</p>
                  <p className={`text-xs ${c ? TO[c.to] : "text-zinc-500"}`}>{c ? `${c.signe > 0 ? "▲ " : c.signe < 0 ? "▼ " : ""}${c.text}` : "—"}</p>
                  <p className="text-[11px] text-zinc-500">{`${x.refAnt}: ${eur0(x.ant)}`}</p>
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
      <div>
        <div className="mb-2 flex justify-end gap-4 text-xs text-zinc-600">
          {([[any, COLOR.act], [any - 1, COLOR.ant]] as const).map(([y, c]) => (
            <span key={y} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: c }} />
              {y}
            </span>
          ))}
        </div>
        <div className="grid gap-6 lg:grid-cols-3">
          <Grafic titol={T.vendes} tipus="barres" serie={r.vendes} etiquetes={r.etiquetes.pig} anys={[any, any - 1]} />
          <Grafic titol={T.resultat} tipus="barres" serie={r.resultat} etiquetes={r.etiquetes.pig} anys={[any, any - 1]} />
          <Grafic titol={T.tresoreria} tipus="linies" serie={r.tresoreria} etiquetes={r.etiquetes.mesos} anys={[any, any - 1]} />
        </div>
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-zinc-900">{T.canvis}</h3>
          <p className="mb-2 text-xs text-zinc-500">{T.canvisSub}</p>
          {r.comptes.length ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="bg-[#2F406C] text-right text-white">
                    <th className={`${th} text-left`}>{T.compte}</th>
                    <th className={th}>{any}</th>
                    <th className={th}>{any - 1}</th>
                    <th className={th}>{T.efecte}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.comptes.map((c) => {
                    const d = c.ingres ? c.act - c.ant : c.ant - c.act;
                    return (
                      <tr key={c.acc} className="border-t border-zinc-100 text-right text-zinc-700">
                        <td className="px-2 py-1.5 text-left">
                          {c.nom || c.acc}
                          <span className="block text-[11px] text-zinc-500">{`${c.acc} · ${c.ingres ? T.ingres : T.despesa}`}</span>
                        </td>
                        <td className="px-2 whitespace-nowrap">{eur0(c.act)}</td>
                        <td className="px-2 whitespace-nowrap">{eur0(c.ant)}</td>
                        <td className={`px-2 whitespace-nowrap ${TO[d > 0 ? 1 : -1]}`}>{`${d > 0 ? "+" : ""}${eur0(d)} · ${d > 0 ? T.millora : T.empitjora}`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-zinc-500">{r.xifres[0].ant === null ? T.senseAnt : T.senseCanvis}</p>
          )}
          {r.notaComptes && <p className="mt-2 text-xs text-amber-800">{r.notaComptes}</p>}
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-zinc-900">{T.indicadors}</h3>
          <p className="mb-2 text-xs text-zinc-500">{T.notaEbitda}</p>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs tabular-nums">
              <thead>
                <tr className="bg-[#2F406C] text-right text-white">
                  <th className={`${th} text-left`}>{T.indicador}</th>
                  <th className={th}>{any}</th>
                  <th className={th}>{T.anterior}</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {r.indicadors.map((i) => {
                  const c = canviInd(i);
                  return (
                    <tr key={i.key} className="border-t border-zinc-100 text-right text-zinc-700">
                      <td className="px-2 py-1.5 text-left">
                        <span className="font-medium text-zinc-900">{i.nom}</span>
                        <span className="block text-[11px] text-zinc-500">{i.explica}</span>
                      </td>
                      <td className="px-2 font-semibold whitespace-nowrap text-zinc-900">{valorInd(i, i.act)}</td>
                      <td className="px-2 whitespace-nowrap">{valorInd(i, i.ant)}</td>
                      <td className={`px-2 whitespace-nowrap ${TO[c]}`}>{c > 0 ? T.millora : c < 0 ? T.empitjora : i.ant === null ? "—" : T.similar}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
