"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { setLangAction } from "@/app/_informe/actions";
import { t as ti, type Lang, type TKey } from "@/lib/i18n";
import { mesos, tr } from "@/lib/informes/informe";
import { tancaTrimestre, toca, type Enviament, type InformeSegRow } from "@/lib/informes/seguiment";

type SortKey = "name" | "nrt" | "tipus" | number;
type Tri = "all" | "yes" | "no";

const MESOS = Array.from({ length: 12 }, (_, i) => i + 1);
const URL_API = "/api/informes-mensuales/seguiment";
const fdate = (iso: string) => new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const camp = "rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-xs text-zinc-800 shadow-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";
const filtre = (actiu: boolean) => `rounded border px-0.5 py-0.5 text-[11px] font-normal normal-case ${actiu ? "border-indigo-400 bg-indigo-50 text-indigo-800" : "border-zinc-300 bg-white text-zinc-600"}`;

async function crida<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const j = await res.json();
  if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
  return j;
}
const envia = <T,>(body: object) => crida<T>(URL_API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const missatge = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Listado de seguimiento: todas las empresas con los informes enviados al cliente, una columna por mes. */
export function SeguimentInformes({ year, anyActual, lang }: { year: number; anyActual: number; lang: Lang }) {
  const t = tr(lang);
  const ts = (k: TKey, vars?: Record<string, string | number>) => ti(lang, k, vars);
  const router = useRouter();
  const [canviant, start] = useTransition();
  const [rows, setRows] = useState<InformeSegRow[] | null>(null);
  const [error, setError] = useState("");
  const [bcError, setBcError] = useState("");
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [tipus, setTipus] = useState<"all" | Enviament>("all");
  const [estat, setEstat] = useState<Record<number, Tri>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError("");
      try {
        const j = await crida<{ rows: InformeSegRow[]; bcError?: string }>(`${URL_API}?any=${year}${refresh ? "&refresh=1" : ""}`);
        setRows(j.rows);
        setBcError(j.bcError || "");
      } catch (e) {
        setError(missatge(e));
      } finally {
        setLoading(false);
      }
    },
    [year],
  );
  useEffect(() => void load(), [load]);

  const canvia = (key: string, f: (r: InformeSegRow) => InformeSegRow) => setRows((rs) => rs && rs.map((r) => (r.key === key ? f(r) : r)));
  const marca = async (row: InformeSegRow, mes: number) => {
    setBusy(`${row.key}|${mes}`);
    setError("");
    try {
      const { data } = await envia<{ data: string | null }>({ key: row.key, any: year, mes, on: !row.enviats[mes] });
      canvia(row.key, (r) => {
        const enviats = { ...r.enviats };
        if (data) enviats[mes] = data;
        else delete enviats[mes];
        return { ...r, enviats };
      });
    } catch (e) {
      setError(missatge(e));
    } finally {
      setBusy(null);
    }
  };
  const posaTipus = async (row: InformeSegRow, nou: Enviament) => {
    setBusy(`${row.key}|tipus`);
    setError("");
    try {
      await envia({ key: row.key, tipus: nou });
      canvia(row.key, (r) => ({ ...r, tipus: nou }));
    } catch (e) {
      setError(missatge(e));
    } finally {
      setBusy(null);
    }
  };

  // Con solo empresas trimestrales, desaparecen las columnas de los meses que no cierran trimestre
  const cols = useMemo(() => (tipus === "trimestral" ? MESOS.filter(tancaTrimestre) : MESOS), [tipus]);

  const shown = useMemo(() => {
    const nq = norm(q.trim());
    const list = (rows ?? []).filter(
      (r) =>
        (!nq || norm(r.name).includes(nq) || norm(r.nrt).includes(nq)) &&
        (tipus === "all" || r.tipus === tipus) &&
        // El estado es el del mes de la columna; una empresa trimestral no cuenta en los meses que no le tocan
        cols.every((m) => (estat[m] ?? "all") === "all" || (toca(r.tipus, m) && (estat[m] === "yes") === Boolean(r.enviats[m]))),
    );
    const val = (r: InformeSegRow) => (sort.key === "name" ? norm(r.name) : sort.key === "nrt" ? norm(r.nrt) : sort.key === "tipus" ? r.tipus : toca(r.tipus, sort.key) ? r.enviats[sort.key] || "" : "");
    return list.sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      // Los vacíos (sin NRT, sin marcar) siempre al final
      if (!va !== !vb) return va ? -1 : 1;
      return va.localeCompare(vb, "ca") * sort.dir || norm(a.name).localeCompare(norm(b.name), "ca");
    });
  }, [rows, q, sort, tipus, estat, cols]);

  const header = (key: SortKey, label: string) => (
    <button
      type="button"
      onClick={() => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : 1 }))}
      className="inline-flex items-center gap-0.5 font-semibold tracking-wide text-zinc-600 uppercase hover:text-indigo-700"
    >
      {label}
      <span className={`text-[10px] ${sort.key === key ? "text-indigo-600" : "text-zinc-300"}`}>{sort.key === key && sort.dir === -1 ? "▼" : "▲"}</span>
    </button>
  );
  const anys = Array.from({ length: 6 }, (_, i) => anyActual - i);
  if (!anys.includes(year)) anys.push(year);
  const mensual = t("Mensual", "Mensual");
  const trimestral = t("Trimestral", "Trimestral");
  const buit = (text: string) => (
    <tr>
      <td colSpan={3 + cols.length} className="px-3 py-8 text-center text-sm text-zinc-500">
        {text}
      </td>
    </tr>
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-zinc-500">
        {t(
          "Marca el mes quan l’informe s’hagi enviat al client. A les empreses trimestrals només hi ha març, juny, setembre i desembre.",
          "Marca el mes cuando el informe se haya enviado al cliente. En las empresas trimestrales solo hay marzo, junio, septiembre y diciembre.",
        )}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={ts("segSearch")}
          aria-label={ts("segSearch")}
          className="w-72 max-w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
        />
        {rows && <span className="text-xs text-zinc-500">{ts("segCount", { n: shown.length, total: rows.length })}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-zinc-500">
            {t("Exercici", "Ejercicio")}
            <select className={camp} value={year} disabled={canviant} onChange={(e) => start(() => router.push(`/informes-mensuales/seguiment?any=${e.target.value}`))}>
              {anys.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </label>
          <select
            className={camp}
            aria-label={t("Idioma", "Idioma")}
            value={lang}
            disabled={canviant}
            onChange={(e) =>
              start(async () => {
                await setLangAction(e.target.value);
                router.refresh();
              })
            }
          >
            <option value="ca">Català</option>
            <option value="es">Español</option>
          </select>
          <button type="button" disabled={loading} onClick={() => load(true)} className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50">
            {ts("segRefreshNrt")}
          </button>
        </div>
      </div>

      {error && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {bcError && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{ts("segBcError", { e: bcError })}</p>}

      <div className="max-h-[75vh] overflow-auto rounded-xl border border-zinc-200 bg-white shadow-sm">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-[1] bg-zinc-50 text-[11px] shadow-[0_1px_0_#e4e4e7]">
            <tr className="border-b border-zinc-200">
              <th className="min-w-40 px-3 py-2 text-left align-top">{header("name", ts("segCompany"))}</th>
              <th className="px-2 py-2 text-left align-top">{header("nrt", "NRT")}</th>
              <th className="px-2 py-2 text-left align-top">
                <div className="flex flex-col items-start gap-1">
                  {header("tipus", t("Enviament", "Envío"))}
                  <select aria-label={t("Filtrar per enviament", "Filtrar por envío")} value={tipus} onChange={(e) => setTipus(e.target.value as "all" | Enviament)} className={filtre(tipus !== "all")}>
                    <option value="all">{ts("segAll")}</option>
                    <option value="mensual">{mensual}</option>
                    <option value="trimestral">{trimestral}</option>
                  </select>
                </div>
              </th>
              {cols.map((m) => {
                const nom = mesos(lang)[m - 1];
                const v = estat[m] ?? "all";
                return (
                  <th key={m} className="px-0.5 py-2 text-center align-top" title={`${nom} ${year}`}>
                    <div className="flex flex-col items-center gap-1">
                      {header(m, nom.slice(0, 3))}
                      <select aria-label={`${t("Filtrar per estat", "Filtrar por estado")}: ${nom}`} value={v} onChange={(e) => setEstat((f) => ({ ...f, [m]: e.target.value as Tri }))} className={`w-14 cursor-pointer appearance-none text-center ${filtre(v !== "all")}`}>
                        <option value="all">{ts("segAll")}</option>
                        <option value="yes">{t("Fet", "Hecho")}</option>
                        <option value="no">{t("No fet", "No hecho")}</option>
                      </select>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {!rows && buit(loading ? ts("segLoading") : "")}
            {rows && shown.length === 0 && buit(ts("segNone"))}
            {shown.map((r) => (
              <tr key={r.key} className={r.current ? "bg-indigo-50/40" : "hover:bg-zinc-50/60"}>
                <td className="px-3 py-1.5">
                  <span className="font-medium text-zinc-900">{r.name}</span>
                  {r.sinBc && <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">{ts("segSinBc")}</span>}
                  {r.current && <span className="ml-2 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">{ts("segActive")}</span>}
                </td>
                <td className="px-2 py-1.5 font-mono text-xs whitespace-nowrap text-zinc-600">{r.nrt}</td>
                <td className="px-2 py-1.5">
                  <select
                    aria-label={`${t("Enviament", "Envío")}: ${r.name}`}
                    value={r.tipus}
                    disabled={busy !== null}
                    onChange={(e) => posaTipus(r, e.target.value as Enviament)}
                    className={`rounded border border-zinc-300 bg-white px-1 py-0.5 text-xs text-zinc-700 ${busy === `${r.key}|tipus` ? "animate-pulse" : ""}`}
                  >
                    <option value="mensual">{mensual}</option>
                    <option value="trimestral">{trimestral}</option>
                  </select>
                </td>
                {cols.map((m) => {
                  const d = r.enviats[m];
                  return (
                    <td key={m} className="px-0.5 py-1.5 text-center">
                      {toca(r.tipus, m) && (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => marca(r, m)}
                          title={d ? ts("segMarked", { d: fdate(d) }) : `${mesos(lang)[m - 1]} ${year}`}
                          aria-pressed={Boolean(d)}
                          aria-label={`${mesos(lang)[m - 1]}: ${r.name}`}
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-md border text-sm transition ${
                            d ? "border-emerald-500 bg-emerald-500 text-white" : "border-zinc-300 bg-white text-transparent hover:border-emerald-400"
                          } ${busy === `${r.key}|${m}` ? "animate-pulse" : ""}`}
                        >
                          ✓
                        </button>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
