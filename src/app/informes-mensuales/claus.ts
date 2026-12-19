/*
 * Los cambios manuales se guardan en memoria_values con una clave de empresa propia, para no mezclarse
 * con los valores de Comptes Anuals. Cada informe (empresa, ejercicio y mes de cierre) tiene los suyos.
 */
export const clauInforme = (key: string) => `informe|${key}`;
export const prefix = (mes: number) => `${String(mes).padStart(2, "0")}.`;
