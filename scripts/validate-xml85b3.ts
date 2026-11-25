/*
 * Compara el XML 85B3 generado por la app con un XML presentado.
 * Uso: npx tsx scripts/validate-xml85b3.ts <bc.json> <presentado.xml> <año>
 */
import fs from "node:fs";
import { buildMemoria } from "../src/lib/memoria/definition";
import { Ledger } from "../src/lib/memoria/ledger";
import { buildXml85b3 } from "../src/lib/memoria/xml85b3";

const [bcPath, xmlPath, yearArg] = process.argv.slice(2);
const bc = JSON.parse(fs.readFileSync(bcPath, "utf8"));
const L = new Ledger(
  bc.gl.map((e: Record<string, string | number>) => ({ acc: e.G_L_Account_No, date: e.Posting_Date, doc: e.Document_No, src: e.Source_Code ?? "", amt: e.Amount })),
  bc.acc.map((a: Record<string, string>) => ({ no: a.No, name: a.Name })),
);
const doc = buildMemoria(L, Number(yearArg ?? 2025), { name: bc.company, nrt: "", email: "", phone: "", address: "", address2: "", city: "" }, "ca");
const { xml, mapped, total } = buildXml85b3(doc, {});
fs.writeFileSync(xmlPath.replace(/\.xml$/, ".generat.xml"), xml);

const parse = (s: string) => {
  const m = new Map<string, string>();
  for (const x of s.matchAll(/<(A_[0-9A-Z_]+) form="85B3" offset="(\d+)">([^<]*)</g)) m.set(`${x[1]}[${x[2]}]`, x[3]);
  return m;
};
const ref = parse(fs.readFileSync(xmlPath, "utf8"));
const gen = parse(xml);
const num = (v?: string) => (v && /^[0-9.]+-?$/.test(v) ? (v.endsWith("-") ? -Number(v.slice(0, -1)) : Number(v)) : null);
let ok = 0, bad = 0, missing = 0;
const byBlock = new Map<string, { ok: number; bad: number }>();
const diffs: string[] = [];
for (const [k, v] of ref) {
  const a = num(v);
  if (a === null || Math.abs(a) < 0.005) continue;
  const g = num(gen.get(k));
  const block = String(Math.floor(Number(k.match(/^A_(\d+)/)![1]) / 100) * 100);
  const b = byBlock.get(block) ?? { ok: 0, bad: 0 };
  if (g === null) { missing++; b.bad++; diffs.push(`  falta   ${k} = ${v}`); }
  else if (Math.abs(g - a) < 0.015) { ok++; b.ok++; }
  else { bad++; b.bad++; diffs.push(`  ≠       ${k}  presentat=${v}  app=${gen.get(k)}`); }
  byBlock.set(block, b);
}
console.log(`Etiquetas generadas: ${total} · con valor de la app: ${mapped}`);
console.log(`Importes ≠0 del XML presentado: ${ok + bad + missing} → coinciden ${ok}, distintos ${bad}, sin mapear ${missing}`);
console.log("Por bloque (casilla/100):", [...byBlock].sort((x, y) => +x[0] - +y[0]).map(([k, v]) => `${k}:${v.ok}/${v.ok + v.bad}`).join("  "));
diffs.forEach((d) => console.log(d));
