/*
 * Prueba de lectura de facturas con los casos del feedback (OcrFeedback). Los PDF no están en el
 * repo (son documentos de clientes): se pasan en una carpeta como 1.pdf … 16.pdf.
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
  // Feedback del 4 y el 7 de diciembre de 2026 (PDF con texto): 6.pdf … 15.pdf
  { f: "6.pdf", vendor: "ROSA DISTRIBUCIO I NETEJA, SL (RODISNET)", who: "RODISNET", no: "N-055824", date: "2026-11-30", net: 21.42, vat: 0.96, total: 22.38 },
  { f: "7.pdf", vendor: "FUNDACIÓ PRIVADA NOSTRA SENYORA MERITXELL", who: "FUND. MERITXELL", no: "861", date: "2026-11-30", net: 1565.24, vat: 0, total: 1565.24 },
  { f: "8.pdf", vendor: "MÚTUA ELÈCTRICA DE SANT JULIÀ DE LÒRIA, SA", who: "MUTUA ELECTRICA", no: "2026/L11/63094", date: "2026-11-30", net: 72.5, vat: 3.26, total: 75.76 },
  { f: "9.pdf", vendor: "COMPANYIA PIRENAICA DE TURISME SL - RENT A CAR", who: "PIRENAICA", no: "2600004892", date: "2026-05-08", net: 240, vat: 10.8, total: 250.8 },
  { f: "10.pdf", vendor: "SERRALLERIA PUY, SL", who: "SERRALLERIA PUY", no: "F00/00092689", date: "2026-11-05", net: 47, vat: 2.12, total: 49.12 },
  { f: "11.pdf", vendor: "STRATEGOS, SL", who: "STRATEGOS", no: "109622", date: "2026-11-25", net: 744.58, vat: 33.51, total: 778.09 },
  { f: "12.pdf", vendor: "TOT NET - XAMI, SL", who: "TOT NET XAMI", no: "A-1.056", date: "2026-11-30", net: 75, vat: 3.38, total: 78.38 },
  { f: "13.pdf", vendor: "AUTO SELECCIÓ, SA", who: "AUTO SELECCIO", no: "2602421", date: "2026-11-19", net: 93.31, vat: 4.2, total: 97.51 },
  { f: "14.pdf", vendor: "PRODOMO DOMOTICS, SLU", who: "PRODOMO", no: "270002", date: "2026-11-20", net: 41, vat: 1.85, total: 42.85 },
  { f: "15.pdf", vendor: "EXPRESS CLIMA", who: "EXPRESS CLIMA", no: "614001379", date: "2026-08-17", net: 1237.37, vat: 55.68, total: 1293.05 },
  // Dos tipos de IGI, cada uno en su línea del cuadro (4,5 % y 1 %)
  { f: "16.pdf", vendor: "ESTACIÓ ENCLAR CARBURANTS ANDORRANS", who: "ENCLAR", no: "1346188", date: "2026-10-31", net: 15239.05, vat: 685.41, total: 15924.46, lines: 2 },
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
  const COMPANIES: Record<string, string> = { "1.pdf": "MORFA, SL", "2.pdf": "ST GEORGES, SA", "3.pdf": "HEREUS VILA AMIGO", "4.pdf": "HEREUS VILA AMIGO", "5.pdf": "MARIA CARME REBES D'ARENY PLANDOLIT", "6.pdf": "STRATEGOS, SL", "7.pdf": "SANTUARI DE MERITXELL", "8.pdf": "EL LLORER, SL", "9.pdf": "EFECTE BOOMERANG, SL", "10.pdf": "TONIVILA", "11.pdf": "BOSCALT PARTNERS, SA", "12.pdf": "TONIVILA", "13.pdf": "TONIVILA", "14.pdf": "TONIVILA", "15.pdf": "SANFONS IMMOBLES, SL", "16.pdf": "TONIVILA" };
  for (const c of CASES) {
    const ctx = await getBcContext(COMPANIES[c.f]);
    const r = (await processPdf(ctx, c.f, new Uint8Array(fs.readFileSync(`${process.argv[2]}/${c.f}`)))) as { vendor?: { number: string; name: string }; suggestion?: { invoiceNo?: string; invoiceDate?: string; net?: number; vat?: number; total?: number; lines?: { number?: string; unitCost?: number; taxCode?: string; vatAmount?: number }[] } };
    const s = r.suggestion ?? {};
    const ok = r.vendor?.name === c.vendor && s.invoiceNo === c.no && s.invoiceDate === c.date && Math.abs((s.total ?? 0) - c.total) < 0.005;
    // El IGI de las líneas tiene que sumar el de la factura (Serralleria Puy: 2,12 y no 2,11)
    const lineVat = (s.lines ?? []).reduce((a, l) => a + (l.vatAmount ?? 0), 0);
    const vatOk = !(s.lines ?? []).length || s.vat == null || Math.abs(lineVat - s.vat) < 0.005;
    if (!ok || !vatOk) fails++;
    console.log(`${ok && vatOk ? "OK   " : "FALLA"} [BC] ${c.who.padEnd(16)} proveedor ${r.vendor ? r.vendor.name : "—"} · ${s.invoiceNo} · ${s.invoiceDate} · ${s.net} + ${s.vat} = ${s.total} · líneas ${(s.lines ?? []).map((l) => `${l.unitCost} ${l.taxCode} (${l.vatAmount})`).join(" | ")}${vatOk ? "" : "  ← IGI de las líneas"}`);
  }
  console.log(fails ? `\n${fails} caso(s) fallan.` : "\nTodos bien (con BC).");
}
