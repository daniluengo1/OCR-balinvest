'use client';

import React, { useState, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search, X, Check, Building2, Plus, Sparkles, AlertCircle, RefreshCw } from 'lucide-react';
import type { VendorCandidate } from '@/lib/ocr';

export type BcVendor = {
  number: string;
  name: string;
  currency?: string;
  vat?: string;
  invoices?: number;
};

interface VendorComboboxProps {
  value: string; // Vendor number
  candidates?: VendorCandidate[];
  vendors: BcVendor[];
  companyName?: string;
  idLabel?: 'CIF / NIF' | 'NRT';
  loading?: boolean;
  disabled?: boolean;
  onSelect: (vendorNumber: string) => void;
  onOpenNewVendor?: (query?: string) => void;
  onRefreshVendors?: () => Promise<void> | void;
  isRefreshingVendors?: boolean;
  className?: string;
}

export function VendorCombobox({
  value,
  candidates = [],
  vendors = [],
  companyName = '',
  idLabel = 'NRT',
  loading = false,
  disabled = false,
  onSelect,
  onOpenNewVendor,
  onRefreshVendors,
  isRefreshingVendors = false,
  className = '',
}: VendorComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [mounted, setMounted] = useState(false);
  const [remoteVendors, setRemoteVendors] = useState<BcVendor[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q || q.length < 2) {
      setRemoteVendors([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearchingRemote(true);
      try {
        const res = await fetch(`/api/ocr/vendors?company=${encodeURIComponent(companyName || '')}&q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (Array.isArray(data.vendors)) {
          setRemoteVendors(data.vendors);
        }
      } catch (err) {
        console.error('Error buscando proveedores en servidor:', err);
      } finally {
        setSearchingRemote(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query, companyName]);

  const allAvailableVendors = useMemo(() => {
    const map = new Map<string, BcVendor>();
    for (const v of vendors) {
      map.set(v.number.toLowerCase(), v);
    }
    for (const rv of remoteVendors) {
      if (!map.has(rv.number.toLowerCase())) {
        map.set(rv.number.toLowerCase(), rv);
      }
    }
    return Array.from(map.values());
  }, [vendors, remoteVendors]);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [coords, setCoords] = useState<{ top: number; left: number; width: number; flipUp: boolean }>({
    top: 0,
    left: 0,
    width: 480,
    flipUp: false,
  });

  useEffect(() => {
    setMounted(true);
  }, []);

  // Proveedor seleccionado actualmente
  const selectedVendor = useMemo(() => {
    if (!value) return null;
    const fromCandidates = candidates.find(c => c.number.toLowerCase() === value.toLowerCase());
    if (fromCandidates) return fromCandidates;
    return vendors.find(v => v.number.toLowerCase() === value.toLowerCase()) || { number: value, name: value };
  }, [value, candidates, vendors]);

  // Actualizar coordenadas del portal
  const updateCoords = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const desiredWidth = Math.max(480, rect.width);
    const maxDropdownHeight = 360;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const flipUp = spaceBelow < maxDropdownHeight && spaceAbove > spaceBelow;

    let top = flipUp ? rect.top - maxDropdownHeight - 4 : rect.bottom + 4;
    let left = rect.left;

    if (left + desiredWidth > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - desiredWidth - 12);
    }

    setCoords({
      top: Math.max(8, top),
      left: Math.max(8, left),
      width: Math.min(desiredWidth, window.innerWidth - 24),
      flipUp,
    });
  };

  useLayoutEffect(() => {
    if (open) {
      updateCoords();
      // Auto-enfocar el buscador tras abrir
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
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

  // Cerrar al hacer clic fuera
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    if (open) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [open]);

  // Filtrado de candidatos y proveedores
  const filteredCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      c =>
        c.number.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.vat && c.vat.toLowerCase().includes(q))
    );
  }, [candidates, query]);

  const candidateNumbers = useMemo(() => {
    return new Set(candidates.map(c => c.number.toLowerCase()));
  }, [candidates]);

  const filteredVendors = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Excluir los que ya están en candidatos para no duplicar
    const nonCandidates = allAvailableVendors.filter(v => !candidateNumbers.has(v.number.toLowerCase()));
    if (!q) {
      return nonCandidates.slice(0, 100);
    }
    return nonCandidates
      .filter(
        v =>
          v.number.toLowerCase().includes(q) ||
          v.name.toLowerCase().includes(q) ||
          (v.vat && v.vat.toLowerCase().includes(q))
      )
      .slice(0, 100);
  }, [allAvailableVendors, candidateNumbers, query]);

  const handleSelectVendor = (vNumber: string) => {
    onSelect(vNumber);
    setOpen(false);
    setQuery('');
  };

  return (
    <div ref={containerRef} className={`relative inline-block ${className}`}>
      {/* Botón selector principal */}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className={`w-full min-w-[320px] max-w-[540px] flex items-center justify-between gap-2 border border-gray-300 rounded-lg px-3 py-1.5 text-xs bg-white text-left transition-colors shadow-2xs hover:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 ${
          disabled ? 'opacity-60 cursor-not-allowed bg-gray-50' : 'cursor-pointer'
        }`}
        title="Haz clic para seleccionar o buscar proveedor de la empresa"
      >
        <div className="flex items-center gap-2 truncate flex-1">
          <Building2 size={14} className="text-gray-400 shrink-0" />
          {selectedVendor ? (
            <div className="truncate flex items-center gap-1.5">
              <span className="font-mono font-bold text-gray-900 bg-gray-100 px-1.5 py-0.5 rounded text-[11px]">
                {selectedVendor.number}
              </span>
              <span className="font-semibold text-gray-800 truncate">{selectedVendor.name}</span>
              {('vat' in selectedVendor && selectedVendor.vat) && (
                <span className="text-[10px] text-gray-400 font-mono truncate">
                  ({idLabel}: {selectedVendor.vat})
                </span>
              )}
            </div>
          ) : (
            <span className="text-gray-400 italic">— Elige o busca un proveedor en {companyName || 'BC'} —</span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0 text-gray-400">
          {loading && <span className="animate-spin text-xs">⏳</span>}
          <ChevronDown size={14} className={`transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>

      {/* Menú flotante renderizado en portal (evita recortes por overflow) */}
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
              zIndex: 999999,
            }}
            className="bg-white rounded-xl shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[380px] animate-in fade-in zoom-in-95 duration-100"
          >
            {/* Cabecera del buscador */}
            <div className="p-2 border-b border-gray-100 bg-gray-50/70 flex items-center gap-2 shrink-0">
              <div className="relative flex-1">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={`Buscar por nombre, código o ${idLabel}...`}
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-colors"
                />
                {searchingRemote ? (
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-indigo-500 text-[10px] animate-spin">
                    ⏳
                  </span>
                ) : query ? (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    <X size={12} />
                  </button>
                ) : null}
              </div>

              {onRefreshVendors && (
                <button
                  type="button"
                  onClick={async () => {
                    await onRefreshVendors();
                  }}
                  disabled={isRefreshingVendors}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-gray-700 bg-gray-50 border border-gray-200 rounded-lg hover:bg-gray-100 transition-colors shrink-0 shadow-2xs disabled:opacity-50"
                  title="Recargar proveedores en directo desde Business Central"
                >
                  <RefreshCw size={12} className={isRefreshingVendors ? 'animate-spin text-indigo-600' : ''} />
                  <span>Recargar</span>
                </button>
              )}
              {onOpenNewVendor && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenNewVendor();
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg hover:bg-indigo-100 transition-colors shrink-0 shadow-2xs"
                  title="Dar de alta nuevo proveedor en Business Central"
                >
                  <Plus size={13} />
                  <span>Nuevo</span>
                </button>
              )}
            </div>

            {/* Lista scrollable de resultados */}
            <div className="overflow-y-auto flex-1 p-1 divide-y divide-gray-50">
              {/* Sección 1: Candidatos detectados por OCR */}
              {filteredCandidates.length > 0 && (
                <div className="pb-1">
                  <div className="px-2.5 py-1 text-[10px] font-bold text-indigo-600 uppercase tracking-wider flex items-center gap-1 bg-indigo-50/40 rounded-md">
                    <Sparkles size={11} />
                    <span>Detectados en la Factura ({filteredCandidates.length})</span>
                  </div>
                  <div className="space-y-0.5 mt-0.5">
                    {filteredCandidates.map(c => {
                      const isSelected = selectedVendor?.number === c.number;
                      return (
                        <button
                          key={c.number}
                          type="button"
                          onClick={() => handleSelectVendor(c.number)}
                          className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-indigo-50 text-indigo-900 font-semibold'
                              : 'hover:bg-gray-50 text-gray-800'
                          }`}
                        >
                          <div className="truncate flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono font-bold text-indigo-700 bg-indigo-100/70 px-1.5 py-0.5 rounded text-[11px]">
                                {c.number}
                              </span>
                              <span className="font-bold text-gray-900">{c.name}</span>
                              {c.currency && (
                                <span className="text-[10px] text-gray-500 font-mono">[{c.currency}]</span>
                              )}
                            </div>
                            <div className="text-[11px] text-gray-500 mt-0.5 flex items-center gap-2 flex-wrap">
                              {c.vat && (
                                <span className="font-mono text-gray-700 font-medium">
                                  {idLabel}: {c.vat}
                                </span>
                              )}
                              {c.reasons && c.reasons.length > 0 && (
                                <span className="text-emerald-700 text-[10px]">
                                  ✓ {c.reasons.join(', ')}
                                </span>
                              )}
                            </div>
                          </div>
                          {isSelected && <Check size={14} className="text-indigo-600 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Sección 2: Todos los proveedores de la empresa en Business Central */}
              <div className="pt-1">
                <div className="px-2.5 py-1 text-[10px] font-bold text-gray-500 uppercase tracking-wider flex items-center justify-between">
                  <span>Proveedores en {companyName || 'Business Central'}</span>
                  <span className="font-mono text-[10px] text-gray-400">
                    {filteredVendors.length} {filteredVendors.length === 100 ? '+100' : ''}
                  </span>
                </div>

                {filteredVendors.length === 0 && filteredCandidates.length === 0 && (
                  <div className="p-4 text-center text-xs text-gray-400 flex flex-col items-center gap-1.5">
                    <AlertCircle size={16} />
                    <span>No se encontraron proveedores que coincidan con "{query}"</span>
                  </div>
                )}

                <div className="space-y-0.5 mt-0.5">
                  {filteredVendors.map(v => {
                    const isSelected = selectedVendor?.number === v.number;
                    return (
                      <button
                        key={v.number}
                        type="button"
                        onClick={() => handleSelectVendor(v.number)}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-50 text-indigo-900 font-semibold'
                            : 'hover:bg-gray-50 text-gray-700'
                        }`}
                      >
                        <div className="truncate flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-gray-700 bg-gray-100 px-1.5 py-0.5 rounded text-[11px]">
                              {v.number}
                            </span>
                            <span className="font-medium text-gray-900 truncate">{v.name}</span>
                            {v.currency && (
                              <span className="text-[10px] text-gray-400 font-mono">[{v.currency}]</span>
                            )}
                          </div>
                          {v.vat && (
                            <div className="text-[10px] text-gray-400 font-mono mt-0.5">
                              {idLabel}: {v.vat}
                              {v.invoices != null && v.invoices > 0 ? ` · ${v.invoices} facturas` : ''}
                            </div>
                          )}
                        </div>
                        {isSelected && <Check size={14} className="text-indigo-600 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Pie de modal */}
            <div className="p-1.5 border-t border-gray-100 bg-gray-50/50 text-[10px] text-gray-400 flex items-center justify-between px-3">
              <span>Escribe para filtrar en tiempo real</span>
              <span className="font-medium text-indigo-600">Empresa: {companyName || 'Activa'}</span>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
