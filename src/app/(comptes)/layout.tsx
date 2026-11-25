import { Suspense, type ReactNode } from "react";
import { defaultYear } from "@/lib/i18n";
import { getLang } from "@/lib/lang-server";
import { ReportSwitcher, ReportSwitcherView } from "./report-switcher";

/**
 * «Comptes anuals»: PiG (B1), Balanç (B2) y Memòria (B3) comparten este layout,
 * así el selector de informe y ejercicio no se vuelve a montar al cambiar de informe.
 */
export default function ComptesLayout({ children }: { children: ReactNode }) {
  return (
    <div className="p-6 space-y-5 max-w-7xl mx-auto">
      <Suspense fallback={<ReportSwitcherView pathname="" />}>
        <SwitcherData />
      </Suspense>
      {children}
    </div>
  );
}

async function SwitcherData() {
  const lang = await getLang();
  return <ReportSwitcher lang={lang} lastYear={defaultYear()} />;
}
