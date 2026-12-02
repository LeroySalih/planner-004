import type { DatabaseField, DatabaseQuery, DatabaseSnapshot, DatabaseTable } from "@/lib/accdb/types"

// Runs a saved select query on the records the reader took from a pupil's
// database (read.ts), with no Access and no database: the tables in the
// query's design view, their joins, the criteria, the shown fields and the
// sort. Only what school practical papers use is run, as Access runs it:
//   - inner, left and right joins on equal fields (several, chained);
//     tables with no join are combined with every record of the other, up
//     to MAX_COMBINED_ROWS combinations before the criteria (more is refused);
//   - criteria with And, Or, Not, brackets, = <> < > <= >=, Between … And …,
//     Like (* ? # [ ] wildcards), In (…), Is Null, Is Not Null;
//   - values: "text" or 'text', numbers, #m/d/yyyy# dates (month first, as
//     Access stores criteria), True/False/Yes/No/On/Off;
//   - shown fields that are plain fields or Table.*; sort on several fields,
//     ascending or descending, shown or not.
// Text compares as Access does: case does not matter; a sort also ignores
// hyphens and apostrophes. A Yes/No value is -1 (Yes) or 0 (No). Null never
// matches a comparison, and sorts first.
// Anything else is refused with a reason, never guessed: other query types,
// Totals (group by, having), DISTINCT and TOP, calculated fields, functions,
// parameters, a table whose records were not all read, a query based on
// another query, joins on anything but equal fields, and comparisons Access
// would refuse or convert (text with a number, a date with text …). Like on
// a Number, Currency, Date/Time or Yes/No field is refused too: Access runs
// it on the value's text as Windows formats it (regional settings), which
// DINO cannot reproduce exactly.

export type QueryCell = string | number | boolean | null

export type QueryRunResult =
  // `ties`, per row: rows with the same number are equal on every sort key
  // (all rows when there is no sort), so Access may show them in any order
  // among themselves.
  | { ok: true; columns: string[]; rows: QueryCell[][]; ties?: number[] }
  | { ok: false; reason: string }

class Refusal extends Error {}

function refuse(reason: string): never {
  throw new Refusal(reason)
}

// --- Values -----------------------------------------------------------------

type Value =
  | { t: "text"; v: string }
  | { t: "number"; v: number }
  // A date as milliseconds since 1970 (UTC), keeping the time of day.
  | { t: "date"; v: number }
  | { t: "bool"; v: boolean }
  | null

type FieldKind = "text" | "number" | "date" | "bool" | "other"

const NUMBER_TYPES = new Set(["Byte", "Integer", "Long Integer", "Single", "Double", "Currency", "Numeric", "Decimal"])
const TEXT_TYPES = new Set(["Text", "Memo/Hyperlink", "Memo", "Hyperlink"])

function fieldKind(type: string): FieldKind {
  if (TEXT_TYPES.has(type)) return "text"
  if (NUMBER_TYPES.has(type)) return "number"
  if (type === "DateTime") return "date"
  if (type === "Boolean") return "bool"
  return "other"
}

const KIND_NAMES: Record<string, string> = {
  text: "text",
  number: "a number",
  date: "a date",
  bool: "a Yes/No value",
  other: "a value",
}

/** A record value (read.ts's text) as a typed value. */
function cellValue(raw: string | null, field: DatabaseField, table: string): Value {
  const kind = fieldKind(field.type)
  if (kind === "other") refuse(`The field ${table}.${field.name} is of type ${field.type}, which DINO cannot compare or show.`)
  // A Yes/No field cannot hold Null in Access; mdb-json leaves out a No.
  if (raw === null) return kind === "bool" ? { t: "bool", v: false } : null
  switch (kind) {
    case "text":
      return { t: "text", v: raw }
    case "number": {
      const n = Number(raw)
      if (raw.trim() === "" || !Number.isFinite(n)) refuse(`The value "${raw}" in ${table}.${field.name} is not a number.`)
      return { t: "number", v: n }
    }
    case "date": {
      const m = raw.match(/^(\d{2})-(\d{2})-(\d{4})(?: (\d{2}):(\d{2}):(\d{2}))?$/)
      if (!m) refuse(`The value "${raw}" in ${table}.${field.name} is not a date DINO can read.`)
      return { t: "date", v: Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) }
    }
    case "bool":
      if (raw === "Yes") return { t: "bool", v: true }
      if (raw === "No") return { t: "bool", v: false }
      refuse(`The value "${raw}" in ${table}.${field.name} is not Yes or No.`)
  }
}

function outputCell(value: Value): QueryCell {
  if (value === null) return null
  if (value.t === "date") {
    const d = new Date(value.v)
    const pad = (n: number) => String(n).padStart(2, "0")
    const day = `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`
    const time = d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds()
    return time ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` : day
  }
  return value.v
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: false })

/** Access's sort of text: case-insensitive, hyphens and apostrophes ignored. */
function compareTextForSort(a: string, b: string): number {
  const strip = (s: string) => s.replace(/['’-]/g, "")
  return collator.compare(strip(a), strip(b)) || collator.compare(a, b)
}

function sameText(a: string, b: string): boolean {
  return a.toLocaleLowerCase("en") === b.toLocaleLowerCase("en")
}

/** -1 / 0 / 1, or refused when Access would not compare the two kinds. */
function compareValues(a: NonNullable<Value>, b: NonNullable<Value>, forSort: boolean): number {
  const numeric = (x: NonNullable<Value>) => (x.t === "bool" ? (x.v ? -1 : 0) : x.t === "number" ? x.v : null)
  const na = numeric(a)
  const nb = numeric(b)
  if (na !== null && nb !== null) return Math.sign(na - nb)
  if (a.t === "date" && b.t === "date") return Math.sign(a.v - b.v)
  if (a.t === "text" && b.t === "text") {
    if (forSort) return Math.sign(compareTextForSort(a.v, b.v))
    if (sameText(a.v, b.v)) return 0
    return Math.sign(compareTextForSort(a.v, b.v)) || (a.v < b.v ? -1 : 1)
  }
  refuse(`The query compares ${KIND_NAMES[a.t]} with ${KIND_NAMES[b.t]}, which DINO does not run.`)
}

// --- Expressions ------------------------------------------------------------

type Token =
  | { k: "num"; v: number; text: string }
  | { k: "str"; v: string }
  | { k: "date"; v: number; text: string }
  | { k: "word"; v: string }
  | { k: "bracket"; v: string }
  | { k: "op"; v: string }

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) {
      i += 1
      continue
    }
    if (c === '"' || c === "'") {
      let value = ""
      let j = i + 1
      for (;;) {
        if (j >= text.length) refuse(`The text in ${text} has no closing quote.`)
        if (text[j] === c) {
          if (text[j + 1] === c) {
            value += c
            j += 2
            continue
          }
          break
        }
        value += text[j]
        j += 1
      }
      tokens.push({ k: "str", v: value })
      i = j + 1
      continue
    }
    if (c === "#") {
      const end = text.indexOf("#", i + 1)
      if (end < 0) refuse(`The date in ${text} has no closing #.`)
      const inner = text.slice(i + 1, end)
      tokens.push({ k: "date", v: parseDateLiteral(inner), text: inner })
      i = end + 1
      continue
    }
    if (c === "[") {
      const end = text.indexOf("]", i + 1)
      if (end < 0) refuse(`A name in ${text} has no closing ].`)
      tokens.push({ k: "bracket", v: text.slice(i + 1, end) })
      i = end + 1
      continue
    }
    const num = text.slice(i).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/)
    if (num) {
      tokens.push({ k: "num", v: Number(num[0]), text: num[0] })
      i += num[0].length
      continue
    }
    const word = text.slice(i).match(/^[\p{L}_][\p{L}\p{N}_]*/u)
    if (word) {
      tokens.push({ k: "word", v: word[0] })
      i += word[0].length
      continue
    }
    const op = text.slice(i).match(/^(<>|<=|>=|=<|=>|[=<>(),.!*+\-/\\&^])/)
    if (op) {
      tokens.push({ k: "op", v: op[0] === "=<" ? "<=" : op[0] === "=>" ? ">=" : op[0] })
      i += op[0].length
      continue
    }
    refuse(`DINO cannot read "${c}" in ${text}.`)
  }
  return tokens
}

/** An Access date literal: m/d/yyyy (or yyyy-mm-dd), an optional time. */
function parseDateLiteral(text: string): number {
  const t = text.trim()
  let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?:\s+(.*))?$/)
  let year: number, month: number, day: number, rest: string | undefined
  if (m) {
    month = +m[1]
    day = +m[2]
    year = m[3].length === 2 ? (+m[3] < 30 ? 2000 + +m[3] : 1900 + +m[3]) : +m[3]
    rest = m[4]
  } else {
    m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(.*))?$/)
    if (!m) refuse(`DINO cannot read the date #${text}#.`)
    year = +m[1]
    month = +m[2]
    day = +m[3]
    rest = m[4]
  }
  let hours = 0
  let minutes = 0
  let seconds = 0
  if (rest) {
    const time = rest.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i)
    if (!time) refuse(`DINO cannot read the date #${text}#.`)
    hours = +time[1]
    minutes = +time[2]
    seconds = +(time[3] ?? 0)
    if (time[4]) {
      if (hours < 1 || hours > 12) refuse(`DINO cannot read the date #${text}#.`)
      hours = (hours % 12) + (time[4].toUpperCase() === "PM" ? 12 : 0)
    }
    if (hours > 23 || minutes > 59 || seconds > 59) refuse(`DINO cannot read the date #${text}#.`)
  }
  const ms = Date.UTC(year, month - 1, day, hours, minutes, seconds)
  const check = new Date(ms)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    refuse(`#${text}# is not a real date (Access reads it month first).`)
  }
  return ms
}

type Expr =
  | { k: "lit"; value: Value }
  | { k: "field"; parts: string[] }
  | { k: "star"; table: string | null }
  | { k: "not"; e: Expr }
  | { k: "and" | "or"; a: Expr; b: Expr }
  | { k: "cmp"; op: string; a: Expr; b: Expr }
  | { k: "between"; not: boolean; e: Expr; lo: Expr; hi: Expr }
  | { k: "like"; not: boolean; e: Expr; pattern: Expr }
  | { k: "in"; not: boolean; e: Expr; list: Expr[] }
  | { k: "isnull"; not: boolean; e: Expr }

const CONSTANTS: Record<string, Value> = {
  TRUE: { t: "bool", v: true },
  YES: { t: "bool", v: true },
  ON: { t: "bool", v: true },
  FALSE: { t: "bool", v: false },
  NO: { t: "bool", v: false },
  OFF: { t: "bool", v: false },
  NULL: null,
}

const UNSUPPORTED_WORDS = new Set(["XOR", "EQV", "IMP", "MOD", "SELECT", "EXISTS", "ANY", "ALL", "SOME"])
const COMPARISONS = new Set(["=", "<>", "<", ">", "<=", ">="])

function parseExpression(text: string): Expr {
  const tokens = tokenize(text)
  let pos = 0
  const peek = (offset = 0) => tokens[pos + offset]
  const isWord = (t: Token | undefined, w: string) => t?.k === "word" && t.v.toUpperCase() === w
  const isOp = (t: Token | undefined, o: string) => t?.k === "op" && t.v === o
  const expectOp = (o: string) => {
    if (!isOp(peek(), o)) refuse(`DINO cannot read the expression ${text}.`)
    pos += 1
  }

  const orExpr = (): Expr => {
    let left = andExpr()
    while (isWord(peek(), "OR")) {
      pos += 1
      left = { k: "or", a: left, b: andExpr() }
    }
    return left
  }
  const andExpr = (): Expr => {
    let left = notExpr()
    while (isWord(peek(), "AND")) {
      pos += 1
      left = { k: "and", a: left, b: notExpr() }
    }
    return left
  }
  const notExpr = (): Expr => {
    if (isWord(peek(), "NOT")) {
      pos += 1
      return { k: "not", e: notExpr() }
    }
    return comparison()
  }
  const comparison = (): Expr => {
    const left = operand()
    const t = peek()
    if (t?.k === "op" && COMPARISONS.has(t.v)) {
      pos += 1
      return { k: "cmp", op: t.v, a: left, b: operand() }
    }
    if (isWord(t, "IS")) {
      pos += 1
      let not = false
      if (isWord(peek(), "NOT")) {
        not = true
        pos += 1
      }
      if (!isWord(peek(), "NULL")) refuse(`DINO cannot read the expression ${text}.`)
      pos += 1
      return { k: "isnull", not, e: left }
    }
    let not = false
    if (isWord(t, "NOT") && (isWord(peek(1), "BETWEEN") || isWord(peek(1), "LIKE") || isWord(peek(1), "IN"))) {
      not = true
      pos += 1
    }
    if (isWord(peek(), "BETWEEN")) {
      pos += 1
      const lo = operand()
      if (!isWord(peek(), "AND")) refuse(`DINO cannot read the Between in ${text}.`)
      pos += 1
      return { k: "between", not, e: left, lo, hi: operand() }
    }
    if (isWord(peek(), "LIKE")) {
      pos += 1
      return { k: "like", not, e: left, pattern: operand() }
    }
    if (isWord(peek(), "IN")) {
      pos += 1
      expectOp("(")
      if (isWord(peek(), "SELECT")) refuse("The query uses a subquery (In (SELECT …)), which DINO does not run.")
      const list: Expr[] = [operand()]
      while (isOp(peek(), ",")) {
        pos += 1
        list.push(operand())
      }
      expectOp(")")
      return { k: "in", not, e: left, list }
    }
    return left
  }
  const operand = (): Expr => {
    const t = peek()
    if (!t) refuse(`DINO cannot read the expression ${text}.`)
    if (t.k === "op" && t.v === "(") {
      pos += 1
      if (isWord(peek(), "SELECT")) refuse("The query uses a subquery, which DINO does not run.")
      const inner = orExpr()
      expectOp(")")
      return inner
    }
    const next = peek(1)
    if (t.k === "op" && t.v === "-" && next?.k === "num") {
      pos += 2
      return { k: "lit", value: { t: "number", v: -next.v } }
    }
    if (t.k === "op" && t.v === "*") {
      pos += 1
      return { k: "star", table: null }
    }
    if (t.k === "num") {
      pos += 1
      return { k: "lit", value: { t: "number", v: t.v } }
    }
    if (t.k === "str") {
      pos += 1
      return { k: "lit", value: { t: "text", v: t.v } }
    }
    if (t.k === "date") {
      pos += 1
      return { k: "lit", value: { t: "date", v: t.v } }
    }
    if (t.k === "word" || t.k === "bracket") {
      pos += 1
      if (t.k === "word") {
        const upper = t.v.toUpperCase()
        if (isOp(peek(), "(")) refuse(`The query uses the function ${t.v}(), which DINO does not run.`)
        if (upper in CONSTANTS && !isOp(peek(), ".") && !isOp(peek(), "!")) return { k: "lit", value: CONSTANTS[upper] }
        if (UNSUPPORTED_WORDS.has(upper)) refuse(`The query uses ${t.v}, which DINO does not run.`)
      }
      const parts = [t.v]
      while (isOp(peek(), ".") || isOp(peek(), "!")) {
        pos += 1
        const next = peek()
        if (next?.k === "op" && next.v === "*") {
          pos += 1
          if (parts.length !== 1) refuse(`DINO cannot read ${text}.`)
          return { k: "star", table: parts[0] }
        }
        if (next?.k !== "word" && next?.k !== "bracket") refuse(`DINO cannot read ${text}.`)
        parts.push(next.v)
        pos += 1
      }
      if (isOp(peek(), "(")) refuse(`The query uses the function ${parts.join(".")}(), which DINO does not run.`)
      return { k: "field", parts }
    }
    refuse(`The query uses "${t.v}" in ${text}, which DINO does not run (calculations are not run).`)
  }

  if (tokens.length === 0) refuse("An expression in the query is empty.")
  const expr = orExpr()
  if (pos < tokens.length) {
    const rest = tokens[pos]
    if (rest.k === "op" && "+-*/\\&^".includes(rest.v)) {
      refuse(`The query calculates with "${rest.v}" in ${text}, which DINO does not run.`)
    }
    refuse(`DINO cannot read the expression ${text}.`)
  }
  return expr
}

// --- Tables and fields --------------------------------------------------------

type Source = { key: string; label: string; table: DatabaseTable }
type Row = Map<string, Record<string, string | null> | null>
type FieldRef = { source: Source; field: DatabaseField }

function resolveField(sources: Source[], parts: string[], context: string): FieldRef {
  const findField = (source: Source, name: string) =>
    source.table.fields.find((f) => f.name.toUpperCase() === name.toUpperCase())
  if (parts.length === 1) {
    const matches = sources.flatMap((source) => {
      const field = findField(source, parts[0])
      return field ? [{ source, field }] : []
    })
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) refuse(`The field [${parts[0]}] in ${context} is in more than one table of the query.`)
    refuse(`[${parts[0]}] in ${context} is not a field of the query's tables; Access would ask for it as a parameter.`)
  }
  const first = parts[0].toUpperCase()
  if (parts.length > 1 && (first === "FORMS" || first === "REPORTS" || first === "TEMPVARS")) {
    refuse(`${context} uses [${parts.join("]![")}], a value from outside the query, which DINO does not run.`)
  }
  if (parts.length === 2) {
    const source = sources.find((s) => s.key === first)
    if (!source) refuse(`${parts[0]}.${parts[1]} in ${context} names a table that is not in the query; Access would ask for it as a parameter.`)
    const field = findField(source, parts[1])
    if (!field) refuse(`${parts[0]}.[${parts[1]}] in ${context} is not a field of ${source.label}; Access would ask for it as a parameter.`)
    return { source, field }
  }
  refuse(`DINO cannot read the name ${parts.join(".")} in ${context}.`)
}

function readField(ref: FieldRef, row: Row): Value {
  const record = row.get(ref.source.key)
  if (!record) return null
  const raw = Object.hasOwn(record, ref.field.name) ? record[ref.field.name] : null
  return cellValue(raw, ref.field, ref.source.label)
}

// --- Evaluation ---------------------------------------------------------------

type Tri = boolean | null

type Compiled = (row: Row) => Value

function truth(value: Value, context: string): Tri {
  if (value === null) return null
  if (value.t === "bool") return value.v
  if (value.t === "number") return value.v !== 0
  refuse(`${context} uses ${KIND_NAMES[value.t]} where Access needs a true or false value.`)
}

const fromTri = (t: Tri): Value => (t === null ? null : { t: "bool", v: t })

function likeRegex(pattern: string): RegExp {
  let source = ""
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i]
    if (c === "*") source += "[\\s\\S]*"
    else if (c === "?") source += "[\\s\\S]"
    else if (c === "#") source += "[0-9]"
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 1)
      if (end < 0) refuse(`DINO cannot read the Like pattern "${pattern}".`)
      let body = pattern.slice(i + 1, end)
      let negate = false
      if (body.startsWith("!")) {
        negate = true
        body = body.slice(1)
      }
      if (body === "") {
        // "[]" matches an empty string in Access.
        if (negate) refuse(`DINO cannot read the Like pattern "${pattern}".`)
        i = end
        continue
      }
      const escaped = body.replace(/[\\\]^]/g, (ch) => `\\${ch}`)
      source += `[${negate ? "^" : ""}${escaped}]`
      i = end
    } else source += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
  }
  return new RegExp(`^${source}$`, "iu")
}

function compile(expr: Expr, sources: Source[], context: string): Compiled {
  switch (expr.k) {
    case "lit": {
      const value = expr.value
      return () => value
    }
    case "field": {
      const ref = resolveField(sources, expr.parts, context)
      if (fieldKind(ref.field.type) === "other") {
        refuse(`The field ${ref.source.label}.${ref.field.name} is of type ${ref.field.type}, which DINO cannot compare.`)
      }
      return (row) => readField(ref, row)
    }
    case "star":
      refuse(`${context} uses *, which DINO cannot compare.`)
    case "not": {
      const e = compile(expr.e, sources, context)
      return (row) => {
        const t = truth(e(row), context)
        return fromTri(t === null ? null : !t)
      }
    }
    case "and":
    case "or": {
      const a = compile(expr.a, sources, context)
      const b = compile(expr.b, sources, context)
      const isAnd = expr.k === "and"
      return (row) => {
        const x = truth(a(row), context)
        const y = truth(b(row), context)
        if (isAnd) {
          if (x === false || y === false) return fromTri(false)
          if (x === null || y === null) return null
          return fromTri(true)
        }
        if (x === true || y === true) return fromTri(true)
        if (x === null || y === null) return null
        return fromTri(false)
      }
    }
    case "cmp": {
      const a = compile(expr.a, sources, context)
      const b = compile(expr.b, sources, context)
      const op = expr.op
      return (row) => {
        const x = a(row)
        const y = b(row)
        if (x === null || y === null) return null
        const c = compareValues(x, y, false)
        const result =
          op === "=" ? c === 0 : op === "<>" ? c !== 0 : op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0
        return fromTri(result)
      }
    }
    case "between": {
      const e = compile(expr.e, sources, context)
      const lo = compile(expr.lo, sources, context)
      const hi = compile(expr.hi, sources, context)
      const not = expr.not
      return (row) => {
        const x = e(row)
        const l = lo(row)
        const h = hi(row)
        if (x === null || l === null || h === null) return null
        const inside = compareValues(x, l, false) >= 0 && compareValues(x, h, false) <= 0
        return fromTri(not ? !inside : inside)
      }
    }
    case "like": {
      if (expr.pattern.k !== "lit" || expr.pattern.value?.t !== "text") {
        refuse(`${context} uses Like with something other than a text pattern, which DINO does not run.`)
      }
      const regex = likeRegex(expr.pattern.value.v)
      const e = compile(expr.e, sources, context)
      const not = expr.not
      return (row) => {
        const x = e(row)
        if (x === null) return null
        if (x.t !== "text") refuse(`${context} uses Like on ${KIND_NAMES[x.t]}, which DINO does not run.`)
        const match = regex.test(x.v)
        return fromTri(not ? !match : match)
      }
    }
    case "in": {
      const e = compile(expr.e, sources, context)
      const list = expr.list.map((item) => compile(item, sources, context))
      const not = expr.not
      return (row) => {
        const x = e(row)
        if (x === null) return null
        let unknown = false
        for (const item of list) {
          const y = item(row)
          if (y === null) {
            unknown = true
            continue
          }
          if (compareValues(x, y, false) === 0) return fromTri(!not)
        }
        return unknown ? null : fromTri(not)
      }
    }
    case "isnull": {
      const e = compile(expr.e, sources, context)
      const not = expr.not
      return (row) => fromTri((e(row) === null) !== not)
    }
  }
}

// --- Joins --------------------------------------------------------------------

type JoinPair = { a: FieldRef; b: FieldRef }

/** A join's ON: one or more "A.x = B.y" joined by And, one side in each table. */
function joinPairs(on: string, left: Source, right: Source, sources: Source[]): JoinPair[] {
  const context = `the join ${on}`
  if (!on.trim()) refuse(`A join between ${left.label} and ${right.label} has no fields, which DINO cannot run.`)
  const pairs: JoinPair[] = []
  const walk = (expr: Expr) => {
    if (expr.k === "and") {
      walk(expr.a)
      walk(expr.b)
      return
    }
    if (expr.k !== "cmp" || expr.op !== "=" || expr.a.k !== "field" || expr.b.k !== "field") {
      refuse(`The join ${on} is not a join on equal fields, which DINO does not run.`)
    }
    let a = resolveField(sources, expr.a.parts, context)
    let b = resolveField(sources, expr.b.parts, context)
    if (a.source === right && b.source === left) [a, b] = [b, a]
    if (a.source !== left || b.source !== right) refuse(`The join ${on} does not join ${left.label} with ${right.label}.`)
    const ka = fieldKind(a.field.type)
    const kb = fieldKind(b.field.type)
    const numericLike = (k: FieldKind) => k === "number" || k === "bool"
    if (!(ka === kb || (numericLike(ka) && numericLike(kb))) || ka === "other") {
      refuse(`The join ${on} joins ${KIND_NAMES[ka]} with ${KIND_NAMES[kb]}; Access reports a type mismatch.`)
    }
    pairs.push({ a, b })
  }
  walk(parseExpression(on))
  return pairs
}

function joinMatches(pairs: JoinPair[], row: Row): boolean {
  for (const { a, b } of pairs) {
    const x = readField(a, row)
    const y = readField(b, row)
    if (x === null || y === null || compareValues(x, y, false) !== 0) return false
  }
  return true
}

/**
 * Adds `added` to the rows joined so far. `keepOld`: rows with no partner are
 * kept (the old side is the preserved side); `keepNew`: records of `added`
 * with no partner are kept.
 */
// The most combined rows DINO builds for one query, before its criteria are
// applied. A query with no join between its tables combines every record of
// each with every record of the others (1000 x 1000 x 1000 is a billion
// rows), which would exhaust the server; past this it is refused.
export const MAX_COMBINED_ROWS = 200_000

function tooMany(queryName: string, what: string): never {
  refuse(
    `${queryName} ${what} more than ${MAX_COMBINED_ROWS.toLocaleString("en-GB")} combinations of records before its criteria, so DINO does not run it. Check that its tables are joined.`,
  )
}

function joinTable(queryName: string, rows: Row[], added: Source, pairs: JoinPair[], keepOld: boolean, keepNew: boolean): Row[] {
  const out: Row[] = []
  const used = new Set<number>()
  for (const row of rows) {
    let matched = false
    const candidate = new Map(row)
    added.table.rows.forEach((record, index) => {
      candidate.set(added.key, record)
      if (joinMatches(pairs, candidate)) {
        matched = true
        used.add(index)
        out.push(new Map(candidate))
        if (out.length > MAX_COMBINED_ROWS) tooMany(queryName, "joins into")
      }
    })
    if (!matched && keepOld) {
      candidate.set(added.key, null)
      out.push(candidate)
    }
  }
  if (keepNew) {
    const others = rows.length > 0 ? [...rows[0].keys()] : []
    added.table.rows.forEach((record, index) => {
      if (used.has(index)) return
      const candidate: Row = new Map(others.map((key) => [key, null]))
      candidate.set(added.key, record)
      out.push(candidate)
    })
  }
  return out
}

function crossJoin(queryName: string, rows: Row[], added: Source): Row[] {
  if (rows.length * added.table.rows.length > MAX_COMBINED_ROWS) {
    tooMany(queryName, `combines ${added.label} (${added.table.rows.length} records) with no join to the other tables, giving`)
  }
  const out: Row[] = []
  for (const row of rows) {
    for (const record of added.table.rows) {
      const candidate = new Map(row)
      candidate.set(added.key, record)
      out.push(candidate)
    }
  }
  return out
}

function buildRows(query: DatabaseQuery, sources: Source[]): Row[] {
  const byKey = (name: string) => sources.find((s) => s.key === name.toUpperCase())
  const joins = query.joins.map((join) => {
    if (join.kind === "unknown") refuse(`The join between ${join.left} and ${join.right} is of a kind DINO cannot read.`)
    const left = byKey(join.left)
    const right = byKey(join.right)
    if (!left || !right) refuse(`The join between ${join.left} and ${join.right} names a table that is not in the query.`)
    if (left === right) refuse(`The join ${join.on} joins ${left.label} with itself, which DINO does not run.`)
    return { kind: join.kind, left, right, pairs: joinPairs(join.on, left, right, sources) }
  })

  let rows: Row[] = [new Map()]
  const joined = new Set<Source>()
  // Tables that may be missing from a row (the inner side of an outer join).
  const optional = new Set<Source>()
  const pending = [...joins]
  const addCross = (source: Source) => {
    rows = crossJoin(query.name, rows, source)
    joined.add(source)
  }

  while (pending.length > 0) {
    let index = pending.findIndex((j) => joined.has(j.left) !== joined.has(j.right))
    if (index < 0) {
      index = pending.findIndex((j) => joined.has(j.left) && joined.has(j.right))
      if (index >= 0) {
        // Both tables already joined: a second link between them.
        const join = pending[index]
        if (join.kind !== "inner") refuse(`The query's outer joins form a loop, which DINO does not run.`)
        rows = rows.filter((row) => joinMatches(join.pairs, row))
        pending.splice(index, 1)
        continue
      }
      // A new group of tables: start it beside what is joined so far.
      addCross(pending[0].left)
      continue
    }
    const join = pending.splice(index, 1)[0]
    const oldSide = joined.has(join.left) ? join.left : join.right
    const added = oldSide === join.left ? join.right : join.left
    // Which side Access keeps every record of.
    const preserved = join.kind === "left" ? join.left : join.kind === "right" ? join.right : null
    if (join.kind === "inner" && optional.has(oldSide)) {
      refuse("The query has an inner join on the optional side of an outer join; Access reports it as an ambiguous outer join.")
    }
    if (preserved === added && joined.size > 1) {
      refuse("The query has an outer join that keeps a new table's records against several joined tables, which DINO does not run.")
    }
    const ordered = oldSide === join.left ? join.pairs : join.pairs.map(({ a, b }) => ({ a: b, b: a }))
    rows = joinTable(query.name, rows, added, ordered, preserved === oldSide, preserved === added)
    joined.add(added)
    if (preserved === oldSide) optional.add(added)
    if (preserved === added) for (const s of joined) if (s !== added) optional.add(s)
  }
  for (const source of sources) if (!joined.has(source)) addCross(source)
  return rows
}

// --- Running ------------------------------------------------------------------

const CALCULATED = /[+\-*/\\&^]|\b(?:IIF|SUM|COUNT|AVG|MIN|MAX|FIRST|LAST|NZ)\b/i

export function runSelectQuery(snapshot: DatabaseSnapshot, query: DatabaseQuery): QueryRunResult {
  try {
    return run(snapshot, query)
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message }
    throw error
  }
}

function run(snapshot: DatabaseSnapshot, query: DatabaseQuery): QueryRunResult {
  if (query.type !== "select") refuse(`${query.name} is not a select query; DINO only runs select queries.`)
  if (query.groupBy.length > 0 || query.having) refuse(`${query.name} is a Totals query (Group By), which DINO does not run.`)
  if (query.sql === null) refuse(`The SQL of ${query.name} could not be read, so DINO cannot tell whether it uses DISTINCT or TOP.`)
  const head = query.sql.trim().toUpperCase()
  if (!head.startsWith("SELECT")) refuse(`${query.name} is not a select query; DINO only runs select queries.`)
  const select = head.match(/^SELECT\s+(DISTINCTROW|DISTINCT|TOP)\b/)
  if (select) refuse(`${query.name} uses SELECT ${select[1]}, which DINO does not run.`)
  if (/^\s*PARAMETERS\b/i.test(query.sql)) refuse(`${query.name} asks for parameters, which DINO does not run.`)
  if (query.tables.length === 0) refuse(`${query.name} has no tables.`)
  if (query.outputs.length === 0) refuse(`${query.name} shows no fields.`)

  const sources: Source[] = query.tables.map((entry) => {
    const table = snapshot.tables.find((t) => t.name.toUpperCase() === entry.name.toUpperCase())
    if (!table) {
      if (snapshot.queries.some((q) => q.name.toUpperCase() === entry.name.toUpperCase())) {
        refuse(`${query.name} is based on the query ${entry.name}, which DINO does not run.`)
      }
      refuse(`${query.name} uses ${entry.name}, which is not a table in the database.`)
    }
    if (table.rowsTruncated) refuse(`Not all records of ${table.name} were read (${table.rowCount} records), so DINO cannot run ${query.name}.`)
    const unread = new RegExp(`records? of table ${table.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} could not be read`)
    if (snapshot.warnings.some((w) => unread.test(w))) refuse(`Some records of ${table.name} could not be read, so DINO cannot run ${query.name}.`)
    const label = entry.alias ?? table.name
    return { key: label.toUpperCase(), label, table }
  })
  if (new Set(sources.map((s) => s.key)).size !== sources.length) {
    refuse(`${query.name} uses the same table twice without different names, which DINO does not run.`)
  }

  // Shown fields: plain fields or Table.* only.
  type Column = { name: string; ref: FieldRef; alias: boolean }
  const columns: Column[] = []
  for (const output of query.outputs) {
    const context = `the field ${output.expression}`
    let expr: Expr
    try {
      expr = parseExpression(output.expression)
    } catch (error) {
      if (error instanceof Refusal && CALCULATED.test(output.expression)) {
        refuse(`${query.name} has a calculated field (${output.expression}), which DINO does not run.`)
      }
      throw error
    }
    if (expr.k === "star") {
      const expanded = expr.table === null ? sources : sources.filter((s) => s.key === expr.table!.toUpperCase())
      if (expanded.length === 0) refuse(`${output.expression} names a table that is not in ${query.name}.`)
      for (const source of expanded) {
        for (const field of source.table.fields) columns.push({ name: field.name, ref: { source, field }, alias: false })
      }
      continue
    }
    if (expr.k !== "field") refuse(`${query.name} has a calculated field (${output.expression}), which DINO does not run.`)
    const ref = resolveField(sources, expr.parts, context)
    if (fieldKind(ref.field.type) === "other") refuse(`${query.name} shows ${ref.source.label}.${ref.field.name} (${ref.field.type}), which DINO cannot show.`)
    columns.push({ name: output.alias ?? ref.field.name, ref, alias: output.alias !== null })
  }
  // Access names a field Table.Field when two shown fields share a name.
  const counts = new Map<string, number>()
  for (const c of columns) if (!c.alias) counts.set(c.name.toUpperCase(), (counts.get(c.name.toUpperCase()) ?? 0) + 1)
  const names = columns.map((c) => (!c.alias && (counts.get(c.name.toUpperCase()) ?? 0) > 1 ? `${c.ref.source.label}.${c.name}` : c.name))

  const where = query.where ? compile(parseExpression(query.where), sources, "the criteria") : null
  const sorts = query.orderBy.map((o) => {
    const expr = parseExpression(o.expression)
    if (expr.k !== "field") refuse(`${query.name} sorts on a calculation (${o.expression}), which DINO does not run.`)
    return { get: compile(expr, sources, "the sort"), descending: o.descending }
  })

  let rows = buildRows(query, sources)
  if (where) rows = rows.filter((row) => truth(where(row), "the criteria") === true)

  let ties = rows.map(() => 0)
  if (sorts.length > 0) {
    const keyed = rows.map((row) => ({ row, keys: sorts.map((s) => s.get(row)) }))
    const order = (x: (typeof keyed)[number], y: (typeof keyed)[number]) => {
      for (let i = 0; i < sorts.length; i += 1) {
        const a = x.keys[i]
        const b = y.keys[i]
        // Null sorts first ascending, last descending.
        const c = a === null && b === null ? 0 : a === null ? -1 : b === null ? 1 : compareValues(a, b, true)
        if (c !== 0) return sorts[i].descending ? -c : c
      }
      return 0
    }
    keyed.sort(order)
    rows = keyed.map((k) => k.row)
    ties = []
    keyed.forEach((k, i) => ties.push(i === 0 ? 0 : ties[i - 1] + (order(keyed[i - 1], k) === 0 ? 0 : 1)))
  }

  return {
    ok: true,
    columns: names,
    rows: rows.map((row) => columns.map((c) => outputCell(readField(c.ref, row)))),
    ties,
  }
}
