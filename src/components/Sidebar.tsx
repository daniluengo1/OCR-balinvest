'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Building2,
  FileScan,
  LayoutDashboard,
  Settings,
  History,
  ReceiptText,
  Landmark,
  BookOpen,
  BarChart3,
  FileSpreadsheet,
  Sun,
  Moon,
  PanelLeft,
} from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';
import { useBranding, type ThemeMode } from '@/contexts/BrandingContext';
import { CompanyCombobox } from '@/components/CompanyCombobox';
import { SIN_BC, SIN_BC_LABEL } from '@/lib/memoria/sin-bc';
import { SinBcSelect } from '@/app/_informe/sin-bc-select';

import { useState, useEffect } from 'react';

export default function Sidebar() {
  const pathname = usePathname();
  const { companies, selectedCompany, setSelectedCompany, isLoading } = useCompany();
  const { branding, displayLogoUrl, updateBranding } = useBranding();
  const isDarkSidebar = branding.themeMode === 'night' || branding.themeMode === 'bam';
  const [enableOrdenesPago, setEnableOrdenesPago] = useState<boolean>(false);
  const [enableComptesAnuals, setEnableComptesAnuals] = useState<boolean>(false);
  const [enableInformesMensuales, setEnableInformesMensuales] = useState<boolean>(false);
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

      const storedInformes = localStorage.getItem('enable_informes_mensuales');
      if (storedInformes !== null) {
        setEnableInformesMensuales(storedInformes === 'true');
      } else {
        const matchInformes = document.cookie.match(/(?:^|;\s*)enable_informes_mensuales=([^;]*)/);
        if (matchInformes) {
          setEnableInformesMensuales(matchInformes[1] === 'true');
        }
      }
    } catch {}

    try {
      const storedExtractos = localStorage.getItem('enable_extractos_bancarios');
      if (storedExtractos !== null) setEnableExtractos(storedExtractos !== 'false');
    } catch {}

    fetch('/api/settings/modules', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (data.ok && typeof data.enableOrdenesPago === 'boolean') {
          const localStored = localStorage.getItem('enable_ordenes_pago');
          if (data.hasStored || data.enableOrdenesPago || localStored === null) {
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
          if (data.hasStored || data.enableComptesAnuals || localStoredComptes === null) {
            setEnableComptesAnuals(data.enableComptesAnuals);
            try {
              localStorage.setItem('enable_comptes_anuals', String(data.enableComptesAnuals));
            } catch {}
          }
        }
        if (data.ok && typeof data.enableInformesMensuales === 'boolean') {
          const localStoredInformes = localStorage.getItem('enable_informes_mensuales');
          if (data.hasStored || data.enableInformesMensuales || localStoredInformes === null) {
            setEnableInformesMensuales(data.enableInformesMensuales);
            try {
              localStorage.setItem('enable_informes_mensuales', String(data.enableInformesMensuales));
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
      if (typeof e.detail?.enableInformesMensuales === 'boolean') {
        setEnableInformesMensuales(e.detail.enableInformesMensuales);
      } else {
        const storedInformes = localStorage.getItem('enable_informes_mensuales');
        if (storedInformes !== null) setEnableInformesMensuales(storedInformes === 'true');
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
    ...(enableInformesMensuales ? [{ href: '/informes-mensuales', label: 'Informes mensuales', icon: BarChart3 }] : []),
    { href: '/audit', label: 'Registro de Actividad', icon: History },
    { href: '/settings', label: 'Setup', icon: Settings },
  ];

  return (
    <aside className="app-sidebar w-64 flex-shrink-0 border-r border-gray-200 bg-white flex flex-col h-full shadow-sm transition-colors duration-200">
      {/* Brand Header */}
      <div className="app-sidebar-header px-3 pt-3 pb-3 border-b border-gray-100 flex flex-col justify-center">
        {displayLogoUrl ? (
          <div className="w-full flex items-center justify-center px-1 py-0.5">
            <img
              src={displayLogoUrl}
              alt="Logo"
              className={`w-full h-auto object-contain object-center transition-all ${
                branding.logoSize === 'xl'
                  ? 'max-h-28 max-w-[236px]'
                  : branding.logoSize === 'md'
                    ? 'max-h-14 max-w-[196px]'
                    : 'max-h-24 max-w-[228px]'
              } ${isDarkSidebar && branding.logoInvertDark ? 'brightness-0 invert' : ''}`}
            />
          </div>
        ) : (
          <div className="flex items-center gap-2.5">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white font-bold shadow-md"
              style={{ backgroundColor: branding.topBarColor }}
            >
              BC
            </div>
            <div>
              <h1 className={`font-bold leading-none ${isDarkSidebar ? 'text-white' : 'text-gray-900'}`}>Gestión Empresa</h1>
              <span className={`text-[11px] font-medium ${isDarkSidebar ? 'text-zinc-400' : 'text-gray-500'}`}>Business Central 28.5</span>
            </div>
          </div>
        )}

        {/* Selector de Empresa Activa con Buscador Instantáneo */}
        <div className="app-sidebar-divider mt-4">
          <label className="text-[10px] font-semibold tracking-wider text-gray-400 uppercase flex items-center justify-between mb-1.5">
            <span className="flex items-center gap-1">
              <Building2 size={11} className={isDarkSidebar ? 'text-zinc-400' : 'text-indigo-600'} /> Empresa activa
            </span>
            {companies.length > 0 && (
              <span className="text-[9px] font-mono text-gray-400 font-normal">
                {companies.length} disp.
              </span>
            )}
          </label>
          {isLoading ? (
            <div className={`h-8 rounded-md animate-pulse ${isDarkSidebar ? 'bg-zinc-800' : 'bg-gray-100'}`} />
          ) : (
            <>
              {/* Primera opción: empresa sin datos en BC, que se lleva en Excel (Comptes Anuals). */}
              <CompanyCombobox
                companies={[{ id: SIN_BC, name: SIN_BC, displayName: SIN_BC_LABEL.es }, ...companies]}
                selectedCompany={selectedCompany}
                onSelect={setSelectedCompany}
              />
              {selectedCompany === SIN_BC && <SinBcSelect lang="es" />}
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
                  ? 'app-sidebar-nav-item-active bg-indigo-50 text-indigo-700 font-semibold shadow-sm border border-indigo-100/70'
                  : 'app-sidebar-nav-item text-gray-600 hover:bg-gray-50 hover:text-gray-900'
              }`}
              style={
                isActive && !isDarkSidebar
                  ? {
                      borderLeftWidth: '3px',
                      borderLeftColor: branding.topBarColor,
                    }
                  : undefined
              }
            >
              <Icon
                size={18}
                className={isActive ? (isDarkSidebar ? 'text-white' : 'text-indigo-600') : isDarkSidebar ? 'text-zinc-500' : 'text-gray-400'}
                style={isActive && !isDarkSidebar ? { color: branding.topBarColor } : undefined}
              />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Footer del Sidebar con selector rápido Día/Noche y estado de conexión */}
      <div className="app-sidebar-footer p-3 border-t border-gray-100 bg-gray-50/70 space-y-2.5">
        <div
          className={`grid grid-cols-3 gap-1 p-0.5 rounded-lg border text-[11px] font-medium ${
            isDarkSidebar ? 'bg-[#141417] border-white/10' : 'bg-white border-gray-200'
          }`}
          role="group"
          aria-label="Modo de pantalla"
        >
          {(
            [
              { mode: 'day' as ThemeMode, label: 'Día', Icon: Sun },
              { mode: 'bam' as ThemeMode, label: 'Barra', Icon: PanelLeft },
              { mode: 'night' as ThemeMode, label: 'Noche', Icon: Moon },
            ] as const
          ).map(({ mode, label, Icon }) => {
            const active = branding.themeMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => void updateBranding({ themeMode: mode })}
                title={mode === 'day' ? 'Modo Día' : mode === 'bam' ? 'Barra negra (estilo foto)' : 'Modo Noche'}
                className={`flex items-center justify-center gap-1 py-1 rounded-md transition-colors cursor-pointer ${
                  active
                    ? isDarkSidebar
                      ? 'bg-zinc-800 text-white font-semibold'
                      : 'bg-slate-900 text-white font-semibold'
                    : isDarkSidebar
                      ? 'text-zinc-400 hover:text-zinc-200'
                      : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                <Icon size={12} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between text-xs px-1">
          <span className={isDarkSidebar ? 'text-zinc-400 font-medium' : 'text-gray-500 font-medium'}>Estado API</span>
          <span className="flex items-center gap-1.5 text-emerald-500 font-medium">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Conectado
          </span>
        </div>
        <div className={`text-[11px] flex items-center justify-between px-1 ${isDarkSidebar ? 'text-zinc-500' : 'text-gray-400'}`}>
          <span>Microsoft Dynamics 365</span>
          <span className="font-mono">v2.0</span>
        </div>
      </div>
    </aside>
  );
}
