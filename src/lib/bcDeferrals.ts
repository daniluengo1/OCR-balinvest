import { BcContext, bcFetchAll, odataUrl } from './bcClient';
import { bcRequest } from './bcWrite';
import { cached, HOUR } from './cache';

export type BcDeferralTemplate = {
  code: string;
  description: string;
  deferralAccount?: string;
  calcMethod?: string;
  noOfPeriods?: number;
  source?: 'bc' | 'history' | 'gl';
};

export type BcDeferralsResponse = {
  templates: BcDeferralTemplate[];
  company: string;
  source: 'odata' | 'fallback' | 'none';
  canWritePurchaseDeferral: boolean;
  canWriteSalesDeferral: boolean;
  publishedTemplateService?: string;
  publishedPurchaseLineService?: string;
  publishedSalesLineService?: string;
};

type DiscoveredTemplateService = {
  entitySet: string;
  codeField: string;
  descField?: string;
  accountField?: string;
  methodField?: string;
  periodsField?: string;
};

type DiscoveredLineService = {
  entitySet: string;
  deferralField: string;
  keyProps: string[];
  docTypeField?: string;
  docNoField?: string;
  lineNoField?: string;
  idField?: string;
};

type DeferralDiscovery = {
  templateServices: DiscoveredTemplateService[];
  purchaseLineServices: DiscoveredLineService[];
  salesLineServices: DiscoveredLineService[];
  allServiceNames: string[];
};

const q = (s: string) => s.replace(/'/g, "''");

/**
 * Lista rápida de todos los servicios ODataV4 publicados en el entorno de BC
 * usando el documento de servicio JSON (respuesta muy ligera, ~10KB).
 */
async function listPublishedODataServices(ctx: BcContext): Promise<string[]> {
  for (const url of [`${ctx.root}/ODataV4`, `${ctx.odataCompanyBase}`]) {
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json' },
        signal: controller.signal,
        cache: 'no-store',
      });
      clearTimeout(tid);
      if (!res.ok) continue;
      const json: any = await res.json();
      if (Array.isArray(json?.value)) {
        const names = json.value
          .map((item: any) => String(item?.name || item?.url || '').trim())
          .filter(Boolean);
        if (names.length > 0) return Array.from(new Set(names));
      }
    } catch {
      // probar siguiente URL
    }
  }
  return [];
}

/**
 * Descubre los servicios ODataV4 publicados en BC que exponen:
 *  1) Plantillas de fraccionamiento (Página 1701 / Tabla 1700 Deferral Template)
 *  2) Líneas de factura/abono de compra con Deferral_Code (Página 55 / 51)
 *  3) Líneas de factura/abono de venta con Deferral_Code (Página 47 / 43)
 */
async function discoverDeferralMetadataRaw(ctx: BcContext): Promise<DeferralDiscovery> {
  const templateServices: DiscoveredTemplateService[] = [];
  const purchaseLineServices: DiscoveredLineService[] = [];
  const salesLineServices: DiscoveredLineService[] = [];

  // 1. Escaneo ultra-rápido por documento de servicio JSON (/ODataV4)
  const allServiceNames = await listPublishedODataServices(ctx);
  const seenTemplates = new Set<string>();
  const seenPurch = new Set<string>();
  const seenSales = new Set<string>();

  for (const name of allServiceNames) {
    const lower = name.toLowerCase();
    if (/deferral.*template|plantilla.*fraccion|cod.*fraccion|fraccionamiento|periodif|deferraltemplate/i.test(lower)) {
      if (!/line|linea|línea|schedule|programac|hist[oó]ric/i.test(lower) && !seenTemplates.has(lower)) {
        seenTemplates.add(lower);
        templateServices.push({ entitySet: name, codeField: 'Deferral_Code' });
      }
    }
    if (!/hist[oó]rico|posted|registrad|ledger|movs_|g_l|account|item|journal|diario|schedule|programaci/i.test(lower)) {
      if (/purchase_?invoice_?lines|purch_?inv.*subform|purch_?invoice_?subform|factura_compra.*purchlines|purchase_invoicepurchlines|lineas_factura_compra|l[ií]neas_factura_compra/i.test(lower) && !seenPurch.has(lower)) {
        seenPurch.add(lower);
        purchaseLineServices.push({
          entitySet: name,
          deferralField: 'Deferral_Code',
          keyProps: ['Document_Type', 'Document_No', 'Line_No'],
          docTypeField: 'Document_Type',
          docNoField: 'Document_No',
          lineNoField: 'Line_No',
        });
      }
      if (/sales_?invoice_?lines|sales_?inv.*subform|sales_?invoice_?subform|factura_venta.*saleslines|sales_invoicesaleslines|lineas_factura_venta|l[ií]neas_factura_venta/i.test(lower) && !seenSales.has(lower)) {
        seenSales.add(lower);
        salesLineServices.push({
          entitySet: name,
          deferralField: 'Deferral_Code',
          keyProps: ['Document_Type', 'Document_No', 'Line_No'],
          docTypeField: 'Document_Type',
          docNoField: 'Document_No',
          lineNoField: 'Line_No',
        });
      }
    }
  }

  // 2. Si faltan servicios por descubrir, inspeccionar $metadata XML (acepta nombres arbitrarios elegidos por el admin)
  if (templateServices.length === 0 || purchaseLineServices.length === 0 || salesLineServices.length === 0) {
    let xml = '';
    for (const metaUrl of [`${ctx.root}/ODataV4/$metadata`, `${ctx.odataCompanyBase}/$metadata`]) {
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 30000);
        const res = await fetch(metaUrl, {
          headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/xml' },
          signal: controller.signal,
          cache: 'no-store',
        });
        clearTimeout(tid);
        if (res.ok) {
          xml = await res.text();
          if (xml.includes('EntityType')) break;
        }
      } catch {
        // probar siguiente URL
      }
    }

    if (xml) {
      const entityTypes = new Map<string, { keyProps: string[]; props: string[] }>();
      const etRe = /<EntityType\s+Name="([^"]+)"[^>]*>([\s\S]*?)<\/EntityType>/g;
      let m: RegExpExecArray | null;
      while ((m = etRe.exec(xml)) !== null) {
        const typeName = m[1];
        const body = m[2];
        const keyProps: string[] = [];
        const keyBlock = body.match(/<Key>([\s\S]*?)<\/Key>/);
        if (keyBlock) {
          const kpRe = /<PropertyRef\s+Name="([^"]+)"/g;
          let km: RegExpExecArray | null;
          while ((km = kpRe.exec(keyBlock[1])) !== null) keyProps.push(km[1]);
        }
        const props: string[] = [];
        const pRe = /<Property\s+Name="([^"]+)"/g;
        let pm: RegExpExecArray | null;
        while ((pm = pRe.exec(body)) !== null) props.push(pm[1]);
        entityTypes.set(typeName, { keyProps, props });
      }

      const esTagRe = /<EntitySet\b[^>]*>/g;
      const entitySets: Array<{ name: string; typeName: string }> = [];
      while ((m = esTagRe.exec(xml)) !== null) {
        const tag = m[0];
        const nameMatch = tag.match(/\bName="([^"]+)"/);
        const typeMatch = tag.match(/\bEntityType="([^"]+)"/);
        if (!nameMatch || !typeMatch) continue;
        const rawType = typeMatch[1];
        const typeName = rawType.includes('.') ? rawType.split('.').pop()! : rawType;
        entitySets.push({ name: nameMatch[1], typeName });
      }

      const findProp = (props: string[], re: RegExp) => props.find(p => re.test(p));

      for (const es of entitySets) {
        const et = entityTypes.get(es.typeName);
        if (!et) continue;
        const { props, keyProps } = et;
        const lower = es.name.toLowerCase();

        // A) Plantillas de fraccionamiento (Tabla 1700 Deferral Template)
        const deferralAccountProp = findProp(props, /^Deferral_?Account$|^deferralAccount$/i);
        const periodsProp = findProp(props, /^No_?of_?Periods$|^noOfPeriods$|^Number_?of_?Periods$/i);
        const methodProp = findProp(props, /^Calc_?Method$|^Calculation_?Method$|^calcMethod$|^calculationMethod$/i);
        const codeProp = findProp(props, /^Deferral_?Code$|^deferralCode$|^Code$|^code$/i);
        const descProp = findProp(props, /^Description$|^description$|^Name$|^name$/i);
        const isTemplateByName = /deferral.*template|plantilla.*fraccion|cod.*fraccion|fraccionamiento|periodif/i.test(lower);
        const isTemplateBySchema = Boolean(deferralAccountProp && (periodsProp || methodProp) && codeProp);

        if ((isTemplateBySchema || (isTemplateByName && codeProp && !findProp(props, /^Document_?No$|^documentNumber$/i))) && !seenTemplates.has(lower)) {
          seenTemplates.add(lower);
          templateServices.push({
            entitySet: es.name,
            codeField: codeProp!,
            descField: descProp,
            accountField: deferralAccountProp,
            methodField: methodProp,
            periodsField: periodsProp,
          });
          continue;
        }

        // B) Líneas de documento (Compra / Venta) no registradas con Deferral_Code
        const deferralField = findProp(props, /^Deferral_?Code$|^deferralCode$/i);
        if (!deferralField) continue;

        const docTypeField = findProp(props, /^Document_?Type$|^documentType$/i);
        const docNoField = findProp(props, /^Document_?No$|^documentNumber$|^documentNo$/i);
        const lineNoField = findProp(props, /^Line_?No$|^lineNumber$|^lineNo$|^sequence$/i);
        const idField = findProp(props, /^SystemId$|^id$/i);

        if (/hist[oó]rico|posted|registrad|ledger|movs_|g_l|account|item|journal|diario|schedule|programaci/i.test(lower)) {
          continue;
        }
        const hasDocKeys = Boolean((docNoField && lineNoField) || idField);
        if (!hasDocKeys) continue;

        const entry: DiscoveredLineService = {
          entitySet: es.name,
          deferralField,
          keyProps,
          docTypeField,
          docNoField,
          lineNoField,
          idField,
        };

        if (/purch|compra|abono_compra|factura_compra/i.test(lower) && !seenPurch.has(lower)) {
          seenPurch.add(lower);
          purchaseLineServices.push(entry);
        } else if (/sale|venta|abono_venta|factura_venta/i.test(lower) && !seenSales.has(lower)) {
          seenSales.add(lower);
          salesLineServices.push(entry);
        }
      }
    }
  }

  const rankLine = (s: DiscoveredLineService) => {
    const n = s.entitySet.toLowerCase();
    if (/purch.*inv.*line|factura_compra.*line|purchlines|sales.*inv.*line|factura_venta.*line|saleslines/i.test(n)) return 0;
    if (/documentlines/i.test(n)) return 1;
    if (/subform|line/i.test(n)) return 2;
    return 3;
  };
  purchaseLineServices.sort((a, b) => rankLine(a) - rankLine(b));
  salesLineServices.sort((a, b) => rankLine(a) - rankLine(b));

  return { templateServices, purchaseLineServices, salesLineServices, allServiceNames };
}

async function discoverDeferralMetadata(ctx: BcContext, refresh = false): Promise<DeferralDiscovery> {
  const cacheKey = `deferrals:meta:v2:${ctx.tenantId}:${ctx.environment}`;
  if (refresh) {
    const fresh = await discoverDeferralMetadataRaw(ctx);
    if (fresh.templateServices.length > 0 || fresh.purchaseLineServices.length > 0 || fresh.salesLineServices.length > 0) {
      await cached(cacheKey, 6 * HOUR, async () => fresh, true);
    }
    return fresh;
  }
  const hit = await cached(cacheKey, 6 * HOUR, () => discoverDeferralMetadataRaw(ctx), false);
  // No quedar atrapado con caché vacía si el usuario acaba de publicar el servicio web en BC
  if (!hit.templateServices.length && !hit.purchaseLineServices.length && !hit.salesLineServices.length) {
    const fresh = await discoverDeferralMetadataRaw(ctx);
    if (fresh.templateServices.length > 0 || fresh.purchaseLineServices.length > 0 || fresh.salesLineServices.length > 0) {
      await cached(cacheKey, 6 * HOUR, async () => fresh, true);
    }
    return fresh;
  }
  return hit;
}

async function fetchBcDeferralTemplatesFresh(ctx: BcContext, refresh = false): Promise<BcDeferralsResponse> {
  const discovery = await discoverDeferralMetadata(ctx, refresh).catch(() => ({
    templateServices: [],
    purchaseLineServices: [],
    salesLineServices: [],
    allServiceNames: [],
  }));

  const byCode = new Map<string, BcDeferralTemplate>();
  let publishedTemplateService: string | undefined;
  let source: 'odata' | 'fallback' | 'none' = 'none';

  const addTemplate = (t: BcDeferralTemplate) => {
    const code = String(t.code || '').trim();
    if (!code) return;
    const upper = code.toUpperCase();
    const prev = byCode.get(upper);
    if (!prev || (!prev.description && t.description) || (prev.source !== 'bc' && t.source === 'bc')) {
      byCode.set(upper, {
        code,
        description: String(t.description || prev?.description || '').trim(),
        deferralAccount: t.deferralAccount || prev?.deferralAccount,
        calcMethod: t.calcMethod || prev?.calcMethod,
        noOfPeriods: t.noOfPeriods ?? prev?.noOfPeriods,
        source: t.source || prev?.source || 'bc',
      });
    }
  };

  const fallbackTemplateNames = [
    'Deferral_Templates',
    'DeferralTemplates',
    'DeferralTemplateList',
    'Deferral_Template_List',
    'Deferral_Template',
    'DeferralTemplate',
    'Plantillas_fraccionamiento_Excel',
    'Plantillas_de_fraccionamiento_Excel',
    'Plantillas_fraccionamiento',
    'Plantillas_de_fraccionamiento',
    'Plantilla_fraccionamiento',
    'PlantillasFraccionamiento',
    'Codigos_fraccionamiento',
    'Fraccionamientos',
    'Fraccionamiento',
  ];

  const tried = new Set<string>();
  const candidates: Array<{ entitySet: string; meta?: DiscoveredTemplateService }> = [
    ...discovery.templateServices.map(s => ({ entitySet: s.entitySet, meta: s })),
    ...fallbackTemplateNames.map(entitySet => ({ entitySet })),
  ];

  for (const c of candidates) {
    if (tried.has(c.entitySet.toLowerCase())) continue;
    tried.add(c.entitySet.toLowerCase());
    try {
      const rows = await bcFetchAll(`${ctx.odataCompanyBase}/${encodeURIComponent(c.entitySet)}`, ctx.token, 12000);
      if (Array.isArray(rows)) {
        publishedTemplateService = c.entitySet;
        source = 'odata';
        for (const r of rows) {
          const code = String(
            (c.meta?.codeField ? r[c.meta.codeField] : undefined) ??
            r.Deferral_Code ??
            r.Code ??
            r.deferralCode ??
            r.code ??
            ''
          ).trim();
          if (!code) continue;
          const description = String(
            (c.meta?.descField ? r[c.meta.descField] : undefined) ??
            r.Description ??
            r.description ??
            r.Name ??
            r.name ??
            ''
          ).trim();
          const deferralAccount = String(
            (c.meta?.accountField ? r[c.meta.accountField] : undefined) ??
            r.Deferral_Account ??
            r.deferralAccount ??
            ''
          ).trim() || undefined;
          const calcMethod = String(
            (c.meta?.methodField ? r[c.meta.methodField] : undefined) ??
            r.Calc_Method ??
            r.Calculation_Method ??
            r.calcMethod ??
            ''
          ).trim() || undefined;
          const rawPeriods =
            (c.meta?.periodsField ? r[c.meta.periodsField] : undefined) ??
            r.No_of_Periods ??
            r.noOfPeriods;
          const noOfPeriods = rawPeriods != null && !isNaN(Number(rawPeriods)) && Number(rawPeriods) > 0 ? Number(rawPeriods) : undefined;
          addTemplate({ code, description, deferralAccount, calcMethod, noOfPeriods, source: 'bc' });
        }
        break;
      }
    } catch {
      // servicio no publicado en este entorno
    }
  }

  // Fallback si no hay página 1701 publicada: buscar códigos ya usados en cuentas contables o histórico de facturas
  if (byCode.size === 0) {
    const glServices = ['Plan_de_cuentas_Excel', 'Plan_cuentas_Excel', 'Chart_of_Accounts', 'G_L_Accounts'];
    for (const s of glServices) {
      try {
        const rows = await bcFetchAll(
          odataUrl(`${ctx.odataCompanyBase}/${s}`, {
            $filter: `Default_Deferral_Template_Code ne ''`,
            $select: 'Default_Deferral_Template_Code',
            $top: '200',
          }),
          ctx.token,
          8000
        );
        for (const r of rows || []) {
          const code = String(r.Default_Deferral_Template_Code || '').trim();
          if (code) {
            addTemplate({ code, description: 'Desde cuentas contables BC', source: 'gl' });
            source = 'fallback';
          }
        }
        if (byCode.size > 0) break;
      } catch {}
    }

    const histLineServices = [
      'Hist%C3%B3rico_facturas_compra_ExcelPurchInvLines',
      'Hist%C3%B3rico_facturas_compra_l%C3%ADneas_Excel',
      'L%C3%ADneas_factura_compra_reg_Excel',
    ];
    for (const s of histLineServices) {
      try {
        const rows = await bcFetchAll(
          odataUrl(`${ctx.odataCompanyBase}/${s}`, {
            $filter: `Deferral_Code ne ''`,
            $select: 'Deferral_Code',
            $top: '200',
          }),
          ctx.token,
          8000
        );
        for (const r of rows || []) {
          const code = String(r.Deferral_Code || '').trim();
          if (code) {
            addTemplate({ code, description: 'Usado en histórico BC', source: 'history' });
            if (source === 'none') source = 'fallback';
          }
        }
        if (byCode.size > 0) break;
      } catch {}
    }
  }

  const templates = Array.from(byCode.values()).sort((a, b) =>
    a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' })
  );

  return {
    templates,
    company: ctx.companyName,
    source,
    canWritePurchaseDeferral: discovery.purchaseLineServices.length > 0,
    canWriteSalesDeferral: discovery.salesLineServices.length > 0,
    publishedTemplateService,
    publishedPurchaseLineService: discovery.purchaseLineServices[0]?.entitySet,
    publishedSalesLineService: discovery.salesLineServices[0]?.entitySet,
  };
}

/**
 * Obtiene los códigos de fraccionamiento (Deferral Templates) de la empresa activa en Business Central.
 * Solo cachea cuando BC devuelve resultados (nunca deja cacheada una lista vacía).
 */
export async function getBcDeferralTemplates(ctx: BcContext, refresh = false): Promise<BcDeferralsResponse> {
  const cacheKey = `deferrals:list:v2:${ctx.tenantId}:${ctx.environment}:${ctx.companyId || ctx.companyName}`;

  if (!refresh) {
    const hit = await cached(cacheKey, 2 * HOUR, () => fetchBcDeferralTemplatesFresh(ctx, false), false);
    if (hit.templates.length > 0) return hit;
  }

  const fresh = await fetchBcDeferralTemplatesFresh(ctx, refresh);
  if (fresh.templates.length > 0) {
    await cached(cacheKey, 2 * HOUR, async () => fresh, true);
  }
  return fresh;
}

/**
 * Aplica el «Código de fraccionamiento» (Deferral Code) a una línea de factura/abono
 * recién creada en BC mediante el servicio web ODataV4 que exponga dicho campo.
 * En BC, modificar Deferral_Code dispara OnValidate y genera automáticamente la programación de fraccionamiento.
 */
export async function applyLineDeferralCode(
  ctx: BcContext,
  opts: {
    kind: 'purchase' | 'sales';
    docType: 'Invoice' | 'Credit Memo';
    docNo: string;
    lineId?: string;
    lineNo?: number;
    deferralCode: string;
  }
): Promise<{ ok: boolean; warning?: string }> {
  const code = String(opts.deferralCode || '').trim();
  if (!code) return { ok: true };

  const discovery = await discoverDeferralMetadata(ctx).catch(() => ({
    templateServices: [],
    purchaseLineServices: [],
    salesLineServices: [],
    allServiceNames: [],
  }));

  const discovered = opts.kind === 'purchase' ? discovery.purchaseLineServices : discovery.salesLineServices;
  const fallbackCandidates: DiscoveredLineService[] =
    opts.kind === 'purchase'
      ? [
          {
            entitySet: 'Purchase_Invoice_Lines',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'Purch_Invoice_Subform',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'Factura_compra_ExcelPurchLines',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'Purchase_InvoicePurchLines',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'purchaseDocumentLines',
            deferralField: 'deferralCode',
            keyProps: ['id'],
            idField: 'id',
            docTypeField: 'documentType',
            docNoField: 'documentNumber',
            lineNoField: 'sequence',
          },
        ]
      : [
          {
            entitySet: 'Sales_Invoice_Lines',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'Sales_Invoice_Subform',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'Factura_venta_ExcelSalesLines',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'Sales_InvoiceSalesLines',
            deferralField: 'Deferral_Code',
            keyProps: ['Document_Type', 'Document_No', 'Line_No'],
            docTypeField: 'Document_Type',
            docNoField: 'Document_No',
            lineNoField: 'Line_No',
          },
          {
            entitySet: 'salesDocumentLines',
            deferralField: 'deferralCode',
            keyProps: ['id'],
            idField: 'id',
            docTypeField: 'documentType',
            docNoField: 'documentNumber',
            lineNoField: 'sequence',
          },
        ];

  const tried = new Set<string>();
  const services: DiscoveredLineService[] = [];
  for (const s of [...discovered, ...fallbackCandidates]) {
    if (tried.has(s.entitySet.toLowerCase())) continue;
    tried.add(s.entitySet.toLowerCase());
    services.push(s);
  }

  for (const svc of services) {
    const base = `${ctx.odataCompanyBase}/${encodeURIComponent(svc.entitySet)}`;
    const urls: string[] = [];

    const hasIdKey = svc.keyProps.length === 1 && /^(id|SystemId)$/i.test(svc.keyProps[0]);
    if (hasIdKey && opts.lineId) {
      urls.push(`${base}(${opts.lineId})`);
    } else if (svc.docTypeField && svc.docNoField && svc.lineNoField && opts.lineNo != null) {
      urls.push(
        `${base}(${svc.docTypeField}='${encodeURIComponent(q(opts.docType))}',${svc.docNoField}='${encodeURIComponent(q(opts.docNo))}',${svc.lineNoField}=${opts.lineNo})`
      );
    } else if (opts.lineId) {
      urls.push(`${base}(${opts.lineId})`);
    }

    if (!urls.length && svc.docNoField) {
      try {
        const filter = svc.lineNoField && opts.lineNo != null
          ? `${svc.docNoField} eq '${q(opts.docNo)}' and ${svc.lineNoField} eq ${opts.lineNo}`
          : `${svc.docNoField} eq '${q(opts.docNo)}'`;
        const rows = await bcFetchAll(odataUrl(base, { $filter: filter, $top: '1' }), ctx.token, 8000);
        const row = rows?.[0];
        if (row) {
          const idVal = row.id || row.SystemId;
          if (idVal) urls.push(`${base}(${idVal})`);
          else if (svc.docTypeField && svc.lineNoField && row[svc.lineNoField] != null) {
            urls.push(
              `${base}(${svc.docTypeField}='${encodeURIComponent(q(row[svc.docTypeField] || opts.docType))}',${svc.docNoField}='${encodeURIComponent(q(opts.docNo))}',${svc.lineNoField}=${row[svc.lineNoField]})`
            );
          }
        }
      } catch {
        // continuar con siguiente servicio
      }
    }

    for (const url of urls) {
      try {
        const patched = await bcRequest('PATCH', url, ctx.token, { [svc.deferralField]: code });
        const saved = patched ? String(patched[svc.deferralField] ?? '').trim() : code;
        if (!patched || saved.toUpperCase() === code.toUpperCase()) {
          return { ok: true };
        }
      } catch (e: any) {
        const msg = String(e?.message || e);
        if (/period|per[ií]odo|accounting|contable|does not exist|no existe|deferral|fraccionamiento/i.test(msg) && !/property|entity|404|not found/i.test(msg)) {
          return {
            ok: false,
            warning: `No se pudo aplicar el código de fraccionamiento «${code}»: ${msg}`,
          };
        }
      }
    }
  }

  const pageHint = opts.kind === 'purchase'
    ? 'página 55 («Subform. factura compra», ej. Purchase_Invoice_Lines)'
    : 'página 47 («Subform. factura venta», ej. Sales_Invoice_Lines)';

  return {
    ok: false,
    warning: `Documento creado en BC, pero no se pudo asignar el código de fraccionamiento «${code}» porque BC no tiene publicada la ${pageHint} en «Servicios web».`,
  };
}
