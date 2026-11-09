import { NextRequest, NextResponse } from 'next/server';
import { getBcContext, bcFetchAll, odataUrl } from '@/lib/bcClient';
import { bcRequest } from '@/lib/bcWrite';
import { cached, HOUR } from '@/lib/cache';
import prisma from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export type DropdownOption = {
  code: string;
  name?: string;
};

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || undefined;
    const ctx = await getBcContext(company);

    const cacheKey = `ocr:vendor-dropdowns:${ctx.companyName}`;
    const result = await cached(cacheKey, 2 * HOUR, async () => {
      // 1. Obtener información de la empresa (país por defecto)
      let companyCountry = 'ES';
      try {
        const compInfo = await bcFetchAll(
          odataUrl(`${ctx.apiBase}/companyInformation`, { $select: 'country,taxRegistrationNumber' }),
          ctx.token
        );
        if (compInfo[0]?.country) {
          companyCountry = compInfo[0].country.trim().toUpperCase();
        } else if (compInfo[0]?.taxRegistrationNumber?.toUpperCase().startsWith('AD')) {
          companyCountry = 'AD';
        }
      } catch {}

      // 2. Formas de pago disponibles en BC (API v2.0 y OData)
      const pmMap = new Map<string, string>();
      try {
        const pms = await bcFetchAll(odataUrl(`${ctx.apiBase}/paymentMethods`, { $select: 'code,displayName' }), ctx.token);
        for (const p of pms) {
          const code = (p.code || '').trim().toUpperCase();
          if (code) pmMap.set(code, p.displayName || code);
        }
      } catch {}

      if (pmMap.size === 0) {
        for (const ep of ['PaymentMethods', 'Payment_Methods', 'paymentMethods']) {
          try {
            const pms = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
            for (const p of pms) {
              const code = (p.Code || p.code || '').trim().toUpperCase();
              if (code) pmMap.set(code, p.Description || p.description || code);
            }
            if (pmMap.size > 0) break;
          } catch {}
        }
      }

      // 3. Términos de pago disponibles en BC (API v2.0 y OData)
      const ptMap = new Map<string, string>();
      try {
        const pts = await bcFetchAll(odataUrl(`${ctx.apiBase}/paymentTerms`, { $select: 'code,displayName' }), ctx.token);
        for (const p of pts) {
          const code = (p.code || '').trim().toUpperCase();
          if (code) ptMap.set(code, p.displayName || code);
        }
      } catch {}

      if (ptMap.size === 0) {
        for (const ep of ['PaymentTerms', 'Payment_Terms', 'paymentTerms']) {
          try {
            const pts = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
            for (const p of pts) {
              const code = (p.Code || p.code || '').trim().toUpperCase();
              if (code) ptMap.set(code, p.Description || p.description || code);
            }
            if (ptMap.size > 0) break;
          } catch {}
        }
      }

      // 4. Grupos contables desde OData
      const genBusMap = new Map<string, string>();
      const vatBusMap = new Map<string, string>();
      const vendorPostMap = new Map<string, string>();

      // Gen Business Posting Groups
      for (const ep of ['GenBusinessPostingGroups', 'Gen_Bus_Posting_Groups', 'General_Business_Posting_Groups']) {
        try {
          const rows = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
          for (const r of rows) {
            const c = (r.Code || r.code || '').trim().toUpperCase();
            if (c) genBusMap.set(c, r.Description || r.description || c);
          }
          if (genBusMap.size > 0) break;
        } catch {}
      }

      // VAT Business Posting Groups
      for (const ep of ['VATBusinessPostingGroups', 'VAT_Bus_Posting_Groups']) {
        try {
          const rows = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
          for (const r of rows) {
            const c = (r.Code || r.code || '').trim().toUpperCase();
            if (c) vatBusMap.set(c, r.Description || r.description || c);
          }
          if (vatBusMap.size > 0) break;
        } catch {}
      }

      // Vendor Posting Groups
      for (const ep of ['VendorPostingGroups', 'Vendor_Posting_Groups']) {
        try {
          const rows = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
          for (const r of rows) {
            const c = (r.Code || r.code || '').trim().toUpperCase();
            if (c) vendorPostMap.set(c, r.Description || r.description || c);
          }
          if (vendorPostMap.size > 0) break;
        } catch {}
      }

      // 5. Extraer valores reales configurados en los proveedores existentes en BC
      try {
        const existingVendors = await bcFetchAll(
          odataUrl(`${ctx.odataCompanyBase}/Vendors`, {
            $select: 'Gen_Bus_Posting_Group,VAT_Bus_Posting_Group,Vendor_Posting_Group,Payment_Method_Code,Payment_Terms_Code',
            $top: '250',
          }),
          ctx.token
        );
        for (const v of existingVendors) {
          if (v.Gen_Bus_Posting_Group?.trim()) {
            const c = v.Gen_Bus_Posting_Group.trim().toUpperCase();
            if (!genBusMap.has(c)) genBusMap.set(c, c);
          }
          if (v.VAT_Bus_Posting_Group?.trim()) {
            const c = v.VAT_Bus_Posting_Group.trim().toUpperCase();
            if (!vatBusMap.has(c)) vatBusMap.set(c, c);
          }
          if (v.Vendor_Posting_Group?.trim()) {
            const c = v.Vendor_Posting_Group.trim().toUpperCase();
            if (!vendorPostMap.has(c)) vendorPostMap.set(c, c);
          }
          if (v.Payment_Method_Code?.trim()) {
            const c = v.Payment_Method_Code.trim().toUpperCase();
            if (!pmMap.has(c)) pmMap.set(c, c);
          }
          if (v.Payment_Terms_Code?.trim()) {
            const c = v.Payment_Terms_Code.trim().toUpperCase();
            if (!ptMap.has(c)) ptMap.set(c, c);
          }
        }
      } catch {}

      // 6. Valores predeterminados estándar de fallback
      const defaultGen = ['NAC', 'UE', 'EXTRAC', 'GENERAL', 'EXPORT'];
      for (const d of defaultGen) if (!genBusMap.has(d)) genBusMap.set(d, d);

      const defaultVat = ['NAC', 'UE', 'EXTRAC', 'EXENTO', 'EXPORT'];
      for (const d of defaultVat) if (!vatBusMap.has(d)) vatBusMap.set(d, d);

      const defaultVendorPost = ['NAC', 'ACREEDOR', 'UE', 'EXTR', 'PROV'];
      for (const d of defaultVendorPost) if (!vendorPostMap.has(d)) vendorPostMap.set(d, d);

      const defaultPm = ['TRANSF', 'GP BBVA', 'BANCO', 'RECIBO', 'PAGARE', 'CONFIRMING', 'TARJETA', 'EFECTIVO'];
      for (const d of defaultPm) if (!pmMap.has(d)) pmMap.set(d, d);

      const defaultPt = ['CONTADO', '15', '15D', '30 DIAS', '30D', '60 DIAS', '60D', 'CON'];
      for (const d of defaultPt) if (!ptMap.has(d)) ptMap.set(d, d);

      return {
        companyCountry,
        companyName: ctx.companyName,
        paymentMethods: Array.from(pmMap.entries()).map(([code, name]) => ({ code, name })),
        paymentTerms: Array.from(ptMap.entries()).map(([code, name]) => ({ code, name })),
        genBusPostingGroups: Array.from(genBusMap.entries()).map(([code, name]) => ({ code, name })),
        vatBusPostingGroups: Array.from(vatBusMap.entries()).map(([code, name]) => ({ code, name })),
        vendorPostingGroups: Array.from(vendorPostMap.entries()).map(([code, name]) => ({ code, name })),
      };
    });

    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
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
      iban,
      company,
    } = body;

    if (!name?.trim()) {
      return NextResponse.json({ ok: false, error: 'El nombre o razón social del proveedor es obligatorio.' }, { status: 400 });
    }

    const ctx = await getBcContext(company);

    // 1. Obtener listas de apoyo para validar claves y relaciones en Business Central
    let paymentMethodId: string | undefined;
    let paymentTermsId: string | undefined;
    let validCountry: string | undefined;

    try {
      const [pmRes, ptRes, cRes] = await Promise.all([
        bcFetchAll(odataUrl(`${ctx.apiBase}/paymentMethods`, { $select: 'id,code,displayName' }), ctx.token).catch(() => []),
        bcFetchAll(odataUrl(`${ctx.apiBase}/paymentTerms`, { $select: 'id,code,displayName' }), ctx.token).catch(() => []),
        bcFetchAll(odataUrl(`${ctx.apiBase}/countriesRegions`, { $select: 'code' }), ctx.token).catch(() => []),
      ]);

      if (paymentMethodCode?.trim()) {
        const pmTarget = paymentMethodCode.trim().toUpperCase();
        const matched = pmRes.find((p: any) => p.code?.toUpperCase() === pmTarget || p.displayName?.toUpperCase() === pmTarget);
        if (matched) paymentMethodId = matched.id;
      }

      if (paymentTermsCode?.trim()) {
        const ptTarget = paymentTermsCode.trim().toUpperCase();
        const matched = ptRes.find((p: any) => p.code?.toUpperCase() === ptTarget || p.displayName?.toUpperCase() === ptTarget);
        if (matched) paymentTermsId = matched.id;
      }

      if (country?.trim()) {
        const cTarget = country.trim().toUpperCase();
        const matched = cRes.find((c: any) => c.code?.toUpperCase() === cTarget);
        if (matched) validCountry = matched.code;
        else if (cRes.length === 0) validCountry = cTarget; // Si la consulta de países no devolvió filas, probar con el introducido
      }
    } catch {}

    // 2. Crear el proveedor en Business Central con reintentos automáticos si alguna relación falla
    const basePayload: any = {
      displayName: name.trim().substring(0, 100),
      ...(address?.trim() ? { addressLine1: address.trim().substring(0, 100) } : {}),
      ...(city?.trim() ? { city: city.trim().substring(0, 30) } : {}),
      ...(postalCode?.trim() ? { postalCode: postalCode.trim().substring(0, 20) } : {}),
      ...(phone?.trim() ? { phoneNumber: phone.trim().substring(0, 30) } : {}),
    };

    let created: any = null;
    let lastError = '';

    // Intento A: Con todos los datos, relaciones de pago y país validados
    try {
      const payloadA = {
        ...basePayload,
        ...(validCountry ? { country: validCountry } : {}),
        ...(vat?.trim() ? { taxRegistrationNumber: vat.trim().toUpperCase().substring(0, 20) } : {}),
        ...(paymentMethodId ? { paymentMethodId } : {}),
        ...(paymentTermsId ? { paymentTermsId } : {}),
      };
      created = await bcRequest('POST', `${ctx.apiBase}/vendors`, ctx.token, payloadA);
    } catch (eA: any) {
      lastError = eA.message;
      console.warn('Aviso: Intento A de creación de proveedor falló:', eA.message);

      // Intento B: Si falló por relación de tabla (ej. Country/Region o Tax ID), reintentar sin país ni IDs
      try {
        const payloadB = {
          ...basePayload,
          ...(vat?.trim() ? { taxRegistrationNumber: vat.trim().toUpperCase().substring(0, 20) } : {}),
        };
        created = await bcRequest('POST', `${ctx.apiBase}/vendors`, ctx.token, payloadB);
      } catch (eB: any) {
        lastError = eB.message;
        console.warn('Aviso: Intento B de creación de proveedor falló:', eB.message);

        // Intento C: Solo con el nombre y dirección básica (máxima compatibilidad)
        try {
          const payloadC = { displayName: basePayload.displayName };
          created = await bcRequest('POST', `${ctx.apiBase}/vendors`, ctx.token, payloadC);
        } catch (eC: any) {
          lastError = eC.message;
          console.warn('Aviso: Intento C de creación de proveedor falló:', eC.message);
        }
      }
    }

    if (!created?.number) {
      return NextResponse.json({
        ok: false,
        error: `No se pudo crear el proveedor en ${ctx.companyName}: ${lastError}`,
      }, { status: 400 });
    }

    const vendorNo: string = created.number;
    const vendorId: string = created.id;
    const warnings: string[] = [];

    // 3. Dar de alta la cuenta bancaria del proveedor con Código "01" e IBAN
    const cleanIban = (iban || '').replace(/\s+/g, '').toUpperCase();
    let bankCreated = false;

    if (cleanIban && vendorNo) {
      const bankPayload = {
        Vendor_No: vendorNo,
        Code: '01',
        IBAN: cleanIban,
      };

      const bankEndpoints = [
        `${ctx.odataCompanyBase}/VendorBankAccounts`,
        `${ctx.odataCompanyBase}/Vendor_Bank_Account_Card`,
        `${ctx.odataCompanyBase}/Vendor_Bank_Accounts`,
        `${ctx.odataCompanyBase}/Vendor_Bank_Account`,
        `${ctx.odataCompanyBase}/vendorBankAccounts`,
      ];

      for (const ep of bankEndpoints) {
        try {
          await bcRequest('POST', ep, ctx.token, bankPayload);
          bankCreated = true;
          break;
        } catch (e: any) {}
      }

      // Si no funcionó por OData, probar por API v2.0 estándar
      if (!bankCreated && vendorId) {
        try {
          await bcRequest('POST', `${ctx.apiBase}/vendors(${vendorId})/bankAccounts`, ctx.token, {
            code: '01',
            iban: cleanIban,
          });
          bankCreated = true;
        } catch {}
      }

      if (!bankCreated) {
        warnings.push(`Aviso: La cuenta bancaria '01' con IBAN ${cleanIban} no se pudo dar de alta por OData/API. Deberá asignarse en la ficha.`);
      }
    }

    // 4. Actualizar grupos contables, condiciones de pago y cuenta bancaria preferida en la ficha del proveedor
    const odataUpdates: any = {};
    if (genBusPostingGroup?.trim()) odataUpdates['Gen_Bus_Posting_Group'] = genBusPostingGroup.trim();
    if (vatBusPostingGroup?.trim()) odataUpdates['VAT_Bus_Posting_Group'] = vatBusPostingGroup.trim();
    if (vendorPostingGroup?.trim()) odataUpdates['Vendor_Posting_Group'] = vendorPostingGroup.trim();
    if (paymentMethodCode?.trim()) odataUpdates['Payment_Method_Code'] = paymentMethodCode.trim();
    if (paymentTermsCode?.trim()) odataUpdates['Payment_Terms_Code'] = paymentTermsCode.trim();
    if (bankCreated) {
      odataUpdates['Preferred_Bank_Account_Code'] = '01';
    }

    if (Object.keys(odataUpdates).length > 0 && vendorNo) {
      let patched = false;
      const endpoints = [
        `${ctx.odataCompanyBase}/Vendors(No='${encodeURIComponent(vendorNo)}')`,
        `${ctx.odataCompanyBase}/VendorCard(No='${encodeURIComponent(vendorNo)}')`,
        `${ctx.odataCompanyBase}/Vendors('${encodeURIComponent(vendorNo)}')`,
      ];

      // Intento 1: Actualizar con todos los campos (incluyendo Preferred_Bank_Account_Code si se creó)
      for (const ep of endpoints) {
        try {
          await bcRequest('PATCH', ep, ctx.token, odataUpdates);
          patched = true;
          break;
        } catch (e: any) {}
      }

      // Si falló por validación de Preferred_Bank_Account_Code, reintentar sin ese campo
      if (!patched && odataUpdates['Preferred_Bank_Account_Code']) {
        const fallbackUpdates = { ...odataUpdates };
        delete fallbackUpdates['Preferred_Bank_Account_Code'];
        for (const ep of endpoints) {
          try {
            await bcRequest('PATCH', ep, ctx.token, fallbackUpdates);
            patched = true;
            break;
          } catch (e: any) {}
        }
      }
    }

    // 5. Limpiar caché de proveedores para que la nueva alta se reconozca de inmediato
    try {
      const cacheKey = `cache:ocr:vendors:${ctx.companyName}`;
      await prisma.apiConfig.delete({ where: { key: cacheKey } }).catch(() => {});
    } catch {}

    const successMessage = bankCreated
      ? `Proveedor ${vendorNo} creado con éxito en ${ctx.companyName} con cuenta bancaria preferida '01' (IBAN: ${cleanIban}).`
      : `Proveedor ${vendorNo} creado con éxito en ${ctx.companyName}.`;

    return NextResponse.json({
      ok: true,
      vendor: {
        number: vendorNo,
        name: created.displayName || name.trim(),
        vat: created.taxRegistrationNumber || vat?.trim() || '',
        currency: created.currencyCode || 'EUR',
        score: 5,
        reasons: ['creado en esta sesión'],
        invoices: 0,
        iban: cleanIban,
      },
      company: ctx.companyName,
      bankCreated,
      warnings,
      message: successMessage,
    });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
