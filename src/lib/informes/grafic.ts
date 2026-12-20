/* Geometría de los gráficos del resumen: la pantalla (SVG) y el PDF (react-pdf) pintan las mismas formas. */
import type { Serie } from "./resum";

export const COLOR = { act: "#3B5BA9", ant: "#A3ACBD", eix: "#A1A1AA", graella: "#E4E4E7", text: "#52525B" };

export type Forma =
  | { t: "path"; d: string; fill?: string; stroke?: string; w?: number }
  | { t: "linia"; x1: number; y1: number; x2: number; y2: number; stroke: string; w: number }
  | { t: "punt"; x: number; y: number; r: number; fill: string }
  | { t: "text"; x: number; y: number; text: string; ancora: "start" | "middle" | "end" };
export type Grafic = { w: number; h: number; formes: Forma[]; /** Centro y ancho de cada periodo, para la etiqueta al pasar el ratón. */ centres: number[]; pas: number };

const n1 = (x: number) => Math.round(x * 10) / 10;

/** Marcas del eje: números redondos que incluyen el cero y todos los valores. */
function marques(vs: number[]): number[] {
  const min = Math.min(0, ...vs);
  const max = Math.max(0, ...vs);
  const brut = (max - min || 1) / 4;
  const base = 10 ** Math.floor(Math.log10(brut));
  const pas = [1, 2, 2.5, 5, 10].map((k) => k * base).find((x) => x >= brut)!;
  const out: number[] = [];
  for (let k = Math.floor(min / pas + 1e-9); k <= Math.ceil(max / pas - 1e-9); k++) out.push(k * pas);
  return out;
}

/** fs: tamaño de letra de los ejes. */
export function fesGrafic(tipus: "barres" | "linies", s: Serie, etiquetes: string[], w: number, h: number, fs: number): Grafic {
  const n = s.act.length;
  const vs = [...s.act, ...s.ant].filter((v): v is number => v !== null);
  const ms = marques(vs);
  const num = (v: number) => v.toLocaleString("es-ES", { maximumFractionDigits: 2, useGrouping: "always" });
  const esq = Math.max(...ms.map((m) => num(m).length)) * fs * 0.56 + 6;
  const [dalt, baix] = [fs * 0.7, h - fs * 1.9];
  const [lo, hi] = [ms[0], ms[ms.length - 1]];
  const Y = (v: number) => n1(baix - ((v - lo) / (hi - lo || 1)) * (baix - dalt));
  const pas = (w - esq - 4) / n;
  const centres = Array.from({ length: n }, (_, i) => esq + pas * (i + 0.5));
  const formes: Forma[] = [];
  for (const m of ms) {
    formes.push({ t: "linia", x1: esq, x2: w, y1: Y(m), y2: Y(m), stroke: m === 0 ? COLOR.eix : COLOR.graella, w: m === 0 ? 0.8 : 0.5 });
    formes.push({ t: "text", x: esq - 4, y: Y(m) + fs * 0.35, text: num(m), ancora: "end" });
  }
  etiquetes.slice(0, n).forEach((e, i) => formes.push({ t: "text", x: n1(centres[i]), y: h - fs * 0.4, text: e, ancora: "middle" }));

  if (tipus === "barres") {
    const gran = Math.min(24, pas * (s.ant.length ? 0.36 : 0.6));
    const sep = s.ant.length ? 1 : 0;
    const barra = (x: number, v: number | null, fill: string) => {
      if (v === null || Math.abs(v) < 0.005) return;
      const [y0, y1] = [Y(0), Y(v)];
      const alt = Math.abs(y1 - y0);
      const r = n1(Math.min(3, gran / 2, alt));
      const k = v > 0 ? 1 : -1;
      const [a, b] = [n1(x), n1(x + gran)];
      formes.push({ t: "path", fill, d: `M${a} ${y0}L${a} ${n1(y1 + k * r)}Q${a} ${y1} ${n1(a + r)} ${y1}L${n1(b - r)} ${y1}Q${b} ${y1} ${b} ${n1(y1 + k * r)}L${b} ${y0}Z` });
    };
    centres.forEach((c, i) => {
      // El año anterior a la izquierda: de antes a ahora
      if (s.ant.length) barra(c - gran - sep, s.ant[i] ?? null, COLOR.ant);
      barra(s.ant.length ? c + sep : c - gran / 2, s.act[i], COLOR.act);
    });
  } else {
    for (const [v, color] of [[s.ant, COLOR.ant], [s.act, COLOR.act]] as const) {
      let d = "";
      v.forEach((y, i) => {
        if (y !== null) d += `${i && v[i - 1] !== null ? "L" : "M"}${n1(centres[i])} ${Y(y)}`;
      });
      if (d) formes.push({ t: "path", d, stroke: color, w: 1.6 });
      const ultim = v.findLastIndex((y) => y !== null);
      if (ultim >= 0) formes.push({ t: "punt", x: n1(centres[ultim]), y: Y(v[ultim]!), r: fs * 0.4, fill: color });
    }
  }
  return { w, h, formes, centres, pas };
}
