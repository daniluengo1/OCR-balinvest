/*
 * Página de resumen del informe mensual: cifras principales, gráficos, cuentas que más cambian e indicadores.
 * Sale de las tablas del informe ya calculadas, así que incluye los cambios hechos a mano.
 */
import { dataCurta, mesos, tr, type Base, type Informe } from "./informe";

/** Cuenta de ingresos o gastos; importes acumulados y con signo natural (los dos en positivo). */
export type CompteVar = { acc: string; nom: string; ingres: boolean; act: number; ant: number };
/** bo: 1 = mejor si sube, -1 = mejor si baja, 0 = sin valorar. */
export type Xifra = { key: string; nom: string; act: number | null; ant: number | null; bo: 1 | 0 | -1; refAnt: string };
export type Indicador = Xifra & { format: "pct" | "eur" | "ratio"; explica: string };
export type Serie = { act: (number | null)[]; ant: (number | null)[] };
export type Resum = {
  xifres: Xifra[];
  indicadors: Indicador[];
  comptes: CompteVar[];
  /** Los importes por cuenta no incluyen los cambios manuales, que son por línea. */
  notaComptes: string;
  etiquetes: { pig: string[]; mesos: string[] };
  vendes: Serie;
  resultat: Serie;
  tresoreria: Serie;
};

/** Filas del balance que suman las deudas; `admin` (Hacienda y CASS) se resta. */
export const DEUTES = ["deuteslt", "grupslt", "deutesct", "grupsct"];

const r2 = (x: number) => Math.round(x * 100) / 100 || 0;
const div = (a: number | null, b: number | null) => (a === null || b === null || b < 0.005 ? null : a / b);

export function ferResum(b: Base, inf: Pick<Informe, "pig" | "pigAnt" | "actiu" | "passiu">): Resum {
  const t = tr(b.lang);
  const { any, mes } = b.op;
  const tot = inf.pig.cols.length - 1;
  const { pig, pigAnt, actiu, passiu } = inf;
  // Sin datos del año anterior no hay comparación (empresa nueva o Excel sin ese año)
  const hiHaPig = b.filesPig.some((f) => pigAnt.v[f.key]?.[tot]);
  const hiHaBal = Boolean(actiu.v.total[1] || passiu.v.total[1]);
  const P = (k: string): [number, number | null] => [pig.v[k][tot]!, hiHaPig ? pigAnt.v[k][tot]! : null];
  const B = (x: typeof actiu, k: string): [number, number | null] => [x.v[k][0]!, hiHaBal ? x.v[k][1]! : null];
  type Par = [number | null, number | null];
  const op = (f: (...xs: number[]) => number | null, ...ps: Par[]): Par => [0, 1].map((i) => (ps.some((p) => p[i] === null) ? null : f(...ps.map((p) => p[i]!)))) as Par;

  const refPig = String(any - 1);
  const refBal = dataCurta(b.dates[1]);
  const x = (key: string, ca: string, es: string, [act, ant]: Par, bo: Xifra["bo"], bal = false): Xifra => ({ key, nom: t(ca, es), act, ant, bo, refAnt: bal ? refBal : refPig });
  const deutes = op((...v) => r2(v.slice(0, 4).reduce((a, n) => a + n, 0) - v[4]), ...DEUTES.map((k) => B(passiu, k)), [b.admin[0], b.admin[1]]);
  const xifres = [
    x("negocis", "Vendes", "Ventas", P("negocis"), 1),
    x("despeses", "Despeses d’explotació", "Gastos de explotación", op((v) => r2(-v), P("totdesp")), 0),
    x("rex", "Resultat de l’exercici", "Resultado del ejercicio", P("rex"), 1),
    x("treso", "Tresoreria", "Tesorería", B(actiu, "treso"), 1, true),
    x("deutes", "Deutes", "Deudas", deutes, 0, true),
  ];

  const ing = P("toting");
  const ebitda = op((r, a) => r2(r - a), P("rexpl"), P("amort"));
  const ind = (key: string, ca: string, es: string, v: Par, bo: Xifra["bo"], format: Indicador["format"], explica: string, bal = false): Indicador => ({ ...x(key, ca, es, v, bo, bal), format, explica });
  const consum = P("consum");
  const indicadors = [
    // Con compras de menos del 1 % de los ingresos (empresa de servicios) no dice nada
    ...([0, 1].some((i) => Math.abs(consum[i] ?? 0) > 0.01 * Math.abs(ing[i] ?? 0))
      ? [ind("mbrut", "Marge brut", "Margen bruto", op((i, c) => div(i + c, i), ing, consum), 1, "pct", t("Part dels ingressos que queda després del cost de mercaderies i materials.", "Parte de los ingresos que queda después del coste de mercaderías y materiales."))]
      : []),
    ind("ebitda", "EBITDA", "EBITDA", ebitda, 1, "eur", t("El que genera l’activitat abans d’amortitzacions, interessos i impostos.", "Lo que genera la actividad antes de amortizaciones, intereses e impuestos.")),
    ind("mebitda", "EBITDA sobre ingressos", "EBITDA sobre ingresos", op(div, ebitda, ing), 1, "pct", t("EBITDA de cada 100 € d’ingressos.", "EBITDA de cada 100 € de ingresos.")),
    ind("mnet", "Marge net", "Margen neto", op(div, P("rex"), ing), 1, "pct", t("Benefici final de cada 100 € d’ingressos.", "Beneficio final de cada 100 € de ingresos.")),
    ...(P("personal").some(Boolean) ? [ind("personal", "Personal sobre ingressos", "Personal sobre ingresos", op((p, i) => div(-p, i), P("personal"), ing), -1, "pct", t("Part dels ingressos que es destina a sous i càrregues socials.", "Parte de los ingresos que se destina a sueldos y cargas sociales."))] : []),
    ind("liquidesa", "Liquiditat", "Liquidez", op(div, B(actiu, "ac"), B(passiu, "pc")), 1, "ratio", t("Actiu corrent per cada euro que s’ha de pagar a curt termini. Per sota d’1, pot faltar liquiditat.", "Activo corriente por cada euro que hay que pagar a corto plazo. Por debajo de 1, puede faltar liquidez."), true),
    ind("endeutament", "Endeutament", "Endeudamiento", op((l, c, a) => div(l + c, a), B(passiu, "pnc"), B(passiu, "pc"), B(actiu, "total")), -1, "pct", t("Part de l’actiu finançada amb deutes, també amb proveïdors i Hisenda.", "Parte del activo financiada con deudas, también con proveedores y Hacienda."), true),
  ].filter((i) => i.act !== null);

  const serie = (k: string): Serie => {
    const n = pig.v[k].slice(0, tot).filter((v) => v !== null).length;
    return { act: pig.v[k].slice(0, n), ant: hiHaPig ? pigAnt.v[k].slice(0, n) : [] };
  };
  // El último punto es el del balance, por si se ha cambiado a mano
  const treso: Serie = { act: b.tresoreria.act.slice(0, mes), ant: b.tresoreria.ant.slice(0, mes) };
  treso.act[mes - 1] = actiu.v.treso[0];
  if (b.op.bal === "mes" && hiHaBal) treso.ant[mes - 1] = actiu.v.treso[1];

  return {
    xifres,
    indicadors,
    comptes: hiHaPig ? b.comptes : [],
    notaComptes:
      Object.keys(pig.mod).length || Object.keys(pigAnt.mod).length
        ? t("Els imports per compte no inclouen els canvis fets a mà a la PiG.", "Los importes por cuenta no incluyen los cambios hechos a mano en la PyG.")
        : "",
    etiquetes: { pig: pig.cols.slice(0, tot).map((c) => (tot === 12 ? c.slice(0, 3) : c)), mesos: mesos(b.lang).map((m) => m.slice(0, 3)) },
    vendes: serie("negocis"),
    resultat: serie("rex"),
    tresoreria: treso,
  };
}

export function textosResum(inf: Informe) {
  const t = tr(inf.lang);
  const { any, mes } = inf.op;
  const fins = `${t("gener", "enero")}${mes > 1 ? `-${mesos(inf.lang)[mes - 1].toLowerCase()}` : ""}`;
  return {
    resum: t("Resum", "Resumen"),
    grafics: t("Gràfics", "Gráficos"),
    acumulat: `${t("Acumulat", "Acumulado")} ${fins} ${any}`,
    vendes: t("Vendes", "Ventas"),
    resultat: t("Resultat", "Resultado"),
    tresoreria: t("Tresoreria a final de mes", "Tesorería a fin de mes"),
    canvis: t("Què ha canviat més", "Qué ha cambiado más"),
    canvisSub: t(`Comptes amb més variació, ${fins} ${any} i ${any - 1}`, `Cuentas con más variación, ${fins} ${any} y ${any - 1}`),
    senseAnt: t(`No hi ha dades de ${any - 1} per comparar.`, `No hay datos de ${any - 1} para comparar.`),
    senseCanvis: t("Cap compte ha canviat.", "Ninguna cuenta ha cambiado."),
    compte: t("Compte", "Cuenta"),
    indicadors: t("Indicadors", "Indicadores"),
    indicador: t("Indicador", "Indicador"),
    ingres: t("ingrés", "ingreso"),
    despesa: t("despesa", "gasto"),
    millora: t("millora", "mejora"),
    empitjora: t("empitjora", "empeora"),
    similar: "similar",
    efecte: t("Efecte en el resultat", "Efecto en el resultado"),
    anterior: t("Anterior", "Anterior"),
    notaDeutes: t(
      `Deutes: les del balanç a llarg i curt termini, amb el grup incloses, sense proveïdors, Hisenda ni CASS. Tresoreria, deutes, liquiditat i endeutament es comparen amb el ${dataCurta(inf.dates[1])}.`,
      `Deudas: las del balance a largo y corto plazo, incluidas las del grupo, sin proveedores, Hacienda ni CASS. Tesorería, deudas, liquidez y endeudamiento se comparan con el ${dataCurta(inf.dates[1])}.`,
    ),
    notaEbitda: t("EBITDA = resultat de l’explotació sense la línia d’amortització, deteriorament i venda de l’immobilitzat.", "EBITDA = resultado de la explotación sin la línea de amortización, deterioro y venta del inmovilizado."),
    tercers: t("Clients i proveïdors", "Clientes y proveedores"),
    clients: t("Qui em deu", "Quién me debe"),
    proveidors: t("A qui dec", "A quién debo"),
    antiguitat: t("Antiguitat", "Antigüedad"),
    trams: [
      t("Sense vèncer", "Sin vencer"),
      t("Vençut d’1 a 30 dies", "Vencido de 1 a 30 días"),
      t("Vençut de 31 a 60 dies", "Vencido de 31 a 60 días"),
      t("Vençut de 61 a 90 dies", "Vencido de 61 a 90 días"),
      t("Vençut de més de 90 dies", "Vencido de más de 90 días"),
    ],
    aFavor: t("Bestretes i saldos a favor", "Anticipos y saldos a favor"),
    totalPendent: t("Total pendent", "Total pendiente"),
    pendent: t("Pendent", "Pendiente"),
    vencut: t("Vençut", "Vencido"),
    retard: t("Dies de retard", "Días de retraso"),
    client: t("Client", "Cliente"),
    proveidor: t("Proveïdor", "Proveedor"),
    altres: (n: number) => t(`Altres (${n})`, `Otros (${n})`),
    cap: t("No hi ha res pendent.", "No hay nada pendiente."),
    notaTercers: t(
      `Saldos a ${dataCurta(inf.dates[0])}. Els dies de retard són els de la factura vençuda més antiga. Els cobraments, pagaments i abonaments sense assignar es descompten de les factures més antigues.`,
      `Saldos a ${dataCurta(inf.dates[0])}. Los días de retraso son los de la factura vencida más antigua. Los cobros, pagos y abonos sin asignar se descuentan de las facturas más antiguas.`,
    ),
  };
}

/** Importe sin decimales para el resumen: «-12.345 €». */
export const eur0 = (v: number | null) => (v === null ? "—" : `${(Math.round(v) || 0).toLocaleString("es-ES", { useGrouping: "always" })} €`);
export const valorInd = (i: Pick<Indicador, "format">, v: number | null) =>
  v === null ? "—" : i.format === "eur" ? eur0(v) : i.format === "pct" ? `${(Math.round(v * 1000) / 10 || 0).toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: "always" })} %` : v.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Variación respecto al anterior: texto, y si es buena (1), mala (-1) o no se valora (0). El % solo si el anterior era positivo. */
export function canvi(x: Pick<Xifra, "act" | "ant" | "bo">): { text: string; signe: 1 | 0 | -1; to: 1 | 0 | -1 } | null {
  if (x.act === null || x.ant === null) return null;
  const d = x.act - x.ant;
  const signe = Math.abs(d) < 0.5 ? 0 : d > 0 ? 1 : -1;
  const pct = x.ant > 0.005 ? ` (${d > 0 ? "+" : ""}${((d / x.ant) * 100).toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: "always" })} %)` : "";
  return { text: signe ? `${d > 0 ? "+" : ""}${eur0(d)}${pct}` : "=", signe, to: (signe * x.bo || 0) as 1 | 0 | -1 };
}
/** Lo mismo para un indicador; por debajo del 1 % o de un punto (0,05 en la liquidez) se considera similar. */
export function canviInd(i: Indicador): 1 | 0 | -1 {
  if (i.act === null || i.ant === null) return 0;
  const d = i.act - i.ant;
  return Math.abs(d) < (i.format === "eur" ? Math.max(1, Math.abs(i.ant) * 0.01) : i.format === "pct" ? 0.01 : 0.05) ? 0 : ((Math.sign(d) * i.bo || 0) as 1 | 0 | -1);
}
