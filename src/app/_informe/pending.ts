/*
 * Cambios del editor de informes que aún no se han enviado a guardar (lo último tecleado).
 * Quien vaya a cambiar de empresa llama antes a flushPending() para que se guarden en la empresa
 * en la que se escribieron.
 */
const fns = new Set<() => Promise<void>>();

export function registerFlush(fn: () => Promise<void>): () => void {
  fns.add(fn);
  return () => {
    fns.delete(fn);
  };
}

export async function flushPending(): Promise<void> {
  await Promise.all([...fns].map((fn) => fn()));
}
