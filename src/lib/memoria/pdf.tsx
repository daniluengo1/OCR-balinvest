/*
 * PDF de los comptes anuals abreujats (805-B1, 805-B2 y 805-B3) con la maquetación del depósito:
 * cabecera oficial del Govern d'Andorra, tablas y Sí/No con casillas. Se genera en el servidor.
 */
import { Document, Font, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { Fragment, type ReactNode } from "react";
import { countryCode, countryLabel } from "../countries";
import { ESCUT_PNG } from "./escut";
import { fieldText, fillText, isComputed, makeResolver, rowsOf } from "./resolve";
import { expandBlocks } from "./sections";
import type { Block, Col, MemoriaDoc, Row, SavedValues, TableBlock } from "./types";

export type PdfPart = "b1" | "b2" | "b3";

// Sin partir palabras con guion al final de línea.
Font.registerHyphenationCallback((word) => [word]);

/** Ancho útil de la página A4 (595 pt menos márgenes de 36 pt). */
const CONTENT_W = 595 - 2 * 36;

const s = StyleSheet.create({
  page: { paddingTop: 34, paddingBottom: 44, paddingHorizontal: 36, fontFamily: "Helvetica", fontSize: 8.5, color: "#18181b" },
  // Sin lineHeight: en la página react-pdf lo multiplica en cada página del pie fijo, y en los párrafos lo aplica de más.
  header: { flexDirection: "row", alignItems: "flex-start", marginBottom: 12, paddingBottom: 8, borderBottomWidth: 0.8, borderBottomColor: "#18181b" },
  headerSide: { width: 120 },
  headerCenter: { flex: 1, alignItems: "center" },
  govern: { fontFamily: "Times-Bold", fontSize: 11, marginTop: 3 },
  title: { fontFamily: "Times-Bold", fontSize: 14 },
  abbr: { fontFamily: "Times-Roman", fontSize: 8.5 },
  numero: { textAlign: "right", fontFamily: "Times-Roman", fontSize: 9 },
  numeroRed: { fontFamily: "Times-Bold", fontSize: 17, color: "#dc2626" },
  noteTitle: { fontFamily: "Helvetica-Bold", fontSize: 10.5, marginTop: 12, marginBottom: 5, paddingBottom: 2, borderBottomWidth: 0.6, borderBottomColor: "#a1a1aa" },
  h: { fontFamily: "Helvetica-Bold", fontSize: 9, marginTop: 7, marginBottom: 3 },
  p: { marginBottom: 3 },
  muted: { color: "#52525b" },
  box: { borderWidth: 0.6, borderColor: "#a1a1aa", padding: 4, marginTop: 2, marginBottom: 4, minHeight: 14 },
  label: { fontSize: 7, color: "#52525b" },
  fieldValue: { borderBottomWidth: 0.5, borderBottomColor: "#a1a1aa", paddingBottom: 1, minHeight: 11 },
  th: { fontFamily: "Helvetica-Bold", fontSize: 6.8, color: "#3f3f46", textAlign: "right" },
  tr: { flexDirection: "row", borderBottomWidth: 0.3, borderBottomColor: "#d4d4d8", paddingVertical: 1.6 },
  footer: { position: "absolute", bottom: 20, left: 36, right: 36, flexDirection: "row", justifyContent: "space-between", fontSize: 7, color: "#71717a" },
});

/**
 * Helvetica estándar (WinAnsi): se eliminan caracteres que no puede pintar.
 * Nunca devuelve "" (los textos vacíos rompen el cálculo de saltos de página de react-pdf): en su lugar, un espacio duro.
 */
const san = (x: string) => x.replace(/[^\u0000-ÿ€’‘“”–—•…·]/g, "") || " ";
// Sin "-0,00": los ceros negativos (-0) se muestran como 0.
const num = (raw: number, kind: Col["kind"] = "money", v = Math.abs(raw) < 0.005 ? 0 : raw) =>
  kind === "int"
    ? // Enteros, salvo medias como la plantilla media (0,87 personas): hasta 2 decimales.
      v.toLocaleString("es-ES", { maximumFractionDigits: 2, useGrouping: "always" })
    : kind === "pct"
      ? `${v.toLocaleString("es-ES", { maximumFractionDigits: 2 })} %`
      : v.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" });

type Ctx = { doc: MemoriaDoc; saved: SavedValues; R: ReturnType<typeof makeResolver>; field: (id: string) => string; yes: string; no: string };

function Header({ number, title, abbr }: { number: string; title: string; abbr: string }) {
  return (
    <View style={s.header}>
      <View style={s.headerSide} />
      <View style={s.headerCenter}>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- Image de react-pdf no admite alt */}
        <Image src={ESCUT_PNG} style={{ width: 30, height: 33 }} />
        <Text style={s.govern}>Govern d’Andorra</Text>
        <Text style={s.title}>{san(title)}</Text>
        <Text style={s.abbr}>{abbr}</Text>
      </View>
      <View style={s.headerSide}>
        <Text style={s.numero}>
          Número: <Text style={s.numeroRed}>{number}</Text>
        </Text>
      </View>
    </View>
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <View style={{ width: 7.5, height: 7.5, borderWidth: 0.7, borderColor: "#18181b", alignItems: "center", justifyContent: "center", marginHorizontal: 3 }}>
      {/* Marca dibujada: una «X» de texto dentro de la casilla no llega a pintarse en react-pdf. */}
      {on ? <View style={{ width: 4.3, height: 4.3, backgroundColor: "#18181b" }} /> : null}
    </View>
  );
}

function TablePdf({ t, c }: { t: TableBlock; c: Ctx }) {
  const rows = rowsOf(t, c.saved);
  const hasNotes = t.rows.some((r) => r.note);
  const n = t.cols.length;
  const colW = n <= 2 ? 82 : n <= 3 ? 72 : n <= 5 ? 60 : n <= 6 ? 52 : 46;
  const fs = n >= 5 ? 6.8 : 7.6;
  const label = (r: Row) => {
    const l = c.saved[`${t.id}.${r.key}.__label`];
    return san(typeof l === "string" ? l : r.label === "De ..." ? "" : r.label);
  };
  return (
    // Tabla entera en la misma página: si no cabe, salta completa a la siguiente (salvo que sea más larga que una página).
    <View style={{ marginTop: 3, marginBottom: 7 }} wrap={rows.length > 45}>
      <View style={[s.tr, { borderBottomWidth: 0.8, borderBottomColor: "#18181b", backgroundColor: "#f4f4f5" }]} wrap={false}>
        <Text style={{ flex: 1, fontFamily: "Helvetica-Bold", fontSize: 7.6, paddingLeft: 2 }}>{san(t.title ?? "")}</Text>
        {hasNotes && <Text style={[s.th, { width: 26, textAlign: "center" }]}>Notes</Text>}
        {t.cols.map((col) => (
          <Text key={col.key} style={[s.th, { width: colW, paddingHorizontal: 2 }]}>
            {san(col.label)}
          </Text>
        ))}
      </View>
      {rows.map((r) => {
        const strong = r.style === "total" || r.style === "subtotal";
        return (
          <View key={r.key} style={[s.tr, strong ? { borderTopWidth: r.style === "total" ? 0.6 : 0, borderTopColor: "#18181b", backgroundColor: r.style === "total" ? "#fafafa" : undefined } : {}]} wrap={false}>
            <Text style={{ flex: 1, fontSize: fs, paddingLeft: r.style === "indent" ? 9 : 2, fontFamily: strong ? "Helvetica-Bold" : "Helvetica" }}>{label(r)}</Text>
            {hasNotes && <Text style={{ width: 26, fontSize: fs, textAlign: "center", color: "#71717a" }}>{san(r.note ?? "")}</Text>}
            {t.cols.map((col) => {
              const text =
                r.style === "header"
                  ? " "
                  : col.kind === "text"
                    ? san(c.R.text(t.id, r.key, col.key))
                    : col.kind === "country"
                      ? san(countryLabel(countryCode(c.R.text(t.id, r.key, col.key)), c.doc.lang))
                      : num(c.R.num(t.id, r.key, col.key), col.kind);
              const bold = strong || isComputed(t, r, col.key) && r.style !== undefined && r.style !== "indent";
              return (
                <Text key={col.key} style={{ width: colW, fontSize: fs, textAlign: col.kind === "text" || col.kind === "country" ? "left" : "right", paddingHorizontal: 2, fontFamily: bold ? "Helvetica-Bold" : "Helvetica" }}>
                  {text}
                </Text>
              );
            })}
          </View>
        );
      })}
    </View>
  );
}

function BlockPdf({ b, c }: { b: Block; c: Ctx }): ReactNode {
  const fill = (x: string) => san(fillText(x, c.doc, c.field, ""));
  switch (b.t) {
    case "h":
      // Un título no se queda solo al final de la página: necesita ~90 pt de contenido detrás.
      return <Text style={s.h} minPresenceAhead={90}>{san(b.text)}</Text>;
    case "p":
      if (b.style === "muted") return null; // avisos internos de la app
      return <Text style={[s.p, b.style === "italic" ? { fontFamily: "Helvetica-Oblique" } : b.style === "bold" ? { fontFamily: "Helvetica-Bold" } : {}]}>{fill(b.text)}</Text>;
    case "bullets":
    case "numbered":
      return (
        <View style={{ marginBottom: 4 }}>
          {b.items.map((x, i) => (
            <View key={i} style={{ flexDirection: "row", marginBottom: 2, paddingLeft: 8 }}>
              <Text style={{ width: 12 }}>{b.t === "bullets" ? "•" : `${i + 1}.`}</Text>
              <Text style={{ flex: 1}}>{san(x)}</Text>
            </View>
          ))}
        </View>
      );
    case "static":
      return (
        <View style={{ marginLeft: 12, marginBottom: 5, width: 300 }}>
          <View style={{ flexDirection: "row" }}>
            <View style={{ flex: 1 }} />
            <Text style={{ width: 120, textAlign: "right", fontFamily: "Helvetica-Oblique", fontSize: 7.5 }}>{san(b.head[1] ?? "")}</Text>
          </View>
          {b.rows.map((r, i) => (
            <View key={i} style={[s.tr, { paddingVertical: 1 }]}>
              <Text style={{ flex: 1 }}>{san(r[0])}</Text>
              <Text style={{ width: 120, textAlign: "right" }}>{san(r[1])}</Text>
            </View>
          ))}
        </View>
      );
    case "yesno": {
      const v = c.saved[b.id];
      const detail = b.detail ? c.field(b.detail.id) : "";
      return (
        <View style={{ marginBottom: 5 }} wrap={false}>
          <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
            {/* Texto sin anidar: los Text anidados que se parten entre páginas rompen react-pdf. */}
            <Text style={{ flex: 1 }}>{san(`${b.num ? `${b.num} ` : ""}${b.label}`)}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", marginLeft: 8, marginTop: 1 }}>
              <Text>{c.yes}</Text>
              <Check on={v === true} />
              <Text>/ {c.no}</Text>
              <Check on={v === false} />
            </View>
          </View>
          {b.amount && v === true && (
            <Text style={{ marginTop: 2 }}>
              {san(b.amount.label)}: {num(typeof c.saved[b.amount.id] === "number" ? (c.saved[b.amount.id] as number) : 0)} €
            </Text>
          )}
          {b.detail && (
            <View style={{ marginTop: 2, paddingLeft: 10 }}>
              <Text style={s.label}>{san(b.detail.label)}</Text>
              <View style={s.box}>
                <Text>{san(detail)}</Text>
              </View>
            </View>
          )}
        </View>
      );
    }
    case "fields":
      return (
        <View style={{ marginBottom: 6 }}>
          {b.title && <Text style={[s.h, { marginTop: 4 }]}>{san(b.title)}</Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            {b.items.map((f) => (
              <View key={f.id} style={{ width: f.wide ? CONTENT_W : CONTENT_W / 2, paddingRight: 10, marginBottom: 4 }}>
                <Text style={s.label}>{san(f.label)}</Text>
                <Text style={s.fieldValue}>{san(c.field(f.id))}</Text>
              </View>
            ))}
          </View>
        </View>
      );
    case "textarea":
      return (
        <View style={{ marginBottom: 6 }}>
          {b.label && (
            <Text style={{ fontFamily: "Helvetica-Bold", marginBottom: 2 }}>
              {b.num ? `${b.num} ` : ""}
              {san(b.label)}
            </Text>
          )}
          <View style={s.box}>
            <Text>{san(c.field(b.id))}</Text>
          </View>
        </View>
      );
    case "table":
      // Annex I de vinculadas: solo si se ha rellenado alguna fila.
      if (b.id === "n15.annex" && rowsOf(b, c.saved).every((r) => r.key === b.totalRow)) return null;
      return <TablePdf t={b} c={c} />;
  }
}

export function MemoriaPdf({ doc, saved, parts, notes }: { doc: MemoriaDoc; saved: SavedValues; parts: PdfPart[]; notes?: number[] }) {
  const es = doc.lang === "es";
  const c: Ctx = { doc, saved, R: makeResolver(doc, saved), field: (id) => fieldText(doc, saved, id), yes: "Sí", no: "No" };
  const abbr = es ? "Abreviado" : "Abreujat";
  const footer = (number: string) => (
    <View style={s.footer} fixed>
      <Text>{san(`${c.field("n1.nom") || doc.company} · ${es ? "Ejercicio" : "Exercici"} ${doc.year}`)}</Text>
      <Text render={({ pageNumber, totalPages }) => `${number} · ${es ? "página" : "pàgina"} ${pageNumber} ${es ? "de" : "de"} ${totalPages}`} />
    </View>
  );
  return (
    <Document title={`${es ? "Cuentas anuales" : "Comptes anuals"} ${doc.year} · ${doc.company}`} author="BC Memoria" language={es ? "es" : "ca"}>
      {parts.map((p) => {
        if (p === "b3") {
          return (
            <Page key={p} size="A4" style={s.page} wrap>
              <Header number="805-B3" title={es ? "Memoria" : "Memòria"} abbr={abbr} />
              {doc.notes.filter((n) => !notes?.length || notes.includes(n.num)).map((n, i) => (
                <Fragment key={n.num}>
                  {/* Cada nota empieza en una página nueva (la primera, justo después de la cabecera). */}
                  <Text style={s.noteTitle} break={i > 0}>
                    {es ? "Nota" : "Nota"} {n.num}. {san(n.title)}
                  </Text>
                  {expandBlocks(n.blocks, saved).map((b, i) => (
                    <BlockPdf key={i} b={b} c={c} />
                  ))}
                </Fragment>
              ))}
              {footer("805-B3")}
            </Page>
          );
        }
        const form = doc.forms.find((f) => f.key === p)!;
        return (
          <Page key={p} size="A4" style={s.page} wrap>
            <Header number={form.number} title={form.title} abbr={abbr} />
            {form.blocks.map((b, i) => (
              <BlockPdf key={i} b={b} c={c} />
            ))}
            {footer(form.number)}
          </Page>
        );
      })}
    </Document>
  );
}
