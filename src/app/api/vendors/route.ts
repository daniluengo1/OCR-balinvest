import { NextRequest, NextResponse } from 'next/server';
import { getBcContext, bcFetchAll, odataUrl } from '@/lib/bcClient';
import { bcRequest } from '@/lib/bcWrite';
import prisma from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const company = url.searchParams.get('company') || undefined;
    const ctx = await getBcContext(company);

    // Obtener información de la empresa (país por defecto)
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

    // Formas de pago disponibles en BC
    let paymentMethods: string[] = ['TRANSF', 'RECIBO', 'PAGARE', 'CONFIRMING', 'TARJETA', 'EFECTIVO'];
    try {
      const pmRes = await bcFetchAll(odataUrl(`${ctx.apiBase}/paymentMethods`, { $select: 'code' }), ctx.token);
      if (pmRes.length) {
        paymentMethods = pmRes.map((p: any) => p.code).filter(Boolean);
      }
    } catch {}

    // Términos de pago disponibles en BC
    let paymentTerms: string[] = ['CONTADO', '30 DIAS', '60 DIAS', '90 DIAS', '30/60 DIAS'];
    try {
      const ptRes = await bcFetchAll(odataUrl(`${ctx.apiBase}/paymentTerms`, { $select: 'code' }), ctx.token);
      if (ptRes.length) {
        paymentTerms = ptRes.map((p: any) => p.code).filter(Boolean);
      }
    } catch {}

    // Grupos contables comunes
    const genBusPostingGroups = ['NAC', 'UE', 'EXTRAC', 'GENERAL'];
    const vatBusPostingGroups = ['NAC', 'UE', 'EXTRAC', 'EXENTO'];
    const vendorPostingGroups = ['NAC', 'EXTR', 'UE', 'PROV'];

    return NextResponse.json({
      companyCountry,
      paymentMethods,
      paymentTerms,
      genBusPostingGroups,
      vatBusPostingGroups,
      vendorPostingGroups,
    });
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
      company,
    } = body;

    if (!name?.trim()) {
      return NextResponse.json({ ok: false, error: 'El nombre o razón social del proveedor es obligatorio.' }, { status: 400 });
    }

    const ctx = await getBcContext(company);

    // 1. Crear el proveedor en Business Central vía API v2.0 estándar
    const payload: any = {
      displayName: name.trim().substring(0, 100),
      ...(address?.trim() ? { addressLine1: address.trim().substring(0, 100) } : {}),
      ...(city?.trim() ? { city: city.trim().substring(0, 30) } : {}),
      ...(country?.trim() ? { country: country.trim().toUpperCase().substring(0, 10) } : {}),
      ...(postalCode?.trim() ? { postalCode: postalCode.trim().substring(0, 20) } : {}),
      ...(phone?.trim() ? { phoneNumber: phone.trim().substring(0, 30) } : {}),
      ...(vat?.trim() ? { taxRegistrationNumber: vat.trim().toUpperCase().substring(0, 20) } : {}),
    };

    const created = await bcRequest('POST', `${ctx.apiBase}/vendors`, ctx.token, payload);
    const vendorNo: string = created.number;
    const vendorId: string = created.id;

    const warnings: string[] = [];

    // 2. Intentar actualizar grupos contables y condiciones de pago vía OData
    const odataUpdates: any = {};
    if (genBusPostingGroup?.trim()) odataUpdates['Gen_Bus_Posting_Group'] = genBusPostingGroup.trim();
    if (vatBusPostingGroup?.trim()) odataUpdates['VAT_Bus_Posting_Group'] = vatBusPostingGroup.trim();
    if (vendorPostingGroup?.trim()) odataUpdates['Vendor_Posting_Group'] = vendorPostingGroup.trim();
    if (paymentMethodCode?.trim()) odataUpdates['Payment_Method_Code'] = paymentMethodCode.trim();
    if (paymentTermsCode?.trim()) odataUpdates['Payment_Terms_Code'] = paymentTermsCode.trim();

    if (Object.keys(odataUpdates).length > 0 && vendorNo) {
      // Intentar en Vendors o VendorCard de OData
      let patched = false;
      const endpoints = [
        `${ctx.odataCompanyBase}/Vendors(No='${encodeURIComponent(vendorNo)}')`,
        `${ctx.odataCompanyBase}/VendorCard(No='${encodeURIComponent(vendorNo)}')`,
        `${ctx.odataCompanyBase}/Vendors('${encodeURIComponent(vendorNo)}')`,
      ];

      for (const ep of endpoints) {
        try {
          await bcRequest('PATCH', ep, ctx.token, odataUpdates);
          patched = true;
          break;
        } catch (e: any) {
          // Continuar al siguiente endpoint
        }
      }

      if (!patched) {
        warnings.push('El proveedor se creó en BC, pero algunos grupos contables requerirán revisión manual en la ficha de BC.');
      }
    }

    // 3. Limpiar caché de proveedores para que la nueva alta se reconozca de inmediato
    try {
      const cacheKey = `cache:ocr:vendors:${ctx.companyName}`;
      await prisma.apiConfig.delete({ where: { key: cacheKey } }).catch(() => {});
    } catch {}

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
      },
      warnings,
      message: `Proveedor ${vendorNo} creado con éxito en Business Central.`,
    });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
