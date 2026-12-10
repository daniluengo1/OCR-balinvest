import { readSetting, writeSetting, listSettingsByPrefix } from '@/lib/cache';
import { BcContext, bcFetchAll, odataUrl, getSharedSettingPrefix } from '@/lib/bcClient';

export type FiscalRegime = 'ES' | 'AD';

export type CompanyFiscalSetup = {
  company: string;
  country: FiscalRegime;
  taxLabel: 'IVA' | 'IGI';
  idLabel: 'CIF / NIF' | 'NRT';
  defaultTaxCode: 'IVA21' | 'IGI4.5';
  defaultTaxRate: number;
  isAndorra: boolean;
  isManual?: boolean;
};

// Expresión regular para NRT de Andorra (Número de Registre Tributari)
// Formato: 1 letra (A, D, E, F, L, U) + 6 o 7 dígitos + 1 letra. Ej: F-123456-A, L700123K, U-123456-Z
export const AD_NRT_REGEX = /\b(?:AD[- ]?)?([ADEFLU][ -]?\d{6,7}[ -]?[A-Z])\b/i;

// Nombres o identificadores comunes que denotan Andorra
const ANDORRA_INDICATORS = [
  'STRATEGOS',
  'ANDORRA',
  'PRODSTR',
  'AD200',
  'AD500',
  'LA VELLA',
  'ESCALDES',
  'ENCAMP',
  'SANT JULIA',
  'LA MASSANA',
  'ORDINO',
  'CANILLO'
];

/**
 * Obtiene la configuración fiscal de una empresa.
 * Prioridad:
 * 1. Configuración guardada manualmente en base de datos.
 * 2. Detección automática en Business Central (Company Information / Tax ID / Nombre).
 */
export async function getCompanyFiscalSetup(ctx: BcContext): Promise<CompanyFiscalSetup> {
  const companyName = ctx.companyName || '';
  const key = `company-fiscal:${companyName}`;

  // 1. Revisar si hay configuración manual guardada (aislada por empresa/portal, con fallback legacy)
  const prefix = await getSharedSettingPrefix();
  const saved =
    (await readSetting<CompanyFiscalSetup | null>(`${prefix}${key}`, null)) ||
    (await readSetting<CompanyFiscalSetup | null>(key, null));
  if (saved && saved.country) {
    return {
      ...saved,
      isAndorra: saved.country === 'AD',
      taxLabel: saved.country === 'AD' ? 'IGI' : 'IVA',
      idLabel: saved.country === 'AD' ? 'NRT' : 'CIF / NIF',
      defaultTaxCode: saved.country === 'AD' ? 'IGI4.5' : 'IVA21',
      defaultTaxRate: saved.country === 'AD' ? 4.5 : 21,
    };
  }

  // 1b. Revisar si hay un régimen fiscal por defecto fijado para todas las empresas
  const defaultCountry = await getDefaultCountry();
  if (defaultCountry) {
    return {
      company: companyName,
      country: defaultCountry,
      taxLabel: defaultCountry === 'AD' ? 'IGI' : 'IVA',
      idLabel: defaultCountry === 'AD' ? 'NRT' : 'CIF / NIF',
      defaultTaxCode: defaultCountry === 'AD' ? 'IGI4.5' : 'IVA21',
      defaultTaxRate: defaultCountry === 'AD' ? 4.5 : 21,
      isAndorra: defaultCountry === 'AD',
      isManual: true,
    };
  }

  // 2. Detección automática
  let isAndorra = false;

  // Detección por nombre de empresa o entorno
  const compUpper = companyName.toUpperCase();
  const envUpper = (ctx.environment || '').toUpperCase();
  if (ANDORRA_INDICATORS.some(ind => compUpper.includes(ind) || envUpper.includes(ind))) {
    isAndorra = true;
  }

  // Detección consultando Company Information en Business Central
  if (!isAndorra) {
    try {
      // Intento API v2.0
      const compInfo = await bcFetchAll(
        odataUrl(`${ctx.apiBase}/companyInformation`, { $select: 'country,countryLetterCode,taxRegistrationNumber' }),
        ctx.token
      ).catch(() => []);

      const info = compInfo[0];
      if (info) {
        const cCode = (info.countryLetterCode || info.country || '').trim().toUpperCase();
        const taxNum = (info.taxRegistrationNumber || '').trim().toUpperCase();
        if (cCode === 'AD' || taxNum.startsWith('AD') || AD_NRT_REGEX.test(taxNum)) {
          isAndorra = true;
        }
      }
    } catch {}
  }

  // Intento OData Table 79 si aún no sabemos
  if (!isAndorra) {
    try {
      const odataInfo = await bcFetchAll(
        `${ctx.odataCompanyBase}/CompanyInformation`,
        ctx.token
      ).catch(() => []);

      const oInfo = odataInfo[0];
      if (oInfo) {
        const cCode = (oInfo.Country_Region_Code || oInfo.Country || '').trim().toUpperCase();
        const vatReg = (oInfo.VAT_Registration_No || oInfo.Registration_No || '').trim().toUpperCase();
        if (cCode === 'AD' || vatReg.startsWith('AD') || AD_NRT_REGEX.test(vatReg)) {
          isAndorra = true;
        }
      }
    } catch {}
  }

  const country: FiscalRegime = isAndorra ? 'AD' : 'ES';

  return {
    company: companyName,
    country,
    taxLabel: isAndorra ? 'IGI' : 'IVA',
    idLabel: isAndorra ? 'NRT' : 'CIF / NIF',
    defaultTaxCode: isAndorra ? 'IGI4.5' : 'IVA21',
    defaultTaxRate: isAndorra ? 4.5 : 21,
    isAndorra,
    isManual: false,
  };
}

/**
 * Guarda manualmente la configuración fiscal de una empresa.
 */
export async function saveCompanyFiscalSetup(
  companyName: string,
  country: FiscalRegime
): Promise<CompanyFiscalSetup> {
  const isAndorra = country === 'AD';
  const setup: CompanyFiscalSetup = {
    company: companyName,
    country,
    taxLabel: isAndorra ? 'IGI' : 'IVA',
    idLabel: isAndorra ? 'NRT' : 'CIF / NIF',
    defaultTaxCode: isAndorra ? 'IGI4.5' : 'IVA21',
    defaultTaxRate: isAndorra ? 4.5 : 21,
    isAndorra,
    isManual: true,
  };

  const prefix = await getSharedSettingPrefix();
  const key = `${prefix}company-fiscal:${companyName}`;
  await writeSetting(key, setup);
  return setup;
}

/**
 * Guarda el régimen por defecto global para todas las empresas actuales y futuras del portal/cliente.
 */
export async function saveDefaultCountry(country: FiscalRegime): Promise<void> {
  const prefix = await getSharedSettingPrefix();
  await writeSetting(`${prefix}company-fiscal:default_country`, country);
}

export async function getDefaultCountry(): Promise<FiscalRegime | null> {
  const prefix = await getSharedSettingPrefix();
  const scoped = await readSetting<FiscalRegime | null>(`${prefix}company-fiscal:default_country`, null);
  if (scoped) return scoped;
  return await readSetting<FiscalRegime | null>('company-fiscal:default_country', null);
}

/** Lista todas las configuraciones fiscales guardadas del portal/cliente actual. */
export async function listAllCompanyFiscalSetups(): Promise<Record<string, CompanyFiscalSetup>> {
  const prefix = await getSharedSettingPrefix();
  const scoped = await listSettingsByPrefix<CompanyFiscalSetup>(`${prefix}company-fiscal:`);
  const legacy = Object.keys(scoped).length === 0 ? await listSettingsByPrefix<CompanyFiscalSetup>('company-fiscal:') : {};
  const merged = { ...legacy, ...scoped };
  delete (merged as Record<string, unknown>)['default_country'];
  return merged;
}

/** Lee la configuración fiscal guardada (sin llamar a BC) para una empresa concreta. */
export async function getStoredCompanyFiscalSetup(companyName: string): Promise<CompanyFiscalSetup | null> {
  const prefix = await getSharedSettingPrefix();
  return (
    (await readSetting<CompanyFiscalSetup | null>(`${prefix}company-fiscal:${companyName}`, null)) ||
    (await readSetting<CompanyFiscalSetup | null>(`company-fiscal:${companyName}`, null))
  );
}

/**
 * Guarda masivamente el régimen fiscal para una lista de empresas y fija el valor predeterminado global.
 */
export async function saveAllCompaniesFiscalSetup(
  companies: string[],
  country: FiscalRegime
): Promise<Record<string, CompanyFiscalSetup>> {
  await saveDefaultCountry(country);
  const prefix = await getSharedSettingPrefix();
  const isAndorra = country === 'AD';
  const result: Record<string, CompanyFiscalSetup> = {};

  for (const comp of companies) {
    if (!comp) continue;
    const setup: CompanyFiscalSetup = {
      company: comp,
      country,
      taxLabel: isAndorra ? 'IGI' : 'IVA',
      idLabel: isAndorra ? 'NRT' : 'CIF / NIF',
      defaultTaxCode: isAndorra ? 'IGI4.5' : 'IVA21',
      defaultTaxRate: isAndorra ? 4.5 : 21,
      isAndorra,
      isManual: true,
    };
    result[comp] = setup;
    await writeSetting(`${prefix}company-fiscal:${comp}`, setup);
  }

  return result;
}
