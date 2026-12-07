import { Suspense } from "react";
import Link from "next/link";
import { t, type Lang } from "@/lib/i18n";
import { getLang } from "@/lib/lang-server";
import { MemoriaEditor, type View } from "./editor";
import { getReportSource, loadReportData } from "./source";

/** Página común de Balanç, PiG y Memòria (cambia solo la parte que se muestra). */
export function ReportPage({
  params,
  view,
}: {
  params: Promise<{ any: string }>;
  view: View;
}) {
  return (
    <Suspense fallback={<p className="text-sm text-zinc-500">Carregant… / Cargando…</p>}>
      <ReportLoader params={params} view={view} />
    </Suspense>
  );
}

async function ReportLoader({
  params,
  view,
}: {
  params: Promise<{ any: string }>;
  view: View;
}) {
  const { any } = await params;
  return <Report year={Number(any)} view={view} />;
}

async function Report({ year, view }: { year: number; view: View }) {
  const [src, lang] = await Promise.all([getReportSource(), getLang()]);
  if (!src) return <NoCompany lang={lang} />;
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return <p className="text-sm">{t(lang, "invalidYear")}</p>;

  const result = await loadReportData(src, year, lang).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));

  if ("error" in result) {
    return <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{result.error}</p>;
  }
  return (
    <MemoriaEditor
      key={`${src.id}-${view}-${lang}-${year}-${result.fetchedAt}`}
      doc={result.doc}
      initialSaved={result.saved}
      view={view}
      fetchedAt={result.fetchedAt}
      source={src.kind === "excel" ? { kind: "excel", slot: src.slot } : { kind: "bc" }}
      sourceId={src.id}
    />
  );
}

function NoCompany({ lang }: { lang: Lang }) {
  return (
    <p className="text-sm">
      {t(lang, "selectCompanyFirst")}{" "}
      <Link href="/settings" className="underline">
        {t(lang, "companyTitle")}
      </Link>
      .
    </p>
  );
}
