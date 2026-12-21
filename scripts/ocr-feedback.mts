/*
 * Prueba de lectura de facturas con los casos del feedback (OcrFeedback). Los PDF no están en el
 * repo (son documentos de clientes): se pasan en una carpeta como 1.pdf … 41.pdf.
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
  // Feedback del 10 al 17 de diciembre de 2026: 17.pdf … 41.pdf. `name` es el nombre original del fichero (también da pistas).
  // Los que no están en COMPANIES son de otro BC (Advantia): solo se comprueba la lectura.
  { f: "17.pdf", name: "20261110_Fra. EC019007417FAC26 Luz Casa Toskan 30.09.2026 al 31.10.2026.pdf", vendor: "POWER WATT ENERGY ISLAND", who: "POWER WATT ENERG", no: "EC019007417FAC26", date: "2026-11-10", net: 980.42, vat: 205.89, total: 1186.31 },
  { f: "18.pdf", name: "Toskan - 20261130_Fra. 98651061 Alquiler y Mantenimiento.pdf", vendor: "REPSOL BUTANO, SA", who: "REPSOL BUTANO, S", no: "98651061", date: "2026-11-30", net: 55.7, vat: 11.7, total: 67.4 },
  { f: "19.pdf", name: "Toskan - 20261201_Fra. B46_26012767 Seguridad-Videovigilancia Casa Toskan.pdf", vendor: "CHECK VIDEO AND SECURITY, SL", who: "CHECK VIDEO AND ", no: "B46/26012767", date: "2026-12-01", net: 81.37, vat: 17.09, total: 98.46 },
  { f: "20.pdf", name: "AcademiaSingularFacturaVE5374.pdf", vendor: "SINGULAR", who: "SINGULAR", no: "VE/26-005374", date: "2026-12-01", net: 164, vat: 0, total: 164 },
  { f: "21.pdf", name: "St Georges - 20261130_Fra. 11-792 OFI3.pdf", vendor: "OFI 3, SL", who: "OFI 3, SL", no: "11/792", date: "2026-11-30", net: 249.92, vat: 11.25, total: 261.17 },
  { f: "22.pdf", name: "St Georges - 20261130_Fra. 1349506 Combustible vehicles i rentat.pdf", vendor: "ESTACIÓ ENCLAR CARBURANTS ANDORRANS, SA", who: "ESTACIÓ ENCLAR C", no: "1349506", date: "2026-11-30", net: 320.29, vat: 14.41, total: 334.7 },
  { f: "23.pdf", name: "FACTURA_20261105133249253CMPSLKQIUAEMZ.pdf", vendor: "CROWE", who: "CROWE", no: "F20260001455", date: "2026-11-05", net: 5050, vat: 227.25, total: 5277.25 },
  { f: "24.pdf", name: "20250131_Andornet_L-4107.pdf", vendor: "ANDORNET", who: "ANDORNET", no: "L/4107", date: "2025-01-31", net: 901.25, vat: 40.56, total: 941.81 },
  { f: "25.pdf", name: "20260922_Gamerin_2026132.pdf", vendor: "GAMERIN", who: "GAMERIN", no: "2026132", date: "2026-09-22", net: 5000, vat: 0, total: 5000 },
  { f: "26.pdf", name: "20260930_Magatzems_Coma_3300.pdf", vendor: "MAGATZEMS COMA", who: "MAGATZEMS COMA", no: "3300", date: "2026-09-30", net: 12.48, vat: 0.12, total: 12.6 },
  { f: "27.pdf", name: "20260717_ORIGIN MARINE DISTRIBUTION_EST-0004496_PRESUPUESTO.pdf", vendor: "ORIGIN MARINE", who: "ORIGIN MARINE", no: "EST-0004496", date: "2026-07-17", net: 200, vat: 42, total: 242 },
  { f: "28.pdf", name: "20261118_Ripoll_Advocats_21107-26.pdf", vendor: "RIPOLL ADVOCATS", who: "RIPOLL ADVOCATS", no: "21107/26", date: "2026-11-18", net: 711.28, vat: 30.65, total: 741.93, lines: 2 },
  { f: "29.pdf", name: "0001-0004345_vinsco_31-03-2025.pdf", vendor: "VINS CO 1999", who: "VINS CO 1999", no: "0001/0004345", date: "2025-03-31", net: 743.58, vat: 33.46, total: 777.04 },
  { f: "30.pdf", name: "20261116_Credit_Andorra_O-00871870-2026.pdf", vendor: "CRÈDIT ANDORRA", who: "CRÈDIT ANDORRA", no: "O-00871870/2026", date: "2026-11-16", net: 1, vat: 0.1, total: 1.1 },
  { f: "31.pdf", name: "FA11035.pdf", vendor: "ATECI", who: "ATECI", no: "11035", date: "2026-12-03", net: 300, vat: 13.5, total: 313.5 },
  { f: "32.pdf", name: "2026-11-04_Font_Distribucio_1301.pdf", vendor: "FONT DISTRIBUCIÓ IBÈRICA, SLU", who: "FONT DISTRIBUCIÓ", no: "1301", date: "2026-11-04", net: 159.1, vat: 1.59, total: 160.69 },
  { f: "33.pdf", name: "2026-11-04_Unio_Hotelera_Andorra_2026545.pdf", vendor: "UHA - UNIO HOTELERA D'ANDORRA", who: "UHA - UNIO HOTEL", no: "2026545", date: "2026-11-04", net: 79.52, vat: 0, total: 79.52 },
  { f: "34.pdf", name: "2026-11-13_ASG_900003276.pdf", vendor: "Alexandre Seleccions Gastronomiques SLU (ASG)", who: "Alexandre Selecc", no: "900003276", date: "2026-11-13", net: 97.58, vat: 0.98, total: 98.56 },
  { f: "35.pdf", name: "2026-11-15_Andorcarn_2027-925.pdf", vendor: "ANDORCARN, S.A.", who: "ANDORCARN, S.A.", no: "2.027/925", date: "2026-11-15", net: 25.21, vat: 0.25, total: 25.46 },
  { f: "36.pdf", name: "2026-11-30_IDPA_267011784.pdf", vendor: "IDPA", who: "IDPA", no: "267011784", date: "2026-11-30", net: 22.29, vat: 0.23, total: 22.52, lines: 2 },
  { f: "37.pdf", name: "01262080_factura_p1_01262080.pdf", vendor: "HOYA LENS IBERICA", who: "HOYA LENS IBERIC", no: "01262080", date: "2026-11-04", net: 192.18, vat: 0, total: 192.18 },
  { f: "38.pdf", name: "BAUSCH_FRA_IN2600121532.pdf", vendor: "BAUSCH & LOMB, SA", who: "BAUSCH & LOMB, S", no: "IN2600121532", date: "2026-11-30", net: 76.31, vat: 0, total: 76.31 },
  { f: "39.pdf", name: "FCT 2026-502A.pdf", vendor: "PROJECTES NOU SÒL, SLU", who: "PROJECTES NOU SÒ", no: "2026-502", date: "2026-11-30", net: 1712.5, vat: 77.06, total: 1789.56 },
  { f: "40.pdf", name: "FACTURA-04516-Amalia_Vinyes_Dabad___Manteniments ECONET.pdf", vendor: "ECO-NETEGES ESPECIALS, S.A. (ECONET)", who: "ECO-NETEGES ESPE", no: "EF04516", date: "2026-12-15", net: 420, vat: 18.9, total: 438.9 },
  { f: "41.pdf", name: "2026 12 01 MONDAY.pdf", vendor: "MONDAY ANDORRA, SLU", who: "MONDAY ANDORRA, ", no: "CAR20265557", date: "2026-12-01", net: 349, vat: 15.71, total: 364.71 },
  // Feedback del 21 de diciembre de 2026 (Criterium): el número y la fecha salen del nombre del fichero «fecha_proveedor_número»
  { f: "42.pdf", name: "2026-11-04_Premium_Food_Service_PFS-2026-600190.pdf", vendor: "Premium Food Service SLU", who: "PREMIUM FOOD", no: "PFS-2026-600190", date: "2026-11-04", net: 378.24, vat: 3.78, total: 382.02 },
  // Base, cuota y total en una fila y el tipo (1 %) en otra. `bcNo`: con BC, escrito como las anteriores del proveedor
  { f: "43.pdf", name: "2026-11-15_DAPA_100659.pdf", vendor: "Dapa", who: "DAPA", no: "99/100659", date: "2026-11-15", net: 25.5, vat: 0.26, total: 25.76 },
  { f: "44.pdf", name: "2026-11-19_ADA_V-26-000436.pdf", vendor: "ADA, SL", who: "ADA", no: "V/26-000436", date: "2026-11-19", net: 582.29, vat: 26.2, total: 608.49 },
  { f: "45.pdf", name: "2026-11-30_Antoni_Amat_Verge_26-595.pdf", vendor: "ANTONI AMAT VERGE, S.L.U.", who: "ANTONI AMAT", no: "26-595", date: "2026-11-30", net: 274.38, vat: 2.74, total: 277.12 },
  { f: "46.pdf", name: "2026-11-30_Auxiliar_Hotelera_Arly_30994.pdf", vendor: "AUXILIAR HOTELERA, SA (ELIS)", who: "ELIS", no: "30994", date: "2026-11-30", net: 45.32, vat: 2.04, total: 47.36 },
  { f: "47.pdf", name: "2026-11-30_Bitalic_Prevencio_4_N-0978-2026.pdf", vendor: "Prevenció 4 SLU (BITALIC PREVENCONTROL)", who: "BITALIC", no: "N-0978-2026", date: "2026-11-30", net: 100, vat: 4.5, total: 104.5 },
  { f: "48.pdf", name: "2026-11-30_Pescafred_F00-00124886.pdf", vendor: "PESCAFRED S.A.", who: "PESCAFRED", no: "F00/00124886", bcNo: "F00 / 00124886", date: "2026-11-30", net: 137.73, vat: 1.38, total: 139.11 },
];
let fails = 0;
for (const c of CASES) {
  const t = await pdfText(new Uint8Array(fs.readFileSync(`${process.argv[2]}/${c.f}`)));
  const h = guessHeader(t, "name" in c ? c.name : c.f);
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
  const COMPANIES: Record<string, string> = { "1.pdf": "MORFA, SL", "2.pdf": "ST GEORGES, SA", "3.pdf": "HEREUS VILA AMIGO", "4.pdf": "HEREUS VILA AMIGO", "5.pdf": "MARIA CARME REBES D'ARENY PLANDOLIT", "6.pdf": "STRATEGOS, SL", "7.pdf": "SANTUARI DE MERITXELL", "8.pdf": "EL LLORER, SL", "9.pdf": "EFECTE BOOMERANG, SL", "10.pdf": "TONIVILA", "11.pdf": "BOSCALT PARTNERS, SA", "12.pdf": "TONIVILA", "13.pdf": "TONIVILA", "14.pdf": "TONIVILA", "15.pdf": "SANFONS IMMOBLES, SL", "16.pdf": "TONIVILA", "17.pdf": "TOSKAN HOUSE, SL", "18.pdf": "TOSKAN HOUSE, SL", "19.pdf": "TOSKAN HOUSE, SL", "20.pdf": "ST GEORGES, SA", "21.pdf": "ST GEORGES, SA", "22.pdf": "ST GEORGES, SA", "29.pdf": "PETIT COMITE GROUP, SL", "31.pdf": "HEREUS VILA AMIGO", "32.pdf": "PETIT COMITE GROUP, SL", "33.pdf": "PETIT COMITE GROUP, SL", "34.pdf": "PETIT COMITE GROUP, SL", "35.pdf": "PETIT COMITE GROUP, SL", "36.pdf": "PETIT COMITE GROUP, SL", "37.pdf": "OPTICA I AUDIOFONIA 2013, SL", "38.pdf": "OPTICA I AUDIOFONIA 2013, SL", "39.pdf": "RESIDENCIAL MOUNTAIN RIVER, SL", "40.pdf": "AMALIA VINYES DABAD", "41.pdf": "ROYSANFELIU, SL", ...Object.fromEntries(["42", "43", "44", "45", "46", "47", "48"].map(n => [`${n}.pdf`, "CRITERIUM SL"])) };
  for (const c of CASES) {
    if (!COMPANIES[c.f]) continue;
    const ctx = await getBcContext(COMPANIES[c.f]);
    const r = (await processPdf(ctx, "name" in c ? c.name! : c.f, new Uint8Array(fs.readFileSync(`${process.argv[2]}/${c.f}`)))) as { vendor?: { number: string; name: string }; suggestion?: { invoiceNo?: string; invoiceDate?: string; net?: number; vat?: number; total?: number; lines?: { number?: string; unitCost?: number; taxCode?: string; vatAmount?: number }[] } };
    const s = r.suggestion ?? {};
    const no = "bcNo" in c ? c.bcNo! : c.no;
    const ok = r.vendor?.name === c.vendor && (s.invoiceNo === no || s.invoiceNo === no.replace(/\./g, "")) && s.invoiceDate === c.date && Math.abs((s.total ?? 0) - c.total) < 0.005;
    // El IGI de las líneas tiene que sumar el de la factura (Serralleria Puy: 2,12 y no 2,11)
    const lineVat = (s.lines ?? []).reduce((a, l) => a + (l.vatAmount ?? 0), 0);
    const vatOk = !(s.lines ?? []).length || s.vat == null || Math.abs(lineVat - s.vat) < 0.005;
    if (!ok || !vatOk) fails++;
    console.log(`${ok && vatOk ? "OK   " : "FALLA"} [BC] ${c.who.padEnd(16)} proveedor ${r.vendor ? r.vendor.name : "—"} · ${s.invoiceNo} · ${s.invoiceDate} · ${s.net} + ${s.vat} = ${s.total} · líneas ${(s.lines ?? []).map((l) => `${l.unitCost} ${l.taxCode} (${l.vatAmount})`).join(" | ")}${vatOk ? "" : "  ← IGI de las líneas"}`);
  }
  console.log(fails ? `\n${fails} caso(s) fallan.` : "\nTodos bien (con BC).");
}

process.exit(fails ? 1 : 0); // el lector de imágenes deja un proceso abierto
