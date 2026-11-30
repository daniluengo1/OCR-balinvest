import { getLang } from "@/lib/lang-server";
import { SeguimentView } from "@/app/_informe/seguiment-view";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Seguimiento de los comptes anuals de todas las empresas del ejercicio. */
export default async function Page({ params }: { params: Promise<{ any: string }> }) {
  const [{ any }, lang] = await Promise.all([params, getLang()]);
  return <SeguimentView year={Number(any)} lang={lang} />;
}
