/*
 * Balanç abreujat (805-B2) i Compte de pèrdues i guanys abreujat (805-B1).
 * Mapeo PGC Andorra (Decret 479/2025 / models 805-B1 i 805-B2) validado contra Notas_memoria_2025.xlsx.
 * Prefijos: "21" = cuentas que empiezan por 21; "!438" = excluir.
 */
import { matches, type Ledger } from "./ledger";
import type { Block, Form, Row, TableBlock } from "./types";

type T = (ca: string, es: string) => string;
export type Line = {
  key: string;
  ca: string;
  es: string;
  acc?: string[];
  /** Cuentas de doble sentido (550/551/552): saldo deudor en Actiu, saldo acreedor en Passiu. */
  oneSide?: { acc: string[]; side: 1 | -1 };
  note?: string;
  style?: Row["style"];
  sumOf?: string[];
};

const r2 = (x: number) => Math.round(x * 100) / 100;

/* ------------------------------ Balanç ------------------------------ */

export const ACTIU: Line[] = [
  { key: "anc", ca: "ACTIU NO CORRENT", es: "ACTIVO NO CORRIENTE", style: "subtotal", sumOf: ["intang", "tang", "invimm", "immfin", "aid"] },
  { key: "intang", ca: "Immobilitzat intangible", es: "Inmovilizado intangible", note: "5", acc: ["20", "280", "290"], style: "indent" },
  { key: "tang", ca: "Immobilitzat tangible", es: "Inmovilizado material", note: "6", acc: ["21", "23", "281", "291"], style: "indent" },
  { key: "invimm", ca: "Inversions immobiliàries", es: "Inversiones inmobiliarias", note: "7", acc: ["22", "282", "292"], style: "indent" },
  { key: "immfin", ca: "Immobilitzat financer", es: "Inmovilizado financiero", note: "8", acc: ["24", "25", "26", "293", "294", "295", "296", "297", "298"], style: "indent" },
  { key: "aid", ca: "Actius per impost diferit", es: "Activos por impuesto diferido", acc: ["474"], style: "indent" },
  { key: "ac", ca: "ACTIU CORRENT", es: "ACTIVO CORRIENTE", style: "subtotal", sumOf: ["anv", "exist", "credits", "invfinct", "treso", "periodA"] },
  { key: "anv", ca: "Altres actius no corrents en venda", es: "Otros activos no corrientes en venta", acc: ["580", "581", "582", "583", "584", "599"], style: "indent" },
  { key: "exist", ca: "Existències", es: "Existencias", note: "9", acc: ["3", "407"], style: "indent" },
  { key: "credits", ca: "Crèdits i comptes per cobrar a curt termini", es: "Créditos y cuentas a cobrar a corto plazo", note: "8", acc: ["43", "!438", "44", "460", "470", "471", "472", "473", "490", "493", "553", "558"], style: "indent" },
  {
    key: "invfinct",
    ca: "Inversions financeres a curt termini",
    es: "Inversiones financieras a corto plazo",
    note: "8",
    acc: ["53", "54", "565", "566", "593", "594", "595", "597", "598"],
    oneSide: { acc: ["550", "551", "552"], side: 1 },
    style: "indent",
  },
  { key: "treso", ca: "Tresoreria", es: "Tesorería", note: "8", acc: ["57"], style: "indent" },
  { key: "periodA", ca: "Ajustaments per periodificació", es: "Ajustes por periodificación", acc: ["480", "567"], style: "indent" },
  { key: "total", ca: "TOTAL ACTIU", es: "TOTAL ACTIVO", style: "total", sumOf: ["anc", "ac"] },
];

export const PASSIU: Line[] = [
  { key: "pn", ca: "PATRIMONI NET", es: "PATRIMONIO NETO", note: "10", style: "subtotal", sumOf: ["capital", "prima", "reserves", "accprop", "resant", "result", "divcompte"] },
  { key: "capital", ca: "Capital", es: "Capital", acc: ["100", "101", "102", "103", "104"], style: "indent" },
  { key: "prima", ca: "Prima d’emissió", es: "Prima de emisión", acc: ["110"], style: "indent" },
  { key: "reserves", ca: "Reserves", es: "Reservas", acc: ["111", "112", "113", "114", "115", "116", "118", "119"], style: "indent" },
  { key: "accprop", ca: "Instruments de capital propis", es: "Instrumentos de capital propios", acc: ["108", "109"], style: "indent" },
  { key: "resant", ca: "Resultats d’exercicis anteriors", es: "Resultados de ejercicios anteriores", acc: ["120", "121"], style: "indent" },
  { key: "result", ca: "Resultat de l’exercici", es: "Resultado del ejercicio", note: "3", acc: ["129", "6", "7"], style: "indent" },
  { key: "divcompte", ca: "Dividend a compte", es: "Dividendo a cuenta", acc: ["557"], style: "indent" },
  { key: "pnc", ca: "PASSIU NO CORRENT", es: "PASIVO NO CORRIENTE", style: "subtotal", sumOf: ["provlt", "deuteslt", "grupslt", "subvp", "pid"] },
  { key: "provlt", ca: "Provisions a llarg termini", es: "Provisiones a largo plazo", note: "13", acc: ["14"], style: "indent" },
  { key: "deuteslt", ca: "Deutes a llarg termini", es: "Deudas a largo plazo", note: "11", acc: ["15", "17", "18"], style: "indent" },
  { key: "grupslt", ca: "Deutes amb empreses del grup i associades a llarg termini", es: "Deudas con empresas del grupo y asociadas a largo plazo", note: "11", acc: ["16"], style: "indent" },
  { key: "subvp", ca: "Subvencions", es: "Subvenciones", acc: ["13"], style: "indent" },
  { key: "pid", ca: "Passius per impost diferit", es: "Pasivos por impuesto diferido", acc: ["479"], style: "indent" },
  { key: "pc", ca: "PASSIU CORRENT", es: "PASIVO CORRIENTE", style: "subtotal", sumOf: ["pvenda", "provct", "deutesct", "grupsct", "creditors", "periodP"] },
  { key: "pvenda", ca: "Passius vinculats amb altres actius no corrents en venda", es: "Pasivos vinculados con otros activos no corrientes en venta", acc: ["585", "586", "587", "588", "589"], style: "indent" },
  { key: "provct", ca: "Provisions a curt termini", es: "Provisiones a corto plazo", note: "13", acc: ["499", "529"], style: "indent" },
  {
    key: "deutesct",
    ca: "Deutes a curt termini",
    es: "Deudas a corto plazo",
    note: "11",
    acc: ["19", "475", "476", "477", "50", "52", "!529", "554", "555", "556", "559", "560", "561", "569"],
    oneSide: { acc: ["550", "551", "552"], side: -1 },
    style: "indent",
  },
  { key: "grupsct", ca: "Deutes amb empreses del grup i associades a curt termini", es: "Deudas con empresas del grupo y asociadas a corto plazo", note: "11", acc: ["51"], style: "indent" },
  { key: "creditors", ca: "Creditors comercials i altres comptes a pagar", es: "Acreedores comerciales y otras cuentas a pagar", note: "11", acc: ["40", "!407", "41", "438", "465", "466"], style: "indent" },
  { key: "periodP", ca: "Ajustaments per periodificació", es: "Ajustes por periodificación", acc: ["485", "568"], style: "indent" },
  { key: "total", ca: "TOTAL PATRIMONI NET I PASSIU", es: "TOTAL PATRIMONIO NETO Y PASIVO", style: "total", sumOf: ["pn", "pnc", "pc"] },
];

/* -------------------------------- PiG ------------------------------- */

export const PIG: Line[] = [
  { key: "ingexp", ca: "Ingressos d'explotació", es: "Ingresos de explotación", style: "subtotal", sumOf: ["xifra", "varexist", "treballs", "altresing", "subv"] },
  { key: "xifra", ca: "Import net de la xifra de negoci", es: "Importe neto de la cifra de negocios", note: "12", acc: ["70"], style: "indent" },
  { key: "varexist", ca: "Variació d’existències de productes acabats i en curs de fabricació", es: "Variación de existencias de productos terminados y en curso de fabricación", acc: ["71"], style: "indent" },
  { key: "treballs", ca: "Treballs realitzats per l’empresari al seu immobilitzat", es: "Trabajos realizados por el empresario para su inmovilizado", acc: ["73"], style: "indent" },
  { key: "altresing", ca: "Altres ingressos d’explotació", es: "Otros ingresos de explotación", note: "12", acc: ["75"], style: "indent" },
  { key: "subv", ca: "Subvencions", es: "Subvenciones", acc: ["74"], style: "indent" },
  { key: "despexp", ca: "Despeses d'explotació", es: "Gastos de explotación", style: "subtotal", sumOf: ["consum", "personal", "amort", "detcirc", "altres"] },
  { key: "consum", ca: "Consum de mercaderies, matèries primeres i altres materials", es: "Consumo de mercaderías, materias primas y otros materiales", note: "12", style: "header2", sumOf: ["consmerc", "consmat"] },
  { key: "consmerc", ca: "- Consum de mercaderies", es: "- Consumo de mercaderías", acc: ["600", "606", "607", "608", "609", "610"], style: "indent" },
  { key: "consmat", ca: "- Consum de matèries primeres i altres aprovisionaments", es: "- Consumo de materias primas y otros aprovisionamientos", acc: ["601", "602", "611", "612"], style: "indent" },
  { key: "personal", ca: "Despeses de personal", es: "Gastos de personal", note: "12", style: "header2", sumOf: ["sous", "carregues", "altrespers"] },
  { key: "sous", ca: "- Sous i salaris i assimilats", es: "- Sueldos, salarios y asimilados", acc: ["640", "641", "644"], style: "indent" },
  { key: "carregues", ca: "- Càrregues socials", es: "- Cargas sociales", acc: ["642", "643", "646"], style: "indent" },
  { key: "altrespers", ca: "- Altres despeses de personal", es: "- Otros gastos de personal", acc: ["645", "649"], style: "indent" },
  { key: "amort", ca: "Amortització, deteriorament i resultats per venda o baixa de l’immobilitzat intangible i de l’immobilitzat tangible", es: "Amortización, deterioro y resultados por enajenación o baja del inmovilizado intangible y material", note: "6", acc: ["68", "690", "691", "692", "670", "671", "672", "790", "791", "792", "770", "771", "772"], style: "header2" },
  { key: "detcirc", ca: "Deteriorament del circulant", es: "Deterioro del circulante", acc: ["65", "693", "694", "695", "793", "794", "795"], style: "header2" },
  { key: "altres", ca: "Altres despeses d’explotació", es: "Otros gastos de explotación", note: "12", style: "header2", sumOf: ["arrend", "repar", "serveis", "submin", "tributs", "altresexp"] },
  { key: "arrend", ca: "- Arrendaments i cànons", es: "- Arrendamientos y cánones", acc: ["621"], style: "indent" },
  { key: "repar", ca: "- Reparacions i conservació", es: "- Reparaciones y conservación", acc: ["622"], style: "indent" },
  { key: "serveis", ca: "- Serveis professionals independents", es: "- Servicios de profesionales independientes", acc: ["623"], style: "indent" },
  { key: "submin", ca: "- Subministraments", es: "- Suministros", acc: ["628"], style: "indent" },
  { key: "tributs", ca: "- Tributs", es: "- Tributos", acc: ["631", "634", "636", "639"], style: "indent" },
  { key: "altresexp", ca: "- Altres despeses d'explotació", es: "- Otros gastos de explotación", acc: ["620", "624", "625", "626", "627", "629"], style: "indent" },
  { key: "rexpl", ca: "RESULTAT DE L'EXPLOTACIÓ", es: "RESULTADO DE EXPLOTACIÓN", style: "total", sumOf: ["ingexp", "despexp"] },
  { key: "finid", ca: "Ingressos i despeses financeres", es: "Ingresos y gastos financieros", style: "subtotal", sumOf: ["ingfin", "despfin"] },
  { key: "ingfin", ca: "Ingressos financers", es: "Ingresos financieros", acc: ["760", "761", "762", "764", "765", "769"], style: "indent" },
  { key: "despfin", ca: "Despeses financeres", es: "Gastos financieros", acc: ["660", "661", "662", "664", "665", "669"], style: "indent" },
  { key: "vrfin", ca: "Variació de valor raonable en instruments financers de negociació", es: "Variación de valor razonable en instrumentos financieros de negociación", acc: ["663", "763"], style: "header2" },
  { key: "canvi", ca: "Diferències de canvi", es: "Diferencias de cambio", acc: ["668", "768"], style: "header2" },
  { key: "detfin", ca: "Deteriorament i resultats per venda o baixa d’actius financers", es: "Deterioro y resultados por enajenación o baja de activos financieros", acc: ["666", "667", "673", "675", "696", "697", "698", "699", "766", "773", "775", "796", "797", "798", "799"], style: "header2" },
  { key: "rfin", ca: "RESULTAT FINANCER", es: "RESULTADO FINANCIERO", style: "total", sumOf: ["ingfin", "despfin", "vrfin", "canvi", "detfin"] },
  { key: "rop", ca: "RESULTAT DE LES OPERACIONS", es: "RESULTADO DE LAS OPERACIONES", style: "total", sumOf: ["rexpl", "rfin"] },
  { key: "nr", ca: "Altres ingressos i despeses no recurrents", es: "Otros ingresos y gastos no recurrentes", note: "12", style: "subtotal", sumOf: ["ingnr", "despnr"] },
  { key: "ingnr", ca: "Altres ingressos no recurrents", es: "Otros ingresos no recurrentes", acc: ["778"], style: "indent" },
  { key: "despnr", ca: "Altres despeses no recurrents", es: "Otros gastos no recurrentes", acc: ["678"], style: "indent" },
  { key: "rai", ca: "RESULTAT ABANS D'IMPOSTOS", es: "RESULTADO ANTES DE IMPUESTOS", style: "total", sumOf: ["rop", "nr"] },
  { key: "impost", ca: "Impost sobre beneficis", es: "Impuesto sobre beneficios", note: "14", acc: ["630", "633", "638"], style: "header2" },
  { key: "rex", ca: "RESULTAT DE L'EXERCICI", es: "RESULTADO DEL EJERCICIO", style: "total", sumOf: ["rai", "impost"] },
];

const LEGISLACIO: [string, string][] = [
  ["Decret 479/2025, del 23-12-2025, pel qual s’aprova el nou Pla general de comptabilitat.", "Decreto 479/2025, de 23-12-2025, por el que se aprueba el nuevo Plan general de contabilidad."],
  ["Llei 30/2007, del 20 de desembre, de la comptabilitat dels empresaris.", "Ley 30/2007, de 20 de diciembre, de la contabilidad de los empresarios."],
  ["Llei 29/2021, del 28 de octubre, qualificada de protecció de dades personals del Principat d’Andorra.", "Ley 29/2021, de 28 de octubre, cualificada de protección de datos personales del Principado de Andorra."],
  ["Decret 391/2022, del 28-9-2022, d’aprovació del Reglament d’aplicació de l’LQPD.", "Decreto 391/2022, de 28-9-2022, de aprobación del Reglamento de aplicación de la LQPD."],
  ["Decret 45/2023, del 25-1-2023, d’aprovació del Reglament de modificació del Reglament d’aplicació de l’LQPD.", "Decreto 45/2023, de 25-1-2023, de aprobación del Reglamento de modificación del Reglamento de aplicación de la LQPD."],
];

function lineTable(
  t: T,
  id: string,
  title: string,
  lines: Line[],
  value: (line: Line, y: number) => number,
  N: number,
  how: (y: number, line: Line) => string,
): TableBlock {
  const rows: Row[] = lines.map((l) => {
    const row: Row = { key: l.key, label: t(l.ca, l.es), note: l.note, style: l.style, sumOf: l.sumOf };
    if (l.acc || l.oneSide) {
      const parts = [...(l.acc ?? [])];
      if (l.oneSide) {
        const tag = l.oneSide.side === 1 ? t("deutor", "deudor") : t("creditor", "acreedor");
        parts.push(...l.oneSide.acc.map((a) => `${a} (${tag})`));
      }
      const src = parts.join(", ").replace(/!/g, t("excepte ", "excepto "));
      row.src = src;
      row.cells = { n: { v: r2(value(l, N)), src, how: how(N, l) }, n1: { v: r2(value(l, N - 1)), src, how: how(N - 1, l) } };
    }
    return row;
  });
  return { t: "table", id, title, cols: [{ key: "n", label: t("Exercici N", "Ejercicio N") }, { key: "n1", label: t("Exercici N-1", "Ejercicio N-1") }], rows };
}

/** Cuentas con saldo (o movimiento de PiG) que no entran en ninguna línea. */
function unmapped(L: Ledger, N: number): string[] {
  const bs = [...ACTIU, ...PASSIU]
    .filter((l) => (l.acc || l.oneSide) && l.key !== "result")
    .flatMap((l) => [l.acc, l.oneSide?.acc].filter((a): a is string[] => Boolean(a)));
  const pg = PIG.filter((l) => l.acc).map((l) => l.acc!);
  const out: string[] = [];
  for (const { no, name } of L.accountsWithActivity([N, N - 1])) {
    if (no.startsWith("129")) continue;
    const isPyg = no.startsWith("6") || no.startsWith("7");
    if (!(isPyg ? pg : bs).some((acc) => matches(no, acc))) {
      const vN = isPyg ? L.chg([no], N) : L.bal([no], N);
      const vN1 = isPyg ? L.chg([no], N - 1) : L.bal([no], N - 1);
      if (Math.abs(vN) >= 0.005 || Math.abs(vN1) >= 0.005) {
        const vals = [
          Math.abs(vN) >= 0.005 ? `${N}: ${vN.toFixed(2)} €` : "",
          Math.abs(vN1) >= 0.005 ? `${N - 1}: ${vN1.toFixed(2)} €` : "",
        ].filter(Boolean).join(", ");
        out.push(`${no} ${name} (${vals})`);
      }
    }
  }
  return out;
}

export function buildEstats(L: Ledger, N: number, t: T): Form[] {
  const header = (title: string): Block[] => [
    { t: "h", text: t("1. Dades de l’obligat tributari", "1. Datos del obligado tributario") },
    { t: "p", text: t("Nom o raó social: {n1.nom}", "Nombre o razón social: {n1.nom}"), editable: true },
    { t: "p", text: t("Núm. de Registre Tributari (NRT): {n1.nrt}", "Núm. de Registro Tributario (NRT): {n1.nrt}"), editable: true },
    { t: "p", text: t("Exercici econòmic (dia / mes / any): del 01/01/{N} al 31/12/{N}", "Ejercicio económico (día / mes / año): del 01/01/{N} al 31/12/{N}") },
    { t: "h", text: title },
  ];

  const actiuVal = (l: Line, y: number) =>
    (l.acc ? L.bal(l.acc, y) : 0) + (l.oneSide ? L.balOneSide(l.oneSide.acc, y, l.oneSide.side) : 0);

  // Patrimoni net i passiu: saldo acreedor en positivo.
  // Si el ejercicio anterior aún no está cerrado/aplicado en BC, su resultado acumulado en 129/6/7
  // se clasifica en «Resultats d'exercicis anteriors» y «Resultat de l'exercici» refleja exactamente
  // el resultado del propio ejercicio y (coincidiendo al céntimo con la PiG y manteniendo el balance cuadrado).
  const passiuVal = (l: Line, y: number) => {
    if (l.key === "result" && L.hasPyg(y)) {
      return -L.chg(["6", "7"], y);
    }
    if (l.key === "resant" && L.hasPyg(y)) {
      const priorUndistributed = r2(L.bal(["129", "6", "7"], y) - L.chg(["6", "7"], y));
      return -(L.bal(l.acc ?? [], y) + priorUndistributed);
    }
    return -((l.acc ? L.bal(l.acc, y) : 0) + (l.oneSide ? L.balOneSide(l.oneSide.acc, y, l.oneSide.side) : 0));
  };

  const actiu = lineTable(t, "b2.actiu", t("Actiu", "Activo"), ACTIU, actiuVal, N, (y) => t(`Saldo al 31/12/${y}`, `Saldo a 31/12/${y}`));
  const passiu = lineTable(t, "b2.passiu", t("Patrimoni net i passiu", "Patrimonio neto y pasivo"), PASSIU, passiuVal, N, (y) => t(`Saldo al 31/12/${y} (creditor en positiu)`, `Saldo a 31/12/${y} (acreedor en positivo)`));
  actiu.check = { row: "total", equals: "b2.passiu.total", message: t("El balanç no quadra: el total actiu no coincideix amb el total patrimoni net i passiu.", "El balance no cuadra: el total activo no coincide con el total patrimonio neto y pasivo.") };
  const pig = lineTable(t, "b1.pig", t("Compte de pèrdues i guanys", "Cuenta de pérdidas y ganancias"), PIG, (l, y) => -L.chg(l.acc ?? [], y), N, (y) => t(`Moviment de l’exercici ${y} (sense regularització; ingressos en positiu)`, `Movimiento del ejercicio ${y} (sin regularización; ingresos en positivo)`));
  pig.check = { row: "rex", equals: "b2.passiu.result", message: t("El resultat de la PiG no coincideix amb el «Resultat de l’exercici» del balanç.", "El resultado de la PyG no coincide con el «Resultado del ejercicio» del balance.") };

  const warn = unmapped(L, N);
  const warnBlock: Block[] = warn.length
    ? [{ t: "p", style: "muted", text: `⚠ ${t("Comptes amb saldo que no estan classificats en cap línia (revisar o ajustar a mà)", "Cuentas con saldo que no están clasificadas en ninguna línea (revisar o ajustar a mano)")}: ${warn.join(" · ")}` }]
    : [];
  const legis: Block[] = [{ t: "h", text: t("Legislació aplicable", "Legislación aplicable") }, { t: "bullets", items: LEGISLACIO.map(([ca, es]) => t(ca, es)) }];

  return [
    { key: "b2", number: "805-B2", title: t("Balanç", "Balance"), blocks: [...header(t("2. Balanç (abreujat)", "2. Balance (abreviado)")), actiu, passiu, ...warnBlock, ...legis] },
    { key: "b1", number: "805-B1", title: t("Compte de pèrdues i guanys", "Cuenta de pérdidas y ganancias"), blocks: [...header(t("2. Compte de pèrdues i guanys (abreujat)", "2. Cuenta de pérdidas y ganancias (abreviada)")), pig, ...warnBlock, ...legis] },
  ];
}
