'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileDown, FileText, Loader2, Upload } from 'lucide-react';
import { Modal } from '@/app/informes-mensuales/modal';
import { TYPE_LABEL, type PickerOptions } from '@/components/CounterpartPicker';
import type { AnalyzedMovement } from '@/lib/bank/engine';
import { DOC_LABEL, eur, fdate, porEnviar, r2, type DimInfo, type Dims, type Draft, type OpenDocLite } from '@/lib/bank/extracto';
import type { ResultadoImport } from '@/lib/bank/excel-movimientos';
import { casaRemesa, desgloseRemesa, movimientosDeRemesa } from '@/lib/bank/remesa-casa';
import { CAMPOS, type Remesa } from '@/lib/bank/remesa';
import OcrFeedbackButton from '@/components/OcrFeedbackButton';

const primario = 'inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:bg-gray-300';
const secundario = 'inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';

// ---------- Dimensiones ----------

/** Listas de valores, una sola vez en la página: las comparten todas las filas. */
export const DimsListas = ({ dims }: { dims: DimInfo[] }) => (
  <>
    {dims.map((d) => (
      <datalist key={d.code} id={`dim-${encodeURIComponent(d.code)}`}>
        {d.values.map((v) => (
          <option key={v.code} value={v.code}>
            {v.name}
          </option>
        ))}
      </datalist>
    ))}
  </>
);

/** Un campo por dimensión. Las dos primeras (las globales de BC) siempre a la vista; las demás, al pedirlas. */
export function DimsCampos({ dims, valor, onChange, todas }: { dims: DimInfo[]; valor?: Dims; onChange: (d: Dims | undefined) => void; todas?: boolean }) {
  const [abierto, setAbierto] = useState(false);
  if (!dims.length) return null;
  const visibles = dims.filter((d, i) => todas || abierto || i < 2 || valor?.[d.code]);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {visibles.map((d) => {
        const v = valor?.[d.code] || '';
        const ok = d.values.find((x) => x.code === v);
        return (
          <label key={d.code} className="inline-flex items-center gap-1 text-[11px] text-gray-500" title={ok ? `${d.name}: ${ok.name}` : `${d.name}. Vacío: la que BC ponga por defecto`}>
            <span className="max-w-[110px] truncate">{d.name}</span>
            <input
              list={`dim-${encodeURIComponent(d.code)}`}
              value={v}
              aria-label={d.name}
              placeholder="por defecto"
              onChange={(e) => {
                const t = e.target.value;
                const n = { ...valor, [d.code]: d.values.find((x) => x.code.toLowerCase() === t.trim().toLowerCase())?.code || t };
                if (!t) delete n[d.code];
                onChange(Object.keys(n).length ? n : undefined);
              }}
              className={`w-28 rounded-md border px-1.5 py-1 text-[11px] focus:outline-none focus:ring-2 focus:ring-indigo-500/20 ${v && !ok ? 'border-red-400 bg-red-50 text-red-800' : v ? 'border-indigo-300 bg-indigo-50 font-semibold text-indigo-900' : 'border-gray-300 bg-white'}`}
            />
          </label>
        );
      })}
      {visibles.length < dims.length && (
        <button type="button" onClick={() => setAbierto(true)} className="text-[11px] font-medium text-indigo-700 hover:underline">
          +{dims.length - visibles.length} dimensiones
        </button>
      )}
    </div>
  );
}

export function DimsDialogo({ dims, n, cerrar, aplicar }: { dims: DimInfo[]; n: number; cerrar: () => void; aplicar: (d: Dims) => void }) {
  const [valor, setValor] = useState<Dims | undefined>();
  const mal = dims.some((d) => valor?.[d.code] && !d.values.some((v) => v.code === valor[d.code]));
  return (
    <Modal
      titol={`Dimensiones de las ${n} líneas marcadas`}
      tanca={cerrar}
      textTanca="Cerrar"
      peu={
        <>
          <button type="button" className={secundario} onClick={cerrar}>
            Cancelar
          </button>
          <button type="button" className={primario} disabled={!valor || mal} onClick={() => aplicar(valor!)}>
            Aplicar a {n}
          </button>
        </>
      }
    >
      <p>Se ponen en todas las líneas marcadas, también en las de sus desgloses. Lo que dejes vacío no se cambia.</p>
      <DimsCampos dims={dims} valor={valor} onChange={setValor} todas />
      {mal && <p className="text-red-700">Hay un valor que no existe en Business Central: elígelo de la lista.</p>}
    </Modal>
  );
}

// ---------- Exportar e importar el Excel ----------

export function ExportarDialogo({ vista, nVista, nTodos, cerrar, exportar }: { vista: string; nVista: number; nTodos: number; cerrar: () => void; exportar: (formato: 'xlsx' | 'pdf', todos: boolean) => Promise<void> }) {
  const [todos, setTodos] = useState(nVista === 0);
  const [haciendo, setHaciendo] = useState<'xlsx' | 'pdf' | null>(null);
  const [error, setError] = useState('');
  const ya = async (f: 'xlsx' | 'pdf') => {
    setHaciendo(f);
    setError('');
    try {
      await exportar(f, todos);
      cerrar();
    } catch (e: any) {
      setError(e?.message || 'No se ha podido exportar');
      setHaciendo(null);
    }
  };
  return (
    <Modal
      titol="Exportar movimientos"
      tanca={cerrar}
      textTanca="Cerrar"
      peu={
        <>
          {error && <span className="mr-auto text-xs text-red-700">{error}</span>}
          <button type="button" className={secundario} disabled={!!haciendo} onClick={() => ya('pdf')}>
            {haciendo === 'pdf' ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />} PDF
          </button>
          <button type="button" className={primario} disabled={!!haciendo} onClick={() => ya('xlsx')}>
            {haciendo === 'xlsx' ? <Loader2 size={15} className="animate-spin" /> : <FileDown size={15} />} Excel
          </button>
        </>
      }
    >
      <fieldset className="space-y-1.5">
        <label className="flex items-center gap-2">
          <input type="radio" checked={!todos} disabled={!nVista} onChange={() => setTodos(false)} /> Solo los de la vista «{vista}» ({nVista})
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" checked={todos} onChange={() => setTodos(true)} /> Todos los del extracto ({nTodos})
        </label>
      </fieldset>
      <p className="text-gray-500">El Excel se puede corregir y volver a subir con «Importar Excel corregido»: solo se tienen en cuenta las columnas azules de los movimientos por registrar. El PDF es para revisar o archivar.</p>
    </Modal>
  );
}

export function ImportarDialogo({ r, fichero, cerrar, aplicar }: { r: ResultadoImport; fichero: string; cerrar: () => void; aplicar: () => void }) {
  return (
    <Modal
      titol={`Cambios de ${fichero}`}
      tanca={cerrar}
      textTanca="Cerrar"
      peu={
        <>
          <button type="button" className={secundario} onClick={cerrar}>
            Cancelar
          </button>
          <button type="button" className={primario} disabled={!r.cambios.length} onClick={aplicar}>
            {r.cambios.length === 1 ? 'Aplicar 1 cambio' : `Aplicar ${r.cambios.length} cambios`}
          </button>
        </>
      }
    >
      <p>
        <b>{r.cambios.length}</b> movimientos cambian, <b>{r.iguales}</b> quedan igual
        {r.noPendientes > 0 && <>, {r.noPendientes} no se tocan porque ya no están por registrar</>}
        {r.ajenas > 0 && <>, {r.ajenas} filas no son de este extracto</>}. Aún no se ha enviado nada a Business Central.
      </p>
      {r.errores.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
          <div className="font-semibold">Los movimientos de estas filas no se aplicarán hasta que se corrijan en el Excel:</div>
          <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-xs">
            {r.errores.map((e, i) => (
              <li key={i}>
                Fila {e.fila}: {e.texto}
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.cambios.length > 0 && (
        <table className="w-full text-xs">
          <tbody className="divide-y divide-gray-100">
            {r.cambios.slice(0, 200).map((c) => (
              <tr key={c.id} className="align-top">
                <td className="whitespace-nowrap py-1.5 pr-2 text-gray-500">{fdate(c.movimiento.date)}</td>
                <td className="py-1.5 pr-2">
                  {c.movimiento.description}
                  <div className="text-indigo-800">{c.que.join(' · ')}</div>
                </td>
                <td className="whitespace-nowrap py-1.5 text-right font-mono">{eur(c.movimiento.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {r.cambios.length > 200 && <p className="text-xs text-gray-500">… y {r.cambios.length - 200} más</p>}
    </Modal>
  );
}

// ---------- Remesa en PDF ----------

type RemesaProps = {
  fichero?: File;
  movimientoId?: string;
  movimientos: AnalyzedMovement[];
  drafts: Record<string, Draft>;
  options: PickerOptions;
  openDocs: OpenDocLite[];
  usadasSin: (movId: string) => Set<string>;
  cerrar: () => void;
  /** `pdf`: la remesa leída, para adjuntarla si luego se envía feedback de ese movimiento */
  aplicar: (movId: string, d: Draft, pdf?: File) => void;
  /** Cada PDF de remesa que se lee, para adjuntarlo al feedback del extracto */
  leido?: (pdf: File) => void;
};

export function RemesaDialogo({ fichero: inicial, movimientoId, movimientos, drafts, options, openDocs, usadasSin, cerrar, aplicar, leido }: RemesaProps) {
  const [fichero, setFichero] = useState<File | undefined>(inicial);
  const [leyendo, setLeyendo] = useState(false);
  const [error, setError] = useState('');
  const [leida, setLeida] = useState<{ remesa: Remesa; avisos: string[] } | null>(null);
  const [movId, setMovId] = useState(movimientoId || '');
  const input = useRef<HTMLInputElement>(null);
  const fijo = movimientoId ? movimientos.find((m) => m.id === movimientoId) : undefined;

  const lee = useCallback(
    async (f: File) => {
      setFichero(f);
      leido?.(f);
      setLeyendo(true);
      setError('');
      setLeida(null);
      try {
        const fd = new FormData();
        fd.append('file', f);
        if (fijo) fd.append('importe', String(Math.abs(fijo.amount)));
        const res = await fetch('/api/bank/remesa', { method: 'POST', body: fd });
        const j = await res.json().catch(() => ({ error: `No se ha podido leer el PDF (error ${res.status})` }));
        if (!res.ok || j.error) throw new Error(j.error);
        setLeida(j);
        if (!movimientoId) setMovId(movimientosDeRemesa(j.remesa, movimientos, drafts)[0]?.id || '');
      } catch (e: any) {
        setError(e?.message || 'No se ha podido leer la remesa');
      } finally {
        setLeyendo(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [movimientoId]
  );
  const empezado = useRef(false);
  useEffect(() => {
    if (inicial && !empezado.current) {
      empezado.current = true;
      lee(inicial);
    }
  }, [inicial, lee]);

  const r = leida?.remesa;
  const candidatos = useMemo(() => (r ? movimientosDeRemesa(r, movimientos, drafts) : []), [r, movimientos, drafts]);
  const otros = useMemo(() => movimientos.filter((m) => m.status === 'pendiente' && drafts[m.id] && !drafts[m.id].sent && !candidatos.includes(m)), [movimientos, drafts, candidatos]);
  const mov = movimientos.find((m) => m.id === movId);
  const signo = mov ? (mov.amount < 0 ? -1 : 1) : r?.tipo === 'pago' ? -1 : 1;
  const casadas = useMemo(() => (r ? casaRemesa(r.lineas, signo, options, openDocs, movId ? usadasSin(movId) : undefined) : []), [r, signo, options, openDocs, movId, usadasSin]);
  const faltan = r?.campos.filter((c) => !c.ok) || [];
  const objetivo = mov ? Math.abs(porEnviar(mov, drafts[mov.id])) : 0;
  const dif = mov && r ? r2(objetivo - r.suma) : 0;
  const alReves = mov && r?.tipo && (r.tipo === 'cobro') !== mov.amount > 0;
  const opcion = (m: AnalyzedMovement) => (
    <option key={m.id} value={m.id}>
      {fdate(m.date)} · {eur(m.amount)} · {m.description.slice(0, 70)}
    </option>
  );

  return (
    <Modal
      titol="Importar remesa en PDF"
      tanca={cerrar}
      textTanca="Cerrar"
      peu={
        <>
          <button type="button" className={secundario} onClick={cerrar}>
            Cancelar
          </button>
          <button
            type="button"
            className={primario}
            disabled={!mov || !casadas.length}
            onClick={() => aplicar(mov!.id, desgloseRemesa(mov!, drafts[mov!.id], casadas, fichero?.name || 'PDF'), fichero)}
          >
            {casadas.length ? `Desglosar en ${casadas.length} operaciones` : 'Desglosar'}
          </button>
        </>
      }
    >
      <input
        ref={input}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        aria-label="PDF de la remesa"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) lee(f);
          e.target.value = '';
        }}
      />
      {fijo && (
        <p>
          Movimiento del {fdate(fijo.date)} por <b>{eur(fijo.amount)} €</b>: {fijo.description}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={r ? secundario : primario} disabled={leyendo} onClick={() => input.current?.click()}>
          {leyendo ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />} {leyendo ? 'Leyendo…' : fichero ? 'Elegir otro PDF' : 'Elegir PDF'}
        </button>
        <span className="text-xs text-gray-500">{fichero?.name || 'Vale el PDF de cualquier banco: recibos, transferencias, nóminas o pagos a proveedores.'}</span>
        {fichero && !leyendo && (
          <span className="ml-auto">
            <OcrFeedbackButton
              kind="EXTRACTO"
              compact
              files={[fichero]}
              fileName={fichero.name}
              invoiceNo={mov ? `${fdate(mov.date)} · ${eur(mov.amount)}` : undefined}
              partyName={mov ? mov.description : 'Remesa (PDF)'}
              collect={() => ({ detected: { remesa: r, avisos: leida?.avisos, error: error || undefined, movimiento: mov }, form: { casadas }, result: undefined })}
            />
          </span>
        )}
      </div>
      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">{error}</div>}
      {!r && !leyendo && !error && (
        <div className="rounded-lg bg-gray-50 p-3 text-xs text-gray-600">
          <b>Campos clave que se leen siempre:</b> {CAMPOS.map((c) => c.nombre.toLowerCase()).join('; ')}. Si alguno no se puede leer, se avisa aquí.
        </div>
      )}
      {r && (
        <>
          {faltan.length > 0 && (
            <div role="alert" className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <div>
                <b>{faltan.length === 1 ? 'Hay un campo clave que no se ha leído bien' : `Hay ${faltan.length} campos clave que no se han leído bien`}.</b> Revísalo con el PDF delante y complétalo en el desglose antes de enviar.
              </div>
            </div>
          )}
          <ul className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
            {r.campos.map((c) => (
              <li key={c.id} className="flex items-start gap-1.5">
                {c.ok ? <CheckCircle2 size={14} className="mt-px shrink-0 text-emerald-600" /> : <AlertTriangle size={14} className="mt-px shrink-0 text-amber-600" />}
                <span>
                  {c.nombre}: <span className={c.ok ? 'font-semibold text-gray-900' : 'font-semibold text-amber-800'}>{c.detalle}</span>
                </span>
              </li>
            ))}
          </ul>
          {leida!.avisos.map((a) => (
            <p key={a} className="text-xs text-amber-800">
              {a}
            </p>
          ))}
          {r.metodo === 'ia' && <p className="text-xs text-amber-800">La lectura normal quedaba incompleta y se ha leído con la IA configurada en la app: revisa nombres e importes.</p>}
          {!fijo && (
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-gray-600">Movimiento del banco al que corresponde</span>
              <select value={movId} onChange={(e) => setMovId(e.target.value)} className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-xs">
                <option value="">— Elige el movimiento —</option>
                {candidatos.length > 0 && <optgroup label="Mismo importe que la remesa">{candidatos.map(opcion)}</optgroup>}
                {otros.length > 0 && <optgroup label="Otros por registrar">{otros.map(opcion)}</optgroup>}
              </select>
              {!candidatos.length && <span className="text-xs text-amber-800">Ningún movimiento por registrar tiene el importe de la remesa.</span>}
            </label>
          )}
          {alReves && <p className="text-xs font-medium text-red-700">El PDF parece de {r.tipo === 'cobro' ? 'cobros' : 'pagos'} y el movimiento elegido es {mov!.amount > 0 ? 'una entrada' : 'una salida'}: comprueba que sea el correcto.</p>}
          {mov && Math.abs(dif) >= 0.005 && (
            <p className="text-xs font-medium text-amber-800">
              El banco dice {eur(objetivo)} € y las operaciones suman {eur(r.suma)} €: la diferencia de {eur(dif)} € irá en una línea aparte, sin cuenta, para que la completes.
            </p>
          )}
          {casadas.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-gray-500">
                  <tr>
                    <th className="py-1 pr-2 font-medium">#</th>
                    <th className="py-1 pr-2 font-medium">En el PDF</th>
                    <th className="py-1 pr-2 text-right font-medium">Importe</th>
                    <th className="py-1 font-medium">En Business Central</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {casadas.map((c, i) => {
                    const nombre = (c.type === 'Vendor' ? options.vendors : options.customers).find((x) => x.no === c.no)?.name;
                    return (
                      <tr key={i} className="align-top">
                        <td className="py-1.5 pr-2 text-gray-400">{i + 1}</td>
                        <td className="py-1.5 pr-2">
                          <div className={c.linea.nombre ? 'font-medium text-gray-900' : 'font-medium text-amber-800'}>{c.linea.nombre || 'Nombre no leído'}</div>
                          <div className={c.linea.referencia ? 'text-gray-500' : 'text-amber-800'}>{c.linea.referencia || 'Referencia no leída'}</div>
                        </td>
                        <td className="whitespace-nowrap py-1.5 pr-2 text-right font-mono">{eur(c.linea.importe)}</td>
                        <td className="py-1.5">
                          {c.no ? (
                            <div>
                              {TYPE_LABEL[c.type]} {c.no} {nombre}
                              {c.doc && (
                                <span className="font-medium text-indigo-800">
                                  {' '}
                                  · liquida {DOC_LABEL(c.doc.documentType).toLowerCase()} {c.doc.documentNo}
                                </span>
                              )}
                            </div>
                          ) : null}
                          <div className={c.segura ? 'text-emerald-700' : 'text-amber-800'}>{c.como}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
