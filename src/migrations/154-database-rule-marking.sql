-- 154-database-rule-marking.sql
--
-- Rule marking for database assessments. Each question of a
-- database-assessment can carry marking rules: points checked on the pupil's
-- database by code (src/lib/database-assessment/rules/), with no model call.
--
--   * activity_questions.rules: the question's rules (QuestionRulesSchema),
--     null when it has none. Database assessments only; never on a question
--     the teacher marks; its points' marks add up to the question's
--     max_marks. Checked by setAssessmentQuestions.
--
--   * submission_question_rule_results: one row per submission and question,
--     the latest evaluation of the question's rules on the pupil's database
--     (each point pass / fail / undecided, with its reason), replaced when the
--     question is marked again. rules_hash names the rules it ran;
--     `applied` is true when the rules wrote the marks (no model call).
--     Teacher-only, like ai_awarded and marker_evidence.
--
-- Whether the rules run is per activity, body_data.ruleMarking: 'off' (or
-- absent), 'shadow' (rules run and are recorded beside the AI's mark; the AI
-- marks) or 'on' (a question whose points are all decided is marked by the
-- rules; any undecided point and it goes to the AI as before).
--
-- Pupil work, not lesson content: no unit-audit trigger on the results table.
-- activity_questions already has one, so a change of rules stamps the unit.

BEGIN;

ALTER TABLE activity_questions ADD COLUMN IF NOT EXISTS rules jsonb;

CREATE TABLE IF NOT EXISTS submission_question_rule_results (
  submission_id text NOT NULL REFERENCES submissions(submission_id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES activity_questions(question_id) ON DELETE CASCADE,
  rules_hash text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('shadow', 'on')),
  result jsonb NOT NULL,
  decided boolean NOT NULL,
  awarded numeric NOT NULL,
  applied boolean NOT NULL DEFAULT false,
  evaluated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (submission_id, question_id)
);

COMMIT;
