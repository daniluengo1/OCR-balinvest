/*
 * Los cambios manuales se guardan en memoria_values con una clave de empresa propia, para no mezclarse
 * con los valores de Comptes Anuals. Cada informe (empresa, ejercicio y mes de cierre) tiene los suyos.
 */
/** Empresa que tiene abierta la pantalla, para no guardar en otra. Sin BC va la clave entera: dos clientes pueden tener una empresa con el mismo identificador. */
export const sidDe = (src: { kind: "bc" | "excel"; id: string; key: string }) => (src.kind === "bc" ? src.id : src.key);
export const clauInforme = (key: string) => `informe|${key}`;
/** Balance de sumas y saldos importado (empresa sin BC), por ejercicio. */
export const CAMP_SALDOS = "saldos";
/** Pendientes de clientes y proveedores en la fecha de cierre de un mes: copia de BC (`de`: fecha de la contabilidad leída) o Excel importado. */
export const campTercers = (mes: number) => `${prefix(mes)}tercers`;
export const prefix = (mes: number) => `${String(mes).padStart(2, "0")}.`;
