/*
 * Definición de la Memòria abreujada (model 805-B3, Govern d'Andorra), en catalán y castellano.
 * Plantilla: Memòria.docx. Mapeo de cuentas: columna A de Notes_memòria.xlsm y,
 * para subcuentas de amortización/deterioro, Nova CCAA i memoria abreujat 2025.xlsx.
 *
 * buildMemoria() genera el documento con los importes calculados desde BC.
 */
import type { Lang } from "@/lib/i18n";
import { splitAddress } from "./adreca";
import { buildEstats } from "./estats";
import type { Ledger } from "./ledger";
import { EMPRESARIS_SEGS, SOCIETATS, type Seg } from "./nota4-text";
import { toBody } from "./sections";
import type { Block, Cell, Col, MemoriaDoc, Note, Row, SectionsBlock, TableBlock } from "./types";

export type CompanyInfoLite = { name: string; nrt: string; email: string; phone: string; address: string; address2: string; city: string; postalCode?: string; state?: string; registrationNo?: string; activity?: string; contactPerson?: string; fullError?: string };

/** Valores de relleno de BC (solo X, ceros o guiones, p. ej. "XXXXXX" o "X-000000-X") se tratan como vacíos. */
/** Parroquia a partir del código postal de Andorra (AD100 Canillo … AD700 Escaldes-Engordany). */
const PARROQUIES = ["", "Canillo", "Encamp", "Ordino", "La Massana", "Andorra la Vella", "Sant Julià de Lòria", "Escaldes-Engordany"];
export const parroquiaFromPostal = (cp?: string) => PARROQUIES[Number(cp?.trim().toUpperCase().match(/^AD ?([1-7])\d\d$/)?.[1] ?? 0)];

const clean = (v?: string) => (v && !/^[X0\s.-]*$/i.test(v.trim()) ? v.trim() : "");

const MONTHS_CA = ["gener", "febrer", "març", "abril", "maig", "juny", "juliol", "agost", "setembre", "octubre", "novembre", "desembre"];
const MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** Fecha de hoy (hora de Andorra) en texto: "13 de novembre de 2026" / "13 de noviembre de 2026". */
function todayText(t: Ctx["t"]): string {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Andorra" }).format(new Date()).split("-").map(Number);
  const ca = MONTHS_CA[m - 1];
  return t(`${d} ${/^[aeiou]/.test(ca) ? "d’" : "de "}${ca} de ${y}`, `${d} de ${MONTHS_ES[m - 1]} de ${y}`);
}

/** t(ca, es): texto en el idioma de la memoria. */
type Ctx = { L: Ledger; N: number; info: CompanyInfoLite; t: (ca: string, es: string) => string };

const accTxt = (acc: string[]) => acc.filter((a) => !a.startsWith("!")).join(", ");
const money = (key: string, label: string): Col => ({ key, label });
const yearCols = (c: Ctx): Col[] => [money("n", c.t("Exercici N", "Ejercicio N")), money("n1", c.t("Exercici N-1", "Ejercicio N-1"))];
const totalRow = (rows: Row[], label: string): Row => ({
  key: "total",
  label,
  style: "total",
  sumOf: rows.filter((r) => !r.style || r.style === "indent").map((r) => r.key),
});
const totN = (c: Ctx, n1 = false) => (n1 ? c.t("Total exercici N-1", "Total ejercicio N-1") : c.t("Total exercici N", "Total ejercicio N"));

/** Descripción del cálculo de una celda a partir de las cuentas (para el modo «origen de les dades»). */
type How = "bal" | "chg" | "pos" | "neg" | "chgNeg";
const howTxt = (c: Ctx, h: How | undefined, y: number): string => {
  switch (h ?? "bal") {
    case "chg":
      return c.t(`Moviment de l’exercici ${y} (sense obertura ni regularització)`, `Movimiento del ejercicio ${y} (sin apertura ni regularización)`);
    case "chgNeg":
      return c.t(`Moviment de l’exercici ${y}, amb el signe canviat`, `Movimiento del ejercicio ${y}, con el signo cambiado`);
    case "pos":
      return c.t(`Saldos deutors al 31/12/${y}, compte a compte`, `Saldos deudores a 31/12/${y}, cuenta a cuenta`);
    case "neg":
      return c.t(`Saldos creditors al 31/12/${y}, compte a compte`, `Saldos acreedores a 31/12/${y}, cuenta a cuenta`);
    default:
      return c.t(`Saldo al 31/12/${y}`, `Saldo a 31/12/${y}`);
  }
};
/** Cálculo de cada columna de las tablas de movimientos. */
const movHow = (c: Ctx, kind: MovKind, y: number): Record<"ini" | "ent" | "sor" | "tra", string> => ({
  ini: c.t(`Saldo a l’1/1/${y} (assentament d’obertura)`, `Saldo a 1/1/${y} (asiento de apertura)`),
  ent:
    kind === "brut"
      ? c.t(`Càrrecs (deure) de l’exercici ${y}, sense traspassos`, `Cargos (debe) del ejercicio ${y}, sin traspasos`)
      : kind === "amort"
        ? c.t(`Dotacions de l’exercici ${y}: abonaments (haver)`, `Dotaciones del ejercicio ${y}: abonos (haber)`)
        : c.t(`Deterioraments de l’exercici ${y}: abonaments (haver)`, `Deterioros del ejercicio ${y}: abonos (haber)`),
  sor:
    kind === "brut"
      ? c.t(`Abonaments (haver) de l’exercici ${y}, sense traspassos`, `Abonos (haber) del ejercicio ${y}, sin traspasos`)
      : kind === "amort"
        ? c.t(`Baixes de l’exercici ${y}: càrrecs (deure)`, `Bajas del ejercicio ${y}: cargos (debe)`)
        : c.t(`Reversions de l’exercici ${y}: càrrecs (deure)`, `Reversiones del ejercicio ${y}: cargos (debe)`),
  tra: c.t(`Traspassos de l’exercici ${y}: assentaments que només mouen comptes d’aquest tipus i sumen zero`, `Traspasos del ejercicio ${y}: asientos que solo mueven cuentas de este tipo y suman cero`),
});

/* ------------------------------------------------------------------ */
/* Tablas de movimientos (notas 5, 6, 7 y 13)                          */
/* ------------------------------------------------------------------ */

type MovKind = "brut" | "amort" | "deter";
const movLabels = (c: Ctx): Record<MovKind | "net", string[]> => ({
  brut: [c.t("Valor brut inicial", "Valor bruto inicial"), c.t("Entrades", "Entradas"), c.t("Sortides", "Salidas"), c.t("Traspassos entre comptes", "Traspasos entre cuentas"), c.t("Valor brut final", "Valor bruto final")],
  amort: [c.t("Amortització acumulada inicial", "Amortización acumulada inicial"), c.t("Dotació de l’exercici", "Dotación del ejercicio"), c.t("Sortides", "Salidas"), c.t("Traspassos entre comptes", "Traspasos entre cuentas"), c.t("Amortització acumulada final", "Amortización acumulada final")],
  deter: [c.t("Deteriorament inicial", "Deterioro inicial"), c.t("Deteriorament de l’exercici", "Deterioro del ejercicio"), c.t("Reversions", "Reversiones"), c.t("Traspassos entre comptes", "Traspasos entre cuentas"), c.t("Deteriorament final", "Deterioro final")],
  net: [c.t("Valor net inicial", "Valor neto inicial"), c.t("Entrades", "Entradas"), c.t("Sortides", "Salidas"), c.t("Traspassos entre comptes", "Traspasos entre cuentas"), c.t("Valor net final", "Valor neto final")],
});
const movCols = (c: Ctx, k: MovKind | "net"): Col[] => {
  const l = movLabels(c)[k];
  return [money("ini", l[0]), money("ent", l[1]), money("sor", l[2]), money("tra", l[3]), { key: "fin", label: l[4], sumOf: ["ini", "ent", "sor", "tra"] }];
};
const SCOPE: Record<MovKind, string[]> = { brut: ["20", "21", "22", "23"], amort: ["28"], deter: ["29"] };

type MovRowDef = { key: string; label: string; brut: string[]; amort: string[]; deter: string[] };

function movTable(c: Ctx, id: string, title: string, kind: MovKind, y: number, defs: MovRowDef[], totalLabel: string): TableBlock {
  const rows: Row[] = defs.map((d): Row => {
    const acc = d[kind];
    if (!acc.length) return { key: d.key, label: d.label, cells: {} };
    const m = c.L.mov(acc, y, SCOPE[kind], kind === "brut" ? {} : { charge: kind === "amort" ? ["68"] : ["69"], reversal: ["79"] });
    // brut: entrades = debe, sortides = haber. amort/deter: dotació = haber, sortides/reversions = debe.
    const [ent, sor] = kind === "brut" ? [m.deb, m.cre] : [m.cre, m.deb];
    const src = accTxt(acc);
    const h = movHow(c, kind, y);
    return { key: d.key, label: d.label, src, cells: { ini: { v: m.ini, src, how: h.ini }, ent: { v: ent, src, how: h.ent }, sor: { v: sor, src, how: h.sor }, tra: { v: m.tra, src, how: h.tra } } };
  });
  return { t: "table", id, title, cols: movCols(c, kind), rows: [...rows, totalRow(rows, totalLabel)] };
}

function movSection(c: Ctx, note: string, num: string, defs: MovRowDef[]): Block[] {
  const out: Block[] = [];
  const parts: [MovKind | "net", string][] = [
    ["brut", c.t("Actiu (valor brut)", "Activo (valor bruto)")],
    ["amort", c.t("Actiu (amortització)", "Activo (amortización)")],
    ["deter", c.t("Actiu (deteriorament)", "Activo (deterioro)")],
    ["net", c.t("Actiu (valor net)", "Activo (valor neto)")],
  ];
  [c.N, c.N - 1].forEach((y, yi) => {
    const tag = yi === 0 ? "n" : "n1";
    const totalLabel = totN(c, yi === 1);
    parts.forEach(([k, label], i) => {
      const id = `${note}.${k}.${tag}`;
      const title = `${num}.${yi * 4 + i + 1}. ${label}`;
      if (k === "net") {
        const rows: Row[] = defs.map((d) => ({ key: d.key, label: d.label }));
        out.push({ t: "table", id, title, cols: movCols(c, "net"), rows: [...rows, totalRow(rows, totalLabel)], derive: ["brut", "amort", "deter"].map((x) => `${note}.${x}.${tag}`) });
      } else out.push(movTable(c, id, title, k, y, defs, totalLabel));
    });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Tablas de saldos                                                    */
/* ------------------------------------------------------------------ */

type YRow = { key: string; label: string; acc?: string[]; sign?: 1 | -1; how?: "bal" | "chg" | "pos" | "neg"; style?: Row["style"]; sumOf?: string[] };

function yearTable(c: Ctx, id: string, title: string, defs: YRow[], opts: { total?: string | false } = {}): TableBlock {
  const cols = yearCols(c);
  const rows: Row[] = defs.map((d) => {
    if (!d.acc) return { key: d.key, label: d.label, style: d.style, sumOf: d.sumOf };
    const sign = d.sign ?? 1;
    const src = accTxt(d.acc);
    const val = (y: number) => {
      const v = d.how === "chg" ? c.L.chg(d.acc!, y) : d.how === "pos" ? c.L.balOneSide(d.acc!, y, 1) : d.how === "neg" ? c.L.balOneSide(d.acc!, y, -1) : c.L.bal(d.acc!, y);
      return Math.round(v * sign * 100) / 100;
    };
    const cells: Record<string, Cell> = { n: { v: val(c.N), src, how: howTxt(c, d.how, c.N) }, n1: { v: val(c.N - 1), src, how: howTxt(c, d.how, c.N - 1) } };
    return { key: d.key, label: d.label, style: d.style, src, cells };
  });
  if (opts.total !== false) rows.push(totalRow(rows, opts.total ?? "Total"));
  return { t: "table", id, title, cols, rows };
}

/** Tabla con una columna de destino por fila (nota 8). */
type ColRow = { key: string; label: string; acc?: string[]; col?: string; how?: "bal" | "pos" | "chgNeg"; style?: Row["style"]; sumOf?: string[] };
function colTable(c: Ctx, id: string, title: string, cols: Col[], y: number, defs: ColRow[], totalLabel: string): TableBlock {
  const rows: Row[] = defs.map((d) => {
    if (!d.acc || !d.col) return { key: d.key, label: d.label, style: d.style, sumOf: d.sumOf, cells: {} };
    const src = accTxt(d.acc);
    const v = d.how === "pos" ? c.L.balOneSide(d.acc, y, 1) : d.how === "chgNeg" ? -c.L.chg(d.acc, y) : c.L.bal(d.acc, y);
    return { key: d.key, label: d.label, style: d.style, src, cells: { [d.col]: { v: Math.round(v * 100) / 100, src, how: howTxt(c, d.how, y) } } };
  });
  rows.push({ key: "total", label: totalLabel, style: "total", sumOf: defs.filter((d) => d.style === "subtotal").map((d) => d.key) });
  return { t: "table", id, title, cols, rows };
}

/** Tabla manual (con filas fijas o añadibles). */
function manualTable(id: string, title: string, cols: Col[], labels: string[] = [], opts: { addRows?: boolean; total?: boolean } = {}): TableBlock {
  const rows: Row[] = labels.map((label, i) => ({ key: `r${i + 1}`, label, manual: true, labelInput: !label }));
  if (opts.total) rows.push({ key: "total", label: "Total", style: "total", sumOf: rows.map((r) => r.key) });
  return { t: "table", id, title, cols, rows, addRows: opts.addRows, totalRow: opts.total ? "total" : undefined };
}

const OBS = (c: Ctx) => c.t("Observacions:", "Observaciones:");
const IF_YES = (c: Ctx) => c.t("En cas afirmatiu, criteris seguits en el registre:", "En caso afirmativo, criterios seguidos en el registro:");

/* ------------------------------------------------------------------ */
/* Notas                                                               */
/* ------------------------------------------------------------------ */

function nota1(c: Ctx): Note {
  const i = c.info;
  const adr = splitAddress(clean(i.address));
  const adrSrc = c.t("Address (separat en carrer, número, escala, pis i porta)", "Address (separado en calle, número, escalera, piso y puerta)");
  // BC no deja leer la ficha completa (normalmente 403 por permisos): se avisa en pantalla (no sale en el PDF).
  const noAccess = i.fullError ? c.t(" · BC no permet llegir aquest camp (vegeu l’avís de la nota 1)", " · BC no permite leer este campo (ver el aviso de la nota 1)") : "";
  const noAccessWarn: Block[] = i.fullError
    ? [{
        t: "p", style: "muted",
        text: c.t(
          `⚠ Business Central no deixa llegir la fitxa completa de l’empresa (Company Information), així que la persona de contacte (1.1.5), l’objecte social (1.1.6) i el número de registre (1.1.8) no es poden omplir des de BC. Si és un error de permisos, cal donar a l’aplicació de la plataforma (Aplicacions de Microsoft Entra a BC) permís de lectura sobre la taula indicada. Resposta de BC: ${i.fullError.slice(0, 220)}`,
          `⚠ Business Central no deja leer la ficha completa de la empresa (Company Information), así que la persona de contacto (1.1.5), el objeto social (1.1.6) y el número de registro (1.1.8) no se pueden rellenar desde BC. Si es un error de permisos, hay que dar a la aplicación de la plataforma (Aplicaciones de Microsoft Entra en BC) permiso de lectura sobre la tabla indicada. Respuesta de BC: ${i.fullError.slice(0, 220)}`,
        ),
      }]
    : [];
  return {
    num: 1,
    title: c.t("Dades de l’obligat tributari", "Datos del obligado tributario"),
    blocks: [
      ...noAccessWarn,
      { t: "h", text: c.t("1.1. Empresa dipositària dels comptes", "1.1. Empresa depositaria de las cuentas") },
      {
        t: "fields",
        items: [
          { id: "n1.nom", label: c.t("1.1.1. Nom o raó social", "1.1.1. Nombre o razón social"), def: i.name, src: "Name" },
          { id: "n1.nrt", label: "1.1.2. NRT", def: clean(i.nrt), src: "VAT Registration No." },
          { id: "n1.email", label: c.t("1.1.3. Adreça electrònica", "1.1.3. Correo electrónico"), def: clean(i.email), src: "E-Mail" },
          { id: "n1.tel", label: c.t("1.1.4. Tel. fix/mòbil", "1.1.4. Tel. fijo/móvil"), def: clean(i.phone), src: "Phone No." },
          { id: "n1.contacte", label: c.t("1.1.5. Persona de contacte", "1.1.5. Persona de contacto"), def: clean(i.contactPerson), src: `Contact Person${noAccess}` },
          { id: "n1.objecte", label: c.t("1.1.6. Objecte social i descripció de l’activitat", "1.1.6. Objeto social y descripción de la actividad"), def: clean(i.activity), src: `Industrial Classification + CNAE Description${noAccess}`, wide: true, multiline: true },
        ],
      },
      {
        t: "fields",
        title: c.t("1.1.7. Domicili social (pot coincidir o no amb el domicili fiscal)", "1.1.7. Domicilio social (puede coincidir o no con el domicilio fiscal)"),
        items: [
          { id: "n1.parroquia", label: c.t("Parròquia", "Parroquia"), def: clean(i.state) || parroquiaFromPostal(i.postalCode), src: c.t("County (si és buit, segons el codi postal)", "County (si está vacío, según el código postal)") },
          { id: "n1.poblacio", label: c.t("Població", "Población"), def: clean(i.city), src: "City" },
          { id: "n1.carrer", label: c.t("Carrer", "Calle"), def: adr.carrer, src: adrSrc, wide: true },
          { id: "n1.num", label: c.t("Núm", "Núm"), def: adr.num, src: adrSrc },
          { id: "n1.esc", label: c.t("Esc", "Esc"), def: adr.esc, src: adrSrc },
          { id: "n1.pis", label: c.t("Pis", "Piso"), def: adr.pis, src: adrSrc },
          { id: "n1.porta", label: c.t("Porta", "Puerta"), def: adr.porta, src: adrSrc },
          { id: "n1.complement", label: c.t("Complement adreça", "Complemento dirección"), def: [adr.resta, clean(i.address2)].filter(Boolean).join(", "), src: c.t("Resta d’Address (edifici, bloc, local…) + Address 2", "Resto de Address (edificio, bloque, local…) + Address 2"), wide: true },
        ],
      },
      { t: "fields", title: c.t("1.1.8. Dades registrals", "1.1.8. Datos registrales"), items: [{ id: "n1.registre", label: c.t("Número de registre", "Número de registro"), def: clean(i.registrationNo), src: `Registration No.${noAccess}` }, { id: "n1.dataregistre", label: c.t("Data de registre", "Fecha de registro") }] },
      manualTable("n1.comercos", c.t("1.1.9. Comerços · Número", "1.1.9. Comercios · Número"), [{ key: "den", label: c.t("Denominació", "Denominación"), kind: "text" }, { key: "act", label: c.t("Activitat", "Actividad"), kind: "text" }], [], { addRows: true }),
      { t: "h", text: c.t("1.2. Exercici comptable (dia / mes / any)", "1.2. Ejercicio contable (día / mes / año)") },
      { t: "p", text: c.t("Data inici de l’exercici: 01 / 01 / {N}      Data fi de l’exercici: 31 / 12 / {N}", "Fecha inicio del ejercicio: 01 / 01 / {N}      Fecha fin del ejercicio: 31 / 12 / {N}") },
    ],
  };
}

function nota2(c: Ctx): Note {
  return {
    num: 2,
    title: c.t("Bases de presentació", "Bases de presentación"),
    blocks: [
      { t: "h", text: c.t("2.1. Imatge fidel", "2.1. Imagen fiel") },
      {
        t: "yesno", id: "n2.imatge", num: "2.1.1.",
        label: c.t(
          "Els comptes anuals adjunts es presenten d’acord amb els principis i normes comptables amb l’objectiu de mostrar la imatge fidel del patrimoni, de la situació financera, i dels resultats de les seves operacions corresponents a l’exercici econòmic.",
          "Las cuentas anuales adjuntas se presentan de acuerdo con los principios y normas contables con el objetivo de mostrar la imagen fiel del patrimonio, de la situación financiera y de los resultados de sus operaciones correspondientes al ejercicio económico.",
        ),
        // Texto genérico de la plantilla Memòria.docx (editable).
        detail: {
          id: "n2.imatge.obs", label: OBS(c),
          def: c.t(
            "La societat ha formulat els presents comptes anuals abreujats seguint l’aplicació dels principis comptables obligatoris previstos a la Llei 30/2007, del 20 de desembre de la comptabilitat dels empresaris, modificada per la Llei 8/2010, del 22 d’abril i per la Llei 26/2011, del 29 de desembre, i per la Llei 37/2021 del 16 de desembre i pel Decret 479/2025 del 23 de desembre, pel qual s’aprova la modificació del Pla general de comptabilitat, i els indicats en la nota 4 dels presents comptes anuals.",
            "La sociedad ha formulado las presentes cuentas anuales abreviadas siguiendo la aplicación de los principios contables obligatorios previstos en la Ley 30/2007, de 20 de diciembre, de la contabilidad de los empresarios, modificada por la Ley 8/2010, de 22 de abril, por la Ley 26/2011, de 29 de diciembre, y por la Ley 37/2021, de 16 de diciembre, y por el Decreto 479/2025, de 23 de diciembre, por el que se aprueba la modificación del Plan general de contabilidad, y los indicados en la nota 4 de las presentes cuentas anuales.",
          ),
        },
      },
      { t: "yesno", id: "n2.funcionament", num: "2.1.2.", label: c.t("L’empresa és considerada com empresa en funcionament.", "La empresa es considerada como empresa en funcionamiento."), detail: { id: "n2.funcionament.obs", label: c.t("Hipòtesis alternatives sobre les que s’han elaborat els comptes:", "Hipótesis alternativas sobre las que se han elaborado las cuentas:") } },
      { t: "yesno", id: "n2.principis", num: "2.1.3.", label: c.t("L’empresa ha aplicat els principis comptables generalment acceptats.", "La empresa ha aplicado los principios contables generalmente aceptados."), detail: { id: "n2.principis.obs", label: c.t("Raons excepcionals que justifiquen la falta d’aplicació d’un principi comptable:", "Razones excepcionales que justifican la falta de aplicación de un principio contable:") } },
      { t: "yesno", id: "n2.canvis", num: "2.1.4.", label: c.t("Durant el present exercici s’han realitzat canvis en els criteris comptables.", "Durante el presente ejercicio se han realizado cambios en los criterios contables."), detail: { id: "n2.canvis.obs", label: c.t("Informacions complementàries:", "Informaciones complementarias:") } },
      { t: "yesno", id: "n2.errors", num: "2.1.5.", label: c.t("Durant el present exercici s’han realitzat ajustaments per correccions d’errors.", "Durante el presente ejercicio se han realizado ajustes por correcciones de errores."), detail: { id: "n2.errors.obs", label: c.t("Explicació detallada de la naturalesa dels ajustaments, raons i imports comparatius:", "Explicación detallada de la naturaleza de los ajustes, razones e importes comparativos:") } },
    ],
  };
}

function nota3(c: Ctx): Note {
  const { L, N } = c;
  const cols: Col[] = [money("prop", c.t("Proposta any en curs · Import", "Propuesta año en curso · Importe")), money("aprov", c.t("Aprovació any anterior · Import", "Aprobación año anterior · Importe"))];
  const resN = L.res(N), resN1 = L.res(N - 1);
  const base: Row[] = [
    { key: "r129", label: c.t("De resultat de l’exercici", "Del resultado del ejercicio"), src: "129", cells: { prop: { v: resN, src: c.t("Resultat exercici N", "Resultado ejercicio N") }, aprov: { v: resN1, src: c.t("Resultat exercici N-1", "Resultado ejercicio N-1") } } },
    { key: "r120", label: c.t("De romanent", "Del remanente"), src: "120", manual: true },
    { key: "r114", label: c.t("De reserves voluntàries", "De reservas voluntarias"), src: "114", manual: true },
    { key: "r119", label: c.t("Altres reserves de lliure disposició", "Otras reservas de libre disposición"), src: "119", manual: true },
    { key: "rde", label: "De ...", labelInput: true, manual: true },
  ];
  const aplDefs: [string, string, string][] = [
    ["a112", c.t("A reserva legal", "A reserva legal"), "112"],
    ["a113", c.t("A reserves estatutàries", "A reservas estatutarias"), "113"],
    ["a114", c.t("A reserves voluntàries", "A reservas voluntarias"), "114"],
    ["a557", c.t("A dividends a compte", "A dividendos a cuenta"), "557"],
    ["a526", c.t("A dividends", "A dividendos"), "526"],
    ["a120", c.t("A romanent", "A remanente"), "120"],
    ["a121", c.t("A resultats negatius d’exercicis anteriors", "A resultados negativos de ejercicios anteriores"), "121"],
  ];
  const apl: Row[] = aplDefs.map(([key, label, acc]) => ({
    key, label, src: acc,
    cells: {
      // Proposta: si hi ha pèrdues, per defecte a resultats negatius; si hi ha beneficis s'ha de distribuir a mà.
      prop: { v: key === "a121" && resN < 0 ? resN : 0, src: c.t("Proposta (editable)", "Propuesta (editable)") },
      aprov: { v: L.applied([acc], N), src: c.t(`${acc}: aplicació durant ${N} del resultat ${N - 1}`, `${acc}: aplicación durante ${N} del resultado ${N - 1}`) },
    },
  }));
  apl.push({ key: "titular", label: c.t("A Titular de l’Explotació", "A Titular de la Explotación"), manual: true });
  return {
    num: 3,
    title: c.t("Distribució de resultats", "Distribución de resultados"),
    blocks: [
      { t: "table", id: "n3.base", title: c.t("3.1. Base d’aplicació", "3.1. Base de reparto"), cols, rows: [...base, { key: "total", label: c.t("Total base d’aplicació", "Total base de reparto"), style: "total", sumOf: base.map((r) => r.key) }] },
      { t: "table", id: "n3.apl", title: c.t("3.2. Aplicació", "3.2. Aplicación"), cols, rows: [...apl, { key: "total", label: c.t("Total aplicació", "Total aplicación"), style: "total", sumOf: apl.map((r) => r.key) }], check: { row: "total", equals: "n3.base.total", message: c.t("El total aplicació no coincideix amb la base d’aplicació", "El total de la aplicación no coincide con la base de reparto") } },
      { t: "yesno", id: "n3.dividends", num: "3.3.", label: c.t("S’han distribuït dividends a compte durant l’exercici", "Se han distribuido dividendos a cuenta durante el ejercicio"), amount: { id: "n3.dividends.import", label: c.t("Import", "Importe") } },
      { t: "yesno", id: "n3.limitacions", num: "3.4.", label: c.t("Hi ha limitacions a la distribució de dividends.", "Hay limitaciones a la distribución de dividendos."), detail: { id: "n3.limitacions.obs", label: OBS(c) } },
    ],
  };
}

function nota4(c: Ctx): Note {
  // Texto de las plantillas «Societats» (la primera, por defecto) y «Empresaris»: nota4-text.ts.
  const toItems = (segs: Seg[]): SectionsBlock["items"] => {
    const blocks: Block[] = segs.map((s): Block => {
      if (s[0] === "static")
        return { t: "static", head: ["", c.t("Anys vida útil estimada", "Años de vida útil estimada")], rows: s[1].map(([ca, es, v]) => [c.t(ca, es), v === "*" ? c.t("Segons criteri adoptat i normativa apicable", "Según criterio adoptado y normativa aplicable") : v]) };
      if (s[0] === "bullets" || s[0] === "numbered") return { t: s[0], items: s[1].map(([ca, es]) => c.t(ca, es)) };
      const [, ca, es] = s as ["h" | "p" | "i" | "b", string, string];
      const text = c.t(ca, es);
      return s[0] === "h" ? { t: "h", text } : s[0] === "i" ? { t: "p", text, style: "italic" } : s[0] === "b" ? { t: "p", text, style: "bold" } : { t: "p", text };
    });
    // Cada apartado (4.1, 4.2…) es una sección que se puede editar u omitir; los números se recalculan.
    // La clave de la sección es su número original (s1, s2…), estable aunque se omitan otras.
    const items: SectionsBlock["items"] = [{ key: "intro", title: "", body: "" }];
    const parts: Parameters<typeof toBody>[0][] = [[]];
    for (const b of blocks) {
      if (b.t === "h") {
        const m = b.text.match(/^4\.(\d+)\.\s*(.*)$/)!;
        items.push({ key: `s${m[1]}`, title: m[2], body: "" });
        parts.push([]);
      } else parts[parts.length - 1].push(b as Parameters<typeof toBody>[0][number]);
    }
    items.forEach((it, i) => (it.body = toBody(parts[i])));
    return items;
  };
  const items = toItems(SOCIETATS);
  const templates = [
    { key: "societats", label: c.t("Societats", "Sociedades"), items },
    { key: "empresaris", label: c.t("Empresaris", "Empresarios"), items: toItems(EMPRESARIS_SEGS) },
  ];
  return { num: 4, title: c.t("Normes de registre i valoració", "Normas de registro y valoración"), blocks: [{ t: "sections", id: "n4", note: 4, items, templates }] };
}

/** Subcuentas NAC (0xx) y EST (1xx) del plan de cuentas de 9 dígitos. */
const sub = (base: string, ...n: string[]) => n.flatMap((x) => [`${base}0${x}`, `${base}1${x}`]);

function nota5(c: Ctx): Note {
  const rows: MovRowDef[] = [
    { key: "est", label: c.t("Despeses d’establiment", "Gastos de establecimiento"), brut: ["200"], amort: sub("280000", "00"), deter: sub("290000", "00") },
    { key: "inv", label: c.t("Investigació i desenvolupament", "Investigación y desarrollo"), brut: ["201", "202"], amort: sub("280000", "01", "02"), deter: sub("290000", "01", "02") },
    { key: "con", label: c.t("Concessions", "Concesiones"), brut: ["203"], amort: sub("280000", "03"), deter: sub("290000", "03") },
    { key: "pro", label: c.t("Propietat industrial", "Propiedad industrial"), brut: ["204"], amort: sub("280000", "04"), deter: sub("290000", "04") },
    { key: "fon", label: c.t("Fons de comerç", "Fondo de comercio"), brut: ["205"], amort: sub("280000", "05"), deter: sub("290000", "05") },
    { key: "dre", label: c.t("Drets de traspàs", "Derechos de traspaso"), brut: ["206"], amort: sub("280000", "06"), deter: sub("290000", "06") },
    { key: "prg", label: c.t("Programes informàtics", "Aplicaciones informáticas"), brut: ["207"], amort: sub("280000", "07"), deter: sub("290000", "07") },
    { key: "alt", label: c.t("Altre immobilitzat intangible", "Otro inmovilizado intangible"), brut: ["208", "209"], amort: sub("280000", "08"), deter: sub("290000", "08") },
  ];
  return { num: 5, title: c.t("Immobilitzat intangible", "Inmovilizado intangible"), blocks: [{ t: "h", text: c.t("5.1. Moviments de l’exercici", "5.1. Movimientos del ejercicio") }, ...movSection(c, "n5", "5.1", rows)] };
}

function nota6(c: Ctx): Note {
  const r = (key: string, label: string, brut: string[], n: string): MovRowDef => ({ key, label, brut, amort: sub("281000", n), deter: sub("291000", n) });
  const rows: MovRowDef[] = [
    { key: "ter", label: c.t("Terrenys", "Terrenos"), brut: ["210"], amort: [], deter: sub("291000", "00") },
    r("con", c.t("Construccions", "Construcciones"), ["211"], "01"),
    r("ins", c.t("Instal·lacions tècniques", "Instalaciones técnicas"), ["212"], "02"),
    r("maq", c.t("Maquinària", "Maquinaria"), ["213"], "03"),
    r("uti", c.t("Utillatge", "Utillaje"), ["214"], "04"),
    r("ain", c.t("Altres instal·lacions", "Otras instalaciones"), ["215"], "05"),
    r("mob", c.t("Mobiliari", "Mobiliario"), ["216"], "06"),
    r("epi", c.t("Equips per a processos d’informació", "Equipos para procesos de información"), ["217"], "07"),
    r("tra", c.t("Elements de transport", "Elementos de transporte"), ["218"], "08"),
    r("alt", c.t("Altre immobilitzat", "Otro inmovilizado"), ["219"], "09"),
    { key: "cur", label: c.t("Immobilitzacions en curs", "Inmovilizado en curso"), brut: ["230", "231", "232", "233", "237", "238", "239"], amort: [], deter: [] },
  ];
  return { num: 6, title: c.t("Immobilitzat tangible", "Inmovilizado material"), blocks: [{ t: "h", text: c.t("6.1. Moviments de l’exercici", "6.1. Movimientos del ejercicio") }, ...movSection(c, "n6", "6.1", rows)] };
}

function nota7(c: Ctx): Note {
  const rows: MovRowDef[] = [
    { key: "ter", label: c.t("Terrenys", "Terrenos"), brut: ["220"], amort: [], deter: sub("292000", "00") },
    { key: "con", label: c.t("Construccions", "Construcciones"), brut: ["221"], amort: sub("282000", "01"), deter: sub("292000", "01") },
    // Fila del model oficial (805-B3) sense comptes associats: per a reclassificacions manuals (p. ex. bestretes 239).
    { key: "alt", label: c.t("Altre immobilitzat", "Otro inmovilizado"), brut: [], amort: [], deter: [] },
  ];
  // 7.2.1: si l'empresa té inversions immobiliàries, per defecte ingressos = xifra de negoci (70)
  // i despeses = despeses d'explotació sense amortitzacions (62, tributs 631-639, personal 64).
  const valoracio = manualTable("n7.valoracio", c.t("7.2.1. Inversions immobiliàries", "7.2.1. Inversiones inmobiliarias"), [money("ing", c.t("Ingressos reconeguts en l’exercici", "Ingresos reconocidos en el ejercicio")), money("desp", c.t("Despeses reconegudes en l’exercici", "Gastos reconocidos en el ejercicio"))], [c.t("Inversions immobiliàries", "Inversiones inmobiliarias")], { addRows: true, total: true });
  if (c.L.bal(["22"], c.N) !== 0) {
    const desp = ["62", "631", "634", "636", "639", "64"];
    valoracio.rows[0] = {
      ...valoracio.rows[0], manual: false, src: "70 / 62, 631-639, 64",
      cells: { ing: { v: -c.L.chg(["70"], c.N), src: "70" }, desp: { v: -c.L.chg(desp, c.N), src: desp.join(", ") } },
    };
  }
  return {
    num: 7,
    title: c.t("Inversions immobiliàries", "Inversiones inmobiliarias"),
    blocks: [{ t: "h", text: c.t("7.1. Moviments de l’exercici", "7.1. Movimientos del ejercicio") }, ...movSection(c, "n7", "7.1", rows), { t: "h", text: c.t("7.2. Valoració d’actius", "7.2. Valoración de activos") }, valoracio],
  };
}

function nota8(c: Ctx): Note {
  const { N } = c;
  const L = {
    nc: c.t("Instruments financers no corrents", "Instrumentos financieros no corrientes"),
    cur: c.t("Instruments financers corrents", "Instrumentos financieros corrientes"),
    pat: c.t("Instruments de patrimoni", "Instrumentos de patrimonio"),
    cre: c.t("Crèdits i comptes a cobrar", "Créditos y cuentas a cobrar"),
    alt: c.t("Altres actius", "Otros activos"),
    fons: c.t("Fons d’inversió", "Fondos de inversión"),
    deute: c.t("Valors representatius de deute", "Valores representativos de deuda"),
    com: c.t("Crèdits comercials", "Créditos comerciales"),
    der: c.t("Derivats", "Derivados"),
    efec: c.t("Efectiu i actius equivalents", "Efectivo y activos equivalentes"),
  };
  const catCols: Col[] = [money("cost", c.t("Actius a cost", "Activos a coste")), money("costam", c.t("Actius a cost amortitzat", "Activos a coste amortizado")), money("neg", c.t("Actius de negociació", "Activos de negociación"))];
  const cat: ColRow[] = [
    { key: "nc", label: L.nc, style: "subtotal", sumOf: ["nc_pat", "nc_cre", "nc_alt"] },
    { key: "nc_pat", label: L.pat, acc: ["240", "250", "293", "296"], col: "cost", style: "indent" },
    { key: "nc_cre", label: L.cre, acc: ["241", "242", "251", "252", "253", "254", "294", "295", "297", "298"], col: "costam", style: "indent" },
    { key: "nc_alt", label: L.alt, acc: ["258", "260", "265"], col: "costam", style: "indent" },
    { key: "c", label: L.cur, style: "subtotal", sumOf: ["c_pat", "c_cre", "c_alt"] },
    { key: "c_pat", label: L.pat, acc: ["530", "540", "593"], col: "cost", style: "indent" },
    { key: "c_cre", label: L.cre, acc: ["430", "431", "432", "433", "434", "435", "436", "437", "440", "441", "446", "460", "470", "472", "473", "490", "493", "555"], col: "costam", how: "pos", style: "indent" },
    { key: "c_alt", label: L.alt, acc: ["531", "533", "535", "541", "543", "544", "545", "546", "548", "565", "566", "570", "571", "572", "573", "574", "575", "576", "594", "595", "597", "598", "550", "551", "552", "554"], col: "costam", how: "pos", style: "indent" },
  ];
  const detCols: Col[] = [money("cost", c.t("Deteriorament dels actius a cost", "Deterioro de los activos a coste")), money("costam", c.t("Deteriorament dels actius a cost amortitzat", "Deterioro de los activos a coste amortizado"))];
  const det: ColRow[] = [
    { key: "nc", label: L.nc, style: "subtotal", sumOf: ["nc_pat", "nc_cre", "nc_alt"] },
    { key: "nc_pat", label: L.pat, acc: ["696", "796"], col: "cost", how: "chgNeg", style: "indent" },
    { key: "nc_cre", label: L.cre, acc: ["697", "797"], col: "costam", how: "chgNeg", style: "indent" },
    { key: "nc_alt", label: L.alt, style: "indent" },
    { key: "c", label: L.cur, style: "subtotal", sumOf: ["c_pat", "c_cre", "c_alt"] },
    { key: "c_pat", label: L.pat, acc: ["698", "798"], col: "cost", how: "chgNeg", style: "indent" },
    { key: "c_cre", label: L.cre, acc: ["694", "699", "794", "799"], col: "costam", how: "chgNeg", style: "indent" },
    { key: "c_alt", label: L.alt, style: "indent" },
  ];
  const vrCols: Col[] = [money("cot", c.t("Valorats segons cotització", "Valorados según cotización")), money("est", c.t("Valorats per estimació", "Valorados por estimación"))];
  const vr: ColRow[] = [
    { key: "nc", label: L.nc, style: "subtotal", sumOf: ["nc_pat", "nc_fons", "nc_deute", "nc_com", "nc_der", "nc_alt"] },
    { key: "nc_pat", label: L.pat, acc: ["240", "293"], col: "est", style: "indent" },
    { key: "nc_fons", label: L.fons, acc: ["250", "296"], col: "cot", style: "indent" },
    { key: "nc_deute", label: L.deute, acc: ["241", "251", "294", "297"], col: "est", style: "indent" },
    { key: "nc_com", label: L.com, style: "indent" },
    { key: "nc_der", label: L.der, style: "indent" },
    { key: "nc_alt", label: L.alt, acc: ["242", "252", "253", "254", "295", "298", "258", "260", "265"], col: "est", style: "indent" },
    // El model de Govern no té «Altres actius» als corrents: els seus comptes van a «Crèdits comercials».
    { key: "c", label: L.cur, style: "subtotal", sumOf: ["c_pat", "c_fons", "c_deute", "c_com", "c_der", "c_efec"] },
    { key: "c_pat", label: L.pat, acc: ["530", "593"], col: "est", style: "indent" },
    { key: "c_fons", label: L.fons, acc: ["540"], col: "cot", style: "indent" },
    { key: "c_deute", label: L.deute, acc: ["531", "533", "541", "594", "597"], col: "est", style: "indent" },
    { key: "c_com", label: L.com, acc: ["430", "431", "432", "433", "434", "435", "436", "437", "440", "441", "446", "490", "493", "410", "411", "535", "543", "544", "545", "546", "548", "565", "566", "460", "470", "472", "473", "550", "551", "552", "554"], col: "est", how: "pos", style: "indent" },
    { key: "c_der", label: L.der, style: "indent" },
    { key: "c_efec", label: L.efec, acc: ["570", "571", "572", "573", "574", "575", "576"], col: "est", how: "pos", style: "indent" },
  ];
  const grupCols: Col[] = [
    { key: "pais", label: c.t("País de residència", "País de residencia"), kind: "country" },
    { key: "pdir", label: c.t("% participació directa", "% participación directa"), kind: "pct" },
    { key: "pind", label: c.t("% participació indirecta", "% participación indirecta"), kind: "pct" },
    money("cap", c.t("Capital", "Capital")), money("res", c.t("Reserves", "Reservas")), money("rex", c.t("Resultat de l’exercici de la participada", "Resultado del ejercicio de la participada")), money("div", c.t("Dividends", "Dividendos")),
  ];
  const book = c.t("Valor en llibres al tancament", "Valor en libros al cierre");
  const detTitle = c.t("Deteriorament exercici", "Deterioro del ejercicio");
  return {
    num: 8,
    title: c.t("Actius financers", "Activos financieros"),
    blocks: [
      { t: "h", text: c.t("8.1. Estructura i distribució per categories", "8.1. Estructura y distribución por categorías") },
      colTable(c, "n8.cat.n", `8.1.1. ${book}`, catCols, N, cat, totN(c)),
      colTable(c, "n8.cat.n1", `8.1.2. ${book}`, catCols, N - 1, cat, totN(c, true)),
      { t: "h", text: `8.2. ${detTitle}` },
      colTable(c, "n8.det.n", `8.2.1. ${detTitle}`, detCols, N, det, totN(c)),
      colTable(c, "n8.det.n1", `8.2.2. ${detTitle}`, detCols, N - 1, det, totN(c, true)),
      { t: "yesno", id: "n8.percglobal", num: "8.2.3.", label: c.t("L'empresa ha registrat deterioraments que resulten de l'aplicació d'un percentatge global.", "La empresa ha registrado deterioros que resultan de la aplicación de un porcentaje global."), detail: { id: "n8.percglobal.obs", label: IF_YES(c), onlyYes: true } },
      { t: "h", text: c.t("8.3. Empreses del grup, associades i vinculades", "8.3. Empresas del grupo, asociadas y vinculadas") },
      manualTable("n8.grup.n", c.t("8.3.1. Nom o raó social · Exercici N", "8.3.1. Nombre o razón social · Ejercicio N"), grupCols, [], { addRows: true }),
      manualTable("n8.grup.n1", c.t("8.3.2. Nom o raó social · Exercici N-1", "8.3.2. Nombre o razón social · Ejercicio N-1"), grupCols, [], { addRows: true }),
      { t: "h", text: c.t("8.4. Inversions financeres a valor raonable", "8.4. Inversiones financieras a valor razonable") },
      colTable(c, "n8.vr.n", c.t("8.4.1. Actius valorats a preu raonable", "8.4.1. Activos valorados a valor razonable"), vrCols, N, vr, totN(c)),
      {
        t: "yesno", id: "n8.estimacions", num: "8.4.2.",
        label: c.t("L’empresa ha efectuat estimacions per valorar efectuar a preu raonable certs actius.", "La empresa ha efectuado estimaciones para valorar a valor razonable determinados activos."),
        detail: {
          id: "n8.estimacions.obs", onlyYes: true,
          label: c.t("Detallar els principals supòsits en què es basen els models i les técniques de valoració:", "Detallar los principales supuestos en que se basan los modelos y las técnicas de valoración:"),
          // Text genèric demanat per Strategos (editable).
          def: c.t(
            "Aquests actius financers es valoren inicialment pel cost, que equival al valor raonable de la contraprestació lliurada més els costos de transacció que els siguin directament atribuïbles.",
            "Estos activos financieros se valoran inicialmente por el coste, que equivale al valor razonable de la contraprestación entregada más los costes de transacción que les sean directamente atribuibles.",
          ),
        },
      },
    ],
  };
}

function nota9(c: Ctx): Note {
  const k = (ca: string, es: string) => c.t(ca, es);
  return {
    num: 9,
    title: k("Existències", "Existencias"),
    blocks: [
      yearTable(c, "n9.valor", k("9.1. Valor en llibres al tancament", "9.1. Valor en libros al cierre"), [
        { key: "mer", label: k("Mercaderies", "Mercaderías"), acc: ["300", "301"] },
        { key: "mat", label: k("Matèries primes", "Materias primas"), acc: ["310", "311"] },
        { key: "cur", label: k("Productes en curs", "Productos en curso"), acc: ["330", "331"] },
        { key: "aca", label: k("Productes acabats", "Productos terminados"), acc: ["350", "351"] },
        { key: "alt", label: k("Altres", "Otros"), acc: ["320", "321", "322", "325", "326", "327", "328", "340", "341", "360", "361", "365", "366", "368", "369"] },
        { key: "bes", label: k("Bestretes de proveïdors", "Anticipos a proveedores"), acc: ["407"] },
      ]),
      yearTable(c, "n9.correccions", k("9.2. Correccions de valor", "9.2. Correcciones de valor"), [
        { key: "mer", label: k("Mercaderies", "Mercaderías"), acc: ["390"] },
        { key: "mat", label: k("Matèries primes", "Materias primas"), acc: ["391"] },
        { key: "cur", label: k("Productes en curs", "Productos en curso"), acc: ["393"] },
        { key: "aca", label: k("Productes acabats", "Productos terminados"), acc: ["395"] },
        { key: "alt", label: k("Altres", "Otros"), acc: ["392", "394", "396"] },
        // Sin cuenta propia en el plan: se rellena a mano o desde el Excel. El formulario 805-B3 de
        // e-tràmits no tiene esta línea en el 9.2 (solo en el 9.1).
        { key: "bes", label: k("Bestretes de proveïdors", "Anticipos a proveedores") },
      ]),
      { t: "textarea", id: "n9.successos", num: "9.3.", label: k("Successos i circumstàncies que han dut al reconeixement d’aquestes pèrdues o reversions per deteriorament:", "Sucesos y circunstancias que han llevado al reconocimiento de estas pérdidas o reversiones por deterioro:") },
      { t: "yesno", id: "n9.percglobal", num: "9.4.", label: k("L’empresa ha registrat pèrdues per deteriorament basades en un percentatge global.", "La empresa ha registrado pérdidas por deterioro basadas en un porcentaje global."), detail: { id: "n9.percglobal.obs", label: IF_YES(c), onlyYes: true } },
    ],
  };
}

function nota10(c: Ctx): Note {
  const { L, N } = c;
  const own: Col[] = [money("nom", c.t("Valor nominal", "Valor nominal")), money("preu", c.t("Preu mitjà d’adquisició", "Precio medio de adquisición")), money("reserva", c.t("Import de la reserva corresponent", "Importe de la reserva correspondiente"))];
  const nPart = c.t("Nombre de participacions", "Número de participaciones");
  return {
    num: 10,
    title: c.t("Patrimoni net", "Patrimonio neto"),
    blocks: [
      {
        t: "table", id: "n10.participacions", title: c.t("10.1. Nombre de participacions", "10.1. Número de participaciones"),
        cols: [{ key: "nombre", label: nPart, kind: "int" }, money("nominal", c.t("Valor nominal / acció", "Valor nominal / acción")), money("capital", c.t("Capital social", "Capital social"))],
        rows: [{ key: "r1", label: "Capital", cells: { capital: { v: -L.bal(["100", "101", "102"], N), src: "100, 101, 102" } } }],
      },
      manualTable("n10.socis", c.t("10.2. Socis (participació superior al 10%)", "10.2. Socios (participación superior al 10%)"), [{ key: "nombre", label: nPart, kind: "int" }], [], { addRows: true }),
      { t: "yesno", id: "n10.restriccions", num: "10.3.", label: c.t("L’empresa disposa de participacions / accions amb restriccions de drets.", "La empresa dispone de participaciones / acciones con restricciones de derechos."), detail: { id: "n10.restriccions.obs", label: OBS(c) } },
      manualTable("n10.classes", c.t("10.4. Classes de participacions", "10.4. Clases de participaciones"), [{ key: "pct", label: c.t("% capital", "% capital"), kind: "pct" }, { key: "drets", label: c.t("Drets reconeguts", "Derechos reconocidos"), kind: "text" }, { key: "restr", label: c.t("Restriccions", "Restricciones"), kind: "text" }], [], { addRows: true }),
      { t: "yesno", id: "n10.reserves", num: "10.5.", label: c.t("L’empresa disposa de circumstàncies específiques que restringeixen la disponibilitat de les reserves.", "La empresa dispone de circunstancias específicas que restringen la disponibilidad de las reservas."), detail: { id: "n10.reserves.obs", label: OBS(c) } },
      { t: "yesno", id: "n10.propies", num: "10.6.", label: c.t("L’empresa disposa de participacions de capital pròpies.", "La empresa dispone de participaciones de capital propias.") },
      manualTable("n10.propies.t", nPart, own, [""]),
      { t: "textarea", id: "n10.propies.desti", label: c.t("Destí final previst i altres observacions:", "Destino final previsto y otras observaciones:") },
      { t: "yesno", id: "n10.garantia", num: "10.7.", label: c.t("L’empresa disposa de participacions de capital pròpies acceptades en garantia.", "La empresa dispone de participaciones de capital propias aceptadas en garantía.") },
      manualTable("n10.garantia.t", nPart, own, [""]),
      { t: "textarea", id: "n10.garantia.obs", label: OBS(c) },
    ],
  };
}

function nota11(c: Ctx): Note {
  const { L, N } = c;
  const types: [string, string, string[]][] = [
    ["val", c.t("Valors representatius de deute", "Valores representativos de deuda"), ["177", "179", "500", "505", "506"]],
    ["ent", c.t("Deutes amb entitats de crèdit", "Deudas con entidades de crédito"), ["170", "174", "520", "527", "524"]],
    ["com", c.t("Creditors comercials", "Acreedores comerciales"), ["400", "401", "405", "406", "410", "411", "438"]],
    ["alt", c.t("Altres creditors", "Otros acreedores"), ["171", "180", "181", "185", "189", "173", "526", "528", "555", "556", "569", "523", "475", "476", "477", "465", "466", "175", "560", "561", "568"]],
    ["vin", c.t("Deutes amb parts vinculades", "Deudas con partes vinculadas"), ["160", "161", "162", "163", "510", "511", "512", "403", "404", "513", "514", "550", "551", "552", "554"]],
  ];
  const y1 = c.t("any", "año"), yn = c.t("anys", "años");
  const venCols: Col[] = [money("a1", `1 ${y1}`), money("a2", `2 ${yn}`), money("a3", `3 ${yn}`), money("a4", `4 ${yn}`), money("a5", `5 ${yn}`), money("a6", `> 5 ${yn}`)];
  // Venciment per defecte: comptes a curt termini (4, 5) → 1 any; a llarg termini (1) → > 5 anys (com al 805B3 presentat; editable).
  const venTable = (id: string, title: string, y: number, totalLabel: string): TableBlock => {
    const rows: Row[] = types.map(([key, label, acc]) => {
      const ct = -L.balOneSide(acc.filter((a) => !a.startsWith("1")), y, -1);
      const lt = -L.balOneSide(acc.filter((a) => a.startsWith("1")), y, -1);
      const src = accTxt(acc);
      return { key, label, src, cells: { a1: { v: ct, src: `${src} (${c.t("curt termini", "corto plazo")})` }, a6: { v: lt, src: `${src} (${c.t("llarg termini, venciment editable", "largo plazo, vencimiento editable")})` } } };
    });
    return { t: "table", id, title, cols: venCols, rows: [...rows, { key: "total", label: totalLabel, style: "total", sumOf: rows.map((r) => r.key) }] };
  };
  const allAcc = types.flatMap((x) => x[2]);
  const tipus = c.t("Tipus", "Tipos");
  return {
    num: 11,
    title: c.t("Passius financers", "Pasivos financieros"),
    blocks: [
      { t: "h", text: c.t("11.1. Distribució per categories", "11.1. Distribución por categorías") },
      {
        t: "table", id: "n11.cat", title: c.t("11.1.1. Passius financers", "11.1.1. Pasivos financieros"), cols: yearCols(c),
        rows: [
          { key: "costam", label: c.t("Passius financers a cost amortitzat", "Pasivos financieros a coste amortizado"), src: c.t("Total de l’apartat 11.2", "Total del apartado 11.2"), cells: { n: { v: -L.balOneSide(allAcc, N, -1) }, n1: { v: -L.balOneSide(allAcc, N - 1, -1) } } },
          { key: "neg", label: c.t("Passius financers de negociació", "Pasivos financieros de negociación"), manual: true },
          { key: "total", label: "Total", style: "total", sumOf: ["costam", "neg"] },
        ],
      },
      { t: "textarea", id: "n11.criteris", num: "11.1.2.", label: c.t("Criteris seguits per determinar-ne el valor raonable i naturalesa dels instruments derivats.", "Criterios seguidos para determinar su valor razonable y naturaleza de los instrumentos derivados.") },
      { t: "h", text: `11.2. ${tipus}` },
      venTable("n11.ven.n", `11.2.1. ${tipus}`, N, totN(c)),
      venTable("n11.ven.n1", `11.2.2. ${tipus}`, N - 1, totN(c, true)),
    ],
  };
}

function nota12(c: Ctx): Note {
  const { L, N } = c;
  const ingAcc = ["700", "701", "702", "703", "704", "705", "706", "708", "709", "752", "753", "754", "755", "759"];
  const ingRows: YRow[] = L.groups3(ingAcc, [N, N - 1]).map((g) => ({ key: `a${g.no}`, label: g.name, acc: [g.no], sign: -1, how: "chg" }));
  if (!ingRows.length) ingRows.push({ key: "a700", label: c.t("Ingressos d’explotació", "Ingresos de explotación"), acc: ingAcc, sign: -1, how: "chg" });
  const exp = (key: string, label: string, acc: string[]): YRow => ({ key, label, acc, sign: -1, how: "chg" });
  const nCols: Col[] = [{ key: "n", label: c.t("Nombre mitjà de l’exercici N", "Número medio del ejercicio N"), kind: "int" }, { key: "n1", label: c.t("Nombre mitjà de l’exercici N-1", "Número medio del ejercicio N-1"), kind: "int" }];
  return {
    num: 12,
    title: c.t("Ingressos i despeses", "Ingresos y gastos"),
    blocks: [
      { t: "h", text: c.t("12.1. Ingressos d'explotació", "12.1. Ingresos de explotación") },
      // Lista: las categorías cambian según la empresa (se pueden renombrar, añadir o importar del Excel).
      { ...yearTable(c, "n12.categoria", c.t("12.1.1. Ingressos d’explotació per categoria d’activitats", "12.1.1. Ingresos de explotación por categoría de actividades"), ingRows), addRows: true, totalRow: "total" },
      {
        t: "table", id: "n12.geo", title: c.t("12.1.2. Ingressos d’explotació per mercats geogràfics", "12.1.2. Ingresos de explotación por mercados geográficos"), cols: yearCols(c),
        rows: [
          { key: "and", label: "Andorra", src: accTxt(ingAcc), cells: { n: { v: -L.chg(ingAcc, N) }, n1: { v: -L.chg(ingAcc, N - 1) } } },
          { key: "est", label: c.t("Estranger", "Extranjero"), manual: true },
          { key: "total", label: "Total", style: "total", sumOf: ["and", "est"] },
        ],
      },
      { t: "h", text: c.t("12.2. Despeses", "12.2. Gastos") },
      yearTable(c, "n12.compres", c.t("12.2.1. Compres i variacions d’existències", "12.2.1. Compras y variaciones de existencias"), [
        exp("mer", c.t("Compra de mercaderies", "Compra de mercaderías"), ["600", "610", "606", "607", "608", "609"]),
        exp("mat", c.t("Compra de matèries primeres", "Compra de materias primas"), ["601", "611", "602", "612"]),
      ]),
      yearTable(c, "n12.altres", c.t("12.2.2. Altres despeses", "12.2.2. Otros gastos"), [
        exp("a620", c.t("620. Despeses en recerca i desenvolupament de l’exercici", "620. Gastos en investigación y desarrollo del ejercicio"), ["620"]),
        exp("a621", c.t("621. Arrendaments i cànons", "621. Arrendamientos y cánones"), ["621"]),
        exp("a622", c.t("622. Reparacions i conservació", "622. Reparaciones y conservación"), ["622"]),
        exp("a623", c.t("623. Serveis de professionals independents", "623. Servicios de profesionales independientes"), ["623"]),
        exp("a624", c.t("624. Transports", "624. Transportes"), ["624"]),
        exp("a625", c.t("625. Primes d’assegurances", "625. Primas de seguros"), ["625"]),
        exp("a626", c.t("626. Serveis bancaris i similars", "626. Servicios bancarios y similares"), ["626"]),
        exp("a627", c.t("627. Publicitat, propaganda i relacions públiques", "627. Publicidad, propaganda y relaciones públicas"), ["627"]),
        exp("a628", c.t("628. Subministraments", "628. Suministros"), ["628"]),
        exp("a629", c.t("629. Altres serveis", "629. Otros servicios"), ["629"]),
        exp("a631", c.t("631. Impostos", "631. Impuestos"), ["631"]),
      ]),
      yearTable(c, "n12.personal", c.t("12.2.3. Despeses de personal", "12.2.3. Gastos de personal"), [
        exp("s640", c.t("Sous i salaris d’assalariats", "Sueldos y salarios de asalariados"), ["640"]),
        exp("s641", c.t("Indemnitzacions d’assalariats", "Indemnizaciones de asalariados"), ["641"]),
        exp("s642", c.t("Càrregues socials obligatòries (CASS) d’assalariats", "Cargas sociales obligatorias (CASS) de asalariados"), ["642"]),
        exp("s643", c.t("Càrregues socials privades d’assalariats", "Cargas sociales privadas de asalariados"), ["643"]),
        exp("s649", c.t("Altres despeses de personal", "Otros gastos de personal"), ["649"]),
        { key: "tas", label: c.t("Total assalariats", "Total asalariados"), style: "subtotal", sumOf: ["s640", "s641", "s642", "s643", "s649"] },
        exp("p644", c.t("Remuneracions del personal per compte propi", "Remuneraciones del personal por cuenta propia"), ["644"]),
        exp("p646", c.t("Càrregues socials obligatòries (CASS) del personal per compte propi", "Cargas sociales obligatorias (CASS) del personal por cuenta propia"), ["646"]),
        { key: "p643", label: c.t("Càrregues socials privades del personal per compte propi", "Cargas sociales privadas del personal por cuenta propia") },
        { key: "p649", label: c.t("Altres càrregues socials del personal per compte propi", "Otras cargas sociales del personal por cuenta propia") },
        { key: "tna", label: c.t("Total no assalariats", "Total no asalariados"), style: "subtotal", sumOf: ["p644", "p646", "p643", "p649"] },
      ], { total: false }),
      manualTable("n12.ocupacio", c.t("12.2.4. Categories per tipus d’ocupació", "12.2.4. Categorías por tipo de ocupación"), nCols, [
        c.t("Personal assalariat a temps complet", "Personal asalariado a tiempo completo"),
        c.t("Personal assalariat a temps parcial", "Personal asalariado a tiempo parcial"),
        c.t("Personal ocupat per compte propi a temps complet", "Personal ocupado por cuenta propia a tiempo completo"),
        c.t("Personal ocupat per compte propi a temps parcial", "Personal ocupado por cuenta propia a tiempo parcial"),
      ], { total: true }),
      manualTable("n12.categories", c.t("12.2.5. Categories per tipus d’ocupació", "12.2.5. Categorías por tipo de ocupación"), nCols, [
        c.t("Personal directiu /gerència", "Personal directivo / gerencia"),
        c.t("Tècnics / experts", "Técnicos / expertos"),
        c.t("Treballadors qualificats", "Trabajadores cualificados"),
        c.t("Operadors i Treballadors no qualificats", "Operadores y trabajadores no cualificados"),
        c.t("Altres treballadors", "Otros trabajadores"),
      ], { total: true }),
      { t: "h", text: c.t("12.3. Ingressos i despeses no recurrents", "12.3. Ingresos y gastos no recurrentes") },
      { ...yearTable(c, "n12.ingnr", c.t("12.3.1. Descripció dels ingressos no recurrents d’importància significativa", "12.3.1. Descripción de los ingresos no recurrentes de importancia significativa"), [{ key: "r1", label: c.t("Ingressos no recurrents", "Ingresos no recurrentes"), acc: ["778"], sign: -1, how: "chg" }]), addRows: true, totalRow: "total" },
      { ...yearTable(c, "n12.despnr", c.t("12.3.2. Descripció de les despeses no recurrents d’importància significativa", "12.3.2. Descripción de los gastos no recurrentes de importancia significativa"), [{ key: "r1", label: c.t("Despeses no recurrents", "Gastos no recurrentes"), acc: ["678"], sign: -1, how: "chg" }]), addRows: true, totalRow: "total" },
    ],
  };
}

function nota13(c: Ctx): Note {
  const acc = ["141", "143", "145", "146", "499", "529", "585"];
  const cols: Col[] = [money("ini", c.t("Saldo inicial", "Saldo inicial")), money("ent", c.t("Dotacions", "Dotaciones")), money("sor", c.t("Aplicacions", "Aplicaciones")), money("tra", c.t("Ajustos", "Ajustes")), { key: "fin", label: c.t("Saldo", "Saldo"), sumOf: ["ini", "ent", "sor", "tra"] }];
  const tab = (id: string, title: string, y: number, totalLabel: string): TableBlock => {
    const m = c.L.mov(acc, y, acc);
    const src = accTxt(acc);
    const rows: Row[] = [{ key: "prov", label: c.t("Provisions", "Provisiones"), labelInput: true, src, cells: { ini: { v: -m.ini, src }, ent: { v: -m.cre, src }, sor: { v: -m.deb, src }, tra: { v: -m.tra, src } } }];
    return { t: "table", id, title, cols, rows: [...rows, { key: "total", label: totalLabel, style: "total", sumOf: ["prov"] }], addRows: true, totalRow: "total" };
  };
  const desc = c.t("Descripció de la provisió", "Descripción de la provisión");
  return {
    num: 13,
    title: c.t("Provisions", "Provisiones"),
    blocks: [
      { t: "h", text: c.t("13.1. Moviments de l’exercici", "13.1. Movimientos del ejercicio") },
      tab("n13.mov.n", `13.1.1. ${desc}`, c.N, totN(c)),
      tab("n13.mov.n1", `13.1.2. ${desc}`, c.N - 1, totN(c, true)),
      { t: "textarea", id: "n13.contingents", num: "13.2.", label: c.t("Passius contingents", "Pasivos contingentes") },
      { t: "textarea", id: "n13.altres", num: "13.3.", label: c.t("Altres consideracions", "Otras consideraciones") },
    ],
  };
}

function nota14(c: Ctx): Note {
  const { L, N } = c;
  const isRow = (key: string, label: string): Row => ({ key, label, manual: true });
  const exN = c.t("Exercici N", "Ejercicio N"), exN1 = c.t("Exercici N-1", "Ejercicio N-1");
  const nyCols = (a: string, b: string): Col[] => [money("na", `${exN} ${a}`), money("nb", `${exN} ${b}`), money("n1a", `${exN1} ${a}`), money("n1b", `${exN1} ${b}`)];
  const sumar = c.t("Import a sumar", "Importe a sumar"), minorar = c.t("Import a minorar", "Importe a minorar");
  return {
    num: 14,
    title: c.t("Situació fiscal", "Situación fiscal"),
    blocks: [
      { t: "h", text: c.t("14.1. Impost sobre beneficis", "14.1. Impuesto sobre beneficios") },
      {
        t: "table", id: "n14.is", title: c.t("14.1.1. Impost sobre beneficis", "14.1.1. Impuesto sobre beneficios"), cols: yearCols(c),
        rows: [
          { key: "rca", label: c.t("Resultat comptable abans d’impostos", "Resultado contable antes de impuestos"), src: c.t("Grups 6 i 7 excepte 630, 633, 638", "Grupos 6 y 7 excepto 630, 633, 638"), cells: { n: { v: L.resBeforeTax(N) }, n1: { v: L.resBeforeTax(N - 1) } } },
          isRow("dts", c.t("Diferències temporals a sumar", "Diferencias temporarias a sumar")),
          isRow("dtm", c.t("Diferències temporals a minorar", "Diferencias temporarias a minorar")),
          isRow("dps", c.t("Diferències permanents a sumar", "Diferencias permanentes a sumar")),
          isRow("dpm", c.t("Diferències permanents a minorar", "Diferencias permanentes a minorar")),
          isRow("bin", c.t("Compensació de Bases Imposables Negatives", "Compensación de Bases Imponibles Negativas")),
          { key: "aju", label: c.t("Resultat ajustat", "Resultado ajustado"), style: "subtotal", formula: { op: "sum", terms: ["rca", "dts", "-dtm", "dps", "-dpm", "-bin"] } },
          { key: "tip", label: c.t("Tipus impositiu (%)", "Tipo impositivo (%)"), cells: { n: { v: 10 }, n1: { v: 10 } } },
          { key: "bru", label: c.t("Impost brut", "Impuesto bruto"), style: "subtotal", formula: { op: "taxbase", a: "aju", rate: "tip" } },
          isRow("ded", c.t("Deduccions i bonificacions", "Deducciones y bonificaciones")),
          { key: "mer", label: c.t("Impost meritat", "Impuesto devengado"), style: "total", formula: { op: "sub", a: "bru", b: "ded" } },
        ],
      },
      { t: "h", text: c.t("14.2. Diferències temporals", "14.2. Diferencias temporarias") },
      manualTable("n14.temp1", c.t("14.2.1. Diferències temporals", "14.2.1. Diferencias temporarias"), nyCols(c.t("Impost recuperat", "Impuesto recuperado"), c.t("Impost diferit", "Impuesto diferido")), [], { addRows: true, total: true }),
      manualTable("n14.temp2", c.t("14.2.2. Diferències temporals", "14.2.2. Diferencias temporarias"), [money("na", `${exN} ${c.t("Import", "Importe")}`), { key: "nb", label: `${exN} ${c.t("Termini", "Plazo")}`, kind: "text" }, money("n1a", `${exN1} ${c.t("Import", "Importe")}`), { key: "n1b", label: `${exN1} ${c.t("Termini", "Plazo")}`, kind: "text" }], [], { addRows: true, total: true }),
      { t: "h", text: c.t("14.3. Diferències permanents", "14.3. Diferencias permanentes") },
      manualTable("n14.perm", c.t("14.3.1. Diferències permanents", "14.3.1. Diferencias permanentes"), nyCols(sumar, minorar), [
        c.t("Altres ajustaments d'amortització (preciseu-los: )", "Otros ajustes de amortización (precisarlos: )"),
        c.t("Impost comunal sobre els rendiments arrendataris", "Impuesto comunal sobre los rendimientos arrendaticios"),
        c.t("Impost comunal de radicació d'activitats comercials, empresarials i professionals", "Impuesto comunal de radicación de actividades comerciales, empresariales y profesionales"),
        c.t("Multes i sancions penals i administratives, els recàrrecs per presentació extemporània i els recàrrecs executius (art. 13.1d LIS)", "Multas y sanciones penales y administrativas, recargos por presentación extemporánea y recargos ejecutivos (art. 13.1d LIS)"),
        c.t("Despeses no deduïbles", "Gastos no deducibles"),
      ], { addRows: true, total: true }),
      { t: "h", text: c.t("14.4. Bases imposables negatives", "14.4. Bases imponibles negativas") },
      manualTable("n14.bin", c.t("14.4.1. Bases negatives", "14.4.1. Bases negativas"), [money("gen", c.t("Generades", "Generadas")), money("com", c.t("Compensades", "Compensadas")), money("pen", c.t("Pendents de compensar", "Pendientes de compensar")), money("act", c.t("Actiu diferit comptabilitzat (import)", "Activo diferido contabilizado (importe)"))], [], { addRows: true, total: true }),
      { t: "h", text: c.t("14.5. Deduccions de quota", "14.5. Deducciones de cuota") },
      manualTable("n14.ded", c.t("14.5.1. Deduccions de quota", "14.5.1. Deducciones de cuota"), nyCols(sumar, minorar), [
        c.t("Impost comunal sobre rendiments arrendataris", "Impuesto comunal sobre rendimientos arrendaticios"),
        c.t("Impost comunal sobre la radicació d’activitats comercials, empresarials i professionals", "Impuesto comunal sobre la radicación de actividades comerciales, empresariales y profesionales"),
        c.t("Deducció per creació de llocs de treball", "Deducción por creación de puestos de trabajo"),
        c.t("Deducció per noves inversions", "Deducción por nuevas inversiones"),
      ], { addRows: true, total: true }),
      { t: "h", text: c.t("14.6. Altres crèdits fiscals", "14.6. Otros créditos fiscales") },
      manualTable("n14.credits", c.t("14.6.1. Deduccions", "14.6.1. Deducciones"), [money("gen", c.t("Generades", "Generadas")), money("apl", c.t("Aplicades", "Aplicadas")), money("pen", c.t("Pendents d'aplicar", "Pendientes de aplicar")), money("act", c.t("Actiu diferit comptabilitzat (import)", "Activo diferido contabilizado (importe)"))], [], { addRows: true, total: true }),
      { t: "h", text: c.t("14.7. Altres consideracions", "14.7. Otras consideraciones") },
      { t: "textarea", id: "n14.altres", num: "14.7.1.", label: c.t("Altres consideracions", "Otras consideraciones") },
    ],
  };
}

function nota15(c: Ctx): Note {
  return {
    num: 15,
    title: c.t("Altres consideracions i fets posteriors", "Otras consideraciones y hechos posteriores"),
    blocks: [
      { t: "textarea", id: "n15.altres", num: "15.1.", label: c.t("Altres consideracions i informació no inclosa en els altres apartats de la memòria, necessària per reflectir la imatge fidel dels comptes anuals abreujats.", "Otras consideraciones e información no incluida en los demás apartados de la memoria, necesaria para reflejar la imagen fiel de las cuentas anuales abreviadas.") },
      {
        t: "textarea", id: "n15.vinculades", num: "15.2.",
        label: c.t("Altres consideracions i informació respecte als saldos i transaccions amb parts vinculades, que es considerin rellevants per a la comprensió dels comptes anuals abreujats.", "Otras consideraciones e información respecto a los saldos y transacciones con partes vinculadas que se consideren relevantes para la comprensión de las cuentas anuales abreviadas."),
        // Texto editable que introduce los cuadros de saldos y transacciones (igual para las dos plantillas de la nota 4).
        def: c.t(
          "Els saldos i les operacions amb parts vinculades es detallen a continuació:",
          "Los saldos y las operaciones con partes vinculadas se detallan a continuación:",
        ),
      },
      // Cuadros de vinculadas (pestaña «Nota 15» del Excel): las filas las decide el Excel.
      manualTable("n15.vinc.actiu", c.t("Actiu", "Activo"), yearCols(c), [
        c.t("Participacions en parts vinculades", "Participaciones en partes vinculadas"),
        c.t("Crèdits a llarg termini amb parts vinculades", "Créditos a largo plazo con partes vinculadas"),
        c.t("Crèdits a curt termini amb parts vinculades", "Créditos a corto plazo con partes vinculadas"),
        c.t("Compte corrent amb socis i administradors", "Cuenta corriente con socios y administradores"),
      ], { addRows: true, total: true }),
      manualTable("n15.vinc.passiu", c.t("Passiu", "Pasivo"), yearCols(c), [
        c.t("Deutes a llarg termini amb parts vinculades", "Deudas a largo plazo con partes vinculadas"),
        c.t("Deutes a curt termini amb parts vinculades", "Deudas a corto plazo con partes vinculadas"),
        c.t("Compte corrent amb socis i administradors", "Cuenta corriente con socios y administradores"),
      ], { addRows: true, total: true }),
      manualTable("n15.vinc.trans", c.t("Transaccions amb parts vinculades", "Transacciones con partes vinculadas"), yearCols(c), [
        c.t("Transaccions amb parts vinculades", "Transacciones con partes vinculadas"),
        c.t("Interessos amb parts vinculades", "Intereses con partes vinculadas"),
      ], { addRows: true, total: true }),
      {
        t: "textarea", id: "n15.vinculades.fi",
        def: c.t(
          "Així mateix, durant l’exercici anual acabat a 31 de desembre de {N}, la societat no ha meritat cap import en concepte de remuneracions i dietes als membres de l’òrgan d’administració de la societat.\nLa societat no ha satisfet primes o subscrit contractes d’assegurança de vida, ni aportacions a plans de pensions o similars.",
          "Asimismo, durante el ejercicio anual terminado el 31 de diciembre de {N}, la sociedad no ha devengado ningún importe en concepto de remuneraciones y dietas a los miembros del órgano de administración de la sociedad.\nLa sociedad no ha satisfecho primas ni suscrito contratos de seguro de vida, ni aportaciones a planes de pensiones o similares.",
        ),
        // Con la plantilla «Empresaris» de la nota 4.
        tplDef: {
          empresaris: c.t(
            "Durant l’exercici anual finalitzat el 31 de desembre de {N}, no s’han produït altres operacions amb parts vinculades ni existeixen altres circumstàncies rellevants que requereixin informació addicional per a la comprensió dels presents comptes anuals abreujats.",
            "Durante el ejercicio anual finalizado el 31 de diciembre de {N}, no se han producido otras operaciones con partes vinculadas ni existen otras circunstancias relevantes que requieran información adicional para la comprensión de las presentes cuentas anuales abreviadas.",
          ),
        },
      },
      {
        t: "textarea", id: "n15.posteriors", num: "15.3.",
        label: c.t("Fets posteriors a la data de tancament de l’exercici i que es considerin rellevants per a la comprensió dels comptes anuals abreujats.", "Hechos posteriores a la fecha de cierre del ejercicio que se consideren relevantes para la comprensión de las cuentas anuales abreviadas."),
        def: c.t(
          "No s’ha produït cap fet posterior significatiu entre la data de tancament comptable a 31 de desembre de {N} i la data de formulació dels presents comptes anuals abreujats de la societat.",
          "No se ha producido ningún hecho posterior significativo entre la fecha de cierre contable a 31 de diciembre de {N} y la fecha de formulación de las presentes cuentas anuales abreviadas de la sociedad.",
        ),
      },
      {
        t: "fields",
        title: c.t("Formulació", "Formulación"),
        items: [
          { id: "n15.data", label: c.t("Data de formulació", "Fecha de formulación"), def: todayText(c.t) },
          { id: "n15.lloc", label: c.t("Lloc", "Lugar") },
          { id: "n15.signant", label: c.t("Signatura (administrador/a)", "Firma (administrador/a)"), wide: true },
        ],
      },
      { t: "p", text: c.t(
        "Els presents comptes anuals de {empresa} que comprenen el balanç de situació abreujat, el compte de pèrdues i guanys abreujat, i la memòria abreujada, corresponents a l’exercici iniciat l’1 de gener de {N} i finalitzat el 31 de desembre de {N}, i que han estat formulats per la societat en data {n15.data}.",
        "Las presentes cuentas anuales de {empresa}, que comprenden el balance de situación abreviado, la cuenta de pérdidas y ganancias abreviada y la memoria abreviada, correspondientes al ejercicio iniciado el 1 de enero de {N} y finalizado el 31 de diciembre de {N}, han sido formuladas por la sociedad en fecha {n15.data}.",
      ) },
      { t: "p", text: "{n15.lloc}, {n15.data}." },
    ],
  };
}

export function buildMemoria(L: Ledger, N: number, info: CompanyInfoLite, lang: Lang = "ca"): MemoriaDoc {
  const c: Ctx = { L, N, info, t: (ca, es) => (lang === "es" ? es : ca) };
  return withYears(
    {
      year: N,
      company: info.name,
      lang,
      forms: buildEstats(L, N, c.t),
      notes: [nota1(c), nota2(c), nota3(c), nota4(c), nota5(c), nota6(c), nota7(c), nota8(c), nota9(c), nota10(c), nota11(c), nota12(c), nota13(c), nota14(c), nota15(c)],
    },
    N,
  );
}

/** «Exercici N» / «Exercici N-1» → «Exercici 2025» / «Exercici 2024» en todos los textos del documento. */
function withYears(doc: MemoriaDoc, N: number): MemoriaDoc {
  const y = (s: string) =>
    s.replace(/\b(exercici|ejercicio)\s+N-1\b/gi, (_, w) => `${w} ${N - 1}`).replace(/\b(exercici|ejercicio)\s+N\b/gi, (_, w) => `${w} ${N}`);
  const block = (b: Block): Block => {
    switch (b.t) {
      case "table":
        return { ...b, title: b.title && y(b.title), cols: b.cols.map((c) => ({ ...c, label: y(c.label) })), rows: b.rows.map((r) => ({ ...r, label: y(r.label) })) };
      case "fields":
        return { ...b, title: b.title && y(b.title), items: b.items.map((i) => ({ ...i, label: y(i.label) })) };
      case "yesno":
        return { ...b, label: y(b.label), detail: b.detail && { ...b.detail, label: y(b.detail.label) } };
      case "textarea":
        return { ...b, label: b.label && y(b.label) };
      case "h":
      case "p":
        return { ...b, text: y(b.text) };
      case "static":
        return { ...b, head: b.head.map(y) };
      default:
        return b;
    }
  };
  return { ...doc, forms: doc.forms.map((f) => ({ ...f, blocks: f.blocks.map(block) })), notes: doc.notes.map((n) => ({ ...n, blocks: n.blocks.map(block) })) };
}
