'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  KeyRound,
  Mail,
  Paperclip,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';

interface OutlookPdfAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
}

interface OutlookMessageItem {
  id: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  receivedDateTime: string;
  isRead: boolean;
  preview: string;
  attachments: OutlookPdfAttachment[];
}

interface OutlookMailboxModalProps {
  open: boolean;
  onClose: () => void;
  /** Recibe los PDFs descargados y un flag indicando si el usuario quiere lanzarlos a procesar de inmediato. */
  onImportFiles: (files: File[], processNow: boolean) => void;
}

function base64ToFile(base64: string, filename: string, contentType = 'application/pdf'): File {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new File([bytes], filename, { type: contentType || 'application/pdf' });
}

function formatSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

export function OutlookMailboxModal({ open, onClose, onImportFiles }: OutlookMailboxModalProps) {
  const [mailbox, setMailbox] = useState('');
  const [savedMailboxes, setSavedMailboxes] = useState<string[]>([]);
  const [defaultMailbox, setDefaultMailbox] = useState('');
  const [folder, setFolder] = useState<'inbox' | 'all'>('inbox');
  const [search, setSearch] = useState('');

  const [messages, setMessages] = useState<OutlookMessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsPermission, setNeedsPermission] = useState(false);
  const [effectiveClientId, setEffectiveClientId] = useState('');
  const [effectiveTenantId, setEffectiveTenantId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  // Claves seleccionadas: `${messageId}::${attachmentId}`
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  // Configuración opcional de credenciales Graph dedicadas
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [hasCustomGraphCreds, setHasCustomGraphCreds] = useState(false);
  const [customTenantId, setCustomTenantId] = useState('');
  const [customClientId, setCustomClientId] = useState('');
  const [customClientSecret, setCustomClientSecret] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  const fetchMessages = useCallback(
    async (targetMailbox: string, targetFolder: 'inbox' | 'all' = folder, targetSearch: string = search) => {
      const m = targetMailbox.trim();
      if (!m || !m.includes('@')) {
        setError('Introduce una dirección de correo válida (ej. facturas@tuempresa.com).');
        return;
      }
      setLoading(true);
      setError(null);
      setNeedsPermission(false);
      setNotice(null);
      try {
        const params = new URLSearchParams({ mailbox: m, folder: targetFolder, top: '30' });
        if (targetSearch.trim()) params.set('q', targetSearch.trim());
        const res = await fetch(`/api/ocr/outlook-mail?${params.toString()}`, { cache: 'no-store' });
        const data = await res.json();
        if (data.effectiveClientId) setEffectiveClientId(data.effectiveClientId);
        if (data.effectiveTenantId) setEffectiveTenantId(data.effectiveTenantId);
        if (!res.ok || !data.ok) {
          setMessages([]);
          setNeedsPermission(Boolean(data.needsPermission));
          setError(data.error || 'No se pudieron leer los correos del buzón.');
          return;
        }
        setMessages(data.messages || []);
        if (Array.isArray(data.mailboxes)) setSavedMailboxes(data.mailboxes);
        if (data.defaultMailbox) setDefaultMailbox(data.defaultMailbox);
        setSelectedKeys(new Set());
      } catch (e: any) {
        setError(e?.message || 'Error de conexión leyendo Outlook.');
      } finally {
        setLoading(false);
      }
    },
    [folder, search]
  );

  // Cargar configuración guardada al abrir el modal
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    setNeedsPermission(false);
    setNotice(null);
    fetch('/api/ocr/outlook-mail?action=config', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled || !data?.ok) return;
        setSavedMailboxes(data.mailboxes || []);
        setDefaultMailbox(data.defaultMailbox || '');
        setHasCustomGraphCreds(Boolean(data.hasCustomGraphCreds));
        setCustomTenantId(data.customTenantId || '');
        setCustomClientId(data.customClientId || '');
        setEffectiveClientId(data.effectiveClientId || '');
        setEffectiveTenantId(data.effectiveTenantId || '');
        const initialMailbox = data.defaultMailbox || data.mailboxes?.[0] || '';
        if (initialMailbox) {
          setMailbox(initialMailbox);
          void fetchMessages(initialMailbox, 'inbox', '');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Cerrar con Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !downloading) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, downloading, onClose]);

  const allAttachmentItems = useMemo(() => {
    const out: Array<{ key: string; messageId: string; attachmentId: string; name: string; subject: string }> = [];
    for (const m of messages) {
      for (const a of m.attachments) {
        out.push({
          key: `${m.id}::${a.id}`,
          messageId: m.id,
          attachmentId: a.id,
          name: a.name,
          subject: m.subject,
        });
      }
    }
    return out;
  }, [messages]);

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleMessage = (m: OutlookMessageItem) => {
    const keys = m.attachments.map((a) => `${m.id}::${a.id}`);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      const allSelected = keys.every((k) => next.has(k));
      for (const k of keys) {
        if (allSelected) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedKeys.size === allAttachmentItems.length && allAttachmentItems.length > 0) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(allAttachmentItems.map((x) => x.key)));
    }
  };

  const handleSaveDefaultMailbox = async () => {
    const m = mailbox.trim();
    if (!m || !m.includes('@')) {
      setError('Introduce una dirección de correo válida antes de guardar.');
      return;
    }
    setSavingConfig(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch('/api/ocr/outlook-mail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'saveConfig',
          defaultMailbox: m,
          customTenantId: showAdvanced ? customTenantId : undefined,
          customClientId: showAdvanced ? customClientId : undefined,
          customClientSecret: showAdvanced && customClientSecret ? customClientSecret : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'No se pudo guardar la configuración del buzón.');
        return;
      }
      setDefaultMailbox(data.defaultMailbox || m);
      setSavedMailboxes(data.mailboxes || [m]);
      setHasCustomGraphCreds(Boolean(data.hasCustomGraphCreds));
      setCustomClientSecret('');
      setNotice(`Buzón "${m}" guardado para todo el equipo.`);
      setTimeout(() => setNotice(null), 3500);
    } catch (e: any) {
      setError(e?.message || 'Error guardando buzón.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleClearCustomCreds = async () => {
    setSavingConfig(true);
    try {
      const res = await fetch('/api/ocr/outlook-mail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'saveConfig', clearCustomGraphCreds: true }),
      });
      const data = await res.json();
      if (data.ok) {
        setHasCustomGraphCreds(false);
        setCustomTenantId('');
        setCustomClientId('');
        setCustomClientSecret('');
        setNotice('Volviendo a usar las credenciales de Microsoft Entra de Business Central.');
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleImport = async (processNow: boolean) => {
    const chosen = allAttachmentItems.filter((x) => selectedKeys.has(x.key));
    if (!chosen.length) return;
    setDownloading(true);
    setError(null);
    try {
      const res = await fetch('/api/ocr/outlook-mail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'download',
          mailbox: mailbox.trim(),
          items: chosen.map((c) => ({
            messageId: c.messageId,
            attachmentId: c.attachmentId,
            name: c.name,
            subject: c.subject,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !Array.isArray(data.files)) {
        setError(data.error || 'No se pudieron descargar los adjuntos PDF.');
        return;
      }
      const downloadedFiles: File[] = data.files.map((f: any) => base64ToFile(f.base64, f.name, f.contentType));
      onImportFiles(downloadedFiles, processNow);
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Error descargando los PDFs desde Outlook.');
    } finally {
      setDownloading(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !downloading) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Leer buzón de Outlook (Microsoft 365)"
        className="app-night-portal bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        {/* Cabecera */}
        <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Mail size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-gray-900 truncate">Leer buzón de Outlook (Microsoft 365)</h2>
              <p className="text-xs text-gray-500 truncate">
                Importa facturas PDF directamente desde tus correos sin descargar ni arrastrar nada.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={downloading}
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
            aria-label="Cerrar"
          >
            <X size={18} />
          </button>
        </div>

        {/* Barra de buzón y búsqueda */}
        <div className="px-5 py-3.5 border-b border-gray-200 space-y-2.5 bg-white">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-1 min-w-[240px] relative">
              <Mail size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              <input
                type="email"
                value={mailbox}
                onChange={(e) => setMailbox(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void fetchMessages(mailbox, folder, search);
                  }
                }}
                placeholder="Buzón de correo (ej. facturas@advantia.ad o tu correo de Outlook)"
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-300 rounded-lg bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            <button
              type="button"
              disabled={loading || !mailbox.trim()}
              onClick={() => void fetchMessages(mailbox, folder, search)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-700 text-white shadow-sm cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              <span>{loading ? 'Leyendo…' : 'Cargar correos'}</span>
            </button>

            <button
              type="button"
              disabled={savingConfig || !mailbox.trim()}
              onClick={() => void handleSaveDefaultMailbox()}
              title="Guardar este buzón por defecto para todos los usuarios del portal"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 cursor-pointer disabled:opacity-50"
            >
              <Check size={14} />
              <span>Fijar buzón</span>
            </button>
          </div>

          {/* Buzones guardados + filtro + buscador */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {savedMailboxes.map((m) => {
                const active = m.toLowerCase() === mailbox.trim().toLowerCase();
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setMailbox(m);
                      void fetchMessages(m, folder, search);
                    }}
                    className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-50 text-sky-800 border-sky-300 font-semibold'
                        : 'bg-slate-50 text-gray-600 border-gray-200 hover:bg-gray-100'
                    }`}
                  >
                    {m}
                    {m === defaultMailbox ? ' ★' : ''}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && mailbox.trim()) {
                      e.preventDefault();
                      void fetchMessages(mailbox, folder, search);
                    }
                  }}
                  placeholder="Filtrar proveedor o asunto…"
                  className="pl-8 pr-3 py-1.5 text-xs border border-gray-300 rounded-lg bg-white text-gray-800 w-52 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <select
                value={folder}
                onChange={(e) => {
                  const next = e.target.value === 'all' ? 'all' : 'inbox';
                  setFolder(next);
                  if (mailbox.trim()) void fetchMessages(mailbox, next, search);
                }}
                className="text-xs border border-gray-300 rounded-lg px-2.5 py-1.5 bg-white text-gray-700"
              >
                <option value="inbox">Bandeja de entrada</option>
                <option value="all">Todas las carpetas</option>
              </select>

              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 hover:text-gray-800 px-2 py-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <KeyRound size={12} />
                <span>App Graph</span>
                {showAdvanced ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>
            </div>
          </div>

          {/* Credenciales opcionales de Microsoft Graph */}
          {showAdvanced && (
            <div className="rounded-xl border border-gray-200 bg-slate-50/70 p-3 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-semibold text-gray-700">
                  Credenciales Microsoft Graph {hasCustomGraphCreds ? '(personalizadas)' : '(reutilizando automáticamente la app de Business Central)'}
                </span>
                {hasCustomGraphCreds && (
                  <button
                    type="button"
                    onClick={() => void handleClearCustomCreds()}
                    className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                  >
                    Volver a usar app de BC
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={customTenantId}
                  onChange={(e) => setCustomTenantId(e.target.value)}
                  placeholder={`Tenant ID (actual: ${effectiveTenantId || 'de BC'})`}
                  className="text-xs font-mono border border-gray-300 rounded-lg px-2.5 py-1.5 bg-white text-gray-800"
                />
                <input
                  type="text"
                  value={customClientId}
                  onChange={(e) => setCustomClientId(e.target.value)}
                  placeholder={`Client ID (actual: ${effectiveClientId || 'de BC'})`}
                  className="text-xs font-mono border border-gray-300 rounded-lg px-2.5 py-1.5 bg-white text-gray-800"
                />
                <input
                  type="password"
                  value={customClientSecret}
                  onChange={(e) => setCustomClientSecret(e.target.value)}
                  placeholder={hasCustomGraphCreds ? '•••••••• (dejar vacío para mantener)' : 'Client Secret (Valor)'}
                  className="text-xs font-mono border border-gray-300 rounded-lg px-2.5 py-1.5 bg-white text-gray-800"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => void handleSaveDefaultMailbox()}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-900 text-white hover:bg-gray-800 cursor-pointer disabled:opacity-50"
                >
                  Guardar credenciales Graph
                </button>
              </div>
            </div>
          )}

          {notice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 px-3 py-2 text-xs font-medium flex items-center gap-2">
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 text-amber-900 px-3.5 py-3 text-xs space-y-2">
              <div className="flex items-start gap-2 font-semibold">
                <AlertCircle size={15} className="shrink-0 mt-0.5 text-amber-600" />
                <span>{error}</span>
              </div>
              {needsPermission && (
                <div className="pl-6 space-y-1 text-[11px] text-amber-900/90 leading-relaxed">
                  <p className="font-semibold">Cómo activarlo en 30 segundos en Azure Portal (solo una vez):</p>
                  <ol className="list-decimal pl-4 space-y-0.5">
                    <li>
                      Entra en <strong>Azure Portal → Registros de aplicaciones</strong> y abre la app{' '}
                      <code className="px-1 py-0.5 rounded bg-white/80 font-mono text-[10px] border border-amber-200">
                        {effectiveClientId || 'de Business Central'}
                      </code>
                      .
                    </li>
                    <li>
                      Ve a <strong>Permisos de API → + Agregar un permiso → Microsoft Graph → Permisos de aplicación</strong>.
                    </li>
                    <li>
                      Busca y marca <strong><code>Mail.Read</code></strong> → pulsa <strong>Agregar permisos</strong> y luego{' '}
                      <strong>«Conceder consentimiento de administrador»</strong> (tick verde).
                    </li>
                  </ol>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Lista de correos con adjuntos PDF */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 min-h-[240px]">
          {loading ? (
            <div className="py-12 text-center text-sm text-gray-500 flex flex-col items-center gap-2">
              <RefreshCw size={22} className="animate-spin text-sky-600" />
              <span>Consultando correos con facturas PDF en {mailbox}…</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="py-12 text-center text-sm text-gray-400 space-y-1">
              <Mail size={28} className="mx-auto opacity-30" />
              <p className="font-medium text-gray-500">
                {mailbox.trim() ? 'No se encontraron correos con adjuntos PDF en esta búsqueda.' : 'Introduce arriba el correo del buzón de Outlook y pulsa «Cargar correos».'}
              </p>
              <p className="text-xs text-gray-400">
                Ejemplo: el buzón de recepción de facturas (<span className="font-mono">facturas@...</span>) o tu cuenta de Microsoft 365.
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-1 pb-1 text-xs text-gray-500">
                <span>
                  {messages.length} correo(s) con <strong>{allAttachmentItems.length} PDF(s)</strong> adjuntos
                </span>
                <button
                  type="button"
                  onClick={toggleAll}
                  className="text-sky-700 hover:underline font-semibold cursor-pointer"
                >
                  {selectedKeys.size === allAttachmentItems.length && allAttachmentItems.length > 0
                    ? 'Deseleccionar todos'
                    : 'Seleccionar todos los PDFs'}
                </button>
              </div>

              {messages.map((m) => {
                const msgKeys = m.attachments.map((a) => `${m.id}::${a.id}`);
                const allMsgSelected = msgKeys.every((k) => selectedKeys.has(k));
                const someMsgSelected = msgKeys.some((k) => selectedKeys.has(k));

                return (
                  <div
                    key={m.id}
                    className={`rounded-xl border p-3 transition-colors ${
                      someMsgSelected ? 'border-sky-300 bg-sky-50/40' : 'border-gray-200 bg-white hover:bg-slate-50/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <label className="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allMsgSelected}
                          onChange={() => toggleMessage(m)}
                          className="mt-1 rounded border-gray-300 text-sky-600 focus:ring-sky-500 cursor-pointer"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            {!m.isRead && <span className="w-2 h-2 rounded-full bg-sky-500 shrink-0" title="No leído" />}
                            <span className="text-sm font-bold text-gray-900 truncate">{m.subject}</span>
                          </div>
                          <div className="text-xs text-gray-500 flex items-center gap-2 flex-wrap mt-0.5">
                            <span className="font-medium text-gray-700">{m.fromName || m.fromEmail}</span>
                            {m.fromName && m.fromEmail && <span className="text-gray-400">&lt;{m.fromEmail}&gt;</span>}
                          </div>
                        </div>
                      </label>
                      <span className="text-[11px] text-gray-400 whitespace-nowrap shrink-0">
                        {formatDate(m.receivedDateTime)}
                      </span>
                    </div>

                    {/* Chips de adjuntos PDF seleccionables */}
                    <div className="mt-2.5 pl-6 flex flex-wrap gap-1.5">
                      {m.attachments.map((att) => {
                        const key = `${m.id}::${att.id}`;
                        const checked = selectedKeys.has(key);
                        return (
                          <button
                            key={att.id}
                            type="button"
                            onClick={() => toggleKey(key)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-all cursor-pointer ${
                              checked
                                ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                                : 'bg-white text-gray-700 border-gray-200 hover:border-sky-300 hover:bg-sky-50/50'
                            }`}
                          >
                            {checked ? <Check size={12} /> : <FileText size={12} className="text-rose-500" />}
                            <span className="max-w-[240px] truncate">{att.name}</span>
                            <span className={`text-[10px] ${checked ? 'text-sky-100' : 'text-gray-400'}`}>
                              {formatSize(att.size)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        {/* Footer de acciones */}
        <div className="px-5 py-3.5 border-t border-gray-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-gray-600 flex items-center gap-1.5">
            <Paperclip size={14} className="text-gray-400" />
            <span>
              <strong>{selectedKeys.size}</strong> PDF(s) seleccionado(s)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={downloading}
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs font-medium border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={downloading || selectedKeys.size === 0}
              onClick={() => void handleImport(false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-900 cursor-pointer disabled:opacity-40"
            >
              <Download size={14} />
              <span>Añadir a cola</span>
            </button>
            <button
              type="button"
              disabled={downloading || selectedKeys.size === 0}
              onClick={() => void handleImport(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-700 text-white shadow-sm cursor-pointer disabled:opacity-40"
            >
              {downloading ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />}
              <span>{downloading ? 'Descargando PDFs…' : `Cargar y procesar (${selectedKeys.size})`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
