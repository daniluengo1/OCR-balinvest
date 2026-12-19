import { listSeguiment } from "@/app/_informe/seguiment";
import { excelKeyPrefix, getTrackingScope } from "@/app/_informe/source";
import { CAMP_TIPUS, campMes, isEnviament, type Enviament, type InformeSegRow } from "@/lib/informes/seguiment";
import { loadTrackingRows, saveValue } from "@/lib/memoria/store";
import { REGISTRY_YEAR } from "@/lib/memoria/sin-bc";
import { clauInforme } from "../claus";

/** Mismas empresas que el seguimiento de Comptes Anuals (las que puede ver el usuario), con el envío de sus informes. */
export async function listInformesSeg(year: number, refresh = false): Promise<{ rows: InformeSegRow[]; bcError?: string }> {
  const [{ rows, bcError }, mesos, tipus] = await Promise.all([listSeguiment(year, refresh), loadTrackingRows(year), loadTrackingRows(REGISTRY_YEAR)]);
  return {
    bcError,
    rows: rows.map(({ key, name, nrt, sinBc, current }) => {
      const v = mesos.get(clauInforme(key)) ?? {};
      const tp = tipus.get(clauInforme(key))?.[CAMP_TIPUS];
      const enviats: Record<number, string> = {};
      for (let m = 1; m <= 12; m++) {
        const d = v[campMes(m)];
        if (typeof d === "string" && d) enviats[m] = d;
      }
      return { key, name, nrt, sinBc, current, tipus: isEnviament(tp) ? tp : "mensual", enviats };
    }),
  };
}

/** Solo las empresas que puede ver el usuario (igual que en Comptes Anuals). */
async function comprova(key: string) {
  const scope = await getTrackingScope().catch(() => null);
  if (!key.startsWith(await excelKeyPrefix()) && !scope?.companies.some((c) => scope.keyOf(c.id) === key)) throw new Error("Empresa no vàlida");
}

/** Marca o desmarca el informe de un mes como enviado; devuelve la fecha guardada. */
export async function setEnviat(year: number, key: string, mes: number, on: boolean): Promise<string | null> {
  await comprova(key);
  const data = on ? new Date().toISOString() : null;
  await saveValue(clauInforme(key), year, campMes(mes), data);
  return data;
}

export async function setTipus(key: string, tipus: Enviament): Promise<void> {
  await comprova(key);
  await saveValue(clauInforme(key), REGISTRY_YEAR, CAMP_TIPUS, tipus);
}
