"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { defaultYear, t, type Lang, type TKey } from "@/lib/i18n";
import { NEW_SLOT, TEMP_SLOT } from "@/lib/memoria/sin-bc";
import { flushPending } from "./pending";
import { createExcelCompanyAction, listExcelCompaniesAction, selectExcelCompanyAction, type ExcelCompanyItem } from "./sin-bc-actions";

/** Avisa a la lista de empresas sin BC de que ha cambiado (p. ej. tras guardar una importada). */
export const SIN_BC_CHANGED = "sin-bc-changed";
export const notifySinBcChanged = () => window.dispatchEvent(new Event(SIN_BC_CHANGED));

const NEW = "__nova__";

/**
 * Subselector de Empresa activa › Sin empresa de BC: las empresas sin BC guardadas en la app
 * (por razón social) y «Nueva…» (razón social a mano o importar el Excel de la memoria).
 */
export function SinBcSelect({ lang }: { lang: Lang }) {
  const tt = (k: TKey) => t(lang, k);
  const router = useRouter();
  const pathname = usePathname();
  const [items, setItems] = useState<ExcelCompanyItem[] | null>(null);
  const [current, setCurrent] = useState<string | undefined>();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(
    () =>
      listExcelCompaniesAction().then((r) => {
        if (!r.ok) return setErr(r.error ?? "Error");
        setItems(r.items ?? []);
        setCurrent(r.current);
      }),
    [],
  );
  useEffect(() => {
    const reload = () => void load();
    reload();
    window.addEventListener(SIN_BC_CHANGED, reload);
    return () => window.removeEventListener(SIN_BC_CHANGED, reload);
  }, [load, pathname]);

  const open = (slot: string, then?: () => void) =>
    start(async () => {
      setErr(null);
      await flushPending(); // lo último escrito se guarda en la empresa que estaba abierta
      const r = await selectExcelCompanyAction(slot);
      if (!r.ok) return setErr(r.error ?? "Error");
      setCurrent(slot);
      then?.();
    });

  const create = () =>
    start(async () => {
      setErr(null);
      await flushPending();
      const r = await createExcelCompanyAction(name);
      if (!r.ok) return setErr(r.error ?? "Error");
      setName("");
      setCreating(false);
      await load();
    });

  const known = items?.some((x) => x.slot === current);
  const value = creating ? NEW : known ? current! : current === TEMP_SLOT ? TEMP_SLOT : "";
  const field = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900 outline-none focus:border-indigo-500 disabled:opacity-50";

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <label className="flex flex-col gap-1">
        <span className="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">{tt("sinBcPick")}</span>
        <select
          className={field}
          disabled={pending || items === null}
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            if (v === NEW) return setCreating(true);
            setCreating(false);
            if (v && v !== TEMP_SLOT) open(v);
          }}
        >
          <option value="" disabled>
            {items === null ? "…" : tt("sinBcChoose")}
          </option>
          {current === TEMP_SLOT && <option value={TEMP_SLOT}>{tt("sinBcUnsaved")}</option>}
          {items?.map((x) => (
            <option key={x.slot} value={x.slot}>
              {x.name}
              {x.nrt ? ` · ${x.nrt}` : ""}
            </option>
          ))}
          <option value={NEW}>{tt("sinBcNew")}</option>
        </select>
      </label>
      {items?.length === 0 && !creating && <p className="text-xs text-zinc-500">{tt("sinBcNone")}</p>}
      {creating && (
        <div className="flex flex-col gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 p-2">
          <div className="flex gap-1.5">
            <input
              autoFocus
              className={field}
              placeholder={tt("sinBcNewName")}
              aria-label={tt("sinBcNewName")}
              value={name}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && name.trim() && create()}
            />
            <button
              type="button"
              disabled={pending || !name.trim()}
              onClick={create}
              className="shrink-0 rounded-md bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {tt("sinBcCreate")}
            </button>
          </div>
          <button
            type="button"
            disabled={pending}
            className="self-start text-xs font-medium text-indigo-600 hover:text-indigo-800"
            onClick={() =>
              open(NEW_SLOT, () => {
                setCreating(false);
                router.push(`/memoria/${defaultYear()}`);
              })
            }
          >
            {tt("sinBcOrImport")}
          </button>
        </div>
      )}
      {err && <p className="text-xs text-red-700">{err}</p>}
    </div>
  );
}
