/* Excel del informe mensual: mismas hojas que la plantilla. Los totales y las variaciones son fórmulas; el resto, importes de BC. Un total cambiado a mano va como importe, sin fórmula. */
import { LOGO_JPG, PORTADA_JPG } from "./imatges";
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

export function informeXlsx(inf: Informe): Uint8Array {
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

  const balanc = (): Full => {
    const g: Graella = [];
    // Pasivo con sus bloques alineados con la plantilla: cada lado a continuación y los dos totales en la misma fila.
    const costats = [
      { t: inf.actiu, titol: T.actiu, col: 0 },
      { t: inf.passiu, titol: T.passiu, col: 6 },
    ].map((x) => ({ ...x, ...posicions(x.t.files, CAP + 1) }));
    const ultima = Math.max(...costats.map((x) => x.fi));
    for (const { t, titol, col, pos: p } of costats) {
      p.total = ultima;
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
    [portada, pig(inf.pig, any), pig(inf.pigAnt, any - 1), comparativa(), balanc()],
    [PORTADA_JPG, LOGO_JPG].map((i) => new Uint8Array(Buffer.from(i.b64, "base64"))),
  );
}
