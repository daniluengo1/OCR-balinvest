/* Textos de la interfaz en catalán y castellano (el idioma se guarda en la cookie "lang"). */

export type Lang = "ca" | "es";
export const LANGS: Lang[] = ["ca", "es"];
export const DEFAULT_LANG: Lang = "ca";
export const isLang = (v: unknown): v is Lang => v === "ca" || v === "es";

const DICT = {
  appSubtitle: ["Comptes anuals a partir de Business Central", "Cuentas anuales a partir de Business Central"],
  company: ["Empresa", "Empresa"],
  change: ["Canviar", "Cambiar"],
  noCompany: ["Cap empresa seleccionada", "Ninguna empresa seleccionada"],
  year: ["Exercici", "Ejercicio"],
  balanc: ["Balanç", "Balance"],
  pig: ["Pèrdues i guanys", "Pérdidas y ganancias"],
  memoria: ["Memòria", "Memoria"],
  annualAccountsNav: ["Comptes anuals", "Cuentas anuales"],
  report: ["Informe", "Informe"],
  country: ["País", "País"],
  setup: ["Setup", "Setup"],
  activeCompany: ["Empresa activa", "Empresa activa"],
  searchCompany: ["Cercar empresa", "Buscar empresa"],
  connectionBc: ["Connexió Business Central", "Conexión Business Central"],
  memoriaDesc: ["Memòria abreujada (805-B3): dades de BC calculades i camps per completar a mà.", "Memoria abreviada (805-B3): datos de BC calculados y campos para completar a mano."],
  balancDesc: ["Balanç abreujat (805-B2) calculat a partir de la comptabilitat de BC.", "Balance abreviado (805-B2) calculado a partir de la contabilidad de BC."],
  pigDesc: ["Compte de pèrdues i guanys abreujat (805-B1) calculat a partir de BC.", "Cuenta de pérdidas y ganancias abreviada (805-B1) calculada a partir de BC."],
  empresaDesc: ["Tria l’empresa de Business Central amb què vols treballar.", "Elige la empresa de Business Central con la que quieres trabajar."],
  setupDesc: ["Credencials de connexió amb el Business Central del client.", "Credenciales de conexión con el Business Central del cliente."],
  language: ["Idioma", "Idioma"],
  // Editor
  annualAccounts: ["Comptes anuals abreujats", "Cuentas anuales abreviadas"],
  fiscalYear: ["Exercici", "Ejercicio"],
  comparative: ["comparatiu", "comparativo"],
  bcData: ["Dades de BC del", "Datos de BC del"],
  refresh: ["Actualitzar", "Actualizar"],
  exportPdf: ["PDF", "PDF"],
  exportPdfAll: ["PDF complet (B1+B2+B3)", "PDF completo (B1+B2+B3)"],
  exportXml: ["XML e-tràmits", "XML e-tràmits"],
  exportTitle: ["Descarrega el document amb les dades actuals", "Descarga el documento con los datos actuales"],
  refreshing: ["Actualitzant…", "Actualizando…"],
  refreshTitle: ["Torna a descarregar la comptabilitat de Business Central", "Vuelve a descargar la contabilidad de Business Central"],
  autosave: ["Els canvis es desen automàticament", "Los cambios se guardan automáticamente"],
  saving: ["Desant…", "Guardando…"],
  saved: ["✓ Desat", "✓ Guardado"],
  saveError: ["Error en desar", "Error al guardar"],
  legendBc: ["Calculat de BC (clic per ajustar)", "Calculado de BC (clic para ajustar)"],
  legendAdjusted: ["Ajustat a mà", "Ajustado a mano"],
  legendManual: ["Manual", "Manual"],
  // Modo «origen de les dades»
  infoMode: ["Origen de les dades", "Origen de los datos"],
  infoModeTitle: ["Activa-ho i passa el ratolí per sobre d’una cel·la o d’un camp per veure d’on surt el valor", "Actívalo y pasa el ratón por encima de una celda o de un campo para ver de dónde sale el valor"],
  infoHint: ["Passa el ratolí per sobre d’una cel·la o d’un camp per veure d’on surten les dades.", "Pasa el ratón por encima de una celda o de un campo para ver de dónde salen los datos."],
  infoLedger: ["Business Central · Comptabilitat (Moviments comptabilitat / G/L Entries)", "Business Central · Contabilidad (Movimientos contabilidad / G/L Entries)"],
  infoCompanyPage: ["Business Central · pàgina Informació empresa (Company Information)", "Business Central · página Información empresa (Company Information)"],
  infoField: ["Camp", "Campo"],
  infoCalc: ["Càlcul", "Cálculo"],
  infoSumRows: ["Calculat a l’app: suma de", "Calculado en la app: suma de"],
  infoSumCols: ["Calculat a l’app: suma de les columnes", "Calculado en la app: suma de las columnas"],
  infoTotal: ["Calculat a l’app: suma de les files de la taula", "Calculado en la app: suma de las filas de la tabla"],
  infoFormula: ["Calculat a l’app a partir de", "Calculado en la app a partir de"],
  infoDerive: ["Calculat a l’app: suma, cel·la a cel·la, de les taules", "Calculado en la app: suma, celda a celda, de las tablas"],
  infoManual: ["Camp manual: no ve de Business Central", "Campo manual: no viene de Business Central"],
  infoAdjusted: ["Ajustat a mà. Valor de Business Central", "Ajustado a mano. Valor de Business Central"],
  infoEdited: ["Editat a mà. Valor de Business Central", "Editado a mano. Valor de Business Central"],
  infoEmpty: ["(buit)", "(vacío)"],
  viewAll: ["Tota la memòria", "Toda la memoria"],
  viewInputs: ["Només camps per omplir", "Solo campos a rellenar"],
  viewInputsTitle: ["Notes 1 i 2 senceres i, de la resta, només preguntes Sí/No i caixes d’observacions", "Notas 1 y 2 completas y, del resto, solo preguntas Sí/No y cajas de observaciones"],
  pendingYesNo: ["{n} Sí/No pendents", "{n} Sí/No pendientes"],
  allAnswered: ["✓ Tots els Sí/No contestats", "✓ Todos los Sí/No contestados"],
  pendingInNote: ["Té preguntes Sí/No pendents", "Tiene preguntas Sí/No pendientes"],
  addRow: ["+ Afegir fila", "+ Añadir fila"],
  removeRow: ["Eliminar fila", "Eliminar fila"],
  description: ["Descripció…", "Descripción…"],
  yes: ["Sí", "Sí"],
  no: ["No", "No"],
  origin: ["Origen", "Origen"],
  computedValue: ["Valor calculat", "Valor calculado"],
  resetToBc: ["Tornar al valor calculat de BC", "Volver al valor calculado de BC"],
  accounts: ["Comptes", "Cuentas"],
  notes: ["Notes", "Notas"],
  note: ["Nota", "Nota"],
  abbreviated: ["Abreujat", "Abreviado"],
  loadingReport: ["Carregant la comptabilitat i calculant…", "Cargando la contabilidad y calculando…"],
  selectCompanyFirst: ["Selecciona primer una empresa a", "Selecciona primero una empresa en"],
  invalidYear: ["Exercici no vàlid.", "Ejercicio no válido."],
  // Empresa / Setup
  companyTitle: ["Empresa", "Empresa"],
  environment: ["Entorn", "Entorno"],
  noConnection: ["Encara no hi ha connexió amb Business Central.", "Todavía no hay conexión con Business Central."],
  configureInSetup: ["Configura-la a Setup", "Configúrala en Setup"],
  reviewConnection: ["Revisar la connexió", "Revisar la conexión"],
  loadingCompanies: ["Carregant empreses…", "Cargando empresas…"],
  searchCompanies: ["Cercar entre {n} empreses…", "Buscar entre {n} empresas…"],
  selected: ["seleccionada", "seleccionada"],
  noResults: ["Cap empresa coincideix amb la cerca.", "Ninguna empresa coincide con la búsqueda."],
  current: ["Actual", "Actual"],
  openBalanc: ["Obrir el balanç", "Abrir el balance"],
  connected: ["✅ Connectat a Business Central", "✅ Conectado a Business Central"],
  disconnect: ["Desconnectar", "Desconectar"],
  newConnection: ["Nova connexió a Business Central", "Nueva conexión a Business Central"],
  loadingConnection: ["Carregant connexió…", "Cargando conexión…"],
  chooseCompany: ["Triar empresa →", "Elegir empresa →"],
} as const;

export type TKey = keyof typeof DICT;

export function t(lang: Lang, key: TKey, vars?: Record<string, string | number>): string {
  let s: string = DICT[key][lang === "es" ? 1 : 0];
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, String(v));
  return s;
}

/** Ejercicio por defecto: el año en curso. */
export const defaultYear = () => new Date().getFullYear();
