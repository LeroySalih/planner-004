// Fuzzy text matching for rule marking (teacher decision, 02-12-2026):
// spelling is judged leniently, but never so far that another word passes
// ("Paid" for "Unpaid", "Grade A" for "Grade B", "House" for "Mouse").
//
// Texts are compared word by word. A word is a run of letters and digits
// (Unicode NFKC, lower case); everything else (every dash type – — - ‐,
// spaces, punctuation) only separates words. Two texts match when:
//   - with all separators removed they are the same ("GulfStar Classes" =
//     "Gulf Star – Classes"); or
//   - they have the same number of words and each word is the same, except
//     that a word of 6 or more letters may have ONE typo (a Damerau-
//     Levenshtein edit: insert, delete, change, or swap two neighbouring
//     letters) that is not in its first 2 characters. A word with a digit,
//     and any word of 1–5 characters, must be exact. The whole text may have
//     at most `allowedTypos` typos: 0 up to 4 letters, 1 up to 10, 2 above
//     (counted on the expected text without separators).
// An empty expected text matches only an empty text.

/** Lower case, letters and digits only. */
export function normaliseFuzzy(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

/** The words of a text: runs of letters and digits, lower case. */
export function fuzzyWords(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

/** The typos allowed in a whole expected text of this many normalised characters. */
export function allowedTypos(length: number): number {
  if (length <= 4) return 0
  if (length <= 10) return 1
  return 2
}

// A word needs at least this many characters before a typo is allowed in it.
export const TYPO_WORD_MIN = 6
// A typo is never allowed in the first characters of a word.
export const TYPO_SAFE_PREFIX = 2

/** Optimal-string-alignment Damerau-Levenshtein distance, stopping early above `limit`. */
export function editDistance(a: string, b: string, limit = Number.POSITIVE_INFINITY): number {
  const x = Array.from(a)
  const y = Array.from(b)
  if (Math.abs(x.length - y.length) > limit) return limit + 1
  const rows: number[][] = [Array.from({ length: y.length + 1 }, (_, j) => j)]
  for (let i = 1; i <= x.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1
      let d = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) d = Math.min(d, rows[i - 2][j - 2] + 1)
      row.push(d)
      best = Math.min(best, d)
    }
    rows.push(row)
    if (best > limit) return limit + 1
  }
  return rows[x.length][y.length]
}

/** Typos between two words: 0, 1, or null when they do not match. */
function wordTypos(actual: string, expected: string): number | null {
  if (actual === expected) return 0
  if (/\p{N}/u.test(expected) || /\p{N}/u.test(actual)) return null
  if (Array.from(expected).length < TYPO_WORD_MIN) return null
  if (actual.slice(0, TYPO_SAFE_PREFIX) !== expected.slice(0, TYPO_SAFE_PREFIX)) return null
  return editDistance(actual, expected, 1) <= 1 ? 1 : null
}

function wordsMatch(actual: string[], expected: string[]): boolean {
  if (actual.length !== expected.length) return false
  const cap = allowedTypos(expected.join("").length)
  let typos = 0
  for (let i = 0; i < expected.length; i++) {
    const t = wordTypos(actual[i], expected[i])
    if (t === null) return false
    typos += t
    if (typos > cap) return false
  }
  return true
}

/** True when `actual` is `expected` up to case, dashes, spaces, punctuation and small typos. */
export function fuzzyEquals(actual: string, expected: string): boolean {
  const a = normaliseFuzzy(actual)
  const e = normaliseFuzzy(expected)
  if (a === e) return true
  if (e.length === 0) return false
  return wordsMatch(fuzzyWords(actual), fuzzyWords(expected))
}

/**
 * True when some run of whole words in `haystack` fuzzy-equals `needle`
 * (the same rules; a run may have up to two words more or fewer, which only
 * matches when it is the same with separators removed).
 */
export function fuzzyContains(haystack: string, needle: string): boolean {
  const words = fuzzyWords(haystack)
  const want = fuzzyWords(needle)
  if (want.length === 0) return true
  const joined = want.join("")
  for (let start = 0; start < words.length; start++) {
    for (let length = Math.max(1, want.length - 2); length <= want.length + 2 && start + length <= words.length; length++) {
      const run = words.slice(start, start + length)
      if (run.join("") === joined) return true
      if (length === want.length && wordsMatch(run, want)) return true
    }
  }
  return false
}

/** True when `word` (one word) is a whole word of `text`, exactly (case and accents of NFKC aside). */
export function hasWord(text: string, word: string): boolean {
  const w = normaliseFuzzy(word)
  return w !== "" && fuzzyWords(text).includes(w)
}
