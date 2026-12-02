// The words rule marking shows teachers (rule-marking.ts), shared with the
// lesson editor, which cannot import the server module.

/** What a log line and a job row say of a question with no rules, marked by the AI in 'on' mode. */
export const NO_RULES_AT_MARK = "No rules provided for this question; marked by AI"
/** The note in the lesson editor and the MCP replies when some question has no rules. */
export const ADD_RULES_NOTE = "Add marking rules for each question"

/** "No rules provided for questions: 1a, 1b." */
export function noRulesMessage(labels: string[]): string {
  return `No rules provided for questions: ${labels.join(", ")}.`
}
