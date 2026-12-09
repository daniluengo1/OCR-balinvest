'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  Layers,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';

interface PublicSubtenant {
  id: string;
  label: string;
  tenantId: string;
  clientId: string;
  environment: string;
  hasSecret: boolean;
}

export function SubtenantsSettingsCard({
  primaryTenantId,
  primaryClientId,
}: {
  primaryTenantId?: string;
  primaryClientId?: string;
}) {
  const { refreshCompanies } = useCompany();
  const [subtenants, setSubtenants] = useState<PublicSubtenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [environment, setEnvironment] = useState('Production');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [hasExistingSecret, setHasExistingSecret] = useState(false);

  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/bc-subtenants', { cache: 'no-store' });
      const data = await res.json();
      if (data.ok && Array.isArray(data.subtenants)) {
        setSubtenants(data.subtenants);
      }
    } catch {
      // silencioso
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openNewForm = () => {
    setEditingId(null);
    setLabel(`Subtenant ${subtenants.length + 2}`);
    setTenantId(primaryTenantId || '');
    setEnvironment('Production');
    setClientId(primaryClientId || '');
    setClientSecret('');
    setHasExistingSecret(false);
    setNotice(null);
    setShowForm(true);
  };

  const openEditForm = (s: PublicSubtenant) => {
    setEditingId(s.id);
    setLabel(s.label);
    setTenantId(s.tenantId);
    setEnvironment(s.environment);
    setClientId(s.clientId);
    setClientSecret('');
    setHasExistingSecret(s.hasSecret);
    setNotice(null);
    setShowForm(true);
  };

  const handleSave = async (testConnection: boolean) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/bc-subtenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingId || undefined,
          label,
          tenantId,
          clientId,
          clientSecret: clientSecret || undefined,
          environment,
          testConnection,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({ type: 'err', text: data.error || 'No se pudo guardar el subtenant.' });
        return;
      }
      setSubtenants(data.subtenants || []);
      setShowForm(false);
      setEditingId(null);
      setClientSecret('');
      const countTxt =
        typeof data.companiesCount === 'number'
          ? ` Conectado (${data.companiesCount} empresas encontradas).`
          : '';
      setNotice({
        type: 'ok',
        text: `Subtenant «${label}» guardado correctamente.${countTxt} Ya aparecen sus empresas en «Empresa activa» para todos los usuarios.`,
      });
      await refreshCompanies();
    } catch (e: any) {
      setNotice({ type: 'err', text: e?.message || 'Error de conexión.' });
    } finally {
      setBusy(false);
    }
  };

  const handleTestExisting = async (s: PublicSubtenant) => {
    setTestingId(s.id);
    setNotice(null);
    try {
      const res = await fetch('/api/bc-subtenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: s.id,
          label: s.label,
          tenantId: s.tenantId,
          clientId: s.clientId,
          environment: s.environment,
          testOnly: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({ type: 'err', text: `Error en «${s.label}»: ${data.error || 'Fallo de conexión'}` });
      } else {
        setNotice({
          type: 'ok',
          text: `«${s.label}» conectado correctamente: ${data.companiesCount} empresa(s) disponibles${
            data.sampleCompanies?.length ? ` (ej. ${data.sampleCompanies.slice(0, 3).join(', ')})` : ''
          }.`,
        });
      }
    } catch (e: any) {
      setNotice({ type: 'err', text: e?.message || 'Error de red.' });
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (s: PublicSubtenant) => {
    if (!confirm(`¿Eliminar el subtenant «${s.label}»? Sus empresas dejarán de aparecer en el selector.`)) return;
    setNotice(null);
    try {
      const res = await fetch(`/api/bc-subtenants?id=${encodeURIComponent(s.id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.ok) {
        setSubtenants(data.subtenants || []);
        setNotice({ type: 'ok', text: `Subtenant «${s.label}» eliminado.` });
        await refreshCompanies();
      } else {
        setNotice({ type: 'err', text: data.error || 'No se pudo eliminar.' });
      }
    } catch (e: any) {
      setNotice({ type: 'err', text: e?.message || 'Error de red.' });
    }
  };

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex items-start sm:items-center gap-3">
          <div className="p-2.5 bg-cyan-50 text-cyan-700 rounded-xl border border-cyan-200">
            <Layers size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-gray-900">
                Subtenants / Entornos BC Adicionales
              </h2>
              <span className="text-[11px] px-2.5 py-0.5 rounded-full font-semibold bg-cyan-50 text-cyan-800 border border-cyan-200">
                Multi-Tenant Gestoría ({subtenants.length})
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              Añade aquí subtenants o entornos adicionales de Business Central para la misma empresa/gestoría. Todas sus sociedades aparecerán unificadas automáticamente en el selector <strong>Empresa activa</strong> para todos los usuarios.
            </p>
          </div>
        </div>
        {!showForm && (
          <button
            type="button"
            onClick={openNewForm}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white shadow-sm cursor-pointer self-start sm:self-auto shrink-0"
          >
            <Plus size={14} />
            <span>Añadir Subtenant</span>
          </button>
        )}
      </div>

      {notice && (
        <div
          className={`rounded-lg border p-3 text-xs flex items-start gap-2 ${
            notice.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {notice.type === 'ok' ? (
            <CheckCircle2 size={15} className="text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle size={15} className="text-red-600 shrink-0 mt-0.5" />
          )}
          <span className="break-words">{notice.text}</span>
        </div>
      )}

      {/* Lista de subtenants configurados */}
      {loading ? (
        <div className="py-4 text-xs text-gray-500">Cargando subtenants…</div>
      ) : subtenants.length === 0 && !showForm ? (
        <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50/70 p-4 text-xs text-gray-500 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <span>
            No hay subtenants adicionales configurados. Si esta gestoría tiene sociedades repartidas en un segundo Tenant ID o en otro Entorno de Business Central, pulsa <strong>Añadir Subtenant</strong>.
          </span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {subtenants.map((s) => (
            <div
              key={s.id}
              className="rounded-lg border border-gray-200 bg-gray-50/60 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-bold text-gray-900">{s.label}</span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-50 text-cyan-800 border border-cyan-200">
                    Entorno: {s.environment}
                  </span>
                  {s.hasSecret && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Secret OK
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono text-gray-500 flex flex-wrap gap-x-4 gap-y-0.5">
                  <span>Tenant: {s.tenantId}</span>
                  <span>Client ID: {s.clientId}</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={testingId === s.id}
                  onClick={() => void handleTestExisting(s)}
                  className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-md border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={12} className={testingId === s.id ? 'animate-spin' : ''} />
                  <span>Probar</span>
                </button>
                <button
                  type="button"
                  onClick={() => openEditForm(s)}
                  className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-md border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 cursor-pointer"
                >
                  <Edit3 size={12} />
                  <span>Editar</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(s)}
                  className="inline-flex items-center gap-1 text-xs font-medium px-2 py-1.5 rounded-md border border-gray-300 bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-gray-500 cursor-pointer"
                  title="Eliminar subtenant"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Formulario Añadir / Editar Subtenant */}
      {showForm && (
        <div className="rounded-xl border border-cyan-200 bg-cyan-50/30 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-gray-900">
              {editingId ? `Editar subtenant «${label}»` : 'Nuevo Subtenant / Entorno BC'}
            </h3>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="text-gray-400 hover:text-gray-600 p-1 rounded cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Nombre / Etiqueta del Subtenant *
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Ej. Subtenant 2 · Empresas B"
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-800"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Entorno de Business Central *
              </label>
              <input
                type="text"
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
                placeholder="Ej. Production, Production2, PRODSTR2"
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white font-mono text-gray-800"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Tenant ID (Microsoft Entra) *
              </label>
              <input
                type="text"
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white font-mono text-gray-800"
              />
              <span className="text-[11px] text-gray-400 mt-0.5 block">
                Puede ser otro Tenant ID distinto o el mismo con un Entorno BC diferente.
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Client ID (Application ID) *
              </label>
              <input
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="Application ID de Azure"
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white font-mono text-gray-800"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Client Secret (Valor, no ID) {Boolean(primaryTenantId && primaryClientId && tenantId.trim().toLowerCase() === primaryTenantId.trim().toLowerCase() && clientId.trim().toLowerCase() === primaryClientId.trim().toLowerCase()) ? '(opcional si reutilizas el principal)' : '*'}
              </label>
              <input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={
                  hasExistingSecret
                    ? '•••••••••••••••• (Guardado — déjalo vacío para mantener el actual)'
                    : primaryTenantId &&
                        primaryClientId &&
                        tenantId.trim().toLowerCase() === primaryTenantId.trim().toLowerCase() &&
                        clientId.trim().toLowerCase() === primaryClientId.trim().toLowerCase()
                      ? 'Déjalo vacío para reutilizar el Client Secret principal (o pega aquí el Valor del secreto)'
                      : 'Pega aquí el Valor del secreto (no el ID de secreto) de Azure'
                }
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white font-mono text-gray-800"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-cyan-200/60">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="text-xs font-medium px-3 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={
                busy ||
                !label.trim() ||
                !tenantId.trim() ||
                !clientId.trim() ||
                (!clientSecret.trim() &&
                  !hasExistingSecret &&
                  !(
                    primaryTenantId &&
                    primaryClientId &&
                    tenantId.trim().toLowerCase() === primaryTenantId.trim().toLowerCase() &&
                    clientId.trim().toLowerCase() === primaryClientId.trim().toLowerCase()
                  ))
              }
              onClick={() => void handleSave(false)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 cursor-pointer disabled:opacity-50"
            >
              <Save size={13} />
              <span>Guardar sin probar</span>
            </button>
            <button
              type="button"
              disabled={
                busy ||
                !label.trim() ||
                !tenantId.trim() ||
                !clientId.trim() ||
                (!clientSecret.trim() &&
                  !hasExistingSecret &&
                  !(
                    primaryTenantId &&
                    primaryClientId &&
                    tenantId.trim().toLowerCase() === primaryTenantId.trim().toLowerCase() &&
                    clientId.trim().toLowerCase() === primaryClientId.trim().toLowerCase()
                  ))
              }
              onClick={() => void handleSave(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white shadow-sm cursor-pointer disabled:opacity-50"
            >
              {busy ? <RefreshCw size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
              <span>{busy ? 'Verificando…' : 'Probar y Guardar Subtenant'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
