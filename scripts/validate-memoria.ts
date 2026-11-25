/*
 * Compara la memoria calculada por la app con un Notes_memòria.xlsm ya rellenado.
 * Uso: npx tsx scripts/validate-memoria.ts <bc.json> <excel.json> <año>
 *   bc.json    → { company, gl: G_LEntries[], acc: Ficha_cuenta[] } descargado de BC
 *   excel.json → hojas del Excel convertidas a filas { r, A, B, C, ... }
 * No contiene datos de clientes: los lee de los ficheros que se le pasan.
 */
import fs from "node:fs";
import { buildMemoria } from "../src/lib/memoria/definition";
import { Ledger } from "../src/lib/memoria/ledger";
import { makeResolver, rowsOf } from "../src/lib/memoria/resolve";
import type { TableBlock } from "../src/lib/memoria/types";

type XRow = { r: number; [col: string]: string | number };

const [bcPath, xlPath, yearArg] = process.argv.slice(2);
const bc = JSON.parse(fs.readFileSync(bcPath, "utf8"));
const xl: Record<string, XRow[]> = JSON.parse(fs.readFileSync(xlPath, "utf8"));
const N = Number(yearArg ?? 2025);

const L = new Ledger(
  bc.gl.map((e: Record<string, string | number>) => ({ acc: e.G_L_Account_No, date: e.Posting_Date, doc: e.Document_No, src: e.Source_Code ?? "", amt: e.Amount })),
  bc.acc.map((a: Record<string, string>) => ({ no: a.No, name: a.Name })),
);
const doc = buildMemoria(L, N, { name: bc.company, nrt: "", email: "", phone: "", address: "", address2: "", city: "" });
const R = makeResolver(doc, {});

const norm = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const fmt = (x: number) => x.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const secNum = (s: unknown) => String(s ?? "").match(/^(\d+\.\d+(?:\.\d+)?)\.?\s/)?.[1];

let ok = 0, diff = 0;
const lines: string[] = [];

for (const [sheet, rows] of Object.entries(xl)) {
  if (!/^Nota \d+$/.test(sheet)) continue;
  // Secciones del Excel: una fila cuyo texto empieza por 6.1.1, 8.1.2... hasta la siguiente.
  let current: { num: string; rows: XRow[] } | null = null;
  const sections: { num: string; rows: XRow[] }[] = [];
  for (const row of rows) {
    const label = typeof row.B === "string" && !/^\d/.test(String(row.B)) ? row.B : typeof row.A === "string" ? row.A : row.B;
    const n = secNum(row.B) ?? secNum(row.A);
    if (n) { current = { num: n, rows: [] }; sections.push(current); continue; }
    if (current && label) current.rows.push(row);
  }
  for (const sec of sections) {
    const t = [...R.tables.values()].find((x: TableBlock) => secNum(`${x.title} `) === sec.num || secNum(x.title?.replace(/\s.*/, " ") ?? "") === sec.num);
    if (!t) continue;
    const used = new Set<string>();
    const tRows = rowsOf(t, {});
    for (const xr of sec.rows) {
      const labelCol = typeof xr.B === "string" && !/^\d/.test(xr.B) ? "B" : "A";
      // El Excel dice «exercici N / N-1»; la app pone el año real.
      const label = String(xr[labelCol] ?? "").replace(/exercici\s+N-1/gi, `exercici ${N - 1}`).replace(/exercici\s+N\b/gi, `exercici ${N}`);
      const row = tRows.find((r) => !used.has(r.key) && norm(r.label) === norm(label)) ?? tRows.find((r) => !used.has(r.key) && norm(label).startsWith(norm(r.label).slice(0, 12)) && norm(r.label).length > 3);
      if (!row) continue;
      used.add(row.key);
      const startIdx = labelCol === "A" ? 1 : 2; // columna del primer valor (B o C)
      t.cols.forEach((c, i) => {
        if (c.kind === "text") return;
        const xc = String.fromCharCode(64 + startIdx + 1 + i);
        const xv = typeof xr[xc] === "number" ? Math.round((xr[xc] as number) * 100) / 100 : 0;
        const av = R.num(t.id, row.key, c.key);
        if (Math.abs(xv) < 0.005 && Math.abs(av) < 0.005) return;
        if (Math.abs(xv - av) < 0.015) ok++;
        else {
          diff++;
          lines.push(`❌ ${sec.num.padEnd(7)} ${row.label.slice(0, 34).padEnd(34)} ${c.label.slice(0, 22).padEnd(22)} Excel=${fmt(xv).padStart(15)}  App=${fmt(av).padStart(15)}  dif=${fmt(av - xv)}`);
        }
      });
    }
  }
}
console.log(`Celdas con importe que cuadran: ${ok}`);
console.log(`Diferencias: ${diff}`);
lines.forEach((l) => console.log(l));

/* ---- Balanç (805-B2) y PiG (805-B1) frente a las hojas "Dynamics" (F = N, I = N-1) ---- */
const strip = (s: unknown) => norm(String(s ?? "").replace(/^\s*(?:[A-Z]\)|[IVX]+\.|\d+\.|[a-z]\)|-)\s*/, ""));
let okE = 0;
const diffE: string[] = [];
for (const [sheet, ids] of [["Dynamics Balanç", ["b2.actiu", "b2.passiu"]], ["Dynamics PiG", ["b1.pig"]]] as const) {
  const used = new Set<string>();
  for (const xr of xl[sheet] ?? []) {
    if (xr.r < 16 || typeof xr.A !== "string") continue;
    const tid = ids.length === 2 ? (xr.r <= 30 ? ids[0] : ids[1]) : ids[0];
    const t = R.tables.get(tid)!;
    const label = strip(xr.A);
    const row = t.rows.find((r) => !used.has(tid + r.key) && strip(r.label) === label) ?? t.rows.find((r) => !used.has(tid + r.key) && strip(r.label).slice(0, 14) === label.slice(0, 14));
    if (!row) continue;
    used.add(tid + row.key);
    for (const [xc, ck] of [["F", "n"], ["I", "n1"]] as const) {
      const xv = typeof xr[xc] === "number" ? Math.round((xr[xc] as number) * 100) / 100 : 0;
      const av = R.num(tid, row.key, ck);
      if (Math.abs(xv - av) < 0.015) okE++;
      else diffE.push(`❌ ${sheet.padEnd(16)} ${row.label.slice(0, 50).padEnd(50)} ${ck === "n" ? "N  " : "N-1"} Excel=${fmt(xv).padStart(15)}  App=${fmt(av).padStart(15)}  dif=${fmt(av - xv)}`);
    }
  }
}
console.log(`\nBalanç/PiG — líneas×año que cuadran: ${okE}, diferencias: ${diffE.length}`);
diffE.forEach((l) => console.log(l));
for (const f of doc.forms) for (const b of f.blocks) if (b.t === "p" && b.text.startsWith("⚠")) console.log(`${f.number}: ${b.text}`);
