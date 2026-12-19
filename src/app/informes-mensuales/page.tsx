import { Suspense } from "react";
import Link from "next/link";
import { IconChart, PageHeader } from "@/app/ui";
import { t as ti } from "@/lib/i18n";
import { llegirOpcions, tr } from "@/lib/informes/informe";
import { getLang } from "@/lib/lang-server";
import { Controls } from "./controls";
import { carregarInforme } from "./load";
import { Vistes } from "./vistes";

type Params = Promise<Record<string, string | string[] | undefined>>;

export const maxDuration = 60;

export default function InformesMensualesPage({ searchParams }: { searchParams: Params }) {
  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <Suspense fallback={<p className="text-sm text-zinc-500">Carregant… / Cargando…</p>}>
        <Contingut searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Contingut({ searchParams }: { searchParams: Params }) {
  const [q, lang] = await Promise.all([searchParams, getLang()]);
  const t = tr(lang);
  const op = llegirOpcions((k) => {
    const v = q[k];
    return Array.isArray(v) ? v[0] : v;
  });
  const r = await carregarInforme(op, lang).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
  const inf = "inf" in r ? r.inf : null;

  return (
    <>
      <PageHeader
        icon={<IconChart />}
        title={t("Informes mensuals", "Informes mensuales")}
        description={inf ? `${inf.empresa} · ${inf.titol}` : t("Informe de tancament a partir de Business Central", "Informe de cierre a partir de Business Central")}
      />
      <Controls op={op} lang={lang} anyActual={new Date().getFullYear()} fetchedAt={"fetchedAt" in r ? r.fetchedAt : ""} disponible={Boolean(inf)} />
      {"error" in r && <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{r.error}</p>}
      {"motiu" in r &&
        (r.motiu === "sense-empresa" ? (
          <p className="text-sm">
            {ti(lang, "selectCompanyFirst")}{" "}
            <Link href="/settings" className="underline">
              {ti(lang, "companyTitle")}
            </Link>
            .
          </p>
        ) : (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {t(
              "L’informe mensual surt de la comptabilitat de Business Central: tria una empresa de BC a «Empresa activa».",
              "El informe mensual sale de la contabilidad de Business Central: elige una empresa de BC en «Empresa activa».",
            )}
          </p>
        ))}
      {inf && inf.avisos.length > 0 && (
        <ul className="space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {inf.avisos.map((a) => (
            <li key={a}>⚠ {a}</li>
          ))}
        </ul>
      )}
      {inf && <Vistes inf={inf} />}
    </>
  );
}
