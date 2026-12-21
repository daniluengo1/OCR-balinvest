'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, FileText, ImagePlus, MessageSquareWarning, RefreshCw, Send, X } from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';
import { FEEDBACK_AREAS, MAX_COMMENT, MAX_SCREENSHOTS, MAX_TOTAL_BYTES, type FeedbackKind, type FeedbackMeta } from '@/lib/feedback/shared';

/*
 * Botón «Feedback» del OCR (facturas de compra y venta) y de los extractos bancarios: envía a revisión el documento con lo
 * que ha detectado la app, cómo está el formulario, un comentario y capturas de pantalla.
 * Mismo fichero en OCR-balinvest y OCRbecentis.
 */

type Props = {
  kind: FeedbackKind;
  file?: File | null;
  /** Varios documentos de origen (p. ej. los ficheros de un extracto); si se pasa, sustituye a file */
  files?: File[];
  fileName: string;
  invoiceNo?: string;
  partyNo?: string;
  partyName?: string;
  detected?: unknown;
  form?: unknown;
  result?: unknown;
  /** Alternativa a detected/form/result: se calcula solo al enviar (datos grandes, p. ej. extractos) */
  collect?: () => { detected?: unknown; form?: unknown; result?: unknown };
  compact?: boolean;
};

type Shot = { id: number; file: File; url: string };

const REPORTER_KEY = 'ocr:feedback_reporter';
const kb = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

/** Reduce la captura a JPEG de 1600 px como mucho: caben varias en el límite de 4 MB. */
async function compressImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.82));
    if (!blob || blob.size >= file.size) return file;
    const base = (file.name || 'captura').replace(/\.[^.]+$/, '');
    return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

export default function OcrFeedbackButton(props: Props) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={props.kind === 'EXTRACTO' ? 'Enviar este extracto a revisión: qué ha detectado mal la app' : 'Enviar esta factura a revisión: qué ha detectado mal la app'}
        className={`inline-flex items-center gap-1.5 font-semibold rounded-lg border transition-colors ${
          sent ? 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100' : 'text-amber-800 bg-amber-50 border-amber-200 hover:bg-amber-100'
        } ${props.compact ? 'text-xs px-3 py-2' : 'text-sm px-4 py-2'}`}
      >
        {sent ? <CheckCircle2 size={14} /> : <MessageSquareWarning size={14} />}
        {sent ? 'Feedback enviado' : 'Feedback'}
      </button>
      {open && <FeedbackModal {...props} onClose={() => setOpen(false)} onSent={() => setSent(true)} />}
    </>
  );
}

function FeedbackModal({ kind, file, files, fileName, invoiceNo, partyNo, partyName, detected, form, result, collect, onClose, onSent }: Props & { onClose: () => void; onSent: () => void }) {
  const { selectedCompany, companies } = useCompany();
  const [comment, setComment] = useState('');
  const [areas, setAreas] = useState<string[]>([]);
  const [shots, setShots] = useState<Shot[]>([]);
  // Documentos añadidos a mano en esta ventana (p. ej. el PDF del extracto o de la remesa que da problemas)
  const [extra, setExtra] = useState<File[]>([]);
  const docs = [...(files ?? (file ? [file] : [])), ...extra].filter(f => f.size > 0);
  const docsSize = docs.reduce((n, f) => n + f.size, 0);
  const isExtract = kind === 'EXTRACTO';
  const [includePdf, setIncludePdf] = useState(true);
  const docRef = useRef<HTMLInputElement>(null);
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [reporter, setReporter] = useState({ name: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const shotsRef = useRef<Shot[]>([]);
  shotsRef.current = shots;

  // ¿Hay usuario conectado (OCRbecentis)? Si no, pedimos nombre y correo (y los recordamos).
  useEffect(() => {
    fetch('/api/auth/me')
      .then(r => (r.ok ? r.json() : null))
      .then(d => setLoggedIn(Boolean(d?.ok && d.user)))
      .catch(() => setLoggedIn(false));
    try {
      const saved = JSON.parse(localStorage.getItem(REPORTER_KEY) || 'null');
      if (saved && typeof saved === 'object') setReporter({ name: String(saved.name || ''), email: String(saved.email || '') });
    } catch {}
  }, []);

  // Liberar las vistas previas al cerrar
  useEffect(() => () => shotsRef.current.forEach(s => URL.revokeObjectURL(s.url)), []);

  const addImages = async (list: File[]) => {
    const imgs = list.filter(f => f.type.startsWith('image/'));
    if (!imgs.length) {
      if (list.length) setError('Solo se pueden añadir imágenes (PNG, JPG, WEBP).');
      return;
    }
    setError(null);
    const room = MAX_SCREENSHOTS - shotsRef.current.length;
    if (room <= 0) {
      setError(`Máximo ${MAX_SCREENSHOTS} capturas.`);
      return;
    }
    const out: Shot[] = [];
    for (const f of imgs.slice(0, room)) {
      const c = await compressImage(f);
      out.push({ id: Date.now() + Math.random(), file: c, url: URL.createObjectURL(c) });
    }
    setShots(s => [...s, ...out]);
  };

  // Pegar capturas con Ctrl+V (p. ej. tras Win+Mayús+S)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.items || [])
        .filter(i => i.kind === 'file' && i.type.startsWith('image/'))
        .map(i => i.getAsFile())
        .filter((f): f is File => Boolean(f))
        .map((f, i) => new File([f], `captura-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}-${i + 1}.png`, { type: f.type }));
      if (files.length) {
        e.preventDefault();
        addImages(files);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const pdfSize = includePdf || isExtract ? docsSize : 0;
  const total = pdfSize + shots.reduce((n, s) => n + s.file.size, 0);
  const tooBig = total > MAX_TOTAL_BYTES;
  // empresa_activa guarda el nombre de la empresa de BC (no el id)
  const company = companies.find(c => c.name === selectedCompany || c.id === selectedCompany);

  // Sin usuario (OCR-balinvest), el correo es obligatorio: es a donde se avisa cuando se resuelve.
  const emailOk = loggedIn !== false || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reporter.email.trim());

  const submit = async () => {
    if (!comment.trim()) {
      setError('Escribe qué ha detectado mal la app.');
      return;
    }
    if (!emailOk) {
      setError('Indica tu correo: te avisaremos cuando esté resuelto.');
      return;
    }
    if (tooBig) {
      setError('Los ficheros ocupan más de 4 MB: quita alguna captura o no incluyas el PDF.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (!loggedIn) {
        try {
          localStorage.setItem(REPORTER_KEY, JSON.stringify(reporter));
        } catch {}
      }
      const meta: FeedbackMeta = {
        kind,
        comment: comment.trim(),
        areas,
        reporterName: loggedIn ? undefined : reporter.name.trim() || undefined,
        reporterEmail: loggedIn ? undefined : reporter.email.trim() || undefined,
        companyId: company?.id || undefined,
        companyName: company?.displayName || company?.name || selectedCompany || undefined,
        fileName,
        invoiceNo,
        partyNo,
        partyName,
        ...(collect ? collect() : { detected, form, result }),
        pageUrl: typeof window !== 'undefined' ? window.location.pathname : undefined,
      };
      const fd = new FormData();
      fd.append('meta', JSON.stringify(meta));
      // En extractos los ficheros van siempre: sin ellos no se puede reproducir el problema
      if (includePdf || isExtract) for (const d of docs) fd.append('invoice', d, d.name || fileName);
      for (const s of shots) fd.append('screenshot', s.file, s.file.name);
      const res = await fetch('/api/feedback', { method: 'POST', body: fd });
      let json: { ok?: boolean; error?: string } = {};
      try {
        json = await res.json();
      } catch {}
      if (!res.ok || !json.ok) throw new Error(json.error || (res.status === 413 ? 'Los ficheros ocupan demasiado.' : `Error ${res.status}`));
      setDone(true);
      onSent();
    } catch (err) {
      setError((err as Error).message || 'No se ha podido enviar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onMouseDown={e => e.target === e.currentTarget && !busy && onClose()}>
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-gray-200 overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="ocr-fb-title">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-100">
          <div className="min-w-0">
            <h2 id="ocr-fb-title" className="text-base font-bold text-gray-900 flex items-center gap-2">
              <MessageSquareWarning size={18} className="text-amber-600" /> Enviar a revisión
            </h2>
            <p className="text-xs text-gray-500 mt-0.5 truncate" title={fileName}>
              {isExtract ? 'Extracto bancario' : `Factura de ${kind === 'COMPRA' ? 'compra' : 'venta'}`} · {fileName}
            </p>
            {isExtract && partyName && (
              <p className="text-xs text-gray-800 mt-0.5 truncate" title={partyName}>
                Movimiento {invoiceNo ? `${invoiceNo} · ` : ''}<span className="font-semibold">{partyName}</span>
              </p>
            )}
          </div>
          <button onClick={onClose} disabled={busy} className="text-gray-400 hover:text-gray-700 p-1" title="Cerrar"><X size={18} /></button>
        </div>

        {done ? (
          <div className="p-8 text-center space-y-3">
            <CheckCircle2 size={40} className="mx-auto text-emerald-600" />
            <p className="text-sm font-semibold text-gray-900">Gracias. Hemos recibido el feedback {isExtract ? 'de este extracto' : 'de esta factura'}.</p>
            <p className="text-xs text-gray-500">Lo revisaremos para que la app la lea mejor la próxima vez{loggedIn === false && reporter.email ? ` y te avisaremos en ${reporter.email.trim()} cuando esté resuelto` : ' y te avisaremos cuando esté resuelto'}.</p>
            <button onClick={onClose} className="mt-2 bg-indigo-600 text-white text-sm font-semibold px-4 py-2 rounded-lg hover:bg-indigo-700">Cerrar</button>
          </div>
        ) : (
          <>
            <div className="overflow-y-auto px-5 py-4 space-y-4">
              <div>
                <p className="text-xs font-semibold text-gray-600 mb-1.5">¿Qué ha leído mal? <span className="font-normal text-gray-400">(opcional)</span></p>
                <div className="flex flex-wrap gap-1.5">
                  {FEEDBACK_AREAS.filter(a => a.kinds.includes(kind)).map(a => {
                    const on = areas.includes(a.key);
                    return (
                      <button key={a.key} type="button" onClick={() => setAreas(l => (on ? l.filter(x => x !== a.key) : [...l, a.key]))}
                        className={`text-xs px-2.5 py-1 rounded-full border ${on ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
                        {a.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label htmlFor="ocr-fb-comment" className="block text-xs font-semibold text-gray-600 mb-1.5">Comentario</label>
                <textarea id="ocr-fb-comment" value={comment} onChange={e => setComment(e.target.value)} maxLength={MAX_COMMENT} rows={4} autoFocus
                  placeholder={isExtract
                    ? 'Qué movimiento está mal y qué sería lo correcto. Ej.: «El cobro del 03/11 de 1.210,00 ya está en BC y lo marca pendiente», «La contrapartida de la comisión es la 6260000»…'
                    : 'Qué ha detectado mal y cuál sería lo correcto. Ej.: «El total es 1.210,00 y ha leído 121,00», «El proveedor es X, no Y»…'}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500" />
              </div>

              <div>
                <p className="text-xs font-semibold text-gray-600 mb-1.5">Capturas de pantalla <span className="font-normal text-gray-400">(opcional, hasta {MAX_SCREENSHOTS})</span></p>
                <div
                  onDragOver={e => { e.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={e => { e.preventDefault(); setDragging(false); addImages(Array.from(e.dataTransfer.files)); }}
                  className={`rounded-xl border-2 border-dashed p-3 ${dragging ? 'border-indigo-400 bg-indigo-50' : 'border-gray-200 bg-gray-50/60'}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {shots.map(s => (
                      <div key={s.id} className="relative group">
                        <a href={s.url} target="_blank" rel="noreferrer">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={s.url} alt={s.file.name} className="h-20 w-28 object-cover rounded-lg border border-gray-200 bg-white" />
                        </a>
                        <button type="button" onClick={() => { URL.revokeObjectURL(s.url); setShots(l => l.filter(x => x.id !== s.id)); }}
                          title="Quitar" className="absolute -top-1.5 -right-1.5 bg-white border border-gray-300 rounded-full p-0.5 text-gray-500 hover:text-red-600 shadow-sm">
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                    {shots.length < MAX_SCREENSHOTS && (
                      <button type="button" onClick={() => inputRef.current?.click()}
                        className="h-20 w-28 flex flex-col items-center justify-center gap-1 rounded-lg border border-gray-300 bg-white text-gray-500 hover:text-indigo-700 hover:border-indigo-300 text-[11px]">
                        <ImagePlus size={18} /> Añadir
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-gray-500 mt-2">Arrastra imágenes aquí o pega una captura con <kbd className="px-1 py-0.5 bg-white border border-gray-300 rounded text-[10px]">Ctrl</kbd>+<kbd className="px-1 py-0.5 bg-white border border-gray-300 rounded text-[10px]">V</kbd> (en Windows, <kbd className="px-1 py-0.5 bg-white border border-gray-300 rounded text-[10px]">Win</kbd>+<kbd className="px-1 py-0.5 bg-white border border-gray-300 rounded text-[10px]">Mayús</kbd>+<kbd className="px-1 py-0.5 bg-white border border-gray-300 rounded text-[10px]">S</kbd> para recortar la pantalla).</p>
                  <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={e => { addImages(Array.from(e.target.files || [])); e.target.value = ''; }} />
                </div>
              </div>

              {docs.length > 0 && isExtract ? (
                <p className="flex items-start gap-2 text-sm text-gray-700">
                  <FileText size={14} className="text-gray-400 mt-0.5 shrink-0" />
                  <span>Se incluye{docs.length > 1 ? 'n' : ''}: {docs.map(d => d.name).join(', ')} <span className="text-xs text-gray-400">({kb(docsSize)})</span></span>
                </p>
              ) : docs.length > 0 ? (
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input type="checkbox" checked={includePdf} onChange={e => setIncludePdf(e.target.checked)} />
                  <FileText size={14} className="text-gray-400" /> Incluir el PDF de la factura <span className="text-xs text-gray-400">({kb(docsSize)})</span>
                </label>
              ) : (
                <p className="text-xs text-gray-400 flex items-center gap-1.5"><FileText size={13} /> {isExtract ? 'Los ficheros del extracto no están disponibles en el navegador' : 'El PDF de esta factura no está disponible en el navegador'}; se enviarán los datos leídos.</p>
              )}
              {(isExtract || docs.length === 0) && (
                <div>
                  <button type="button" onClick={() => docRef.current?.click()} className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 hover:text-indigo-900">
                    <FileText size={13} /> {isExtract ? 'Adjuntar el PDF o el fichero que da problemas' : 'Adjuntar el PDF de la factura'}
                  </button>
                  <input ref={docRef} type="file" multiple hidden accept=".pdf,.xls,.xlsx,.csv,.txt,.n43,.c43,.q43,.aeb,image/*" onChange={e => { const add = Array.from(e.target.files || []); setExtra(x => [...x, ...add.filter(a => !docs.some(d => d.name === a.name && d.size === a.size))]); e.target.value = ''; }} />
                </div>
              )}

              {loggedIn === false && (
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="ocr-fb-name" className="block text-xs font-semibold text-gray-600 mb-1">Tu nombre <span className="font-normal text-gray-400">(opcional)</span></label>
                    <input id="ocr-fb-name" value={reporter.name} onChange={e => setReporter(r => ({ ...r, name: e.target.value }))} maxLength={120}
                      className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm" />
                  </div>
                  <div>
                    <label htmlFor="ocr-fb-email" className="block text-xs font-semibold text-gray-600 mb-1">Tu correo <span className="font-normal text-gray-400">(te avisaremos cuando esté resuelto)</span></label>
                    <input id="ocr-fb-email" type="email" required value={reporter.email} onChange={e => setReporter(r => ({ ...r, email: e.target.value }))} maxLength={200}
                      placeholder="nombre@empresa.ad"
                      className={`w-full border rounded-lg px-3 py-1.5 text-sm ${reporter.email && !emailOk ? 'border-red-400' : 'border-gray-300'}`} />
                    <p className="text-[11px] text-gray-400 mt-1">Solo hace falta la primera vez: este navegador lo recuerda.</p>
                  </div>
                </div>
              )}

              <p className="text-[11px] text-gray-400">
                {isExtract ? 'Junto con esto se envía lo que ha analizado la app (movimientos, propuestas y emparejamientos con BC) y cómo están ahora en pantalla, para que podamos ver la diferencia.' : 'Junto con esto se envía lo que ha leído la app de la factura y cómo está ahora el formulario, para que podamos ver la diferencia.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-t border-gray-100 bg-gray-50/70">
              <span className={`text-xs ${tooBig ? 'text-red-700 font-semibold' : 'text-gray-400'}`}>
                {total > 0 ? `Adjuntos: ${kb(total)} de 4 MB` : 'Sin adjuntos'}
              </span>
              <div className="flex items-center gap-2">
                {error && <span className="text-xs text-red-700 max-w-[320px]">{error}</span>}
                <button onClick={onClose} disabled={busy} className="text-sm font-semibold text-gray-600 px-3 py-2 rounded-lg hover:bg-gray-100">Cancelar</button>
                <button onClick={submit} disabled={busy || tooBig || !comment.trim() || !emailOk}
                  className="inline-flex items-center gap-2 bg-indigo-600 text-white text-sm font-semibold px-4 py-2 rounded-lg hover:bg-indigo-700 disabled:opacity-40">
                  {busy ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />} Enviar a revisión
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
