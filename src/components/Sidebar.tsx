'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Building2, FileScan, LayoutDashboard, Settings, History, CheckCircle2, AlertCircle, ReceiptText, Landmark, BookOpen, FileSpreadsheet } from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';
import { CompanyCombobox } from '@/components/CompanyCombobox';
import { SIN_BC, SIN_BC_LABEL } from '@/lib/memoria/sin-bc';

import { useState, useEffect } from 'react';

export default function Sidebar() {
  const pathname = usePathname();
  const { companies, selectedCompany, setSelectedCompany, isLoading } = useCompany();
  const [enableOrdenesPago, setEnableOrdenesPago] = useState<boolean>(false);
  const [enableComptesAnuals, setEnableComptesAnuals] = useState<boolean>(false);
  const [enableExtractos, setEnableExtractos] = useState<boolean>(true);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('enable_ordenes_pago');
      if (stored !== null) {
        setEnableOrdenesPago(stored === 'true');
      } else {
        const match = document.cookie.match(/(?:^|;\s*)enable_ordenes_pago=([^;]*)/);
        if (match) {
          setEnableOrdenesPago(match[1] === 'true');
        }
      }

      const storedComptes = localStorage.getItem('enable_comptes_anuals');
      if (storedComptes !== null) {
        setEnableComptesAnuals(storedComptes === 'true');
      } else {
        const matchComptes = document.cookie.match(/(?:^|;\s*)enable_comptes_anuals=([^;]*)/);
        if (matchComptes) {
          setEnableComptesAnuals(matchComptes[1] === 'true');
        }
      }
    } catch {}

    try {
      const storedExtractos = localStorage.getItem('enable_extractos_bancarios');
      if (storedExtractos !== null) setEnableExtractos(storedExtractos !== 'false');
    } catch {}

    fetch('/api/settings/modules')
      .then(res => res.json())
      .then(data => {
        if (data.ok && typeof data.enableOrdenesPago === 'boolean') {
          const localStored = localStorage.getItem('enable_ordenes_pago');
          if (data.enableOrdenesPago || localStored === null) {
            setEnableOrdenesPago(data.enableOrdenesPago);
            try {
              localStorage.setItem('enable_ordenes_pago', String(data.enableOrdenesPago));
            } catch {}
          }
        }
        if (data.ok && typeof data.enableExtractos === 'boolean') {
          setEnableExtractos(data.enableExtractos);
          try {
            localStorage.setItem('enable_extractos_bancarios', String(data.enableExtractos));
          } catch {}
        }
        if (data.ok && typeof data.enableComptesAnuals === 'boolean') {
          const localStoredComptes = localStorage.getItem('enable_comptes_anuals');
          if (data.enableComptesAnuals || localStoredComptes === null) {
            setEnableComptesAnuals(data.enableComptesAnuals);
            try {
              localStorage.setItem('enable_comptes_anuals', String(data.enableComptesAnuals));
            } catch {}
          }
        }
      })
      .catch(() => {});

    const handleModulesUpdated = (e: any) => {
      if (typeof e.detail?.enableExtractos === 'boolean') setEnableExtractos(e.detail.enableExtractos);
      if (typeof e.detail?.enableOrdenesPago === 'boolean') {
        setEnableOrdenesPago(e.detail.enableOrdenesPago);
      } else {
        const stored = localStorage.getItem('enable_ordenes_pago');
        if (stored !== null) setEnableOrdenesPago(stored === 'true');
      }
      if (typeof e.detail?.enableComptesAnuals === 'boolean') {
        setEnableComptesAnuals(e.detail.enableComptesAnuals);
      } else {
        const storedComptes = localStorage.getItem('enable_comptes_anuals');
        if (storedComptes !== null) setEnableComptesAnuals(storedComptes === 'true');
      }
    };

    window.addEventListener('settings:modules_updated', handleModulesUpdated);
    return () => window.removeEventListener('settings:modules_updated', handleModulesUpdated);
  }, []);

  const menuItems = [
    { href: '/', label: 'Panel Principal', icon: LayoutDashboard },
    { href: '/ocr', label: 'OCR Facturas Compra', icon: FileScan },
    { href: '/ocr-ventas', label: 'OCR Facturas Venta', icon: ReceiptText },
    ...(enableExtractos ? [{ href: '/extractos', label: 'Extractos Bancarios', icon: FileSpreadsheet }] : []),
    ...(enableOrdenesPago ? [{ href: '/ordenes-pago', label: 'Órdenes de Pago (Confirming)', icon: Landmark }] : []),
    ...(enableComptesAnuals ? [{ href: '/pig', label: 'Comptes Anuals (Andorra)', icon: BookOpen }] : []),
    { href: '/audit', label: 'Registro de Actividad', icon: History },
    { href: '/settings', label: 'Setup', icon: Settings },
  ];

  return (
    <aside className="w-64 flex-shrink-0 border-r border-gray-200 bg-white flex flex-col h-full shadow-sm">
      {/* Brand Header */}
      <div className="p-5 border-b border-gray-100 flex flex-col justify-center">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold shadow-md shadow-indigo-100">
            BC
          </div>
          <div>
            <h1 className="font-bold text-gray-900 leading-none">Gestión Empresa</h1>
            <span className="text-[11px] text-gray-500 font-medium">Business Central 28.5</span>
          </div>
        </div>

        {/* Selector de Empresa Activa con Buscador Instantáneo */}
        <div className="mt-4">
          <label className="text-[10px] font-semibold tracking-wider text-gray-400 uppercase flex items-center justify-between mb-1.5">
            <span className="flex items-center gap-1">
              <Building2 size={11} className="text-indigo-600" /> Empresa activa
            </span>
            {companies.length > 0 && (
              <span className="text-[9px] font-mono text-gray-400 font-normal">
                {companies.length} disp.
              </span>
            )}
          </label>
          {isLoading ? (
            <div className="h-8 bg-gray-100 rounded-md animate-pulse" />
          ) : (
            <>
              {/* Primera opción: empresa sin datos en BC, que se lleva en Excel (Comptes Anuals). */}
              <CompanyCombobox
                companies={[{ id: SIN_BC, name: SIN_BC, displayName: SIN_BC_LABEL.es }, ...companies]}
                selectedCompany={selectedCompany}
                onSelect={setSelectedCompany}
              />
              {companies.length === 0 && (
                <div className="mt-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md p-2">
                  Sin empresas (configura BC en Ajustes)
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Navegación Principal */}
      <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
        {menuItems.map((item) => {
          const Icon = item.icon;
          const isComptesRoute =
            item.href === '/pig' &&
            (pathname.startsWith('/pig') ||
              pathname.startsWith('/balanc') ||
              pathname.startsWith('/memoria') ||
              pathname.startsWith('/seguiment'));
          const isActive =
            isComptesRoute ||
            pathname === item.href ||
            (item.href !== '/' && pathname.startsWith(item.href));
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${
                isActive
                  ? 'bg-indigo-50 text-indigo-700 font-semibold shadow-sm border border-indigo-100/70'
                  : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
              }`}
            >
              <Icon size={18} className={isActive ? 'text-indigo-600' : 'text-gray-400'} />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Footer del Sidebar con estado de conexión */}
      <div className="p-4 border-t border-gray-100 bg-gray-50/50">
        <div className="flex items-center justify-between text-xs">
          <span className="text-gray-500 font-medium">Estado API</span>
          <span className="flex items-center gap-1.5 text-emerald-600 font-medium">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Conectado
          </span>
        </div>
        <div className="mt-2 text-[11px] text-gray-400 flex items-center justify-between">
          <span>Microsoft Dynamics 365</span>
          <span className="font-mono">v2.0</span>
        </div>
      </div>
    </aside>
  );
}
