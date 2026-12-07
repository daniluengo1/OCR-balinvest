/*
 * Exportación de la Memòria abreujada al XML de presentación electrónica (formulario 85B3).
 *
 * Se usa como plantilla la lista de etiquetas de un XML real (xml85b3-template.json, sin datos):
 * se mantienen nombres, orden y atributos, y solo se sustituyen los valores.
 * Las posiciones de cada tabla se han deducido y validado con el XML presentado de BASILE, S.A. (2025).
 *
 * Formato: importes con punto decimal y el signo menos detrás ("201.92-"); Sí/No como pareja SI…/NO… con 1/0.
 */
import { countryCode } from "../countries";
import template from "./xml85b3-template.json";
import { fieldText, makeResolver, rowsOf } from "./resolve";
import { expandBlocks } from "./sections";
import type { MemoriaDoc, SavedValues } from "./types";

type Tag = [full: string, n: number, off: number, kind: "flag" | "num" | "text"];
const TAGS = template.tags as Tag[];

type Ctx = { doc: MemoriaDoc; saved: SavedValues; R: ReturnType<typeof makeResolver> };
type Src = (c: Ctx) => string;

/* ------------------------------ formato ------------------------------ */

export const xmlNum = (v: number) => (Math.abs(v) < 0.005 ? "0.00" : `${Math.abs(v).toFixed(2)}${v < 0 ? "-" : ""}`);
// Los saltos de línea van como &#10;: e-tràmits elimina los saltos literales al importar y conserva estos
// (comprobado con la nota 4).
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ *\r?\n/g, "&#10;");

const cell = (tid: string, row: string, col: string): Src => ({ R }) => xmlNum(R.num(tid, row, col));
const cellInt = (tid: string, row: string, col: string): Src => ({ R }) => String(Math.round(R.num(tid, row, col)));
const field = (id: string): Src => ({ doc, saved }) => fieldText(doc, saved, id);
const yes = (id: string): Src => ({ saved }) => (saved[id] === true ? "1" : "0");
const no = (id: string): Src => ({ saved }) => (saved[id] === false ? "1" : "0");
/** Texto de un detalle «En cas afirmatiu…»: solo viaja si la pregunta está en Sí. */
const fieldIfYes = (yesId: string, id: string): Src => ({ doc, saved }) => (saved[yesId] === true ? fieldText(doc, saved, id) : "");
const savedNum = (id: string): Src => ({ saved }) => xmlNum(typeof saved[id] === "number" ? (saved[id] as number) : 0);

/* ------------------------- localización de etiquetas ------------------------- */

const nameOf = (t: Tag) => t[0].replace(/^A_\d+_/, "");
const famOf = (name: string) => (name.startsWith("805B3_") ? "805B3" : name.startsWith("805A5_") ? "805A5" : name.startsWith("805_") ? "805" : name);

/** Asignaciones: índice de la etiqueta en la plantilla → origen del valor. */
function buildAssignments(): Map<number, Src> {
  const out = new Map<number, Src>();
  const find = (n: number, fam: string, name?: string): number =>
    TAGS.findIndex((t, i) => t[1] === n && t[2] === 0 && !out.has(i) && (name ? nameOf(t) === name : famOf(nameOf(t)) === fam));
  const put = (n: number, fam: string, src: Src, name?: string) => {
    const i = find(n, fam, name);
    if (i >= 0) out.set(i, src);
  };
  const byName = (name: string, src: Src, n?: number) => {
    const i = TAGS.findIndex((t, j) => nameOf(t) === name && t[2] === 0 && (n === undefined || t[1] === n) && !out.has(j));
    if (i >= 0) out.set(i, src);
  };
  /** Casilla: su número, o "número:NOMBRE" cuando el formulario repite el número en varias etiquetas. */
  type Ref = number | string;
  const putRef = (ref: Ref, fam: string, src: Src) => {
    if (typeof ref === "number") return put(ref, fam, src);
    const [n, name] = ref.split(":");
    put(Number(n), fam, src, name);
  };
  /** Tabla por filas: fila r, columna c → start + r·cols + c, o inicio de fila explícito, o lista de casillas de la fila. */
  const rows = (fam: string, start: number | (number | Ref[])[], tid: string, rowKeys: string[], cols: string[]) =>
    rowKeys.forEach((rk, r) =>
      cols.forEach((ck, c) => {
        const base = Array.isArray(start) ? start[r] : start + r * cols.length;
        if (Array.isArray(base)) putRef(base[c], fam, cell(tid, rk, ck));
        else if (base >= 0) put(base + c, fam, cell(tid, rk, ck));
      }),
    );
  /** Tabla por columnas: columna c empieza en starts[c] (fila r → starts[c] + r), o lista de casillas de la columna. */
  const colsMajor = (fam: string, starts: (number | Ref[])[], tid: string, rowKeys: string[], cols: string[]) =>
    cols.forEach((ck, c) =>
      rowKeys.forEach((rk, r) => {
        const s = starts[c];
        putRef(Array.isArray(s) ? s[r] : s + r, fam, cell(tid, rk, ck));
      }),
    );
  /** Inicios de fila equiespaciados (paso 5) y una fila de total aparte. */
  const step5 = (from: number, n: number, total: number | Ref[]): (number | Ref[])[] => [...Array.from({ length: n }, (_, i) => from + 5 * i), total];

  const MOV = ["ini", "ent", "sor", "tra", "fin"];
  const R5 = ["est", "inv", "con", "pro", "fon", "dre", "prg", "alt", "total"];
  const R6 = ["ter", "con", "ins", "maq", "uti", "ain", "mob", "epi", "tra", "alt", "cur", "total"];
  const R7 = ["ter", "con", "alt", "total"];
  const YN = ["n", "n1"];

  // Cabecera
  byName("NAME_FIRST", field("n1.nom"));
  byName("IDNUMBER", ({ doc, saved }) => fieldText(doc, saved, "n1.nrt").replace(/\D/g, ""));
  byName("DINICI", ({ doc }) => `${doc.year}0101`);
  byName("DFI", ({ doc }) => `${doc.year}1231`);

  // Nota 1
  byName("805B3__OBJSOC", field("n1.objecte"));
  byName("805B3_ANDRELEC", field("n1.email"));
  byName("805B3_TELF", field("n1.tel"));
  byName("805B3_PERSCANTAC", field("n1.contacte"));
  byName("805B3_NUMREG", field("n1.registre"));
  byName("805B3_REGION", field("n1.parroquia"));
  byName("805B3_STREET", field("n1.carrer"));
  byName("805B3_STR_SUPPL1", field("n1.complement"));
  byName("805B3_CITY1", field("n1.poblacio"));
  byName("805B3_HOUSE_NUM1", field("n1.num"));
  byName("805B3_FLOOR", field("n1.pis"));
  byName("805B3_ROOMNUMBER", field("n1.porta"));

  // Nota 2
  byName("805B3_SICOMANAC", yes("n2.imatge"));
  byName("805B3_NOCOMANAC", no("n2.imatge"));
  byName("805B3_OBSERVACIONS", field("n2.imatge.obs"));
  byName("805B3_SIEMPFUN", yes("n2.funcionament"));
  byName("805B3_NOEMPFUN", no("n2.funcionament"));
  byName("805B3_ACCEPSI", yes("n2.principis"));
  byName("805B3_ACCEPNO", no("n2.principis"));
  byName("805B3_SICANCRCOM", yes("n2.canvis"));
  byName("805B3_NOCANCRCOM", no("n2.canvis"));
  byName("805B3_ERRORSI", yes("n2.errors"));
  byName("805B3_ERRORNO", no("n2.errors"));
  // Textos de detalle de la nota 2 (casillas comprobadas con un XML descargado de e-tràmits).
  byName("805B3_HIPOTESIS", field("n2.funcionament.obs"), 759);
  byName("805B3_RAONS", field("n2.principis.obs"), 1855);
  byName("805B3_INFOCOMP", field("n2.canvis.obs"), 760);
  byName("805B3_EXPLIC", field("n2.errors.obs"), 1856);

  // Nota 3
  rows("805B3", [828, 830, 832, 834], "n3.base", ["r129", "r120", "r114", "r119"], ["prop", "aprov"]);
  put(836, "805B3", cell("n3.base", "rde", "prop"));
  put(837, "805B3", cell("n3.base", "rde", "aprov"));
  put(838, "805B3", cell("n3.base", "total", "prop"));
  put(839, "805B3", cell("n3.base", "total", "aprov"));
  rows("805B3", 840, "n3.apl", ["a112", "a113", "a114", "a557", "a526", "a120", "a121"], ["prop", "aprov"]);
  put(854, "805B3", cell("n3.apl", "titular", "prop"));
  put(855, "805B3", cell("n3.apl", "titular", "aprov"));
  rows("805B3", 856, "n3.apl", ["total"], ["prop", "aprov"]);
  byName("805B3_DIVIDSI", yes("n3.dividends"));
  byName("805B3_DIVIDNO", no("n3.dividends"));
  byName("805B3_IMPORT", savedNum("n3.dividends.import"), 810);
  byName("805B3_SILIMDISDI", yes("n3.limitacions"));
  byName("805B3_NOLIMDISDI", no("n3.limitacions"));
  byName("805B3_OBSERDIVIDENDS", field("n3.limitacions.obs"), 761);

  // Nota 4 (texto completo)
  byName("805B3_NOTA", ({ doc, saved }) => nota4Text(doc, saved));

  // Nota 5 — immobilitzat intangible
  // Posiciones comprobadas con los totales que recalcula e-tràmits al importar un XML de prueba.
  rows("805B3", 22, "n5.brut.n", R5, MOV);
  rows("805B3", 67, "n5.amort.n", R5, MOV);
  rows("805B3", step5(858, 8, 1870), "n5.deter.n", R5, MOV);
  rows("805", 211, "n5.net.n", R5, MOV);
  rows("805B3", [898, ["1864:805B3_VALBRUINI", 903, 904, 905, 906], ...step5(907, 6, 1875)], "n5.brut.n1", R5, MOV);
  rows("805B3", [937, [942, 943, 944, 945, "946:805B3_INVESTDESENV"], ["946:805B3_CONCESS", 947, 948, 949, 950], ...step5(951, 5, 976)], "n5.amort.n1", R5, MOV);
  rows("805B3", [981, 986, [991, 992, 993, 994, "995:805B3_CONCESS"], ["995:805B3_PROPIND", 996, 997, 998, 999], ...step5(1000, 4, 1020)], "n5.deter.n1", R5, MOV);
  colsMajor("805A5", [2385, 2394, 2403, 2412, ["4624:805A5_VALNETFINN1", 2421, 2422, 2423, 2424, 2425, 2426, 2427, 2428]], "n5.net.n1", R5, MOV);

  // Nota 6 — immobilitzat tangible
  rows("805B3", 166, "n6.brut.n", R6, MOV);
  rows("805B3", 226, "n6.amort.n", R6, MOV);
  rows("805", 606, "n6.net.n", R6, MOV);
  // El total de la última columna de algunas tablas está al final del formulario (1880-1882).
  rows("805B3", step5(1025, 11, [1080, 1081, 1082, 1083, 1880]), "n6.deter.n", R6, MOV);
  rows("805B3", step5(1085, 11, [1140, 1141, 1142, 1143, 1881]), "n6.brut.n1", R6, MOV);
  // Las 4 primeras filas de la amortización del ejercicio anterior tienen nombre propio (811-827).
  const AM6 = [
    ["811:805B3_TERRINIC", "811:805B3_TERRDOTEXE", 812, 813, 814],
    [815, 816, "817:805B3_CONSTSORTIDES", "817:805B3_CONSTTRASP", 818],
    ["819:805B3_INSTAINIC", "819:805B3_INSTALDOTEXE", 820, 821, 822],
    [823, 824, 825, 826, 827],
  ];
  rows("805B3", [...AM6, ...step5(1145, 7, 1180)], "n6.amort.n1", R6, MOV);
  rows("805B3", [[1185, 1186, 1187, 1188, 1865], ...step5(1190, 10, [1240, 1241, 1242, 1243, 1882])], "n6.deter.n1", R6, MOV);
  colsMajor(
    "805A5",
    [["4601:805A5_VALINI", 2602, 2603, 2604, 2605, 2606, 2607, 2608, 2609, 2610, "2611:805A5_VALORNETINICN1", "2611:805A5_VALORNETINICTOTAL"], 2612, 2624, [2636, 2637, 2638, 2639, 2640, 2642, 2643, 2644, 2645, 2646, 2647, 2648], 2649],
    "n6.net.n1",
    R6,
    MOV,
  );

  // Nota 7 — inversions immobiliàries
  rows("805B3", 358, "n7.brut.n", R7, MOV);
  rows("805B3", 378, "n7.amort.n", R7, MOV);
  rows("805B3", 1245, "n7.deter.n", R7, MOV);
  rows("805", 972, "n7.net.n", R7, MOV);
  rows("805B3", 1265, "n7.brut.n1", R7, MOV);
  rows("805B3", 1285, "n7.amort.n1", R7, MOV);
  rows("805B3", 1305, "n7.deter.n1", R7, MOV);
  colsMajor("805A5", [2742, 2746, 2750, 2754, 2758], "n7.net.n1", R7, MOV);
  put(422, "805B3", cell("n7.valoracio", "total", "ing"));
  put(423, "805B3", cell("n7.valoracio", "total", "desp"));

  // Nota 8 — actius financers
  const CAT = ["cost", "costam", "neg"];
  // 8.1.1 (N): las filas corrientes de crèdits y altres actius están en 1328-1333 (validado con BASILE).
  rows("805B3", [424, 427, 1325, 442, 445, 448, 1328, 1331, 466], "n8.cat.n", ["nc", "nc_pat", "nc_cre", "nc_alt", "c", "c_pat", "c_cre", "c_alt", "total"], CAT);
  // El número 1351 está repetido: INSTPAT (patrimoni, negociació) y CREDCOMPACOB (crèdits, cost).
  rows("805B3", [1334, 1337, 1340, 1343, 1346, [1349, 1350, "1351:805B3_INSTPAT"], ["1351:805B3_CREDCOMPACOB", 1352, 1353], 1354, 1357], "n8.cat.n1", ["nc", "nc_pat", "nc_cre", "nc_alt", "c", "c_pat", "c_cre", "c_alt", "total"], CAT);
  const DET = ["nc", "nc_pat", "nc_cre", "nc_alt", "c", "c_pat", "c_cre", "c_alt", "total"];
  rows("805B3", 1360, "n8.det.n", DET, ["cost", "costam"]);
  rows("805B3", 1378, "n8.det.n1", DET, ["cost", "costam"]);
  byName("805B3_PERCGLOBSI", yes("n8.percglobal"), 1396);
  byName("805B3_PERCGLOBNO", no("n8.percglobal"), 1397);
  byName("805B3_DESCR", fieldIfYes("n8.percglobal", "n8.percglobal.obs"), 1857);
  rows("805B3", 1431, "n8.vr.n", ["nc", "nc_pat", "nc_fons", "nc_deute", "nc_com", "nc_der", "nc_alt", "c", "c_pat", "c_fons", "c_deute", "c_com", "c_der", "c_efec", "total"], ["cot", "est"]);
  byName("805B3_REONABLESI", yes("n8.estimacions"));
  byName("805B3_REONABLENO", no("n8.estimacions"));
  byName("805B3_DETAL", fieldIfYes("n8.estimacions", "n8.estimacions.obs"), 1858);

  // Nota 9 — existències
  rows("805B3", 1463, "n9.valor", ["mer", "mat", "cur", "aca", "alt", "bes", "total"], YN);
  rows("805B3", 1477, "n9.correccions", ["mer", "mat", "cur", "aca", "alt", "total"], YN);
  byName("805B3_PERCGLOBSI", yes("n9.percglobal"), 1489);
  byName("805B3_PERCGLOBNO", no("n9.percglobal"), 1491);
  byName("805B3_SUCCES", field("n9.successos"), 1858);
  byName("805B3_CRETIR", fieldIfYes("n9.percglobal", "n9.percglobal.obs"), 1859);

  // Nota 10 — patrimoni net
  byName("805B3_NOMPART", cellInt("n10.participacions", "r1", "nombre"), 1491);
  byName("805B3_VALNOM", cell("n10.participacions", "r1", "nominal"), 1492);
  byName("805B3_CAPSOC", cell("n10.participacions", "r1", "capital"), 1493);
  byName("805B3_PARTACCSI", yes("n10.restriccions"));
  byName("805B3_PARTACCNO", no("n10.restriccions"));
  byName("805B3_RESERSI", yes("n10.reserves"));
  byName("805B3_RESERVNO", no("n10.reserves"));
  byName("805B3_CAPITALPROPSI", yes("n10.propies"));
  byName("805B3_CAPITALPROPNO", no("n10.propies"));
  rows("805B3", 1504, "n10.propies.t", ["r1"], ["nom", "preu", "reserva"]);
  byName("805B3_CAPPROPGARSI", yes("n10.garantia"));
  byName("805B3_CAPPROPGARNO", no("n10.garantia"));
  rows("805B3", 1509, "n10.garantia.t", ["r1"], ["nom", "preu", "reserva"]);
  // Observaciones de la nota 10: cuatro casillas con el mismo nombre (10.5, 10.6, 10.7 y 10.3).
  byName("805B3_OBSERV", field("n10.reserves.obs"), 1860);
  byName("805B3_OBSERV", field("n10.propies.desti"), 1861);
  byName("805B3_OBSERV", field("n10.garantia.obs"), 1862);
  byName("805B3_OBSERV", field("n10.restriccions.obs"), 1863);

  // Nota 11 — passius financers
  rows("805B3", [1512, 1515, 1518], "n11.cat", ["costam", "neg", "total"], YN);
  byName("805B3_CRITERIS", field("n11.criteris"));
  const VEN = ["a1", "a2", "a3", "a4", "a5", "a6"];
  rows("805B3", 549, "n11.ven.n", ["val", "ent", "com", "alt", "vin", "total"], VEN);
  rows("805B3", 1521, "n11.ven.n1", ["val", "ent", "com", "alt", "vin", "total"], VEN);

  // Nota 12 — ingressos i despeses
  // Totales de las listas 12.1.1, 12.1.2, 12.3.1 y 12.3.2 (comprobados con e-tràmits).
  put(1560, "805B3", cell("n12.categoria", "total", "n"));
  put(1564, "805B3", cell("n12.categoria", "total", "n1"));
  put(1568, "805B3", cell("n12.geo", "total", "n"));
  put(1572, "805B3", cell("n12.geo", "total", "n1"));
  put(1649, "805B3", cell("n12.ingnr", "total", "n"));
  put(1652, "805B3", cell("n12.ingnr", "total", "n1"));
  put(1655, "805B3", cell("n12.despnr", "total", "n"));
  put(1656, "805B3", cell("n12.despnr", "total", "n1"));
  rows("805B3", [1573, -1], "n12.compres", ["mer"], ["n"]);
  put(1574, "805B3", cell("n12.compres", "mat", "n"));
  put(1575, "805B3", cell("n12.compres", "total", "n"));
  put(1576, "805B3", cell("n12.compres", "mer", "n1"));
  put(1577, "805B3", cell("n12.compres", "mat", "n1"));
  put(1578, "805B3", cell("n12.compres", "total", "n1"));
  const ALT = ["a620", "a621", "a622", "a623", "a624", "a625", "a626", "a627", "a628", "a629", "a631", "total"];
  ALT.forEach((rk, i) => {
    put(1579 + i, "805B3", cell("n12.altres", rk, "n"));
    put(1591 + i, "805B3", cell("n12.altres", rk, "n1"));
  });
  const PERS = ["s640", "s641", "s642", "s643", "s649", "tas"];
  PERS.forEach((rk, i) => {
    put(1603 + i, "805B3", cell("n12.personal", rk, "n"));
    put(1609 + i, "805B3", cell("n12.personal", rk, "n1"));
  });
  rows("805B3", 1625, "n12.ocupacio", ["r1", "r2", "r3", "r4", "total"], YN);
  rows("805B3", 1635, "n12.categories", ["r1", "r2", "r3", "r4", "r5", "total"], YN);

  // Nota 13 — provisions (totales; las filas van como lista)
  [["ini", 1659, 1675], ["ent", 1663, 1678], ["sor", 1666, 1681], ["tra", 1669, 1684], ["fin", 1672, 1687]].forEach(([ck, a, b]) => {
    put(a as number, "805B3", cell("n13.mov.n", "total", ck as string));
    // 1687 se repite: TOTAL (saldo final), PASIUS (13.2) y ALTRES (13.3).
    put(b as number, "805B3", cell("n13.mov.n1", "total", ck as string), b === 1687 ? "805B3_TOTAL" : undefined);
  });
  byName("805B3_PASIUS", field("n13.contingents"), 1687);
  byName("805B3_ALTRES", field("n13.altres"), 1687);

  // Nota 14 — situació fiscal
  const IS = ["rca", "dts", "dtm", "dps", "dpm", "bin", "aju", "tip", "bru", "ded", "mer"];
  IS.forEach((rk, i) => {
    const src = rk === "tip" ? cellInt : cell;
    put(1688 + i, "805B3", src("n14.is", rk, "n"));
    put(1699 + i, "805B3", src("n14.is", rk, "n1"));
  });
  // 14.2.1 / 14.2.2 / 14.3.1: las columnas del ejercicio anterior se añadieron después en el formulario (17xx).
  put(764, "805B3", cell("n14.temp1", "total", "na"));
  put(745, "805B3", cell("n14.temp1", "total", "nb"));
  byName("805B3_IMPRECUPTOTAL", cell("n14.temp1", "total", "n1a"));
  byName("805B3_IMPDIFERTOTAL", cell("n14.temp1", "total", "n1b"));
  put(765, "805B3", cell("n14.temp2", "total", "na"));
  byName("805B3_IMPORTN1TOTAL", cell("n14.temp2", "total", "n1a"));
  put(766, "805B3", cell("n14.perm", "total", "na"));
  put(747, "805B3", cell("n14.perm", "total", "nb"));
  byName("805B3_IMPORTSUMTOTAL", cell("n14.perm", "total", "n1a"));
  byName("805B3_IMPORTMINTOTAL", cell("n14.perm", "total", "n1b"));
  byName("805B3_GENERADESTOTAL", cell("n14.bin", "total", "gen"), 1749);
  byName("805B3_COMPENSADESTOTAL", cell("n14.bin", "total", "com"), 1768);
  byName("805B3_PENDCOMPTOTAL", cell("n14.bin", "total", "pen"), 1780);
  byName("805B3_ACTIUDIFCOMPTOTAL", cell("n14.bin", "total", "act"), 1799);
  byName("805B3_IMPORTSUMNTOTAL", cell("n14.ded", "total", "na"));
  byName("805B3_IMPORTMINTOTALN", cell("n14.ded", "total", "nb"));
  byName("805B3_IMPORTSUMTOTALN1", cell("n14.ded", "total", "n1a"));
  byName("805B3_IMPAMINTOTN1", cell("n14.ded", "total", "n1b"));
  byName("805B3_GENERADESTOTAL", cell("n14.credits", "total", "gen"), 1827);
  byName("805B3_APLICADESTOTAL", cell("n14.credits", "total", "apl"));
  byName("805B3_PENDAPLITOTAL", cell("n14.credits", "total", "pen"));
  byName("805B3_ACTIUDIFCOMPTOTAL", cell("n14.credits", "total", "act"), 1850);
  byName("805B3_ALTRES", field("n14.altres"), 1851); // 14.7.1. Altres consideracions


  // Nota 15
  byName("805B3_ALTRES", field("n15.altres"), 1852);
  byName("805B3_ALTRES", vinculadesText, 1853);
  byName("805B3_FETS", field("n15.posteriors"), 1854);

  return out;
}

/* ---------------------- listas (filas repetidas: offset 1, 2, …) ---------------------- */

type ListDef = { tid: string; tags: { n: number; name: string; v: (c: Ctx, row: string) => string }[]; only?: (c: Ctx, row: string) => boolean };

const rowLabel = (c: Ctx, tid: string, rk: string) => {
  const s = c.saved[`${tid}.${rk}.__label`];
  if (typeof s === "string") return s;
  return c.R.tables.get(tid)?.rows.find((r) => r.key === rk)?.label ?? "";
};
const hasData = (tid: string, cols: string[]) => (c: Ctx, rk: string) => cols.some((ck) => Math.abs(c.R.num(tid, rk, ck)) > 0.005);
const lc = (tid: string, ck: string) => (c: Ctx, rk: string) => xmlNum(c.R.num(tid, rk, ck));
/** Porcentaje: número sin ceros sobrantes ("47.1"), como lo exporta e-tràmits. */
const lpct = (tid: string, ck: string) => (c: Ctx, rk: string) => String(Math.round(c.R.num(tid, rk, ck) * 100) / 100);
/** 8.3: posiciones comprobadas en e-tràmits. El nombre es la etiqueta de la fila y el país va como código ISO. */
const grupTags = (tid: string, nom: [number, string], pais: [number, string], t: [string, number, string][]) => [
  { n: nom[0], name: `805B3_${nom[1]}`, v: (c: Ctx, r: string) => rowLabel(c, tid, r) },
  { n: pais[0], name: `805B3_${pais[1]}`, v: (c: Ctx, r: string) => countryCode(c.R.text(tid, r, "pais")) },
  ...t.map(([ck, n, name]) => ({ n, name: `805B3_${name}`, v: ck.startsWith("p") ? lpct(tid, ck) : lc(tid, ck) })),
];

const LISTS: ListDef[] = [
  { tid: "n12.categoria", only: hasData("n12.categoria", ["n", "n1"]), tags: [{ n: 1557, name: "805B3_EXERCICIN", v: lc("n12.categoria", "n") }, { n: 1558, name: "805B3_EXERCICIN", v: (c, r) => rowLabel(c, "n12.categoria", r) }, { n: 1561, name: "805B3_EXERCICIN1", v: lc("n12.categoria", "n1") }] },
  { tid: "n12.geo", only: hasData("n12.geo", ["n", "n1"]), tags: [{ n: 1565, name: "805B3_EXERCICIN", v: lc("n12.geo", "n") }, { n: 1566, name: "805B3_EXERCICIN", v: (c, r) => rowLabel(c, "n12.geo", r) }, { n: 1569, name: "805B3_EXERCICIN1", v: lc("n12.geo", "n1") }] },
  { tid: "n12.ingnr", only: hasData("n12.ingnr", ["n", "n1"]), tags: [{ n: 1647, name: "805B3_INGNORECURRN", v: lc("n12.ingnr", "n") }, { n: 1650, name: "805B3_INGNORECURRN1", v: lc("n12.ingnr", "n1") }] },
  { tid: "n12.despnr", only: hasData("n12.despnr", ["n", "n1"]), tags: [{ n: 1653, name: "805B3_DESPNORECURRN", v: lc("n12.despnr", "n") }, { n: 1654, name: "805B3_DESPNORECURRN1", v: lc("n12.despnr", "n1") }] },
  { tid: "n13.mov.n", only: hasData("n13.mov.n", ["ini", "ent", "sor", "tra"]), tags: [["ini", 1657, "SALDOINIC"], ["ent", 1660, "DOTACIONS"], ["sor", 1664, "APLICACIONS"], ["tra", 1667, "AJUSTES"], ["fin", 1670, "SALDO"]].map(([ck, n, nm]) => ({ n: n as number, name: `805B3_${nm}`, v: lc("n13.mov.n", ck as string) })) },
  { tid: "n13.mov.n1", only: hasData("n13.mov.n1", ["ini", "ent", "sor", "tra"]), tags: [["ini", 1673, "SALDOINIC"], ["ent", 1676, "DOTACIONS"], ["sor", 1679, "APLICACIONS"], ["tra", 1682, "AJUSTOS"], ["fin", 1685, "SALDO"]].map(([ck, n, nm]) => ({ n: n as number, name: `805B3_${nm}`, v: lc("n13.mov.n1", ck as string) })) },
  { tid: "n8.grup.n", tags: grupTags("n8.grup.n", [469, "ALTRES1"], [470, "ALTRES1"], [["pdir", 471, "ALTRES1"], ["pind", 1399, "PARTIND"], ["cap", 472, "ALTRES1"], ["res", 1403, "RESERVES"], ["rex", 473, "ALTRES1"], ["div", 474, "ALTRES1"]]) },
  { tid: "n8.grup.n1", tags: grupTags("n8.grup.n1", [1429, "NOM"], [1430, "PAIS"], [["pdir", 1408, "PARTDIREC"], ["pind", 1412, "PARTINDIREC"], ["cap", 1416, "CAPITAL"], ["res", 1420, "RESERVES"], ["rex", 1424, "RESULTEXEPART"], ["div", 1427, "DIVIDENDS"]]) },
  // 1.1.9 Comerços: número (etiqueta de la fila), denominació, activitat. No están en la plantilla: se añaden al final.
  {
    tid: "n1.comercos",
    only: (c, r) => Boolean(rowLabel(c, "n1.comercos", r).trim() || c.R.text("n1.comercos", r, "den").trim() || c.R.text("n1.comercos", r, "act").trim()),
    tags: [
      { n: 789, name: "805B3_NUM1", v: (c, r) => rowLabel(c, "n1.comercos", r) },
      { n: 794, name: "805B3_DEN1", v: (c, r) => c.R.text("n1.comercos", r, "den") },
      { n: 799, name: "805B3_ACT1", v: (c, r) => c.R.text("n1.comercos", r, "act") },
    ],
  },
  { tid: "n10.socis", tags: [{ n: 1494, name: "805B3_NOMPART", v: lc("n10.socis", "nombre") }, { n: 1495, name: "805B3_SOCIS", v: (c, r) => rowLabel(c, "n10.socis", r) }] },
  { tid: "n10.classes", tags: [{ n: 1498, name: "805B3_CAPITAL", v: lpct("n10.classes", "pct") }] },
  { tid: "n14.temp1", only: hasData("n14.temp1", ["na", "nb", "n1a", "n1b"]), tags: [{ n: 732, name: "805B3_DIFTEMP1", v: lc("n14.temp1", "na") }, { n: 733, name: "805B3_DIFTEMP1", v: lc("n14.temp1", "nb") }, { n: 1710, name: "805B3_IMPRECUP", v: lc("n14.temp1", "n1a") }, { n: 1714, name: "805B3_IMPDIFER", v: lc("n14.temp1", "n1b") }] },
  { tid: "n14.temp2", only: hasData("n14.temp2", ["na", "n1a"]), tags: [{ n: 735, name: "805B3_DIFTEMP1", v: lc("n14.temp2", "na") }, { n: 1718, name: "805B3_IMPORTN1", v: lc("n14.temp2", "n1a") }] },
  { tid: "n14.perm", only: hasData("n14.perm", ["na", "nb", "n1a", "n1b"]), tags: [{ n: 737, name: "805B3_DIFPERM1", v: (c, r) => rowLabel(c, "n14.perm", r) }, { n: 738, name: "805B3_DIFPERM1", v: lc("n14.perm", "na") }, { n: 739, name: "805B3_DIFPERM1", v: lc("n14.perm", "nb") }, { n: 1719, name: "805B3_IMPORTSUM", v: lc("n14.perm", "n1a") }, { n: 1725, name: "805B3_IMPORTMIN", v: lc("n14.perm", "n1b") }] },
  { tid: "n14.bin", tags: [{ n: 1731, name: "805B3_GENERADES", v: lc("n14.bin", "gen") }, { n: 1732, name: "805B3_BASESNEG", v: (c, r) => rowLabel(c, "n14.bin", r) }, { n: 1750, name: "805B3_COMPENSADES", v: lc("n14.bin", "com") }, { n: 1769, name: "805B3_PENDCOMP", v: lc("n14.bin", "pen") }, { n: 1781, name: "805B3_ACTIUDIFCOMP", v: lc("n14.bin", "act") }] },
  { tid: "n14.ded", only: hasData("n14.ded", ["na", "nb", "n1a", "n1b"]), tags: [{ n: 1800, name: "805B3_IMPORTSUMN", v: lc("n14.ded", "na") }, { n: 1801, name: "805B3_DEDUC", v: (c, r) => rowLabel(c, "n14.ded", r) }, { n: 1805, name: "805B3_IMPORTMINN", v: lc("n14.ded", "nb") }, { n: 1810, name: "805B3_IMPORTSUMN1", v: lc("n14.ded", "n1a") }, { n: 1815, name: "805B3_IMPORTMINN1", v: lc("n14.ded", "n1b") }] },
  { tid: "n14.credits", tags: [{ n: 1820, name: "805B3_GENERADES", v: lc("n14.credits", "gen") }, { n: 1828, name: "805B3_APLICADES", v: lc("n14.credits", "apl") }, { n: 1835, name: "805B3_PENDAPLI", v: lc("n14.credits", "pen") }, { n: 1843, name: "805B3_ACTIUDIFCOMP", v: lc("n14.credits", "act") }] },
];

/* --------------------------------- Nota 4 --------------------------------- */

function nota4Text(doc: MemoriaDoc, saved: SavedValues): string {
  const n4 = doc.notes.find((n) => n.num === 4);
  if (!n4) return "";
  // e-tràmits muestra el texto en un solo bloque: cada frase, título o línea de tabla acaba en punto
  // y va seguida de un espacio, para que se lea separado aunque se pierdan los saltos de línea.
  const end = (s: string) => {
    const x = s.trim();
    return !x ? "" : /[.:;!?]$/.test(x) ? x : `${x}.`;
  };
  const parts: string[] = [];
  for (const b of expandBlocks(n4.blocks, saved)) {
    if (b.t === "h" || b.t === "p") parts.push(end(b.text));
    else if (b.t === "bullets") parts.push(b.items.map((x) => `- ${end(x)}`).join(" \n"));
    else if (b.t === "numbered") parts.push(b.items.map((x, i) => `${i + 1}) ${end(x)}`).join(" \n"));
    else if (b.t === "static") parts.push([end(b.head[1]), ...b.rows.map((r) => end(`${r[0]}: ${r[1]}`))].join(" \n"));
  }
  return parts.filter(Boolean).join(" \n\n");
}

/* --------------------------------- Nota 15.2 --------------------------------- */

const VINC_TABLES = ["n15.vinc.actiu", "n15.vinc.passiu", "n15.vinc.trans"];

/**
 * 15.2: e-tràmits solo tiene una casilla de texto, así que los cuadros de vinculadas viajan como
 * líneas de texto entre la introducción y el párrafo final.
 */
function vinculadesText(c: Ctx): string {
  const { doc, saved, R } = c;
  const eur = (v: number) => `${v.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" })} €`;
  const parts = [fieldText(doc, saved, "n15.vinculades").trim()];
  for (const tid of VINC_TABLES) {
    const t = R.tables.get(tid);
    if (!t) continue;
    const cols = t.cols.filter((k) => k.kind !== "text" && k.kind !== "country");
    const lines = rowsOf(t, saved)
      .map((r) => ({ label: rowLabel(c, tid, r.key).trim(), vals: cols.map((k) => R.num(tid, r.key, k.key)) }))
      // Las filas añadidas que se han quedado sin nombre y a cero no se envían.
      .filter((x) => x.label || x.vals.some((v) => Math.abs(v) >= 0.005))
      .map((x) => `- ${x.label || "—"}: ${x.vals.map(eur).join(" / ")}`);
    parts.push([`${t.title ?? ""} (${cols.map((k) => k.label).join(" / ")}):`, ...lines].join("\n"));
  }
  parts.push(fieldText(doc, saved, "n15.vinculades.fi").trim());
  return parts.filter(Boolean).join("\n\n");
}

/* -------------------------------- generador -------------------------------- */

const ASSIGN = buildAssignments();
const tagName = (n: number, name: string) => `A_${n < 10 ? `0${n}` : n}_${name}`;

export type XmlResult = { xml: string; mapped: number; total: number };

export function buildXml85b3(doc: MemoriaDoc, saved: SavedValues): XmlResult {
  const c: Ctx = { doc, saved, R: makeResolver(doc, saved) };
  const listKey = new Set(LISTS.flatMap((l) => l.tags.map((t) => `${t.n}|${t.name}`)));
  const emitted = new Set<string>();
  const lines: string[] = [];
  let mapped = 0;

  const line = (full: string, off: number, value: string) => lines.push(`<${full} form="85B3" offset="${off}">${esc(value)}</${full}>`);
  const emitList = (list: ListDef) => {
    if (emitted.has(list.tid)) return;
    emitted.add(list.tid);
    const tb = c.R.tables.get(list.tid);
    const rk = tb ? rowsOf(tb, saved).filter((r) => r.key !== "total" && !r.style).map((r) => r.key) : [];
    const use = rk.filter((r) => (list.only ? list.only(c, r) : true));
    use.forEach((r, k) => list.tags.forEach((x) => line(tagName(x.n, x.name), k + 1, x.v(c, r))));
    mapped += use.length * list.tags.length;
  };

  TAGS.forEach((t, i) => {
    const [full, n, off, kind] = t;
    const name = nameOf(t);
    const key = `${n}|${name}`;
    if (listKey.has(key) && off >= 1) {
      // Lista: se emite entera (todas sus filas) la primera vez que aparece cualquiera de sus etiquetas.
      const list = LISTS.find((l) => l.tags.some((x) => `${x.n}|${x.name}` === key))!;
      emitList(list);
      return;
    }
    const src = ASSIGN.get(i);
    if (src) {
      mapped++;
      line(full, off, src(c));
    } else line(full, off, kind === "flag" ? "0" : kind === "num" ? "0.00" : "");
  });

  // Listas cuyas casillas no figuran en la plantilla (p. ej. 1.1.9): al final.
  LISTS.forEach(emitList);

  const head = template.root.replace("{YEAR}", String(doc.year));
  return { xml: `<?xml version="1.0" encoding="UTF-8"?>${head}${lines.join("\n")}\n</ROOT>`, mapped, total: lines.length };
}

/**
 * Para depuración y validación: etiqueta del XML → celda de la app ("tabla.fila.columna") a la que está asignada.
 * Se obtiene llamando a cada origen con un resolvedor ficticio que anota la celda consultada.
 */
export function debugCellMap(): { tag: string; n: number; cell: string }[] {
  const out: { tag: string; n: number; cell: string }[] = [];
  for (const [i, src] of ASSIGN) {
    let cell = "";
    const R = { num: (t: string, r: string, c: string) => ((cell = `${t}.${r}.${c}`), 0), text: () => "", original: () => undefined, tables: new Map() };
    try {
      src({ doc: { year: 2025, company: "", lang: "ca", forms: [], notes: [] }, saved: {}, R: R as unknown as Ctx["R"] });
    } catch {
      /* orígenes que no son celdas */
    }
    if (cell) out.push({ tag: TAGS[i][0], n: TAGS[i][1], cell });
  }
  return out;
}

/** Para validación: columnas de las listas (filas repetidas) → etiqueta del XML. */
export function debugListMap(): { tag: string; cell: string }[] {
  return LISTS.flatMap((l) =>
    l.tags.map((x) => {
      let cell = "";
      const R = { num: (t: string, _r: string, c: string) => ((cell = `${t}.${c}`), 0), text: () => "", original: () => undefined, tables: new Map() };
      try {
        x.v({ doc: { year: 2025, company: "", lang: "ca", forms: [], notes: [] }, saved: {}, R: R as unknown as Ctx["R"] }, "r");
      } catch {
        /* columnas de texto */
      }
      return { tag: tagName(x.n, x.name), cell };
    }),
  ).filter((m) => m.cell);
}
