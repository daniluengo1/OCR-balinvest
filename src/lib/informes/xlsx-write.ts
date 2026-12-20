/*
 * Escritor mínimo de libros Excel (.xlsx) con estilos, fórmulas e imágenes JPEG.
 * La librería xlsx (SheetJS) que usa la app no guarda estilos ni imágenes.
 */
import { strToU8, zipSync, type Zippable } from "fflate";

export type Estil = { bold?: boolean; italic?: boolean; size?: number; color?: string; fill?: string; top?: string; num?: string; align?: "left" | "right" | "center"; indent?: number; wrap?: boolean };
export type Cella = { v?: string | number | null; f?: string; s?: Estil };
/** Gráfico nativo. `ref` y `cats`: rangos con hoja («'Gráficos'!$B$5:$B$10»); los valores se guardan para quien no recalcula. */
export type GraficXlsx = {
  tipus: "bar" | "line";
  titol: string;
  col: number;
  fila: number;
  w: number;
  h: number;
  cats: { ref: string; v: string[] };
  series: { nom: string; ref: string; v: (number | null)[]; color: string }[];
};
export type Full = {
  nom: string;
  amples: number[];
  /** Filas y columnas desde 0; `undefined` = celda vacía. */
  files: { alt?: number; c: (Cella | undefined)[] }[];
  unions?: string[];
  imatges?: { id: number; col: number; fila: number; w: number; h: number }[];
  grafics?: GraficXlsx[];
  /** Rango con filtro automático, p. ej. "A4:K90". */
  filtre?: string;
  /** Listas desplegables: `llista` es un rango («Hoja!$A$2:$A$9») o valores entre comillas («"Sí,No"»). */
  llistes?: { rang: string; llista: string }[];
  /** Altura libre al imprimir (varias páginas) en lugar de ajustarlo todo a una. */
  moltes?: boolean;
  /** Celda superior izquierda de la zona que se desplaza, p. ej. "B5". */
  fixa?: string;
  /** Filas que se repiten al imprimir, p. ej. "$1:$4". */
  repeteix?: string;
};

const NS = "http://schemas.openxmlformats.org";
const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
const esc = (x: string) =>
  x.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Letra de una columna (0 = A). */
export const lletra = (i: number): string => (i >= 26 ? lletra(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
export const refFull = (nom: string) => `'${nom.replace(/'/g, "''")}'!`;

function graficXml(g: GraficXlsx): string {
  const solid = (c: string) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
  const text = (size: number, bold = 0) => `<a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold}">${solid("52525B")}</a:defRPr></a:pPr>`;
  const eix = text(800) + `<a:endParaRPr lang="es-ES"/></a:p>`;
  const serie = (s: GraficXlsx["series"][number], i: number) =>
    `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${esc(s.nom)}</c:v></c:tx>${
      g.tipus === "bar"
        ? `<c:spPr>${solid(s.color)}</c:spPr><c:invertIfNegative val="0"/>`
        : `<c:spPr><a:ln w="25400" cap="rnd">${solid(s.color)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr>${solid(s.color)}<a:ln><a:noFill/></a:ln></c:spPr></c:marker>`
    }<c:cat><c:strRef><c:f>${esc(g.cats.ref)}</c:f><c:strCache><c:ptCount val="${g.cats.v.length}"/>${g.cats.v.map((v, k) => `<c:pt idx="${k}"><c:v>${esc(v)}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>${esc(s.ref)}</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="${s.v.length}"/>${s.v.map((v, k) => (v === null ? "" : `<c:pt idx="${k}"><c:v>${v}</c:v></c:pt>`)).join("")}</c:numCache></c:numRef></c:val>${g.tipus === "line" ? `<c:smooth val="0"/>` : ""}</c:ser>`;
  const eixos = `<c:axId val="111"/><c:axId val="222"/>`;
  const cos = g.series.map(serie).join("");
  return `${HEAD}<c:chartSpace xmlns:c="${NS}/drawingml/2006/chart" xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart><c:title><c:tx><c:rich>${text(1100, 1)}<a:r><a:rPr lang="es-ES" sz="1100" b="1">${solid("2F406C")}</a:rPr><a:t>${esc(g.titol)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${
    g.tipus === "bar"
      ? `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${cos}<c:gapWidth val="60"/><c:overlap val="-5"/>${eixos}</c:barChart>`
      : `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${cos}<c:marker val="1"/>${eixos}</c:lineChart>`
  }<c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr><a:ln w="9525">${solid("A1A1AA")}</a:ln></c:spPr><c:txPr>${eix}</c:txPr><c:crossAx val="222"/><c:crosses val="autoZero"/></c:catAx><c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln w="6350">${solid("E4E4E7")}</a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="#,##0" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:txPr>${eix}</c:txPr><c:crossAx val="111"/><c:crosses val="autoZero"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr>${solid("FFFFFF")}<a:ln><a:noFill/></a:ln></c:spPr></c:chartSpace>`;
}

/** Registro de estilos: cada combinación distinta es un xf de styles.xml. */
function registre() {
  const llista = (inicial: string[]) => {
    const xs = [...inicial];
    return { xs, id: (x: string) => (xs.includes(x) ? xs.indexOf(x) : xs.push(x) - 1) };
  };
  const font = (e: Estil) => `<font>${e.bold ? "<b/>" : ""}${e.italic ? "<i/>" : ""}<sz val="${e.size ?? 10}"/><color rgb="FF${e.color ?? "18181B"}"/><name val="Calibri"/><family val="2"/></font>`;
  const fonts = llista([font({})]);
  const fills = llista([`<fill><patternFill patternType="none"/></fill>`, `<fill><patternFill patternType="gray125"/></fill>`]);
  const borders = llista([`<border><left/><right/><top/><bottom/><diagonal/></border>`]);
  const nums = llista([]);
  const xfs = llista([`<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`]);
  return {
    id(e: Estil = {}) {
      const f = fonts.id(font(e));
      const fi = e.fill ? fills.id(`<fill><patternFill patternType="solid"><fgColor rgb="FF${e.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
      const b = e.top ? borders.id(`<border><left/><right/><top style="thin"><color rgb="FF${e.top}"/></top><bottom/><diagonal/></border>`) : 0;
      const n = e.num ? 164 + nums.id(e.num) : 0;
      const al = `<alignment vertical="center"${e.align ? ` horizontal="${e.align}"` : e.indent ? ` horizontal="left"` : ""}${e.indent ? ` indent="${e.indent}"` : ""}${e.wrap ? ` wrapText="1"` : ""}/>`;
      return xfs.id(`<xf numFmtId="${n}" fontId="${f}" fillId="${fi}" borderId="${b}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${al}</xf>`);
    },
    xml() {
      const grup = (tag: string, xs: string[]) => `<${tag} count="${xs.length}">${xs.join("")}</${tag}>`;
      const nf = nums.xs.map((x, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(x)}"/>`);
      return `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main">${nf.length ? grup("numFmts", nf) : ""}${grup("fonts", fonts.xs)}${grup("fills", fills.xs)}${grup("borders", borders.xs)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${grup("cellXfs", xfs.xs)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
    },
  };
}

export function escriureXlsx(fulls: Full[], jpegs: Uint8Array[]): Uint8Array {
  const est = registre();
  const zip: Zippable = {};
  const put = (path: string, xml: string) => (zip[path] = strToU8(xml));
  const rels = (xs: [string, string][]) =>
    `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${xs.map(([tipus, target], i) => `<Relationship Id="rId${i + 1}" Type="${NS}/officeDocument/2006/relationships/${tipus}" Target="${target}"/>`).join("")}</Relationships>`;

  const cella = (c: Cella | undefined, ref: string) => {
    if (!c) return "";
    const s = est.id(c.s);
    const f = c.f ? `<f>${esc(c.f)}</f>` : "";
    if (typeof c.v === "number") return `<c r="${ref}" s="${s}">${f}<v>${c.v}</v></c>`;
    if (f) return `<c r="${ref}" s="${s}" t="str">${f}<v>${esc(c.v ?? "")}</v></c>`;
    return c.v ? `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>` : `<c r="${ref}" s="${s}"/>`;
  };

  const dibuix = (f: Full) => Boolean(f.imatges?.length || f.grafics?.length);
  let nGrafics = 0;
  fulls.forEach((full, i) => {
    const n = i + 1;
    const files = full.files
      .map((fila, r) => `<row r="${r + 1}"${fila.alt ? ` ht="${fila.alt}" customHeight="1"` : ""}>${fila.c.map((c, k) => cella(c, `${lletra(k)}${r + 1}`)).join("")}</row>`)
      .join("");
    let pane = "";
    if (full.fixa) {
      const m = full.fixa.match(/^([A-Z]+)(\d+)$/)!;
      const x = [...m[1]].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const y = Number(m[2]) - 1;
      const zona = x && y ? "bottomRight" : y ? "bottomLeft" : "topRight";
      pane = `<pane${x ? ` xSplit="${x}"` : ""}${y ? ` ySplit="${y}"` : ""} topLeftCell="${full.fixa}" activePane="${zona}" state="frozen"/><selection pane="${zona}"/>`;
    }
    put(
      `xl/worksheets/sheet${n}.xml`,
      `${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0"${i ? "" : ` tabSelected="1"`} workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="14"/><cols>${full.amples.map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${files}</sheetData>${full.filtre ? `<autoFilter ref="${full.filtre}"/>` : ""}${full.unions?.length ? `<mergeCells count="${full.unions.length}">${full.unions.map((u) => `<mergeCell ref="${u}"/>`).join("")}</mergeCells>` : ""}${full.llistes?.length ? `<dataValidations count="${full.llistes.length}">${full.llistes.map((l) => `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${l.rang}"><formula1>${esc(l.llista).replace(/&quot;/g, '"')}</formula1></dataValidation>`).join("")}</dataValidations>` : ""}<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="${full.moltes ? 0 : 1}"/>${dibuix(full) ? `<drawing r:id="rId1"/>` : ""}</worksheet>`,
    );
    const imatges = full.imatges ?? [];
    const grafics = (full.grafics ?? []).map((g) => ({ g, id: ++nGrafics }));
    for (const { g, id } of grafics) put(`xl/charts/chart${id}.xml`, graficXml(g));
    if (dibuix(full)) {
      put(`xl/worksheets/_rels/sheet${n}.xml.rels`, rels([["drawing", `../drawings/drawing${n}.xml`]]));
      put(`xl/drawings/_rels/drawing${n}.xml.rels`, rels([...imatges.map((im): [string, string] => ["image", `../media/image${im.id + 1}.jpeg`]), ...grafics.map(({ id }): [string, string] => ["chart", `../charts/chart${id}.xml`])]));
      put(
        `xl/drawings/drawing${n}.xml`,
        `${HEAD}<xdr:wsDr xmlns:xdr="${NS}/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships">${imatges
          .map(
            (im, k) =>
              `<xdr:oneCellAnchor><xdr:from><xdr:col>${im.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${im.fila}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(im.w * 9525)}" cy="${Math.round(im.h * 9525)}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="Imatge ${k + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${k + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(im.w * 9525)}" cy="${Math.round(im.h * 9525)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`,
          )
          .join("")}${grafics
          .map(
            ({ g, id }, k) =>
              `<xdr:oneCellAnchor><xdr:from><xdr:col>${g.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${g.fila}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(g.w * 9525)}" cy="${Math.round(g.h * 9525)}"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${100 + id}" name="${esc(g.titol)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS}/drawingml/2006/chart"><c:chart xmlns:c="${NS}/drawingml/2006/chart" r:id="rId${imatges.length + k + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`,
          )
          .join("")}</xdr:wsDr>`,
      );
    }
  });

  const titols = fulls.flatMap((f, i) => (f.repeteix ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(refFull(f.nom) + f.repeteix)}</definedName>`] : []));
  put(
    "xl/workbook.xml",
    `${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets>${fulls.map((f, i) => `<sheet name="${esc(f.nom)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>${titols.length ? `<definedNames>${titols.join("")}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
  );
  put("xl/_rels/workbook.xml.rels", rels([...fulls.map((_, i): [string, string] => ["worksheet", `worksheets/sheet${i + 1}.xml`]), ["styles", "styles.xml"]]));
  put("xl/styles.xml", est.xml());
  put("_rels/.rels", rels([["officeDocument", "xl/workbook.xml"]]));
  jpegs.forEach((j, i) => (zip[`xl/media/image${i + 1}.jpeg`] = [j, { level: 0 }]));
  const tipus = "application/vnd.openxmlformats-officedocument";
  put(
    "[Content_Types].xml",
    `${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="${tipus}.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${tipus}.spreadsheetml.styles+xml"/>${fulls.map((f, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${tipus}.spreadsheetml.worksheet+xml"/>${dibuix(f) ? `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="${tipus}.drawing+xml"/>` : ""}`).join("")}${Array.from({ length: nGrafics }, (_, k) => `<Override PartName="/xl/charts/chart${k + 1}.xml" ContentType="${tipus}.drawingml.chart+xml"/>`).join("")}</Types>`,
  );
  return zipSync(zip);
}
