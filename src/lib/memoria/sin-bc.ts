/*
 * Empresas sin datos en Business Central: se llevan en Excel (mismo formato que Notes_memòria.xlsm).
 * Se eligen como «Sense empresa de BC (Excel)» en la empresa activa; los comptes anuals salen
 * entonces de una contabilidad vacía y de lo que se importa del Excel (PiG → B1, Balanç → B2,
 * pestañas «Nota N» → B3 y los datos de la empresa para la nota 1).
 *
 * Cada empresa se guarda aparte, identificada por el NRT y el nombre que trae el Excel
 * (excelSlot en excel-import.ts); la que está abierta se recuerda en una cookie.
 */
import type { CompanyInfoLite } from "./definition";
import type { SavedValues } from "./types";

/** Valor de «empresa activa» que significa «sin empresa de BC». */
export const SIN_BC = "__sin_bc__";
export const SIN_BC_LABEL = { ca: "Sense empresa de BC (Excel)", es: "Sin empresa de BC (Excel)" } as const;

/** Cookie con la empresa sin BC abierta (su identificador). */
export const EXCEL_SLOT_COOKIE = "comptes_excel";
/** Identificador mientras todavía no se ha importado ningún Excel. */
export const NEW_SLOT = "nova";
/** Empresa importada «sin guardar»: no sale en la lista de empresas sin BC ni en el seguimiento, y se sobrescribe. */
export const TEMP_SLOT = "temporal";
/** Identificador de la empresa a partir de su clave de guardado (excel|slot, excel|cliente~slot…). */
export const slotOfKey = (key: string) => key.slice(Math.max(key.lastIndexOf("~"), key.indexOf("|")) + 1);
/**
 * Empresas sin BC guardadas en la app: su nombre y NRT van en el «ejercicio 0» de su clave
 * (n1.nom, n1.nrt), independiente del ejercicio de las cuentas.
 */
export const REGISTRY_YEAR = 0;
export const isSlot = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9-]{1,80}$/.test(v);
/** Clave de guardado de los valores de una empresa sin BC. */
export const excelKey = (slot: string) => `excel|${slot}`;

/** Datos de la empresa (nota 1 y cabeceras) a partir de lo importado del Excel. */
export function excelInfo(saved: SavedValues): CompanyInfoLite {
  const s = (k: string) => (typeof saved[k] === "string" ? (saved[k] as string) : "");
  return { name: s("n1.nom") || "Empresa sense BC", nrt: s("n1.nrt"), email: "", phone: "", address: "", address2: "", city: "" };
}
