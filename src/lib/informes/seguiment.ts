/*
 * Seguimiento de los informes mensuales: si el de cada mes se ha enviado al cliente, y si a la empresa
 * se le envían cada mes o cada trimestre. Mismo patrón que el de Comptes Anuals (memoria/seguiment.ts):
 * se marca a mano y se guarda la fecha en que se marcó.
 */
import { SEG_PREFIX } from "@/lib/memoria/seguiment";

export type Enviament = "mensual" | "trimestral";
export const isEnviament = (v: unknown): v is Enviament => v === "mensual" || v === "trimestral";

/** Campo del tipo de envío (va en el ejercicio 0: es de la empresa, no de un año). */
export const CAMP_TIPUS = `${SEG_PREFIX}informe.tipus`;
/** Campo del envío de un mes (1-12). */
export const campMes = (mes: number) => `${SEG_PREFIX}informe.${String(mes).padStart(2, "0")}`;

export const tancaTrimestre = (mes: number) => mes % 3 === 0;
/** Si a la empresa le toca informe ese mes. */
export const toca = (tipus: Enviament, mes: number) => tipus === "mensual" || tancaTrimestre(mes);

export type InformeSegRow = {
  key: string;
  name: string;
  nrt: string;
  sinBc: boolean;
  current: boolean;
  tipus: Enviament;
  /** Mes (1-12) → fecha ISO en que se marcó como enviado. */
  enviats: Record<number, string>;
};
