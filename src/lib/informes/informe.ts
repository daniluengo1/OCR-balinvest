/*
 * Informe mensual (informe de tancament): PiG por meses o trimestres de dos años, comparativa y balance.
 * Código puro (sin BC ni Next): de aquí salen la pantalla, el PDF y el Excel.
 * Las cuentas de cada línea son las de Comptes Anuals (memoria/estats.ts), para que ambos informes cuadren.
 */
import type { Lang } from "@/lib/i18n";
import { ACTIU, PASSIU, PIG, type Line } from "@/lib/memoria/estats";
import { matches, type Ledger } from "@/lib/memoria/ledger";

export type Vista = "mensual" | "trimestral";
/** Con qué se compara el balance: el mismo mes del año anterior o su cierre a 31/12. */
export type CompBalanc = "mes" | "any";
export type Opcions = { any: number; mes: number; vista: Vista; bal: CompBalanc; data: string };

export type Fila = {
  key: string;
  label: string;
  style?: "head" | "sub" | "indent" | "total";
  /** Suma de otras filas («-x» resta). Sin `sum` ni `head`, el importe sale de BC. */
  sum?: string[];
  /** Línea en blanco antes de la fila. */
  gap?: boolean;
};
export type Valors = Record<string, (number | null)[]>;
export type Taula = { files: Fila[]; cols: string[]; v: Valors };

export type Informe = {
  empresa: string;
  nrt: string;
  lang: Lang;
  op: Opcions;
  titol: string;
  dataInforme: string;
  /** Columnas de periodo (12 meses o 4 trimestres); la última columna de pig y pigAnt es el total. */
  pig: Taula;
  pigAnt: Taula;
  /** Índice, en pig.cols, del periodo que se compara. */
  periode: number;
  periodeNom: string;
  /** Columnas: periodo, periodo año anterior, acumulado, acumulado año anterior. */
  comp: Taula;
  /** Columnas: fecha de cierre y fecha comparada. */
  actiu: Taula;
  passiu: Taula;
  avisos: string[];
};

export const tr = (lang: Lang) => (ca: string, es: string) => (lang === "es" ? es : ca);
const r2 = (x: number) => Math.round(x * 100) / 100 || 0;

const MESOS = {
  ca: ["Gener", "Febrer", "Març", "Abril", "Maig", "Juny", "Juliol", "Agost", "Setembre", "Octubre", "Novembre", "Desembre"],
  es: ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"],
};
export const mesos = (lang: Lang) => MESOS[lang];

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
/** Último día del mes (mes 1-12). */
const fiMes = (y: number, m: number) => iso(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate());
export const dataCurta = (d: string) => d.split("-").reverse().join("/");
export function dataLlarga(d: string, lang: Lang): string {
  const [y, m, day] = d.split("-").map(Number);
  const nom = MESOS[lang][m - 1].toLowerCase();
  return lang === "es" ? `${day} de ${nom} de ${y}` : `${day} ${/^[ao]/.test(nom) ? "d’" : "de "}${nom} de ${y}`;
}

/** Opciones a partir de la URL; lo que falta o no es válido toma el valor por defecto (último mes cerrado). */
export function llegirOpcions(get: (k: string) => string | null | undefined, avui = new Date()): Opcions {
  const prev = new Date(Date.UTC(avui.getFullYear(), avui.getMonth() - 1, 1));
  const num = (k: string, min: number, max: number, def: number) => {
    const n = Number(get(k) || NaN);
    return Number.isInteger(n) && n >= min && n <= max ? n : def;
  };
  const data = get("data") ?? "";
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(data) && !Number.isNaN(Date.parse(data)) && new Date(data).toISOString().startsWith(data);
  return {
    any: num("any", 2000, 2100, prev.getUTCFullYear()),
    mes: num("mes", 1, 12, prev.getUTCMonth() + 1),
    vista: get("vista") === "trimestral" ? "trimestral" : "mensual",
    bal: get("bal") === "any" ? "any" : "mes",
    data: ok ? data : iso(avui.getFullYear(), avui.getMonth() + 1, avui.getDate()),
  };
}

/* ------------------------------ Líneas de la PiG ------------------------------ */

/** Cuentas de una o varias líneas de la PiG de Comptes Anuals. */
const de = (...keys: string[]) =>
  keys.flatMap((k) => {
    const l = PIG.find((x) => x.key === k);
    if (!l?.acc) throw new Error(`Línea de PiG desconocida: ${k}`);
    return l.acc;
  });

type Def = { key: string; ca: string; es: string; style?: Fila["style"]; sum?: string[]; acc?: string[]; gap?: boolean };

const PIG_INFORME: Def[] = [
  { key: "h1", ca: "I Ingressos d’explotació", es: "I Ingresos de explotación", style: "head" },
  { key: "negocis", ca: "1. Import net de la xifra de negocis", es: "1. Importe neto de la cifra de negocios", acc: de("xifra", "varexist", "treballs") },
  { key: "altresing", ca: "2. Altres ingressos d’explotació", es: "2. Otros ingresos de explotación", acc: de("altresing", "subv") },
  { key: "toting", ca: "Total ingressos d’explotació", es: "Total ingresos de explotación", style: "total", sum: ["negocis", "altresing"] },
  { key: "h2", ca: "II Despeses d’explotació", es: "II Gastos de explotación", style: "head", gap: true },
  { key: "consum", ca: "1. Consum de mercaderies, matèries primeres i altres materials", es: "1. Consumo de mercaderías, materias primas y otros materiales", acc: de("consmerc", "consmat") },
  { key: "personal", ca: "2. Despeses de personal", es: "2. Gastos de personal", style: "sub", sum: ["sous", "carregues", "altrespers"] },
  { key: "sous", ca: "a) Sous i salaris", es: "a) Sueldos y salarios", style: "indent", acc: de("sous") },
  { key: "carregues", ca: "b) Càrregues socials", es: "b) Cargas sociales", style: "indent", acc: de("carregues") },
  { key: "altrespers", ca: "c) Altres despeses de personal", es: "c) Otros gastos de personal", style: "indent", acc: de("altrespers") },
  { key: "amort", ca: "3. Amortització, deteriorament i resultats per venda o baixa de l’immobilitzat intangible i tangible", es: "3. Amortización, deterioro y resultados por enajenación o baja del inmovilizado intangible y material", acc: de("amort") },
  { key: "detcirc", ca: "4. Variació del deteriorament del circulant", es: "4. Variación del deterioro del circulante", acc: de("detcirc") },
  { key: "altres", ca: "5. Altres despeses d’explotació", es: "5. Otros gastos de explotación", style: "sub", sum: ["arrend", "repar", "serveis", "transports", "primes", "bancaris", "publicitat", "submin", "altserv", "tributs"] },
  { key: "arrend", ca: "Arrendaments i cànons", es: "Arrendamientos y cánones", style: "indent", acc: de("arrend") },
  { key: "repar", ca: "Reparacions i conservació", es: "Reparaciones y conservación", style: "indent", acc: de("repar") },
  { key: "serveis", ca: "Serveis de professionals independents", es: "Servicios de profesionales independientes", style: "indent", acc: de("serveis") },
  // Desglose de la plantilla de la línea «Altres despeses d'explotació» de Comptes Anuals (620, 624-627 y 629)
  { key: "transports", ca: "Transports", es: "Transportes", style: "indent", acc: ["624"] },
  { key: "primes", ca: "Primes d’assegurances", es: "Primas de seguros", style: "indent", acc: ["625"] },
  { key: "bancaris", ca: "Serveis bancaris i similars", es: "Servicios bancarios y similares", style: "indent", acc: ["626"] },
  { key: "publicitat", ca: "Publicitat, propaganda i relacions públiques", es: "Publicidad, propaganda y relaciones públicas", style: "indent", acc: ["627"] },
  { key: "submin", ca: "Subministraments", es: "Suministros", style: "indent", acc: de("submin") },
  { key: "altserv", ca: "Altres serveis", es: "Otros servicios", style: "indent", acc: ["620", "629"] },
  { key: "tributs", ca: "Altres tributs", es: "Otros tributos", style: "indent", acc: de("tributs") },
  { key: "totdesp", ca: "Total despeses d’explotació", es: "Total gastos de explotación", style: "total", sum: ["consum", "personal", "amort", "detcirc", "altres"] },
  { key: "rexpl", ca: "Resultat de l’explotació", es: "Resultado de la explotación", style: "total", sum: ["toting", "totdesp"], gap: true },
  { key: "fin", ca: "III Resultat financer", es: "III Resultado financiero", style: "sub", sum: ["finl"], gap: true },
  { key: "finl", ca: "1. Resultat financer", es: "1. Resultado financiero", acc: de("ingfin", "despfin", "vrfin", "canvi", "detfin") },
  { key: "rop", ca: "Resultat de les operacions", es: "Resultado de las operaciones", style: "total", sum: ["rexpl", "fin"], gap: true },
  { key: "nr", ca: "IV Altres ingressos i despeses no recurrents", es: "IV Otros ingresos y gastos no recurrentes", style: "sub", sum: ["ingnr", "despnr"], gap: true },
  { key: "ingnr", ca: "Ingressos no recurrents", es: "Ingresos no recurrentes", style: "indent", acc: de("ingnr") },
  { key: "despnr", ca: "Despeses no recurrents", es: "Gastos no recurrentes", style: "indent", acc: de("despnr") },
  { key: "rai", ca: "Resultat abans d’impostos", es: "Resultado antes de impuestos", style: "total", sum: ["rop", "nr"], gap: true },
  { key: "impost", ca: "V Impost sobre beneficis", es: "V Impuesto sobre beneficios", acc: de("impost") },
  { key: "rex", ca: "Resultat de l’exercici", es: "Resultado del ejercicio", style: "total", sum: ["rai", "impost"] },
  { key: "divid", ca: "VI Dividends a compte pagats als socis", es: "VI Dividendos a cuenta pagados a los socios", gap: true },
  { key: "cash", ca: "CASH FLOW", es: "CASH FLOW", style: "total", sum: ["rex", "-amort", "divid"] },
];

/** Rellena las filas `sum` de cada columna (en varias pasadas: una suma puede depender de otra posterior). */
function totals(files: Fila[], v: Valors, n: number) {
  const pend = new Set(files.filter((f) => f.sum).map((f) => f.key));
  while (pend.size) {
    const antes = pend.size;
    for (const f of files) {
      if (!f.sum || !pend.has(f.key)) continue;
      const parts = f.sum.map((k) => (k[0] === "-" ? { k: k.slice(1), s: -1 } : { k, s: 1 }));
      if (parts.some((p) => pend.has(p.k))) continue;
      v[f.key] = Array.from({ length: n }, (_, i) => (parts.some((p) => v[p.k][i] === null) ? null : r2(parts.reduce((a, p) => a + p.s * v[p.k][i]!, 0))));
      pend.delete(f.key);
    }
    if (pend.size === antes) throw new Error("Suma circular");
  }
}

/** Variación y % sobre el valor anterior (sin % si no había importe). El signo del % es el de la variación. */
export const variacio = (a: number | null, b: number | null): [number | null, number | null] => {
  if (a === null || b === null) return [null, null];
  const d = r2(a - b);
  return [d, Math.abs(b) < 0.005 ? null : d / Math.abs(b)];
};

/* ---------------------------------- Cálculo ---------------------------------- */

export function buildInforme(L: Ledger, info: { name: string; nrt: string }, op: Opcions, lang: Lang): Informe {
  const t = tr(lang);
  const { any, mes, vista } = op;
  const ant = any - 1;
  const noms = MESOS[lang];
  const grups = vista === "mensual" ? Array.from({ length: 12 }, (_, i) => [i]) : [0, 1, 2, 3].map((q) => [q * 3, q * 3 + 1, q * 3 + 2]);
  const cols = [...(vista === "mensual" ? noms : ["1T", "2T", "3T", "4T"]), "Total"];
  const filesPig: Fila[] = PIG_INFORME.map(({ ca, es, acc: _acc, ...f }) => ({ ...f, label: t(ca, es) }));

  /** PiG de un año hasta el mes de cierre; los periodos posteriores quedan vacíos. */
  const pigDe = (y: number): { taula: Taula; res: number; fora: string[] } => {
    const chg = [...L.chgByMonth(y)];
    const div = L.dividendsByMonth(y);
    const v: Valors = {};
    const col = (ms: number[], mov: (m: number) => number) => {
      const dins = ms.filter((m) => m < mes);
      return dins.length ? r2(-dins.reduce((a, m) => a + mov(m), 0)) : null;
    };
    for (const d of PIG_INFORME) {
      if (d.sum || d.style === "head") continue;
      const perMes = new Array<number>(12).fill(0);
      if (d.key === "divid") div.forEach((x, m) => (perMes[m] = x));
      else for (const [acc, ms] of chg) if (matches(acc, d.acc!)) ms.forEach((x, m) => (perMes[m] += x));
      const per = grups.map((g) => col(g, (m) => perMes[m]));
      v[d.key] = [...per, r2(per.reduce<number>((a, x) => a + (x ?? 0), 0))];
    }
    totals(filesPig, v, cols.length);
    const acum = (ms: number[]) => ms.slice(0, mes).reduce((a, x) => a + x, 0);
    const totes = PIG_INFORME.flatMap((d) => d.acc ?? []);
    return {
      taula: { files: filesPig, cols, v },
      res: r2(-chg.reduce((a, [, ms]) => a + acum(ms), 0)),
      fora: chg.filter(([acc, ms]) => Math.abs(acum(ms)) >= 0.005 && !matches(acc, totes)).map(([acc]) => acc),
    };
  };
  const p = pigDe(any);
  const pa = pigDe(ant);

  // Comparativa: periodo de cierre y acumulado, siempre con los mismos meses del año anterior.
  const periode = vista === "mensual" ? mes - 1 : Math.floor((mes - 1) / 3);
  const parcial = vista === "trimestral" && mes % 3 !== 0;
  const periodeNom =
    vista === "mensual" ? noms[mes - 1] : `${periode + 1}T${parcial ? ` (${t("fins a", "hasta")} ${noms[mes - 1].toLowerCase()})` : ""}`;
  const tot = cols.length - 1;
  const acumulat = t("Acumulat", "Acumulado");
  const compV: Valors = {};
  for (const f of filesPig)
    if (f.style !== "head") compV[f.key] = [p.taula.v[f.key][periode], pa.taula.v[f.key][periode], p.taula.v[f.key][tot], pa.taula.v[f.key][tot]];

  // Balance
  const tancament = fiMes(any, mes);
  const comparat = op.bal === "any" ? `${ant}-12-31` : fiMes(ant, mes);
  // Resultado de todo el año anterior si el balance se compara con su cierre.
  const resAnt = op.bal === "any" ? r2(-[...L.chgByMonth(ant).values()].reduce((a, ms) => a + ms.reduce((x, y) => x + y, 0), 0)) : pa.res;
  const dates = [
    { d: tancament, res: p.res, saldos: [...L.balAt(tancament)] },
    { d: comparat, res: resAnt, saldos: [...L.balAt(comparat)] },
  ];
  type Saldos = [string, number][];
  const saldo = (s: Saldos, l: Line) => {
    let x = 0;
    for (const [acc, v] of s) {
      if (l.acc && matches(acc, l.acc)) x += v;
      if (l.oneSide && v * l.oneSide.side > 0.005 && matches(acc, l.oneSide.acc)) x += v;
    }
    return x;
  };
  const balanc = (lines: Line[], signe: 1 | -1): Taula => {
    const lletres = ["A", "B", "C"];
    const romans = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII"];
    let a = 0;
    let b = 0;
    const files: Fila[] = [];
    const v: Valors = {};
    for (const l of lines) {
      const nom = t(l.ca, l.es);
      if (l.style === "total") files.push({ key: l.key, label: nom, style: "total", sum: l.sumOf, gap: true });
      else if (l.sumOf) {
        b = 0;
        files.push({ key: l.key, label: `${lletres[a++]}) ${nom}`, style: "sub", sum: l.key === "pn" ? [...l.sumOf, "pendent"] : l.sumOf, gap: a > 1 });
      } else {
        files.push({ key: l.key, label: `${romans[b++]} ${nom}`, style: "indent" });
        v[l.key] = dates.map(({ res, saldos }) => (l.key === "result" ? res : r2(signe * saldo(saldos, l))));
        if (l.key === "result") {
          files.push({ key: "pendent", label: t("Resultat d’exercicis anteriors pendent d’aplicació (*)", "Resultado de ejercicios anteriores pendiente de aplicación (*)"), style: "indent" });
          v.pendent = dates.map(({ res, saldos }) => r2(-saldo(saldos, l) - res));
        }
      }
    }
    totals(files, v, 2);
    return { files, cols: dates.map((x) => dataCurta(x.d)), v };
  };
  const actiu = balanc(ACTIU, 1);
  const passiu = balanc(PASSIU, -1);

  // Avisos
  const avisos: string[] = [];
  const nBal = [...ACTIU, ...PASSIU].flatMap((l) => [l.acc, l.oneSide?.acc].filter((x): x is string[] => Boolean(x)));
  const fora = new Set([...p.fora, ...pa.fora]);
  for (const { saldos } of dates) for (const [acc, v] of saldos) if (Math.abs(v) >= 0.005 && !nBal.some((x) => matches(acc, x))) fora.add(acc);
  if (fora.size)
    avisos.push(`${t("Comptes amb saldo que no estan classificats en cap línia", "Cuentas con saldo que no están clasificadas en ninguna línea")}: ${[...fora].sort().join(", ")}`);
  dates.forEach(({ d }, i) => {
    const dif = r2(actiu.v.total[i]! - passiu.v.total[i]!);
    if (dif) avisos.push(t(`El balanç a ${dataCurta(d)} no quadra: diferència de ${fmt(dif)} €`, `El balance a ${dataCurta(d)} no cuadra: diferencia de ${fmt(dif)} €`));
  });
  if (r2(p.taula.v.rex[tot]! - p.res))
    avisos.push(t("El resultat de la PiG no coincideix amb el del balanç", "El resultado de la PyG no coincide con el del balance"));

  return {
    empresa: info.name,
    nrt: info.nrt,
    lang,
    op,
    titol: `${t("Informe de tancament a", "Informe de cierre a")} ${dataLlarga(tancament, lang)}`,
    dataInforme: dataLlarga(op.data, lang),
    pig: p.taula,
    pigAnt: pa.taula,
    periode,
    periodeNom,
    comp: { files: filesPig, cols: [`${periodeNom} ${any}`, `${periodeNom} ${ant}`, `${acumulat} ${any}`, `${acumulat} ${ant}`], v: compV },
    actiu,
    passiu,
    avisos,
  };
}

/* ---------------------------------- Textos y formato ---------------------------------- */

/** Importes como en la plantilla: negativos entre paréntesis y cero como «-». */
export const fmt = (v: number | null | undefined) =>
  v === null || v === undefined
    ? ""
    : Math.abs(v) < 0.005
      ? "-"
      : `${v < 0 ? "(" : ""}${Math.abs(v).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" })}${v < 0 ? ")" : ""}`;
export const fmtPct = (v: number | null | undefined) =>
  v === null || v === undefined ? "" : `${(v * 100).toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: "always" })} %`;

export function textos(lang: Lang) {
  const t = tr(lang);
  return {
    pig: t("Compte de pèrdues i guanys", "Cuenta de pérdidas y ganancias"),
    pigCurt: t("PiG", "PyG"),
    comparativa: t("Comparativa", "Comparativa"),
    balanc: t("Balanç", "Balance"),
    balancLlarg: t("Balanç de situació", "Balance de situación"),
    portada: t("Portada", "Portada"),
    actiu: t("ACTIU", "ACTIVO"),
    passiu: t("PATRIMONI NET I PASSIU", "PATRIMONIO NETO Y PASIVO"),
    varE: "Var. €",
    varP: "Var. %",
    data: t("Data de l’informe", "Fecha del informe"),
    confidencial: t("Estrictament privat i confidencial", "Estrictamente privado y confidencial"),
    euros: t("Imports en euros", "Importes en euros"),
    notaCash: t(
      "Cash flow = resultat de l’exercici, sense la línia d’amortització, deteriorament i venda de l’immobilitzat, menys els dividends a compte.",
      "Cash flow = resultado del ejercicio, sin la línea de amortización, deterioro y venta del inmovilizado, menos los dividendos a cuenta.",
    ),
    notaPendent: t(
      "(*) Resultat d’exercicis anteriors que encara no s’ha aplicat a la comptabilitat.",
      "(*) Resultado de ejercicios anteriores que todavía no se ha aplicado en la contabilidad.",
    ),
  };
}

export const nomFitxer = (inf: Informe, ext: string) =>
  `Informe-${inf.op.any}-${String(inf.op.mes).padStart(2, "0")}-${inf.empresa.normalize("NFD").replace(/[^A-Za-z0-9]+/g, (x) => (/^[\u0300-\u036f]+$/.test(x) ? "" : "_")).replace(/^_|_$/g, "")}.${ext}`;
