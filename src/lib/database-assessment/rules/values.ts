// Matching a rule's ValueMatch against a value read from the database: a
// record or query-result cell (text as the reader gives it: dates
// DD-MM-YYYY, Yes/No, numbers without trailing zeros), or a literal in a
// query's criteria.

import type { CriteriaLiteral } from "./criteria"
import { fuzzyEquals } from "./fuzzy"
import type { ValueMatch } from "./schema"

export type Cell = string | number | boolean | null | undefined

function plainText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase()
}

/** A number from "450", "450.00", "£1,940.00", "-3"; null when it is not one. */
export function parseNumber(text: string): number | null {
  const cleaned = text.replace(/[£$€,\s]/g, "").replace(/^\((.*)\)$/, "-$1")
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null
  return Number(cleaned)
}

type Ymd = { year: number; month: number; day: number }

/** A date from DD-MM-YYYY or DD/MM/YYYY (day first) or YYYY-MM-DD, any time after it ignored. */
export function parseDate(text: string): Ymd | null {
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T].*)?$/.exec(text.trim())
  if (m) return valid({ day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) })
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(text.trim())
  if (m) return valid({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) })
  return null
}

function valid(d: Ymd): Ymd | null {
  return d.month >= 1 && d.month <= 12 && d.day >= 1 && d.day <= 31 ? d : null
}

function sameDate(a: Ymd, b: Ymd) {
  return a.year === b.year && a.month === b.month && a.day === b.day
}

export function parseBool(text: string): boolean | null {
  const t = text.trim().toLowerCase()
  if (["yes", "true", "-1", "1", "on"].includes(t)) return true
  if (["no", "false", "0", "off"].includes(t)) return false
  return null
}

function cellText(cell: Cell): string | null {
  if (cell === null || cell === undefined) return null
  if (typeof cell === "boolean") return cell ? "Yes" : "No"
  return String(cell)
}

/** True when the cell matches. An empty cell matches only {empty}. */
export function matchCell(cell: Cell, match: ValueMatch): boolean {
  const text = cellText(cell)
  const empty = text === null || text.trim() === ""
  if (typeof match === "object" && "empty" in match) return empty
  if (typeof match === "object" && "not_empty" in match) return !empty
  if (typeof match === "object" && "one_of" in match) return match.one_of.some((m) => matchCell(cell, m))
  if (empty || text === null) return false
  if (typeof match === "string") return plainText(text) === plainText(match)
  if (typeof match === "number") return numberMatches(text, match, 1e-9)
  if (typeof match === "boolean") return (typeof cell === "boolean" ? cell : parseBool(text)) === match
  if ("exact" in match) return text.trim() === match.exact.trim()
  if ("fuzzy" in match) return fuzzyEquals(text, match.fuzzy)
  if ("number" in match) return numberMatches(text, match.number, match.tolerance ?? 1e-9)
  if ("date" in match) {
    const want = parseDate(match.date)
    const got = parseDate(text)
    return want !== null && got !== null && sameDate(want, got)
  }
  return false
}

function numberMatches(text: string, want: number, tolerance: number) {
  const got = parseNumber(text)
  return got !== null && Math.abs(got - want) <= tolerance
}

/** True when a criteria literal matches (a date literal is month first, already parsed). */
export function matchLiteral(literal: CriteriaLiteral, match: ValueMatch): boolean {
  if (typeof match === "object" && "one_of" in match) return match.one_of.some((m) => matchLiteral(literal, m))
  if (typeof match === "object" && ("empty" in match || "not_empty" in match)) return false
  if (typeof match === "object" && "date" in match) {
    const want = parseDate(match.date)
    return literal.kind === "date" && want !== null && sameDate(want, literal)
  }
  if (typeof match === "boolean") {
    if (literal.kind === "bool") return literal.value === match
    if (literal.kind === "number") return match ? literal.value === -1 || literal.value === 1 : literal.value === 0
    // "No" in quotes is text: Access refuses it on a Yes/No field.
    return false
  }
  if (typeof match === "number" || (typeof match === "object" && "number" in match)) {
    const want = typeof match === "number" ? match : match.number
    const tolerance = typeof match === "number" ? 1e-9 : (match.tolerance ?? 1e-9)
    const got = literal.kind === "number" ? literal.value : literal.kind === "text" ? parseNumber(literal.value) : null
    return got !== null && Math.abs(got - want) <= tolerance
  }
  if (literal.kind === "date" || literal.kind === "bool") return false
  return matchCell(String(literal.value), match)
}

export function valueMatchText(match: ValueMatch): string {
  if (typeof match === "string") return `"${match}"`
  if (typeof match === "number") return String(match)
  if (typeof match === "boolean") return match ? "Yes" : "No"
  if ("exact" in match) return `"${match.exact}" exactly`
  if ("fuzzy" in match) return `about "${match.fuzzy}"`
  if ("number" in match) return `${match.number}${match.tolerance ? ` ± ${match.tolerance}` : ""}`
  if ("date" in match) return match.date
  if ("one_of" in match) return `one of ${match.one_of.map(valueMatchText).join(", ")}`
  if ("not_empty" in match) return "not empty"
  return "empty"
}
