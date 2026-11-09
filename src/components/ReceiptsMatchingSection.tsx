'use client';

import { useState, useEffect, useRef } from 'react';
import { Truck, CheckCircle2, AlertTriangle, RefreshCw, ChevronDown, ChevronRight, Package, FileCheck, Layers, ShoppingBag } from 'lucide-react';
import type { PendingReceiptLine, ReceiptMatchResult } from '@/lib/receiptMatcher';

interface ReceiptsMatchingSectionProps {
  vendorNo: string;
  vendorName: string;
  invoiceNo: string;
  postingDate: string;
  documentDate: string;
  expectedNetAmount: number;
  rawText?: string;
  pdfFile?: File;
  onInvoiced: (invoiceNo: string) => void;
  disabled?: boolean;
  onMatchStatusChange?: (status: {
    isMatched: boolean;
    receiptsCount: number;
    receiptsTotal: number;
    orderNo?: string;
    receiptNumbers: string[];
  }) => void;
}

export default function ReceiptsMatchingSection({
  vendorNo,
  vendorName,
  invoiceNo,
  postingDate,
  documentDate,
  expectedNetAmount,
  rawText = '',
  pdfFile,
  onInvoiced,
  disabled = false,
  onMatchStatusChange,
}: ReceiptsMatchingSectionProps) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<{
    ok: boolean;
    extensionInstalled: boolean;
    detectedNumbers: string[];
    detectedOrders?: string[];
    alreadyInvoicedReceipts?: string[];
    allPendingReceipts: PendingReceiptLine[];
    validation: ReceiptMatchResult;
  } | null>(null);

  const [expanded, setExpanded] = useState(true);
  const [showDetails, setShowDetails] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedReceipts, setSelectedReceipts] = useState<string[]>([]);
  const lastStatusRef = useRef<string>('');

  const loadReceipts = async () => {
    if (!vendorNo) return;
    setLoading(true);
    setError(null);
    try {
      const url = `/api/ocr/receipts?vendorNo=${encodeURIComponent(vendorNo)}&invoiceNet=${expectedNetAmount}&text=${encodeURIComponent(rawText)}`;
      const res = await fetch(url);
      const json = await res.json();
      if (res.ok && json.ok) {
        setData(json);
        const lines = json.validation?.matchedReceiptLines || [];
        const distinct = Array.from(new Set(lines.map((l: any) => l.receiptNo).filter(Boolean))) as string[];
        setSelectedReceipts(distinct);
      }
    } catch (err: any) {
      console.warn('Aviso cargando albaranes de BC:', err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReceipts();
  }, [vendorNo, expectedNetAmount]);

  // Variables calculadas (seguras incluso si data es null)
  const matchedLines = data?.validation?.matchedReceiptLines || [];
  const rawIsMatch = data?.validation?.isMatch;
  const receiptsTotal = data?.validation?.receiptsTotalNet || 0;
  const diff = data?.validation?.difference || 0;
  const matchedVia = data?.validation?.matchedVia || 'NONE';
  const isMatch = Boolean(rawIsMatch || (expectedNetAmount <= 0 && receiptsTotal > 0));

  const distinctReceiptNumbers = Array.from(
    new Set(matchedLines.map((l) => l.receiptNo).filter((x): x is string => Boolean(x)))
  );
  const ordersInvolved = Array.from(
    new Set(matchedLines.map((l) => l.orderNo).filter((x): x is string => Boolean(x)))
  );

  // Hook unconditional para notificar al padre
  useEffect(() => {
    if (!onMatchStatusChange) return;
    const isNowMatched = Boolean(data && matchedLines.length > 0 && isMatch);
    const key = `${isNowMatched}-${receiptsTotal}-${distinctReceiptNumbers.join(',')}-${ordersInvolved[0] || ''}`;
    if (lastStatusRef.current === key) return;
    lastStatusRef.current = key;

    if (isNowMatched) {
      onMatchStatusChange({
        isMatched: true,
        receiptsCount: distinctReceiptNumbers.length,
        receiptsTotal,
        orderNo: ordersInvolved[0],
        receiptNumbers: distinctReceiptNumbers,
      });
    } else {
      onMatchStatusChange({
        isMatched: false,
        receiptsCount: 0,
        receiptsTotal: 0,
        receiptNumbers: [],
      });
    }
  }, [data, isMatch, receiptsTotal, distinctReceiptNumbers.length, ordersInvolved.length]);

  // Early returns SOLO despues de todos los hooks
  if (loading && !data) {
    return (
      <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500 flex items-center gap-2">
        <RefreshCw size={14} className="animate-spin text-cyan-600" />
        <span>Buscando albaranes o pedidos de compra en Business Central...</span>
      </div>
    );
  }

  if (!data || (!data.detectedNumbers?.length && !data.detectedOrders?.length && !data.allPendingReceipts?.length)) {
    return null;
  }

  const { detectedNumbers = [], detectedOrders = [], alreadyInvoicedReceipts = [], validation, allPendingReceipts = [] } = data;
  const receiptNumbersToInvoice = selectedReceipts.length > 0 ? selectedReceipts : distinctReceiptNumbers;

  const toggleReceipt = (rNo: string) => {
    setSelectedReceipts((prev) =>
      prev.includes(rNo) ? prev.filter((r) => r !== rNo) : [...prev, rNo]
    );
  };

  const handleInvoiceReceipts = async () => {
    if (!receiptNumbersToInvoice.length) {
      setError('Debes seleccionar al menos un albarán para facturar.');
      return;
    }

    const orderMsg = ordersInvolved.length ? ` correspondientes al pedido de compra ${ordersInvolved.join(', ')}` : '';
    if (!confirm(`¿Confirmas la creación de la factura ${invoiceNo} en Business Central vinculada a los albaranes ${receiptNumbersToInvoice.join(', ')}${orderMsg}?`)) {
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const form = new FormData();
      form.append('vendorNo', vendorNo);
      form.append('vendorInvoiceNo', invoiceNo.trim());
      form.append('postingDate', postingDate);
      form.append('documentDate', documentDate || postingDate);
      form.append('expectedNetAmount', String(expectedNetAmount > 0 ? expectedNetAmount : receiptsTotal));
      form.append('tolerance', '0.05');
      form.append('receiptNumbers', JSON.stringify(receiptNumbersToInvoice));
      if (pdfFile) {
        form.append('pdf', pdfFile);
      }

      const res = await fetch('/api/ocr/receipts', {
        method: 'POST',
        body: form,
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Error al facturar albaranes en Business Central');
      }

      onInvoiced(json.invoiceNo || invoiceNo);
    } catch (err: any) {
      setError(err.message || 'Error al facturar albaranes');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={`rounded-xl border transition-all ${
      isMatch
        ? 'bg-emerald-50/50 border-emerald-300 shadow-xs'
        : matchedLines.length > 0
        ? 'bg-amber-50/50 border-amber-300'
        : 'bg-slate-50 border-slate-200'
    } p-3.5 space-y-3`}>
      {/* Cabecera */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className={`p-1.5 rounded-lg ${isMatch ? 'bg-emerald-100 text-emerald-800' : 'bg-indigo-100 text-indigo-800'}`}>
            <Truck size={16} />
          </div>
          <div>
            <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <span>Casación de Albaranes / Pedidos de Compra</span>
              {detectedOrders.length > 0 && (
                <span className="px-1.5 py-0.2 bg-indigo-100 text-indigo-800 text-[10px] font-bold rounded flex items-center gap-1">
                  <ShoppingBag size={11} /> Pedido: {detectedOrders.join(', ')}
                </span>
              )}
              {detectedNumbers.length > 0 && (
                <span className="px-1.5 py-0.2 bg-white border border-slate-200 text-slate-700 text-[10px] font-semibold rounded">
                  {detectedNumbers.length} alb. en PDF
                </span>
              )}
            </h4>
            <p className="text-[11px] text-slate-500">
              {vendorName} ({vendorNo})
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadReceipts}
            title="Refrescar albaranes de BC"
            className="p-1 text-slate-400 hover:text-slate-600 rounded transition-colors"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="text-slate-500 hover:text-slate-700 p-1"
          >
            {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-3 pt-1">
          {/* Referencias detectadas en la factura: Pedidos y Albaranes */}
          {(detectedOrders.length > 0 || detectedNumbers.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {detectedOrders.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-600">Pedido Cliente (BC):</span>
                  {detectedOrders.map((ord) => {
                    const isOrdMatched = ordersInvolved.some((o) => o?.toUpperCase().includes(ord.toUpperCase()));
                    return (
                      <span
                        key={ord}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-bold ${
                          isOrdMatched
                            ? 'bg-indigo-100 text-indigo-900 border border-indigo-300'
                            : 'bg-slate-200 text-slate-700 border border-slate-300'
                        }`}
                      >
                        {isOrdMatched ? <CheckCircle2 size={11} className="text-indigo-600" /> : <ShoppingBag size={11} />}
                        {ord}
                      </span>
                    );
                  })}
                </div>
              )}

              {detectedNumbers.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-600">Albarán(es) en PDF:</span>
                  {detectedNumbers.map((num) => {
                    const foundInLines = matchedLines.some(
                      (l) => l.receiptNo === num || l.vendorShipmentNo === num || (l.vendorShipmentNo && l.vendorShipmentNo.includes(num))
                    );
                    return (
                      <span
                        key={num}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-semibold ${
                          foundInLines
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : 'bg-slate-200/70 text-slate-700 border border-slate-300'
                        }`}
                      >
                        {foundInLines ? <CheckCircle2 size={11} className="text-emerald-600" /> : <Package size={11} />}
                        {num}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Aviso informativo de albaranes de este pedido ya facturados previamente */}
          {alreadyInvoicedReceipts.length > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] text-slate-600 bg-slate-100/90 border border-slate-200 px-2.5 py-1.5 rounded-lg">
              <CheckCircle2 size={13} className="text-slate-400 shrink-0" />
              <span>
                Albaranes de este pedido ya facturados previamente en BC: <b>{alreadyInvoicedReceipts.join(', ')}</b> (0 uds pendientes).
              </span>
            </div>
          )}

          {/* Comparación de Importes y Coincidencia */}
          {matchedLines.length > 0 ? (
            <div className={`p-3 rounded-lg border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              isMatch
                ? 'bg-emerald-100/80 border-emerald-300 text-emerald-950'
                : 'bg-amber-100/80 border-amber-300 text-amber-950'
            }`}>
              <div className="flex items-start gap-2.5">
                {isMatch ? (
                  <CheckCircle2 size={20} className="text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle size={20} className="text-amber-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-bold text-sm">
                    {isMatch
                      ? matchedVia === 'ORDER'
                        ? `Coincidencia exacta por Pedido (${ordersInvolved.join(', ')})`
                        : 'Coincidencia exacta: Los importes coinciden'
                      : `Diferencia de importes: ${diff.toFixed(2)} €`}
                  </div>
                  <div className="text-[11px] opacity-90 mt-0.5">
                    Albaranes en BC ({receiptNumbersToInvoice.join(', ')}): <span className="font-bold">{receiptsTotal.toFixed(2)} €</span>
                    {expectedNetAmount > 0 && (
                      <> | Factura OCR: <span className="font-bold">{expectedNetAmount.toFixed(2)} €</span></>
                    )}
                  </div>
                  {ordersInvolved.length > 0 && (
                    <div className="text-[10px] text-indigo-900 font-medium mt-0.5">
                      ✓ Se liquidarán los albaranes correspondientes al pedido de compra <b>{ordersInvolved.join(', ')}</b>
                    </div>
                  )}

                  {/* Selector múltiple de albaranes si hay más de 1 */}
                  {distinctReceiptNumbers.length > 1 && (
                    <div className="flex items-center gap-2 mt-1.5 text-[11px]">
                      <span className="font-semibold text-slate-700">Albaranes a liquidar:</span>
                      {distinctReceiptNumbers.map((rNo) => {
                        const isChecked = receiptNumbersToInvoice.includes(rNo);
                        return (
                          <label key={rNo} className="inline-flex items-center gap-1 cursor-pointer bg-white px-2 py-0.5 rounded border border-slate-200">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleReceipt(rNo)}
                              className="rounded text-emerald-600"
                            />
                            <span className="font-mono font-bold">{rNo}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Botón Facturar Albaranes */}
              <button
                type="button"
                onClick={handleInvoiceReceipts}
                disabled={submitting || disabled}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg font-bold text-xs text-white bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-sm active:scale-[0.99] disabled:opacity-50 cursor-pointer shrink-0"
              >
                {submitting ? (
                  <>
                    <RefreshCw size={13} className="animate-spin" />
                    <span>Facturando en BC...</span>
                  </>
                ) : (
                  <>
                    <FileCheck size={15} />
                    <span>
                      {ordersInvolved.length > 0
                        ? `Facturar Albaranes (${ordersInvolved[0]})`
                        : `Facturar Albaranes en BC (${receiptNumbersToInvoice.length})`}
                    </span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="p-2.5 bg-slate-100/80 rounded-lg text-xs text-slate-600 flex items-center justify-between">
              <span>
                {detectedOrders.length > 0
                  ? `Se detectó el pedido ${detectedOrders.join(', ')} pero aún no hay albaranes recepcionados pendientes en BC.`
                  : detectedNumbers.length > 0
                  ? `Se detectaron ${detectedNumbers.length} números de albarán pero no se encontraron líneas pendientes en BC.`
                  : `Hay ${allPendingReceipts.length} líneas de albarán pendientes de facturar para este proveedor en BC.`}
              </span>
              {allPendingReceipts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDetails(!showDetails)}
                  className="text-cyan-700 font-semibold hover:underline text-[11px]"
                >
                  {showDetails ? 'Ocultar líneas' : `Ver ${allPendingReceipts.length} líneas`}
                </button>
              )}
            </div>
          )}

          {/* Error si lo hay */}
          {error && (
            <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Detalle desplegable de las líneas de albarán */}
          {matchedLines.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowDetails(!showDetails)}
                className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 flex items-center gap-1"
              >
                {showDetails ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>{showDetails ? 'Ocultar desglose de líneas' : `Ver desglose de ${matchedLines.length} líneas recepcionadas`}</span>
              </button>

              {showDetails && (
                <div className="mt-2 border border-slate-200 rounded-lg overflow-x-auto bg-white shadow-xs">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-50 text-slate-500 uppercase font-semibold text-[10px] border-b border-slate-200">
                      <tr>
                        <th className="p-1.5">Albarán BC</th>
                        <th className="p-1.5">Pedido Compra</th>
                        <th className="p-1.5">Albarán Prov.</th>
                        <th className="p-1.5">Descripción / Artículo</th>
                        <th className="p-1.5 text-right">Cant. Pdte.</th>
                        <th className="p-1.5 text-right">Coste Unit.</th>
                        <th className="p-1.5 text-right">Importe</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {matchedLines.map((line, idx) => (
                        <tr key={line.id || idx} className="hover:bg-slate-50">
                          <td className="p-1.5 font-mono font-bold text-slate-900">{line.receiptNo}</td>
                          <td className="p-1.5 font-mono text-indigo-700">{line.orderNo || '-'}</td>
                          <td className="p-1.5 font-mono text-slate-500">{line.vendorShipmentNo || '-'}</td>
                          <td className="p-1.5 font-medium text-slate-800">
                            {line.itemNo ? <span className="font-mono text-xs mr-1 text-slate-500">[{line.itemNo}]</span> : null}
                            {line.description}
                          </td>
                          <td className="p-1.5 text-right font-mono">{line.qtyPendingInvoice} {line.unitOfMeasure}</td>
                          <td className="p-1.5 text-right font-mono">{line.directUnitCost.toFixed(2)} €</td>
                          <td className="p-1.5 text-right font-mono font-bold text-slate-900">
                            {(line.linePendingAmount || (line.qtyPendingInvoice * line.directUnitCost)).toFixed(2)} €
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
