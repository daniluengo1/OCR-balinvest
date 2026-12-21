/*
 * Modelo (serializable) de la memoria ya calculada para una empresa y ejercicio.
 * Lo genera el servidor (definition.ts + datos de BC) y lo pinta el cliente.
 *
 * Claves de guardado en BD:
 *  - campos:          <id>                         (p. ej. "n2.imatge")
 *  - celdas:          <tabla>.<fila>.<columna>     (sobrescriben el valor calculado)
 *  - etiqueta fila:   <tabla>.<fila>.__label
 *  - filas añadidas:  <tabla>.__rows               (array de claves de fila)
 */

/** country: código ISO 3166 elegido en un desplegable (lib/countries). */
export type ValueKind = "money" | "int" | "pct" | "text" | "country";

export type Col = {
  key: string;
  label: string;
  kind?: ValueKind; // por defecto money
  /** Columna calculada como suma de otras columnas de la misma fila. */
  sumOf?: string[];
};

export type Cell = {
  /** Valor calculado desde BC (o valor por defecto). */
  v?: number | string;
  /** Explicación del origen (cuentas) para mostrar al pasar el ratón. */
  src?: string;
  /** Cómo se calcula a partir de las cuentas (p. ej. «Saldo al 31/12/2025»). */
  how?: string;
};

export type Formula =
  | { op: "sum"; terms: string[] } // "-clave" resta
  | { op: "taxbase"; a: string; rate: string } // max(a, 0) × rate %
  /** a − |b|: b es una minoración y se resta con cualquier signo. */
  | { op: "sub"; a: string; b: string };

export type Row = {
  key: string;
  label: string;
  /** header2 = línea principal no sangrada (PiG). */
  style?: "header" | "header2" | "total" | "subtotal" | "indent";
  /** Referencia a la nota de la memoria (columna "Notes" del Balanç/PiG). */
  note?: string;
  /** Fila calculada como suma de otras filas (misma columna). */
  sumOf?: string[];
  formula?: Formula;
  cells?: Record<string, Cell>;
  /** Etiqueta editable. */
  labelInput?: boolean;
  /** Cuentas de BC de la fila (texto informativo). */
  src?: string;
  /** Fila sin valores calculados: todas sus celdas son manuales. */
  manual?: boolean;
};

export type TableBlock = {
  t: "table";
  id: string;
  title?: string; // título de la columna de etiquetas (p. ej. "6.1.1 Actiu (valor brut)")
  cols: Col[];
  rows: Row[];
  /** Tabla calculada como suma, celda a celda, de otras tablas (p. ej. valor net). */
  derive?: string[];
  /** Permite añadir filas manuales (con etiqueta editable). */
  addRows?: boolean;
  /** Fila de total que se recalcula incluyendo las filas añadidas. */
  totalRow?: string;
  /** Aviso si dos totales no coinciden: [fila de esta tabla, "tabla.fila"]. */
  check?: { row: string; equals: string; message: string };
};

/** src: campo de Business Central del que sale el valor por defecto (página Company Information). */
export type FieldItem = { id: string; label: string; def?: string; src?: string; wide?: boolean; multiline?: boolean };

export type Block =
  | { t: "h"; text: string }
  // editable: en la app, los campos {id} del texto se pueden editar ahí mismo (en el PDF sale el texto)
  | { t: "p"; text: string; style?: "italic" | "bold" | "muted"; editable?: boolean }
  | { t: "bullets"; items: string[] }
  | { t: "numbered"; items: string[] }
  | { t: "yesno"; id: string; num?: string; label: string; detail?: { id: string; label: string; def?: string; /** El detalle solo se muestra y se envía con la respuesta en Sí. */ onlyYes?: boolean }; amount?: { id: string; label: string } }
  | { t: "fields"; num?: string; title?: string; items: FieldItem[] }
  /** tplDef: texto por defecto según la plantilla elegida en la nota 4 («n4.plantilla»); si no está, def. */
  | { t: "textarea"; id: string; num?: string; label?: string; def?: string; tplDef?: Record<string, string> }
  | { t: "static"; head: string[]; rows: string[][] }
  | SectionsBlock
  | TableBlock;

/**
 * Texto por secciones que se puede editar y omitir sección a sección (nota 4).
 * title vacío = texto introductorio sin número. Ver lib/memoria/sections.ts.
 */
export type SectionItem = { key: string; title: string; body: string };
/**
 * templates: plantillas por defecto que se pueden elegir (la elegida se guarda en «<id>.plantilla»;
 * sin valor = la primera, que es la misma que items).
 */
export type SectionsBlock = { t: "sections"; id: string; note: number; items: SectionItem[]; templates?: { key: string; label: string; items: SectionItem[] }[] };

export type Note = { num: number; title: string; blocks: Block[] };

/** Estado financiero del depósito de cuentas (Balanç 805-B2, PiG 805-B1). */
export type Form = { key: string; number: string; title: string; blocks: Block[] };

export type MemoriaDoc = {
  year: number;
  company: string;
  lang: "ca" | "es";
  /** Balanç y PiG. */
  forms: Form[];
  /** Notas de la memòria (805-B3). */
  notes: Note[];
};

export type SavedValues = Record<string, unknown>;
