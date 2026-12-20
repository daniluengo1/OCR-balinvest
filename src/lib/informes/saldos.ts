/*
 * Balance de sumas y saldos por mes de una empresa sin BC (Excel): lectura, comprobaciones y conversión
 * a lo que necesita el informe mensual. Código puro: se usa en la pantalla (vista previa) y en el servidor.
 *
 * Formato: una fila por cuenta (código, nombre, saldo inicial opcional) y una columna por mes, con un solo
 * importe (debe positivo, haber negativo). Cada mes es el saldo a fin de mes o el movimiento del mes;
 * siempre se guarda como saldo.
 */
import type { Lang } from "@/lib/i18n";
import type { XRow, XSheets } from "@/lib/memoria/xlsx-read";
import { dataCurta, llegirImport, tr, type Comptabilitat, type Opcions } from "./informe";
import { escriureXlsx, type Cella } from "./xlsx-write";

export type Mode = "saldo" | "moviment";
type Compte = [compte: string, nom: string, v: number[]];
/** Saldos de un ejercicio. `v`: saldo inicial y saldo a fin de cada mes (13 importes; 0 en los meses que no están en `mesos`). */
export type SaldosAny = { any: number; mesos: number[]; inicial: boolean; comptes: Compte[]; fitxer: string; data: string };

/** Tabla tal como está en el Excel, antes de decidir si son saldos o movimientos. */
export type Lectura = { anys: { any: number | null; mesos: number[]; inicial: boolean; comptes: Compte[] }[]; mode: Mode; avisos: string[] };

const r2 = (x: number) => Math.round(x * 100) / 100 || 0;
const esPyg = (acc: string) => /^[67]/.test(acc);
const norm = (x: unknown) =>
  String(x ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim();

const NOMS = [
  "gener|enero|gen|ene",
  "febrer|febrero|feb",
  "marc|marzo|mar",
  "abril|abr",
  "maig|mayo|mai|may",
  "juny|junio|jun",
  "juliol|julio|jul",
  "agost|agosto|ago|ag",
  "setembre|septiembre|setiembre|sept|set|sep",
  "octubre|oct",
  "novembre|noviembre|nov",
  "desembre|diciembre|des|dic",
].map((x) => new RegExp(`(?:^|[^a-z])(?:${x})(?:[^a-z]|$)`));

/** Mes (y año, si lo pone) de una cabecera: «Gener», «ene-26», «01/2026», «31/01/2026», «Mes 1» o una fecha de Excel. */
export function mesDe(x: string | number | undefined): { mes: number; any: number | null } | null {
  if (x === undefined) return null;
  if (typeof x === "number") {
    if (!Number.isInteger(x) || x < 36526 || x > 73050) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + x * 86400000);
    return { mes: d.getUTCMonth() + 1, any: d.getUTCFullYear() };
  }
  const s = norm(x);
  // «Saldo inicial 01/01/2026» no es un mes
  if (s.length > 40 || /inicial|apertura|obertura/.test(s)) return null;
  const ok = (mes: number, any: string | undefined) => (mes >= 1 && mes <= 12 ? { mes, any: any ? Number(any.length === 2 ? `20${any}` : any) : null } : null);
  let m = /^(?:\d{1,2}[/.-])?(\d{1,2})[/.-](20\d\d)$/.exec(s);
  if (m) return ok(Number(m[1]), m[2]);
  m = /^(20\d\d)[/.-](\d{1,2})(?:[/.-]\d{1,2})?$/.exec(s);
  if (m) return ok(Number(m[2]), m[1]);
  m = /^(?:mes|periode|periodo)\s*(\d{1,2})$/.exec(s);
  if (m) return ok(Number(m[1]), undefined);
  const i = NOMS.findIndex((re) => re.test(s));
  return i < 0 ? null : ok(i + 1, /(20\d\d)/.exec(s)?.[1] ?? /[a-z.]['’\s/-]*(\d\d)$/.exec(s)?.[1]);
}

const ordre = (a: string, b: string) => a.length - b.length || (a < b ? -1 : 1);
const columnes = (f: XRow) => Object.keys(f).filter((k) => k !== "r").sort(ordre);
const CAP_COMPTE = /^(compte|cuenta|codi|codigo|num\.? (de )?(compte|cuenta)|n\S? (de )?(compte|cuenta))/;

/** Código de cuenta de una celda: «4300001», «430.0001» o «430 Clients»; null si no es una cuenta. */
function compteDe(x: string | number | undefined): string | null {
  if (typeof x === "number") return Number.isInteger(x) && x > 0 ? String(x) : null;
  const m = /^(\d[\d.]*)(?:$|[\s-])/.exec(x?.trim() ?? "");
  return m ? m[1].replace(/\./g, "") : null;
}

/** Quita las cuentas de grupo (43, 430…) que son la suma de sus subcuentas: contarían dos veces. */
function treuGrups(comptes: Map<string, [string, number[]]>) {
  const tots = [...comptes.keys()];
  const fulles = tots.filter((b) => !tots.some((x) => x !== b && x.startsWith(b)));
  for (const a of tots) {
    const fills = fulles.filter((b) => b !== a && b.startsWith(a));
    if (fills.length && comptes.get(a)![1].every((x, i) => Math.abs(x - fills.reduce((s, b) => s + comptes.get(b)![1][i], 0)) < 0.02)) comptes.delete(a);
  }
}

export function llegirSaldos(fulls: XSheets, lang: Lang): Lectura {
  const t = tr(lang);
  const avisos: string[] = [];
  const anys: Lectura["anys"] = [];
  for (const [nom, files] of Object.entries(fulls)) {
    const falla = (ca: string, es: string): never => {
      throw new Error(t(`Full «${nom}»: ${ca}`, `Hoja «${nom}»: ${es}`));
    };
    const iCap = files.findIndex((f) => {
      const n = columnes(f).filter((c) => mesDe(f[c])).length;
      return n >= 2 || (n === 1 && columnes(f).some((c) => CAP_COMPTE.test(norm(f[c]))));
    });
    if (iCap < 0) continue;
    const cap = files[iCap];
    const dades = files.slice(iCap + 1);
    if (dades[0] && columnes(dades[0]).some((c) => /^(deure|debe|haver|haber)$/.test(norm(dades[0][c]))))
      falla("hi ha columnes de deure i haver. Cal un sol import per mes (deure positiu, haver negatiu).", "hay columnas de debe y haber. Hace falta un solo importe por mes (debe positivo, haber negativo).");
    const anyFull = Number(/20\d\d/.exec(nom)?.[0]) || null;
    const cMesos = columnes(cap).flatMap((c) => {
      const m = mesDe(cap[c]);
      return m ? [{ c, mes: m.mes, any: m.any ?? anyFull }] : [];
    });
    const altres = [...new Set([cap, ...dades].flatMap(columnes))].sort(ordre).filter((c) => !cMesos.some((m) => m.c === c));
    const cCompte = altres.find((c) => CAP_COMPTE.test(norm(cap[c]))) ?? altres.find((c) => dades.filter((f) => compteDe(f[c])).length > dades.length / 2);
    if (!cCompte) return falla("no es troba la columna del compte.", "no se encuentra la columna de la cuenta.");
    const cNom =
      altres.find((c) => c !== cCompte && /^(nom|descrip|concept|titol|titulo|denomina)/.test(norm(cap[c]))) ??
      altres.find((c) => c !== cCompte && dades.some((f) => typeof f[c] === "string" && !compteDe(f[c])));
    const cIni = altres.find((c) => /inicial|apertura|obertura/.test(norm(cap[c])));

    for (const any of new Set(cMesos.map((m) => m.any))) {
      const seus = cMesos.filter((m) => m.any === any);
      if (new Set(seus.map((m) => m.mes)).size !== seus.length) falla("hi ha més d’una columna per al mateix mes.", "hay más de una columna para el mismo mes.");
      // El saldo inicial es del primer año de la hoja
      const ini = cIni && any === Math.min(...cMesos.map((m) => m.any ?? 0)) ? cIni : any === null ? cIni : undefined;
      const comptes = new Map<string, [string, number[]]>();
      let dolents = 0;
      for (const f of dades) {
        const acc = compteDe(f[cCompte]);
        if (!acc) continue;
        const num = (c: string | undefined) => {
          const x = c === undefined ? undefined : f[c];
          if (x === undefined) return 0;
          const n = typeof x === "number" ? x : llegirImport(x);
          if (n === null) dolents++;
          return n ?? 0;
        };
        const junt = typeof f[cCompte] === "string" ? f[cCompte].replace(/^[\d.]+[\s-]*/, "") : "";
        const fila = comptes.get(acc) ?? [String((cNom && f[cNom]) ?? junt).slice(0, 300), new Array<number>(13).fill(0)];
        fila[1][0] += num(ini);
        for (const { c, mes } of seus) fila[1][mes] += num(c);
        comptes.set(acc, fila);
      }
      if (dolents) avisos.push(t(`Full «${nom}»: ${dolents} cel·les no són un import i compten com a zero.`, `Hoja «${nom}»: ${dolents} celdas no son un importe y cuentan como cero.`));
      treuGrups(comptes);
      const llista = [...comptes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([a, [n, v]]): Compte => [a, n, v.map(r2)]);
      // Columnas finales vacías o a cero: meses que todavía no tienen datos
      const mesos = seus.map((m) => m.mes).sort((a, b) => a - b);
      while (mesos.length && llista.every(([, , v]) => !v[mesos[mesos.length - 1]])) mesos.pop();
      if (!mesos.length) continue;
      if (anys.some((x) => x.any === any)) throw new Error(t("El mateix exercici surt en més d’un full, o falta l’any a la capçalera.", "El mismo ejercicio sale en más de una hoja, o falta el año en la cabecera."));
      anys.push({ any, mesos, inicial: ini !== undefined && llista.some(([, , v]) => v[0] !== 0), comptes: llista });
    }
  }
  if (!anys.length)
    throw new Error(t("No s’ha trobat cap taula amb una fila per compte i una columna per mes amb imports.", "No se ha encontrado ninguna tabla con una fila por cuenta y una columna por mes con importes."));
  if (anys.length > 1 && anys.some((x) => x.any === null))
    throw new Error(t("Hi ha mesos sense l’any: posa’l a la capçalera o al nom del full.", "Hay meses sin el año: ponlo en la cabecera o en el nombre de la hoja."));
  // Los saldos de ingresos y gastos casi nunca bajan de un mes a otro; los movimientos, la mitad de las veces
  let puja = 0;
  let total = 0;
  for (const { mesos, comptes } of anys)
    for (const [acc, , v] of comptes)
      if (esPyg(acc))
        for (let i = 1; i < mesos.length; i++) {
          if (!v[mesos[i - 1]]) continue;
          total++;
          if (Math.abs(v[mesos[i]]) >= Math.abs(v[mesos[i - 1]]) - 0.005) puja++;
        }
  return { anys, mode: total < 4 || puja / total >= 0.8 ? "saldo" : "moviment", avisos };
}

/** Saldos por ejercicio, con los problemas que impiden importarlos (`errors`) y los que solo hay que revisar (`avisos`). */
export function aSaldos(l: Lectura, mode: Mode, anyDefecte: number, fitxer: string, lang: Lang): { anys: SaldosAny[]; errors: string[]; avisos: string[] } {
  const t = tr(lang);
  const errors: string[] = [];
  const avisos = [...l.avisos];
  const data = new Date().toISOString();
  const anys = l.anys.map((x): SaldosAny => {
    const any = x.any ?? anyDefecte;
    const avis = (ca: string, es: string) => avisos.push(t(`Exercici ${any}: ${ca}`, `Ejercicio ${any}: ${es}`));
    const ultim = x.mesos[x.mesos.length - 1];
    const falten = Array.from({ length: ultim }, (_, i) => i + 1).filter((m) => !x.mesos.includes(m));
    // Con movimientos, el saldo inicial de un año es el final del anterior si está en el mismo Excel
    const previ = mode === "moviment" && !x.inicial ? l.anys.find((y) => y.any === any - 1 && y.mesos[y.mesos.length - 1] === 12) : undefined;
    const comptes = x.comptes.map(([acc, nom, v]): Compte => {
      // Los ingresos y gastos empiezan el año a cero
      const out = [esPyg(acc) ? 0 : v[0], ...v.slice(1)];
      if (mode === "moviment") for (let m = 1, s = out[0]; m <= 12; m++) out[m] = x.mesos.includes(m) ? (s = r2(s + v[m])) : 0;
      return [acc, nom, out];
    });
    if (mode === "moviment" && falten.length) errors.push(t(`Exercici ${any}: falten els moviments dels mesos ${falten.join(", ")}.`, `Ejercicio ${any}: faltan los movimientos de los meses ${falten.join(", ")}.`));
    if (mode === "moviment" && !x.inicial)
      avis(
        previ ? "falta la columna de saldo inicial: posa-hi el saldo a 31/12 anterior. Sense, el balanç només té els moviments de l’any." : "sense columna de saldo inicial, el balanç només té els moviments de l’any.",
        previ ? "falta la columna de saldo inicial: pon el saldo a 31/12 anterior. Sin ella, el balance solo tiene los movimientos del año." : "sin columna de saldo inicial, el balance solo tiene los movimientos del año.",
      );
    const dolents = x.mesos.filter((m) => Math.abs(comptes.reduce((a, [, , v]) => a + v[m], 0)) >= 0.01);
    if (dolents.length)
      avis(
        `els saldos no sumen zero als mesos ${dolents.join(", ")}. Revisa que hi siguin tots els comptes i que l’haver sigui negatiu.`,
        `los saldos no suman cero en los meses ${dolents.join(", ")}. Revisa que estén todas las cuentas y que el haber sea negativo.`,
      );
    const pyg = (m: number) => comptes.reduce((a, [acc, , v]) => a + (esPyg(acc) ? Math.abs(v[m]) : 0), 0);
    if (ultim === 12 && x.mesos.length > 1 && pyg(12) < 0.005 && pyg(x.mesos[x.mesos.length - 2]) >= 0.005)
      avis(
        "al desembre els comptes 6 i 7 estan a zero. Exporta el balanç abans de la regularització; si no, el resultat de l’any surt a zero.",
        "en diciembre las cuentas 6 y 7 están a cero. Exporta el balance antes de la regularización; si no, el resultado del año sale a cero.",
      );
    return { any, mesos: x.mesos, inicial: x.inicial, comptes, fitxer: fitxer.slice(0, 300), data };
  });
  return { anys, errors, avisos };
}

/** Comprueba lo recibido del navegador y lo guardado. */
export function esSaldosAny(x: unknown): x is SaldosAny {
  const s = x as SaldosAny;
  if (!s || typeof s !== "object") return false;
  const compte = (c: unknown) =>
    Array.isArray(c) && c.length === 3 && typeof c[0] === "string" && /^\d{1,20}$/.test(c[0]) && typeof c[1] === "string" && c[1].length <= 300 &&
    Array.isArray(c[2]) && c[2].length === 13 && c[2].every((v: unknown) => typeof v === "number" && Number.isFinite(v));
  return (
    Number.isInteger(s.any) && s.any >= 2000 && s.any <= 2100 &&
    typeof s.inicial === "boolean" &&
    Array.isArray(s.mesos) && s.mesos.length > 0 && s.mesos.every((m, i) => Number.isInteger(m) && m >= 1 && m <= 12 && (!i || m > s.mesos[i - 1])) &&
    typeof s.fitxer === "string" && s.fitxer.length <= 300 &&
    typeof s.data === "string" && s.data.length <= 40 &&
    Array.isArray(s.comptes) && s.comptes.length > 0 && s.comptes.length <= 10000 && s.comptes.every(compte)
  );
}

/** Los saldos importados, con la misma forma que la contabilidad de BC. */
export class Saldos implements Comptabilitat {
  constructor(private anys: SaldosAny[]) {}

  de(any: number): SaldosAny | undefined {
    return this.anys.find((x) => x.any === any);
  }
  nomDe(acc: string): string {
    for (const s of this.anys) for (const [a, nom] of s.comptes) if (a === acc && nom) return nom;
    return "";
  }
  private columna(any: number, i: number): Map<string, number> {
    return new Map((this.de(any)?.comptes ?? []).map(([acc, , v]) => [acc, v[i]]));
  }
  /** Saldos a fin de mes; a 31/12, si no está importado ese mes, el saldo inicial del año siguiente. */
  balAt(date: string): Map<string, number> {
    const [any, mes] = date.split("-").map(Number);
    if (this.de(any)?.mesos.includes(mes)) return this.columna(any, mes);
    return mes === 12 && this.de(any + 1)?.inicial ? this.columna(any + 1, 0) : new Map();
  }
  /** Movimiento de cada mes = diferencia con el mes anterior que tenga datos. */
  private moviments(s: SaldosAny, v: number[], base: number): number[] {
    const out = new Array<number>(12).fill(0);
    let ant = base;
    for (const m of s.mesos) {
      out[m - 1] = r2(v[m] - ant);
      ant = v[m];
    }
    return out;
  }
  chgByMonth(any: number): Map<string, number[]> {
    const s = this.de(any);
    return new Map(s ? s.comptes.filter(([acc]) => esPyg(acc)).map(([acc, , v]) => [acc, this.moviments(s, v, 0)]) : []);
  }
  dividendsByMonth(any: number): number[] {
    const out = new Array<number>(12).fill(0);
    const s = this.de(any);
    if (!s) return out;
    const ant = this.balAt(`${any - 1}-12-31`);
    for (const [acc, , v] of s.comptes) {
      if (!acc.startsWith("557")) continue;
      // Sin saldo de partida no se sabe qué parte del primer mes es de este año. Las bajadas son su aplicación, no un pago.
      const base = s.inicial ? v[0] : ant.size ? (ant.get(acc) ?? 0) : v[s.mesos[0]];
      this.moviments(s, v, base).forEach((x, i) => (out[i] += Math.max(0, x)));
    }
    return out;
  }

  /** Lo que falta en el Excel para este informe. */
  avisos(op: Opcions, lang: Lang): string[] {
    const t = tr(lang);
    const ant = op.any - 1;
    const out: string[] = [];
    const s = this.de(op.any);
    const falten = Array.from({ length: op.mes }, (_, i) => i + 1).filter((m) => !s?.mesos.includes(m));
    if (falten.length)
      out.push(
        t(
          `L’Excel de ${op.any} no té els mesos ${falten.join(", ")}: el seu import queda al següent mes amb dades.`,
          `El Excel de ${op.any} no tiene los meses ${falten.join(", ")}: su importe queda en el siguiente mes con datos.`,
        ),
      );
    const a = this.de(ant);
    if (!a)
      out.push(t(`No hi ha dades de ${ant}: la PiG de ${ant} i la comparativa surten a zero. Importa el balanç de ${ant}.`, `No hay datos de ${ant}: la PyG de ${ant} y la comparativa salen a cero. Importa el balance de ${ant}.`));
    else if (!a.mesos.includes(op.mes))
      out.push(t(`L’Excel de ${ant} no té el mes ${op.mes}: la comparativa no és completa.`, `El Excel de ${ant} no tiene el mes ${op.mes}: la comparativa no está completa.`));
    const mesBal = op.bal === "any" ? 12 : op.mes;
    if (!this.balAt(`${ant}-${mesBal}-31`).size) {
      const quan = mesBal === 12 ? dataCurta(`${ant}-12-31`) : `${String(mesBal).padStart(2, "0")}/${ant}`;
      out.push(t(`No hi ha saldos a ${quan} per comparar el balanç.`, `No hay saldos a ${quan} para comparar el balance.`));
    }
    if (s && !s.inicial && !this.balAt(`${ant}-12-31`).size && s.comptes.some(([acc, , v]) => acc.startsWith("557") && v[s.mesos[0]]))
      out.push(t("Sense saldo inicial, els dividends a compte del primer mes no es compten com a pagats aquest any.", "Sin saldo inicial, los dividendos a cuenta del primer mes no se cuentan como pagados este año."));
    return out;
  }
}

/** Excel vacío con el formato que se importa. */
export function plantillaSaldos(any: number, noms: string[], lang: Lang): Uint8Array {
  const t = tr(lang);
  const cap = { bold: true, color: "FFFFFF", fill: "2F406C", wrap: true };
  const num = { num: "#,##0.00" };
  const buida: (Cella | undefined)[] = [undefined, undefined, ...Array.from({ length: 13 }, () => ({ s: num }))];
  const files: { c: (Cella | undefined)[]; alt?: number }[] = [
    { c: [{ v: t("Balanç de sumes i saldos per mes", "Balance de sumas y saldos por mes"), s: { bold: true, size: 14, color: "2F406C" } }], alt: 24 },
    {
      c: [
        {
          v: t(
            "Una fila per compte. Import: saldo a final de cada mes (deure positiu, haver negatiu). Al desembre, abans de la regularització.",
            "Una fila por cuenta. Importe: saldo a fin de cada mes (debe positivo, haber negativo). En diciembre, antes de la regularización.",
          ),
          s: { color: "52525B" },
        },
      ],
    },
    { c: [] },
    { c: [t("Compte", "Cuenta"), t("Nom", "Nombre"), "Saldo inicial", ...noms.map((m) => `${m} ${any}`)].map((v) => ({ v, s: cap })), alt: 30 },
    ...Array.from({ length: 200 }, () => ({ c: buida })),
  ];
  return escriureXlsx([{ nom: `Saldos ${any}`, amples: [14, 42, ...new Array<number>(13).fill(14)], files, fixa: "C5" }], []);
}
