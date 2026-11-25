"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { countryCode, countryOptions } from "@/lib/countries";
import { t as tr, type Lang, type TKey } from "@/lib/i18n";
import { cellKey, fillText, findDefault, isComputed, makeResolver, rowsOf } from "@/lib/memoria/resolve";
import type { Block, Col, FieldItem, MemoriaDoc, Row, SavedValues, TableBlock } from "@/lib/memoria/types";
import { refreshLedgerAction, saveFieldAction } from "./actions";
import { IconBalance, IconChart, IconDoc, IconDownload, IconRefresh, PageHeader, btnPrimary, btnSecondary } from "../ui";

export type View = "b2" | "b1" | "b3";

/* ------------------------------------------------------------------ */
/* Estado compartido: valores guardados + guardado con debounce        */
/* ------------------------------------------------------------------ */

type Status = "idle" | "saving" | "saved" | "error";
type Ctx = {
  doc: MemoriaDoc;
  saved: SavedValues;
  set: (key: string, value: unknown, debounce?: boolean) => void;
  R: ReturnType<typeof makeResolver>;
  field: (id: string, def?: string) => string;
  t: (k: TKey) => string;
  /** Modo «origen de les dades»: las celdas y campos llevan data-origin con su explicación. */
  info: boolean;
};
const EditorCtx = createContext<Ctx | null>(null);
const useEd = () => useContext(EditorCtx)!;

// Sin "-0,00": los ceros negativos (-0) se muestran como 0.
const fmt = (raw: number, kind: Col["kind"] = "money", v = Math.abs(raw) < 0.005 ? 0 : raw) =>
  kind === "int"
    ? v.toLocaleString("es-ES", { maximumFractionDigits: 0, useGrouping: "always" })
    : kind === "pct"
      ? `${v.toLocaleString("es-ES", { maximumFractionDigits: 2 })} %`
      : `${v.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" })} €`;

const parseNum = (s: string): number | null => {
  const t = s.replace(/[€%\s]/g, "");
  // "47.5" o "1.25" (punto sin coma y 1-2 decimales) es un decimal; "1.500" sigue siendo separador de miles.
  const x = /^-?\d+\.\d{1,2}$/.test(t) ? t : t.replace(/\./g, "").replace(",", ".");
  if (!x) return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};

export function MemoriaEditor({ doc, initialSaved, view, fetchedAt }: { doc: MemoriaDoc; initialSaved: SavedValues; view: View; fetchedAt: string }) {
  const lang = doc.lang as Lang;
  const t = useCallback((k: TKey) => tr(lang, k), [lang]);
  const [saved, setSaved] = useState<SavedValues>(initialSaved);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pending = useRef(0);

  const persist = useCallback(
    async (key: string, value: unknown) => {
      pending.current++;
      setStatus("saving");
      const res = await saveFieldAction(doc.year, key, value ?? null);
      pending.current--;
      if (!res.ok) {
        setStatus("error");
        setError(res.error ?? "");
      } else if (pending.current === 0) setStatus("saved");
    },
    [doc.year],
  );

  const set = useCallback(
    (key: string, value: unknown, debounce = false) => {
      setSaved((s) => {
        const next = { ...s };
        if (value === null || value === undefined) delete next[key];
        else next[key] = value;
        return next;
      });
      const tm = timers.current.get(key);
      if (tm) clearTimeout(tm);
      if (debounce) timers.current.set(key, setTimeout(() => persist(key, value), 700));
      else persist(key, value);
    },
    [persist],
  );

  const R = useMemo(() => makeResolver(doc, saved), [doc, saved]);
  const field = useCallback(
    (id: string, def?: string) => {
      const s = saved[id];
      if (typeof s === "string") return s;
      const d = def ?? findDefault(doc, id);
      return d ? fillText(d, doc, () => "") : "";
    },
    [saved, doc],
  );

  const form = view === "b3" ? undefined : doc.forms.find((f) => f.key === view);

  const [info, setInfo] = useState(false);

  // Filtro «només camps per omplir»: notas 1, 2 y 3 completas (la 3 es la propuesta de distribución, que se
  // completa a mano); del resto, solo Sí/No, observaciones y campos (con el título de apartado que les precede).
  const [onlyInputs, setOnlyInputs] = useState(false);
  const notes = useMemo(() => {
    if (!onlyInputs) return doc.notes;
    return doc.notes
      .map((n) => {
        if (n.num <= 3) return n;
        const blocks: Block[] = [];
        let heading: Block | null = null;
        for (const b of n.blocks) {
          if (b.t === "h") heading = b;
          else if (b.t === "yesno" || b.t === "textarea" || b.t === "fields") {
            if (heading) blocks.push(heading);
            heading = null;
            blocks.push(b);
          }
        }
        return { ...n, blocks };
      })
      .filter((n) => n.blocks.length > 0);
  }, [doc.notes, onlyInputs]);
  const pendingByNote = useMemo(() => {
    const m = new Map<number, number>();
    for (const n of doc.notes) m.set(n.num, n.blocks.filter((b) => b.t === "yesno" && typeof saved[b.id] !== "boolean").length);
    return m;
  }, [doc.notes, saved]);
  const pendingYesNo = [...pendingByNote.values()].reduce((a, b) => a + b, 0);

  return (
    <EditorCtx.Provider value={{ doc, saved, set, R, field, t, info }}>
      <div className="flex flex-col gap-5">
        <PageHeader
          icon={view === "b2" ? <IconBalance /> : view === "b1" ? <IconChart /> : <IconDoc />}
          title={form ? form.title : t("memoria")}
          description={
            <>
              {t(view === "b2" ? "balancDesc" : view === "b1" ? "pigDesc" : "memoriaDesc")} <span className="font-medium text-zinc-700">{doc.company}</span> · {t("fiscalYear")} {doc.year} · {t("comparative")} {doc.year - 1}
            </>
          }
          actions={
            <div className="flex flex-col items-end gap-1.5">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <a href={`/api/export/pdf?any=${doc.year}&part=${view}`} className={btnSecondary} title={t("exportTitle")}>
                  <IconDownload /> {t("exportPdf")} {form?.number ?? "805-B3"}
                </a>
                <a href={`/api/export/pdf?any=${doc.year}&part=all`} className={btnSecondary} title={t("exportTitle")}>
                  <IconDownload /> {t("exportPdfAll")}
                </a>
                <a href={`/api/export/xml?any=${doc.year}&part=${view}`} className={btnPrimary} title={t("exportTitle")}>
                  <IconDownload /> {t("exportXml")} ({form?.number.replace("-", "") ?? "805B3"})
                </a>
              </div>
              <RefreshButton year={doc.year} fetchedAt={fetchedAt} />
              <SaveStatus status={status} error={error} />
            </div>
          }
        />

        <div className="sticky top-0 z-10 -mx-1 flex flex-col gap-2 rounded-xl border border-zinc-200 bg-white/95 px-4 py-2.5 shadow-sm backdrop-blur">
          {view === "b3" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex overflow-hidden rounded-md border border-zinc-300" role="group" title={t("viewInputsTitle")}>
                  {([false, true] as const).map((v) => (
                    <button
                      key={String(v)}
                      type="button"
                      aria-pressed={onlyInputs === v}
                      onClick={() => setOnlyInputs(v)}
                      className={`px-3 py-1 text-xs font-semibold ${onlyInputs === v ? "bg-indigo-600 text-white" : "bg-white text-zinc-600 hover:bg-zinc-50"}`}
                    >
                      {t(v ? "viewInputs" : "viewAll")}
                    </button>
                  ))}
                </div>
                <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${pendingYesNo ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200" : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"}`}>
                  {pendingYesNo ? tr(lang, "pendingYesNo", { n: pendingYesNo }) : t("allAnswered")}
                </span>
              </div>
              <nav className="flex flex-wrap gap-1">
                {notes.map((n) => (
                  <a key={n.num} href={`#nota-${n.num}`} className="relative rounded-md px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-indigo-50 hover:text-indigo-700" title={pendingByNote.get(n.num) ? `${n.title} · ${t("pendingInNote")}` : n.title}>
                    {t("note")} {n.num}
                    {pendingByNote.get(n.num) ? <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-amber-500" aria-label={t("pendingInNote")} /> : null}
                  </a>
                ))}
              </nav>
            </>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Legend />
            <button
              type="button"
              aria-pressed={info}
              title={t("infoModeTitle")}
              onClick={() => setInfo((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ${info ? "bg-indigo-600 text-white ring-indigo-600" : "bg-white text-zinc-600 ring-zinc-300 hover:bg-zinc-50"}`}
            >
              <span aria-hidden className={`flex h-3.5 w-3.5 items-center justify-center rounded-full font-serif text-[10px] leading-none italic ${info ? "bg-white text-indigo-700" : "bg-zinc-500 text-white"}`}>
                i
              </span>
              {t("infoMode")}
            </button>
          </div>
          {info && <p className="text-[11px] text-indigo-700">{t("infoHint")}</p>}
        </div>

        {info && <InfoTip />}
        <article
          className={`flex flex-col gap-8 rounded-xl border border-zinc-200 bg-white px-5 py-7 text-[14px] leading-relaxed text-zinc-800 shadow-sm md:px-10 ${info ? "[&_[data-origin]]:cursor-help [&_[data-origin]:hover]:bg-indigo-100/70 [&_[data-origin]:hover]:outline-1 [&_[data-origin]:hover]:outline-indigo-400" : ""}`}
        >
          {/* Cabecera oficial del Govern d'Andorra (como en el Excel y en el depósito de cuentas). */}
          <div className="relative flex flex-col gap-2 border-b border-zinc-300 pb-4 font-serif text-zinc-900">
            <p className="text-right text-sm sm:absolute sm:top-0 sm:right-0">
              Número: <span className="text-2xl font-bold text-red-600">{form?.number ?? "805-B3"}</span>
            </p>
            <div className="flex flex-col items-center text-center">
              <Image src="/escut-andorra.png" alt="Escut d’Andorra" width={42} height={46} priority />
              <p className="mt-1 text-base font-bold">Govern d’Andorra</p>
              <p className="text-xl font-bold">{form?.title ?? t("memoria")}</p>
              <p className="text-xs">{t("abbreviated")}</p>
            </div>
          </div>
          {form ? (
            <section className="flex flex-col gap-4">
              {form.blocks.map((b, i) => (
                <BlockView key={i} block={b} />
              ))}
            </section>
          ) : (
            notes.map((n) => (
              <section key={n.num} id={`nota-${n.num}`} className="flex scroll-mt-36 flex-col gap-4">
                <h2 className="flex items-center gap-2 border-b border-zinc-200 pb-1.5 text-base font-bold text-zinc-900">
                  <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-xs font-bold text-white">{n.num}</span>
                  {n.title}
                </h2>
                {n.blocks.map((b, i) => (
                  <BlockView key={i} block={b} />
                ))}
              </section>
            ))
          )}
        </article>
      </div>
    </EditorCtx.Provider>
  );
}

function RefreshButton({ year, fetchedAt }: { year: number; fetchedAt: string }) {
  const { t } = useEd();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const when = new Date(fetchedAt).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="flex items-center gap-2 text-xs text-zinc-500">
      <span>
        {t("bcData")} {when}
      </span>
      <button
        type="button"
        disabled={pending}
        title={t("refreshTitle")}
        onClick={() =>
          start(async () => {
            setErr(null);
            const r = await refreshLedgerAction(year);
            if (!r.ok) setErr(r.error ?? "Error");
            else router.refresh();
          })
        }
        className={btnSecondary}
      >
        <IconRefresh className={pending ? "animate-spin" : ""} />
        {pending ? t("refreshing") : t("refresh")}
      </button>
      {err && <span className="text-red-700 dark:text-red-400">{err}</span>}
    </div>
  );
}

function SaveStatus({ status, error }: { status: Status; error: string | null }) {
  const { t } = useEd();
  const map: Record<Status, [string, string]> = {
    idle: [t("autosave"), "text-zinc-500"],
    saving: [t("saving"), "text-zinc-500"],
    saved: [t("saved"), "text-emerald-700 dark:text-emerald-400"],
    error: [`${t("saveError")}: ${error}`, "text-red-700 dark:text-red-400"],
  };
  const [text, cls] = map[status];
  return (
    <span className={`text-xs ${cls}`} role="status">
      {text}
    </span>
  );
}

function Legend() {
  const { t } = useEd();
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
      <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-indigo-50 align-middle ring-1 ring-indigo-300" />{t("legendBc")}</span>
      <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-amber-100 align-middle ring-1 ring-amber-300 dark:bg-amber-950 dark:ring-amber-800" />{t("legendAdjusted")}</span>
      <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-white align-middle ring-1 ring-zinc-300 dark:bg-zinc-900 dark:ring-zinc-700" />{t("legendManual")}</span>
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Modo «origen de les dades»                                          */
/* ------------------------------------------------------------------ */

/**
 * Ficha que sigue al ratón con el data-origin del elemento que hay debajo.
 * Tiene su propio estado para no volver a pintar toda la memoria en cada movimiento.
 */
function InfoTip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-origin]");
      setTip(el?.dataset.origin ? { text: el.dataset.origin, x: e.clientX, y: e.clientY } : null);
    };
    const hide = () => setTip(null);
    document.addEventListener("mousemove", onMove);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("mousemove", onMove);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);
  if (!tip) return null;
  // Se coloca hacia el lado con más espacio para no salirse de la pantalla.
  const left = tip.x > window.innerWidth / 2;
  const up = tip.y > window.innerHeight * 0.6;
  const [first, ...rest] = tip.text.split("\n");
  return (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-50 max-w-sm rounded-lg border border-indigo-200 bg-white px-3 py-2 font-sans text-xs leading-snug text-zinc-700 shadow-xl"
      style={{ left: left ? tip.x - 14 : tip.x + 16, top: up ? tip.y - 12 : tip.y + 16, transform: `translate(${left ? "-100%" : "0"}, ${up ? "-100%" : "0"})` }}
    >
      <p className="mb-1 font-semibold text-zinc-900">{first}</p>
      {rest.map((l, i) => (
        <p key={i} className={l.startsWith("•") ? "pl-2" : ""}>
          {l}
        </p>
      ))}
    </div>
  );
}

const rowName = (saved: SavedValues, tb: TableBlock, row: Row) => {
  const s = saved[`${tb.id}.${row.key}.__label`];
  return (typeof s === "string" && s) || row.label;
};

/** Explicación del origen de una celda de tabla (primera línea: qué celda es). */
function cellOrigin(ed: Ctx, tb: TableBlock, row: Row, col: Col): string {
  const { saved, R, t } = ed;
  const head = [tb.title, rowName(saved, tb, row), col.label].filter(Boolean).join(" · ");
  const lines: string[] = [head];
  const labelOf = (k: string) => {
    const r = rowsOf(tb, saved).find((x) => x.key === k);
    return r ? `• ${rowName(saved, tb, r)}` : `• ${k}`;
  };

  if (col.kind === "text" || col.kind === "country") return [head, t("infoManual")].join("\n");
  if (isComputed(tb, row, col.key)) {
    if (row.key === tb.totalRow) lines.push(t("infoTotal"));
    else if (row.sumOf) lines.push(`${t("infoSumRows")}:`, ...row.sumOf.map(labelOf));
    else if (row.formula) {
      const f = row.formula;
      const keys = f.op === "sum" ? f.terms.map((k) => k.replace(/^-/, "")) : [f.a, f.op === "sub" ? f.b : f.rate];
      lines.push(`${t("infoFormula")}:`, ...keys.map(labelOf));
    } else if (col.sumOf) lines.push(`${t("infoSumCols")}:`, ...col.sumOf.map((k) => `• ${tb.cols.find((c) => c.key === k)?.label ?? k}`));
    return lines.join("\n");
  }

  const cell = row.cells?.[col.key];
  const original = cell?.v;
  const overridden = typeof saved[cellKey(tb.id, row.key, col.key)] === "number";
  if (tb.derive && typeof original !== "number") {
    lines.push(`${t("infoDerive")}:`, ...tb.derive.map((id) => `• ${R.tables.get(id)?.title ?? id}`));
  } else if (!row.manual && typeof original === "number") {
    lines.push(t("infoLedger"));
    const src = cell?.src ?? row.src;
    if (src) lines.push(`${t("accounts")}: ${src}`);
    if (cell?.how) lines.push(`${t("infoCalc")}: ${cell.how}`);
  } else {
    lines.push(t("infoManual"));
    if (row.src) lines.push(`${t("accounts")}: ${row.src}`);
  }
  if (overridden) {
    const bc = typeof original === "number" ? original : tb.derive ? null : 0;
    lines.push(bc === null ? t("legendAdjusted") : `${t("infoAdjusted")}: ${fmt(bc, col.kind)}`);
  }
  return lines.join("\n");
}

/** Explicación del origen de un campo de texto (Company Information o manual). */
function fieldOrigin(ed: Ctx, label: string | undefined, id: string, def: string | undefined, src: string | undefined): string {
  const { saved, t } = ed;
  const head = label ?? "";
  if (!src) return [head, t("infoManual")].filter(Boolean).join("\n");
  const lines = [head, t("infoCompanyPage"), `${t("infoField")}: ${src}`];
  const s = saved[id];
  if (typeof s === "string" && s !== (def ?? "")) lines.push(`${t("infoEdited")}: ${def || t("infoEmpty")}`);
  return lines.filter(Boolean).join("\n");
}

/* ------------------------------------------------------------------ */
/* Bloques                                                             */
/* ------------------------------------------------------------------ */

function BlockView({ block: b }: { block: Block }) {
  const ed = useEd();
  const { doc, field } = ed;
  const fill = (x: string) => fillText(x, doc, (id) => field(id));
  switch (b.t) {
    case "h":
      return <h3 className="mt-2 text-sm font-bold text-zinc-900">{b.text}</h3>;
    case "p":
      return <p className={b.style === "italic" ? "italic" : b.style === "bold" ? "font-semibold" : b.style === "muted" ? "font-sans text-sm text-amber-800 dark:text-amber-300" : ""}>{fill(b.text)}</p>;
    case "bullets":
      return <ul className="ml-6 list-disc space-y-1">{b.items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
    case "numbered":
      return <ol className="ml-10 list-decimal space-y-1">{b.items.map((x, i) => <li key={i}>{x}</li>)}</ol>;
    case "static":
      return (
        <table className="ml-4 w-full max-w-md text-sm">
          <thead><tr>{b.head.map((h, i) => <th key={i} className={`pb-1 font-normal italic ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
          <tbody>{b.rows.map((r, i) => <tr key={i} className="border-t border-dotted border-zinc-300 dark:border-zinc-700">{r.map((c, j) => <td key={j} className={`py-0.5 ${j ? "text-right" : ""}`}>{c}</td>)}</tr>)}</tbody>
        </table>
      );
    case "yesno":
      return <YesNo block={b} />;
    case "fields":
      return <Fields title={b.title} items={b.items} />;
    case "textarea":
      return (
        <div className="flex flex-col gap-1" data-origin={ed.info ? fieldOrigin(ed, [b.num, b.label].filter(Boolean).join(" "), b.id, b.def, undefined) : undefined}>
          {b.label && <p className="font-semibold">{b.num && <span className="mr-1">{b.num}</span>}{b.label}</p>}
          <TextInput id={b.id} def={b.def} multiline />
        </div>
      );
    case "table":
      return <TableView t={b} />;
  }
}

function TextInput({ id, def, multiline, label }: { id: string; def?: string; multiline?: boolean; label?: string }) {
  const { set, field } = useEd();
  const value = field(id, def);
  const cls = "w-full rounded border border-zinc-300 bg-white px-2 py-1 font-sans text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";
  return multiline ? (
    <textarea aria-label={label} className={`${cls} min-h-[4.5rem] [field-sizing:content]`} value={value} onChange={(e) => set(id, e.target.value, true)} />
  ) : (
    <input aria-label={label} className={cls} value={value} onChange={(e) => set(id, e.target.value, true)} />
  );
}

function Fields({ title, items }: { title?: string; items: FieldItem[] }) {
  const ed = useEd();
  return (
    <div className="flex flex-col gap-2">
      {title && <p className="font-semibold">{title}</p>}
      <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        {items.map((f) => (
          <label
            key={f.id}
            className={`flex flex-col gap-1 rounded ${f.wide ? "sm:col-span-2" : ""}`}
            data-origin={ed.info ? fieldOrigin(ed, f.label, f.id, f.def, f.src) : undefined}
          >
            <span className="text-sm">{f.label}</span>
            <TextInput id={f.id} def={f.def} multiline={f.multiline} label={f.label} />
          </label>
        ))}
      </div>
    </div>
  );
}

/** Sí/No: sin marcar por defecto; un clic marca y otro clic sobre la misma opción la desmarca. */
function YesNo({ block: b }: { block: Extract<Block, { t: "yesno" }> }) {
  const { saved, set, t, info } = useEd();
  const value = typeof saved[b.id] === "boolean" ? (saved[b.id] as boolean) : null;
  const btn = (on: boolean, label: string) => (
    <button
      type="button"
      onClick={() => set(b.id, value === on ? null : on)}
      aria-pressed={value === on}
      className={`px-3.5 py-1 text-xs font-semibold ${value === on ? "bg-indigo-600 text-white" : "bg-white text-zinc-600 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
    >
      {label}
    </button>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 rounded sm:flex-row sm:items-start sm:justify-between sm:gap-6" data-origin={info ? `${[b.num, b.label].filter(Boolean).join(" ")}\n${t("infoManual")}` : undefined}>
        <p>{b.num && <span className="mr-1 font-semibold">{b.num}</span>}{b.label}</p>
        <div className={`inline-flex shrink-0 self-start overflow-hidden rounded-md border ${value === null ? "border-amber-400 dark:border-amber-700" : "border-zinc-300 dark:border-zinc-700"}`} role="group" aria-label={b.label}>
          {btn(true, t("yes"))}
          <span className="w-px bg-zinc-300 dark:bg-zinc-700" />
          {btn(false, t("no"))}
        </div>
      </div>
      {b.amount && value === true && (
        <label className="flex items-center gap-2 text-sm">
          {b.amount.label}:
          <NumberInput valueKey={b.amount.id} />
        </label>
      )}
      {b.detail && (
        <div className="flex flex-col gap-1 pl-4">
          <span className="text-sm text-zinc-600 dark:text-zinc-400">{b.detail.label}</span>
          <TextInput id={b.detail.id} def={b.detail.def} multiline label={b.detail.label} />
        </div>
      )}
    </div>
  );
}

function NumberInput({ valueKey }: { valueKey: string }) {
  const { saved, set } = useEd();
  const v = typeof saved[valueKey] === "number" ? (saved[valueKey] as number) : 0;
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="w-40 rounded border border-zinc-300 bg-white px-2 py-0.5 text-right font-sans text-sm tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
      value={draft ?? fmt(v)}
      onFocus={() => setDraft(v ? String(v).replace(".", ",") : "")}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null) set(valueKey, parseNum(draft));
        setDraft(null);
      }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Tablas                                                              */
/* ------------------------------------------------------------------ */

function TableView({ t: tb }: { t: TableBlock }) {
  const { saved, set, R, t } = useEd();
  const rows = rowsOf(tb, saved);
  const added = Array.isArray(saved[`${tb.id}.__rows`]) ? (saved[`${tb.id}.__rows`] as string[]) : [];
  const hasNotes = tb.rows.some((r) => r.note);

  const addRow = () => set(`${tb.id}.__rows`, [...added, `x${Date.now().toString(36)}`]);
  const removeRow = (key: string) => {
    set(`${tb.id}.__rows`, added.filter((k) => k !== key));
    set(`${tb.id}.${key}.__label`, null);
    for (const c of tb.cols) set(cellKey(tb.id, key, c.key), null);
  };

  let check: string | null = null;
  if (tb.check) {
    const parts = tb.check.equals.split(".");
    const [tid, rk] = [parts.slice(0, -1).join("."), parts.at(-1)!];
    const bad = tb.cols.some((c) => Math.abs(R.num(tb.id, tb.check!.row, c.key) - R.num(tid, rk, c.key)) > 0.005);
    if (bad) check = tb.check.message;
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="overflow-x-auto rounded-lg border border-zinc-200">
        <table className="w-full min-w-[36rem] border-collapse font-sans text-[13px]">
          <thead>
            <tr className="border-b border-zinc-200 bg-zinc-50/70">
              <th className="py-2 pr-2 pl-2 text-left align-bottom text-[13px] font-semibold text-zinc-900">{tb.title}</th>
              {hasNotes && <th className="w-12 px-1 py-2 text-center align-bottom text-[10.5px] font-semibold tracking-wide text-zinc-500 uppercase">{t("notes")}</th>}
              {tb.cols.map((c) => (
                <th key={c.key} className="w-32 px-1.5 py-2 text-right align-bottom text-[10.5px] leading-tight font-semibold tracking-wide text-zinc-500 uppercase">{c.label}</th>
              ))}
              {tb.addRows && <th className="w-6" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <RowView key={row.key} tb={tb} row={row} hasNotes={hasNotes} onRemove={added.includes(row.key) ? () => removeRow(row.key) : undefined} />
            ))}
          </tbody>
        </table>
      </div>
      {tb.addRows && (
        <button type="button" onClick={addRow} className="self-start text-xs font-medium text-indigo-600 hover:text-indigo-800">
          {t("addRow")}
        </button>
      )}
      {check && <p className="font-sans text-xs font-medium text-red-700 dark:text-red-400">⚠ {check}</p>}
    </div>
  );
}

function RowView({ tb, row, hasNotes, onRemove }: { tb: TableBlock; row: Row; hasNotes: boolean; onRemove?: () => void }) {
  const ed = useEd();
  const { saved, set, t } = ed;
  const strong = row.style === "total" || row.style === "subtotal" || row.style === "header";
  const savedLabel = saved[`${tb.id}.${row.key}.__label`];
  return (
    <tr className={`border-b border-zinc-100 ${row.style === "total" ? "border-t border-t-zinc-300 bg-zinc-50/70" : row.style === "subtotal" ? "bg-zinc-50/40" : ""}`}>
      <td className={`py-1.5 pr-2 pl-2 text-zinc-800 ${strong ? "font-semibold" : row.style === "header2" ? "font-medium" : ""} ${row.style === "indent" ? "pl-5" : ""}`} title={row.src ? `${t("accounts")}: ${row.src}` : undefined}>
        {row.labelInput ? (
          <input
            className="w-full min-w-40 rounded border border-zinc-300 bg-white px-1.5 py-0.5 dark:border-zinc-700 dark:bg-zinc-950"
            placeholder={t("description")}
            value={typeof savedLabel === "string" ? savedLabel : row.label === "De ..." ? "" : row.label}
            onChange={(e) => set(`${tb.id}.${row.key}.__label`, e.target.value, true)}
          />
        ) : (
          row.label
        )}
      </td>
      {hasNotes && <td className="px-1 text-center text-xs text-zinc-500">{row.note}</td>}
      {tb.cols.map((c) => (
        <td key={c.key} className="px-1 py-0.5 text-right" data-origin={ed.info && row.style !== "header" ? cellOrigin(ed, tb, row, c) : undefined}>
          <CellView tb={tb} row={row} col={c} />
        </td>
      ))}
      {tb.addRows && (
        <td className="text-center">
          {onRemove && (
            <button type="button" onClick={onRemove} className="text-zinc-400 hover:text-red-600" aria-label={t("removeRow")} title={t("removeRow")}>
              ×
            </button>
          )}
        </td>
      )}
    </tr>
  );
}

/**
 * País (ISO 3166) en desplegable «Nom (CODI)», como en e-tràmits. Se guarda el código.
 * Un país escrito antes como texto («Espanya») se muestra ya convertido a su código.
 */
const noopSubscribe = () => () => {};

function CountrySelect({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const { doc, t } = useEd();
  // Los nombres salen de Intl y pueden variar entre Node y el navegador: la lista se pinta solo en el cliente.
  const client = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const all = useMemo(() => countryOptions(doc.lang), [doc.lang]);
  const code = countryCode(value);
  const options = client ? all : all.filter((o) => o.code === code);
  const unknown = code && !all.some((o) => o.code === code);
  return (
    <select
      className="w-full min-w-40 rounded border border-zinc-300 bg-white px-1 py-0.5 text-left"
      value={code}
      onChange={(e) => onChange(e.target.value)}
      aria-label={t("country")}
    >
      <option value="">—</option>
      {unknown && <option value={code}>{code}</option>}
      {options.map((o) => (
        <option key={o.code} value={o.code} suppressHydrationWarning>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function CellView({ tb, row, col }: { tb: TableBlock; row: Row; col: Col }) {
  const { saved, set, R, t, info } = useEd();
  const key = cellKey(tb.id, row.key, col.key);
  const [draft, setDraft] = useState<string | null>(null);

  if (row.style === "header") return null;

  if (col.kind === "country") return <CountrySelect value={R.text(tb.id, row.key, col.key)} onChange={(v) => set(key, v || null)} />;

  if (col.kind === "text") {
    return (
      <input
        className="w-full min-w-28 rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-left dark:border-zinc-700 dark:bg-zinc-950"
        value={R.text(tb.id, row.key, col.key)}
        onChange={(e) => set(key, e.target.value, true)}
      />
    );
  }

  const value = R.num(tb.id, row.key, col.key);
  if (isComputed(tb, row, col.key)) {
    return <span className={`tabular-nums ${row.style === "total" || row.style === "subtotal" ? "font-semibold" : ""}`}>{fmt(value, col.kind)}</span>;
  }

  const overridden = typeof saved[key] === "number";
  const original = row.cells?.[col.key]?.v;
  const fromBc = !row.manual && (typeof original === "number" || Boolean(tb.derive));
  const tone = overridden
    ? "bg-amber-50 ring-amber-300 dark:bg-amber-950 dark:ring-amber-800"
    : fromBc
      ? "bg-indigo-50/60 ring-indigo-200"
      : "bg-white ring-zinc-300 dark:bg-zinc-950 dark:ring-zinc-700";
  const src = row.cells?.[col.key]?.src ?? row.src;
  const title = [src && `${t("origin")}: ${src}`, overridden && typeof original === "number" && `${t("computedValue")}: ${fmt(original, col.kind)}`].filter(Boolean).join("\n");

  return (
    <span className="relative inline-flex w-full items-center justify-end">
      <input
        className={`w-full rounded px-1.5 py-0.5 text-right tabular-nums ring-1 outline-none focus:ring-2 focus:ring-indigo-500 ${tone}`}
        title={(!info && title) || undefined}
        value={draft ?? (value || overridden || fromBc ? fmt(value, col.kind) : "")}
        onFocus={(e) => {
          setDraft(value ? String(value).replace(".", ",") : "");
          e.currentTarget.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => {
          const cancelled = e.currentTarget.dataset.cancel === "1";
          delete e.currentTarget.dataset.cancel;
          if (draft !== null && !cancelled) {
            const n = parseNum(draft);
            const calc = typeof original === "number" ? original : null;
            // Si coincide con el valor calculado (o se deja vacío), se elimina el ajuste.
            if (n === null || (calc !== null && Math.abs(n - calc) < 0.005)) set(key, null);
            else if (n !== value || overridden) set(key, n);
          }
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.currentTarget.dataset.cancel = "1";
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
      {overridden && (
        <button type="button" onClick={() => set(key, null)} className="absolute -right-4 text-xs text-amber-700 hover:text-amber-900 dark:text-amber-400" title={t("resetToBc")} aria-label={t("resetToBc")}>
          ↺
        </button>
      )}
    </span>
  );
}
