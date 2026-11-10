import { NextRequest, NextResponse } from 'next/server';
import { getBcContext, bcFetchAll, odataUrl } from '@/lib/bcClient';
import { bcRequest } from '@/lib/bcWrite';
import { cached, HOUR } from '@/lib/cache';
import prisma from '@/lib/prisma';
import { getCompanyFiscalSetup } from '@/lib/companySetup';

export const dynamic = 'force-dynamic';

export type DropdownOption = {
  code: string;
  name?: string;
};

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || undefined;
    const refresh = url.searchParams.get('refresh') === 'true';
    const ctx = await getBcContext(company);

    const cacheKey = `ocr:vendor-dropdowns:${ctx.companyName}`;
    if (refresh) {
      try {
        await prisma.apiConfig.delete({ where: { key: cacheKey } }).catch(() => {});
      } catch {}
    }

    const result = await cached(cacheKey, 5 * 60 * 1000, async () => {
      // 1. Obtener información y régimen fiscal de la empresa
      const fiscalSetup = await getCompanyFiscalSetup(ctx);
      const companyCountry = fiscalSetup.country;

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
      for (const ep of ['GenBusinessPostingGroups', 'Gen_Bus_Posting_Groups', 'General_Business_Posting_Groups', 'GenBusinessPostingGroup', 'GeneralBusinessPostingGroups']) {
        try {
          const rows = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
          for (const r of rows) {
            const c = (r.Code || r.code || '').trim().toUpperCase();
            if (c) genBusMap.set(c, r.Description || r.description || c);
          }
          if (genBusMap.size > 0) break;
        } catch {}
      }

      // VAT / IGI Business Posting Groups
      for (const ep of ['VATBusinessPostingGroups', 'VAT_Bus_Posting_Groups', 'VAT_Business_Posting_Groups', 'IGIBusinessPostingGroups', 'TaxBusinessPostingGroups', 'VATBusinessPostingGroup']) {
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
      for (const ep of ['VendorPostingGroups', 'Vendor_Posting_Groups', 'Vendor_Posting_Group', 'VendorPostingGroup']) {
        try {
          const rows = await bcFetchAll(`${ctx.odataCompanyBase}/${ep}`, ctx.token);
          for (const r of rows) {
            const c = (r.Code || r.code || '').trim().toUpperCase();
            if (c) vendorPostMap.set(c, r.Description || r.description || c);
          }
          if (vendorPostMap.size > 0) break;
        } catch {}
      }

      // 5. Extraer valores reales configurados en los proveedores existentes en la empresa en BC
      // Consultamos tanto OData como API v2.0 para garantizar que capturamos los grupos reales de esta empresa
      const inspectVendor = (v: any) => {
        const gen = (v.Gen_Bus_Posting_Group || v.genBusPostingGroup || v.GenBusinessPostingGroup || '').trim().toUpperCase();
        if (gen && !genBusMap.has(gen)) genBusMap.set(gen, gen);

        const vat = (v.VAT_Bus_Posting_Group || v.vatBusPostingGroup || v.VATBusinessPostingGroup || v.Tax_Bus_Posting_Group || '').trim().toUpperCase();
        if (vat && !vatBusMap.has(vat)) vatBusMap.set(vat, vat);

        const vpg = (v.Vendor_Posting_Group || v.vendorPostingGroup || v.VendorPostingGroup || '').trim().toUpperCase();
        if (vpg && !vendorPostMap.has(vpg)) vendorPostMap.set(vpg, vpg);

        const pm = (v.Payment_Method_Code || v.paymentMethodCode || v.PaymentMethodCode || '').trim().toUpperCase();
        if (pm && !pmMap.has(pm)) pmMap.set(pm, pm);

        const pt = (v.Payment_Terms_Code || v.paymentTermsCode || v.PaymentTermsCode || '').trim().toUpperCase();
        if (pt && !ptMap.has(pt)) ptMap.set(pt, pt);
      };

      // 5a. Probar OData Vendors (sin $select rígido para soportar cualquier página OData personalizada)
      for (const ep of ['Vendors', 'VendorList', 'Vendor_List', 'VendorCard', 'Vendor_Card']) {
        try {
          const odataVendors = await bcFetchAll(
            odataUrl(`${ctx.odataCompanyBase}/${ep}`, { $top: '100' }),
            ctx.token
          );
          if (Array.isArray(odataVendors) && odataVendors.length > 0) {
            for (const v of odataVendors) inspectVendor(v);
            break;
          }
        } catch {}
      }

      // 5b. Probar API v2.0 /vendors
      try {
        const apiVendors = await bcFetchAll(
          odataUrl(`${ctx.apiBase}/vendors`, {
            $select: 'paymentMethodId,paymentTermsId',
            $top: '100',
          }),
          ctx.token
        );
        if (Array.isArray(apiVendors)) {
          for (const v of apiVendors) inspectVendor(v);
        }
      } catch {}

      // 6. Valores predeterminados según el país de la empresa SOLO si no devolvió opciones
      if (genBusMap.size === 0) {
        if (fiscalSetup.isAndorra) {
          ['NAC', 'LOCAL', 'AND', 'UE', 'EXTRAC', 'IMPORT'].forEach(d => genBusMap.set(d, d));
        } else {
          ['NAC', 'UE', 'EXTRAC', 'GENERAL', 'EXPORT'].forEach(d => genBusMap.set(d, d));
        }
      }
      if (vatBusMap.size === 0) {
        if (fiscalSetup.isAndorra) {
          ['NAC', 'LOCAL', 'AND', 'IGI', 'UE', 'EXTRAC', 'EXENTO'].forEach(d => vatBusMap.set(d, d));
        } else {
          ['NAC', 'UE', 'EXTRAC', 'EXENTO', 'EXPORT'].forEach(d => vatBusMap.set(d, d));
        }
      }
      if (vendorPostMap.size === 0) {
        if (fiscalSetup.isAndorra) {
          ['ACREEDOR', 'PROV', 'NAC', 'LOCAL', 'EXTR'].forEach(d => vendorPostMap.set(d, d));
        } else {
          ['ACREEDOR', 'NAC', 'UE', 'EXTR', 'PROV'].forEach(d => vendorPostMap.set(d, d));
        }
      }
      if (pmMap.size === 0) {
        ['TRANSF', 'GP BBVA', 'BANCO', 'RECIBO', 'PAGARE', 'CONFIRMING', 'TARJETA', 'EFECTIVO'].forEach(d => pmMap.set(d, d));
      }
      if (ptMap.size === 0) {
        ['CONTADO', '15', '15D', '30 DIAS', '30D', '60 DIAS', '60D', 'CON'].forEach(d => ptMap.set(d, d));
      }

      return {
        companyCountry,
        isAndorra: fiscalSetup.isAndorra,
        taxLabel: fiscalSetup.taxLabel,
        idLabel: fiscalSetup.idLabel,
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

    // 2. Crear el proveedor en Business Central
    // PRIORIDAD 1: Creación directa por OData (Table 23 / Page 26 Vendor Card / Page 27 Vendor List)
    // Esto es fundamental porque OData acepta 'Vendor_Posting_Group' (ej. ACREEDOR) directamente en la inserción,
    // evitando que Business Central ejecute plantillas v2.0 que intenten asignar grupos inexistentes como 'NAC'.
    let created: any = null;
    let vendorNo = '';
    let vendorId = '';
    let lastError = '';

    const odataEndpoints = [
      `${ctx.odataCompanyBase}/Vendors`,
      `${ctx.odataCompanyBase}/VendorCard`,
      `${ctx.odataCompanyBase}/Vendor_Card`,
    ];

    // Intento OData A: Completo con todos los datos, relaciones de pago, país y grupos contables
    const odataPayloadA: any = {
      Name: name.trim().substring(0, 100),
      ...(address?.trim() ? { Address: address.trim().substring(0, 100) } : {}),
      ...(city?.trim() ? { City: city.trim().substring(0, 30) } : {}),
      ...(postalCode?.trim() ? { Post_Code: postalCode.trim().substring(0, 20) } : {}),
      ...(phone?.trim() ? { Phone_No: phone.trim().substring(0, 30) } : {}),
      ...(vat?.trim() ? { VAT_Registration_No: vat.trim().toUpperCase().substring(0, 20) } : {}),
      ...(validCountry ? { Country_Region_Code: validCountry } : {}),
      ...(genBusPostingGroup?.trim() ? { Gen_Bus_Posting_Group: genBusPostingGroup.trim() } : {}),
      ...(vatBusPostingGroup?.trim() ? { VAT_Bus_Posting_Group: vatBusPostingGroup.trim() } : {}),
      ...(vendorPostingGroup?.trim() ? { Vendor_Posting_Group: vendorPostingGroup.trim() } : {}),
      ...(paymentMethodCode?.trim() ? { Payment_Method_Code: paymentMethodCode.trim() } : {}),
      ...(paymentTermsCode?.trim() ? { Payment_Terms_Code: paymentTermsCode.trim() } : {}),
    };

    for (const ep of odataEndpoints) {
      try {
        created = await bcRequest('POST', ep, ctx.token, odataPayloadA);
        const no = created?.No || created?.no || created?.Number || created?.number;
        if (no) {
          vendorNo = String(no);
          vendorId = created?.SystemId || created?.Id || created?.id || '';
          break;
        }
      } catch (err: any) {
        lastError = err.message;
        console.warn(`Aviso: fallo en POST OData A (${ep}):`, err.message);
      }
    }

    // Intento OData B: Si falló por campos opcionales (ej. Country_Region_Code o Payment_Method_Code), enviar solo datos básicos y grupos contables
    if (!vendorNo) {
      const odataPayloadB: any = {
        Name: name.trim().substring(0, 100),
        ...(address?.trim() ? { Address: address.trim().substring(0, 100) } : {}),
        ...(city?.trim() ? { City: city.trim().substring(0, 30) } : {}),
        ...(postalCode?.trim() ? { Post_Code: postalCode.trim().substring(0, 20) } : {}),
        ...(vat?.trim() ? { VAT_Registration_No: vat.trim().toUpperCase().substring(0, 20) } : {}),
        ...(genBusPostingGroup?.trim() ? { Gen_Bus_Posting_Group: genBusPostingGroup.trim() } : {}),
        ...(vatBusPostingGroup?.trim() ? { VAT_Bus_Posting_Group: vatBusPostingGroup.trim() } : {}),
        ...(vendorPostingGroup?.trim() ? { Vendor_Posting_Group: vendorPostingGroup.trim() } : {}),
      };

      for (const ep of odataEndpoints) {
        try {
          created = await bcRequest('POST', ep, ctx.token, odataPayloadB);
          const no = created?.No || created?.no || created?.Number || created?.number;
          if (no) {
            vendorNo = String(no);
            vendorId = created?.SystemId || created?.Id || created?.id || '';
            break;
          }
        } catch (err: any) {
          lastError = err.message;
          console.warn(`Aviso: fallo en POST OData B (${ep}):`, err.message);
        }
      }
    }

    // Intento OData C: Mínimo con Nombre y Grupo Registro Proveedor
    if (!vendorNo && vendorPostingGroup?.trim()) {
      const odataPayloadC: any = {
        Name: name.trim().substring(0, 100),
        Vendor_Posting_Group: vendorPostingGroup.trim(),
      };

      for (const ep of odataEndpoints) {
        try {
          created = await bcRequest('POST', ep, ctx.token, odataPayloadC);
          const no = created?.No || created?.no || created?.Number || created?.number;
          if (no) {
            vendorNo = String(no);
            vendorId = created?.SystemId || created?.Id || created?.id || '';
            break;
          }
        } catch (err: any) {
          lastError = err.message;
          console.warn(`Aviso: fallo en POST OData C (${ep}):`, err.message);
        }
      }
    }

    // PRIORIDAD 2: Si los endpoints OData no estuvieran disponibles, intentar API v2.0
    if (!vendorNo) {
      const basePayload: any = {
        displayName: name.trim().substring(0, 100),
        ...(address?.trim() ? { addressLine1: address.trim().substring(0, 100) } : {}),
        ...(city?.trim() ? { city: city.trim().substring(0, 30) } : {}),
        ...(postalCode?.trim() ? { postalCode: postalCode.trim().substring(0, 20) } : {}),
        ...(phone?.trim() ? { phoneNumber: phone.trim().substring(0, 30) } : {}),
      };

      try {
        const payloadV2A = {
          ...basePayload,
          ...(validCountry ? { country: validCountry } : {}),
          ...(vat?.trim() ? { taxRegistrationNumber: vat.trim().toUpperCase().substring(0, 20) } : {}),
          ...(paymentMethodId ? { paymentMethodId } : {}),
          ...(paymentTermsId ? { paymentTermsId } : {}),
        };
        created = await bcRequest('POST', `${ctx.apiBase}/vendors`, ctx.token, payloadV2A);
        vendorNo = created?.number || '';
        vendorId = created?.id || '';
      } catch (eV2A: any) {
        lastError = eV2A.message;
        console.warn('Aviso: Fallo en API v2.0 A:', eV2A.message);

        try {
          const payloadV2B = {
            ...basePayload,
            ...(vat?.trim() ? { taxRegistrationNumber: vat.trim().toUpperCase().substring(0, 20) } : {}),
          };
          created = await bcRequest('POST', `${ctx.apiBase}/vendors`, ctx.token, payloadV2B);
          vendorNo = created?.number || '';
          vendorId = created?.id || '';
        } catch (eV2B: any) {
          lastError = eV2B.message;
          console.warn('Aviso: Fallo en API v2.0 B:', eV2B.message);

          try {
            const payloadV2C = { displayName: basePayload.displayName };
            created = await bcRequest('POST', `${ctx.apiBase}/vendors`, ctx.token, payloadV2C);
            vendorNo = created?.number || '';
            vendorId = created?.id || '';
          } catch (eV2C: any) {
            lastError = eV2C.message;
            console.warn('Aviso: Fallo en API v2.0 C:', eV2C.message);
          }
        }
      }
    }

    if (!vendorNo) {
      let friendlyError = lastError;
      if (lastError.includes('Grupo registro proveedor') && lastError.includes('NAC')) {
        friendlyError = `Error en plantilla interna de Business Central (${ctx.companyName}): La plantilla de proveedores en Business Central tiene guardado "NAC", pero en esta empresa solo existe "${vendorPostingGroup || 'ACREEDOR'}". Solución rápida en BC: busca "Plantillas de proveedor" (o "API Setup") y cambia "NAC" por "${vendorPostingGroup || 'ACREEDOR'}", o en "Grupos registro proveedor" da de alta el código "NAC".`;
      }

      return NextResponse.json({
        ok: false,
        error: `No se pudo crear el proveedor en ${ctx.companyName}: ${friendlyError}`,
      }, { status: 400 });
    }

    // Si tenemos vendorNo pero no vendorId (porque se creó vía OData), buscar el vendorId en la API v2.0 para operaciones de banco/adjuntos
    if (!vendorId && vendorNo) {
      try {
        const vList = await bcFetchAll(
          odataUrl(`${ctx.apiBase}/vendors`, { $filter: `number eq '${encodeURIComponent(vendorNo)}'`, $select: 'id,number' }),
          ctx.token
        );
        if (vList[0]?.id) {
          vendorId = vList[0].id;
        }
      } catch {}
    }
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
        `${ctx.odataCompanyBase}/VendorBankAccount`,
        `${ctx.odataCompanyBase}/Vendor_Bank_Account_Card`,
        `${ctx.odataCompanyBase}/Vendor_Bank_Accounts`,
        `${ctx.odataCompanyBase}/Vendor_Bank_Account`,
        `${ctx.odataCompanyBase}/vendorBankAccounts`,
        `${ctx.odataCompanyBase}/Ficha_banco_proveedor`,
        `${ctx.odataCompanyBase}/Bancos_proveedor`,
        `${ctx.odataCompanyBase}/Cuentas_bancarias_proveedor`,
      ];

      const bankPayloadVariants = [
        { Vendor_No: vendorNo, Code: '01', IBAN: cleanIban },
        { Vendor_No: vendorNo, Code: '01', Name: name.trim().substring(0, 50), IBAN: cleanIban },
        { Vendor_No: vendorNo, Code: '01', Bank_Account_No: cleanIban, IBAN: cleanIban },
      ];

      for (const ep of bankEndpoints) {
        for (const bp of bankPayloadVariants) {
          try {
            await bcRequest('POST', ep, ctx.token, bp);
            bankCreated = true;
            break;
          } catch (e: any) {}
        }
        if (bankCreated) break;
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

    // 5. Limpiar caché de proveedores y listas de opciones para que la nueva alta se reconozca de inmediato
    try {
      await Promise.all([
        prisma.apiConfig.delete({ where: { key: `cache:ocr:vendors:${ctx.companyName}` } }).catch(() => {}),
        prisma.apiConfig.delete({ where: { key: `cache:ocr:vendor-dropdowns:${ctx.companyName}` } }).catch(() => {}),
      ]);
    } catch {}

    const successMessage = bankCreated
      ? `Proveedor ${vendorNo} creado con éxito en ${ctx.companyName} con cuenta bancaria preferida '01' (IBAN: ${cleanIban}).`
      : `Proveedor ${vendorNo} creado con éxito en ${ctx.companyName}.`;

    return NextResponse.json({
      ok: true,
      vendor: {
        number: vendorNo,
        name: created?.Name || created?.displayName || name.trim(),
        vat: created?.VAT_Registration_No || created?.taxRegistrationNumber || vat?.trim() || '',
        currency: created?.Currency_Code || created?.currencyCode || 'EUR',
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
