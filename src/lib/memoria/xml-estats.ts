/*
 * XML de presentación electrónica (e-tràmits) del Balanç abreujat (805-B2) y del
 * Compte de pèrdues i guanys abreujat (805-B1).
 *
 * Cada línea del estado tiene dos casillas seguidas: n (ejercicio) y n + 1 (ejercicio anterior).
 * Las etiquetas van en orden alfabético, como las exporta e-tràmits, entre las casillas del
 * tipo de formulario (805P1: normal / abreujat), que se dejan a 0 igual que en el formulario vacío.
 * Mapeo comprobado importando un XML «sonda» en e-tràmits (los subtotales y totales que recalcula
 * coinciden con las sumas de la app).
 */
import { makeResolver } from "./resolve";
import type { MemoriaDoc, SavedValues } from "./types";
import { xmlNum } from "./xml85b3";

type Cell = [n: number, name: string, table: string, row: string];

/** 805-B2: Balanç abreujat. */
const B2: Cell[] = [
  [2, "805B2_ACTNC", "b2.actiu", "anc"],
  [5, "805B2_IMMIN", "b2.actiu", "intang"],
  [8, "805B2_IMMTAN", "b2.actiu", "tang"],
  [11, "805B2_INVIMM", "b2.actiu", "invimm"],
  [14, "805B2_IMMFIN", "b2.actiu", "immfin"],
  [103, "805B2_ACTIMPDIF", "b2.actiu", "aid"],
  [17, "805B2_ACTCCOR", "b2.actiu", "ac"],
  [20, "805B2_AANCORV", "b2.actiu", "anv"],
  [23, "805B2_EXISTEN", "b2.actiu", "exist"],
  [26, "805B2_CCCCT", "b2.actiu", "credits"],
  [29, "805B2_INVFCT", "b2.actiu", "invfinct"],
  [32, "805B2_TRES", "b2.actiu", "treso"],
  [35, "805B2_AJUSPER", "b2.actiu", "periodA"],
  [38, "805B2_TOTALACT", "b2.actiu", "total"],
  [41, "805B2_PATNET", "b2.passiu", "pn"],
  [44, "805B2_CAPI", "b2.passiu", "capital"],
  [47, "805B2_PRIMAEM", "b2.passiu", "prima"],
  [50, "805B2_RESER", "b2.passiu", "reserves"],
  [53, "805B2_INSCAPP", "b2.passiu", "accprop"],
  [56, "805B2_RESEXANT", "b2.passiu", "resant"],
  [59, "805B2_RESEX", "b2.passiu", "result"],
  [62, "805B2_DIVAC", "b2.passiu", "divcompte"],
  [65, "805B2_PASSNC", "b2.passiu", "pnc"],
  [68, "805B2_PROLLTE", "b2.passiu", "provlt"],
  [71, "05B2_DEULLT", "b2.passiu", "deuteslt"], // sic: el formulario la llama así
  [74, "805B2_DEUEGALLT", "b2.passiu", "grupslt"],
  [77, "805B2_SUBV", "b2.passiu", "subvp"],
  [105, "805B2_PASIMPDIF", "b2.passiu", "pid"],
  [80, "805B2_PASSCOR", "b2.passiu", "pc"],
  [83, "805B2_PVAANCV", "b2.passiu", "pvenda"],
  [86, "805B2_PROVCT", "b2.passiu", "provct"],
  [89, "805B2_DEUTCT", "b2.passiu", "deutesct"],
  [92, "805B2_DEUEGACT", "b2.passiu", "grupsct"],
  [95, "805B2_CREDCACP", "b2.passiu", "creditors"],
  [98, "805B2_AJUSPER", "b2.passiu", "periodP"],
  [101, "805B2_TOTPATNET", "b2.passiu", "total"],
];

/** 805-B1: Compte de pèrdues i guanys abreujat. */
const B1: Cell[] = [
  [2, "805B1_INGEX", "b1.pig", "ingexp"],
  [5, "805B1_INXN", "b1.pig", "xifra"],
  [8, "805B1_VEPACF", "b1.pig", "varexist"],
  [11, "805B1_TRESI", "b1.pig", "treballs"],
  [14, "805B1_ALINGEX", "b1.pig", "altresing"],
  [17, "805B1_SUBV", "b1.pig", "subv"],
  [20, "805B1_DESEX", "b1.pig", "despexp"],
  [23, "805B1_COMMPAM", "b1.pig", "consum"],
  [26, "805B1_CONMERC", "b1.pig", "consmerc"],
  [29, "805B1_CONMAPAA", "b1.pig", "consmat"],
  [32, "805B1_DESPERS", "b1.pig", "personal"],
  [35, "805B1_SSA", "b1.pig", "sous"],
  [38, "805B1_CARSO", "b1.pig", "carregues"],
  [41, "805B1_ADESPER", "b1.pig", "altrespers"],
  [44, "805B1_ADRVBIIIT", "b1.pig", "amort"],
  [47, "805B1_DETCIR", "b1.pig", "detcirc"],
  [50, "805B1_ALDES", "b1.pig", "altres"],
  [53, "805B1_ARRCA", "b1.pig", "arrend"],
  [56, "805B1_REPCONS", "b1.pig", "repar"],
  [59, "805B1_SERVPI", "b1.pig", "serveis"],
  [62, "805B1_SUBV", "b1.pig", "submin"],
  [65, "805B1_TRIB", "b1.pig", "tributs"],
  [112, "805B1_ALTDESEXPL", "b1.pig", "altresexp"],
  [68, "805B1_RESEX", "b1.pig", "rexpl"],
  [71, "805B1_INGDES", "b1.pig", "finid"],
  [74, "805B1_INGFIN", "b1.pig", "ingfin"],
  [77, "805B1_DESPFIN", "b1.pig", "despfin"],
  [80, "805B1_VVRIFN", "b1.pig", "vrfin"],
  [83, "805B1_DIFCANV", "b1.pig", "canvi"],
  [86, "805B1_DETRESVBAF", "b1.pig", "detfin"],
  [89, "805B1_RESFIN", "b1.pig", "rfin"],
  [92, "805B1_RESOP", "b1.pig", "rop"],
  [95, "805B1_ALINDESNR", "b1.pig", "nr"],
  [98, "805B1_ALINGNRE", "b1.pig", "ingnr"],
  [101, "805B1_ALDESNC", "b1.pig", "despnr"],
  [104, "805B1_RESABIM", "b1.pig", "rai"],
  [107, "805B1_IMSOB", "b1.pig", "impost"],
  [110, "805B1_RESEX", "b1.pig", "rex"],
];

const FORMS = {
  b2: { form: "85B2", root: "F805B2", cells: B2, flags: ["A_04_805P1_BALAN", "A_17_805P1_BALABR"] },
  b1: { form: "85B1", root: "F805B1", cells: B1, flags: ["A_03_805P1_COMPPERD", "A_08_805P1_COMPGABR"] },
} as const;

export type EstatPart = keyof typeof FORMS;

const tag = (n: number, name: string) => `A_${n < 10 ? `0${n}` : n}_${name}`;

export function buildXmlEstat(part: EstatPart, doc: MemoriaDoc, saved: SavedValues): string {
  const f = FORMS[part];
  const R = makeResolver(doc, saved);
  const cells = f.cells
    .flatMap(([n, name, table, row]) => [
      [tag(n, name), xmlNum(R.num(table, row, "n"))],
      [tag(n + 1, name), xmlNum(R.num(table, row, "n1"))],
    ])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const line = (full: string, form: string, v: string) => `<${full} form="${form}" offset="0">${v}</${full}>`;
  return [
    `<?xml version="1.0" encoding="UTF-8"?><ROOT period="${doc.year}" form="${f.root}">${line(f.flags[0], "3000", "0")}`,
    line(f.flags[1], "3000", "0"),
    ...cells.map(([full, v]) => line(full, f.form, v)),
    ...f.flags.map((x) => line(x, "85P1", "0")),
    "</ROOT>",
  ].join("\n");
}
