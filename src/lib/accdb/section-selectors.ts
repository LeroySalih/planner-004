// The parts of a database report an evidence source can ask for. Shared by
// describe.ts and the evidence spec; no imports, so the lesson editor can load
// it in the browser.

// "records" is every table's records, "records:OWNERS" one table's.
// "queries" is the list of saved queries and every query's design;
// "query:MICROCHIP REMINDER" is one query's design (a name is required).
// "objects" is the list of forms and reports and every one's design;
// "forms" / "reports" every form's / report's design; "form:APPOINTMENT FORM"
// and "report:UNPAID TREATMENTS REPORT" one's (a name is required).
export const DATABASE_SECTION_KEYS = Object.freeze([
  "tables",
  "fields",
  "relationships",
  "lookups",
  "table-sort",
  "records",
  "changes",
  "queries",
  "query",
  "objects",
  "forms",
  "form",
  "reports",
  "report",
  "warnings",
] as const)

export type DatabaseSectionKey = (typeof DATABASE_SECTION_KEYS)[number]

/**
 * At most this many form:NAME / report:NAME selectors per evidence source:
 * each design is up to 10 000 characters (DESIGN_TEXT_MAX_CHARS) and one
 * question's designs stop at 30 000 (DESIGNS_SHOWN_MAX_CHARS).
 */
export const MAX_NAMED_DESIGNS_PER_SOURCE = 3

/** The keys that need a name: one query, form or report. */
export const NAME_ONLY_DATABASE_KEYS: ReadonlySet<DatabaseSectionKey> = new Set(["query", "form", "report"])

/**
 * What a source with no sections gets: everything but the records, the
 * single query, form and report keys, and "forms" and "reports" ("queries"
 * and "objects" already give every query's, form's and report's design).
 */
export const DEFAULT_DATABASE_SECTIONS: readonly DatabaseSectionKey[] = Object.freeze(
  DATABASE_SECTION_KEYS.filter(
    (key) => key !== "records" && key !== "forms" && key !== "reports" && !NAME_ONLY_DATABASE_KEYS.has(key),
  ),
)

/** A parsed selector. `name` is a table (records), a query, a form or a report, else null. */
export type DatabaseSectionSelector = {
  key: DatabaseSectionKey
  name: string | null
}

const NAMED_KEYS: ReadonlySet<string> = new Set(["records", "query", "form", "report"])
const MAX_NAME_LENGTH = 64

/**
 * "Query: MICROCHIP REMINDER" -> { key: "query", name: "MICROCHIP REMINDER" }.
 * The key is lower-cased, the name trimmed and its case kept. Only records,
 * query, form and report take a name; query, form and report need one. Null
 * for anything else.
 */
export function parseDatabaseSection(text: string): DatabaseSectionSelector | null {
  const colon = text.indexOf(":")
  const key = (colon === -1 ? text : text.slice(0, colon)).trim().toLowerCase()
  if (!(DATABASE_SECTION_KEYS as readonly string[]).includes(key)) return null
  if (colon === -1) {
    return NAME_ONLY_DATABASE_KEYS.has(key as DatabaseSectionKey) ? null : { key: key as DatabaseSectionKey, name: null }
  }
  if (!NAMED_KEYS.has(key)) return null
  const name = text.slice(colon + 1).trim()
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) return null
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return null
  return { key: key as DatabaseSectionKey, name }
}

/** The canonical selector text: "tables", "records:OWNERS", "query:MICROCHIP REMINDER", "form:APPOINTMENT FORM". */
export function formatDatabaseSection(selector: DatabaseSectionSelector): string {
  return selector.name === null ? selector.key : `${selector.key}:${selector.name}`
}

/** How names are compared: Access names ignore case, so NFKC, upper case, single spaces. */
export function databaseNameKey(name: string): string {
  return name.normalize("NFKC").toUpperCase().replace(/\s+/g, " ").trim()
}

export function isDatabaseSectionSelector(selector: string): boolean {
  return parseDatabaseSection(selector) !== null
}
