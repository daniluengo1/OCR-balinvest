/*
 * Prueba de lectura de facturas con los casos del feedback (OcrFeedback). Los PDF no están en el
 * repo (son documentos de clientes): se pasan en una carpeta como 1.pdf … 5.pdf.
 *   npx tsx scripts/ocr-feedback.mts <carpeta>          (lectura del PDF)
 *   npx tsx scripts/ocr-feedback.mts <carpeta> --bc     (además, como la app con BC: ver abajo)
 */
import fs from "node:fs";
const { pdfText, guessHeader, totals } = await import("../src/lib/ocr");
const CASES = [
  { f: "1.pdf", vendor: "PROTECVALL", who: "PROTECVALL", no: "C 475727", date: "2026-11-30", net: 54.82, vat: 2.47, total: 57.29 },
  { f: "2.pdf", vendor: "DISAND, SA", who: "DISAND", no: "322.266", date: "2026-11-15", net: 110.54, vat: 1.11, total: 111.65 },
  { f: "3.pdf", vendor: "TERMAL INSTAL·LACIONS", who: "TERMAL", no: "20260439", date: "2026-11-30", net: 97, vat: 4.37, total: 101.37 },
  { f: "4.pdf", vendor: "PINTURES MILLAS", who: "PINTURES MILLAS", no: "FR-3529", date: "2026-11-30", net: 2.14, vat: 0.1, total: 2.24 },
  { f: "5.pdf", vendor: "HEKKIO", who: "HEKKIO", no: "HK-0123-26", date: "2026-11-23", net: 216.59, vat: 9.41, total: 226, lines: 2 },
];
let fails = 0;
for (const c of CASES) {
  const t = await pdfText(new Uint8Array(fs.readFileSync(`${process.argv[2]}/${c.f}`)));
  const h = guessHeader(t, c.f);
  const tt = totals(t);
  const got = { no: h.invoiceNo, date: h.invoiceDate, net: tt.net, vat: tt.vat, total: tt.total, lines: tt.taxBreakdown?.length ?? 1 };
  const bad = (Object.keys(got) as (keyof typeof got)[]).filter((k) => k in c && (c as Record<string, unknown>)[k] !== got[k] && !(typeof got[k] === "number" && Math.abs((got[k] as number) - ((c as unknown as Record<string, number>)[k])) < 0.005));
  if (bad.length) fails++;
  console.log(`${bad.length ? "FALLA" : "OK   "} ${c.who.padEnd(16)} ${JSON.stringify(got)}${bad.length ? `  ← ${bad.join(", ")}` : ""}`);
}
console.log(fails ? `\n${fails} caso(s) fallan.` : "\nTodos bien.");

/*
 * Prueba completa como la app (processPdf: proveedor de BC, líneas e IGI), solo lectura de BC.
 * Necesita BC_TENANT_ID, BC_CLIENT_ID, BC_CLIENT_SECRET y BC_ENVIRONMENT en el entorno:
 *   npx tsx scripts/ocr-feedback.mts <carpeta> --bc
 */
if (process.argv.includes("--bc")) {
  const { getBcContext } = await import("../src/lib/bcClient");
  const { processPdf } = await import("../src/lib/ocr");
  const COMPANIES: Record<string, string> = { "1.pdf": "MORFA, SL", "2.pdf": "ST GEORGES, SA", "3.pdf": "HEREUS VILA AMIGO", "4.pdf": "HEREUS VILA AMIGO", "5.pdf": "MARIA CARME REBES D'ARENY PLANDOLIT" };
  for (const c of CASES) {
    const ctx = await getBcContext(COMPANIES[c.f]);
    const r = (await processPdf(ctx, c.f, new Uint8Array(fs.readFileSync(`${process.argv[2]}/${c.f}`)))) as { vendor?: { number: string; name: string }; suggestion?: { invoiceNo?: string; invoiceDate?: string; net?: number; vat?: number; total?: number; lines?: { number?: string; unitCost?: number; taxCode?: string; vatAmount?: number }[] } };
    const s = r.suggestion ?? {};
    const ok = r.vendor?.name === c.vendor && s.invoiceNo === c.no && s.invoiceDate === c.date && Math.abs((s.total ?? 0) - c.total) < 0.005;
    if (!ok) fails++;
    console.log(`${ok ? "OK   " : "FALLA"} [BC] ${c.who.padEnd(16)} proveedor ${r.vendor ? r.vendor.name : "—"} · ${s.invoiceNo} · ${s.invoiceDate} · ${s.net} + ${s.vat} = ${s.total} · líneas ${(s.lines ?? []).map((l) => `${l.unitCost} ${l.taxCode}`).join(" | ")}`);
  }
  console.log(fails ? `\n${fails} caso(s) fallan.` : "\nTodos bien (con BC).");
}
