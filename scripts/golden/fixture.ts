/*
 * Empresa ficticia para las pruebas de referencia («golden»): contabilidad y valores manuales
 * generados por código, siempre iguales (generador pseudoaleatorio con semilla fija).
 * No contiene datos de ningún cliente.
 */
import type { CompanyInfoLite } from "../../src/lib/memoria/definition";
import type { AccountInfo, GlEntry } from "../../src/lib/memoria/ledger";
import { rowsOf } from "../../src/lib/memoria/resolve";
import { expandSections } from "../../src/lib/memoria/sections";
import type { MemoriaDoc, SavedValues } from "../../src/lib/memoria/types";
import type { XRow, XSheets } from "../../src/lib/memoria/xlsx-read";

export const YEAR = 2025;
/** Fecha fija para los textos con «fecha de hoy» (firma de la memoria). */
export const TODAY = "2026-03-31T10:00:00Z";

export const INFO: CompanyInfoLite = {
  name: "EMPRESA DE PROVA, SA",
  nrt: "A-700000-X",
  email: "prova@example.com",
  phone: "+376 000 000",
  address: "Carrer de Prova, 1, 2n 3a",
  address2: "Edifici Prova",
  city: "Andorra la Vella",
  state: "Andorra la Vella",
  registrationNo: "",
  activity: "",
};

/** Generador pseudoaleatorio determinista (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Grupos de 3 dígitos del plan contable que usa el mapeo (definition.ts y estats.ts). */
const GROUPS = (
  "100 101 102 103 104 108 109 110 111 112 113 114 115 116 118 119 120 121 141 143 145 146 160 161 162 163 170 171 173 174 175 177 179 " +
  "180 181 185 189 200 201 202 203 204 205 206 207 208 209 210 211 212 213 214 215 216 217 218 219 220 221 230 231 232 233 237 238 239 " +
  "240 241 242 249 250 251 252 253 254 258 259 260 265 280 281 282 290 291 292 293 294 295 296 297 298 300 301 310 311 320 321 322 325 " +
  "326 327 328 330 331 340 341 350 351 360 361 365 366 368 369 390 391 392 393 394 395 396 400 401 403 404 405 406 407 410 411 430 431 " +
  "432 433 434 435 436 437 438 440 441 446 460 465 466 470 471 472 473 474 475 476 477 479 480 485 490 493 499 500 505 506 510 511 512 " +
  "513 514 520 523 524 526 527 528 529 530 531 533 535 540 541 542 543 544 545 546 547 548 550 551 552 554 555 556 557 560 561 565 566 " +
  "567 568 569 570 571 573 574 575 576 585 586 587 588 589 593 594 595 597 598 600 601 602 606 607 608 609 610 611 612 620 621 622 623 " +
  "624 625 626 627 628 629 630 631 633 634 636 638 639 640 641 642 643 644 646 649 650 660 661 662 663 664 665 666 667 668 669 670 671 " +
  "672 673 675 678 680 681 682 690 691 692 693 694 695 696 697 698 699 700 701 702 703 704 705 706 708 709 710 730 740 752 753 754 755 " +
  "759 760 761 762 763 764 765 766 768 769 770 771 772 773 775 778 790 791 792 793 794 795 796 797 798 799"
).split(" ");

const BANK = "5720001";
const RESULT = "1290001";

/** Contabilidad ficticia de 2023 a 2025: apertura, movimientos, traspasos, amortizaciones, aplicación del resultado y regularización. */
export function fixtureLedger(): { entries: GlEntry[]; accounts: AccountInfo[] } {
  const rnd = rng(20250101);
  const amt = (max: number) => Math.round((rnd() * max + 1) * 100) / 100;
  const entries: GlEntry[] = [];
  let docNo = 0;
  const post = (date: string, src: string, lines: [string, number][], doc = `DOC${String(++docNo).padStart(6, "0")}`) => {
    for (const [acc, a] of lines) entries.push({ acc, date, doc, src, amt: Math.round(a * 100) / 100 });
  };
  const accounts: AccountInfo[] = [];
  for (const g of GROUPS) {
    accounts.push({ no: g, name: `Grup ${g}` });
    accounts.push({ no: `${g}0001`, name: `Compte ${g}0001` }, { no: `${g}0002`, name: `Compte ${g}0002` });
  }
  accounts.push({ no: "572", name: "Bancs" }, { no: BANK, name: "Banc de prova" });

  // Apertura del primer ejercicio.
  const opening: [string, number][] = [];
  for (const g of GROUPS) if (!"67".includes(g[0]) && g !== "129") {
    const a = amt(50000) * (rnd() < 0.5 ? 1 : -1);
    opening.push([`${g}0001`, a], [BANK, -a]);
  }
  post("2023-01-01", "OBERTURA", opening, "OBERTURA2023");

  for (const y of [2023, 2024, 2025]) {
    const d = (m: number) => `${y}-${String(m).padStart(2, "0")}-15`;
    for (const g of GROUPS) {
      const a1 = `${g}0001`;
      const a2 = `${g}0002`;
      // Movimientos normales en los dos sentidos.
      const x = amt(20000);
      post(d(2), "GENJNL", [[a1, x], [BANK, -x]]);
      const z = amt(8000);
      post(d(5), "GENJNL", [[a2, -z], [BANK, z]]);
      // Traspaso entre dos cuentas del mismo grupo (inmovilizado).
      if (g[0] === "2") {
        const t = amt(3000);
        post(d(7), "GENJNL", [[a2, t], [a1, -t]]);
      }
      // Amortización y deterioro / reversión.
      if (g.startsWith("28")) {
        const c = amt(4000);
        post(d(12), "GENJNL", [["6810001", c], [a1, -c]]);
      }
      if (g.startsWith("29")) {
        const c = amt(2500);
        post(d(11), "GENJNL", [["6910001", c], [a1, -c]]);
        const r = amt(900);
        post(d(11), "GENJNL", [[a1, r], ["7910001", -r]]);
      }
    }
    // Aplicación del resultado del año anterior (documento que mueve la 129).
    if (y > 2023) {
      const r = amt(30000);
      post(`${y}-06-30`, "GENJNL", [[RESULT, r], ["1130001", -r * 0.6], ["1200001", -r * 0.3], ["5260001", -r * 0.1]]);
    }
    // Regularización: cierra todas las cuentas 6 y 7 del año contra la 129.
    const pyg = new Map<string, number>();
    for (const e of entries) if (e.date.startsWith(`${y}-`) && "67".includes(e.acc[0])) pyg.set(e.acc, (pyg.get(e.acc) ?? 0) + e.amt);
    const lines: [string, number][] = [...pyg].sort(([a], [b]) => (a < b ? -1 : 1)).map(([acc, v]) => [acc, -v]);
    const total = lines.reduce((s, [, v]) => s + v, 0);
    post(`${y}-12-31`, "ASTOREGUL", [...lines, [RESULT, -total]], `REG${y}`);
  }
  return { entries, accounts };
}

const COUNTRIES = ["AD", "ES", "FR", "PT", "LU"];

/**
 * Valores introducidos a mano: rellena de forma determinista campos, Sí/No, textos y celdas
 * manuales, sobrescribe algunas celdas calculadas y añade filas a las tablas que lo permiten.
 */
export function fixtureSaved(doc: MemoriaDoc): SavedValues {
  const s: SavedValues = {};
  let i = 0;
  const fill = (tid: string, rk: string, ck: string, kind: string | undefined, calculated: boolean) => {
    const k = `${tid}.${rk}.${ck}`;
    i++;
    if (kind === "text") s[k] = `Text ${i}`;
    else if (kind === "country") s[k] = COUNTRIES[i % COUNTRIES.length];
    else if (kind === "pct") s[k] = (i % 90) + 0.25;
    else if (kind === "int") s[k] = (i % 40) + 1;
    else if (!calculated || i % 7 === 0) s[k] = Math.round(((i * 7919) % 100000) * 1.37) / 100 * (i % 5 === 0 ? -1 : 1);
  };
  for (const part of [...doc.forms, ...doc.notes])
    for (const b of part.blocks) {
      i++;
      // Nota 4: cuenta fija (los bloques del texto de 2025) para que cambiar su texto no desplace los valores del resto.
      if (b.t === "sections") i += 121 - 1;
      else if (b.t === "fields") b.items.forEach((f, n) => n % 2 === 0 && (s[f.id] = `Valor ${f.id}`));
      else if (b.t === "textarea") i % 2 === 0 && (s[b.id] = `Text manual ${b.id}`);
      else if (b.t === "yesno") {
        s[b.id] = i % 3 !== 0;
        if (b.detail) s[b.detail.id] = `Detall ${b.detail.id}`;
        if (b.amount) s[b.amount.id] = 1000 + i;
      } else if (b.t === "table") {
        // Tablas que pasaron a ser lista o filas añadidas después de crear esta empresa ficticia: se
        // dejan sin valores para no desplazar los del resto (y comprobar que no cambia nada más).
        const later = (rk: string) => (b.id === "n9.correccions" && rk === "bes") || (b.id === "n12.categoria" && /^m\d$/.test(rk));
        if (b.addRows && b.id !== "n12.categoria") {
          s[`${b.id}.__rows`] = ["m1", "m2"];
          s[`${b.id}.m1.__label`] = "Fila afegida 1";
          s[`${b.id}.m2.__label`] = "Fila afegida 2";
        }
        for (const r of rowsOf(b, s)) {
          if (r.style === "header" || r.sumOf || r.formula || r.key === b.totalRow || later(r.key)) continue;
          if (r.labelInput && !s[`${b.id}.${r.key}.__label`]) s[`${b.id}.${r.key}.__label`] = `Etiqueta ${r.key}`;
          for (const c of b.cols) {
            if (c.sumOf) continue;
            const calculated = r.cells?.[c.key]?.v !== undefined || Boolean(b.derive);
            fill(b.id, r.key, c.key, c.kind, calculated);
          }
        }
      }
    }
  // Nota 4: una sección omitida (las siguientes se renumeran), un título y un texto cambiados.
  s["n4.s3.off"] = true;
  s["n4.s5.title"] = "Actius financers (títol canviat)";
  s["n4.s2.text"] = [
    "Paràgraf editat a mà.",
    "**Subtítol en negreta**",
    "*Subtítol en cursiva*",
    "- Primera vinyeta",
    "- Segona vinyeta",
    "1. Primer punt",
    "2. Segon punt",
    " | Anys vida útil estimada",
    "Construccions | 33",
    "Maquinària | 8",
  ].join("\n");
  return s;
}

/**
 * Excel de notas ficticio a partir de la propia memoria: una pestaña «Nota N» por nota, con el
 * número de apartado en la cabecera y las filas por su texto. Cambia algunos importes, deja una
 * columna entera a 0 y añade una fila que no existe en la app, para probar la importación.
 */
export function fixtureExcel(doc: MemoriaDoc, saved: SavedValues, num: (tid: string, rk: string, ck: string) => number): XSheets {
  const sheets: XSheets = {};
  let k = 0;
  for (const n of doc.notes) {
    const rows: XRow[] = [];
    let r = 1;
    rows.push({ r: r++, B: `Nota ${n.num}. ${n.title}` });
    for (const b of n.blocks) {
      if (b.t !== "table" || b.addRows || !b.title) continue;
      const cols = b.cols;
      rows.push({ r: r++, B: b.title.replace(/^(\d+(?:\.\d+)+)\./, "$1"), ...Object.fromEntries(cols.map((c, i) => [String.fromCharCode(67 + i), c.label])) });
      for (const row of rowsOf(b, saved)) {
        if (row.style === "header") continue;
        const x: XRow = { r: r++, B: row.label };
        cols.forEach((c, i) => {
          if (c.kind === "text" || c.kind === "country") return;
          k++;
          const v = num(b.id, row.key, c.key);
          // La 2a columna de las tablas de la nota 12 queda toda a 0 (como un Excel sin rellenar).
          x[String.fromCharCode(67 + i)] = n.num === 12 && i === 1 ? 0 : k % 9 === 0 ? Math.round(v * 110) / 100 + 1 : c.kind === "pct" ? v / 100 : v;
        });
        rows.push(x);
      }
      rows.push({ r: r++, B: "Fila que no existeix a la app", C: 123.45 });
    }
    sheets[`Nota ${n.num}`] = rows;
  }
  return sheets;
}
