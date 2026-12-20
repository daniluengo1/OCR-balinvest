/* Excel del informe mensual: mismas hojas que la plantilla. Los totales y las variaciones son fórmulas; el resto, importes de BC. Un total cambiado a mano va como importe, sin fórmula. */
import { LOGO_JPG, PORTADA_JPG } from "./imatges";
import { COLOR } from "./grafic";
import { canvi, DEUTES, textosResum } from "./resum";
import { textos, variacio, type Fila, type Informe, type Taula, type Valors } from "./informe";
import { escriureXlsx, lletra, refFull, type Cella, type Estil, type Full } from "./xlsx-write";

const BLAU = "2F406C";
const IMPORT = "#,##0.00;\\(#,##0.00\\);\\-";
const PCT = "0.0%";
const CAP = 4; // filas de cabecera antes de la tabla

const estil = (f: Fila, mes: Estil = {}): Estil => ({
  bold: f.style === "total" || f.style === "sub" || f.style === "head",
  ...(f.style === "total" ? { fill: "E4E8F0", top: BLAU } : {}),
  ...mes,
});

/** Fila de Excel (desde 1) de cada línea: las que llevan `gap` dejan una en blanco antes. */
function posicions(files: Fila[], primera: number) {
  const pos: Record<string, number> = {};
  let r = primera;
  for (const f of files) {
    if (f.gap) r++;
    pos[f.key] = r++;
  }
  return { pos, fi: r - 1 };
}

const sumaF = (f: Fila, pos: Record<string, number>, col: string) =>
  f.sum!.map((k, i) => (k[0] === "-" ? `-${col}${pos[k.slice(1)]}` : `${i ? "+" : ""}${col}${pos[k]}`)).join("");

type Graella = (Cella | undefined)[][];
const posa = (g: Graella, fila: number, col: number, c: Cella) => {
  (g[fila - 1] ??= [])[col] = c;
};

export function informeXlsx(inf: Informe, complet = true): Uint8Array {
  const T = textos(inf.lang);
  const { any } = inf.op;
  const nomPig = (y: number) => `${T.pigCurt} ${y}`;

  const full = (nom: string, titol: string, amples: number[], g: Graella, notes: string[], fixa: string): Full => {
    posa(g, 1, 0, { v: inf.empresa, s: { bold: true, size: 14, color: BLAU } });
    posa(g, 2, 0, { v: `${titol} · ${inf.titol}`, s: { color: "52525B" } });
    let r = g.length + 1;
    for (const n of [T.euros, ...notes]) posa(g, ++r, 0, { v: n, s: { italic: true, size: 8, color: "71717A" } });
    return {
      nom,
      amples,
      files: Array.from(g, (c, i) => ({ c: Array.from(c ?? []), alt: i === 0 ? 24 : i === CAP - 1 ? 20 : undefined })),
      imatges: [{ id: 1, col: amples.length - 1, fila: 0, w: (44 * LOGO_JPG.w) / LOGO_JPG.h, h: 44 }],
      fixa,
      repeteix: `$1:$${CAP}`,
    };
  };
  const capcalera = (g: Graella, col: number, v: string, align: "left" | "right" = "right") =>
    posa(g, CAP, col, { v, s: { bold: true, color: "FFFFFF", fill: BLAU, align, wrap: true } });

  // PiG: meses o trimestres y total
  const { pos } = posicions(inf.pig.files, CAP + 1);
  const pig = (taula: Taula, y: number): Full => {
    const g: Graella = [];
    const n = taula.cols.length;
    capcalera(g, 0, `${T.pig} ${y}`, "left");
    taula.cols.forEach((c, i) => capcalera(g, i + 1, i < n - 1 ? `${c} ${y}` : c));
    for (const f of taula.files) {
      const r = pos[f.key];
      posa(g, r, 0, { v: f.label, s: estil(f, { indent: f.style === "indent" ? 2 : 0, wrap: f.label.length > 60 }) });
      for (let i = 0; i < n; i++) {
        const s = estil(f, { num: IMPORT, ...(i === n - 1 ? { bold: true } : {}) });
        const v = taula.v[f.key]?.[i] ?? null;
        const col = lletra(i + 1);
        if (f.style === "head") posa(g, r, i + 1, { s });
        else if (v === null) posa(g, r, i + 1, { s });
        else if (taula.mod[`${f.key}.${i}`] !== undefined) posa(g, r, i + 1, { v, s });
        else if (f.sum) posa(g, r, i + 1, { v, s, f: sumaF(f, pos, col) });
        else if (i === n - 1) posa(g, r, i + 1, { v, s, f: `SUM(B${r}:${lletra(n - 1)}${r})` });
        else posa(g, r, i + 1, { v, s });
      }
    }
    return full(nomPig(y), `${T.pig} ${y}`, [52, ...taula.cols.map(() => 13.5)], g, [T.notaCash], `B${CAP + 1}`);
  };

  /** Dos importes, variación en € y en %. `font` da la fórmula de los importes. */
  const parell = (g: Graella, f: Fila, r: number, col: number, v: Valors, a: number, font: (k: 0 | 1) => string | undefined) => {
    const [x, y] = [v[f.key]?.[a] ?? null, v[f.key]?.[a + 1] ?? null];
    const s = estil(f, { num: IMPORT });
    if (f.style === "head") {
      for (let i = 0; i < 4; i++) posa(g, r, col + i, { s });
      return;
    }
    const [A, B, D] = [col, col + 1, col + 2].map(lletra);
    const [d, p] = variacio(x, y);
    posa(g, r, col, { v: x, s, f: font(0) });
    posa(g, r, col + 1, { v: y, s, f: font(1) });
    posa(g, r, col + 2, { v: d, s, f: `${A}${r}-${B}${r}` });
    posa(g, r, col + 3, { v: p, s: estil(f, { num: PCT, align: "right" }), f: `IF(ROUND(${B}${r},2)=0,"",${D}${r}/ABS(${B}${r}))` });
  };

  const comparativa = (): Full => {
    const g: Graella = [];
    capcalera(g, 0, T.pig, "left");
    const tot = lletra(inf.pig.cols.length);
    const per = lletra(inf.periode + 1);
    [0, 2].forEach((a, b) => {
      const col = b ? 6 : 1;
      [inf.comp.cols[a], inf.comp.cols[a + 1], T.varE, T.varP].forEach((c, i) => capcalera(g, col + i, c));
      for (const f of inf.comp.files)
        parell(g, f, pos[f.key], col, inf.comp.v, a, (k) => `${refFull(nomPig(any - k))}${b ? tot : per}${pos[f.key]}`);
    });
    for (const f of inf.comp.files) posa(g, pos[f.key], 0, { v: f.label, s: estil(f, { indent: f.style === "indent" ? 2 : 0, wrap: f.label.length > 60 }) });
    return full(T.comparativa, T.comparativa, [52, 14, 14, 14, 9, 2, 14, 14, 14, 9], g, [T.notaCash], `B${CAP + 1}`);
  };

  const costats = [
    { t: inf.actiu, titol: T.actiu, col: 0 },
    { t: inf.passiu, titol: T.passiu, col: 6 },
  ].map((x) => ({ ...x, ...posicions(x.t.files, CAP + 1) }));
  const ultima = Math.max(...costats.map((x) => x.fi));
  for (const x of costats) x.pos.total = ultima;

  const balanc = (): Full => {
    const g: Graella = [];
    // Pasivo con sus bloques alineados con la plantilla: cada lado a continuación y los dos totales en la misma fila.
    for (const { t, titol, col, pos: p } of costats) {
      capcalera(g, col, titol, "left");
      [t.cols[0], t.cols[1], T.varE, T.varP].forEach((c, i) => capcalera(g, col + 1 + i, c));
      for (const f of t.files) {
        const r = p[f.key];
        posa(g, r, col, { v: f.label, s: estil(f, { indent: f.style === "indent" ? 2 : 0, wrap: f.label.length > 50 }) });
        parell(g, f, r, col + 1, t.v, 0, (k) => (f.sum && t.mod[`${f.key}.${k}`] === undefined ? sumaF(f, p, lletra(col + 1 + k)) : undefined));
      }
    }
    return full(T.balanc, T.balancLlarg, [44, 15, 15, 15, 9, 2, 48, 15, 15, 15, 9], g, [T.notaPendent], `A${CAP + 1}`);
  };

  const R = textosResum(inf);
  const r = inf.resum;
  const tot = lletra(inf.pig.cols.length);
  const neg = { bold: true };
  /** Importe acumulado de una fila de la PyG, o de una del balance, en el año del informe (0) o el anterior (1). */
  const deP = (k: string, i: number) => `${refFull(nomPig(any - i))}${tot}${pos[k]}`;
  const deB = (k: string, i: number) => {
    const j = inf.actiu.v[k] && k !== "total" ? 0 : 1;
    return `${refFull(T.balanc)}${lletra(costats[j].col + 1 + i)}${costats[j].pos[k]}`;
  };
  const deActiu = (i: number) => `${refFull(T.balanc)}${lletra(1 + i)}${costats[0].pos.total}`;
  const formules: Record<string, (i: number) => string> = {
    negocis: (i) => deP("negocis", i),
    despeses: (i) => `-${deP("totdesp", i)}`,
    rex: (i) => deP("rex", i),
    treso: (i) => deB("treso", i),
    deutes: (i) => `${DEUTES.map((k) => deB(k, i)).join("+")}${inf.admin[i] < 0 ? "+" : "-"}${Math.abs(inf.admin[i])}`,
    mbrut: (i) => `(${deP("toting", i)}+${deP("consum", i)})/${deP("toting", i)}`,
    ebitda: (i) => `${deP("rexpl", i)}-${deP("amort", i)}`,
    mebitda: (i) => `(${deP("rexpl", i)}-${deP("amort", i)})/${deP("toting", i)}`,
    mnet: (i) => `${deP("rex", i)}/${deP("toting", i)}`,
    personal: (i) => `-${deP("personal", i)}/${deP("toting", i)}`,
    liquidesa: (i) => `${deB("ac", i)}/${deB("pc", i)}`,
    endeutament: (i) => `(${deB("pnc", i)}+${deB("pc", i)})/${deActiu(i)}`,
  };

  const resum = (): Full => {
    const g: Graella = [];
    const fila = (n: number, cols: string[]) => {
      cols.forEach((v, i) => posa(g, n, i, { v, s: { bold: true, color: "FFFFFF", fill: BLAU, align: i && i < 5 ? "right" : "left", wrap: true } }));
    };
    let n = CAP;
    const par = (x: { key: string; act: number | null; ant: number | null }, num: string) =>
      [x.act, x.ant].forEach((v, i) => posa(g, n, 1 + i, v === null ? { v: "—", s: { align: "right" } } : { v, f: formules[x.key](i), s: { num, ...(i ? {} : neg) } }));
    const dif = (x: { act: number | null; ant: number | null }, pct = true) => {
      if (x.act === null || x.ant === null) return;
      posa(g, n, 3, { v: x.act - x.ant, f: `B${n}-C${n}`, s: { num: IMPORT } });
      if (pct) posa(g, n, 4, { v: x.ant > 0.005 ? (x.act - x.ant) / x.ant : "", f: `IF(C${n}>0.005,D${n}/C${n},"")`, s: { num: PCT, align: "right" } });
    };
    fila(n, [R.acumulat, String(any), R.anterior, T.varE, T.varP, ""]);
    for (const x of r.xifres) {
      n++;
      posa(g, n, 0, { v: x.nom, s: neg });
      par(x, IMPORT);
      dif(x);
      posa(g, n, 5, { v: `${R.anterior}: ${x.refAnt}`, s: { color: "71717A", indent: 1 } });
    }
    n += 2;
    fila(n, [R.indicadors, String(any), R.anterior, "", "", ""]);
    for (const x of r.indicadors) {
      n++;
      posa(g, n, 0, { v: x.nom, s: neg });
      par(x, x.format === "pct" ? PCT : x.format === "eur" ? IMPORT : "0.00");
      posa(g, n, 5, { v: x.explica, s: { color: "52525B", indent: 1, wrap: true } });
    }
    n += 2;
    fila(n, [R.canvis, String(any), String(any - 1), T.varE, T.varP, R.efecte]);
    for (const c of r.comptes) {
      n++;
      posa(g, n, 0, { v: `${c.acc} ${c.nom}`.trim(), s: { wrap: true } });
      posa(g, n, 1, { v: c.act, s: { num: IMPORT } });
      posa(g, n, 2, { v: c.ant, s: { num: IMPORT } });
      dif(c);
      posa(g, n, 5, { v: `${c.ingres ? R.ingres : R.despesa}: ${canvi({ ...c, bo: c.ingres ? 1 : -1 })!.to > 0 ? R.millora : R.empitjora}`, s: { indent: 1 } });
    }
    if (!r.comptes.length) posa(g, ++n, 0, { v: r.xifres[0].ant === null ? R.senseAnt : R.senseCanvis, s: { color: "71717A" } });
    return full(R.resum, R.resum, [52, 15, 15, 15, 10, 74], g, [R.notaDeutes, R.notaEbitda, r.notaComptes].filter(Boolean), `B${CAP + 1}`);
  };

  const grafics = (): Full => {
    const g: Graella = [];
    const bloc = (col: number, titol: string, et: string[], serie: typeof r.vendes, f?: (i: number, p: number) => string) => {
      capcalera(g, col, titol, "left");
      const nAnys = serie.ant.some((v) => v !== null) ? 2 : 1;
      for (let i = 0; i < nAnys; i++) capcalera(g, col + 1 + i, String(any - i));
      const n = serie.act.length;
      for (let p = 0; p < n; p++) {
        const fila = CAP + 1 + p;
        posa(g, fila, col, { v: et[p] });
        for (let i = 0; i < nAnys; i++) {
          const v = (i ? serie.ant : serie.act)[p] ?? null;
          if (v !== null) posa(g, fila, col + 1 + i, { v, f: f?.(i, p), s: { num: IMPORT } });
        }
      }
      const rang = (c: number) => `${refFull(R.grafics)}$${lletra(c)}$${CAP + 1}:$${lletra(c)}$${CAP + n}`;
      return {
        titol,
        cats: { ref: rang(col), v: et.slice(0, n) },
        // El año anterior primero, como en el PDF
        series: [1, 0].filter((i) => i < nAnys).map((i) => ({ nom: String(any - i), ref: rang(col + 1 + i), v: i ? serie.ant : serie.act, color: (i ? COLOR.ant : COLOR.act).slice(1) })),
      };
    };
    const deMes = (k: string) => (i: number, p: number) => `${refFull(nomPig(any - i))}${lletra(p + 1)}${pos[k]}`;
    const blocs = [
      { ...bloc(0, R.vendes, r.etiquetes.pig, r.vendes, deMes("negocis")), tipus: "bar" as const },
      { ...bloc(4, R.resultat, r.etiquetes.pig, r.resultat, deMes("rex")), tipus: "bar" as const },
      { ...bloc(8, R.tresoreria, r.etiquetes.mesos, r.tresoreria), tipus: "line" as const },
    ];
    const f = full(R.grafics, R.grafics, [22, 14, 14, 3, 22, 14, 14, 3, 22, 14, 14], g, [], `A${CAP + 1}`);
    const sota = g.length + 1;
    return { ...f, grafics: blocs.map((b, i) => ({ ...b, col: i * 4, fila: sota, w: 360, h: 260 })) };
  };

  const tercers = (): Full => {
    const g: Graella = [];
    (["clients", "proveidors"] as const).forEach((qui, j) => {
      const c = inf.tercers![qui];
      if (!c) return;
      const col = inf.tercers!.clients ? j * 5 : 0;
      const L = [0, 1, 2, 3].map((i) => lletra(col + i));
      const s = { num: IMPORT };
      const total = { bold: true, fill: "E4E8F0", top: BLAU };
      let n = CAP;
      [R[qui], R.pendent].forEach((v, i) => capcalera(g, col + i, v, i ? "right" : "left"));
      [...R.trams, R.aFavor].forEach((nom, i) => {
        posa(g, ++n, col, { v: nom });
        posa(g, n, col + 1, { v: c.trams[i], s });
      });
      posa(g, ++n, col, { v: R.totalPendent, s: total });
      posa(g, n, col + 1, { v: c.total, f: `SUM(${L[1]}${CAP + 1}:${L[1]}${n - 1})`, s: { ...total, ...s } });
      n += 2;
      [qui === "clients" ? R.client : R.proveidor, R.pendent, R.vencut, R.retard].forEach((v, i) => posa(g, n, col + i, { v, s: { bold: true, color: "FFFFFF", fill: BLAU, align: i ? "right" : "left", wrap: true } }));
      const primera = n + 1;
      for (const x of [...c.llista, ...(c.altres.n ? [{ nom: R.altres(c.altres.n), pendent: c.altres.pendent, vencut: c.altres.vencut, dies: 0 }] : [])]) {
        posa(g, ++n, col, { v: x.nom, s: { wrap: x.nom.length > 46 } });
        posa(g, n, col + 1, { v: x.pendent, s });
        posa(g, n, col + 2, { v: x.vencut, s });
        if (x.dies) posa(g, n, col + 3, { v: x.dies, s: { align: "right" } });
      }
      if (n < primera) posa(g, ++n, col, { v: R.cap, s: { color: "71717A" } });
      else {
        posa(g, ++n, col, { v: "Total", s: total });
        posa(g, n, col + 1, { v: c.total, f: `SUM(${L[1]}${primera}:${L[1]}${n - 1})`, s: { ...total, ...s } });
        posa(g, n, col + 2, { v: c.vencut, f: `SUM(${L[2]}${primera}:${L[2]}${n - 1})`, s: { ...total, ...s } });
        posa(g, n, col + 3, { s: total });
      }
    });
    const dos = inf.tercers!.clients && inf.tercers!.proveidors;
    return full(R.tercers, R.tercers, [46, 15, 15, 12, ...(dos ? [3, 46, 15, 15, 12] : [])], g, [R.notaTercers], `A${CAP + 1}`);
  };

  const portada: Full = {
    nom: T.portada,
    amples: [86, 4, 46],
    files: Array.from({ length: 30 }, (_, i) => {
      const txt: Record<number, Cella> = {
        11: { v: inf.empresa, s: { bold: true, size: 22, color: BLAU, wrap: true } },
        13: { v: inf.titol, s: { size: 14, color: BLAU, wrap: true } },
        15: { v: inf.nrt ? `NRT: ${inf.nrt}` : "", s: { color: "52525B" } },
        22: { v: `${T.data}: ${inf.dataInforme}`, s: { color: "52525B" } },
        24: { v: T.confidencial, s: { bold: true, color: BLAU } },
      };
      return { c: txt[i] ? [undefined, undefined, txt[i]] : [], alt: i === 11 ? 62 : i === 13 ? 40 : 15 };
    }),
    imatges: [
      { id: 0, col: 0, fila: 0, w: 600, h: (600 * PORTADA_JPG.h) / PORTADA_JPG.w },
      { id: 1, col: 2, fila: 1, w: 260, h: (260 * LOGO_JPG.h) / LOGO_JPG.w },
    ],
  };

  return escriureXlsx(
    [portada, ...(complet ? [resum(), grafics(), ...(inf.tercers?.clients || inf.tercers?.proveidors ? [tercers()] : [])] : []), pig(inf.pig, any), pig(inf.pigAnt, any - 1), comparativa(), balanc()],
    [PORTADA_JPG, LOGO_JPG].map((i) => new Uint8Array(Buffer.from(i.b64, "base64"))),
  );
}
