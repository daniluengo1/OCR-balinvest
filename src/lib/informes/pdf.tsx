/* PDF del informe mensual (A4 apaisado), con la maquetación de la plantilla: portada, PiG de los dos años, comparativa y balance. */
import { Document, Font, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { ReactNode } from "react";
import { LOGO_JPG, PORTADA_JPG, type Imatge } from "./imatges";
import { ResumPdf, TercersPdf } from "./pdf-resum";
import { textosResum } from "./resum";
import { fmt, fmtPct, textos, variacio, type Fila, type Informe, type Taula } from "./informe";

Font.registerHyphenationCallback((word) => [word]);

const BLAU = "#2F406C";
const src = (i: Imatge) => `data:image/jpeg;base64,${i.b64}`;

// Sin lineHeight en Page ni Text vacíos (rompen los saltos de página de react-pdf).
const s = StyleSheet.create({
  page: { paddingTop: 22, paddingBottom: 30, paddingHorizontal: 28, fontFamily: "Helvetica", fontSize: 7.5, color: "#18181b" },
  cap: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
  empresa: { fontFamily: "Helvetica-Bold", fontSize: 13, color: BLAU },
  titol: { fontSize: 9, color: "#52525b", marginTop: 2 },
  th: { flexDirection: "row", alignItems: "center", backgroundColor: BLAU, color: "#ffffff", fontFamily: "Helvetica-Bold", paddingVertical: 3 },
  tr: { flexDirection: "row", alignItems: "center", paddingVertical: 1.25 },
  nota: { marginTop: 5, fontSize: 6.5, color: "#71717a" },
  peu: { position: "absolute", bottom: 14, left: 28, right: 28, flexDirection: "row", justifyContent: "space-between", fontSize: 6.5, color: "#71717a" },
});

/** Solo caracteres que puede pintar Helvetica estándar; nunca un texto vacío. */
const san = (x: string) => x.replace(/[^\u0000-ÿ€’‘“”–—•…·]/g, "") || " ";

type Col = { titol: string; w: number; valor: (f: Fila) => string; sep?: boolean; fort?: boolean };

function TaulaPdf({ titol, files, cols, fs = 7.5 }: { titol: string; files: Fila[]; cols: Col[]; fs?: number }) {
  return (
    <View style={{ flex: 1 }}>
      <View style={[s.th, { fontSize: fs }]}>
        <Text style={{ flex: 1, paddingLeft: 4 }}>{san(titol)}</Text>
        {cols.map((c, i) => (
          <Text key={i} style={{ width: c.w, textAlign: "right", paddingRight: 3, marginLeft: c.sep ? 10 : 0 }}>{san(c.titol)}</Text>
        ))}
      </View>
      {files.map((f) => {
        const total = f.style === "total";
        const fort = total || f.style === "sub" || f.style === "head";
        return (
          <View
            key={f.key}
            wrap={false}
            style={[s.tr, { fontSize: fs, marginTop: f.gap ? 4 : 0, fontFamily: fort ? "Helvetica-Bold" : "Helvetica" }, total ? { backgroundColor: "#E4E8F0", borderTopWidth: 0.6, borderTopColor: BLAU } : {}]}
          >
            <Text style={{ flex: 1, paddingLeft: f.style === "indent" ? 12 : 4, paddingRight: 4 }}>{san(f.label)}</Text>
            {cols.map((c, i) => (
              <Text key={i} style={{ width: c.w, textAlign: "right", paddingRight: 3, marginLeft: c.sep ? 10 : 0, ...(c.fort ? { fontFamily: "Helvetica-Bold" } : {}) }}>
                {san(f.style === "head" ? "" : c.valor(f))}
              </Text>
            ))}
          </View>
        );
      })}
    </View>
  );
}

function Pagina({ inf, titol, notes, children }: { inf: Informe; titol: string; notes: string[]; children: ReactNode }) {
  const T = textos(inf.lang);
  return (
    <Page size="A4" orientation="landscape" style={s.page}>
      <View style={s.cap}>
        <View>
          <Text style={s.empresa}>{san(inf.empresa)}</Text>
          <Text style={s.titol}>{san(`${titol} · ${inf.titol}`)}</Text>
        </View>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- Image de react-pdf no admite alt */}
        <Image src={src(LOGO_JPG)} style={{ height: 36, width: (36 * LOGO_JPG.w) / LOGO_JPG.h }} />
      </View>
      {children}
      {[T.euros, ...notes].map((n) => (
        <Text key={n} style={s.nota}>{san(n)}</Text>
      ))}
      <View style={s.peu} fixed>
        <Text>{san(T.confidencial)}</Text>
        <Text render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
      </View>
    </Page>
  );
}

/** `complet`: con el resumen, los gráficos y los saldos de clientes y proveedores; sin él, solo los estados. */
export function InformePdf({ inf, complet = true }: { inf: Informe; complet?: boolean }) {
  const T = textos(inf.lang);
  const pig = (taula: Taula, any: number) => {
    const n = taula.cols.length;
    const mensual = n > 6;
    return (
      <Pagina inf={inf} titol={`${T.pig} ${any}`} notes={[T.notaCash]}>
        <TaulaPdf
          titol={`${T.pig} ${any}`}
          files={taula.files}
          fs={mensual ? 6.1 : 7.5}
          cols={taula.cols.map((c, i) => ({ titol: c, w: mensual ? (i === n - 1 ? 51 : 46) : 88, fort: i === n - 1, valor: (f) => fmt(taula.v[f.key]?.[i]) }))}
        />
      </Pagina>
    );
  };
  const c = inf.comp;
  const parell = (taula: Taula, a: number, w: number, wp: number, sep = false): Col[] => [
    { titol: taula.cols[a], w, sep, valor: (f) => fmt(taula.v[f.key]?.[a]) },
    { titol: taula.cols[a + 1], w, valor: (f) => fmt(taula.v[f.key]?.[a + 1]) },
    { titol: T.varE, w, valor: (f) => fmt(variacio(taula.v[f.key]?.[a] ?? null, taula.v[f.key]?.[a + 1] ?? null)[0]) },
    { titol: T.varP, w: wp, valor: (f) => fmtPct(variacio(taula.v[f.key]?.[a] ?? null, taula.v[f.key]?.[a + 1] ?? null)[1]) },
  ];
  return (
    <Document title={`${inf.titol} · ${inf.empresa}`} language={inf.lang}>
      <Page size="A4" orientation="landscape" style={{ flexDirection: "row", fontFamily: "Helvetica", color: BLAU }}>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- Image de react-pdf no admite alt */}
        <Image src={src(PORTADA_JPG)} style={{ width: 500, height: 595, objectFit: "cover" }} />
        <View style={{ flex: 1, paddingHorizontal: 30, paddingVertical: 48, justifyContent: "space-between" }}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- Image de react-pdf no admite alt */}
          <Image src={src(LOGO_JPG)} style={{ width: 200, height: (200 * LOGO_JPG.h) / LOGO_JPG.w, alignSelf: "center" }} />
          <View>
            <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 24, marginBottom: 14 }}>{san(inf.empresa)}</Text>
            <View style={{ height: 2, width: 60, backgroundColor: BLAU, marginBottom: 14 }} />
            <Text style={{ fontSize: 14 }}>{san(inf.titol)}</Text>
            {inf.nrt ? <Text style={{ fontSize: 10, marginTop: 8, color: "#52525b" }}>{san(`NRT: ${inf.nrt}`)}</Text> : null}
          </View>
          <View>
            <Text style={{ fontSize: 10, color: "#52525b" }}>{san(`${T.data}: ${inf.dataInforme}`)}</Text>
            <Text style={{ fontSize: 10, marginTop: 8, fontFamily: "Helvetica-Bold" }}>{san(T.confidencial)}</Text>
          </View>
        </View>
      </Page>
      {complet && (
        <Pagina inf={inf} titol={textosResum(inf).resum} notes={[textosResum(inf).notaDeutes]}>
          <ResumPdf inf={inf} />
        </Pagina>
      )}
      {complet && (inf.tercers?.clients || inf.tercers?.proveidors) ? (
        <Pagina inf={inf} titol={textosResum(inf).tercers} notes={[textosResum(inf).notaTercers]}>
          <TercersPdf inf={inf} />
        </Pagina>
      ) : null}
      {pig(inf.pig, inf.op.any)}
      {pig(inf.pigAnt, inf.op.any - 1)}
      <Pagina inf={inf} titol={T.comparativa} notes={[T.notaCash]}>
        <TaulaPdf titol={T.pig} files={c.files} fs={7} cols={[...parell(c, 0, 70, 46), ...parell(c, 2, 70, 46, true)]} />
      </Pagina>
      <Pagina inf={inf} titol={T.balancLlarg} notes={[T.notaPendent]}>
        <View style={{ flexDirection: "row", gap: 14 }}>
          <TaulaPdf titol={T.actiu} files={inf.actiu.files} fs={7} cols={parell(inf.actiu, 0, 60, 40)} />
          <TaulaPdf titol={T.passiu} files={inf.passiu.files} fs={7} cols={parell(inf.passiu, 0, 60, 40)} />
        </View>
      </Pagina>
    </Document>
  );
}
