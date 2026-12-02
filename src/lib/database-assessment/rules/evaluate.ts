// Evaluates one question's rules (schema.ts) on a pupil's database. Pure: the
// snapshot (src/lib/accdb/read.ts), its diff against the starting database
// (diff.ts) and an injected query runner are all it reads.
//
// Each point is pass, fail or undecided, with a short factual reason for the
// teacher. A point is undecided, never guessed, when a value it needs is not
// stored and not known ("not set"), a design was not read, the query runner
// refuses, the diff is missing, or an estimate (layout, position, text fit,
// colour class) is near its limit. The caller sends the question to the AI
// marker when any point is undecided.
//
// Values not stored on a control take its object's own default (~) or
// Access's default (*), as the database report gives them (teacher decision:
// estimated checks and Access defaults are accepted).

import type { DatabaseChanges } from "@/lib/accdb/diff"
import { isRequired } from "@/lib/accdb/diff"
import {
  ACCESS_DEFAULTS,
  BORDER_STYLES,
  BOUND_KINDS,
  BUTTON,
  CHECK_BOX,
  COMBO_BOX,
  colourInfo,
  DARK_LIGHTNESS,
  EMPTY_CELL,
  fontFamilyClass,
  FORM_VIEWS,
  IMAGE,
  kindOf,
  LABEL,
  LINE,
  LIST_BOX,
  OPTION_BUTTON,
  PALE_LIGHTNESS,
  RECTANGLE,
  REPORT_VIEWS,
  resolver,
  SUBFORM,
  TEXT_ALIGN,
  TEXT_BOX,
  TOGGLE,
  yes,
} from "@/lib/accdb/design/describe-design"
import type { QueryRunResult } from "@/lib/accdb/query-runner"
import { databaseNameKey } from "@/lib/accdb/section-selectors"
import type {
  DatabaseFormOrReport,
  DatabaseQuery,
  DatabaseSnapshot,
  DatabaseTable,
  DesignControl,
  DesignSection,
  DesignValue,
  FormOrReportDesign,
} from "@/lib/accdb/types"

import { atomText, compareLiterals, type CriteriaAtom, fieldPart, queryCriteriaRows } from "./criteria"
import { fuzzyContains, fuzzyEquals, fuzzyWords } from "./fuzzy"
import type {
  ColourMatch,
  Condition,
  ControlExpect,
  ControlSelector,
  ControlType,
  Measure,
  QuestionRules,
  RowMatch,
  RuleCheck,
  SectionName,
  SortKey,
  ValueMatch,
} from "./schema"
import { type Cell, matchCell, matchLiteral, valueMatchText } from "./values"

export type { QueryRunResult }

export type RuleStatus = "pass" | "fail" | "undecided"

export type RuleInput = {
  snapshot: DatabaseSnapshot
  // The pupil's database diffed against the starting database; null when
  // there is none (checks that need it are undecided).
  changes?: DatabaseChanges | null
  // For section_text's contains_pupil_name only.
  pupilName?: string | null
  // Every object name the activity's rules use (ruleObjectNames over all its
  // questions). An added object with another of these names, or a near
  // spelling of one, belongs to that task and never stands in for a missing one.
  ruleNames?: readonly string[]
}

export type RuleDeps = {
  // Runs a saved query by name on the snapshot's records (src/lib/accdb/query-runner.ts).
  runQuery?: (snapshot: DatabaseSnapshot, queryName: string) => QueryRunResult | Promise<QueryRunResult>
}

export type PointResult = {
  id: string
  marks: number
  status: RuleStatus
  // marks when passed, else 0 (also 0 while undecided).
  awarded: number
  // Teacher-facing evidence.
  reason: string
  // The pupil's comments, only when the point failed.
  why_not_awarded: string | null
  how_to_improve: string | null
}

export type QuestionRulesResult = {
  points: PointResult[]
  total: number
  awarded: number
  // Marks on points that are undecided.
  undecided_marks: number
  // True when every point is pass or fail.
  decided: boolean
}

// `missing`: the check failed because what it looks at (a table, field,
// query, form, report or section) is not there; `not` never turns that into a pass.
type Outcome = { status: RuleStatus; reason: string; missing?: boolean }

const pass = (reason: string): Outcome => ({ status: "pass", reason })
const fail = (reason: string): Outcome => ({ status: "fail", reason })
const undecided = (reason: string): Outcome => ({ status: "undecided", reason })
const missing = (reason: string): Outcome => ({ status: "fail", reason, missing: true })

type Ctx = {
  input: RuleInput
  deps: RuleDeps
  queryResults: Map<string, Promise<QueryRunResult>>
  // The objects that stood in for a missing name while evaluating the current
  // point (see objectByName), for the teacher's reason.
  standIns: Set<string>
}

/** Evaluates every point. Never throws on odd data: a failure to evaluate a check makes it undecided. */
export async function evaluateQuestionRules(rules: QuestionRules, input: RuleInput, deps: RuleDeps = {}): Promise<QuestionRulesResult> {
  const ctx: Ctx = { input, deps, queryResults: new Map(), standIns: new Set() }
  const points: PointResult[] = []
  for (const point of rules.points) {
    ctx.standIns = new Set()
    let outcome: Outcome
    try {
      outcome = await evaluateCheck(point.check, ctx)
    } catch (error) {
      outcome = undecided(`The rule could not be evaluated (${error instanceof Error ? error.message : String(error)}).`)
    }
    points.push({
      id: point.id,
      marks: point.marks,
      status: outcome.status,
      awarded: outcome.status === "pass" ? point.marks : 0,
      reason: [...ctx.standIns, outcome.reason].join(" "),
      why_not_awarded: outcome.status === "fail" ? point.why_not_awarded : null,
      how_to_improve: outcome.status === "fail" ? point.how_to_improve : null,
    })
  }
  const total = points.reduce((n, p) => n + p.marks, 0)
  const awarded = points.reduce((n, p) => n + p.awarded, 0)
  const undecidedMarks = points.filter((p) => p.status === "undecided").reduce((n, p) => n + p.marks, 0)
  return { points, total, awarded, undecided_marks: undecidedMarks, decided: undecidedMarks === 0 }
}

// ---------- combining ----------

function combineAll(outcomes: Outcome[]): Outcome {
  const failed = outcomes.filter((o) => o.status === "fail")
  if (failed.length) return { ...fail(failed.map((o) => o.reason).join(" ")), missing: failed.some((o) => o.missing) }
  const open = outcomes.filter((o) => o.status === "undecided")
  if (open.length) return undecided(open.map((o) => o.reason).join(" "))
  return pass(outcomes.map((o) => o.reason).join(" "))
}

function combineAny(outcomes: Outcome[]): Outcome {
  const passed = outcomes.find((o) => o.status === "pass")
  if (passed) return passed
  const open = outcomes.filter((o) => o.status === "undecided")
  if (open.length) return undecided(open.map((o) => o.reason).join(" "))
  return { ...fail(outcomes.map((o) => o.reason).join(" Or: ")), missing: outcomes.some((o) => o.missing) }
}

async function evaluateCheck(check: RuleCheck, ctx: Ctx): Promise<Outcome> {
  switch (check.kind) {
    case "all": {
      const outcomes: Outcome[] = []
      for (const c of check.checks) outcomes.push(await evaluateCheck(c, ctx))
      return combineAll(outcomes)
    }
    case "any": {
      const outcomes: Outcome[] = []
      for (const c of check.checks) outcomes.push(await evaluateCheck(c, ctx))
      return combineAny(outcomes)
    }
    case "not": {
      const o = await evaluateCheck(check.check, ctx)
      if (o.status === "undecided") return o
      if (o.missing) return fail(`What the check looks at is missing, so "not" cannot pass: ${o.reason}`)
      return o.status === "pass" ? fail(`Not expected: ${o.reason}`) : pass(`As expected, not so: ${o.reason}`)
    }
    case "count_at_least": {
      const outcomes: Outcome[] = []
      for (const c of check.checks) outcomes.push(await evaluateCheck(c, ctx))
      const passed = outcomes.filter((o) => o.status === "pass").length
      const open = outcomes.filter((o) => o.status === "undecided").length
      const detail = outcomes.map((o) => `[${o.status}] ${o.reason}`).join(" ")
      if (passed >= check.n) return pass(`${passed} of ${outcomes.length} met (${check.n} needed). ${detail}`)
      if (passed + open < check.n) return fail(`${passed} of ${outcomes.length} met (${check.n} needed). ${detail}`)
      return undecided(`${passed} met, ${open} undecided (${check.n} needed). ${detail}`)
    }
    case "manual":
      return undecided(`Not marked by rule: ${check.reason}`)
    case "table_exists":
      return findTable(ctx.input.snapshot, check.table) ? pass(`Table ${check.table} exists.`) : fail(`There is no table ${check.table}.`)
    case "field":
      return fieldCheck(check, ctx)
    case "lookup":
      return lookupCheck(check, ctx)
    case "table_sort":
      return tableSortCheck(check, ctx)
    case "relationship":
      return relationshipCheck(check, ctx)
    case "record_exists":
      return recordExists(check, ctx)
    case "record_count":
      return recordCount(check, ctx)
    case "record_changed":
      return recordChanged(check, ctx)
    case "query_exists":
      return findQuery(ctx.input.snapshot, check.query) ? pass(`Query ${check.query} exists.`) : fail(`There is no saved query ${check.query}.`)
    case "query_design":
      return queryDesign(check, ctx)
    case "query_criterion":
      return queryCriterion(check, ctx)
    case "query_result":
      return queryResult(check, ctx)
    case "object_exists":
      return findObject(ctx.input.snapshot, check.object, check.name)
        ? pass(`The ${check.object} ${check.name} exists.`)
        : fail(`There is no ${check.object} ${check.name}.`)
    case "object_design":
      return objectDesign(check, ctx)
    case "section":
      return sectionCheck(check, ctx)
    case "control":
      return controlCheck(check, ctx)
    case "section_text":
      return sectionText(check, ctx)
    case "bound_fields":
      return boundFields(check, ctx)
    case "layout":
      return layoutCheck(check, ctx)
    case "report_sort":
      return reportSort(check, ctx)
  }
}

// ---------- names ----------

const key = (name: string) => databaseNameKey(name)
const sameName = (a: string, b: string) => key(a) === key(b)
const fieldKey = (name: string) => key(fieldPart(name))

function findTable(snapshot: DatabaseSnapshot, name: string): DatabaseTable | undefined {
  return snapshot.tables.find((t) => sameName(t.name, name))
}

function findQuery(snapshot: DatabaseSnapshot, name: string): DatabaseQuery | undefined {
  return snapshot.queries.find((q) => sameName(q.name, name))
}

function findObject(snapshot: DatabaseSnapshot, kind: "form" | "report", name: string): DatabaseFormOrReport | undefined {
  return (kind === "form" ? snapshot.forms : snapshot.reports).find((o) => sameName(o.name, name))
}

type ObjectKind = "table" | "query" | "form" | "report"

const KIND_WORDS: Record<ObjectKind, string> = { table: "table", query: "saved query", form: "form", report: "report" }

function addedNames(changes: DatabaseChanges, kind: ObjectKind): string[] {
  if (kind === "table") return changes.tablesAdded
  if (kind === "query") return changes.queriesAdded
  return kind === "form" ? changes.formsAdded : changes.reportsAdded
}

/**
 * The object a rule names (teacher decision, 02-12-2026): the object of that
 * name (databaseNameKey); else the one object whose name is a near spelling
 * (fuzzyEquals); else the one object of that kind the pupil added (in their
 * database, not in the starting one). None, or several to choose from, and
 * the object is missing as before. An object named (or, when added, nearly
 * named) as another object the activity's rules use is never a stand-in
 * (RuleInput.ruleNames). A stand-in is named in the teacher's
 * reason. The checks of the name itself (table_exists, query_exists,
 * object_exists) look for the name only, so a wrong name still loses them.
 */
function objectByName<T extends { name: string }>(ctx: Ctx, kind: ObjectKind, items: readonly T[], name: string): T | undefined {
  const named = items.find((item) => sameName(item.name, name))
  if (named) return named
  const what = KIND_WORDS[kind]
  const near = items.filter((item) => fuzzyEquals(item.name, name) && !(ctx.input.ruleNames ?? []).some((n) => !sameName(n, name) && sameName(item.name, n)))
  if (near.length === 1) {
    ctx.standIns.add(`There is no ${what} called ${name}; ${near[0].name} (a near spelling) was used instead.`)
    return near[0]
  }
  const changes = ctx.input.changes
  if (!changes) return undefined
  const others = (ctx.input.ruleNames ?? []).filter((n) => !sameName(n, name))
  const added = new Set(addedNames(changes, kind).map(key))
  // Access's temporary objects (~TMP…) are not the pupil's.
  const fresh = items.filter(
    (item) => added.has(key(item.name)) && !item.name.startsWith("~") && !others.some((n) => sameName(item.name, n) || fuzzyEquals(item.name, n)),
  )
  if (fresh.length !== 1) return undefined
  ctx.standIns.add(`There is no ${what} called ${name}; ${fresh[0].name}, the only ${what} the pupil added, was used instead.`)
  return fresh[0]
}

const tableFor = (ctx: Ctx, name: string) => objectByName(ctx, "table", ctx.input.snapshot.tables, name)
const queryFor = (ctx: Ctx, name: string) => objectByName(ctx, "query", ctx.input.snapshot.queries, name)
const objectFor = (ctx: Ctx, kind: "form" | "report", name: string) =>
  objectByName(ctx, kind, kind === "form" ? ctx.input.snapshot.forms : ctx.input.snapshot.reports, name)

/** The table, query, form and report names a question's rules use (for RuleInput.ruleNames). */
export function ruleObjectNames(rules: QuestionRules): string[] {
  const names: string[] = []
  const walk = (check: RuleCheck): void => {
    switch (check.kind) {
      case "all":
      case "any":
      case "count_at_least":
        check.checks.forEach(walk)
        return
      case "not":
        walk(check.check)
        return
      case "relationship":
        names.push(check.one.table, check.many.table)
        return
      case "query_design":
        names.push(check.query, ...(check.tables ?? []))
        return
      case "object_design":
        names.push(check.name, ...(check.record_source ? [check.record_source] : []))
        return
      case "manual":
        return
    }
    if ("table" in check) names.push(check.table)
    if ("query" in check) names.push(check.query)
    if ("name" in check) names.push(check.name)
  }
  rules.points.forEach((p) => walk(p.check))
  return [...new Map(names.map((n) => [key(n), n])).values()]
}

function measureOk(actual: number, m: Measure, defaultTolerance: number): boolean {
  if (typeof m === "number") return Math.abs(actual - m) <= defaultTolerance + 1e-9
  if ("equals" in m) return Math.abs(actual - m.equals) <= (m.tolerance ?? defaultTolerance) + 1e-9
  return (m.min === undefined || actual >= m.min - 1e-9) && (m.max === undefined || actual <= m.max + 1e-9)
}

function measureText(m: Measure, unit: string): string {
  if (typeof m === "number") return `${m} ${unit}`
  if ("equals" in m) return `${m.equals} ${unit}`
  return [m.min !== undefined ? `at least ${m.min} ${unit}` : "", m.max !== undefined ? `at most ${m.max} ${unit}` : ""].filter(Boolean).join(" and ")
}

const round1 = (n: number) => Math.round(n * 100) / 100
const cmOf = (twips: number) => twips / 567

// ---------- tables ----------

const TYPE_SYNONYMS: Record<string, string[]> = {
  TEXT: ["TEXT"],
  "SHORT TEXT": ["TEXT"],
  MEMO: ["MEMO"],
  "LONG TEXT": ["MEMO"],
  NUMBER: ["BYTE", "INTEGER", "LONG INTEGER", "SINGLE", "DOUBLE", "DECIMAL", "NUMERIC"],
  BYTE: ["BYTE"],
  INTEGER: ["INTEGER"],
  "LONG INTEGER": ["LONG INTEGER"],
  SINGLE: ["SINGLE"],
  DOUBLE: ["DOUBLE"],
  DECIMAL: ["DECIMAL", "NUMERIC"],
  CURRENCY: ["CURRENCY"],
  DATETIME: ["DATETIME"],
  "DATE/TIME": ["DATETIME"],
  BOOLEAN: ["BOOLEAN"],
  "YES/NO": ["BOOLEAN"],
  OLE: ["OLE"],
  HYPERLINK: ["HYPERLINK"],
  ATTACHMENT: ["ATTACHMENT"],
}

function propertyText(text: string | null): string {
  return (text ?? "").replace(/\s+/g, "").toUpperCase()
}

function stripQuotes(text: string | null): string | null {
  if (text === null) return null
  const t = text.trim()
  return /^".*"$/.test(t) || /^'.*'$/.test(t) ? t.slice(1, -1) : t
}

function fieldCheck(check: Extract<RuleCheck, { kind: "field" }>, ctx: Ctx): Outcome {
  const table = tableFor(ctx, check.table)
  if (!table) return missing(`There is no table ${check.table}.`)
  const field = table.fields.find((f) => sameName(f.name, check.field))
  if (!check.exists) return field ? fail(`${table.name} still has the field ${field.name}.`) : pass(`${table.name} has no field ${check.field}.`)
  if (!field) return missing(`${table.name} has no field ${check.field}.`)
  const where = `${table.name}.${field.name}`
  const outcomes: Outcome[] = []
  if (check.type !== undefined) {
    if (check.type === "AutoNumber") outcomes.push(undecided(`DINO does not read whether ${where} is an AutoNumber.`))
    else {
      const allowed = TYPE_SYNONYMS[check.type.toUpperCase()] ?? [check.type.toUpperCase()]
      outcomes.push(allowed.includes(field.type.toUpperCase()) ? pass(`${where} is ${field.type}.`) : fail(`${where} is ${field.type}, not ${check.type}.`))
    }
  }
  if (check.size !== undefined) {
    outcomes.push(field.size === check.size ? pass(`${where} size ${field.size}.`) : fail(`${where} size is ${field.size ?? "not a text size"}, not ${check.size}.`))
  }
  if (check.format !== undefined) {
    outcomes.push(matchCell(field.format, check.format) ? pass(`${where} format ${field.format ?? "none"}.`) : fail(`${where} format is ${field.format ?? "none"}, not ${valueMatchText(check.format)}.`))
  }
  if (check.required !== undefined) {
    const r = isRequired(field)
    outcomes.push(r === check.required ? pass(`${where} required ${r ? "Yes" : "No"}.`) : fail(`${where} required is ${r ? "Yes" : "No"}.`))
  }
  if (check.validation_rule !== undefined) {
    const got = propertyText(field.validationRule)
    const ok = check.validation_rule.some((r) => propertyText(r) === got)
    outcomes.push(ok ? pass(`${where} validation rule ${field.validationRule}.`) : fail(`${where} validation rule is ${field.validationRule ?? "not set"}.`))
  }
  if (check.validation_text !== undefined) {
    outcomes.push(matchCell(field.validationText, check.validation_text) ? pass(`${where} validation text set.`) : fail(`${where} validation text is ${field.validationText ?? "not set"}.`))
  }
  if (check.default_value !== undefined) {
    const got = stripQuotes(field.defaultValue)
    outcomes.push(matchCell(got, check.default_value) ? pass(`${where} default ${field.defaultValue}.`) : fail(`${where} default value is ${field.defaultValue ?? "not set"}.`))
  }
  if (check.caption !== undefined) {
    outcomes.push(matchCell(field.caption, check.caption) ? pass(`${where} caption ${field.caption}.`) : fail(`${where} caption is ${field.caption ?? "not set"}.`))
  }
  if (check.input_mask !== undefined) {
    outcomes.push(matchCell(field.inputMask, check.input_mask) ? pass(`${where} input mask ${field.inputMask}.`) : fail(`${where} input mask is ${field.inputMask ?? "not set"}.`))
  }
  if (check.indexed !== undefined) outcomes.push(undecided(`DINO does not read the Indexed property of ${where}.`))
  if (check.primary_key !== undefined) outcomes.push(undecided(`DINO does not read primary keys (${where}).`))
  return outcomes.length ? combineAll(outcomes) : pass(`${where} exists.`)
}

/** The values of a Value List row source: "A";"B";C -> [A, B, C]. */
export function valueListItems(rowSource: string): string[] {
  const items: string[] = []
  let current = ""
  let quote: string | null = null
  for (let i = 0; i < rowSource.length; i++) {
    const ch = rowSource[i]
    if (quote) {
      if (ch === quote && rowSource[i + 1] === quote) {
        current += ch
        i++
      } else if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === ";") {
      items.push(current.trim())
      current = ""
    } else current += ch
  }
  if (current.trim() !== "" || items.length > 0) items.push(current.trim())
  return items.filter((s) => s !== "")
}

function lookupCheck(check: Extract<RuleCheck, { kind: "lookup" }>, ctx: Ctx): Outcome {
  const table = tableFor(ctx, check.table)
  if (!table) return missing(`There is no table ${check.table}.`)
  const field = table.fields.find((f) => sameName(f.name, check.field))
  if (!field) return missing(`${table.name} has no field ${check.field}.`)
  const where = `${table.name}.${field.name}`
  const lookup = field.lookup
  if (!lookup) return fail(`${where} has no lookup.`)
  const outcomes: Outcome[] = []
  const isValueList = (lookup.rowSourceType ?? "").toLowerCase() === "value list"
  if (check.values || check.values_include) {
    if (!isValueList || lookup.rowSource === null) outcomes.push(fail(`${where}'s lookup is not a value list (${lookup.rowSourceType ?? "type not set"}).`))
    else {
      const items = valueListItems(lookup.rowSource)
      const t = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase()
      const got = items.map(t)
      if (check.values) {
        const want = check.values.map(t)
        const ok = check.values_order === "exact"
          ? got.length === want.length && got.every((g, i) => g === want[i])
          : got.length === want.length && [...got].sort().join("\u0000") === [...want].sort().join("\u0000")
        outcomes.push(ok ? pass(`${where} lists ${items.join(", ")}.`) : fail(`${where} lists ${items.join(", ")}, not ${check.values.join(", ")}.`))
      }
      if (check.values_include) {
        const missing = check.values_include.filter((v) => !got.includes(t(v)))
        outcomes.push(missing.length === 0 ? pass(`${where} includes ${check.values_include.join(", ")}.`) : fail(`${where} does not list ${missing.join(", ")}.`))
      }
    }
  }
  if (check.limit_to_list !== undefined) {
    if (lookup.limitToList === null) outcomes.push(undecided(`${where}: Limit To List is not stored.`))
    else outcomes.push(lookup.limitToList === check.limit_to_list ? pass(`${where} limit to list ${lookup.limitToList ? "yes" : "no"}.`) : fail(`${where} limit to list is ${lookup.limitToList ? "yes" : "no"}.`))
  }
  if (check.row_source_type !== undefined) {
    const got = lookup.rowSourceType
    outcomes.push(got !== null && got.toLowerCase() === check.row_source_type.toLowerCase() ? pass(`${where} row source type ${got}.`) : fail(`${where} row source type is ${got ?? "not set"}.`))
  }
  if (check.row_source_names !== undefined) {
    const text = key(lookup.rowSource ?? "").replace(/[[\]]/g, "")
    const wanted = key(check.row_source_names)
    const ok = new RegExp(`(^|[^A-Z0-9_])${wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Z0-9_]|$)`).test(text)
    outcomes.push(ok ? pass(`${where}'s row source uses ${check.row_source_names}.`) : fail(`${where}'s row source is ${lookup.rowSource ?? "not set"}.`))
  }
  if (check.display_control !== undefined) {
    const got = lookup.displayControl
    outcomes.push(got !== null && got.toLowerCase() === check.display_control.toLowerCase() ? pass(`${where} shows a ${got}.`) : fail(`${where} display control is ${got ?? "not set"}.`))
  }
  return outcomes.length ? combineAll(outcomes) : pass(`${where} has a lookup.`)
}

/** "[CLASSES].[CLASS NAME], [CLASSES].[FEE] DESC" -> keys. */
export function parseOrderBy(orderBy: string): SortKey[] {
  const parts: string[] = []
  let current = ""
  let depth = 0
  for (const ch of orderBy) {
    if (ch === "[") depth++
    if (ch === "]") depth--
    if (ch === "," && depth === 0) {
      parts.push(current)
      current = ""
    } else current += ch
  }
  parts.push(current)
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = /\s+(ASC|DESC)$/i.exec(p)
      const expr = m ? p.slice(0, m.index) : p
      return { field: fieldPart(expr), descending: m ? m[1].toUpperCase() === "DESC" : false }
    })
}

function sortText(keys: SortKey[]): string {
  return keys.length ? keys.map((k) => `${k.field} ${k.descending ? "descending" : "ascending"}`).join(", ") : "no sort"
}

function sameSort(got: SortKey[], want: SortKey[]): boolean {
  return got.length === want.length && got.every((g, i) => fieldKey(g.field) === fieldKey(want[i].field) && g.descending === want[i].descending)
}

function tableSortCheck(check: Extract<RuleCheck, { kind: "table_sort" }>, ctx: Ctx): Outcome {
  const table = tableFor(ctx, check.table)
  if (!table) return missing(`There is no table ${check.table}.`)
  if (!table.sort.orderBy) return fail(`${table.name} has no saved sort.`)
  const got = parseOrderBy(table.sort.orderBy)
  if (!sameSort(got, check.by)) return fail(`${table.name} is sorted by ${sortText(got)}, not ${sortText(check.by)}.`)
  if (table.sort.orderByOn === false) return fail(`${table.name}'s saved sort (${sortText(got)}) is switched off.`)
  if (table.sort.orderByOn === null) return undecided(`${table.name}'s sort ${sortText(got)} is saved, but whether it is on is not stored.`)
  return pass(`${table.name} is sorted by ${sortText(got)} (on).`)
}

function relationshipCheck(check: Extract<RuleCheck, { kind: "relationship" }>, ctx: Ctx): Outcome {
  const joins = (oneTable: string, oneField: string, manyTable: string, manyField: string) =>
    ctx.input.snapshot.relationships.find(
      (r) =>
        sameName(r.referencedTable, oneTable) &&
        sameName(r.table, manyTable) &&
        r.referencedFields.some((f) => sameName(f, oneField)) &&
        r.fields.some((f) => sameName(f, manyField)),
    )
  const text = `${check.one.table}.${check.one.field} to ${check.many.table}.${check.many.field}`
  const rel = joins(check.one.table, check.one.field, check.many.table, check.many.field)
  if (!rel) {
    const reversed = joins(check.many.table, check.many.field, check.one.table, check.one.field)
    if (reversed) return fail(`The relationship is the wrong way round: ${reversed.referencedTable} is the primary (one) table.`)
    return fail(`There is no relationship ${text}.`)
  }
  const outcomes: Outcome[] = [pass(`Relationship ${text} exists.`)]
  const flag = (name: string, got: boolean | null, want: boolean | undefined) => {
    if (want === undefined) return
    if (got === null) outcomes.push(undecided(`${name} of ${text} is not stored.`))
    else outcomes.push(got === want ? pass(`${name} ${got ? "on" : "off"}.`) : fail(`${name} is ${got ? "on" : "off"} on ${text}.`))
  }
  flag("Referential integrity", rel.enforced, check.enforced)
  flag("Cascade update", rel.cascadeUpdate, check.cascade_update)
  flag("Cascade delete", rel.cascadeDelete, check.cascade_delete)
  if (check.one_to_one !== undefined) {
    // dbRelationUnique (1): one-to-one.
    flag("One-to-one", rel.grbit === null ? null : (rel.grbit & 1) === 1, check.one_to_one)
  }
  return combineAll(outcomes)
}

// ---------- records ----------

function rowMatches(row: Record<string, Cell>, where: RowMatch, columns: Map<string, string>): boolean {
  return Object.entries(where).every(([field, match]) => {
    const column = columnFor(columns, field)
    return column !== undefined && matchCell(row[column], match)
  })
}

function whereText(where: RowMatch): string {
  return Object.entries(where).map(([f, m]) => `${f} ${valueMatchText(m)}`).join(", ")
}

const fullKey = (name: string) => key(name.replace(/[[\]]/g, ""))

/**
 * Column lookup: by the full column name ("OWNERS.ID" when the result names
 * two ID columns so), and by the field part alone only when one column has it.
 */
function columnsOf(names: string[]): Map<string, string> {
  const map = new Map<string, string>()
  const byField = new Map<string, string[]>()
  for (const n of names) {
    const f = fieldKey(n)
    byField.set(f, [...(byField.get(f) ?? []), n])
  }
  for (const [f, list] of byField) if (list.length === 1) map.set(`field:${f}`, list[0])
  for (const n of names) map.set(`full:${fullKey(n)}`, n)
  return map
}

function columnFor(columns: Map<string, string>, field: string): string | undefined {
  return columns.get(`full:${fullKey(field)}`) ?? columns.get(`field:${fieldKey(field)}`)
}

function missingColumns(where: RowMatch, columns: Map<string, string>): string[] {
  return Object.keys(where).filter((f) => columnFor(columns, f) === undefined)
}

function recordExists(check: Extract<RuleCheck, { kind: "record_exists" }>, ctx: Ctx): Outcome {
  const table = tableFor(ctx, check.table)
  if (!table) return missing(`There is no table ${check.table}.`)
  const columns = columnsOf(table.fields.map((f) => f.name))
  const absent = missingColumns(check.where, columns)
  if (absent.length) return missing(`${table.name} has no field ${absent.join(", ")}.`)
  const text = whereText(check.where)
  if (check.in === "added") {
    if (!ctx.input.changes) return undecided(`No diff against the starting database, so added records are not known.`)
    const records = ctx.input.changes.records.find((r) => sameName(r.table, table.name))
    if (records?.added.some((row) => rowMatches(row, check.where, columns))) return pass(`A record was added to ${table.name} with ${text}.`)
    if (records?.partial) return undecided(`Only some records of ${table.name} were compared; no added record with ${text} among them.`)
    const near = records?.added.length ? ` Added: ${records.added.length} record(s), none matching.` : " No records were added."
    return fail(`No record with ${text} was added to ${table.name}.${near}`)
  }
  if (table.rows.some((row) => rowMatches(row, check.where, columns))) return pass(`${table.name} has a record with ${text}.`)
  if (table.rowsTruncated) return undecided(`Not all records of ${table.name} were read; none read has ${text}.`)
  return fail(`${table.name} has no record with ${text}.`)
}

function countText(c: { equals?: number; min?: number; max?: number }): string {
  if (c.equals !== undefined) return `${c.equals}`
  return [c.min !== undefined ? `at least ${c.min}` : "", c.max !== undefined ? `at most ${c.max}` : ""].filter(Boolean).join(" and ")
}

function countOk(n: number, c: { equals?: number; min?: number; max?: number }): boolean {
  return (c.equals === undefined || n === c.equals) && (c.min === undefined || n >= c.min) && (c.max === undefined || n <= c.max)
}

function recordCount(check: Extract<RuleCheck, { kind: "record_count" }>, ctx: Ctx): Outcome {
  const table = tableFor(ctx, check.table)
  if (!table) return missing(`There is no table ${check.table}.`)
  const columns = columnsOf(table.fields.map((f) => f.name))
  if (check.where) {
    const absent = missingColumns(check.where, columns)
    if (absent.length) return missing(`${table.name} has no field ${absent.join(", ")}.`)
  }
  if (table.rowsTruncated) return undecided(`Not all records of ${table.name} were read, so they cannot be counted.`)
  const n = check.where ? table.rows.filter((row) => rowMatches(row, check.where!, columns)).length : table.rowCount
  const what = check.where ? `records with ${whereText(check.where)}` : "records"
  return countOk(n, check.count) ? pass(`${table.name} has ${n} ${what}.`) : fail(`${table.name} has ${n} ${what}, not ${countText(check.count)}.`)
}

function recordChanged(check: Extract<RuleCheck, { kind: "record_changed" }>, ctx: Ctx): Outcome {
  if (!ctx.input.changes) return undecided("No diff against the starting database, so changed records are not known.")
  const table = tableFor(ctx, check.table)
  if (!table) return missing(`There is no table ${check.table}.`)
  const records = ctx.input.changes.records.find((r) => sameName(r.table, table.name))
  if (records && records.keyField === null) return undecided(`${table.name}'s records could not be paired with the starting database.`)
  const record = records?.changed.find((c) => matchCell(c.key, check.key))
  const label = `${table.name} record ${valueMatchText(check.key)}`
  if (!record) {
    if (records?.partial) return undecided(`Only some records of ${table.name} were compared; ${label} is not among the changes.`)
    return fail(`${label} was not changed.`)
  }
  const change = record.fields.find((f) => sameName(f.field, check.field))
  if (!change) return fail(`${check.field} of ${label} was not changed.`)
  if (check.from !== undefined && !matchCell(change.from, check.from)) return fail(`${check.field} of ${label} was ${change.from ?? "empty"} before, not ${valueMatchText(check.from)}.`)
  if (check.to !== undefined && !matchCell(change.to, check.to)) return fail(`${check.field} of ${label} was changed to ${change.to ?? "empty"}, not ${valueMatchText(check.to)}.`)
  return pass(`${check.field} of ${label} changed from ${change.from ?? "empty"} to ${change.to ?? "empty"}.`)
}

// ---------- queries ----------

function outputName(output: { expression: string; alias: string | null }): string {
  return output.alias ?? fieldPart(output.expression)
}

function queryDesign(check: Extract<RuleCheck, { kind: "query_design" }>, ctx: Ctx): Outcome {
  const query = queryFor(ctx, check.query)
  if (!query) return missing(`There is no saved query ${check.query}.`)
  const outcomes: Outcome[] = []
  if (check.tables) {
    const got = query.tables.map((t) => t.name)
    const gotKeys = new Set(got.map(key))
    const wantKeys = new Set(check.tables.map(key))
    const missing = check.tables.filter((t) => !gotKeys.has(key(t)))
    const extra = got.filter((t) => !wantKeys.has(key(t)))
    const ok = missing.length === 0 && (check.tables_match === "includes" || extra.length === 0)
    outcomes.push(
      ok
        ? pass(`${query.name} uses ${got.join(", ")}.`)
        : fail(`${query.name} uses ${got.join(", ") || "no tables"}${missing.length ? `; missing ${missing.join(", ")}` : ""}${check.tables_match === "exact" && extra.length ? `; extra ${extra.join(", ")}` : ""}.`),
    )
  }
  if (check.fields_shown) {
    const got = query.outputs.map(outputName)
    const ok = got.length === check.fields_shown.length && got.every((g, i) => fieldKey(g) === fieldKey(check.fields_shown![i]))
    outcomes.push(ok ? pass(`${query.name} shows ${got.join(", ")}.`) : fail(`${query.name} shows ${got.join(", ") || "nothing"}, not ${check.fields_shown.join(", ")}.`))
  }
  if (check.hidden_fields_include) {
    const shown = new Set(query.outputs.map((o) => fieldKey(outputName(o))))
    const hidden = new Set(query.hiddenFields.map(fieldKey))
    const bad = check.hidden_fields_include.filter((f) => !hidden.has(fieldKey(f)))
    outcomes.push(
      bad.length === 0
        ? pass(`${check.hidden_fields_include.join(", ")} used but not shown.`)
        : fail(bad.map((f) => (shown.has(fieldKey(f)) ? `${f} is shown` : `${f} is not used`)).join("; ") + ` in ${query.name}.`),
    )
  }
  if (check.sort) {
    const got = query.orderBy.map((o) => ({ field: fieldPart(o.expression), descending: o.descending }))
    outcomes.push(sameSort(got, check.sort) ? pass(`${query.name} sorts ${sortText(got)}.`) : fail(`${query.name} sorts ${sortText(got)}, not ${sortText(check.sort)}.`))
  }
  return outcomes.length ? combineAll(outcomes) : pass(`Query ${query.name} exists.`)
}

function atomMatches(atom: CriteriaAtom, cond: Condition): boolean {
  if (atom.field === null) return false
  switch (cond.op) {
    case "between":
    case "not_between":
      return atom.op === cond.op && matchLiteral(atom.low, cond.low) && matchLiteral(atom.high, cond.high)
    case "in":
    case "not_in":
      return atom.op === cond.op && atom.values.length === cond.values.length && cond.values.every((v) => atom.values.some((l) => matchLiteral(l, v)))
    case "is_null":
    case "is_not_null":
      return atom.op === cond.op
    default:
      return atom.op === cond.op && matchLiteral(atom.value, cond.value)
  }
}

/** A Between whose limits are the wrong way round (Access may still run it): it would match with them swapped. */
function reversedBetweenMatches(atom: CriteriaAtom, cond: Condition): boolean {
  if (atom.field === null || (atom.op !== "between" && atom.op !== "not_between") || cond.op !== atom.op) return false
  const order = compareLiterals(atom.low, atom.high)
  return order !== null && order > 0 && matchLiteral(atom.high, cond.low) && matchLiteral(atom.low, cond.high)
}

function condText(cond: Condition): string {
  switch (cond.op) {
    case "between":
    case "not_between":
      return `${cond.op === "between" ? "" : "Not "}Between ${valueMatchText(cond.low)} And ${valueMatchText(cond.high)}`
    case "in":
      return `one of ${cond.values.map(valueMatchText).join(", ")}`
    case "not_in":
      return `Not In (${cond.values.map(valueMatchText).join(", ")})`
    case "is_null":
      return "Is Null"
    case "is_not_null":
      return "Is Not Null"
    default:
      return `${cond.op === "not_like" ? "Not Like" : cond.op} ${valueMatchText(cond.value)}`
  }
}

function queryCriterion(check: Extract<RuleCheck, { kind: "query_criterion" }>, ctx: Ctx): Outcome {
  const query = queryFor(ctx, check.query)
  if (!query) return missing(`There is no saved query ${check.query}.`)
  const rows = queryCriteriaRows(query.where, query.having)
  const criteriaText = [query.where, query.having ? `HAVING ${query.having}` : null].filter(Boolean).join(" ")
  if (rows === null) return undecided(`DINO could not read the criteria of ${query.name}: ${criteriaText}`)
  if (rows.length === 0) return fail(`${query.name} has no criteria.`)
  const want = key(check.field)
  const onField = (row: CriteriaAtom[]) => row.filter((a) => a.field !== null && fieldKey(a.field) === want)
  const opaqueOnField = (row: CriteriaAtom[]) => row.some((a) => a.field === null && key(a.text).includes(want))
  const accepted = check.accept.map((a) => (Array.isArray(a) ? a : [a]))
  const expected = accepted.map((a) => a.map(condText).join(" and ")).join(", or ")
  const isIn = (alt: Condition[]) => alt.length === 1 && alt[0].op === "in"

  // Per row: pass, fail or undecided (with why); for "in" alternatives, the values each row covers.
  const covered = accepted.map(() => new Set<number>())
  const notes: string[] = []
  const rowOutcome = (row: CriteriaAtom[], index: number): RuleStatus => {
    const atoms = onField(row)
    let clean = false
    let extra = false
    accepted.forEach((alt, ai) => {
      const used = new Set<CriteriaAtom>()
      let matched = false
      if (isIn(alt)) {
        const values = (alt[0] as Extract<Condition, { op: "in" }>).values
        const hits = new Set<number>()
        let stray = false
        for (const atom of atoms) {
          if (atom.op === "=" || atom.op === "in") {
            const literals = atom.op === "=" ? [atom.value] : (atom as Extract<CriteriaAtom, { op: "in" | "not_in" }>).values
            for (const literal of literals) {
              const i = values.findIndex((v) => matchLiteral(literal, v))
              if (i < 0) stray = true
              else hits.add(i)
            }
            used.add(atom)
          }
        }
        matched = !stray && hits.size > 0
        if (matched && used.size === atoms.length) for (const i of hits) covered[ai].add(i)
      } else {
        matched = alt.every((cond) => {
          const atom = atoms.find((a) => atomMatches(a, cond))
          if (atom) used.add(atom)
          return atom !== undefined
        })
      }
      if (!matched) return
      if (used.size === atoms.length) clean = true
      else extra = true
    })
    if (clean) return "pass"
    if (extra) {
      notes.push(`row ${index + 1} has another condition on ${check.field} as well`)
      return "undecided"
    }
    if (atoms.some((a) => accepted.some((alt) => alt.some((cond) => reversedBetweenMatches(a, cond))))) {
      notes.push(`row ${index + 1} has Between with its limits the wrong way round`)
      return "undecided"
    }
    if (opaqueOnField(row)) {
      notes.push(`row ${index + 1} has a condition on ${check.field} DINO cannot read`)
      return "undecided"
    }
    return "fail"
  }
  const statuses = rows.map(rowOutcome)
  const describe = (row: CriteriaAtom[]) => onField(row).map(atomText).join(" And ") || `nothing on ${check.field}`
  const inOnly = accepted.every(isIn)
  const coversAll = () => accepted.some((alt, ai) => !isIn(alt) || covered[ai].size === (alt[0] as Extract<Condition, { op: "in" }>).values.length)
  const rowList = rows.map((r, i) => `row ${i + 1}: ${describe(r)}`).join("; ")
  const open = () => undecided(`${query.name}, ${check.field}: ${notes.join("; ")} (${criteriaText}).`)

  if (check.rows === "every") {
    if (statuses.includes("fail")) return fail(`${query.name} criteria on ${check.field} are not ${expected} on every row (${rowList}).`)
    if (statuses.includes("undecided")) return open()
    if (inOnly && !coversAll()) return fail(`${query.name} criteria on ${check.field} do not include all of ${expected} (${rowList}).`)
    return pass(`${query.name}: ${check.field} ${rows.length > 1 ? "on every row " : ""}(${rowList}).`)
  }
  if (statuses.includes("pass") && (!inOnly || coversAll())) return pass(`${query.name}: ${check.field} (${rowList}).`)
  if (statuses.includes("undecided")) return open()
  return fail(`${query.name} has no criteria row with ${check.field} ${expected} (${rowList}).`)
}

async function runQuery(ctx: Ctx, query: DatabaseQuery): Promise<QueryRunResult> {
  const runner = ctx.deps.runQuery
  if (!runner) return { ok: false, reason: "no query runner was given" }
  const k = key(query.name)
  let result = ctx.queryResults.get(k)
  if (!result) {
    result = Promise.resolve(runner(ctx.input.snapshot, query.name))
    ctx.queryResults.set(k, result)
  }
  return result
}

function rowObjects(result: Extract<QueryRunResult, { ok: true }>): Array<Record<string, Cell>> {
  return result.rows.map((row) => {
    const out: Record<string, Cell> = {}
    if (Array.isArray(row)) result.columns.forEach((c, i) => (out[c] = row[i] as Cell))
    else Object.assign(out, row)
    return out
  })
}

function rowText(row: Record<string, Cell>): string {
  return Object.values(row).map((v) => (v === null || v === undefined ? "" : String(v))).join(" ")
}

/** Maximum bipartite matching: can every expected row take a different result row? */
function allMatched(expected: RowMatch[], rows: Array<Record<string, Cell>>, columns: Map<string, string>): boolean {
  const owner = new Array<number>(rows.length).fill(-1)
  const tryRow = (e: number, seen: boolean[]): boolean => {
    for (let r = 0; r < rows.length; r++) {
      if (seen[r] || !rowMatches(rows[r], expected[e], columns)) continue
      seen[r] = true
      if (owner[r] < 0 || tryRow(owner[r], seen)) {
        owner[r] = e
        return true
      }
    }
    return false
  }
  return expected.every((_, e) => tryRow(e, new Array<boolean>(rows.length).fill(false)))
}

/**
 * The result split into runs of rows whose sort fields are equal (their order
 * among themselves is not decided by the query), as [start, length]. The
 * runner's `ties` decide when it gives them. Otherwise: no sort, one run; a
 * sort field the result does not show, every row its own run (strict order).
 */
function sortRuns(query: DatabaseQuery, result: Extract<QueryRunResult, { ok: true }>, rows: Array<Record<string, Cell>>, columns: Map<string, string>): Array<[number, number]> {
  if (rows.length === 0) return []
  const ties = result.ties
  if (ties && ties.length === rows.length) {
    const runs: Array<[number, number]> = []
    for (let i = 0; i < rows.length; i++) {
      if (i > 0 && ties[i] === ties[i - 1]) runs[runs.length - 1][1] += 1
      else runs.push([i, 1])
    }
    return runs
  }
  if (query.orderBy.length === 0) return [[0, rows.length]]
  const keys = query.orderBy.map((o) => columnFor(columns, o.expression) ?? columnFor(columns, fieldPart(o.expression)))
  if (keys.some((k) => k === undefined)) return rows.map((_, i) => [i, 1])
  const value = (row: Record<string, Cell>) => keys.map((k) => String(row[k as string] ?? "\u0000").toLowerCase()).join("\u0001")
  const runs: Array<[number, number]> = []
  let start = 0
  for (let i = 1; i <= rows.length; i++) {
    if (i === rows.length || value(rows[i]) !== value(rows[start])) {
      runs.push([start, i - start])
      start = i
    }
  }
  return runs
}

async function queryResult(check: Extract<RuleCheck, { kind: "query_result" }>, ctx: Ctx): Promise<Outcome> {
  const query = queryFor(ctx, check.query)
  if (!query) return missing(`There is no saved query ${check.query}.`)
  const result = await runQuery(ctx, query)
  if (!result.ok) return undecided(`${query.name} could not be run: ${result.reason}`)
  const rows = rowObjects(result)
  const columns = columnsOf(result.columns)
  const outcomes: Outcome[] = []
  const name = query.name
  const used = [check.rows ?? [], check.include_rows ?? [], check.exclude_rows ?? [], check.first_row ? [check.first_row] : [], check.last_row ? [check.last_row] : []].flat()
  const noColumn = [...new Set(used.flatMap((r) => missingColumns(r, columns)))]
  if (noColumn.length) outcomes.push(fail(`${name}'s result has no column ${noColumn.join(", ")} (columns: ${result.columns.join(", ")}).`))
  if (check.columns) {
    const got = result.columns.map(fieldKey)
    const want = check.columns.map(fieldKey)
    const ok = check.columns_order
      ? got.length === want.length && got.every((g, i) => g === want[i])
      : got.length === want.length && [...got].sort().join("\u0000") === [...want].sort().join("\u0000")
    outcomes.push(ok ? pass(`${name} shows ${result.columns.join(", ")}.`) : fail(`${name} shows ${result.columns.join(", ")}, not ${check.columns.join(", ")}.`))
  }
  if (check.row_count) {
    outcomes.push(countOk(rows.length, check.row_count) ? pass(`${name} gives ${rows.length} records.`) : fail(`${name} gives ${rows.length} records, not ${countText(check.row_count)}.`))
  }
  if (check.rows && noColumn.length === 0) {
    const expected = check.rows
    let ok = rows.length === expected.length
    if (ok) {
      ok = check.rows_order === "exact"
        ? sortRuns(query, result, rows, columns).every(([start, length]) => allMatched(expected.slice(start, start + length), rows.slice(start, start + length), columns))
        : allMatched(expected, rows, columns)
    }
    const shown = rows.slice(0, 10).map(rowText).join("; ")
    outcomes.push(
      ok
        ? pass(`${name} gives exactly the expected ${expected.length} records${check.rows_order === "exact" ? " in order" : ""}.`)
        : fail(`${name} gives ${rows.length} records (${shown}${rows.length > 10 ? "; …" : ""}), not the expected ${expected.length}${check.rows_order === "exact" ? " in order" : ""}.`),
    )
  }
  if (check.include_rows && noColumn.length === 0) {
    const absent = check.include_rows.filter((e) => !rows.some((r) => rowMatches(r, e, columns)))
    outcomes.push(absent.length === 0 ? pass(`${name} includes the expected records.`) : fail(`${name} does not include ${absent.map(whereText).join("; ")}.`))
  }
  if (check.exclude_rows && noColumn.length === 0) {
    const present = check.exclude_rows.filter((e) => rows.some((r) => rowMatches(r, e, columns)))
    outcomes.push(present.length === 0 ? pass(`${name} leaves out the records it should.`) : fail(`${name} includes ${present.map(whereText).join("; ")}.`))
  }
  if ((check.first_row || check.last_row) && noColumn.length === 0) {
    const runs = sortRuns(query, result, rows, columns)
    if (check.first_row) outcomes.push(endRecord(name, "first", runs[0], rows, check.first_row, columns))
    if (check.last_row) outcomes.push(endRecord(name, "last", runs[runs.length - 1], rows, check.last_row, columns))
  }
  return outcomes.length ? combineAll(outcomes) : pass(`${name} runs.`)
}

/**
 * The first or last record. Rows tied with it on the sort (or every row when
 * the query has no sort) may come first or last in Access instead, so the
 * expected record must be every one of them; only some of them is undecided.
 */
function endRecord(
  name: string,
  which: "first" | "last",
  run: [number, number] | undefined,
  rows: Array<Record<string, Cell>>,
  want: RowMatch,
  columns: Map<string, string>,
): Outcome {
  if (!run) return fail(`${name} gives no records, so its ${which} record is not ${whereText(want)}.`)
  const shown = which === "first" ? rows[0] : rows[rows.length - 1]
  const tied = rows.slice(run[0], run[0] + run[1])
  const matching = tied.filter((row) => rowMatches(row, want, columns)).length
  if (matching === tied.length) return pass(`${name}'s ${which} record is ${rowText(shown)}.`)
  if (matching === 0) {
    const others = tied.length > 1 ? ` (or ${tied.length - 1} records tied with it on the sort)` : ""
    return fail(`${name}'s ${which} record is ${rowText(shown)}${others}, not ${whereText(want)}.`)
  }
  return undecided(`${tied.length} records of ${name} could come ${which} (its sort does not order them), and only ${matching} of them match ${whereText(want)}: ${tied.map(rowText).join("; ")}.`)
}

// ---------- forms and reports ----------

type Design = {
  kind: "form" | "report"
  object: DatabaseFormOrReport
  design: FormOrReportDesign
  resolve: ReturnType<typeof resolver>
  label: string
  // The design was read only in part: a value a control does not store
  // itself may simply not have been read, so no default stands in for it
  // and an absent property never proves anything.
  partial: boolean
}

function designOf(ctx: Ctx, kind: "form" | "report", name: string): Design | Outcome {
  const object = objectFor(ctx, kind, name)
  if (!object) return missing(`There is no ${kind} ${name}.`)
  const label = `${kind === "form" ? "Form" : "Report"} ${object.name}`
  const design = object.design
  if (!design || design.status === "not-read") return undecided(`${label}: its design was not read.`)
  const partial = design.status === "partly-read"
  const own: ReturnType<typeof resolver> = (control, prop) => (prop in control.properties ? { value: control.properties[prop], note: "" } : null)
  return { kind, object, design, resolve: partial ? own : resolver(design.controlDefaults), label, partial }
}

const isOutcome = (x: Design | Outcome): x is Outcome => "status" in x

const SECTION_CODES: Record<SectionName, number> = {
  detail: 0x98,
  header: 0x99,
  footer: 0x9a,
  page_header: 0x9b,
  page_footer: 0x9c,
  group_header: 0x9d,
  group_footer: 0x9e,
}

function sectionLabel(d: Design, code: number): string {
  const names: Record<number, string> = {
    0x98: "Detail",
    0x99: d.kind === "form" ? "Form Header" : "Report Header",
    0x9a: d.kind === "form" ? "Form Footer" : "Report Footer",
    0x9b: "Page Header",
    0x9c: "Page Footer",
    0x9d: "Group Header",
    0x9e: "Group Footer",
  }
  return names[code] ?? `section ${code}`
}

function sectionsOf(d: Design, which: SectionName | SectionName[] | "any"): DesignSection[] {
  if (which === "any") return d.design.sections
  const codes = new Set((Array.isArray(which) ? which : [which]).map((s) => SECTION_CODES[s]))
  return d.design.sections.filter((s) => codes.has(kindOf(s)))
}

function whichText(d: Design, which: SectionName | SectionName[] | "any"): string {
  if (which === "any") return "any section"
  return (Array.isArray(which) ? which : [which]).map((s) => sectionLabel(d, SECTION_CODES[s])).join(" or ")
}

const TYPE_CODES: Record<Exclude<ControlType, "bound">, number> = {
  label: LABEL,
  text_box: TEXT_BOX,
  combo_box: COMBO_BOX,
  list_box: LIST_BOX,
  check_box: CHECK_BOX,
  option_button: OPTION_BUTTON,
  toggle_button: TOGGLE,
  image: IMAGE,
  command_button: BUTTON,
  subform: SUBFORM,
  line: LINE,
  rectangle: RECTANGLE,
}

function typeMatches(control: DesignControl, type: ControlType | ControlType[] | undefined): boolean {
  if (type === undefined) return true
  const kind = kindOf(control)
  return (Array.isArray(type) ? type : [type]).some((t) => (t === "bound" ? BOUND_KINDS.has(kind) : TYPE_CODES[t] === kind))
}

/** A control source for comparing: an expression without spaces in upper case, or a field's name key. */
function sourceKey(source: string): string {
  const s = source.trim()
  return s.startsWith("=") ? s.replace(/\s+/g, "").toUpperCase() : fieldKey(s)
}

const textOf = (v: DesignValue | undefined) => (typeof v === "string" ? v : null)

function pictureBase(picture: string): string {
  const base = picture.split(/[\\/]/).pop() ?? picture
  return base.replace(/\.[A-Za-z0-9]{2,4}$/, "")
}

type Selected = "yes" | "no" | "maybe"

function selects(control: DesignControl, s: ControlSelector, partial = false): Selected {
  if (kindOf(control) === EMPTY_CELL) return "no"
  if (!typeMatches(control, s.type)) return "no"
  const p = control.properties
  if (s.name !== undefined && !sameName(control.name, s.name)) return "no"
  // A property the control does not store: on a design read in part it may
  // just not have been read, so the control may still be the one.
  let maybe = false
  const absent = () => {
    if (partial) maybe = true
    return !partial
  }
  const caption = textOf(p.Caption)
  if (s.caption !== undefined || s.caption_in !== undefined) {
    if (caption === null) {
      if (absent()) return "no"
    } else {
      if (s.caption !== undefined && !fuzzyEquals(caption, s.caption)) return "no"
      if (s.caption_in !== undefined && !s.caption_in.some((c) => fuzzyEquals(caption, c))) return "no"
    }
  }
  const source = textOf(p.ControlSource)
  if (s.control_source !== undefined || s.control_source_in !== undefined || s.control_source_contains !== undefined) {
    if (source === null) {
      if (absent()) return "no"
    } else {
      if (s.control_source !== undefined && sourceKey(source) !== sourceKey(s.control_source)) return "no"
      if (s.control_source_in !== undefined && !s.control_source_in.some((c) => sourceKey(c) === sourceKey(source))) return "no"
      if (s.control_source_contains !== undefined) {
        const flat = source.replace(/\s+/g, "").toUpperCase()
        if (!s.control_source_contains.some((c) => flat.includes(c.replace(/\s+/g, "").toUpperCase()))) return "no"
      }
    }
  }
  if (s.picture !== undefined) {
    const picture = textOf(p.Picture)
    if (picture === null) {
      if (kindOf(control) !== IMAGE && !partial) return "no"
      maybe = true
    } else if (!fuzzyEquals(pictureBase(picture), pictureBase(s.picture))) return "no"
  }
  return maybe ? "maybe" : "yes"
}

function controlLabel(control: DesignControl): string {
  const caption = textOf(control.properties.Caption)
  const source = textOf(control.properties.ControlSource)
  return `"${control.name}"${caption !== null ? ` (${caption})` : source !== null ? ` (${source})` : ""}`
}

type OneColour = Exclude<ColourMatch, unknown[]>

function oneColour(lightness: number, name: string, hex: string, want: OneColour): RuleStatus {
  if (typeof want === "object") return hex.toUpperCase() === want.hex.toUpperCase() ? "pass" : "fail"
  const nearWhite = name !== "white" && lightness >= 0.98
  switch (want) {
    case "white":
      return name === "white" ? "pass" : nearWhite ? "undecided" : "fail"
    case "black":
      return name === "black" ? "pass" : "fail"
    case "light":
      return name === "white" || name === "pale" ? (Math.abs(lightness - PALE_LIGHTNESS) < 0.03 ? "undecided" : "pass") : Math.abs(lightness - PALE_LIGHTNESS) < 0.03 ? "undecided" : "fail"
    case "pale": {
      if (name === "white") return "fail"
      if (nearWhite) return "undecided"
      if (Math.abs(lightness - PALE_LIGHTNESS) < 0.03) return "undecided"
      return name === "pale" ? "pass" : "fail"
    }
    case "dark":
      if (Math.abs(lightness - DARK_LIGHTNESS) < 0.03) return "undecided"
      return name === "dark" || name === "black" ? "pass" : "fail"
    case "medium":
      if (Math.abs(lightness - DARK_LIGHTNESS) < 0.03 || Math.abs(lightness - PALE_LIGHTNESS) < 0.03) return "undecided"
      return name === "medium" ? "pass" : "fail"
  }
}

function colourOutcome(what: string, value: DesignValue | null, want: ColourMatch): Outcome {
  if (value === null) return undecided(`${what} is not set.`)
  if (typeof value !== "number") return undecided(`${what} is not a colour DINO reads.`)
  const info = colourInfo(value)
  if (!info) return undecided(`${what} is a Windows system or theme colour, which DINO does not read.`)
  const wants = Array.isArray(want) ? want : [want]
  const verdicts = wants.map((w) => oneColour(info.lightness, info.name, info.hex, w))
  const wantText = wants.map((w) => (typeof w === "object" ? w.hex : w)).join(" or ")
  const got = `${info.hex} (${info.name})`
  if (verdicts.includes("pass")) return pass(`${what} ${got}.`)
  if (verdicts.includes("undecided")) return undecided(`${what} ${got} is close to the limit for ${wantText}.`)
  return fail(`${what} is ${got}, not ${wantText}.`)
}

// Rough average character widths in em, for the one-line estimate.
function textWidthEm(text: string, bold: boolean): number {
  let em = 0
  for (const ch of text) {
    if (/\s/.test(ch)) em += 0.23
    else if (/[A-Z]/.test(ch)) em += 0.62
    else if (/[a-z]/.test(ch)) em += 0.47
    else if (/\d/.test(ch)) em += 0.5
    else if (ch === "—") em += 1.0
    else if (ch === "–") em += 0.5
    else em += 0.33
  }
  return em * (bold ? 1.06 : 1)
}

// Text estimated to take up to this share of the control's width fits on one
// line; from this share up it does not; between is undecided.
export const ONE_LINE_FITS = 0.9
export const ONE_LINE_OVERFLOWS = 1.2

function expectOnControl(d: Design, section: DesignSection, control: DesignControl, e: ControlExpect): Outcome {
  const name = controlLabel(control)
  const outcomes: Outcome[] = []
  const r = (prop: string) => d.resolve(control, prop)
  const need = (prop: string, label: string): DesignValue | Outcome => {
    const v = r(prop)
    return v ? v.value : undecided(`${name}: ${label} is not set.`)
  }
  const isO = (x: unknown): x is Outcome => typeof x === "object" && x !== null && "status" in (x as object)
  const length = (prop: string, label: string, m: Measure | undefined) => {
    if (m === undefined) return
    const v = need(prop, label)
    if (isO(v)) return outcomes.push(v)
    if (typeof v !== "number") return outcomes.push(undecided(`${name}: ${label} not read.`))
    const cm = cmOf(v)
    outcomes.push(measureOk(cm, m, 0.05) ? pass(`${name} ${label} ${round1(cm)} cm.`) : fail(`${name} ${label} is ${round1(cm)} cm, not ${measureText(m, "cm")}.`))
  }

  if (e.font_class !== undefined || e.font_name !== undefined) {
    const v = need("FontName", "font")
    if (isO(v)) outcomes.push(v)
    else {
      const font = String(v)
      if (e.font_name !== undefined) outcomes.push(font.trim().toLowerCase() === e.font_name.trim().toLowerCase() ? pass(`${name} font ${font}.`) : fail(`${name} font is ${font}, not ${e.font_name}.`))
      if (e.font_class !== undefined) {
        const cls = fontFamilyClass(font)
        const want = e.font_class === "serif" ? "serif" : "sans serif"
        outcomes.push(cls === null ? undecided(`${name}: DINO does not know whether ${font} is serif.`) : cls === want ? pass(`${name} ${font} (${cls}).`) : fail(`${name} font ${font} is ${cls}, not ${want}.`))
      }
    }
  }
  if (e.font_size !== undefined) {
    const v = need("FontSize", "font size")
    if (isO(v)) outcomes.push(v)
    else if (typeof v === "number") outcomes.push(measureOk(v, e.font_size, 0) ? pass(`${name} ${v} pt.`) : fail(`${name} is ${v} pt, not ${measureText(e.font_size, "pt")}.`))
    else outcomes.push(undecided(`${name}: font size not read.`))
  }
  if (e.bold !== undefined) {
    const v = need("FontWeight", "font weight")
    if (isO(v)) outcomes.push(v)
    else {
      const bold = typeof v === "number" ? v >= 700 : false
      outcomes.push(bold === e.bold ? pass(`${name} ${bold ? "bold" : "not bold"}.`) : fail(`${name} is ${bold ? "bold" : "not bold"}.`))
    }
  }
  for (const [prop, flag, word] of [["FontItalic", e.italic, "italic"], ["FontUnderline", e.underline, "underlined"]] as const) {
    if (flag === undefined) continue
    const v = need(prop, word)
    if (isO(v)) outcomes.push(v)
    else {
      const on = yes(v, false)
      outcomes.push(on === flag ? pass(`${name} ${on ? "" : "not "}${word}.`) : fail(`${name} is ${on ? "" : "not "}${word}.`))
    }
  }
  if (e.align !== undefined) {
    const v = need("TextAlign", "text align")
    if (isO(v)) outcomes.push(v)
    else {
      const got = typeof v === "number" ? (TEXT_ALIGN[v] ?? `value ${v}`) : String(v)
      const want = Array.isArray(e.align) ? e.align : [e.align]
      outcomes.push(want.includes(got as (typeof want)[number]) ? pass(`${name} align ${got}.`) : fail(`${name} text align is ${got}, not ${want.join(" or ")}.`))
    }
  }
  if (e.fore_colour !== undefined) {
    const v = r("ForeColor")
    outcomes.push(colourOutcome(`${name} text colour`, v ? v.value : null, e.fore_colour))
  }
  if (e.back_style !== undefined || e.background !== undefined) {
    const style = r("BackStyle")
    const transparent = style ? style.value === 0 : null
    if (e.back_style !== undefined) {
      if (transparent === null) outcomes.push(undecided(`${name}: back style is not set.`))
      else outcomes.push(transparent === (e.back_style === "transparent") ? pass(`${name} back style ${transparent ? "Transparent" : "Normal"}.`) : fail(`${name} back style is ${transparent ? "Transparent" : "Normal"}.`))
    }
    if (e.background !== undefined) {
      if (transparent === null) outcomes.push(undecided(`${name}: back style is not set, so its background is not known.`))
      else if (transparent) {
        const back = d.resolve(section, "BackColor", "section")
        outcomes.push(colourOutcome(`${name} background (transparent, so its section's)`, back ? back.value : null, e.background))
      } else {
        const back = r("BackColor")
        outcomes.push(colourOutcome(`${name} back colour`, back ? back.value : null, e.background))
      }
    }
  }
  if (e.border_style !== undefined) {
    const v = need("OldBorderStyle", "border style")
    if (isO(v)) outcomes.push(v)
    else {
      const got = typeof v === "number" ? (BORDER_STYLES[v] ?? `value ${v}`) : String(v)
      const want = Array.isArray(e.border_style) ? e.border_style : [e.border_style]
      outcomes.push(want.includes(got as (typeof want)[number]) ? pass(`${name} border ${got}.`) : fail(`${name} border style is ${got}, not ${want.join(" or ")}.`))
    }
  }
  if (e.border_width_pt !== undefined) {
    const v = need("BorderWidth", "border width")
    if (isO(v)) outcomes.push(v)
    else {
      const text = (n: unknown) => (n === 0 ? "Hairline" : `${String(n)} pt`)
      outcomes.push(v === e.border_width_pt ? pass(`${name} border ${text(v)}.`) : fail(`${name} border width is ${text(v)}, not ${text(e.border_width_pt)}.`))
    }
  }
  length("Left", "left", e.left_cm)
  length("Top", "top", e.top_cm)
  length("Width", "width", e.width_cm)
  length("Height", "height", e.height_cm)
  if (e.position !== undefined) outcomes.push(positionOutcome(d, section, control, name, e.position))
  if (e.caption !== undefined) {
    const caption = textOf(control.properties.Caption)
    if (caption === null && d.partial) outcomes.push(undecided(`${name}: its caption was not read.`))
    else outcomes.push(caption !== null && fuzzyEquals(caption, e.caption) ? pass(`${name} caption "${caption}".`) : fail(`${name} caption is ${caption === null ? "not set" : `"${caption}"`}, not "${e.caption}".`))
  }
  if (e.control_source !== undefined) {
    const source = textOf(control.properties.ControlSource)
    if (source === null && d.partial) outcomes.push(undecided(`${name}: its control source was not read.`))
    else outcomes.push(source !== null && sourceKey(source) === sourceKey(e.control_source) ? pass(`${name} control source ${source}.`) : fail(`${name} control source is ${source ?? "not set"}, not ${e.control_source}.`))
  }
  if ((e.format_in !== undefined || e.format_not_in !== undefined) && d.partial && typeof control.properties.Format !== "string") {
    outcomes.push(undecided(`${name}: its format was not read.`))
  } else if (e.format_in !== undefined || e.format_not_in !== undefined) {
    const format = textOf(control.properties.Format) ?? ""
    const same = (list: string[]) => list.some((f) => f.trim().toLowerCase() === format.trim().toLowerCase())
    if (e.format_in !== undefined) outcomes.push(same(e.format_in) ? pass(`${name} format "${format}".`) : fail(`${name} format is "${format}", not one of ${e.format_in.join(", ")}.`))
    if (e.format_not_in !== undefined) outcomes.push(!same(e.format_not_in) ? pass(`${name} format "${format || "none"}".`) : fail(`${name} format is "${format}".`))
  }
  if (e.visible !== undefined) {
    const v = need("Visible", "visible")
    if (isO(v)) outcomes.push(v)
    else {
      const on = yes(v, true)
      outcomes.push(on === e.visible ? pass(`${name} ${on ? "visible" : "hidden"}.`) : fail(`${name} is ${on ? "visible" : "hidden"}.`))
    }
  }
  if (e.has_action !== undefined) {
    const has = control.properties.EmbeddedMacro === true || typeof control.properties.OnClick === "string"
    if (!has && d.partial) outcomes.push(undecided(`${name}: its event settings may not have been read.`))
    else outcomes.push(has === e.has_action ? pass(`${name} ${has ? "has an action stored (its actions are not read)" : "has no action"}.`) : fail(`${name} ${has ? "has an action" : "has no action stored"}.`))
  }
  if (e.one_line) outcomes.push(oneLineOutcome(d, control, name))
  return outcomes.length ? combineAll(outcomes) : pass(`${name} found.`)
}

function oneLineOutcome(d: Design, control: DesignControl, name: string): Outcome {
  const caption = textOf(control.properties.Caption)
  if (caption === null) return undecided(`${name}: no caption to measure.`)
  const size = d.resolve(control, "FontSize")
  const width = d.resolve(control, "Width")
  const weight = d.resolve(control, "FontWeight")
  if (!size || typeof size.value !== "number") return undecided(`${name}: font size is not set, so its text width cannot be estimated.`)
  if (!width || typeof width.value !== "number") return undecided(`${name}: width is not set.`)
  const bold = weight !== null && typeof weight.value === "number" && weight.value >= 700
  const textCm = (textWidthEm(caption, bold) * size.value * 2.54) / 72
  const boxCm = cmOf(width.value) - 0.1
  const share = textCm / Math.max(boxCm, 0.01)
  const detail = `about ${round1(textCm)} cm of text in ${round1(cmOf(width.value))} cm (estimate)`
  if (share <= ONE_LINE_FITS) return pass(`${name} fits on one line: ${detail}.`)
  if (share >= ONE_LINE_OVERFLOWS) return fail(`${name} does not fit on one line: ${detail}.`)
  return undecided(`${name} may not fit on one line: ${detail}.`)
}

// Position limits as shares of the object's width / the section's height,
// with a band either side that is undecided.
const EDGE = 0.25
const CENTRE = 0.1
const BAND = 0.06
// A control wider than this share of the object: left/centre/right is undecided.
export const WIDE_CONTROL = 0.5

function positionOutcome(d: Design, section: DesignSection, control: DesignControl, name: string, want: NonNullable<ControlExpect["position"]>): Outcome {
  const get = (prop: string) => {
    const v = d.resolve(control, prop)
    return v && typeof v.value === "number" ? v.value : null
  }
  const left = get("Left")
  const top = get("Top")
  const width = get("Width")
  const height = get("Height")
  const outcomes: Outcome[] = []
  const judge = (label: string, share: number, passBelow: number) => {
    // share is "distance from the wanted place"; at or under passBelow passes.
    if (share <= passBelow) outcomes.push(pass(`${name} is ${label}.`))
    else if (share <= passBelow + BAND) outcomes.push(undecided(`${name} is near the limit for ${label} (estimate).`))
    else outcomes.push(fail(`${name} is not ${label}.`))
  }
  if (want.horizontal) {
    const objectWidth = typeof d.design.properties.Width === "number" ? d.design.properties.Width : null
    if (left === null || width === null || objectWidth === null || objectWidth <= 0) outcomes.push(undecided(`${name}: its position or the ${d.kind}'s width is not set.`))
    // A box this wide could show its picture or text anywhere across it.
    else if (width / objectWidth > WIDE_CONTROL) {
      outcomes.push(undecided(`${name} is ${round1(cmOf(width))} cm wide of ${round1(cmOf(objectWidth))} cm, so where its content shows is not known.`))
    } else if (want.horizontal === "left") judge(`at the left (starts ${round1(cmOf(left))} cm of ${round1(cmOf(objectWidth))} cm)`, left / objectWidth, EDGE)
    else if (want.horizontal === "right") judge(`at the right (ends ${round1(cmOf(left + width))} cm of ${round1(cmOf(objectWidth))} cm)`, 1 - (left + width) / objectWidth, EDGE)
    else judge(`centred (middle ${round1(cmOf(left + width / 2))} cm of ${round1(cmOf(objectWidth))} cm)`, Math.abs((left + width / 2) / objectWidth - 0.5), CENTRE)
  }
  if (want.vertical) {
    const sectionHeight = typeof section.properties.Height === "number" ? section.properties.Height : null
    if (top === null || height === null || sectionHeight === null || sectionHeight <= 0) outcomes.push(undecided(`${name}: its position or its section's height is not set.`))
    else if (want.vertical === "top") judge("at the top of its section", top / sectionHeight, 0.5)
    else judge("at the bottom of its section", 1 - (top + height) / sectionHeight, 0.5)
  }
  return combineAll(outcomes)
}

function controlCheck(check: Extract<RuleCheck, { kind: "control" }>, ctx: Ctx): Outcome {
  const d = designOf(ctx, check.object, check.name)
  if (isOutcome(d)) return d
  const sections = sectionsOf(d, check.section)
  const where = `${d.label}, ${whichText(d, check.section)}`
  if (sections.length === 0) {
    if (check.match === "none") return pass(`${where}: no such section, so no such control.`)
    return fail(`${where}: the section is not in the design.`)
  }
  const candidates = sections.flatMap((section) => section.controls.map((control) => ({ section, control, selected: selects(control, check.select, d.partial) })))
  const yesSel = candidates.filter((c) => c.selected === "yes")
  const maybe = candidates.filter((c) => c.selected === "maybe")
  const outcomeOf = (c: (typeof candidates)[number]) => expectOnControl(d, c.section, c.control, check.expect)
  const partial = d.design.status === "partly-read" ? " (design read in part)" : ""

  if (check.match === "none") {
    if (yesSel.length) return fail(`${where} has ${yesSel.map((c) => controlLabel(c.control)).join(", ")}.`)
    if (maybe.length) return undecided(`${where}: ${maybe.map((c) => controlLabel(c.control)).join(", ")} may be one (a setting it needs is not stored or not read).`)
    return pass(`${where} has no such control.`)
  }

  const each: Outcome[] = []
  if (check.require_each) {
    const list = check.select.caption_in ?? check.select.control_source_in
    if (list) {
      for (const value of list) {
        const found = yesSel.some((c) =>
          check.select.caption_in
            ? fuzzyEquals(textOf(c.control.properties.Caption) ?? "", value)
            : sourceKey(textOf(c.control.properties.ControlSource) ?? "") === sourceKey(value),
        )
        if (!found) each.push(maybe.length ? undecided(`${where}: none found for ${value}${partial}.`) : fail(`${where} has none for ${value}.`))
      }
    }
  }

  if (check.match === "any") {
    const outcomes = yesSel.map(outcomeOf)
    const passed = outcomes.find((o) => o.status === "pass")
    if (passed) return combineAll([passed, ...each])
    const open = outcomes.filter((o) => o.status === "undecided")
    if (open.length || maybe.length) {
      return combineAll([undecided([...open.map((o) => o.reason), ...maybe.map((c) => `${controlLabel(c.control)} may be the control (a setting it needs is not stored or not read).`)].join(" ")), ...each])
    }
    if (yesSel.length === 0) return fail(`${where} has no such control${partial}.`)
    return fail(outcomes.map((o) => o.reason).join(" "))
  }

  // all
  if (yesSel.length === 0) return maybe.length ? undecided(`${where}: only controls that may match were found.`) : fail(`${where} has no such control${partial}.`)
  const outcomes = yesSel.map(outcomeOf)
  const maybeOutcomes = maybe.map(outcomeOf).filter((o) => o.status !== "pass").map((o) => undecided(`May also apply: ${o.reason}`))
  return combineAll([...outcomes, ...maybeOutcomes, ...each])
}

function objectDesign(check: Extract<RuleCheck, { kind: "object_design" }>, ctx: Ctx): Outcome {
  const d = designOf(ctx, check.object, check.name)
  if (isOutcome(d)) return d
  const p = d.design.properties
  const outcomes: Outcome[] = []
  if (check.record_source !== undefined) {
    const source = textOf(p.RecordSource)
    if (source === null) outcomes.push(fail(`${d.label} has no record source.`))
    else if (/^\s*select\b/i.test(source)) outcomes.push(undecided(`${d.label}'s record source is an SQL statement: ${source}`))
    else {
      // The table or query the rule names, or the object standing in for it.
      const snapshot = ctx.input.snapshot
      const named = findTable(snapshot, check.record_source) ?? findQuery(snapshot, check.record_source)
      const want = (named ?? queryFor(ctx, check.record_source) ?? tableFor(ctx, check.record_source))?.name ?? check.record_source
      outcomes.push(sameName(source, want) ? pass(`${d.label} record source ${source}.`) : fail(`${d.label}'s record source is ${source}, not ${want}.`))
    }
  }
  if (check.default_view !== undefined && d.partial && !("DefaultView" in p)) {
    outcomes.push(undecided(`${d.label}: its default view is not stored and its design was read in part.`))
  } else if (check.default_view !== undefined) {
    const value = "DefaultView" in p ? p.DefaultView : ACCESS_DEFAULTS[d.kind].DefaultView
    const views = d.kind === "form" ? FORM_VIEWS : REPORT_VIEWS
    const got = typeof value === "number" ? (views[value] ?? `value ${value}`) : String(value)
    const note = "DefaultView" in p ? "" : " (not stored, Access's default)"
    outcomes.push(got === check.default_view ? pass(`${d.label} default view ${got}${note}.`) : fail(`${d.label}'s default view is ${got}${note}, not ${check.default_view}.`))
  }
  if (check.orientation !== undefined || check.paper_size !== undefined) {
    const page = d.design.page
    if (check.orientation !== undefined) {
      if (!page || page.orientation === null) outcomes.push(undecided(`${d.label}: its page orientation is not stored.`))
      else outcomes.push(page.orientation === check.orientation ? pass(`${d.label} is ${page.orientation}.`) : fail(`${d.label} is ${page.orientation}, not ${check.orientation}.`))
    }
    if (check.paper_size !== undefined) {
      if (!page || page.paperSize === null) outcomes.push(undecided(`${d.label}: its paper size is not stored.`))
      else outcomes.push(page.paperSize.toLowerCase() === check.paper_size.toLowerCase() ? pass(`${d.label} paper ${page.paperSize}.`) : fail(`${d.label}'s paper is ${page.paperSize}, not ${check.paper_size}.`))
    }
  }
  if (check.width_cm !== undefined) {
    if (typeof p.Width !== "number") outcomes.push(undecided(`${d.label}: its width is not stored.`))
    else {
      const cm = cmOf(p.Width)
      outcomes.push(measureOk(cm, check.width_cm, 0.05) ? pass(`${d.label} width ${round1(cm)} cm.`) : fail(`${d.label} is ${round1(cm)} cm wide, not ${measureText(check.width_cm, "cm")}.`))
    }
  }
  return outcomes.length ? combineAll(outcomes) : pass(`${d.label} exists.`)
}

function sectionCheck(check: Extract<RuleCheck, { kind: "section" }>, ctx: Ctx): Outcome {
  const d = designOf(ctx, check.object, check.name)
  if (isOutcome(d)) return d
  const label = `${d.label}, ${sectionLabel(d, SECTION_CODES[check.section])}`
  const section = sectionsOf(d, check.section)[0]
  if (!section) return fail(`${label}: the section is not in the design.`)
  const outcomes: Outcome[] = []
  if (check.height_cm !== undefined) {
    const h = section.properties.Height
    // A section that stores no height is 0 high in what DINO has seen; not assumed.
    if (typeof h !== "number") outcomes.push(undecided(`${label}: its height is not stored.`))
    else {
      const cm = cmOf(h)
      outcomes.push(measureOk(cm, check.height_cm, 0.05) ? pass(`${label} height ${round1(cm)} cm.`) : fail(`${label} is ${round1(cm)} cm high, not ${measureText(check.height_cm, "cm")}.`))
    }
  }
  if (check.back_colour !== undefined) {
    const back = d.resolve(section, "BackColor", "section")
    outcomes.push(colourOutcome(`${label} back colour`, back ? back.value : null, check.back_colour))
  }
  if (check.visible !== undefined) {
    const v = d.resolve(section, "Visible", "section")
    if (!v) outcomes.push(undecided(`${label}: visible is not set.`))
    else {
      const on = yes(v.value, true)
      outcomes.push(on === check.visible ? pass(`${label} ${on ? "visible" : "hidden"}.`) : fail(`${label} is ${on ? "visible" : "hidden"}.`))
    }
  }
  return outcomes.length ? combineAll(outcomes) : pass(`${label} exists.`)
}

/** The visible text of a section: captions and the literal text of expressions such as ="Name: " & "x". */
function sectionTexts(sections: DesignSection[]): string[] {
  const texts: string[] = []
  for (const section of sections) {
    for (const control of section.controls) {
      const caption = textOf(control.properties.Caption)
      if (caption !== null && kindOf(control) !== BUTTON) texts.push(caption)
      const source = textOf(control.properties.ControlSource)
      if (source !== null && source.trim().startsWith("=")) {
        for (const m of source.matchAll(/"((?:[^"]|"")*)"/g)) texts.push(m[1].replace(/""/g, '"'))
      }
    }
  }
  return texts
}

function sectionText(check: Extract<RuleCheck, { kind: "section_text" }>, ctx: Ctx): Outcome {
  const d = designOf(ctx, check.object, check.name)
  if (isOutcome(d)) return d
  const where = `${d.label}, ${whichText(d, check.section)}`
  const texts = sectionTexts(sectionsOf(d, check.section))
  const all = texts.join(" | ")
  const shown = all.length > 200 ? `${all.slice(0, 200)}…` : all
  const outcomes: Outcome[] = []
  // On a design read in part, text not found may be in a caption not read.
  const notFound = (reason: string) => (d.partial ? undecided(`${reason} Its design was read in part.`) : fail(reason))
  for (const want of check.contains) {
    outcomes.push(fuzzyContains(all, want) ? pass(`${where} shows "${want}".`) : notFound(`${where} does not show "${want}" (it shows: ${shown || "no text"}).`))
  }
  if (check.numbers_at_least !== undefined) {
    const numbers = fuzzyWords(all).filter((w) => /^\d{3,}$/.test(w))
    outcomes.push(
      numbers.length >= check.numbers_at_least
        ? pass(`${where} shows ${numbers.length} numbers of 3 or more digits.`)
        : notFound(`${where} shows ${numbers.length} numbers of 3 or more digits, not at least ${check.numbers_at_least}.`),
    )
  }
  if (check.contains_pupil_name) {
    const pupil = ctx.input.pupilName?.trim()
    if (!pupil) outcomes.push(undecided(`${where}: the pupil's name was not given to the rules.`))
    else {
      // Name words that are part of other text the section must show (the
      // company name) prove nothing; short words ("Al") are not names alone.
      const other = new Set(check.contains.flatMap(fuzzyWords))
      const words = fuzzyWords(pupil)
      const parts = words.filter((w) => Array.from(w).length >= 3 && !other.has(w))
      const surname = words[words.length - 1]
      const shownWords = new Set(fuzzyWords(all))
      if (parts.length === 0) outcomes.push(undecided(`${where}: the pupil's name has no word DINO can look for on its own.`))
      else {
        const surnameFound = parts.includes(surname) && shownWords.has(surname)
        const allFound = parts.every((w) => shownWords.has(w))
        outcomes.push(surnameFound || allFound ? pass(`${where} shows the pupil's name.`) : notFound(`${where} does not show the pupil's name.`))
      }
    }
  }
  return outcomes.length ? combineAll(outcomes) : pass(`${where} exists.`)
}

type Placed = { control: DesignControl; field: string; left: number | null; top: number | null; width: number | null; height: number | null }

function placed(d: Design, control: DesignControl): Placed {
  const num = (prop: string) => {
    const v = d.resolve(control, prop)
    return v && typeof v.value === "number" ? cmOf(v.value) : null
  }
  return { control, field: textOf(control.properties.ControlSource) ?? "", left: num("Left"), top: num("Top"), width: num("Width"), height: num("Height") }
}

function boundIn(d: Design, sections: DesignSection[]): Placed[] {
  return sections.flatMap((s) =>
    s.controls
      .filter((c) => BOUND_KINDS.has(kindOf(c)))
      .filter((c) => {
        const source = textOf(c.properties.ControlSource)
        return source !== null && !source.trim().startsWith("=")
      })
      .map((c) => placed(d, c)),
  )
}

function boundFields(check: Extract<RuleCheck, { kind: "bound_fields" }>, ctx: Ctx): Outcome {
  const d = designOf(ctx, check.object, check.name)
  if (isOutcome(d)) return d
  const where = `${d.label}, ${sectionLabel(d, SECTION_CODES[check.section])}`
  const bound = boundIn(d, sectionsOf(d, check.section))
  const got = bound.map((b) => b.field)
  const gotKeys = got.map(fieldKey)
  const wantKeys = check.fields.map(fieldKey)
  const lacking = check.fields.filter((f) => !gotKeys.includes(fieldKey(f)))
  const extra = got.filter((g) => !wantKeys.includes(fieldKey(g)))
  if (lacking.length && d.partial) return undecided(`${where}: no control found for ${lacking.join(", ")}, but its design was read in part.`)
  if (lacking.length) return fail(`${where} has no control for ${lacking.join(", ")} (fields: ${got.join(", ") || "none"}).`)
  if (check.exact && extra.length) return fail(`${where} also shows ${extra.join(", ")}.`)
  if (check.order === "any") return pass(`${where} shows ${got.join(", ")}.`)
  const axis = check.order === "left_to_right" ? "left" : "top"
  const wanted = check.fields.map((f) => bound.find((b) => fieldKey(b.field) === fieldKey(f))!)
  if (wanted.some((b) => b[axis] === null)) return undecided(`${where}: the positions of its controls are not all set.`)
  for (let i = 1; i < wanted.length; i++) {
    const gap = (wanted[i][axis] as number) - (wanted[i - 1][axis] as number)
    if (gap < -0.1) {
      const order = [...wanted].sort((a, b) => (a[axis] as number) - (b[axis] as number)).map((b) => b.field)
      return fail(`${where} shows ${order.join(", ")} ${check.order === "left_to_right" ? "left to right" : "top to bottom"}, not ${check.fields.join(", ")}.`)
    }
    if (gap < 0.1) return undecided(`${where}: ${wanted[i - 1].field} and ${wanted[i].field} are at almost the same position.`)
  }
  return pass(`${where} shows ${check.fields.join(", ")} ${check.order === "left_to_right" ? "left to right" : "top to bottom"}.`)
}

// Layout limits (cm): controls this close in `top` are on one row; this far apart, clearly not.
const SAME_ROW = 0.15
const OTHER_ROW = 0.5

function spread(values: number[]): number {
  return Math.max(...values) - Math.min(...values)
}

function layoutCheck(check: Extract<RuleCheck, { kind: "layout" }>, ctx: Ctx): Outcome {
  const d = designOf(ctx, check.object, check.name)
  if (isOutcome(d)) return d
  const detail = sectionsOf(d, "detail")
  const bound = boundIn(d, detail)
  if (bound.length < 2) return undecided(`${d.label}: fewer than two fields in Detail, so its layout cannot be told.`)
  if (bound.some((b) => b.top === null || b.left === null)) return undecided(`${d.label}: the positions of its fields are not all set.`)
  const tops = bound.map((b) => b.top as number)
  const fieldsSpread = spread(tops)
  const headerSections = sectionsOf(d, d.kind === "form" ? ["header", "page_header"] : ["page_header", "header"])
  const isHeading = (c: DesignControl) => {
    const caption = textOf(c.properties.Caption)
    return kindOf(c) === LABEL && caption !== null && bound.some((b) => fuzzyEquals(caption, b.field))
  }
  const headings = headerSections.flatMap((s) => s.controls.filter(isHeading).map((c) => placed(d, c)))
  const detailLabels = detail.flatMap((s) => s.controls.filter(isHeading).map((c) => placed(d, c)))

  if (check.layout === "tabular") {
    const outcomes: Outcome[] = []
    if (fieldsSpread >= OTHER_ROW) return fail(`${d.label}: the fields in Detail are not in one row (tops differ by ${round1(fieldsSpread)} cm), so it is not tabular.`)
    if (fieldsSpread > SAME_ROW) outcomes.push(undecided(`${d.label}: the fields' tops differ by ${round1(fieldsSpread)} cm (estimate).`))
    else outcomes.push(pass(`${d.label}: ${bound.length} fields in one row in Detail.`))
    if (headings.length === 0) {
      if (detailLabels.length > 0) return fail(`${d.label}: the field labels are in Detail beside the fields, not as headings above them.`)
      outcomes.push(undecided(`${d.label}: no heading labels naming the fields were found.`))
    } else if (headings.some((h) => h.top === null)) outcomes.push(undecided(`${d.label}: the headings' positions are not all set.`))
    else {
      const s = spread(headings.map((h) => h.top as number))
      if (s >= OTHER_ROW) outcomes.push(fail(`${d.label}: the headings are not in one row (tops differ by ${round1(s)} cm).`))
      else if (s > SAME_ROW) outcomes.push(undecided(`${d.label}: the headings' tops differ by ${round1(s)} cm (estimate).`))
      else outcomes.push(pass(`${headings.length} headings in one row above.`))
    }
    if (d.kind === "form" && d.partial && !("DefaultView" in d.design.properties)) {
      outcomes.push(undecided(`${d.label}: its default view is not stored and its design was read in part.`))
    } else if (d.kind === "form") {
      const p = d.design.properties
      const view = "DefaultView" in p ? p.DefaultView : ACCESS_DEFAULTS.form.DefaultView
      const name = typeof view === "number" ? (FORM_VIEWS[view] ?? `value ${view}`) : String(view)
      outcomes.push(view === 1 ? pass(`Default view ${name}${"DefaultView" in p ? "" : " (Access's default)"}.`) : fail(`${d.label}'s default view is ${name}, so it does not show records in rows.`))
    }
    return combineAll(outcomes)
  }

  // columnar
  const sorted = [...bound].sort((a, b) => (a.top as number) - (b.top as number))
  for (let i = 1; i < sorted.length; i++) {
    const gap = (sorted[i].top as number) - (sorted[i - 1].top as number)
    if (gap <= SAME_ROW) return fail(`${d.label}: ${sorted[i - 1].field} and ${sorted[i].field} are side by side in one row, not one under another.`)
    if (gap < 0.3) return undecided(`${d.label}: ${sorted[i - 1].field} and ${sorted[i].field} are only ${round1(gap)} cm apart (estimate).`)
  }
  const paired = bound.filter((b) =>
    detailLabels.some((l) => l.top !== null && l.left !== null && l.width !== null && Math.abs((l.top as number) - (b.top as number)) <= 0.2 && (l.left as number) + (l.width as number) <= (b.left as number) + 0.2),
  )
  if (paired.length === bound.length) return pass(`${d.label}: each of ${bound.length} fields has its label beside it, one under another.`)
  if (paired.length === 0) {
    if (headings.length > 0) return fail(`${d.label}: the labels are headings in a row above the fields, not beside each field.`)
    return fail(`${d.label}: no field has a label beside it in Detail.`)
  }
  return undecided(`${d.label}: ${paired.length} of ${bound.length} fields have a label beside them.`)
}

function reportSort(check: Extract<RuleCheck, { kind: "report_sort" }>, ctx: Ctx): Outcome {
  const d = designOf(ctx, "report", check.name)
  if (isOutcome(d)) return d
  const levels = d.design.sortLevels
  if (levels === null) return undecided(`${d.label}: its sorting and grouping was not read.`)
  const outcomes: Outcome[] = []
  if (check.no_grouping) {
    const groups = d.design.sections.filter((s) => kindOf(s) === 0x9d || kindOf(s) === 0x9e)
    if (groups.length) outcomes.push(fail(`${d.label} is grouped (it has a group header or footer).`))
  }
  if (levels.length === 0) {
    if (!check.allow_record_source_order) outcomes.push(fail(`${d.label} has no sort levels.`))
    else {
      const source = textOf(d.design.properties.RecordSource)
      const query = source ? findQuery(ctx.input.snapshot, source) : undefined
      if (!query) outcomes.push(fail(`${d.label} has no sort levels and its record source ${source ?? "(none)"} is not a saved query.`))
      else {
        const got = query.orderBy.map((o) => ({ field: fieldPart(o.expression), descending: o.descending }))
        outcomes.push(
          sameSort(got, check.by)
            ? pass(`${d.label} has no sort levels; its record source ${query.name} sorts ${sortText(got)}.`)
            : fail(`${d.label} has no sort levels and its record source ${query.name} sorts ${sortText(got)}, not ${sortText(check.by)}.`),
        )
      }
    }
    return combineAll(outcomes)
  }
  if (levels.some((l) => l.descending === null)) return combineAll([...outcomes, undecided(`${d.label}: the order of a sort level was not read.`)])
  if (levels.some((l) => l.controlSource === null)) return combineAll([...outcomes, undecided(`${d.label}: a sort level's field was not read.`)])
  const got = levels.map((l) => ({ field: fieldPart(l.controlSource as string), descending: l.descending as boolean }))
  outcomes.push(sameSort(got, check.by) ? pass(`${d.label} sorts ${sortText(got)}.`) : fail(`${d.label} sorts ${sortText(got)}, not ${sortText(check.by)}.`))
  return combineAll(outcomes)
}
