'use client';

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export type CounterType = 'G/L Account' | 'Vendor' | 'Customer' | 'Bank Account' | 'Employee';
export type PickerOption = { no: string; name: string };
export type PickerOptions = { glAccounts: PickerOption[]; vendors: PickerOption[]; customers: PickerOption[]; banks: PickerOption[]; employees?: PickerOption[] };

export const TYPE_LABEL: Record<CounterType, string> = {
  'G/L Account': 'Cuenta',
  Vendor: 'Proveedor',
  Customer: 'Cliente',
  'Bank Account': 'Banco',
  Employee: 'Empleado',
};

// Para el aviso de lista vacía: «Esta empresa no tiene proveedores en BC»
const PLURAL: Record<CounterType, string> = {
  'G/L Account': 'cuentas contables',
  Vendor: 'proveedores',
  Customer: 'clientes',
  'Bank Account': 'otros bancos',
  Employee: 'empleados',
};

const listFor = (type: CounterType, o: PickerOptions) =>
  type === 'Vendor' ? o.vendors : type === 'Customer' ? o.customers : type === 'Bank Account' ? o.banks : type === 'Employee' ? o.employees || [] : o.glAccounts;

interface Props {
  type: CounterType;
  no: string;
  options: PickerOptions;
  onChange: (type: CounterType, no: string, name?: string) => void;
}

// Contrapartida: tipo (cuenta, proveedor, cliente, banco) + buscador. El desplegable va en un
// portal con posición fija para que no lo recorte la tabla y se gira hacia arriba si no cabe.
export function CounterpartPicker({ type, no, options, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 420, maxH: 320 });
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);

  const list = listFor(type, options);
  const selected = list.find((x) => x.no === no);
  const { filtered, totalMatches } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const src = q ? list.filter((x) => x.no.toLowerCase().includes(q) || x.name.toLowerCase().includes(q)) : list;
    return { filtered: src.slice(0, 150), totalMatches: src.length };
  }, [list, query]);

  const place = () => {
    const r = inputRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.max(380, r.width + 140);
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 240 && above > below;
    const maxH = Math.min(320, Math.max(160, up ? above : below));
    setCoords({
      top: up ? r.top - maxH - 4 : r.bottom + 4,
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
      width,
      maxH,
    });
  };

  useLayoutEffect(() => {
    if (open) place();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onMove = () => place();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!boxRef.current?.contains(t) && !dropRef.current?.contains(t)) {
        setOpen(false);
        setQuery('');
      }
    };
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    document.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  return (
    <div ref={boxRef} className="flex items-center gap-1 min-w-0">
      <select
        value={type}
        onChange={(e) => onChange(e.target.value as CounterType, '')}
        className="text-xs border border-gray-300 rounded-md px-1.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 shrink-0"
      >
        {(Object.keys(TYPE_LABEL) as CounterType[]).map((t) => (
          <option key={t} value={t}>
            {TYPE_LABEL[t]}
          </option>
        ))}
      </select>
      <div className="relative flex-1 min-w-0">
        <input
          ref={inputRef}
          value={open ? query : selected ? `${selected.no} · ${selected.name}` : no}
          placeholder="Buscar…"
          onFocus={() => {
            setQuery('');
            setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          title={selected ? `${selected.no} · ${selected.name}` : no}
          className={`w-full text-xs border rounded-md pl-2 pr-6 py-1.5 truncate focus:outline-none focus:ring-2 focus:ring-indigo-500/20 ${
            no ? 'border-gray-300 bg-white' : 'border-amber-400 bg-amber-50/50'
          }`}
        />
        <ChevronDown size={13} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
      </div>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={dropRef}
              style={{ position: 'fixed', top: coords.top, left: coords.left, width: coords.width, maxHeight: coords.maxH, zIndex: 99999 }}
              className="bg-white border border-gray-300 rounded-lg shadow-2xl overflow-y-auto text-xs"
            >
              {list.length === 0 ? (
                <div className="p-4 text-center text-gray-500">
                  Esta empresa no tiene {PLURAL[type]} en Business Central.
                  <div className="text-[11px] text-gray-400 mt-1">Créalos en BC y pulsa «Volver a leer de BC», o elige otro tipo.</div>
                </div>
              ) : filtered.length === 0 ? (
                <div className="p-4 text-center text-gray-500">
                  <Search size={18} className="mx-auto mb-1 text-gray-300" />
                  Nada con «{query}»
                </div>
              ) : (
                <>
                  {filtered.map((x) => (
                    <button
                      key={x.no}
                      type="button"
                      onClick={() => {
                        onChange(type, x.no, x.name);
                        setOpen(false);
                        setQuery('');
                      }}
                      className={`w-full text-left px-2.5 py-1.5 flex items-center gap-2 hover:bg-indigo-50 ${x.no === no ? 'bg-indigo-50 font-semibold' : ''}`}
                    >
                      <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-gray-100 border border-gray-200 shrink-0">{x.no}</span>
                      <span className="truncate flex-1">{x.name}</span>
                      {x.no === no && <Check size={13} className="text-indigo-600 shrink-0" />}
                    </button>
                  ))}
                  {totalMatches > filtered.length && (
                    <div className="px-2.5 py-1.5 text-[11px] text-gray-500 bg-gray-50 border-t border-gray-200 sticky bottom-0">
                      Mostrando {filtered.length} de {totalMatches} · escribe código o nombre para buscar
                    </div>
                  )}
                </>
              )}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
