import { BcContext, bcFetchAll, odataUrl } from './bcClient';
import { cached, HOUR } from './cache';

export type BcDimensionValue = {
  code: string;
  name: string;
  dimensionCode: string;
  blocked?: boolean;
};

export type BcDimension = {
  code: string;
  name: string;
  isGlobal1?: boolean;
  isGlobal2?: boolean;
  shortcutNumber?: number;
  values: BcDimensionValue[];
};

export type BcDimensionsResponse = {
  dimensions: BcDimension[];
  globalDimension1Code?: string;
  globalDimension2Code?: string;
  globalDimension1Name?: string;
  globalDimension2Name?: string;
};

/**
 * Obtiene las dimensiones y sus valores configurados en Business Central para la empresa activa.
 * Consulta primero la configuración de contabilidad (General Ledger Setup) para identificar
 * qué dimensiones corresponden a Dimensión Global 1 y Dimensión Global 2 (habitualmente Proyecto y Departamento).
 */
export async function getBcDimensions(ctx: BcContext, refresh = false): Promise<BcDimensionsResponse> {
  const cacheKey = `dimensions:v2:${ctx.tenantId}:${ctx.environment}:${ctx.companyId || ctx.companyName}`;

  return cached(cacheKey, 6 * HOUR, async () => {
    let global1Code = '';
    let global2Code = '';
    let glSetupFound = false;
    let shortcutCodes: string[] = [];

    // 1. Obtener General Ledger Setup para conocer las dimensiones globales de esta empresa
    for (const glEndpoint of ['General_Ledger_Setup', 'GeneralLedgerSetup']) {
      try {
        const glData = await bcFetchAll(`${ctx.odataCompanyBase}/${glEndpoint}`, ctx.token);
        if (glData && glData.length > 0) {
          const gl = glData[0];
          glSetupFound = true;
          global1Code = String(gl.Global_Dimension_1_Code || gl.Shortcut_Dimension_1_Code || '').trim();
          global2Code = String(gl.Global_Dimension_2_Code || gl.Shortcut_Dimension_2_Code || '').trim();

          for (let i = 1; i <= 8; i++) {
            const sc = String(gl[`Shortcut_Dimension_${i}_Code`] || '').trim();
            if (sc && !shortcutCodes.includes(sc)) {
              shortcutCodes.push(sc);
            }
          }
          break;
        }
      } catch (e: any) {
        if (glEndpoint === 'GeneralLedgerSetup') {
          console.warn(`Aviso: No se pudo consultar General_Ledger_Setup en ${ctx.companyName}:`, e.message);
        }
      }
    }

    const dimensionsMap = new Map<string, BcDimension>();
    const dimIdToUpperCode = new Map<string, string>();

    const isUsableDimValue = (v: any): boolean => {
      if (v.blocked === true || v.Blocked === true) return false;
      const valType = String(v.Dimension_Value_Type || v.dimensionValueType || '').trim().toLowerCase();
      if (valType && ['heading', 'begin-total', 'end-total', 'total', 'encabezado', 'iniciar-total', 'fin-total'].includes(valType)) {
        return false;
      }
      return true;
    };

    const addDimValue = (upperDim: string, dimCode: string, valCode: string, valName: string) => {
      if (!dimCode || !valCode) return;
      if (!dimensionsMap.has(upperDim)) {
        dimensionsMap.set(upperDim, {
          code: dimCode,
          name: dimCode,
          isGlobal1: Boolean(global1Code) && upperDim === global1Code.toUpperCase(),
          isGlobal2: Boolean(global2Code) && upperDim === global2Code.toUpperCase(),
          values: [],
        });
      }
      const dim = dimensionsMap.get(upperDim)!;
      if (!dim.values.some(existing => existing.code.toUpperCase() === valCode.toUpperCase())) {
        dim.values.push({
          code: valCode,
          name: valName || valCode,
          dimensionCode: dim.code,
          blocked: false,
        });
      }
    };

    // 2. Obtener dimensiones y valores vía API v2.0 estándar
    // Nota: en BC API v2.0 el recurso dimensionValue NO tiene la propiedad "blocked" (filtrar por blocked eq false falla con 400 Bad Request).
    try {
      let dimList: any[] = [];
      try {
        dimList = await bcFetchAll(`${ctx.apiBase}/dimensions?$expand=dimensionValues`, ctx.token);
      } catch {
        dimList = await bcFetchAll(`${ctx.apiBase}/dimensions`, ctx.token);
      }

      if (Array.isArray(dimList) && dimList.length > 0) {
        for (const d of dimList) {
          const code = String(d.code || '').trim();
          if (!code) continue;
          const upper = code.toUpperCase();
          if (d.id) dimIdToUpperCode.set(String(d.id).toLowerCase(), upper);

          const expandedValues: BcDimensionValue[] = Array.isArray(d.dimensionValues)
            ? d.dimensionValues
                .filter(isUsableDimValue)
                .map((v: any) => ({
                  code: String(v.code || '').trim(),
                  name: String(v.displayName || v.name || v.code || '').trim(),
                  dimensionCode: code,
                  blocked: false,
                }))
                .filter((v: BcDimensionValue) => v.code)
            : [];

          dimensionsMap.set(upper, {
            code,
            name: String(d.displayName || d.name || code).trim(),
            isGlobal1: Boolean(global1Code) && upper === global1Code.toUpperCase(),
            isGlobal2: Boolean(global2Code) && upper === global2Code.toUpperCase(),
            values: expandedValues,
          });
        }

        // Si alguna dimensión vino sin dimensionValues del $expand, consultar /dimensionValues o /dimensions(id)/dimensionValues sin filtro inválido
        const missingValuesDims = dimList.filter(d => {
          const code = String(d.code || '').trim().toUpperCase();
          const entry = code ? dimensionsMap.get(code) : undefined;
          return entry && entry.values.length === 0;
        });

        if (missingValuesDims.length > 0) {
          let fetchedFlat = false;
          try {
            const allVals = await bcFetchAll(`${ctx.apiBase}/dimensionValues`, ctx.token);
            if (Array.isArray(allVals) && allVals.length > 0) {
              fetchedFlat = true;
              for (const v of allVals) {
                if (!isUsableDimValue(v)) continue;
                const valCode = String(v.code || '').trim();
                const valName = String(v.displayName || v.name || valCode).trim();
                const dimIdKey = v.dimensionId ? String(v.dimensionId).toLowerCase() : '';
                const upperDim = (dimIdKey && dimIdToUpperCode.get(dimIdKey)) || String(v.dimensionCode || '').trim().toUpperCase();
                const dimObj = upperDim ? dimensionsMap.get(upperDim) : undefined;
                if (dimObj && valCode) {
                  addDimValue(upperDim, dimObj.code, valCode, valName);
                }
              }
            }
          } catch {}

          // Si /dimensionValues plano no existiera o faltara alguna dimensión, consultar por cada dimensión individualmente
          if (!fetchedFlat) {
            await Promise.all(
              missingValuesDims.map(async (d) => {
                const code = String(d.code || '').trim();
                const upper = code.toUpperCase();
                if (!d.id || !code) return;
                try {
                  const valList = await bcFetchAll(`${ctx.apiBase}/dimensions(${d.id})/dimensionValues`, ctx.token);
                  for (const v of valList || []) {
                    if (!isUsableDimValue(v)) continue;
                    const valCode = String(v.code || '').trim();
                    const valName = String(v.displayName || v.name || valCode).trim();
                    addDimValue(upper, code, valCode, valName);
                  }
                } catch (err: any) {
                  console.warn(`Aviso: Error consultando dimensionValues para ${code} en ${ctx.companyName}:`, err.message);
                }
              })
            );
          }
        }
      }
    } catch (e: any) {
      console.warn(`Aviso: Error consultando dimensions v2 en ${ctx.companyName}:`, e.message);
    }

    // 3. Fallback a OData si API v2 vino vacía o si alguna dimensión quedó sin valores
    const hasEmptyDim = Array.from(dimensionsMap.values()).some(d => d.values.length === 0);
    if (dimensionsMap.size === 0 || hasEmptyDim) {
      const odataDimServices = [
        'Dimension_Values',
        'DimensionValues',
        'DimensionValues_Excel',
        'Valores_dimension_Excel',
        'Dimension_Value_Excel',
        'Dimension_Value',
      ];

      for (const s of odataDimServices) {
        try {
          const rawVals = await bcFetchAll(`${ctx.odataCompanyBase}/${s}`, ctx.token);
          if (Array.isArray(rawVals) && rawVals.length > 0) {
            for (const v of rawVals) {
              if (!isUsableDimValue(v)) continue;
              const dimCode = String(v.Dimension_Code || v.dimensionCode || v.DimensionCode || '').trim();
              const valCode = String(v.Code || v.code || '').trim();
              const valName = String(v.Name || v.name || valCode).trim();
              if (!dimCode || !valCode) continue;
              addDimValue(dimCode.toUpperCase(), dimCode, valCode, valName);
            }
            if (Array.from(dimensionsMap.values()).some(d => d.values.length > 0)) break;
          }
        } catch {}
      }
    }

    // Si aún no tenemos dimensions pero se conocen los códigos globales de GL Setup, crear contenedores
    if (dimensionsMap.size === 0) {
      if (global1Code) {
        dimensionsMap.set(global1Code.toUpperCase(), {
          code: global1Code,
          name: global1Code,
          isGlobal1: true,
          values: [],
        });
      }
      if (global2Code && global2Code.toUpperCase() !== global1Code.toUpperCase()) {
        dimensionsMap.set(global2Code.toUpperCase(), {
          code: global2Code,
          name: global2Code,
          isGlobal2: true,
          values: [],
        });
      }
    }

    const dimensions = Array.from(dimensionsMap.values());

    // Ordenar valores alfanuméricamente dentro de cada dimensión
    for (const dim of dimensions) {
      dim.values.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' }));
    }

    // Si no se detectaron códigos globales explícitos, asignar las primeras dimensiones disponibles (sin duplicar)
    if (!global1Code && dimensions.length > 0) {
      const first = dimensions.find(d => d.values.length > 0) || dimensions[0];
      first.isGlobal1 = true;
      global1Code = first.code;
    }
    if (!global2Code && !glSetupFound && dimensions.length > 1) {
      const second = dimensions.find(d => !d.isGlobal1 && d.values.length > 0) || dimensions.find(d => !d.isGlobal1);
      if (second) {
        second.isGlobal2 = true;
        global2Code = second.code;
      }
    }

    // Ordenar dimensiones para que las globales 1 y 2 aparezcan al principio
    dimensions.sort((a, b) => {
      if (a.isGlobal1) return -1;
      if (b.isGlobal1) return 1;
      if (a.isGlobal2) return -1;
      if (b.isGlobal2) return 1;
      return a.code.localeCompare(b.code);
    });

    const dim1Obj = dimensions.find(d => d.isGlobal1);
    const dim2Obj = dimensions.find(d => d.isGlobal2);

    return {
      dimensions,
      globalDimension1Code: global1Code || dim1Obj?.code || '',
      globalDimension2Code: global2Code || dim2Obj?.code || '',
      globalDimension1Name: dim1Obj?.name || global1Code || 'Dimensión 1',
      globalDimension2Name: dim2Obj?.name || global2Code || (dim2Obj ? 'Dimensión 2' : ''),
    };
  }, refresh);
}
