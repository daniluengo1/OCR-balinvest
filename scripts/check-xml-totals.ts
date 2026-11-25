/*
 * Verifica el mapeo del XML 85B3 con un XML «sonda» reimportado en e-tràmits:
 * cada casilla de la sonda vale su propio código, así que cada total recalculado por e-tràmits
 * debe ser igual a la suma de los códigos de las casillas que la app asigna a las filas de esa tabla.
 * Uso: npx tsx scripts/check-xml-totals.ts <sonda.xml> <exportado-de-etramits.xml>
 */
import fs from "node:fs";
import { buildMemoria } from "../src/lib/memoria/definition";
import { Ledger } from "../src/lib/memoria/ledger";
import { rowsOf, tablesOf } from "../src/lib/memoria/resolve";
import { debugCellMap, debugListMap } from "../src/lib/memoria/xml85b3";

const [sondaPath, nouPath] = process.argv.slice(2);
const parse = (s: string) => new Map([...s.matchAll(/<(A_\d+_[A-Z0-9_]+) form="85B3" offset="(\d+)">([^<]*)</g)].map((m) => [`${m[1]}[${m[2]}]`, m[3]]));
const num = (v?: string) => (v && /^[0-9.]+-?$/.test(v) ? (v.endsWith("-") ? -parseFloat(v) : parseFloat(v)) : NaN);
const sonda = parse(fs.readFileSync(sondaPath, "utf8"));
const nou = parse(fs.readFileSync(nouPath, "utf8"));

const doc = buildMemoria(new Ledger([]), 2025, { name: "", nrt: "", email: "", phone: "", address: "", address2: "", city: "" }, "ca");
const tables = tablesOf(doc);
const map = debugCellMap();
const byCell = new Map(map.map((m) => [m.cell, m.tag]));
// Listas: total de una columna = suma de todas sus filas (offset ≥ 1) en lo exportado por e-tràmits.
const listCol = new Map(debugListMap().map((m) => [m.cell, m.tag]));
const listSum = (tag: string) => [...nou].filter(([k]) => k.startsWith(`${tag}[`) && !k.endsWith("[0]")).reduce((a, [, v]) => a + (num(v) || 0), 0);

let ok = 0, bad = 0, skip = 0, data = 0;
for (const m of map) {
  const [tid, row, col] = [m.cell.split(".").slice(0, -2).join("."), m.cell.split(".").at(-2)!, m.cell.split(".").at(-1)!];
  const t = tables.get(tid);
  const r = t?.rows.find((x) => x.key === row);
  if (!t || !r || !(r.style === "total" || r.sumOf)) continue; // solo filas de total/subtotal
  const got = num(nou.get(`${m.tag}[0]`));
  if (Number.isNaN(got)) { skip++; continue; } // la tabla no se cargó en e-tràmits
  if (got === num(sonda.get(`${m.tag}[0]`))) { data++; continue; } // e-tràmits no la recalcula: es una casilla de dato
  const parts = (r.sumOf ?? rowsOf(t, {}).filter((x) => x.key !== row && (!x.style || x.style === "indent")).map((x) => x.key));
  let expected = 0; const missing: string[] = [];
  if (listCol.has(`${tid}.${col}`)) {
    const e = listSum(listCol.get(`${tid}.${col}`)!);
    if (Math.abs(e - got) < 0.005) ok++;
    else { bad++; console.log(`❌ ${m.tag.padEnd(28)} ${m.cell.padEnd(26)} e-tràmits=${got}  lista=${e}`); }
    continue;
  }
  for (const p of parts) {
    const tag = byCell.get(`${tid}.${p}.${col}`);
    // Valor exportado por e-tràmits: igual al de la sonda en casillas de dato, recalculado en subtotales.
    const v = tag ? num(nou.get(`${tag}[0]`) ?? sonda.get(`${tag}[0]`)) : NaN;
    if (Number.isNaN(v)) missing.push(p); else expected += v;
  }
  if (Math.abs(expected - got) < 0.005) ok++;
  else { bad++; console.log(`❌ ${m.tag.padEnd(28)} ${m.cell.padEnd(26)} e-tràmits=${got}  según la app=${expected}  dif=${got - expected}${missing.length ? `  (filas sin casilla: ${missing.join(",")})` : ""}`); }
}
console.log(`\nTotales verificados: ${ok} correctos · ${bad} incorrectos · ${data} de dato (no las recalcula) · ${skip} sin datos (pasos de e-tràmits no cargados)`);
