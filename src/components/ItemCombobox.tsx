'use client';

import React, { useState, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronsUpDown, Check, Search, Loader2, X, Package } from 'lucide-react';
import type { BcItem } from '@/app/api/items/route';

interface ItemComboboxProps {
  value: string;
  items: BcItem[];
  loading?: boolean;
  disabled?: boolean;
  onChange: (itemNumber: string, itemName?: string, taxGroupCode?: string) => void;
  className?: string;
}

export function ItemCombobox({
  value,
  items,
  loading = false,
  disabled = false,
  onChange,
  className = '',
}: ItemComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [mounted, setMounted] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [coords, setCoords] = useState<{ top: number; left: number; width: number; flipUp: boolean }>({
    top: 0,
    left: 0,
    width: 440,
    flipUp: false,
  });

  useEffect(() => {
    setMounted(true);
  }, []);

  const selectedItem = useMemo(
    () => items.find(i => i.number.toLowerCase() === value?.toLowerCase()),
    [items, value]
  );

  const filtered = useMemo(() => {
    if (!search.trim()) return items.slice(0, 80);
    const q = search.toLowerCase().trim();
    return items
      .filter(i => i.number.toLowerCase().includes(q) || i.name.toLowerCase().includes(q))
      .slice(0, 80);
  }, [items, search]);

  const updateCoords = () => {
    if (!buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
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

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 50);
    } else {
      setSearch('');
    }
  }, [open]);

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
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const handleSelect = (item: BcItem) => {
    onChange(item.number, item.name, item.taxGroupCode);
    setOpen(false);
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
      <div className="p-2.5 bg-gradient-to-r from-gray-50 to-emerald-50/40 border-b border-gray-200 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5 text-gray-700 font-bold">
          <Package size={14} className="text-emerald-600" />
          <span>Catálogo de Artículos / Productos</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-gray-500 bg-white px-2 py-0.5 rounded-full border border-gray-200 shadow-2xs">
            {items.length} artículos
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

      <div className="p-2 border-b border-gray-200 bg-white flex items-center gap-2 shrink-0">
        <Search size={14} className="text-gray-400 shrink-0 ml-1" />
        <input
          ref={inputRef}
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Buscar artículo por código o descripción..."
          className="w-full bg-transparent border-0 text-xs focus:outline-none focus:ring-0 text-gray-900 placeholder-gray-400"
        />
        {search && (
          <button type="button" onClick={() => setSearch('')} className="text-gray-400 hover:text-gray-600 p-0.5">
            <X size={13} />
          </button>
        )}
      </div>

      <div className="overflow-y-auto flex-1 p-1 divide-y divide-gray-100 max-h-[280px]">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-gray-500">
            <Search size={22} className="mx-auto text-gray-300 mb-2" />
            <p className="font-medium">No se encontraron artículos con "{search}"</p>
          </div>
        ) : (
          filtered.map(item => {
            const isSelected = item.number === value;
            return (
              <button
                key={item.number}
                type="button"
                onClick={() => handleSelect(item)}
                className={`w-full text-left px-3 py-2 flex items-start gap-2.5 hover:bg-emerald-50/80 transition-colors rounded-lg group ${
                  isSelected ? 'bg-emerald-50 text-emerald-950 font-semibold' : 'text-gray-800'
                }`}
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-gray-100 border border-gray-200 text-gray-800 group-hover:border-emerald-300">
                      {item.number}
                    </span>
                    {item.taxGroupCode && (
                      <span className="text-[10px] bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded border border-blue-200 font-mono font-semibold">
                        {item.taxGroupCode}
                      </span>
                    )}
                  </div>
                  <div className="text-gray-700 truncate text-xs mt-1 font-medium group-hover:text-emerald-900">
                    {item.name}
                  </div>
                </div>
                {isSelected && <Check size={14} className="text-emerald-600 font-bold shrink-0 mt-1" />}
              </button>
            );
          })
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className={`relative inline-block ${className}`} ref={containerRef}>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled || loading}
        onClick={() => setOpen(!open)}
        className={`w-28 text-left text-xs font-mono px-2 py-1 border rounded-lg bg-white hover:bg-gray-50 flex items-center justify-between gap-1 transition-colors shadow-2xs ${
          !value ? 'border-red-400 text-gray-400' : 'border-gray-300 text-gray-900'
        } ${disabled ? 'opacity-50 cursor-not-allowed bg-gray-100' : 'cursor-pointer'}`}
        title={selectedItem ? `${selectedItem.number} · ${selectedItem.name}` : 'Seleccionar producto / artículo'}
      >
        <span className="truncate">{value || 'Nº art.'}</span>
        {loading ? (
          <Loader2 size={12} className="animate-spin text-gray-400 shrink-0" />
        ) : (
          <ChevronsUpDown size={12} className="text-gray-400 shrink-0" />
        )}
      </button>

      {typeof document !== 'undefined' && dropdownElement ? createPortal(dropdownElement, document.body) : null}
    </div>
  );
}
