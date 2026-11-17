'use client';

import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  ExternalLink,
  Eye,
  EyeOff,
  FileCheck,
  FileText,
  Landmark,
  Loader2,
  Paperclip,
  RefreshCw,
  Search,
  Upload,
  X
} from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';
import type { ConfirmingDocResult, ConfirmingLine, ConfirmingUpdateItem } from '@/lib/confirmingOrders';

export default function OrdenesPagoPage() {
  const { selectedCompany } = useCompany();
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ConfirmingDocResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [showRawSample, setShowRawSample] = useState(false);

  const [applyResult, setApplyResult] = useState<{
    success: boolean;
    allCustomFieldsUpdated?: boolean;
    total: number;
    successCount: number;
    partialCount?: number;
    failCount: number;
    rawRecordSample?: Record<string, any>;
    customKeysFound?: string[];
    results: Array<{
      entryNo: number;
      documentNo: string;
      success: boolean;
      customFieldsUpdated?: boolean;
      dueDateUpdated?: boolean;
      serviceUsed?: string;
      customKeysFound?: string[];
      rawRecordSample?: Record<string, any>;
      verifiedValues?: Record<string, any>;
      error?: string;
    }>;
  } | null>(null);

  const clearFile = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    setPreviewUrl(null);
    setFile(null);
    setData(null);
    setError(null);
    setApplyResult(null);
    setShowPreview(false);
    setShowRawSample(false);
  };

  const handleFileUpload = async (selectedFile: File) => {
    if (!selectedFile.name.toLowerCase().endsWith('.pdf')) {
      setError('Por favor, selecciona un documento en formato PDF');
      return;
    }

    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    const newUrl = URL.createObjectURL(selectedFile);
    setPreviewUrl(newUrl);
    setShowPreview(true);

    setFile(selectedFile);
    setLoading(true);
    setError(null);
    setApplyResult(null);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      if (selectedCompany) {
        formData.append('company', selectedCompany);
      }

      const res = await fetch('/api/confirming/parse', {
        method: 'POST',
        body: formData,
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Error al procesar el documento');
      }

      setData(json);
    } catch (err: any) {
      setError(err.message || 'Error procesando el archivo');
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  const handleLineChange = (id: string, field: 'proposedReceiptDate' | 'proposedDueDate' | 'proposedBank', value: string) => {
    if (!data) return;
    setData({
      ...data,
      lines: data.lines.map(line => line.id === id ? { ...line, [field]: value } : line),
    });
  };

  const handleApply = async () => {
    if (!data) return;
    setApplying(true);
    setApplyResult(null);
    setError(null);

    try {
      const itemsToUpdate: ConfirmingUpdateItem[] = data.lines
        .filter(l => l.found && l.bcEntryNo != null)
        .map(l => ({
          entryNo: l.bcEntryNo!,
          documentNo: l.bcDocumentNo || l.cleanDocNo,
          proposedReceiptDate: l.proposedReceiptDate,
          proposedDueDate: l.proposedDueDate,
          proposedBank: l.proposedBank,
        }));

      if (itemsToUpdate.length === 0) {
        throw new Error('No hay movimientos coincidentes con Business Central para actualizar.');
      }

      const res = await fetch('/api/confirming/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company: selectedCompany,
          items: itemsToUpdate,
        }),
      });

      const resData = await res.json();
      if (!res.ok) {
        throw new Error(resData.error || 'Error actualizando los movimientos en Business Central');
      }

      setApplyResult(resData);
    } catch (err: any) {
      setError(err.message || 'Error al aplicar cambios en BC');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-slate-50 min-h-screen">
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
                  Importa órdenes de pago de clientes (Bon Preu), busca movimientos en Movs. Clientes y asigna Fecha de Recepción, Vencimiento y Banco de Cobro.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-xs bg-amber-50 text-amber-800 border border-amber-200/80 rounded-lg px-3 py-1.5 flex items-center gap-2">
              <Building2 size={14} className="text-amber-600" />
              <span>Empresa activa: <strong className="font-semibold">{selectedCompany || 'No seleccionada'}</strong></span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="p-8 max-w-7xl mx-auto w-full space-y-6">
        {/* Upload Zone */}
        <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
              <Upload size={16} className="text-indigo-600" />
              Cargar Documento de Confirming (PDF)
            </h2>
            {file && (
              <button
                onClick={clearFile}
                className="text-xs text-gray-500 hover:text-red-600 flex items-center gap-1 font-medium cursor-pointer"
              >
                <X size={14} /> Quitar documento
              </button>
            )}
          </div>

          {!file ? (
            <label className="border-2 border-dashed border-gray-300 hover:border-indigo-500 rounded-xl p-8 flex flex-col items-center justify-center cursor-pointer transition-colors bg-gray-50/50 hover:bg-indigo-50/30">
              <input
                type="file"
                accept=".pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUpload(f);
                }}
              />
              <div className="w-12 h-12 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center mb-3 shadow-inner">
                <FileCheck size={24} />
              </div>
              <p className="text-sm font-semibold text-gray-900">
                Haz clic para subir o arrastra aquí la orden de pago (PDF)
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Formato admitido: PDF de Confirming de Bon Preu u otros clientes
              </p>
            </label>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-indigo-50/40 border border-indigo-100 rounded-lg">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold shadow-sm">
                  PDF
                </div>
                <div>
                  <p className="text-sm font-semibold text-gray-900">{file.name}</p>
                  <p className="text-xs text-gray-500">
                    {(file.size / 1024).toFixed(1)} KB · Procesado
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {previewUrl && (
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
                      href={previewUrl}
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
                  disabled={loading}
                  onClick={() => handleFileUpload(file)}
                  className="text-xs font-semibold px-3 py-1.5 bg-white text-indigo-700 border border-indigo-200 rounded-lg hover:bg-indigo-50 shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                  Volver a procesar
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Loading State */}
        {loading && (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center shadow-sm">
            <Loader2 size={32} className="animate-spin text-indigo-600 mx-auto mb-3" />
            <p className="text-sm font-semibold text-gray-900">Analizando orden de pago y consultando Business Central...</p>
            <p className="text-xs text-gray-500 mt-1">Buscando movimientos abiertos en Movs. Clientes (Customer Ledger Entries)</p>
          </div>
        )}

        {/* Global Error Banner */}
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-start gap-3 text-red-800 text-sm shadow-sm">
            <AlertCircle size={18} className="text-red-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-semibold">Atención:</p>
              <p className="text-xs mt-0.5 text-red-700">{error}</p>
            </div>
          </div>
        )}

        {/* Success / Result Banner & Diagnostic */}
        {applyResult && (
          <div className="space-y-4">
            <div className={`rounded-xl border p-4 shadow-sm flex items-start gap-3 text-sm ${
              applyResult.allCustomFieldsUpdated
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : applyResult.partialCount && applyResult.partialCount > 0
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}>
              {applyResult.allCustomFieldsUpdated ? (
                <CheckCircle2 size={20} className="text-emerald-600 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle size={20} className="text-amber-600 flex-shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <p className="font-bold text-base">
                  {applyResult.allCustomFieldsUpdated
                    ? `¡Todos los movimientos (${applyResult.total}) se han actualizado con éxito en Business Central!`
                    : applyResult.partialCount && applyResult.partialCount > 0
                    ? `Atención: Se actualizó la Fecha de Vencimiento, pero los campos 'Fecha recepción' y 'Banco cobro' no se pudieron guardar en Business Central.`
                    : `No se pudieron actualizar los movimientos en Business Central`}
                </p>
                <p className="text-xs mt-1">
                  {applyResult.allCustomFieldsUpdated
                    ? 'Se han guardado correctamente la Fecha de recepción, Fecha de vencimiento y Banco de cobro en BC.'
                    : 'Revisa el diagnóstico de campos y respuesta de Business Central a continuación.'}
                </p>
              </div>
            </div>

            {/* Panel de diagnóstico si falló la actualización personalizada */}
            {!applyResult.allCustomFieldsUpdated && (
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
                      Servicio Web consultado: <code className="bg-gray-100 px-1.5 py-0.5 rounded font-mono font-bold text-indigo-700">{applyResult.results[0]?.serviceUsed || 'Customer_ledger_entries'}</code>
                    </p>
                  </div>
                </div>

                {/* Campos detectados */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2 text-xs">
                  <p className="font-semibold text-gray-900">
                    Campos adicionales / personalizados detectados en este servicio de BC:
                  </p>
                  {(applyResult.customKeysFound && applyResult.customKeysFound.length > 0) || (applyResult.results[0]?.customKeysFound && applyResult.results[0].customKeysFound.length > 0) ? (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {Array.from(new Set([...(applyResult.customKeysFound || []), ...(applyResult.results[0]?.customKeysFound || [])])).map((k, idx) => (
                        <span key={idx} className="bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded font-mono text-[11px] font-semibold">
                          {k}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-amber-800 font-medium bg-amber-50 p-2.5 rounded border border-amber-200 space-y-1">
                      <p>⚠️ Esta página publicada solo expone los campos estándar de Microsoft BaseApp.</p>
                      <p className="text-[11px] text-amber-700">Los campos <strong>Fecha recepción</strong> y <strong>Banco cobro</strong> no están incluidos en la definición AL de esta Page 25 (o fueron agregados únicamente mediante 'Personalizar' en cliente web o en una página diferente de JSV).</p>
                    </div>
                  )}
                </div>

                {/* Detalle por factura */}
                <div className="space-y-1.5 pt-1">
                  <p className="text-xs font-semibold text-gray-700">Detalle devuelto por Business Central:</p>
                  <div className="space-y-1.5">
                    {applyResult.results.map((r, i) => (
                      <div key={i} className="text-xs bg-slate-50 border border-slate-200 rounded px-3 py-2 flex flex-col md:flex-row md:items-center justify-between gap-2">
                        <span className="font-semibold text-gray-900 font-mono">Factura {r.documentNo} (Asiento #{r.entryNo})</span>
                        <span className={r.customFieldsUpdated ? 'text-emerald-700 font-mono text-[11px]' : 'text-amber-800 font-mono text-[11px]'}>
                          {r.error || (r.customFieldsUpdated ? 'Guardado completo' : 'Sin error reportado')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Visor desplegable de la muestra técnica JSON */}
                <div className="pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setShowRawSample(!showRawSample)}
                    className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 flex items-center gap-1.5 cursor-pointer"
                  >
                    {showRawSample ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    <span>{showRawSample ? 'Ocultar campos devueltos por Business Central' : 'Ver todos los campos devueltos por Business Central (JSON técnico)'}</span>
                  </button>

                  {showRawSample && (
                    <div className="mt-3">
                      <pre className="bg-slate-900 text-slate-100 p-4 rounded-xl font-mono text-[11px] max-h-72 overflow-auto border border-slate-800 shadow-inner">
                        {JSON.stringify(applyResult.rawRecordSample || applyResult.results[0]?.rawRecordSample || {}, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Data Cards and Table with side-by-side preview */}
        {data && !loading && (
          <div className={showPreview && previewUrl ? 'lg:grid lg:grid-cols-12 lg:gap-6 items-start' : 'space-y-6'}>
            {/* Visor PDF lateral embebido para validar simultáneamente */}
            {showPreview && previewUrl && (
              <div className="lg:col-span-5 border border-gray-300 rounded-xl overflow-hidden bg-gray-100 flex flex-col shadow-sm sticky top-24 h-[750px] mb-6 lg:mb-0">
                <div className="px-3.5 py-2.5 bg-gray-200/90 border-b border-gray-300 flex items-center justify-between text-xs text-gray-700">
                  <span className="font-semibold truncate flex items-center gap-1.5" title={file?.name}>
                    <FileText size={14} className="text-gray-500 shrink-0" />
                    <span className="truncate">{file?.name || 'Documento Confirming'}</span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0 ml-2">
                    <a
                      href={previewUrl}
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
                  src={`${previewUrl}#toolbar=1`}
                  title={`PDF de ${file?.name || 'Confirming'}`}
                  className="w-full flex-1 border-0 bg-white"
                />
              </div>
            )}

            {/* Columna con Datos y Tabla */}
            <div className={showPreview && previewUrl ? 'lg:col-span-7 min-w-0 space-y-6' : 'w-full space-y-6'}>
              {/* Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                  <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Cliente</span>
                  <p className="text-base font-bold text-gray-900 mt-1 truncate">
                    {data.customerCode} · {data.customerName}
                  </p>
                  <p className="text-xs text-gray-500 font-mono mt-0.5">CIF: {data.customerVat || 'No detectado'}</p>
                </div>

                <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                  <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Total en Documento</span>
                  <p className="text-base font-bold text-gray-900 mt-1 font-mono">
                    {data.documentTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">{data.lines.length} facturas en PDF</p>
                </div>

                <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                  <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Total Encontrado en BC</span>
                  <p className="text-base font-bold text-gray-900 mt-1 font-mono">
                    {data.matchedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {data.lines.filter(l => l.found).length} de {data.lines.length} movimientos abiertos
                  </p>
                </div>

                <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
                  <span className="text-[11px] font-semibold tracking-wider text-gray-400 uppercase">Estado Validación</span>
                  <div className="mt-1">
                    {data.canApply ? (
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
                    {data.totalsMatch ? 'Importe total coincide' : 'Diferencia en importe'}
                  </p>
                </div>
              </div>

              {/* Warnings list if any */}
              {data.warnings.length > 0 && (
                <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 space-y-1 text-xs text-amber-800 shadow-sm">
                  <p className="font-bold flex items-center gap-1.5 text-amber-900">
                    <AlertCircle size={14} className="text-amber-600" /> Avisos detectados:
                  </p>
                  <ul className="list-disc list-inside space-y-0.5 text-amber-800 pl-1">
                    {data.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Document Lines Table */}
              <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-6 py-4 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-gray-900">Detalle de facturas del Confirming</h3>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Movimientos identificados en el documento y asignación de valores en Business Central
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      disabled={applying || data.lines.filter(l => l.found).length === 0}
                      onClick={handleApply}
                      className={`px-4 py-2 rounded-lg text-xs font-bold text-white shadow-sm flex items-center gap-2 transition-all cursor-pointer ${
                        data.canApply
                          ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-200'
                          : 'bg-indigo-600 hover:bg-indigo-700 shadow-indigo-200'
                      } disabled:opacity-50 disabled:cursor-not-allowed`}
                    >
                      {applying ? (
                        <>
                          <Loader2 size={14} className="animate-spin" />
                          Actualizando en Business Central...
                        </>
                      ) : (
                        <>
                          <CheckCircle2 size={14} />
                          Actualizar {data.lines.filter(l => l.found).length} movimientos en BC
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
                      {data.lines.map((line) => {
                        const rowResult = applyResult?.results?.find(r => r.entryNo === line.bcEntryNo);
                        return (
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
                              {rowResult ? (
                                rowResult.customFieldsUpdated ? (
                                  <span className="text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-1 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                    <CheckCircle2 size={13} className="text-emerald-600" />
                                    Guardado
                                  </span>
                                ) : rowResult.dueDateUpdated ? (
                                  <span className="text-[11px] font-semibold text-amber-700 inline-flex items-center gap-1 bg-amber-50 px-2 py-0.5 rounded border border-amber-200" title={rowResult.error}>
                                    <AlertTriangle size={13} className="text-amber-600" />
                                    Solo vencimiento
                                  </span>
                                ) : (
                                  <span className="text-[11px] font-semibold text-red-700 inline-flex items-center gap-1 bg-red-50 px-2 py-0.5 rounded border border-red-200" title={rowResult.error}>
                                    <AlertCircle size={13} className="text-red-600" />
                                    Fallo
                                  </span>
                                )
                              ) : line.found ? (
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
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Table Footer */}
                <div className="bg-slate-50 px-6 py-4 border-t border-gray-200 flex flex-col md:flex-row items-center justify-between text-xs text-gray-500 gap-4">
                  <div className="flex items-center gap-4">
                    <span>Facturas: <strong className="text-gray-900">{data.lines.length}</strong></span>
                    <span>Encontradas: <strong className="text-emerald-700">{data.lines.filter(l => l.found).length}</strong></span>
                    {data.lines.some(l => !l.found) && (
                      <span>Faltantes: <strong className="text-red-600">{data.lines.filter(l => !l.found).length}</strong></span>
                    )}
                  </div>

                  <div className="flex items-center gap-4 font-mono text-sm">
                    <span>Total Documento: <strong className="text-gray-900">{data.documentTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong></span>
                    <span>Total BC: <strong className="text-indigo-700">{data.matchedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong></span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
