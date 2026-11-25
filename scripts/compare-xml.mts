/*
 * Compara dos XML de e-tràmits casilla a casilla (p. ej. el que genera esta app y el que genera
 * la app donde se ha integrado, para la misma empresa y ejercicio).
 *
 *   node node_modules/tsx/dist/cli.mjs scripts/compare-xml.mts <a.xml> <b.xml>
 */
import { readFileSync } from "node:fs";

const [fa, fb] = process.argv.slice(2);
if (!fa || !fb) {
  console.log("Uso: compare-xml.mts <a.xml> <b.xml>");
  process.exit(2);
}

/** Casillas del XML: "A_02_805B2_ACTNC@0" → valor. */
function cells(path: string): Map<string, string> {
  const xml = readFileSync(path, "utf8");
  const m = new Map<string, string>();
  for (const [, tag, offset, value] of xml.matchAll(/<(A_[^\s>]+)[^>]*?offset="(\d+)"[^>]*>([^<]*)<\/\1>/g)) m.set(`${tag}@${offset}`, value);
  return m;
}

const a = cells(fa);
const b = cells(fb);
const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
const diffs = keys.filter((k) => a.get(k) !== b.get(k));
for (const k of diffs) console.log(`${k.padEnd(45)} ${String(a.get(k) ?? "(no hi és)").padStart(18)}  ${String(b.get(k) ?? "(no hi és)").padStart(18)}`);
const bytes = readFileSync(fa, "utf8").replace(/\r\n/g, "\n").trim() === readFileSync(fb, "utf8").replace(/\r\n/g, "\n").trim();
console.log(`\n${keys.length} casillas, ${diffs.length} distintas.${diffs.length === 0 ? (bytes ? " Ficheros idénticos." : " Mismos valores, pero el texto del fichero difiere (orden o formato).") : ""}`);
process.exit(diffs.length || !bytes ? 1 : 0);
