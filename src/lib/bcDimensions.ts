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
  const cacheKey = `dimensions:${ctx.companyName}`;

  return cached(cacheKey, 6 * HOUR, async () => {
    let global1Code = '';
    let global2Code = '';
    let shortcutCodes: string[] = [];

    // 1. Obtener General Ledger Setup para conocer las dimensiones globales
    try {
      const glData = await bcFetchAll(`${ctx.odataCompanyBase}/General_Ledger_Setup`, ctx.token);
      if (glData && glData.length > 0) {
        const gl = glData[0];
        global1Code = String(gl.Global_Dimension_1_Code || gl.Shortcut_Dimension_1_Code || '').trim();
        global2Code = String(gl.Global_Dimension_2_Code || gl.Shortcut_Dimension_2_Code || '').trim();

        for (let i = 1; i <= 8; i++) {
          const sc = String(gl[`Shortcut_Dimension_${i}_Code`] || '').trim();
          if (sc && !shortcutCodes.includes(sc)) {
            shortcutCodes.push(sc);
          }
        }
      }
    } catch (e: any) {
      console.warn(`Aviso: No se pudo consultar General_Ledger_Setup en ${ctx.companyName}:`, e.message);
    }

    const dimensionsMap = new Map<string, BcDimension>();

    // 2. Intentar obtener dimensiones vía API v2.0 estándar
    try {
      const dimList = await bcFetchAll(`${ctx.apiBase}/dimensions`, ctx.token);
      if (Array.isArray(dimList) && dimList.length > 0) {
        for (const d of dimList) {
          const code = String(d.code || '').trim();
          if (!code) continue;

          let values: BcDimensionValue[] = [];
          try {
            const valList = await bcFetchAll(`${ctx.apiBase}/dimensions(${d.id})/dimensionValues?$filter=blocked eq false`, ctx.token);
            values = (valList || []).map((v: any) => ({
              code: String(v.code || '').trim(),
              name: String(v.displayName || v.name || v.code || '').trim(),
              dimensionCode: code,
              blocked: Boolean(v.blocked),
            })).filter(v => v.code);
          } catch {}

          dimensionsMap.set(code.toUpperCase(), {
            code,
            name: String(d.displayName || d.name || code).trim(),
            isGlobal1: code.toUpperCase() === global1Code.toUpperCase(),
            isGlobal2: code.toUpperCase() === global2Code.toUpperCase(),
            values,
          });
        }
      }
    } catch (e: any) {
      console.warn(`Aviso: Error consultando dimensions v2 en ${ctx.companyName}:`, e.message);
    }

    // 3. Fallback a OData si API v2 vino vacía o le faltan dimensiones
    if (dimensionsMap.size === 0) {
      const odataDimServices = [
        'Dimension_Values',
        'DimensionValues',
        'DimensionValues_Excel',
        'Valores_dimension_Excel',
        'Dimension_Value_Excel',
      ];

      for (const s of odataDimServices) {
        try {
          const rawVals = await bcFetchAll(`${ctx.odataCompanyBase}/${s}?$filter=Blocked eq false`, ctx.token);
          if (Array.isArray(rawVals) && rawVals.length > 0) {
            for (const v of rawVals) {
              const dimCode = String(v.Dimension_Code || v.dimensionCode || v.DimensionCode || '').trim();
              const valCode = String(v.Code || v.code || '').trim();
              const valName = String(v.Name || v.name || valCode).trim();
              if (!dimCode || !valCode) continue;

              const upperDim = dimCode.toUpperCase();
              if (!dimensionsMap.has(upperDim)) {
                dimensionsMap.set(upperDim, {
                  code: dimCode,
                  name: dimCode,
                  isGlobal1: upperDim === global1Code.toUpperCase(),
                  isGlobal2: upperDim === global2Code.toUpperCase(),
                  values: [],
                });
              }

              dimensionsMap.get(upperDim)!.values.push({
                code: valCode,
                name: valName,
                dimensionCode: dimCode,
                blocked: false,
              });
            }
            if (dimensionsMap.size > 0) break;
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

    // Si no se detectaron códigos globales explícitos, asignar las dos primeras
    if (!global1Code && dimensions.length > 0) {
      dimensions[0].isGlobal1 = true;
      global1Code = dimensions[0].code;
    }
    if (!global2Code && dimensions.length > 1) {
      dimensions[1].isGlobal2 = true;
      global2Code = dimensions[1].code;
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
      globalDimension2Name: dim2Obj?.name || global2Code || 'Dimensión 2',
    };
  }, refresh);
}
