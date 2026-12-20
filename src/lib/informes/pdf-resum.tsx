/* Páginas del PDF para leer de un vistazo: resumen, y clientes y proveedores. */
import { Circle, Line, Path, StyleSheet, Svg, Text, View } from "@react-pdf/renderer";
import { COLOR, fesGrafic } from "./grafic";
import { fmt, type Informe } from "./informe";
import { canvi, canviInd, eur0, textosResum, valorInd, type Serie } from "./resum";
import type { Costat } from "./tercers";

const BLAU = "#2F406C";
const GRIS = "#71717a";
const TO = { 1: "#15803D", "-1": "#B42318", 0: GRIS } as const;

const s = StyleSheet.create({
  bloc: { fontFamily: "Helvetica-Bold", fontSize: 9, color: BLAU },
  sub: { fontSize: 6.5, color: GRIS, marginTop: 1 },
  th: { flexDirection: "row", alignItems: "center", backgroundColor: BLAU, color: "#ffffff", fontFamily: "Helvetica-Bold", fontSize: 7, paddingVertical: 3, paddingHorizontal: 4, marginTop: 4 },
  tr: { flexDirection: "row", alignItems: "center", fontSize: 7, paddingVertical: 2.5, paddingHorizontal: 4, borderBottomWidth: 0.4, borderBottomColor: "#E4E4E7" },
  total: { backgroundColor: "#E4E8F0", fontFamily: "Helvetica-Bold", borderTopWidth: 0.6, borderTopColor: BLAU },
});
const dreta = (w: number) => ({ width: w, textAlign: "right" as const });
/** Solo caracteres que puede pintar Helvetica estándar; nunca un texto vacío. */
const san = (x: string) => x.replace(/[^\u0000-ÿ€’‘“”–—•…·]/g, "") || " ";
const talla = (x: string, n: number) => (x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x);

/** Flecha dibujada: Helvetica estándar no tiene ▲ ni ▼. */
const Fletxa = ({ signe, to }: { signe: 1 | -1; to: 1 | 0 | -1 }) => (
  <Svg width={6} height={6} viewBox="0 0 6 6" style={{ marginRight: 2 }}>
    <Path d={signe > 0 ? "M3 0.6L5.8 5.4L0.2 5.4Z" : "M3 5.4L5.8 0.6L0.2 0.6Z"} fill={TO[to]} />
  </Svg>
);

function Grafic({ titol, tipus, serie, etiquetes }: { titol: string; tipus: "barres" | "linies"; serie: Serie; etiquetes: string[] }) {
  const g = fesGrafic(tipus, serie, etiquetes, 250, 112, 6);
  return (
    <View style={{ width: 250 }}>
      <Text style={[s.bloc, { marginBottom: 4 }]}>{san(titol)}</Text>
      <Svg width={g.w} height={g.h} viewBox={`0 0 ${g.w} ${g.h}`}>
        {g.formes.map((f, i) =>
          f.t === "linia" ? (
            <Line key={i} x1={f.x1} y1={f.y1} x2={f.x2} y2={f.y2} stroke={f.stroke} strokeWidth={f.w} />
          ) : f.t === "punt" ? (
            <Circle key={i} cx={f.x} cy={f.y} r={f.r} fill={f.fill} />
          ) : f.t === "path" ? (
            <Path key={i} d={f.d} fill={f.fill ?? "none"} {...(f.stroke ? { stroke: f.stroke, strokeWidth: f.w } : {})} />
          ) : (
            <Text key={i} x={f.x} y={f.y} textAnchor={f.ancora} fill={COLOR.text} style={{ fontSize: 6 }}>
              {san(f.text)}
            </Text>
          ),
        )}
      </Svg>
    </View>
  );
}

export function ResumPdf({ inf }: { inf: Informe }) {
  const r = inf.resum;
  const T = textosResum(inf);
  const { any } = inf.op;
  const llegenda = (color: string, nom: string) => (
    <View style={{ flexDirection: "row", alignItems: "center", marginLeft: 10 }}>
      <View style={{ width: 7, height: 7, borderRadius: 1.5, backgroundColor: color, marginRight: 3 }} />
      <Text style={{ fontSize: 7 }}>{String(nom)}</Text>
    </View>
  );
  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 5 }}>
        <Text style={s.bloc}>{san(T.acumulat)}</Text>
        <View style={{ flexDirection: "row" }}>
          {llegenda(COLOR.act, String(any))}
          {llegenda(COLOR.ant, String(any - 1))}
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
        {r.xifres.map((x) => {
          const c = canvi(x);
          return (
            <View key={x.key} style={{ flex: 1, borderWidth: 0.6, borderColor: "#D4D4D8", borderRadius: 4, paddingVertical: 6, paddingHorizontal: 8 }}>
              <Text style={{ fontSize: 7.5, color: "#52525b" }}>{san(x.nom)}</Text>
              <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 14, color: BLAU, marginTop: 3 }}>{san(eur0(x.act))}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 3 }}>
                {c && c.signe !== 0 ? <Fletxa signe={c.signe} to={c.to} /> : null}
                <Text style={{ fontSize: 7, color: c ? TO[c.to] : GRIS }}>{san(c ? c.text : "—")}</Text>
              </View>
              <Text style={{ fontSize: 6.5, color: GRIS, marginTop: 1.5 }}>{san(`${x.refAnt}: ${eur0(x.ant)}`)}</Text>
            </View>
          );
        })}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 12 }}>
        <Grafic titol={T.vendes} tipus="barres" serie={r.vendes} etiquetes={r.etiquetes.pig} />
        <Grafic titol={T.resultat} tipus="barres" serie={r.resultat} etiquetes={r.etiquetes.pig} />
        <Grafic titol={T.tresoreria} tipus="linies" serie={r.tresoreria} etiquetes={r.etiquetes.mesos} />
      </View>
      <View style={{ flexDirection: "row", gap: 16 }}>
        <View style={{ flex: 1 }}>
          <Text style={s.bloc}>{san(T.canvis)}</Text>
          <Text style={s.sub}>{san(T.canvisSub)}</Text>
          <View style={s.th}>
            <Text style={{ flex: 1 }}>{san(T.compte)}</Text>
            <Text style={dreta(52)}>{String(any)}</Text>
            <Text style={dreta(52)}>{String(any - 1)}</Text>
            <Text style={dreta(86)}>{san(T.efecte)}</Text>
          </View>
          {r.comptes.map((c) => {
            const d = c.ingres ? c.act - c.ant : c.ant - c.act;
            return (
              <View key={c.acc} style={s.tr} wrap={false}>
                <View style={{ flex: 1, paddingRight: 4 }}>
                  <Text>{san(talla(c.nom || c.acc, 46))}</Text>
                  <Text style={{ fontSize: 6, color: GRIS, marginTop: 1 }}>{san(`${c.acc} · ${c.ingres ? T.ingres : T.despesa}`)}</Text>
                </View>
                <Text style={dreta(52)}>{san(eur0(c.act))}</Text>
                <Text style={dreta(52)}>{san(eur0(c.ant))}</Text>
                <Text style={{ ...dreta(86), color: TO[d > 0 ? 1 : -1] }}>{san(`${d > 0 ? "+" : ""}${eur0(d)} · ${d > 0 ? T.millora : T.empitjora}`)}</Text>
              </View>
            );
          })}
          {!r.comptes.length ? <Text style={{ fontSize: 7, color: GRIS, marginTop: 5 }}>{san(r.xifres[0].ant === null ? T.senseAnt : T.senseCanvis)}</Text> : null}
          {r.notaComptes ? <Text style={s.sub}>{san(r.notaComptes)}</Text> : null}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.bloc}>{san(T.indicadors)}</Text>
          <Text style={s.sub}>{san(T.notaEbitda)}</Text>
          <View style={s.th}>
            <Text style={{ flex: 1 }}>{san(T.indicador)}</Text>
            <Text style={dreta(50)}>{String(any)}</Text>
            <Text style={dreta(50)}>{san(T.anterior)}</Text>
            <Text style={dreta(48)}> </Text>
          </View>
          {r.indicadors.map((i) => {
            const c = canviInd(i);
            return (
              <View key={i.key} style={[s.tr, { paddingVertical: 1.9 }]} wrap={false}>
                <View style={{ flex: 1, paddingRight: 4 }}>
                  <Text style={{ fontFamily: "Helvetica-Bold" }}>{san(i.nom)}</Text>
                  <Text style={{ fontSize: 6, color: GRIS, marginTop: 1 }}>{san(i.explica)}</Text>
                </View>
                <Text style={{ ...dreta(50), fontFamily: "Helvetica-Bold" }}>{san(valorInd(i, i.act))}</Text>
                <Text style={dreta(50)}>{san(valorInd(i, i.ant))}</Text>
                <Text style={{ ...dreta(48), color: TO[c] }}>{san(c > 0 ? T.millora : c < 0 ? T.empitjora : i.ant === null ? "—" : T.similar)}</Text>
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
}

function CostatPdf({ inf, qui, c }: { inf: Informe; qui: "clients" | "proveidors"; c: Costat }) {
  const T = textosResum(inf);
  const pct = (v: number) => (c.total > 0 ? `${Math.round((v / c.total) * 100) || 0} %` : "");
  return (
    <View style={{ flex: 1 }}>
      <Text style={[s.bloc, { fontSize: 11 }]}>{san(T[qui])}</Text>
      <View style={s.th}>
        <Text style={{ flex: 1 }}>{san(T.antiguitat)}</Text>
        <Text style={dreta(80)}>{san(T.pendent)}</Text>
        <Text style={dreta(36)}>%</Text>
      </View>
      {[...T.trams, T.aFavor].map((nom, i) =>
        i === 5 && !c.trams[5] ? null : (
          <View key={nom} style={s.tr}>
            <Text style={{ flex: 1 }}>{san(nom)}</Text>
            <Text style={dreta(80)}>{san(fmt(c.trams[i]))}</Text>
            <Text style={dreta(36)}>{san(pct(c.trams[i]))}</Text>
          </View>
        ),
      )}
      <View style={[s.tr, s.total]}>
        <Text style={{ flex: 1 }}>{san(T.totalPendent)}</Text>
        <Text style={dreta(80)}>{san(fmt(c.total))}</Text>
        <Text style={dreta(36)}> </Text>
      </View>
      <View style={[s.th, { marginTop: 14 }]}>
        <Text style={{ flex: 1 }}>{san(qui === "clients" ? T.client : T.proveidor)}</Text>
        <Text style={dreta(66)}>{san(T.pendent)}</Text>
        <Text style={dreta(66)}>{san(T.vencut)}</Text>
        <Text style={dreta(62)}>{san(T.retard)}</Text>
      </View>
      {[...c.llista, ...(c.altres.n ? [{ nom: T.altres(c.altres.n), pendent: c.altres.pendent, vencut: c.altres.vencut, dies: 0 }] : [])].map((x, i) => (
        <View key={i} style={s.tr} wrap={false}>
          <Text style={{ flex: 1, paddingRight: 4 }}>{san(talla(x.nom, 48))}</Text>
          <Text style={dreta(66)}>{san(fmt(x.pendent))}</Text>
          <Text style={dreta(66)}>{san(fmt(x.vencut))}</Text>
          <Text style={dreta(62)}>{x.dies ? String(x.dies) : " "}</Text>
        </View>
      ))}
      {!c.llista.length ? <Text style={{ fontSize: 7, color: GRIS, marginTop: 5 }}>{san(T.cap)}</Text> : null}
    </View>
  );
}

export function TercersPdf({ inf }: { inf: Informe }) {
  const t = inf.tercers!;
  return (
    <View style={{ flexDirection: "row", gap: 20 }}>
      {t.clients ? <CostatPdf inf={inf} qui="clients" c={t.clients} /> : null}
      {t.proveidors ? <CostatPdf inf={inf} qui="proveidors" c={t.proveidors} /> : null}
    </View>
  );
}
