'use client';

import { useEffect, useMemo, useState } from 'react';
import { Users, RefreshCw, X, Search } from 'lucide-react';

type BcAccessUser = { id: string; userName: string; displayName: string; email: string; enabled: boolean; all: boolean; companies: string[] };
type BcAccessData = { fetchedAt: string; tenantId: string; environment: string; totalCompanies: number; users: BcAccessUser[] };
type State = { enabled: boolean; data: BcAccessData | null };

const fmtDate = (iso: string) => new Date(iso).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });

/**
 * Setup › Limitar empresas por usuario de BC: interruptor (desactivado por defecto), usuarios de BC
 * con las empresas a las que tienen acceso y botón para volver a leerlos de BC.
 */
export default function BcUserAccessPanel() {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<'load' | 'refresh' | 'toggle' | null>('load');
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<BcAccessUser | null>(null);
  const [onlyActive, setOnlyActive] = useState(true);

  const call = async (kind: 'load' | 'refresh' | 'toggle', body?: object) => {
    setBusy(kind);
    setError(null);
    try {
      const res = await fetch('/api/bc-user-access', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
      setState(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    fetch('/api/bc-user-access', { cache: 'no-store' })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
        setState(json);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  }, []);

  const users = useMemo(() => (state?.data?.users ?? []).filter((u) => !onlyActive || u.enabled), [state, onlyActive]);
  const total = state?.data?.totalCompanies ?? 0;

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6 space-y-5">
      <div className="flex items-start justify-between gap-4 border-b border-gray-100 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
            <Users size={20} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-gray-900">Limitar empresas por usuario de BC</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Cada usuario vería en la app solo las empresas a las que tiene acceso en Business Central (según sus permisos en BC).
              La lista de usuarios y permisos se actualiza sola una vez al día.
            </p>
          </div>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm font-medium text-gray-700 cursor-pointer">
          Limitar empresas por usuario
          <button
            type="button"
            role="switch"
            aria-checked={!!state?.enabled}
            disabled={!state || busy !== null}
            onClick={() => call('toggle', { enabled: !state?.enabled })}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 ${state?.enabled ? 'bg-indigo-600' : 'bg-gray-300'}`}
          >
            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${state?.enabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
          </button>
        </label>
      </div>

      {state?.enabled ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Activado: la limitación se aplica cuando la app sabe qué usuario ha entrado (hace falta un inicio de sesión). Sin usuario identificado, se ven todas las empresas.
        </p>
      ) : (
        <p className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
          Desactivado: todos ven todas las empresas. La lista de abajo es solo informativa.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-gray-500">
          {state?.data ? (
            <>
              {state.data.users.length} usuarios ({state.data.users.filter((u) => u.enabled).length} activos) · {total} empresas en BC · Actualizado {fmtDate(state.data.fetchedAt)}
            </>
          ) : busy === 'load' ? (
            'Leyendo usuarios de Business Central…'
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-gray-600">
            <input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} />
            Solo usuarios activos
          </label>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => call('refresh', { refresh: true })}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            <RefreshCw size={13} className={busy === 'refresh' ? 'animate-spin' : ''} />
            {busy === 'refresh' ? 'Actualizando…' : 'Actualizar ahora'}
          </button>
        </div>
      </div>

      {error && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}

      {users.length > 0 && (
        <div className="max-h-[28rem] overflow-auto rounded-lg border border-gray-200">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-gray-50 text-left text-[11px] uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2 font-semibold">Usuario</th>
                <th className="px-3 py-2 font-semibold">Email</th>
                <th className="px-3 py-2 font-semibold">Estado</th>
                <th className="px-3 py-2 text-right font-semibold">Empresas</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-t border-gray-100">
                  <td className="px-3 py-1.5">
                    <span className="font-medium text-gray-900">{u.userName}</span>
                    {u.displayName && u.displayName !== u.userName && <span className="text-gray-500"> · {u.displayName}</span>}
                  </td>
                  <td className="px-3 py-1.5 text-gray-600">{u.email || <span className="text-gray-400">—</span>}</td>
                  <td className="px-3 py-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${u.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-500'}`}>{u.enabled ? 'Activo' : 'Desactivado'}</span>
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <button type="button" onClick={() => setShown(u)} className="text-xs font-semibold text-indigo-600 hover:text-indigo-800">
                      {u.all ? `Todas (${total})` : `${u.companies.length} empresa${u.companies.length === 1 ? '' : 's'}`} · Ver
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {shown && <CompaniesModal user={shown} total={total} onClose={() => setShown(null)} />}
    </div>
  );
}

function CompaniesModal({ user, total, onClose }: { user: BcAccessUser; total: number; onClose: () => void }) {
  const [q, setQ] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const list = user.companies.filter((c) => c.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={`Empresas de ${user.userName}`} className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-gray-200 px-5 py-3">
          <div>
            <h3 className="text-sm font-semibold text-gray-900">Empresas de {user.userName}</h3>
            <p className="text-xs text-gray-500">{user.all ? `Tiene acceso a todas las empresas (${total}).` : `${user.companies.length} de ${total} empresas de BC`}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="text-gray-400 hover:text-gray-700">
            <X size={18} />
          </button>
        </div>
        {!user.all && (
          <>
            <div className="border-b border-gray-100 px-5 py-2">
              <label className="flex items-center gap-2 rounded-md border border-gray-300 px-2 py-1">
                <Search size={14} className="text-gray-400" />
                <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar empresa" className="w-full text-sm outline-none" />
              </label>
            </div>
            <ul className="min-h-0 flex-1 divide-y divide-gray-100 overflow-y-auto px-5 py-1 text-sm text-gray-800">
              {list.map((c) => (
                <li key={c} className="py-1.5">{c}</li>
              ))}
              {list.length === 0 && <li className="py-3 text-gray-500">Sin resultados</li>}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
