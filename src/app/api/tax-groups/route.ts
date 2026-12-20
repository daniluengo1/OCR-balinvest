import { NextRequest, NextResponse } from 'next/server';
import { getBcContext, bcFetchAll } from '@/lib/bcClient';
import { cached, HOUR } from '@/lib/cache';
import { getCompanyFiscalSetup } from '@/lib/companySetup';
import { isSelfAssessedTax } from '@/lib/ocr';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || req.cookies.get('empresa_activa')?.value || undefined;
    const ctx = await getBcContext(company);
    const fiscalSetup = await getCompanyFiscalSetup(ctx);

    const force = url.searchParams.get('refresh') === 'true';
    const taxGroups = await cached(`tax-groups:v3:${ctx.companyName}`, 6 * HOUR, async () => {
      let raw: any[] = [];
      try {
        raw = await bcFetchAll(`${ctx.apiBase}/taxGroups`, ctx.token);
      } catch (err: any) {
        console.warn(`Aviso consultando taxGroups en ${ctx.companyName}:`, err.message);
      }

      const parseRate = (code: string, name: string): number => {
        const cleanCode = (code || '').trim().toUpperCase();
        const c = (code + ' ' + name).toUpperCase();
        // Autorepercutido: BC lo repercute y lo soporta a la vez, en la factura son 0 €
        if (isSelfAssessedTax(code) || /autorepercut/i.test(name)) return 0;
        if (cleanCode === '*' || cleanCode === '0' || /exento|no\s*sujeto|sin\s*iva|suplido|dua|exempt|superredu|(?:^|\D)0\s*%?$/i.test(c)) return 0;
        if (c.includes('21')) return 21;
        if (c.includes('10')) return 10;
        if (c.includes('9.5') || c.includes('9,5')) return 9.5;
        if (c.includes('4.5') || c.includes('4,5')) return 4.5;
        if (c.includes('2.5') || c.includes('2,5')) return 2.5;
        if (c.includes('5')) return 5;
        if (c.includes('4')) return 4;
        if (c.includes('1')) return 1;
        if (/\b(?:GEN|GENERAL)\b/i.test(c)) return fiscalSetup.isAndorra ? 4.5 : 21;
        if (/\b(?:RED|REDUIT|REDUCIDO)\b/i.test(c)) return fiscalSetup.isAndorra ? 1 : 10;
        if (/\b(?:ESP|ESPECIAL)\b/i.test(c)) return fiscalSetup.isAndorra ? 2.5 : 4;
        if (/\b(?:INC|INCREMENTAT|INCREMENTADO)\b/i.test(c)) return 9.5;
        return fiscalSetup.isAndorra ? 4.5 : 21;
      };

      const groups = (raw || []).map((t: any) => ({
        code: t.code,
        name: t.displayName || t.code,
        rate: parseRate(t.code, t.displayName || ''),
      }));

      // Si la lista vino vacía de BC, proporcionar defaults según el régimen fiscal de la empresa
      if (!groups.length) {
        if (fiscalSetup.isAndorra) {
          return [
            { code: 'IGI4.5', name: 'IGI General 4.5%', rate: 4.5 },
            { code: 'IGI1', name: 'IGI Reduït 1%', rate: 1 },
            { code: 'IGI2.5', name: 'IGI Especial 2.5%', rate: 2.5 },
            { code: 'IGI9.5', name: 'IGI Incrementat 9.5%', rate: 9.5 },
            { code: 'EXENTO', name: 'Exempt / Superreduït (0%)', rate: 0 },
            { code: 'IMPORT', name: 'IGI Importació / DUA (4.5%)', rate: 4.5 },
          ];
        }

        return [
          { code: 'IVA21', name: 'IVA 21%', rate: 21 },
          { code: 'IVA10', name: 'IVA 10%', rate: 10 },
          { code: 'IVA4', name: 'IVA 4%', rate: 4 },
          { code: 'IVA5', name: 'IVA 5%', rate: 5 },
          { code: 'EXENTO', name: 'Exento (0%)', rate: 0 },
          { code: 'NO SUJETO', name: 'No sujeto (0%)', rate: 0 },
        ];
      }

      return groups;
    }, force);

    return NextResponse.json({ 
      taxGroups,
      isAndorra: fiscalSetup.isAndorra,
      taxLabel: fiscalSetup.taxLabel,
      idLabel: fiscalSetup.idLabel,
      defaultTaxCode: fiscalSetup.defaultTaxCode,
      company: ctx.companyName,
    }, {
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
