// The rule language for one database-assessment question: a list of marking
// points, each worth whole marks, each with one check on the pupil's
// database (src/lib/accdb DatabaseSnapshot, its diff against the starting
// database, and query results from an injected runner). Checks are generic
// data: nothing in code knows a particular paper. Names (tables, fields,
// queries, forms, reports) are compared the way Access compares them
// (databaseNameKey: case and spacing ignored); a name the pupil's database
// lacks falls back to a near spelling, then to the one object of its kind
// the pupil added, except in table_exists, query_exists and object_exists,
// which check the name itself (evaluate.ts objectByName). Texts a pupil types (titles,
// captions, record values given as {fuzzy}) are compared with fuzzyEquals.
//
// Check kinds (`kind`):
//   Tables:   table_exists, field, lookup, table_sort, relationship
//   Records:  record_exists, record_count, record_changed
//   Queries:  query_exists, query_design, query_criterion, query_result
//   Designs:  object_exists, object_design, section, control, section_text,
//             bound_fields, layout, report_sort
//   Other:    manual (always undecided: a screenshot or process point),
//             all, any, not, count_at_least
// See evaluate.ts for exactly what each one decides and when it is undecided.

import { z } from "zod"

// ---------- values ----------

/**
 * How a value in the database (a record, a query result cell, a criteria
 * literal, a field property) is matched:
 *   "text"            the same text, ignoring case and repeated spaces;
 *   123               the same number ("450", "450.00", "£450.00" all match 450);
 *   true / false      Yes/No (Yes, True, -1, On / No, False, 0, Off);
 *   {exact}           exactly this text (only outer spaces ignored), e.g. a phone number;
 *   {fuzzy}           fuzzyEquals (case, dashes, spaces, punctuation, small typos);
 *   {number, tolerance}
 *   {date}            the same calendar date, given as DD-MM-YYYY or YYYY-MM-DD;
 *   {one_of}          any of these;
 *   {not_empty} / {empty}
 */
export type ValueMatch =
  | string
  | number
  | boolean
  | { exact: string }
  | { fuzzy: string }
  | { number: number; tolerance?: number }
  | { date: string }
  | { one_of: ValueMatch[] }
  | { not_empty: true }
  | { empty: true }

const DATE_TEXT = /^(\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})$/

export const ValueMatchSchema: z.ZodType<ValueMatch> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.object({ exact: z.string() }).strict(),
    z.object({ fuzzy: z.string().min(1) }).strict(),
    z.object({ number: z.number(), tolerance: z.number().min(0).optional() }).strict(),
    z.object({ date: z.string().regex(DATE_TEXT, "a date is DD-MM-YYYY or YYYY-MM-DD") }).strict(),
    z.object({ one_of: z.array(ValueMatchSchema).min(1) }).strict(),
    z.object({ not_empty: z.literal(true) }).strict(),
    z.object({ empty: z.literal(true) }).strict(),
  ]),
)

/** A length in cm (or a size in pt): exactly (± tolerance, default 0.05) or in a range. */
export const MeasureSchema = z.union([
  z.number(),
  z.object({ equals: z.number(), tolerance: z.number().min(0).optional() }).strict(),
  z
    .object({ min: z.number().optional(), max: z.number().optional() })
    .strict()
    .refine((m) => m.min !== undefined || m.max !== undefined, "give min, max or both"),
])
export type Measure = z.infer<typeof MeasureSchema>

const COLOUR_NAMES = ["white", "black", "dark", "medium", "pale", "light"] as const
/**
 * A colour: "white" (#FFFFFF only), "black" (#000000 only), "dark" (HSL
 * lightness below 0.35, black included), "pale" (above 0.8, white not
 * included), "medium" (between), "light" (pale or white); {hex: "#RRGGBB"};
 * or a list, any of which matches.
 */
const OneColourSchema = z.union([z.enum(COLOUR_NAMES), z.object({ hex: z.string().regex(/^#[0-9A-Fa-f]{6}$/) }).strict()])
export const ColourMatchSchema = z.union([OneColourSchema, z.array(OneColourSchema).min(1)])
export type ColourMatch = z.infer<typeof ColourMatchSchema>

const SortKeySchema = z.object({ field: z.string().min(1), descending: z.boolean().default(false) }).strict()
export type SortKey = z.infer<typeof SortKeySchema>

const RowMatchSchema = z.record(z.string(), ValueMatchSchema)
export type RowMatch = z.infer<typeof RowMatchSchema>

const CountSchema = z
  .object({ equals: z.number().int().min(0).optional(), min: z.number().int().min(0).optional(), max: z.number().int().min(0).optional() })
  .strict()
  .refine((c) => c.equals !== undefined || c.min !== undefined || c.max !== undefined, "give equals, min or max")

// ---------- tables ----------

const TableExists = z.object({ kind: z.literal("table_exists"), table: z.string().min(1) }).strict()

const FIELD_TYPES = [
  "Text", "Short Text", "Memo", "Long Text", "Number", "Byte", "Integer", "Long Integer", "Single", "Double", "Decimal",
  "Currency", "DateTime", "Date/Time", "Boolean", "Yes/No", "AutoNumber", "OLE", "Hyperlink", "Attachment",
] as const

const FieldCheck = z
  .object({
    kind: z.literal("field"),
    table: z.string().min(1),
    field: z.string().min(1),
    // false: the field must NOT be in the table.
    exists: z.boolean().default(true),
    // Access's names or mdb-schema's: "Short Text" = "Text", "Yes/No" =
    // "Boolean", "Date/Time" = "DateTime", "Long Text" = "Memo", "Number" =
    // any number size. "AutoNumber" is not read (undecided).
    type: z.enum(FIELD_TYPES).optional(),
    size: z.number().int().min(1).optional(),
    format: ValueMatchSchema.optional(),
    required: z.boolean().optional(),
    // Any of these, compared ignoring case and spaces ("Between 1 And 3").
    validation_rule: z.array(z.string().min(1)).min(1).optional(),
    validation_text: ValueMatchSchema.optional(),
    // Compared without the quotes Access adds around a text default.
    default_value: ValueMatchSchema.optional(),
    caption: ValueMatchSchema.optional(),
    input_mask: ValueMatchSchema.optional(),
    // DINO does not read indexes or primary keys: these are always undecided.
    indexed: z.enum(["no", "duplicates_ok", "no_duplicates"]).optional(),
    primary_key: z.boolean().optional(),
  })
  .strict()

const LookupCheck = z
  .object({
    kind: z.literal("lookup"),
    table: z.string().min(1),
    field: z.string().min(1),
    // The value list, exactly these values (text match), in this order when values_order is "exact".
    values: z.array(z.string()).min(1).optional(),
    values_order: z.enum(["any", "exact"]).default("any"),
    values_include: z.array(z.string()).min(1).optional(),
    limit_to_list: z.boolean().optional(),
    row_source_type: z.enum(["Value List", "Table/Query"]).optional(),
    // For a Table/Query lookup: the row source names this table or query.
    row_source_names: z.string().min(1).optional(),
    display_control: z.enum(["Combo Box", "List Box"]).optional(),
  })
  .strict()

const TableSortCheck = z
  .object({
    kind: z.literal("table_sort"),
    table: z.string().min(1),
    // The saved sort, these keys in this order, and switched on.
    by: z.array(SortKeySchema).min(1),
  })
  .strict()

const RelationshipCheck = z
  .object({
    kind: z.literal("relationship"),
    one: z.object({ table: z.string().min(1), field: z.string().min(1) }).strict(),
    many: z.object({ table: z.string().min(1), field: z.string().min(1) }).strict(),
    enforced: z.boolean().optional(),
    cascade_update: z.boolean().optional(),
    cascade_delete: z.boolean().optional(),
    // true: one-to-one; false: one-to-many (read from the relationship's flags).
    one_to_one: z.boolean().optional(),
  })
  .strict()

// ---------- records ----------

const RecordExists = z
  .object({
    kind: z.literal("record_exists"),
    table: z.string().min(1),
    // Field name -> value. Every given field must match in one record.
    where: RowMatchSchema.refine((w) => Object.keys(w).length > 0, "give at least one field"),
    // "table": any record now in the table; "added": a record the pupil added
    // (needs the diff against the starting database).
    in: z.enum(["table", "added"]).default("table"),
  })
  .strict()

const RecordCount = z
  .object({ kind: z.literal("record_count"), table: z.string().min(1), where: RowMatchSchema.optional(), count: CountSchema })
  .strict()

const RecordChanged = z
  .object({
    kind: z.literal("record_changed"),
    table: z.string().min(1),
    // The record, by its first field (the field the diff pairs records by).
    key: ValueMatchSchema,
    field: z.string().min(1),
    from: ValueMatchSchema.optional(),
    to: ValueMatchSchema.optional(),
  })
  .strict()

// ---------- queries ----------

const QueryExists = z.object({ kind: z.literal("query_exists"), query: z.string().min(1) }).strict()

const QueryDesign = z
  .object({
    kind: z.literal("query_design"),
    query: z.string().min(1),
    tables: z.array(z.string().min(1)).min(1).optional(),
    // "exact": exactly these tables; "includes": at least these.
    tables_match: z.enum(["exact", "includes"]).default("exact"),
    // The shown fields, exactly these, in this order.
    fields_shown: z.array(z.string().min(1)).min(1).optional(),
    // Used for criteria or sort but not shown.
    hidden_fields_include: z.array(z.string().min(1)).min(1).optional(),
    // The design's sort, exactly these keys in this order ([] = no sort).
    sort: z.array(SortKeySchema).optional(),
  })
  .strict()

const CompareOp = z.enum(["=", "<>", "<", "<=", ">", ">=", "like", "not_like"])
const ConditionSchema = z.union([
  z.object({ op: CompareOp, value: ValueMatchSchema }).strict(),
  z.object({ op: z.enum(["between", "not_between"]), low: ValueMatchSchema, high: ValueMatchSchema }).strict(),
  // The field is one of these values: in one criteria cell ("A" Or "B", In
  // (…)) or spread over Or rows. Each row must name some of them, and all of
  // them together.
  z.object({ op: z.literal("in"), values: z.array(ValueMatchSchema).min(1) }).strict(),
  // Not In (…): exactly these values in one criteria cell.
  z.object({ op: z.literal("not_in"), values: z.array(ValueMatchSchema).min(1) }).strict(),
  z.object({ op: z.enum(["is_null", "is_not_null"]) }).strict(),
])
export type Condition = z.infer<typeof ConditionSchema>

const QueryCriterion = z
  .object({
    kind: z.literal("query_criterion"),
    query: z.string().min(1),
    field: z.string().min(1),
    // Accepted forms: one condition, or several that must all be on the same
    // criteria row (e.g. >= and < in place of Between). Criteria in a Totals
    // query's HAVING count as well as WHERE. A row with another condition on
    // the field that is not part of the accepted form is undecided.
    accept: z.array(z.union([ConditionSchema, z.array(ConditionSchema).min(1)])).min(1),
    // "every": on every Or row (the criterion must be repeated); "any": on at least one.
    rows: z.enum(["every", "any"]).default("every"),
  })
  .strict()

const QueryResult = z
  .object({
    kind: z.literal("query_result"),
    query: z.string().min(1),
    // The result's columns, exactly these (by name), in order unless columns_order is false.
    columns: z.array(z.string().min(1)).min(1).optional(),
    columns_order: z.boolean().default(true),
    row_count: CountSchema.optional(),
    // Exactly these rows (each given by some of its columns). rows_order
    // "exact": in this order as far as the query's sort decides it (rows
    // whose sort fields are equal may come in any order among themselves; a
    // sort field the result does not show makes the order strict); "any":
    // in any order.
    rows: z.array(RowMatchSchema).optional(),
    rows_order: z.enum(["exact", "any"]).default("any"),
    include_rows: z.array(RowMatchSchema).min(1).optional(),
    exclude_rows: z.array(RowMatchSchema).min(1).optional(),
    // The first / last record. Records tied with it on the query's sort (all
    // of them with no sort) could show in its place: every one must match;
    // only some of them matching is undecided.
    first_row: RowMatchSchema.optional(),
    last_row: RowMatchSchema.optional(),
  })
  .strict()

// ---------- forms and reports ----------

const ObjectKind = z.enum(["form", "report"])
const SECTION_NAMES = ["header", "footer", "detail", "page_header", "page_footer", "group_header", "group_footer"] as const
const SectionName = z.enum(SECTION_NAMES)
export type SectionName = z.infer<typeof SectionName>
const SectionsSchema = z.union([SectionName, z.array(SectionName).min(1), z.literal("any")])

const CONTROL_TYPES = [
  "label", "text_box", "combo_box", "list_box", "check_box", "option_button", "toggle_button", "image",
  "command_button", "subform", "line", "rectangle", "bound",
] as const
export type ControlType = (typeof CONTROL_TYPES)[number]

const ObjectRef = { object: ObjectKind, name: z.string().min(1) }

const ObjectExists = z.object({ kind: z.literal("object_exists"), ...ObjectRef }).strict()

const ObjectDesign = z
  .object({
    kind: z.literal("object_design"),
    ...ObjectRef,
    // A table or query name (name match).
    record_source: z.string().min(1).optional(),
    default_view: z.enum(["Single Form", "Continuous Forms", "Datasheet", "Split Form", "Report View", "Print Preview"]).optional(),
    orientation: z.enum(["portrait", "landscape"]).optional(),
    paper_size: z.string().min(1).optional(),
    width_cm: MeasureSchema.optional(),
  })
  .strict()

const SectionCheck = z
  .object({
    kind: z.literal("section"),
    ...ObjectRef,
    section: SectionName,
    height_cm: MeasureSchema.optional(),
    back_colour: ColourMatchSchema.optional(),
    visible: z.boolean().optional(),
  })
  .strict()

const SelectorSchema = z
  .object({
    type: z.union([z.enum(CONTROL_TYPES), z.array(z.enum(CONTROL_TYPES)).min(1)]).optional(),
    caption: z.string().min(1).optional(),
    caption_in: z.array(z.string().min(1)).min(1).optional(),
    // A field name, or an expression such as "=Now()" (compared ignoring case and spaces).
    control_source: z.string().min(1).optional(),
    control_source_in: z.array(z.string().min(1)).min(1).optional(),
    // Any of these appears in the control source (ignoring case and spaces), e.g. "Now()", "[Page]".
    control_source_contains: z.array(z.string().min(1)).min(1).optional(),
    // The picture's file name, fuzzy, ignoring its extension.
    picture: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
  })
  .strict()
export type ControlSelector = z.infer<typeof SelectorSchema>

const ALIGN = ["General", "Left", "Center", "Right", "Distribute"] as const
const BORDER = ["Transparent", "Solid", "Dashes", "Short dashes", "Dots", "Sparse dots", "Dash dot", "Dash dot dot", "Double solid"] as const

const ExpectSchema = z
  .object({
    font_class: z.enum(["serif", "sans_serif"]).optional(),
    font_name: z.string().min(1).optional(),
    font_size: MeasureSchema.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    align: z.union([z.enum(ALIGN), z.array(z.enum(ALIGN)).min(1)]).optional(),
    fore_colour: ColourMatchSchema.optional(),
    // What shows behind the text: the control's back colour, or its section's
    // when the control's back style is Transparent.
    background: ColourMatchSchema.optional(),
    back_style: z.enum(["normal", "transparent"]).optional(),
    border_style: z.union([z.enum(BORDER), z.array(z.enum(BORDER)).min(1)]).optional(),
    // 0 = Hairline.
    border_width_pt: z.number().int().min(0).optional(),
    left_cm: MeasureSchema.optional(),
    top_cm: MeasureSchema.optional(),
    width_cm: MeasureSchema.optional(),
    height_cm: MeasureSchema.optional(),
    // Estimated: left = the control starts in the left quarter of the
    // object's width, right = it ends in the right quarter, centre = its
    // middle within 10% of the width of the middle; top = it starts in the
    // top half of its section, bottom = it ends in the bottom half. A
    // control wider than half the object is undecided left/centre/right.
    position: z
      .object({ horizontal: z.enum(["left", "centre", "right"]).optional(), vertical: z.enum(["top", "bottom"]).optional() })
      .strict()
      .optional(),
    caption: z.string().min(1).optional(),
    control_source: z.string().min(1).optional(),
    // The Format property is (not) one of these; no Format stored counts as "".
    format_in: z.array(z.string()).min(1).optional(),
    format_not_in: z.array(z.string()).min(1).optional(),
    visible: z.boolean().optional(),
    // An embedded macro or an On Click setting is stored (its actions are not read).
    has_action: z.boolean().optional(),
    // Estimated: the caption fits on one line of the control's width.
    one_line: z.literal(true).optional(),
  })
  .strict()
export type ControlExpect = z.infer<typeof ExpectSchema>

const ControlCheck = z
  .object({
    kind: z.literal("control"),
    ...ObjectRef,
    section: SectionsSchema,
    select: SelectorSchema,
    expect: ExpectSchema.default({}),
    // "any": some selected control meets `expect`; "all": at least one is
    // selected and every one meets it; "none": no control is selected.
    match: z.enum(["any", "all", "none"]).default("any"),
    // With caption_in or control_source_in: each listed value must be
    // selected by at least one control ("all heading labels needed").
    require_each: z.boolean().default(false),
  })
  .strict()

const SectionText = z
  .object({
    kind: z.literal("section_text"),
    ...ObjectRef,
    section: SectionsSchema,
    // Each text appears (fuzzyContains) in the section's captions and literal expressions.
    contains: z.array(z.string().min(1)).default([]),
    // At least this many numbers of 3 or more digits appear as words of their
    // own (a candidate or centre number); digits inside a word ("A4", "Room12")
    // and short numbers ("Pupil 1") do not count.
    numbers_at_least: z.number().int().min(1).optional(),
    // The pupil's name appears as whole words: their surname (last name
    // word), or else every name word of 3+ letters. Name words that are also
    // in `contains` (a company name) are left out. Undecided without the
    // name in the evaluation input.
    contains_pupil_name: z.boolean().optional(),
  })
  .strict()

const BoundFields = z
  .object({
    kind: z.literal("bound_fields"),
    ...ObjectRef,
    section: SectionName.default("detail"),
    // The bound controls' fields (control sources that are not expressions).
    fields: z.array(z.string().min(1)).min(1),
    // true: no other field; false: at least these.
    exact: z.boolean().default(true),
    order: z.enum(["left_to_right", "top_to_bottom", "any"]).default("any"),
  })
  .strict()

const LayoutCheck = z
  .object({
    kind: z.literal("layout"),
    ...ObjectRef,
    // Estimated from positions (see evaluate.ts).
    layout: z.enum(["tabular", "columnar"]),
  })
  .strict()

const ReportSort = z
  .object({
    kind: z.literal("report_sort"),
    name: z.string().min(1),
    // The report's sort levels, these keys in this order.
    by: z.array(SortKeySchema).min(1),
    // Also pass when the report stores no sort levels and its record source
    // query sorts by these keys.
    allow_record_source_order: z.boolean().default(false),
    // No group header or footer section.
    no_grouping: z.boolean().default(true),
  })
  .strict()

const Manual = z.object({ kind: z.literal("manual"), reason: z.string().min(1) }).strict()

// ---------- all checks ----------

type Leaf =
  | z.infer<typeof TableExists>
  | z.infer<typeof FieldCheck>
  | z.infer<typeof LookupCheck>
  | z.infer<typeof TableSortCheck>
  | z.infer<typeof RelationshipCheck>
  | z.infer<typeof RecordExists>
  | z.infer<typeof RecordCount>
  | z.infer<typeof RecordChanged>
  | z.infer<typeof QueryExists>
  | z.infer<typeof QueryDesign>
  | z.infer<typeof QueryCriterion>
  | z.infer<typeof QueryResult>
  | z.infer<typeof ObjectExists>
  | z.infer<typeof ObjectDesign>
  | z.infer<typeof SectionCheck>
  | z.infer<typeof ControlCheck>
  | z.infer<typeof SectionText>
  | z.infer<typeof BoundFields>
  | z.infer<typeof LayoutCheck>
  | z.infer<typeof ReportSort>
  | z.infer<typeof Manual>

export type RuleCheck =
  | Leaf
  | { kind: "all"; checks: RuleCheck[] }
  | { kind: "any"; checks: RuleCheck[] }
  | { kind: "not"; check: RuleCheck }
  | { kind: "count_at_least"; n: number; checks: RuleCheck[] }

export type RuleCheckInput = z.input<typeof LeafSchema> | { kind: "all" | "any"; checks: RuleCheckInput[] } | { kind: "not"; check: RuleCheckInput } | { kind: "count_at_least"; n: number; checks: RuleCheckInput[] }

const LeafSchema = z.discriminatedUnion("kind", [
  TableExists, FieldCheck, LookupCheck, TableSortCheck, RelationshipCheck,
  RecordExists, RecordCount, RecordChanged,
  QueryExists, QueryDesign, QueryCriterion, QueryResult,
  ObjectExists, ObjectDesign, SectionCheck, ControlCheck, SectionText, BoundFields, LayoutCheck, ReportSort,
  Manual,
])

export const RuleCheckSchema: z.ZodType<RuleCheck, RuleCheckInput> = z.lazy(() =>
  z.union([
    LeafSchema,
    z.object({ kind: z.enum(["all", "any"]), checks: z.array(RuleCheckSchema).min(1) }).strict(),
    z.object({ kind: z.literal("not"), check: RuleCheckSchema }).strict(),
    z
      .object({ kind: z.literal("count_at_least"), n: z.number().int().min(1), checks: z.array(RuleCheckSchema).min(1) })
      .strict()
      .refine((c) => c.n <= c.checks.length, "n is more than the number of checks"),
  ]),
) as z.ZodType<RuleCheck, RuleCheckInput>

export const RulePointSchema = z
  .object({
    id: z.string().min(1).max(40),
    marks: z.number().int().min(1),
    check: RuleCheckSchema,
    // Shown to the pupil when the point is lost: plain English, written as "you".
    why_not_awarded: z.string().trim().min(1).max(500),
    how_to_improve: z.string().trim().min(1).max(500),
  })
  .strict()
export type RulePoint = z.infer<typeof RulePointSchema>

export const QuestionRulesSchema = z
  .object({ points: z.array(RulePointSchema).min(1) })
  .strict()
  .refine((r) => new Set(r.points.map((p) => p.id)).size === r.points.length, "point ids must be different")
export type QuestionRules = z.infer<typeof QuestionRulesSchema>
export type QuestionRulesInput = z.input<typeof QuestionRulesSchema>
