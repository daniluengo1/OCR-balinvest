import { Suspense } from "react";
import Link from "next/link";
import { getActiveBcConnection, getLedger } from "@/lib/bc/ledger-fetch";
import { t, type Lang } from "@/lib/i18n";
import { getLang } from "@/lib/lang-server";
import { buildMemoria } from "@/lib/memoria/definition";
import { Ledger } from "@/lib/memoria/ledger";
import { companyKey, loadValues } from "@/lib/memoria/store";
import { MemoriaEditor, type View } from "./editor";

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
  const [conn, lang] = await Promise.all([getActiveBcConnection(), getLang()]);
  if (!conn?.companyId) return <NoCompany lang={lang} />;
  if (!Number.isInteger(year) || year < 2000 || year > 2100)
    return <p className="text-sm">{t(lang, "invalidYear")}</p>;

  const key = companyKey(conn);
  const companyId = conn.companyId;
  const result = await Promise.all([
    getLedger(conn, key, companyId, year),
    loadValues(key, year),
  ])
    .then(([data, saved]) => ({
      doc: buildMemoria(
        new Ledger(data.entries, data.accounts),
        year,
        data.info,
        lang,
      ),
      saved,
      fetchedAt: data.fetchedAt,
    }))
    .catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err),
    }));

  if ("error" in result) {
    return (
      <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
        {result.error}
      </p>
    );
  }
  return (
    <MemoriaEditor
      key={`${conn.companyId}-${view}-${lang}-${year}-${result.fetchedAt}`}
      doc={result.doc}
      initialSaved={result.saved}
      view={view}
      fetchedAt={result.fetchedAt}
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
