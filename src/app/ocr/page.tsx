'use client';

import { VendorCombobox, type BcVendor } from '@/components/VendorCombobox';

import { Fragment, useState, useEffect } from 'react';
import Link from 'next/link';
import { AlertCircle, AlertTriangle, CalendarClock, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, Eye, EyeOff, FileText, Lock, Mail, Paperclip, Plus, RefreshCw, RotateCcw, ScanText, Search, ShoppingCart, Sparkles, Tag, Trash2, TrendingUp, Upload, X } from 'lucide-react';
import DocPdfLink from '@/components/DocPdfLink';
import { AccountCombobox, BcAccount } from '@/components/AccountCombobox';
import { ItemCombobox } from '@/components/ItemCombobox';
import { NewVendorModal } from '@/components/NewVendorModal';
import { GeminiConfigModal } from '@/components/GeminiConfigModal';
import { OutlookMailboxModal } from '@/components/OutlookMailboxModal';
import ReceiptsMatchingSection from '@/components/ReceiptsMatchingSection';
import OcrFeedbackButton from '@/components/OcrFeedbackButton';
import { trimRawText } from '@/lib/feedback/shared';
import type { VendorCandidate } from '@/lib/ocr';
import type { BcItem } from '@/app/api/items/route';
import type { BcDimensionsResponse } from '@/lib/bcDimensions';
import type { BcDeferralsResponse } from '@/lib/bcDeferrals';
import { useCompany } from '@/contexts/CompanyContext';
import { ACCEPT, droppedFiles, expandFiles, isPdf, pickInvoice } from './emailFiles';

export type TaxGroup = { code: string; name: string; rate: number };
type Line = { lineType: string; number: string; description: string; description2: string; quantity: number; unitCost: number; taxCode: string; vatAmount?: number; shortcutDimension1Code?: string; shortcutDimension2Code?: string; deferralCode?: string };
type Candidate = { number: string; name: string; currency: string; score: number; reasons: string[]; invoices: number };
type HistoryInvoice = { number: string; vendorInvoiceNumber: string; invoiceDate: string; postingDate: string; currency: string; net: number; total: number; postingDescription: string; shortcutDimension1Code?: string; shortcutDimension2Code?: string; lines: Line[] };
type Suggestion = {
  documentType: string; invoiceNo: string; invoiceDate: string; postingDate: string; dueDate: string; postingDescription: string;
  currency: string; net: number | null; vat: number | null; total: number | null; lines: Line[]; comment: string;
  isReverseCharge?: boolean;
  isIgi?: boolean;
  postingDateAdjusted?: boolean;
  postingDateReason?: string | null;
};
type Doc = {
  file: string; error?: string; loading?: boolean; scanned: boolean; currency: string; ids: string[];
  candidates: Candidate[]; vendor: Candidate | null; history: HistoryInvoice[]; suggestion: Suggestion | null;
  existing: { no: string; status: string }[]; warnings: string[];
  pages?: number[]; originalFile?: string; isSplitDoc?: boolean;
  recipientMismatch?: {
    isMismatch: boolean;
    recipientName?: string;
    recipientVat?: string;
    companyName: string;
    companyVat?: string;
  };
  detectedDeliveryNotes?: string[];
  rawText?: string;
  suggestedVendor?: {
    name?: string;
    vat?: string;
    address?: string;
    city?: string;
    postalCode?: string;
    phone?: string;
    country?: string;
    iban?: string;
  };
};
// Valores editables de cada factura antes de crearla (importes como texto, formato es-ES)
type FormLine = Omit<Line, 'quantity' | 'unitCost' | 'vatAmount'> & { quantity: string; unitCost: string; vatAmount: string; shortcutDimension1Code?: string; shortcutDimension2Code?: string; deferralCode?: string };
type Form = {
  documentType: 'invoice' | 'credit_note';
  invoiceNo: string;
  invoiceDate: string;
  postingDate: string;
  dueDate: string;
  postingDescription: string;
  lines: FormLine[];
};
type Status = { saving?: boolean; created?: { id: string; no: string; net: number | null; total: number | null; currency: string }; warnings?: string[]; error?: string | null };

const nf = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (v: number | null | undefined) => (v == null ? '—' : nf.format(v));
const toNum = (s: string) => parseFloat(String(s).replace(/\./g, '').replace(',', '.')) || 0;
const toText = (v: number) => String(v).replace('.', ',');
const input = 'border border-gray-300 rounded-lg px-2 py-1.5 text-sm bg-white';
const LINE_TYPES = ['Item', 'Account', 'Resource', 'Fixed Asset', 'Charge', 'Comment'];
const blank: FormLine = { lineType: 'Account', number: '', description: '', description2: '', quantity: '1', unitCost: '0', taxCode: 'IVA21', vatAmount: '0', shortcutDimension1Code: '', shortcutDimension2Code: '', deferralCode: '' };

// Adjunto (no se lee): va a su factura (target = nombre del PDF de la factura) al enviarla a BC
type Attachment = { file: File; target: string; done?: string; error?: string };
// Fila de "Factura + adjuntos" antes de procesar
type Row = { id: number; invoice: File | null; attachments: File[] };
const emptyRow = (): Row => ({ id: Date.now() + Math.random(), invoice: null, attachments: [] });

const isValidIsoDate = (d: string | null | undefined): boolean => {
  if (!d || typeof d !== 'string') return false;
  const m = d.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = parseInt(m[1], 10), mo = parseInt(m[2], 10), day = parseInt(m[3], 10);
  return y >= 1990 && y <= 2099 && mo >= 1 && mo <= 12 && day >= 1 && day <= 31;
};

const resolveCompanyTaxCode = (rawCode: string, lineVat: number | undefined, taxGroups?: TaxGroup[]): string => {
  if (!taxGroups || taxGroups.length === 0) return rawCode;
  if (taxGroups.some(tg => tg.code === rawCode)) return rawCode;
  const c = (rawCode || '').toUpperCase().replace(/\s/g, '');
  // El mismo código escrito de otra forma en esta empresa: «IGI9.5» ↔ «IGI9,5», «IVA21» ↔ «IVA 21»
  const same = taxGroups.find(tg => tg.code.toUpperCase().replace(/\s/g, '').replace(',', '.') === c.replace(',', '.'));
  if (same) return same.code;
  const isZero = c === '*' || c.includes('EXENTO') || c.includes('NOSUJETO') || c.includes('SINIVA') || c.includes('SUPLIDO') || c === '0' || c === 'IGI0' || c === 'IVA0';
  if (isZero) {
    // Antes el código de exento que los de importación (DUA) o autorepercutidos, que también son 0 €
    const zeros = taxGroups.filter(tg => tg.rate === 0);
    const zeroGroup = zeros.find(tg => /exen|exem/i.test(tg.code)) || zeros.find(tg => !/dua|^igi-?ar|ar$/i.test(tg.code)) || zeros[0];
    if (zeroGroup) return zeroGroup.code;
  }
  const byRate = (c.match(/^(?:IGI|IVA)(\d{1,2}(?:[.,]\d)?)$/) || [])[1];
  if (byRate) {
    const g = taxGroups.find(tg => tg.rate === Number(byRate.replace(',', '.')));
    if (g) return g.code;
  }
  if (c.includes('21')) {
    const g21 = taxGroups.find(tg => tg.rate === 21);
    if (g21) return g21.code;
  }
  if (c.includes('10')) {
    const g10 = taxGroups.find(tg => tg.rate === 10);
    if (g10) return g10.code;
  }
  if (c.includes('4.5') || c.includes('4,5')) {
    const g45 = taxGroups.find(tg => tg.rate === 4.5);
    if (g45) return g45.code;
  }
  if (c.includes('4')) {
    const g4 = taxGroups.find(tg => tg.rate === 4);
    if (g4) return g4.code;
  }
  return rawCode;
};

const toForm = (s: Suggestion | null, accountsMap?: Map<string, string>, itemsMap?: Map<string, string>, taxGroups?: TaxGroup[]): Form => ({
  documentType: (s?.documentType as 'invoice' | 'credit_note') || 'invoice',
  invoiceNo: s?.invoiceNo || '', invoiceDate: s?.invoiceDate || '', postingDate: s?.postingDate || '', dueDate: isValidIsoDate(s?.dueDate) ? s!.dueDate : '',
  postingDescription: s?.postingDescription || '',
  lines: (s?.lines || []).map(l => {
    let desc = l.description || '';
    const isSuplidoExempt = (l.taxCode === 'EXENTO' || l.taxCode === '*' || l.vatAmount === 0) && /suplido|exento/i.test(desc);
    if (l.lineType === 'Account' && l.number && accountsMap?.has(l.number)) {
      const accName = accountsMap.get(l.number)!;
      desc = isSuplidoExempt ? `${accName} (Suplidos - Exento)` : accName;
    } else if (l.lineType === 'Item' && l.number && itemsMap?.has(l.number)) {
      const itmName = itemsMap.get(l.number)!;
      desc = isSuplidoExempt ? `${itmName} (Suplidos - Exento)` : itmName;
    }
    const resolvedTaxCode = resolveCompanyTaxCode(l.taxCode, l.vatAmount, taxGroups);
    return {
      ...l,
      taxCode: resolvedTaxCode,
      description: desc,
      quantity: toText(l.quantity),
      unitCost: toText(l.unitCost),
      vatAmount: s?.isReverseCharge ? '0,00' : (l.vatAmount != null ? toText(l.vatAmount) : '0,00'),
      shortcutDimension1Code: l.shortcutDimension1Code || '',
      shortcutDimension2Code: l.shortcutDimension2Code || '',
      deferralCode: l.deferralCode || '',
    };
  }),
});

// OCR: facturas de proveedor en PDF → Purchase Invoice sin registrar en BC, con las líneas como en las facturas
// anteriores del mismo proveedor
export default function OcrPage() {
  const { selectedCompany } = useCompany();
  const [files, setFiles] = useState<File[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [forms, setForms] = useState<Record<string, Form>>({});
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // Pendientes de procesar: opción 1 (solo facturas) y opción 2 (filas factura + adjuntos)
  const [batch, setBatch] = useState<File[]>([]);
  const [rows, setRows] = useState<Row[]>([emptyRow()]);
  const [notice, setNotice] = useState<string | null>(null);
  const [modalVendorDoc, setModalVendorDoc] = useState<Doc | null>(null);
  const [modalVendorInitialOverride, setModalVendorInitialOverride] = useState<{ name?: string; vat?: string } | null>(null);
  const [companyCountry, setCompanyCountry] = useState<string>('ES');
  const [companyVendors, setCompanyVendors] = useState<BcVendor[]>([]);
  const [isRefreshingVendors, setIsRefreshingVendors] = useState<boolean>(false);
  const [showGeminiModal, setShowGeminiModal] = useState<boolean>(false);
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(false);
  const [showOutlookModal, setShowOutlookModal] = useState<boolean>(false);

  useEffect(() => {
    const localKey = typeof window !== 'undefined' ? localStorage.getItem('ocr:gemini_api_key') || '' : '';
    if (localKey && localKey.length > 10) {
      setGeminiConfigured(true);
    }
    fetch('/api/ocr/gemini-config')
      .then(res => res.json())
      .then(data => {
        if (data.hasKey) {
          setGeminiConfigured(true);
        } else if (!localKey) {
          setGeminiConfigured(false);
        }
      })
      .catch(() => {});
  }, []);

  const reprocessFile = (fileName: string) => {
    const file = files.find(f => f.name === fileName);
    if (file) {
      parse(file);
    }
  };

  const refreshCompanyVendors = async () => {
    if (!selectedCompany || selectedCompany === 'ALL') return;
    setIsRefreshingVendors(true);
    try {
      const res = await fetch(`/api/ocr/vendors?company=${encodeURIComponent(selectedCompany)}&refresh=true`);
      const data = await res.json();
      if (Array.isArray(data.vendors)) {
        setCompanyVendors(data.vendors);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsRefreshingVendors(false);
    }
  };
  const [fiscalSetup, setFiscalSetup] = useState<{ country: 'ES' | 'AD'; isAndorra: boolean; taxLabel: 'IVA' | 'IGI'; idLabel: 'CIF / NIF' | 'NRT'; defaultTaxCode: string } | null>(null);
  // Cuadro sobre el que se está arrastrando ("<fila>:invoice" / "<fila>:att")
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<BcAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState<boolean>(false);
  const [items, setItems] = useState<BcItem[]>([]);
  const [loadingItems, setLoadingItems] = useState<boolean>(false);
  const [dimensionsData, setDimensionsData] = useState<BcDimensionsResponse | null>(null);
  const [loadingDimensions, setLoadingDimensions] = useState<boolean>(false);
  const [deferralsData, setDeferralsData] = useState<BcDeferralsResponse | null>(null);
  const [loadingDeferrals, setLoadingDeferrals] = useState<boolean>(false);
  const [showDeferralHelp, setShowDeferralHelp] = useState<boolean>(false);

  const refreshDeferrals = async () => {
    if (!selectedCompany || selectedCompany === 'ALL') return;
    setLoadingDeferrals(true);
    try {
      const r = await fetch(`/api/deferrals?company=${encodeURIComponent(selectedCompany)}&refresh=true`);
      const data = await r.json();
      if (data && Array.isArray(data.templates)) {
        setDeferralsData(data);
      }
    } catch (err) {
      console.warn('Error recargando códigos de fraccionamiento:', err);
    } finally {
      setLoadingDeferrals(false);
    }
  };
  const [taxGroups, setTaxGroups] = useState<TaxGroup[]>([
    { code: 'IVA21', name: 'IVA 21%', rate: 21 },
    { code: 'IVA10', name: 'IVA 10%', rate: 10 },
    { code: 'IVA4', name: 'IVA 4%', rate: 4 },
    { code: 'IVA5', name: 'IVA 5%', rate: 5 },
    { code: 'IGI4.5', name: 'IGI General 4.5%', rate: 4.5 },
    { code: 'IGI1', name: 'IGI Reduït 1%', rate: 1 },
    { code: 'IGI2.5', name: 'IGI Especial 2.5%', rate: 2.5 },
    { code: 'IGI9.5', name: 'IGI Incrementat 9.5%', rate: 9.5 },
    { code: 'EXENTO', name: 'Exento (0%)', rate: 0 },
    { code: 'NO SUJETO', name: 'No sujeto (0%)', rate: 0 },
  ]);

  useEffect(() => {
    if (!selectedCompany || selectedCompany === 'ALL') return;
    let active = true;
    setCompanyVendors([]);
    setDimensionsData(null);
    setDeferralsData(null);
    setLoadingAccounts(true);
    fetch(`/api/accounts?company=${encodeURIComponent(selectedCompany)}`)
      .then(r => r.json())
      .then(data => {
        if (active && Array.isArray(data.accounts)) {
          setAccounts(data.accounts);
        }
      })
      .catch(console.error)
      .finally(() => {
        if (active) setLoadingAccounts(false);
      });

    setLoadingItems(true);
    fetch(`/api/items?company=${encodeURIComponent(selectedCompany)}`)
      .then(r => r.json())
      .then(data => {
        if (active && Array.isArray(data.items)) {
          setItems(data.items);
        }
      })
      .catch(console.error)
      .finally(() => {
        if (active) setLoadingItems(false);
      });

    setLoadingDimensions(true);
    fetch(`/api/dimensions?company=${encodeURIComponent(selectedCompany)}`)
      .then(r => r.json())
      .then(data => {
        if (active && data && Array.isArray(data.dimensions)) {
          setDimensionsData(data);
        }
      })
      .catch(err => console.warn('Error cargando dimensiones:', err))
      .finally(() => {
        if (active) setLoadingDimensions(false);
      });

    setLoadingDeferrals(true);
    fetch(`/api/deferrals?company=${encodeURIComponent(selectedCompany)}`)
      .then(r => r.json())
      .then(data => {
        if (active && data && Array.isArray(data.templates)) {
          setDeferralsData(data);
        }
      })
      .catch(err => console.warn('Error cargando códigos de fraccionamiento:', err))
      .finally(() => {
        if (active) setLoadingDeferrals(false);
      });

    fetch(`/api/tax-groups?company=${encodeURIComponent(selectedCompany)}`)
      .then(r => r.json())
      .then(data => {
        if (active && Array.isArray(data.taxGroups) && data.taxGroups.length > 0) {
          setTaxGroups(data.taxGroups);
        }
      })
      .catch(console.error);

    fetch(`/api/company-setup?company=${encodeURIComponent(selectedCompany)}`)
      .then(r => r.json())
      .then(data => {
        if (active && data.setup) {
          setFiscalSetup(data.setup);
          if (data.setup.country) setCompanyCountry(data.setup.country);
        }
      })
      .catch(console.error);

    fetch(`/api/ocr/vendors?company=${encodeURIComponent(selectedCompany)}&refresh=true`)
      .then(r => r.json())
      .then(data => {
        if (active && Array.isArray(data.vendors)) {
          setCompanyVendors(data.vendors);
        }
      })
      .catch(console.error);

    fetch(`/api/vendors?company=${encodeURIComponent(selectedCompany)}`)
      .then(r => r.json())
      .then(data => {
        if (active && data.companyCountry) {
          setCompanyCountry(data.companyCountry);
        }
      })
      .catch(console.error);

    return () => { active = false; };
  }, [selectedCompany]);

  // Auto-enriquecer descripciones de líneas con la descripción de la cuenta o del producto y normalizar taxCode con los grupos de la empresa
  useEffect(() => {
    if (!accounts.length && !items.length && !taxGroups.length) return;
    const accMap = new Map(accounts.map(a => [a.number, a.name]));
    const itmMap = new Map(items.map(it => [it.number, it.name]));
    setForms(prev => {
      let changed = false;
      const next: Record<string, Form> = {};
      for (const [file, form] of Object.entries(prev)) {
        const newLines = form.lines.map(line => {
          let updatedDesc = line.description;
          if (line.lineType === 'Account' && line.number && accMap.has(line.number)) {
            const accName = accMap.get(line.number)!;
            if (!line.description || line.description === 'Gasto según factura' || line.description === 'Gasto proveedor' || /^(?:factura|abono)\s+\w+/i.test(line.description)) {
              updatedDesc = accName;
              changed = true;
            }
          } else if (line.lineType === 'Item' && line.number && itmMap.has(line.number)) {
            const itmName = itmMap.get(line.number)!;
            if (!line.description || line.description === 'Gasto según factura' || line.description === 'Gasto proveedor' || /^(?:factura|abono)\s+\w+/i.test(line.description)) {
              updatedDesc = itmName;
              changed = true;
            }
          }
          const resolvedTax = resolveCompanyTaxCode(line.taxCode, toNum(line.vatAmount), taxGroups);
          if (resolvedTax !== line.taxCode) {
            changed = true;
          }
          return (updatedDesc !== line.description || resolvedTax !== line.taxCode)
            ? { ...line, description: updatedDesc, taxCode: resolvedTax }
            : line;
        });
        next[file] = { ...form, lines: newLines };
      }
      return changed ? next : prev;
    });
  }, [accounts, items, taxGroups]);

  // Un PDF por llamada (límite de 4,5 MB por petición en Vercel), dos a la vez
  const parse = async (file: File, vendor?: string) => {
    setDocs(l => l.map(d => (d.file === file.name ? { ...d, loading: true, error: undefined } : d)));
    try {
      const form = new FormData();
      form.append('file', file);
      if (vendor) form.append('vendor', vendor);
      if (selectedCompany) form.append('company', selectedCompany);
      const localGeminiKey = typeof window !== 'undefined' ? localStorage.getItem('ocr:gemini_api_key') || '' : '';
      if (localGeminiKey) form.append('geminiApiKey', localGeminiKey);
      const res = await fetch(`/api/ocr/parse?company=${encodeURIComponent(selectedCompany || '')}`, {
        method: 'POST',
        body: form,
        headers: {
          ...(selectedCompany ? { 'x-bc-company': selectedCompany } : {}),
          ...(localGeminiKey ? { 'x-gemini-key': localGeminiKey } : {}),
        },
      });
      let json: any;
      const rawText = await res.text();
      try {
        json = JSON.parse(rawText);
      } catch {
        throw new Error(
          res.status === 504
            ? 'El servidor tardó más de 15 segundos en procesar el documento. Intenta subir menos páginas a la vez.'
            : `El servidor devolvió un error inesperado (${res.status}).`
        );
      }
      if (!res.ok) throw new Error(json.error || 'Error al leer el PDF');

      // Si el PDF contiene más de una factura o abono unificado:
      if (json.multiDoc && Array.isArray(json.documents) && json.documents.length > 0) {
        const accMap = new Map(accounts.map(a => [a.number, a.name]));
        const itmMap = new Map(items.map(it => [it.number, it.name]));
        const newFiles: File[] = [];
        const newDocs: Doc[] = [];
        const newForms: Record<string, Form> = {};
        const newStatus: Record<string, any> = {};

        for (const docResult of json.documents) {
          let subFile: File;
          if (docResult.pdfBase64) {
            const byteChars = atob(docResult.pdfBase64);
            const byteArr = new Uint8Array(byteChars.length);
            for (let i = 0; i < byteChars.length; i++) byteArr[i] = byteChars.charCodeAt(i);
            subFile = new File([byteArr], docResult.file, { type: 'application/pdf' });
          } else {
            subFile = new File([], docResult.file, { type: 'application/pdf' });
          }
          newFiles.push(subFile);
          newDocs.push({
            ...docResult,
            loading: false,
          });
          newForms[docResult.file] = toForm(docResult.suggestion, accMap, itmMap, taxGroups);
          newStatus[docResult.file] = {};
        }

        setFiles(prev => [...prev.filter(f => f.name !== file.name), ...newFiles]);
        setDocs(prev => [...prev.filter(doc => doc.file !== file.name), ...newDocs]);
        setForms(prev => {
          const { [file.name]: _, ...rest } = prev;
          return { ...rest, ...newForms };
        });
        setStatus(prev => {
          const { [file.name]: _, ...rest } = prev;
          return { ...rest, ...newStatus };
        });
        setSelected(prev => {
          const next = new Set(prev);
          next.delete(file.name);
          newDocs.forEach(d => { if (d.vendor) next.add(d.file); });
          return next;
        });
        setNotice(`PDF unificado "${file.name}" dividido con éxito en ${newDocs.length} documentos independientes.`);
        return;
      }

      setDocs(l => l.map(d => (d.file === file.name ? { ...json, file: file.name, loading: false } : d)));
      const accMap = new Map(accounts.map(a => [a.number, a.name]));
      const itmMap = new Map(items.map(it => [it.number, it.name]));
      setForms(f => ({ ...f, [file.name]: toForm(json.suggestion, accMap, itmMap, taxGroups) }));
      setStatus(s => ({ ...s, [file.name]: {} }));
      if (json.vendor) setSelected(prev => new Set(prev).add(file.name));
    } catch (e: any) {
      setDocs(l => l.map(d => (d.file === file.name ? { ...d, loading: false, error: e.message } : d)));
    }
  };
  const read = async (list: File[]) => {
    const pdfs = list.filter(f => isPdf(f) && !files.some(x => x.name === f.name));
    const dup = list.filter(f => files.some(x => x.name === f.name));
    setNotice(dup.length ? `Ya están en la lista y no se procesan otra vez: ${dup.map(f => f.name).join(', ')}` : null);
    if (!pdfs.length) return;
    setFiles(l => [...l, ...pdfs]);
    setDocs(l => [...l, ...pdfs.map(f => ({ file: f.name, loading: true, scanned: false, currency: '', ids: [], candidates: [], vendor: null, history: [], suggestion: null, existing: [], warnings: [] }))]);
    const queue = [...pdfs];
    await Promise.all([0, 1].map(async () => { for (let f = queue.shift(); f; f = queue.shift()) await parse(f); }));
  };

  const setField = (file: string, k: Exclude<keyof Form, 'lines'>, v: string) => setForms(f => ({ ...f, [file]: { ...f[file], [k]: v } }));
  const setLine = (file: string, i: number, k: keyof FormLine, v: string) =>
    setForms(f => ({ ...f, [file]: { ...f[file], lines: f[file].lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)) } }));
  const addLine = (file: string, from?: Line) => {
    let initialDesc = from?.description || '';
    if (from?.lineType === 'Account' && from.number && accounts.some(a => a.number === from.number)) {
      initialDesc = accounts.find(a => a.number === from.number)!.name;
    } else if (from?.lineType === 'Item' && from.number && items.some(it => it.number === from.number)) {
      initialDesc = items.find(it => it.number === from.number)!.name;
    }
    setForms(f => ({
      ...f,
      [file]: {
        ...f[file],
        lines: [
          ...f[file].lines,
          from
            ? { ...from, description: initialDesc, quantity: toText(from.quantity), unitCost: toText(from.unitCost), vatAmount: toText(from.vatAmount ?? 0) }
            : { ...blank, taxCode: (companyCountry === 'AD' || fiscalSetup?.isAndorra) ? 'IGI4.5' : 'IVA21' },
        ],
      },
    }));
  };
  const removeLine = (file: string, i: number) => setForms(f => ({ ...f, [file]: { ...f[file], lines: f[file].lines.filter((_, j) => j !== i) } }));
  const remove = (file: string) => {
    setDocs(l => l.filter(d => d.file !== file));
    setFiles(l => l.filter(f => f.name !== file));
    setForms(({ [file]: _f, ...rest }) => rest);
    setStatus(({ [file]: _s, ...rest }) => rest);
    setSelected(prev => { const n = new Set(prev); n.delete(file); return n; });
    setAttachments(l => l.filter(a => a.target !== file));
  };

  // Permitir pegar PDFs directamente con Ctrl+V desde el explorador de archivos
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const pasted = Array.from(e.clipboardData?.files || []);
      if (pasted.length > 0) {
        e.preventDefault();
        void toBatch(pasted);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  // Opción 1: cada PDF es una factura
  const addBatch = (list: File[]) => setBatch(b => [...b, ...list.filter(f => isPdf(f) && !b.some(x => x.name === f.name))]);
  // Ficheros elegidos o soltados: PDFs, o correos de Outlook (.msg/.eml) de los que se sacan sus PDFs
  const expand = async (list: File[], types: string[] = []) => {
    if (!list.length) {
      const isOutlookWeb = types.some(t => /attachment|outlook|ms-office/i.test(t));
      setNotice(
        isOutlookWeb
          ? 'Nuevo Outlook / Outlook Web no permite entregar el PDF al arrastrarlo fuera de Outlook. Usa el botón «Leer Outlook» para importar el PDF directamente desde tu buzón (o descárgalo y pégalo con Ctrl+V).'
          : `No ha llegado ningún fichero${types.length ? ` (el navegador ha recibido: ${types.join(', ')})` : ''}. Puedes usar «Leer Outlook», elegir el PDF o pegarlo con Ctrl+V.`
      );
      return [];
    }
    const { pdfs, notes } = await expandFiles(list);
    setNotice(notes.length ? notes.join(' · ') : null);
    return pdfs;
  };
  const toBatch = async (list: File[], types?: string[]) => addBatch(await expand(list, types));
  // Fila: al cuadro de adjuntos todo son adjuntos; a la factura o a la fila sin factura, el que parece la factura
  // (por el nombre) es la factura y el resto adjuntos
  const toRow = async (r: Row, list: File[], box: 'invoice' | 'att' | 'row', types?: string[]) => {
    const pdfs = await expand(list, types);
    if (!pdfs.length) return;
    if (box === 'att' || r.invoice) { addRowAttachments(r.id, pdfs); return; }
    const { invoice, rest } = pickInvoice(pdfs);
    setRowInvoice(r.id, invoice);
    if (rest.length) addRowAttachments(r.id, rest);
  };
  const processBatch = () => { const list = batch; setBatch([]); read(list); };
  // Opción 2: filas factura + adjuntos; al poner la factura en la última fila se añade otra vacía
  const setRowInvoice = (id: number, f: File | null) => setRows(rs => {
    const next = rs.map(r => (r.id === id ? { ...r, invoice: f } : r));
    return next[next.length - 1].invoice ? [...next, emptyRow()] : next;
  });
  const addRowAttachments = (id: number, list: File[]) =>
    setRows(rs => rs.map(r => (r.id === id ? { ...r, attachments: [...r.attachments, ...list.filter(f => !r.attachments.some(x => x.name === f.name))] } : r)));
  const removeRowAttachment = (id: number, name: string) => setRows(rs => rs.map(r => (r.id === id ? { ...r, attachments: r.attachments.filter(a => a.name !== name) } : r)));
  const removeRow = (id: number) => setRows(rs => { const next = rs.filter(r => r.id !== id); return next.length && !next[next.length - 1].invoice ? next : [...next, emptyRow()]; });
  const filledRows = rows.filter(r => r.invoice);
  // Arrastrar ficheros sobre un cuadro de la fila (factura o adjuntos)
  const drop = (key: string, onFiles: (l: File[], types: string[]) => void) => ({
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); setDragOver(key); },
    onDragLeave: () => setDragOver(k => (k === key ? null : k)),
    onDrop: async (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); setDragOver(null); const d = await droppedFiles(e); onFiles(d.files, d.types); },
  });
  const processRows = () => {
    const ready = filledRows.filter(r => !files.some(x => x.name === r.invoice!.name));
    setAttachments(a => [...a, ...ready.flatMap(r => r.attachments.map(f => ({ file: f, target: r.invoice!.name })))]);
    setRows([emptyRow()]);
    read(filledRows.map(r => r.invoice!));
  };
  const uploadAttachments = async (file: string, id: string) => {
    for (const a of attachments.filter(x => x.target === file && !x.done)) {
      try {
        const form = new FormData();
        form.append('id', id);
        form.append('file', a.file);
        const res = await fetch('/api/ocr/attach', { method: 'POST', body: form });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Error al adjuntar');
        setAttachments(l => l.map(x => (x.file === a.file ? { ...x, done: id, error: undefined } : x)));
      } catch (e: any) {
        setAttachments(l => l.map(x => (x.file === a.file ? { ...x, error: e.message } : x)));
      }
    }
  };

  const changeVendor = (d: Doc, vendor: string) => { const f = files.find(x => x.name === d.file); if (f && vendor) parse(f, vendor); };

  const handleVendorCreated = async (newVendor: VendorCandidate) => {
    if (!modalVendorDoc) return;
    const targetFile = modalVendorDoc.file;

    setDocs(prev =>
      prev.map(doc => {
        if (doc.file === targetFile) {
          return {
            ...doc,
            vendor: newVendor,
            candidates: [newVendor, ...doc.candidates.filter(c => c.number !== newVendor.number)],
          };
        }
        return doc;
      })
    );

    setSelected(prev => new Set(prev).add(targetFile));
    setNotice(`✅ Proveedor ${newVendor.number} - ${newVendor.name} creado con éxito en Business Central y asignado a la factura.`);

    if (modalVendorDoc.ids?.length) {
      try {
        await fetch('/api/ocr/learn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            company: selectedCompany,
            ids: modalVendorDoc.ids,
            vendor: newVendor.number,
          }),
        });
      } catch (err) {
        console.warn('Error registrando aprendizaje de proveedor:', err);
      }
    }

    setModalVendorDoc(null);
  };

  const create = async (d: Doc, confirmed = false): Promise<boolean> => {
    const f = forms[d.file];
    const isCredit = f?.documentType === 'credit_note';
    const docLabel = isCredit ? 'el abono' : 'la factura';
    if (!d.vendor || !f.invoiceNo.trim()) { setStatus(s => ({ ...s, [d.file]: { error: `Elige el proveedor y escribe el nº de ${isCredit ? 'abono' : 'factura'}.` } })); return false; }
    const force = d.existing.length > 0;
    if (force && !confirmed && !confirm(`El documento ${f.invoiceNo} de ${d.vendor.name} ya existe en BC (${d.existing.map(e => e.no).join(', ')}). ¿Crearlo de nuevo?`)) return false;
    setStatus(s => ({ ...s, [d.file]: { saving: true } }));
    try {
      const form = new FormData();
      if (selectedCompany) form.append('company', selectedCompany);
      form.append('data', JSON.stringify({
        company: selectedCompany,
        documentType: f.documentType,
        vendor: d.vendor.number, invoiceNo: f.invoiceNo.trim(), invoiceDate: f.invoiceDate, postingDate: f.postingDate, dueDate: isValidIsoDate(f.dueDate) ? f.dueDate : '',
        currency: d.suggestion?.currency || d.currency || d.vendor?.currency || 'EUR',
        postingDescription: f.postingDescription, ids: d.ids, force,
        lines: f.lines.map(l => ({ ...l, quantity: toNum(l.quantity), unitCost: toNum(l.unitCost), vatAmount: toNum(l.vatAmount) })),
      }));
      const pdf = files.find(x => x.name === d.file);
      if (pdf) form.append('pdf', pdf);
      const res = await fetch(`/api/ocr/create?company=${encodeURIComponent(selectedCompany || '')}`, {
        method: 'POST',
        body: form,
        headers: selectedCompany ? { 'x-bc-company': selectedCompany } : {},
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Error al crear ${docLabel}`);
      const docNo = json.no || json.number || json.id || '';
      const createWarnings: string[] = Array.isArray(json.warnings) ? json.warnings.filter(Boolean) : [];
      setNotice(
        createWarnings.length > 0
          ? `✅ ${isCredit ? 'Abono' : 'Factura'} ${f.invoiceNo} creada en BC (Nº ${docNo}). ⚠️ ${createWarnings.join(' · ')}`
          : `✅ ${isCredit ? 'Abono' : 'Factura'} ${f.invoiceNo} creada con éxito en BC (Nº ${docNo}).`
      );
      try {
        await uploadAttachments(d.file, json.id);
      } catch (attErr) {
        console.warn('Error subiendo adjuntos secundarios:', attErr);
      }
      remove(d.file);
      return true;
    } catch (e: any) {
      setStatus(s => ({ ...s, [d.file]: { error: e.message, saving: false } }));
      return false;
    }
  };
  const ready = (d: Doc) => !d.error && !d.loading && !!d.vendor && !status[d.file]?.created;
  const toSend = docs.filter(d => ready(d) && selected.has(d.file));
  const createSelected = async () => {
    const again = toSend.filter(d => d.existing.length);
    if (again.length && !confirm(`${again.length} de las ${toSend.length} facturas ya existen en BC (${again.map(d => forms[d.file]?.invoiceNo).join(', ')}). ¿Crearlas de nuevo también?`)) return;
    let count = 0;
    for (const d of toSend) {
      const ok = await create(d, true);
      if (ok) count++;
    }
    if (count > 1) {
      setNotice(`✅ Se han creado y enviado ${count} documentos a Business Central con éxito.`);
    }
  };
  const toggle = (file: string) => setSelected(prev => { const n = new Set(prev); if (n.has(file)) n.delete(file); else n.add(file); return n; });
  const valid = docs.filter(ready);
  const allSelected = valid.length > 0 && valid.every(d => selected.has(d.file));

  return (
    <div className="app-page-canvas min-h-full pb-24">
      <div className="w-full px-3 sm:px-6 lg:px-8 pt-6 space-y-4 max-w-[1850px] mx-auto">
        <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-3xl font-black text-gray-900 tracking-tight flex items-center gap-2">
              <ScanText /> OCR Facturas Compra
              <span className="text-xs px-2.5 py-0.5 rounded-full font-semibold bg-indigo-100 text-indigo-800 border border-indigo-200">
                Proveedores
              </span>
            </h1>
            <p className="text-gray-500 mt-1 text-sm">
              Sube facturas de proveedor en PDF: se reconoce el proveedor y se proponen la cabecera y las líneas igual que en sus últimas facturas registradas en BC ({selectedCompany}).
              Revisa y crea cada una como Purchase Invoice sin registrar, con el PDF adjunto; regístrala (Post) en BC.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => setShowOutlookModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border shadow-2xs transition-all cursor-pointer bg-sky-50 text-sky-800 border-sky-200 hover:bg-sky-100"
              title="Leer correos con facturas PDF directamente desde un buzón de Outlook (Microsoft 365)"
            >
              <Mail size={14} className="text-sky-600" />
              <span>Leer Outlook</span>
            </button>
            <button
              type="button"
              onClick={() => setShowGeminiModal(true)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border shadow-2xs transition-all cursor-pointer ${
                geminiConfigured
                  ? 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100'
                  : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
              }`}
              title="Configurar IA Gemini Vision para transcripción automática de fotocopias y documentos difíciles"
            >
              <Sparkles size={14} className={geminiConfigured ? 'text-purple-600' : 'text-gray-400'} />
              <span>IA Gemini Vision</span>
              <span className={`w-2 h-2 rounded-full ${geminiConfigured ? 'bg-emerald-500 ring-2 ring-emerald-200' : 'bg-gray-300'}`} />
            </button>
            <div className="flex items-center bg-gray-200/80 p-1 rounded-xl text-xs font-semibold shrink-0">
              <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-indigo-900 shadow-sm border border-gray-200 font-bold">
                <ShoppingCart size={14} className="text-indigo-600" /> Facturas Compra
              </span>
              <Link
                href="/ocr-ventas"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-gray-600 hover:text-gray-900 transition-colors"
              >
                <TrendingUp size={14} /> Facturas Venta
              </Link>
            </div>
          </div>
        </header>

        {selectedCompany === 'ALL' ? (
          <div className="bg-white border rounded-lg p-4 text-sm text-gray-600">Selecciona una empresa en el menú.</div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2 items-start">
            {/* Opción 1: varios PDFs, cada uno una factura */}
            <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3"
              onDragOver={e => e.preventDefault()}
              onDrop={async e => { e.preventDefault(); const d = await droppedFiles(e); toBatch(d.files, d.types); }}>
              <div>
                <p className="font-bold text-gray-900">1 · Solo facturas</p>
                <p className="text-xs text-gray-500">Cada PDF es una factura. Elige o arrastra todos los que quieras, también desde Outlook (adjuntos o el correo entero).</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="cursor-pointer inline-flex items-center gap-2 bg-white border border-gray-300 text-gray-900 text-sm font-semibold px-4 py-2 rounded-lg hover:bg-gray-50">
                  <Upload size={16} /> Elegir facturas PDF
                  <input type="file" accept={ACCEPT} multiple className="hidden" onChange={e => { toBatch(Array.from(e.target.files || [])); e.target.value = ''; }} />
                </label>
                <button
                  type="button"
                  onClick={() => setShowOutlookModal(true)}
                  className="inline-flex items-center gap-2 bg-sky-50 border border-sky-200 text-sky-900 text-sm font-semibold px-3.5 py-2 rounded-lg hover:bg-sky-100 cursor-pointer"
                >
                  <Mail size={16} className="text-sky-600" /> Desde Outlook
                </button>
                <button onClick={processBatch} disabled={!batch.length}
                  className="ml-auto inline-flex items-center gap-2 bg-black text-white text-sm font-semibold px-4 py-2 rounded-lg hover:bg-gray-800 disabled:opacity-40">
                  <ScanText size={16} /> Procesar{batch.length ? ` (${batch.length})` : ''}
                </button>
              </div>
              {batch.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {batch.map(f => <FileChip key={f.name} name={f.name} onRemove={() => setBatch(b => b.filter(x => x !== f))} />)}
                </div>
              ) : <p className="text-sm text-gray-400 border border-dashed border-gray-300 rounded-lg px-3 py-4 text-center">Arrastra aquí las facturas</p>}
            </div>

            {/* Opción 2: una fila por factura con sus adjuntos */}
            <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
              <div className="flex items-start gap-3">
                <div>
                  <p className="font-bold text-gray-900">2 · Factura + adjuntos</p>
                  <p className="text-xs text-gray-500">Una fila por factura: se lee la factura y los adjuntos se añaden como Attachment al enviarla a BC.</p>
                </div>
                <button onClick={processRows} disabled={!filledRows.length}
                  className="ml-auto inline-flex items-center gap-2 bg-black text-white text-sm font-semibold px-4 py-2 rounded-lg hover:bg-gray-800 disabled:opacity-40">
                  <ScanText size={16} /> Procesar{filledRows.length ? ` (${filledRows.length})` : ''}
                </button>
              </div>
              <div className="space-y-2">
                {rows.map((r, i) => (
                  <div key={r.id} {...drop(`${r.id}:row`, (l, t) => toRow(r, l, 'row', t))}
                    className={`flex flex-wrap items-center gap-2 border rounded-lg px-3 py-2 ${dragOver === `${r.id}:row` ? 'border-indigo-500 border-dashed bg-indigo-50/40' : 'border-gray-200'}`}>
                    <span className="text-xs font-bold text-gray-400 w-5">{i + 1}</span>
                    {r.invoice ? <FileChip name={r.invoice.name} strong onRemove={() => setRowInvoice(r.id, null)} /> : (
                      <label {...drop(`${r.id}:invoice`, (l, t) => toRow(r, l, 'invoice', t))}
                        className={`cursor-pointer inline-flex items-center gap-1.5 text-sm font-semibold text-gray-900 border rounded-lg px-3 py-1.5 hover:bg-gray-50 ${dragOver === `${r.id}:invoice` ? 'border-indigo-500 bg-indigo-50 border-dashed' : 'border-gray-300'}`}
                        title="Elige o arrastra aquí la factura">
                        <Upload size={14} /> Factura PDF
                        <input type="file" accept={ACCEPT} className="hidden" onChange={e => { toRow(r, Array.from(e.target.files || []), 'invoice'); e.target.value = ''; }} />
                      </label>
                    )}
                    {r.attachments.map(a => <FileChip key={a.name} name={a.name} attachment onRemove={() => removeRowAttachment(r.id, a.name)} />)}
                    <label {...(r.invoice ? drop(`${r.id}:att`, (l, t) => toRow(r, l, 'att', t)) : {})}
                      title={r.invoice ? 'Elige o arrastra aquí los adjuntos' : 'Primero la factura'}
                      className={`inline-flex items-center gap-1.5 text-sm font-semibold rounded-lg px-3 py-1.5 border ${!r.invoice ? 'text-gray-300 border-gray-200 cursor-not-allowed' : dragOver === `${r.id}:att` ? 'cursor-pointer text-gray-700 border-indigo-500 bg-indigo-50 border-dashed' : 'cursor-pointer text-gray-700 border-gray-300 hover:bg-gray-50'}`}>
                      <Paperclip size={14} /> Adjuntos
                      <input type="file" accept={ACCEPT} multiple disabled={!r.invoice} className="hidden" onChange={e => { toRow(r, Array.from(e.target.files || []), 'att'); e.target.value = ''; }} />
                    </label>
                    {(r.invoice || r.attachments.length > 0) && (
                      <button onClick={() => removeRow(r.id)} title="Quitar la fila" className="ml-auto p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50"><Trash2 size={14} /></button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {notice && (
          <div className={`rounded-lg border px-4 py-2.5 text-sm flex items-center justify-between gap-3 shadow-xs ${
            notice.startsWith('✅')
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-medium'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}>
            <span>{notice}</span>
            <div className="flex items-center gap-2 shrink-0">
              {notice.includes('Outlook') && (
                <button
                  type="button"
                  onClick={() => { setNotice(null); setShowOutlookModal(true); }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Mail size={13} /> Abrir buzón de Outlook
                </button>
              )}
              <button onClick={() => setNotice(null)} className="ml-1 text-gray-400 hover:text-gray-700 font-bold">✕</button>
            </div>
          </div>
        )}
        {(docs.some(d => d.loading) || valid.length > 1) && (
          <div className="flex flex-wrap items-center gap-3">
            {docs.some(d => d.loading) && <span className="text-sm text-gray-500 flex items-center gap-2"><RefreshCw size={14} className="animate-spin" /> Leyendo y buscando las facturas anteriores del proveedor…</span>}
            {valid.length > 1 && (
              <div className="ml-auto flex items-center gap-3">
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(valid.map(d => d.file)))} />
                  Marcar todas
                </label>
                <button onClick={createSelected} disabled={!toSend.length || Object.values(status).some(s => s.saving)}
                  className="inline-flex items-center gap-2 bg-indigo-600 text-white text-sm font-semibold px-4 py-2.5 rounded-lg hover:bg-indigo-700 disabled:opacity-40">
                  Enviar seleccionadas a BC ({toSend.length})
                </button>
              </div>
            )}
          </div>
        )}

        {docs.map(d => (
          <DocCard key={d.file} d={d} f={forms[d.file]} fileObj={files.find(x => x.name === d.file)} attachments={attachments.filter(a => a.target === d.file)}
            accounts={accounts} loadingAccounts={loadingAccounts} items={items} loadingItems={loadingItems} taxGroups={taxGroups}
            companyVendors={companyVendors} fiscalSetup={fiscalSetup} dimensionsData={dimensionsData} loadingDimensions={loadingDimensions}
            deferralsData={deferralsData} loadingDeferrals={loadingDeferrals}
            onRefreshDeferrals={refreshDeferrals} onOpenDeferralHelp={() => setShowDeferralHelp(true)}
            onRefreshVendors={refreshCompanyVendors} isRefreshingVendors={isRefreshingVendors}
            onAttachNow={() => status[d.file]?.created && uploadAttachments(d.file, status[d.file].created!.id)} st={status[d.file] || {}} selected={selected.has(d.file)}
            onToggle={() => toggle(d.file)} onRemove={() => remove(d.file)} onVendor={v => changeVendor(d, v)}
            onOpenNewVendor={(q?: string) => {
              if (q && q.trim()) {
                const trimmed = q.trim();
                if (/^[ADEFLU]?[ -]?\d{6,7}[ -]?[A-Z0-9]?$/i.test(trimmed) || (/^[A-Z0-9-]{7,12}$/i.test(trimmed) && /\d/.test(trimmed))) {
                  setModalVendorInitialOverride({ vat: trimmed });
                } else {
                  setModalVendorInitialOverride({ name: trimmed });
                }
              } else {
                setModalVendorInitialOverride(null);
              }
              setModalVendorDoc(d);
            }}
            onCreate={() => create(d)}
            setField={(k, v) => setField(d.file, k, v)} setLine={(i, k, v) => setLine(d.file, i, k, v)}
            addLine={l => addLine(d.file, l)} removeLine={i => removeLine(d.file, i)}
            geminiConfigured={geminiConfigured}
            onOpenGeminiModal={() => setShowGeminiModal(true)}
            onReprocess={() => reprocessFile(d.file)}
          />
        ))}

        {modalVendorDoc && (
          <NewVendorModal
            isOpen={!!modalVendorDoc}
            onClose={() => setModalVendorDoc(null)}
            onCreated={handleVendorCreated}
            companyCountry={companyCountry}
            company={selectedCompany !== 'ALL' ? selectedCompany : undefined}
            initialData={{
              name: modalVendorInitialOverride?.name || modalVendorDoc.suggestedVendor?.name || '',
              vat: modalVendorInitialOverride?.vat || modalVendorDoc.suggestedVendor?.vat || modalVendorDoc.ids?.find(id => id.startsWith('nrt:') || id.startsWith('cif:') || id.startsWith('vat:'))?.split(':')[1]?.replace(/^(?:ES|AD)/i, '') || '',
              address: modalVendorDoc.suggestedVendor?.address || '',
              postalCode: modalVendorDoc.suggestedVendor?.postalCode || '',
              city: modalVendorDoc.suggestedVendor?.city || '',
              phone: modalVendorDoc.suggestedVendor?.phone || '',
              country: modalVendorDoc.suggestedVendor?.country || (modalVendorDoc.ids?.some(id => id.startsWith('nrt:') || id.startsWith('cif:AD') || id.startsWith('vat:AD')) ? 'AD' : companyCountry || 'ES'),
              iban: modalVendorDoc.suggestedVendor?.iban || modalVendorDoc.ids?.find(id => id.startsWith('iban:'))?.replace('iban:', '') || '',
            }}
          />
        )}

        <GeminiConfigModal
          isOpen={showGeminiModal}
          onClose={() => setShowGeminiModal(false)}
          onSaved={(hasKey) => {
            setGeminiConfigured(hasKey);
            if (hasKey) {
              const scannedDoc = docs.find(d => d.scanned || d.warnings?.some(w => /escaneado|sin capa de texto/i.test(w)));
              if (scannedDoc) {
                reprocessFile(scannedDoc.file);
              }
            }
          }}
        />

        <OutlookMailboxModal
          open={showOutlookModal}
          onClose={() => setShowOutlookModal(false)}
          onImportFiles={(imported, processNow) => {
            if (processNow) {
              read(imported);
            } else {
              addBatch(imported);
              setNotice(`✅ ${imported.length} PDF(s) importado(s) desde Outlook a la cola. Pulsa «Procesar» para leerlos.`);
            }
          }}
        />

        {showDeferralHelp && (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setShowDeferralHelp(false)}>
            <div className="bg-white rounded-2xl shadow-xl border border-gray-200 max-w-xl w-full p-5 space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CalendarClock size={20} className="text-violet-600" />
                  <div>
                    <h3 className="font-bold text-gray-900 text-base">Códigos de fraccionamiento en Business Central</h3>
                    <p className="text-xs text-gray-500">Empresa activa: <b>{selectedCompany}</b></p>
                  </div>
                </div>
                <button type="button" onClick={() => setShowDeferralHelp(false)} className="p-1 text-gray-400 hover:text-gray-700 rounded">
                  <X size={18} />
                </button>
              </div>

              <div className="text-xs text-gray-700 space-y-2 bg-violet-50/70 border border-violet-200 rounded-xl p-3">
                <p>
                  La API estándar v2.0 de Microsoft Business Central no expone los <b>códigos de fraccionamiento</b> por defecto.
                  Para que el desplegable cargue automáticamente los códigos de <b>todas las empresas</b> de este entorno y se guarden en BC,
                  publica una sola vez estas 2 páginas en <b>Servicios web</b> (busca <i>«Servicios web»</i> en BC → <i>Nuevo</i>):
                </p>
                <div className="overflow-x-auto bg-white rounded-lg border border-violet-200">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-gray-50 text-gray-500 uppercase">
                      <tr>
                        <th className="px-2.5 py-1.5">Tipo objeto</th>
                        <th className="px-2.5 py-1.5">ID objeto</th>
                        <th className="px-2.5 py-1.5">Nombre servicio</th>
                        <th className="px-2.5 py-1.5">Para qué sirve</th>
                        <th className="px-2.5 py-1.5">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      <tr>
                        <td className="px-2.5 py-1.5">Página</td>
                        <td className="px-2.5 py-1.5 font-mono font-bold">1701</td>
                        <td className="px-2.5 py-1.5 font-mono">Deferral_Templates</td>
                        <td className="px-2.5 py-1.5">Leer desplegable por empresa</td>
                        <td className="px-2.5 py-1.5 font-semibold">
                          {deferralsData?.publishedTemplateService
                            ? <span className="text-emerald-700">✓ {deferralsData.publishedTemplateService}</span>
                            : <span className="text-amber-700">Pendiente</span>}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-2.5 py-1.5">Página</td>
                        <td className="px-2.5 py-1.5 font-mono font-bold">55</td>
                        <td className="px-2.5 py-1.5 font-mono">Purchase_Invoice_Lines</td>
                        <td className="px-2.5 py-1.5">Guardar en factura compra</td>
                        <td className="px-2.5 py-1.5 font-semibold">
                          {deferralsData?.publishedPurchaseLineService
                            ? <span className="text-emerald-700">✓ {deferralsData.publishedPurchaseLineService}</span>
                            : <span className="text-amber-700">Pendiente</span>}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] text-gray-600">
                  Marca la casilla <b>Publicado</b> en ambas filas. Se configura una única vez para todo el entorno y funciona en todas las empresas.
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-xs text-gray-500">
                  {deferralsData?.templates?.length
                    ? `✓ ${deferralsData.templates.length} código(s) detectado(s) en ${selectedCompany}`
                    : 'Aún no se detectan códigos publicados por OData en esta empresa.'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={loadingDeferrals}
                    onClick={refreshDeferrals}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white cursor-pointer"
                  >
                    <RefreshCw size={13} className={loadingDeferrals ? 'animate-spin' : ''} />
                    {loadingDeferrals ? 'Comprobando…' : 'Comprobar ahora en BC'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDeferralHelp(false)}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-gray-300 text-gray-700 hover:bg-gray-50 cursor-pointer"
                  >
                    Cerrar
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function DocCard({ d, f, fileObj, attachments, accounts, loadingAccounts, items, loadingItems, taxGroups, companyVendors = [], fiscalSetup, onRefreshVendors, isRefreshingVendors, onAttachNow, st, selected, onToggle, onRemove, onVendor, onOpenNewVendor, onCreate, setField, setLine, addLine, removeLine, dimensionsData, loadingDimensions, deferralsData, loadingDeferrals, onRefreshDeferrals, onOpenDeferralHelp, geminiConfigured, onOpenGeminiModal, onReprocess }: {
  d: Doc; f?: Form; fileObj?: File; attachments: Attachment[]; accounts: BcAccount[]; loadingAccounts?: boolean; items: BcItem[]; loadingItems?: boolean; taxGroups: TaxGroup[];
  companyVendors?: BcVendor[]; fiscalSetup?: any;
  onRefreshVendors?: () => Promise<void> | void; isRefreshingVendors?: boolean;
  onAttachNow: () => void; st: Status; selected: boolean;
  onToggle: () => void; onRemove: () => void; onVendor: (v: string) => void; onOpenNewVendor: (query?: string) => void; onCreate: () => void;
  setField: (k: Exclude<keyof Form, 'lines'>, v: string) => void; setLine: (i: number, k: keyof FormLine, v: string) => void;
  addLine: (l?: Line) => void; removeLine: (i: number) => void;
  dimensionsData?: BcDimensionsResponse | null; loadingDimensions?: boolean;
  deferralsData?: BcDeferralsResponse | null; loadingDeferrals?: boolean;
  onRefreshDeferrals?: () => void; onOpenDeferralHelp?: () => void;
  geminiConfigured?: boolean; onOpenGeminiModal?: () => void; onReprocess?: () => void;
}) {
  const { selectedCompany, setSelectedCompany, companies, tenantId, environment } = useCompany() as any;
  const [showHistory, setShowHistory] = useState(false);
  const [showDimensionsModal, setShowDimensionsModal] = useState(false);
  const [bulkDim1, setBulkDim1] = useState('');
  const [bulkDim2, setBulkDim2] = useState('');

  const dim1Name = dimensionsData?.globalDimension1Name || 'Dimensión 1';
  const dim1Code = dimensionsData?.globalDimension1Code || dimensionsData?.dimensions?.[0]?.code || 'DIM1';
  const dim1Obj = dimensionsData?.dimensions?.find(dim => dim.code.toUpperCase() === dim1Code.toUpperCase()) || dimensionsData?.dimensions?.[0];
  const dim1Values = dim1Obj?.values || [];

  const dim2Obj = dimensionsData?.globalDimension2Code
    ? dimensionsData.dimensions?.find(dim => dim.code.toUpperCase() === dimensionsData.globalDimension2Code!.toUpperCase())
    : dimensionsData?.dimensions?.find(dim => dim.isGlobal2);
  const dim2Code = dimensionsData?.globalDimension2Code || dim2Obj?.code || 'DIM2';
  const dim2Name = dimensionsData?.globalDimension2Name || dim2Obj?.name || 'Dimensión 2';
  const dim2Values = dim2Obj?.values || [];

  // Extraer valores de dimensión encontrados en el historial
  const historyDim1Values = Array.from(new Set(
    (d.history || []).flatMap(h => [h.shortcutDimension1Code, ...(h.lines || []).map(l => l.shortcutDimension1Code)]).filter(Boolean)
  )) as string[];

  const historyDim2Values = Array.from(new Set(
    (d.history || []).flatMap(h => [h.shortcutDimension2Code, ...(h.lines || []).map(l => l.shortcutDimension2Code)]).filter(Boolean)
  )) as string[];

  const allDim1Options = [...dim1Values];
  for (const hCode of historyDim1Values) {
    if (!allDim1Options.some(o => o.code.toUpperCase() === hCode.toUpperCase())) {
      allDim1Options.push({ code: hCode, name: `${hCode} (histórico)`, dimensionCode: dim1Code });
    }
  }

  const allDim2Options = [...dim2Values];
  for (const hCode of historyDim2Values) {
    if (!allDim2Options.some(o => o.code.toUpperCase() === hCode.toUpperCase())) {
      allDim2Options.push({ code: hCode, name: `${hCode} (histórico)`, dimensionCode: dim2Code });
    }
  }

  // Códigos de fraccionamiento (periodificación) de la empresa activa + histórico del proveedor
  const allDeferralOptions = [...(deferralsData?.templates || [])];
  const historyDeferralCodes = Array.from(new Set(
    (d.history || []).flatMap(h => (h.lines || []).map(l => l.deferralCode)).filter(Boolean)
  )) as string[];
  for (const hCode of historyDeferralCodes) {
    if (!allDeferralOptions.some(o => o.code.toUpperCase() === hCode.toUpperCase())) {
      allDeferralOptions.push({ code: hCode, description: 'histórico', source: 'history' });
    }
  }
  const [showPreview, setShowPreview] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationData, setLocationData] = useState<any>(null);

  const handleLocateInvoice = async (invoiceNo: string) => {
    try {
      setLocating(true);
      const res = await fetch(`/api/bc/locate-invoice?invoiceNo=${encodeURIComponent(invoiceNo)}&vendorInvoiceNo=${encodeURIComponent(f?.invoiceNo || '')}`);
      const json = await res.json();
      setLocationData(json);
    } catch (e: any) {
      alert('Error localizando documento: ' + e.message);
    } finally {
      setLocating(false);
    }
  };

  useEffect(() => {
    if (!fileObj) return;
    const url = URL.createObjectURL(fileObj);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [fileObj]);

  // Si por cualquier vía se detecta creada, auto-cerrar la tarjeta automáticamente
  useEffect(() => {
    if (st?.created) {
      const timer = setTimeout(() => {
        onRemove();
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [st?.created, onRemove]);

  const s = d.suggestion;
  const isCredit = f?.documentType === 'credit_note';

  // Estado de casación automática de albaranes / pedidos con BC
  const [receiptMatch, setReceiptMatch] = useState<{
    isMatched: boolean;
    receiptsCount: number;
    receiptsTotal: number;
    orderNo?: string;
    receiptNumbers: string[];
  } | null>(null);
  const [allowManualLines, setAllowManualLines] = useState(false);
  const isReceiptsLocked = Boolean(receiptMatch?.isMatched && !allowManualLines);

  const head = (
    <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 border-b transition-colors ${
      isCredit ? 'bg-emerald-100/70 border-emerald-300' : 'bg-white border-gray-200'
    }`}>
      <div className="flex flex-wrap items-center gap-2.5">
        {!d.loading && !d.error && d.vendor && !st.created && (
          <input type="checkbox" checked={selected} onChange={onToggle} title="Marcar para enviar junto con las demás" className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500" />
        )}
        <div className="flex items-center gap-1.5">
          {isCredit ? <RotateCcw size={16} className="text-emerald-700" /> : <FileText size={16} className="text-indigo-600" />}
          <span className="font-bold text-gray-900 text-sm">{d.vendor ? `${d.vendor.number} · ${d.vendor.name}` : 'Proveedor sin reconocer'}</span>
        </div>

        {/* Selector de Tipo: Factura vs Abono */}
        {f && (
          <div className="flex items-center gap-1.5">
            <select
              value={f.documentType}
              onChange={e => setField('documentType', e.target.value)}
              className={`text-xs font-bold rounded-lg px-2.5 py-1 border transition-colors ${
                isCredit
                  ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                  : 'bg-gray-50 text-gray-800 border-gray-300'
              }`}
            >
              <option value="invoice" className="bg-white text-gray-800">📄 Factura de compra</option>
              <option value="credit_note" className="bg-white text-gray-800">↩️ Abono / Rectificativa</option>
            </select>
            {isCredit && (
              <span className="text-[11px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-600 text-white border border-emerald-700 shadow-xs flex items-center gap-1">
                <RotateCcw size={12} /> ABONO
              </span>
            )}
          </div>
        )}

        {/* Botones de Previsualización del PDF */}
        {previewUrl && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowPreview(!showPreview)}
              className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg border transition-all ${
                showPreview
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50 hover:border-gray-400'
              }`}
              title={showPreview ? 'Ocultar previsualización del PDF' : 'Previsualizar el PDF lateralmente para validar la información'}
            >
              {showPreview ? <EyeOff size={13} /> : <Eye size={13} />}
              <span>{showPreview ? 'Ocultar PDF' : 'Ver PDF'}</span>
            </button>
            <a
              href={previewUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-gray-600 hover:text-indigo-600 bg-white hover:bg-indigo-50 border border-gray-300 hover:border-indigo-300 px-2 py-1 rounded-lg"
              title="Abrir PDF en pestaña nueva"
            >
              <ExternalLink size={12} />
            </a>
            {onReprocess && (
              <button
                type="button"
                onClick={onReprocess}
                disabled={d.loading}
                className="inline-flex items-center gap-1 text-xs font-medium text-gray-700 bg-white hover:bg-gray-50 border border-gray-300 px-2.5 py-1 rounded-lg transition disabled:opacity-50 cursor-pointer shadow-2xs"
                title="Volver a ejecutar el análisis OCR de esta factura"
              >
                <RotateCcw size={12} className={d.loading ? 'animate-spin text-indigo-600' : ''} />
                <span>Reintentar</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2.5 text-xs ml-auto">
        {d.isSplitDoc && d.pages && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200" title={`Documento dividido del PDF unificado: ${d.originalFile}`}>
            📄 {d.pages.length === 1 ? `Pág. ${d.pages[0]}` : `Págs. ${d.pages[0]}-${d.pages[d.pages.length - 1]}`}
          </span>
        )}
        <span className="text-gray-500 font-mono text-[11px] max-w-[200px] truncate" title={d.file}>
          {d.file}{d.scanned ? ' · escaneado' : ''}
        </span>
        {s && (
          <span className="text-gray-700 bg-gray-50 border border-gray-200 px-2 py-1 rounded-md text-xs whitespace-nowrap">
            PDF: neto <b>{fmt(s.net)}</b> · {s.isIgi ? 'IGI' : 'IVA'} {fmt(s.vat)} · total <b className="text-gray-900">{fmt(s.total)} {s.currency || d.currency}</b>
          </span>
        )}
        <button onClick={onRemove} title="Quitar de la lista (no se envía a BC)" className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50">
          <X size={16} />
        </button>
      </div>
    </div>
  );
  if (d.loading) return <section className="bg-white border border-gray-200 rounded-xl shadow-sm">{head}<p className="p-4 text-sm text-gray-500 flex items-center gap-2"><RefreshCw size={14} className="animate-spin" /> Leyendo el PDF…</p></section>;
  if (d.error) return (
    <div className="rounded-lg border px-4 py-3 text-sm bg-red-50 border-red-200 text-red-800 flex flex-wrap items-center justify-between gap-3">
      <span><b>{d.file}</b>: {d.error}</span>
      <OcrFeedbackButton kind="COMPRA" compact file={fileObj} fileName={d.file} detected={{ error: d.error, warnings: d.warnings }} />
    </div>
  );
  if (!f) return null;

  const sumNet = f.lines.filter(l => l.lineType !== 'Comment').reduce((a, l) => a + toNum(l.quantity) * toNum(l.unitCost), 0);
  const sumVat = f.lines.filter(l => l.lineType !== 'Comment').reduce((a, l) => a + toNum(l.vatAmount), 0);
  const sumTotal = Math.round((sumNet + sumVat) * 100) / 100;
  const diffNet = s?.net != null ? Math.round((sumNet - s.net) * 100) / 100 : null;
  const diffTotal = s?.total != null ? Math.round((sumTotal - s.total) * 100) / 100 : null;

  const isIgi = Boolean(
    s?.isIgi ||
    f.lines.some(l => l.taxCode?.toUpperCase().includes('IGI')) ||
    (taxGroups.some(tg => tg.code.toUpperCase().includes('IGI')) && !taxGroups.some(tg => tg.code.toUpperCase().includes('IVA')))
  );
  const taxLabel = isIgi ? 'IGI' : 'IVA';

  const getTaxRate = (code: string): number => {
    const c = (code || '').toUpperCase().replace(/\s/g, '');
    if (c === '*' || c.includes('EXENTO') || c.includes('NOSUJETO') || c.includes('SINIVA') || c.includes('SUPLIDO') || c.includes('EXEMPT') || c === '0' || /(?:^|\D)0%?$/.test(c)) return 0;
    const tg = taxGroups.find(t => t.code === code);
    if (tg && typeof tg.rate === 'number') return tg.rate;
    if (c.includes('21')) return 21;
    if (c.includes('9.5') || c.includes('9,5')) return 9.5;
    if (c.includes('10')) return 10;
    if (c.includes('4.5') || c.includes('4,5')) return 4.5;
    if (c.includes('2.5') || c.includes('2,5')) return 2.5;
    if (c.includes('5')) return 5;
    if (c.includes('4')) return 4;
    if (c.includes('1')) return 1;
    if (c.includes('7')) return 7;
    if (c.includes('IGI')) return 4.5;
    return isIgi ? 4.5 : 21;
  };

  const updateVat = (i: number, qtyStr: string, costStr: string, taxCode: string) => {
    if (s?.isReverseCharge) {
      setLine(i, 'vatAmount', '0,00');
      return;
    }
    const rate = getTaxRate(taxCode);
    const net = toNum(qtyStr) * toNum(costStr);
    const computedVat = Math.round(Number((net * rate).toFixed(6))) / 100;
    setLine(i, 'vatAmount', toText(computedVat));
  };
  return (
    <section className={`transition-all overflow-hidden rounded-xl ${
      isCredit
        ? 'bg-white border-2 border-emerald-500 shadow-md ring-2 ring-emerald-500/20'
        : 'bg-white border border-gray-200 shadow-sm'
    }`}>
      {head}
      <div className={`p-4 ${showPreview ? 'lg:grid lg:grid-cols-12 lg:gap-5 lg:space-y-0 space-y-4' : 'space-y-3'}`}>
        {/* Visor PDF lateral embebido para validar simultáneamente */}
        {showPreview && previewUrl && (
          <div className="lg:col-span-5 border border-gray-300 rounded-xl overflow-hidden bg-gray-100 flex flex-col shadow-inner sticky top-4 h-[680px] lg:h-[760px]">
            <div className="px-3 py-2 bg-gray-200/90 border-b border-gray-300 flex items-center justify-between text-xs text-gray-700">
              <span className="font-semibold truncate flex items-center gap-1.5" title={d.file}>
                <FileText size={13} className="text-gray-500 shrink-0" />
                <span className="truncate">{d.file}</span>
              </span>
              <div className="flex items-center gap-2 shrink-0 ml-2">
                <a href={previewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-indigo-700 hover:underline font-medium text-xs">
                  <ExternalLink size={12} /> Abrir grande
                </a>
                <button type="button" onClick={() => setShowPreview(false)} className="p-0.5 rounded text-gray-500 hover:text-red-600 hover:bg-gray-300/50" title="Cerrar previsualización">
                  <X size={14} />
                </button>
              </div>
            </div>
            <iframe
              src={`${previewUrl}#toolbar=1`}
              title={`PDF de ${d.file}`}
              className="w-full flex-1 border-0 bg-white"
            />
          </div>
        )}

        <div className={`${showPreview ? 'lg:col-span-7 min-w-0' : 'w-full'} space-y-3`}>
          {/* Banner destacado para Abonos */}
          {isCredit && (
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-emerald-50 border border-emerald-300 rounded-lg text-emerald-950 text-xs shadow-xs">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white shrink-0 shadow-xs">
                  <RotateCcw size={13} />
                </span>
                <span>
                  <b>Documento de Abono / Factura Rectificativa:</b> Este documento se creará en Business Central en <b>Abonos de compra</b> (<i>Purchase Credit Memos</i>) con importes positivos.
                </span>
              </div>
              <span className="font-mono font-bold text-[11px] uppercase px-2 py-0.5 rounded bg-emerald-200 text-emerald-900 border border-emerald-400 shrink-0">
                ABONO DE COMPRA
              </span>
            </div>
          )}

          {/* Alerta si la factura no pertenece a la empresa activa */}
          {d.recipientMismatch?.isMismatch && (
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 p-4 bg-red-50 border-2 border-red-300 rounded-xl text-red-950 text-xs shadow-xs animate-in fade-in duration-150">
              <div className="flex items-start gap-3">
                <AlertTriangle size={20} className="text-red-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-red-950">
                      Factura no emitida a la empresa activa
                    </span>
                    <span className="px-2 py-0.5 bg-red-200 text-red-900 font-bold rounded text-[10px] uppercase border border-red-300">
                      Empresa no coincidente
                    </span>
                  </div>
                  <p className="text-xs text-red-900 leading-relaxed">
                    El cliente o receptor que consta en esta factura es <b>{d.recipientMismatch.recipientName || 'otra empresa'}</b>
                    {d.recipientMismatch.recipientVat ? ` (CIF/NIF: ${d.recipientMismatch.recipientVat})` : ''}.
                    Sin embargo, en el selector superior tienes activa la empresa <b>{d.recipientMismatch.companyName}</b>.
                  </p>
                  <p className="text-[11px] text-red-700 font-medium">
                    💡 Si esta factura pertenece a otra empresa del grupo (ej. Balinvest), cambia la empresa activa en el menú superior antes de registrarla para no contabilizarla en la empresa errónea.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Banner si el proveedor no existe en Business Central */}
          {!d.vendor && !d.loading && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-amber-50/90 border border-amber-300 rounded-xl text-amber-900 text-xs shadow-xs animate-in fade-in duration-150">
              <div className="flex items-start sm:items-center gap-2.5">
                <AlertCircle size={18} className="text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
                <div>
                  <span className="font-bold text-amber-950 block sm:inline">Proveedor no registrado en Business Central:</span>
                  <span className="text-amber-800 ml-0 sm:ml-1">
                    {d.suggestedVendor?.name
                      ? `Se ha detectado en el documento al proveedor "${d.suggestedVendor.name}" (${d.suggestedVendor.vat || 'sin CIF'}). No existe aún en la empresa seleccionada.`
                      : 'Esta factura no tiene un proveedor reconocido en el sistema.'}
                    {' '}Puedes darlo de alta ahora mismo en BC con sus datos fiscales para poder registrarla.
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenNewVendor()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg shadow-xs shrink-0 transition-colors cursor-pointer text-xs"
              >
                <Plus size={14} /> Dar de alta nuevo proveedor en BC
              </button>
            </div>
          )}

          <VendorPicker
            d={d}
            onVendor={onVendor}
            onOpenNewVendor={onOpenNewVendor}
            onRefreshVendors={onRefreshVendors}
            isRefreshingVendors={isRefreshingVendors}
            companyName={selectedCompany}
            idLabel={fiscalSetup?.idLabel || (isIgi ? 'NRT' : 'CIF / NIF')}
            companyVendors={companyVendors}
          />
          <div className="flex flex-wrap gap-2.5 items-end">
            <label className="text-xs font-semibold text-gray-500">
              {isCredit ? 'Nº abono / rectificativa (Vendor Cr. Memo No.)' : 'Nº factura proveedor (Vendor Invoice No.)'}
              <input value={f.invoiceNo} onChange={e => setField('invoiceNo', e.target.value)} className={`${input} block mt-1 w-56 font-mono text-xs`} />
            </label>
            <label className="text-xs font-semibold text-gray-500">
              {isCredit ? 'Fecha abono' : 'Fecha factura'}
              <input type="date" value={f.invoiceDate} onChange={e => setField('invoiceDate', e.target.value)} className={`${input} block mt-1 text-xs`} />
            </label>
            <label className="text-xs font-semibold text-gray-500">
              <span className="flex items-center gap-1.5">
                <span>Fecha registro</span>
                {(d.suggestion?.postingDateAdjusted || (f.postingDate && f.invoiceDate && f.postingDate !== f.invoiceDate)) && (
                  <span
                    className="text-[10px] font-medium text-amber-800 bg-amber-100 border border-amber-200 px-1.5 py-0.5 rounded cursor-help"
                    title={d.suggestion?.postingDateReason || `Fecha ajustada a hoy (${f.postingDate.split('-').reverse().join('/')}) por periodo cerrado o política de setup`}
                  >
                    ⚡ Ajustada a hoy
                  </span>
                )}
              </span>
              <input type="date" value={f.postingDate} onChange={e => setField('postingDate', e.target.value)} className={`${input} block mt-1 text-xs`} />
            </label>
            <label className="text-xs font-semibold text-gray-500">
              Vencimiento <span className="font-normal text-gray-400">(vacío: según términos)</span>
              <input type="date" value={f.dueDate} onChange={e => setField('dueDate', e.target.value)} className={`${input} block mt-1 text-xs`} />
            </label>
            <label className="text-xs font-semibold text-gray-500 flex-1 min-w-[200px]">
              Posting Description
              <input value={f.postingDescription} maxLength={100} onChange={e => setField('postingDescription', e.target.value)} className={`${input} block mt-1 w-full text-xs`} />
            </label>
          </div>

          {/* Casación de Albaranes / Pedidos de Compra con Business Central (Prioridad alta antes de las líneas manuales) */}
          {d.vendor && !isCredit && (
            <ReceiptsMatchingSection
              vendorNo={d.vendor.number}
              vendorName={d.vendor.name}
              invoiceNo={f.invoiceNo}
              postingDate={f.postingDate}
              documentDate={f.invoiceDate}
              expectedNetAmount={(s?.net && s.net > 0) ? s.net : (s?.total && s.total > 0) ? s.total : sumNet}
              onMatchStatusChange={setReceiptMatch}
              rawText={d.rawText}
              pdfFile={fileObj}
              disabled={st.saving}
              onInvoiced={(createdInvoiceNo) => {
                onRemove();
              }}
            />
          )}

          {/* Aviso cuando las líneas están gestionadas y vinculadas a Albaranes de Pedido */}
          {isReceiptsLocked && (
            <div className="p-3 bg-emerald-50 border border-emerald-300 rounded-xl text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2 shadow-xs">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                <div>
                  <span className="font-bold text-emerald-900">
                    Líneas vinculadas automáticamente al Pedido de Compra {receiptMatch?.orderNo ? `(${receiptMatch.orderNo})` : ''}
                  </span>
                  <p className="text-[11px] text-emerald-800 mt-0.5">
                    El importe de los albaranes en BC (<b>{fmt(receiptMatch?.receiptsTotal ?? 0)} EUR</b>) coincide con la factura leída por el OCR.
                    Al facturar, Business Central creará y liquidará automáticamente las líneas de albarán correspondientes.
                    La tabla de líneas manuales inferior queda deshabilitada.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAllowManualLines(true)}
                className="text-[11px] text-emerald-800 hover:text-emerald-950 underline font-semibold cursor-pointer shrink-0 ml-auto"
              >
                Habilitar líneas manuales
              </button>
            </div>
          )}
          {allowManualLines && receiptMatch?.isMatched && (
            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center justify-between">
              <span>⚠️ Edición manual habilitada. Para liquidar los albaranes de BC, utiliza el botón superior "Facturar Albaranes".</span>
              <button
                type="button"
                onClick={() => setAllowManualLines(false)}
                className="text-[11px] text-amber-800 hover:text-amber-950 underline font-semibold cursor-pointer shrink-0"
              >
                Volver a deshabilitar líneas
              </button>
            </div>
          )}

          {/* Tabla de líneas con scroll horizontal para evitar desbordamientos y recortes */}
          <div className={`overflow-x-auto w-full border border-gray-200 rounded-lg bg-white shadow-2xs transition-opacity ${
            isReceiptsLocked ? 'opacity-35 pointer-events-none select-none grayscale-[40%]' : ''
          }`}>
            <table className="w-full text-xs min-w-[830px] divide-y divide-gray-200">
              <thead className="text-[11px] uppercase tracking-wider text-gray-500 bg-gray-50">
                <tr>
                  <th className="p-2 text-left w-24">Tipo</th>
                  <th className="p-2 text-left w-36">Nº</th>
                  <th className="p-2 text-left min-w-[180px]">Descripción</th>
                  <th className="p-2 text-left min-w-[100px]">Description 2</th>
                  <th className="p-2 text-left min-w-[130px]" title={`Dimensión 1: ${dim1Name} (${dim1Code})`}>
                    <div className="flex items-center gap-1">
                      <Tag size={12} className="text-indigo-600 shrink-0" />
                      <span className="truncate">{dim1Name}</span>
                    </div>
                  </th>
                  {allDim2Options.length > 0 && (
                    <th className="p-2 text-left min-w-[120px]" title={`Dimensión 2: ${dim2Name} (${dim2Code})`}>
                      <div className="flex items-center gap-1">
                        <Tag size={12} className="text-purple-600 shrink-0" />
                        <span className="truncate">{dim2Name}</span>
                      </div>
                    </th>
                  )}
                  <th className="p-2 text-right w-16">Cantidad</th>
                  <th className="p-2 text-right w-24">Coste unit. ({s?.currency || d.currency || d.vendor?.currency || 'EUR'})</th>
                  <th className="p-2 text-left min-w-[155px]" title="Código de fraccionamiento (periodificación en Business Central)">
                    <div className="flex items-center gap-1">
                      <CalendarClock size={12} className="text-violet-600 shrink-0" />
                      <span className="truncate">Fraccionamiento</span>
                      {!loadingDeferrals && allDeferralOptions.length === 0 && onOpenDeferralHelp && (
                        <button
                          type="button"
                          onClick={onOpenDeferralHelp}
                          title="Ver cómo activar el desplegable automático de códigos de fraccionamiento en BC (Servicios web)"
                          className="ml-0.5 text-[10px] normal-case font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 hover:bg-amber-200 border border-amber-300 cursor-pointer shrink-0"
                        >
                          Activar
                        </button>
                      )}
                      {onRefreshDeferrals && (
                        <button
                          type="button"
                          onClick={onRefreshDeferrals}
                          disabled={loadingDeferrals}
                          title="Recargar códigos de fraccionamiento de BC"
                          className="p-0.5 text-gray-400 hover:text-violet-600 disabled:opacity-40 cursor-pointer shrink-0"
                        >
                          <RefreshCw size={11} className={loadingDeferrals ? 'animate-spin' : ''} />
                        </button>
                      )}
                    </div>
                  </th>
                  <th className="p-2 text-right w-20">Neto línea</th>
                  <th className="p-2 text-left w-32">
                    Grupo {taxLabel}
                    {s?.isReverseCharge && (
                      <span className="ml-1 inline-block text-[10px] normal-case text-indigo-700 bg-indigo-50 border border-indigo-200 px-1 py-0.5 rounded font-normal">
                        Revertido (0%)
                      </span>
                    )}
                  </th>
                  <th className="p-2 text-right w-24">Importe {taxLabel}</th>
                  <th className="p-2 w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {f.lines.map((l, i) => (
                  <tr key={i} className="hover:bg-gray-50/50">
                    <td className="p-1.5"><select value={l.lineType} onChange={e => setLine(i, 'lineType', e.target.value)} className={`${input} text-xs py-1`}>{LINE_TYPES.map(t => <option key={t}>{t}</option>)}</select></td>
                    <td className="p-1.5">
                      {l.lineType === 'Account' ? (
                        <AccountCombobox
                          value={l.number}
                          accounts={accounts}
                          loading={loadingAccounts}
                          disabled={false}
                          onChange={(num, name, vatProdGroup) => {
                            const isExemptSuplido = (l.taxCode === 'EXENTO' || l.taxCode === '*' || toNum(l.vatAmount) === 0) && ((f?.lines.length || 0) > 1 || /suplido|exento/i.test(l.description || ''));
                            setLine(i, 'number', num);
                            if (name) {
                              setLine(i, 'description', isExemptSuplido ? `${name} (Suplidos - Exento)` : name);
                            }
                            const effectiveVat = isExemptSuplido ? resolveCompanyTaxCode(l.taxCode || 'EXENTO', 0, taxGroups) : (vatProdGroup || l.taxCode || 'IVA21');
                            setLine(i, 'taxCode', effectiveVat);
                            updateVat(i, l.quantity, l.unitCost, effectiveVat);
                          }}
                        />
                      ) : l.lineType === 'Item' ? (
                        <ItemCombobox
                          value={l.number}
                          items={items}
                          loading={loadingItems}
                          disabled={false}
                          onChange={(num, name, taxGroup) => {
                            setLine(i, 'number', num);
                            if (name) {
                              setLine(i, 'description', name);
                            }
                            const effectiveVat = taxGroup || l.taxCode || 'IVA21';
                            setLine(i, 'taxCode', effectiveVat);
                            updateVat(i, l.quantity, l.unitCost, effectiveVat);
                          }}
                        />
                      ) : (
                        <input
                          value={l.number}
                          onChange={e => setLine(i, 'number', e.target.value)}
                          disabled={l.lineType === 'Comment'}
                          placeholder={l.lineType === 'Comment' ? '' : 'Nº'}
                          className={`${input} w-28 font-mono text-xs py-1 ${!l.number && l.lineType !== 'Comment' ? 'border-red-400' : ''}`}
                        />
                      )}
                    </td>
                    <td className="p-1.5"><input value={l.description} maxLength={100} onChange={e => setLine(i, 'description', e.target.value)} className={`${input} w-full min-w-[180px] text-xs py-1`} /></td>
                    <td className="p-1.5"><input value={l.description2} maxLength={50} onChange={e => setLine(i, 'description2', e.target.value)} disabled={l.lineType === 'Comment'} className={`${input} w-full min-w-[100px] text-xs py-1`} /></td>
                    <td className="p-1.5">
                      {l.lineType === 'Comment' ? (
                        <span className="text-gray-400 text-xs px-2">—</span>
                      ) : (
                        <div className="relative min-w-[130px] max-w-[160px]">
                          <select
                            value={l.shortcutDimension1Code || ''}
                            onChange={e => setLine(i, 'shortcutDimension1Code', e.target.value)}
                            className={`${input} w-full text-xs py-1 ${l.shortcutDimension1Code ? 'bg-indigo-50/70 border-indigo-300 text-indigo-900 font-semibold' : 'text-gray-600'}`}
                            title={l.shortcutDimension1Code ? `${dim1Name}: ${l.shortcutDimension1Code}` : `Seleccionar ${dim1Name}`}
                          >
                            <option value="">— {dim1Name} —</option>
                            {l.shortcutDimension1Code && !allDim1Options.some(o => o.code === l.shortcutDimension1Code) && (
                              <option value={l.shortcutDimension1Code}>
                                {l.shortcutDimension1Code}
                              </option>
                            )}
                            {allDim1Options.map(opt => (
                              <option key={opt.code} value={opt.code}>
                                {opt.code} {opt.name && opt.name !== opt.code ? `· ${opt.name}` : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </td>
                    {allDim2Options.length > 0 && (
                      <td className="p-1.5">
                        {l.lineType === 'Comment' ? (
                          <span className="text-gray-400 text-xs px-2">—</span>
                        ) : (
                          <div className="relative min-w-[120px] max-w-[150px]">
                            <select
                              value={l.shortcutDimension2Code || ''}
                              onChange={e => setLine(i, 'shortcutDimension2Code', e.target.value)}
                              className={`${input} w-full text-xs py-1 ${l.shortcutDimension2Code ? 'bg-purple-50/70 border-purple-300 text-purple-900 font-semibold' : 'text-gray-600'}`}
                              title={l.shortcutDimension2Code ? `${dim2Name}: ${l.shortcutDimension2Code}` : `Seleccionar ${dim2Name}`}
                            >
                              <option value="">— {dim2Name} —</option>
                              {l.shortcutDimension2Code && !allDim2Options.some(o => o.code === l.shortcutDimension2Code) && (
                                <option value={l.shortcutDimension2Code}>
                                  {l.shortcutDimension2Code}
                                </option>
                              )}
                              {allDim2Options.map(opt => (
                                <option key={opt.code} value={opt.code}>
                                  {opt.code} {opt.name && opt.name !== opt.code ? `· ${opt.name}` : ''}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </td>
                    )}
                    <td className="p-1.5"><input value={l.quantity} onChange={e => { setLine(i, 'quantity', e.target.value); updateVat(i, e.target.value, l.unitCost, l.taxCode); }} disabled={l.lineType === 'Comment'} className={`${input} w-16 text-right tabular-nums text-xs py-1`} /></td>
                    <td className="p-1.5"><input value={l.unitCost} onChange={e => { setLine(i, 'unitCost', e.target.value); updateVat(i, l.quantity, e.target.value, l.taxCode); }} disabled={l.lineType === 'Comment'} className={`${input} w-20 text-right tabular-nums text-xs py-1`} /></td>
                    <td className="p-1.5">
                      {l.lineType === 'Comment' ? (
                        <span className="text-gray-400 text-xs px-2">—</span>
                      ) : allDeferralOptions.length > 0 ? (
                        <select
                          value={l.deferralCode || ''}
                          onChange={e => setLine(i, 'deferralCode', e.target.value)}
                          className={`${input} w-full min-w-[130px] max-w-[175px] text-xs py-1 ${l.deferralCode ? 'bg-violet-50/70 border-violet-300 text-violet-900 font-semibold' : 'text-gray-600'}`}
                          title={l.deferralCode ? `Código de fraccionamiento: ${l.deferralCode}` : 'Seleccionar código de fraccionamiento de esta empresa'}
                        >
                          <option value="">— Sin fracc. —</option>
                          {l.deferralCode && !allDeferralOptions.some(o => o.code === l.deferralCode) && (
                            <option value={l.deferralCode}>{l.deferralCode}</option>
                          )}
                          {allDeferralOptions.map(opt => (
                            <option key={opt.code} value={opt.code}>
                              {opt.code}
                              {opt.description && opt.description !== opt.code ? ` · ${opt.description}` : ''}
                              {opt.noOfPeriods ? ` (${opt.noOfPeriods}p)` : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          value={l.deferralCode || ''}
                          onChange={e => setLine(i, 'deferralCode', e.target.value.toUpperCase())}
                          maxLength={10}
                          placeholder={loadingDeferrals ? 'Cargando…' : 'Cód. fracc.'}
                          title="Esta empresa no devuelve plantillas de fraccionamiento por OData (pulsa «Activar» en la cabecera para ver cómo publicar la página 1701 en Servicios web de BC). Puedes escribir el código manualmente."
                          className={`${input} w-28 font-mono text-xs py-1 ${l.deferralCode ? 'bg-violet-50/70 border-violet-300 text-violet-900 font-semibold' : 'text-gray-600'}`}
                        />
                      )}
                    </td>
                    <td className="p-1.5 text-right tabular-nums whitespace-nowrap font-medium text-gray-700 text-xs">{l.lineType === 'Comment' ? '' : fmt(toNum(l.quantity) * toNum(l.unitCost))}</td>
                    <td className="p-1.5">
                      {l.lineType === 'Comment' ? (
                        <span className="text-gray-400 text-xs px-2">—</span>
                      ) : (
                        <select
                          value={l.taxCode}
                          onChange={e => {
                            const code = e.target.value;
                            setLine(i, 'taxCode', code);
                            updateVat(i, l.quantity, l.unitCost, code);
                          }}
                          className={`${input} w-28 font-semibold text-xs py-1`}
                        >
                          {!l.taxCode && <option value="">— Seleccionar —</option>}
                          {l.taxCode && !taxGroups.some(tg => tg.code === l.taxCode) && (
                            <option value={l.taxCode}>
                              {l.taxCode} ({getTaxRate(l.taxCode)}%)
                            </option>
                          )}
                          {taxGroups.map(tg => (
                            <option key={tg.code} value={tg.code}>
                              {tg.code} ({tg.rate}%)
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td className="p-1.5">
                      {l.lineType === 'Comment' ? (
                        <span className="text-gray-400 text-xs px-2">—</span>
                      ) : (
                        <input
                          value={l.vatAmount}
                          onChange={e => setLine(i, 'vatAmount', e.target.value)}
                          placeholder="0,00"
                          className={`${input} w-20 text-right tabular-nums font-mono text-xs py-1`}
                        />
                      )}
                    </td>
                    <td className="p-1.5 text-center"><button onClick={() => removeLine(i)} title="Quitar línea" className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50"><Trash2 size={14} /></button></td>
                  </tr>
                ))}
                <tr className="border-t border-gray-200 bg-gray-50/70 font-semibold text-xs text-gray-700">
                  <td colSpan={allDim2Options.length > 0 ? 9 : 8} className="p-2">
                    <div className="flex items-center gap-3">
                      <button onClick={() => addLine()} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:underline"><Plus size={13} /> Añadir línea</button>
                      <span className="text-gray-300">|</span>
                      <button
                        type="button"
                        onClick={() => setShowDimensionsModal(true)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 transition-colors shadow-2xs"
                        title="Ver y asignar las dimensiones de todas las líneas de la tabla"
                      >
                        <Tag size={13} className="text-indigo-600" />
                        <span>Previsualizar dimensiones de la tabla</span>
                        <span className="ml-1 px-1.5 py-0.2 bg-white text-indigo-700 font-mono text-[10px] rounded-full border border-indigo-200 font-bold">
                          {f.lines.filter(l => l.lineType !== 'Comment' && (l.shortcutDimension1Code || l.shortcutDimension2Code)).length}/{f.lines.filter(l => l.lineType !== 'Comment').length}
                        </span>
                      </button>
                    </div>
                  </td>
                  <td className="p-2 text-right tabular-nums whitespace-nowrap text-gray-900 font-bold" title="Total Neto">
                    {fmt(sumNet)}
                  </td>
                  <td className="p-2 text-left uppercase text-gray-500 font-bold text-[11px]">
                    Total {taxLabel}:
                  </td>
                  <td className="p-2 text-right tabular-nums whitespace-nowrap text-indigo-700 font-bold" title={`Total ${taxLabel}`}>
                    {fmt(sumVat)}
                  </td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>

          {/* Modal para previsualizar y editar todas las dimensiones de la tabla */}
          {showDimensionsModal && (
            <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-2xs flex items-center justify-center p-4 animate-in fade-in">
              <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
                <div className="p-4 border-b border-gray-200 flex items-center justify-between bg-gradient-to-r from-gray-50 to-indigo-50/40">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-indigo-600 text-white rounded-xl shadow-xs">
                      <Tag size={18} />
                    </div>
                    <div>
                      <h3 className="font-bold text-gray-900 text-base">
                        Dimensiones Analíticas de la Tabla
                      </h3>
                      <p className="text-xs text-gray-500">
                        {d.file} · {d.vendor?.name || 'Factura'} · Empresa: {selectedCompany}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowDimensionsModal(false)}
                    className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="p-3.5 bg-indigo-50/60 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <span className="font-semibold text-indigo-950 flex items-center gap-1.5">
                    <span>⚡ Asignación rápida en bloque:</span>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5 bg-white px-2.5 py-1 rounded-lg border border-indigo-200 shadow-2xs">
                      <span className="font-medium text-gray-700">{dim1Name}:</span>
                      <select
                        value={bulkDim1}
                        onChange={e => setBulkDim1(e.target.value)}
                        className="text-xs border-0 bg-transparent font-semibold text-indigo-900 focus:ring-0 py-0.5"
                      >
                        <option value="">— Elegir valor —</option>
                        {allDim1Options.map(opt => (
                          <option key={opt.code} value={opt.code}>
                            {opt.code} · {opt.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!bulkDim1}
                        onClick={() => {
                          f.lines.forEach((_, idx) => {
                            if (f.lines[idx].lineType !== 'Comment') {
                              setLine(idx, 'shortcutDimension1Code', bulkDim1);
                            }
                          });
                        }}
                        className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-[11px] disabled:opacity-40 transition-colors"
                      >
                        Aplicar a todas
                      </button>
                    </div>

                    {allDim2Options.length > 0 && (
                      <div className="flex items-center gap-1.5 bg-white px-2.5 py-1 rounded-lg border border-purple-200 shadow-2xs">
                        <span className="font-medium text-gray-700">{dim2Name}:</span>
                        <select
                          value={bulkDim2}
                          onChange={e => setBulkDim2(e.target.value)}
                          className="text-xs border-0 bg-transparent font-semibold text-purple-900 focus:ring-0 py-0.5"
                        >
                          <option value="">— Elegir valor —</option>
                          {allDim2Options.map(opt => (
                            <option key={opt.code} value={opt.code}>
                              {opt.code} · {opt.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!bulkDim2}
                          onClick={() => {
                            f.lines.forEach((_, idx) => {
                              if (f.lines[idx].lineType !== 'Comment') {
                                setLine(idx, 'shortcutDimension2Code', bulkDim2);
                              }
                            });
                          }}
                          className="px-2 py-0.5 rounded bg-purple-600 hover:bg-purple-700 text-white font-medium text-[11px] disabled:opacity-40 transition-colors"
                        >
                          Aplicar a todas
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="p-4 overflow-y-auto flex-1">
                  <table className="w-full text-xs divide-y divide-gray-200">
                    <thead className="bg-gray-50 text-[11px] uppercase tracking-wider text-gray-500 font-semibold sticky top-0">
                      <tr>
                        <th className="p-2 text-left w-8">#</th>
                        <th className="p-2 text-left w-36">Tipo y Nº</th>
                        <th className="p-2 text-left">Descripción</th>
                        <th className="p-2 text-right w-24">Importe</th>
                        <th className="p-2 text-left min-w-[200px]">{dim1Name} (Dim 1)</th>
                        {allDim2Options.length > 0 && (
                          <th className="p-2 text-left min-w-[180px]">{dim2Name} (Dim 2)</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {f.lines.map((l, idx) => {
                        const isComment = l.lineType === 'Comment';
                        const lineAmount = toNum(l.quantity) * toNum(l.unitCost);
                        const dim1ValObj = allDim1Options.find(o => o.code === l.shortcutDimension1Code);
                        const dim2ValObj = allDim2Options.find(o => o.code === l.shortcutDimension2Code);

                        return (
                          <tr key={idx} className="hover:bg-gray-50/70 transition-colors">
                            <td className="p-2 text-gray-400 font-mono">{idx + 1}</td>
                            <td className="p-2 font-mono">
                              <span className="font-semibold text-gray-900">{l.lineType}</span>
                              {l.number && <span className="text-gray-500 block">{l.number}</span>}
                            </td>
                            <td className="p-2 text-gray-800 font-medium">
                              {l.description || '—'}
                              {l.description2 && <span className="text-gray-500 block text-[11px]">{l.description2}</span>}
                            </td>
                            <td className="p-2 text-right font-mono tabular-nums text-gray-900 font-semibold">
                              {isComment ? '—' : `${fmt(lineAmount)} EUR`}
                            </td>
                            <td className="p-2">
                              {isComment ? (
                                <span className="text-gray-400">—</span>
                              ) : (
                                <div className="space-y-1">
                                  <select
                                    value={l.shortcutDimension1Code || ''}
                                    onChange={e => setLine(idx, 'shortcutDimension1Code', e.target.value)}
                                    className="w-full text-xs font-semibold rounded-lg border border-gray-300 py-1.5 px-2 bg-white text-gray-900 shadow-2xs focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                                  >
                                    <option value="">— Sin asignar —</option>
                                    {l.shortcutDimension1Code && !allDim1Options.some(o => o.code === l.shortcutDimension1Code) && (
                                      <option value={l.shortcutDimension1Code}>
                                        {l.shortcutDimension1Code} (manual / histórico)
                                      </option>
                                    )}
                                    {allDim1Options.map(opt => (
                                      <option key={opt.code} value={opt.code}>
                                        {opt.code} · {opt.name}
                                      </option>
                                    ))}
                                  </select>
                                  {dim1ValObj?.name && dim1ValObj.name !== dim1ValObj.code && (
                                    <span className="text-[11px] text-indigo-700 block font-medium truncate">
                                      ✓ {dim1ValObj.name}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            {allDim2Options.length > 0 && (
                              <td className="p-2">
                                {isComment ? (
                                  <span className="text-gray-400">—</span>
                                ) : (
                                  <div className="space-y-1">
                                    <select
                                      value={l.shortcutDimension2Code || ''}
                                      onChange={e => setLine(idx, 'shortcutDimension2Code', e.target.value)}
                                      className="w-full text-xs font-semibold rounded-lg border border-gray-300 py-1.5 px-2 bg-white text-gray-900 shadow-2xs focus:border-purple-500 focus:ring-1 focus:ring-purple-500"
                                    >
                                      <option value="">— Sin asignar —</option>
                                      {l.shortcutDimension2Code && !allDim2Options.some(o => o.code === l.shortcutDimension2Code) && (
                                        <option value={l.shortcutDimension2Code}>
                                          {l.shortcutDimension2Code} (manual / histórico)
                                        </option>
                                      )}
                                      {allDim2Options.map(opt => (
                                        <option key={opt.code} value={opt.code}>
                                          {opt.code} · {opt.name}
                                        </option>
                                      ))}
                                    </select>
                                    {dim2ValObj?.name && dim2ValObj.name !== dim2ValObj.code && (
                                      <span className="text-[11px] text-purple-700 block font-medium truncate">
                                        ✓ {dim2ValObj.name}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="p-3.5 bg-gray-50 border-t border-gray-200 flex items-center justify-between">
                  <span className="text-xs text-gray-500">
                    💡 Las dimensiones asignadas se registrarán en las líneas y en la cabecera en Business Central.
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowDimensionsModal(false)}
                    className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors"
                  >
                    Guardar y volver
                  </button>
                </div>
              </div>
            </div>
          )}

        {isReceiptsLocked ? (
          <div className="flex flex-wrap items-center justify-between gap-4 p-3 rounded-lg text-xs border bg-emerald-50/80 border-emerald-300 text-emerald-950">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
              <span>Albaranes en BC ({receiptMatch?.receiptNumbers?.join(', ') || 'Pedido'}): <b className="font-mono text-emerald-950 font-bold">{fmt(receiptMatch?.receiptsTotal ?? 0)} EUR</b></span>
              <span>Factura leída por OCR: <b className="font-mono text-emerald-950 font-bold">{fmt((s?.net && s.net > 0) ? s.net : (s?.total && s.total > 0) ? s.total : sumNet)} EUR</b></span>
              <span className="inline-flex items-center gap-1 text-emerald-800 bg-emerald-100 border border-emerald-300 px-2 py-0.5 rounded font-bold text-xs">
                <CheckCircle2 size={13} /> Coincidencia exacta por Pedido
              </span>
            </div>
            <div className="text-[11px] text-emerald-900 font-semibold">
              ✓ Utiliza el botón superior "Facturar Albaranes" para completar la operación
            </div>
          </div>
        ) : (
          <div className={`flex flex-wrap items-center justify-between gap-4 p-3 rounded-lg text-xs border ${
            isCredit
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
              : 'bg-indigo-50/50 border-indigo-100 text-gray-700'
          }`}>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
              <span>Neto líneas: <b className="font-mono text-gray-900">{fmt(sumNet)}</b></span>
              <span>+ {taxLabel} líneas: <b className={`font-mono ${isCredit ? 'text-emerald-700' : 'text-indigo-700'}`}>{fmt(sumVat)}</b></span>
              <span className="text-sm font-bold text-gray-900">
                = Total {isCredit ? 'Abono' : 'Factura'}: <b className="font-mono text-base text-gray-900">{fmt(sumTotal)}</b> {s?.currency || d.currency || d.vendor?.currency || 'EUR'}
              </span>
              {s?.isReverseCharge && (
                <span className="inline-flex items-center gap-1 text-indigo-800 bg-indigo-100/70 border border-indigo-200 px-2 py-0.5 rounded font-medium text-[11px]">
                  Operación intracomunitaria · Inversión de sujeto pasivo (0% IVA en factura)
                </span>
              )}
            </div>
            {s?.total != null && (
              <div className="flex items-center gap-2">
                {Math.abs(diffTotal ?? 0) <= 0.05 ? (
                  s?.vat != null && Math.abs(sumVat - s.vat) > 0.10 ? (
                    <span className="inline-flex items-center gap-1 text-amber-800 font-medium bg-amber-50 px-2 py-1 rounded border border-amber-200" title={`Total coincide (${fmt(s.total)} €), pero difiere ${taxLabel}: Líneas ${fmt(sumVat)} €, PDF ${fmt(s.vat)} €`}>
                      <AlertCircle size={13} /> Total coincide ({fmt(s.total)} {s.currency || d.currency || 'EUR'}), pero difiere {taxLabel} (Líneas: {fmt(sumVat)} €, PDF: {fmt(s.vat)} €)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-medium bg-emerald-50 px-2 py-1 rounded border border-emerald-200">
                      <CheckCircle2 size={13} /> Coincide con total PDF ({fmt(s.total)} {s.currency || d.currency || 'EUR'})
                    </span>
                  )
                ) : (
                  <span className="inline-flex items-center gap-1 text-amber-800 font-medium bg-amber-50 px-2 py-1 rounded border border-amber-200" title={`Líneas: ${fmt(sumTotal)}, PDF: ${fmt(s.total)}`}>
                    <AlertCircle size={13} /> Diferencia con total PDF ({fmt(s.total)} {s.currency || d.currency || 'EUR'}): {diffTotal! > 0 ? `+${fmt(diffTotal)}` : fmt(diffTotal)}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-600">
            <Paperclip size={13} /> Adjuntos:
            {attachments.map(a => (
              <span key={a.file.name} className={`inline-flex items-center gap-1 border rounded px-2 py-0.5 ${a.done ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : a.error ? 'border-red-200 bg-red-50 text-red-700' : 'border-gray-200 bg-gray-50'}`} title={a.error}>
                {a.done && <CheckCircle2 size={12} />}{a.file.name}{a.error ? ' (error)' : ''}
              </span>
            ))}
            {st.created && attachments.some(a => !a.done) && <button onClick={onAttachNow} className="font-semibold text-indigo-700 hover:underline">Adjuntar ahora a {st.created.no}</button>}
          </div>
        )}
        {s?.comment && <p className="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2"><b>Propuesta:</b> {s.comment}</p>}
        {d.warnings.map(w => (
          <div key={w} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 bg-amber-50/80 rounded-xl border border-amber-200 my-1">
            <p className="text-xs text-amber-800 flex items-center gap-1.5">
              <AlertCircle size={14} className="shrink-0 text-amber-600" />
              <span>{w}</span>
            </p>
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
              {onReprocess && (
                <button
                  type="button"
                  onClick={onReprocess}
                  disabled={d.loading}
                  className="px-2.5 py-1 text-xs font-semibold bg-white text-indigo-700 border border-indigo-200 rounded-lg hover:bg-indigo-50 flex items-center gap-1 shadow-2xs transition disabled:opacity-50 cursor-pointer"
                  title="Volver a analizar esta factura"
                >
                  <RotateCcw size={12} className={d.loading ? 'animate-spin' : ''} />
                  Reintentar OCR
                </button>
              )}
              {!geminiConfigured && onOpenGeminiModal && (
                <button
                  type="button"
                  onClick={onOpenGeminiModal}
                  className="px-2.5 py-1 text-xs font-semibold bg-purple-700 text-white rounded-lg hover:bg-purple-800 flex items-center gap-1 shadow-2xs transition cursor-pointer"
                  title="Configurar IA Gemini para fotocopias y documentos difíciles"
                >
                  <Sparkles size={12} className="text-amber-300" />
                  Activar IA para fotocopias
                </button>
              )}
            </div>
          </div>
        ))}
        {d.existing.map(e => {
          const listUrl = tenantId
            ? `https://businesscentral.dynamics.com/${tenantId}/${environment || 'Production'}?company=${encodeURIComponent(selectedCompany)}&page=9307&filter=%27No.%27%20IS%20%27${e.no}%27`
            : `https://businesscentral.dynamics.com/?company=${encodeURIComponent(selectedCompany)}&page=9307&filter=%27No.%27%20IS%20%27${e.no}%27`;
          const allInvoicesUrl = tenantId
            ? `https://businesscentral.dynamics.com/${tenantId}/${environment || 'Production'}?company=${encodeURIComponent(selectedCompany)}&page=9307`
            : `https://businesscentral.dynamics.com/?company=${encodeURIComponent(selectedCompany)}&page=9307`;

          return (
            <div key={e.no} className="text-xs text-amber-800 bg-amber-50/70 p-3 rounded-lg border border-amber-200/80 my-1 space-y-2">
              <div className="flex items-center gap-2 flex-wrap justify-between">
                <span className="flex items-center gap-1.5 font-medium">
                  <AlertCircle size={15} className="text-amber-600 shrink-0" />
                  <span>Ya existe en BC: <strong className="font-mono text-slate-900 bg-white px-1.5 py-0.5 rounded border border-amber-300">{e.no}</strong> ({e.status === 'Draft' ? 'borrador sin registrar' : 'registrada'})</span>
                </span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <DocPdfLink documentNo={e.no} />
                  <a
                    href={listUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold bg-white text-indigo-700 hover:text-indigo-900 hover:bg-indigo-50 border border-indigo-300 rounded-md shadow-2xs transition-all cursor-pointer"
                    title={`Abrir factura ${e.no} en la lista de facturas de compra de Business Central`}
                  >
                    <ExternalLink size={11} />
                    <span>Ver Factura {e.no} en BC ↗</span>
                  </a>
                  <a
                    href={allInvoicesUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300 rounded-md transition-all cursor-pointer"
                    title="Ver todas las facturas de compra en esta empresa"
                  >
                    <span>Ver Lista Completa ↗</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => handleLocateInvoice(e.no)}
                    disabled={locating}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-md transition-all shadow-2xs cursor-pointer disabled:opacity-50"
                  >
                    <Search size={11} />
                    <span>{locating ? 'Localizando...' : 'Diagnosticar Ubicación'}</span>
                  </button>
                </div>
              </div>

              {locationData && (
                <div className="text-xs bg-slate-900 text-slate-100 p-3 rounded-lg space-y-1.5 shadow-md mt-2">
                  <div className="font-bold text-amber-300 flex items-center justify-between border-b border-slate-800 pb-1">
                    <span>Diagnóstico de Ubicación en Microsoft Business Central</span>
                    <button type="button" onClick={() => setLocationData(null)} className="text-slate-400 hover:text-white text-xs">✕ Cerrar</button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    <div><b>Tenant ID activo:</b> <code className="text-cyan-300">{locationData.activeConfig?.tenantId}</code></div>
                    <div><b>Entorno:</b> <code className="text-cyan-300">{locationData.activeConfig?.environment}</code></div>
                    <div><b>Empresa seleccionada en la web:</b> <span className="text-amber-200 font-semibold">{selectedCompany}</span></div>
                    <div><b>Empresas en este Business Central:</b> {locationData.companiesList?.map((c: any) => c.name).join(', ')}</div>
                  </div>
                  {locationData.foundInvoices?.length > 0 ? (
                    <div className="bg-emerald-950/80 border border-emerald-500/50 p-2.5 rounded mt-2">
                      <div className="text-emerald-300 font-semibold text-xs mb-1">¡Factura localizada en el sistema!</div>
                      {locationData.foundInvoices.map((inv: any) => (
                        <div key={inv.id || inv.number} className="mt-1 flex items-center justify-between gap-2 flex-wrap text-[11px] border-t border-emerald-800/40 pt-1">
                          <span>
                            Empresa exacta: <strong className="text-white font-mono bg-emerald-900/60 px-1 py-0.5 rounded">{inv.companyName}</strong> | Doc: <strong>{inv.number}</strong> ({inv.status}) | Factura Prov: <strong>{inv.vendorInvoiceNumber}</strong> | Importe: <strong>{inv.totalAmountIncludingTax || '-'} EUR</strong>
                          </span>
                          <a
                            href={inv.bcWebUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2.5 py-1 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded text-[11px] inline-flex items-center gap-1 shadow-xs"
                          >
                            <ExternalLink size={11} />
                            Abrir directamente en {inv.companyName} ↗
                          </a>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="bg-rose-950/80 border border-rose-500/50 p-2.5 rounded mt-2 text-rose-300 text-xs">
                      No se encontró la factura {e.no} en ninguna empresa de este Tenant ({locationData.activeConfig?.tenantId}). Es posible que pertenezca a otro Tenant o haya sido eliminada de BC.
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {d.history.length > 0 && (
          <div className="border border-gray-200 rounded-lg">
            <button onClick={() => setShowHistory(!showHistory)} className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-gray-50">
              {showHistory ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              <span className="font-semibold text-gray-900">Últimas facturas de {d.vendor?.name}</span>
              <span className="text-gray-500">{d.history.length} registradas · modelo de la propuesta</span>
            </button>
            {showHistory && (
              <table className="w-full text-sm border-t border-gray-200">
                <thead className="text-xs uppercase tracking-wider text-gray-500 bg-gray-50">
                  <tr><th className="p-2 text-left">Factura</th><th className="p-2 text-left">Fecha</th><th className="p-2 text-left">Tipo · Nº</th><th className="p-2 text-left">Descripción</th>
                    <th className="p-2 text-right">Cant.</th><th className="p-2 text-right">Coste unit.</th><th className="p-2 text-left">Grupo IVA</th><th /></tr>
                </thead>
                <tbody>
                  {d.history.map(h => (
                    <Fragment key={h.number}>
                      {h.lines.map((l, i) => (
                        <tr key={i} className={i ? '' : 'border-t border-gray-200'}>
                          <td className="p-2 whitespace-nowrap">{i ? '' : <><b>{h.number}</b> <span className="text-xs text-gray-500">{h.vendorInvoiceNumber}</span><DocPdfLink documentNo={h.number} />{h.postingDescription && <span className="block text-xs text-gray-500">{h.postingDescription}</span>}</>}</td>
                          <td className="p-2 text-gray-500 whitespace-nowrap">{i ? '' : h.postingDate}</td>
                          <td className="p-2 font-mono text-xs whitespace-nowrap">{l.lineType} · {l.number}</td>
                          <td className="p-2">{l.description}{l.description2 && <span className="text-gray-500"> · {l.description2}</span>}</td>
                          <td className="p-2 text-xs font-mono">
                            {l.shortcutDimension1Code || h.shortcutDimension1Code ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold text-[10px]" title="Dimensión 1">
                                <Tag size={10} />
                                {l.shortcutDimension1Code || h.shortcutDimension1Code}
                              </span>
                            ) : (
                              <span className="text-gray-400">—</span>
                            )}
                          </td>
                          <td className="p-2 text-right tabular-nums">{l.lineType === 'Comment' ? '' : l.quantity}</td>
                          <td className="p-2 text-right tabular-nums">{l.lineType === 'Comment' ? '' : `${fmt(l.unitCost)} ${h.currency}`}</td>
                          <td className="p-2 text-xs">{l.taxCode}</td>
                          <td className="p-2"><button onClick={() => addLine(l)} title="Copiar esta línea a la factura" className="text-xs font-semibold text-indigo-700 hover:underline whitespace-nowrap">+ copiar</button></td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}



        {st.warnings?.map(w => <p key={w} className="text-xs text-amber-800 flex items-center gap-1"><AlertCircle size={13} /> {w}</p>)}
        {st.error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{st.error}</p>}
        <div className="flex items-center gap-3">
          {st.created ? (
            <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
              <CheckCircle2 size={16} /> {isCredit ? 'Purchase Credit Memo' : 'Purchase Invoice'} {st.created.no} creada · neto {fmt(st.created.net)} {st.created.currency}
              <DocPdfLink documentNo={st.created.no} kind={isCredit ? 'purchCrMemo' : 'purchInv'} />
            </span>
          ) : isReceiptsLocked ? (
            <button
              disabled
              title="Las líneas se liquidan mediante el botón 'Facturar Albaranes' superior"
              className="inline-flex items-center gap-2 text-slate-400 bg-slate-100 border border-slate-300 text-sm font-semibold px-4 py-2 rounded-lg cursor-not-allowed"
            >
              <Lock size={15} />
              <span>Líneas gestionadas por Albaranes de Pedido</span>
            </button>
          ) : (
            <button onClick={onCreate} disabled={st.saving || !d.vendor}
              className={`inline-flex items-center gap-2 text-white text-sm font-semibold px-4 py-2 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed ${
                isCredit
                  ? 'bg-emerald-600 hover:bg-emerald-700 shadow-sm ring-2 ring-emerald-600/30'
                  : 'bg-indigo-600 hover:bg-indigo-700'
              }`}>
              {st.saving ? <RefreshCw size={14} className="animate-spin" /> : (isCredit ? <RotateCcw size={15} /> : null)}
              {isCredit ? 'Enviar abono a BC' : 'Enviar a BC'}{d.existing.length ? ' de nuevo' : ''}
            </button>
          )}
          <div className="ml-auto">
            <OcrFeedbackButton
              kind="COMPRA"
              file={fileObj}
              fileName={d.file}
              invoiceNo={f?.invoiceNo || d.suggestion?.invoiceNo}
              partyNo={d.vendor?.number}
              partyName={d.vendor?.name || d.suggestedVendor?.name}
              detected={{
                vendor: d.vendor, candidates: d.candidates.slice(0, 5), suggestedVendor: d.suggestedVendor, suggestion: d.suggestion,
                warnings: d.warnings, existing: d.existing, recipientMismatch: d.recipientMismatch, detectedDeliveryNotes: d.detectedDeliveryNotes,
                scanned: d.scanned, currency: d.currency, ids: d.ids, pages: d.pages, originalFile: d.originalFile, error: d.error,
                rawText: trimRawText(d.rawText),
              }}
              form={f}
              result={{ created: st.created, error: st.error, warnings: st.warnings }}
            />
          </div>
        </div>
        </div>
      </div>
    </section>
  );
}

// Proveedor: los candidatos reconocidos en el PDF o uno buscado en la empresa
function VendorPicker({
  d,
  onVendor,
  onOpenNewVendor,
  onRefreshVendors,
  isRefreshingVendors,
  companyName,
  idLabel = 'CIF / NIF',
  companyVendors = [],
}: {
  d: Doc;
  onVendor: (v: string) => void;
  onOpenNewVendor: () => void;
  onRefreshVendors?: () => Promise<void> | void;
  isRefreshingVendors?: boolean;
  companyName?: string;
  idLabel?: 'CIF / NIF' | 'NRT';
  companyVendors?: BcVendor[];
}) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex-1 min-w-[320px] max-w-[620px]">
        <label className="block text-xs font-semibold text-gray-500 mb-1">
          Proveedor de la factura
        </label>
        <VendorCombobox
          value={d.vendor?.number || ''}
          candidates={d.candidates}
          vendors={companyVendors}
          companyName={companyName}
          idLabel={idLabel}
          onSelect={onVendor}
          onOpenNewVendor={onOpenNewVendor}
          onRefreshVendors={onRefreshVendors}
          isRefreshingVendors={isRefreshingVendors}
        />
      </div>
      <button
        type="button"
        onClick={() => onOpenNewVendor()}
        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg hover:bg-indigo-100 transition-colors shadow-2xs cursor-pointer h-[38px]"
        title="Crear y dar de alta nuevo proveedor en Business Central"
      >
        <Plus size={14} /> Nuevo proveedor
      </button>
    </div>
  );
}

function FileChip({ name, onRemove, strong, attachment }: { name: string; onRemove: () => void; strong?: boolean; attachment?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs max-w-[280px] ${strong ? 'border-gray-900 bg-gray-50 font-semibold text-gray-900' : 'border-gray-200 bg-gray-50 text-gray-700'}`}>
      {attachment ? <Paperclip size={12} className="shrink-0" /> : <FileText size={12} className="shrink-0" />}
      <span className="truncate" title={name}>{name}</span>
      <button onClick={onRemove} title="Quitar" className="shrink-0 text-gray-400 hover:text-red-600"><X size={12} /></button>
    </span>
  );
}
