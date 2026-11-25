/*
 * Países ISO 3166-1 alfa-2. e-tràmits guarda el país como código ("AD", "ES") y lo muestra
 * como «Nom (CODI)»: la app hace lo mismo, con el nombre en el idioma de la interfaz.
 */

const CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT " +
  "MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG " +
  "UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");
const VALID = new Set(CODES);

const names = new Map<string, Intl.DisplayNames>();
/** Nombre del país en el idioma indicado (o el código si el entorno no lo conoce). */
export function countryName(code: string, lang: string): string {
  let dn = names.get(lang);
  if (!dn) names.set(lang, (dn = new Intl.DisplayNames([lang], { type: "region" })));
  try {
    return dn.of(code) ?? code;
  } catch {
    return code;
  }
}

/** «Andorra (AD)», como lo muestra e-tràmits. Si no es un código válido, el texto tal cual. */
export const countryLabel = (value: string, lang: string) => (VALID.has(value) ? `${countryName(value, lang)} (${value})` : value);

/** Opciones del desplegable, ordenadas por nombre en el idioma de la interfaz. */
export function countryOptions(lang: string): { code: string; label: string }[] {
  return CODES.map((code) => ({ code, label: countryLabel(code, lang) })).sort((a, b) => a.label.localeCompare(b.label, lang));
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
let byName: Map<string, string> | undefined;

/**
 * Código ISO a partir de lo que haya guardado: un código ("es"), «Albània (AL)» o un nombre en
 * catalán, castellano, inglés o francés («Espanya», «España»…). Si no lo reconoce, devuelve el texto.
 */
export function countryCode(input: string): string {
  const s = input.trim();
  if (!s) return "";
  const paren = s.match(/\(([A-Za-z]{2})\)\s*$/);
  if (paren && VALID.has(paren[1].toUpperCase())) return paren[1].toUpperCase();
  if (VALID.has(s.toUpperCase())) return s.toUpperCase();
  if (!byName) {
    byName = new Map();
    for (const lang of ["ca", "es", "en", "fr"]) for (const code of CODES) {
      const k = norm(countryName(code, lang));
      if (k && !byName.has(k)) byName.set(k, code);
    }
  }
  return byName.get(norm(s)) ?? s;
}
