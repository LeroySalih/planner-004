# Planner MCP Server

The MCP server exposes the Planner database to AI agents via the Model Context Protocol. It runs as a Next.js App Router route at `/api/MCP`.

## Connection

| Setting | Value |
|---|---|
| Transport | HTTP (SSE for Claude Code, POST for other clients) |
| Auth | OAuth 2.1 (a teacher signs in), or Bearer `MCP_SERVICE_KEY` |
| Production URL | `https://dino.mr-salih.org/api/MCP` |
| Local URL | `http://localhost:3000/api/MCP` |

### Connecting Claude with sign-in (OAuth)

No key is needed. In claude.ai or Claude Desktop open **Settings → Connectors →
Add custom connector** and enter `https://dino.mr-salih.org/api/MCP`. In Claude
Code: `claude mcp add --transport http dino https://dino.mr-salih.org/api/MCP`,
then `/mcp` to sign in.

Claude opens DINO in a browser; sign in as a teacher and press **Allow**. The
connection has full MCP access — there are no scopes. Pupils cannot connect.
Each teacher can see and **Revoke** their connections under *Connected apps* on
their profile page (`/profiles/<userId>`).

How it works (MCP authorization spec 2025-06-18):

| Step | Endpoint |
|---|---|
| Refused request → `401` + `WWW-Authenticate: Bearer resource_metadata=…` | `/api/MCP` |
| Protected resource metadata (RFC 9728) | `/.well-known/oauth-protected-resource` (and path-suffixed variants) |
| Authorization server metadata (RFC 8414) | `/.well-known/oauth-authorization-server` |
| Dynamic client registration (RFC 7591) | `POST /oauth/register` |
| Consent page — sign-in, teacher check, Allow / Deny | `GET /oauth/authorize` |
| Code → tokens (PKCE S256), refresh rotation | `POST /oauth/token` |

- **`APP_ORIGIN` is required in production** (e.g. `APP_ORIGIN=https://dino.mr-salih.org`).
  It is the OAuth issuer and the origin of every advertised URL — discovery
  documents, `WWW-Authenticate`, upload URLs — via `publicOrigin()` in
  `src/lib/public-origin.ts`. Unset, the origin is derived from
  `x-forwarded-host` / `x-forwarded-proto`, which clients control: anyone could
  make the metadata point at their own host. That fallback is for local dev only.
- Registration only accepts Claude's callbacks —
  `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`,
  `https://claude.ai/api/organizations/custom-connectors/oauth/callback` — and
  loopback `http://localhost:<port>/…` / `http://127.0.0.1:<port>/…` for Claude
  Code. A code can therefore only be delivered to Claude. The list is
  `CLAUDE_CALLBACKS` in `src/lib/oauth/server.ts`; the consent form's CSP
  `form-action` in `next.config.ts` must allow the same origins.
- Redirect URIs match exactly, except loopback ones, which match on any port
  (RFC 8252 §7.3) because Claude Code listens on an ephemeral port each session.
- Access tokens last 1 hour, refresh tokens 30 days. Refreshing rotates both in
  place and requires `client_id`; the old refresh token stops working at once,
  and presenting it again revokes the connection (OAuth 2.1 §4.3.1). Only
  SHA-256 hashes are stored (`oauth_tokens`, migration 105).
- A replayed authorization code revokes the connection it was exchanged for.
- The user must still be a teacher when a token is issued, refreshed or used.
- Registration is open, so registrations that never produced a connection are
  pruned after 24 hours (along with expired codes and dead tokens) whenever a
  code is issued.

`verifyMcpAuthorization()` returns the teacher's `userId` for an OAuth token
(`null` for the service key); tools do not use it yet.

The same OAuth server also signs people in to the Kerf Sabre apps as first-party clients with JWT access tokens. MCP clients are unaffected: their tokens stay opaque, teacher only, with no scopes, and a Kerf token is refused by `/api/MCP`. See `docs/KERF-SSO.md`.

### Connecting with the service key (`.mcp.json`)

Scripts and header-configured clients keep using `MCP_SERVICE_KEY`, sent as
`Authorization: Bearer <key>` or `x-mcp-service-key: <key>`:

```json
{
  "mcpServers": {
    "plannerDev": {
      "type": "http",
      "url": "http://localhost:3000/api/MCP",
      "headers": { "Authorization": "Bearer ${MCP_SERVICE_KEY}" }
    },
    "planner": {
      "type": "http",
      "url": "https://dino.mr-salih.org/api/MCP",
      "headers": { "Authorization": "Bearer ${MCP_SERVICE_KEY}" }
    }
  }
}
```

`MCP_SERVICE_KEY` must be exported in the shell session running Claude Code.
When `headers.Authorization` is set Claude Code does not fall back to OAuth.

---

## Audit Log

There is no longer a "unit must be inactive" guard: MCP can edit lessons and
activities in live units, so every call is recorded instead (migration 106).
Each tool call and each upload to the direct upload endpoints writes one row to
`mcp_audit_log`, reads included:

| Column | Meaning |
|---|---|
| `auth_method` | `oauth` (a teacher signed in through a connector) or `service_key` (a script) |
| `user_id`, `user_name`, `user_email` | The signed-in teacher. Name and email are copied at the time of the call, so they survive the profile being deleted. Null for the service key. |
| `oauth_client_id`, `oauth_client_name` | The connector the teacher authorised, e.g. "Claude" |
| `tool` | Tool name, or `file_upload:lesson` / `file_upload:activity` for the upload endpoints |
| `is_write` | `false` for `get_*`, `list_*` and `status`; `true` for everything else |
| `arguments` | The tool input. `base64_content` and any string over 20 000 chars are replaced by their length. |
| `outcome`, `error` | `ok` or `error`, with the message the caller was given |
| `duration_ms` | Time spent in the tool |

A tool that fails returns null payloads with the message as text, rather than
throwing; the log treats that as an `error`. A failed log write is reported to
the server log and never fails the call.

```sql
-- changes made through MCP in the last week, newest first
select created_at, user_name, oauth_client_name, tool, outcome, error, arguments
from mcp_audit_log
where is_write and created_at > now() - interval '7 days'
order by created_at desc;
```

---

## Tools

### Curriculum

#### `get_all_curriculum`
Returns all curriculum summaries.

**Input:** none  
**Output:** `{ curricula: [{ curriculum_id, title, is_active }] }`

---

#### `get_curriculum`
Returns a single curriculum by ID.

**Input:** `{ curriculum_id: string }`  
**Output:** `{ curriculum: { curriculum_id, title, subject, description, is_active } | null }`

---

#### `get_curriculum_id_from_title`
Finds curricula whose title matches a pattern (case-insensitive contains).

**Input:** `{ title: string }`  
**Output:** `{ curricula: [{ curriculum_id, title }] }`

---

#### `get_all_los_and_scs_for_curriculum`
Returns the full LO + SC tree for a curriculum.

**Input:** `{ curriculum_id: string }`  
**Output:** Full nested structure of assessment objectives → learning objectives → success criteria.

---

#### `create_curriculum`
Creates a new curriculum.

**Input:** `{ title: string, subject?: string, description?: string }`  
**Output:** `{ curriculum: { curriculum_id, title, subject, description, is_active } | null }`

---

### Assessment Objectives

#### `list_assessment_objectives`
Lists a curriculum's assessment objectives in display order (`order_index`, then `code`), with the number of active learning objectives under each.

**Input:** `{ curriculum_id: string }`  
**Output:** `{ assessment_objectives: [{ assessment_objective_id, curriculum_id, code, title, order_index, learning_objective_count }] | null }`

---

#### `create_assessment_objective`
Creates a new assessment objective under a curriculum. `order_index` is computed automatically as `MAX + 1`.

**Input:** `{ curriculum_id: string, code: string, title: string }`  
**Output:** `{ assessment_objective: { assessment_objective_id, curriculum_id, code, title, order_index } | null }`

---

#### `update_assessment_objective`
Updates an assessment objective's `code`, `title` and/or `order_index` (display position). Omitted fields keep their current value. (Assessment objectives have no `active` flag, so there is no delete tool.)

**Input:** `{ assessment_objective_id: string, code?: string, title?: string, order_index?: number }`  
**Output:** `{ assessment_objective: { assessment_objective_id, curriculum_id, code, title, order_index } | null }`

---

### Learning Objectives & Success Criteria

#### `create_learning_objective`
Creates a learning objective under an assessment objective. Validates the AO exists. `order_index` computed automatically.

**Input:** `{ assessment_objective_id: string, title: string, spec_ref?: string }`  
**Output:** `{ learning_objective: { learning_objective_id, assessment_objective_id, title, spec_ref, active, order_index } | null }`

---

#### `update_learning_objective`
Updates a learning objective's `title`, `spec_ref`, and/or `active`. Omitted fields keep their current value.

**Input:** `{ learning_objective_id: string, title?: string, spec_ref?: string, active?: boolean }`  
**Output:** `{ learning_objective: { learning_objective_id, assessment_objective_id, title, spec_ref, active, order_index } | null }`

---

#### `delete_learning_objective`
**Soft-delete** — sets `active = false` rather than removing the row, so pupil work and links that reference it are preserved (there are no FK cascades). Reactivate via `update_learning_objective` with `active: true`.

**Input:** `{ learning_objective_id: string }`  
**Output:** `{ learning_objective: { learning_objective_id, active } | null }`

---

#### `create_success_criterion`
Creates a success criterion under a learning objective. Validates the LO exists. `level` must be 1–9. `order_index` computed automatically.

**Input:** `{ learning_objective_id: string, description: string, level: number }`  
**Output:** `{ success_criterion: { success_criteria_id, learning_objective_id, description, level, order_index, active } | null }`

---

#### `update_success_criterion`
Updates a success criterion's `description`, `level` (1–9), `active` and/or `learning_objective_id`. Omitted fields keep their current value.

`learning_objective_id` moves the criterion to another LO, keeping every lesson and activity link and the marks pupils hold against it. The new LO must be in the same curriculum (for a unit's own AO, the same AO). The criterion goes last in the new LO. Each lesson that links the criterion gets the new LO linked, as `add_success_criterion_to_lesson` would, listed in `lessons_linked_to_new_lo`. The old LO stays linked to those lessons; remove it with `remove_learning_objective_from_lesson` if nothing else there uses it.

**Input:** `{ success_criteria_id: string, description?: string, level?: number, active?: boolean, learning_objective_id?: string }`  
**Output:** `{ success_criterion: { success_criteria_id, learning_objective_id, description, level, order_index, active, lessons_linked_to_new_lo } | null }`

---

#### `delete_success_criterion`
**Soft-delete** — sets `active = false` rather than removing the row, preserving referencing pupil work and links. Reactivate via `update_success_criterion` with `active: true`. To remove a criterion from a single lesson or activity without deactivating it entirely, use the unlink tools below.

**Input:** `{ success_criteria_id: string }`  
**Output:** `{ success_criterion: { success_criteria_id, active } | null }`

---

### Units

#### `get_all_units`
Returns all units.

**Input:** none  
**Output:** `{ units: [{ unit_id, title, subject, is_active }] }`

---

#### `get_unit`
Returns one unit, including its description, so a caller can read what `update_unit` will replace.

**Input:** `{ unit_id: string }`  
**Output:** `{ unit: { unit_id, title, subject, description, year, is_active, curriculum_id, curriculum_title, lesson_count } | null }`

`lesson_count` counts active standard lessons, not interventions.

---

#### `get_unit_by_title`
Finds units whose title matches a pattern (case-insensitive contains).

**Input:** `{ title: string }`  
**Output:** `{ units: [{ unit_id, title, subject, is_active }] }`

---

#### `create_unit`
Creates a new unit. **Always created with `is_active = false`** — the teacher must activate via the app UI after review.

**Input:** `{ title: string, subject: string, description?: string, year?: number }`  
**Output:** `{ unit: { unit_id, title, subject, description, year, is_active } | null }`

---

#### `update_unit`
Changes a unit's title and/or description. Omitted fields are left unchanged; `description: ""` clears it. An empty title is rejected.

**Input:** `{ unit_id: string, title?: string, description?: string }`  
**Output:** `{ unit: { unit_id, title, subject, description, year, is_active } | null }`

---

### Unit audits

An auditor checks a unit and its lessons and records a pass, or a fail with the actions that would fix it. The status is derived (migration 123):

| `status` | Meaning |
|---|---|
| `audited` | The last audit passed and nothing has changed since. |
| `failed` | The last audit failed and nothing has changed since; `actions` say what to fix. |
| `not_audited` | Never audited, or the unit or its lessons changed after the last audit. `last_result`, `audited_at` and `actions` still describe that audit, so a failed audit's actions remain the to-do list. |

A change is anything to the unit itself (title, subject, description, year, curriculum, active), its lessons (added, removed, retitled, reordered, (de)activated, moved), their activities, links, LO and SC links, and unit, lesson and activity files. Making a lesson public or hiding it from pupils is not a change; nor is pupils' work, an intervention lesson, or editing a shared LO/SC's wording on the curriculum page. Database triggers record changes, so every route (app, MCP, AI chat) counts.

Audit shape: `{ unit_id, unit_title, subject, status, last_result: "passed" | "failed" | null, audited_at, audited_by, changed_at, actions: [{ action, lesson_id, lesson_title }] }`. Times are ISO; `audited_by` is the signed-in teacher's name, null over the service key.

#### `get_unit_audit`
**Input:** `{ unit_id: string }`  
**Output:** `{ audit: Audit | null }`

---

#### `list_unit_audits`
Every active unit's audit, optionally filtered. `status: "not_audited"` lists the units that need auditing.

**Input:** `{ subject?: string, curriculum_id?: string, status?: "audited" | "failed" | "not_audited" }`  
**Output:** `{ audits: Audit[] }`

---

#### `record_unit_audit`
Records an audit. `passed` takes no actions; `failed` needs at least one (at most 100). Each action says what must change and, when it concerns one lesson, carries that lesson's id, which must be a lesson of the unit. The actions replace those of the previous audit.

`started_at` is when the auditor began reading the unit (at most a day ago). The audit is stamped with it, so an edit made while the audit ran leaves the unit `not_audited`. An auditor that fixes things itself should make the fixes first, then read and record, or the pass will read as stale.

**Input:** `{ unit_id: string, result: "passed" | "failed", actions?: [{ action: string, lesson_id?: string }], started_at?: string }`  
**Output:** `{ audit: Audit | null }`

---

### Lessons

#### `get_lessons_for_unit`
Lists all lessons for a unit. `sub_unit_id` is the sub unit a lesson is grouped under, or null.

**Input:** `{ unit_id: string }`  
**Output:** `{ lessons: [{ lesson_id, unit_id, title, description, is_active, order_index, sub_unit_id }] }`

---

#### `get_lesson_objectives`
Returns everything linked to a lesson: its learning objectives, the success criteria under each (ordered as in the curriculum), and which of the lesson's active activities use each criterion. A criterion that only an activity links is still listed, with `linked_to_lesson: false`; likewise an LO reached only through one of its criteria. Use it to confirm links after `add_success_criterion_to_lesson` and to find stale ones.

**Input:** `{ lesson_id: string }`  
Also returns the lesson's `description` (null if unset), so a caller can write one from the objectives and criteria with `update_lesson`.

**Output:** `{ lesson: { lesson_id, unit_id, title, description, learning_objectives: [{ learning_objective_id, assessment_objective_code, title, active, linked_to_lesson, success_criteria: [{ success_criteria_id, description, level, active, linked_to_lesson, activities: [{ activity_id, title, type }] }] }] } | null }`

---

#### `create_lesson`
Creates a lesson under a unit. Appended at the end of the unit's lesson order.

**Input:** `{ unit_id: string, title: string, description?: string }`  
**Output:** `{ lesson: { lesson_id, unit_id, title, description, is_active, order_index } | null }`

---

#### `update_lesson`
Changes a lesson's title and/or description. Omitted fields are left unchanged, and `description: ""` clears it. An empty title is rejected.

The description (`lessons.description`, migration 124) is one short sentence telling pupils what they will achieve in the lesson. Write it from the lesson's learning objectives and success criteria (`get_lesson_objectives`). It appears under the title on the pupil lesson page. It is limited to 300 characters; a longer one is refused. Changing it makes the unit "not audited", like any other lesson content.

**Input:** `{ lesson_id: string, title?: string, description?: string }`  
**Output:** `{ lesson: { lesson_id, unit_id, title, description, is_active, order_index } | null }`

---

#### `reorder_lessons`
Sets the order of a unit's lessons. `lesson_ids` must list every active lesson in the unit exactly once, first to last. A partial list, a duplicate, an inactive lesson, or an id from another unit is rejected and nothing changes. Inactive lessons keep their relative order after the active ones. Interventions aren't part of the unit's order and are left alone. A sub unit's lessons are kept together: each sub unit sits where its first lesson lands, so the saved order can differ from `lesson_ids` when a sub unit's lessons were split. Returns the lessons in their new order.

**Input:** `{ unit_id: string, lesson_ids: string[] }`  
**Output:** `{ lessons: [{ lesson_id, unit_id, title, is_active, order_index, sub_unit_id }] | null }`

---

#### `add_success_criterion_to_lesson`
Links a success criterion to a lesson. The parent learning objective is automatically linked to the lesson if not already present.

**Input:** `{ lesson_id: string, success_criteria_id: string }`  
**Output:** `{ link: { lesson_id, success_criteria_id, learning_objective_id, lo_already_linked, sc_already_linked } | null }`

---

#### `remove_success_criterion_from_lesson`
Unlinks a success criterion from a lesson (deletes the `lesson_success_criteria` row only; the criterion and the lesson's learning-objective link are left intact). `removed` is `false` if no such link existed.

**Input:** `{ lesson_id: string, success_criteria_id: string }`  
**Output:** `{ lesson_id, success_criteria_id, removed }`

---

#### `remove_learning_objective_from_lesson`
Unlinks a learning objective from a lesson. The lesson's links to that LO's success criteria go with it, because a criterion left linked would show the LO again. The LO itself is untouched. `removed` is `false` if the lesson linked neither the LO nor any of its criteria.

Activity links are left alone: removing one changes what the activity is marked against. Activities in the lesson still linked to one of the LO's criteria are listed in `activities_still_linked`, and `get_lesson_objectives` keeps showing the LO through them with `linked_to_lesson: false`. Unlink them with `remove_success_criterion_from_activity` if they should go too.

**Input:** `{ lesson_id: string, learning_objective_id: string }`  
**Output:** `{ result: { lesson_id, learning_objective_id, removed, success_criteria_unlinked: string[], activities_still_linked: [{ activity_id, title, success_criteria_id }] } | null }`

---

### Sub units

A sub unit groups a unit's lessons for planning (migration 126). Teachers see
it on the unit page; pupils see it as a section heading on My Units. It is
structure only: reports and progress never read it, and lessons keep one
order across the whole unit, so numbering and scores don't change.

A lesson is in at most one sub unit of its own unit, or in none. A sub unit's
lessons always sit together in the unit's order, at the place of its first
lesson. The rules are in `src/lib/sub-units/store.ts`, shared with the unit page.

**Workflow:** `list_sub_units` → `create_sub_unit` → `set_lesson_sub_unit` for
each lesson → `get_lessons_for_unit` to check.

#### `list_sub_units`
A unit's sub units, active and inactive, each with its lessons in order.

**Input:** `{ unit_id: string }`  
**Output:** `{ sub_units: [{ sub_unit_id, unit_id, title, description, active, lessons: [{ lesson_id, title, is_active, order_index }] }] | null }`

---

#### `create_sub_unit`
Adds an empty, active sub unit. Description is optional, at most 300 characters.

**Input:** `{ unit_id: string, title: string, description?: string }`  
**Output:** `{ sub_unit: { sub_unit_id, unit_id, title, description, active } | null }`

---

#### `update_sub_unit`
Changes the title or description, or switches the sub unit on or off.
Omitted fields are unchanged; `description: ""` clears it.

Switching off (`active: false`) needs `lessons`:

| `lessons` | Its lessons |
|---|---|
| `ungroup` | return to the unit, still active |
| `deactivate` | become inactive and stay in the sub unit |

Switching back on doesn't reactivate lessons.

**Input:** `{ sub_unit_id: string, title?: string, description?: string, active?: boolean, lessons?: "ungroup" | "deactivate" }`  
**Output:** `{ sub_unit: { sub_unit_id, unit_id, title, description, active } | null }`

---

#### `set_lesson_sub_unit`
Puts a lesson in a sub unit of its own unit, or takes it out with
`sub_unit_id: null`. It joins at the end of the sub unit; taken out, it sits
just after it. A sub unit from another unit, or an intervention, is refused.
Returns the unit's lessons in their new order.

**Input:** `{ lesson_id: string, sub_unit_id: string | null }`  
**Output:** `{ lessons: [{ lesson_id, unit_id, title, description, is_active, order_index, sub_unit_id }] | null }`

---

### Activities

#### `get_activities_for_lesson`
Lists all active activities for a lesson.

**Input:** `{ lesson_id: string }`  
**Output:** `{ activities: [{ activity_id, lesson_id, title, type, order_index, is_summative, active }] }`

---

#### `get_activity`
Returns one activity in full: its `body_data` (Display Text's `text` and `displayType`, a question and model answer, MCQ options, flashcards, …), teacher `notes`, `max_marks` and linked success criteria. `get_activities_for_lesson` stays a short list without bodies.

To change part of `body_data`, pass only the changed fields to `update_activity` rather than resending the whole body. A body holding inline base64 images can be too large to read or resend; run `move_activity_images_to_files` first.

**Input:** `{ activity_id: string }`  
**Output:** `{ activity: { activity_id, lesson_id, title, type, order_index, is_summative, active, body_data, notes, max_marks, success_criteria: [{ success_criteria_id, description, sc_type }] } | null }`

---

#### `create_activity`
Creates an activity under a lesson.

Scorable types: `multiple-choice-question`, `short-text-question`, `text-question`, `long-text-question`, `upload-file`, `upload-url`, `feedback`, `sketch-render`, `group-items`, `matcher`, `sequence`, `assessment-paper` (see *Assessment paper activities*), `powerpoint-assessment` (see *PowerPoint assessment activities*), `database-assessment` (see *Database assessment activities*)  
Non-scorable types: `text`, `display-image`, `display-webpage`, `display-flashcards`, `file-download`, `show-video`, `voice`, `share-my-work`, `review-others-work`, `display-section`

`do-flashcards` is a legacy type. Asking for one returns an error and nothing is written. Existing do-flashcards activities still work. The list of legacy types is `LEGACY_ACTIVITY_TYPES` in `src/dino.config.ts`.

Setting `is_summative = true` on a non-scorable type returns an error without writing to the DB.

`max_marks` sets the marks the activity is out of, for example 6 for a "(6 marks)" question. If it is left out, a `short-text-question` is out of 3 and every other type out of 1, the same defaults as the app's form. It is refused for non-scorable types and for `matcher` and `group-items`, which are always worth one mark per pair or item. Linking success criteria afterwards replaces it with the marks the criteria are worth.

**Input:** `{ lesson_id: string, type: ActivityType, title?: string, body_data?: object, ai_marking?: boolean, marking_prompt?: string, is_summative?: boolean, max_marks?: number }`  
**Output:** `{ activity: { activity_id, lesson_id, title, type, order_index, is_summative, active } | null }`

##### Upload File (`upload-file`) and AI marking
`body_data` is `{ "instructions": "<what to upload>" }`. An upload-file is marked by the teacher unless `ai_marking` is `true`. Then every upload by a pupil (or by a teacher for them) queues one AI mark per success criterion of the pupil's current files, against `marking_prompt`. They are stored as `body_data.aiMarking` and `body_data.markingGuidance`, which `get_activity` returns. `ai_marking` and `marking_prompt` are for upload-file only; MCP may send `ai_marking` as the string `"true"` or `"false"`.

- `ai_marking: true` needs a marking prompt, given in the same call or already stored. Without one it is refused with `INVALID_BODY_DATA` (`body_data.markingGuidance`) and nothing is written. `ai_marking: false` keeps the stored prompt.
- The AI reads images (png, jpeg, webp, gif), PDFs and text files (txt, csv, md, py, html, css, js, json). Other types (docx, pptx, zip …) are skipped: the readable files are marked and the prompt names the skipped ones as not shown, so the feedback can flag work the AI could not see. Only when no current file is readable is no model called; the submission then shows `marking-error` with *AI can't read .docx files; mark this yourself.*
- An activity with no success criteria is not sent for marking.

##### Flashcard body_data format
`display-flashcards` stores card content as a `lines` string. Each line with `**answer**` syntax becomes one card:

```json
{
  "lines": "The **mitochondria** is the powerhouse of the cell\nPhotosynthesis converts **light energy** into chemical energy"
}
```

##### Display Web Page (`display-webpage`)
A web page activity shows one uploaded HTML file, a link to a website, or both. `body_data` is `{ "htmlFile"?: string, "url"?: string }`.

1. `create_activity` with `type: "display-webpage"`. Pass `body_data: { "url": "https://…" }` for a link, or no `body_data` if it will only have a page.
2. Upload one `.html` or `.htm` file with any activity upload route (the one-time upload link is easiest). Any other extension is refused.

The upload sets `htmlFile` to the new file and keeps `url`. A web page holds a single file, so uploading again replaces the page and deletes the old file. The result's `url` is `/api/activity-webpage/<activity_id>`, the sandboxed route that opens the page. It runs with scripts allowed but no network access and no access to DINO, so the page must be self-contained, with inline CSS, JS and `data:` images.

##### Limits on body_data
`group-items`, `matcher` and `sequence` bodies are checked against the same Zod schemas the app uses to display and mark them (`src/types/index.ts`). Before this check, MCP saved a body that broke these limits, for example a group-items activity with 13 items. The tool reported success, but the app could not parse the activity, so it failed without any message.

| Type | Field | Allowed |
|---|---|---|
| `group-items` | `groups` | 2–4 |
| `group-items` | `items` | 2–12, each `groupId` must match a group |
| `group-items` | item `text` / group `name` | ≤ 200 / ≤ 100 characters |
| `matcher` | `pairs` | 2–8 |
| `sequence` | `terms` | 2–12 |

A body that breaks a limit is refused and nothing is written. The result has `isError: true`, and the text starts with the code:

```
Error [LIMIT_EXCEEDED] body_data.items has 13 items, but a group-items activity allows at most 12 items. Split the content across more than one activity.
```

`structuredContent.error` is `{ code, field, limit, received }`. `code` is one of:
- `LIMIT_EXCEEDED`: too many entries or characters;
- `BELOW_MINIMUM`: too few;
- `INVALID_BODY_DATA`: a missing field, a wrong type, or a `groupId` that doesn't match a group.

`update_activity` applies the same checks.

---

#### `update_activity`
Updates an existing activity. Only provided fields are changed. Setting `is_summative = true` on a non-scorable type is rejected.

- **Patch `body_data`** without resending it. `question`, `model_answer`, `mcq_options` and `correct_option_id` set the question fields (stored as `question`, `modelAnswer`, `options`, `correctOptionId`). `body_data_patch` sets any other top-level fields; a field set to `null` is removed. Everything else in the body, such as images, is kept.
- **Replace `body_data`** as a whole with `body_data`. It cannot be combined with the patch fields.
- **Change `type`.** This is refused once pupils have submitted work for the activity. The body must suit the new type, so pass it in the same call. For example, a text activity holding a video link becomes `type: "show-video"` with `body_data: { fileUrl: "https://…" }`. A patch keeps the old type's fields, so pass `body_data` to drop them. `max_marks` resets to the new type's default (short-text-question 3, others 1), or to what its success criteria, pairs or items are worth. A change to a non-scorable type clears `is_summative`.

- **AI marking of an upload-file:** `ai_marking` and `marking_prompt` set `body_data.aiMarking` and `body_data.markingGuidance` (see *Upload File and AI marking* under `create_activity`). They can be combined with a patch or a replacement body.

The resulting body is checked as `create_activity` checks it. A short-text-question needs `question` and `modelAnswer`; a multiple-choice question needs `question`, 2–4 options and a `correctOptionId` naming one of them; a show-video needs an http(s) `fileUrl`. An upload-code or upload-spreadsheet activity needs `task` and `markingGuidance`, on create as well as update, because the AI marker cannot mark without them; an activity created without them used to fail every pupil submission.

**Input:** `{ activity_id: string, title?: string | null, type?: string, question?: string, model_answer?: string, mcq_options?: [{ id, text, imageUrl? }], correct_option_id?: string, body_data_patch?: object, body_data?: object | null, ai_marking?: boolean, marking_prompt?: string, is_summative?: boolean }`  
**Output:** `{ activity: { activity_id, lesson_id, title, type, order_index, is_summative, active } | null }`

A new `body_data` on a `matcher` or `group-items` also resets `max_marks` to the new pair or item count, as in the app.

---

#### `get_activity_marking_prompt`
Returns an activity's marking prompt: the teacher's instructions the AI marker sends to the model with each pupil's work, stored as `body_data.markingGuidance`.

| Type | Prompt | Also returned |
|---|---|---|
| `short-text-question` | optional | `model_answer`, which the marker sends too (change it with `update_activity` `model_answer`) |
| `upload-code`, `upload-spreadsheet` | required | |
| `upload-worksheet` | required unless a marking guidance template is chosen | `marking_guidance_template { id, title, content }`, sent before the prompt |
| `mark-worksheet` | optional | `marking_guidance_template` |
| `upload-file` | required while `ai_marking` is on, unused while it is off | `ai_marking` |

A prompt written in the lesson editor may hold HTML. An assessment paper, PowerPoint or database assessment has a mark scheme per question instead (`get_assessment_activity`, `set_assessment_activity_questions`): `has_marking_prompt` is `false` and `note` says so. Any other type is not AI-marked and has no prompt.

**Input:** `{ activity_id: string }`  
**Output:** `{ marking_prompt: { activity_id, lesson_id, title, type, ai_marked, has_marking_prompt, marking_prompt: string | null, prompt_required, ai_marking: boolean | null, model_answer: string | null, marking_guidance_template: { id, title, content } | null, note } | null }`

---

#### `set_activity_marking_prompt`
Sets the marking prompt of an activity of one of the types above, through `update_activity`'s save path, so the body is checked as there and as in the lesson editor. The prompt is trimmed; an empty one removes it where the type allows and is refused where it is required. For an upload-file, `ai_marking` turns *Mark with AI* on (needs a prompt, given or stored) or off (the prompt is kept); it is refused on other types.

`remark` (default `true`): when the prompt text changed, each pupil's **latest** submission already sent for marking (`mark_status` set) is sent to the AI marker again through `enqueueMarkingTasks`, one `ai_mark` job per criterion. Not a submission a teacher has marked on every criterion, and nothing for an upload-file with `ai_marking` off. The marker's criterion rows go and a waiting job for the same criterion is replaced, never doubled. `false` saves the prompt only: existing marks and comments stay, and marking from then on uses the new prompt. Either way a teacher's criterion marks, comments and whole-activity overrides are kept.

Refused with `isError` and nothing written for question-marked types (set each question's `mark_scheme` with `set_assessment_activity_questions`), for types not marked by AI, and when neither `marking_prompt` nor `ai_marking` is given. A body check failure carries `error.code` as `update_activity`'s does.

**Input:** `{ activity_id: string, marking_prompt?: string, ai_marking?: boolean, remark?: boolean }`  
**Output:** as `get_activity_marking_prompt`, plus `remarking: { remark, prompt_changed, submissions_queued, skipped_teacher_marked }`. No pupil names.

---

#### `set_activity_max_marks`
Sets the marks an existing activity is out of. Marks pupils already hold are rescaled with it (`rescaleStoredMarks`), so a pupil on full marks stays on full marks.

Refused with `isError` and nothing written:
- for non-scorable types;
- for `matcher` and `group-items`, whose marks come from their pairs and items;
- for an activity with success criteria linked. Its `max_marks` is derived from them (binary = 1, levelled = 1 per descriptor), so change the criteria instead.

**Input:** `{ activity_id: string, max_marks: number }`  
**Output:** `{ activity: { activity_id, type, title, previous_max_marks, max_marks, rescaled_submissions } | null }`

---

#### `add_success_criterion_to_activity`
Links a success criterion to an activity via `activity_success_criteria`. Validates both exist. Silently skips if already linked.

**Input:** `{ activity_id: string, success_criteria_id: string }`  
**Output:** `{ link: { activity_id, success_criteria_id, already_linked } | null }`

---

#### `remove_success_criterion_from_activity`
Unlinks a success criterion from an activity (deletes the `activity_success_criteria` row only; the criterion itself is untouched). `removed` is `false` if no such link existed.

**Input:** `{ activity_id: string, success_criteria_id: string }`  
**Output:** `{ activity_id, success_criteria_id, removed }`

---

#### `reorder_activities`
Sets the order of a lesson's activities. `activity_ids` must list every active activity in the lesson exactly once, first to last — a partial list, a duplicate, or an id from another lesson is rejected and nothing changes. Inactive activities keep their relative order after the active ones. Returns the activities in their new order.

**Input:** `{ lesson_id: string, activity_ids: string[] }`  
**Output:** `{ activities: [{ activity_id, lesson_id, title, type, order_index, is_summative, active }] | null }`

---

#### `remove_activity`
Permanently deletes an activity and its `activity_success_criteria` links.

**Input:** `{ activity_id: string, lesson_id: string }`  
**Output:** `{ removed: { activity_id, lesson_id } | null }`

---

### File Uploads

Two strategies are supported depending on the client's capabilities:

#### Strategy A — base64 (small files only, ≤ ~18 KB raw)

##### `upload_lesson_file`
Uploads a base64-encoded file to the lesson's private teacher file store. Not visible to pupils. Max 5 MB.

**Input:** `{ lesson_id: string, file_name: string, base64_content: string, content_type?: string }`  
**Output:** `{ file: { lesson_id, file_name, size_bytes, url } | null }`

##### `upload_activity_file`
Uploads a base64-encoded file to a `file-download` activity (so pupils can download it) a `display-image` activity (to set its image), or a `display-webpage` activity (its HTML page). Max 5 MB.

**Input:** `{ lesson_id: string, activity_id: string, file_name: string, base64_content: string, content_type?: string }`  
**Output:** `{ file: { activity_id, lesson_id, file_name, size_bytes, url } | null }`

---

#### Strategy D — one-time upload link (recommended for files Claude makes)

For a file that exists only in Claude's code sandbox, such as a deck it has just built. The sandbox has no copy of the connector's credentials, so the link carries its own narrow permission (migration 107):

##### `create_activity_file_upload_link`
**Input:** `{ lesson_id: string, activity_id: string, file_name?: string }`  
**Output:** `{ link: { upload_url, expires_at, max_bytes, instructions } | null }`

##### `create_lesson_file_upload_link`
**Input:** `{ lesson_id: string, file_name?: string }`  
**Output:** `{ link: { upload_url, expires_at, max_bytes, instructions } | null }`

Then, from the sandbox:

```bash
curl -sS -F "file=@deck.pptx" "<upload_url>"
# or raw bytes:
curl -sS -X PUT --data-binary @deck.pptx "<upload_url>?file_name=deck.pptx"
```

- A link accepts **one** file, for the one activity or lesson it was made for, and expires after **15 minutes**. A failed upload releases the link so it can be retried before expiry.
- Only a SHA-256 hash of the token is stored (`mcp_upload_links`). The link records the teacher who asked for it, and the upload is logged in `mcp_audit_log` as `file_upload:link` under that teacher.
- Max 5 MB. HTML and SVG are refused, because uploads are served inline from DINO's origin.
- If curl cannot connect, the sandbox's network allowlist is blocking DINO's host. In Claude's settings, allow the domain (e.g. `dino.mr-salih.org`) for code execution.

---

#### Strategy C — by link (recommended for Claude Desktop / claude.ai)

Claude's chat apps cannot reliably pass a file of more than a few hundred KB as base64, and their sandbox does not hold the connector's credentials, so neither strategy A nor B works from there. These tools take a link and DINO downloads the file itself.

##### `upload_activity_file_from_url`
Downloads a file into a `file-download`, `display-image` or `display-webpage` activity. A link that serves HTML as `text/html` is still refused, because that is usually a viewer or sign-in page rather than the file; use a one-time upload link for an HTML page instead.

**Input:** `{ lesson_id: string, activity_id: string, url: string, file_name?: string }`  
**Output:** `{ file: { activity_id, lesson_id, file_name, size_bytes, url } | null }`

##### `upload_lesson_file_from_url`
Downloads a file into the lesson's private teacher file store.

**Input:** `{ lesson_id: string, url: string, file_name?: string }`  
**Output:** `{ file: { lesson_id, file_name, size_bytes, url } | null }`

What the link may be:

- A Google Drive file shared **"Anyone with the link"** — its ordinary share link is rewritten to the download URL.
- A Google Slides / Docs / Sheets link, exported as `.pptx` / `.docx` / `.xlsx`.
- Any other public `https://` direct download link.

`file_name` defaults to the name the server sends (`Content-Disposition`), then the URL path, and is reduced to one safe path segment either way. Max 5 MB, as for every MCP upload.

Because the server makes the request, `src/lib/mcp/file-input.ts` guards it against SSRF: `https` on port 443 only, no credentials in the URL, and every address the host resolves to must be public — checked inside the socket's own DNS lookup so a name cannot rebind to a private address after the check. Redirects (max 5) are re-checked hop by hop. Responses that are web pages (`text/html`, usually a viewer or sign-in page) and SVGs (which can carry script and are served inline) are refused.

---

#### Strategy B — direct multipart POST (recommended for larger files)

Use the info tools to get the upload parameters, then POST the file directly — no base64 encoding, no token-limit issues.

The info tools return **no credential**. Send the same `Authorization` header
the client already uses for the MCP connection — the service key or the
teacher's OAuth access token. (They once returned the service key, which handed
a never-expiring master key to any OAuth-connected client.)

##### `get_lesson_file_upload_info`
Returns everything needed to POST a file directly to the lesson teacher file store.

**Input:** `{ lesson_id: string }`  
**Output:**
```json
{
  "upload_url": "https://dino.mr-salih.org/api/MCP/files/lesson",
  "method": "POST",
  "form_fields": { "lesson_id": "<lesson_id>" },
  "instructions": "Send a multipart/form-data POST with your MCP Authorization header. File field name: 'file'. Max 5 MB."
}
```

##### `get_activity_file_upload_info`
Returns everything needed to POST a file directly to a `file-download`, `display-image` or `display-webpage` activity. The route uses the same `uploadActivityFile` as the upload tools, so the checks and `body_data` updates are identical.

**Input:** `{ lesson_id: string, activity_id: string }`  
**Output:**
```json
{
  "upload_url": "https://dino.mr-salih.org/api/MCP/files/activity",
  "method": "POST",
  "form_fields": { "lesson_id": "<lesson_id>", "activity_id": "<activity_id>" },
  "instructions": "Send a multipart/form-data POST with your MCP Authorization header. File field name: 'file'. Max 5 MB. Activity must be type file-download, display-image or display-webpage."
}
```

##### Direct upload endpoints (auth: `MCP_SERVICE_KEY` or an OAuth access token, as Bearer)

| Endpoint | Purpose |
|---|---|
| `POST /api/MCP/files/lesson` | Upload to lesson teacher file store |
| `POST /api/MCP/files/activity` | Upload to a `file-download`, `display-image` or `display-webpage` activity |

---

### File Downloads

#### `list_lesson_files`
Lists a lesson's teacher files: its private lesson files (`activity_id: null`) and the files attached to its activities. Pupils' uploaded work, which is stored one folder below each activity, is never listed or downloadable.

**Input:** `{ lesson_id: string }`  
**Output:** `{ files: [{ lesson_id, activity_id, activity_title, activity_type, file_name, size_bytes, content_type, updated_at }] | null }`

#### `get_lesson_file_download_link`
Returns a one-time link that downloads one file from `list_lesson_files` with a plain `curl` GET and no credentials, for Claude's code sandbox. Pass `lesson_id`, `activity_id` (omit it for a lesson file) and `file_name` exactly as listed.

This is the second deliberate exception to "no credentials in tool output", alongside the upload links: one file, single use, 15 minutes, only a SHA-256 hash stored (`mcp_download_links`, migration 112). The download is logged in `mcp_audit_log` as `file_download:link`, attributed to the teacher who asked for the link. The file is always served as an `application/octet-stream` attachment. A failed download gives the link back for a retry.

**Input:** `{ lesson_id: string, activity_id?: string, file_name: string }`  
**Output:** `{ link: { download_url, expires_at, file, instructions } | null }`

Endpoint: `GET /api/MCP/download/<token>`. The same endpoint serves `create_assessment_activity_class_feedback_link`'s class feedback PDF.

---

### Removing files

#### `remove_lesson_file`
Deletes one of a lesson's private teacher files, such as an old deck or a timestamped copy. `file_name` must be exactly as `list_lesson_files` gives it, where lesson files have `activity_id: null`.

**Input:** `{ lesson_id: string, file_name: string }`  
**Output:** `{ file: { lesson_id, file_name } | null }`

#### `remove_activity_file`
Deletes one teacher file from an activity, such as one of a file-download's sheets. To replace a file, remove it and upload the new one.

Some fields of `body_data` name a file: a display-image's `imageFile`/`fileUrl`, a display-webpage's `htmlFile`, and an MCQ's `imageFile`. If one of them names the removed file, it is cleared (`cleared_fields`). `still_referenced` is `true` when body text still links to the file, for example an `<img>` in a question.

**Input:** `{ activity_id: string, file_name: string }`  
**Output:** `{ file: { activity_id, lesson_id, file_name, cleared_fields: string[], still_referenced } | null }`

---

### Question images

Images pasted into a question in the app are stored inline in `body_data` as base64 `data:` URLs. One such question can be hundreds of KB, which makes it impractical to read or resend. These tools store images as files in the activity's folder, and `body_data` links to them by URL (`/api/files/lessons/<lesson>/activities/<activity>/<file>`). Pupils see the same image.

They are refused for `file-download` activities, because every file in that folder is offered to pupils as a download. They are also refused for `display-image` and `display-webpage` activities; use `upload_activity_file` for those.

#### `upload_activity_image`
Stores one png, jpg, gif or webp image with an activity. Pass `base64_content` with a `file_name`, or a public https `url` that DINO downloads. The limit is 5 MB. Put the returned `url` in the body, either as `<img src="url">` in a question via `update_activity` or as an MCQ option's `imageUrl`.

**Input:** `{ activity_id: string, file_name?: string, base64_content?: string, url?: string }`  
**Output:** `{ image: { activity_id, lesson_id, file_name, size_bytes, url, img_tag } | null }`

#### `move_activity_images_to_files`
Moves every inline base64 image in an activity's `body_data` into a file and points the body at it. Nothing else in the body changes. Identical images become one file, named `image-<hash>.<ext>`. The write is compare-and-set: if the activity is edited meanwhile, the call fails and is safe to repeat.

**Input:** `{ activity_id: string }`  
**Output:** `{ result: { activity_id, images_moved, body_bytes_before, body_bytes_after, files: string[] } | null }`

---

### Teachers, Groups & Timetable

Tools do not act as the connected teacher (the service key carries no user
identity at all), so every timetable call names its teacher explicitly. `teacher` accepts an **email or a
user id** — email is usually what a caller has to hand.

A slot is uniquely `(teacher, day, period)`, so there is no separate create and
update: `set_timetable_slot` upserts. Three states, and they differ:

| State | Meaning |
|---|---|
| no row | the slot has never been set |
| row, `group_id: null` | explicitly no class |
| row, `group_id` set | that class |

The planner renders the first two the same, but deleting a slot and marking it
free are different operations, so both exist.

Days: `sunday, monday, tuesday, wednesday, thursday`. Periods: `1`–`7`.

#### `list_teachers`
Every teacher, for finding the identifier the timetable tools need.

**Input:** none  
**Output:** `{ teachers: [{ user_id, name, email }] }`

---

#### `list_groups`
Teaching groups (classes). Retired classes are excluded by default.

**Input:** `{ include_inactive?: boolean }`  
**Output:** `{ groups: [{ group_id, subject, is_active }] }`

---

#### `get_timetable_slots`
A teacher's timetable, ordered by day then period.

**Input:** `{ teacher: string }`  
**Output:** `{ teacher_id, slots: [{ day, period, group_id }] }`

---

#### `set_timetable_slot`
Creates or updates one slot. **Omit `group_id` to mark the slot as no class.**
The group is checked to exist first, so an unknown class gives a usable error
rather than a constraint violation.

**Input:** `{ teacher: string, day: string, period: number, group_id?: string }`  
**Output:** `{ teacher_id, slot: { day, period, group_id } }`

---

#### `delete_timetable_slot`
Removes a slot entirely, as though never set. Returns `deleted: false` when
there was nothing there, rather than erroring.

**Input:** `{ teacher: string, day: string, period: number }`  
**Output:** `{ teacher_id, deleted: boolean }`

---

### Lesson assignments

Read-only. Which lessons each class has been given and when, from the
planner. Assignments are made in the planner, not over MCP.

#### `list_lesson_assignments`
One row per (class, lesson), newest first.

- `start_date` — the week (Sunday) the class first has the lesson. Progress,
  My Units and due dates all work from this date.
- `due_date` — `start_date` + 7 days (`src/lib/lesson-due-date.ts`).
- `sessions` — every planned slot, with its calendar `date`, `day` and `period`.
  A lesson taught over two slots has two sessions.
- `locked` — pupils can view the lesson but not change answers.
  `feedback_visible` — pupils can see their feedback.

`from` / `to` (yyyy-MM-dd, inclusive) filter on `start_date`. Inactive lessons
are left out. Retired classes are left out unless `include_inactive` is true or
`group_id` names one.

**Input:** `{ group_id?: string, unit_id?: string, lesson_id?: string, from?: string, to?: string, include_inactive?: boolean }`  
**Output:** `{ assignments: [{ group_id, group_subject, lesson_id, lesson_title, unit_id, unit_title, start_date, due_date, locked, feedback_visible, sessions: [{ date, week_start_date, day, period }] }] | null }`

---

### Assessment papers

> **Disabled.** Stand-alone assessment papers are retired in favour of the
> assessment-paper lesson activity below. While `ASSESSMENT_PAPERS_ENABLED` in
> `src/dino.config.ts` is `false`, none of the tools in this section is
> registered (`list_group_pupils` still is). The code and tables are kept.

Written papers marked outside a lesson (e.g. "Practice B"). Results live in
their own tables (`104-assessments.sql`) and never touch submissions or
reports. **Not** the curriculum's assessment objectives — hence the
`*_assessment_paper*` names.

**Workflow**

1. `get_all_los_and_scs_for_curriculum` — find the curriculum learning objectives the paper's objectives map to.
2. `list_assessment_papers` — check the paper does not already exist.
3. `create_assessment_paper` — title, date, curriculum, groups, objectives.
4. `set_assessment_paper_questions` — every marked part.
5. `list_group_pupils` — real pupil ids. Never guess an id from a name; report unmatched pupils to the user.
6. `record_assessment_paper_result` — one pupil per call.
7. `get_assessment_paper` — verify totals.

**Rules**

- **Computed totals.** Totals and per-objective subtotals are summed from mark rows on every read. Never send them. They count **only the questions that have a mark**: `total_available` (and each objective's `available`) is the sum of `max_marks` over that pupil's marked questions, so a partly marked script reads e.g. 18/30 rather than 18/38. `marked_questions` and `question_count` say how complete the marking is; an objective with no marked questions has `available: 0`.
- **One-to-one LO mapping.** Each paper objective (`LO1`, `LO2`…) may link to at most one curriculum learning objective, which must belong to the paper's curriculum, and each learning objective may be linked at most once per paper. Changing a link never touches questions or marks.
- **Provenance.** Marks and whole-paper feedback written through MCP are `ai`. A row a teacher has edited is `teacher` and is never overwritten; `record_assessment_paper_result` lists such labels in `skipped_teacher_edited` (and sets `feedback_skipped_teacher_edited`).
- **Idempotent.** Every write tool can be re-run with the same input. `set_*` tools take the full list and upsert by `code` / `label`; list order is the position.
- **All or nothing.** Any validation problem (unknown label, mark above max, duplicate label…) rejects the whole call with a message naming the offender, and nothing is saved.
- **Arrays as JSON.** Every array input also accepts a JSON-encoded string.

#### `list_assessment_papers`
**Input:** `{ group_id?: string }`
**Output:** `{ assessments: [{ assessment_id, title, assessed_on, curriculum_id, curriculum_title, group_ids, objective_count, unlinked_objective_count, question_count, total_marks, pupils_with_results, feedback_visible }] }` — newest first.

#### `get_assessment_paper`
**Input:** `{ assessment_id }`
**Output:** `{ assessment: { …header, objectives: [{code, position, title, learning_objective_id, learning_objective_title}], questions: [{label, position, max_marks, objective_code, correct_answer}], total_marks, pupils: [{pupil_id, first_name, last_name, total_awarded, total_available, percent, marked_questions, question_count, objectives: [{code, awarded, available}]}] } }` — `pupils` lists only pupils with at least one mark.

#### `get_assessment_paper_result`
**Input:** `{ assessment_id, pupil_id }`
**Output:** `{ result: { assessment, pupil totals (total_awarded, total_available, percent, marked_questions, question_count), objectives, questions: [{label, objective_code, max_marks, correct_answer, awarded|null, why_not_awarded, how_to_improve, provenance|null}], went_well, targets } }`

#### `create_assessment_paper`
**Input:** `{ title, assessed_on: "YYYY-MM-DD", curriculum_id, group_ids: string[], objectives: [{ code?, title?, learning_objective_id? }] }`
`code` defaults to `LO{n}` by position; `title` defaults to the linked learning objective's title and is required when there is no link.
**Output:** `{ assessment }`

#### `set_assessment_paper_objectives`
**Input:** `{ assessment_id, objectives: [{ code, title?, learning_objective_id? }] }`
Upsert by code. Omitted `title` / `learning_objective_id` keep their stored values; `null` or `""` clears a link. A code left out is deleted unless questions use it (error names the codes and question labels).
**Output:** `{ assessment }`

#### `map_assessment_paper_objective`
**Input:** `{ assessment_id, code, learning_objective_id: string | null }` — `null` or `""` clears the link.
**Output:** `{ assessment }`

#### `set_assessment_paper_questions`
**Input:** `{ assessment_id, questions: [{ label, max_marks, objective_code, correct_answer? }] }`
Send the full list. Labels left out are deleted unless they have marks (error). `max_marks` cannot drop below an awarded mark. Omitting `correct_answer` keeps the stored one.
**Output:** `{ assessment }`

#### `list_group_pupils`
**Input:** `{ group_id }`
**Output:** `{ pupils: [{ pupil_id, first_name, last_name, email }] }` — pupils only (pupil role and no staff role, the shared roster rule in `src/lib/roles/pupil-membership.ts`), by surname.

#### `record_assessment_paper_result`
**Input:** `{ assessment_id, pupil_id, marks: [{ label, awarded, why_not_awarded?, how_to_improve? }], went_well?: string[], targets?: string[] }`
The pupil must be a pupil (same roster rule) in one of the paper's groups. `awarded` is a whole number 0..`max_marks`. Text is trimmed; empty strings are stored as null.
**Output:** `{ written, skipped_teacher_edited: string[], feedback_skipped_teacher_edited, missing_labels: string[], result }` — `missing_labels` are paper questions this pupil still has no mark for.

#### `attach_assessment_paper_file`
**Input:** `{ assessment_id, file_name, base64_content, content_type? }` — max 5 MB, no `/` or `\` in the name.
**Output:** `{ file: { assessment_id, file_name, size_bytes, path } }` — `path` is the `/api/files/assessments/…` download URL. Downloads from the `assessments` bucket are teacher-only (403 otherwise).

#### `create_assessment_paper_file_upload_link`
Use this to attach scans of pupils' papers that are in Claude's code sandbox. It works like the lesson upload links (migration 107, and migration 114 for papers): the link can be used once, lasts 15 minutes and takes one file of up to 25 MB, with no credentials. HTML and SVG files are refused. Teachers can also upload the same files from the paper's ⋯ menu → *Scans & files* on the Assessments page.
**Input:** `{ assessment_id, pupil_id?, file_name? }`. For a pupil's script, pass `pupil_id` to link the file to that pupil (migration 115). Leave it out for files that cover the whole paper, such as the question paper or mark scheme; these stay teacher-only. MCP uploads never match pupils by name. Only uploads made by teachers on the page are linked from the file name ("Surname Firstname …").
**Output:** `{ link: { upload_url, expires_at, max_bytes, instructions } }`

#### `list_assessment_paper_files`
**Input:** `{ assessment_id }`
**Output:** `{ files: [{ assessment_id, file_name, size_bytes, path, pupil_id }] }`

#### `remove_assessment_paper_file`
Deletes a file from the paper, along with any link to a pupil. This can't be undone.
**Input:** `{ assessment_id, file_name }`
**Output:** `{ removed }`

#### `link_assessment_paper_file_to_pupil`
Records whose script a file is. Once the paper's feedback is released, the linked pupil can open it from *My Assessments*. Unlinked files stay teacher-only.
**Input:** `{ assessment_id, file_name, pupil_id | null }`. Pass `null` to unlink.
**Output:** `{ file }`

---

### Assessment paper activities

A written paper set **inside a lesson** as an `assessment-paper` activity
(migration 132). Unlike the stand-alone assessment papers above, its marks are
ordinary activity marks: they count towards lesson, unit and class progress
like any other activity. Each question splits its marks across the success
criteria it tests, and the paper is marked criterion by criterion within each
question.

**Workflow**

1. `create_activity` with `type: "assessment-paper"` in the lesson. `body_data` is optional: `{ "instructions"?: "…" }`.
2. `set_assessment_activity_questions`: every question, with the criteria it tests and how many of its marks each one carries.
3. `create_assessment_activity_file_upload_link` with `kind: "question_paper"`, then again with `kind: "mark_scheme"`. Both must be PDFs. The question paper's page 1 must be its blank front sheet, the only place pupils write their name.
4. `get_assessment_activity`: real pupil ids. Never guess an id from a name.
5. `create_assessment_activity_file_upload_link` with `kind: "script"` and `pupil_id`, once per pupil.
6. `get_assessment_activity` / `get_assessment_activity_result`: check what was stored, each script's `front_sheet_check`, and each pupil's read and mark progress.

If the questions have no mark scheme text (most folded papers), `split_assessment_activity_mark_scheme` proposes each question's text from the uploaded mark scheme PDF. It saves nothing: save the text you accept with `set_assessment_activity_questions`. Questions already held for want of a mark scheme are then sent from the lesson editor (*Send held questions*).

**Rules**

- **Allocations add up.** A question's criteria allocations must sum to its `max_marks` (Q3 = 4 → SC-A 2 + SC-B 2). The activity's success criteria are the union of its questions' criteria, and its `max_marks` is the sum of the questions. Raw marks are used, with no scaling. `add_success_criterion_to_activity`, `remove_success_criterion_from_activity` and `set_activity_max_marks` are refused for this type.
- **Criteria from the unit's curriculum.** This is the same guard as every other criterion link.
- **The front sheet check.** A script must be a PDF (up to 30 pages), rendered at 150 dpi. Its page 1 is compared on the server, with no model, with the question paper's page 1, and its page count with the paper's. If both match, pages 2 onwards are kept as the pages a model may see (plain PNGs, no text layer or metadata) and `front_sheet_check` is `"passed"`. If not (pages out of order, a double-sided scan that flipped pages, a missing or extra sheet, or no question paper uploaded) no pages are kept, `front_sheet_check` holds the reason, and the submission is held: `mark_status: null` with the reason in `mark_error`. Fix the scan and upload it again. Page 1 is never sent to a model.
- **Read, then marked per question.** A passed script is read once (per question: `status`, `kind`, `transcription`, `pages`), then each question is marked on its own. A blank answer scores 0 with "No answer submitted". A question set to `marking: "teacher"` is never sent. A question with no `mark_scheme` text is **held**: not sent, and named in the submission's `mark_error`. `ai_check` questions, sketches and unreadable answers are listed for the teacher to confirm.
- **Folded papers are never marked.** Papers folded in from the old assessments module keep their marks; their scripts have no front sheet check (`front_sheet_check: null`).
- **Who can be uploaded.** A script can only be uploaded for a pupil in a class the lesson is set to, or for an intervention lesson's pupil. The roster rule in `src/lib/roles/pupil-membership.ts` applies, so staff are refused.
- **A re-upload replaces the script.** The script is attached to the pupil's latest submission. A new submission is created only if the pupil has none. The earlier script and its files are deleted. AI and legacy marks are cleared and teacher marks are kept. The submission is then queued for marking, or held if the front sheet check failed.
- **Files.** All files go in the `assessment-scripts` bucket. The question paper, the mark scheme and the markable pages are teacher-only. A pupil may open only the original of their own script, and only once the lesson's feedback is visible to them.
- **Arrays as JSON.** Every array input also accepts a JSON-encoded string.

#### `get_assessment_activity`
**Input:** `{ activity_id }`
**Output:** `{ assessment_activity: { kind: "assessment-paper", activity: { activity_id, lesson_id, title, type, max_marks }, body: { has_question_paper, has_mark_scheme, instructions }, questions: [{ question_id, label, max_marks, question_text, mark_scheme, has_mark_scheme, marking, depends_on, marking_model, effective_marking_model, marking_model_ignored?, text_answer_marking_model, criteria: [{ success_criteria_id, description, max_marks }] }], scripts_count, front_sheet_checks: { passed, failed, unchecked }, pupils: [{ pupil_id, first_name, last_name, submission_id, script_uploaded, script_uploaded_at, front_sheet_check | null, marks_awarded | null, max_marks, mark_status, mark_error, progress | null }] } }`. `marking` is `"ai"`, `"ai_check"` or `"teacher"`; `depends_on` is the label of the earlier question the marker also sees, or null. `marking_model` is the question's own model, or null for the activity default; `effective_marking_model` is the model that marks it now. On a PowerPoint or database assessment a question with no model of its own whose evidence sends no pictures (`presentation`, `database`, `reference_file`, `evidence_section` with `want: "text"`) is marked by its type's text-question route, `surface:powerpoint-mark-text` (Claude Haiku 4.5 as seeded) or `surface:database-mark-text` (not seeded), when that route has an active row, and `effective_marking_model` shows it; otherwise, and for questions with `slide_images`, `file` or screenshots, the activity route. When a stored `marking_model` is no longer allowed (left the catalogue, unavailable, or a standard-tier model on a question that sends pictures) the default marks it (the text-question route where it applies, else the activity route) and `marking_model_ignored` says why. `text_answer_marking_model` is the model that marks an answer the reader read as text (`kind` text, `status` answered): the question's own model when set, else the `surface:assessment-mark-text` route (Claude Haiku 4.5 as seeded), else the activity default when that route has no active row. Sketched, mixed, unreadable and continued answers are marked by `effective_marking_model`. `front_sheet_check` is `"passed"`, the reason the script was held, or null (no script, or a folded paper's). `pupils` lists the roster pupils of the classes the lesson is set to, plus anyone who already has a submission. Each pupil's figures come from their latest attempt. `marks_awarded` is null until the paper is marked, but an unmarked paper still counts as 0 towards progress.

`progress` (null with no submission) is `{ read_done, questions_marked, questions_to_mark, questions_held, questions_awaiting_check, questions_flagged, batch }`:
- `read_done`: the script has been read and no read is queued or running.
- `questions_marked`: questions with marks from anyone (AI, teacher or legacy).
- `questions_to_mark`: questions with a mark job queued or running.
- `questions_held`: questions that were read but not sent: not blank, not teacher-only, unmarked, no job. Usually they have no mark scheme yet.
- `questions_awaiting_check`: AI-marked questions waiting for the teacher to confirm.
- `questions_flagged`: questions the pupil has flagged for the teacher to check that no teacher has cleared yet (migration 144).
- `batch`: `{ jobs, status }` when the pupil's read or question marks wait on a Message Batch (migration 152, the route's *Batch* switch at `/admin/ai-models`), else null. `status` is `"to_send"` until they are sent, then `"sent"`; results can take up to 24 hours. Those jobs also count in `questions_to_mark` (and keep `read_done` false for a read).

#### `set_assessment_activity_questions`
**Input:** `{ activity_id, questions?: [{ label, max_marks, question_text?, mark_scheme?, marking?, depends_on?, evidence?, marking_model?, rules?, criteria: [{ success_criteria_id, max_marks }] }], remark?, rule_marking? }`
Send the full list every time. Questions are matched by label, and list order sets their position. A label left out is deleted, unless pupils already have marks on it, which is an error. Marks already given follow a change of allocation: a full mark stays full, and any other mark is capped one below the new full mark.
- `marking`: `"ai"` (marked by the model; the default for a new question), `"ai_check"` (marked by the model, then listed for the teacher to confirm) or `"teacher"` (never sent). If you leave it out, the current setting is kept.
- `depends_on`: error carried forward. Give the label of an **earlier** question on the paper, and the marker also sees that question's answer. Use `null` or `""` for none. If you leave it out, the current value is kept. A later question, the question itself or an unknown label is refused.
- `evidence` (PowerPoint and database assessments only; refused on a paper): the question's evidence sources, see *PowerPoint assessment activities* and *Database assessment activities*. If you leave it out, the current sources are kept; `[]` clears them.
- `marking_model`: the model that marks this question, one of the catalogue's available text models (`gemini-flash-latest`, `claude-haiku-4-5`, `claude-sonnet-5`, `claude-opus-5`), or `null` for the activity default (its route at `/admin/ai-models`). If you leave it out, the current value is kept. A question whose marker is sent pictures must use a high-resolution vision model (`claude-sonnet-5` or `claude-opus-5`): every assessment-paper question (the marker sees the script pages), and a practical question with a `slide_images`, `file` (PDF) or `evidence_section` source whose `want` is `"screenshots"` or `"both"`. `presentation`, `database`, `reference_file` and `evidence_section` with `want: "text"` are text only, so a cheaper model such as `claude-haiku-4-5` may mark them. The check runs on the question as saved, so changing a question's evidence to send pictures while it names a cheaper model is refused too. An unknown or unavailable model is refused. On an assessment paper, `null` means text answers (read as text) use the `surface:assessment-mark-text` route and every other answer the activity's route; naming `claude-sonnet-5` or `claude-opus-5` marks every answer to that question with it. On a PowerPoint or database assessment, `null` on a question that sends no pictures means its type's text-question route (`surface:powerpoint-mark-text` / `surface:database-mark-text`) when that has an active row, else the activity's route.
- `remark` (default `true`): a question whose `mark_scheme` text changed is sent to the AI marker again, one `ai_mark` job per question, on each pupil's **latest** submission whose read is complete (a paper's newest script passed the front sheet check; a practical one handed in with no refused file). Not for teacher-only questions, blank answers, a question a teacher has marked on every criterion, or a folded paper. The marker's (and legacy) rows on that question go, and the submission waits (`mark_status` `waiting`) until the marker is done. A job already waiting is left, as it reads the new mark scheme; one already running is replaced. `false` saves the mark schemes only: existing marks and comments stay, and marking from then on uses the new text.
- Either way a teacher's marks and comments are kept: the marker never writes over a teacher's row, and a marker's row carrying a teacher's comment keeps the comment. A teacher row's `ai_awarded` stays the earlier marker's mark.
- `rules` (database assessments only): the question's marking rules, see *Rule marking* under *Database assessment activities*. If you leave it out, the current rules are kept; `null` clears them. Refused on another type, on a question marked by the teacher (stored rules on a question changed to teacher-marked are cleared) and when the points' marks do not add up to `max_marks` (also when a new `max_marks` no longer matches stored rules). **Include rules for every question the AI marks**: the reply's text and `rule_marking.note` name any question without them ("No rules provided for questions: …").
- `rule_marking` (database assessments only): `"off"`, `"shadow"` or `"on"`, set after the questions are saved. `shadow` and `on` are refused with "No rules provided for questions: …" while a question the AI marks has no rules. To change only the mode, send `rule_marking` without `questions`.
- `questions`, each `criteria`, each `evidence` and each `rules` may be sent as JSON strings.
**Output:** `{ assessment_activity }`, the same shape as `get_assessment_activity`, plus `remarking: { remark, changed_questions (labels), submissions_queued, question_marks_queued, already_queued, skipped_teacher_marked }`. No pupil names.

#### `create_assessment_activity_file_upload_link`
This works like the other one-time upload links: the link can be used once, lasts 15 minutes and takes one file of up to 25 MB (10 MB for a supplied image, 5 MB for a reference file), with no credentials. Migration 133 adds target `assessment-activity` with `upload_kind`; migration 147 adds the kinds `evidence_template`, `starting_database` and `reference_file` and the columns `remark` and `remark_questions`. With these kinds a client can upload every file an assessment activity uses.
**Input:** `{ activity_id, kind: "question_paper" | "mark_scheme" | "script" | "supplied_image" | "practical_file" | "evidence_template" | "starting_database" | "reference_file", pupil_id?, slot?, image_name?, file_name?, remark?, remark_questions? }`. `pupil_id` is required for `script` and `practical_file` and refused for the other kinds; `slot` is required for `practical_file` only. `image_name` is for `supplied_image` only; `file_name` for the three activity-file kinds only. `supplied_image` is for PowerPoint assessments only; `practical_file` for PowerPoint and database assessments (see below); `script` for papers only. For a script, the pupil and the question paper (which must be uploaded first) are checked when the link is made; on upload the pupil is checked again, and a script for a paper with no question paper is stored but held.
`question_paper` / `mark_scheme`: a PDF, which replaces any earlier one and sets `body_data.questionPaperPath` / `markSchemePath`. Those keys cannot be set or removed through `create_activity` or `update_activity`.
A new question paper is used for the front sheet check of scripts uploaded after it; scripts already stored are not checked again. A new mark scheme PDF does not change any question's `mark_scheme` text (`split_assessment_activity_mark_scheme` proposes that and `set_assessment_activity_questions` saves it), so a re-mark after it marks with the text already saved.
`script`: a PDF. The upload replies `{ success, file: { script_id, submission_id, page_count, replaced_scripts, front_sheet_check, marking: "queued" | "held" | "not_sent", message } }`. With `held` the message says why: the front sheet check, or the reason the queue gave. `not_sent` is a passed script uploaded with `remark: false`.
`evidence_template` (PowerPoint and database assessments): the blank evidence `.docx`. `starting_database` (database assessments only): the `.accdb` pupils start from. Each is checked as a Word document or an Access database before it is stored (a damaged or wrong file is refused with 422 and nothing is stored), stored as an ordinary activity file under `file_name` (default: the uploaded file's name), and set as `body_data.evidenceTemplateFile` / `startingDatabaseFile` through `update_activity`'s rules. The reply's `file` has `{ kind, file_name, bytes, replaced, body_key, previous, named_by_questions, evidence_template_check | starting_database_check, check_error? }`: the template check lists the questions' evidence headings it lacks, the database check its tables and objects, as the lesson editor shows them. A failed check after storing is `check_error`; the file stays stored and chosen.
`reference_file` (PowerPoint and database assessments; an assessment paper's questions have no evidence): a file a question's `reference_file` evidence names, PDF, `.docx`, `.txt`, `.md` or `.csv` (the types the marker reads as text). `file_name` is required and is the evidence's `fileName` exactly. The reply's `named_by_questions` lists the questions that read it.
For the three activity-file kinds, an upload over a file of the same name keeps the old copy as a past version (*Past versions of lesson and activity files*); `list_lesson_files` lists both.
**Re-marking after the upload.** `remark` (boolean) and `remark_questions` (labels; may be a JSON string) are checked when the link is made, by the same rules as `remark_assessment_activity` (a dry run: unknown, teacher-only and no-mark-scheme labels are refused, and so is a folded paper), and the labels again on upload.
- Whole-activity kinds (`question_paper`, `mark_scheme`, `supplied_image`, `evidence_template`, `starting_database`, `reference_file`): `remark` defaults to false. With `remark: true` every pupil's latest work is read and marked again once the file is stored, as `remark_assessment_activity` does; `remark_questions` limits it to those questions (and implies `remark: true`).
- Pupil kinds (`script`, `practical_file`): by default the new file is sent for marking as before (a practical file after hand-in clears the AI marks and is re-queued after 120 s; a passed script is read). `remark: false` stores the file and clears the old AI marks (teacher rows kept) and open read and mark jobs, and sends nothing, so no mark from the old file stays; a practical file not yet handed in has nothing to clear. `practical_file` with `remark_questions`: the upload clears nothing itself; once stored, that pupil is read again and only those questions are re-marked (`remark_assessment_activity` with the pupil and the questions), and the other questions keep their marks. If the labels no longer resolve on upload, the upload is refused (409) before anything is stored. `remark_questions` is refused for a script (a new script replaces every answer) and with `remark: false`.
- When a re-mark ran, the upload's reply adds `remark: { activity_id, type, dry_run, questions, queued, queued_pupil_ids, question_marks, question_marks_queued, skipped, held, failed, message }` (pupil ids only), or `remark_error` with the reason. A failed re-mark never undoes the stored file.
**Output:** `{ link: { upload_url, expires_at, max_bytes, instructions } }`
Tests: `tests/powerpoint-assessment/upload-link-kinds.check.ts`.

#### `split_assessment_activity_mark_scheme`
**Input:** `{ activity_id }`
This is a dry run and **saves nothing**. It sends the activity's uploaded mark scheme PDF and its question list to the model. The mark scheme holds no pupil data, and no script page is sent. The model returns each question's part of the mark scheme. The route is `surface:assessment-mark-scheme` (migration 136), set at `/admin/ai-models`. The reply must name every question exactly once and no others; any other reply is an error. The mark scheme and questions must be set first. It makes one model call, which can take a minute.
**Output:** `{ split: { activity_id, provider, model, duration_ms, proposals: [{ question_id, label, max_marks, current, proposed }] } }`. `current` is the saved text. `proposed` is the model's text, or null when it found nothing for that question. Save the proposals you accept with `set_assessment_activity_questions`, sending the full list as always.

#### `get_assessment_activity_result`
**Input:** `{ activity_id, pupil_id }`
**Output:** `{ result: { activity_id, type, pupil_id, first_name, last_name, submission_id, mark_status, mark_error, marks_awarded | null, max_marks, powerpoint: null, script: { script_id, page_count, uploaded_at, front_sheet_check } | null, overall_feedback: { teacher, ai }, questions: [{ question_id, label, marking, depends_on, has_mark_scheme, awarded | null, available, provenance, flag: { open, flagged_at | null, history: [{ flagged_at, resolved_at | null, withdrawn_at | null, awarded_at_flag | null, awarded_at_resolve | null, outcome }] }, answer: { status, kind, transcription, pages, provenance } | null, criteria: [{ success_criteria_id, description, awarded | null, available, why_not_awarded, how_to_improve, teacher_feedback, provenance, ai_awarded | null }] }] } }`. All figures come from the pupil's latest attempt. `answer` is what the reader found, and is null until the script is read:
- `status`: `answered`, `blank`, `unreadable` or `continued`.
- `kind`: `text`, `sketch` or `mixed`. A sketch is described, not transcribed.
- `pages`: the script pages (2 onwards) the answer is on.
- `provenance`: `teacher` when a teacher corrected the answer. A corrected answer is kept on a re-read.

The marks' `provenance` is one of:
- `teacher`: set by a teacher, and never overwritten by the marker.
- `ai`: set by the marker.
- `legacy`: carried over from an old paper.

`ai_awarded` is the AI marker's own mark on the criterion (migration 141), kept when a teacher changes `awarded` or confirms it. It is null when the AI never marked the criterion (teacher-only question, teacher marked first, legacy) or its mark was not recovered when the column was added. Teacher tools only: no pupil view shows it.

`flag` is the pupil's flags on the question (migration 144): `open` and `flagged_at` for a flag no one has dealt with yet, and `history`, newest first, for the ones that ended. A flag ends when the pupil withdraws it (`withdrawn_at`, `outcome: "withdrawn"`) or a teacher clears it (`resolved_at`). `awarded_at_flag` and `awarded_at_resolve` are the question's mark at each end; `outcome` is `"changed"` when the question's mark or any criterion's mark differs between the two, otherwise `"unchanged"`. It is derived, never stored.

#### `set_assessment_activity_question_marks`
A teacher's marking of **one question** on a pupil's latest submission, the same as on the results page and through the same store functions, so the rules match. Give the question by `label` (case-insensitive, e.g. `"q3"`) or `question_id`, and at least one of:
- `criteria`: per success criterion of that question, `marks` (0 to its share of the question) and/or `feedback` (the teacher's comment). `feedback: ""` clears the comment; omitted, the comment is kept. Feedback alone needs the criterion to be marked already.
- `transcription`: replaces what the reader found for the question, stamped `teacher` so a re-read keeps it. `""` clears it.
- `confirm: true`: stamps the question's remaining AI marks `teacher` without changing them (the results page's *Confirm*), so it no longer awaits a check.

They are applied in that order: transcription, criteria, confirm. Everything is checked first: an unknown question, a criterion the question does not test, marks over its allocation, a duplicate criterion, feedback over 2 000 characters or a transcription over 20 000 refuses the whole call, and nothing is written. Marks set here have provenance `teacher` and are never overwritten by a re-mark. A changed mark sent without feedback drops the marker's comment on that criterion, since it explained a mark that no longer stands; an unchanged or confirmed mark keeps it. The question, the paper's total and the criterion roll-up are recomputed. If the lesson's feedback is visible to the pupil, they see the change straight away.

**Input:** `{ activity_id, pupil_id, question, criteria?: [{ success_criteria_id, marks?, feedback? }], transcription?, confirm? }`  
**Output:** `{ marks: { activity_id, pupil_id, submission_id, marks_awarded, max_marks, mark_status, question } | null }`. `question` has the same shape as one entry of `get_assessment_activity_result`'s `questions`.

#### `remark_assessment_activity`
Reads each pupil's work **again** and marks it again from the start, on an `assessment-paper`, `powerpoint-assessment` or `database-assessment` activity. Use it after the reader changed (a new reader version: a practical file's stored evidence is keyed on the reader's version, so only a new read uses the new reader; a plain re-mark would use the old report) or to start the marking over. Only each pupil's **latest** submission, and only work that can be read: handed in (practical types) or a newest script that passed the front sheet check (assessment paper).

Per submission, in one transaction under its row lock: its open `ai_read` / `ai_mark` jobs are dropped (a job already running finds its row gone and writes nothing); the marker's and legacy criterion rows, the question totals and the reader's answers are cleared; then one `ai_read` is queued (`enqueueMarkingTasks`). The read queues one `ai_mark` per question as on hand-in: not teacher-only questions, blank answers (0, "No answer submitted"), questions held for want of a mark scheme, or a question a teacher has marked in full. A teacher's marks and comments are kept (a marker's row carrying a teacher's comment stays for the marker to overwrite, keeping the comment), with their `ai_awarded`; on an assessment paper so is a transcription the teacher edited. Pupils' open question flags are left as they are. A queue failure for one pupil is recorded on that submission and reported in `failed`; the rest carry on.

Skipped, by pupil id: `not_handed_in` (practical), `no_passed_script` (paper), `already_reading` (an `ai_read` already waiting or running), `nothing_to_remark` (every question the marker marks is marked in full by a teacher), `no_submission` (a `pupil_ids` entry with no submission on the activity). `held` lists work the queue held when sent (a required file missing, say) with the reason. Refused for any other activity type and for a paper folded in from the old assessments module. `dry_run: true` returns the same report and changes nothing. Pupil ids only, never names. Code: `src/lib/assessment-paper/remark-activity.ts`; tests: `tests/assessment-paper/remark-activity.check.ts`.

**Only some questions.** `questions` (labels such as `["1e","1j"]`, compared without regard to case or extra spaces; a question_id also works; duplicates ignored) limits the call to those questions. Every label must be on the activity, must not be teacher-only (`marking = 'teacher'`: "marked by the teacher only") and must have mark scheme text; otherwise the whole call is refused, naming them, and nothing is changed. Without `questions` nothing differs from the above.

- *PowerPoint / database assessment:* the files **are read again** (a new reader version applies only on a read), but only the named questions change. Under the row lock only their open `ai_mark` jobs, their marker and legacy rows (a teacher's rows and comments stay), their question totals and their answers go; mark_status is left for the queue to set. The `ai_read` that is queued carries `questionIds`, and the read then stores answers, writes blank zeros and queues `ai_mark` jobs for those questions only; the other questions' answers, marks and jobs stay as they are. The reader's evidence cache is per file, so it is refreshed for the whole file. `nothing_to_remark` means every named question is marked in full by a teacher.
- *Assessment paper:* the script is **not read again** (a paper's read is one model call over every page and would redo every question's transcription). The named questions are marked again from the stored transcriptions, as after a mark scheme change: the marker's and legacy rows go, a teacher's rows, comments and transcriptions stay, a waiting `ai_mark` job is left (`already_queued`) and a running one replaced. Further skips: `not_read` (the script's read is not complete: no transcription), `blank_answers` (every named question is blank or teacher-marked), `already_queued` (every named question still to mark has a job waiting). `question_marks` gives, per queued pupil, the jobs `queued`, `already_queued` and `teacher_marked`; `question_marks_queued` is their sum.

**Stored marks are reused.** A mark job whose request is identical to the last one answered for that submission and question (same evidence or transcription and pages, mark scheme, question text, criteria and allocations, earlier answer, model and effort, system prompt) applies the stored answer instead of calling the model: the same marks, comments, marker's note, hold and `ai_awarded`, through the same checks and teacher-row protection as a fresh reply (`src/lib/assessment-paper/mark-reuse.ts`, migration 151). The job row records `reused: true` with the request's hash. Any change makes a fresh call, and a new attempt never reuses an earlier one's marks. On a paper read again in full the transcription may come back worded differently, which makes a fresh call. `force: true` forgets the stored answers of the submissions (with `questions`, only those questions) sent, so every question sent is marked by a fresh call; `stored_marks_forgotten` says how many were forgotten (dry run: would be).

**Input:** `{ activity_id, pupil_ids?: string[] (may be a JSON string), questions?: string[] (labels; may be a JSON string), dry_run?: boolean, force?: boolean }`  
**Output:** `{ remark: { activity_id, type, dry_run, force, stored_marks_forgotten, questions: string[] | null, queued, queued_pupil_ids, question_marks: [{ pupil_id, queued, already_queued, teacher_marked }], question_marks_queued, skipped: { not_handed_in, no_passed_script, already_reading, nothing_to_remark, no_submission, not_read, blank_answers, already_queued }, held: [{ pupil_id, reason }], failed: [{ pupil_id, error }] } | null }`

#### `create_assessment_activity_script_download_link`
Returns a one-time link to **one pupil's original uploaded script**, the PDF exactly as uploaded, including the front sheet (page 1, with the pupil's name). This is a teacher's copy; it is never sent to a model. The script is the newest on the pupil's latest submission, and held scripts (front sheet check failed) are included. It is refused if the activity is not an assessment paper (a PowerPoint assessment has none: "PowerPoint assessments have no scripts; use get_practical_assessment_evidence or the results page"; a database assessment: "Database assessments have no scripts; …"), or the pupil has no submission or no script. Like the other download links it is single use, lasts 15 minutes, and only a SHA-256 hash is stored in `mcp_download_links`, here with `kind: "assessment_script"` and the `script_id` (migration 140). Uploading a replacement script deletes the script row and the link with it. The download is sent as an `application/pdf` attachment (a script folded in from the old assessments module may be a JPEG or PNG, sent as `image/jpeg` or `image/png`) and logged in `mcp_audit_log` as `script_download:link`. A missing file gives the link back and returns 404. The file is `<pupil name> - <activity title>.pdf` (or `.jpg` / `.png`), with characters a file system refuses taken out (`<activity title>.pdf` when the pupil has no name); the same name as the script downloaded from DINO.

**Input:** `{ activity_id, pupil_id }`  
**Output:** `{ link: { download_url, expires_at, activity_id, activity_title, pupil_id, script_id, front_sheet_check, page_count, file_name, instructions } | null }`

#### `create_assessment_activity_class_feedback_link`
Returns a one-time link to **one PDF of a whole class's feedback** on an assessment-paper or PowerPoint assessment activity, downloaded with a plain `curl` GET and no credentials, like `get_lesson_file_download_link` (single use, 15 minutes, only a SHA-256 hash stored in `mcp_download_links` with `kind: "assessment_class_feedback"`, migration 137). The PDF is built when the link is used, so it always has the latest marks. The download is logged in `mcp_audit_log` as `class_feedback_download:link`, attributed to the teacher who asked for the link. A failed build gives the link back for a retry.

Give `class` (group id), `unit` (id or title) and `activity` (id or title). Each is matched by exact id first, then by case-insensitive exact name. A name that matches more than one is an error listing the candidates with their ids: retry with the id. The activity must be an `assessment-paper` or `powerpoint-assessment` in one of the unit's standard lessons, and the class must be set that lesson. On a PowerPoint assessment *Not sat* means not handed in, and only pupils who handed in get pages.

The PDF (A4) has:
- a cover: paper title, class, unit, date generated (DD-MM-YYYY), and every pupil of the class (staff never), by last name then first name, with the AI mark, the final mark (marks awarded / max), `%` (the final mark as a whole-number percentage of the marks available, `—` with no final mark), the change (`+n`, `-n`, `0`) and a status: `Marked`, `Not yet marked`, `Held` (front sheet check failed) or `Not sat` (no submission). From each pupil's latest attempt. Below the table: "Teacher changed marks for N of M AI-marked pupils; net change +x marks." The AI mark is the final mark with every teacher change taken out: change = Σ(awarded − `ai_awarded`) over criteria whose `ai_awarded` is known. A mark the teacher gave alone (no `ai_awarded`) counts the same in both. With no `ai_awarded` on record (legacy marks only) the AI mark and change are `—`;
- then a **pupil by question** grid: a row per cover pupil (same order), a column per question (labels rotated, in paper order), each cell coloured by the pupil's outcome with their mark in it, and a last row *% correct* = marks every pupil earned on the question / (question marks × pupils), whole-number %, a pupil with no mark counting 0. Columns that do not fit (36 per page) and rows that do not fit (28 per page) go on further pages, repeating names and headings; the *% correct* row closes each block of columns;
- then a **question analysis**: a row per question with one 100%-stacked bar of the cover's pupils by outcome, the counts inside segments wide enough and as `full / partial / no marks / not attempted` after the bar, paginated with the heading and key repeated. Both sheets carry a key in words. The outcomes (`questionOutcome`, results.ts) are, from each pupil's latest attempt and final marks: *Full marks* (dark green) = the question's marks; *Partial marks* (amber) = above 0, below them; *Did not attempt* (light grey) = no mark above 0 and the answer is `blank` in `submission_question_answers` (the paper reader found nothing, or the practical reader found a required source missing or nothing at all), or no answer row and no mark (not read yet), or no submission / not handed in; *Attempted, no marks* (red) = anything else (an answer scored 0 or not marked yet, or a 0 with no answer row). The colours step in lightness so they stay apart in greyscale;
- then each pupil who has a submission on their own pages, with their own feedback PDF's content: overall marks, the teacher's comment, and every question with the answer, the mark scheme (if the paper shows it to pupils) and each criterion's marks and feedback. Answer images are markable pages only, never page 1. On a practical assessment the pupil's pages are A4 portrait and set out as the question paper instead: a heading per task (*Task 1 – Master slide* from the question paper's text, else *Task 1*; `S1`.. under *Section B*) with its subtotal, then each part's letter and question text, its marks (green at full marks) and, where marks were lost, the advice in red; no answers or mark scheme. The page header names the pupil and class. Above the questions, a *Teacher changes* box lists each question where a criterion's mark differs from the AI's (`Q3: AI 2/4 -> Teacher 3/4`, question totals), or "No changes to the AI's marks.", and any questions marked by the teacher alone. The box is left out when no AI mark is on record. It is only in this teacher copy: a pupil's own PDF never has it.

This is a teacher's copy: the pupils' feedback visibility does not apply. The file is `<paper-title>-<class>-feedback.pdf`, slugified.

**Input:** `{ class: string, unit: string, activity: string }`  
**Output:** `{ link: { download_url, expires_at, group_id, unit_id, activity_id, activity_title, file_name, instructions } | null }`

### PowerPoint assessment activities

A practical task set **inside a lesson** as a `powerpoint-assessment` activity
(migration 143): each pupil uploads a presentation (`.pptx`) and any printouts
(PDF) and evidence document (`.docx`) into named upload slots, then hands in.
It is marked like an assessment paper, per question and per criterion, with
the same tools (`set_assessment_activity_questions`, `get_assessment_activity`,
`get_assessment_activity_result`, `set_assessment_activity_question_marks`,
`split_assessment_activity_mark_scheme`, the class feedback link). There are
no scripts and no front sheet. Other file types are separate activity types
(see *Database assessment activities*).

**Workflow**

1. `create_activity` with `type: "powerpoint-assessment"`. `body_data` is required: `{ "instructions"?: "…", "uploadSlots": [{ "key": "presentation", "label": "…", "kind": "pptx" | "pdf" | "docx", "required": true, "hint"?: "…" }, …], "evidenceTemplateFile"?: "<an activity file, the blank evidence .docx>", "showMarkSchemeToPupils"?: false }`. 1–8 slots with unique keys (`a-z0-9-`), exactly one `pptx` slot, which is required. `update_activity` may rename a slot's key in place (one removed and one of the same kind added); a slot a question's evidence reads cannot be removed or change kind.
2. `create_assessment_activity_file_upload_link` with `kind: "mark_scheme"` (and `"question_paper"` if pupils should see one), once per supplied image with `kind: "supplied_image"`, with `kind: "evidence_template"` for the blank evidence `.docx` (sets `evidenceTemplateFile`), and with `kind: "reference_file"` and `file_name` for each file a question's `reference_file` evidence names.
3. `set_assessment_activity_questions`: every question with its criteria, `mark_scheme` text and `evidence`.
4. Pupils upload and press *Hand in*; marking starts then. A teacher can upload for a pupil with `kind: "practical_file"` and hand in with `hand_in_powerpoint_assessment`.
5. `get_assessment_activity`, `get_assessment_activity_result` and `get_practical_assessment_evidence` to check; `set_assessment_activity_question_marks` to correct or confirm.

**Evidence sources** (`evidence` per question). The marker of a question is given only what its sources name:
- `{ source: "presentation", slot, sections?, required? }`: the inspector's report of the pptx slot. `sections` from `presentation`, `master`, `layouts`, `slides`, `slides:3,6`, `action-buttons`, `notes`, `supplied-images`, `media`, `warnings`; default all but `media`.
- `{ source: "slide_images", slot, slides? }`: those slides drawn by LibreOffice, for visual judgements (contrast, fit for purpose). If they cannot be drawn the marker is told so.
- `{ source: "file", slot, required? }`: a PDF slot, attached whole with its page count.
- `{ source: "evidence_section", slot, heading?, want: "screenshots" | "text" | "both", required? }`: what the pupil put under that heading of their evidence `.docx` (`heading` defaults to the question's label).
- `{ source: "reference_file", fileName }`: the text of one of the activity's own files. Never a question's only source.

A question not marked by the teacher needs at least one source; slots must exist and suit the source. With `required: true`, a missing source (no file, no heading, no screenshot under it) makes the answer blank: 0 with a reason, and no model call. A required screenshot missing under its heading is always 0. A heading holding only pictures that cannot be shown (EMF, WMF …) holds the question for the teacher instead.

**Rules**

- **Hand-in.** Refused while a required slot is empty. After hand-in a pupil cannot change their files; a teacher's upload clears what was marked (teacher marks kept) and sends the work again.
- **The read** runs with no model: every file is read once (cached on its content), and a file that cannot be read (a `.ppt`, a password, a damaged file) holds the whole submission with the reason in `mark_error`.
- **Pupil file names never reach a model or a job log.** Pupils never get the mark scheme PDF; `marker_evidence` and `ai_awarded` are teacher-only.
- **Arrays as JSON.** Every array input also accepts a JSON-encoded string.

`get_assessment_activity` on this type returns `kind: "powerpoint-assessment"`, `body: { has_question_paper, has_mark_scheme, instructions, upload_slots, evidence_template_file, show_mark_scheme_to_pupils, problem }`, `supplied_images: [{ name, file_name, width, height, uploaded_at }]` (no fingerprints), questions with `evidence`, `handed_in_count`, and per pupil `handed_in`, `handed_in_at`, `files: [{ slot_key, label, kind, required, file: { file_id, file_name, bytes, uploaded_at, reader_status, reader_error } | null }]` and `missing_required`, beside the paper's `marks_awarded`, `mark_status`, `mark_error` and `progress`. An assessment paper returns `kind: "assessment-paper"`.

`get_assessment_activity_result` on this type has `script: null` and `powerpoint` (the practical files, named so for every practical type): `{ handed_in, files: [{ slot_key, label, kind, required, file_name, uploaded_at, reader_status, reader_error }], missing_headings, warnings, unplaced_pictures }`, and each question also has `evidence_sources` and `marker_evidence` (the marker's note on what it was given).

Upload link kinds for this type (target `assessment-activity`, migration 143 adds `slot_key` to `mcp_upload_links`):
- `supplied_image`: PNG, JPEG, GIF or WebP, max 10 MB, fingerprinted so the reader names it in a pupil's slides. `image_name` is its name (default: the file's name without extension); the same name replaces it. The upload replies `{ success, file: { name, file_name, width, height, replaced, warnings } }`; `warnings` name any image it looks very like.
- `practical_file`: one pupil's file for one slot, max 25 MB, with `pupil_id` and `slot`. It must be the slot's kind (a `.pptx` name for the pptx slot). It replaces the slot's file and does **not** hand in. The upload replies `{ success, file: { file_id, submission_id, slot_key, file_name, bytes, replaced_file_id, requeued } }`; a refused file is a 422 and the link can be used again.

#### `get_practical_assessment_evidence`
What the reader stored from one pupil's files (latest submission), to audit what the marker saw. Per slot: `file` (`file_id`, `file_name`, `bytes`, `uploaded_at`) or null, and `read` (null until read): `{ status: "error", kind, error, too_large }`, or `status: "ok"` with `read_at`, `cache_key`, `warnings` and
- database (a database assessment's accdb slot): `error: null`, `summary` and `description`, see *Database assessment activities*;
- presentation: `slide_count`, `sections: [{ key, title, text }]` (the description exactly as a presentation source gives it; narrow with `sections`), `slide_images: { status: "ok", slide_count, rendered: [{ slide, width, height, bytes }], not_rendered } | { status: "unavailable", reason } | null`;
- PDF: `page_count`, `text_chars`, `text_truncated`;
- evidence document: `sections: [{ label, heading, text, images, image_sizes, not_shown }]`, `unplaced: { text, images, not_shown }` (outside every heading: kept for the teacher, never marked), `missing_headings`, `template`.

No picture data, paths or fingerprints are returned.

**Input:** `{ activity_id, pupil_id, slot?, sections? }`. `sections` are presentation selectors on a PowerPoint assessment and database selectors on a database assessment. An unknown `sections` selector is refused, listing the valid ones.  
**Output:** `{ evidence: { activity_id, pupil_id, first_name, last_name, submission_id, mark_status, mark_error, slots: [{ slot_key, label, kind, required, file, read }] } | null }`

#### `hand_in_powerpoint_assessment`
A teacher's *Hand in* for one pupil on a PowerPoint **or database** assessment (the tool keeps its name for both), as the pupil's button: marking starts (one read, then one AI mark per question; feedback stays hidden until released). Refused, naming them, while a required slot is empty. Handing in again does nothing.

**Input:** `{ activity_id, pupil_id }`  
**Output:** `{ hand_in: { activity_id, pupil_id, submission_id, already_handed_in, handed_in, mark_status } | null }`

### Database assessment activities

A practical task set **inside a lesson** as a `database-assessment` activity
(migration 146): each pupil uploads a Microsoft Access database (`.accdb`) and
an evidence document (`.docx`, screenshots and typed answers under headings),
plus any PDF printouts, into named upload slots, then hands in. It works like a
PowerPoint assessment, with the same tools and the same rules (hand-in, *Undo
hand in*, Request Resubmission, the read with no model, one AI mark per
question, Check/Confirm, flags, feedback PDFs). The database is read by DINO's
own reader (mdbtools) and given to the marker as exact facts: tables, fields,
lookups, saved sorts, records, relationships, saved query designs, forms and
reports with their base tables, and the changes from the starting database.
Form and report design (fonts, borders, positions) is not in the file and is
judged from screenshots only. There are no supplied images.

**Workflow**

1. `create_activity` with `type: "database-assessment"`. `body_data` is required: `{ "instructions"?: "…", "uploadSlots": [{ "key": "database", "label": "…", "kind": "accdb" | "pdf" | "docx", "required": true, "hint"?: "…" }, …], "evidenceTemplateFile"?: "<an activity file, the blank evidence .docx>", "startingDatabaseFile"?: "<an activity file, the .accdb pupils start from>", "showMarkSchemeToPupils"?: false }`. 1–8 slots with unique keys, exactly one `accdb` slot, which is required. Upload the starting database and the evidence template with `create_assessment_activity_file_upload_link` kinds `starting_database` and `evidence_template`, which store them as activity files and set these keys; each pupil's database is compared with the starting database.
2. `create_assessment_activity_file_upload_link` with `kind: "mark_scheme"` (and `"question_paper"` if pupils should see one), `kind: "starting_database"`, `kind: "evidence_template"` and, per file a question's `reference_file` evidence names, `kind: "reference_file"` with `file_name`. `supplied_image` is refused: "kind "supplied_image" is for PowerPoint assessments".
3. `set_assessment_activity_questions`: every question with its criteria, `mark_scheme` text, `evidence` and **`rules`** (every question the AI marks needs rules; see *Rule marking*).
4. Pupils upload and press *Hand in*; marking starts then. A teacher can upload for a pupil with `kind: "practical_file"` (the `.accdb` in the accdb slot) and hand in with `hand_in_powerpoint_assessment`.
5. `get_assessment_activity`, `get_assessment_activity_result` and `get_practical_assessment_evidence` to check; `set_assessment_activity_question_marks` to correct or confirm.

**Evidence sources.** `evidence_section`, `file` and `reference_file` as on a PowerPoint assessment (`presentation` and `slide_images` are refused), plus:
- `{ source: "database", slot, sections?, required? }`: the reader's report of the accdb slot. `sections` from `tables`, `fields`, `relationships`, `lookups`, `table-sort`, `records` (every table's), `records:TABLE`, `changes`, `queries` (the list and every query's design), `query:NAME` (one query's design), `objects` (the list of forms and reports and every one's design), `forms` / `reports` (every form's / report's design), `form:NAME` / `report:NAME` (one's design), `warnings`; default all but `records`, `forms`, `reports` and the single query, form and report keys (so `objects` gives every design). A design, read from the file, gives the record source, default view, saved sort and filter, a report's sorting and grouping levels and page (paper, orientation, margins), then each section with its height and back colour and one line per control (kind, name, caption or control source, picture name, position and size in cm, font, alignment, colours, back and border style, hidden); a value not stored is marked `*` (Access's default) or `~` (the object's own default for that kind of control), or given as "not set (Access default)". A question's designs stop after 30 000 characters in all, named ones first; one past that is a line telling the marker it is not given (not missing). A source may name at most 3 forms and reports. Names ignore case. With `required: true`, a named table, query, form or report the database does not have makes the answer blank (0, with the reason, e.g. "There is no saved query called NOPE in your database.", "There is no form called NOPE in your database."), with no model call.

**Files.** `.mdb` files are refused (save as `.accdb`), and so are Access lock files (`.laccdb`), files that are not Access databases, and damaged or password-protected databases, with the reader's message. Records are given to the marker at most 200 per table.

**Rule marking** (migration 154). Each question can carry marking rules: points checked on the pupil's database by code, with no model (`src/lib/database-assessment/rules/`). The rules are `{ points: [{ id, marks, check, why_not_awarded, how_to_improve }] }`; the points' marks add up to the question's `max_marks`; `check` is one of the rule language's checks (tables, fields, records, queries and their results, form and report designs, `all` / `any` / `not` / `count_at_least`), or `{ kind: "manual", reason }` for a process or screenshot point, which the rules never decide. A table, query, form or report a check names is found by that name, else by the one object of its kind with a near spelling, else by the one object of its kind the pupil added (never one named, or nearly named, as another object the activity's rules use); the point's `reason` names the stand-in, and `table_exists`, `query_exists` and `object_exists` (checks of the name itself) take the name only. A `query_result`'s `first_row` / `last_row` is undecided when records tied with it on the query's sort (or a query with no sort) differ, only some of them matching. The two comments are shown to the pupil when the point is lost. New database assessments must include rules for every question the AI marks; a question whose points are all `manual` counts as having rules. The activity's mode, `rule_marking`:
- `"off"` (the default): the rules never run.
- `"shadow"`: when a question is marked, its rules run first and their result is stored; the AI marks it as before (the request, mark reuse and Message Batches are unchanged). Compare the two with `get_assessment_activity_result`'s `rule_result`.
- `"on"`: a question whose points are all decided (pass or fail) is marked by its rules, with no model call: the passed points' marks fill the question's criteria in order, the failed points' comments go on the criteria they would have filled, the rule reasons are the teacher-only `marker_evidence`, and the job row has `marker: "rules"` and the rules hash. Any undecided point, and the question goes to the AI as before (the job row's `model_request.rules` names the undecided points). A question with no rules goes to the AI and its log and job row say "No rules provided for this question; marked by AI".

A teacher's marks are never overwritten. The pupil's name is used by the rules only (a rule can look for it in a report), never stored, logged or sent to a model. The rules run once per mark job, before a request is parked for a batch. `body_data.ruleMarking` is set only this way, never by `create_activity` or `update_activity`. `scripts/load-database-rules.sh` loads rules files (`scripts/database-assessments/rules/<slug>.json`) into the activities and can set the mode.

`get_assessment_activity` on this type returns `kind: "database-assessment"`, `body` as for PowerPoint plus `starting_database_file`, `supplied_images: []`, the same per-pupil `handed_in`, `files` and `missing_required`, `rule_marking: { mode, coverage: "rules: n of m AI-marked questions", ai_marked, with_rules, missing (labels), note }` (`note` is "No rules provided for questions: …. Add marking rules for each question …" or null), and `has_rules` per question.

`get_assessment_activity_result` on this type has `script: null`, the `powerpoint` object as for PowerPoint (the field keeps its name), and each question also has `evidence_sources`, `marker_evidence`, `evidence_texts: [{ title, text }]` (per `database` source, the report sections the marker is given), `has_rules` and `rule_result`: the latest run of the question's rules on the submission, `{ mode, applied, decided, awarded, total, undecided_marks, current, evaluated_at, points: [{ id, marks, status: "pass" | "fail" | "undecided", awarded, reason }] }` or null (`applied`: the rules wrote the marks; `current`: run with the question's present rules). All teacher-only, like `marker_evidence`.

`get_practical_assessment_evidence` on this type reports the accdb slot as `{ status: "ok", kind: "database", error: null, summary, description, warnings }` (or `{ status: "error", kind, error, too_large }`):
- `summary: { version, tables: [{ name, fields: [{ name, type, size, required, lookup, validation_rule, default_value, format, input_mask }], rows, sort, filter }], queries: [{ name, type, sql, tables, joins, outputs, hidden_fields, where, group_by, having, order_by }], forms: [{ name, base_tables }], reports: [{ name, base_tables }], relationships: [{ name, primary_table, primary_fields, related_table, related_fields, enforced, cascade_update, cascade_delete }], starting_database: { file_name } | null, changes | null }`. `rows` is the record count; no record values are listed but the changes' (at most 200 added, removed or changed records per table, `truncated` when there are more). `changes` is null when there is no starting database to compare with.
- `description`: the report as the marker is given it, records at most 200 per table; `sections` (database selectors) narrows it.

No picture data is returned.

---

### Pupil feedback

These two tools follow the same flow as the assignment results page. Writes go through the same shared functions as the page (`src/lib/feedback/teacher-feedback.ts`), so the rules match: a criterion edit becomes a teacher mark that survives a re-mark, the activity total is recalculated, and an overall edit is recorded in the pupil's feedback history. Neither tool changes whether the pupil can see feedback. That is still controlled by the assignment's feedback switch. With feedback switched on, the pupil sees an edit straight away.

#### `get_pupil_lesson_feedback`
Returns one pupil's work and feedback on a lesson's marked activities, or on one activity if `activity_id` is given. For each activity it returns:
- the pupil's answer, with pasted images left out, and any uploaded file names;
- `status` (`override` means a teacher set the mark), plus `score` and `marks_awarded` out of `max_marks`. A missing answer has `status: "missing"` and `marks_awarded: 0`, because missing work counts as 0 everywhere in DINO. When `submission_id` is null the pupil didn't answer; when it's set, the answer hasn't been marked yet;
- the overall `teacher_feedback` and `auto_feedback`;
- per success criterion: the mark, the comment the pupil is shown, the AI's comment, the teacher's comment and `provenance`;
- for an `assessment-paper` or `powerpoint-assessment` activity, `assessment_paper` as well: `script_uploaded` (a paper) or `handed_in` (a PowerPoint assessment), `mark_status`, and `questions`, each with its `label`, `awarded` (null until marked) out of `available`, `provenance`, and its `criteria`. Each criterion row has its `allocation` (its share of the question's marks), `awarded` out of `available`, `feedback` (what the pupil is shown: the teacher's comment if set; nothing if a teacher changed the mark without commenting; otherwise the AI's), `why_not_awarded`, `how_to_improve`, `teacher_feedback` and `provenance`. On a paper the activity-level `criteria` are the roll-up of these rows across questions.

`feedback_visibility` lists the pupil's class assignments and interventions for the lesson, and says whether feedback is switched on for any of them.

**Input:** `{ pupil_id: string, lesson_id: string, activity_id?: string }`  
`totals` gives the lesson score on the same baseline as every report: `marks_awarded` out of the full `max_marks` of every marked activity with success criteria, and `percent`. It also counts `unanswered` and `not_yet_marked` questions. An activity without criteria is still listed, with `counts_for_progress: false`, but is left out of `totals`.

**Output:** `{ feedback: { pupil_id, lesson_id, lesson_title, feedback_visibility: { assigned, visible_to_pupil, assignments }, totals: { marks_awarded, max_marks, percent, unanswered, not_yet_marked }, activities: [...] } | null }`

#### `set_pupil_feedback`
Sets a mark and/or comment on one activity for one pupil.

- **Overall** (leave out `success_criteria_id`): the whole-activity override from the results page. `marks` (0 to `max_marks`) and `feedback` are saved together, as on the page. Whichever one you leave out keeps its current value. If the pupil hasn't submitted, a submission is created, as on the page. On an activity with success criteria (other than the self-marking types), the total is the sum of the criteria, so `marks` must be 0 or full, which records the same on every criterion, or the current total, sent with a comment. A part mark is refused: mark each criterion instead.
- **Per criterion** (pass `success_criteria_id`): `marks` (0 to the criterion's `available`) makes the row a teacher mark. `feedback` sets the teacher's comment, which replaces the AI's. Either can be given alone. This needs a submission. Criteria not marked yet are recorded at 0 the first time one is marked.

An activity without success criteria is not marked and does not count towards progress (migration 129).

`feedback: ""` clears a comment. The reply contains the activity's updated feedback and its visibility.

**Input:** `{ pupil_id: string, activity_id: string, success_criteria_id?: string, marks?: number, feedback?: string }`  
**Output:** `{ result: { activity, feedback_visibility } | null }`

---

### Interventions

A lesson written for **one pupil** and assigned to them alone (`108-interventions.sql`).
Underneath it is an ordinary lesson (`lessons.kind = 'intervention'`), so every
activity, marking and success-criterion tool works on it unchanged. It sits in the
unit whose material it covers, but never appears in that unit's lesson list
(`get_lessons_for_unit`), the planner, class reports, the dashboard or the public
browser — the database refuses to plan it for a class or make it public. Only its
pupil can open it, under **My Interventions**; any teacher can see it at
`/interventions` and on the pupil's report.

Interventions are created **only through MCP**. The app reads them.

**Workflow**

1. `list_groups` → `list_group_pupils` — the real pupil id. Never guess one from a name.
2. `get_pupil_gaps` — the pupil's weakest learning objectives and success criteria.
3. `create_intervention` — makes the lesson in the right unit, links target LOs, assigns it.
4. `create_activity` on the returned `lesson_id`, then `add_success_criterion_to_activity` for the criteria being targeted.
5. `list_interventions` — check it, and later its progress and score.

**Rules**

- **One pupil each.** For several pupils, create one intervention per pupil, each written for that pupil's gaps.
- **Derived status.** `assigned` (nothing handed in) → `in_progress` → `completed` (every active scorable activity has a submission). Only `cancelled` is stored. An intervention with no scorable activities never completes.
- **Deleted interventions.** A teacher can delete interventions on `/interventions` (migration 109, `intervention_assignments.active = false`). Deleting is soft — the lesson and work are kept — but a deleted intervention is gone from every MCP tool, report and list, and `update_intervention` reports it as not found. There is no MCP tool to delete or restore one.
- **Score** is the mean of the scored activities' scores (0–1), from `compute_submission_base_score` on the pupil's current attempt.
- **Kept separate.** Intervention scores never feed class averages or the pupil's normal LO results, and `get_pupil_gaps` ignores intervention work.
- **Feedback straight away.** The pupil sees marks and feedback as soon as each activity is marked; there is no release switch.
- **Fixed kind.** A lesson can never be switched between standard and intervention.

#### `get_pupil_gaps`
**Input:** `{ pupil_id, curriculum_id?, unit_id? }`
**Output:** `{ gaps: [{ learning_objective_id, title, curriculum_id, lowest_score, lesson_work: { awarded, available, score, criteria: [{ success_criteria_id, description, awarded, available, score }] } | null, assessments: [{ assessment_id, title, assessed_on, awarded, available, score }] }] }` — weakest first. `lesson_work` comes from per-criterion marks on class lessons (`legacy` marks excluded); `assessments` from written papers whose objectives are linked to that LO. `unit_id` narrows lesson work only.

#### `create_intervention`
**Input:** `{ pupil_id, unit_id, title, reason?, due_date? (YYYY-MM-DD), group_id?, source_assessment_id?, learning_objective_ids?: string[] }`
**Output:** `{ intervention: InterventionSummary }`

`group_id` defaults to the pupil's only class (left empty if they are in several). Target LOs must belong to the unit's curriculum. The setting teacher is recorded from the OAuth sign-in.

#### `list_interventions`
**Input:** `{ pupil_id?, group_id?, statuses?: ("assigned"|"in_progress"|"completed"|"cancelled")[] }`
**Output:** `{ interventions: InterventionSummary[] }` — newest first.

`InterventionSummary` = `{ intervention_id, lesson_id, lesson_title, unit_id, unit_title, pupil_id, pupil_name, group_id, set_by_name, set_at, due_date, reason, source_assessment_id, status, overdue, started_at, completed_at, scorable_activities, submitted_activities, scored_activities, score, learning_objectives: [{ learning_objective_id, title }] }`

#### `update_intervention`
**Input:** `{ intervention_id, title?, due_date? ("" clears), reason?, cancelled?: boolean, feedback_visible?: boolean, locked?: boolean }`
**Output:** `{ intervention: InterventionSummary }`

Cancelling hides it from the pupil and blocks them opening it; their work is kept. `cancelled: false` restores it.

`feedback_visible` (migration 110, on by default) decides whether the pupil sees marks and feedback as soon as they exist. Teachers can also switch it on `/interventions`; a change reaches a pupil's open lesson page live.

`locked` (migration 111, off by default) makes the intervention read-only for the pupil, exactly as locking a class lesson does: they can open it but cannot change answers, upload or download files. The server enforces it (`src/lib/lesson-lock.ts`).

### Utility

#### `status`
Health probe.

**Input:** none  
**Output:** `{ status: "ok", timestamp: string }`

---

## Implementation

| File | Purpose |
|---|---|
| `src/app/api/MCP/route.ts` | Main MCP server — tool registration |
| `src/app/api/MCP/files/lesson/route.ts` | Direct lesson file upload endpoint |
| `src/app/api/MCP/files/activity/route.ts` | Direct activity file upload endpoint |
| `src/lib/mcp/auth.ts` | Bearer token verification |
| `src/lib/mcp/guards.ts` | `assertUnitExists` / `assertLessonExists` — clear "not found" errors before a write |
| `src/lib/mcp/audit.ts` | `recordMcpCall` — writes `mcp_audit_log` |
| `src/lib/mcp/upload-links.ts` | Create / claim / release one-time upload links |
| `src/app/api/MCP/upload/[token]/route.ts` | The endpoint a one-time upload link points at |
| `src/lib/mcp/file-input.ts` | Base64 decoding, the shared 5 MB limit, and the SSRF-guarded fetch behind the `*_from_url` tools |
| `src/lib/mcp/curriculum.ts` | Curriculum read/write helpers |
| `src/lib/mcp/units.ts` | Unit read/write helpers |
| `src/lib/mcp/lessons.ts` | Lesson read/write/upload helpers |
| `src/lib/mcp/losc.ts` | AO / LO / SC read/write helpers |
| `src/lib/mcp/activities.ts` | Activity read/write/upload helpers |
| `src/lib/mcp/timetable.ts` | Teacher / group lookup and timetable slot CRUD |
| `src/lib/sub-units/store.ts` | Sub unit reads/writes and the keep-together rule, shared with the unit page |
| `src/lib/mcp/assignments.ts` | Read-only lesson assignments (class, lesson, dates) from the planner |
| `src/lib/interventions/store.ts` | Intervention reads/writes, derived status and score, pupil gaps, and the pupil access rule |
| `src/lib/assessments/store.ts` | Assessment paper reads/writes (shared with future server actions) |
