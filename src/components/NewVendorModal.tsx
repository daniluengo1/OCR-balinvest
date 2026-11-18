'use client';

import React, { useState, useEffect } from 'react';
import {
  X,
  Building2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  MapPin,
  CreditCard,
  FileText,
  Landmark,
  ChevronDown,
  Edit3,
  RotateCw
} from 'lucide-react';
import type { VendorCandidate } from '@/lib/ocr';

export type DropdownOption = {
  code: string;
  name?: string;
};

interface NewVendorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (vendor: VendorCandidate) => void;
  initialData?: {
    name?: string;
    address?: string;
    country?: string;
    city?: string;
    postalCode?: string;
    phone?: string;
    vat?: string;
    iban?: string;
  };
  companyCountry?: string;
  company?: string;
  isScanned?: boolean;
}

const EU_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'
]);

function pickBestOption(options: DropdownOption[], patterns: RegExp[], fallback: string = ''): string {
  if (!options || options.length === 0) return fallback;
  for (const pat of patterns) {
    const found = options.find(o => pat.test(o.code) || (o.name && pat.test(o.name)));
    if (found) return found.code;
  }
  return options[0]?.code || fallback;
}

export function NewVendorModal({
  isOpen,
  onClose,
  onCreated,
  initialData = {},
  companyCountry = 'ES',
  company,
  isScanned = false,
}: NewVendorModalProps) {
  const [effectiveCompanyCountry, setEffectiveCompanyCountry] = useState(companyCountry || 'ES');
  const [isAndorra, setIsAndorra] = useState(companyCountry === 'AD');

  // Campos del proveedor
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [country, setCountry] = useState(companyCountry === 'AD' ? 'AD' : 'ES');
  const [city, setCity] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [phone, setPhone] = useState('');
  const [vat, setVat] = useState('');
  const [iban, setIban] = useState('');

  // Condiciones de pago y grupos contables
  const [paymentMethodCode, setPaymentMethodCode] = useState('TRANSF');
  const [paymentTermsCode, setPaymentTermsCode] = useState('30 DIAS');
  const [genBusPostingGroup, setGenBusPostingGroup] = useState('NAC');
  const [vatBusPostingGroup, setVatBusPostingGroup] = useState('NAC');
  const [vendorPostingGroup, setVendorPostingGroup] = useState('');

  // Modos de entrada manual alternativa
  const [manualPm, setManualPm] = useState(false);
  const [manualPt, setManualPt] = useState(false);
  const [manualGenBus, setManualGenBus] = useState(false);
  const [manualVatBus, setManualVatBus] = useState(false);
  const [manualVendPost, setManualVendPost] = useState(false);

  // Listas de opciones dinámicas desde Business Central
  const [paymentMethodOptions, setPaymentMethodOptions] = useState<DropdownOption[]>([]);
  const [paymentTermOptions, setPaymentTermOptions] = useState<DropdownOption[]>([]);
  const [genBusPostingGroupOptions, setGenBusPostingGroupOptions] = useState<DropdownOption[]>([]);
  const [vatBusPostingGroupOptions, setVatBusPostingGroupOptions] = useState<DropdownOption[]>([]);
  const [vendorPostingGroupOptions, setVendorPostingGroupOptions] = useState<DropdownOption[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cargar opciones desde Business Central (con refresh garantizado)
  const loadBcOptions = (forceRefresh = false) => {
    let isMounted = true;
    setLoadingOptions(true);

    fetch(`/api/vendors?company=${encodeURIComponent(company || '')}${forceRefresh ? '&refresh=true' : ''}`)
      .then(res => res.json())
      .then(data => {
        if (!isMounted) return;
        const compCountry = (data.companyCountry || companyCountry || 'ES').toUpperCase();
        setEffectiveCompanyCountry(compCountry);
        const isAd = Boolean(data.isAndorra || compCountry === 'AD');
        setIsAndorra(isAd);

        if (Array.isArray(data.paymentMethods) && data.paymentMethods.length > 0) {
          setPaymentMethodOptions(data.paymentMethods);
        }
        if (Array.isArray(data.paymentTerms) && data.paymentTerms.length > 0) {
          setPaymentTermOptions(data.paymentTerms);
        }
        if (Array.isArray(data.genBusPostingGroups) && data.genBusPostingGroups.length > 0) {
          setGenBusPostingGroupOptions(data.genBusPostingGroups);
          setGenBusPostingGroup(prev => {
            if (prev && data.genBusPostingGroups.some((o: DropdownOption) => o.code.toUpperCase() === prev.toUpperCase())) return prev;
            return pickBestOption(data.genBusPostingGroups, isAd ? [/^AND/i, /^LOC/i, /^NAC/i] : [/^NAC/i, /^ESP/i, /^LOC/i], data.genBusPostingGroups[0].code);
          });
        }
        if (Array.isArray(data.vatBusPostingGroups) && data.vatBusPostingGroups.length > 0) {
          setVatBusPostingGroupOptions(data.vatBusPostingGroups);
          setVatBusPostingGroup(prev => {
            if (prev && data.vatBusPostingGroups.some((o: DropdownOption) => o.code.toUpperCase() === prev.toUpperCase())) return prev;
            return pickBestOption(data.vatBusPostingGroups, isAd ? [/^IGI/i, /^AND/i, /^LOC/i, /^NAC/i] : [/^NAC/i, /^IVA/i, /^LOC/i], data.vatBusPostingGroups[0].code);
          });
        }
        if (Array.isArray(data.vendorPostingGroups) && data.vendorPostingGroups.length > 0) {
          setVendorPostingGroupOptions(data.vendorPostingGroups);
          setVendorPostingGroup(prev => {
            if (prev && data.vendorPostingGroups.some((o: DropdownOption) => o.code.toUpperCase() === prev.toUpperCase())) return prev;
            return pickBestOption(data.vendorPostingGroups, [/^ACREED/i, /^PROVEED/i, /^PROV/i, /^NAC/i], data.vendorPostingGroups[0].code);
          });
        }

        const effectiveCountry = (initialData.country || (isAd ? 'AD' : 'ES')).toUpperCase();
        setCountry(effectiveCountry);
        applyPostingGroupDefaults(effectiveCountry, compCountry);
      })
      .catch(err => {
        console.warn('Aviso cargando opciones de Business Central:', err);
      })
      .finally(() => {
        if (isMounted) setLoadingOptions(false);
      });

    return () => {
      isMounted = false;
    };
  };

  useEffect(() => {
    if (!isOpen) return;
    return loadBcOptions(true);
  }, [isOpen, company]);

  // Inicializar datos al abrir modal
  useEffect(() => {
    if (isOpen) {
      setError(null);
      setName(initialData.name || '');
      setAddress(initialData.address || '');
      const isAd = Boolean(isAndorra || effectiveCompanyCountry === 'AD' || companyCountry === 'AD');
      const initialCountry = (initialData.country || (isAd ? 'AD' : 'ES')).toUpperCase();
      setCountry(initialCountry);
      setCity(initialData.city || '');
      setPostalCode(initialData.postalCode || '');
      setPhone(initialData.phone || '');
      setVat(initialData.vat || '');
      setIban(initialData.iban || '');

      setManualPm(false);
      setManualPt(false);
      setManualGenBus(false);
      setManualVatBus(false);
      setManualVendPost(false);

      setVendorPostingGroup('');
      applyPostingGroupDefaults(initialCountry, companyCountry);
    }
  }, [isOpen, initialData, companyCountry]);

  // Actualizar grupos contables por defecto según país (Grupo Registro Prov. se deja vacío para que lo seleccione el usuario)
  const applyPostingGroupDefaults = (c: string, compC: string) => {
    const cNorm = c.trim().toUpperCase();
    const compNorm = compC.trim().toUpperCase();

    const isAd = compNorm === 'AD' || isAndorra || effectiveCompanyCountry === 'AD';
    if (cNorm === compNorm || (isAd && cNorm === 'AD')) {
      // Mismo país que la empresa (Local / Nacional)
      const defGen = pickBestOption(genBusPostingGroupOptions, isAd ? [/^AND/i, /^LOC/i, /^NAC/i] : [/^NAC/i, /^ESP/i, /^LOC/i], isAd ? 'AND' : 'NAC');
      const defVat = pickBestOption(vatBusPostingGroupOptions, isAd ? [/^IGI/i, /^AND/i, /^LOC/i, /^NAC/i] : [/^NAC/i, /^IVA/i, /^LOC/i], isAd ? 'IGI' : 'NAC');
      setGenBusPostingGroup(defGen);
      setVatBusPostingGroup(defVat);
    } else if (EU_COUNTRIES.has(cNorm)) {
      // Intracomunitario
      const defGen = pickBestOption(genBusPostingGroupOptions, [/^UE/i, /^INTRA/i, /^CEE/i], 'UE');
      const defVat = pickBestOption(vatBusPostingGroupOptions, [/^UE/i, /^INTRA/i, /^CEE/i], 'UE');
      setGenBusPostingGroup(defGen);
      setVatBusPostingGroup(defVat);
    } else {
      // Extracomunitario
      const defGen = pickBestOption(genBusPostingGroupOptions, [/^EXTRA/i, /^EXP/i, /^IMPORT/i], 'EXTRAC');
      const defVat = pickBestOption(vatBusPostingGroupOptions, [/^EXTRA/i, /^EXP/i, /^IMPORT/i], 'EXTRAC');
      setGenBusPostingGroup(defGen);
      setVatBusPostingGroup(defVat);
    }
  };

  const handleCountryChange = (newCountry: string) => {
    setCountry(newCountry);
    applyPostingGroupDefaults(newCountry, companyCountry);
  };

  if (!isOpen) return null;

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e && e.preventDefault) e.preventDefault();
    if (!name.trim()) {
      setError('Por favor, introduce el nombre o razón social del proveedor.');
      return;
    }
    if (!vendorPostingGroup.trim()) {
      setError('Por favor, selecciona o introduce el Grupo Registro Proveedor en el desplegable (ej. ACREEDOR).');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      console.log('Enviando alta de nuevo proveedor:', { name, company, country, vat, iban });
      const res = await fetch('/api/vendors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          address,
          country,
          city,
          postalCode,
          phone,
          vat,
          iban,
          paymentMethodCode,
          paymentTermsCode,
          genBusPostingGroup,
          vatBusPostingGroup,
          vendorPostingGroup,
          company,
        }),
      });

      const data = await res.json();
      console.log('Respuesta alta proveedor:', data);
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Error al dar de alta el proveedor en Business Central.');
      }

      onCreated(data.vendor);
      onClose();
    } catch (err: any) {
      console.error('Error al crear proveedor en BC:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const inputStyle =
    'w-full text-xs border border-gray-300 rounded-lg px-2.5 py-1.5 h-8 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-colors bg-white';
  const selectStyle =
    'w-full text-xs border border-gray-300 rounded-lg px-2.5 py-1.5 h-8 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-colors bg-white font-medium text-gray-900 cursor-pointer';
  const labelStyle = 'block text-[11px] font-bold text-gray-700 uppercase tracking-wider mb-1';

  return (
    <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white border border-gray-200 rounded-2xl shadow-2xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
        
        {/* Banner si el documento era escaneado */}
        {isScanned && (
          <div className="mx-6 mt-4 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5">
            <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Documento escaneado / sin capa de texto:</span>
              <span className="ml-1 text-amber-800">
                Este archivo es una imagen escaneada sin texto seleccionable, por lo que no se pudieron autocompletar los campos. Puedes consultar los datos fiscales en el visor lateral del PDF a la izquierda para introducirlos fácilmente.
              </span>
            </div>
          </div>
        )}

        {/* Cabecera de la modal */}
        <div className="px-6 py-4 bg-gradient-to-r from-gray-50 via-indigo-50/30 to-white border-b border-gray-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm">
              <Building2 size={18} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-gray-900 flex items-center gap-1.5 flex-wrap">
                <span>Alta de Nuevo Proveedor en Business Central</span>
                {company && (
                  <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                    Empresa destino: {company}
                  </span>
                )}
              </h2>
              <p className="text-xs text-gray-500">Crea la ficha del proveedor en BC con cuenta bancaria preferida y grupos contables.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 p-1.5 rounded-lg hover:bg-gray-100 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Cuerpo del formulario con scroll */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="p-3 bg-red-50 text-red-800 text-xs rounded-xl border border-red-200 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 text-red-600 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Sección 1: Datos principales y de identificación */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-gray-900 flex items-center gap-1.5 border-b pb-1.5 border-gray-100">
              <Building2 size={13} className="text-indigo-600" />
              Datos Identificativos
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className={labelStyle}>1. Nombre o Razón Social *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="ej. EDAMAR WORLD GROUP S.L."
                  className={`${inputStyle} font-semibold text-gray-900`}
                />
              </div>
              <div>
                <label className={labelStyle}>
                  {(country === 'AD' || isAndorra || effectiveCompanyCountry === 'AD') ? '7. NRT / Tax ID (Andorra)' : '7. CIF / NIF / Tax ID'}
                </label>
                <input
                  type="text"
                  value={vat}
                  onChange={e => setVat(e.target.value)}
                  placeholder={(country === 'AD' || isAndorra || effectiveCompanyCountry === 'AD') ? 'ej. A-700142-B' : 'ej. B25572231'}
                  className={`${inputStyle} font-mono uppercase`}
                />
              </div>
            </div>
          </div>

          {/* Sección 2: Dirección y Contacto */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-gray-900 flex items-center gap-1.5 border-b pb-1.5 border-gray-100">
              <MapPin size={13} className="text-indigo-600" />
              Dirección y Contacto
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="md:col-span-2">
                <label className={labelStyle}>2. Dirección</label>
                <input
                  type="text"
                  value={address}
                  onChange={e => setAddress(e.target.value)}
                  placeholder="ej. C/ Barcelona, 35"
                  className={inputStyle}
                />
              </div>
              <div>
                <label className={labelStyle}>3. País (Código ISO)</label>
                <div className="flex items-center gap-2 h-8">
                  <input
                    type="text"
                    value={country}
                    maxLength={10}
                    onChange={e => handleCountryChange(e.target.value.toUpperCase())}
                    placeholder="ES"
                    className="w-16 h-8 text-xs border border-gray-300 rounded-lg font-mono font-bold uppercase text-center focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 bg-white"
                  />
                  <span className={`inline-flex items-center px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap border shrink-0 ${
                    country.toUpperCase() === effectiveCompanyCountry.toUpperCase()
                      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                      : EU_COUNTRIES.has(country.toUpperCase())
                      ? 'text-blue-700 bg-blue-50 border-blue-200'
                      : 'text-amber-700 bg-amber-50 border-amber-200'
                  }`}>
                    {country.toUpperCase() === effectiveCompanyCountry.toUpperCase()
                      ? (effectiveCompanyCountry === 'AD' ? '🇦🇩 Nacional (Andorra)' : '🇪🇸 Nacional')
                      : EU_COUNTRIES.has(country.toUpperCase())
                      ? '🇪🇺 Intracomunitario (UE)'
                      : '🌐 Extracomunitario'}
                  </span>
                </div>
              </div>
              <div>
                <label className={labelStyle}>4. Población / Ciudad</label>
                <input
                  type="text"
                  value={city}
                  onChange={e => setCity(e.target.value)}
                  placeholder="ej. Balaguer (LLEIDA)"
                  className={inputStyle}
                />
              </div>
              <div>
                <label className={labelStyle}>5. Código Postal</label>
                <input
                  type="text"
                  value={postalCode}
                  onChange={e => setPostalCode(e.target.value)}
                  placeholder="ej. 25600"
                  className={`${inputStyle} font-mono`}
                />
              </div>
              <div>
                <label className={labelStyle}>6. Teléfono</label>
                <input
                  type="text"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  placeholder="ej. 973 449 828"
                  className={inputStyle}
                />
              </div>
            </div>
          </div>

          {/* Sección 3: Condiciones de Pago con Desplegables de BC */}
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b pb-1.5 border-gray-100">
              <h3 className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                <CreditCard size={13} className="text-indigo-600" />
                Condiciones de Pago
              </h3>
              {loadingOptions ? (
                <span className="text-[10px] text-indigo-600 flex items-center gap-1">
                  <Loader2 size={10} className="animate-spin" />
                  Cargando opciones de BC...
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => loadBcOptions(true)}
                  className="text-[10px] text-indigo-600 hover:text-indigo-800 flex items-center gap-1 font-medium hover:underline"
                  title="Recargar valores actualizados desde Business Central"
                >
                  <RotateCw size={10} />
                  Recargar de BC
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* 8. Forma de Pago */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                    8. Forma de Pago
                  </label>
                  <button
                    type="button"
                    onClick={() => setManualPm(!manualPm)}
                    className="text-[10px] text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5"
                  >
                    <Edit3 size={10} />
                    {manualPm ? 'Elegir de lista' : 'Escribir manual'}
                  </button>
                </div>

                {manualPm ? (
                  <input
                    type="text"
                    value={paymentMethodCode}
                    onChange={e => setPaymentMethodCode(e.target.value.toUpperCase())}
                    placeholder="ej. GP BBVA o TRANSF"
                    className={`${inputStyle} font-mono uppercase font-bold`}
                  />
                ) : (
                  <select
                    value={paymentMethodCode}
                    onChange={e => setPaymentMethodCode(e.target.value)}
                    className={selectStyle}
                  >
                    {/* Opción actual si no estuviera en la lista */}
                    {paymentMethodCode && !paymentMethodOptions.some(o => o.code === paymentMethodCode) && (
                      <option value={paymentMethodCode}>{paymentMethodCode}</option>
                    )}
                    {paymentMethodOptions.map(opt => (
                      <option key={opt.code} value={opt.code}>
                        {opt.code}{opt.name && opt.name !== opt.code ? ` — ${opt.name}` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[10px] text-gray-400 mt-0.5 block">
                  Opciones registradas en Business Central
                </span>
              </div>

              {/* 9. Términos de Pago */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                    9. Términos de Pago
                  </label>
                  <button
                    type="button"
                    onClick={() => setManualPt(!manualPt)}
                    className="text-[10px] text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5"
                  >
                    <Edit3 size={10} />
                    {manualPt ? 'Elegir de lista' : 'Escribir manual'}
                  </button>
                </div>

                {manualPt ? (
                  <input
                    type="text"
                    value={paymentTermsCode}
                    onChange={e => setPaymentTermsCode(e.target.value.toUpperCase())}
                    placeholder="ej. 30 DIAS o 15"
                    className={`${inputStyle} font-mono uppercase font-bold`}
                  />
                ) : (
                  <select
                    value={paymentTermsCode}
                    onChange={e => setPaymentTermsCode(e.target.value)}
                    className={selectStyle}
                  >
                    {/* Opción actual si no estuviera en la lista */}
                    {paymentTermsCode && !paymentTermOptions.some(o => o.code === paymentTermsCode) && (
                      <option value={paymentTermsCode}>{paymentTermsCode}</option>
                    )}
                    {paymentTermOptions.map(opt => (
                      <option key={opt.code} value={opt.code}>
                        {opt.code}{opt.name && opt.name !== opt.code ? ` — ${opt.name}` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[10px] text-gray-400 mt-0.5 block">
                  Opciones registradas en Business Central
                </span>
              </div>
            </div>
          </div>

          {/* Sección 4: Cuenta Bancaria Preferida en Business Central */}
          <div className="space-y-3 p-3.5 bg-blue-50/50 rounded-xl border border-blue-200">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                <Landmark size={13} className="text-blue-600" />
                Ficha Banco Proveedor (Cuenta Bancaria Preferida)
              </h3>
              <span className="text-[10px] font-semibold text-blue-700 bg-white px-2 py-0.5 rounded border border-blue-200">
                Código fijo: "01"
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className={labelStyle}>Código de Cuenta</label>
                <input
                  type="text"
                  disabled
                  value="01"
                  className={`${inputStyle} bg-gray-100 font-mono font-bold text-gray-600 cursor-not-allowed`}
                />
                <span className="text-[10px] text-gray-400 mt-0.5 block">
                  Código 01 asignado automáticamente
                </span>
              </div>

              <div className="md:col-span-2">
                <label className={labelStyle}>IBAN del Proveedor</label>
                <input
                  type="text"
                  value={iban}
                  onChange={e => setIban(e.target.value.toUpperCase())}
                  placeholder="ej. ES81 0081 0106 6400 0142 9047"
                  className={`${inputStyle} font-mono font-bold tracking-wider text-gray-900 uppercase`}
                />
                <span className="text-[10px] text-gray-500 mt-0.5 block">
                  Se dará de alta la cuenta '01' con este IBAN y se asignará como cuenta preferida en la ficha de BC.
                </span>
              </div>
            </div>
          </div>

          {/* Sección 5: Grupos Contables en Business Central con Desplegables */}
          <div className="space-y-3 p-3.5 bg-gray-50 rounded-xl border border-gray-200">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                <FileText size={13} className="text-indigo-600" />
                Grupos Contables en Business Central
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadBcOptions(true)}
                  className="text-[10px] text-indigo-600 hover:text-indigo-800 flex items-center gap-1 font-medium hover:underline"
                  title="Recargar valores actualizados desde Business Central"
                >
                  <RotateCw size={10} />
                  Recargar grupos de BC
                </button>
                <span className="text-[10px] font-medium text-gray-500 bg-white px-2 py-0.5 rounded border border-gray-200">
                  {isAndorra || effectiveCompanyCountry === 'AD' ? `Grupos Neg. e IGI: "${genBusPostingGroup}"` : `Grupos Neg. e IVA: "${genBusPostingGroup}"`}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
              {/* 10. Grupo Contable Neg. Gen. */}
              <div>
                <div className="flex items-center justify-between mb-1 h-5">
                  <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wider truncate" title="10. Grupo Contable Negocio General">
                    10. Grupo Neg. Gen.
                  </label>
                  <button
                    type="button"
                    onClick={() => setManualGenBus(!manualGenBus)}
                    className="text-[9px] text-indigo-600 hover:text-indigo-800 shrink-0 ml-1 font-medium"
                  >
                    {manualGenBus ? 'Lista' : 'Manual'}
                  </button>
                </div>

                {manualGenBus ? (
                  <input
                    type="text"
                    required
                    value={genBusPostingGroup}
                    onChange={e => setGenBusPostingGroup(e.target.value.toUpperCase())}
                    className={`${inputStyle} font-mono font-bold bg-white uppercase`}
                  />
                ) : (
                  <select
                    value={genBusPostingGroup}
                    onChange={e => setGenBusPostingGroup(e.target.value)}
                    className={`${selectStyle} font-mono font-bold uppercase`}
                  >
                    {genBusPostingGroup && !genBusPostingGroupOptions.some(o => o.code === genBusPostingGroup) && (
                      <option value={genBusPostingGroup}>{genBusPostingGroup}</option>
                    )}
                    {genBusPostingGroupOptions.map(opt => (
                      <option key={opt.code} value={opt.code}>
                        {opt.code}{opt.name && opt.name !== opt.code ? ` (${opt.name})` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[10px] text-gray-400 mt-0.5 block truncate">Gen. Bus. Posting Group</span>
              </div>

              {/* 11. Grupo Contable IVA Negocio */}
              <div>
                <div className="flex items-center justify-between mb-1 h-5">
                  <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wider truncate" title={`11. Grupo Contable ${isAndorra || effectiveCompanyCountry === 'AD' ? 'IGI' : 'IVA'} Negocio`}>
                    11. Grupo {isAndorra || effectiveCompanyCountry === 'AD' ? 'IGI' : 'IVA'} Neg.
                  </label>
                  <button
                    type="button"
                    onClick={() => setManualVatBus(!manualVatBus)}
                    className="text-[9px] text-indigo-600 hover:text-indigo-800 shrink-0 ml-1 font-medium"
                  >
                    {manualVatBus ? 'Lista' : 'Manual'}
                  </button>
                </div>

                {manualVatBus ? (
                  <input
                    type="text"
                    required
                    value={vatBusPostingGroup}
                    onChange={e => setVatBusPostingGroup(e.target.value.toUpperCase())}
                    className={`${inputStyle} font-mono font-bold bg-white uppercase`}
                  />
                ) : (
                  <select
                    value={vatBusPostingGroup}
                    onChange={e => setVatBusPostingGroup(e.target.value)}
                    className={`${selectStyle} font-mono font-bold uppercase`}
                  >
                    {vatBusPostingGroup && !vatBusPostingGroupOptions.some(o => o.code === vatBusPostingGroup) && (
                      <option value={vatBusPostingGroup}>{vatBusPostingGroup}</option>
                    )}
                    {vatBusPostingGroupOptions.map(opt => (
                      <option key={opt.code} value={opt.code}>
                        {opt.code}{opt.name && opt.name !== opt.code ? ` (${opt.name})` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[10px] text-gray-400 mt-0.5 block truncate">VAT Bus. Posting Group</span>
              </div>

              {/* 12. Grupo Registro Proveedor */}
              <div>
                <div className="flex items-center justify-between mb-1 h-5">
                  <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wider flex items-center gap-0.5 truncate" title="12. Grupo Registro Proveedor">
                    <span>12. Grupo Reg. Prov.</span>
                    <span className="text-red-500 font-bold">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setManualVendPost(!manualVendPost)}
                    className="text-[9px] text-indigo-600 hover:text-indigo-800 shrink-0 ml-1 font-medium"
                  >
                    {manualVendPost ? 'Lista' : 'Manual'}
                  </button>
                </div>

                {manualVendPost ? (
                  <input
                    type="text"
                    required
                    placeholder="ej. ACREEDOR"
                    value={vendorPostingGroup}
                    onChange={e => setVendorPostingGroup(e.target.value.toUpperCase())}
                    className={`${inputStyle} font-mono font-bold bg-white uppercase ${!vendorPostingGroup ? 'border-amber-400 bg-amber-50/20' : ''}`}
                  />
                ) : (
                  <select
                    value={vendorPostingGroup}
                    onChange={e => setVendorPostingGroup(e.target.value)}
                    className={`${selectStyle} font-mono font-bold uppercase ${!vendorPostingGroup ? 'border-amber-400 bg-amber-50/20 text-gray-500' : ''}`}
                  >
                    <option value="">-- Seleccionar Grupo --</option>
                    {vendorPostingGroup && !vendorPostingGroupOptions.some(o => o.code === vendorPostingGroup) && (
                      <option value={vendorPostingGroup}>{vendorPostingGroup}</option>
                    )}
                    {vendorPostingGroupOptions.map(opt => (
                      <option key={opt.code} value={opt.code}>
                        {opt.code}{opt.name && opt.name !== opt.code ? ` (${opt.name})` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[10px] text-gray-400 mt-0.5 block truncate">Vendor Posting Group (ej. ACREEDOR)</span>
              </div>
            </div>
          </div>
        </form>

        {/* Error visible sobre los botones */}
        {error && (
          <div className="px-6 py-2.5 bg-red-50 border-t border-red-200 text-red-800 text-xs flex items-center justify-between gap-2 shrink-0 animate-in fade-in">
            <div className="flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0 text-red-600" />
              <span className="font-semibold">{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-red-500 hover:text-red-700 text-xs font-bold px-1.5 py-0.5 rounded hover:bg-red-100"
            >
              ✕
            </button>
          </div>
        )}

        {/* Pie de la modal con botones */}
        <div className="px-6 py-3.5 bg-gray-50 border-t border-gray-200 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 text-xs font-semibold text-gray-700 hover:text-gray-900 bg-white border border-gray-300 rounded-lg hover:bg-gray-100 transition-colors shadow-2xs"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading}
            className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg shadow-sm flex items-center gap-2 transition-colors cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                <span>Creando proveedor y cuenta en BC...</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={14} />
                <span>Crear Proveedor en BC y Asignar</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
