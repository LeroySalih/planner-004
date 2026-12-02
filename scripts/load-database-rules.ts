// Load a database assessment's marking rules from a rules file
// (scripts/database-assessments/rules/<slug>.json: an object keyed by question
// label, each value a question's rules, QuestionRulesSchema) into the
// activity's questions, and optionally set its rule marking mode.
//
//   npx tsx scripts/load-database-rules.ts --rules <file.json> [--activity-id <id>] [--apply] [--mode off|shadow|on] [--out <result.json>]
//
// Run it through scripts/load-database-rules.sh. Without --activity-id the
// activity is found by its title, "Hand in <SLUG IN CAPITALS> database and
// EVIDENCE" (palm-grove-vets -> Hand in PALM GROVE VETS database and EVIDENCE),
// and must be the only active database assessment with that title.
//
// Every label in the file must be a question of the activity, not marked by
// the teacher, and its points' marks must add up to the question's marks;
// otherwise nothing is written. Without --apply nothing is written: what would
// change is reported, and whether the mode could be set. Questions not in the
// file keep their rules. --mode is set after the rules, and refused (rules
// kept) while a question the AI marks has none.
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"

import { query } from "@/lib/db"
import { readAssessmentQuestions, setAssessmentQuestions } from "@/lib/assessment-paper/store"
import { QuestionRulesSchema, type QuestionRules } from "@/lib/database-assessment/rules/schema"
import {
  RULE_MARKING_MODES,
  ruleCoverage,
  ruleMarkingMode,
  rulesHash,
  setRuleMarkingMode,
  type RuleMarkingMode,
} from "@/lib/database-assessment/rule-marking"
import { noRulesMessage } from "@/lib/database-assessment/rule-messages"

function parseArgs(argv: string[]) {
  const args = { rules: "", activityId: null as string | null, apply: false, mode: null as RuleMarkingMode | null, out: null as string | null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--rules") args.rules = argv[++i] ?? ""
    else if (arg === "--activity-id") args.activityId = argv[++i] ?? null
    else if (arg === "--apply") args.apply = true
    else if (arg === "--mode") {
      const mode = argv[++i] as RuleMarkingMode
      if (!RULE_MARKING_MODES.includes(mode)) throw new Error(`--mode must be one of ${RULE_MARKING_MODES.join(", ")}`)
      args.mode = mode
    } else if (arg === "--out") args.out = argv[++i] ?? null
    else throw new Error(`Unknown argument ${arg}`)
  }
  if (!args.rules) throw new Error("--rules <file.json> is required")
  return args
}

/** palm-grove-vets -> "Hand in PALM GROVE VETS database and EVIDENCE". */
function activityTitleFor(slug: string): string {
  return `Hand in ${slug.replace(/[-_]+/g, " ").trim().toUpperCase()} database and EVIDENCE`
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const slug = path.basename(args.rules, ".json")
  const file = JSON.parse(await readFile(args.rules, "utf8")) as Record<string, unknown>
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error(`${args.rules} is not an object keyed by question label`)
  const out: Record<string, unknown> = { rules: args.rules, mode: args.apply ? "apply" : "dry-run" }

  let activityId = args.activityId
  if (!activityId) {
    const title = activityTitleFor(slug)
    const { rows } = await query<{ activity_id: string }>(
      "select activity_id from activities where type = 'database-assessment' and title = $1 and active is not false",
      [title],
    )
    if (rows.length !== 1) {
      throw new Error(`${rows.length === 0 ? "No" : rows.length} active database assessment${rows.length === 1 ? "" : "s"} called "${title}"; pass --activity-id`)
    }
    activityId = rows[0].activity_id
  }
  const { rows: activityRows } = await query<{ title: string | null; type: string; body_data: unknown }>(
    "select title, type, body_data from activities where activity_id = $1",
    [activityId],
  )
  const activity = activityRows[0]
  if (!activity) throw new Error(`Activity ${activityId} not found`)
  if (activity.type !== "database-assessment") throw new Error(`Activity ${activityId} is a ${activity.type}, not a database assessment`)
  out.activity_id = activityId
  out.title = activity.title

  const questions = await readAssessmentQuestions(activityId)
  const byLabel = new Map(questions.map((q) => [q.label, q]))
  const problems: string[] = []
  const rulesFor = new Map<string, QuestionRules>()
  for (const [label, value] of Object.entries(file)) {
    const question = byLabel.get(label)
    if (!question) {
      problems.push(`${label}: not a question of this activity`)
      continue
    }
    if (question.marking === "teacher") {
      problems.push(`${label}: marked by the teacher, so it takes no rules`)
      continue
    }
    const parsed = QuestionRulesSchema.safeParse(value)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      problems.push(`${label}: the rules are not valid${issue?.path.length ? ` at ${issue.path.join(".")}` : ""}: ${issue?.message ?? "unknown problem"}`)
      continue
    }
    const total = parsed.data.points.reduce((sum, point) => sum + point.marks, 0)
    if (total !== question.maxMarks) problems.push(`${label}: the rules give ${total} marks; the question is worth ${question.maxMarks}`)
    rulesFor.set(label, parsed.data)
  }
  out.problems = problems
  if (problems.length) {
    await finish(args.out, out)
    console.error(`${activity.title} (${activityId}): nothing written.\n  - ${problems.join("\n  - ")}`)
    process.exit(2)
  }

  const added = [...rulesFor.keys()].filter((label) => byLabel.get(label)!.rules === null)
  const changed = [...rulesFor.keys()].filter((label) => {
    const stored = byLabel.get(label)!.rules
    return stored !== null && rulesHash(stored) !== rulesHash(rulesFor.get(label))
  })
  const unchanged = rulesFor.size - added.length - changed.length
  const after = ruleCoverage(
    questions.map((q) => ({ label: q.label, marking: q.marking, rules: rulesFor.get(q.label) ?? q.rules })),
    ruleMarkingMode(activity.body_data),
  )
  out.added = added
  out.changed = changed
  out.unchanged = unchanged
  out.coverage = { text: after.text, missing: after.missing }

  console.log(`${activity.title} (${activityId})`)
  console.log(`  ${args.apply ? "done" : "would"}: rules for ${rulesFor.size} questions (${added.length} new, ${changed.length} changed, ${unchanged} unchanged)`)
  console.log(`  ${after.text} the AI marks${after.missing.length ? `; none for ${after.missing.join(", ")}` : ""}`)

  if (args.apply && (added.length > 0 || changed.length > 0)) {
    const labelOf = new Map(questions.map((q) => [q.questionId, q.label]))
    await setAssessmentQuestions(
      activityId,
      questions.map((q) => ({
        label: q.label,
        maxMarks: q.maxMarks,
        questionText: q.questionText,
        markScheme: q.markScheme,
        dependsOn: q.dependsOnQuestionId ? labelOf.get(q.dependsOnQuestionId) ?? null : null,
        ...(rulesFor.has(q.label) ? { rules: rulesFor.get(q.label) } : {}),
        criteria: q.criteria.map((c) => ({ successCriteriaId: c.successCriteriaId, maxMarks: Number(c.maxMarks) })),
      })),
    )
  }

  if (args.mode) {
    const current = ruleMarkingMode(activity.body_data)
    if (args.mode !== "off" && after.missing.length > 0) {
      out.modeSet = false
      out.modeRefused = noRulesMessage(after.missing)
      console.log(`  rule marking stays ${current}: ${out.modeRefused}`)
    } else if (args.apply) {
      await setRuleMarkingMode(activityId, args.mode)
      out.modeSet = true
      console.log(`  done: rule marking ${args.mode}`)
    } else {
      console.log(`  would: rule marking ${current} -> ${args.mode}`)
    }
  }
  await finish(args.out, out)
  if (out.modeSet === false) process.exit(3)
}

async function finish(file: string | null, out: Record<string, unknown>) {
  if (file) await writeFile(file, JSON.stringify(out, null, 2))
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
