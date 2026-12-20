/*
 * Informe mensual (informe de tancament): PiG por meses o trimestres de dos años, comparativa y balance.
 * Código puro (sin BC ni Next): de aquí salen la pantalla, el PDF y el Excel.
 * Las cuentas de cada línea son las de Comptes Anuals (memoria/estats.ts), para que ambos informes cuadren.
 */
import type { Lang } from "@/lib/i18n";
import { ACTIU, PASSIU, PIG, type Line } from "@/lib/memoria/estats";
import { matches, type Ledger } from "@/lib/memoria/ledger";
import { ferResum, type CompteVar, type Resum, type Serie } from "./resum";
import type { Tercers } from "./tercers";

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
/** Importes cambiados a mano: campo («m.pig.negocis.2», «bal.actiu.tres.20260930») → importe. */
export type Canvis = Record<string, number>;
export type Taula = {
  files: Fila[];
  cols: string[];
  v: Valors;
  /** Prefijo y sufijo (por columna) del campo de cada celda. Sin `id` la tabla no se modifica: sale de otra. */
  id: string;
  camps: string[];
  /** Celdas cambiadas a mano («fila.columna») con el importe que tendrían sin el cambio. */
  mod: Record<string, number>;
};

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
  /** Fecha de cierre y fecha comparada (AAAA-MM-DD). */
  dates: string[];
  /** Hacienda y CASS dentro de las deudas a corto plazo, en las dos fechas. */
  admin: number[];
  resum: Resum;
  tercers?: Tercers;
  avisos: string[];
  /** Sumas que no cuadran, balance descuadrado o resultado distinto entre PiG y balance. */
  quadres: string[];
};

/** Lo que se lee de la contabilidad: los movimientos de BC (Ledger) o los saldos importados de un Excel (Saldos). */
export type Comptabilitat = Pick<Ledger, "chgByMonth" | "balAt" | "dividendsByMonth" | "nomDe">;

/** Datos de la contabilidad sin totales ni cambios manuales; `calcula` los convierte en el informe (también en el navegador). */
export type Base = Pick<Informe, "empresa" | "nrt" | "lang" | "op" | "titol" | "dataInforme" | "periode" | "periodeNom" | "avisos"> & {
  filesPig: Fila[];
  /** Importes por mes (12 columnas; vacío después del cierre). */
  pig: Valors;
  pigAnt: Valors;
  actiu: { files: Fila[]; v: Valors };
  passiu: { files: Fila[]; v: Valors };
  /** Fecha de cierre y fecha comparada (AAAA-MM-DD). */
  dates: string[];
  /** Saldo de la 57 a fin de cada mes de los dos años (null = sin datos o posterior al cierre). */
  tresoreria: Serie;
  /** Lo que se debe a Hacienda y a la CASS dentro de las deudas a corto plazo, en las dos fechas. */
  admin: number[];
  /** Cuentas de ingresos y gastos con más variación en el acumulado. */
  comptes: CompteVar[];
  /** Saldos pendientes de clientes y proveedores; sin él, no hay datos. */
  tercers?: Tercers;
  /** Excel del que salen los datos (empresa sin BC). */
  fitxer?: string;
};

export const tr = (lang: Lang) => (ca: string, es: string) => (lang === "es" ? es : ca);
const r2 = (x: number) => Math.round(x * 100) / 100 || 0;
const suma = (xs: (number | null)[]) => r2(xs.reduce<number>((a, x) => a + (x ?? 0), 0));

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

/** Campo con el que se guarda el cambio manual de una celda. */
export const camp = (t: Taula, fila: string, i: number) => `${t.id}.${fila}.${t.camps[i]}`;

/**
 * Tabla con los cambios manuales aplicados. Un importe cambiado cuenta en los totales de los que forma parte;
 * un total cambiado se queda con el importe escrito (y en `mod`, lo que daría la suma).
 */
function fesTaula(id: string, files: Fila[], cols: string[], camps: string[], base: Valors, canvis: Canvis, ambTotal: boolean): Taula {
  const t: Taula = { files, cols, v: {}, id, camps, mod: {} };
  const posa = (fila: string, i: number, calc: number | null) => {
    const c = canvis[camp(t, fila, i)];
    if (calc === null || c === undefined || r2(c - calc) === 0) return calc;
    t.mod[`${fila}.${i}`] = calc;
    return c;
  };
  for (const f of files) {
    if (f.sum || f.style === "head") continue;
    const per = base[f.key].map((x, i) => posa(f.key, i, x));
    t.v[f.key] = ambTotal ? [...per, posa(f.key, per.length, suma(per))] : per;
  }
  // En varias pasadas: una suma puede depender de otra posterior
  const pend = new Set(files.filter((f) => f.sum).map((f) => f.key));
  while (pend.size) {
    const antes = pend.size;
    for (const f of files) {
      if (!f.sum || !pend.has(f.key)) continue;
      const parts = f.sum.map((k) => (k[0] === "-" ? { k: k.slice(1), s: -1 } : { k, s: 1 }));
      if (parts.some((p) => pend.has(p.k))) continue;
      t.v[f.key] = cols.map((_, i) => posa(f.key, i, parts.some((p) => t.v[p.k][i] === null) ? null : r2(parts.reduce((a, p) => a + p.s * t.v[p.k][i]!, 0))));
      pend.delete(f.key);
    }
    if (pend.size === antes) throw new Error("Suma circular");
  }
  return t;
}

/** Variación y % sobre el valor anterior (sin % si no había importe). El signo del % es el de la variación. */
export const variacio = (a: number | null, b: number | null): [number | null, number | null] => {
  if (a === null || b === null) return [null, null];
  const d = r2(a - b);
  return [d, Math.abs(b) < 0.005 ? null : d / Math.abs(b)];
};

/* ---------------------------------- Cálculo ---------------------------------- */

const grups = (vista: Vista) => (vista === "mensual" ? Array.from({ length: 12 }, (_, i) => [i]) : [0, 1, 2, 3].map((q) => [q * 3, q * 3 + 1, q * 3 + 2]));

export function buildBase(L: Comptabilitat, info: { name: string; nrt: string }, op: Opcions, lang: Lang): Base {
  const t = tr(lang);
  const { any, mes, vista } = op;
  const ant = any - 1;
  const noms = MESOS[lang];
  const filesPig: Fila[] = PIG_INFORME.map(({ ca, es, acc: _acc, ...f }) => ({ ...f, label: t(ca, es) }));

  /** PiG por meses de un año hasta el mes de cierre; los posteriores quedan vacíos. */
  const pigDe = (y: number): { v: Valors; res: number; fora: string[] } => {
    const chg = [...L.chgByMonth(y)];
    const div = L.dividendsByMonth(y);
    const v: Valors = {};
    for (const d of PIG_INFORME) {
      if (d.sum || d.style === "head") continue;
      const perMes = new Array<number>(12).fill(0);
      if (d.key === "divid") div.forEach((x, m) => (perMes[m] = x));
      else for (const [acc, ms] of chg) if (matches(acc, d.acc!)) ms.forEach((x, m) => (perMes[m] += x));
      v[d.key] = perMes.map((x, m) => (m < mes ? r2(-x) : null));
    }
    const acum = (ms: number[]) => ms.slice(0, mes).reduce((a, x) => a + x, 0);
    const totes = PIG_INFORME.flatMap((d) => d.acc ?? []);
    return {
      v,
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
  const balanc = (lines: Line[], signe: 1 | -1) => {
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
    return { files, v };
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

  // Resumen: tesorería por meses y cuentas que más cambian
  const perPrefix = (s: Iterable<[string, number]>, pre: string[]) => r2([...s].reduce((a, [acc, v]) => (matches(acc, pre) ? a + v : a), 0));
  const treso = (y: number) =>
    Array.from({ length: 12 }, (_, m) => {
      const s = m < mes ? L.balAt(fiMes(y, m + 1)) : null;
      return s?.size ? perPrefix(s, ["57"]) : null;
    });
  const acumulats = (y: number) => new Map([...L.chgByMonth(y)].map(([acc, ms]) => [acc, r2(ms.slice(0, mes).reduce((a, x) => a + x, 0))]));
  const [ca, cb] = [acumulats(any), acumulats(ant)];
  const comptes = [...new Set([...ca.keys(), ...cb.keys()])]
    .map((acc) => ({ acc, a: ca.get(acc) ?? 0, b: cb.get(acc) ?? 0 }))
    .filter((x) => Math.abs(x.a - x.b) >= 1)
    .sort((x, y) => Math.abs(y.a - y.b) - Math.abs(x.a - x.b))
    .slice(0, 5)
    .map(({ acc, a, b }): CompteVar => {
      const ingres = acc.startsWith("7");
      return { acc, nom: L.nomDe(acc), ingres, act: r2(ingres ? -a : a), ant: r2(ingres ? -b : b) };
    });

  return {
    empresa: info.name,
    nrt: info.nrt,
    lang,
    op,
    titol: `${t("Informe de tancament a", "Informe de cierre a")} ${dataLlarga(tancament, lang)}`,
    dataInforme: dataLlarga(op.data, lang),
    periode,
    periodeNom,
    filesPig,
    pig: p.v,
    pigAnt: pa.v,
    dates: [tancament, comparat],
    actiu,
    passiu,
    tresoreria: { act: treso(any), ant: treso(ant) },
    admin: dates.map(({ saldos }) => r2(-perPrefix(saldos, ["475", "476", "477"]))),
    comptes,
    avisos,
  };
}

/** Informe a partir de los datos de BC y los cambios manuales: totales, comparativa y comprobación de que todo cuadra. */
export function calcula(b: Base, canvis: Canvis = {}): Informe {
  const { lang, op } = b;
  const t = tr(lang);
  const T = textos(lang);
  const { any, vista } = op;
  const ant = any - 1;
  const gs = grups(vista);
  const colsPig = [...(vista === "mensual" ? MESOS[lang] : ["1T", "2T", "3T", "4T"]), "Total"];
  const campsPig = [...gs.map((_, i) => String(i + 1)), "tot"];
  const tot = colsPig.length - 1;

  const pigDe = (nom: string, perMes: Valors): Taula => {
    if (vista === "mensual") return fesTaula(`m.${nom}`, b.filesPig, colsPig, campsPig, perMes, canvis, true);
    // Los trimestres suman los meses, con los cambios hechos por meses; los cambios hechos por trimestres solo cuentan en esta vista
    const tri: Valors = {};
    for (const [k, ms] of Object.entries(perMes)) {
      const m = ms.map((x, i) => (x === null ? null : (canvis[`m.${nom}.${k}.${i + 1}`] ?? x)));
      tri[k] = gs.map((g) => (m[g[0]] === null ? null : suma(g.map((i) => m[i]))));
    }
    return fesTaula(`t.${nom}`, b.filesPig, colsPig, campsPig, tri, canvis, true);
  };
  const pig = pigDe("pig", b.pig);
  const pigAnt = pigDe("pigant", b.pigAnt);

  const compV: Valors = {};
  for (const f of b.filesPig)
    if (f.style !== "head") compV[f.key] = [pig.v[f.key][b.periode], pigAnt.v[f.key][b.periode], pig.v[f.key][tot], pigAnt.v[f.key][tot]];
  const acumulat = t("Acumulat", "Acumulado");
  const compCols = [`${b.periodeNom} ${any}`, `${b.periodeNom} ${ant}`, `${acumulat} ${any}`, `${acumulat} ${ant}`];

  const campsBal = b.dates.map((d) => d.replace(/-/g, ""));
  const colsBal = b.dates.map(dataCurta);
  const actiu = fesTaula("bal.actiu", b.actiu.files, colsBal, campsBal, b.actiu.v, canvis, false);
  const passiu = fesTaula("bal.passiu", b.passiu.files, colsBal, campsBal, b.passiu.v, canvis, false);

  const quadres: string[] = [];
  // Importe en un aviso: con signo normal y «0,00», no «-»
  const imp = (x: number) => `${x.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" })} €`;
  const dif = (a: number, c: number) => `${t("diferència de", "diferencia de")} ${imp(r2(a - c))}`;
  const sumes = (nom: string, x: Taula, ambTotal: boolean) => {
    for (const f of x.files) {
      if (f.style === "head") continue;
      const fila = x.v[f.key];
      const ultima = fila.length - 1;
      fila.forEach((val, i) => {
        const calc = x.mod[`${f.key}.${i}`];
        const esTotal = ambTotal && i === ultima;
        if (calc === undefined || val === null || !(f.sum || esTotal)) return;
        const que = f.sum ? t("la suma de les seves línies dona", "la suma de sus líneas da") : t("la suma dels períodes dona", "la suma de los periodos da");
        quadres.push(`${nom} · ${f.label} · ${x.cols[i]}: ${t("hi ha", "hay")} ${imp(val)} ${t("i", "y")} ${que} ${imp(calc)} (${dif(val, calc)})`);
      });
      // Total de la fila de una suma con algún periodo cambiado a mano (en las demás filas ya es la suma)
      if (ambTotal && f.sum && fila.some((_, i) => i < ultima && x.mod[`${f.key}.${i}`] !== undefined)) {
        const per = suma(fila.slice(0, -1));
        if (r2(fila[ultima]! - per))
          quadres.push(`${nom} · ${f.label}: ${t("el total és", "el total es")} ${imp(fila[ultima]!)} ${t("i la suma dels períodes dona", "y la suma de los periodos da")} ${imp(per)} (${dif(fila[ultima]!, per)})`);
      }
    }
  };
  sumes(`${T.pigCurt} ${any}`, pig, true);
  sumes(`${T.pigCurt} ${ant}`, pigAnt, true);
  sumes(T.balanc, actiu, false);
  sumes(T.balanc, passiu, false);
  colsBal.forEach((d, i) => {
    const [a, p] = [actiu.v.total[i]!, passiu.v.total[i]!];
    if (r2(a - p)) quadres.push(`${t("El balanç a", "El balance a")} ${d} ${t("no quadra: actiu", "no cuadra: activo")} ${imp(a)}, ${t("patrimoni net i passiu", "patrimonio neto y pasivo")} ${imp(p)} (${dif(a, p)})`);
  });
  // El año anterior solo es comparable si el balance es de la misma fecha que su PiG
  [pig, ...(op.bal === "mes" || op.mes === 12 ? [pigAnt] : [])].forEach((x, i) => {
    const [r, bal] = [x.v.rex[tot]!, passiu.v.result[i]!];
    if (r2(r - bal))
      quadres.push(`${t("El resultat de", "El resultado de")} ${any - i} ${t("no coincideix: PiG", "no coincide: PyG")} ${imp(r)}, ${t("balanç", "balance")} ${imp(bal)} (${dif(r, bal)})`);
  });

  return {
    empresa: b.empresa,
    nrt: b.nrt,
    lang,
    op,
    titol: b.titol,
    dataInforme: b.dataInforme,
    pig,
    pigAnt,
    periode: b.periode,
    periodeNom: b.periodeNom,
    comp: { files: b.filesPig, cols: compCols, v: compV, id: "", camps: [], mod: {} },
    actiu,
    passiu,
    dates: b.dates,
    admin: b.admin,
    resum: ferResum(b, { pig, pigAnt, actiu, passiu }),
    tercers: b.tercers,
    avisos: b.avisos,
    quadres,
  };
}

/** Campos válidos para guardar un cambio manual (ver `camp`). */
export const CAMP_VALID = /^([mt]\.pig(ant)?\.[a-z0-9]+\.(\d{1,2}|tot)|bal\.(actiu|passiu)\.[a-z0-9]+\.\d{8})$/;

/** Importe escrito a mano: «1.234,56», «1234.56», «(50)» o «-50»; «-» es cero. null si no es un número. */
export function llegirImport(txt: string): number | null {
  let x = txt.replace(/[\s€]/g, "").replace(/−/g, "-");
  if (x === "-") return 0;
  const parentesi = /^\((.+)\)$/.exec(x);
  if (parentesi) x = `-${parentesi[1]}`;
  if (!/^-?[\d.,]*\d[\d.,]*$/.test(x)) return null;
  const [coma, punt] = [x.lastIndexOf(","), x.lastIndexOf(".")];
  if (coma > punt) x = x.replace(/\./g, "").replace(",", ".");
  else if (coma >= 0) x = x.replace(/,/g, "");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(x)) x = x.replace(/\./g, "");
  const n = Number(x);
  return Number.isFinite(n) && Math.abs(n) < 1e12 ? r2(n) : null;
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
