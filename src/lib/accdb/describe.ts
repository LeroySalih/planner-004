// The database reader's snapshot (and its changes from the starting
// database) in plain English, for an AI marker or a teacher. Facts only: it
// never says whether a mark is earned. Pure, so it can run anywhere.

import { describeFormOrReport, designSummary } from "./design/describe-design"
import { describeLookup, isRequired, type DatabaseChanges, type DatabaseRow, type DatabaseSort } from "./diff"
import {
  databaseNameKey,
  DEFAULT_DATABASE_SECTIONS,
  formatDatabaseSection,
  parseDatabaseSection,
  type DatabaseSectionSelector,
} from "./section-selectors"
import type { DatabaseField, DatabaseFormOrReport, DatabaseQuery, DatabaseSnapshot } from "./types"

/** At most this many records are written per table (and per list of changed records). */
export const RECORDS_SHOWN_MAX = 200

/**
 * Form and report designs given to one question stop after this many
 * characters in all, named ones first (see capDesigns); the rest are a line
 * each that tells the marker the design is not given.
 */
export const DESIGNS_SHOWN_MAX_CHARS = 30_000

export type DatabaseReport = {
  snapshot: DatabaseSnapshot
  // Null when there is no starting database, or it could not be read.
  changes: DatabaseChanges | null
  startingDatabase: { fileName: string } | null
}

// One section of the description. `selector` is the section's own selector
// ("tables", "records:OWNERS", "query:UNPAID TREATMENTS", "form:APPOINTMENT
// FORM"); `text` starts with the title line. `absent` is set only on the
// block filterDatabaseSections writes for a named table, query, form or
// report the database does not have.
export type DatabaseSection = {
  selector: string
  title: string
  text: string
  absent?: { kind: "table" | "query" | "form" | "report"; name: string }
}

type NamedKey = "records" | "query" | "form" | "report"

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
]

/** "<#1/1/2020#" -> "<#1/1/2020# (1 January 2020)": Access writes criteria dates month first. */
export function withDatesInWords(criteria: string): string {
  return criteria.replace(/#(\d{1,2})\/(\d{1,2})\/(\d{4})#/g, (match, m: string, d: string, y: string) => {
    const month = Number(m)
    const day = Number(d)
    if (month < 1 || month > 12 || day < 1 || day > 31) return match
    return `${match} (${day} ${MONTHS[month - 1]} ${y})`
  })
}

function byName<T extends { name: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const ka = databaseNameKey(a.name)
    const kb = databaseNameKey(b.name)
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`
}

function quote(text: string) {
  return `"${text}"`
}

function record(row: DatabaseRow): string {
  return Object.entries(row).map(([field, value]) => `${field} ${value === null || value === "" ? "(blank)" : value}`).join(", ")
}

function sort(s: DatabaseSort | null): string {
  if (!s) return "no saved sort"
  const on = s.orderByOn === null ? "on/off not stored" : s.orderByOn ? "on" : "off"
  return `${s.orderBy} (${on})`
}

function field(f: DatabaseField): string {
  const parts = [`${f.type}${f.size !== null ? `, size ${f.size}` : ""}`]
  if (isRequired(f)) parts.push("required")
  if (f.format !== null) parts.push(`format ${f.format}`)
  if (f.inputMask !== null) parts.push(`input mask ${f.inputMask}`)
  if (f.defaultValue !== null) parts.push(`default value ${f.defaultValue}`)
  if (f.validationRule !== null) parts.push(`validation rule ${f.validationRule}`)
  if (f.validationText !== null) parts.push(`validation text ${quote(f.validationText)}`)
  if (f.caption !== null) parts.push(`caption ${quote(f.caption)}`)
  if (f.lookup) parts.push("lookup (see LOOKUPS)")
  return `${f.name}: ${parts.join("; ")}`
}

function joinKind(kind: DatabaseQuery["joins"][number]["kind"]) {
  return kind === "unknown" ? "join of unknown type" : `${kind} join`
}

function queryLines(q: DatabaseQuery): string[] {
  const lines = [`QUERY ${quote(q.name)} (${q.type === "select" ? "select query" : "not a select query"})`]
  lines.push(`  Tables: ${q.tables.length ? q.tables.map((t) => (t.alias ? `${t.name} AS ${t.alias}` : t.name)).join(", ") : "none"}`)
  lines.push(q.joins.length ? "  Joins:" : "  Joins: none")
  for (const j of q.joins) lines.push(`    ${j.left} ${joinKind(j.kind)} ${j.right} on ${j.on}`)
  lines.push(`  Fields shown, in order: ${q.outputs.length ? q.outputs.map((o) => (o.alias ? `${o.expression} AS ${o.alias}` : o.expression)).join(", ") : "none"}`)
  lines.push(`  Used for criteria or sort but not shown: ${q.hiddenFields.length ? q.hiddenFields.join(", ") : "none"}`)
  lines.push(`  Criteria (as Access stores them; dates are month/day/year): ${q.where ? withDatesInWords(q.where) : "none"}`)
  if (q.groupBy.length) lines.push(`  Grouped by: ${q.groupBy.join(", ")}`)
  if (q.having) lines.push(`  Group criteria (HAVING): ${withDatesInWords(q.having)}`)
  lines.push(`  Sort: ${q.orderBy.length ? q.orderBy.map((o) => `${o.expression} ${o.descending ? "descending" : "ascending"}`).join(", ") : "none"}`)
  lines.push(`  SQL: ${q.sql ?? "not read"}`)
  if (q.joins.length && q.sql) lines.push("  (Access's SQL text here leaves out the joins; they are listed above.)")
  return lines
}

function objectList(kind: "form" | "report", items: DatabaseFormOrReport[]) {
  if (items.length === 0) return "none"
  return byName(items).map((o) => designSummary(kind, o)).join("; ")
}

function recordsList(out: string[], indent: string, rows: DatabaseRow[]) {
  for (const row of rows.slice(0, RECORDS_SHOWN_MAX)) out.push(`${indent}${record(row)}`)
  if (rows.length > RECORDS_SHOWN_MAX) out.push(`${indent}(${RECORDS_SHOWN_MAX} of ${rows.length} shown)`)
}

function rowsChanged(out: string[], table: string, verb: string, rows: DatabaseRow[]) {
  if (rows.length === 0) return
  if (rows.length === 1) {
    out.push(`  ${table}: 1 record ${verb}: ${record(rows[0])}.`)
    return
  }
  out.push(`  ${table}: ${rows.length} records ${verb}:`)
  recordsList(out, "    ", rows)
}

function changeLines(report: DatabaseReport): string[] {
  const c = report.changes
  if (!c) {
    if (!report.startingDatabase) return ["  No starting database is set for this activity, so changes cannot be listed."]
    return [`  The starting database ${quote(report.startingDatabase.fileName)} could not be read, so changes cannot be listed.`]
  }
  const out: string[] = []
  const list = (label: string, names: string[]) => {
    if (names.length) out.push(`  ${label}: ${names.join(", ")}`)
  }
  list("Tables added", c.tablesAdded)
  list("Tables removed", c.tablesRemoved)
  for (const f of c.fieldsAdded) out.push(`  ${f.table}: field ${f.field} added (${f.type}${f.size !== null ? `, size ${f.size}` : ""})`)
  for (const f of c.fieldsRemoved) out.push(`  ${f.table}: field ${f.field} removed`)
  for (const f of c.fieldChanges) {
    if (f.what === "required") out.push(`  ${f.table}: field ${f.field} ${f.to === "Yes" ? "is now required" : "is no longer required"}`)
    else out.push(`  ${f.table}: field ${f.field} ${f.what} changed from ${f.from ?? "none"} to ${f.to ?? "none"}`)
  }
  for (const r of c.records) {
    if (r.keyField === null) {
      out.push(`  ${r.table}: records not compared, because the table no longer has the starting table's first field`)
      continue
    }
    rowsChanged(out, r.table, "added", r.added)
    rowsChanged(out, r.table, "removed", r.removed)
    if (r.changed.length) {
      out.push(`  ${r.table}: ${plural(r.changed.length, "record")} changed:`)
      for (const row of r.changed.slice(0, RECORDS_SHOWN_MAX)) {
        out.push(`    ${r.keyField} ${row.key ?? "(blank)"}: ${row.fields.map((f) => `${f.field} ${f.from ?? "(blank)"} → ${f.to ?? "(blank)"}`).join(", ")}`)
      }
      if (r.changed.length > RECORDS_SHOWN_MAX) out.push(`    (${RECORDS_SHOWN_MAX} of ${r.changed.length} shown)`)
    }
    if (r.partial) out.push(`  ${r.table}: only the records DINO reads were compared; the table holds more`)
  }
  for (const s of c.sortChanges) {
    if (!s.from) out.push(`  ${s.table}: sort set to ${sort(s.to)}`)
    else if (!s.to) out.push(`  ${s.table}: sort removed (was ${sort(s.from)})`)
    else out.push(`  ${s.table}: sort changed from ${sort(s.from)} to ${sort(s.to)}`)
  }
  list("Queries added", c.queriesAdded)
  list("Queries removed", c.queriesRemoved)
  list("Queries changed", c.queriesChanged)
  list("Forms added", c.formsAdded)
  list("Forms removed", c.formsRemoved)
  list("Reports added", c.reportsAdded)
  list("Reports removed", c.reportsRemoved)
  const enforced = (value: boolean | null) => (value === null ? "enforcement not known" : value ? "enforced" : "not enforced")
  for (const r of c.relationshipsAdded) out.push(`  Relationship added: ${r.join} (${enforced(r.enforced)})`)
  for (const r of c.relationshipsRemoved) out.push(`  Relationship removed: ${r.join}`)
  for (const r of c.relationshipsChanged) out.push(`  Relationship ${r.join}: referential integrity changed from ${enforced(r.from)} to ${enforced(r.to)}`)
  if (out.length === 0) out.push("  No changes.")
  else out.push("  (Records are matched by each table's first field.)")
  return out
}

/**
 * The description section by section. Selectors, in order: "tables",
 * "fields", "relationships", "lookups", "table-sort", "records:<TABLE>" per
 * table, "changes", "queries", "query:<NAME>" per query, "objects",
 * "form:<NAME>" per form, "report:<NAME>" per report, and "warnings" (only
 * when there are any).
 */
export function describeDatabaseSections(report: DatabaseReport): DatabaseSection[] {
  const sections: { selector: string; title: string; lines: string[] }[] = []
  let out: string[] = []
  const start = (selector: string, title: string) => {
    out = [title]
    sections.push({ selector, title, lines: out })
  }
  const s = report.snapshot
  const tables = byName(s.tables)
  const queries = byName(s.queries)

  start("tables", `TABLES (Access database, ${s.version})`)
  for (const t of tables) out.push(`  ${t.name}: ${plural(t.fields.length, "field")}, ${plural(t.rowCount, "record")}`)
  if (tables.length === 0) out.push("  none")

  start("fields", "FIELDS (in design order)")
  for (const t of tables) {
    out.push(`  ${t.name}`)
    for (const f of t.fields) out.push(`    ${field(f)}`)
  }

  start("relationships", "RELATIONSHIPS (referential integrity as stored in the relationship's flags)")
  for (const r of byName(s.relationships)) {
    const side = (table: string, fields: string[]) => `${table}.${fields.map((f) => `[${f}]`).join(" + ")}`
    const ri = r.enforced === null ? "referential integrity not known" : r.enforced ? "referential integrity enforced" : "referential integrity NOT enforced"
    const cascade = (value: boolean | null) => (value === null ? "not known" : value ? "on" : "off")
    out.push(`  ${r.name}: ${side(r.referencedTable, r.referencedFields)} (primary table) to ${side(r.table, r.fields)} (related table); ${ri}; cascade update ${cascade(r.cascadeUpdate)}; cascade delete ${cascade(r.cascadeDelete)}`)
  }
  if (s.relationships.length === 0) out.push("  none")

  start("lookups", "LOOKUPS")
  let lookups = 0
  for (const t of tables) {
    for (const f of t.fields) {
      if (!f.lookup) continue
      lookups += 1
      out.push(`  ${t.name}.${f.name}: ${describeLookup(f.lookup)}`)
    }
  }
  if (lookups === 0) out.push("  none")

  start("table-sort", "TABLE SORT (each table's saved sort; ascending unless DESC is written)")
  for (const t of tables) {
    const saved = t.sort.orderBy ? sort({ orderBy: t.sort.orderBy, orderByOn: t.sort.orderByOn }) : "no saved sort"
    out.push(`  ${t.name}: ${saved}${t.filter ? `; saved filter ${t.filter}` : ""}`)
  }

  for (const t of tables) {
    const count = t.rowCount > RECORDS_SHOWN_MAX ? `${RECORDS_SHOWN_MAX} of ${t.rowCount} shown` : plural(t.rowCount, "record")
    start(`records:${t.name}`, `RECORDS IN ${t.name} (${count}, in the order stored in the file; dates are day-month-year)`)
    for (const row of t.rows.slice(0, RECORDS_SHOWN_MAX)) out.push(`  ${record(row)}`)
    if (t.rows.length === 0) out.push("  none")
  }

  start("changes", report.startingDatabase ? `CHANGES (compared with the starting database ${quote(report.startingDatabase.fileName)})` : "CHANGES")
  out.push(...changeLines(report))

  start("queries", `SAVED QUERIES: ${queries.length ? `${queries.length} (${queries.map((q) => q.name).join(", ")})` : "none"}`)
  for (const q of queries) {
    const [title, ...lines] = queryLines(q)
    start(`query:${q.name}`, title)
    out.push(...lines)
  }

  start("objects", "FORMS AND REPORTS")
  out.push(`  Forms: ${objectList("form", s.forms)}`)
  out.push(`  Reports: ${objectList("report", s.reports)}`)
  if (s.forms.length + s.reports.length > 0) {
    out.push("  Each one's design, read from the file, is under its own FORM or REPORT heading.")
  }
  for (const [kind, items] of [["form", s.forms], ["report", s.reports]] as const) {
    for (const object of byName(items)) {
      const { title, lines } = describeFormOrReport(kind, object)
      start(`${kind}:${object.name}`, title)
      out.push(...lines)
    }
  }

  if (s.warnings.length) {
    start("warnings", "WARNINGS")
    for (const w of s.warnings) out.push(`  ${w}`)
  }
  return sections.map((section) => ({ selector: section.selector, title: section.title, text: section.lines.join("\n") }))
}

/** The whole description, every section joined by a blank line: for the teacher and MCP. */
export function describeDatabase(report: DatabaseReport): string {
  return describeDatabaseSections(report).map((section) => section.text).join("\n\n")
}

function sectionName(section: DatabaseSection, key: NamedKey): string | null {
  return section.selector.startsWith(`${key}:`) ? section.selector.slice(key.length + 1) : null
}

function isDesign(section: DatabaseSection) {
  return sectionName(section, "form") !== null || sectionName(section, "report") !== null
}

function selects(selector: DatabaseSectionSelector, section: DatabaseSection): boolean {
  if (selector.key === "records" || selector.key === "query" || selector.key === "form" || selector.key === "report") {
    const name = sectionName(section, selector.key)
    if (name === null) return false
    return selector.name === null || databaseNameKey(name) === databaseNameKey(selector.name)
  }
  if (selector.key === "queries") return section.selector === "queries" || sectionName(section, "query") !== null
  if (selector.key === "forms") return sectionName(section, "form") !== null
  if (selector.key === "reports") return sectionName(section, "report") !== null
  if (selector.key === "objects") return section.selector === "objects" || isDesign(section)
  return section.selector === selector.key
}

const ABSENT: Record<NamedKey, { kind: "table" | "query" | "form" | "report"; what: string; plural: string }> = {
  records: { kind: "table", what: "table", plural: "tables" },
  query: { kind: "query", what: "saved query", plural: "saved queries" },
  form: { kind: "form", what: "form", plural: "forms" },
  report: { kind: "report", what: "report", plural: "reports" },
}

function absentBlock(sections: DatabaseSection[], selector: DatabaseSectionSelector): DatabaseSection {
  const name = selector.name ?? ""
  const key = selector.key as NamedKey
  const { kind, what, plural: many } = ABSENT[key]
  const existing = sections.map((s) => sectionName(s, key)).filter((n): n is string => n !== null)
  const title = kind === "table" ? `RECORDS IN ${name}: no such table` : `${kind.toUpperCase()} ${quote(name)}: not in this database`
  const text = `There is no ${what} called ${name} in this database. ${existing.length ? `Its ${many} are: ${existing.join(", ")}.` : `It has no ${many}.`}`
  return { selector: formatDatabaseSection(selector), title, text: `${title}\n  ${text}`, absent: { kind, name } }
}

/**
 * Form and report designs stop after DESIGNS_SHOWN_MAX_CHARS in all, so a
 * question's database text stays well within the marker's limit
 * (MARK_MAX_TEXT_CHARS, 60 000). Designs a question names (form:NAME,
 * report:NAME) are given first, in description order, then those a broad
 * selector ("objects", "forms", "reports", the defaults) picked. Each one
 * past the budget becomes its title and a line telling the marker it is not
 * given, so it is never marked as missing.
 */
function capDesigns(found: DatabaseSection[], named: (section: DatabaseSection) => boolean): DatabaseSection[] {
  const kept = new Set<DatabaseSection>()
  let used = 0
  for (const section of [...found.filter(named), ...found.filter((s) => !named(s))]) {
    if (!isDesign(section)) continue
    if (used + section.text.length > DESIGNS_SHOWN_MAX_CHARS) continue
    used += section.text.length
    kept.add(section)
  }
  return found.map((section) => {
    if (!isDesign(section) || kept.has(section)) return section
    const what = sectionName(section, "form") !== null ? "form" : "report"
    const text = `${section.title}\n  This ${what} exists, but its design is not given for this part (DINO's length limit for form and report designs). Do not mark it as missing or wrong because of that: judge it only from other evidence given for this part, such as screenshots.`
    return { ...section, text }
  })
}

/**
 * The sections the selectors name, in description order (never repeated),
 * then a block of its own for each named table, query, form or report the
 * database does not have (marked `absent`). No selectors means
 * DEFAULT_DATABASE_SECTIONS. Selectors that do not parse select nothing.
 */
export function filterDatabaseSections(
  sections: DatabaseSection[],
  selectors?: readonly string[] | null,
): DatabaseSection[] {
  const chosen = (selectors && selectors.length > 0 ? selectors : DEFAULT_DATABASE_SECTIONS)
    .map((text) => parseDatabaseSection(text))
    .filter((selector): selector is DatabaseSectionSelector => selector !== null)
  const found = capDesigns(
    sections.filter((section) => chosen.some((selector) => selects(selector, section))),
    (section) => chosen.some((selector) => selector.name !== null && selects(selector, section)),
  )
  const missing = new Map<string, DatabaseSection>()
  for (const selector of chosen) {
    if (selector.name === null || sections.some((section) => selects(selector, section))) continue
    const key = `${selector.key}:${databaseNameKey(selector.name)}`
    if (!missing.has(key)) missing.set(key, absentBlock(sections, selector))
  }
  return [...found, ...missing.values()]
}

/**
 * One selector's sections. A named table, query, form or report the database
 * does not have gives the single `absent` block; a selector that does not
 * parse gives nothing.
 */
export function findDatabaseSection(sections: DatabaseSection[], selector: string): DatabaseSection[] {
  if (!parseDatabaseSection(selector)) return []
  return filterDatabaseSections(sections, [selector])
}
