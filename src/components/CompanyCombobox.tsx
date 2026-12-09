'use client';

import React, { useState, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Building2, Search, X, Check, ChevronDown } from 'lucide-react';

export interface CompanyItem {
  id: string;
  name: string;
  displayName?: string;
  subtenantId?: string;
  subtenantLabel?: string;
}

interface CompanyComboboxProps {
  companies: CompanyItem[];
  selectedCompany: string;
  onSelect: (companyName: string) => void;
  disabled?: boolean;
  className?: string;
}

function normalizeStr(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function CompanyCombobox({
  companies = [],
  selectedCompany,
  onSelect,
  disabled = false,
  className = '',
}: CompanyComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [mounted, setMounted] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 280,
  });

  useEffect(() => {
    setMounted(true);
  }, []);

  // Calcular posición del desplegable
  const updateCoords = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const desiredWidth = Math.max(300, rect.width);

    let left = rect.left;
    if (left + desiredWidth > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - desiredWidth - 12);
    }

    setCoords({
      top: rect.bottom + 4,
      left,
      width: Math.min(desiredWidth, window.innerWidth - 24),
    });
  };

  useLayoutEffect(() => {
    if (open) {
      updateCoords();
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 40);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleScrollOrResize = () => updateCoords();
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open]);

  // Cerrar al pulsar fuera o Escape
  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // Empresa activa actual
  const current = useMemo(() => {
    return companies.find((c) => c.name === selectedCompany) || null;
  }, [companies, selectedCompany]);

  const currentLabel = current ? current.displayName || current.name : selectedCompany || '— Elige empresa —';

  // Filtro de búsqueda (por nombre, displayName o subtenant)
  const filtered = useMemo(() => {
    if (!search.trim()) return companies;
    const q = normalizeStr(search);
    return companies.filter((c) => {
      const n = normalizeStr(c.name || '');
      const d = normalizeStr(c.displayName || '');
      const s = normalizeStr(c.subtenantLabel || '');
      return n.includes(q) || d.includes(q) || s.includes(q);
    });
  }, [companies, search]);

  const handleSelect = (name: string) => {
    onSelect(name);
    setOpen(false);
    setSearch('');
  };

  return (
    <div className={`relative ${className}`}>
      {/* Botón selector principal */}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || companies.length === 0}
        onClick={() => {
          if (!disabled) {
            setOpen((prev) => !prev);
            setSearch('');
          }
        }}
        className={`w-full text-left flex items-center justify-between gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-all shadow-2xs ${
          open
            ? 'border-cyan-500 ring-2 ring-cyan-500/20 bg-white text-slate-900'
            : 'border-gray-200 bg-slate-50 hover:bg-white text-slate-800 hover:border-gray-300'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
        title={currentLabel}
      >
        <span className="truncate flex-1 font-medium">{currentLabel}</span>
        <ChevronDown
          size={14}
          className={`shrink-0 text-slate-400 transition-transform duration-150 ${open ? 'rotate-180 text-cyan-600' : ''}`}
        />
      </button>

      {/* Desplegable portal con buscador instantáneo */}
      {mounted &&
        open &&
        createPortal(
          <div
            ref={dropdownRef}
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              zIndex: 99999,
            }}
            className="app-night-portal bg-white rounded-xl shadow-xl border border-gray-200 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-100 max-h-[380px]"
          >
            {/* Cabecera con Buscador */}
            <div className="p-2 border-b border-gray-100 bg-slate-50/70">
              <div className="relative flex items-center">
                <Search size={14} className="absolute left-2.5 text-slate-400 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar empresa (escribe nombre)..."
                  className="w-full text-xs pl-8 pr-7 py-1.5 bg-white border border-gray-200 rounded-lg focus:outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 text-slate-800 placeholder-slate-400 font-medium"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 text-slate-400 hover:text-slate-600 p-0.5 rounded cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between text-[10px] text-slate-400 px-1 pt-1.5 font-medium">
                <span>
                  {filtered.length} {filtered.length === 1 ? 'empresa' : 'empresas'}
                  {search ? ` encontradas para "${search}"` : ' en Business Central'}
                </span>
                {companies.length > 0 && <span>Total: {companies.length}</span>}
              </div>
            </div>

            {/* Lista de Empresas con Scroll */}
            <div className="overflow-y-auto flex-1 p-1 max-h-[280px] divide-y divide-slate-50">
              {filtered.length === 0 ? (
                <div className="py-6 px-4 text-center text-xs text-slate-400">
                  <Building2 size={24} className="mx-auto mb-1.5 opacity-30 text-slate-500" />
                  No se encontraron empresas con "{search}"
                </div>
              ) : (
                filtered.map((c) => {
                  const isSelected = c.name === selectedCompany;
                  const label = c.displayName || c.name;
                  const isAndorra = /STRATEGOS|ANDORRA|PRODSTR|HEREU/i.test(c.name);

                  return (
                    <button
                      key={c.id || c.name}
                      type="button"
                      onClick={() => handleSelect(c.name)}
                      className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer group ${
                        isSelected
                          ? 'bg-cyan-50 text-cyan-900 font-semibold'
                          : 'hover:bg-slate-100/80 text-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Building2
                          size={13}
                          className={`shrink-0 ${isSelected ? 'text-cyan-600' : 'text-slate-400 group-hover:text-slate-600'}`}
                        />
                        <span className="truncate">{label}</span>
                        {c.subtenantLabel && (
                          <span
                            className="text-[9px] px-1.5 py-0.2 rounded font-semibold bg-cyan-50 text-cyan-800 border border-cyan-200 shrink-0"
                            title={`Subtenant: ${c.subtenantLabel}`}
                          >
                            {c.subtenantLabel}
                          </span>
                        )}
                        {isAndorra && (
                          <span
                            className="text-[9px] px-1 py-0.2 rounded font-bold bg-amber-100 text-amber-800 border border-amber-200 shrink-0"
                            title="Empresa con régimen fiscal de Andorra (IGI / NRT)"
                          >
                            🇦🇩 AD
                          </span>
                        )}
                      </div>
                      {isSelected && <Check size={14} className="shrink-0 text-cyan-600" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
