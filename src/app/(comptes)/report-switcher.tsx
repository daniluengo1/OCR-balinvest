"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { DEFAULT_LANG, t, type Lang } from "@/lib/i18n";
import { setLangAction } from "../_informe/actions";

/** Informes del depósito de cuentas, en el orden de Andorra: 805-B1 (PiG), 805-B2 (Balanç), 805-B3 (Memòria). */
const REPORTS = [
  { base: "pig", key: "pig", form: "B1" },
  { base: "balanc", key: "balanc", form: "B2" },
  { base: "memoria", key: "memoria", form: "B3" },
  // Estado de los comptes anuals de todas las empresas
  { base: "seguiment", key: "seguiment", form: "✓" },
] as const;

type Props = { lang?: Lang; lastYear?: number };

/** Selector de informe y ejercicio de «Comptes anuals». Lee informe y año de la ruta (/pig/2026…). */
export function ReportSwitcher(props: Props) {
  return <ReportSwitcherView pathname={usePathname()} {...props} />;
}

/** Vista sin leer la ruta: con pathname vacío sirve de esqueleto mientras carga. */
export function ReportSwitcherView({
  pathname,
  lang = DEFAULT_LANG,
  lastYear,
}: Props & { pathname: string }) {
  const router = useRouter();
  const [switchingLang, startLang] = useTransition();
  const m = pathname.match(/^\/(pig|balanc|memoria|seguiment)(?:\/(\d{4}))?/);
  const base = m?.[1];
  const year = m?.[2] ? Number(m[2]) : lastYear;
  const years = lastYear ? Array.from({ length: 6 }, (_, i) => lastYear - i) : [];
  if (year && !years.includes(year)) years.push(year);

  const handleLang = (next: Lang) => {
    if (next === lang) return;
    startLang(async () => {
      await setLangAction(next);
      router.refresh();
    });
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
          {t(lang, "report")}
        </span>
        <nav
          className="inline-flex flex-wrap overflow-hidden rounded-md border border-zinc-300"
          aria-label={t(lang, "report")}
        >
          {REPORTS.map((r, i) => {
            const active = r.base === base;
            return (
              <Link
                key={r.base}
                href={year ? `/${r.base}/${year}` : `/${r.base}`}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold ${
                  i ? "border-l border-zinc-300" : ""
                } ${
                  active
                    ? "text-white"
                    : "bg-white text-zinc-600 hover:bg-zinc-50"
                }`}
                style={active ? { backgroundColor: "var(--brand-accent)" } : undefined}
              >
                <span
                  className={`rounded px-1 text-[10px] ${
                    active ? "bg-white/20" : "bg-zinc-100 text-zinc-500"
                  }`}
                >
                  {r.form}
                </span>
                {t(lang, r.key)}
              </Link>
            );
          })}
        </nav>
      </div>
      <div className="flex items-center gap-4">
        <label className="flex items-center gap-2">
          <span className="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
            {t(lang, "year")}
          </span>
          <select
            className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-xs text-zinc-800 shadow-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
            value={year ?? ""}
            onChange={(e) => router.push(`/${base ?? "pig"}/${e.target.value}`)}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>

        <div className="inline-flex overflow-hidden rounded-md border border-zinc-300 text-xs">
          <button
            type="button"
            disabled={switchingLang}
            onClick={() => handleLang("ca")}
            className={`px-2.5 py-1 font-semibold transition ${
              lang === "ca"
                ? "text-white"
                : "bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
            style={lang === "ca" ? { backgroundColor: "var(--brand-accent)" } : undefined}
          >
            CA
          </button>
          <button
            type="button"
            disabled={switchingLang}
            onClick={() => handleLang("es")}
            className={`border-l border-zinc-300 px-2.5 py-1 font-semibold transition ${
              lang === "es"
                ? "text-white"
                : "bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
            style={lang === "es" ? { backgroundColor: "var(--brand-accent)" } : undefined}
          >
            ES
          </button>
        </div>
      </div>
    </div>
  );
}
