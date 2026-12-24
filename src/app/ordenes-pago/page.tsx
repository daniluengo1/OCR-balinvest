'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Files,
  Landmark,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';
import { OutlookMailboxModal } from '@/components/OutlookMailboxModal';
import { ACCEPT, droppedFiles, expandFiles } from '@/app/ocr/emailFiles';
import type { ConfirmingDocResult, ConfirmingUpdateItem } from '@/lib/confirmingOrders';

export interface ConfirmingQueueItem {
  id: string;
  file: File;
  name: string;
  size: number;
  status: 'parsing' | 'ready' | 'applying' | 'completed' | 'error';
  data: ConfirmingDocResult | null;
  error?: string;
  previewUrl: string;
  applyResult?: any;
}

export default function OrdenesPagoPage() {
  const { selectedCompany } = useCompany();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addMoreInputRef = useRef<HTMLInputElement>(null);

  const [queue, setQueue] = useState<ConfirmingQueueItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const [showRawSample, setShowRawSample] = useState(false);
  const [lastNotice, setLastNotice] = useState<{ type: 'ok' | 'warn'; text: string } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [showOutlookModal, setShowOutlookModal] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);

  const activeItem = queue.find(q => q.id === activeId) || queue[0] || null;

  // Mantener activeId sincronizado si el elemento activo se eliminó de la cola
  useEffect(() => {
    if (queue.length === 0) {
      if (activeId !== null) setActiveId(null);
      return;
    }
    if (!activeId || !queue.some(q => q.id === activeId)) {
      const nextReady = queue.find(r => r.status === 'ready') || queue[0];
      setActiveId(nextReady.id);
    }
  }, [queue, activeId]);

  // Convierte un archivo File a base64
  const fileToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        resolve(base64);
      };
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  };

  // Procesa un archivo individual llamando a la API de parseo
  const parseQueueItem = useCallback(async (itemId: string, itemFile: File) => {
    setQueue(prev => prev.map(q => (q.id === itemId ? { ...q, status: 'parsing', error: undefined } : q)));
    try {
      const formData = new FormData();
      formData.append('file', itemFile);
      if (selectedCompany) {
        formData.append('company', selectedCompany);
      }

      const res = await fetch('/api/confirming/parse', {
        method: 'POST',
        body: formData,
      });

      const json: ConfirmingDocResult & { error?: string } = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Error al procesar el documento');
      }

      setQueue(prev =>
        prev.map(q =>
          q.id === itemId
            ? { ...q, status: 'ready', data: json, error: undefined }
            : q
        )
      );

      // Seleccionar automáticamente los documentos 100% cuadrados (o con líneas encontradas si es lote)
      if (json.canApply) {
        setSelectedIds(prev => {
          const next = new Set(prev);
          next.add(itemId);
          return next;
        });
      }
    } catch (err: any) {
      setQueue(prev =>
        prev.map(q =>
          q.id === itemId
            ? { ...q, status: 'error', error: err.message || 'Error procesando el archivo' }
            : q
        )
      );
    }
  }, [selectedCompany]);

  // Encola y analiza varios archivos (PDF, .msg, .eml) con concurrencia controlada de 3
  const handleFilesUpload = useCallback(async (filesList: FileList | File[], dropTypes?: string[]) => {
    const rawFiles = Array.from(filesList || []);
    if (rawFiles.length === 0) {
      if (dropTypes && dropTypes.length > 0) {
        setLastNotice({
          type: 'warn',
          text: `No llegó ningún fichero PDF (${dropTypes.join(', ')}). Si arrastras desde Outlook, usa el botón «Desde Outlook» o guarda los PDFs en tu equipo y arrástralos.`,
        });
      }
      return;
    }

    const { pdfs, notes } = await expandFiles(rawFiles);
    if (pdfs.length === 0) {
      setLastNotice({
        type: 'warn',
        text: notes.join(' · ') || 'Por favor, selecciona uno o más archivos de Confirming en formato PDF (o correos .eml/.msg con PDFs adjuntos).',
      });
      return;
    }

    if (notes.length > 0) {
      setLastNotice({ type: 'ok', text: notes.join(' · ') });
    } else {
      setLastNotice(null);
    }

    const newItems: ConfirmingQueueItem[] = pdfs.map((f, idx) => ({
      id: `${f.name}-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
      file: f,
      name: f.name,
      size: f.size,
      status: 'parsing',
      data: null,
      previewUrl: URL.createObjectURL(f),
    }));

    setQueue(prev => [...prev, ...newItems]);
    setActiveId(prev => prev || newItems[0].id);

    if (fileInputRef.current) fileInputRef.current.value = '';
    if (addMoreInputRef.current) addMoreInputRef.current.value = '';

    // Analizar en paralelo de 3 en 3 para no saturar BC cuando se suben muchos PDFs a la vez
    const CONCURRENCY = 3;
    for (let i = 0; i < newItems.length; i += CONCURRENCY) {
      const slice = newItems.slice(i, i + CONCURRENCY);
      await Promise.all(slice.map(item => parseQueueItem(item.id, item.file)));
    }
  }, [parseQueueItem]);

  // Permitir pegar PDFs copiados (Ctrl+V) como en OCR Facturas
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const pasted = Array.from(e.clipboardData?.files || []);
      if (pasted.length > 0) {
        e.preventDefault();
        void handleFilesUpload(pasted);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFilesUpload]);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const { files, types } = await droppedFiles(e);
    await handleFilesUpload(files, types);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget === e.target) setIsDragging(false);
  };

  // Elimina un archivo individual de la cola
  const removeQueueItem = (idToRemove: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();

    setQueue(prev => {
      const target = prev.find(q => q.id === idToRemove);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(q => q.id !== idToRemove);
    });
    setSelectedIds(prev => {
      if (!prev.has(idToRemove)) return prev;
      const next = new Set(prev);
      next.delete(idToRemove);
      return next;
    });
  };

  // Limpiar toda la cola
  const clearAllQueue = () => {
    queue.forEach(q => {
      if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
    });
    setQueue([]);
    setSelectedIds(new Set());
    setActiveId(null);
    setLastNotice(null);
  };

  // Modifica un campo propuesto en una línea del documento activo
  const handleLineChange = (lineId: string, field: 'proposedReceiptDate' | 'proposedDueDate' | 'proposedBank', value: string) => {
    if (!activeItem || !activeItem.data) return;

    setQueue(prev =>
      prev.map(q => {
        if (q.id === activeItem.id && q.data) {
          return {
            ...q,
            data: {
              ...q.data,
              lines: q.data.lines.map(l => (l.id === lineId ? { ...l, [field]: value } : l)),
            },
          };
        }
        return q;
      })
    );
  };

  // Aplica un documento individual en BC y devuelve el resultado
  const applySingleItem = async (
    currentDoc: ConfirmingQueueItem
  ): Promise<{ ok: boolean; successCount: number; error?: string }> => {
    if (!currentDoc.data) return { ok: false, successCount: 0, error: 'Documento sin datos' };

    const itemsToUpdate: ConfirmingUpdateItem[] = currentDoc.data.lines
      .filter(l => l.found && l.bcEntryNo != null)
      .map(l => ({
        entryNo: l.bcEntryNo!,
        documentNo: l.bcDocumentNo || l.cleanDocNo,
        proposedReceiptDate: l.proposedReceiptDate,
        proposedDueDate: l.proposedDueDate,
        proposedBank: l.proposedBank,
      }));

    if (itemsToUpdate.length === 0) {
      return { ok: false, successCount: 0, error: 'Sin movimientos coincidentes en BC' };
    }

    setQueue(prev => prev.map(q => (q.id === currentDoc.id ? { ...q, status: 'applying', error: undefined } : q)));

    try {
      const pdfBase64 = await fileToBase64(currentDoc.file);
      const res = await fetch('/api/confirming/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company: selectedCompany,
          items: itemsToUpdate,
          pdfBase64,
          pdfFileName: currentDoc.name,
        }),
      });

      const resData = await res.json();
      if (!res.ok) {
        throw new Error(resData.error || 'Error actualizando los movimientos en Business Central');
      }

      if (resData.allCustomFieldsUpdated) {
        if (currentDoc.previewUrl) URL.revokeObjectURL(currentDoc.previewUrl);
        setQueue(prev => prev.filter(q => q.id !== currentDoc.id));
        setSelectedIds(prev => {
          if (!prev.has(currentDoc.id)) return prev;
          const next = new Set(prev);
          next.delete(currentDoc.id);
          return next;
        });
        return { ok: true, successCount: Number(resData.successCount || itemsToUpdate.length) };
      } else {
        setQueue(prev =>
          prev.map(q =>
            q.id === currentDoc.id ? { ...q, status: 'ready', applyResult: resData } : q
          )
        );
        return {
          ok: false,
          successCount: Number(resData.successCount || 0),
          error: 'Algunos campos no quedaron confirmados en BC (revisa el diagnóstico).',
        };
      }
    } catch (err: any) {
      setQueue(prev =>
        prev.map(q =>
          q.id === currentDoc.id ? { ...q, status: 'ready', error: err.message } : q
        )
      );
      return { ok: false, successCount: 0, error: err.message || 'Error al aplicar en BC' };
    }
  };

  // Aplica solo el documento activo
  const handleApplyActive = async () => {
    if (!activeItem || !activeItem.data) return;
    const foundCount = activeItem.data.lines.filter(l => l.found && l.bcEntryNo != null).length;
    if (foundCount === 0) {
      alert('No hay movimientos coincidentes con Business Central para actualizar.');
      return;
    }

    const res = await applySingleItem(activeItem);
    if (res.ok) {
      setLastNotice({
        type: 'ok',
        text: `¡Orden «${activeItem.name}» completada con éxito! Se actualizaron ${res.successCount} movimientos y se adjuntó el PDF en Business Central.`,
      });
    } else if (res.error) {
      setLastNotice({ type: 'warn', text: `${activeItem.name}: ${res.error}` });
    }
  };

  // Documentos listos con al menos 1 movimiento abierto en BC
  const applyableItems = queue.filter(
    q => q.status === 'ready' && q.data && q.data.lines.some(l => l.found && l.bcEntryNo != null)
  );
  const selectedApplyable = applyableItems.filter(q => selectedIds.has(q.id));
  const allApplyableSelected =
    applyableItems.length > 0 && applyableItems.every(q => selectedIds.has(q.id));
  const isAnyApplying = queue.some(q => q.status === 'applying') || batchProgress !== null;

  const toggleSelectItem = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allApplyableSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(applyableItems.map(q => q.id)));
    }
  };

  // Aplica en lote todos los confirmings seleccionados
  const handleApplySelectedBatch = async () => {
    const targets = selectedApplyable;
    if (targets.length === 0) return;

    let completedDocs = 0;
    let totalMovements = 0;
    const failedNames: string[] = [];

    for (let i = 0; i < targets.length; i++) {
      const doc = targets[i];
      setActiveId(doc.id);
      setBatchProgress({ current: i + 1, total: targets.length, fileName: doc.name });
      const res = await applySingleItem(doc);
      if (res.ok) {
        completedDocs++;
        totalMovements += res.successCount;
      } else {
        failedNames.push(doc.name);
      }
    }

    setBatchProgress(null);

    if (failedNames.length === 0) {
      setLastNotice({
        type: 'ok',
        text: `¡Lote completado! Se aplicaron ${completedDocs} orden(es) de confirming (${totalMovements} movimientos actualizados y PDFs adjuntados en Business Central).`,
      });
    } else {
      setLastNotice({
        type: 'warn',
        text: `Lote finalizado: ${completedDocs} orden(es) aplicadas (${totalMovements} movimientos). Requieren revisión: ${failedNames.join(', ')}.`,
      });
    }
  };

  return (
    <div
      className="app-page-canvas flex-1 flex flex-col min-w-0 min-h-full"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-8 py-5 shadow-sm sticky top-0 z-20">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-md shadow-indigo-100">
                <Landmark size={20} />
              </div>
              <div>
                <h1 className="text-xl font-bold text-gray-900 tracking-tight flex items-center gap-2">
                  Órdenes de Pago / Confirming Clientes
                  <span className="text-xs bg-indigo-50 text-indigo-700 font-semibold px-2 py-0.5 rounded-full border border-indigo-200/60">
                    JSV
                  </span>
                </h1>
                <p className="text-xs text-gray-500 mt-0.5">
                  Importa uno o varios PDFs de confirming a la vez (arrastrando, pegando o desde Outlook), actualiza Fecha de Recepción, Vencimiento y Banco de Cobro y adjunta el documento en Business Central.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => setShowOutlookModal(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-sky-50 text-sky-900 border border-sky-200 hover:bg-sky-100 cursor-pointer"
            >
              <Mail size={14} className="text-sky-600" />
              <span>Leer Outlook</span>
            </button>
            <div className="text-xs bg-amber-50 text-amber-800 border border-amber-200/80 rounded-lg px-3 py-1.5 flex items-center gap-2">
              <Building2 size={14} className="text-amber-600" />
              <span>Empresa activa: <strong className="font-semibold">{selectedCompany || 'No seleccionada'}</strong></span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="p-8 max-w-7xl mx-auto w-full space-y-6">
        {/* Aviso de éxito o alerta */}
        {lastNotice && (
          <div
            className={`rounded-xl p-4 flex items-start justify-between gap-3 shadow-sm border ${
              lastNotice.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {lastNotice.type === 'ok' ? (
                <CheckCircle2 size={18} className="text-emerald-600 flex-shrink-0" />
              ) : (
                <AlertCircle size={18} className="text-amber-600 flex-shrink-0" />
              )}
              <p className="text-xs font-semibold">{lastNotice.text}</p>
            </div>
            <button
              onClick={() => setLastNotice(null)}
              className="text-xs opacity-70 hover:opacity-100 font-bold p-1 cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Progreso de aplicación en lote */}
        {batchProgress && (
          <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4 flex items-center gap-3 text-indigo-900 shadow-sm">
            <Loader2 size={18} className="text-indigo-600 animate-spin shrink-0" />
            <div className="text-xs">
              <p className="font-bold">
                Aplicando lote en Business Central ({batchProgress.current} de {batchProgress.total})...
              </p>
              <p className="text-indigo-700 mt-0.5">Procesando «{batchProgress.fileName}»</p>
            </div>
          </div>
        )}

        {/* Zona de subida (Dropzone múltiple) */}
        {queue.length === 0 ? (
          <div
            className={`bg-white rounded-xl border p-8 shadow-sm transition-colors ${
              isDragging ? 'border-indigo-500 ring-2 ring-indigo-200 bg-indigo-50/20' : 'border-gray-200'
            }`}
          >
            <label
              className={`border-2 border-dashed rounded-xl p-10 flex flex-col items-center justify-center cursor-pointer transition-colors ${
                isDragging
                  ? 'border-indigo-500 bg-indigo-50/60'
                  : 'border-gray-300 hover:border-indigo-500 bg-gray-50/50 hover:bg-indigo-50/30'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPT}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    void handleFilesUpload(e.target.files);
                  }
                }}
              />
              <div className="w-14 h-14 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center mb-3 shadow-inner">
                <Files size={28} />
              </div>
              <p className="text-base font-bold text-gray-900 text-center">
                {isDragging
                  ? 'Suelta aquí todos los archivos de Confirming'
                  : 'Arrastra aquí tus archivos de Confirming (PDF) o haz clic para elegir varios'}
              </p>
              <p className="text-xs text-gray-500 mt-1.5 text-center max-w-xl">
                Puedes subir tantos PDFs (o correos .eml/.msg) a la vez como necesites, igual que en Facturas. Se leerán todos en cola y podrás aplicarlos en bloque o uno por uno en Business Central.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-lg bg-indigo-600 text-white shadow-sm">
                  <Upload size={14} /> Elegir varios PDFs
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setShowOutlookModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-lg bg-sky-50 text-sky-900 border border-sky-200 hover:bg-sky-100 cursor-pointer"
                >
                  <Mail size={14} className="text-sky-600" /> Importar desde Outlook
                </button>
              </div>
            </label>
          </div>
        ) : (
          /* Barra de Navegación de la Cola de Archivos Múltiples + Acciones en Lote */
          <div
            className={`bg-white rounded-xl border p-4 shadow-sm space-y-3 transition-colors ${
              isDragging ? 'border-indigo-500 ring-2 ring-indigo-200 bg-indigo-50/30' : 'border-gray-200'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  <Files size={16} className="text-indigo-600" />
                  <h2 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                    Cola de Confirmings ({queue.length})
                  </h2>
                </div>
                {applyableItems.length > 1 && (
                  <label className="inline-flex items-center gap-1.5 text-xs text-gray-700 font-medium cursor-pointer select-none border-l border-gray-200 pl-3">
                    <input
                      type="checkbox"
                      checked={allApplyableSelected}
                      onChange={toggleSelectAll}
                      disabled={isAnyApplying}
                      className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Marcar todos los listos ({applyableItems.length})</span>
                  </label>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {selectedApplyable.length > 0 && (
                  <button
                    type="button"
                    disabled={isAnyApplying}
                    onClick={() => void handleApplySelectedBatch()}
                    className="inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm cursor-pointer disabled:opacity-50"
                  >
                    {batchProgress ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Send size={13} />
                    )}
                    <span>
                      Actualizar seleccionados en BC ({selectedApplyable.length})
                    </span>
                  </button>
                )}

                <label className="text-xs font-semibold px-3 py-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg hover:bg-indigo-100 flex items-center gap-1.5 cursor-pointer shadow-xs">
                  <Plus size={13} />
                  <span>Añadir más PDFs</span>
                  <input
                    ref={addMoreInputRef}
                    type="file"
                    multiple
                    accept={ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        void handleFilesUpload(e.target.files);
                      }
                    }}
                  />
                </label>

                <button
                  type="button"
                  onClick={() => setShowOutlookModal(true)}
                  className="text-xs font-semibold px-3 py-1.5 bg-sky-50 text-sky-900 border border-sky-200 rounded-lg hover:bg-sky-100 flex items-center gap-1.5 cursor-pointer"
                >
                  <Mail size={13} className="text-sky-600" />
                  <span>Outlook</span>
                </button>

                <button
                  type="button"
                  disabled={isAnyApplying}
                  onClick={clearAllQueue}
                  className="text-xs text-gray-500 hover:text-red-600 px-2 py-1.5 font-medium flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  title="Eliminar todos los documentos de la cola"
                >
                  <Trash2 size={13} /> Vaciar cola
                </button>
              </div>
            </div>

            {isDragging && (
              <div className="rounded-lg border-2 border-dashed border-indigo-400 bg-indigo-50/70 px-4 py-2.5 text-center text-xs font-semibold text-indigo-700">
                Suelta aquí para añadir más archivos PDF de Confirming a la cola
              </div>
            )}

            {/* Chips de archivos en cola (con selección múltiple para envío en bloque) */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-0.5">
              {queue.map(item => {
                const isActive = item.id === activeItem?.id;
                const canSelect =
                  item.status === 'ready' &&
                  Boolean(item.data?.lines.some(l => l.found && l.bcEntryNo != null));
                const isChecked = selectedIds.has(item.id);
                return (
                  <div
                    key={item.id}
                    onClick={() => setActiveId(item.id)}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer transition-all flex-shrink-0 ${
                      isActive
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm font-semibold'
                        : 'bg-slate-50 hover:bg-slate-100 text-gray-700 border-gray-200'
                    }`}
                  >
                    {canSelect && (
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={isAnyApplying}
                        onClick={e => e.stopPropagation()}
                        onChange={() => toggleSelectItem(item.id)}
                        title="Incluir en actualización por lotes"
                        className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                      />
                    )}
                    <FileText size={14} className={isActive ? 'text-indigo-200' : 'text-gray-400'} />
                    <span className="truncate max-w-[180px]" title={item.name}>
                      {item.name}
                    </span>

                    {/* Estado badge */}
                    {item.status === 'parsing' && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded flex items-center gap-1 ${
                          isActive ? 'bg-indigo-700 text-indigo-100' : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        <Loader2 size={10} className="animate-spin" /> Leyendo
                      </span>
                    )}
                    {item.status === 'applying' && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded flex items-center gap-1 ${
                          isActive ? 'bg-indigo-700 text-indigo-100' : 'bg-indigo-100 text-indigo-800'
                        }`}
                      >
                        <Loader2 size={10} className="animate-spin" /> Guardando
                      </span>
                    )}
                    {item.status === 'ready' && item.data && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                          isActive
                            ? 'bg-indigo-700 text-indigo-100'
                            : item.data.canApply
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {item.data.canApply ? '✓ ' : ''}{item.data.lines.length} fact.
                      </span>
                    )}
                    {item.status === 'error' && (
                      <span className="text-[10px] bg-red-100 text-red-800 px-1.5 py-0.5 rounded">
                        Error
                      </span>
                    )}

                    {/* Botón quitar */}
                    <button
                      type="button"
                      disabled={item.status === 'applying'}
                      onClick={(e) => removeQueueItem(item.id, e)}
                      className={`p-0.5 rounded hover:text-red-500 cursor-pointer disabled:opacity-40 ${
                        isActive ? 'text-indigo-200 hover:text-white' : 'text-gray-400'
                      }`}
                      title="Quitar este archivo de la cola"
                    >
                      <X size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Contenido del Documento Activo */}
        {activeItem && (
          <div className="space-y-6">
            {/* Header del documento activo con controles de visor */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-gray-200 shadow-sm">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold shadow-sm">
                  PDF
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-bold text-gray-900">{activeItem.name}</p>
                    <span className="text-[11px] text-gray-500 font-mono">
                      ({(activeItem.size / 1024).toFixed(1)} KB)
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {activeItem.status === 'parsing'
                      ? 'Analizando facturas y consultando Business Central...'
                      : activeItem.status === 'applying'
                      ? 'Guardando valores y adjuntando PDF en Business Central...'
                      : activeItem.data
                      ? `${activeItem.data.lines.length} facturas identificadas · ${activeItem.data.matchedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2 })} €`
                      : 'Listo'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {activeItem.previewUrl && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowPreview(!showPreview)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                        showPreview
                          ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
                          : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                      }`}
                      title={showPreview ? 'Ocultar visor de PDF' : 'Previsualizar el PDF lateralmente'}
                    >
                      {showPreview ? <EyeOff size={14} /> : <Eye size={14} />}
                      <span>{showPreview ? 'Ocultar PDF' : 'Ver PDF'}</span>
                    </button>
                    <a
                      href={activeItem.previewUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                      title="Abrir el documento original en pestaña nueva"
                    >
                      <ExternalLink size={14} />
                      <span>Abrir grande</span>
                    </a>
                  </>
                )}

                <button
                  type="button"
                  disabled={activeItem.status === 'parsing' || activeItem.status === 'applying'}
                  onClick={() => void parseQueueItem(activeItem.id, activeItem.file)}
                  className="text-xs font-semibold px-3 py-1.5 bg-white text-indigo-700 border border-indigo-200 rounded-lg hover:bg-indigo-50 shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={12} className={activeItem.status === 'parsing' ? 'animate-spin' : ''} />
                  Reanalizar
                </button>
              </div>
            </div>

            {/* Error si falló el parseo */}
            {activeItem.error && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-start gap-3 text-red-800 text-sm shadow-sm">
                <AlertCircle size={18} className="text-red-600 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="font-semibold">Atención:</p>
                  <p className="text-xs mt-0.5 text-red-700">{activeItem.error}</p>
                </div>
              </div>
            )}

            {/* Panel de diagnóstico si hubo algún aviso al aplicar en BC */}
            {activeItem.applyResult && !activeItem.applyResult.allCustomFieldsUpdated && (
              <div className="bg-white border border-amber-300 rounded-xl p-5 shadow-sm text-gray-800 space-y-4">
                <div className="flex items-start gap-3 border-b border-amber-100 pb-3">
                  <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center flex-shrink-0">
                    <AlertCircle size={20} />
                  </div>
                  <div>
                    <h3 className="font-bold text-sm text-gray-900">
                      Diagnóstico de campos en Business Central
                    </h3>
                    <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                      Servicio Web consultado: <code className="bg-gray-100 px-1.5 py-0.5 rounded font-mono font-bold text-indigo-700">{activeItem.applyResult.results?.[0]?.serviceUsed || 'custLedgerEntries'}</code>
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5 pt-1">
                  <p className="text-xs font-semibold text-gray-700">Detalle devuelto por Business Central:</p>
                  <div className="space-y-1.5">
                    {activeItem.applyResult.results?.map((r: any, i: number) => (
                      <div key={i} className="text-xs bg-slate-50 border border-slate-200 rounded px-3 py-2 flex flex-col md:flex-row md:items-center justify-between gap-2">
                        <span className="font-semibold text-gray-900 font-mono">Factura {r.documentNo} (Asiento #{r.entryNo})</span>
                        <span className={r.customFieldsUpdated ? 'text-emerald-700 font-mono text-[11px]' : 'text-amber-800 font-mono text-[11px]'}>
                          {r.error || (r.customFieldsUpdated ? 'Guardado completo' : 'Sin error reportado')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setShowRawSample(!showRawSample)}
                    className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 flex items-center gap-1.5 cursor-pointer"
                  >
                    {showRawSample ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    <span>{showRawSample ? 'Ocultar campos de Business Central' : 'Ver campos devueltos por Business Central (JSON)'}</span>
                  </button>

                  {showRawSample && (
                    <div className="mt-3">
                      <pre className="bg-slate-900 text-slate-100 p-4 rounded-xl font-mono text-[11px] max-h-72 overflow-auto border border-slate-800 shadow-inner">
                        {JSON.stringify(activeItem.applyResult.rawRecordSample || activeItem.applyResult.results?.[0]?.rawRecordSample || {}, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Layout con Visor PDF lateral y Datos */}
            {activeItem.data && activeItem.status !== 'parsing' && (
              <div className={showPreview && activeItem.previewUrl ? 'lg:grid lg:grid-cols-12 lg:gap-6 items-start' : 'space-y-6'}>
                {/* Visor PDF lateral */}
                {showPreview && activeItem.previewUrl && (
                  <div className="lg:col-span-5 border border-gray-300 rounded-xl overflow-hidden bg-gray-100 flex flex-col shadow-sm sticky top-24 h-[750px] mb-6 lg:mb-0">
                    <div className="px-3.5 py-2.5 bg-gray-200/90 border-b border-gray-300 flex items-center justify-between text-xs text-gray-700">
                      <span className="font-semibold truncate flex items-center gap-1.5" title={activeItem.name}>
                        <FileText size={14} className="text-gray-500 shrink-0" />
                        <span className="truncate">{activeItem.name}</span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0 ml-2">
                        <a
                          href={activeItem.previewUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-indigo-700 hover:text-indigo-900 font-semibold text-xs"
                        >
                          <ExternalLink size={13} /> Abrir grande
                        </a>
                        <button
                          type="button"
                          onClick={() => setShowPreview(false)}
                          className="p-1 rounded text-gray-500 hover:text-red-600 hover:bg-gray-300/60 cursor-pointer"
                          title="Cerrar previsualización"
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </div>
                    <iframe
                      src={`${activeItem.previewUrl}#toolbar=1`}
                      title={`PDF de ${activeItem.name}`}
                      className="w-full flex-1 border-0 bg-white"
                    />
                  </div>
                )}

                {/* Columna con Tarjetas de Resumen y Tabla de Facturas */}
                <div className={showPreview && activeItem.previewUrl ? 'lg:col-span-7 min-w-0 space-y-6' : 'w-full space-y-6'}>
                  {/* Resumen */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                      <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Cliente</span>
                      <p className="text-base font-bold text-gray-900 mt-1 truncate">
                        {activeItem.data.customerCode ? `${activeItem.data.customerCode} · ` : ''}{activeItem.data.customerName}
                      </p>
                      <p className="text-xs text-gray-500 font-mono mt-0.5">CIF: {activeItem.data.customerVat || 'No detectado'}</p>
                    </div>

                    <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                      <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Total en Documento</span>
                      <p className="text-base font-bold text-gray-900 mt-1 font-mono">
                        {activeItem.data.documentTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                      </p>
                      <p className="text-xs text-gray-500 mt-0.5">{activeItem.data.lines.length} facturas en PDF</p>
                    </div>

                    <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                      <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Total Encontrado en BC</span>
                      <p className="text-base font-bold text-gray-900 mt-1 font-mono">
                        {activeItem.data.matchedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                      </p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {activeItem.data.lines.filter(l => l.found).length} de {activeItem.data.lines.length} movimientos abiertos
                      </p>
                    </div>

                    <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                      <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Estado Validación</span>
                      <div className="mt-1">
                        {activeItem.data.canApply ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <CheckCircle2 size={13} className="text-emerald-600" />
                            100% Cuadrado y listo
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                            <AlertCircle size={13} className="text-amber-600" />
                            Revisión requerida
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-500 mt-1">
                        {activeItem.data.totalsMatch ? 'Importe total coincide' : 'Diferencia en importe'}
                      </p>
                    </div>
                  </div>

                  {/* Avisos */}
                  {activeItem.data.warnings.length > 0 && (
                    <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 space-y-1 text-xs text-amber-800 shadow-sm">
                      <p className="font-bold flex items-center gap-1.5 text-amber-900">
                        <AlertCircle size={14} className="text-amber-600" /> Avisos detectados:
                      </p>
                      <ul className="list-disc list-inside space-y-0.5 text-amber-800 pl-1">
                        {activeItem.data.warnings.map((w, idx) => (
                          <li key={idx}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Tabla de Facturas */}
                  <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                    <div className="px-6 py-4 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-bold text-gray-900">Detalle de facturas del Confirming</h3>
                        <p className="text-xs text-gray-500 mt-0.5">
                          Al hacer clic en actualizar, se asignarán los campos en BC y se adjuntará el PDF en cada factura
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          disabled={isAnyApplying || activeItem.data.lines.filter(l => l.found).length === 0}
                          onClick={() => void handleApplyActive()}
                          className={`px-4 py-2 rounded-lg text-xs font-bold text-white shadow-sm flex items-center gap-2 transition-all cursor-pointer ${
                            activeItem.data.canApply
                              ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-200'
                              : 'bg-indigo-600 hover:bg-indigo-700 shadow-indigo-200'
                          } disabled:opacity-50 disabled:cursor-not-allowed`}
                        >
                          {activeItem.status === 'applying' ? (
                            <>
                              <Loader2 size={14} className="animate-spin" />
                              Guardando y adjuntando en BC...
                            </>
                          ) : (
                            <>
                              <CheckCircle2 size={14} />
                              Actualizar {activeItem.data.lines.filter(l => l.found).length} movimientos en BC
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 border-b border-gray-200 text-gray-500 font-semibold uppercase tracking-wider text-[10px]">
                          <tr>
                            <th className="px-4 py-3">Doc. PDF</th>
                            <th className="px-4 py-3">Nº Documento BC</th>
                            <th className="px-4 py-3">Fecha Factura</th>
                            <th className="px-4 py-3 text-right">Importe PDF</th>
                            <th className="px-4 py-3 text-right">Pendiente BC</th>
                            <th className="px-4 py-3 text-center">Cuadre</th>
                            <th className="px-4 py-3">Fecha Recepción (Hoy)</th>
                            <th className="px-4 py-3">Fecha Vencimiento</th>
                            <th className="px-4 py-3">Banco Cobro</th>
                            <th className="px-4 py-3 text-center">Estado BC</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {activeItem.data.lines.map((line) => (
                            <tr key={line.id} className={!line.found ? 'bg-red-50/30' : 'hover:bg-slate-50/60'}>
                              {/* Doc PDF */}
                              <td className="px-4 py-3 font-mono font-semibold text-gray-900">
                                {line.fullDocNo}
                              </td>

                              {/* Doc BC */}
                              <td className="px-4 py-3 font-mono">
                                {line.found ? (
                                  <span className="font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200/60">
                                    {line.bcDocumentNo || line.cleanDocNo}
                                  </span>
                                ) : (
                                  <span className="text-gray-400 italic">No encontrado</span>
                                )}
                              </td>

                              {/* Fecha Factura */}
                              <td className="px-4 py-3 text-gray-600 font-mono">
                                {line.invoiceDateFormatted}
                              </td>

                              {/* Importe PDF */}
                              <td className="px-4 py-3 text-right font-mono font-bold text-gray-900">
                                {line.amount.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                              </td>

                              {/* Pendiente BC */}
                              <td className="px-4 py-3 text-right font-mono">
                                {line.found && line.bcRemainingAmount != null ? (
                                  <span className="font-semibold text-gray-900">
                                    {line.bcRemainingAmount.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                                  </span>
                                ) : (
                                  <span className="text-gray-400">-</span>
                                )}
                              </td>

                              {/* Cuadre */}
                              <td className="px-4 py-3 text-center">
                                {line.found && line.amountMatches ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                    ✓ Coincide
                                  </span>
                                ) : line.found ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                                    Dif: {line.amountDiff.toFixed(2)} €
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-full border border-red-200">
                                    Sin asiento
                                  </span>
                                )}
                              </td>

                              {/* Fecha Recepción (Hoy) */}
                              <td className="px-4 py-3">
                                <input
                                  type="date"
                                  value={line.proposedReceiptDate}
                                  onChange={(e) => handleLineChange(line.id, 'proposedReceiptDate', e.target.value)}
                                  className="text-xs font-mono border border-gray-300 rounded px-2 py-1 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                />
                              </td>

                              {/* Fecha Vencimiento */}
                              <td className="px-4 py-3">
                                <input
                                  type="date"
                                  value={line.proposedDueDate}
                                  onChange={(e) => handleLineChange(line.id, 'proposedDueDate', e.target.value)}
                                  className="text-xs font-mono border border-gray-300 rounded px-2 py-1 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                />
                              </td>

                              {/* Banco Cobro */}
                              <td className="px-4 py-3">
                                <input
                                  type="text"
                                  value={line.proposedBank}
                                  onChange={(e) => handleLineChange(line.id, 'proposedBank', e.target.value)}
                                  className="text-xs font-mono font-semibold border border-gray-300 rounded px-2 py-1 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500 uppercase w-28 text-center text-indigo-700"
                                />
                              </td>

                              {/* Estado */}
                              <td className="px-4 py-3 text-center">
                                {line.found ? (
                                  <span className="text-[11px] font-medium text-emerald-700 flex items-center justify-center gap-1">
                                    <CheckCircle2 size={13} className="text-emerald-500" />
                                    Asiento #{line.bcEntryNo}
                                  </span>
                                ) : (
                                  <span className="text-[11px] font-medium text-red-600 flex items-center justify-center gap-1">
                                    <AlertCircle size={13} />
                                    Pendiente en BC
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Table Footer */}
                    <div className="bg-slate-50 px-6 py-4 border-t border-gray-200 flex flex-col md:flex-row items-center justify-between text-xs text-gray-500 gap-4">
                      <div className="flex items-center gap-4">
                        <span>Facturas: <strong className="text-gray-900">{activeItem.data.lines.length}</strong></span>
                        <span>Encontradas: <strong className="text-emerald-700">{activeItem.data.lines.filter(l => l.found).length}</strong></span>
                        {activeItem.data.lines.some(l => !l.found) && (
                          <span>Faltantes: <strong className="text-red-600">{activeItem.data.lines.filter(l => !l.found).length}</strong></span>
                        )}
                      </div>

                      <div className="flex items-center gap-4 font-mono text-sm">
                        <span>Total Documento: <strong className="text-gray-900">{activeItem.data.documentTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong></span>
                        <span>Total BC: <strong className="text-indigo-700">{activeItem.data.matchedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong></span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      <OutlookMailboxModal
        open={showOutlookModal}
        onClose={() => setShowOutlookModal(false)}
        onImportFiles={(imported) => {
          void handleFilesUpload(imported);
        }}
      />
    </div>
  );
}
