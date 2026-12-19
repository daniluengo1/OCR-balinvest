import Link from "next/link";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/informes/informe";

/** Las dos pantallas del módulo: el informe y el seguimiento de envíos. */
export function Pestanyes({ activa, lang }: { activa: "informe" | "seguiment"; lang: Lang }) {
  const t = tr(lang);
  const items = [
    ["informe", "/informes-mensuales", t("Informe", "Informe")],
    ["seguiment", "/informes-mensuales/seguiment", t("Seguiment d’enviaments", "Seguimiento de envíos")],
  ] as const;
  return (
    <nav className="inline-flex flex-wrap overflow-hidden rounded-md border border-zinc-300" aria-label={t("Informes mensuals", "Informes mensuales")}>
      {items.map(([id, href, nom], i) => (
        <Link
          key={id}
          href={href}
          aria-current={id === activa ? "page" : undefined}
          className={`px-3 py-1.5 text-xs font-semibold ${i ? "border-l border-zinc-300" : ""} ${id === activa ? "text-white" : "bg-white text-zinc-600 hover:bg-zinc-50"}`}
          style={id === activa ? { backgroundColor: "var(--brand-accent)" } : undefined}
        >
          {nom}
        </Link>
      ))}
    </nav>
  );
}
