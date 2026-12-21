'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookCheck,
  Brain,
  CheckCheck,
  CheckCircle2,
  FileDown,
  FileSpreadsheet,
  FileText,
  Landmark,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Tags,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { useCompany } from '@/contexts/CompanyContext';
import { SIN_BC } from '@/lib/memoria/sin-bc';
import { CounterpartPicker, TYPE_LABEL, type CounterType, type PickerOptions } from '@/components/CounterpartPicker';
import type { AnalyzedMovement, Suggestion } from '@/lib/bank/engine';
import OcrFeedbackButton from '@/components/OcrFeedbackButton';
import {
  DOC_LABEL,
  LIQUIDABLE,
  dimsMal,
  docKey,
  draftFrom,
  eur,
  exactDoc,
  fdate,
  fmtInputAmt,
  newSplitId,
  parseSplitAmt,
  porEnviar,
  r2,
  recuperaDrafts,
  type DimInfo,
  type Dims,
  type Draft,
  type OpenDocLite,
  type SentLineResult,
  type SplitLine,
} from '@/lib/bank/extracto';
import { cabeceraMovimientos, filasPdf, leeMovimientos, movimientosXlsx, type ResultadoImport } from '@/lib/bank/excel-movimientos';
import { DimsCampos, DimsDialogo, DimsListas, ExportarDialogo, ImportarDialogo, RemesaDialogo } from './dialogos';

type BankAccount = { number: string; name: string; iban: string; currencyCode: string; entries?: number; lastDate?: string };
type Journal = { id: string; code: string; name: string; kind?: 'general' | 'payment'; templateName?: string; balAccountType?: string; balAccountNumber?: string };

type Analysis = {
  company: string;
  bank: BankAccount;
  iban?: string;
  period: { from: string; to: string };
  files: Array<{ name: string; rows: number; error?: string }>;
  duplicatesRemoved: number;
  warnings: string[];
  counts: { total: number; registrado: number; en_diario: number; pendiente: number; cerrado?: number };
  learning: {
    historyCount: number;
    withCounter: number;
    from: string;
    fetchedAt: string;
    rules: number;
    rulesConfirmed: number;
    pairs: number;
    openDocs: number;
    vendors: number;
    customers: number;
    learnFrom?: string;
    foreignCount?: number;
  };
  movements: AnalyzedMovement[];
  bcOnly: Array<{ entryNo: number; date: string; documentNo: string; description: string; amount: number }>;
  openDocs: OpenDocLite[];
  options: PickerOptions;
};

type Guardada = { rev: string; savedAt: string; by?: string; files: string[]; resumen: { desde: string; hasta: string; total: number; pendientes: number; tocados: number } };
type EstadoGuardado = { drafts: Record<string, Draft>; journalId?: string; learnFrom?: string; filter?: Filter };
// Lo que se sabe de la conciliación guardada de una cuenta mientras está en pantalla
type Sesion = { rev: string; conFicheros: boolean; forzar: boolean; ultimo: string; sinCambios: boolean };
type Trabajo = { s: Sesion; company: string; bankNo: string; estado: string; resumen: Guardada['resumen']; files: File[] };
const nuevaSesion = (): Sesion => ({ rev: '', conFicheros: true, forzar: false, ultimo: '', sinCambios: false });

const hora = (iso: string) => new Date(iso).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function descarga(blob: Blob, nombre: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
// Filas del Excel que exporta esta pantalla (null si el fichero es otra cosa)
async function filasExcelPropio(f: File): Promise<unknown[][] | null> {
  if (!/\.xls[xm]?$/i.test(f.name)) return null;
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
  for (const n of wb.SheetNames) {
    const filas = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[n], { header: 1, defval: '', raw: true, blankrows: true });
    if (cabeceraMovimientos(filas) >= 0) return filas;
  }
  return null;
}

type Filter = 'pendiente' | 'registrado' | 'en_diario' | 'cerrado' | 'todos';

const CONF_STYLE: Record<Suggestion['confidence'], string> = {
  alta: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  media: 'bg-amber-50 text-amber-700 border-amber-200',
  baja: 'bg-gray-100 text-gray-600 border-gray-200',
};

export default function ExtractosPage() {
  const { selectedCompany, companies } = useCompany();
  const fileRef = useRef<HTMLInputElement>(null);
  // Otra empresa de la que aprender (se recuerda por empresa en este navegador)
  const [learnFrom, setLearnFromState] = useState('');
  useEffect(() => {
    try {
      setLearnFromState(localStorage.getItem(`bank_learn_from:${selectedCompany}`) || '');
    } catch {
      setLearnFromState('');
    }
  }, [selectedCompany]);
  const setLearnFrom = (v: string) => {
    setLearnFromState(v);
    try {
      if (v) localStorage.setItem(`bank_learn_from:${selectedCompany}`, v);
      else localStorage.removeItem(`bank_learn_from:${selectedCompany}`);
    } catch {}
  };
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [banks, setBanks] = useState<BankAccount[]>([]);
  const [journals, setJournals] = useState<Journal[]>([]);
  const [bankNo, setBankNo] = useState('');
  const [journalId, setJournalId] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<Analysis | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [filter, setFilter] = useState<Filter>('pendiente');
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);
  const [sendMsg, setSendMsg] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [dims, setDims] = useState<DimInfo[]>([]);
  const [dialogo, setDialogo] = useState<'exportar' | 'dimensiones' | null>(null);
  const [remesa, setRemesa] = useState<{ fichero?: File; movId?: string } | null>(null);
  // PDF de remesa aplicado a cada movimiento: va con el feedback de ese movimiento
  const [remesaPdf, setRemesaPdf] = useState<Record<string, File>>({});
  // Último PDF de remesa leído (aunque no se haya aplicado): también va con el feedback
  const [ultimaRemesa, setUltimaRemesa] = useState<File | null>(null);
  const [importado, setImportado] = useState<{ r: ResultadoImport; fichero: string } | null>(null);
  const excelRef = useRef<HTMLInputElement>(null);
  const cierraDialogo = useCallback(() => setDialogo(null), []);
  const cierraRemesa = useCallback(() => setRemesa(null), []);
  const cierraImportado = useCallback(() => setImportado(null), []);

  // Conciliación en curso: la guardada en el servidor para esta empresa y cuenta, y cómo va el guardado
  const [wip, setWip] = useState<Guardada | null>(null);
  const [guardado, setGuardado] = useState<{ estado: 'guardando' | 'ok' | 'error' | 'conflicto'; texto?: string; otra?: Guardada } | null>(null);
  const sesion = useRef<Sesion>(nuevaSesion());
  const pendiente = useRef<Trabajo | null>(null);
  const reloj = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enCurso = useRef(false);

  const noBc = !selectedCompany || selectedCompany === SIN_BC;
  const selectedJournal = useMemo(() => journals.find((j) => j.id === journalId), [journals, journalId]);
  const generalJournals = useMemo(() => journals.filter((j) => j.kind !== 'payment'), [journals]);
  const paymentJournals = useMemo(() => journals.filter((j) => j.kind === 'payment'), [journals]);

  // Sección (batch) del banco elegido: prioriza la del diario general con ese banco (o la del diario de pagos si no hay)
  const bankBatch = useMemo(
    () =>
      generalJournals.find((j) => j.balAccountType === 'Bank Account' && j.balAccountNumber === bankNo) ||
      generalJournals.find((j) => j.code.toUpperCase() === bankNo.toUpperCase()) ||
      paymentJournals.find((j) => j.balAccountType === 'Bank Account' && j.balAccountNumber === bankNo) ||
      paymentJournals.find((j) => j.code.toUpperCase() === bankNo.toUpperCase()),
    [generalJournals, paymentJournals, bankNo]
  );
  useEffect(() => {
    if (bankBatch) setJournalId(bankBatch.id);
  }, [bankBatch]);
  const [creatingBatch, setCreatingBatch] = useState(false);
  const createBatch = async () => {
    if (!bankNo || !confirm(`Se creará en Business Central la sección «${bankNo.toUpperCase()}» del diario general, con el banco ${bankNo} como contrapartida. ¿Continuar?`)) return;
    setCreatingBatch(true);
    try {
      const res = await fetch('/api/bank/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company: selectedCompany, bankNo }),
      });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || 'No se pudo crear la sección');
      setJournals((js) => (js.some((x) => x.id === j.journal.id) ? js : [...js, j.journal]));
      setJournalId(j.journal.id);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCreatingBatch(false);
    }
  };

  // ---------- Guardado de la conciliación en curso ----------

  const guarda = useCallback(async () => {
    if (reloj.current) clearTimeout(reloj.current);
    reloj.current = null;
    const t = pendiente.current;
    if (!t || enCurso.current) return;
    pendiente.current = null;
    enCurso.current = true;
    // Si ya se ha cambiado de cuenta se guarda igual, pero sin tocar lo que hay en pantalla
    const muestra = (g: typeof guardado, w?: Guardada) => {
      if (sesion.current !== t.s) return;
      setGuardado(g);
      if (w) setWip(w);
    };
    muestra({ estado: 'guardando' });
    const envia = async (ficheros: boolean) => {
      const fd = new FormData();
      fd.append('company', t.company);
      fd.append('bankNo', t.bankNo);
      fd.append('rev', t.s.rev);
      if (t.s.forzar) fd.append('forzar', 'true');
      fd.append('estado', t.estado);
      fd.append('resumen', JSON.stringify(t.resumen));
      if (ficheros) for (const f of t.files) fd.append('files', f);
      const res = await fetch('/api/bank/wip', { method: 'POST', body: fd });
      return res.json().catch(() => ({ error: `error ${res.status}` }));
    };
    try {
      let j = await envia(t.s.conFicheros);
      if (j.faltanFicheros) j = await envia(true);
      if (j.conflicto) {
        pendiente.current = pendiente.current || t;
        muestra({ estado: 'conflicto', otra: j.conflicto });
        return;
      }
      if (j.error || !j.wip) throw new Error(j.error || 'No se ha podido guardar');
      t.s.rev = j.wip.rev;
      t.s.conFicheros = false;
      t.s.forzar = false;
      t.s.ultimo = t.estado;
      muestra({ estado: 'ok' }, j.wip);
    } catch (e: any) {
      // Se queda pendiente: se reintenta con el siguiente cambio o con el botón
      pendiente.current = pendiente.current || t;
      muestra({ estado: 'error', texto: e?.message });
      return;
    } finally {
      enCurso.current = false;
    }
    if (pendiente.current) guarda();
  }, []);

  // Cada cambio se guarda solo, un segundo después del último
  useEffect(() => {
    if (!data || !files.length) return;
    const s = sesion.current;
    const tocados = Object.fromEntries(Object.entries(drafts).filter(([, d]) => d.editado || d.sent || d.enviado));
    const estado = JSON.stringify({ drafts: tocados, journalId, learnFrom, filter } satisfies EstadoGuardado);
    if (s.sinCambios) {
      // Recién recuperada: no se vuelve a guardar hasta que se toque algo
      s.sinCambios = false;
      s.ultimo = estado;
    }
    if (estado === s.ultimo && !s.conFicheros) return;
    pendiente.current = {
      s,
      company: data.company,
      bankNo: data.bank.number,
      estado,
      files,
      resumen: { desde: data.period.from, hasta: data.period.to, total: data.counts.total, pendientes: data.movements.filter((m) => m.status === 'pendiente' && !drafts[m.id]?.sent).length, tocados: Object.keys(tocados).length },
    };
    if (guardado?.estado === 'conflicto') return;
    if (reloj.current) clearTimeout(reloj.current);
    reloj.current = setTimeout(guarda, 1000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, drafts, journalId, learnFrom, filter, files, guarda]);

  // Al cambiar de cuenta, de empresa o de pantalla se guarda lo que estuviera esperando
  useEffect(
    () => () => {
      if (pendiente.current) guarda();
    },
    [selectedCompany, bankNo, guarda]
  );
  useEffect(() => {
    const avisa = (e: BeforeUnloadEvent) => {
      if (pendiente.current || enCurso.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', avisa);
    return () => window.removeEventListener('beforeunload', avisa);
  }, []);

  // ¿Hay una conciliación guardada para esta cuenta?
  const wipUrl = (extra = '') => `/api/bank/wip?company=${encodeURIComponent(selectedCompany)}&bankNo=${encodeURIComponent(bankNo)}${extra}`;
  useEffect(() => {
    sesion.current = nuevaSesion();
    setWip(null);
    setGuardado(null);
    if (noBc || !bankNo) return;
    let alive = true;
    fetch(wipUrl())
      .then((r) => r.json())
      .then((j) => alive && setWip((w) => w || j.wip || null))
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCompany, bankNo, noBc]);

  const continua = async () => {
    setAnalyzing(true);
    setError('');
    try {
      const res = await fetch(wipUrl('&full=1'));
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || 'No se ha podido leer la conciliación guardada');
      if (!j.wip) throw new Error('La conciliación guardada ya no existe.');
      const e = j.estado as EstadoGuardado;
      const list = (j.files as Array<{ name: string; type: string; data: string }>).map((f) => new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      const jid = journals.some((x) => x.id === e.journalId) ? e.journalId! : journalId;
      pendiente.current = null;
      setData(null);
      setGuardado(null);
      setWip(j.wip);
      sesion.current = { ...nuevaSesion(), rev: j.wip.rev, conFicheros: false };
      lastLearnFrom.current = e.learnFrom || '';
      setLearnFrom(e.learnFrom || '');
      setJournalId(jid);
      setFiles(list);
      await analyze(list, { guardados: e.drafts, journalId: jid, learnFrom: e.learnFrom || '', filter: e.filter, recuperada: true });
    } catch (e: any) {
      setError(e.message);
      setAnalyzing(false);
    }
  };

  const borraGuardada = async () => {
    if (!confirm('Se borrará lo elegido en esta conciliación (los extractos y las cuentas puestas a mano). Lo que ya está en Business Central no cambia. ¿Empezar de nuevo?')) return;
    if (reloj.current) clearTimeout(reloj.current);
    pendiente.current = null;
    try {
      const res = await fetch(wipUrl(), { method: 'DELETE' });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error);
      sesion.current = nuevaSesion();
      setWip(null);
      setGuardado(null);
      setData(null);
      setDrafts({});
      setFiles([]);
      setSendMsg('');
    } catch (e: any) {
      setError(e?.message || 'No se ha podido borrar la conciliación guardada');
    }
  };

  // Dimensiones de la empresa (las que tienen valores)
  useEffect(() => {
    setDims([]);
    if (noBc) return;
    let alive = true;
    fetch(`/api/dimensions?company=${encodeURIComponent(selectedCompany)}`)
      .then((r) => r.json())
      .then((j) => alive && setDims((j.dimensions || []).filter((d: DimInfo) => d.values?.length)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [selectedCompany, noBc]);

  // Cuentas bancarias y diarios de la empresa activa
  useEffect(() => {
    setBanks([]);
    setJournals([]);
    setBankNo('');
    setData(null);
    setDrafts({});
    setFiles([]);
    setSetupError('');
    if (noBc) return;
    let alive = true;
    setSetupLoading(true);
    fetch(`/api/bank/setup?company=${encodeURIComponent(selectedCompany)}`)
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j.error) throw new Error(j.error);
        setBanks(j.bankAccounts || []);
        setJournals(j.journals || []);
        setJournalId(j.defaultJournalId || '');
        // Se preselecciona si solo hay una cuenta, o solo una con movimientos en BC
        const list: BankAccount[] = j.bankAccounts || [];
        const used = list.filter((b) => (b.entries ?? 1) > 0);
        if (list.length === 1) setBankNo(list[0].number);
        else if (used.length === 1) setBankNo(used[0].number);
      })
      .catch((e) => alive && setSetupError(e.message || 'No se pudo conectar con BC'))
      .finally(() => alive && setSetupLoading(false));
    return () => {
      alive = false;
    };
  }, [selectedCompany, noBc]);

  const analyze = async (list: File[], o: { refresh?: boolean; guardados?: Record<string, Draft>; journalId?: string; learnFrom?: string; filter?: Filter; recuperada?: boolean } = {}) => {
    const jid = o.journalId ?? journalId;
    const jnl = journals.find((j) => j.id === jid);
    const lf = o.learnFrom ?? learnFrom;
    if (!bankNo || !list.length) return;
    setAnalyzing(true);
    setError('');
    setSendMsg('');
    try {
      const fd = new FormData();
      fd.append('company', selectedCompany);
      fd.append('bankNo', bankNo);
      fd.append('journalId', jid);
      if (jnl?.kind) fd.append('journalKind', jnl.kind);
      if (jnl?.templateName) fd.append('journalTemplateName', jnl.templateName);
      if (jnl?.code) fd.append('journalBatchCode', jnl.code);
      if (lf) fd.append('learnFrom', lf);
      if (o.refresh) fd.append('refresh', 'true');
      for (const f of list) fd.append('files', f);
      const res = await fetch('/api/bank/analyze', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || 'Error analizando el extracto');
      const a = j as Analysis;
      if (o.recuperada) sesion.current.sinCambios = true;
      setData(a);
      const d: Record<string, Draft> = {};
      for (const m of a.movements) if (m.status === 'pendiente') d[m.id] = draftFrom(m, bankNo, a.options);
      // Lo que ya se había elegido se conserva al volver a leer de BC o al recuperar la conciliación
      setDrafts(recuperaDrafts(a.movements, d, o.guardados || (data ? drafts : {}), a.openDocs || []));
      setFilter(o.filter || (a.counts.pendiente ? 'pendiente' : 'todos'));
    } catch (e: any) {
      setError(e.message);
      setData(null);
    } finally {
      setAnalyzing(false);
    }
  };

  // Si se cambia la empresa de la que aprender con un extracto ya cargado, se vuelve a analizar
  const lastLearnFrom = useRef(learnFrom);
  useEffect(() => {
    if (lastLearnFrom.current === learnFrom) return;
    lastLearnFrom.current = learnFrom;
    if (data && files.length && !analyzing) analyze(files);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [learnFrom]);

  const abreExcel = (filas: unknown[][], f: File) => {
    try {
      if (!data) throw new Error(wip ? 'Este Excel es el que se exporta desde aquí: pulsa antes «Continuar» en la conciliación guardada y vuelve a subirlo.' : 'Este Excel es el que se exporta desde aquí: importa antes el extracto del banco y vuelve a subirlo.');
      setImportado({ r: leeMovimientos(filas, { empresa: data.company, banco: data.bank.number, movimientos: data.movements, drafts, options: data.options, openDocs: data.openDocs || [], dims }), fichero: f.name });
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
  };
  const onExcel = async (f?: File) => {
    if (!f) return;
    const filas = await filasExcelPropio(f).catch(() => null);
    if (filas) abreExcel(filas, f);
    else setError(`«${f.name}» no es el Excel que se exporta desde esta pantalla: no tiene la columna «Id (no tocar)».`);
  };

  const onFiles = async (fl: FileList | File[] | null) => {
    // Copia: el campo de fichero se vacía al terminar el evento
    fl = Array.from(fl || []);
    const pdf = fl.find((f) => /\.pdf$/i.test(f.name));
    if (pdf) {
      if (data) setRemesa({ fichero: pdf });
      else setError('Los PDF de remesas se importan después del extracto: súbelo primero y luego pulsa «Importar remesa (PDF)».');
      return;
    }
    const list = Array.from(fl || []).filter((f) => /\.(xlsx?|csv|txt|n43|c43|q43|aeb)$/i.test(f.name));
    if (!list.length) {
      setError('Sube ficheros Excel (.xls, .xlsx), CSV o Norma 43.');
      return;
    }
    if (list.length === 1) {
      const filas = await filasExcelPropio(list[0]).catch(() => null);
      if (filas) return abreExcel(filas, list[0]);
    }
    let guardados: Record<string, Draft> | undefined;
    const tocados = data ? Object.values(drafts).filter((d) => d.editado && !d.sent).length : 0;
    if (data ? tocados > 0 : wip) {
      const que = data ? `${tocados} movimiento(s) ya revisados` : `una conciliación guardada el ${hora(wip!.savedAt)} (${wip!.files.join(', ')})`;
      if (!confirm(`Hay ${que} en esta cuenta. El nuevo extracto la sustituirá: solo se conserva lo elegido en los movimientos que también estén en él. ¿Continuar?`)) return;
      if (!data) guardados = (await fetch(wipUrl('&full=estado')).then((r) => r.json()).catch(() => null))?.estado?.drafts;
    }
    const s = sesion.current;
    if (!data && wip) s.rev = wip.rev;
    s.conFicheros = true;
    setFiles(list);
    analyze(list, { guardados });
  };

  const shown = useMemo(() => {
    if (!data) return [];
    return filter === 'todos' ? data.movements : data.movements.filter((m) => m.status === filter);
  }, [data, filter]);

  const toSend = useMemo(
    () => (data ? data.movements.filter((m) => m.status === 'pendiente' && drafts[m.id]?.selected && !drafts[m.id]?.sent) : []),
    [data, drafts]
  );

  const totalLinesToSend = useMemo(
    () => toSend.reduce((sum, m) => sum + (drafts[m.id]?.splits?.length || 1), 0),
    [toSend, drafts]
  );

  const missing = toSend.filter((m) => {
    const d = drafts[m.id];
    if (!d) return true;
    if (d.splits && d.splits.length > 0) {
      return d.splits.some((sp) => !sp.no || !sp.documentNo || Math.abs(parseSplitAmt(sp.amount)) < 0.005 || dimsMal(sp.dims, dims).length > 0);
    }
    return !d.no || !d.documentNo || dimsMal(d.dims, dims).length > 0;
  });

  const unbalanced = toSend.filter((m) => {
    const d = drafts[m.id];
    if (!d?.splits?.length) return false;
    const sum = d.splits.reduce((acc, sp) => acc + parseSplitAmt(sp.amount), 0);
    return Math.abs(sum - porEnviar(m, d)) >= 0.005;
  });

  // Detectar si varias líneas marcadas para enviar liquidan la misma factura superando su importe pendiente
  const duplicateApplies = useMemo(() => {
    const dups = new Set<string>();
    if (!data) return dups;
    const remByKey = new Map<string, number>();
    for (const d of data.openDocs || []) {
      remByKey.set(docKey(d.partyType, d.partyNo, d), Math.abs(d.remaining));
    }
    const groups = new Map<string, Array<{ ownerId: string; absAmt: number }>>();
    for (const m of toSend) {
      const dr = drafts[m.id];
      if (!dr) continue;
      if (dr.splits && dr.splits.length > 0) {
        for (const sp of dr.splits) {
          if (!sp.appliesTo || !sp.no) continue;
          const k = `${sp.type}|${sp.no}|${sp.appliesTo.documentType}|${sp.appliesTo.documentNo}`;
          const list = groups.get(k) || [];
          list.push({ ownerId: `${m.id}::${sp.id}`, absAmt: Math.abs(parseSplitAmt(sp.amount)) });
          groups.set(k, list);
        }
      } else if (dr.appliesTo && dr.no) {
        const k = `${dr.type}|${dr.no}|${dr.appliesTo.documentType}|${dr.appliesTo.documentNo}`;
        const list = groups.get(k) || [];
        list.push({ ownerId: m.id, absAmt: Math.abs(m.amount) });
        groups.set(k, list);
      }
    }
    for (const [k, list] of groups) {
      if (list.length < 2) continue;
      const total = list.reduce((s, x) => s + x.absAmt, 0);
      const rem = remByKey.get(k);
      if (rem == null || total > rem + 0.005) {
        for (const x of list) dups.add(x.ownerId);
      }
    }
    return dups;
  }, [data, toSend, drafts]);

  // Facturas ya elegidas en otras líneas pendientes (para avisar y no repetir al elegir contrapartida)
  const usedDocOwners = useMemo(() => {
    const map = new Map<string, Set<string>>();
    if (!data) return map;
    for (const m of data.movements) {
      if (m.status !== 'pendiente') continue;
      const dr = drafts[m.id];
      if (!dr) continue;
      if (dr.splits && dr.splits.length > 0) {
        for (const sp of dr.splits) {
          if (!sp.appliesTo || !sp.no) continue;
          const k = `${sp.type}|${sp.no}|${sp.appliesTo.documentType}|${sp.appliesTo.documentNo}`;
          if (!map.has(k)) map.set(k, new Set());
          map.get(k)!.add(`${m.id}::${sp.id}`);
        }
      } else if (dr.appliesTo && dr.no) {
        const k = `${dr.type}|${dr.no}|${dr.appliesTo.documentType}|${dr.appliesTo.documentNo}`;
        if (!map.has(k)) map.set(k, new Set());
        map.get(k)!.add(m.id);
      }
    }
    return map;
  }, [data, drafts]);

  // Al cambiar la cuenta de un movimiento que se anula con otro, el otro va a la misma cuenta
  const patch = (id: string, p: Partial<Draft>) =>
    setDrafts((d) => {
      const next: Record<string, Draft> = { ...d, [id]: { ...d[id], aviso: undefined, ...p, editado: true } };
      const partner = data?.movements.find((x) => x.id === id)?.offsetWith;
      if (partner && next[partner] && !next[partner].sent && (p.type !== undefined || p.no !== undefined)) {
        next[partner] = { ...next[partner], type: next[id].type, no: next[id].no, appliesTo: undefined, editado: true };
      }
      return next;
    });

  // Facturas elegidas en los demás movimientos
  const usadasSin = useCallback((movId: string) => new Set([...usedDocOwners].filter(([, o]) => [...o].some((x) => x !== movId && !x.startsWith(`${movId}::`))).map(([k]) => k)), [usedDocOwners]);

  const exporta = async (formato: 'xlsx' | 'pdf', todos: boolean) => {
    if (!data) return;
    const movimientos = todos ? data.movements : shown;
    const x = { empresa: data.company, banco: data.bank.number, movimientos, drafts, options: data.options, openDocs: data.openDocs || [], dims };
    const nombre = `Movimientos_${data.bank.number}_${data.period.from}_${data.period.to}`.replace(/[^\w.-]+/g, '_');
    if (formato === 'xlsx') return descarga(new Blob([movimientosXlsx(x) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${nombre}.xlsx`);
    const suma = (f: (n: number) => boolean) => r2(movimientos.filter((m) => f(m.amount)).reduce((a, m) => a + m.amount, 0));
    const res = await fetch('/api/bank/pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        empresa: data.company,
        banco: `${data.bank.number} ${data.bank.name || ''}`.trim(),
        periodo: `${fdate(data.period.from)} – ${fdate(data.period.to)}`,
        vista: VISTA[todos ? 'todos' : filter],
        filas: filasPdf(x),
        totales: { n: movimientos.length, entradas: suma((n) => n > 0), salidas: suma((n) => n < 0) },
      }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'No se ha podido generar el PDF');
    descarga(await res.blob(), `${nombre}.pdf`);
  };

  const aplicaExcel = () => {
    if (!importado) return;
    const { cambios, errores } = importado.r;
    setDrafts((d) => ({ ...d, ...Object.fromEntries(cambios.map((c) => [c.id, c.draft])) }));
    setImportado(null);
    setSendMsg(`${cambios.length} movimiento(s) cambiados con el Excel${errores.length ? `; ${errores.length} error(es) sin aplicar` : ''}. Revísalos y envíalos al diario.`);
  };

  const aplicaDims = (v: Dims) => {
    const ids = new Set(toSend.map((m) => m.id));
    setDrafts((d) =>
      Object.fromEntries(Object.entries(d).map(([id, x]) => [id, ids.has(id) ? { ...x, dims: { ...x.dims, ...v }, splits: x.splits?.map((sp) => ({ ...sp, dims: { ...sp.dims, ...v } })), editado: true } : x]))
    );
    setDialogo(null);
  };

  // Feedback por movimiento: ese movimiento (y su pareja si se anula con otro), con lo que propuso la app
  // y cómo está la fila en pantalla, más el resumen del extracto. Se calcula solo al enviar.
  const feedbackName = files.map((f) => f.name).join(', ') || data?.files.map((f) => f.name).join(', ') || 'Extracto';
  const feedbackFor = (m?: AnalyzedMovement) => () => {
    const sug = (s?: Suggestion) => (s ? { counter: s.counter, description: s.description, confidence: s.confidence, reason: s.reason, appliesTo: s.appliesTo } : undefined);
    const compact = (x: AnalyzedMovement) => ({
      id: x.id, date: x.date, valueDate: x.valueDate, description: x.description, amount: x.amount, balance: x.balance, sourceFile: x.sourceFile,
      status: x.status, match: x.match, suggestion: sug(x.suggestion),
      alternatives: x.alternatives?.slice(0, 3).map((a) => ({ counter: a.counter, confidence: a.confidence, reason: a.reason })),
      note: x.note, offsetWith: x.offsetWith,
    });
    const draftOf = (id: string) => {
      const d = drafts[id];
      return d ? { selected: d.selected, type: d.type, no: d.no, description: d.description, documentNo: d.documentNo, appliesTo: d.appliesTo, dims: d.dims, splits: d.splits, sent: d.sent, error: d.error } : undefined;
    };
    const result = { sendMsg: sendMsg || undefined, journal: journals.find((j) => j.id === journalId)?.code, error: error || undefined };
    if (!data) return { detected: { error, bankNo, files: files.map((f) => f.name) }, result };
    const partner = m?.offsetWith ? data.movements.find((x) => x.id === m.offsetWith) : undefined;
    const movs = m ? [m, ...(partner ? [partner] : [])] : [];
    return {
      detected: {
        movementId: m?.id,
        bank: data.bank, iban: data.iban, period: data.period, files: data.files, duplicatesRemoved: data.duplicatesRemoved,
        warnings: data.warnings, counts: data.counts, learning: data.learning,
        movements: movs.map(compact),
      },
      form: Object.fromEntries(movs.map((x) => [x.id, draftOf(x.id)]).filter(([, d]) => d)),
      result,
    };
  };
  const feedbackButton = (m: AnalyzedMovement) => (
    <OcrFeedbackButton
      kind="EXTRACTO"
      compact
      files={[...files, ...[remesaPdf[m.id] ?? ultimaRemesa].filter((f): f is File => Boolean(f))]}
      fileName={feedbackName}
      invoiceNo={`${fdate(m.date)} · ${eur(m.amount)}`}
      partyNo={data?.bank?.number}
      partyName={m.description}
      collect={feedbackFor(m)}
    />
  );

  const send = async () => {
    if (!data || !toSend.length || missing.length || unbalanced.length) return;
    const journal = journals.find((j) => j.id === journalId);
    const journalLabel = journal?.kind === 'payment' ? `Diario de pagos (${journal.code})` : `diario ${journal?.code || ''}`;
    if (!confirm(`Se crearán ${totalLinesToSend} línea(s) en el ${journalLabel} de ${data.company}, sin registrar. ¿Continuar?`)) return;
    setSending(true);
    setSendMsg('');
    try {
      const lines = toSend.flatMap((m) => {
        const d = drafts[m.id];
        if (d.splits && d.splits.length > 0) {
          return d.splits.map((sp) => ({
            movementId: m.id,
            splitId: sp.id,
            isSplit: true,
            bankText: m.description,
            date: m.date,
            documentNo: sp.documentNo,
            description: sp.description,
            bankAmount: parseSplitAmt(sp.amount),
            counter: { type: sp.type, no: sp.no },
            appliesTo: sp.appliesTo,
            dims: sp.dims,
          }));
        }
        return [
          {
            movementId: m.id,
            bankText: m.description,
            date: m.date,
            documentNo: d.documentNo,
            description: d.description,
            bankAmount: m.amount,
            counter: { type: d.type, no: d.no },
            appliesTo: d.appliesTo,
            dims: d.dims,
          },
        ];
      });
      // Por tandas: una remesa puede tener cientos de líneas y cada una son varias llamadas a BC
      const TANDA = 20;
      const j = { ok: 0, failed: 0, results: [] as Array<{ movementId: string; splitId?: string; ok: boolean; error?: string; warning?: string }> };
      for (let i = 0; i < lines.length; i += TANDA) {
        const tanda = lines.slice(i, i + TANDA);
        try {
          const res = await fetch('/api/bank/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              company: selectedCompany,
              bankNo,
              journalId,
              journalMeta: journal ? { kind: journal.kind, templateName: journal.templateName, batchCode: journal.code } : undefined,
              lines: tanda,
            }),
          });
          const p = await res.json();
          if (!res.ok || p.error) throw new Error(p.error || 'Error enviando');
          j.ok += p.ok;
          j.failed += p.failed;
          j.results.push(...p.results);
        } catch (e: any) {
          if (!i) throw e;
          // Lo enviado antes ya está en el diario: solo quedan con error esta tanda y las siguientes
          const error = `${e.message}. Comprueba en el diario si llegó a crearse antes de reenviarla.`;
          const resto = lines.slice(i).map((l, k) => ({ movementId: l.movementId, splitId: (l as { splitId?: string }).splitId, ok: false, error: k < TANDA ? error : 'No se ha llegado a enviar.' }));
          j.failed += resto.length;
          j.results.push(...resto);
          break;
        }
        if (lines.length > TANDA) setSendMsg(`Enviando… ${Math.min(i + TANDA, lines.length)} de ${lines.length} líneas`);
      }
      setDrafts((prev) => {
        const next = { ...prev };
        type SendRes = {
          movementId: string;
          splitId?: string;
          ok: boolean;
          lineNumber?: number;
          documentType?: string;
          appliedDocType?: string;
          appliedDocNo?: string;
          error?: string;
          warning?: string;
        };
        const byMov = new Map<string, SendRes[]>();
        for (const r of j.results as SendRes[]) {
          if (!byMov.has(r.movementId)) byMov.set(r.movementId, []);
          byMov.get(r.movementId)!.push(r);
        }
        for (const [movId, resList] of byMov) {
          const cur = next[movId];
          if (!cur) continue;
          const errs = resList.filter((r) => !r.ok);
          const oks = resList.filter((r) => r.ok);
          if (errs.length === 0 && oks.length > 0) {
            if (cur.splits && cur.splits.length > 0) {
              const sentLines: SentLineResult[] = oks.map((r) => {
                const sp = cur.splits!.find((x) => x.id === r.splitId);
                return {
                  lineNumber: r.lineNumber,
                  type: sp?.type,
                  no: sp?.no,
                  amount: sp ? parseSplitAmt(sp.amount) : undefined,
                  documentType: r.documentType,
                  appliedDocType: r.appliedDocType,
                  appliedDocNo: r.appliedDocNo,
                  warning: r.warning,
                };
              });
              next[movId] = {
                ...cur,
                sent: {
                  lineNumber: sentLines[0]?.lineNumber,
                  warning: sentLines.map((x) => x.warning).filter(Boolean).join(' · ') || undefined,
                  lines: sentLines,
                },
                error: undefined,
                selected: false,
              };
            } else {
              const r = oks[0];
              next[movId] = {
                ...cur,
                sent: {
                  lineNumber: r.lineNumber,
                  documentType: r.documentType,
                  appliedDocType: r.appliedDocType,
                  appliedDocNo: r.appliedDocNo,
                  warning: r.warning,
                },
                error: undefined,
                selected: false,
              };
            }
          } else {
            const okSplitIds = new Set(oks.map((r) => r.splitId).filter(Boolean));
            const remainingSplits = cur.splits && okSplitIds.size ? cur.splits.filter((sp) => !okSplitIds.has(sp.id)) : cur.splits;
            const errMsg = errs.map((e) => e.error).filter(Boolean).join(' · ');
            next[movId] = {
              ...cur,
              splits: remainingSplits,
              enviado: okSplitIds.size ? r2((cur.enviado || 0) + (cur.splits || []).filter((sp) => okSplitIds.has(sp.id)).reduce((a, sp) => a + parseSplitAmt(sp.amount), 0)) : cur.enviado,
              error: oks.length > 0 ? `${oks.length} línea(s) creada(s) en BC, pero fallaron ${errs.length}: ${errMsg}` : errMsg,
            };
          }
        }
        return next;
      });
      const warnCount = (j.results as Array<{ warning?: string }>).filter((r) => r.warning).length;
      setSendMsg(
        j.failed
          ? `${j.ok} línea(s) creadas y ${j.failed} con error (revisa las marcadas en rojo).`
          : warnCount
            ? `${j.ok} línea(s) creadas en el ${journalLabel}, pero ${warnCount} tienen aviso de liquidación (revisa las marcas en ámbar).`
            : `${j.ok} línea(s) creadas en el ${journalLabel}. Revísalas y regístralas en Business Central.`
      );
    } catch (e: any) {
      setSendMsg(e.message);
    } finally {
      setSending(false);
    }
  };

  // Marca una o varias líneas como cuadradas/cerradas (salen de «Por registrar» sin enviarse a BC) o las reabre
  const closeMovements = async (list: AnalyzedMovement[], action: 'close' | 'reopen' | 'reject') => {
    if (!data || !list.length || closing) return;
    setClosing(true);
    setSendMsg('');
    try {
      const res = await fetch('/api/bank/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company: selectedCompany,
          bankNo,
          action,
          movements: list.map((m) => ({
            id: m.id,
            date: m.date,
            amount: m.amount,
            description: m.description,
            ...(action === 'reject' ? { entryNos: m.match?.entryNos || (m.match?.entryNo ? [m.match.entryNo] : []) } : {}),
          })),
        }),
      });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || 'No se pudo actualizar el estado de la línea');
      const ids = new Set(list.map((m) => m.id));
      const closedAt = j.closedAt || new Date().toISOString();
      setData((prev) => {
        if (!prev) return prev;
        const movements = prev.movements.map((m) => {
          if (!ids.has(m.id)) return m;
          if (action === 'close') {
            return { ...m, status: 'cerrado' as const, closed: { closedAt, note: 'Cuadrada manualmente' } };
          }
          const { closed: _c, match: _m, ...rest } = m;
          return { ...rest, status: 'pendiente' as const };
        });
        const count = (s: string) => movements.filter((m) => m.status === s).length;
        return {
          ...prev,
          movements,
          counts: {
            total: movements.length,
            registrado: count('registrado'),
            en_diario: count('en_diario'),
            pendiente: count('pendiente'),
            cerrado: count('cerrado'),
          },
        };
      });
      setDrafts((prev) => {
        const next = { ...prev };
        for (const m of list) {
          if (action === 'close') {
            if (next[m.id]) next[m.id] = { ...next[m.id], selected: false };
          } else if (!next[m.id]) {
            next[m.id] = draftFrom(m, bankNo, data.options);
          }
        }
        return next;
      });
      setSendMsg(
        action === 'close'
          ? `${list.length} línea(s) marcada(s) como cuadradas y retiradas de pendientes. Puedes verlas o reabrirlas en «Cerradas».`
          : action === 'reject'
          ? `${list.length} línea(s) pasada(s) a «Por registrar»: la app no las volverá a casar con ese apunte de BC. Pulsa «Volver a leer de BC» para ver la cuenta sugerida.`
          : `${list.length} línea(s) devuelta(s) a pendientes.`
      );
    } catch (e: any) {
      setError(e.message || 'No se pudo actualizar el estado de la línea');
    } finally {
      setClosing(false);
    }
  };

  const selectedBank = banks.find((b) => b.number === bankNo);

  return (
    <div className="p-6 max-w-[1400px] mx-auto space-y-5">
      <header>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <FileSpreadsheet className="text-indigo-600" size={24} /> Extractos bancarios
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Importa el extracto del banco: la app detecta lo que ya está en Business Central y sugiere, aprendiendo de cómo se registran los
          movimientos, las líneas que faltan en el General Journal.
        </p>
      </header>

      {noBc ? (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-4 text-sm">Elige una empresa de Business Central en el menú de la izquierda.</div>
      ) : (
        <section className="bg-white border border-gray-200 rounded-xl shadow-sm p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="font-semibold text-gray-800 flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-indigo-600 text-white text-xs flex items-center justify-center">1</span>
              Cuenta bancaria
            </h2>
            <div className="flex items-center gap-4 flex-wrap">
            <label className="text-xs text-gray-600 flex items-center gap-2" title="Útil si esta empresa aún tiene poco histórico en BC: se aprenden sus cuentas contables (no sus proveedores ni clientes)">
              Aprender también de
              <select value={learnFrom} onChange={(e) => setLearnFrom(e.target.value)} className="border border-gray-300 rounded-md px-2 py-1 text-xs bg-white max-w-[220px]">
                <option value="">— solo de esta empresa —</option>
                {companies
                  .filter((c) => c.name !== selectedCompany && c.id !== SIN_BC)
                  .map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.displayName || c.name}
                    </option>
                  ))}
              </select>
            </label>
            {journals.length > 0 && (
              <label className="text-xs text-gray-600 flex items-center gap-2" title="Sección (batch) del Diario general o Diario de pagos donde se crean las líneas">
                Sección (batch)
                <select value={journalId} onChange={(e) => setJournalId(e.target.value)} className="border border-gray-300 rounded-md px-2 py-1 text-xs bg-white max-w-[290px]">
                  {paymentJournals.length > 0 ? (
                    <>
                      <optgroup label="Diario general">
                        {generalJournals.map((j) => (
                          <option key={j.id} value={j.id}>
                            {j.code} · {j.name}
                            {j.balAccountNumber ? ` · Bal. ${j.balAccountNumber}` : ''}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Diario de pagos">
                        {paymentJournals.map((j) => (
                          <option key={j.id} value={j.id}>
                            {j.code} · {j.name}
                            {j.balAccountNumber ? ` · Bal. ${j.balAccountNumber}` : ''}
                          </option>
                        ))}
                      </optgroup>
                    </>
                  ) : (
                    journals.map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.code} · {j.name}
                        {j.balAccountNumber ? ` · Bal. ${j.balAccountNumber}` : ''}
                      </option>
                    ))
                  )}
                </select>
              </label>
            )}
            {bankNo && journals.length > 0 && !bankBatch && (
              <button
                type="button"
                disabled={creatingBatch}
                onClick={createBatch}
                className="text-xs font-medium text-indigo-700 hover:text-indigo-900 underline decoration-dotted disabled:opacity-50"
                title="Esta empresa no tiene una sección del diario general para este banco"
              >
                {creatingBatch ? 'Creando…' : `Crear sección «${bankNo.toUpperCase()}» para este banco`}
              </button>
            )}
            </div>
          </div>

          {setupLoading ? (
            <div className="flex items-center gap-2 text-sm text-gray-500">
              <Loader2 size={16} className="animate-spin" /> Cargando cuentas bancarias de BC…
            </div>
          ) : setupError ? (
            <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">{setupError}</div>
          ) : banks.length === 0 ? (
            <div className="text-sm text-gray-500">Esta empresa no tiene cuentas bancarias en BC.</div>
          ) : (
            <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
              {banks.map((b) => (
                <button
                  key={b.number}
                  type="button"
                  onClick={() => {
                    if (b.number === bankNo) return;
                    setBankNo(b.number);
                    setData(null);
                    setDrafts({});
                    setFiles([]);
                    setSendMsg('');
                    setError('');
                  }}
                  className={`text-left border rounded-lg p-3 transition-all ${
                    bankNo === b.number ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-500/20' : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Landmark size={16} className={bankNo === b.number ? 'text-indigo-600' : 'text-gray-400'} />
                    <span className="font-mono text-xs font-bold">{b.number}</span>
                    <span className="text-sm font-medium truncate">{b.name}</span>
                  </div>
                  <div className="text-[11px] text-gray-500 font-mono mt-1 truncate">{b.iban || 'Sin IBAN'}</div>
                  {b.entries !== undefined && (
                    <div className={`text-[11px] mt-0.5 ${b.entries ? 'text-gray-500' : 'text-amber-700'}`}>
                      {b.entries ? `${b.entries.toLocaleString('es-ES')} movimientos en BC · último ${fdate(b.lastDate)}` : 'Sin movimientos en BC'}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}

          <div className="pt-1">
            <h2 className="font-semibold text-gray-800 flex items-center gap-2 mb-3">
              <span className="w-6 h-6 rounded-full bg-indigo-600 text-white text-xs flex items-center justify-center">2</span>
              Importar extracto
            </h2>
            {wip && !data && !analyzing && (
              <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-950">
                <Save size={18} className="shrink-0 text-indigo-600" />
                <div className="min-w-[240px] flex-1">
                  <b>Hay una conciliación en curso.</b> Guardada el {hora(wip.savedAt)}
                  {wip.by ? ` por ${wip.by}` : ''}: {wip.files.join(', ')} · {fdate(wip.resumen.desde)} – {fdate(wip.resumen.hasta)} · {wip.resumen.pendientes} de {wip.resumen.total} por registrar, {wip.resumen.tocados} revisados a mano.
                </div>
                <button type="button" onClick={continua} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
                  Continuar
                </button>
                <button type="button" onClick={borraGuardada} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
                  Empezar de nuevo
                </button>
              </div>
            )}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (bankNo) setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (bankNo) onFiles(e.dataTransfer.files);
              }}
              className={`border-2 border-dashed rounded-xl p-5 flex items-center gap-4 flex-wrap ${
                !bankNo ? 'border-gray-200 bg-gray-50 opacity-70' : dragOver ? 'border-indigo-500 bg-indigo-50' : 'border-gray-300'
              }`}
            >
              <button
                type="button"
                disabled={!bankNo || analyzing}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-300 text-white text-sm font-semibold px-4 py-2 rounded-lg"
              >
                {analyzing ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                {analyzing ? 'Analizando…' : 'Importar Excel / CSV'}
              </button>
              <div className="text-xs text-gray-500">
                {!bankNo
                  ? 'Selecciona primero la cuenta bancaria.'
                  : files.length
                    ? `${files.map((f) => f.name).join(', ')}`
                    : `Puedes subir varios ficheros de ${selectedBank?.name || 'la cuenta'} a la vez (aunque se solapen). También puedes arrastrarlos aquí.`}
              </div>
              {data && files.length > 0 && (
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => analyze(files, { refresh: true })}
                  className="ml-auto inline-flex items-center gap-1.5 text-xs text-indigo-700 hover:text-indigo-900 font-medium"
                  title="Vuelve a leer de BC el histórico y los movimientos (por ejemplo, después de registrar el diario)"
                >
                  <RefreshCw size={13} /> Volver a leer de BC
                </button>
              )}
              <input
                ref={fileRef}
                type="file"
                multiple
                accept=".xls,.xlsx,.csv,.txt,.n43,.c43,.q43,.aeb,.pdf"
                className="hidden"
                onChange={(e) => {
                  onFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>
            {error && (
              <div className="mt-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
                <span>{error}</span>
                {files.length > 0 && <OcrFeedbackButton kind="EXTRACTO" compact files={ultimaRemesa ? [...files, ultimaRemesa] : files} fileName={feedbackName} partyNo={bankNo || undefined} collect={feedbackFor()} />}
              </div>
            )}
          </div>
        </section>
      )}

      {data && (
        <>
          <section className="grid gap-3 grid-cols-2 md:grid-cols-4">
            <Tile label="Movimientos en el extracto" value={data.counts.total} sub={`${fdate(data.period.from)} – ${fdate(data.period.to)}`} />
            <Tile
              label="Ya registrados en BC"
              value={data.counts.registrado}
              tone="emerald"
              sub={(data.counts.cerrado || 0) > 0 ? `se ignoran · +${data.counts.cerrado} cerradas` : 'se ignoran'}
            />
            <Tile label="Ya en el diario" value={data.counts.en_diario} tone="sky" sub="pendientes de registrar en BC" />
            <Tile
              label="Por registrar"
              value={data.counts.pendiente}
              tone="amber"
              sub={`${data.movements.filter((m) => m.status === 'pendiente' && m.suggestion).length} con sugerencia · ${Object.values(drafts).reduce((acc, d) => {
                if (d.sent) return acc;
                if (d.splits && d.splits.length > 0) return acc + d.splits.filter((s) => s.appliesTo).length;
                return acc + (d.appliesTo ? 1 : 0);
              }, 0)} liquidan factura`}
            />
          </section>

          <section className="bg-indigo-50/60 border border-indigo-100 rounded-xl p-4 text-sm text-indigo-950 flex gap-3">
            <Brain size={18} className="text-indigo-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div>
                Aprendido de <b>{data.learning.historyCount}</b> movimientos de banco de {data.company} desde el {fdate(data.learning.from)} (
                {data.learning.withCounter} con contrapartida clara), <b>{data.learning.pairs}</b> movimientos de este extracto que ya estaban en BC y{' '}
                <b>{data.learning.rulesConfirmed}</b> reglas confirmadas al enviar. Se cruzan también {data.learning.vendors} proveedores,{' '}
                {data.learning.customers} clientes y {data.learning.openDocs} facturas pendientes.
              </div>
              {data.learning.learnFrom && (
                <div>
                  Además, <b>{data.learning.foreignCount}</b> movimientos de <b>{data.learning.learnFrom}</b> con cuentas que también existen en {data.company}.
                </div>
              )}
              {data.learning.historyCount === 0 && !data.learning.learnFrom && (
                <div className="text-xs text-amber-800">
                  Esta empresa aún no tiene movimientos de banco en BC: elige arriba «Aprender también de» otra empresa parecida. Mientras, solo se aplican reglas generales por concepto (confianza baja).
                </div>
              )}
              {data.duplicatesRemoved > 0 && <div className="text-xs text-indigo-800">{data.duplicatesRemoved} movimientos repetidos entre ficheros se han contado una sola vez.</div>}
            </div>
          </section>

          {data.warnings.length > 0 && (
            <section className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-900 space-y-1">
              {data.warnings.map((w) => (
                <div key={w} className="flex gap-2">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" /> {w}
                </div>
              ))}
            </section>
          )}

          <DimsListas dims={dims} />
          <section className="bg-white border border-gray-200 rounded-xl shadow-sm">
            <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 p-3">
              <button type="button" className={btnBarra} onClick={() => setDialogo('exportar')}>
                <FileDown size={14} /> Exportar Excel o PDF
              </button>
              <button type="button" className={btnBarra} onClick={() => excelRef.current?.click()} title="El Excel exportado desde aquí, con tus correcciones">
                <Upload size={14} /> Importar Excel corregido
              </button>
              <input
                ref={excelRef}
                type="file"
                accept=".xlsx,.xls,.xlsm"
                aria-label="Excel corregido"
                className="hidden"
                onChange={(e) => {
                  onExcel(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button type="button" className={btnBarra} disabled={!data.counts.pendiente} onClick={() => setRemesa({})} title="Reparte un movimiento en las operaciones de la remesa">
                <FileText size={14} /> Importar remesa (PDF)
              </button>
              <button
                type="button"
                className={btnBarra}
                disabled={!dims.length || !toSend.length}
                onClick={() => setDialogo('dimensiones')}
                title={!dims.length ? 'Esta empresa no tiene dimensiones con valores en Business Central' : 'Pone las mismas dimensiones a todas las líneas marcadas'}
              >
                <Tags size={14} /> Dimensiones a las marcadas
              </button>
              <div role="status" className="ml-auto flex flex-wrap items-center gap-2 text-xs text-gray-500">
                {guardado?.estado === 'conflicto' ? (
                  <span className="flex flex-wrap items-center gap-2 text-amber-800">
                    {guardado.otra?.by || 'Otra persona'} ha guardado cambios en esta conciliación el {hora(guardado.otra!.savedAt)}.
                    <button type="button" className="font-semibold underline" onClick={continua}>
                      Cargar los suyos
                    </button>
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={() => {
                        sesion.current.forzar = true;
                        guarda();
                      }}
                    >
                      Guardar los míos encima
                    </button>
                  </span>
                ) : guardado?.estado === 'error' ? (
                  <span className="text-red-700">
                    Sin guardar{guardado.texto ? ` (${guardado.texto})` : ''}.{' '}
                    <button type="button" className="font-semibold underline" onClick={guarda}>
                      Reintentar
                    </button>
                  </span>
                ) : guardado?.estado === 'guardando' ? (
                  'Guardando…'
                ) : wip ? (
                  <>
                    <Save size={13} className="text-emerald-600" /> Guardado el {hora(wip.savedAt)}
                  </>
                ) : null}
                {wip && guardado?.estado !== 'conflicto' && (
                  <button type="button" className="underline hover:text-gray-800" onClick={borraGuardada}>
                    Empezar de nuevo
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap p-3 border-b border-gray-100">
              {(
                [
                  ['pendiente', `Por registrar (${data.counts.pendiente})`],
                  ['registrado', `Ya en BC (${data.counts.registrado})`],
                  ['en_diario', `En el diario (${data.counts.en_diario})`],
                  ...((data.counts.cerrado || 0) > 0 || filter === 'cerrado' ? ([['cerrado', `Cerradas (${data.counts.cerrado || 0})`]] as Array<[Filter, string]>) : []),
                  ['todos', `Todos (${data.counts.total})`],
                ] as Array<[Filter, string]>
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFilter(k)}
                  className={`text-xs font-medium px-3 py-1.5 rounded-full border ${
                    filter === k ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  {label}
                </button>
              ))}
              <div className="ml-auto flex items-center gap-2 flex-wrap">
                {missing.length > 0 && <span className="text-xs text-amber-700">{missing.length} marcada(s) sin contrapartida, importe o nº de documento{dims.length > 0 ? ', o con una dimensión que no existe' : ''}</span>}
                {unbalanced.length > 0 && (
                  <span className="text-xs text-red-700 font-medium">
                    {unbalanced.length} desglosada(s) no cuadran con el importe del banco
                  </span>
                )}
                {duplicateApplies.size > 0 && (
                  <span className="text-xs text-red-700 font-medium">
                    {duplicateApplies.size} línea(s) liquidan la misma factura (cambia una antes de enviar)
                  </span>
                )}
                {toSend.length > 0 && (
                  <button
                    type="button"
                    disabled={closing || sending}
                    onClick={() => closeMovements(toSend, 'close')}
                    title="Marcar las líneas seleccionadas como cuadradas/cerradas y sacarlas de pendientes sin enviarlas a BC"
                    className="inline-flex items-center gap-1.5 border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 text-gray-700 text-xs font-semibold px-3 py-2 rounded-lg"
                  >
                    {closing ? <Loader2 size={14} className="animate-spin" /> : <CheckCheck size={14} />}
                    Cerrar seleccionadas ({toSend.length})
                  </button>
                )}
                <button
                  type="button"
                  disabled={!toSend.length || missing.length > 0 || unbalanced.length > 0 || duplicateApplies.size > 0 || sending || closing || !journalId}
                  onClick={send}
                  className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 text-white text-sm font-semibold px-4 py-2 rounded-lg"
                >
                  {sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
                  Enviar {totalLinesToSend || ''} al {selectedJournal?.kind === 'payment' ? 'Diario de pagos' : 'Diario general'}
                </button>
              </div>
            </div>
            {sendMsg && <div className="px-4 py-2 text-sm bg-emerald-50 text-emerald-900 border-b border-emerald-100">{sendMsg}</div>}

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-[11px] uppercase tracking-wide text-gray-500">
                  <tr>
                    <th className="px-3 py-2 w-8">
                      {filter === 'pendiente' && (
                        <input
                          type="checkbox"
                          checked={shown.length > 0 && shown.every((m) => drafts[m.id]?.selected || drafts[m.id]?.sent)}
                          onChange={(e) =>
                            setDrafts((d) => {
                              const n = { ...d };
                              for (const m of shown) if (n[m.id] && !n[m.id].sent) n[m.id] = { ...n[m.id], selected: e.target.checked, editado: true };
                              return n;
                            })
                          }
                        />
                      )}
                    </th>
                    <th className="px-2 py-2 text-left">Fecha</th>
                    <th className="px-2 py-2 text-left">Concepto del banco</th>
                    <th className="px-2 py-2 text-right">Importe</th>
                    <th className="px-2 py-2 text-left min-w-[300px]" title="En la línea del diario: Account Type / Account No. La Bal. Account es siempre la cuenta bancaria del extracto.">
                      Cuenta (Account No.)
                      <span className="ml-1 normal-case font-normal text-gray-400">· Bal. Account: banco {data.bank.number}</span>
                    </th>
                    <th className="px-2 py-2 text-left min-w-[220px]">Descripción · Nº documento</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {shown.map((m) => (
                    <Row
                      key={m.id}
                      m={m}
                      draft={drafts[m.id]}
                      options={data.options}
                      openDocs={data.openDocs || []}
                      usedDocOwners={usedDocOwners}
                      duplicateAppliesSet={duplicateApplies}
                      onPatch={(p) => patch(m.id, p)}
                      onClose={() => closeMovements([m], 'close')}
                      onReopen={() => closeMovements([m], 'reopen')}
                      onReject={() => {
                        // En un grupo, los demás movimientos se casaron con los mismos asientos: van todos juntos
                        const nos = m.match?.entryNos?.join();
                        closeMovements(m.match?.group && nos ? data.movements.filter((x) => x.match?.group && x.match.entryNos?.join() === nos) : [m], 'reject');
                      }}
                      closing={closing}
                      feedback={feedbackButton(m)}
                      dims={dims}
                      onRemesa={() => setRemesa({ movId: m.id })}
                    />
                  ))}
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-gray-500 text-sm">
                        Nada en esta vista.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {data.bcOnly.length > 0 && (
            <section className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
              <h3 className="text-sm font-semibold text-gray-800 mb-2">
                En BC pero no en el extracto ({data.bcOnly.length}) <span className="font-normal text-gray-500">· mismas fechas, cuenta {data.bank.number}</span>
              </h3>
              <div className="text-xs divide-y divide-gray-100">
                {data.bcOnly.map((e) => (
                  <div key={e.entryNo} className="flex gap-3 py-1.5">
                    <span className="w-20 text-gray-500">{fdate(e.date)}</span>
                    <span className="w-28 font-mono text-gray-500 truncate">{e.documentNo}</span>
                    <span className="flex-1 truncate">{e.description}</span>
                    <span className={`w-28 text-right font-mono ${e.amount < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{eur(e.amount)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {dialogo === 'exportar' && <ExportarDialogo vista={VISTA[filter]} nVista={shown.length} nTodos={data.movements.length} cerrar={cierraDialogo} exportar={exporta} />}
          {dialogo === 'dimensiones' && <DimsDialogo dims={dims} n={totalLinesToSend} cerrar={cierraDialogo} aplicar={aplicaDims} />}
          {importado && <ImportarDialogo r={importado.r} fichero={importado.fichero} cerrar={cierraImportado} aplicar={aplicaExcel} />}
          {remesa && (
            <RemesaDialogo
              fichero={remesa.fichero}
              movimientoId={remesa.movId}
              movimientos={data.movements}
              drafts={drafts}
              options={data.options}
              openDocs={data.openDocs || []}
              usadasSin={usadasSin}
              cerrar={cierraRemesa}
              leido={setUltimaRemesa}
              aplicar={(id, d, pdf) => {
                patch(id, d);
                if (pdf) setRemesaPdf((p) => ({ ...p, [id]: pdf }));
                setRemesa(null);
                setFilter('pendiente');
                setTimeout(() => document.getElementById(`mov-${id}`)?.scrollIntoView({ block: 'center' }), 100);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

const btnBarra = 'inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const VISTA: Record<Filter, string> = { pendiente: 'Por registrar', registrado: 'Ya en BC', en_diario: 'En el diario', cerrado: 'Cerradas', todos: 'Todos' };

function Tile({ label, value, sub, tone }: { label: string; value: number; sub?: string; tone?: 'emerald' | 'sky' | 'amber' }) {
  const c = tone === 'emerald' ? 'text-emerald-700' : tone === 'sky' ? 'text-sky-700' : tone === 'amber' ? 'text-amber-700' : 'text-gray-900';
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`text-2xl font-bold ${c}`}>{value}</div>
      {sub && <div className="text-[11px] text-gray-400 mt-0.5">{sub}</div>}
    </div>
  );
}

function Row({
  m,
  draft,
  options,
  openDocs,
  usedDocOwners,
  duplicateAppliesSet,
  onPatch,
  onClose,
  onReopen,
  onReject,
  closing,
  feedback,
  dims,
  onRemesa,
}: {
  m: AnalyzedMovement;
  draft?: Draft;
  options: PickerOptions;
  openDocs: OpenDocLite[];
  usedDocOwners: Map<string, Set<string>>;
  duplicateAppliesSet: Set<string>;
  onPatch: (p: Partial<Draft>) => void;
  onClose: () => void;
  onReopen: () => void;
  onReject: () => void;
  closing?: boolean;
  feedback?: React.ReactNode;
  dims: DimInfo[];
  onRemesa: () => void;
}) {
  const amount = (
    <td className={`px-2 py-2 text-right font-mono whitespace-nowrap align-top ${m.amount < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{eur(m.amount)}</td>
  );
  const dateCell = (
    <td className="px-2 py-2 whitespace-nowrap align-top text-xs">
      {fdate(m.date)}
      {m.valueDate && m.valueDate !== m.date && <div className="text-[10px] text-gray-400">valor {fdate(m.valueDate)}</div>}
    </td>
  );
  const text = (
    <td className="px-2 py-2 align-top max-w-[340px]">
      <div className="text-xs text-gray-800 break-words">{m.description}</div>
    </td>
  );

  if (m.status === 'cerrado') {
    return (
      <tr className="bg-slate-50/70">
        <td className="px-3 py-2 align-top">
          <CheckCheck size={15} className="text-slate-500" />
        </td>
        {dateCell}
        {text}
        {amount}
        <td className="px-2 py-2 align-top text-xs text-gray-600" colSpan={2}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <span className="inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded border mr-1.5 bg-slate-100 text-slate-700 border-slate-300">
                Cerrada / cuadrada
              </span>
              <span className="text-gray-500">
                {m.closed?.note || 'Cuadrada manualmente'}
                {m.closed?.closedAt ? ` · ${fdate(m.closed.closedAt.slice(0, 10))}` : ''}
              </span>
            </div>
            <button
              type="button"
              disabled={closing}
              onClick={onReopen}
              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded border border-gray-300 bg-white hover:bg-indigo-50 hover:border-indigo-300 text-gray-700 disabled:opacity-50"
            >
              <RotateCcw size={12} /> Devolver a pendientes
            </button>
          </div>
          {feedback && <div className="mt-1.5">{feedback}</div>}
        </td>
      </tr>
    );
  }

  if (m.status !== 'pendiente') {
    const inBc = m.status === 'registrado';
    return (
      <tr className="bg-gray-50/40">
        <td className="px-3 py-2 align-top">
          {inBc ? <CheckCircle2 size={15} className="text-emerald-600" /> : <BookCheck size={15} className="text-sky-600" />}
        </td>
        {dateCell}
        {text}
        {amount}
        <td className="px-2 py-2 align-top text-xs text-gray-600" colSpan={2}>
          <span className={`inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded border mr-1.5 ${inBc ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-sky-50 text-sky-700 border-sky-200'}`}>
            {inBc ? 'Ya en BC' : 'En el diario'}
          </span>
          {m.match?.group && (
            <span className="inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded border mr-1.5 bg-violet-50 text-violet-700 border-violet-200" title="No es 1 a 1: la suma coincide al céntimo">
              {m.match.group}
            </span>
          )}
          {m.match?.entryNos && m.match.entryNos.length > 1 ? (
            <span className="font-mono text-gray-700">Entry No. {m.match.entryNos.join(', ')} · </span>
          ) : m.match?.entryNo ? (
            <span className="font-mono text-gray-700">Entry No. {m.match.entryNo} · </span>
          ) : null}
          {fdate(m.match?.date)} · {m.match?.documentNo} · {m.match?.description}
          {m.match?.counter && (
            <span className="text-gray-400">
              {' '}
              → {TYPE_LABEL[m.match.counter.type as CounterType] || m.match.counter.type} {m.match.counter.no}
              {m.match.counter.name ? ` ${m.match.counter.name}` : ''}
            </span>
          )}
          {inBc && (
            <button
              type="button"
              disabled={closing}
              onClick={onReject}
              title={m.match?.group ? 'Pasa a «Por registrar» todos los movimientos de este grupo' : 'Pasa este movimiento a «Por registrar»'}
              className="ml-2 inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border border-gray-300 bg-white hover:bg-amber-50 hover:border-amber-300 text-gray-700 disabled:opacity-50"
            >
              <RotateCcw size={11} /> No es este: no está en BC
            </button>
          )}
          {m.match?.applied && <AppliedLine applied={m.match.applied} />}
          {feedback && <div className="mt-1.5">{feedback}</div>}
        </td>
      </tr>
    );
  }

  if (!draft) return null;
  const s = m.suggestion;
  const isSplit = Boolean(draft.splits && draft.splits.length > 0);
  const splits = draft.splits || [];
  const objetivo = porEnviar(m, draft); // sin lo que ya esté en el diario
  const splitSum = isSplit ? r2(splits.reduce((acc, sp) => acc + parseSplitAmt(sp.amount), 0)) : m.amount;
  const splitDiff = isSplit ? r2(objetivo - splitSum) : 0;
  const splitBalanced = Math.abs(splitDiff) < 0.005;

  const startSplit = () => {
    const first: SplitLine = {
      id: newSplitId(),
      type: draft.type,
      no: draft.no,
      amount: fmtInputAmt(m.amount),
      description: draft.description,
      documentNo: draft.documentNo,
      appliesTo: draft.appliesTo,
      dims: draft.dims,
    };
    const second: SplitLine = {
      id: newSplitId(),
      type: draft.type,
      no: '',
      amount: '0,00',
      description: m.description.slice(0, 100),
      documentNo: draft.documentNo,
      dims: draft.dims,
    };
    onPatch({ splits: [first, second], selected: true });
  };

  const addSplitLine = () => {
    const rem = splitDiff;
    const last = splits[splits.length - 1];
    const nextLine: SplitLine = {
      id: newSplitId(),
      type: last?.type || draft.type,
      no: '',
      amount: Math.abs(rem) >= 0.005 ? fmtInputAmt(rem) : '0,00',
      description: m.description.slice(0, 100),
      documentNo: last?.documentNo || draft.documentNo,
      dims: last?.dims,
    };
    onPatch({ splits: [...splits, nextLine], selected: true });
  };

  const patchSplit = (spId: string, p: Partial<SplitLine>) => {
    onPatch({
      splits: splits.map((sp) => (sp.id === spId ? { ...sp, ...p } : sp)),
    });
  };

  const removeSplitLine = (spId: string) => {
    const next = splits.filter((sp) => sp.id !== spId);
    if (next.length <= 1 && !draft.enviado) {
      const only = next[0];
      onPatch({
        splits: undefined,
        ...(only ? { type: only.type, no: only.no, description: only.description, documentNo: only.documentNo, appliesTo: only.appliesTo, dims: only.dims } : {}),
      });
    } else {
      onPatch({ splits: next });
    }
  };

  const collapseSplit = () => {
    const first = splits[0];
    onPatch({
      splits: undefined,
      ...(first ? { type: first.type, no: first.no, description: first.description, documentNo: first.documentNo, appliesTo: first.appliesTo, dims: first.dims } : {}),
    });
  };

  const usedByOthersFor = (ownerId: string) => {
    const out = new Set<string>();
    for (const [k, owners] of usedDocOwners) {
      if ([...owners].some((oid) => oid !== ownerId)) out.add(k);
    }
    return out;
  };

  return (
    <tr id={`mov-${m.id}`} className={draft.sent ? 'bg-emerald-50/50' : draft.error ? 'bg-red-50/60' : isSplit ? 'bg-indigo-50/20' : ''}>
      <td className="px-3 py-2 align-top">
        {draft.sent ? (
          <CheckCircle2 size={15} className="text-emerald-600" />
        ) : (
          <input type="checkbox" checked={draft.selected} onChange={(e) => onPatch({ selected: e.target.checked })} />
        )}
      </td>
      {dateCell}
      {text}
      {amount}
      {draft.sent ? (
        <>
          <td className="px-2 py-2 align-top">
            {draft.sent.lines && draft.sent.lines.length > 1 ? (
              <div className="text-xs text-emerald-800 space-y-1">
                <div className="font-semibold">Enviadas {draft.sent.lines.length} líneas al diario:</div>
                {draft.sent.lines.map((sl, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-1.5 text-[11px] bg-white/80 border border-emerald-200 rounded px-2 py-1">
                    <span className="font-mono text-emerald-700">#{sl.lineNumber || idx + 1}</span>
                    <span>
                      {sl.type ? TYPE_LABEL[sl.type] : ''} {sl.no}
                    </span>
                    {sl.amount != null && <span className="font-mono font-semibold">({eur(sl.amount)} €)</span>}
                    {sl.appliedDocNo && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-mono">
                        ✓ Liq. {sl.appliedDocNo}
                      </span>
                    )}
                    {sl.warning && <span className="text-amber-700">⚠ {sl.warning}</span>}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-emerald-800 space-y-1">
                <div>
                  Enviado al diario{draft.sent.lineNumber ? ` (línea ${draft.sent.lineNumber})` : ''} · {TYPE_LABEL[draft.type]} {draft.no}
                  {draft.sent.documentType && <span className="ml-1.5 text-[11px] text-emerald-700">({DOC_LABEL(draft.sent.documentType)})</span>}
                </div>
                {draft.sent.appliedDocNo && (
                  <div className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
                    ✓ Liq. por nº documento: <span className="font-mono">{draft.sent.appliedDocNo}</span>
                  </div>
                )}
                {draft.sent.warning && (
                  <div className="text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 flex items-start gap-1.5">
                    <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                    <span>{draft.sent.warning}</span>
                  </div>
                )}
              </div>
            )}
          </td>
          <td className="px-2 py-2 align-top">
            {draft.aviso && (
              <div className="mb-1.5 text-[11px] text-amber-800">
                {draft.aviso}{' '}
                <button type="button" className="font-semibold underline" onClick={() => onPatch({ sent: undefined, selected: false })}>
                  Volver a pendientes
                </button>
              </div>
            )}
            {feedback}
          </td>
        </>
      ) : isSplit ? (
        <td className="px-2 py-2 align-top" colSpan={2}>
          <div className="rounded-xl border border-indigo-200 bg-white p-2.5 space-y-2 shadow-2xs">
            <div className="flex items-center justify-between gap-2 flex-wrap border-b border-gray-100 pb-2">
              <div className="flex items-center gap-2 flex-wrap text-xs">
                <span className="font-semibold text-indigo-900">
                  Desglose ({splits.length} líneas{draft.enviado ? `, ${eur(draft.enviado)} € ya en el diario` : ''})
                </span>
                {splitBalanced ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    ✓ Cuadra ({eur(splitSum)} €)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-300">
                    Suma {eur(splitSum)} € · Resto por repartir: {eur(splitDiff)} €
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={addSplitLine}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  <Plus size={12} /> Añadir línea
                </button>
                <button
                  type="button"
                  disabled={Boolean(draft.enviado)}
                  onClick={collapseSplit}
                  title="Volver a una única línea por el importe total"
                  className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-600"
                >
                  Línea única
                </button>
              </div>
            </div>

            {draft.aviso && <div className="text-[11px] font-medium text-amber-800">{draft.aviso}</div>}

            <div className="space-y-2">
              {splits.map((sp, idx) => {
                const spAmt = parseSplitAmt(sp.amount);
                const ownerId = `${m.id}::${sp.id}`;
                const spDup = duplicateAppliesSet.has(ownerId);
                const fillRest = Math.round((spAmt + splitDiff) * 100) / 100;
                return (
                  <div key={sp.id} className="rounded-lg border border-gray-200 bg-gray-50/60 p-2 space-y-1.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] font-mono font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5 shrink-0">
                        #{idx + 1}
                      </span>
                      <div className="flex-1 min-w-[230px]">
                        <CounterpartPicker
                          type={sp.type}
                          no={sp.no}
                          options={options}
                          onChange={(type, no) => {
                            const ex = no && Math.abs(spAmt) >= 0.005 ? exactDoc(openDocs, type, no, spAmt, usedByOthersFor(ownerId)) : undefined;
                            patchSplit(sp.id, {
                              type,
                              no,
                              appliesTo: ex ? { documentType: ex.documentType, documentNo: ex.documentNo } : undefined,
                              ...(ex?.applyDescription ? { description: ex.applyDescription } : {}),
                            });
                          }}
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        <input
                          value={sp.amount}
                          onChange={(e) => patchSplit(sp.id, { amount: e.target.value })}
                          placeholder={fmtInputAmt(m.amount)}
                          title="Importe de esta línea (con signo: negativo = pago, positivo = cobro)"
                          className={`w-24 text-right font-mono text-xs border rounded-md px-2 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 ${
                            Math.abs(spAmt) < 0.005 ? 'border-amber-400 bg-amber-50/50' : spAmt < 0 ? 'border-gray-300 text-red-700' : 'border-gray-300 text-emerald-700'
                          }`}
                        />
                        {!splitBalanced && Math.abs(fillRest) >= 0.005 && (
                          <button
                            type="button"
                            onClick={() => patchSplit(sp.id, { amount: fmtInputAmt(fillRest) })}
                            title={`Ajustar esta línea a ${eur(fillRest)} € para que cuadre el desglose`}
                            className="text-[10px] font-medium px-1.5 py-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 whitespace-nowrap"
                          >
                            = resto
                          </button>
                        )}
                      </div>
                      <input
                        value={sp.description}
                        maxLength={100}
                        onChange={(e) => patchSplit(sp.id, { description: e.target.value })}
                        placeholder="Descripción"
                        className="flex-1 min-w-[150px] text-xs border border-gray-300 rounded-md px-2 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                      <input
                        value={sp.documentNo}
                        maxLength={20}
                        onChange={(e) => patchSplit(sp.id, { documentNo: e.target.value })}
                        placeholder="Nº doc."
                        className={`w-28 text-xs font-mono border rounded-md px-2 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 ${
                          sp.documentNo ? 'border-gray-300' : 'border-amber-400 bg-amber-50/50'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => removeSplitLine(sp.id)}
                        title="Quitar esta línea"
                        className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {(sp.type === 'Vendor' || sp.type === 'Customer') && sp.no && Math.abs(spAmt) >= 0.005 && (
                      <ApplyDoc
                        ownerId={ownerId}
                        amount={spAmt}
                        partyType={sp.type}
                        partyNo={sp.no}
                        appliesTo={sp.appliesTo}
                        openDocs={openDocs}
                        usedDocOwners={usedDocOwners}
                        duplicateApplies={spDup}
                        onSelectDoc={(d) =>
                          patchSplit(sp.id, {
                            appliesTo: d ? { documentType: d.documentType, documentNo: d.documentNo } : undefined,
                            ...(d?.applyDescription ? { description: d.applyDescription } : {}),
                          })
                        }
                      />
                    )}
                    <DimsCampos dims={dims} valor={sp.dims} onChange={(d) => patchSplit(sp.id, { dims: d })} />
                    {sp.nota && <div className="text-[11px] text-gray-500">{sp.nota}</div>}
                  </div>
                );
              })}
            </div>

            {draft.error && (
              <div className="text-[11px] text-red-700 flex gap-1">
                <XCircle size={12} className="shrink-0 mt-0.5" /> {draft.error}
              </div>
            )}

            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <button
                type="button"
                disabled={closing}
                onClick={onClose}
                title="Marcar esta línea como cuadrada/cerrada y sacarla de pendientes (no se envía a BC)"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-slate-700 disabled:opacity-50"
              >
                <CheckCheck size={12} /> Cuadrada
              </button>
              {feedback}
            </div>
          </div>
        </td>
      ) : (
        <>
          <td className="px-2 py-2 align-top">
            <div className="space-y-1">
              <CounterpartPicker
                type={draft.type}
                no={draft.no}
                options={options}
                onChange={(type, no) => {
                  const ex = no ? exactDoc(openDocs, type, no, m.amount, usedByOthersFor(m.id)) : undefined;
                  onPatch({
                    type,
                    no,
                    appliesTo: ex ? { documentType: ex.documentType, documentNo: ex.documentNo } : undefined,
                    ...(ex?.applyDescription ? { description: ex.applyDescription } : {}),
                    selected: Boolean(no) || draft.selected,
                  });
                }}
              />
              {(draft.type === 'Vendor' || draft.type === 'Customer') && draft.no && (
                <ApplyDoc
                  ownerId={m.id}
                  amount={m.amount}
                  partyType={draft.type}
                  partyNo={draft.no}
                  appliesTo={draft.appliesTo}
                  openDocs={openDocs}
                  usedDocOwners={usedDocOwners}
                  duplicateApplies={duplicateAppliesSet.has(m.id)}
                  onSelectDoc={(d) =>
                    onPatch({
                      appliesTo: d ? { documentType: d.documentType, documentNo: d.documentNo } : undefined,
                      ...(d?.applyDescription ? { description: d.applyDescription } : {}),
                    })
                  }
                />
              )}
              {s ? (
                <div className="text-[11px] text-gray-500 leading-snug">
                  <span className={`inline-block font-semibold px-1.5 rounded border mr-1 ${CONF_STYLE[s.confidence]}`}>{s.confidence}</span>
                  {s.reason}
                </div>
              ) : (
                <div className="text-[11px] text-gray-400">Sin sugerencia: elige la contrapartida.</div>
              )}
              {m.alternatives && m.alternatives.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {m.alternatives.map((a) => (
                    <button
                      key={`${a.counter.type}${a.counter.no}`}
                      type="button"
                      onClick={() =>
                        onPatch({ type: a.counter.type as CounterType, no: a.counter.no, description: a.description.slice(0, 100), appliesTo: a.appliesTo, selected: true })
                      }
                      title={a.reason}
                      className="text-[10px] px-1.5 py-0.5 rounded border border-gray-200 bg-gray-50 hover:bg-indigo-50 hover:border-indigo-200 text-gray-600 max-w-[260px] truncate"
                    >
                      {TYPE_LABEL[a.counter.type as CounterType]} {a.counter.no} {a.counter.name || ''}
                    </button>
                  ))}
                </div>
              )}
              <DimsCampos dims={dims} valor={draft.dims} onChange={(d) => onPatch({ dims: d })} />
              {m.note && <div className="text-[11px] text-amber-700">{m.note}</div>}
              {draft.aviso && <div className="text-[11px] font-medium text-amber-800">{draft.aviso}</div>}
              {draft.error && (
                <div className="text-[11px] text-red-700 flex gap-1">
                  <XCircle size={12} className="shrink-0 mt-0.5" /> {draft.error}
                </div>
              )}
            </div>
          </td>
          <td className="px-2 py-2 align-top">
            <div className="space-y-1">
              <input
                value={draft.description}
                maxLength={100}
                onChange={(e) => onPatch({ description: e.target.value })}
                className="w-full text-xs border border-gray-300 rounded-md px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <input
                value={draft.documentNo}
                maxLength={20}
                onChange={(e) => onPatch({ documentNo: e.target.value })}
                className={`w-36 text-xs font-mono border rounded-md px-2 py-1 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 ${draft.documentNo ? 'border-gray-300' : 'border-amber-400 bg-amber-50/50'}`}
                placeholder="Nº documento"
              />
            </div>
            <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
              <button
                type="button"
                onClick={startSplit}
                title="Dividir este movimiento en varias líneas para el diario (p. ej. repartir en varias cuentas o facturas)"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700"
              >
                <Plus size={12} /> Añadir línea
              </button>
              <button
                type="button"
                onClick={onRemesa}
                title="Si es una remesa, sube su PDF y se reparte en las operaciones que la componen"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700"
              >
                <FileText size={12} /> Remesa
              </button>
              <button
                type="button"
                disabled={closing}
                onClick={onClose}
                title="Marcar esta línea como cuadrada/cerrada y sacarla de pendientes (no se envía a BC)"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-slate-700 disabled:opacity-50"
              >
                <CheckCheck size={12} /> Cuadrada
              </button>
              {feedback}
            </div>
          </td>
        </>
      )}
    </tr>
  );
}

// Contra qué liquidó en BC un movimiento ya registrado
function AppliedLine({ applied }: { applied: NonNullable<NonNullable<AnalyzedMovement['match']>['applied']> }) {
  const MAX = 8;
  const batch = applied.some((a) => a.batch);
  return (
    <div className="mt-1.5 space-y-0.5">
      {batch && (
        <div className="text-[12px] text-gray-500">
          En BC es una remesa registrada en un solo asiento con otros movimientos del banco ({applied.length} cobros/pagos):
        </div>
      )}
      {applied.slice(0, MAX).map((a, i) => {
        return (
          <div key={i} className="text-[13px] text-gray-800">
            <span className="font-semibold text-indigo-800">Liquida en BC:</span>{' '}
            {applied.length > 1 && <span className="font-mono text-gray-500">{a.partyNo} · </span>}
            {a.docs.length ? (
              a.docs.map((d, j) => (
                <span key={j}>
                  {j > 0 && ' + '}
                  {DOC_LABEL(d.documentType)} <span className="font-mono">{d.documentNo}</span>
                  {d.externalDocNo ? ` (${d.externalDocNo})` : ''} del {fdate(d.date)} · {eur(Math.abs(d.amount))} €
                </span>
              ))
            ) : Math.abs(a.remaining - a.amount) < 0.005 ? (
              <span className="text-amber-700">nada, quedó a cuenta</span>
            ) : (
              <span className="text-gray-500">liquidado, sin documento identificado</span>
            )}
            {a.docs.some((d) => d.shared) && <span className="text-gray-500"> (junto con otros cobros/pagos)</span>}
            {a.docs.length > 0 && Math.abs(a.remaining) >= 0.005 && (
              <span className="text-amber-700"> · quedan {eur(Math.abs(a.remaining))} € a cuenta</span>
            )}
          </div>
        );
      })}
      {applied.length > MAX && <div className="text-[12px] text-gray-500">… y {applied.length - MAX} más</div>}
    </div>
  );
}

// «Liquida»: facturas o abonos pendientes en BC del proveedor/cliente elegido, del mismo signo que el
// movimiento. Solo aparece si hay alguno; nunca se preselecciona una liquidación parcial.
function ApplyDoc({
  ownerId,
  amount,
  partyType,
  partyNo,
  appliesTo,
  openDocs,
  usedDocOwners,
  duplicateApplies,
  onSelectDoc,
}: {
  ownerId: string;
  amount: number;
  partyType: CounterType;
  partyNo: string;
  appliesTo?: { documentType: string; documentNo: string };
  openDocs: OpenDocLite[];
  usedDocOwners: Map<string, Set<string>>;
  duplicateApplies: boolean;
  onSelectDoc: (doc?: OpenDocLite) => void;
}) {
  const same = (d: OpenDocLite) => Math.round(d.remaining * 100) === Math.round(amount * 100);
  const fullKey = (d: OpenDocLite) => docKey(d.partyType, d.partyNo, d);
  const takenElsewhere = (d: OpenDocLite) => {
    const owners = usedDocOwners.get(fullKey(d));
    return Boolean(owners && [...owners].some((oid) => oid !== ownerId));
  };
  const docs = openDocs
    .filter((d) => d.partyType === partyType && d.partyNo === partyNo && LIQUIDABLE.test(d.documentType) && Math.sign(d.remaining) === Math.sign(amount))
    .sort((a, b) => Number(same(b)) - Number(same(a)) || a.date.localeCompare(b.date) || a.documentNo.localeCompare(b.documentNo));
  if (!docs.length) return null;
  const key = (d: { documentType: string; documentNo: string }) => `${d.documentType}|${d.documentNo}`;
  const value = appliesTo ? key(appliesTo) : '';
  const chosen = docs.find((d) => key(d) === value);
  // Si el importe no coincide, qué queda abierto y por cuánto
  const rest = chosen ? Math.abs(chosen.remaining) - Math.abs(amount) : 0;
  const docName = chosen ? `${DOC_LABEL(chosen.documentType).toLowerCase()} ${chosen.documentNo}` : '';
  const movName = partyType === 'Vendor' ? (amount < 0 ? 'pago' : 'cobro') : amount > 0 ? 'cobro' : 'pago';
  return (
    <div
      className={`rounded-md border px-2 py-1.5 ${
        duplicateApplies
          ? 'border-red-400 bg-red-50/70'
          : chosen
            ? same(chosen)
              ? 'border-indigo-200 bg-indigo-50/60'
              : 'border-amber-300 bg-amber-50/70'
            : 'border-gray-200 bg-gray-50'
      }`}
    >
      <div className="flex items-center gap-2 flex-wrap text-[13px]">
        <span className="font-semibold text-gray-700">Liquida en BC:</span>
        <select
          value={value}
          onChange={(e) => {
            const d = docs.find((x) => key(x) === e.target.value);
            onSelectDoc(d);
          }}
          className={`border rounded-md px-2 py-1 bg-white text-[13px] flex-1 min-w-[260px] max-w-[560px] ${
            duplicateApplies
              ? 'border-red-400 text-red-900 font-medium'
              : chosen
                ? same(chosen)
                  ? 'border-indigo-400 text-indigo-900 font-medium'
                  : 'border-amber-400 text-amber-900 font-medium'
                : 'border-gray-300 text-gray-600'
          }`}
        >
          <option value="">Nada (queda a cuenta)</option>
          {docs.map((d) => (
            <option key={key(d)} value={key(d)}>
              {same(d) ? '✓ ' : ''}
              {DOC_LABEL(d.documentType)} {d.documentNo}
              {d.externalDocNo ? ` (${d.externalDocNo})` : ''} · {fdate(d.date)} · {eur(Math.abs(d.remaining))}
              {takenElsewhere(d) ? ' (ya elegida en otra línea)' : ''}
            </option>
          ))}
        </select>
        {!chosen && docs.some((d) => same(d) && !takenElsewhere(d)) && <span className="text-indigo-700">hay uno por el mismo importe (✓)</span>}
        {chosen && same(chosen) && !duplicateApplies && <span className="text-indigo-700">mismo importe: se cierra del todo</span>}
      </div>
      {duplicateApplies && chosen && (
        <div className="mt-1 text-[12px] text-red-700 font-medium flex items-start gap-1">
          <AlertTriangle size={13} className="shrink-0 mt-0.5" />
          <span>Otra línea marcada ya liquida {docName} (BC dará error al registrar si dos líneas intentan cerrar la misma factura). Elige otra factura o déjala a cuenta.</span>
        </div>
      )}
      {chosen && !same(chosen) && !duplicateApplies && (
        <div className="mt-1 text-[13px] text-amber-800">
          {rest > 0 ? (
            <>
              Quedarán <b>{eur(rest)} € pendientes</b> en {docName} ({eur(Math.abs(chosen.remaining))} − {eur(Math.abs(amount))}).
            </>
          ) : (
            <>
              Se cierra {docName} y de este {movName} quedarán <b>{eur(-rest)} € a cuenta</b> ({eur(Math.abs(amount))} − {eur(Math.abs(chosen.remaining))}).
            </>
          )}
        </div>
      )}
    </div>
  );
}
