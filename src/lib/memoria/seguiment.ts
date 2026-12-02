/*
 * Seguimiento de los comptes anuals de todas las empresas: generadas → validadas → enviadas.
 * Se guarda con los valores de la memoria (misma tabla), en tres campos por empresa y ejercicio
 * cuyo valor es la fecha en que se marcó. Esos campos no forman parte de la memoria.
 */

/** Solo se marcan a mano desde el listado (nada se marca solo). */
export const SEG_STATUSES = ["generada", "validada", "enviada", "presentada"] as const;
export type SegStatus = (typeof SEG_STATUSES)[number];

export const SEG_PREFIX = "__seg.";
export const segField = (s: SegStatus) => `${SEG_PREFIX}${s}`;
export const isSegField = (k: string) => k.startsWith(SEG_PREFIX);
export const isSegStatus = (v: unknown): v is SegStatus => typeof v === "string" && (SEG_STATUSES as readonly string[]).includes(v);

export type SegRow = {
  key: string; // clave de guardado de la empresa
  name: string;
  nrt: string;
  sinBc: boolean;
  current: boolean; // es la empresa activa
  generada?: string; // fecha (ISO) en que se marcó
  validada?: string;
  enviada?: string;
  presentada?: string; // presentados en e-tràmits
};

/** Al marcar un estado se marcan también los anteriores; al desmarcarlo, también los siguientes. */
export function segChanges(row: Partial<Record<SegStatus, string>>, status: SegStatus, on: boolean, now: string): [string, string | null][] {
  const i = SEG_STATUSES.indexOf(status);
  const out: [string, string | null][] = [];
  SEG_STATUSES.forEach((s, j) => {
    if (on && j <= i && !row[s]) out.push([segField(s), now]);
    if (!on && j >= i && row[s]) out.push([segField(s), null]);
  });
  return out;
}
