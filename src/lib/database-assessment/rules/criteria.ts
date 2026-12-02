// A small parser for the WHERE text Access stores for a saved query (as
// mdb-queries gives it), turned into criteria rows: the condition as an OR
// of rows, each row an AND of simple conditions on one field, like the Or
// rows of the query design grid. Handles = <> < <= > >=, Between … And …,
// Like, In (…), Not Between / Not Like / Not In, Is [Not] Null, Not, And,
// Or and brackets; literals "text",
// #m/d/yyyy# dates (month first, as Access stores them), numbers and
// True/False/Yes/No. Anything else in a condition (a calculation, a function
// call) is kept as an opaque condition, so a check can say it could not
// decide rather than guess.

export type CriteriaLiteral =
  | { kind: "text"; value: string }
  | { kind: "date"; year: number; month: number; day: number }
  | { kind: "number"; value: number }
  | { kind: "bool"; value: boolean }

export type CriteriaAtom =
  | { field: string; op: "=" | "<>" | "<" | "<=" | ">" | ">=" | "like" | "not_like"; value: CriteriaLiteral }
  | { field: string; op: "between" | "not_between"; low: CriteriaLiteral; high: CriteriaLiteral }
  | { field: string; op: "in" | "not_in"; values: CriteriaLiteral[] }
  | { field: string; op: "is_null" | "is_not_null" }
  | { field: null; op: "opaque"; text: string }

export type CriteriaRows = CriteriaAtom[][]

/** Branches past this make the expansion give up. */
const MAX_ROWS = 64

type Token =
  | { t: "("; pos: number }
  | { t: ")"; pos: number }
  | { t: ","; pos: number }
  | { t: "op"; v: string; pos: number }
  | { t: "word"; v: string; pos: number }
  | { t: "name"; v: string; pos: number }
  | { t: "lit"; v: CriteriaLiteral; pos: number }

const KEYWORDS = new Set(["AND", "OR", "NOT", "BETWEEN", "LIKE", "IN", "IS", "NULL"])

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    const pos = i
    if (c === "(" || c === ")" || c === ",") {
      tokens.push({ t: c, pos } as Token)
      i++
      continue
    }
    if (c === '"' || c === "'") {
      let value = ""
      i++
      for (;;) {
        if (i >= text.length) throw new Error("unclosed text")
        if (text[i] === c) {
          if (text[i + 1] === c) {
            value += c
            i += 2
            continue
          }
          i++
          break
        }
        value += text[i++]
      }
      tokens.push({ t: "lit", v: { kind: "text", value }, pos })
      continue
    }
    if (c === "#") {
      const end = text.indexOf("#", i + 1)
      if (end < 0) throw new Error("unclosed date")
      const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s.*)?$/.exec(text.slice(i + 1, end))
      if (!m) throw new Error("date not understood")
      let year = Number(m[3])
      if (m[3].length === 2) year += year < 30 ? 2000 : 1900
      tokens.push({ t: "lit", v: { kind: "date", month: Number(m[1]), day: Number(m[2]), year }, pos })
      i = end + 1
      continue
    }
    const op = /^(<>|<=|>=|=|<|>)/.exec(text.slice(i))
    if (op) {
      tokens.push({ t: "op", v: op[1], pos })
      i += op[1].length
      continue
    }
    const num = /^-?\d+(\.\d+)?/.exec(text.slice(i))
    if (num && (c !== "-" || tokens.length === 0 || ["op", "(", ","].includes(tokens[tokens.length - 1].t))) {
      tokens.push({ t: "lit", v: { kind: "number", value: Number(num[0]) }, pos })
      i += num[0].length
      continue
    }
    // A name: parts of bare words or [bracketed names] joined by dots.
    if (c === "[" || /[\p{L}_]/u.test(c)) {
      let name = ""
      for (;;) {
        if (text[i] === "[") {
          const end = text.indexOf("]", i)
          if (end < 0) throw new Error("unclosed name")
          name += text.slice(i, end + 1)
          i = end + 1
        } else {
          const w = /^[\p{L}\p{N}_]+/u.exec(text.slice(i))
          if (!w) break
          name += w[0]
          i += w[0].length
        }
        if (text[i] === "." || text[i] === "!") {
          name += "."
          i++
          continue
        }
        break
      }
      const upper = name.toUpperCase()
      if (KEYWORDS.has(upper)) tokens.push({ t: "word", v: upper, pos })
      else if (["TRUE", "YES", "ON"].includes(upper)) tokens.push({ t: "lit", v: { kind: "bool", value: true }, pos })
      else if (["FALSE", "NO", "OFF"].includes(upper)) tokens.push({ t: "lit", v: { kind: "bool", value: false }, pos })
      else tokens.push({ t: "name", v: name, pos })
      continue
    }
    throw new Error(`character ${c} not understood`)
  }
  return tokens
}

type Expr =
  | { k: "or" | "and"; items: Expr[] }
  | { k: "not"; item: Expr }
  | { k: "atom"; atom: CriteriaAtom }

/** The last part of a dotted name, without brackets: MEMBERS.[FIRST NAME] -> FIRST NAME. */
export function fieldPart(name: string): string {
  const parts: string[] = []
  let current = ""
  let inBracket = false
  for (const ch of name) {
    if (ch === "[") inBracket = true
    else if (ch === "]") inBracket = false
    else if (ch === "." && !inBracket) {
      parts.push(current)
      current = ""
      continue
    }
    current += ch
  }
  parts.push(current)
  return parts[parts.length - 1].replace(/^\[|\]$/g, "").trim()
}

const FLIP: Record<string, string> = { "=": "=", "<>": "<>", "<": ">", ">": "<", "<=": ">=", ">=": "<=" }
const NEGATE: Record<string, string> = { "=": "<>", "<>": "=", "<": ">=", ">=": "<", ">": "<=", "<=": ">", is_null: "is_not_null", is_not_null: "is_null",
  like: "not_like", not_like: "like", in: "not_in", not_in: "in", between: "not_between", not_between: "between",
}

function parse(text: string): Expr {
  const tokens = tokenize(text)
  let i = 0
  const peek = () => tokens[i]
  const isWord = (w: string) => peek()?.t === "word" && (peek() as { v: string }).v === w
  const span = (from: number, to: number) => {
    const start = tokens[from]?.pos ?? text.length
    const end = to < tokens.length ? tokens[to].pos : text.length
    return text.slice(start, end).trim()
  }

  function or(): Expr {
    const items = [and()]
    while (isWord("OR")) {
      i++
      items.push(and())
    }
    return items.length === 1 ? items[0] : { k: "or", items }
  }
  function and(): Expr {
    const items = [not()]
    while (isWord("AND")) {
      i++
      items.push(not())
    }
    return items.length === 1 ? items[0] : { k: "and", items }
  }
  function not(): Expr {
    if (isWord("NOT")) {
      i++
      return { k: "not", item: not() }
    }
    return comparison()
  }
  // An operand: a name, a literal, a bracketed expression, or anything else
  // up to the next operator (kept as text).
  type Operand = { kind: "name"; v: string } | { kind: "lit"; v: CriteriaLiteral } | { kind: "expr"; e: Expr } | { kind: "other" }
  function operand(): Operand {
    const tok = peek()
    if (!tok) throw new Error("condition ends early")
    if (tok.t === "(") {
      i++
      const e = or()
      if (peek()?.t !== ")") throw new Error("missing )")
      i++
      if (e.k === "atom" && e.atom.op === "opaque") return { kind: "other" }
      // A bracketed single name stays a name: ((MEMBERS.CITY)="x").
      if (e.k === "atom" && e.atom.field !== null && (e.atom as { op: string }).op === "name") return { kind: "name", v: e.atom.field }
      return { kind: "expr", e }
    }
    if (tok.t === "name") {
      i++
      if (peek()?.t === "(") {
        // A function call: skip its arguments.
        let depth = 0
        do {
          if (peek()?.t === "(") depth++
          if (peek()?.t === ")") depth--
          i++
        } while (depth > 0 && i < tokens.length)
        return { kind: "other" }
      }
      return { kind: "name", v: tok.v }
    }
    if (tok.t === "lit") {
      i++
      return { kind: "lit", v: tok.v }
    }
    throw new Error("operand not understood")
  }
  function comparison(): Expr {
    const start = i
    const left = operand()
    // x Not Between / Not Like / Not In: the positive condition, negated.
    if (isWord("NOT")) {
      const next = tokens[i + 1]
      if (next?.t === "word" && (next.v === "BETWEEN" || next.v === "LIKE" || next.v === "IN")) {
        i++
        return { k: "not", item: rest(start, left) }
      }
    }
    return rest(start, left)
  }
  function rest(start: number, left: ReturnType<typeof operand>): Expr {
    const tok = peek()
    const opaque = (): Expr => ({ k: "atom", atom: { field: null, op: "opaque", text: span(start, i) } })
    if (tok?.t === "op") {
      i++
      const right = operand()
      const op = tok.v
      if (left.kind === "name" && right.kind === "lit") return { k: "atom", atom: { field: fieldPart(left.v), op: op as "=", value: right.v } }
      if (left.kind === "lit" && right.kind === "name") return { k: "atom", atom: { field: fieldPart(right.v), op: FLIP[op] as "=", value: left.v } }
      return opaque()
    }
    if (tok?.t === "word" && tok.v === "BETWEEN") {
      i++
      const low = operand()
      if (!isWord("AND")) throw new Error("Between without And")
      i++
      const high = operand()
      if (left.kind === "name" && low.kind === "lit" && high.kind === "lit") {
        return { k: "atom", atom: { field: fieldPart(left.v), op: "between", low: low.v, high: high.v } }
      }
      return opaque()
    }
    if (tok?.t === "word" && tok.v === "LIKE") {
      i++
      const right = operand()
      if (left.kind === "name" && right.kind === "lit") return { k: "atom", atom: { field: fieldPart(left.v), op: "like", value: right.v } }
      return opaque()
    }
    if (tok?.t === "word" && tok.v === "IN") {
      i++
      if (peek()?.t !== "(") throw new Error("In without a list")
      i++
      const values: CriteriaLiteral[] = []
      let plain = true
      while (peek() && peek().t !== ")") {
        const o = operand()
        if (o.kind === "lit") values.push(o.v)
        else plain = false
        if (peek()?.t === ",") i++
      }
      if (peek()?.t !== ")") throw new Error("missing ) after In")
      i++
      if (left.kind === "name" && plain && values.length > 0) return { k: "atom", atom: { field: fieldPart(left.v), op: "in", values } }
      return opaque()
    }
    if (tok?.t === "word" && tok.v === "IS") {
      i++
      let negated = false
      if (isWord("NOT")) {
        negated = true
        i++
      }
      if (!isWord("NULL")) throw new Error("Is without Null")
      i++
      if (left.kind === "name") return { k: "atom", atom: { field: fieldPart(left.v), op: negated ? "is_not_null" : "is_null" } }
      return opaque()
    }
    if (left.kind === "expr") return left.e
    // A lone name: kept as a marker the caller of operand() turns back into a name.
    if (left.kind === "name") return { k: "atom", atom: { field: left.v, op: "name" } as unknown as CriteriaAtom }
    return opaque()
  }

  const result = or()
  if (i < tokens.length) throw new Error("text after the condition")
  return result
}

function negateAtom(atom: CriteriaAtom): CriteriaAtom {
  if (atom.field !== null && atom.op in NEGATE) return { ...atom, op: NEGATE[atom.op] } as CriteriaAtom
  return { field: null, op: "opaque", text: `Not ${atom.field === null ? atom.text : atom.field}` }
}

function pushNot(e: Expr, negate: boolean): Expr {
  if (e.k === "not") return pushNot(e.item, !negate)
  if (e.k === "atom") return negate ? { k: "atom", atom: negateAtom(e.atom) } : e
  if (!negate) return { k: e.k, items: e.items.map((x) => pushNot(x, false)) }
  return { k: e.k === "and" ? "or" : "and", items: e.items.map((x) => pushNot(x, true)) }
}

function rows(e: Expr): CriteriaRows {
  if (e.k === "atom") {
    const op = (e.atom as { op: string }).op
    return [[op === "name" ? { field: null, op: "opaque", text: String(e.atom.field) } : e.atom]]
  }
  if (e.k === "not") return rows(pushNot(e.item, true))
  if (e.k === "or") {
    const out = e.items.flatMap(rows)
    if (out.length > MAX_ROWS) throw new Error("too many criteria rows")
    return out
  }
  let out: CriteriaRows = [[]]
  for (const item of e.items) {
    const next: CriteriaRows = []
    for (const a of out) for (const b of rows(item)) next.push([...a, ...b])
    if (next.length > MAX_ROWS) throw new Error("too many criteria rows")
    out = next
  }
  return out
}

/** The query's criteria as Or rows of And conditions; [] for no WHERE; null when the text is not understood. */
export function criteriaRows(where: string | null): CriteriaRows | null {
  if (where === null || where.trim() === "") return []
  try {
    return rows(pushNot(parse(where), false))
  } catch {
    return null
  }
}

/**
 * A query's criteria from its WHERE and, for a Totals query, its HAVING (both
 * must hold, so their rows are combined); null when either is not understood.
 */
export function queryCriteriaRows(where: string | null, having: string | null): CriteriaRows | null {
  const w = criteriaRows(where)
  const h = criteriaRows(having)
  if (w === null || h === null) return null
  if (h.length === 0) return w
  if (w.length === 0) return h
  const out: CriteriaRows = []
  for (const a of w) for (const b of h) out.push([...a, ...b])
  return out.length > MAX_ROWS ? null : out
}

/** Compares two literals of the same kind (dates by day); null when they cannot be compared. */
export function compareLiterals(a: CriteriaLiteral, b: CriteriaLiteral): number | null {
  if (a.kind === "number" && b.kind === "number") return a.value - b.value
  if (a.kind === "date" && b.kind === "date") return (a.year - b.year) * 10000 + (a.month - b.month) * 100 + (a.day - b.day)
  if (a.kind === "text" && b.kind === "text") return a.value.toLowerCase() < b.value.toLowerCase() ? -1 : a.value.toLowerCase() > b.value.toLowerCase() ? 1 : 0
  return null
}

export function literalText(literal: CriteriaLiteral): string {
  switch (literal.kind) {
    case "text":
      return `"${literal.value}"`
    case "date":
      return `#${literal.month}/${literal.day}/${literal.year}#`
    case "number":
      return String(literal.value)
    case "bool":
      return literal.value ? "True" : "False"
  }
}

export function atomText(atom: CriteriaAtom): string {
  if (atom.field === null) return atom.text
  switch (atom.op) {
    case "between":
    case "not_between":
      return `${atom.field} ${atom.op === "between" ? "" : "Not "}Between ${literalText(atom.low)} And ${literalText(atom.high)}`
    case "in":
    case "not_in":
      return `${atom.field} ${atom.op === "in" ? "" : "Not "}In (${atom.values.map(literalText).join(", ")})`
    case "is_null":
      return `${atom.field} Is Null`
    case "is_not_null":
      return `${atom.field} Is Not Null`
    case "like":
    case "not_like":
      return `${atom.field} ${atom.op === "like" ? "" : "Not "}Like ${literalText(atom.value)}`
    default:
      return `${atom.field} ${atom.op} ${literalText(atom.value)}`
  }
}
