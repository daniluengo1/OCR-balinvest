import { IconChart, PageHeader } from "@/app/ui";
import { llegirOpcions, tr } from "@/lib/informes/informe";
import { getLang } from "@/lib/lang-server";
import { Pestanyes } from "../pestanyes";
import { SeguimentInformes } from "./vista";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Seguimiento de envíos de los informes mensuales de todas las empresas (?any=2026; por defecto, el año del último mes cerrado). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [q, lang] = await Promise.all([searchParams, getLang()]);
  const t = tr(lang);
  const { any } = llegirOpcions((k) => (k === "any" && typeof q.any === "string" ? q.any : null));
  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <PageHeader
        icon={<IconChart />}
        title={t("Informes mensuals", "Informes mensuales")}
        description={t(`Informes enviats al client l’exercici ${any}`, `Informes enviados al cliente en el ejercicio ${any}`)}
        actions={<Pestanyes activa="seguiment" lang={lang} />}
      />
      <SeguimentInformes key={any} year={any} anyActual={new Date().getFullYear()} lang={lang} />
    </div>
  );
}
