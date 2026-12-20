"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { btnSecondary } from "@/app/ui";
import { calcula, tr, type Base, type Canvis } from "@/lib/informes/informe";
import { saveInformeAction } from "./actions";
import { Controls } from "./controls";
import { CorreuButton } from "./correu";
import { ImportaSaldos } from "./importa";
import { Vistes } from "./vistes";

type Locals = Record<string, Record<string, number | null>>;
/** Cambios hechos en esta pestaña: se conservan al salir y volver, por si el navegador enseña una copia anterior de la página. */
let guardats: Locals = {};

/** Pantalla del informe: los cambios manuales se recalculan al momento en el navegador y se guardan en segundo plano. */
export function Editor({ base, canvis: desats, sid, anyActual, fetchedAt }: { base: Base; canvis: Canvis; sid: string; anyActual: number; fetchedAt: string }) {
  const { op, lang } = base;
  const t = tr(lang);
  const esBc = base.fitxer === undefined;
  const font = t(esBc ? "de BC" : "de l’Excel", esBc ? "de BC" : "del Excel");
  const [edita, setEdita] = useState(false);
  // Cambios de esta pestaña por informe (empresa, ejercicio y mes); mandan sobre los que trae el servidor
  const informe = `${sid}|${op.any}|${op.mes}`;
  const [locals, setLocals] = useState<Locals>(guardats);
  useEffect(() => {
    guardats = locals;
  }, [locals]);
  const [pendents, setPendents] = useState(0);
  const [error, setError] = useState("");
  const cua = useRef<Promise<void>>(Promise.resolve());
  const enCua = useRef(0);

  const canvis = useMemo(() => {
    const out: Canvis = { ...desats };
    for (const [k, v] of Object.entries(locals[informe] ?? {})) {
      if (v === null) delete out[k];
      else out[k] = v;
    }
    return out;
  }, [desats, locals, informe]);
  const inf = useMemo(() => calcula(base, canvis), [base, canvis]);
  const n = Object.keys(canvis).length;

  // Cerrar la pestaña con cambios sin guardar
  useEffect(() => {
    if (!pendents) return;
    const avisa = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", avisa);
    return () => window.removeEventListener("beforeunload", avisa);
  }, [pendents]);

  const desa = (entries: [string, number | null][]) => {
    if (!entries.length) return;
    const abans = canvis;
    setError("");
    setLocals((l) => ({ ...l, [informe]: { ...l[informe], ...Object.fromEntries(entries) } }));
    setPendents(++enCua.current);
    cua.current = cua.current.then(async () => {
      const r = await saveInformeAction(op.any, op.mes, sid, entries).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
      setPendents(--enCua.current);
      if (!r.ok) {
        // No se ha guardado: la celda vuelve a lo que había, salvo que se haya vuelto a cambiar
        setError(r.error ?? "Error");
        setLocals((l) => {
          const act = { ...l[informe] };
          for (const [k, v] of entries) if (act[k] === v) act[k] = abans[k] ?? null;
          return { ...l, [informe]: act };
        });
      }
    });
  };
  const restaura = () => {
    if (window.confirm(t(`Vols esborrar els ${n} canvis manuals d’aquest informe i tornar a les dades ${font}?`, `¿Quieres borrar los ${n} cambios manuales de este informe y volver a los datos ${font}?`)))
      desa(Object.keys(canvis).map((k) => [k, null]));
  };

  return (
    <>
      <Controls
        op={op}
        lang={lang}
        anyActual={anyActual}
        fetchedAt={fetchedAt}
        disponible
        abans={() => cua.current}
        fitxer={base.fitxer}
        importa={esBc ? undefined : <ImportaSaldos op={op} lang={lang} sid={sid} />}
        correu={<CorreuButton inf={inf} sid={sid} abans={() => cua.current} />}
      />
      {inf.quadres.length > 0 && (
        <div role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          <p className="font-semibold">⚠ {t("L’informe no quadra", "El informe no cuadra")} ({inf.quadres.length})</p>
          <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5">
            {inf.quadres.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      {inf.avisos.length > 0 && (
        <ul className="space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {inf.avisos.map((a) => (
            <li key={a}>⚠ {a}</li>
          ))}
        </ul>
      )}
      <Vistes
        inf={inf}
        sid={sid}
        esBc={esBc}
        edita={edita}
        onCanvi={(camp, v) => desa([[camp, v]])}
        barra={
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
            <span role="status">
              {error ? (
                <span className="text-red-700">{error}</span>
              ) : pendents ? (
                t("Desant…", "Guardando…")
              ) : n ? (
                n === 1 ? t("1 dada modificada", "1 dato modificado") : `${n} ${t("dades modificades", "datos modificados")}`
              ) : (
                ""
              )}
            </span>
            {n > 0 && (
              <button type="button" className={btnSecondary} onClick={restaura}>
                {t(`Tornar a les dades ${font}`, `Volver a los datos ${font}`)}
              </button>
            )}
            <button type="button" className={btnSecondary} aria-pressed={edita} onClick={() => setEdita(!edita)}>
              {edita ? t("Acabar", "Terminar") : t("Modificar dades", "Modificar datos")}
            </button>
          </div>
        }
      />
    </>
  );
}
