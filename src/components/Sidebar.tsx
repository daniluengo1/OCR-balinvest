'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Building2,
  FileScan,
  LayoutDashboard,
  Settings,
  History,
  CheckCircle2,
  AlertCircle,
  ReceiptText,
  Users,
  LogOut,
  UserCheck,
  Shield,
} from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { companies, selectedCompany, setSelectedCompany, isLoading } = useCompany();

  const [user, setUser] = useState<{
    id: string;
    email: string;
    name: string;
    role: string;
    hasCustomBC?: boolean;
  } | null>(null);

  // No mostrar el Sidebar en la pantalla de Login
  if (pathname === '/login') {
    return null;
  }

  useEffect(() => {
    let mounted = true;
    async function loadUser() {
      try {
        const res = await fetch('/api/auth/me');
        if (res.ok) {
          const data = await res.json();
          if (mounted && data.ok) {
            setUser(data.user);
          }
        }
      } catch (e) {
        // Silencioso si no está autenticado
      }
    }
    loadUser();
    return () => {
      mounted = false;
    };
  }, [pathname]);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {}
    window.location.href = '/login';
  };

  const menuItems = [
    { href: '/', label: 'Panel Principal', icon: LayoutDashboard },
    { href: '/ocr', label: 'OCR Facturas Compra', icon: FileScan },
    { href: '/ocr-ventas', label: 'OCR Facturas Venta', icon: ReceiptText },
    { href: '/audit', label: 'Registro de Actividad', icon: History },
    { href: '/settings', label: 'Conexión Business Central', icon: Settings },
  ];

  // Si el usuario es Administrador, agregamos el módulo de gestión de usuarios
  if (user?.role === 'ADMIN') {
    menuItems.push({ href: '/admin/usuarios', label: 'Gestión Usuarios', icon: Users });
  }

  return (
    <aside className="w-64 flex-shrink-0 border-r border-gray-200 bg-white flex flex-col h-full shadow-sm">
      {/* Brand Header con Logo Oficial de BeCentis */}
      <div className="p-4 border-b border-gray-100 flex flex-col justify-center bg-gradient-to-b from-slate-50/50 to-white">
        <div className="flex items-center gap-3">
          <div className="h-10 w-28 relative flex items-center">
            <img
              src="/becentis-logo.png"
              alt="BeCentis Logo"
              className="max-h-9 w-auto object-contain"
            />
          </div>
          <div className="border-l border-slate-200 pl-2">
            <h1 className="font-extrabold text-sm text-slate-900 tracking-tight leading-none">OCR</h1>
            <span className="text-[10px] text-cyan-600 font-semibold uppercase tracking-wider">Business Central</span>
          </div>
        </div>

        {/* Selector de Empresa Activa */}
        <div className="mt-4 pt-3 border-t border-slate-100">
          <label className="text-[10px] font-semibold tracking-wider text-gray-400 uppercase flex items-center gap-1 mb-1.5">
            <Building2 size={11} className="text-cyan-600" /> Empresa activa
          </label>
          {isLoading ? (
            <div className="h-8 bg-gray-100 rounded-md animate-pulse" />
          ) : companies.length > 0 ? (
            <select
              value={selectedCompany}
              onChange={(e) => setSelectedCompany(e.target.value)}
              className="w-full text-xs font-semibold border border-gray-200 rounded-lg px-2.5 py-1.5 bg-slate-50 text-slate-800 focus:outline-none focus:ring-2 focus:ring-cyan-500 transition-all cursor-pointer"
            >
              {companies.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.displayName || c.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md p-2">
              Sin empresas (configura BC en Ajustes)
            </div>
          )}
        </div>
      </div>

      {/* Navegación Principal */}
      <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
        {menuItems.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href));
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${
                isActive
                  ? 'bg-cyan-50 text-cyan-800 font-semibold shadow-sm border border-cyan-100/70'
                  : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
              }`}
            >
              <Icon size={18} className={isActive ? 'text-cyan-600' : 'text-gray-400'} />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Pie de navegación con Usuario Activo y Estado de BC */}
      <div className="p-3 border-t border-gray-200 bg-slate-50/80 space-y-2.5">
        {/* Estado Conexión BC */}
        <div className="flex items-center justify-between text-[11px] px-1">
          <div className="flex items-center gap-1.5">
            {companies.length > 0 ? (
              <>
                <CheckCircle2 size={13} className="text-emerald-500" />
                <span className="text-emerald-700 font-semibold">Conectado a BC</span>
              </>
            ) : (
              <>
                <AlertCircle size={13} className="text-amber-500" />
                <span className="text-amber-700 font-medium">BC Desconectado</span>
              </>
            )}
          </div>
          <span className="text-gray-400 text-[10px] font-mono">v28.5</span>
        </div>

        {/* Tarjeta de Usuario y Desconexión */}
        {user ? (
          <div className="p-2 bg-white rounded-xl border border-slate-200 shadow-xs flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-800 truncate block">
                  {user.name}
                </span>
              </div>
              <div className="flex items-center gap-1 mt-0.5">
                <span
                  className={`text-[9px] font-bold px-1.5 py-0.2 rounded uppercase ${
                    user.role === 'ADMIN'
                      ? 'bg-purple-100 text-purple-700'
                      : 'bg-cyan-100 text-cyan-800'
                  }`}
                >
                  {user.role === 'ADMIN' ? 'Admin' : 'Cliente'}
                </span>
                <span className="text-[10px] text-slate-400 truncate">{user.email}</span>
              </div>
            </div>
            <button
              onClick={handleLogout}
              title="Cerrar sesión"
              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
            >
              <LogOut size={16} />
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between px-1">
            <span className="text-xs text-slate-500">Sesión activa</span>
            <button
              onClick={handleLogout}
              className="text-xs text-slate-500 hover:text-rose-600 flex items-center gap-1"
            >
              <LogOut size={13} />
              <span>Salir</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
