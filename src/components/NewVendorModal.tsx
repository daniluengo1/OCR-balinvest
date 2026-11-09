'use client';

import React, { useState, useEffect } from 'react';
import { X, Building2, CheckCircle2, AlertCircle, Loader2, Globe, MapPin, Phone, CreditCard, FileText } from 'lucide-react';
import type { VendorCandidate } from '@/lib/ocr';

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
  };
  companyCountry?: string;
  company?: string;
}

const EU_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'
]);

export function NewVendorModal({
  isOpen,
  onClose,
  onCreated,
  initialData = {},
  companyCountry = 'ES',
  company,
}: NewVendorModalProps) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [country, setCountry] = useState('ES');
  const [city, setCity] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [phone, setPhone] = useState('');
  const [vat, setVat] = useState('');
  const [paymentMethodCode, setPaymentMethodCode] = useState('TRANSF');
  const [paymentTermsCode, setPaymentTermsCode] = useState('30 DIAS');
  const [genBusPostingGroup, setGenBusPostingGroup] = useState('NAC');
  const [vatBusPostingGroup, setVatBusPostingGroup] = useState('NAC');
  const [vendorPostingGroup, setVendorPostingGroup] = useState('NAC');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Inicializar campos cuando se abre la modal
  useEffect(() => {
    if (isOpen) {
      setError(null);
      setName(initialData.name || '');
      setAddress(initialData.address || '');
      const initialCountry = (initialData.country || companyCountry || 'ES').toUpperCase();
      setCountry(initialCountry);
      setCity(initialData.city || '');
      setPostalCode(initialData.postalCode || '');
      setPhone(initialData.phone || '');
      setVat(initialData.vat || '');
      
      applyPostingGroupDefaults(initialCountry, companyCountry);
    }
  }, [isOpen, initialData, companyCountry]);

  // Actualizar grupos contables según el país elegido respecto al país de la empresa
  const applyPostingGroupDefaults = (c: string, compC: string) => {
    const cNorm = c.trim().toUpperCase();
    const compNorm = compC.trim().toUpperCase();

    if (cNorm === compNorm) {
      // Mismo país que la empresa -> Por defecto "NAC"
      setGenBusPostingGroup('NAC');
      setVatBusPostingGroup('NAC');
      setVendorPostingGroup('NAC');
    } else if (EU_COUNTRIES.has(cNorm)) {
      // País intracomunitario
      setGenBusPostingGroup('UE');
      setVatBusPostingGroup('UE');
      setVendorPostingGroup('UE');
    } else {
      // Extracomunitario (ej. Andorra, Reino Unido, Suiza, etc.)
      setGenBusPostingGroup('EXTRAC');
      setVatBusPostingGroup('EXTRAC');
      setVendorPostingGroup('EXTR');
    }
  };

  const handleCountryChange = (newCountry: string) => {
    setCountry(newCountry);
    applyPostingGroupDefaults(newCountry, companyCountry);
  };

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Por favor, introduce el nombre o razón social del proveedor.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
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
          paymentMethodCode,
          paymentTermsCode,
          genBusPostingGroup,
          vatBusPostingGroup,
          vendorPostingGroup,
          company,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Error al dar de alta el proveedor en Business Central.');
      }

      onCreated(data.vendor);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const inputStyle =
    'w-full text-xs border border-gray-300 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-colors bg-white';
  const labelStyle = 'block text-[11px] font-bold text-gray-700 uppercase tracking-wider mb-1';

  return (
    <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white border border-gray-200 rounded-2xl shadow-2xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
        
        {/* Cabecera de la modal */}
        <div className="px-6 py-4 bg-gradient-to-r from-gray-50 via-indigo-50/30 to-white border-b border-gray-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm">
              <Building2 size={18} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-gray-900">Alta de Nuevo Proveedor en Business Central</h2>
              <p className="text-xs text-gray-500">Crea la ficha del proveedor en BC para poder enviar y registrar la factura.</p>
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
                  placeholder="ej. Billingham European Gifts, S.L."
                  className={`${inputStyle} font-semibold text-gray-900`}
                />
              </div>
              <div>
                <label className={labelStyle}>7. CIF / NIF / Tax ID</label>
                <input
                  type="text"
                  value={vat}
                  onChange={e => setVat(e.target.value)}
                  placeholder="ej. B64829294"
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
                  placeholder="ej. C/ Caléndula, 93, Edif. E"
                  className={inputStyle}
                />
              </div>
              <div>
                <label className={labelStyle}>3. País (Código ISO)</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={country}
                    maxLength={10}
                    onChange={e => handleCountryChange(e.target.value.toUpperCase())}
                    placeholder="ES"
                    className={`${inputStyle} w-24 font-mono font-bold uppercase`}
                  />
                  <div className="flex-1 text-[11px] text-gray-500 flex items-center">
                    {country.toUpperCase() === companyCountry.toUpperCase() ? (
                      <span className="text-emerald-700 bg-emerald-50 px-2 py-1 rounded font-medium border border-emerald-200">
                        Nacional (mismo país que la empresa)
                      </span>
                    ) : (
                      <span className="text-blue-700 bg-blue-50 px-2 py-1 rounded font-medium border border-blue-200">
                        {EU_COUNTRIES.has(country.toUpperCase()) ? 'Intracomunitario (UE)' : 'Extracomunitario'}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div>
                <label className={labelStyle}>4. Población / Ciudad</label>
                <input
                  type="text"
                  value={city}
                  onChange={e => setCity(e.target.value)}
                  placeholder="ej. Alcobendas"
                  className={inputStyle}
                />
              </div>
              <div>
                <label className={labelStyle}>5. Código Postal</label>
                <input
                  type="text"
                  value={postalCode}
                  onChange={e => setPostalCode(e.target.value)}
                  placeholder="ej. 28109"
                  className={`${inputStyle} font-mono`}
                />
              </div>
              <div>
                <label className={labelStyle}>6. Teléfono</label>
                <input
                  type="text"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  placeholder="ej. 91 005 96 30"
                  className={inputStyle}
                />
              </div>
            </div>
          </div>

          {/* Sección 3: Condiciones de Pago */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-gray-900 flex items-center gap-1.5 border-b pb-1.5 border-gray-100">
              <CreditCard size={13} className="text-indigo-600" />
              Condiciones de Pago
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className={labelStyle}>8. Forma de Pago</label>
                <input
                  type="text"
                  value={paymentMethodCode}
                  onChange={e => setPaymentMethodCode(e.target.value.toUpperCase())}
                  placeholder="TRANSF"
                  className={`${inputStyle} font-mono uppercase`}
                />
                <span className="text-[10px] text-gray-400 mt-0.5 block">Comunes: TRANSF, RECIBO, PAGARE, CONFIRMING</span>
              </div>
              <div>
                <label className={labelStyle}>9. Términos de Pago</label>
                <input
                  type="text"
                  value={paymentTermsCode}
                  onChange={e => setPaymentTermsCode(e.target.value.toUpperCase())}
                  placeholder="30 DIAS"
                  className={`${inputStyle} font-mono uppercase`}
                />
                <span className="text-[10px] text-gray-400 mt-0.5 block">Comunes: CONTADO, 30 DIAS, 60 DIAS</span>
              </div>
            </div>
          </div>

          {/* Sección 4: Grupos Contables de Business Central */}
          <div className="space-y-3 p-3.5 bg-gray-50 rounded-xl border border-gray-200">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                <FileText size={13} className="text-indigo-600" />
                Grupos Contables en Business Central
              </h3>
              <span className="text-[10px] font-medium text-gray-500 bg-white px-2 py-0.5 rounded border border-gray-200">
                Ajustado automáticamente a "{country === companyCountry ? 'NAC' : EU_COUNTRIES.has(country) ? 'UE' : 'EXTRAC'}"
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className={labelStyle}>10. Grupo Contable Neg. Gen.</label>
                <input
                  type="text"
                  required
                  value={genBusPostingGroup}
                  onChange={e => setGenBusPostingGroup(e.target.value.toUpperCase())}
                  className={`${inputStyle} font-mono font-bold bg-white uppercase`}
                />
                <span className="text-[10px] text-gray-400 mt-0.5 block">Gen. Bus. Posting Group</span>
              </div>
              <div>
                <label className={labelStyle}>11. Grupo Contable IVA Negocio</label>
                <input
                  type="text"
                  required
                  value={vatBusPostingGroup}
                  onChange={e => setVatBusPostingGroup(e.target.value.toUpperCase())}
                  className={`${inputStyle} font-mono font-bold bg-white uppercase`}
                />
                <span className="text-[10px] text-gray-400 mt-0.5 block">VAT Bus. Posting Group</span>
              </div>
              <div>
                <label className={labelStyle}>12. Grupo Registro Proveedor</label>
                <input
                  type="text"
                  required
                  value={vendorPostingGroup}
                  onChange={e => setVendorPostingGroup(e.target.value.toUpperCase())}
                  className={`${inputStyle} font-mono font-bold bg-white uppercase`}
                />
                <span className="text-[10px] text-gray-400 mt-0.5 block">Vendor Posting Group</span>
              </div>
            </div>
          </div>
        </form>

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
                <span>Creando proveedor en BC...</span>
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
