/*
 * Saldos pendientes de clientes y proveedores en la fecha de cierre, por antigüedad. Código puro.
 * De BC salen de los movimientos de cliente y proveedor; de una empresa sin BC, de un Excel con los documentos pendientes.
 */
import type { Lang } from "@/lib/i18n";
import type { XRow, XSheets } from "@/lib/memoria/xlsx-read";
import { llegirImport, tr } from "./informe";
import { escriureXlsx, type Cella } from "./xlsx-write";

/** Documento pendiente: importe positivo = factura; negativo = abono, cobro o pago sin asignar. `venc`: AAAA-MM-DD. */
export type Doc = { nom: string; venc: string; imp: number };
/** pendent: neto; vencut: facturas vencidas; dies: días de retraso de la más antigua (0 = nada vencido). */
export type Tercer = { nom: string; pendent: number; vencut: number; dies: number };
/** trams: sin vencer, 1-30, 31-60, 61-90 y más de 90 días, y saldos a favor (negativo). altres: los que no caben en la lista. */
export type Costat = { trams: number[]; total: number; vencut: number; llista: Tercer[]; altres: { n: number; pendent: number; vencut: number } };
/** null = no se ha podido leer (BC) o no está en el Excel. */
export type Tercers = { clients: Costat | null; proveidors: Costat | null; fitxer?: string; ignorades?: number };

export const N_TRAMS = 6;
const MAX_LLISTA = 10;
const r2 = (x: number) => Math.round(x * 100) / 100 || 0;

/**
 * Los abonos, cobros y pagos sin asignar se descuentan de las facturas más antiguas del mismo cliente o proveedor:
 * si no, una factura ya pagada saldría como vencida. Lo que sobra es saldo a favor.
 */
function compensa(docs: Doc[]): Doc[] {
  let credit = docs.reduce((a, d) => a + Math.min(0, d.imp), 0);
  const out: Doc[] = [];
  for (const d of docs.filter((x) => x.imp > 0).sort((a, b) => (a.venc < b.venc ? -1 : 1))) {
    const usat = Math.min(d.imp, -credit);
    credit += usat;
    if (d.imp - usat >= 0.005) out.push({ ...d, imp: d.imp - usat });
  }
  if (credit <= -0.005) out.push({ ...docs[0], imp: credit });
  return out;
}

export function agrupa(entrada: Doc[], tancament: string): Costat {
  const perNom = new Map<string, Doc[]>();
  for (const d of entrada) (perNom.get(d.nom) ?? perNom.set(d.nom, []).get(d.nom)!).push(d);
  const docs = [...perNom.values()].flatMap(compensa);
  const trams = new Array<number>(N_TRAMS).fill(0);
  const per = new Map<string, Tercer>();
  for (const d of docs) {
    const dies = Math.round((Date.parse(tancament) - Date.parse(d.venc)) / 86400000);
    trams[d.imp < 0 ? 5 : dies <= 0 ? 0 : dies <= 30 ? 1 : dies <= 60 ? 2 : dies <= 90 ? 3 : 4] += d.imp;
    const t = per.get(d.nom) ?? { nom: d.nom, pendent: 0, vencut: 0, dies: 0 };
    t.pendent += d.imp;
    if (d.imp > 0 && dies > 0) {
      t.vencut += d.imp;
      t.dies = Math.max(t.dies, dies);
    }
    per.set(d.nom, t);
  }
  const tots = [...per.values()].map((t) => ({ ...t, pendent: r2(t.pendent), vencut: r2(t.vencut) })).filter((t) => t.pendent || t.vencut);
  tots.sort((a, b) => b.pendent - a.pendent || b.vencut - a.vencut);
  const resta = tots.slice(MAX_LLISTA);
  const suma = (k: "pendent" | "vencut", xs: Tercer[]) => r2(xs.reduce((a, x) => a + x[k], 0));
  return {
    trams: trams.map(r2),
    total: r2(trams.reduce((a, x) => a + x, 0)),
    vencut: r2(trams[1] + trams[2] + trams[3] + trams[4]),
    llista: tots.slice(0, MAX_LLISTA),
    altres: { n: resta.length, pendent: suma("pendent", resta), vencut: suma("vencut", resta) },
  };
}

/** Comprueba lo recibido del navegador y lo guardado. */
export function esTercers(x: unknown): x is Tercers {
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const costat = (c: Costat | null) =>
    c === null ||
    (typeof c === "object" &&
      Array.isArray(c.trams) && c.trams.length === N_TRAMS && c.trams.every(num) && num(c.total) && num(c.vencut) &&
      Array.isArray(c.llista) && c.llista.length <= MAX_LLISTA &&
      c.llista.every((t) => t && typeof t.nom === "string" && t.nom.length <= 300 && num(t.pendent) && num(t.vencut) && num(t.dies)) &&
      Boolean(c.altres) && num(c.altres.n) && num(c.altres.pendent) && num(c.altres.vencut));
  const t = x as Tercers;
  return (
    Boolean(t) && typeof t === "object" && t.clients !== undefined && t.proveidors !== undefined && costat(t.clients) && costat(t.proveidors) &&
    (t.fitxer === undefined || (typeof t.fitxer === "string" && t.fitxer.length <= 300)) &&
    (t.ignorades === undefined || num(t.ignorades))
  );
}

/* ---------------------------------- Excel ---------------------------------- */

const norm = (x: unknown) => String(x ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim();
const columnes = (f: XRow) => Object.keys(f).filter((k) => k !== "r").sort((a, b) => a.length - b.length || (a < b ? -1 : 1));

/** Fecha de una celda (número de Excel, «31/10/2026» o «2026-10-31») como AAAA-MM-DD; null si no lo es. */
function dataDe(x: string | number | undefined): string | null {
  if (typeof x === "number") return x > 20000 && x < 80000 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(x) * 86400000).toISOString().slice(0, 10) : null;
  const s = (x ?? "").trim();
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(s);
  const iso = m ? `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : /^\d{4}-\d{2}-\d{2}/.exec(s)?.[0];
  return iso && !Number.isNaN(Date.parse(iso)) ? iso : null;
}

/** Documentos pendientes de un Excel: una hoja de clientes y otra de proveedores (nombre, vencimiento e importe pendiente). */
export function llegirPendents(fulls: XSheets, tancament: string, fitxer: string, lang: Lang): Tercers {
  const t = tr(lang);
  const out: Tercers = { clients: null, proveidors: null, fitxer: fitxer.slice(0, 300), ignorades: 0 };
  for (const [full, files] of Object.entries(fulls)) {
    const n = norm(full);
    const qui = /client|deudor|deutor/.test(n) ? "clients" : /prove|acreed|creditor/.test(n) ? "proveidors" : null;
    if (!qui) continue;
    const busca = (f: XRow, re: RegExp) => columnes(f).find((c) => re.test(norm(f[c])));
    const iCap = files.findIndex((f) => busca(f, /^(data |fecha )?(de )?(venc|vto)/) && busca(f, /pendent|pendiente|import|saldo/));
    if (iCap < 0) throw new Error(t(`Full «${full}»: falta la capçalera amb nom, venciment i pendent.`, `Hoja «${full}»: falta la cabecera con nombre, vencimiento y pendiente.`));
    const cap = files[iCap];
    const cVenc = busca(cap, /venc|vto/)!;
    const cImp = busca(cap, /pendent|pendiente/) ?? busca(cap, /import|saldo/)!;
    const cNom = busca(cap, /^(nom|client|provei|prove|rao|razon|deudor|acreed)/) ?? columnes(cap)[0];
    const docs: Doc[] = [];
    for (const f of files.slice(iCap + 1)) {
      const nom = String(f[cNom] ?? "").trim();
      const imp = typeof f[cImp] === "number" ? f[cImp] : f[cImp] === undefined ? null : llegirImport(f[cImp]);
      const venc = dataDe(f[cVenc]);
      // Fila vacía o de total
      if ((!nom && !venc) || (f[cImp] === undefined && !venc) || /^total/.test(norm(nom))) continue;
      if (!nom || imp === null || !venc) out.ignorades!++;
      else if (imp) docs.push({ nom: nom.slice(0, 300), venc, imp });
    }
    // Proveedores con el signo de la contabilidad (haber negativo)
    const signe = docs.reduce((a, d) => a + d.imp, 0) < 0 ? -1 : 1;
    out[qui] = agrupa(docs.map((d) => ({ ...d, imp: d.imp * signe })), tancament);
  }
  if (!out.clients && !out.proveidors) throw new Error(t("No hi ha cap full anomenat «Clients» o «Proveïdors».", "No hay ninguna hoja llamada «Clientes» o «Proveedores»."));
  return out;
}

/** Excel vacío con el formato que se importa. */
export function plantillaPendents(lang: Lang): Uint8Array {
  const t = tr(lang);
  const s = { bold: true, color: "FFFFFF", fill: "2F406C" };
  const buida: (Cella | undefined)[] = [undefined, undefined, { s: { num: "dd/mm/yyyy" } }, { s: { num: "#,##0.00" } }];
  const full = (nom: string, qui: string) => ({
    nom,
    amples: [44, 20, 16, 16],
    files: [{ c: [qui, "Document", t("Venciment", "Vencimiento"), t("Pendent", "Pendiente")].map((v) => ({ v: v === "Document" ? t("Document", "Documento") : v, s })) }, ...Array.from({ length: 300 }, () => ({ c: buida }))],
    fixa: "A2",
  });
  return escriureXlsx([full(t("Clients", "Clientes"), t("Nom del client", "Nombre del cliente")), full(t("Proveïdors", "Proveedores"), t("Nom del proveïdor", "Nombre del proveedor"))], []);
}
