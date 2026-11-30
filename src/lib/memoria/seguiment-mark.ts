import { SEG_STATUSES, segChanges, segField, type SegStatus } from "./seguiment";
import { loadAllValues, saveValues } from "./store";

/**
 * Marca un estado del seguimiento (y los anteriores) si aún no lo estaba. Nunca falla:
 * el seguimiento no debe impedir ver, descargar o enviar los comptes anuals.
 *  - generada: al calcularse de BC por primera vez o al importar un Excel
 *  - validada: al descargar el PDF o el XML
 *  - enviada: al enviarlos por correo
 */
export async function markStatus(key: string, year: number, status: SegStatus): Promise<void> {
  try {
    const v = await loadAllValues(key, year);
    const row = Object.fromEntries(SEG_STATUSES.map((s) => [s, typeof v[segField(s)] === "string" ? (v[segField(s)] as string) : undefined]));
    const changes = segChanges(row, status, true, new Date().toISOString());
    if (changes.length) await saveValues(key, year, changes);
  } catch (e) {
    console.warn("[seguiment] no s'ha pogut marcar:", e instanceof Error ? e.message : e);
  }
}
