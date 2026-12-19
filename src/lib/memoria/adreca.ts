/*
 * Reparto de la dirección de BC (un solo texto, con formatos muy distintos) en los campos 1.1.7 de
 * la memoria: carrer, núm, esc, pis y porta. Lo que no se reconoce (edificio, bloque, local…) no se
 * pierde: va al complemento de la dirección.
 *
 *   "Carrer Prat de la Creu, Nº 59-65, Esc. A, 2 pis"   → núm 59-65 · esc A · pis 2
 *   "Av. Meritxell nº 88, Pis 4 Porta 3"                → núm 88 · pis 4 · porta 3
 *   "C/ DE LA GRAU, 8, 6E, 2NA"                         → núm 8 · pis 6 · porta 2
 */
export type Adreca = { carrer: string; num: string; esc: string; pis: string; porta: string; resta: string };

/** «Nº», «núm.»… delante del número (opcional). */
const MARK = "(?:n[ºo°]\\.?|n[úu]m(?:ero)?\\.?)?\\s*";
/** Número de la calle: 8, 59-65, 12B. */
const NUM = "(\\d+(?:\\s?[-/]\\s?\\d+)*(?:[a-z](?![a-zà-ÿ0-9]))?)";
/** Lo que puede venir detrás del número sin coma; si es otra cosa, la cifra es parte del nombre de la calle. */
const AFTER = "(?=\\s*$|\\s*(?:pb|baixos|bajos|[àa]tico?|pis[ao]?|planta|pl|porta|puerta|esc|ed|edif|edifici|edificio|bloc|bloque|local|altell)(?![a-zà-ÿ])|\\s+\\d)";
/** Terminación de ordinal: 1r, 2n, 3r, 4t, 6è, 1a, 2na, 6ta… */
const ORD = "(?:er|r|on|n|t|è|é|e|ena|na|ra|ta|a|o|º|ª)?(?![a-zà-ÿ0-9])\\.?";

const re = (s: string) => new RegExp(s, "i");
const STREET_NUM = re(`^(.+?)[\\s.]+${MARK}${NUM}${AFTER}(.*)$`);
const PIECE_NUM = re(`^${MARK}${NUM}(?![a-zà-ÿ0-9])(.*)$`);
const PIECE_NUM_GLUED = re(`^${MARK}${NUM}${AFTER}(.*)$`);

type Rule = { re: RegExp; set: (a: Adreca, m: RegExpMatchArray) => boolean };
const put = (a: Adreca, k: "esc" | "pis" | "porta", v: string) => {
  if (a[k]) return false;
  a[k] = v;
  return true;
};
const RULES: Rule[] = [
  { re: re("^esc(?:ala|alera)?[\\s.]+([a-z0-9]+)(?![a-zà-ÿ0-9])"), set: (a, m) => put(a, "esc", m[1].toUpperCase()) },
  { re: re("^(?:planta\\s+baixa|planta\\s+baja|pb|baixos|bajos)(?![a-zà-ÿ0-9])"), set: (a) => put(a, "pis", "PB") },
  { re: re("^[àa]tico?(?![a-zà-ÿ0-9])$"), set: (a) => put(a, "pis", "Àtic") },
  { re: re(`^(?:pis|piso|planta|pl)[\\s.]+(-?\\d+)${ORD}`), set: (a, m) => put(a, "pis", m[1]) },
  { re: re(`^(\\d+)${ORD}\\s*(?:pis|piso|planta|pl)(?![a-zà-ÿ])\\.?`), set: (a, m) => put(a, "pis", m[1]) },
  { re: re(`^(?:porta|puerta)[\\s.]+(\\d+${ORD}|[a-z](?![a-zà-ÿ0-9]))`), set: (a, m) => put(a, "porta", m[1].match(/^\d+/)?.[0] ?? m[1].toUpperCase()) },
  { re: re(`^(\\d+)${ORD}\\s*(?:porta|puerta)(?![a-zà-ÿ])`), set: (a, m) => put(a, "porta", m[1]) },
  // Cifras sueltas: primero el piso y después la puerta.
  { re: re(`^(\\d+)${ORD}`), set: (a, m) => put(a, a.pis ? "porta" : "pis", m[1]) },
  // Letra sola entre comas antes del piso: escalera (la «X» es relleno de BC).
  { re: re("^([a-wyz])$"), set: (a, m) => !a.pis && put(a, "esc", m[1].toUpperCase()) },
];

export function splitAddress(addr: string): Adreca {
  const a: Adreca = { carrer: "", num: "", esc: "", pis: "", porta: "", resta: "" };
  const p = addr.replace(/\s+/g, " ").split(",").map((s) => s.trim()).filter(Boolean);
  if (!p.length) return a;
  const rest: string[] = [];
  const num = (m: RegExpMatchArray, i: number) => {
    a.num = m[i].replace(/\s/g, "").replace(/^0+(?=\d)/, "");
    p[0] = m[i + 1];
  };
  a.carrer = p[0];
  const m = p[0].match(STREET_NUM);
  if (m) {
    a.carrer = m[1].trim();
    num(m, 2);
  } else {
    p.shift();
    const n = p[0]?.match(PIECE_NUM) ?? p[0]?.match(PIECE_NUM_GLUED);
    if (n) num(n, 1);
  }
  for (const piece of p) {
    let s = piece.replace(/^[\s.\-–]+/, "");
    while (s) {
      let hit: RegExpMatchArray | null = null;
      for (const r of RULES) {
        const x = s.match(r.re);
        if (x && r.set(a, x)) {
          hit = x;
          break;
        }
      }
      if (!hit) {
        rest.push(s.trim());
        break;
      }
      s = s.slice(hit[0].length).replace(/^[\s.\-–]+/, "");
    }
  }
  a.resta = rest.join(", ");
  return a;
}
