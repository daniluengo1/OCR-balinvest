/*
 * Prueba de referencia («golden»): genera B1, B2 y B3 de la empresa ficticia de fixture.ts y
 * compara el resultado con los ficheros guardados en scripts/golden/expected/.
 *
 *   node node_modules/tsx/dist/cli.mjs scripts/golden/golden.mts            → comprueba (sale con error si algo cambia)
 *   node node_modules/tsx/dist/cli.mjs scripts/golden/golden.mts --update   → vuelve a guardar los ficheros esperados
 *
 * Se comparan:
 *  - b1.xml, b2.xml, b3.xml: los XML de e-tràmits, byte a byte.
 *  - excel-plan.json, b3-excel.xml: importación de un Excel de notas ficticio (qué se importa y el XML resultante).
 *  - informe-ca.json, informe-es.json: todo lo que se ve en pantalla y en el PDF (textos, filas,
 *    columnas y el valor efectivo de cada celda y de cada campo), en catalán y en castellano.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "expected");

// La firma de la memoria lleva la fecha de hoy: se fija para que el resultado no cambie.
const { TODAY } = await import("./fixture");
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args: unknown[]) {
    // @ts-expect-error mismos argumentos que Date
    super(...(args.length ? args : [TODAY]));
  }
  static now() {
    return new RealDate(TODAY).getTime();
  }
} as DateConstructor;

const { YEAR, INFO, fixtureLedger, fixtureSaved, fixtureExcel } = await import("./fixture");
const { planExcelImport, applyChanges } = await import("../../src/lib/memoria/excel-import");
const { Ledger } = await import("../../src/lib/memoria/ledger");
const { buildMemoria } = await import("../../src/lib/memoria/definition");
const { makeResolver, rowsOf, fieldText, fillText } = await import("../../src/lib/memoria/resolve");
const { buildXml85b3 } = await import("../../src/lib/memoria/xml85b3");
const { buildXmlEstat } = await import("../../src/lib/memoria/xml-estats");
const { expandBlocks } = await import("../../src/lib/memoria/sections");
type Doc = import("../../src/lib/memoria/types").MemoriaDoc;
type Saved = import("../../src/lib/memoria/types").SavedValues;
type Block = import("../../src/lib/memoria/types").Block;

/** Todo lo visible del informe, con los valores ya resueltos (cálculo + valores manuales + totales). */
function snapshot(doc: Doc, saved: Saved) {
  const R = makeResolver(doc, saved);
  const field = (id: string) => fieldText(doc, saved, id);
  const txt = (s: string) => fillText(s, doc, field, "");
  const block = (b: Block): unknown => {
    switch (b.t) {
      case "table":
        return {
          table: b.id,
          title: b.title,
          cols: b.cols.map((c) => `${c.key}|${c.kind ?? "money"}|${c.label}`),
          rows: rowsOf(b, saved).map((r) => ({
            key: r.key,
            label: (saved[`${b.id}.${r.key}.__label`] as string | undefined) ?? r.label,
            style: r.style,
            note: r.note,
            values: Object.fromEntries(b.cols.map((c) => [c.key, c.kind === "text" || c.kind === "country" ? R.text(b.id, r.key, c.key) : R.num(b.id, r.key, c.key)])),
            origin: r.src,
            cells: r.cells && Object.fromEntries(Object.entries(r.cells).map(([k, c]) => [k, [c.src, c.how]])),
          })),
        };
      case "fields":
        return { fields: b.title, items: b.items.map((f) => `${f.id}|${f.label}|${field(f.id)}`) };
      case "yesno":
        return { yesno: b.id, label: b.label, value: saved[b.id] ?? null, detail: b.detail && field(b.detail.id), amount: b.amount && (saved[b.amount.id] ?? null) };
      case "textarea":
        return { textarea: b.id, label: b.label, value: field(b.id) };
      case "h":
      case "p":
        return { [b.t]: txt(b.text) };
      case "bullets":
      case "numbered":
        return { [b.t]: b.items.map(txt) };
      case "static":
        return { static: [b.head, ...b.rows] };
    }
  };
  return {
    year: doc.year,
    company: doc.company,
    forms: doc.forms.map((f) => ({ form: f.number, title: f.title, blocks: f.blocks.map(block) })),
    notes: doc.notes.map((n) => ({ note: n.num, title: n.title, blocks: expandBlocks(n.blocks, saved).map(block) })),
  };
}

const { entries, accounts } = fixtureLedger();
const L = new Ledger(entries, accounts);
const docCa = buildMemoria(L, YEAR, INFO, "ca");
const saved = fixtureSaved(docCa);
const docEs = buildMemoria(L, YEAR, INFO, "es");

// Importación de un Excel de notas ficticio: plan (qué se importa y qué no) y memoria resultante.
const R0 = makeResolver(docCa, saved);
const plan = planExcelImport(docCa, saved, fixtureExcel(docCa, saved, R0.num));
const withExcel: Saved = { ...saved };
for (const [k, v] of applyChanges(saved, plan, "fixture.xlsx")) {
  if (v === null) delete withExcel[k];
  else withExcel[k] = v;
}
const planSummary = {
  cells: plan.cells.map((c) => `${c.key} excel=${c.excel} bc=${c.bc}`),
  zeros: plan.zeros.map((c) => `${c.key} bc=${c.bc}`),
  totals: plan.totals.map((c) => `${c.key} excel=${c.excel} app=${c.bc}`),
  missingSections: plan.missingSections,
  missingRows: plan.missingRows,
};

const files: Record<string, string> = {
  "b1.xml": buildXmlEstat("b1", docCa, saved),
  "b2.xml": buildXmlEstat("b2", docCa, saved),
  "b3.xml": buildXml85b3(docCa, saved).xml,
  "informe-ca.json": JSON.stringify(snapshot(docCa, saved), null, 1),
  "informe-es.json": JSON.stringify(snapshot(docEs, saved), null, 1),
  "excel-plan.json": JSON.stringify(planSummary, null, 1),
  "b3-excel.xml": buildXml85b3(docCa, withExcel).xml,
};

if (process.argv.includes("--update")) {
  mkdirSync(OUT, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(OUT, name), content + "\n");
  console.log(`Guardados ${Object.keys(files).length} ficheros en ${OUT} (${entries.length} movimientos, ${Object.keys(saved).length} valores manuales).`);
} else {
  let fails = 0;
  for (const [name, content] of Object.entries(files)) {
    const path = join(OUT, name);
    const expected = existsSync(path) ? readFileSync(path, "utf8").replace(/\r\n/g, "\n") : null;
    if (expected === content + "\n") {
      console.log(`OK     ${name}`);
      continue;
    }
    fails++;
    if (expected === null) {
      console.log(`FALTA  ${name} (ejecuta con --update)`);
      continue;
    }
    const a = expected.split("\n");
    const b = (content + "\n").split("\n");
    const diffs: string[] = [];
    for (let k = 0; k < Math.max(a.length, b.length) && diffs.length < 8; k++)
      if (a[k] !== b[k]) diffs.push(`  línea ${k + 1}\n    esperado: ${a[k] ?? "(nada)"}\n    obtenido: ${b[k] ?? "(nada)"}`);
    console.log(`DIFIERE ${name}\n${diffs.join("\n")}`);
  }
  console.log(fails ? `\n${fails} fichero(s) distintos.` : "\nTodo idéntico.");
  process.exit(fails ? 1 : 0);
}
