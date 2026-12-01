// What the Access database reader (read.ts) reports about one .accdb file.
// Every value is as Access stores it, except: record dates are DD-MM-YYYY
// (with a time only when it is not midnight), Yes/No fields read "Yes"/"No",
// and numbers are written without trailing zeros (450.0000 reads "450").

export type DatabaseLookup = {
  rowSourceType: string | null
  rowSource: string | null
  limitToList: boolean | null
  boundColumn: number | null
  columnCount: number | null
  // "Combo Box", "List Box", "Text Box", "Check Box", or Access's own number.
  displayControl: string | null
}

export type DatabaseField = {
  name: string
  // mdb-schema's type without the size: "Text", "Long Integer", "DateTime",
  // "Currency", "Boolean", …
  type: string
  // A Text field's size; null for every other type.
  size: number | null
  // The field's Required property when Access stored one, else null.
  required: boolean | null
  notNull: boolean
  validationRule: string | null
  validationText: string | null
  defaultValue: string | null
  inputMask: string | null
  format: string | null
  caption: string | null
  lookup: DatabaseLookup | null
}

export type DatabaseTable = {
  name: string
  fields: DatabaseField[]
  // The table's saved sort, e.g. "[OWNERS].[SURNAME]".
  sort: { orderBy: string | null; orderByOn: boolean | null }
  filter: string | null
  rowCount: number
  // At most MAX_ROWS_PER_TABLE rows, keyed by field name, in field order.
  rows: Array<Record<string, string | null>>
  rowsTruncated: boolean
}

export type DatabaseRelationship = {
  name: string
  // The related (many) side.
  table: string
  fields: string[]
  // The primary (one) side.
  referencedTable: string
  referencedFields: string[]
  enforced: boolean | null
  cascadeUpdate: boolean | null
  cascadeDelete: boolean | null
  grbit: number | null
}

export type DatabaseQuery = {
  name: string
  type: "select" | "other"
  // mdb-queries' SQL text. It leaves out the joins; `joins` has them.
  sql: string | null
  tables: Array<{ name: string; alias: string | null }>
  joins: Array<{ left: string; right: string; on: string; kind: "inner" | "left" | "right" | "unknown" }>
  outputs: Array<{ expression: string; alias: string | null }>
  // Fields used in WHERE or ORDER BY that no output shows, as Table.[Field].
  hiddenFields: string[]
  where: string | null
  groupBy: string[]
  having: string | null
  orderBy: Array<{ expression: string; descending: boolean }>
}

export type DatabaseFormOrReport = {
  name: string
  // The tables of the object's hidden record source query (~sq_f… / ~sq_r…),
  // or null when there is none to read.
  baseTables: string[] | null
  // The design read from the object's Blob in MSysAccessStorage
  // (src/lib/accdb/design/), or null when it could not be found.
  design?: FormOrReportDesign | null
}

// A property as Access stores it: text, a number, a Yes/No, or a Yes/No
// stored without a value (set to the value that is not its default).
export type DesignValue = string | number | boolean | { notDefault: true }

// Properties by their SaveAsText name (jetdb's names), only those DINO
// reports; Access stores a property only when it is not Access's default.
// "EmbeddedMacro": true is DINO's own: the object or control stores an
// embedded macro on one of its events (which event is not decoded).
export type DesignProperties = Record<string, DesignValue>

export type DesignControl = {
  name: string
  // jetdb's name of the type ("Label", "TextBox", "EmptyCell" …) or "0x1B7F".
  type: string
  // TypeInfo's type code when it names the control, else the Blob's type.
  typeCode: number
  // The type of the Blob (Access's acControlType: 100 a label, 109 a text
  // box …); 0 when the Blob did not read as a tree.
  blobType: number
  // The control this one is in (a text box's attached label, a tab page's
  // controls); null for a control placed directly in its section.
  parent: string | null
  properties: DesignProperties
}

export type DesignSection = DesignControl & { controls: DesignControl[] }

// A report's sort or group level ("BreakLevel" in SaveAsText), in order.
export type DesignSortLevel = {
  controlSource: string | null
  // true: the descending flag (0x00AE, no value) is stored; false: no such
  // flag, so ascending; null: 0x00AE stored in another form, order not read.
  descending: boolean | null
  // IDs of the level's other stored settings (group on, keep together …),
  // which DINO does not decode, as "0x0000".
  unread: string[]
}

export type FormOrReportDesign = {
  // "partly-read": the Blob did not read as a tree, so each control's
  // properties before its name (position, size, fonts …) and the sort levels
  // are missing; "not-read": nothing could be read (see warnings).
  status: "read" | "partly-read" | "not-read"
  properties: DesignProperties
  // In Blob order: each section with its controls in Blob order.
  sections: DesignSection[]
  // The object's own default settings per control type (Blob type in hex,
  // "0x64" a label): what a control of that type takes when it does not store
  // a property itself.
  controlDefaults: Record<string, DesignProperties>
  // Reports only; null for a form, or when the levels could not be read.
  sortLevels: DesignSortLevel[] | null
  // From the printer settings (PrtDevMode, PrtMip) when stored.
  page: {
    orientation: "portrait" | "landscape" | null
    paperSize: string | null
    // In twips.
    margins: { left: number; top: number; right: number; bottom: number } | null
  } | null
  warnings: string[]
}

export type DatabaseSnapshot = {
  // mdb-ver's answer, e.g. "ACE14".
  version: string
  tables: DatabaseTable[]
  relationships: DatabaseRelationship[]
  // User queries only: no name starting with "~".
  queries: DatabaseQuery[]
  forms: DatabaseFormOrReport[]
  reports: DatabaseFormOrReport[]
  warnings: string[]
}
