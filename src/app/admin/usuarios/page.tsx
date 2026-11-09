'use client';

export const dynamic = 'force-dynamic';

import { useState, useEffect } from 'react';
import {
  Users,
  UserPlus,
  Shield,
  Building,
  Key,
  CheckCircle2,
  XCircle,
  Edit2,
  Trash2,
  Search,
  RefreshCw,
  AlertCircle,
  X,
  Server,
  Database,
  Lock,
  Mail,
  User,
  ExternalLink,
  Sparkles,
} from 'lucide-react';

interface UserItem {
  id: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'USER';
  isActive: boolean;
  bcTenantId?: string | null;
  bcClientId?: string | null;
  bcEnvironment?: string | null;
  bcCompanyId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export default function AdminUsuariosPage() {
  const [users, setUsers] = useState<UserItem[]>([]);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'ADMIN' | 'USER'>('ALL');
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Estado del Modal
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserItem | null>(null);
  const [saving, setSaving] = useState(false);

  // Campos del formulario
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
    role: 'USER' as 'ADMIN' | 'USER',
    isActive: true,
    hasCustomBC: false,
    bcTenantId: '',
    bcClientId: '',
    bcClientSecret: '',
    bcEnvironment: 'Production',
    bcCompanyId: '',
  });

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [usersRes, meRes] = await Promise.all([
        fetch('/api/admin/users'),
        fetch('/api/auth/me'),
      ]);

      if (!usersRes.ok) {
        const err = await usersRes.json();
        throw new Error(err.error || 'Error al cargar usuarios');
      }

      const usersData = await usersRes.json();
      setUsers(usersData.users || []);

      if (meRes.ok) {
        const meData = await meRes.json();
        setCurrentUser(meData.user);
      }
    } catch (err: any) {
      setError(err.message || 'Error de conexión');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const openCreateModal = () => {
    setEditingUser(null);
    setFormData({
      name: '',
      email: '',
      password: '',
      role: 'USER',
      isActive: true,
      hasCustomBC: false,
      bcTenantId: '',
      bcClientId: '',
      bcClientSecret: '',
      bcEnvironment: 'Production',
      bcCompanyId: '',
    });
    setIsModalOpen(true);
  };

  const openEditModal = (u: UserItem) => {
    setEditingUser(u);
    setFormData({
      name: u.name,
      email: u.email,
      password: '', // Dejar en blanco para mantener la contraseña existente
      role: u.role,
      isActive: u.isActive,
      hasCustomBC: !!(u.bcTenantId || u.bcClientId),
      bcTenantId: u.bcTenantId || '',
      bcClientId: u.bcClientId || '',
      bcClientSecret: '', // Dejar en blanco para mantener el secreto existente
      bcEnvironment: u.bcEnvironment || 'Production',
      bcCompanyId: u.bcCompanyId || '',
    });
    setIsModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const payload: any = {
        name: formData.name,
        email: formData.email,
        role: formData.role,
        isActive: formData.isActive,
      };

      if (editingUser) {
        payload.id = editingUser.id;
      }

      if (formData.password) {
        payload.password = formData.password;
      }

      // Si tiene BC personalizado activado
      if (formData.hasCustomBC) {
        payload.bcTenantId = formData.bcTenantId;
        payload.bcClientId = formData.bcClientId;
        payload.bcEnvironment = formData.bcEnvironment;
        payload.bcCompanyId = formData.bcCompanyId;
        if (formData.bcClientSecret) {
          payload.bcClientSecret = formData.bcClientSecret;
        }
      } else {
        payload.bcTenantId = null;
        payload.bcClientId = null;
        payload.bcClientSecret = null;
        payload.bcEnvironment = null;
        payload.bcCompanyId = null;
      }

      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Error al guardar usuario');
      }

      setSuccessMessage(editingUser ? 'Usuario actualizado correctamente.' : 'Usuario creado con éxito.');
      setIsModalOpen(false);
      loadData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (u: UserItem) => {
    if (!confirm(`¿Estás seguro de que deseas eliminar al usuario "${u.name}" (${u.email})? Esta acción no se puede deshacer.`)) {
      return;
    }

    try {
      const res = await fetch(`/api/admin/users?id=${u.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Error al eliminar');
      }
      setSuccessMessage(`Usuario ${u.name} eliminado.`);
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const filteredUsers = users.filter((u) => {
    const matchesSearch =
      u.name.toLowerCase().includes(search.toLowerCase()) ||
      u.email.toLowerCase().includes(search.toLowerCase()) ||
      (u.bcTenantId && u.bcTenantId.toLowerCase().includes(search.toLowerCase()));
    const matchesRole = roleFilter === 'ALL' || u.role === roleFilter;
    return matchesSearch && matchesRole;
  });

  const totalUsers = users.length;
  const activeUsers = users.filter((u) => u.isActive).length;
  const customBcUsers = users.filter((u) => u.bcTenantId && u.bcClientId).length;
  const adminUsers = users.filter((u) => u.role === 'ADMIN').length;

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Encabezado Principal */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 bg-cyan-100 text-cyan-800 rounded-xl">
              <Users size={22} />
            </span>
            <h1 className="text-2xl font-bold text-slate-900">Gestión de Usuarios y Clientes</h1>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Administra las cuentas de acceso a BeCentis OCR y asigna instancias dedicadas de Microsoft Business Central.
          </p>
        </div>

        <button
          onClick={openCreateModal}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white font-semibold text-sm rounded-xl shadow-md shadow-cyan-900/10 active:scale-[0.99] transition-all cursor-pointer"
        >
          <UserPlus size={16} />
          <span>Dar de Alta Usuario</span>
        </button>
      </div>

      {/* Alertas */}
      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle size={18} className="text-rose-500 shrink-0" />
            <span>{error}</span>
          </div>
          <button onClick={() => setError(null)} className="text-rose-400 hover:text-rose-600">
            <X size={16} />
          </button>
        </div>
      )}

      {successMessage && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={18} className="text-emerald-500 shrink-0" />
            <span>{successMessage}</span>
          </div>
          <button onClick={() => setSuccessMessage(null)} className="text-emerald-400 hover:text-emerald-600">
            <X size={16} />
          </button>
        </div>
      )}

      {/* Tarjetas de Métricas */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-cyan-50 text-cyan-700 rounded-lg">
            <Users size={20} />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Total Usuarios</p>
            <p className="text-2xl font-bold text-slate-800">{totalUsers}</p>
          </div>
        </div>

        <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-emerald-50 text-emerald-700 rounded-lg">
            <CheckCircle2 size={20} />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Cuentas Activas</p>
            <p className="text-2xl font-bold text-emerald-600">{activeUsers}</p>
          </div>
        </div>

        <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-indigo-50 text-indigo-700 rounded-lg">
            <Server size={20} />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">BC Personalizado (SaaS)</p>
            <p className="text-2xl font-bold text-indigo-600">{customBcUsers}</p>
          </div>
        </div>

        <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-purple-50 text-purple-700 rounded-lg">
            <Shield size={20} />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Administradores</p>
            <p className="text-2xl font-bold text-purple-700">{adminUsers}</p>
          </div>
        </div>
      </div>

      {/* Barra de Filtros y Búsqueda */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-slate-200">
        <div className="relative w-full sm:w-80">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nombre, email o tenant..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-cyan-500 focus:bg-white"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as any)}
            className="text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-700 focus:outline-none focus:ring-2 focus:ring-cyan-500"
          >
            <option value="ALL">Todos los roles</option>
            <option value="USER">Solo Clientes</option>
            <option value="ADMIN">Solo Administradores</option>
          </select>

          <button
            onClick={loadData}
            title="Refrescar listado"
            className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors border border-slate-200"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Tabla de Usuarios */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-400 text-sm">
            <RefreshCw size={24} className="animate-spin mx-auto mb-2 text-cyan-600" />
            <span>Cargando usuarios...</span>
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="p-12 text-center text-slate-400 text-sm">
            <Users size={32} className="mx-auto mb-2 text-slate-300" />
            <p className="font-semibold text-slate-700">No se encontraron usuarios</p>
            <p className="text-xs text-slate-400 mt-1">
              Prueba a cambiar los criterios de búsqueda o da de alta un nuevo cliente.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200 uppercase tracking-wider text-[11px]">
                  <th className="py-3.5 px-4">Usuario</th>
                  <th className="py-3.5 px-3">Rol</th>
                  <th className="py-3.5 px-3">Estado</th>
                  <th className="py-3.5 px-4">Instancia Business Central</th>
                  <th className="py-3.5 px-3">Fecha Alta</th>
                  <th className="py-3.5 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {filteredUsers.map((u) => {
                  const isCurrent = currentUser?.id === u.id;
                  const hasCustomBc = !!(u.bcTenantId && u.bcClientId);

                  return (
                    <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                      {/* Nombre y Email */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center font-bold text-slate-600 text-xs">
                            {u.name.charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                              <span>{u.name}</span>
                              {isCurrent && (
                                <span className="px-1.5 py-0.2 bg-cyan-100 text-cyan-800 text-[10px] font-semibold rounded">
                                  Tú
                                </span>
                              )}
                            </div>
                            <span className="text-slate-400 text-[11px]">{u.email}</span>
                          </div>
                        </div>
                      </td>

                      {/* Rol */}
                      <td className="py-3.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold text-[10px] uppercase tracking-wide ${
                            u.role === 'ADMIN'
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : 'bg-cyan-50 text-cyan-800 border border-cyan-200'
                          }`}
                        >
                          {u.role === 'ADMIN' ? (
                            <>
                              <Shield size={11} /> Admin
                            </>
                          ) : (
                            <>
                              <User size={11} /> Cliente
                            </>
                          )}
                        </span>
                      </td>

                      {/* Estado */}
                      <td className="py-3.5 px-3">
                        {u.isActive ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            Activo
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-rose-50 text-rose-700 border border-rose-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                            Inactivo
                          </span>
                        )}
                      </td>

                      {/* Configuración Business Central */}
                      <td className="py-3.5 px-4">
                        {hasCustomBc ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1 text-indigo-700 font-semibold">
                              <Sparkles size={12} className="text-indigo-500" />
                              <span>Instancia Dedicada</span>
                              <span className="text-[10px] px-1 bg-indigo-100 rounded font-normal text-indigo-800">
                                {u.bcEnvironment || 'Production'}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-slate-400 truncate max-w-xs" title={u.bcTenantId || ''}>
                              Tenant: {u.bcTenantId?.slice(0, 14)}...
                            </div>
                          </div>
                        ) : (
                          <div className="text-slate-400 italic text-[11px] flex items-center gap-1">
                            <Database size={12} />
                            <span>Conexión global compartida</span>
                          </div>
                        )}
                      </td>

                      {/* Fecha de alta */}
                      <td className="py-3.5 px-3 text-slate-400 text-[11px]">
                        {new Date(u.createdAt).toLocaleDateString('es-ES', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </td>

                      {/* Acciones */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            onClick={() => openEditModal(u)}
                            className="p-1.5 text-slate-500 hover:text-cyan-700 hover:bg-cyan-50 rounded-lg transition-colors"
                            title="Editar usuario y BC"
                          >
                            <Edit2 size={14} />
                          </button>
                          <button
                            onClick={() => handleDelete(u)}
                            disabled={isCurrent}
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                            title={isCurrent ? 'No puedes eliminarte a ti mismo' : 'Eliminar usuario'}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal Crear / Editar Usuario */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fadeIn">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
            {/* Header del Modal */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-cyan-100 text-cyan-800 rounded-lg">
                  {editingUser ? <Edit2 size={18} /> : <UserPlus size={18} />}
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {editingUser ? `Editar Usuario: ${editingUser.name}` : 'Dar de Alta Nuevo Usuario'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Configura las credenciales de acceso y la conexión a Microsoft Dynamics 365
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* Contenido del Formulario */}
            <form onSubmit={handleSave} className="overflow-y-auto p-6 space-y-6 flex-1 text-xs">
              {/* Sección 1: Datos de Acceso */}
              <div>
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                  <User size={14} className="text-cyan-600" />
                  1. Datos de Acceso y Cuenta
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Nombre o Razón Social *
                    </label>
                    <input
                      type="text"
                      required
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      placeholder="ej. Juan Gómez o Distribuciones Balaguer"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Correo Electrónico (Login) *
                    </label>
                    <input
                      type="email"
                      required
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      placeholder="usuario@cliente.com"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Contraseña {editingUser ? '(dejar en blanco para no cambiar)' : '*'}
                    </label>
                    <input
                      type="password"
                      required={!editingUser}
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      placeholder={editingUser ? '••••••••••••' : 'Mínimo 6 caracteres'}
                      minLength={editingUser && !formData.password ? undefined : 6}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Rol de Usuario
                    </label>
                    <select
                      value={formData.role}
                      onChange={(e) => setFormData({ ...formData, role: e.target.value as any })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-cyan-500 font-medium"
                    >
                      <option value="USER">Cliente / Usuario estándar</option>
                      <option value="ADMIN">Administrador de la Plataforma</option>
                    </select>
                  </div>
                </div>

                <div className="mt-3 flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="isActiveCheckbox"
                    checked={formData.isActive}
                    onChange={(e) => setFormData({ ...formData, isActive: e.target.checked })}
                    className="w-4 h-4 text-cyan-600 rounded border-slate-300 focus:ring-cyan-500"
                  />
                  <label htmlFor="isActiveCheckbox" className="font-semibold text-slate-700 select-none cursor-pointer">
                    Cuenta activa (permite el inicio de sesión)
                  </label>
                </div>
              </div>

              {/* Sección 2: Configuración Multi-tenant de Business Central */}
              <div className="pt-4 border-t border-slate-200">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                    <Server size={14} className="text-indigo-600" />
                    2. Instancia de Business Central (SaaS Multi-tenant)
                  </h3>

                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.hasCustomBC}
                      onChange={(e) => setFormData({ ...formData, hasCustomBC: e.target.checked })}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600"></div>
                    <span className="ml-2 text-xs font-semibold text-slate-600">
                      {formData.hasCustomBC ? 'Dedicada para este cliente' : 'Usar Global'}
                    </span>
                  </label>
                </div>

                <p className="text-[11px] text-slate-500 mb-4">
                  Si activas esta opción, cuando este cliente inicie sesión la plataforma utilizará directamente su Tenant y App Registration sin que deba configurar nada en su equipo.
                </p>

                {formData.hasCustomBC ? (
                  <div className="space-y-3 bg-indigo-50/50 p-4 rounded-xl border border-indigo-100 animate-fadeIn">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Microsoft Entra Tenant ID (Directorio) *
                      </label>
                      <input
                        type="text"
                        required={formData.hasCustomBC}
                        value={formData.bcTenantId}
                        onChange={(e) => setFormData({ ...formData, bcTenantId: e.target.value })}
                        placeholder="ej. e9cf8bf3-1d78-4f23-94f9-9a494d01dc4e"
                        className="w-full font-mono text-[11px] px-3 py-2 bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          Client ID (Application ID) *
                        </label>
                        <input
                          type="text"
                          required={formData.hasCustomBC}
                          value={formData.bcClientId}
                          onChange={(e) => setFormData({ ...formData, bcClientId: e.target.value })}
                          placeholder="ej. 6b5e0661-54fc-407e-8c2b-b447b79a9a23"
                          className="w-full font-mono text-[11px] px-3 py-2 bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          Client Secret {editingUser ? '(dejar vacío para mantener el actual)' : '*'}
                        </label>
                        <input
                          type="password"
                          required={formData.hasCustomBC && !editingUser}
                          value={formData.bcClientSecret}
                          onChange={(e) => setFormData({ ...formData, bcClientSecret: e.target.value })}
                          placeholder="••••••••••••••••••••"
                          className="w-full font-mono text-[11px] px-3 py-2 bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          Entorno de Business Central
                        </label>
                        <input
                          type="text"
                          value={formData.bcEnvironment}
                          onChange={(e) => setFormData({ ...formData, bcEnvironment: e.target.value })}
                          placeholder="Production o Sandbox"
                          className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          ID / Nombre Empresa Predeterminada (Opcional)
                        </label>
                        <input
                          type="text"
                          value={formData.bcCompanyId}
                          onChange={(e) => setFormData({ ...formData, bcCompanyId: e.target.value })}
                          placeholder="ej. JSV Información en Movimiento, S.L."
                          className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-500 text-[11px] flex items-center gap-2">
                    <Database size={15} className="text-slate-400" />
                    <span>Este cliente heredará la conexión configurada a nivel global de la plataforma.</span>
                  </div>
                )}
              </div>

              {/* Botones de acción */}
              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-xl hover:bg-slate-50 font-medium transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white font-semibold rounded-xl shadow-sm transition-all disabled:opacity-50 cursor-pointer flex items-center gap-2"
                >
                  {saving ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Guardando...</span>
                    </>
                  ) : (
                    <span>{editingUser ? 'Guardar Cambios' : 'Crear Usuario'}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
