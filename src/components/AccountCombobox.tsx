'use client';

import React, { useState, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search, X, Check, BookOpen } from 'lucide-react';

export type BcAccount = {
  number: string;
  name: string;
  category?: string;
  subCategory?: string;
  vatProdPostingGroup?: string;
  directPosting?: boolean;
};

interface AccountComboboxProps {
  value: string;
  accounts: BcAccount[];
  loading?: boolean;
  disabled?: boolean;
  onChange: (accountNumber: string, accountName?: string, vatProdGroup?: string) => void;
  className?: string;
}

export function AccountCombobox({
  value,
  accounts,
  loading = false,
  disabled = false,
  onChange,
  className = '',
}: AccountComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [mounted, setMounted] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const [coords, setCoords] = useState<{ top: number; left: number; width: number; flipUp: boolean }>({
    top: 0,
    left: 0,
    width: 440,
    flipUp: false,
  });

  useEffect(() => {
    setMounted(true);
  }, []);

  // Solo cuentas de tipo registro directo
  const postingAccounts = useMemo(() => {
    return accounts.filter(a => a.directPosting !== false);
  }, [accounts]);

  // Cuenta seleccionada actualmente
  const selectedAccount = useMemo(() => {
    return postingAccounts.find(a => a.number === value);
  }, [postingAccounts, value]);

  // Filtrado de cuentas por número o nombre
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // Priorizar cuentas de gastos (Grupo 6) al abrir sin filtro
      const expenses = postingAccounts.filter(a => a.number.startsWith('6'));
      const others = postingAccounts.filter(a => !a.number.startsWith('6'));
      return [...expenses, ...others].slice(0, 80);
    }
    return postingAccounts
      .filter(a => a.number.toLowerCase().includes(q) || a.name.toLowerCase().includes(q))
      .slice(0, 80);
  }, [postingAccounts, query]);

  // Calcular posición en pantalla usando getBoundingClientRect para evitar recortes de overflow
  const updateCoords = () => {
    if (!inputRef.current) return;
    const rect = inputRef.current.getBoundingClientRect();
    const desiredWidth = Math.max(460, rect.width + 240);
    const maxDropdownHeight = 360;
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipUp = spaceBelow < maxDropdownHeight && rect.top > maxDropdownHeight;

    const left = Math.max(10, Math.min(rect.left, window.innerWidth - desiredWidth - 16));
    const top = flipUp ? Math.max(10, rect.top - maxDropdownHeight - 6) : rect.bottom + 6;

    setCoords({
      top,
      left,
      width: desiredWidth,
      flipUp,
    });
  };

  useLayoutEffect(() => {
    if (open) {
      updateCoords();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handleScrollOrResize = () => {
      updateCoords();
    };

    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);

    return () => {
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open]);

  // Cerrar al hacer clic fuera
  useEffect(() => {
    if (!open) return;

    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setOpen(false);
        setQuery('');
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const handleSelect = (acc: BcAccount) => {
    onChange(acc.number, acc.name, acc.vatProdPostingGroup);
    setOpen(false);
    setQuery('');
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    onChange(v);
    setQuery(v);
    if (!open) setOpen(true);
  };

  const dropdownElement = open && mounted ? (
    <div
      ref={dropdownRef}
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${coords.width}px`,
        maxHeight: '360px',
        zIndex: 99999,
      }}
      className="bg-white border border-gray-300 rounded-xl shadow-2xl flex flex-col text-xs overflow-hidden animate-in fade-in zoom-in-95 duration-100 ring-1 ring-black/5"
    >
      {/* Cabecera del desplegable con buscador rápido y total */}
      <div className="p-2.5 bg-gradient-to-r from-gray-50 to-indigo-50/40 border-b border-gray-200 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5 text-gray-700 font-bold">
          <BookOpen size={14} className="text-indigo-600" />
          <span>Plan de cuentas (Registro Directo)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-gray-500 bg-white px-2 py-0.5 rounded-full border border-gray-200 shadow-2xs">
            {postingAccounts.length} cuentas
          </span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="text-gray-400 hover:text-gray-600 p-0.5 rounded hover:bg-gray-200/60"
            title="Cerrar"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Lista de cuentas con scroll amplio */}
      <div className="overflow-y-auto flex-1 p-1 divide-y divide-gray-100 max-h-[300px]">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-gray-500">
            <Search size={22} className="mx-auto text-gray-300 mb-2" />
            <p className="font-medium">No se encontraron cuentas con "{query}"</p>
            <p className="text-[11px] text-gray-400 mt-1">Escribe otro número o término de búsqueda.</p>
          </div>
        ) : (
          filtered.map(acc => {
            const isSelected = acc.number === value;
            const isExpense = acc.number.startsWith('6');
            return (
              <button
                key={acc.number}
                type="button"
                onClick={() => handleSelect(acc)}
                className={`w-full text-left px-3 py-2 flex items-center justify-between hover:bg-indigo-50/80 transition-colors rounded-lg group ${
                  isSelected ? 'bg-indigo-50 text-indigo-950 font-semibold' : 'text-gray-800'
                }`}
              >
                <div className="flex items-center gap-2.5 overflow-hidden flex-1 min-w-0 pr-2">
                  <span
                    className={`font-mono px-2 py-0.5 rounded text-xs shrink-0 font-bold border ${
                      isExpense
                        ? 'bg-amber-50 text-amber-900 border-amber-200'
                        : 'bg-gray-100 text-gray-700 border-gray-200'
                    }`}
                  >
                    {acc.number}
                  </span>
                  <span className="truncate text-xs text-gray-800 group-hover:text-indigo-900 font-medium" title={acc.name}>
                    {acc.name}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {acc.vatProdPostingGroup && (
                    <span
                      className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-semibold"
                      title={`Grupo IVA producto: ${acc.vatProdPostingGroup}`}
                    >
                      {acc.vatProdPostingGroup}
                    </span>
                  )}
                  {isSelected && <Check size={14} className="text-indigo-600 font-bold shrink-0" />}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={`relative inline-block w-48 ${className}`}>
      <div className="relative flex items-center">
        <input
          ref={inputRef}
          type="text"
          value={open ? (query !== '' ? query : value) : value}
          onChange={handleInputChange}
          onFocus={() => {
            setQuery(value);
            setOpen(true);
          }}
          disabled={disabled}
          placeholder={loading ? 'Cargando cuentas...' : 'Nº de cuenta'}
          title={selectedAccount ? `${selectedAccount.number} - ${selectedAccount.name}` : value}
          className={`w-full font-mono text-xs border rounded-lg px-2.5 py-1.5 pr-7 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-colors shadow-2xs ${
            !value ? 'border-amber-400 bg-amber-50/40 text-amber-900' : 'border-gray-300 bg-white hover:border-gray-400'
          }`}
        />
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          onClick={() => {
            if (!disabled) {
              const nextOpen = !open;
              setOpen(nextOpen);
              if (nextOpen) {
                setQuery(value);
                inputRef.current?.focus();
              }
            }
          }}
          className="absolute right-1 text-gray-400 hover:text-gray-600 p-1"
        >
          <ChevronDown size={14} className={`transform transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {typeof document !== 'undefined' && dropdownElement ? createPortal(dropdownElement, document.body) : null}
    </div>
  );
}
