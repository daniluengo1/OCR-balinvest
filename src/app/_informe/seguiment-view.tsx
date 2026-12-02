"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { t as tr, type Lang, type TKey } from "@/lib/i18n";
import { SEG_STATUSES, type SegRow, type SegStatus } from "@/lib/memoria/seguiment";

type SortKey = "name" | "nrt" | SegStatus;
type Tri = "all" | "yes" | "no";

const LABEL: Record<SegStatus, TKey> = { generada: "segGenerada", validada: "segValidada", enviada: "segEnviada", presentada: "segPresentada" };
// Qué significa cada estado (se ve al pasar el ratón por la columna)
const HINT: Record<SegStatus, TKey> = { generada: "segHintGenerada", validada: "segHintValidada", enviada: "segHintEnviada", presentada: "segHintPresentada" };
const fdate = (iso?: string) => (iso ? new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Listado de seguimiento: todas las empresas con el estado de sus comptes anuals del ejercicio. */
export function SeguimentView({ year, lang }: { year: number; lang: Lang }) {
  const t = useCallback((k: TKey, vars?: Record<string, string | number>) => tr(lang, k, vars), [lang]);
  const [rows, setRows] = useState<SegRow[] | null>(null);
  const [error, setError] = useState("");
  const [bcError, setBcError] = useState("");
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [filters, setFilters] = useState<Record<SegStatus, Tri>>({ generada: "all", validada: "all", enviada: "all", presentada: "all" });
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/seguiment?any=${year}${refresh ? "&refresh=1" : ""}`, { cache: "no-store" });
        const j = await res.json();
        if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
        setRows(j.rows);
        setBcError(j.bcError || "");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [year],
  );

  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  const toggle = async (row: SegRow, status: SegStatus) => {
    const on = !row[status];
    setBusy(`${row.key}|${status}`);
    try {
      const res = await fetch("/api/seguiment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ any: year, key: row.key, status, on }),
      });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
      setRows((rs) => rs && rs.map((r) => (r.key === row.key ? { ...r, ...Object.fromEntries(SEG_STATUSES.map((s) => [s, j.row[s]])) } : r)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const shown = useMemo(() => {
    if (!rows) return [];
    const nq = norm(q.trim());
    const list = rows.filter(
      (r) =>
        (!nq || norm(r.name).includes(nq) || norm(r.nrt).includes(nq)) &&
        SEG_STATUSES.every((s) => filters[s] === "all" || (filters[s] === "yes") === Boolean(r[s])),
    );
    const val = (r: SegRow) => (sort.key === "name" ? norm(r.name) : sort.key === "nrt" ? norm(r.nrt) : r[sort.key] || "");
    return list.sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      // Los vacíos (sin NRT, sin marcar) siempre al final
      if (!va !== !vb) return va ? -1 : 1;
      return va.localeCompare(vb, "ca") * sort.dir || norm(a.name).localeCompare(norm(b.name), "ca");
    });
  }, [rows, q, sort, filters]);

  const header = (key: SortKey, label: string, className = "") => (
    <button
      type="button"
      onClick={() => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : 1 }))}
      className={`inline-flex items-center gap-1 font-semibold tracking-wide text-zinc-600 uppercase hover:text-indigo-700 ${className}`}
    >
      {label}
      <span className={`text-[10px] ${sort.key === key ? "text-indigo-600" : "text-zinc-300"}`}>{sort.key === key && sort.dir === -1 ? "▼" : "▲"}</span>
    </button>
  );

  const counts = useMemo(() => Object.fromEntries(SEG_STATUSES.map((s) => [s, rows?.filter((r) => r[s]).length ?? 0])) as Record<SegStatus, number>, [rows]);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-bold text-zinc-900">{t("segTitle")}</h1>
        <p className="mt-1 text-sm text-zinc-500">{t("segIntro", { any: year })}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("segSearch")}
          className="w-72 max-w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
        />
        {rows && (
          <span className="text-xs text-zinc-500">
            {t("segCount", { n: shown.length, total: rows.length })} · {SEG_STATUSES.map((s) => `${t(LABEL[s])} ${counts[s]}`).join(" · ")}
          </span>
        )}
        <button
          type="button"
          disabled={loading}
          onClick={() => load(true)}
          className="ml-auto rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
        >
          {t("segRefreshNrt")}
        </button>
      </div>

      {error && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {bcError && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{t("segBcError", { e: bcError })}</p>}

      <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white shadow-sm">
        <table className="w-full min-w-[50rem] border-collapse text-sm">
          <thead className="bg-zinc-50 text-[11px]">
            <tr className="border-b border-zinc-200">
              <th className="px-3 py-2 text-left">{header("name", t("segCompany"))}</th>
              <th className="w-40 px-3 py-2 text-left">{header("nrt", "NRT")}</th>
              {SEG_STATUSES.map((s) => (
                <th key={s} className="w-32 px-2 py-2 text-center align-top" title={t(HINT[s])}>
                  <div className="flex flex-col items-center gap-1 cursor-help">
                    {header(s, t(LABEL[s]))}
                    <select
                      value={filters[s]}
                      onChange={(e) => setFilters((f) => ({ ...f, [s]: e.target.value as Tri }))}
                      className={`rounded border px-1 py-0.5 text-[11px] font-normal normal-case ${filters[s] === "all" ? "border-zinc-300 bg-white text-zinc-600" : "border-indigo-400 bg-indigo-50 text-indigo-800"}`}
                    >
                      <option value="all">{t("segAll")}</option>
                      <option value="yes">{t("segYes")}</option>
                      <option value="no">{t("segNo")}</option>
                    </select>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {!rows && (
              <tr>
                <td colSpan={2 + SEG_STATUSES.length} className="px-3 py-8 text-center text-sm text-zinc-500">
                  {loading ? t("segLoading") : ""}
                </td>
              </tr>
            )}
            {rows && shown.length === 0 && (
              <tr>
                <td colSpan={2 + SEG_STATUSES.length} className="px-3 py-8 text-center text-sm text-zinc-500">
                  {t("segNone")}
                </td>
              </tr>
            )}
            {shown.map((r) => (
              <tr key={r.key} className={r.current ? "bg-indigo-50/40" : "hover:bg-zinc-50/60"}>
                <td className="px-3 py-1.5">
                  <span className="font-medium text-zinc-900">{r.name}</span>
                  {r.sinBc && <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">{t("segSinBc")}</span>}
                  {r.current && <span className="ml-2 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">{t("segActive")}</span>}
                </td>
                <td className="px-3 py-1.5 font-mono text-xs text-zinc-600">{r.nrt}</td>
                {SEG_STATUSES.map((s) => (
                  <td key={s} className="px-2 py-1.5 text-center">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => toggle(r, s)}
                      title={r[s] ? t("segMarked", { d: fdate(r[s]) }) : t(HINT[s])}
                      aria-pressed={Boolean(r[s])}
                      aria-label={`${t(LABEL[s])}: ${r.name}`}
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-md border text-sm transition ${
                        r[s] ? "border-emerald-500 bg-emerald-500 text-white" : "border-zinc-300 bg-white text-transparent hover:border-emerald-400"
                      } ${busy === `${r.key}|${s}` ? "animate-pulse" : ""}`}
                    >
                      ✓
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
