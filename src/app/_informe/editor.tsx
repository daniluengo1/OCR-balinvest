"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { flushPending, registerFlush } from "./pending";
import { Fragment, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { countryCode, countryOptions } from "@/lib/countries";
import { t as tr, type Lang, type TKey } from "@/lib/i18n";
import { EXCEL_INFO, applyChanges, excelCompanyInfo, excelEntries, excelSlot, planExcelImport, removeChanges, type ExcelCell, type ExcelCompany } from "@/lib/memoria/excel-import";
import { cellKey, fillText, findDefault, hiddenRows, textareaDef, isComputed, makeResolver, noteKey, noteOf, rowsOf } from "@/lib/memoria/resolve";
import { activeTemplate, parseBody, secKey, sectionStates, templateChanges, type SectionState } from "@/lib/memoria/sections";
import type { Block, Col, FieldItem, MemoriaDoc, Row, SavedValues, SectionsBlock, TableBlock } from "@/lib/memoria/types";
import { readXlsx, type XSheets } from "@/lib/memoria/xlsx-read";
import { loadExcelSlotAction, refreshLedgerAction, reloadReportAction, saveFieldAction, saveFieldsAction } from "./actions";
import { excelCompanySavedAction, registerExcelCompanyAction, saveTempCompanyAction } from "./sin-bc-actions";
import { SIN_BC_EXCEL, notifySinBcChanged, takePendingExcel } from "./sin-bc-select";
import { TEMP_SLOT } from "@/lib/memoria/sin-bc";
import { IconBalance, IconChart, IconDoc, IconDownload, IconMail, IconRefresh, IconUpload, PageHeader, btnPrimary, btnSecondary } from "../ui";

export type View = "b2" | "b1" | "b3";
/** De dónde salen los datos: Business Central o, en una empresa sin BC, solo del Excel importado. */
export type Source = { kind: "bc" } | { kind: "excel"; slot: string };

/* ------------------------------------------------------------------ */
/* Estado compartido: valores guardados + guardado con debounce        */
/* ------------------------------------------------------------------ */

type Status = "idle" | "saving" | "saved" | "error";
type Ctx = {
  doc: MemoriaDoc;
  saved: SavedValues;
  set: (key: string, value: unknown, debounce?: boolean) => void;
  /** Varios valores de golpe (importación de Excel). */
  /** slot: en una empresa sin BC, guardar en la empresa del Excel importado (y abrirla). */
  setMany: (entries: [string, unknown][], slot?: string, base?: SavedValues, reload?: boolean) => void;
  source: Source;
  R: ReturnType<typeof makeResolver>;
  /** Resolver sin los importes del Excel (para mostrar el valor de BC). */
  Rbc: ReturnType<typeof makeResolver>;
  /** Celdas importadas del Excel que aún tienen su importe: clave → importe. */
  xl: Map<string, number>;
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
    ? v.toLocaleString("es-ES", { maximumFractionDigits: 2, useGrouping: "always" })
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

export function MemoriaEditor({ doc, initialSaved, view, fetchedAt, source = { kind: "bc" }, sourceId }: { doc: MemoriaDoc; initialSaved: SavedValues; view: View; fetchedAt: string; source?: Source; sourceId?: string }) {
  const lang = doc.lang as Lang;
  const t = useCallback((k: TKey) => tr(lang, k), [lang]);
  const [saved, setSaved] = useState<SavedValues>(initialSaved);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Lo último tecleado que aún espera para enviarse a guardar.
  const waiting = useRef(new Map<string, unknown>());
  const pending = useRef(0);
  // Next conserva las páginas ya visitadas (B1, B2, B3): cuando el servidor manda valores nuevos
  // (p. ej. tras importar un Excel desde otra página), se toman, salvo que haya cambios por guardar.
  const [prevInitial, setPrevInitial] = useState(initialSaved);
  if (initialSaved !== prevInitial) {
    setPrevInitial(initialSaved);
    if (pending.current === 0 && timers.current.size === 0) setSaved(initialSaved);
  }

  const persist = useCallback(
    async (key: string, value: unknown) => {
      pending.current++;
      setStatus("saving");
      const res = await saveFieldAction(doc.year, key, value ?? null, sourceId);
      pending.current--;
      if (!res.ok) {
        setStatus("error");
        setError(res.error ?? "");
      } else if (pending.current === 0) setStatus("saved");
    },
    [doc.year, sourceId],
  );

  // Envía a guardar ya lo que esperaba: al salir de la página o antes de cambiar de empresa,
  // para que nada se pierda ni acabe guardado en otra empresa.
  const flush = useCallback(async () => {
    const jobs = [...waiting.current].map(([key, value]) => {
      clearTimeout(timers.current.get(key));
      timers.current.delete(key);
      return persist(key, value);
    });
    waiting.current.clear();
    await Promise.all(jobs);
    // Y se espera a los guardados que ya estaban en curso (como mucho 5 s).
    for (let i = 0; i < 100 && pending.current > 0; i++) await new Promise((r) => setTimeout(r, 50));
  }, [persist]);
  useEffect(() => {
    const off = registerFlush(flush);
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!waiting.current.size && !pending.current) return;
      flush();
      e.preventDefault(); // el navegador pregunta antes de cerrar o recargar con cambios sin guardar
    };
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      off();
      flush();
    };
  }, [flush]);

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
      if (debounce) {
        waiting.current.set(key, value);
        timers.current.set(
          key,
          setTimeout(() => {
            timers.current.delete(key);
            waiting.current.delete(key);
            persist(key, value);
          }, 700),
        );
      } else {
        timers.current.delete(key);
        waiting.current.delete(key);
        persist(key, value);
      }
    },
    [persist],
  );

  const setMany = useCallback(
    (entries: [string, unknown][], slot?: string, base?: SavedValues, reload = slot !== undefined) => {
      if (!entries.length) return;
      setSaved((s) => {
        const next = { ...(base ?? s) };
        for (const [k, v] of entries) {
          if (v === null || v === undefined) delete next[k];
          else next[k] = v;
        }
        return next;
      });
      (async () => {
        pending.current++;
        setStatus("saving");
        const res = await saveFieldsAction(doc.year, entries, slot, sourceId);
        pending.current--;
        if (!res.ok) {
          setStatus("error");
          setError(res.error ?? "");
        } else if (pending.current === 0) setStatus("saved");
        // Importación del Excel: se vuelve a cargar para que B1, B2 y B3 (y, en una empresa sin BC,
        // la cabecera y la nota 1) tomen los importes nuevos.
        if (res.ok && reload) await reloadReportAction();
      })();
    },
    [doc.year, sourceId],
  );

  const R = useMemo(() => makeResolver(doc, saved), [doc, saved]);
  const xl = useMemo(() => new Map(excelEntries(saved).filter(([k, v]) => saved[k] === v)), [saved]);
  const Rbc = useMemo(() => {
    if (!xl.size) return R;
    const base = { ...saved };
    for (const k of xl.keys()) delete base[k];
    return makeResolver(doc, base);
  }, [doc, saved, xl, R]);
  const field = useCallback(
    (id: string, def?: string) => {
      const s = saved[id];
      if (typeof s === "string") return s;
      const d = def ?? findDefault(doc, id, saved);
      return d ? fillText(d, doc, () => "") : "";
    },
    [saved, doc],
  );

  const form = view === "b3" ? undefined : doc.forms.find((f) => f.key === view);
  // Descuadres del balance y la PiG: se avisan arriba en todas las pantallas y antes de descargar el PDF o el XML o de enviarlos por correo.
  const issues = useMemo(
    () => doc.forms.flatMap((f) => f.blocks).flatMap((b) => (b.t === "table" ? (checkIssue(b, R, doc.lang as Lang) ?? []) : [])),
    [doc, R],
  );
  const unmappedWarns = useMemo(
    () =>
      Array.from(
        new Set(
          doc.forms
            .flatMap((f) => f.blocks)
            .filter((b): b is Extract<Block, { t: "p" }> => b.t === "p" && b.style === "muted" && b.text.startsWith("⚠"))
            .map((b) => b.text),
        ),
      ),
    [doc],
  );
  const [blocked, setBlocked] = useState<(() => void) | null>(null);
  const ifBalanced = (go: () => void) => (issues.length ? setBlocked(() => go) : go());
  const guard = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!issues.length) return;
    e.preventDefault();
    const url = e.currentTarget.href;
    setBlocked(() => () => window.location.assign(url));
  };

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
    <EditorCtx.Provider value={{ doc, saved, set, setMany, source, R, Rbc, xl, field, t, info }}>
      <div className="flex flex-col gap-5">
        <PageHeader
          icon={view === "b2" ? <IconBalance /> : view === "b1" ? <IconChart /> : <IconDoc />}
          title={form ? form.title : t("memoria")}
          description={
            <>
              {t(((view === "b2" ? "balancDesc" : view === "b1" ? "pigDesc" : "memoriaDesc") + (source.kind === "excel" ? "Xl" : "")) as TKey)} <span className="font-medium text-zinc-700">{doc.company}</span> · {t("fiscalYear")} {doc.year} · {t("comparative")} {doc.year - 1}
            </>
          }
          actions={
            <div className="flex flex-col items-end gap-1.5">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <a href={`/api/export/pdf?any=${doc.year}&part=${view}`} onClick={guard} className={btnSecondary} title={t("exportTitle")}>
                  <IconDownload /> {t("exportPdf")} {form?.number ?? "805-B3"}
                </a>
                <a href={`/api/export/pdf?any=${doc.year}&part=all`} onClick={guard} className={btnSecondary} title={t("exportTitle")}>
                  <IconDownload /> {t("exportPdfAll")}
                </a>
                <a href={`/api/export/xml?any=${doc.year}&part=${view}`} onClick={guard} className={btnPrimary} title={t("exportTitle")}>
                  <IconDownload /> {t("exportXml")} ({form?.number.replace("-", "") ?? "805B3"})
                </a>
                <MailButton view={view} formNumber={form?.number ?? "805-B3"} before={ifBalanced} />
              </div>
              {source.kind === "bc" ? <RefreshButton year={doc.year} fetchedAt={fetchedAt} /> : <ExcelImport prominent />}
              <SaveStatus status={status} error={error} />
            </div>
          }
        />

        <SinBcBanner />
        <TempCompanyBanner />

        {issues.length > 0 && (
          <div role="alert" className="flex items-start gap-3 rounded-xl border-2 border-red-500 bg-red-50 px-4 py-3 font-sans text-red-900">
            <span className="text-2xl leading-none" aria-hidden>
              ⚠
            </span>
            <div className="flex flex-col gap-1">
              <p className="text-base font-bold">{t("checkBanner")}</p>
              {issues.map((m) => (
                <p key={m} className="text-sm font-medium">
                  {m}
                </p>
              ))}
              {unmappedWarns.map((w) => (
                <p key={w} className="text-xs font-normal opacity-90 pt-1">
                  {w}
                </p>
              ))}
            </div>
          </div>
        )}
        {blocked && (
          <Modal
            title={t("exportBlockedTitle")}
            onClose={() => setBlocked(null)}
            footer={
              <>
                <button
                  type="button"
                  className={btnSecondary}
                  onClick={() => {
                    const go = blocked;
                    setBlocked(null);
                    go();
                  }}
                >
                  {t("exportAnyway")}
                </button>
                <button type="button" className={btnPrimary} onClick={() => setBlocked(null)}>
                  {t("exportBlockedBack")}
                </button>
              </>
            }
          >
            <div role="alert" className="flex flex-col gap-2 rounded-lg border-2 border-red-500 bg-red-50 px-4 py-3 text-red-900">
              {issues.map((m) => (
                <p key={m} className="text-sm font-semibold">
                  ⚠ {m}
                </p>
              ))}
            </div>
            <p>{t("exportBlockedText")}</p>
          </Modal>
        )}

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
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Legend />
              {source.kind === "bc" && <ExcelImport />}
            </div>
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
        <div aria-hidden className="h-12" />
        <BackToTop />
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

/**
 * Botón «volver arriba»: aparece al bajar por la página, abajo a la izquierda del contenido
 * (pegado a la columna del informe, así no tapa la barra lateral).
 */
function BackToTop() {
  const { t } = useEd();
  // Lo que se ha desplazado: la ventana o, en apps con la página dentro de un contenedor con scroll, ese contenedor.
  const [target, setTarget] = useState<Window | HTMLElement | null>(null);
  useEffect(() => {
    const onScroll = (e: Event) => {
      const el = e.target instanceof HTMLElement ? e.target : window;
      // Scrolls pequeños (tablas, cuadros de texto, listas) no cuentan.
      if (el instanceof HTMLElement && el.clientHeight < window.innerHeight * 0.6) return;
      const top = el instanceof HTMLElement ? el.scrollTop : window.scrollY;
      setTarget(top > 300 ? el : null);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    // Si la página ya estaba desplazada al cargar (p. ej. al volver atrás), se muestra sin esperar a otro scroll.
    const raf = requestAnimationFrame(() => window.scrollY > 300 && setTarget(window));
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, []);
  if (!target) return null;
  return (
    <button
      type="button"
      aria-label={t("backToTop")}
      title={t("backToTop")}
      onClick={() => target.scrollTo({ top: 0, behavior: "smooth" })}
      className="fixed right-4 bottom-4 z-20 flex h-10 w-10 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg ring-1 ring-indigo-700/20 hover:bg-indigo-700"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 19V5M5 12l7-7 7 7" />
      </svg>
    </button>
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
  const { t, xl } = useEd();
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
      <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-indigo-50 align-middle ring-1 ring-indigo-300" />{t("legendBc")}</span>
      <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-amber-100 align-middle ring-1 ring-amber-300 dark:bg-amber-950 dark:ring-amber-800" />{t("legendAdjusted")}</span>
      <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-white align-middle ring-1 ring-zinc-300 dark:bg-zinc-900 dark:ring-zinc-700" />{t("legendManual")}</span>
      {xl.size > 0 && <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-emerald-50 align-middle ring-1 ring-emerald-400" />{t("legendExcel")}</span>}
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
  const excel = ed.xl.get(cellKey(tb.id, row.key, col.key));
  if (excel !== undefined) {
    lines.push(`${t("infoExcel")}: ${fmt(excel, col.kind)}${ed.source.kind === "bc" ? ` · BC: ${fmt(ed.Rbc.num(tb.id, row.key, col.key), col.kind)}` : ""}`);
  } else if (overridden) {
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
      if (b.editable) return <EditableParagraph text={b.text} />;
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
        <div className="flex flex-col gap-1" data-origin={ed.info ? fieldOrigin(ed, [b.num, b.label].filter(Boolean).join(" "), b.id, textareaDef(b, ed.saved), undefined) : undefined}>
          {b.label && <p className="font-semibold">{b.num && <span className="mr-1">{b.num}</span>}{b.label}</p>}
          <TextInput id={b.id} def={textareaDef(b, ed.saved)} multiline />
        </div>
      );
    case "table":
      return <TableView t={b} />;
    case "sections":
      return <SectionsView b={b} />;
  }
}

/** Párrafo con campos editables en línea («Nom o raó social: [____]»). Se guardan en el mismo campo
 *  que en la nota 1, así que el cambio sale también allí, en el PDF y en el XML. */
function EditableParagraph({ text }: { text: string }) {
  const { doc, field, set } = useEd();
  const parts = text.split(/(\{[a-z0-9_]+\.[a-z0-9_.]+\})/gi);
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {parts.map((part, i) => {
        const m = part.match(/^\{([a-z0-9_]+\.[a-z0-9_.]+)\}$/i);
        if (!m) return part ? <span key={i}>{fillText(part, doc, (id) => field(id))}</span> : null;
        const id = m[1];
        const value = field(id);
        return (
          <input
            key={i}
            aria-label={part}
            value={value}
            onChange={(e) => set(id, e.target.value, true)}
            size={Math.max(12, value.length + 2)}
            className="max-w-full rounded border border-zinc-300 bg-white px-2 py-0.5 font-sans text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
          />
        );
      })}
    </p>
  );
}

function TextInput({ id, def, multiline, label, disabled }: { id: string; def?: string; multiline?: boolean; label?: string; disabled?: boolean }) {
  const { set, field } = useEd();
  const value = field(id, def);
  // Bloqueado (detalle de un Sí/No que está en No): se ve el texto que iría, en gris y sin poder editarlo.
  const look = disabled
    ? "cursor-not-allowed border-zinc-200 bg-zinc-100 text-zinc-400"
    : "border-zinc-300 bg-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";
  const cls = `w-full rounded border px-2 py-1 font-sans text-sm outline-none ${look}`;
  return multiline ? (
    <textarea aria-label={label} disabled={disabled} className={`${cls} min-h-[4.5rem] [field-sizing:content]`} value={value} onChange={(e) => set(id, e.target.value, true)} />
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
      {b.detail && (() => {
        // Detalle «En cas afirmatiu»: fuera del Sí se ve bloqueado, para que se note que ahí va texto.
        const locked = Boolean(b.detail.onlyYes) && value !== true;
        return (
          <div className="flex flex-col gap-1 pl-4" title={locked ? t("onlyYesHint") : undefined}>
            <span className={`text-sm ${locked ? "text-zinc-400 dark:text-zinc-600" : "text-zinc-600 dark:text-zinc-400"}`}>
              {b.detail.label}
              {locked && <span className="ml-2 text-xs italic">{t("onlyYesHint")}</span>}
            </span>
            <TextInput id={b.detail.id} def={b.detail.def} multiline label={b.detail.label} disabled={locked} />
          </div>
        );
      })()}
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

/** Comprobación de una tabla que no se cumple (p. ej. el balance no cuadra): mensaje con el ejercicio y la diferencia. */
function checkIssue(tb: TableBlock, R: ReturnType<typeof makeResolver>, lang: Lang): string | null {
  if (!tb.check) return null;
  const parts = tb.check.equals.split(".");
  const [tid, rk] = [parts.slice(0, -1).join("."), parts.at(-1)!];
  // Se dice qué columna (ejercicio) no cuadra y por cuánto: a veces solo falla el comparativo por céntimos
  const bad = tb.cols
    .map((c) => ({ c, a: R.num(tb.id, tb.check!.row, c.key), b: R.num(tid, rk, c.key) }))
    .filter((x) => Math.abs(x.a - x.b) > 0.005)
    .map((x) => tr(lang, "checkDiff", { col: x.c.label, a: fmt(x.a), b: fmt(x.b), d: fmt(Math.abs(x.a - x.b)) }));
  return bad.length ? `${tb.check.message} ${bad.join(" · ")}` : null;
}

function TableView({ t: tb }: { t: TableBlock }) {
  const { saved, set, R, t, doc } = useEd();
  const rows = rowsOf(tb, saved);
  const added = Array.isArray(saved[`${tb.id}.__rows`]) ? (saved[`${tb.id}.__rows`] as string[]) : [];
  const hasNotes = tb.rows.some((r) => r.note);

  const hidden = hiddenRows(tb, saved);
  const addRow = () => set(`${tb.id}.__rows`, [...added, `x${Date.now().toString(36)}`]);
  // Filas añadidas: se borran. Filas de la plantilla o de BC (tablas lista): se quitan de la lista
  // (sin perder lo escrito) y se pueden recuperar con «Tornar a mostrar les files tretes».
  const removeRow = (key: string) => {
    if (!added.includes(key)) return set(`${tb.id}.__hide`, [...hidden, key]);
    set(`${tb.id}.__rows`, added.filter((k) => k !== key));
    set(`${tb.id}.${key}.__label`, null);
    for (const c of tb.cols) set(cellKey(tb.id, key, c.key), null);
  };
  const removable = (row: Row) => tb.addRows && row.key !== tb.totalRow && !row.sumOf && !row.formula && row.style !== "header";

  const check = checkIssue(tb, R, doc.lang as Lang);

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
              <RowView key={row.key} tb={tb} row={row} hasNotes={hasNotes} onRemove={removable(row) ? () => removeRow(row.key) : undefined} />
            ))}
          </tbody>
        </table>
      </div>
      {tb.addRows && (
        <div className="flex flex-wrap gap-4">
          <button type="button" onClick={addRow} className="text-xs font-medium text-indigo-600 hover:text-indigo-800">
            {t("addRow")}
          </button>
          {hidden.length > 0 && (
            <button type="button" onClick={() => set(`${tb.id}.__hide`, null)} className="text-xs font-medium text-zinc-500 hover:text-indigo-700">
              {tr(doc.lang as Lang, "restoreRows", { n: hidden.length })}
            </button>
          )}
        </div>
      )}
      {check && (
        <p role="alert" className="rounded-lg border-2 border-red-500 bg-red-50 px-3 py-2.5 font-sans text-sm font-semibold text-red-800">
          ⚠ {check}
        </p>
      )}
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
        {/* En las tablas lista (12.1.1, 14.3.1, 14.5.1…) el nombre de cualquier línea se puede cambiar. */}
        {row.labelInput || onRemove ? (
          <input
            className="w-full min-w-40 rounded border border-zinc-300 bg-white px-1.5 py-0.5 dark:border-zinc-700 dark:bg-zinc-950"
            placeholder={t("description")}
            value={typeof savedLabel === "string" ? savedLabel : row.label === "De ..." ? "" : row.label}
            onChange={(e) => set(`${tb.id}.${row.key}.__label`, e.target.value, true)}
          />
        ) : (
          rowName(saved, tb, row)
        )}
      </td>
      {hasNotes && (
        <td className="px-1 text-center text-xs text-zinc-500">
          {/* Nota de la memoria a la que remite la línea: editable (y la trae el Excel de PiG / Balanç). */}
          {row.style === "header" ? null : (
            <input
              aria-label={t("notes")}
              className="w-10 rounded border border-transparent bg-transparent px-1 py-0.5 text-center outline-none hover:border-zinc-300 focus:border-indigo-500 focus:bg-white"
              value={noteOf(saved, tb.id, row)}
              onChange={(e) => set(noteKey(tb.id, row.key), e.target.value === (row.note ?? "") ? null : e.target.value, true)}
            />
          )}
        </td>
      )}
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
  const { saved, set, R, Rbc, xl, t, info, source } = useEd();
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
  const fromExcel = xl.has(key);
  const bcValue = fromExcel ? Rbc.num(tb.id, row.key, col.key) : 0;
  const tone = fromExcel
    ? "bg-emerald-50 ring-emerald-400"
    : overridden
    ? "bg-amber-50 ring-amber-300 dark:bg-amber-950 dark:ring-amber-800"
    : fromBc
      ? "bg-indigo-50/60 ring-indigo-200"
      : "bg-white ring-zinc-300 dark:bg-zinc-950 dark:ring-zinc-700";
  const src = row.cells?.[col.key]?.src ?? row.src;
  const title = fromExcel
    ? `${t("infoExcel")}: ${fmt(value, col.kind)}${source.kind === "bc" ? `\nBC: ${fmt(bcValue, col.kind)}` : ""}`
    : [src && `${t("origin")}: ${src}`, overridden && typeof original === "number" && `${t("computedValue")}: ${fmt(original, col.kind)}`].filter(Boolean).join("\n");

  return (
    <span className="flex w-full flex-col items-end">
      <span className="relative flex w-full items-center">
      <input
        className={`w-full rounded py-0.5 pr-1.5 text-right tabular-nums ring-1 outline-none focus:ring-2 focus:ring-indigo-500 ${overridden ? "pl-5" : "pl-1.5"} ${tone}`}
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
      {/* Volver al valor de BC: dentro de la propia celda, a la izquierda, sin invadir la columna de al lado. */}
      {overridden && (
        <button type="button" onClick={() => set(key, null)} className={`absolute left-1.5 text-xs ${fromExcel ? "text-emerald-700 hover:text-emerald-900" : "text-amber-700 hover:text-amber-900 dark:text-amber-400"}`} title={t("resetToBc")} aria-label={t("resetToBc")}>
          ↺
        </button>
      )}
      </span>
      {/* Importe del Excel distinto del de BC: el de BC queda a la vista, solo como información. */}
      {fromExcel && source.kind === "bc" && Math.abs(bcValue - value) >= 0.005 && <span className="mt-0.5 pr-1.5 text-[10px] leading-none whitespace-nowrap text-zinc-500 tabular-nums">BC {fmt(bcValue, col.kind)}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Texto por secciones (nota 4): editar, omitir y volver a añadir      */
/* ------------------------------------------------------------------ */

function SectionsView({ b }: { b: SectionsBlock }) {
  const { saved, set, setMany, t } = useEd();
  const [editing, setEditing] = useState<string | null>(null);
  const states = sectionStates(b, saved);
  const omitted = states.filter((s) => s.off);
  const tpl = activeTemplate(b, saved).key;
  // Cambiar de plantilla sustituye el texto: si hay algo editado u omitido, se pide confirmación.
  const chooseTemplate = (key: string) => {
    if (key === tpl) return;
    if (states.some((s) => s.edited || s.off) && !confirm(t("secTplConfirm"))) return;
    setEditing(null);
    setMany(templateChanges(b, saved, key), undefined, undefined, false);
  };
  return (
    <div className="flex flex-col gap-3">
      {b.templates && b.templates.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 font-sans text-xs text-zinc-600">
          <span>{t("secTemplate")}</span>
          <div className="inline-flex overflow-hidden rounded-md border border-zinc-300" role="group" aria-label={t("secTemplate")}>
            {b.templates.map((x, i) => (
              <Fragment key={x.key}>
                {i > 0 && <span className="w-px bg-zinc-300" />}
                <button
                  type="button"
                  aria-pressed={tpl === x.key}
                  onClick={() => chooseTemplate(x.key)}
                  className={`px-3 py-1 font-semibold ${tpl === x.key ? "bg-indigo-600 text-white" : "bg-white text-zinc-600 hover:bg-zinc-100"}`}
                >
                  {x.label}
                </button>
              </Fragment>
            ))}
          </div>
        </div>
      )}
      {states
        .filter((s) => !s.off)
        .map((s) => (
          <SectionItem key={s.key} b={b} s={s} editing={editing === s.key} onEdit={(on) => setEditing(on ? s.key : null)} />
        ))}
      {omitted.length > 0 && (
        <aside className="mt-2 rounded-lg border border-dashed border-zinc-300 bg-zinc-50 px-4 py-3 font-sans text-sm">
          <p className="font-semibold text-zinc-800">
            {t("secOmitted")} ({omitted.length})
          </p>
          <p className="text-xs text-zinc-500">{t("secOmittedHint")}</p>
          <ul className="mt-2 flex flex-col divide-y divide-zinc-200">
            {omitted.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-3 py-1.5">
                <span className="text-zinc-600">{s.title}</span>
                <button type="button" onClick={() => set(secKey(b, s.key, "off"), null)} className="shrink-0 text-xs font-semibold text-indigo-600 hover:text-indigo-800">
                  {t("secReadd")}
                </button>
              </li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  );
}

function SectionItem({ b, s, editing, onEdit }: { b: SectionsBlock; s: SectionState; editing: boolean; onEdit: (on: boolean) => void }) {
  const { set, saved, t } = useEd();
  const def = activeTemplate(b, saved).items.find((x) => x.key === s.key)!;
  const linkBtn = "font-sans text-xs font-medium";
  return (
    <div className={`flex flex-col gap-2 ${editing ? "rounded-lg bg-indigo-50/50 p-3 ring-1 ring-indigo-200" : ""}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        {s.num ? (
          <h3 className="mt-2 text-sm font-bold text-zinc-900">
            {s.num}. {s.title}
          </h3>
        ) : (
          <span className="font-sans text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">{t("secIntro")}</span>
        )}
        <div className="flex items-center gap-3">
          {s.edited && (
            <>
              <span className="rounded bg-amber-50 px-1.5 py-0.5 font-sans text-[11px] text-amber-800 ring-1 ring-amber-200">{t("secEdited")}</span>
              <button
                type="button"
                className={`${linkBtn} text-zinc-500 hover:text-zinc-800`}
                onClick={() => {
                  set(secKey(b, s.key, "title"), null);
                  set(secKey(b, s.key, "text"), null);
                }}
              >
                {t("secRestore")}
              </button>
            </>
          )}
          <button type="button" className={`${linkBtn} text-indigo-600 hover:text-indigo-800`} onClick={() => onEdit(!editing)}>
            {editing ? t("secDone") : t("secEdit")}
          </button>
          {s.num && (
            <button
              type="button"
              className={`${linkBtn} text-zinc-500 hover:text-red-700`}
              title={t("secOmitTitle")}
              onClick={() => {
                set(secKey(b, s.key, "off"), true);
                onEdit(false);
              }}
            >
              {t("secOmit")}
            </button>
          )}
        </div>
      </div>
      {editing ? (
        <div className="flex flex-col gap-2 font-sans text-sm">
          {s.num && (
            <label className="flex flex-col gap-1">
              <span className="text-xs text-zinc-600">{t("secTitle")}</span>
              <input
                className="w-full rounded border border-zinc-300 bg-white px-2 py-1 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                value={s.title}
                onChange={(e) => set(secKey(b, s.key, "title"), e.target.value === def.title ? null : e.target.value, true)}
              />
            </label>
          )}
          <textarea
            aria-label={s.title || t("secIntro")}
            className="min-h-32 w-full rounded border border-zinc-300 bg-white px-2 py-1.5 leading-relaxed outline-none [field-sizing:content] focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
            value={s.body}
            onChange={(e) => set(secKey(b, s.key, "text"), e.target.value === def.body ? null : e.target.value, true)}
          />
          <p className="text-[11px] text-zinc-500">{t("secHelp")}</p>
        </div>
      ) : (
        parseBody(s.body).map((x, i) => <BlockView key={i} block={x} />)
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Importación de un Excel de notas                                    */
/* ------------------------------------------------------------------ */

function ExcelImport({ prominent = false }: { prominent?: boolean }) {
  const { doc, saved, setMany, source, t } = useEd();
  const lang = doc.lang as Lang;
  const excelMode = source.kind === "excel";
  const input = useRef<HTMLInputElement>(null);
  // base: valores de la empresa en la que se importará (en una empresa sin BC puede ser otra).
  const [file, setFile] = useState<{ name: string; sheets: XSheets; company: ExcelCompany | null; slot?: string; base: SavedValues; askSave?: boolean } | null>(null);
  const [zeros, setZeros] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const plan = useMemo(() => (file ? planExcelImport(doc, file.base, file.sheets, { zeros, estats: true }) : null), [file, zeros, doc, excelMode]);
  const info = typeof saved[EXCEL_INFO] === "string" ? (saved[EXCEL_INFO] as string) : null;

  // Excel elegido en Empresa activa › Sin empresa de BC › Nueva › importar: se procesa aquí.
  const onFileRef = useRef<(f: File) => void>(() => {});
  useEffect(() => {
    onFileRef.current = onFile;
  });
  useEffect(() => {
    if (!excelMode) return;
    const pick = () => {
      const f = takePendingExcel();
      if (f) onFileRef.current(f);
    };
    pick();
    window.addEventListener(SIN_BC_EXCEL, pick);
    return () => window.removeEventListener(SIN_BC_EXCEL, pick);
  }, [excelMode]);

  async function onFile(f: File) {
    setBusy(true);
    setErr(null);
    try {
      const sheets = readXlsx(new Uint8Array(await f.arrayBuffer()), (n) => /^(nota\s+\d+|pig|balan[cç])$/i.test(n.trim()));
      if (!Object.keys(sheets).some((n) => /^(nota|pig|balan)/i.test(n.trim())) && !excelMode) throw new Error(t("xlNothing"));
      const company = excelCompanyInfo(sheets);
      let slot: string | undefined;
      let base = saved;
      let askSave = false;
      if (excelMode) {
        // Empresa sin BC: el Excel dice qué empresa es; si es otra, se importa en la suya.
        if (!company) throw new Error(t("xlNeedCompany"));
        slot = excelSlot(company);
        // Si todavía no está guardada en la app, se pregunta si se quiere guardar.
        const st = await excelCompanySavedAction(slot, doc.year);
        if (!st.ok) throw new Error(st.error ?? "Error");
        askSave = !st.saved;
        if (askSave) base = {};
        else if (slot !== source.slot) {
          const r = await loadExcelSlotAction(doc.year, slot);
          if (!r.ok) throw new Error(r.error ?? "Error");
          base = r.saved ?? {};
        }
      }
      setZeros(true);
      setFile({ name: f.name, sheets, company, slot, base, askSave });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input ref={input} type="file" accept=".xlsx,.xlsm" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
      <button
        type="button"
        disabled={busy}
        title={t(excelMode ? "sinBcImportTitle" : "xlImportTitle")}
        onClick={() => input.current?.click()}
        className={
          prominent
            ? btnPrimary
            : "inline-flex items-center gap-1.5 rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-zinc-600 ring-1 ring-zinc-300 hover:bg-zinc-50 disabled:opacity-50"
        }
      >
        <IconUpload width={prominent ? 16 : 13} height={prominent ? 16 : 13} />
        {busy ? t("xlReading") : t("xlImport")}
      </button>
      {info && !excelMode && (
        <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800 ring-1 ring-emerald-300">
          {info}
          <button type="button" title={t("xlRemoveTitle")} className="font-semibold text-emerald-700 hover:text-red-700" onClick={() => confirm(t("xlRemoveConfirm")) && setMany(removeChanges(saved), undefined, undefined, true)}>
            {t("xlRemove")}
          </button>
        </span>
      )}
      {info && excelMode && <span className="text-xs text-zinc-500">{info}</span>}
      {err && <span className="text-xs text-red-700">{err}</span>}
      {file && plan && (
        <ExcelPreview
          name={file.name}
          plan={plan}
          zeros={zeros}
          setZeros={setZeros}
          company={excelMode ? file.company : null}
          other={excelMode && file.slot !== source.slot && Object.keys(file.base).length > 0}
          askSave={!!file.askSave}
          onCancel={() => setFile(null)}
          onApply={async (keep = true) => {
            const when = new Date().toLocaleDateString("es-ES");
            const changes = applyChanges(file.base, plan, `${file.name} · ${when} · ${plan.cells.length}`);
            if (excelMode && file.company && file.slot) {
              changes.push(["n1.nom", file.company.name]);
              if (file.company.nrt) changes.push(["n1.nrt", file.company.nrt]);
              if (keep) {
                // Se guarda en la app (lista de Empresa activa › Sin empresa de BC).
                const r = await registerExcelCompanyAction(file.slot, file.company.name, file.company.nrt);
                if (!r.ok) return setErr(r.error ?? "Error");
                setMany(changes, file.slot, file.base);
              } else {
                // Sin guardar: va a la empresa «temporal», que se vacía antes de cada importación.
                const prev = await loadExcelSlotAction(doc.year, TEMP_SLOT);
                if (!prev.ok) return setErr(prev.error ?? "Error");
                const keys = new Set(changes.map(([k]) => k));
                for (const k of Object.keys(prev.saved ?? {})) if (!keys.has(k)) changes.push([k, null]);
                setMany(changes, TEMP_SLOT, {});
              }
              notifySinBcChanged();
            } else setMany(changes, undefined, undefined, true);
            setFile(null);
          }}
          lang={lang}
          year={doc.year}
        />
      )}
    </div>
  );
}

/** Aviso al abrir una empresa sin BC que todavía no tiene datos. */
function SinBcBanner() {
  const { t, saved, source } = useEd();
  if (source.kind !== "excel" || typeof saved[EXCEL_INFO] === "string") return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-5 py-4 text-sm text-indigo-950 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="font-semibold">{t("sinBcTitle")}</p>
        <p className="text-indigo-900/80">{t("sinBcText")}</p>
      </div>
      <ExcelImport prominent />
    </div>
  );
}

/** Empresa sin BC importada sin guardar: aviso y botón para guardarla en la app. */
function TempCompanyBanner() {
  const { t, saved, source, doc } = useEd();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  if (source.kind !== "excel" || source.slot !== TEMP_SLOT || typeof saved[EXCEL_INFO] !== "string") return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 px-5 py-3 font-sans text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="font-semibold">{t("sinBcTempTitle")}</p>
        <p className="text-amber-900/80">{t("sinBcTempText")}</p>
        {err && <p className="text-red-700">{err}</p>}
      </div>
      <button
        type="button"
        disabled={pending}
        className={btnPrimary}
        onClick={() =>
          start(async () => {
            setErr(null);
            await flushPending();
            const r = await saveTempCompanyAction(doc.year);
            if (!r.ok) return setErr(r.error ?? "Error");
            notifySinBcChanged();
          })
        }
      >
        {t("sinBcTempSave")}
      </button>
    </div>
  );
}

function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  const { t } = useEd();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    // Mientras está abierta, la página de detrás no se desplaza.
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);
  // Se pinta directamente en <body>: dentro de la barra fija (con desenfoque) «fixed» se fijaría a la barra y no a la pantalla.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="app-night-portal flex max-h-[min(90vh,52rem)] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white font-sans shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-5 py-3">
          <h2 className="text-base font-semibold text-zinc-900">{title}</h2>
          <button type="button" onClick={onClose} className="text-xl leading-none text-zinc-400 hover:text-zinc-700" aria-label={t("close")}>
            ×
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-sm text-zinc-700">{children}</div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50 px-5 py-3">{footer}</div>
      </div>
    </div>,
    document.body,
  );
}

function ExcelPreview(p: {
  name: string;
  plan: ReturnType<typeof planExcelImport>;
  zeros: boolean;
  setZeros: (v: boolean) => void;
  onCancel: () => void;
  /** keep = false: empresa sin BC importada sin guardarla en la app. */
  onApply: (keep?: boolean) => void;
  /** Empresa sin BC todavía no guardada en la app: se pregunta si se guarda. */
  askSave: boolean;
  /** Empresa sin BC: la que trae el Excel. */
  company: ExcelCompany | null;
  /** La empresa del Excel ya existía y tiene datos: se importa encima de los suyos. */
  other: boolean;
  lang: Lang;
  year: number;
}) {
  const { t } = useEd();
  const lang = p.lang;
  const diffs = p.plan.cells.filter((c) => Math.abs(c.excel - c.bc) >= 0.005);
  const zeroCount = p.zeros ? p.plan.cells.filter((c) => c.excel === 0 && Math.abs(c.bc) >= 0.005).length : p.plan.zeros.length;
  const list = (cells: ExcelCell[], right: string) => (
    <div className="max-h-72 overflow-auto rounded-lg border border-zinc-200">
      <table className="w-full border-collapse text-[12px]">
        <thead className="sticky top-0 bg-zinc-50 text-left text-[10.5px] tracking-wide text-zinc-500 uppercase">
          <tr>
            <th className="px-2 py-1.5 font-semibold">{t("xlCell")}</th>
            <th className="w-28 px-2 py-1.5 text-right font-semibold">Excel</th>
            <th className="w-28 px-2 py-1.5 text-right font-semibold">{right}</th>
          </tr>
        </thead>
        <tbody>
          {cells.map((c) => (
            <tr key={c.key} className="border-t border-zinc-100">
              <td className="px-2 py-1">
                <span className="text-zinc-500">{c.title} · </span>
                {c.row} · <span className="text-zinc-500">{c.col}</span>
              </td>
              <td className="px-2 py-1 text-right font-medium text-emerald-800 tabular-nums">{fmt(c.excel)}</td>
              <td className="px-2 py-1 text-right text-zinc-500 tabular-nums">{fmt(c.bc)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <Modal
      title={tr(lang, "xlPreview", { file: p.name })}
      onClose={p.onCancel}
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={p.onCancel}>
            {t("xlCancel")}
          </button>
          {p.askSave ? (
            <>
              <button type="button" className={btnSecondary} disabled={!p.plan.cells.length} onClick={() => p.onApply(false)}>
                {t("sinBcApplyTemp")}
              </button>
              <button type="button" className={btnPrimary} disabled={!p.plan.cells.length} onClick={() => p.onApply(true)}>
                {t("sinBcApplySave")}
              </button>
            </>
          ) : (
            <button type="button" className={btnPrimary} disabled={!p.plan.cells.length} onClick={() => p.onApply()}>
              {t("xlApply")}
            </button>
          )}
        </>
      }
    >
      {p.company && (
        <div className="rounded-lg bg-zinc-50 px-3 py-2 ring-1 ring-zinc-200">
          <p className="font-semibold text-zinc-900">
            {p.company.name}
            {p.company.nrt && <span className="font-normal text-zinc-500"> · NRT {p.company.nrt}</span>}
          </p>
          {p.other && <p className="text-xs text-zinc-600">{t("sinBcOther")}</p>}
          {p.askSave && <p className="mt-1 text-xs font-medium text-indigo-800">{t("sinBcSaveAsk")}</p>}
          {p.company.year && p.company.year !== p.year && <p className="text-xs text-amber-800">{tr(lang, "xlYearWarn", { excel: p.company.year, any: p.year })}</p>}
        </div>
      )}
      <p className="font-medium text-zinc-900">{p.plan.cells.length ? (p.company ? tr(lang, "xlSummaryExcel", { n: p.plan.cells.length }) : tr(lang, "xlSummary", { n: p.plan.cells.length, d: diffs.length })) : t("xlNone")}</p>
      {diffs.length > 0 && !p.company && (
        <section className="flex flex-col gap-1.5">
          <h3 className="font-semibold text-zinc-900">{t("xlDiffs")}</h3>
          {list(diffs, "BC")}
        </section>
      )}
      {zeroCount > 0 && (
        <section className="flex flex-col gap-1.5 rounded-lg bg-amber-50 px-3 py-2 ring-1 ring-amber-200">
          <p className="text-amber-900">{tr(lang, p.zeros ? "xlZerosOn" : "xlZeros", { n: zeroCount })}</p>
          <label className="inline-flex items-center gap-2 text-amber-900">
            <input type="checkbox" checked={p.zeros} onChange={(e) => p.setZeros(e.target.checked)} />
            {t("xlZerosInclude")}
          </label>
        </section>
      )}
      {p.plan.totals.length > 0 && (
        <details>
          <summary className="cursor-pointer font-semibold text-zinc-900">{tr(lang, "xlTotals", { n: p.plan.totals.length })}</summary>
          <p className="my-1.5 text-xs text-zinc-500">{t("xlTotalsHint")}</p>
          {list(p.plan.totals, "App")}
        </details>
      )}
      {p.plan.missingRows.length + p.plan.missingSections.length > 0 && (
        <details>
          <summary className="cursor-pointer font-semibold text-zinc-900">{tr(lang, "xlMissing", { n: p.plan.missingRows.length + p.plan.missingSections.length })}</summary>
          <ul className="mt-1.5 list-disc pl-5 text-xs text-zinc-600">
            {[...p.plan.missingSections, ...p.plan.missingRows].map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </details>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Envío por correo                                                    */
/* ------------------------------------------------------------------ */

function MailButton({ view, formNumber, before }: { view: View; formNumber: string; before: (go: () => void) => void }) {
  const { t } = useEd();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={btnSecondary} onClick={() => before(() => setOpen(true))} title={t("mailTitle")}>
        <IconMail /> {t("mailSend")}
      </button>
      {open && <MailDialog view={view} formNumber={formNumber} onClose={() => setOpen(false)} />}
    </>
  );
}

function MailDialog({ view, formNumber, onClose }: { view: View; formNumber: string; onClose: () => void }) {
  const { doc, t, field } = useEd();
  const lang = doc.lang as Lang;
  const company = field("n1.nom") || doc.company;
  const [status, setStatus] = useState<{ configured: boolean; from: string } | null>(null);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState(() => tr(lang, "mailSubjectDef", { any: doc.year, empresa: company }));
  const [body, setBody] = useState(() => tr(lang, "mailBodyDef", { any: doc.year, empresa: company }));
  const [attach, setAttach] = useState<"this" | "all" | "sep">(view === "b3" ? "all" : "this");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fetch("/api/export/mail")
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus({ configured: false, from: "" }));
  }, []);

  async function send() {
    setSending(true);
    setResult(null);
    try {
      const r = await fetch("/api/export/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ any: doc.year, view, attach, to, cc, subject, body }),
      });
      const j = (await r.json()) as { ok: boolean; error?: string; to?: string[] };
      setResult(j.ok ? { ok: true, text: tr(lang, "mailSent", { to: (j.to ?? []).join(", ") }) } : { ok: false, text: j.error ?? "Error" });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSending(false);
    }
  }

  const inputCls = "w-full rounded border border-zinc-300 bg-white px-2 py-1.5 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";
  return (
    <Modal
      title={t("mailTitle")}
      onClose={onClose}
      footer={
        <>
          {result && <span className={`mr-auto text-xs ${result.ok ? "text-emerald-700" : "text-red-700"}`}>{result.text}</span>}
          <button type="button" className={btnSecondary} onClick={onClose}>
            {result?.ok ? t("close") : t("xlCancel")}
          </button>
          <button type="button" className={btnPrimary} disabled={!status?.configured || sending || !to.trim() || result?.ok} onClick={send}>
            <IconMail /> {sending ? t("mailSending") : t("mailSendBtn")}
          </button>
        </>
      }
    >
      {status && !status.configured && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">{t("mailNotConfigured")}</p>}
      {status?.from && (
        <p className="text-xs text-zinc-500">
          {t("mailFrom")}: <span className="font-medium text-zinc-700">{status.from}</span>
        </p>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{t("mailTo")}</span>
        <input className={inputCls} type="text" inputMode="email" autoComplete="email" placeholder="nom@domini.ad" value={to} onChange={(e) => setTo(e.target.value)} />
        <span className="text-[11px] text-zinc-400">{t("mailAddrHint")}</span>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{t("mailCc")}</span>
        <input className={inputCls} type="text" inputMode="email" value={cc} onChange={(e) => setCc(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{t("mailSubject")}</span>
        <input className={inputCls} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-zinc-600">{t("mailBody")}</span>
        <textarea className={`${inputCls} min-h-40 [field-sizing:content]`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={10000} />
      </label>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-medium text-zinc-600">{t("mailAttach")}</legend>
        {(
          [
            ["this", tr(lang, "mailAttachThis", { form: formNumber })],
            ["all", t("mailAttachAll")],
            ["sep", t("mailAttachSep")],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="inline-flex items-center gap-2">
            <input type="radio" name="attach" checked={attach === v} onChange={() => setAttach(v)} />
            {label}
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}
