'use client';

import React, { useState, useEffect } from 'react';
import { X, Sparkles, CheckCircle2, AlertCircle, Loader2, KeyRound, ExternalLink, Trash2, Settings } from 'lucide-react';
import Link from 'next/link';

interface GeminiConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (hasKey: boolean) => void;
}

export function GeminiConfigModal({ isOpen, onClose, onSaved }: GeminiConfigModalProps) {
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [keyMasked, setKeyMasked] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    setError(null);
    setSuccess(null);

    // 1. Cargar primero de localStorage si ya existe en este navegador
    const local = typeof window !== 'undefined' ? localStorage.getItem('ocr:gemini_api_key') || '' : '';
    if (local && local.length > 10) {
      setApiKey(local);
      setHasKey(true);
      setKeyMasked(`${local.slice(0, 6)}...${local.slice(-4)}`);
    }

    // 2. Comprobar backend
    fetch('/api/ocr/gemini-config')
      .then(res => res.json())
      .then(data => {
        if (data.hasKey) {
          setHasKey(true);
          setKeyMasked(data.keyMasked || (local ? `${local.slice(0, 6)}...${local.slice(-4)}` : ''));
          if (data.apiKey) {
            setApiKey(data.apiKey);
            try {
              localStorage.setItem('ocr:gemini_api_key', data.apiKey);
              document.cookie = `ocr_gemini_api_key=${encodeURIComponent(data.apiKey)}; path=/; max-age=31536000; SameSite=Lax`;
            } catch {}
          }
        }
      })
      .catch(err => {
        if (!local) setError('Error consultando la configuración actual: ' + err.message);
      })
      .finally(() => setLoading(false));
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSave = async (testFirst = false) => {
    setError(null);
    setSuccess(null);

    const cleanKey = apiKey.trim();
    const keyToSave = cleanKey || (typeof window !== 'undefined' ? localStorage.getItem('ocr:gemini_api_key') || '' : '');

    if (!keyToSave || keyToSave.length < 10) {
      setError('Por favor, pega o introduce una clave API válida de Google AI Studio (empieza por AIzaSy...).');
      return;
    }

    if (testFirst) setTesting(true);
    else setSaving(true);

    // Guardar inmediatamente en localStorage y cookies para que nunca se pierda
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('ocr:gemini_api_key', keyToSave);
        document.cookie = `ocr_gemini_api_key=${encodeURIComponent(keyToSave)}; path=/; max-age=31536000; SameSite=Lax`;
      } catch {}
    }

    try {
      const res = await fetch('/api/ocr/gemini-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: keyToSave, test: testFirst }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Error al guardar la clave API');
      }

      setHasKey(true);
      setKeyMasked(`${keyToSave.slice(0, 6)}...${keyToSave.slice(-4)}`);
      setSuccess(testFirst ? '✅ ¡Clave probada y conectada con éxito con Google Gemini!' : '✅ Clave API guardada permanentemente.');
      onSaved(true);
    } catch (err: any) {
      setError(err.message || 'Error inesperado');
    } finally {
      setSaving(false);
      setTesting(false);
    }
  };

  const handleClear = async () => {
    if (!confirm('¿Deseas eliminar la clave de Gemini y volver al OCR local predeterminado?')) return;
    setError(null);
    setSuccess(null);
    setSaving(true);
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('ocr:gemini_api_key');
        document.cookie = 'ocr_gemini_api_key=; path=/; max-age=0; SameSite=Lax';
      } catch {}
    }
    try {
      await fetch('/api/ocr/gemini-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: '' }),
      }).catch(() => {});
      setHasKey(false);
      setKeyMasked('');
      setApiKey('');
      setSuccess('Clave de IA eliminada.');
      onSaved(false);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-slate-100 flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-purple-700 via-indigo-600 to-indigo-800 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-white/10 rounded-xl backdrop-blur-md">
              <Sparkles className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <h2 className="text-lg font-bold">IA Gemini Vision para Fotocopias</h2>
              <p className="text-xs text-purple-100">Lectura instantánea de facturas escaneadas y fotos</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-white/80 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-8 text-gray-500 gap-2">
              <Loader2 className="w-7 h-7 animate-spin text-purple-600" />
              <p className="text-sm">Comprobando estado de IA...</p>
            </div>
          ) : (
            <>
              {/* Info card */}
              <div className="bg-purple-50/70 border border-purple-200/80 rounded-xl p-4 text-xs text-purple-950 space-y-2">
                <p className="font-semibold text-purple-900 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-purple-600 shrink-0" />
                  ¿Por qué usar Gemini Vision para documentos escaneados?
                </p>
                <p className="text-purple-800 leading-relaxed">
                  Las fotocopias con sellos, tablas borrosas o múltiples páginas se procesan en <strong>1,5 segundos</strong> leyendo importes, IGI/IVA, NRT y proveedores con máxima precisión.
                </p>
                <div className="pt-1 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-emerald-700 bg-emerald-100/80 px-2 py-0.5 rounded-md border border-emerald-200">
                    Nivel gratuito sin coste
                  </span>
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-purple-700 font-bold hover:underline text-[11px]"
                  >
                    Obtener API Key gratis en Google AI Studio <ExternalLink size={11} />
                  </a>
                </div>
              </div>

              {/* Current status */}
              {hasKey ? (
                <div className="flex items-center justify-between p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      IA Activa: Clave configurada <strong className="font-mono text-slate-800">{keyMasked}</strong>
                    </span>
                  </div>
                  <button
                    onClick={handleClear}
                    disabled={saving}
                    className="text-red-600 hover:text-red-800 font-medium hover:underline flex items-center gap-1 cursor-pointer"
                    title="Eliminar clave"
                  >
                    <Trash2 size={12} /> Borrar
                  </button>
                </div>
              ) : (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>No hay ninguna clave activa todavía. Pega tu clave de Google AI Studio abajo.</span>
                </div>
              )}

              {/* Form Input */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  {hasKey ? 'Actualizar Clave API de Gemini' : 'Pega aquí tu Clave API de Google AI Studio'}
                </label>
                <div className="relative">
                  <KeyRound className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                  <input
                    type="password"
                    value={apiKey}
                    onChange={e => setApiKey(e.target.value)}
                    placeholder="Pega aquí la clave (empieza por AIzaSy...)"
                    className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none"
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 pt-0.5">
                  <span>Se guarda en tu navegador y en la base de datos de tu aplicación.</span>
                  <Link href="/settings" className="text-indigo-600 hover:underline flex items-center gap-0.5 font-medium">
                    <Settings size={11} /> Ir a Ajustes
                  </Link>
                </div>
              </div>

              {/* Alerts */}
              {error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-500" />
                  <span>{error}</span>
                </div>
              )}
              {success && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-700 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
                  <span>{success}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-200/60 rounded-xl transition cursor-pointer"
          >
            Cerrar
          </button>
          <button
            type="button"
            disabled={saving || testing || (!apiKey.trim() && !hasKey)}
            onClick={() => handleSave(true)}
            className="px-4 py-2 text-xs font-semibold bg-white text-purple-700 border border-purple-300 hover:bg-purple-50 rounded-xl flex items-center gap-1.5 shadow-sm transition cursor-pointer disabled:opacity-50"
          >
            {testing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            Probar y Guardar
          </button>
          <button
            type="button"
            disabled={saving || testing || (!apiKey.trim() && !hasKey)}
            onClick={() => handleSave(false)}
            className="px-5 py-2 text-xs font-semibold bg-purple-700 text-white hover:bg-purple-800 disabled:opacity-50 rounded-xl flex items-center gap-1.5 shadow-sm transition cursor-pointer"
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
            Guardar Configuración
          </button>
        </div>
      </div>
    </div>
  );
}
