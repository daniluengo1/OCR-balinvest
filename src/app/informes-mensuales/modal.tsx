"use client";

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Ventana centrada, como las de Comptes Anuals. `tanca` tiene que ser estable (useCallback). */
export function Modal({ titol, tanca, textTanca, children, peu }: { titol: string; tanca: () => void; textTanca: string; children: ReactNode; peu: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && tanca();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [tanca]);
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4">
      <div role="dialog" aria-modal="true" aria-label={titol} className="app-night-portal flex max-h-[min(90vh,52rem)] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white font-sans shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-5 py-3">
          <h2 className="text-base font-semibold text-zinc-900">{titol}</h2>
          <button type="button" onClick={tanca} className="text-xl leading-none text-zinc-400 hover:text-zinc-700" aria-label={textTanca}>
            ×
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-sm text-zinc-700">{children}</div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50 px-5 py-3">{peu}</div>
      </div>
    </div>,
    document.body,
  );
}
