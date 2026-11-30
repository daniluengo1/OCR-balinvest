import { redirect } from "next/navigation";
import { defaultYear } from "@/lib/i18n";

export const dynamic = "force-dynamic";

/** Sin ejercicio en la ruta: abre el último ejercicio cerrado. */
export default function Page() {
  redirect(`/seguiment/${defaultYear()}`);
}
