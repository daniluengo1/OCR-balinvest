/*
 * Definición de la Memòria abreujada (model 805-B3, Govern d'Andorra), en catalán y castellano.
 * Plantilla: Memòria.docx. Mapeo de cuentas: columna A de Notes_memòria.xlsm y,
 * para subcuentas de amortización/deterioro, Nova CCAA i memoria abreujat 2025.xlsx.
 *
 * buildMemoria() genera el documento con los importes calculados desde BC.
 */
import type { Lang } from "@/lib/i18n";
import { buildEstats } from "./estats";
import type { Ledger } from "./ledger";
import { toBody } from "./sections";
import type { Block, Cell, Col, MemoriaDoc, Note, Row, SectionsBlock, TableBlock } from "./types";

export type CompanyInfoLite = { name: string; nrt: string; email: string; phone: string; address: string; address2: string; city: string; postalCode?: string; state?: string; registrationNo?: string; activity?: string; contactPerson?: string; fullError?: string };

/** Valores de relleno de BC (solo X, ceros o guiones, p. ej. "XXXXXX" o "X-000000-X") se tratan como vacíos. */
/** Parroquia a partir del código postal de Andorra (AD100 Canillo … AD700 Escaldes-Engordany). */
const PARROQUIES = ["", "Canillo", "Encamp", "Ordino", "La Massana", "Andorra la Vella", "Sant Julià de Lòria", "Escaldes-Engordany"];
export const parroquiaFromPostal = (cp?: string) => PARROQUIES[Number(cp?.trim().toUpperCase().match(/^AD ?([1-7])\d\d$/)?.[1] ?? 0)];

const clean = (v?: string) => (v && !/^[X0\s.-]*$/i.test(v.trim()) ? v.trim() : "");

/** "C/ DE LA GRAU, 8, 6E, 2NA" → carrer, núm, pis y porta (los dos últimos, solo la parte numérica). */
function splitAddress(addr: string) {
  const p = clean(addr).split(",").map((s) => s.trim()).filter(Boolean);
  const digits = (s?: string) => s?.match(/^\d+/)?.[0] ?? s ?? "";
  if (p.length < 2) return { carrer: p[0] ?? "", num: "", pis: "", porta: "" };
  return { carrer: p[0], num: p[1] ?? "", pis: digits(p[2]), porta: digits(p[3]) };
}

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
  const adr = splitAddress(i.address);
  const adrSrc = c.t("Address (separat en carrer, número, pis i porta)", "Address (separado en calle, número, piso y puerta)");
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
          { id: "n1.esc", label: c.t("Esc", "Esc") },
          { id: "n1.pis", label: c.t("Pis", "Piso"), def: adr.pis, src: adrSrc },
          { id: "n1.porta", label: c.t("Porta", "Puerta"), def: adr.porta, src: adrSrc },
          { id: "n1.complement", label: c.t("Complement adreça", "Complemento dirección"), def: clean(i.address2), src: "Address 2", wide: true },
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
  type Seg = ["h" | "p" | "i" | "b", string, string] | ["static", [string, string][], string[]] | ["bullets" | "numbered", [string, string][]];
  const vida = (rows: [string, string, string][]): Seg => ["static", rows.map(([ca, es]) => [ca, es]), rows.map((r) => r[2])];
  const segs: Seg[] = [
    ["p", "Les principals normes de registre i valoració aplicades en la preparació i presentació dels estats financers són les següents:", "Las principales normas de registro y valoración aplicadas en la preparación y presentación de los estados financieros son las siguientes:"],
    ["h", "4.1. Immobilitzat intangible", "4.1. Inmovilizado intangible"],
    ["p", "Com a norma general l’immobilitzat intangible es valora inicialment pel seu preu d’adquisició o cost de producció. Posteriorment es valora al seu cost minorat per la corresponent amortització acumulada i, en el seu cas, per les pèrdues per deteriorament que hagi experimentat. Aquests actius s’amortitzen en funció de la seva vida útil.", "Como norma general el inmovilizado intangible se valora inicialmente por su precio de adquisición o coste de producción. Posteriormente se valora a su coste minorado por la correspondiente amortización acumulada y, en su caso, por las pérdidas por deterioro que haya experimentado. Estos activos se amortizan en función de su vida útil."],
    ["p", "Els períodes d'amortització aplicats són els següents:", "Los periodos de amortización aplicados son los siguientes:"],
    vida([["Despeses d’establiments", "Gastos de establecimiento", "5"], ["Despeses de recerca i desenvolupament", "Gastos de investigación y desarrollo", "5"], ["Fons de comerç", "Fondo de comercio", c.t("Segons criteri adoptat i normativa apicable", "Según criterio adoptado y normativa aplicable")], ["Programes informàtics", "Aplicaciones informáticas", "5"], ["Altres immobilitzats intangibles", "Otros inmovilizados intangibles", "5"]]),
    ["h", "4.2. Immobilitzat tangible", "4.2. Inmovilizado material"],
    ["p", "L’immobilitzat tangible es valora inicialment pel seu preu d’adquisició o cost de producció, i posteriorment es minora per la corresponent amortització acumulada i les pèrdues per deteriorament.", "El inmovilizado material se valora inicialmente por su precio de adquisición o coste de producción, y posteriormente se minora por la correspondiente amortización acumulada y las pérdidas por deterioro."],
    ["p", "Les despeses de conservació i manteniment dels diferents elements que composen l’immobilitzat tangible s’imputen al compte de pèrdues i guanys de l’exercici en el qual s’incorren.", "Los gastos de conservación y mantenimiento de los diferentes elementos que componen el inmovilizado material se imputan a la cuenta de pérdidas y ganancias del ejercicio en que se incurren."],
    ["p", "Per altra banda els imports invertits en la millora que contribueixen a augmentar la capacitat o allargament de la vida útil dels béns es registren com a major cost dels mateixos.", "Por otra parte, los importes invertidos en mejoras que contribuyen a aumentar la capacidad o alargar la vida útil de los bienes se registran como mayor coste de los mismos."],
    ["p", "La societat amortitza l’immobilitzat tangible seguint el mètode lineal, aplicant percentatges d’amortització anyal calculats en funció del anys de vida útil estimada pels respectius béns", "La sociedad amortiza el inmovilizado material siguiendo el método lineal, aplicando porcentajes de amortización anual calculados en función de los años de vida útil estimada de los respectivos bienes."],
    ["p", "Els períodes de vida útil estimada són els següents:", "Los periodos de vida útil estimada son los siguientes:"],
    vida([["Construccions", "Construcciones", "40"], ["Instal·lacions tècniques", "Instalaciones técnicas", "10"], ["Màquinaria", "Maquinaria", "7"], ["Utillatge", "Utillaje", "3"], ["Altres instal·lacionns", "Otras instalaciones", "3"], ["Mobiliari", "Mobiliario", "5"], ["Equips per a processos d’informació", "Equipos para procesos de información", "3"], ["Elements de transports", "Elementos de transporte", "5"], ["Altre immobilitzat", "Otro inmovilizado", "5"]]),
    ["h", "4.3. Arrendament financer", "4.3. Arrendamiento financiero"],
    ["p", "En el moment inicial es registren l'actiu d'acord amb la naturalesa i un passiu financer pel mateix import, que serà el menor entre el valor raonable i el valor actual a l'inici de l'arrendament dels pagaments mínims acordats. La càrrega financera es distribuirà al llarg del termini de l'arrendament i s'imputarà al compte de pèrdues i guanys de l'exercici en què es meriti. L'amortització dels elements esmentats es realitza sobre el cost d'adquisició i seguint un mètode lineal.", "En el momento inicial se registra el activo de acuerdo con su naturaleza y un pasivo financiero por el mismo importe, que será el menor entre el valor razonable y el valor actual al inicio del arrendamiento de los pagos mínimos acordados. La carga financiera se distribuirá a lo largo del plazo del arrendamiento y se imputará a la cuenta de pérdidas y ganancias del ejercicio en que se devengue. La amortización de dichos elementos se realiza sobre el coste de adquisición y siguiendo un método lineal."],
    ["h", "4.4. Inversions immobiliàries", "4.4. Inversiones inmobiliarias"],
    ["p", "Les inversions immobiliàries es valoren inicialment pel seu preu d’adquisició o cost de producció, i posteriorment es minoren per la corresponent amortització acumulada i les pèrdues per deteriorament.", "Las inversiones inmobiliarias se valoran inicialmente por su precio de adquisición o coste de producción, y posteriormente se minoran por la correspondiente amortización acumulada y las pérdidas por deterioro."],
    ["p", "Les despeses de conservació i manteniment dels diferents elements que composen les inversions immobiliàries s’imputen al compte de pèrdues i guanys de l’exercici en el qual s’incorren.", "Los gastos de conservación y mantenimiento de los diferentes elementos que componen las inversiones inmobiliarias se imputan a la cuenta de pérdidas y ganancias del ejercicio en que se incurren."],
    ["p", "Per altra banda els imports invertits en la millora que contribueixen a augmentar la capacitat o allargament de la vida útil dels béns es registren com a major cost dels mateixos", "Por otra parte, los importes invertidos en mejoras que contribuyen a aumentar la capacidad o alargar la vida útil de los bienes se registran como mayor coste de los mismos."],
    ["p", "La societat amortitza les inversions immobiliàries seguint el mètode lineal, aplicant percentatges d’amortització anyal calculats en funció del anys de vida útil estimada pels respectius béns, tal i com detalla el quadre següent:", "La sociedad amortiza las inversiones inmobiliarias siguiendo el método lineal, aplicando porcentajes de amortización anual calculados en función de los años de vida útil estimada de los respectivos bienes, tal y como detalla el cuadro siguiente:"],
    vida([["Inversions immobiliàries - construccions", "Inversiones inmobiliarias - construcciones", "40"]]),
    ["h", "4.5. Actius financers", "4.5. Activos financieros"],
    ["p", "Els actius financers que posseeix la societat i als efectes de la seva valoració es classifiquen en les categories següents:", "Los activos financieros que posee la sociedad, a efectos de su valoración, se clasifican en las categorías siguientes:"],
    ["b", "Actius financers a cost amortitzat", "Activos financieros a coste amortizado"],
    ["p", "En aquesta categoria s’hi inclouen els crèdits per operacions comercials que s’originen per la prestació de serveis i operacions de tràfic de la societat, i els altres actius financers que no sent instruments de patrimoni ni derivats, no tenen origen comercial i els cobraments dels quals són de quantia determinada o determinable.", "En esta categoría se incluyen los créditos por operaciones comerciales que se originan por la prestación de servicios y operaciones de tráfico de la sociedad, y los demás activos financieros que, no siendo instrumentos de patrimonio ni derivados, no tienen origen comercial y cuyos cobros son de cuantía determinada o determinable."],
    ["i", "Valoració inicial", "Valoración inicial"],
    ["p", "Aquests actius financers es valoren inicialment pel cost, que equival al valor raonable de la contraprestació lliurada. Els costos de transacció que els siguin directament atribuïbles es registren en el compte de pèrdues i guanys en el moment del seu reconeixement inicial.", "Estos activos financieros se valoran inicialmente por el coste, que equivale al valor razonable de la contraprestación entregada. Los costes de transacción que les sean directamente atribuibles se registran en la cuenta de pérdidas y ganancias en el momento de su reconocimiento inicial."],
    ["p", "Els crèdits per operacions comercials amb venciment no superior a un any i que no tinguin un tipus d’interès contractual, l’import dels quals s’espera rebre en el curt termini, es poden valorar pel seu valor nominal quan l’efecte de no actualitzar els fluxos d’efectiu no sigui significatiu.", "Los créditos por operaciones comerciales con vencimiento no superior a un año y que no tengan un tipo de interés contractual, cuyo importe se espera recibir en el corto plazo, pueden valorarse por su valor nominal cuando el efecto de no actualizar los flujos de efectivo no sea significativo."],
    ["i", "Valoració posterior", "Valoración posterior"],
    ["p", "La valoració posterior d’aquests actius financers es fa pel seu cost amortitzat. Els interessos meritats es comptabilitzen en el compte de pèrdues i guanys, aplicant el mètode del tipus d’interès efectiu. Els actius amb venciment no superior a un any què, d’acord amb el que s’ha comentat en l’apartat anterior, es valorin inicialment pel seu valor nominal, s’han de continuar valorant per l’esmentat import, llevat que s’hagin deteriorat.", "La valoración posterior de estos activos financieros se hace por su coste amortizado. Los intereses devengados se contabilizan en la cuenta de pérdidas y ganancias aplicando el método del tipo de interés efectivo. Los activos con vencimiento no superior a un año que, de acuerdo con lo comentado en el apartado anterior, se valoren inicialmente por su valor nominal, continúan valorándose por dicho importe, salvo que se hayan deteriorado."],
    ["p", "Al tancament de l’exercici, s’efectuen les correccions valoratives necessàries en cas que hi hagi evidència objectiva que el valor d’un actiu financer o d’un grup d’actius financers amb similars característiques de risc valorats col·lectivament s’ha deteriorat com a resultat d’un o més esdeveniments que hagin tingut lloc desprès del seu reconeixement inicial i que ocasionin una reducció o retard en els fluxos d’efectiu estimats futurs, que poden venir motivats per la insolvència del deutor.", "Al cierre del ejercicio se efectúan las correcciones valorativas necesarias si existe evidencia objetiva de que el valor de un activo financiero, o de un grupo de activos financieros con similares características de riesgo valorados colectivamente, se ha deteriorado como resultado de uno o más eventos ocurridos después de su reconocimiento inicial que ocasionen una reducción o retraso en los flujos de efectivo estimados futuros, que pueden venir motivados por la insolvencia del deudor."],
    ["p", "Les correccions valoratives per deteriorament, així com la seva reversió quan l’import de la pèrdua disminueixi per causes relacionades amb un esdeveniment posterior, es reconeixen com una despesa o un ingrés, respectivament, en el compte de pèrdues i guanys.", "Las correcciones valorativas por deterioro, así como su reversión cuando el importe de la pérdida disminuya por causas relacionadas con un evento posterior, se reconocen como un gasto o un ingreso, respectivamente, en la cuenta de pérdidas y ganancias."],
    ["b", "Actius financers a cost", "Activos financieros a coste"],
    ["p", "En aquesta categoria s’hi inclouen les inversions en el patrimoni d’empreses del grup, multigrup i associades.", "En esta categoría se incluyen las inversiones en el patrimonio de empresas del grupo, multigrupo y asociadas."],
    ["i", "Valoració inicial", "Valoración inicial"],
    ["p", "Aquests actius financers es valoren inicialment pel cost, que equival al valor raonable de la contraprestació lliurada més els costos de transacció que els siguin directament atribuïbles.", "Estos activos financieros se valoran inicialmente por el coste, que equivale al valor razonable de la contraprestación entregada más los costes de transacción que les sean directamente atribuibles."],
    ["i", "Valoració posterior", "Valoración posterior"],
    ["p", "La valoració posterior d’aquests actius financers es fa pel seu cost menys, si escau, l’import acumulat de les correccions valoratives per deteriorament.", "La valoración posterior de estos activos financieros se hace por su coste menos, en su caso, el importe acumulado de las correcciones valorativas por deterioro."],
    ["i", "Deteriorament del valor", "Deterioro del valor"],
    ["p", "Al menys al tancament de l’exercici s’han d’efectuar les correccions valoratives necessàries sempre que hi hagi evidència objectiva que el valor en llibres d’una inversió no és recuperable.", "Al menos al cierre del ejercicio deben efectuarse las correcciones valorativas necesarias siempre que exista evidencia objetiva de que el valor en libros de una inversión no es recuperable."],
    ["p", "Les correccions valoratives per deteriorament, i si escau, la seva reversió, s’han de registrar com una despesa o com un ingrés, respectivament, en el compte de pèrdues i guanys. El límit de la reversió és el valor en llibres de la inversió.", "Las correcciones valorativas por deterioro y, en su caso, su reversión, se registran como un gasto o un ingreso, respectivamente, en la cuenta de pérdidas y ganancias. El límite de la reversión es el valor en libros de la inversión."],
    ["h", "4.6. Interessos i dividends rebuts d'actius financers", "4.6. Intereses y dividendos recibidos de activos financieros"],
    ["p", "Els interessos i dividends procedents d'actius financers es reconeixen com a ingressos en el compte de pèrdues i guanys de l'exercici en què es meriten, d'acord amb els criteris establerts pel Pla General de Comptabilitat.", "Los intereses y dividendos procedentes de activos financieros se reconocen como ingresos en la cuenta de pérdidas y ganancias del ejercicio en que se devengan, de acuerdo con los criterios establecidos por el Plan General de Contabilidad."],
    ["p", "Els interessos es reconeixen aplicant, quan correspongui, el mètode del tipus d'interès efectiu.", "Los intereses se reconocen aplicando, cuando corresponda, el método del tipo de interés efectivo."],
    ["p", "En la valoració inicial dels actius financers es registren separadament els interessos explícits meritats i no vençuts en aquell moment, així com els dividends acordats per l'òrgan competent amb anterioritat a l'adquisició.", "En la valoración inicial de los activos financieros se registran por separado los intereses explícitos devengados y no vencidos en ese momento, así como los dividendos acordados por el órgano competente con anterioridad a la adquisición."],
    ["p", "Els dividends es reconeixen quan neix el dret a percebre'ls.", "Los dividendos se reconocen cuando nace el derecho a percibirlos."],
    ["h", "4.7. Existències", "4.7. Existencias"],
    ["p", "Les existències comprenen els actius mantinguts per a la seva venda en el curs ordinari del negoci, així com aquells que es troben en procés de producció, construcció o desenvolupament per a la seva posterior venda o consum en el procés productiu.", "Las existencias comprenden los activos mantenidos para su venta en el curso ordinario del negocio, así como aquellos que se encuentran en proceso de producción, construcción o desarrollo para su posterior venta o consumo en el proceso productivo."],
    ["p", "Inicialment, les existències es reconeixen pel seu preu d'adquisició o cost de producció.", "Inicialmente, las existencias se reconocen por su precio de adquisición o coste de producción."],
    ["p", "El preu d'adquisició comprèn els costos incorreguts per donar a les existències la seva condició i ubicació actuals. En concret, inclou el preu de compra, els impostos no recuperables fiscalment, les despeses de transport, emmagatzematge i altres costos directament atribuïbles a l'adquisició de mercaderies, materials i serveis.", "El precio de adquisición comprende los costes incurridos para dar a las existencias su condición y ubicación actuales. En concreto, incluye el precio de compra, los impuestos no recuperables fiscalmente, los gastos de transporte, almacenamiento y otros costes directamente atribuibles a la adquisición de mercaderías, materiales y servicios."],
    ["p", "Se'n dedueixen els descomptes comercials, les rebaixes i altres partides similars.", "Se deducen los descuentos comerciales, las rebajas y otras partidas similares."],
    ["p", "El cost de producció inclou els costos directament relacionats amb les unitats produïdes, així com una assignació sistemàtica dels costos indirectes necessaris per a la transformació de les matèries primeres en productes acabats.", "El coste de producción incluye los costes directamente relacionados con las unidades producidas, así como una asignación sistemática de los costes indirectos necesarios para la transformación de las materias primas en productos terminados."],
    ["p", "Les existències comercials es presenten valorades al seu preu de cost, calculat d'acord amb el mètode del preu mitjà ponderat, i net dels descomptes rebuts.", "Las existencias comerciales se presentan valoradas a su precio de coste, calculado de acuerdo con el método del precio medio ponderado, y neto de los descuentos recibidos."],
    ["p", "Al final de cada exercici, la societat compara el valor comptable de les existències amb el seu valor net realitzable i registra les correccions valoratives necessàries quan aquest últim és inferior al cost.", "Al final de cada ejercicio, la sociedad compara el valor contable de las existencias con su valor neto realizable y registra las correcciones valorativas necesarias cuando este último es inferior al coste."],
    ["p", "Si en exercicis posteriors desapareixen les circumstàncies que van motivar el deteriorament, es procedeix a revertir la correcció valorativa, amb el límit del valor comptable que haurien tingut les existències si no s'hagués reconegut el deteriorament.", "Si en ejercicios posteriores desaparecen las circunstancias que motivaron el deterioro, se procede a revertir la corrección valorativa, con el límite del valor contable que habrían tenido las existencias si no se hubiera reconocido el deterioro."],
    ["p", "Les pèrdues per deteriorament i les seves reversions es registren en el compte de pèrdues i guanys de l'exercici corresponent.", "Las pérdidas por deterioro y sus reversiones se registran en la cuenta de pérdidas y ganancias del ejercicio correspondiente."],
    ["h", "4.8. Instruments de patrimoni propi", "4.8. Instrumentos de patrimonio propio"],
    ["p", "Les transaccions realitzades per la societat amb els seus propis instruments de patrimoni es registren directament en el patrimoni net, sense que, amb caràcter general, es reconeguin ingressos ni despeses en el compte de pèrdues i guanys, sens perjudici dels casos particulars previstos en la normativa comptable.", "Las transacciones realizadas por la sociedad con sus propios instrumentos de patrimonio se registran directamente en el patrimonio neto, sin que, con carácter general, se reconozcan ingresos ni gastos en la cuenta de pérdidas y ganancias, sin perjuicio de los casos particulares previstos en la normativa contable."],
    ["p", "Les despeses derivades d'aquestes transaccions es registren d'acord amb els criteris establerts pel Pla General de Comptabilitat.", "Los gastos derivados de estas transacciones se registran de acuerdo con los criterios establecidos por el Plan General de Contabilidad."],
    ["p", "En relació amb les fiances lliurades o rebudes per arrendaments operatius, quan el seu valor raonable sigui diferent de l'import desemborsat, la diferència es considera un pagament o cobrament anticipat i s'imputa al compte de pèrdues i guanys durant el període de l'arrendament o de la prestació del servei.", "En relación con las fianzas entregadas o recibidas por arrendamientos operativos, cuando su valor razonable sea diferente del importe desembolsado, la diferencia se considera un pago o cobro anticipado y se imputa a la cuenta de pérdidas y ganancias durante el periodo del arrendamiento o de la prestación del servicio."],
    ["p", "Aquest tractament no serà necessari quan la fiança sigui a curt termini i l'efecte de no actualitzar-ne el valor no sigui significatiu.", "Este tratamiento no será necesario cuando la fianza sea a corto plazo y el efecto de no actualizar su valor no sea significativo."],
    ["h", "4.9. Provisions i contingències", "4.9. Provisiones y contingencias"],
    ["p", "La societat en la formulació dels comptes anuals diferencia entre:", "La sociedad, en la formulación de las cuentas anuales, diferencia entre:"],
    ["bullets", [
      ["Provisions: saldos creditors que cobreixen obligacions actual derivades de successos passats, la cancel·lació dels quals és probable que origini una sortida de recursos, però que resulten indeterminats quant el seu import i/o moment de cancel·lació.", "Provisiones: saldos acreedores que cubren obligaciones actuales derivadas de sucesos pasados, cuya cancelación es probable que origine una salida de recursos, pero que resultan indeterminados en cuanto a su importe y/o momento de cancelación."],
      ["Passius contingents: Obligacions possibles sorgides com a conseqüència de successos passats, la materialització futura de les quals està condicionada al fet que ocorri, o no, un o més esdeveniments futurs independents de la voluntat de l’ empresari.", "Pasivos contingentes: obligaciones posibles surgidas como consecuencia de sucesos pasados, cuya materialización futura está condicionada a que ocurra, o no, uno o más eventos futuros independientes de la voluntad del empresario."],
    ]],
    ["p", "Els comptes anuals recullen totes les provisions respecte a les quals s’ estimi que la probabilitat que s’ hagi d’ atendre l’ obligació és major que en cas contrari. Els passius contingents no es reconeixen en els comptes anuals, sinó que s’ informa sobre aquests a les notes de la memòria, en la mesura que no siguin considerats com a remots.", "Las cuentas anuales recogen todas las provisiones respecto de las cuales se estima que la probabilidad de tener que atender la obligación es mayor que la contraria. Los pasivos contingentes no se reconocen en las cuentas anuales, sino que se informa sobre ellos en las notas de la memoria, en la medida en que no sean considerados remotos."],
    ["p", "Les provisions es valores pel seu valor actual de la millor estimació possible de l’ import necessari per cancel·lar o transferir l’ obligació, tenir en compte la informació disponible sobre el succés i les seves conseqüències, i els ajustos que sorgeixin per l’ actualització d’ aquestes provisions es registren com a despesa financera conforme es va meritant.", "Las provisiones se valoran por el valor actual de la mejor estimación posible del importe necesario para cancelar o transferir la obligación, teniendo en cuenta la información disponible sobre el suceso y sus consecuencias, y los ajustes que surjan por la actualización de dichas provisiones se registran como gasto financiero conforme se van devengando."],
    ["h", "4.10. Passius financers", "4.10. Pasivos financieros"],
    ["p", "Els passius financers de la societat als efectes de la seva valoració es classifiquen en les categories següents:", "Los pasivos financieros de la sociedad, a efectos de su valoración, se clasifican en las categorías siguientes:"],
    ["b", "Passius financers a cost amortitzat", "Pasivos financieros a coste amortizado"],
    ["p", "En aquesta categoria s’hi inclouen els dèbits per operacions comercials, originats per la compra de béns i serveis per operacions de tràfic de la societat, així com dèbits per operacions no comercials, que són els passius financers que no sent instruments derivats, no tenen origen comercial.", "En esta categoría se incluyen los débitos por operaciones comerciales, originados por la compra de bienes y servicios por operaciones de tráfico de la sociedad, así como los débitos por operaciones no comerciales, que son los pasivos financieros que, no siendo instrumentos derivados, no tienen origen comercial."],
    ["i", "Valoració inicial", "Valoración inicial"],
    ["p", "Els passius financers inclosos en aquesta categoria se valoren inicialment pel cost, que equival al valor raonable de la contraprestació rebuda. Els costos de transacció i les comissions financeres que s’originin en aquests deutes amb tercers es registren  en el compte de pèrdues i guanys en el moment del reconeixement inicial. Els dèbits per operacions comercials amb venciment no superior a un any i que no tinguin un tipus d’interès contractual, així com les fiances, l’import dels quals s’espera pagar en el curt termini, es valoren pel seu valor nominal, quan l’efecte de no actualitzar els fluxos d’efectiu no sigui significatiu.", "Los pasivos financieros incluidos en esta categoría se valoran inicialmente por el coste, que equivale al valor razonable de la contraprestación recibida. Los costes de transacción y las comisiones financieras que se originen en estas deudas con terceros se registran en la cuenta de pérdidas y ganancias en el momento del reconocimiento inicial. Los débitos por operaciones comerciales con vencimiento no superior a un año y que no tengan un tipo de interés contractual, así como las fianzas, cuyo importe se espera pagar en el corto plazo, se valoran por su valor nominal cuando el efecto de no actualizar los flujos de efectivo no sea significativo."],
    ["i", "Valoració posterior", "Valoración posterior"],
    ["p", "Els passius financers inclosos en aquesta categoria s’han de valorar pel seu cost amortitzat. Els interessos meritats es comptabilitzen en el compte de pèrdues i guanys, aplicant el mètode del tipus d’interès efectiu. Els dèbits amb venciment no superior a un any que, d’acord amb el que s’ha comentat en l’apartat anterior, es valoren inicialment pel seu valor nominal, es continuen valorant per l’import esmentat.", "Los pasivos financieros incluidos en esta categoría se valoran por su coste amortizado. Los intereses devengados se contabilizan en la cuenta de pérdidas y ganancias aplicando el método del tipo de interés efectivo. Los débitos con vencimiento no superior a un año que, de acuerdo con lo comentado en el apartado anterior, se valoren inicialmente por su valor nominal, continúan valorándose por dicho importe."],
    ["p", "La societat dona de baixa els passius financers quan l’obligació s’hagi extingit, registrant en el compte de pèrdues i guanys de l’exercici quan tingui lloc qualsevol diferència entre el valor en llibres d’aquests passius o part d’aquests que s’hagi donat de baixa i la contraprestació pagada, inclosos els costos de transacció atribuïbles.", "La sociedad da de baja los pasivos financieros cuando la obligación se ha extinguido, registrando en la cuenta de pérdidas y ganancias del ejercicio en que tenga lugar cualquier diferencia entre el valor en libros de dichos pasivos, o de la parte dada de baja, y la contraprestación pagada, incluidos los costes de transacción atribuibles."],
    ["h", "4.11. Tresoreria", "4.11. Tesorería"],
    ["p", "La tresoreria està formada per l'efectiu en caixa, els saldos a favor de la societat en dipòsits bancaris a la vista i altres actius financers que siguin convertibles en efectiu i que tinguin un venciment en el moment de l'adquisició no superior a tres mesos.", "La tesorería está formada por el efectivo en caja, los saldos a favor de la sociedad en depósitos bancarios a la vista y otros activos financieros convertibles en efectivo con un vencimiento en el momento de la adquisición no superior a tres meses."],
    ["p", "Aquests actius han de presentar un risc poc significatiu de canvis de valor i formar part de la política de gestió ordinària de tresoreria de la societat.", "Estos activos deben presentar un riesgo poco significativo de cambios de valor y formar parte de la política de gestión ordinaria de tesorería de la sociedad."],
    ["p", "Els saldos de tresoreria es valoren pel seu valor nominal, sens perjudici dels criteris específics aplicables als saldos denominats en moneda estrangera.", "Los saldos de tesorería se valoran por su valor nominal, sin perjuicio de los criterios específicos aplicables a los saldos denominados en moneda extranjera."],
    ["h", "4.12. Ajustaments per periodificació", "4.12. Ajustes por periodificación"],
    ["p", "Els ajustaments per periodificació d'actiu inclouen les despeses pagades durant l'exercici que corresponen a exercicis futurs, així com els ingressos registrats durant l'exercici que corresponen a períodes posteriors.", "Los ajustes por periodificación de activo incluyen los gastos pagados durante el ejercicio que corresponden a ejercicios futuros, así como los ingresos registrados durante el ejercicio que corresponden a periodos posteriores."],
    ["p", "Els ajustaments per periodificació de passiu inclouen els ingressos cobrats durant l'exercici que corresponen a exercicis futurs, així com les despeses meritades i pendents de pagament que s'han de reconèixer en l'exercici corresponent.", "Los ajustes por periodificación de pasivo incluyen los ingresos cobrados durante el ejercicio que corresponden a ejercicios futuros, así como los gastos devengados y pendientes de pago que deben reconocerse en el ejercicio correspondiente."],
    ["p", "Aquests ajustaments es registren d'acord amb el principi de meritació, amb l'objectiu que els ingressos i les despeses s'imputin a l'exercici al qual corresponen.", "Estos ajustes se registran de acuerdo con el principio de devengo, con el objetivo de que los ingresos y los gastos se imputen al ejercicio al que corresponden."],
    ["p", "No es reconeixen com a actius per periodificació els desemborsaments que no compleixin els requisits de reconeixement d'un actiu, com ara les despeses de publicitat, promoció o formació, que es registren com a despesa quan s'incorren.", "No se reconocen como activos por periodificación los desembolsos que no cumplan los requisitos de reconocimiento de un activo, como los gastos de publicidad, promoción o formación, que se registran como gasto cuando se incurren."],
    ["h", "4.13. Despeses de personal", "4.13. Gastos de personal"],
    ["p", "Les despeses de personal es registren d'acord amb el principi de meritació i comprenen totes les remuneracions i contraprestacions meritades pels treballadors com a conseqüència dels serveis prestats durant l'exercici.", "Los gastos de personal se registran de acuerdo con el principio de devengo y comprenden todas las remuneraciones y contraprestaciones devengadas por los trabajadores como consecuencia de los servicios prestados durante el ejercicio."],
    ["p", "S'hi inclouen les retribucions salarials, les cotitzacions socials a càrrec de l'empresa, les indemnitzacions i altres conceptes relacionats amb el personal.", "Se incluyen las retribuciones salariales, las cotizaciones sociales a cargo de la empresa, las indemnizaciones y otros conceptos relacionados con el personal."],
    ["p", "La societat no té assumits compromisos per pensions ni altres obligacions de prestacions posteriors a l'ocupació més enllà de les cotitzacions legalment obligatòries a la Caixa Andorrana de Seguretat Social (CASS), llevat que existeixin compromisos addicionals que s'hagin de reconèixer d'acord amb la normativa aplicable.", "La sociedad no tiene asumidos compromisos por pensiones ni otras obligaciones de prestaciones posteriores al empleo más allá de las cotizaciones legalmente obligatorias a la Caja Andorrana de Seguridad Social (CASS), salvo que existan compromisos adicionales que deban reconocerse de acuerdo con la normativa aplicable."],
    ["h", "4.14. Transaccions en moneda estrangera", "4.14. Transacciones en moneda extranjera"],
    ["p", "La moneda amb què actua l'empresa és l'euro, i la seva valoració inicial serà amb l'aplicació del tipus de canvi que es produeixi en la transacció perquè se'n reconegui el registre en comptabilitat.", "La moneda con la que opera la empresa es el euro, y su valoración inicial se realiza aplicando el tipo de cambio vigente en la fecha de la transacción para su registro contable."],
    ["p", "Les diferències de canvi produïdes a les diferents transaccions s'imputaran al compte de pèrdues i guanys o al patrimoni net, en funció de cada element patrimonial.", "Las diferencias de cambio producidas en las diferentes transacciones se imputan a la cuenta de pérdidas y ganancias o al patrimonio neto, en función de cada elemento patrimonial."],
    ["h", "4.15. Classificació de saldos entre corrent i no corrent", "4.15. Clasificación de saldos entre corriente y no corriente"],
    ["p", "En el balanç de situació, els actius i passius es classifiquen en corrents i no corrents d'acord amb els criteris establerts pel Pla General de Comptabilitat.", "En el balance de situación, los activos y pasivos se clasifican en corrientes y no corrientes de acuerdo con los criterios establecidos por el Plan General de Contabilidad."],
    ["p", "Amb caràcter general, es classifiquen com a corrents els actius que s'espera realitzar, vendre o consumir en el curs normal del cicle d'explotació, els que es mantenen principalment amb finalitats de negociació, els que s'espera realitzar dins dels dotze mesos següents a la data de tancament i els elements de tresoreria i equivalents, llevat que tinguin restriccions que n'impedeixin l'ús.", "Con carácter general, se clasifican como corrientes los activos que se espera realizar, vender o consumir en el curso normal del ciclo de explotación, los que se mantienen principalmente con fines de negociación, los que se espera realizar dentro de los doce meses siguientes a la fecha de cierre y los elementos de tesorería y equivalentes, salvo que tengan restricciones que impidan su uso."],
    ["p", "Els passius es classifiquen com a corrents quan s'espera liquidar-los en el curs normal del cicle d'explotació, quan es mantenen principalment amb finalitats de negociació, quan han de ser liquidats dins dels dotze mesos següents al tancament o quan la societat no disposa del dret incondicional d'ajornar-ne la liquidació durant almenys dotze mesos.", "Los pasivos se clasifican como corrientes cuando se espera liquidarlos en el curso normal del ciclo de explotación, cuando se mantienen principalmente con fines de negociación, cuando deben liquidarse dentro de los doce meses siguientes al cierre o cuando la sociedad no dispone del derecho incondicional de aplazar su liquidación durante al menos doce meses."],
    ["p", "La resta d'actius i passius es classifiquen com a no corrents.", "El resto de activos y pasivos se clasifican como no corrientes."],
    ["h", "4.16. Reconeixement d'ingressos i despeses", "4.16. Reconocimiento de ingresos y gastos"],
    ["p", "Els ingressos i les despeses s’ imputen en funció del criteri de meritació, és a dir, quan es produeix el corrent real de béns i serveis que aquests representa, amb independència del moment en què es produeixi el corrent monetari o financer que se’n deriva. Aquest ingressos es valoren pel valor raonable de la contraprestació rebuda, deduïts els descomptes i impostos.", "Los ingresos y los gastos se imputan en función del criterio de devengo, es decir, cuando se produce la corriente real de bienes y servicios que representan, con independencia del momento en que se produzca la corriente monetaria o financiera derivada de ellos. Estos ingresos se valoran por el valor razonable de la contraprestación recibida, deducidos los descuentos e impuestos."],
    ["p", "El reconeixement dels ingressos per vendes es produeixen en el moment en què s’ han de transferir al comprador els riscos i beneficis significatius inherents a la propietat del bé venut, i no es manté la gestió corrent sobre aquest bé, ni es reté el control efectiu sobre aquest.", "El reconocimiento de los ingresos por ventas se produce en el momento en que se han transferido al comprador los riesgos y beneficios significativos inherentes a la propiedad del bien vendido, y no se mantiene la gestión corriente sobre dicho bien ni se retiene el control efectivo sobre el mismo."],
    ["p", "Els ingressos  per prestació de serveis es reconeixen considerant el grau de realització de la prestació a la data de balanç, sempre que el resultat de la transacció pugui ser estimat amb fiabilitat.", "Los ingresos por prestación de servicios se reconocen considerando el grado de realización de la prestación a la fecha del balance, siempre que el resultado de la transacción pueda estimarse con fiabilidad."],
    ["p", "Els interessos rebuts d’ actius financers es reconeixen utilitzant el mètode de tipus d’ interès efectiu. En tot cas, els interessos meritats desprès de l’ adquisició es reconeixen com a ingressos en el compte de pèrdues i guanys.", "Los intereses recibidos de activos financieros se reconocen utilizando el método del tipo de interés efectivo. En todo caso, los intereses devengados después de la adquisición se reconocen como ingresos en la cuenta de pérdidas y ganancias."],
    ["h", "4.17. Subvencions, donacions i llegats.", "4.17. Subvenciones, donaciones y legados."],
    ["p", "Les subvencions, donacions i llegats es registren pel seu valor raonable, d’acord amb els criteris següents:", "Las subvenciones, donaciones y legados se registran por su valor razonable, de acuerdo con los criterios siguientes:"],
    ["bullets", [
      ["Quan han estat atorgats per socis o propietaris no constitueixen ingressos i es registren directament en els fons propis.", "Cuando han sido otorgados por socios o propietarios no constituyen ingresos y se registran directamente en los fondos propios."],
      ["Quan tenen caràcter de reintegrables es registren com a passius.", "Cuando tienen carácter de reintegrables se registran como pasivos."],
      ["Quan tenen caràcter de no reintegrables s’imputen, amb caràcter general, al compte de pèrdues i guanys de l’exercici, excepte en els casos següents, en què es registren com a ingressos a distribuir dins de l’apartat “altres deutes” i s’imputen a resultats d’acord amb els criteris següents:", "Cuando tienen carácter de no reintegrables se imputan, con carácter general, a la cuenta de pérdidas y ganancias del ejercicio, excepto en los casos siguientes, en que se registran como ingresos a distribuir dentro del apartado «otras deudas» y se imputan a resultados de acuerdo con los criterios siguientes:"],
    ]],
    ["numbered", [
      ["Subvenció, donació o llegat per finançar un corrent específic de despeses: es porta a resultats en el mateix exercici en què es meriten les despeses finançades.", "Subvención, donación o legado para financiar una corriente específica de gastos: se lleva a resultados en el mismo ejercicio en que se devengan los gastos financiados."],
      ["Subvenció, donació o llegat relacionat amb un actiu: es porta com a ingressos de l’exercici en proporció a la dotació a l’amortització efectuada en aquest període per a l’element mencionat o, si escau, quan es produeix l’alienació, la correcció valorativa per deteriorament o la baixa en el balanç.", "Subvención, donación o legado relacionado con un activo: se lleva como ingreso del ejercicio en proporción a la dotación a la amortización efectuada en ese periodo para el elemento mencionado o, en su caso, cuando se produce la enajenación, la corrección valorativa por deterioro o la baja en el balance."],
      ["Subvenció, donació o llegat relacionat amb la cancel·lació de passius o de deutes: es porta com a ingressos de l’exercici en què es produeixi aquesta cancel·lació, excepte en el cas que s’atorguen en relació amb el finançament específic d’un actiu, en què la imputació es realitza en funció de l’element finançat.", "Subvención, donación o legado relacionado con la cancelación de pasivos o deudas: se lleva como ingreso del ejercicio en que se produzca dicha cancelación, excepto cuando se otorgan en relación con la financiación específica de un activo, en cuyo caso la imputación se realiza en función del elemento financiado."],
    ]],
    ["h", "4.18. Actius no corrents mantinguts per a la venda", "4.18. Activos no corrientes mantenidos para la venta"],
    ["p", "La societat classifica un actiu no corrent com a mantingut per a la venda quan el seu valor comptable es preveu recuperar principalment mitjançant la seva venda, en lloc del seu ús continuat, sempre que es compleixin les condicions establertes pel Pla General de Comptabilitat.", "La sociedad clasifica un activo no corriente como mantenido para la venta cuando se prevé recuperar su valor contable principalmente a través de su venta, en lugar de por su uso continuado, siempre que se cumplan las condiciones establecidas por el Plan General de Contabilidad."],
    ["p", "Aquests actius es valoren, en el moment de la classificació, pel menor entre el seu valor comptable i el seu valor raonable menys els costos de venda.", "Estos activos se valoran, en el momento de su clasificación, por el menor entre su valor contable y su valor razonable menos los costes de venta."],
    ["p", "Els actius classificats com a mantinguts per a la venda deixen d'amortitzar-se a partir del moment en què compleixen els requisits de classificació.", "Los activos clasificados como mantenidos para la venta dejan de amortizarse a partir del momento en que cumplen los requisitos de clasificación."],
    ["p", "A la data de tancament de l'exercici, la societat revisa el valor d'aquests actius i registra les correccions valoratives que corresponguin.", "A la fecha de cierre del ejercicio, la sociedad revisa el valor de estos activos y registra las correcciones valorativas que correspondan."],
    ["h", "4.19. Transaccions entre parts vinculades", "4.19. Transacciones entre partes vinculadas"],
    ["p", "Les operacions realitzades entre la societat i les parts vinculades es comptabilitzen d'acord amb la seva naturalesa econòmica i amb els criteris establerts pel Pla General de Comptabilitat.", "Las operaciones realizadas entre la sociedad y las partes vinculadas se contabilizan de acuerdo con su naturaleza económica y con los criterios establecidos por el Plan General de Contabilidad."],
    ["p", "Amb caràcter general, les operacions entre empreses del grup i altres parts vinculades es registren inicialment pel seu valor raonable, llevat dels casos en què la normativa comptable estableixi un tractament específic.", "Con carácter general, las operaciones entre empresas del grupo y otras partes vinculadas se registran inicialmente por su valor razonable, salvo en los casos en que la normativa contable establezca un tratamiento específico."],
    ["p", "Les operacions es realitzen d'acord amb les condicions pactades entre les parts i amb els criteris de valoració que siguin aplicables.", "Las operaciones se realizan de acuerdo con las condiciones pactadas entre las partes y con los criterios de valoración que sean aplicables."],
    ["p", "Els preus de transferència de les operacions vinculades s'han de determinar i documentar d'acord amb la normativa fiscal vigent al Principat d'Andorra.", "Los precios de transferencia de las operaciones vinculadas deben determinarse y documentarse de acuerdo con la normativa fiscal vigente en el Principado de Andorra."],
    ["p", "La societat informa en la memòria sobre les operacions amb parts vinculades que siguin significatives, indicant-ne la naturalesa, els imports i els saldos pendents, així com qualsevol altra informació exigida per la normativa comptable.", "La sociedad informa en la memoria sobre las operaciones con partes vinculadas que sean significativas, indicando su naturaleza, los importes y los saldos pendientes, así como cualquier otra información exigida por la normativa contable."],
    ["h", "4.20. Impost sobre societats", "4.20. Impuesto sobre sociedades"],
    ["p", "La Llei 5/2023, del 19 de gener, de mesures per a la reforma de la imposició directa i de modificació d’altres normes tributàries i duaneres, és la norma actualment vigent en matèria d’impost sobre societats al Principat d’Andorra. Aquesta llei introdueix modificacions en el règim fiscal aplicable a les societats, mantenint el tipus de gravamen general en el 10%, i substitueix la regulació prèvia establerta per la Llei 95/2010, del 29 de desembre, vigent des de l’1 de gener de 2012 i modificada l’1 de desembre de 2012.", "La Ley 5/2023, de 19 de enero, de medidas para la reforma de la imposición directa y de modificación de otras normas tributarias y aduaneras, es la norma actualmente vigente en materia de impuesto sobre sociedades en el Principado de Andorra. Esta ley introduce modificaciones en el régimen fiscal aplicable a las sociedades, manteniendo el tipo de gravamen general en el 10 %, y sustituye la regulación previa establecida por la Ley 95/2010, de 29 de diciembre, vigente desde el 1 de enero de 2012 y modificada el 1 de diciembre de 2012."],
    ["p", "La despesa o ingrés per impost sobre beneficis de l’exercici comprèn la part relativa a la despesa o ingrés per l’impost corrent i la part corresponent a la despesa o ingrés per l’impost diferit.", "El gasto o ingreso por impuesto sobre beneficios del ejercicio comprende la parte relativa al gasto o ingreso por el impuesto corriente y la parte correspondiente al gasto o ingreso por el impuesto diferido."],
    ["p", "L’impost corrent és la quantitat que satisfà l’empresa com a conseqüència de les liquidacions fiscals de l’impost sobre el benefici relatives a un exercici. Les deduccions i altres avantatges fiscals en la quota de l’impost, exclosos les retencions i els pagaments a compte, així com les pèrdues fiscals compensables d’exercicis anteriors i aplicades efectivament en aquest, donen lloc a un import menor de l’impost corrent.", "El impuesto corriente es la cantidad que satisface la empresa como consecuencia de las liquidaciones fiscales del impuesto sobre el beneficio relativas a un ejercicio. Las deducciones y otras ventajas fiscales en la cuota del impuesto, excluidas las retenciones y los pagos a cuenta, así como las pérdidas fiscales compensables de ejercicios anteriores y aplicadas efectivamente en este, dan lugar a un menor importe del impuesto corriente."],
    ["p", "La despesa o ingrés per impost diferit es correspon amb el reconeixement i la cancel·lació dels passius i els actius per impost diferit.", "El gasto o ingreso por impuesto diferido se corresponde con el reconocimiento y la cancelación de los pasivos y los activos por impuesto diferido."],
    ["p", "En general, els passius per impost diferit es reconeixen per totes les diferències temporals imposables. Per altra banda, d’acord amb el principi de prudència, els actius per impost diferit només es reconeixen en la mesura que resulti probable que la Societat disposi de guanys fiscals futurs que permetin l’aplicació d’aquests actius.", "En general, los pasivos por impuesto diferido se reconocen por todas las diferencias temporarias imponibles. Por otra parte, de acuerdo con el principio de prudencia, los activos por impuesto diferido solo se reconocen en la medida en que resulte probable que la Sociedad disponga de ganancias fiscales futuras que permitan su aplicación."],
  ];
  const blocks: Block[] = segs.map((s): Block => {
    if (s[0] === "static") return { t: "static", head: ["", c.t("Anys vida útil estimada", "Años de vida útil estimada")], rows: s[1].map(([ca, es], i) => [c.t(ca, es), s[2][i]]) };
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
  // Plantilla para sociedades: provisional («Test») hasta tener el texto definitivo.
  const societats = items.map((it) => ({ ...it, body: "Test" }));
  const templates = [
    { key: "bc", label: c.t("Empreses de BC", "Empresas de BC"), items },
    { key: "societats", label: c.t("Societats", "Sociedades"), items: societats },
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
        // Texto de la plantilla de Strategos (editable): introduce los cuadros de saldos y transacciones.
        def: c.t(
          "El detall dels saldos i transaccions amb parts vinculades és el següent:",
          "El detalle de los saldos y transacciones con partes vinculadas es el siguiente:",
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
