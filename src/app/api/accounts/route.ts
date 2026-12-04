import { NextRequest, NextResponse } from 'next/server';
import { getBcContext, bcFetchAll } from '@/lib/bcClient';
import { cached, HOUR } from '@/lib/cache';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || req.cookies.get('empresa_activa')?.value || undefined;
    const ctx = await getBcContext(company);

    const force = url.searchParams.get('refresh') === 'true';
    const accounts = await cached(`accounts:v3:${ctx.companyName}`, 6 * HOUR, async () => {
      // 1. Intentar servicios OData de Plan de cuentas para filtrar estrictamente Tipo Mov. = 'Registro' y Registro Directo = true
      const odataServices = ['Plan_de_cuentas', 'Plan_de_cuentas_Excel', 'Plan_cuentas_Excel', 'Chart_of_Accounts', 'Pla_de_comptes', 'Pla_de_comptes_Excel', 'G_L_Accounts'];
      for (const svc of odataServices) {
        try {
          const odataEndpoint = `${ctx.odataCompanyBase}/${svc}?$filter=Account_Type eq 'Posting' and Direct_Posting eq true&$select=No,Name,VAT_Prod_Posting_Group,Account_Category,Account_Subcategory_Descript&$top=5000`;
          const rawOdata = await bcFetchAll(odataEndpoint, ctx.token);
          if (rawOdata && rawOdata.length > 0) {
            return rawOdata.map((a: any) => ({
              number: a.No,
              name: a.Name || '',
              category: a.Account_Category === ' ' ? 'Expense' : a.Account_Category || '',
              subCategory: a.Account_Subcategory_Descript || '',
              vatProdPostingGroup: a.VAT_Prod_Posting_Group || '',
              directPosting: true,
            })).sort((a, b) => a.number.localeCompare(b.number));
          }
        } catch {
          // probar siguiente servicio o sin campos opcionales
          try {
            const simpleEndpoint = `${ctx.odataCompanyBase}/${svc}?$filter=Account_Type eq 'Posting'&$select=No,Name&$top=5000`;
            const rawSimple = await bcFetchAll(simpleEndpoint, ctx.token);
            if (rawSimple && rawSimple.length > 0) {
              return rawSimple.map((a: any) => ({
                number: a.No,
                name: a.Name || '',
                category: '',
                subCategory: '',
                vatProdPostingGroup: '',
                directPosting: true,
              })).sort((a, b) => a.number.localeCompare(b.number));
            }
          } catch {}
        }
      }

      // 2. Fallback a API estándar v2 (sin accountType, que no existe en API v2) excluyendo cuentas padre y cabeceras cortas PGC
      const endpoint = `${ctx.apiBase}/accounts?$select=id,number,displayName,category,subCategory,directPosting,blocked`;
      const raw = await bcFetchAll(endpoint, ctx.token);
      const allNos = raw.map((a: any) => String(a.number || '').trim()).filter(Boolean);
      const isPgcLongChart = allNos.filter((no) => /^\d{6,}$/.test(no)).length >= 20;
      const parentPrefixes = new Set<string>();
      for (const no of allNos) {
        for (let len = 1; len < no.length; len++) parentPrefixes.add(no.slice(0, len));
      }
      return raw
        .filter((a: any) => {
          const no = String(a.number || '').trim();
          if (!no || a.blocked === true || a.directPosting !== true) return false;
          if (parentPrefixes.has(no)) return false;
          if (isPgcLongChart && /^\d{1,4}$/.test(no)) return false;
          return true;
        })
        .map((a: any) => ({
          number: a.number,
          name: a.displayName || '',
          category: a.category === '_x0020_' ? '' : a.category || '',
          subCategory: a.subCategory || '',
          vatProdPostingGroup: '',
          directPosting: Boolean(a.directPosting),
        }))
        .sort((a, b) => a.number.localeCompare(b.number));
    }, force);

    return NextResponse.json({ accounts }, {
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
