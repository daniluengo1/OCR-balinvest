import { Suspense } from "react";
import Link from "next/link";
import { IconChart, PageHeader } from "@/app/ui";
import { t as ti } from "@/lib/i18n";
import { llegirOpcions, mesos, tr } from "@/lib/informes/informe";
import { getLang } from "@/lib/lang-server";
import { Controls } from "./controls";
import { Editor } from "./editor";
import { ImportaSaldos } from "./importa";
import { carregarInforme } from "./load";
import { Pestanyes } from "./pestanyes";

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
  const inf = "base" in r ? r.base : null;

  return (
    <>
      <PageHeader
        icon={<IconChart />}
        title={t("Informes mensuals", "Informes mensuales")}
        description={inf ? `${inf.empresa} · ${inf.titol}` : t("Informe de tancament", "Informe de cierre")}
        actions={<Pestanyes activa="informe" lang={lang} />}
      />
      {"base" in r ? (
        <Editor base={r.base} canvis={r.canvis} sid={r.sourceId} anyActual={new Date().getFullYear()} fetchedAt={r.fetchedAt} />
      ) : (
        <Controls op={op} lang={lang} anyActual={new Date().getFullYear()} fetchedAt="" disponible={false} />
      )}
      {"error" in r && <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{r.error}</p>}
      {"motiu" in r && r.motiu === "sense-empresa" && (
        <p className="text-sm">
          {ti(lang, "selectCompanyFirst")}{" "}
          <Link href="/settings" className="underline">
            {ti(lang, "companyTitle")}
          </Link>
          .
        </p>
      )}
      {"motiu" in r && r.motiu === "sense-desar" && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {t(
            "Tria o crea l’empresa sense BC al desplegable de sota d’«Empresa activa» (ha d’estar desada a l’app) per importar-ne les dades.",
            "Elige o crea la empresa sin BC en el desplegable de debajo de «Empresa activa» (tiene que estar guardada en la app) para importar sus datos.",
          )}
        </p>
      )}
      {"motiu" in r && r.motiu === "sense-dades" && (
        <div className="space-y-3 rounded-xl border border-zinc-200 bg-white px-5 py-4 text-sm text-zinc-700 shadow-sm">
          <p className="font-semibold text-zinc-900">{`${r.empresa}: ${t("no hi ha dades de", "no hay datos de")} ${mesos(lang)[op.mes - 1].toLowerCase()} ${op.any}`}</p>
          {r.mesos.length > 0 && <p>{`${t("Mesos importats d’aquest exercici", "Meses importados de este ejercicio")}: ${r.mesos.map((m) => mesos(lang)[m - 1].toLowerCase()).join(", ")}.`}</p>}
          <p>
            {t(
              "Aquesta empresa no és a Business Central. Importa un Excel amb el balanç de sumes i saldos: una fila per compte (codi i nom) i una columna per mes amb un sol import, deure positiu i haver negatiu. Si hi poses també l’any anterior, surt la comparativa.",
              "Esta empresa no está en Business Central. Importa un Excel con el balance de sumas y saldos: una fila por cuenta (código y nombre) y una columna por mes con un solo importe, debe positivo y haber negativo. Si pones también el año anterior, sale la comparativa.",
            )}
          </p>
          <ImportaSaldos op={op} lang={lang} sid={r.sourceId} principal />
        </div>
      )}
    </>
  );
}
