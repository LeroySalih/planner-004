import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { type DatabaseChanges, diffDatabases } from '@/lib/accdb/diff'
import { runSelectQuery } from '@/lib/accdb/query-runner'
import { readAccessDatabase } from '@/lib/accdb/read'
import type {
  DatabaseFormOrReport,
  DatabaseQuery,
  DatabaseSnapshot,
  DatabaseTable,
  DesignControl,
  DesignProperties,
  DesignSection,
  FormOrReportDesign,
} from '@/lib/accdb/types'
import {
  allowedTypos,
  criteriaRows,
  editDistance,
  evaluateQuestionRules,
  ruleObjectNames,
  fuzzyContains,
  fuzzyEquals,
  normaliseFuzzy,
  QuestionRulesSchema,
  type QueryRunResult,
  type QuestionRules,
  type RuleCheck,
  type RuleDeps,
  type RuleInput,
  type RuleStatus,
} from '@/lib/database-assessment/rules'

// Rule marking for database-assessment questions
// (src/lib/database-assessment/rules/): the rule schema, the fuzzy text
// match, the criteria parser, every check kind on hand-built snapshots
// (pass, fail and undecided), then the sample Palm Grove rules on the
// teacher's model answer (every rule point passes) and on the starting
// database (every rule point fails), run with the real query runner.
// No database connection, no model; needs mdbtools for the last part.
//   npx tsx tests/database-assessment/rules.check.ts

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed += 1
  else passed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
}

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'database')

// ---------- hand-built snapshots ----------

const cm = (n: number) => Math.round(n * 567)

function table(name: string, fields: Array<Partial<DatabaseTable['fields'][number]> & { name: string }>, rows: Array<Record<string, string | null>>, extra: Partial<DatabaseTable> = {}): DatabaseTable {
  return {
    name,
    fields: fields.map((f) => ({
      type: 'Text', size: 30, required: null, notNull: false, validationRule: null, validationText: null, defaultValue: null,
      inputMask: null, format: null, caption: null, lookup: null, ...f,
    })),
    sort: { orderBy: null, orderByOn: null },
    filter: null,
    rowCount: rows.length,
    rows,
    rowsTruncated: false,
    ...extra,
  }
}

function ctrl(name: string, blobType: number, properties: DesignProperties, parent: string | null = null): DesignControl {
  return { name, type: '', typeCode: blobType, blobType, parent, properties }
}

function sec(name: string, blobType: number, properties: DesignProperties, controls: DesignControl[]): DesignSection {
  return { ...ctrl(name, blobType, properties), controls }
}

function design(sections: DesignSection[], properties: DesignProperties, extra: Partial<FormOrReportDesign> = {}): FormOrReportDesign {
  return { status: 'read', properties, sections, controlDefaults: {}, sortLevels: null, page: null, warnings: [], ...extra }
}

const LABEL = 0x64, IMAGE = 0x67, BUTTON = 0x68, TEXT = 0x6d, COMBO = 0x6f
const DETAIL = 0x98, HEADER = 0x99, FOOTER = 0x9a, PAGE_HEADER = 0x9b, PAGE_FOOTER = 0x9c

const DARK = 0x64381f // #1F3864
const PALE = 0xdaefe2 // #E2EFDA
const WHITE = 0xffffff

function lbl(name: string, caption: string, left: number, top: number, width: number, extra: DesignProperties = {}) {
  return ctrl(name, LABEL, { Caption: caption, Left: cm(left), Top: cm(top), Width: cm(width), Height: cm(0.7), ...extra })
}
function box(name: string, source: string, left: number, top: number, width: number, extra: DesignProperties = {}, kind = TEXT) {
  return ctrl(name, kind, { ControlSource: source, Left: cm(left), Top: cm(top), Width: cm(width), Height: cm(0.6), ...extra })
}

function memberForm(): DatabaseFormOrReport {
  return {
    name: 'MEMBER FORM',
    baseTables: ['MEMBERS'],
    design: design(
      [
        sec('FormHeader', HEADER, { Height: cm(2), BackColor: DARK }, [
          lbl('lblTitle', 'Gulf Star Swim Academy', 5.1, 0.2, 8.9, { FontSize: 18, FontWeight: 700, ForeColor: WHITE, BackStyle: 0 }),
          box('txtNow', '=Now()', 5.1, 1.3, 6.3, { Format: 'General Date' }),
          ctrl('Image16', IMAGE, { Picture: 'GULF STAR LOGO.png', Left: cm(0.3), Top: cm(0.2), Width: cm(4.4), Height: cm(1.7) }),
          ctrl('Image17', IMAGE, { Left: cm(12), Top: cm(0.2), Width: cm(4), Height: cm(1.7) }),
        ]),
        sec('Detail', DETAIL, { Height: cm(8), BackColor: PALE }, [
          lbl('lbl1', 'FIRST NAME', 0.5, 1.6, 5.9, { FontName: 'Arial', FontSize: 14, FontWeight: 700 }),
          box('Text3', 'FIRST NAME', 7, 1.6, 5, { TextAlign: 2 }),
          lbl('lbl2', 'SURNAME', 0.5, 2.6, 5.9, { FontName: 'Times New Roman', FontSize: 14, FontWeight: 700 }),
          box('Text5', 'SURNAME', 7, 2.6, 4.2, { TextAlign: 2 }),
          lbl('lbl3', 'CITY', 0.5, 3.6, 5.9, { FontName: 'Wingdings', FontWeight: 700 }),
          box('Text7', 'CITY', 7, 3.6, 3),
        ]),
        sec('FormFooter', FOOTER, { Height: cm(1.2) }, [
          ctrl('cmdSave', BUTTON, { Caption: 'Save Record', Left: cm(0.8), Top: cm(0.3), Width: cm(2.1), Height: cm(0.7), EmbeddedMacro: true }),
        ]),
      ],
      { RecordSource: 'MEMBERS', DefaultView: 0, Width: cm(17) },
    ),
  }
}

function listForm(view?: number, detailTops = [0.1, 0.1, 0.1]): DatabaseFormOrReport {
  return {
    name: 'CLASSES LIST FORM',
    baseTables: ['CLASSES'],
    design: design(
      [
        sec('FormHeader', HEADER, { Height: cm(2.4), BackColor: 0xe5dcd6 }, [
          lbl('lblTitle', 'Gulf Star – Classes', 0.4, 0.2, 7.7),
          lbl('lbl0', 'CLASS ID', 0.4, 1.4, 2.5, { OldBorderStyle: 1, BorderWidth: 2 }),
          lbl('lbl1', 'CLASS NAME', 3, 1.4, 4.8, { OldBorderStyle: 1, BorderWidth: 2 }),
          lbl('lbl2', 'FEE', 8, 1.4, 2, { OldBorderStyle: 1, BorderWidth: 1 }),
        ]),
        sec('Detail', DETAIL, { Height: cm(0.8) }, [
          box('Text1', 'CLASS ID', 0.4, detailTops[0], 2.5),
          box('Text3', 'CLASS NAME', 3, detailTops[1], 4.8),
          box('Text5', 'FEE', 8, detailTops[2], 2),
        ]),
      ],
      { RecordSource: 'CLASSES', Width: cm(18), ...(view === undefined ? {} : { DefaultView: view }) },
    ),
  }
}

function columnarReport(labelLeft = 0.5): DatabaseFormOrReport {
  return {
    name: 'MEDICAL REPORT',
    baseTables: null,
    design: design(
      [
        sec('ReportHeader', HEADER, { Height: cm(1.8) }, [lbl('lblTitle', 'Medical Forms Needed', 0.5, 0.4, 15, { FontName: 'Calibri' })]),
        sec('PageHeaderSection', PAGE_HEADER, { Height: 0 }, []),
        sec('Detail', DETAIL, { Height: cm(2.8) }, [
          lbl('Label0', 'FIRST NAME', labelLeft, 0.2, 2.9),
          box('Text1', 'FIRST NAME', 3.8, 0.2, 4.4, { TextAlign: 1 }),
          lbl('Label2', 'SURNAME', labelLeft, 0.9, 2.9),
          box('Text3', 'SURNAME', 3.8, 0.9, 4.4, { TextAlign: 1 }),
        ]),
        sec('PageFooterSection', PAGE_FOOTER, { Height: cm(0.8) }, [
          lbl('lblFooter', 'Gulf Star Swim Academy   Name: Sara Ali   Candidate number: 0001   Centre number: 99999', 0, 0.1, 19.2),
          box('Text9', '="Page " & [Page]', 10, 0.1, 5),
        ]),
      ],
      { RecordSource: 'Q1', Width: cm(19.2) },
      { sortLevels: [], page: { orientation: 'portrait', paperSize: 'A4', margins: null } },
    ),
  }
}

function tabularReport(levels: FormOrReportDesign['sortLevels']): DatabaseFormOrReport {
  return {
    name: 'CLASS REPORT',
    baseTables: null,
    design: design(
      [
        sec('ReportHeader', HEADER, { Height: cm(2.8) }, [
          ctrl('Image10', IMAGE, { Picture: 'GULF STAR LOGO.png', Left: cm(14.4), Top: cm(0.1), Width: cm(4.8), Height: cm(1.8) }),
          ctrl('Image11', IMAGE, { Picture: 'SWIMMER.png', Top: cm(0.1), Width: cm(1.9), Height: cm(1.8) }),
          ctrl('Image12', IMAGE, { Picture: 'GULF STAR LOGO.png', Left: cm(5.8), Top: cm(0.1), Width: cm(2.6), Height: cm(1.8) }),
        ]),
        sec('PageHeaderSection', PAGE_HEADER, { Height: cm(0.9) }, [
          lbl('Label0', 'FIRST NAME', 0, 0.1, 2.9, { FontName: 'Times New Roman' }),
          lbl('Label2', 'SURNAME', 3, 0.1, 2.7, { FontName: 'Times New Roman' }),
        ]),
        sec('Detail', DETAIL, { Height: cm(0.7) }, [box('Text1', 'FIRST NAME', 0, 0.1, 2.9), box('Text3', 'SURNAME', 3, 0.1, 2.7)]),
      ],
      { RecordSource: 'Q1', Width: cm(19.2) },
      { sortLevels: levels, page: { orientation: null, paperSize: 'A4', margins: null } },
    ),
  }
}

function query(name: string, q: Partial<DatabaseQuery>): DatabaseQuery {
  return { name, type: 'select', sql: 'SELECT', tables: [], joins: [], outputs: [], hiddenFields: [], where: null, groupBy: [], having: null, orderBy: [], ...q }
}

function baseSnapshot(): DatabaseSnapshot {
  return {
    version: 'ACE14',
    tables: [
      table(
        'MEMBERS',
        [
          { name: 'MEMBER ID', type: 'Long Integer', size: null },
          { name: 'FIRST NAME' },
          { name: 'SURNAME', required: true },
          { name: 'PHONE', size: 10, validationRule: 'Like "0#########"', defaultValue: '"055"' },
          { name: 'DATE OF BIRTH', type: 'DateTime', size: null, format: 'Short Date' },
          { name: 'MEDICAL FORM', type: 'Boolean', size: null, notNull: true },
        ],
        [
          { 'MEMBER ID': '1', 'FIRST NAME': 'Leo', SURNAME: 'Al-Qahtani', PHONE: '0551112223', 'DATE OF BIRTH': '03-01-2015', 'MEDICAL FORM': 'No' },
          { 'MEMBER ID': '31', 'FIRST NAME': 'Lina', SURNAME: 'Haddad', PHONE: '0551234098', 'DATE OF BIRTH': '14-06-2015', 'MEDICAL FORM': 'Yes' },
        ],
        { sort: { orderBy: '[MEMBERS].[SURNAME], [MEMBERS].[FIRST NAME] DESC', orderByOn: true } },
      ),
      table(
        'CLASSES',
        [
          { name: 'CLASS ID', size: 4 },
          { name: 'LEVEL', size: 10, lookup: { rowSourceType: 'Value List', rowSource: '"Beginner";"Improver";"Advanced"', limitToList: null, boundColumn: 1, columnCount: 1, displayControl: 'Combo Box' } },
          { name: 'FEE', type: 'Currency', size: null },
        ],
        [{ 'CLASS ID': 'SW01', LEVEL: 'Beginner', FEE: '450' }],
        { sort: { orderBy: '[CLASSES].[CLASS ID]', orderByOn: null } },
      ),
      table('ENROLMENTS', [{ name: 'MEMBER ID', type: 'Long Integer', size: null }], [], { rowCount: 2000, rowsTruncated: true }),
    ],
    relationships: [
      { name: 'MEMBERSENROLMENTS', table: 'ENROLMENTS', fields: ['MEMBER ID'], referencedTable: 'MEMBERS', referencedFields: ['MEMBER ID'], enforced: true, cascadeUpdate: false, cascadeDelete: null, grbit: 0 },
    ],
    queries: [
      query('Q1', {
        tables: [{ name: 'MEMBERS', alias: null }],
        outputs: [{ expression: 'MEMBERS.[FIRST NAME]', alias: null }, { expression: 'MEMBERS.SURNAME', alias: null }],
        hiddenFields: ['MEMBERS.[DATE OF BIRTH]'],
        where: '(((MEMBERS.[DATE OF BIRTH])>#12/31/2014#) AND ((MEMBERS.CITY)="Al Khobar") AND ((MEMBERS.[MEDICAL FORM])=False))',
        orderBy: [{ expression: 'MEMBERS.[DATE OF BIRTH]', descending: false }],
      }),
      query('Q2', {
        tables: [{ name: 'MEMBERS', alias: null }, { name: 'CLASSES', alias: null }],
        outputs: [{ expression: 'MEMBERS.SURNAME', alias: null }],
        where:
          '(((CLASSES.LEVEL)="Beginner") AND ((CLASSES.FEE)>=450) AND ((ENROLMENTS.[START DATE]) Between #2/1/2027# And #2/28/2027#)) OR (((CLASSES.LEVEL)="Improver") AND ((ENROLMENTS.[START DATE]) Between #2/1/2027# And #2/28/2027#))',
      }),
      query('Q3', { tables: [{ name: 'CLASSES', alias: null }], where: '((CLASSES.LEVEL)="Beginner" Or (CLASSES.LEVEL)="Improver") AND (Len([CLASSES].[FEE])>2)' }),
    ],
    forms: [memberForm(), listForm(), { name: 'BROKEN FORM', baseTables: null, design: null }],
    reports: [columnarReport(), tabularReport([{ controlSource: 'SURNAME', descending: false, unread: [] }])],
    warnings: [],
  }
}

const S = baseSnapshot()
const CHANGES = {
  tablesAdded: [], tablesRemoved: [], fieldsAdded: [], fieldsRemoved: [], fieldChanges: [], sortChanges: [],
  records: [
    {
      table: 'MEMBERS', keyField: 'MEMBER ID', partial: false, removed: [],
      added: [{ 'MEMBER ID': '31', 'FIRST NAME': 'Lina', SURNAME: 'Haddad', PHONE: '0551234098', 'DATE OF BIRTH': '14-06-2015', 'MEDICAL FORM': 'Yes' }],
      changed: [{ key: '1', fields: [{ field: 'PHONE', from: '0550000000', to: '0551112223' }] }],
    },
  ],
  queriesAdded: [], queriesRemoved: [], queriesChanged: [], formsAdded: [], formsRemoved: [], reportsAdded: [], reportsRemoved: [],
  relationshipsAdded: [], relationshipsRemoved: [], relationshipsChanged: [],
}

const RESULTS: Record<string, QueryRunResult> = {
  Q1: { ok: true, columns: ['FIRST NAME', 'SURNAME'], rows: [['Leo', 'Al-Qahtani'], ['Faisal', 'Al-Shehri']] },
  Q2: { ok: false, reason: 'Q2 uses ENROLMENTS, whose records were not all read.' },
}
const DEPS: RuleDeps = { runQuery: (_s, name) => RESULTS[name] ?? { ok: false, reason: 'not run' } }

async function status(c: unknown, input: Partial<RuleInput> = {}, deps: RuleDeps = DEPS, snapshot: DatabaseSnapshot = S): Promise<{ status: RuleStatus; reason: string }> {
  const rules = QuestionRulesSchema.parse({ points: [{ id: 'p', marks: 1, check: c, why_not_awarded: 'x', how_to_improve: 'y' }] })
  const r = await evaluateQuestionRules(rules, { snapshot, changes: CHANGES, ...input }, deps)
  return { status: r.points[0].status, reason: r.points[0].reason }
}

async function expectStatus(name: string, c: unknown, want: RuleStatus, input: Partial<RuleInput> = {}, deps: RuleDeps = DEPS, snapshot: DatabaseSnapshot = S) {
  const got = await status(c, input, deps, snapshot)
  check(`${name}: ${want}`, got.status === want, `${got.status}: ${got.reason}`)
}

function hasManual(c: RuleCheck): boolean {
  if (c.kind === 'manual') return true
  if (c.kind === 'all' || c.kind === 'any' || c.kind === 'count_at_least') return c.checks.some(hasManual)
  if (c.kind === 'not') return hasManual(c.check)
  return false
}

function onlyManual(c: RuleCheck): boolean {
  if (c.kind === 'manual') return true
  if (c.kind === 'all' || c.kind === 'any' || c.kind === 'count_at_least') return c.checks.every(onlyManual)
  return false
}

async function main() {
  // ---------- schema ----------
  const point = { id: 'a', marks: 1, check: { kind: 'table_exists', table: 'X' }, why_not_awarded: 'You did not.', how_to_improve: 'Do it.' }
  const ok = (v: unknown) => QuestionRulesSchema.safeParse(v).success
  check('schema: a minimal point parses', ok({ points: [point] }))
  check('schema: marks must be a whole number of at least 1', !ok({ points: [{ ...point, marks: 0 }] }) && !ok({ points: [{ ...point, marks: 1.5 }] }))
  check('schema: an unknown check kind is refused', !ok({ points: [{ ...point, check: { kind: 'guess' } }] }))
  check('schema: both pupil comments are required', !ok({ points: [{ ...point, why_not_awarded: '' }] }) && !ok({ points: [{ ...point, how_to_improve: undefined }] }))
  check('schema: duplicate point ids are refused', !ok({ points: [point, point] }))
  check('schema: no points is refused', !ok({ points: [] }))
  check('schema: an unknown property is refused (strict)', !ok({ points: [{ ...point, check: { kind: 'table_exists', table: 'X', tabel: 'Y' } }] }))
  check('schema: a date must be DD-MM-YYYY or YYYY-MM-DD', !ok({ points: [{ ...point, check: { kind: 'record_exists', table: 'T', where: { D: { date: '14/06/2015' } } } }] }) && ok({ points: [{ ...point, check: { kind: 'record_exists', table: 'T', where: { D: { date: '2015-06-14' } } } }] }))
  check('schema: count_at_least n cannot exceed its checks', !ok({ points: [{ ...point, check: { kind: 'count_at_least', n: 2, checks: [point.check] } }] }))
  check('schema: nested combinators parse', ok({ points: [{ ...point, check: { kind: 'all', checks: [{ kind: 'not', check: { kind: 'any', checks: [point.check, { kind: 'manual', reason: 'screenshot' }] } }] } }] }))
  check('schema: record_exists needs a where', !ok({ points: [{ ...point, check: { kind: 'record_exists', table: 'T', where: {} } }] }))
  const defaults = QuestionRulesSchema.parse({ points: [{ ...point, check: { kind: 'control', object: 'form', name: 'F', section: 'detail', select: {} } }] })
  const dc = defaults.points[0].check as Extract<RuleCheck, { kind: 'control' }>
  check('schema: control defaults (match any, expect {}, require_each false)', dc.match === 'any' && JSON.stringify(dc.expect) === '{}' && dc.require_each === false)

  // ---------- fuzzy ----------
  check('fuzzy: dash types ignored', fuzzyEquals('Gulf Star - Classes', 'Gulf Star – Classes') && fuzzyEquals('Gulf Star — Classes', 'Gulf Star ‐ Classes') && fuzzyEquals('Al Ghamdi', 'Al-Ghamdi'))
  check('fuzzy: spaces and punctuation ignored', fuzzyEquals('GulfStar   Classes.', 'Gulf Star – Classes') && fuzzyEquals('Dr. Patel', 'Dr Patel'))
  check('fuzzy: case ignored', fuzzyEquals('MEDICAL FORMS NEEDED', 'Medical Forms Needed'))
  check('fuzzy: one typo in a 5–10 letter text', fuzzyEquals('Advnced', 'Advanced') && fuzzyEquals('Haddda', 'Haddad'))
  check('fuzzy: two typos in a long text', fuzzyEquals('Saturday Swiming Clases – February', 'Saturday Swimming Classes – February') && fuzzyEquals('Medcal Forms Neded', 'Medical Forms Needed'))
  check('fuzzy: three typos in a long text fail', !fuzzyEquals('Saturdy Swiming Clases – Febuary', 'Saturday Swimming Classes – February'))
  check('fuzzy: two typos in a 5–10 letter text fail', !fuzzyEquals('Adbnced', 'Advanced') && !fuzzyEquals('Hbddbd', 'Haddad'))
  check('fuzzy: swapped letters count once (Damerau)', editDistance('ab', 'ba') === 1 && fuzzyEquals('Fridya', 'Friday'))
  check('fuzzy: a typo in a short word (under 6 letters) fails', !fuzzyEquals('Gulf Stra Swim Academy', 'Gulf Star Swim Academy') && !fuzzyEquals('Jonas', 'Jones'))
  check('fuzzy: another word is not a typo', !fuzzyEquals('Paid Lessons – January', 'Unpaid Lessons – January') && !fuzzyEquals('Grade B', 'Grade A') && !fuzzyEquals('Mouse', 'House'))
  check('fuzzy: no typo in the first 2 letters of a word', !fuzzyEquals('Lantern', 'Pantern') && !fuzzyEquals('Avdanced', 'Advanced') && fuzzyEquals('Advacned', 'Advanced'))
  check('fuzzy: the number of words must agree (unless only spacing differs)', !fuzzyEquals('Gulf Star Swim', 'Gulf Star Swim Academy') && fuzzyEquals('Gulf  Star Swim Acad-emy', 'Gulf Star Swim Academy'))
  check('fuzzy: single letters and digits exact', !fuzzyEquals('Block C Rooms', 'Block D Rooms') && !fuzzyEquals('Year 10 classes', 'Year 11 classes'))
  check('fuzzy: no typo allowed up to 4 letters', !fuzzyEquals('Lena', 'Lina') && !fuzzyEquals('Cat', 'Car') && fuzzyEquals('dog', 'DOG'))
  check('fuzzy: a clearly wrong title fails', !fuzzyEquals('Swimming Report', 'Saturday Swimming Classes – February') && !fuzzyEquals('Gulf Star – Members', 'Gulf Star – Classes'))
  check('fuzzy: digits must match exactly', !fuzzyEquals('Room 13', 'Room 12') && fuzzyEquals('Room 12', 'room-12'))
  check('fuzzy: thresholds 0 / 1 / 2', allowedTypos(4) === 0 && allowedTypos(5) === 1 && allowedTypos(10) === 1 && allowedTypos(11) === 2)
  check('fuzzy: normalise', normaliseFuzzy(' Gulf Star – Classes! ') === 'gulfstarclasses')
  check('fuzzyContains: a name inside a footer', fuzzyContains('Gulf Star Swim Academy     Name: Sara Ali     Candidate number: 0001', 'Gulf Star Swim Academy') && fuzzyContains('Name: Sara Ali', 'Sara'))
  check('fuzzyContains: a typo inside', fuzzyContains('Title: Saturday Swiming Classes | x', 'Saturday Swimming Classes'))
  check('fuzzyContains: whole words only', !fuzzyContains('Quality Cars', 'Ali') && fuzzyContains('Name: Ali Hassan', 'Ali') && !fuzzyContains('Unpaid Lessons', 'Paid Lessons'))
  check('fuzzyContains: absent text', !fuzzyContains('Name: Sara Ali   0001', 'Gulf Star Swim Academy'))

  // ---------- criteria parser ----------
  const rows1 = criteriaRows(S.queries[0].where)!
  check('criteria: three And conditions on one row', rows1.length === 1 && rows1[0].length === 3 && rows1[0][0].field === 'DATE OF BIRTH' && rows1[0][0].op === '>')
  const rows2 = criteriaRows(S.queries[1].where)!
  check('criteria: two Or rows, Between kept', rows2.length === 2 && rows2[1].some((a) => a.op === 'between'))
  const rows3 = criteriaRows(S.queries[2].where)!
  check('criteria: an Or inside a cell expands into rows; a function is opaque', rows3.length === 2 && rows3.every((r) => r.some((a) => a.op === 'opaque')))
  check('criteria: In, Like, Is Null, Not', JSON.stringify(criteriaRows('[A] In ("x","y") And [B] Like "Al*" And [C] Is Not Null And Not ([D]=5)')!.map((r) => r.map((a) => a.op))) === JSON.stringify([['in', 'like', 'is_not_null', '<>']]))
  check('criteria: literal on the left flips', JSON.stringify(criteriaRows('5<[FEE]')![0][0]) === JSON.stringify({ field: 'FEE', op: '>', value: { kind: 'number', value: 5 } }))
  check('criteria: no WHERE is no rows; nonsense is null', criteriaRows(null)!.length === 0 && criteriaRows('((A)="x"') === null)

  // ---------- tables ----------
  await expectStatus('table_exists', { kind: 'table_exists', table: 'members' }, 'pass')
  await expectStatus('table_exists missing', { kind: 'table_exists', table: 'POOLS' }, 'fail')
  await expectStatus('field type by Access name, size, required', { kind: 'field', table: 'MEMBERS', field: 'SURNAME', type: 'Short Text', size: 30, required: true }, 'pass')
  await expectStatus('field Yes/No = Boolean; Boolean NOT NULL is not Required', { kind: 'field', table: 'MEMBERS', field: 'MEDICAL FORM', type: 'Yes/No', required: false }, 'pass')
  await expectStatus('field size wrong', { kind: 'field', table: 'MEMBERS', field: 'PHONE', size: 15 }, 'fail')
  await expectStatus('field Number matches Long Integer', { kind: 'field', table: 'MEMBERS', field: 'MEMBER ID', type: 'Number' }, 'pass')
  await expectStatus('field validation rule ignores case and spaces; default without quotes', { kind: 'field', table: 'MEMBERS', field: 'PHONE', validation_rule: ['like "0#########"'], default_value: '055' }, 'pass')
  await expectStatus('field validation rule wrong', { kind: 'field', table: 'MEMBERS', field: 'PHONE', validation_rule: ['Len([PHONE])=10'] }, 'fail')
  await expectStatus('field primary key is not read', { kind: 'field', table: 'MEMBERS', field: 'MEMBER ID', primary_key: true }, 'undecided')
  await expectStatus('field must not exist', { kind: 'field', table: 'MEMBERS', field: 'AGE', exists: false }, 'pass')
  await expectStatus('lookup values in any order', { kind: 'lookup', table: 'CLASSES', field: 'LEVEL', values: ['Advanced', 'Beginner', 'Improver'], display_control: 'Combo Box' }, 'pass')
  await expectStatus('lookup values in exact order', { kind: 'lookup', table: 'CLASSES', field: 'LEVEL', values: ['Advanced', 'Beginner', 'Improver'], values_order: 'exact' }, 'fail')
  await expectStatus('lookup limit to list not stored', { kind: 'lookup', table: 'CLASSES', field: 'LEVEL', limit_to_list: true }, 'undecided')
  await expectStatus('lookup on a field with none', { kind: 'lookup', table: 'CLASSES', field: 'FEE', values_include: ['x'] }, 'fail')
  await expectStatus('table_sort two keys', { kind: 'table_sort', table: 'MEMBERS', by: [{ field: 'SURNAME' }, { field: 'FIRST NAME', descending: true }] }, 'pass')
  await expectStatus('table_sort wrong order', { kind: 'table_sort', table: 'MEMBERS', by: [{ field: 'SURNAME', descending: true }] }, 'fail')
  await expectStatus('table_sort on/off not stored', { kind: 'table_sort', table: 'CLASSES', by: [{ field: 'CLASS ID' }] }, 'undecided')
  await expectStatus('relationship one-to-many, enforced', { kind: 'relationship', one: { table: 'MEMBERS', field: 'MEMBER ID' }, many: { table: 'ENROLMENTS', field: 'MEMBER ID' }, enforced: true, cascade_update: false, one_to_one: false }, 'pass')
  await expectStatus('relationship the wrong way round', { kind: 'relationship', one: { table: 'ENROLMENTS', field: 'MEMBER ID' }, many: { table: 'MEMBERS', field: 'MEMBER ID' } }, 'fail')
  await expectStatus('relationship cascade delete not stored', { kind: 'relationship', one: { table: 'MEMBERS', field: 'MEMBER ID' }, many: { table: 'ENROLMENTS', field: 'MEMBER ID' }, cascade_delete: false }, 'undecided')

  // ---------- records ----------
  await expectStatus('record_exists fuzzy + exact + date + Yes/No', { kind: 'record_exists', table: 'MEMBERS', where: { 'FIRST NAME': { fuzzy: 'lina' }, PHONE: { exact: '0551234098' }, 'DATE OF BIRTH': { date: '2015-06-14' }, 'MEDICAL FORM': true } }, 'pass')
  await expectStatus('record_exists: a number match would drop the leading 0, exact does not', { kind: 'record_exists', table: 'MEMBERS', where: { PHONE: { exact: '551234098' } } }, 'fail')
  await expectStatus('record_exists in added', { kind: 'record_exists', table: 'MEMBERS', in: 'added', where: { SURNAME: 'haddad' } }, 'pass')
  await expectStatus('record_exists in added: an old record is not added', { kind: 'record_exists', table: 'MEMBERS', in: 'added', where: { SURNAME: 'Al-Qahtani' } }, 'fail')
  await expectStatus('record_exists in added without a diff', { kind: 'record_exists', table: 'MEMBERS', in: 'added', where: { SURNAME: 'Haddad' } }, 'undecided', { changes: null })
  await expectStatus('record_exists in a table not fully read', { kind: 'record_exists', table: 'ENROLMENTS', where: { 'MEMBER ID': 3 } }, 'undecided')
  await expectStatus('record_exists on a field the table lacks', { kind: 'record_exists', table: 'MEMBERS', where: { CITY: 'x' } }, 'fail')
  await expectStatus('record_count', { kind: 'record_count', table: 'MEMBERS', where: { 'MEDICAL FORM': false }, count: { equals: 1 } }, 'pass')
  await expectStatus('record_count wrong', { kind: 'record_count', table: 'MEMBERS', count: { min: 3 } }, 'fail')
  await expectStatus('record_count not fully read', { kind: 'record_count', table: 'ENROLMENTS', count: { min: 1 } }, 'undecided')
  await expectStatus('record_changed', { kind: 'record_changed', table: 'MEMBERS', key: 1, field: 'PHONE', from: { exact: '0550000000' }, to: { exact: '0551112223' } }, 'pass')
  await expectStatus('record_changed to the wrong value', { kind: 'record_changed', table: 'MEMBERS', key: 1, field: 'PHONE', to: { exact: '0559999999' } }, 'fail')
  await expectStatus('record_changed, record not changed', { kind: 'record_changed', table: 'MEMBERS', key: 31, field: 'PHONE' }, 'fail')
  await expectStatus('record_changed without a diff', { kind: 'record_changed', table: 'MEMBERS', key: 1, field: 'PHONE' }, 'undecided', { changes: null })

  // ---------- queries ----------
  await expectStatus('query_exists', { kind: 'query_exists', query: 'q1' }, 'pass')
  await expectStatus('query_exists missing', { kind: 'query_exists', query: 'Q9' }, 'fail')
  await expectStatus('query_design tables, fields, hidden, sort', { kind: 'query_design', query: 'Q1', tables: ['MEMBERS'], fields_shown: ['FIRST NAME', 'SURNAME'], hidden_fields_include: ['DATE OF BIRTH'], sort: [{ field: 'DATE OF BIRTH' }] }, 'pass')
  await expectStatus('query_design fields in the wrong order', { kind: 'query_design', query: 'Q1', fields_shown: ['SURNAME', 'FIRST NAME'] }, 'fail')
  await expectStatus('query_design a missing table (two tables only)', { kind: 'query_design', query: 'Q2', tables: ['MEMBERS', 'CLASSES', 'ENROLMENTS'] }, 'fail')
  await expectStatus('query_design sort descending wanted', { kind: 'query_design', query: 'Q1', sort: [{ field: 'DATE OF BIRTH', descending: true }] }, 'fail')
  await expectStatus('query_criterion > date', { kind: 'query_criterion', query: 'Q1', field: 'DATE OF BIRTH', accept: [{ op: '>', value: { date: '31-12-2014' } }, { op: '>=', value: { date: '01-01-2015' } }] }, 'pass')
  await expectStatus('query_criterion >= 31/12/2014 is not accepted', { kind: 'query_criterion', query: 'Q1', field: 'DATE OF BIRTH', accept: [{ op: '>=', value: { date: '31-12-2014' } }] }, 'fail')
  await expectStatus('query_criterion text and Yes/No', { kind: 'all', checks: [{ kind: 'query_criterion', query: 'Q1', field: 'CITY', accept: [{ op: '=', value: { fuzzy: 'Al Khobar' } }] }, { kind: 'query_criterion', query: 'Q1', field: 'MEDICAL FORM', accept: [{ op: '=', value: false }] }] }, 'pass')
  await expectStatus('query_criterion "in" over two Or rows', { kind: 'query_criterion', query: 'Q2', field: 'LEVEL', accept: [{ op: 'in', values: ['Beginner', 'Improver'] }] }, 'pass')
  await expectStatus('query_criterion "in" needs every value', { kind: 'query_criterion', query: 'Q2', field: 'LEVEL', accept: [{ op: 'in', values: ['Beginner', 'Improver', 'Advanced'] }] }, 'fail')
  await expectStatus('query_criterion Between on every row', { kind: 'query_criterion', query: 'Q2', field: 'START DATE', accept: [{ op: 'between', low: { date: '01-02-2027' }, high: { date: '28-02-2027' } }] }, 'pass')
  await expectStatus('query_criterion not repeated on the Or row', { kind: 'query_criterion', query: 'Q2', field: 'FEE', accept: [{ op: '>=', value: 450 }] }, 'fail')
  await expectStatus('query_criterion on one row is enough with rows "any"', { kind: 'query_criterion', query: 'Q2', field: 'FEE', accept: [{ op: '>=', value: 450 }], rows: 'any' }, 'pass')
  await expectStatus('query_criterion a >= and <= pair is not the Between stored', { kind: 'query_criterion', query: 'Q2', field: 'START DATE', accept: [[{ op: '>=', value: { date: '01-02-2027' } }, { op: '<=', value: { date: '28-02-2027' } }]] }, 'fail')
  await expectStatus('query_criterion with an opaque condition on the field', { kind: 'query_criterion', query: 'Q3', field: 'FEE', accept: [{ op: '>', value: 2 }] }, 'undecided')
  await expectStatus('query_criterion on a query with no criteria', { kind: 'query_criterion', query: 'Q1', field: 'X', accept: [{ op: 'is_null' }] }, 'fail', {}, DEPS, { ...S, queries: [{ ...S.queries[0], where: null }] })
  await expectStatus('query_result rows in order, columns, count', { kind: 'query_result', query: 'Q1', columns: ['FIRST NAME', 'SURNAME'], row_count: { equals: 2 }, rows: [{ 'FIRST NAME': 'Leo' }, { 'FIRST NAME': 'Faisal', SURNAME: { fuzzy: 'Al Shehri' } }] }, 'pass')
  await expectStatus('query_result rows in another order (exact)', { kind: 'query_result', query: 'Q1', rows: [{ 'FIRST NAME': 'Faisal' }, { 'FIRST NAME': 'Leo' }], rows_order: 'exact' }, 'fail')
  await expectStatus('query_result rows in any order', { kind: 'query_result', query: 'Q1', rows: [{ 'FIRST NAME': 'Faisal' }, { 'FIRST NAME': 'Leo' }], rows_order: 'any' }, 'pass')
  await expectStatus('query_result first/last, include, exclude', { kind: 'query_result', query: 'Q1', first_row: { 'FIRST NAME': 'Leo' }, last_row: { 'FIRST NAME': 'Faisal' }, include_rows: [{ SURNAME: 'Al-Shehri' }], exclude_rows: [{ 'FIRST NAME': 'Maya' }] }, 'pass')
  await expectStatus('query_result an excluded row is present', { kind: 'query_result', query: 'Q1', exclude_rows: [{ 'FIRST NAME': 'Leo' }] }, 'fail')
  await expectStatus('query_result a column it does not show', { kind: 'query_result', query: 'Q1', first_row: { PHONE: { not_empty: true } } }, 'fail')
  await expectStatus('query_result the runner refuses', { kind: 'query_result', query: 'Q2', row_count: { equals: 8 } }, 'undecided')
  await expectStatus('query_result with no runner', { kind: 'query_result', query: 'Q1', row_count: { equals: 2 } }, 'undecided', {}, {})
  await expectStatus('query_result of a missing query', { kind: 'query_result', query: 'Q9', row_count: { equals: 2 } }, 'fail')

  // ---------- forms and reports ----------
  const F = { object: 'form', name: 'MEMBER FORM' }
  const R = { object: 'report', name: 'MEDICAL REPORT' }
  const T = { object: 'report', name: 'CLASS REPORT' }
  await expectStatus('object_exists', { kind: 'object_exists', ...F }, 'pass')
  await expectStatus('object_exists missing', { kind: 'object_exists', object: 'report', name: 'MEMBER FORM' }, 'fail')
  await expectStatus('a form whose design was not read', { kind: 'object_design', object: 'form', name: 'BROKEN FORM', record_source: 'X' }, 'undecided')
  await expectStatus('object_design record source + view', { kind: 'object_design', ...F, record_source: 'members', default_view: 'Single Form', width_cm: 17 }, 'pass')
  await expectStatus('object_design default view not stored = Continuous Forms', { kind: 'object_design', object: 'form', name: 'CLASSES LIST FORM', default_view: 'Continuous Forms' }, 'pass')
  await expectStatus('object_design wrong record source', { kind: 'object_design', ...F, record_source: 'CLASSES' }, 'fail')
  await expectStatus('object_design orientation', { kind: 'object_design', ...R, orientation: 'portrait', paper_size: 'A4' }, 'pass')
  await expectStatus('object_design orientation not stored', { kind: 'object_design', ...T, orientation: 'landscape' }, 'undecided')
  await expectStatus('section height and back colour', { kind: 'section', ...F, section: 'header', height_cm: 2, back_colour: 'dark' }, 'pass')
  await expectStatus('section Detail pale, not white', { kind: 'section', ...F, section: 'detail', back_colour: 'pale' }, 'pass')
  await expectStatus('section footer back colour white (Access default) is not pale', { kind: 'section', ...F, section: 'footer', back_colour: 'pale' }, 'fail')
  await expectStatus('section height wrong', { kind: 'section', ...F, section: 'detail', height_cm: 5 }, 'fail')
  const nearPale = structuredClone(S)
  nearPale.forms[0].design!.sections[1].properties.BackColor = 0xcccccc // lightness 0.8
  await expectStatus('section colour on the pale limit', { kind: 'section', ...F, section: 'detail', back_colour: 'pale' }, 'undecided', {}, DEPS, nearPale)
  await expectStatus('section a report has no group header', { kind: 'section', ...R, section: 'group_header' }, 'fail')

  await expectStatus('control title: white on dark, one line', { kind: 'control', ...F, section: 'header', select: { type: 'label', caption: 'Gulf Star - Swim Academy' }, expect: { fore_colour: 'white', background: 'dark', one_line: true, bold: true, font_size: 18 } }, 'pass')
  await expectStatus('control title misspelt beyond the typo limit', { kind: 'control', ...F, section: 'header', select: { type: 'label', caption: 'Gulf Star Swimming Club' } }, 'fail')
  await expectStatus('control title in the wrong section', { kind: 'control', ...F, section: 'detail', select: { type: 'label', caption: 'Gulf Star Swim Academy' } }, 'fail')
  const narrow = structuredClone(S)
  narrow.forms[0].design!.sections[0].controls[0].properties.Width = cm(5)
  await expectStatus('control title does not fit one line', { kind: 'control', ...F, section: 'header', select: { type: 'label' , caption: 'Gulf Star Swim Academy' }, expect: { one_line: true } }, 'fail', {}, DEPS, narrow)
  narrow.forms[0].design!.sections[0].controls[0].properties.Width = cm(7)
  await expectStatus('control title near the one-line limit', { kind: 'control', ...F, section: 'header', select: { type: 'label', caption: 'Gulf Star Swim Academy' }, expect: { one_line: true } }, 'undecided', {}, DEPS, narrow)
  await expectStatus('control =Now() with a format that is not date only', { kind: 'control', ...F, section: 'header', select: { type: 'text_box', control_source: '= now ()' }, expect: { format_not_in: ['Short Date', 'Long Date'] } }, 'pass')
  await expectStatus('control logo top left', { kind: 'control', ...F, section: 'header', select: { type: 'image', picture: 'gulf star logo' }, expect: { position: { horizontal: 'left', vertical: 'top' } } }, 'pass')
  await expectStatus('control logo not at the right', { kind: 'control', ...F, section: 'header', select: { type: 'image', name: 'Image16' }, expect: { position: { horizontal: 'right' } } }, 'fail')
  await expectStatus('control logo not at the right, but an unnamed picture may be it', { kind: 'control', ...F, section: 'header', select: { type: 'image', picture: 'GULF STAR LOGO' }, expect: { position: { horizontal: 'right' } } }, 'undecided')
  await expectStatus('control an image without a stored picture name may be it', { kind: 'control', ...F, section: 'header', select: { type: 'image', picture: 'SWIMMER' } }, 'undecided')
  await expectStatus('control all heading labels 14 pt bold (font sizes)', { kind: 'control', ...F, section: 'detail', select: { type: 'label', caption_in: ['FIRST NAME', 'SURNAME'] }, expect: { font_size: 14, bold: true }, match: 'all', require_each: true }, 'pass')
  await expectStatus('control all heading labels sans serif: one is Times New Roman', { kind: 'control', ...F, section: 'detail', select: { type: 'label', caption_in: ['FIRST NAME', 'SURNAME'] }, expect: { font_class: 'sans_serif' }, match: 'all' }, 'fail')
  await expectStatus('control font size not set', { kind: 'control', ...F, section: 'detail', select: { type: 'label', caption: 'CITY' }, expect: { font_size: 14 } }, 'undecided')
  await expectStatus('control a font DINO does not class', { kind: 'control', ...F, section: 'detail', select: { type: 'label', caption: 'CITY' }, expect: { font_class: 'serif' } }, 'undecided')
  await expectStatus('control require_each: a heading is missing', { kind: 'control', ...F, section: 'detail', select: { type: 'label', caption_in: ['FIRST NAME', 'PHONE'] }, expect: { bold: true }, match: 'all', require_each: true }, 'fail')
  await expectStatus('control widths 5 cm: one is 4.2', { kind: 'control', ...F, section: 'detail', select: { type: ['text_box', 'combo_box'], control_source_in: ['FIRST NAME', 'SURNAME'] }, expect: { width_cm: 5, align: 'Center' }, match: 'all' }, 'fail')
  await expectStatus('control border Transparent from Access default', { kind: 'control', ...F, section: 'detail', select: { type: 'label' }, expect: { border_style: 'Transparent' }, match: 'all' }, 'pass')
  await expectStatus('control button with an action', { kind: 'control', ...F, section: 'footer', select: { type: 'command_button', caption: 'Save Record' }, expect: { has_action: true } }, 'pass')
  await expectStatus('control button not in Detail', { kind: 'control', ...F, section: 'detail', select: { type: 'command_button' } }, 'fail')
  await expectStatus('control borders Solid 2 pt: one is 1 pt', { kind: 'control', object: 'form', name: 'CLASSES LIST FORM', section: 'header', select: { type: 'label', caption_in: ['CLASS ID', 'CLASS NAME', 'FEE'] }, expect: { border_style: 'Solid', border_width_pt: 2 }, match: 'all', require_each: true }, 'fail')
  await expectStatus('control none: a page number in the report', { kind: 'control', ...R, section: 'any', select: { control_source_contains: ['Now()', '[Page]'] }, match: 'none' }, 'fail')
  await expectStatus('control none: no date in the form footer', { kind: 'control', ...F, section: 'footer', select: { control_source_contains: ['Date()'] }, match: 'none' }, 'pass')
  await expectStatus('control none: an image that may be the one', { kind: 'control', ...F, section: 'header', select: { type: 'image', picture: 'SWIMMER' }, match: 'none' }, 'undecided')
  await expectStatus('control logo top right of the report', { kind: 'control', ...T, section: 'header', select: { type: 'image', picture: 'GULF STAR LOGO' }, expect: { position: { horizontal: 'right', vertical: 'top' } } }, 'pass')
  await expectStatus('control swimmer top left (Left not stored = 0)', { kind: 'control', ...T, section: 'header', select: { type: 'image', picture: 'SWIMMER' }, expect: { position: { horizontal: 'left' } } }, 'pass')
  await expectStatus('control centred logo near its limit', { kind: 'control', ...T, section: 'header', select: { type: 'image', name: 'Image12' }, expect: { position: { horizontal: 'centre' } } }, 'undecided')

  await expectStatus('section_text footer with name and numbers', { kind: 'section_text', ...R, section: 'page_footer', contains: ['Gulf Star Swim Academy'], numbers_at_least: 2, contains_pupil_name: true }, 'pass', { pupilName: 'Sara Ali' })
  await expectStatus('section_text another pupil\'s name', { kind: 'section_text', ...R, section: 'page_footer', contains_pupil_name: true }, 'fail', { pupilName: 'Omar Khan' })
  await expectStatus('section_text without the pupil\'s name given', { kind: 'section_text', ...R, section: 'page_footer', contains_pupil_name: true }, 'undecided')
  await expectStatus('section_text text missing', { kind: 'section_text', ...R, section: 'header', contains: ['Gulf Star Swim Academy'] }, 'fail')

  await expectStatus('bound_fields exact, left to right', { kind: 'bound_fields', ...T, fields: ['FIRST NAME', 'SURNAME'], order: 'left_to_right' }, 'pass')
  await expectStatus('bound_fields wrong order', { kind: 'bound_fields', ...T, fields: ['SURNAME', 'FIRST NAME'], order: 'left_to_right' }, 'fail')
  await expectStatus('bound_fields an extra field', { kind: 'bound_fields', ...F, fields: ['FIRST NAME', 'SURNAME'] }, 'fail')
  await expectStatus('bound_fields at least these', { kind: 'bound_fields', ...F, fields: ['FIRST NAME', 'SURNAME'], exact: false, order: 'top_to_bottom' }, 'pass')
  await expectStatus('bound_fields a field missing', { kind: 'bound_fields', ...T, fields: ['FIRST NAME', 'PHONE'] }, 'fail')

  await expectStatus('layout tabular form (view not stored = Continuous)', { kind: 'layout', object: 'form', name: 'CLASSES LIST FORM', layout: 'tabular' }, 'pass')
  await expectStatus('layout tabular report', { kind: 'layout', ...T, layout: 'tabular' }, 'pass')
  await expectStatus('layout a columnar report is not tabular', { kind: 'layout', ...R, layout: 'tabular' }, 'fail')
  await expectStatus('layout a Single Form is not tabular', { kind: 'layout', object: 'form', name: 'CLASSES LIST FORM', layout: 'tabular' }, 'fail', {}, DEPS, { ...S, forms: [listForm(0)] })
  await expectStatus('layout fields nearly in a row', { kind: 'layout', object: 'form', name: 'CLASSES LIST FORM', layout: 'tabular' }, 'undecided', {}, DEPS, { ...S, forms: [listForm(undefined, [0.1, 0.1, 0.4])] })
  await expectStatus('layout columnar report', { kind: 'layout', ...R, layout: 'columnar' }, 'pass')
  await expectStatus('layout a tabular report is not columnar', { kind: 'layout', ...T, layout: 'columnar' }, 'fail')
  await expectStatus('layout labels not beside the fields', { kind: 'layout', ...R, layout: 'columnar' }, 'fail', {}, DEPS, { ...S, reports: [columnarReport(9)] })

  await expectStatus('report_sort a stored level', { kind: 'report_sort', ...{ name: 'CLASS REPORT' }, by: [{ field: 'SURNAME' }] }, 'pass')
  await expectStatus('report_sort wrong direction', { kind: 'report_sort', name: 'CLASS REPORT', by: [{ field: 'SURNAME', descending: true }] }, 'fail')
  await expectStatus('report_sort order not read', { kind: 'report_sort', name: 'CLASS REPORT', by: [{ field: 'SURNAME' }] }, 'undecided', {}, DEPS, { ...S, reports: [tabularReport([{ controlSource: 'SURNAME', descending: null, unread: [] }])] })
  await expectStatus('report_sort levels not read', { kind: 'report_sort', name: 'CLASS REPORT', by: [{ field: 'SURNAME' }] }, 'undecided', {}, DEPS, { ...S, reports: [tabularReport(null)] })
  await expectStatus('report_sort none stored, record source sorts', { kind: 'report_sort', name: 'MEDICAL REPORT', by: [{ field: 'DATE OF BIRTH' }], allow_record_source_order: true }, 'pass')
  await expectStatus('report_sort none stored, not allowed', { kind: 'report_sort', name: 'MEDICAL REPORT', by: [{ field: 'DATE OF BIRTH' }] }, 'fail')

  // ---------- combinators, manual, totals ----------
  const yesC = { kind: 'table_exists', table: 'MEMBERS' }
  const noC = { kind: 'table_exists', table: 'NOPE' }
  const openC = { kind: 'manual', reason: 'screenshot' }
  await expectStatus('manual', openC, 'undecided')
  await expectStatus('all: a fail wins over undecided', { kind: 'all', checks: [yesC, openC, noC] }, 'fail')
  await expectStatus('all: undecided when nothing fails', { kind: 'all', checks: [yesC, openC] }, 'undecided')
  await expectStatus('any: a pass wins over undecided', { kind: 'any', checks: [noC, openC, yesC] }, 'pass')
  await expectStatus('any: undecided when nothing passes', { kind: 'any', checks: [noC, openC] }, 'undecided')
  await expectStatus('any: all fail', { kind: 'any', checks: [noC, noC] }, 'fail')
  await expectStatus('not', { kind: 'not', check: noC }, 'pass')
  await expectStatus('not undecided stays undecided', { kind: 'not', check: openC }, 'undecided')
  await expectStatus('count_at_least 2 of 3', { kind: 'count_at_least', n: 2, checks: [yesC, noC, yesC] }, 'pass')
  await expectStatus('count_at_least cannot be reached', { kind: 'count_at_least', n: 2, checks: [yesC, noC, noC] }, 'fail')
  await expectStatus('count_at_least may be reached', { kind: 'count_at_least', n: 2, checks: [yesC, openC, noC] }, 'undecided')

  const totals = await evaluateQuestionRules(
    QuestionRulesSchema.parse({
      points: [
        { id: 'a', marks: 2, check: yesC, why_not_awarded: 'Why A', how_to_improve: 'How A' },
        { id: 'b', marks: 1, check: noC, why_not_awarded: 'Why B', how_to_improve: 'How B' },
        { id: 'c', marks: 1, check: openC, why_not_awarded: 'Why C', how_to_improve: 'How C' },
      ],
    }),
    { snapshot: S },
  )
  check('totals: total, awarded, undecided marks, decided', totals.total === 4 && totals.awarded === 2 && totals.undecided_marks === 1 && totals.decided === false, JSON.stringify(totals))
  check('totals: pupil comments only on the failed point', totals.points[1].why_not_awarded === 'Why B' && totals.points[1].how_to_improve === 'How B' && totals.points[0].why_not_awarded === null && totals.points[2].how_to_improve === null)
  check('totals: awarded per point', JSON.stringify(totals.points.map((p) => p.awarded)) === '[2,0,0]')
  const thrower: RuleDeps = { runQuery: () => { throw new Error('boom') } }
  const thrown = await status({ kind: 'query_result', query: 'Q1', row_count: { equals: 1 } }, {}, thrower)
  check('a runner that throws makes the point undecided, not an error', thrown.status === 'undecided' && thrown.reason.includes('boom'), thrown.reason)

  // ---------- review fixes ----------
  // A: a design read in part is judged only on values controls store themselves.
  const partialSnap = structuredClone(S)
  const pf = partialSnap.forms[0].design!
  pf.status = 'partly-read'
  delete pf.properties.DefaultView
  for (const c of pf.sections[0].controls) if (c.name === 'txtNow') delete c.properties.ControlSource
  const PF = { object: 'form', name: 'MEMBER FORM' }
  await expectStatus('partly-read: a default (not bold) is not used', { kind: 'control', ...PF, section: 'detail', select: { type: 'label', caption: 'CITY' }, expect: { italic: false } }, 'undecided', {}, DEPS, partialSnap)
  await expectStatus('partly-read: a stored value still decides', { kind: 'control', ...PF, section: 'detail', select: { type: 'label', caption: 'FIRST NAME' }, expect: { font_size: 14, bold: true } }, 'pass', {}, DEPS, partialSnap)
  await expectStatus('partly-read: a stored value still fails', { kind: 'control', ...PF, section: 'detail', select: { type: 'label', caption: 'SURNAME' }, expect: { font_class: 'sans_serif' } }, 'fail', {}, DEPS, partialSnap)
  await expectStatus('partly-read: border Transparent by default is not known', { kind: 'control', ...PF, section: 'detail', select: { type: 'label' }, expect: { border_style: 'Transparent' }, match: 'all' }, 'undecided', {}, DEPS, partialSnap)
  await expectStatus('partly-read: section back colour by default is not known', { kind: 'section', ...PF, section: 'footer', back_colour: 'pale' }, 'undecided', {}, DEPS, partialSnap)
  await expectStatus('partly-read: a control source not read may be =Now()', { kind: 'control', ...PF, section: 'header', select: { type: 'text_box', control_source: '=Now()' } }, 'undecided', {}, DEPS, partialSnap)
  await expectStatus('partly-read: "none" cannot pass on unread sources', { kind: 'control', ...PF, section: 'header', select: { control_source_contains: ['Date()'] }, match: 'none' }, 'undecided', {}, DEPS, partialSnap)
  await expectStatus('partly-read: default view not stored', { kind: 'object_design', ...PF, default_view: 'Continuous Forms' }, 'undecided', {}, DEPS, partialSnap)
  await expectStatus('partly-read: a stored Left still decides', { kind: 'control', ...PF, section: 'header', select: { type: 'image', name: 'Image16' }, expect: { left_cm: 0 } }, 'fail', {}, DEPS, partialSnap)

  // B: covered under fuzzy. C: the pupil's name as whole words.
  const footerSnap = (caption: string) => {
    const copy = structuredClone(S)
    copy.reports[0].design!.sections[3].controls[0].properties.Caption = caption
    return copy
  }
  const nameCheck = { kind: 'section_text', ...R, section: 'page_footer', contains: ['Gulf Star Swim Academy'], contains_pupil_name: true }
  await expectStatus('pupil name: surname as a whole word', nameCheck, 'pass', { pupilName: 'Sara Ali' }, DEPS, footerSnap('Gulf Star Swim Academy  Name: S Ali  0001 99999'))
  await expectStatus('pupil name: "Ali" inside "Quality" is not the name', { ...nameCheck, contains: [] }, 'fail', { pupilName: 'Sara Ali' }, DEPS, footerSnap('Quality Cars  0001 99999'))
  await expectStatus('pupil name: the first name alone is not enough', nameCheck, 'fail', { pupilName: 'Sara Ali' }, DEPS, footerSnap('Gulf Star Swim Academy  Name: Sara  0001 99999'))
  await expectStatus('pupil name: a name word in the company name proves nothing', nameCheck, 'fail', { pupilName: 'Mona Star' }, DEPS, footerSnap('Gulf Star Swim Academy  0001 99999'))
  await expectStatus('pupil name: "Al" alone is not looked for', nameCheck, 'fail', { pupilName: 'Omar Al Harbi' }, DEPS, footerSnap('Gulf Star Swim Academy  Al  0001 99999'))
  await expectStatus('numbers: digits inside words and short numbers do not count', { kind: 'section_text', ...R, section: 'page_footer', numbers_at_least: 1 }, 'fail', {}, DEPS, footerSnap('Room12 A4 Pupil 1'))
  await expectStatus('numbers: candidate and centre numbers count', { kind: 'section_text', ...R, section: 'page_footer', numbers_at_least: 2 }, 'pass', {}, DEPS, footerSnap('Candidate 0001, centre 99999'))

  // D: a control wider than half the object: left/centre/right is undecided.
  const wide = structuredClone(S)
  wide.forms[0].design!.sections[0].controls.find((c) => c.name === 'Image16')!.properties.Width = cm(12)
  for (const side of ['left', 'right', 'centre'] as const) {
    await expectStatus(`a wide logo is not decided ${side}`, { kind: 'control', ...F, section: 'header', select: { type: 'image', name: 'Image16' }, expect: { position: { horizontal: side } } }, 'undecided', {}, DEPS, wide)
  }

  // F: extra conditions on the field, quoted Yes/No, not over a missing object.
  const withQueries = (...extra: DatabaseQuery[]) => ({ ...S, queries: [...S.queries, ...extra] })
  const fees = withQueries(query('Q4', { tables: [{ name: 'CLASSES', alias: null }], where: '(((CLASSES.FEE)>150) AND ((CLASSES.FEE)<100))' }))
  await expectStatus('criterion with another condition narrowing it', { kind: 'query_criterion', query: 'Q4', field: 'FEE', accept: [{ op: '>', value: 150 }] }, 'undecided', {}, DEPS, fees)
  const quoted = withQueries(query('Q9', { tables: [{ name: 'MEMBERS', alias: null }], where: '((MEMBERS.[MEDICAL FORM])="No")' }))
  await expectStatus('"No" in quotes on a Yes/No field', { kind: 'query_criterion', query: 'Q9', field: 'MEDICAL FORM', accept: [{ op: '=', value: false }] }, 'fail', {}, DEPS, quoted)
  await expectStatus('not over a check whose form is missing', { kind: 'not', check: { kind: 'control', object: 'form', name: 'NOPE', section: 'detail', select: { type: 'label' } } }, 'fail')
  await expectStatus('not over a missing query', { kind: 'not', check: { kind: 'query_criterion', query: 'Q9', field: 'X', accept: [{ op: 'is_null' }] } }, 'fail')
  await expectStatus('not table_exists still passes for an absent table', { kind: 'not', check: { kind: 'table_exists', table: 'NOPE' } }, 'pass')

  // G: rows in order only as far as the sort decides.
  const sorted = withQueries(
    query('Q5', { tables: [{ name: 'MEMBERS', alias: null }], orderBy: [{ expression: 'MEMBERS.SURNAME', descending: false }] }),
    query('Q6', { tables: [{ name: 'MEMBERS', alias: null }], orderBy: [{ expression: 'MEMBERS.[DATE OF BIRTH]', descending: false }] }),
  )
  RESULTS.Q5 = { ok: true, columns: ['SURNAME', 'FIRST NAME'], rows: [['Ali', 'Omar'], ['Ali', 'Sara'], ['Khan', 'Reem']] }
  RESULTS.Q6 = RESULTS.Q5
  const tieRows = [{ 'FIRST NAME': 'Sara' }, { 'FIRST NAME': 'Omar' }, { 'FIRST NAME': 'Reem' }]
  await expectStatus('rows exact: ties on the sort field in any order', { kind: 'query_result', query: 'Q5', rows: tieRows, rows_order: 'exact' }, 'pass', {}, DEPS, sorted)
  await expectStatus('rows exact: out of sort order fails', { kind: 'query_result', query: 'Q5', rows: [{ 'FIRST NAME': 'Reem' }, { 'FIRST NAME': 'Omar' }, { 'FIRST NAME': 'Sara' }], rows_order: 'exact' }, 'fail', {}, DEPS, sorted)
  await expectStatus('rows exact: a hidden sort field makes the order strict', { kind: 'query_result', query: 'Q6', rows: tieRows, rows_order: 'exact' }, 'fail', {}, DEPS, sorted)
  await expectStatus('rows: the default order is any', { kind: 'query_result', query: 'Q6', rows: tieRows }, 'pass', {}, DEPS, sorted)

  // H: Not Like / Not In / Not Between, HAVING, reversed Between.
  check('criteria: Not Like, Not In, Not Between', JSON.stringify(criteriaRows('[A] Not Like "Al*" And [B] Not In ("x") And [C] Not Between 1 And 5')!.map((r) => r.map((a) => a.op))) === JSON.stringify([['not_like', 'not_in', 'not_between']]))
  const nots = withQueries(query('Q7', { tables: [{ name: 'MEMBERS', alias: null }], where: '((MEMBERS.SURNAME) Not Like "Al*")' }))
  await expectStatus('criterion Not Like', { kind: 'query_criterion', query: 'Q7', field: 'SURNAME', accept: [{ op: 'not_like', value: 'Al*' }] }, 'pass', {}, DEPS, nots)
  await expectStatus('criterion Not Like is not Like', { kind: 'query_criterion', query: 'Q7', field: 'SURNAME', accept: [{ op: 'like', value: 'Al*' }] }, 'fail', {}, DEPS, nots)
  const totals2 = withQueries(query('Q8', { tables: [{ name: 'CLASSES', alias: null }], groupBy: ['CLASSES.LEVEL'], having: '((Sum(CLASSES.FEE))>=450) AND ((CLASSES.LEVEL)="Beginner")' }))
  await expectStatus('criterion in HAVING of a Totals query', { kind: 'query_criterion', query: 'Q8', field: 'LEVEL', accept: [{ op: '=', value: 'Beginner' }] }, 'pass', {}, DEPS, totals2)
  const reversed = withQueries(query('Q10', { tables: [{ name: 'MEMBERS', alias: null }], where: '((MEMBERS.[DATE OF BIRTH]) Between #2/28/2027# And #2/1/2027#)' }))
  await expectStatus('criterion Between with its limits reversed', { kind: 'query_criterion', query: 'Q10', field: 'DATE OF BIRTH', accept: [{ op: 'between', low: { date: '01-02-2027' }, high: { date: '28-02-2027' } }] }, 'undecided', {}, DEPS, reversed)

  // I: two columns with the same field name.
  const dup = withQueries(query('Q11', { tables: [{ name: 'MEMBERS', alias: null }] }))
  RESULTS.Q11 = { ok: true, columns: ['OWNERS.ID', 'PETS.ID'], rows: [['O1', 'P7']] }
  await expectStatus('columns: OWNERS.ID and PETS.ID kept apart', { kind: 'query_result', query: 'Q11', first_row: { 'OWNERS.ID': 'O1', 'PETS.[ID]': 'P7' } }, 'pass', {}, DEPS, dup)
  await expectStatus('columns: a bare ID is ambiguous', { kind: 'query_result', query: 'Q11', first_row: { ID: 'P7' } }, 'fail', {}, DEPS, dup)

  // J: a missing name falls back to a near spelling, then to the one object of its kind the pupil added.
  const added = (extra: Partial<DatabaseChanges>): Partial<RuleInput> => ({ changes: { ...(CHANGES as DatabaseChanges), ...extra } })
  const reasonOf = async (c: unknown, input: Partial<RuleInput>, snapshot: DatabaseSnapshot = S) => (await status(c, input, DEPS, snapshot)).reason
  const chipSort = { kind: 'query_design', query: 'MICROCHIP REMINDER', sort: [{ field: 'DATE OF BIRTH' }] }
  await expectStatus('fallback: the only query the pupil added stands in', chipSort, 'pass', added({ queriesAdded: ['Q1'] }))
  check('fallback: the reason names the stand-in', (await reasonOf(chipSort, added({ queriesAdded: ['Q1'] }))).includes('There is no saved query called MICROCHIP REMINDER; Q1, the only saved query the pupil added, was used instead.'))
  await expectStatus('fallback: two added queries, no stand-in', chipSort, 'fail', added({ queriesAdded: ['Q1', 'Q2'] }))
  await expectStatus('fallback: no query added, no stand-in', chipSort, 'fail', added({ queriesAdded: [] }))
  await expectStatus('fallback: no diff, no stand-in', chipSort, 'fail', { changes: null })
  check('fallback: no note when the name is there', !(await reasonOf({ kind: 'query_design', query: 'Q1', sort: [{ field: 'DATE OF BIRTH' }] }, added({ queriesAdded: ['Q1'] }))).includes('instead'))
  await expectStatus('fallback: a check of the name itself still fails (query)', { kind: 'query_exists', query: 'MICROCHIP REMINDER' }, 'fail', added({ queriesAdded: ['Q1'] }))
  await expectStatus('fallback: a check of the name itself still fails (form)', { kind: 'object_exists', object: 'form', name: 'MEMBERS FORM' }, 'fail')
  await expectStatus('fallback: a check of the name itself still fails (table)', { kind: 'table_exists', table: 'PUPILS' }, 'fail', added({ tablesAdded: ['MEMBERS'] }))
  await expectStatus('fallback: the only table the pupil added stands in', { kind: 'table_sort', table: 'PUPILS', by: [{ field: 'SURNAME' }, { field: 'FIRST NAME', descending: true }] }, 'pass', added({ tablesAdded: ['MEMBERS'] }))
  await expectStatus('fallback: the query runs under its own name', { kind: 'query_result', query: 'MICROCHIP REMINDER', first_row: { 'FIRST NAME': 'Leo' } }, 'pass', added({ queriesAdded: ['Q1'] }))
  const nearForm = { kind: 'object_design', object: 'form', name: 'MEMBERS FORM', default_view: 'Single Form' }
  await expectStatus('fallback: a near spelling stands in', nearForm, 'pass')
  check('fallback: the reason names the near spelling', (await reasonOf(nearForm, {})).includes('There is no form called MEMBERS FORM; MEMBER FORM (a near spelling) was used instead.'))
  check('fallback: a near spelling comes before an added form', (await reasonOf(nearForm, added({ formsAdded: ['CLASSES LIST FORM'] }))).includes('MEMBER FORM (a near spelling)'))
  await expectStatus('fallback: another word is not a near spelling', { kind: 'object_design', object: 'form', name: 'MEMBER FILE', default_view: 'Single Form' }, 'fail')
  await expectStatus('fallback: a record source names the stand-in', { kind: 'object_design', ...R, record_source: 'MICROCHIP REMINDER' }, 'pass', added({ queriesAdded: ['Q1'] }))
  await expectStatus('fallback: a record source without a stand-in', { kind: 'object_design', ...R, record_source: 'MICROCHIP REMINDER' }, 'fail', added({ queriesAdded: ['Q1', 'Q2'] }))
  await expectStatus('fallback: the only report the pupil added stands in', { kind: 'report_sort', name: 'CLASSES REPORT', by: [{ field: 'SURNAME' }] }, 'pass', added({ reportsAdded: ['CLASS REPORT'] }))
  // An added object another task's rules name (or nearly name) is that task's, never a stand-in.
  const otherTask = (names: string[], extra: Partial<DatabaseChanges>): Partial<RuleInput> => ({ ...added(extra), ruleNames: names })
  await expectStatus('fallback: the added query another task names is not a stand-in', chipSort, 'fail', otherTask(['MICROCHIP REMINDER', 'Q1'], { queriesAdded: ['Q1'] }))
  await expectStatus('fallback: nor one nearly named as another task\'s', chipSort, 'fail', otherTask(['Q-1'], { queriesAdded: ['Q1'] }))
  await expectStatus('fallback: the missing name itself in ruleNames still allows a stand-in', chipSort, 'pass', otherTask(['MICROCHIP REMINDER'], { queriesAdded: ['Q1'] }))
  await expectStatus('fallback: a near spelling that is another task\'s object is not a stand-in', nearForm, 'fail', { ruleNames: ['MEMBER FORM'] })
  const withTemp = structuredClone(S)
  withTemp.reports.push({ ...structuredClone(withTemp.reports[0]), name: '~TMPCLP1' })
  await expectStatus('fallback: an Access temporary object is not counted as added', { kind: 'report_sort', name: 'CLASSES REPORT', by: [{ field: 'SURNAME' }] }, 'pass', added({ reportsAdded: ['CLASS REPORT', '~TMPCLP1'] }), DEPS, withTemp)
  const namesOf = ruleObjectNames(QuestionRulesSchema.parse({ points: [{ id: 'p', marks: 1, why_not_awarded: 'x', how_to_improve: 'y', check: { kind: 'all', checks: [
    { kind: 'object_design', object: 'report', name: 'R1', record_source: 'Q1' },
    { kind: 'not', check: { kind: 'field', table: 'T1', field: 'F' } },
    { kind: 'relationship', one: { table: 'T2', field: 'A' }, many: { table: 'T3', field: 'A' } },
    { kind: 'query_design', query: 'q1', tables: ['T4'] },
    { kind: 'report_sort', name: 'R2', by: [{ field: 'F' }] },
    { kind: 'manual', reason: 'screenshot' },
  ] } }] }))
  check('ruleObjectNames: every object name once', JSON.stringify(namesOf) === JSON.stringify(['R1', 'q1', 'T1', 'T2', 'T3', 'T4', 'R2']), JSON.stringify(namesOf))

  // K: first and last records when the sort leaves ties (the runner's ties) or there is no sort.
  const tied = withQueries(
    query('Q12', { tables: [{ name: 'MEMBERS', alias: null }], orderBy: [{ expression: 'MEMBERS.[DATE OF BIRTH]', descending: false }] }),
    query('Q13', { tables: [{ name: 'MEMBERS', alias: null }] }),
  )
  RESULTS.Q12 = { ok: true, columns: ['SURNAME', 'FIRST NAME'], rows: [['Ali', 'Omar'], ['Ali', 'Sara'], ['Khan', 'Reem']], ties: [0, 0, 1] }
  RESULTS.Q13 = { ok: true, columns: ['SURNAME', 'FIRST NAME'], rows: [['Ali', 'Omar'], ['Khan', 'Reem']], ties: [0, 0] }
  await expectStatus('first record tied with another: undecided', { kind: 'query_result', query: 'Q12', first_row: { 'FIRST NAME': 'Omar' } }, 'undecided', {}, DEPS, tied)
  await expectStatus('first record: every tied record matches', { kind: 'query_result', query: 'Q12', first_row: { SURNAME: 'Ali' } }, 'pass', {}, DEPS, tied)
  await expectStatus('first record: no tied record matches', { kind: 'query_result', query: 'Q12', first_row: { 'FIRST NAME': 'Reem' } }, 'fail', {}, DEPS, tied)
  await expectStatus('last record not tied', { kind: 'query_result', query: 'Q12', last_row: { 'FIRST NAME': 'Reem' } }, 'pass', {}, DEPS, tied)
  await expectStatus('last record wrong', { kind: 'query_result', query: 'Q12', last_row: { 'FIRST NAME': 'Sara' } }, 'fail', {}, DEPS, tied)
  await expectStatus('first record with no sort: undecided', { kind: 'query_result', query: 'Q13', first_row: { 'FIRST NAME': 'Omar' } }, 'undecided', {}, DEPS, tied)
  await expectStatus('rows exact: the runner\'s ties on a hidden sort field', { kind: 'query_result', query: 'Q12', rows: tieRows, rows_order: 'exact' }, 'pass', {}, DEPS, tied)
  await expectStatus('first record of an empty result', { kind: 'query_result', query: 'Q12', first_row: { 'FIRST NAME': 'Omar' } }, 'fail', {}, { runQuery: () => ({ ok: true, columns: ['SURNAME', 'FIRST NAME'], rows: [], ties: [] }) }, tied)
  const runnerSnap = structuredClone(S)
  runnerSnap.tables[0].rows.push({ 'MEMBER ID': '32', 'FIRST NAME': 'Omar', SURNAME: 'Haddad', PHONE: '0551234099', 'DATE OF BIRTH': '01-01-2016', 'MEDICAL FORM': 'No' })
  runnerSnap.tables[0].rowCount = 3
  const bySurname = query('Q14', { tables: [{ name: 'MEMBERS', alias: null }], outputs: [{ expression: 'MEMBERS.[FIRST NAME]', alias: null }], orderBy: [{ expression: 'MEMBERS.SURNAME', descending: true }] })
  const ran = runSelectQuery(runnerSnap, bySurname)
  check('runner: ties per row on the sort', ran.ok && JSON.stringify(ran.ties) === '[0,0,1]', JSON.stringify(ran))
  const unsorted = runSelectQuery(runnerSnap, { ...bySurname, orderBy: [] })
  check('runner: no sort, every row tied', unsorted.ok && JSON.stringify(unsorted.ties) === '[0,0,0]', JSON.stringify(unsorted))

  // ---------- rule files parse ----------
  const RULES_DIR = path.join(__dirname, '..', '..', 'scripts', 'database-assessments', 'rules')
  const ruleFiles = (await readdir(RULES_DIR)).filter((f) => f.endsWith('.json')).sort()
  check('rule files: all six papers', ruleFiles.length === 6, ruleFiles.join(', '))
  let palm: Array<{ label: string; rules: QuestionRules }> = []
  for (const file of ruleFiles) {
    const json = JSON.parse(await readFile(path.join(RULES_DIR, file), 'utf8')) as Record<string, unknown>
    const parsed = Object.entries(json).map(([label, rules]) => ({ label, result: QuestionRulesSchema.safeParse(rules) }))
    const bad = parsed.filter((p) => !p.result.success)
    check(`rule files: all ${parsed.length} questions of ${file} parse`, bad.length === 0 && parsed.length === 45, bad.map((b) => `${b.label}: ${b.result.error?.issues[0]?.message} at ${b.result.error?.issues[0]?.path.join('.')}`).join('; '))
    const text = JSON.stringify(json)
    check(`rule files: ${file} has no format_not_in on =Now()`, !text.includes('format_not_in'))
    if (file === 'palm-grove-vets.json') palm = parsed.filter((p) => p.result.success).map((p) => ({ label: p.label, rules: p.result.data as QuestionRules }))
  }
  check('rule files: Palm Grove covers tasks 1–9', ['1a', '1k', '2(1)', '3(1)', '3(2)', '4', '5(1)', '6(4)', '7(5)', '8e', '8j', '9(3)'].every((l) => palm.some((p) => p.label === l)))

  // ---------- end to end: Palm Grove model answer and starting database ----------
  const model = await readAccessDatabase(await readFile(path.join(FIXTURES, 'palm-grove-model-answer.accdb')))
  const start = await readAccessDatabase(await readFile(path.join(FIXTURES, 'palm-grove-start.accdb')))
  const runner: RuleDeps = {
    runQuery: (snapshot, name) => {
      const q = snapshot.queries.find((x) => x.name.toUpperCase() === name.toUpperCase())
      return q ? runSelectQuery(snapshot, q) : { ok: false, reason: `no query ${name}` }
    },
  }
  const runAll = async (snapshot: DatabaseSnapshot, changes: RuleInput['changes']) => {
    const out: Array<{ label: string; id: string; status: RuleStatus; manual: boolean; onlyManual: boolean; reason: string }> = []
    for (const { label, rules } of palm) {
      const r = await evaluateQuestionRules(rules, { snapshot, changes, pupilName: 'Model Answer' }, runner)
      r.points.forEach((p, i) => out.push({ label, id: p.id, status: p.status, manual: hasManual(rules.points[i].check), onlyManual: onlyManual(rules.points[i].check), reason: p.reason }))
    }
    return out
  }
  const modelResults = await runAll(model, diffDatabases(start, model))
  const ruled = modelResults.filter((r) => !r.manual)
  const notPassed = ruled.filter((r) => r.status !== 'pass')
  check(`model answer: all ${ruled.length} rule-marked points pass`, notPassed.length === 0, notPassed.map((r) => `${r.label}/${r.id} ${r.status}: ${r.reason}`).join(' | '))
  const manualModel = modelResults.filter((r) => r.manual)
  check(`model answer: the ${manualModel.length} points with a screenshot part are undecided`, manualModel.length > 0 && manualModel.every((r) => r.status === 'undecided'), manualModel.map((r) => `${r.label} ${r.status}`).join(', '))
  const startResults = await runAll(start, diffDatabases(start, start))
  const notFailed = startResults.filter((r) => !r.onlyManual && r.status !== 'fail')
  check(`starting database: all ${startResults.filter((r) => !r.onlyManual).length} rule points fail`, notFailed.length === 0, notFailed.map((r) => `${r.label}/${r.id} ${r.status}: ${r.reason}`).join(' | '))

  // A few doctored copies of the model answer must lose exactly the point concerned.
  const lose = async (name: string, label: string, edit: (s: DatabaseSnapshot) => void) => {
    const copy = structuredClone(model)
    edit(copy)
    const rules = palm.find((p) => p.label === label)!.rules
    const r = await evaluateQuestionRules(rules, { snapshot: copy, changes: diffDatabases(start, copy), pupilName: 'Model Answer' }, runner)
    check(`doctored model answer: ${name} loses ${label}`, r.points[0].status === 'fail', `${r.points[0].status}: ${r.points[0].reason}`)
  }
  const objectNamed = (s: DatabaseSnapshot, kind: 'forms' | 'reports', name: string) => s[kind].find((o) => o.name === name)!.design!
  await lose('a sans serif report title', '8a', (s) => {
    for (const sec of objectNamed(s, 'reports', 'UNPAID TREATMENTS REPORT').sections) for (const c of sec.controls) if (c.name === 'Auto_Header0') c.properties.FontName = 'Arial'
  })
  await lose('ascending COST', '7(6)', (s) => {
    s.queries.find((q) => q.name === 'UNPAID TREATMENTS')!.orderBy[0].descending = false
  })
  await lose('the Or row without the other criteria', '7(5)', (s) => {
    s.queries.find((q) => q.name === 'UNPAID TREATMENTS')!.where = '(((APPOINTMENTS.[APPOINTMENT DATE]) Between #2/1/2027# And #3/31/2027#) AND ((APPOINTMENTS.REASON)="Dental") AND ((APPOINTMENTS.COST)>150) AND ((APPOINTMENTS.PAID)=No)) OR (((APPOINTMENTS.REASON)="Surgery"))'
  })
  await lose('a white Detail section', '1i', (s) => {
    for (const sec of objectNamed(s, 'forms', 'APPOINTMENT FORM').sections) if (sec.name === 'Detail') sec.properties.BackColor = 0xffffff
  })
  await lose('a portrait report', '8e', (s) => {
    objectNamed(s, 'reports', 'UNPAID TREATMENTS REPORT').page!.orientation = 'portrait'
  })

  // A renamed object: a near spelling stands in; a new name stands in only when it is the one object of its kind added.
  const keep = async (name: string, label: string, edit: (s: DatabaseSnapshot) => void, want: RuleStatus, note: string) => {
    const copy = structuredClone(model)
    edit(copy)
    const rules = palm.find((p) => p.label === label)!.rules
    const r = await evaluateQuestionRules(rules, { snapshot: copy, changes: diffDatabases(start, copy), pupilName: 'Model Answer' }, runner)
    check(`renamed model answer: ${name}, ${label} ${want}`, r.points[0].status === want && r.points[0].reason.includes(note), `${r.points[0].status}: ${r.points[0].reason}`)
  }
  await keep('report UNPAID TREATMENT REPORT', '8e', (s) => {
    s.reports.find((o) => o.name === 'UNPAID TREATMENTS REPORT')!.name = 'UNPAID TREATMENT REPORT'
  }, 'pass', 'UNPAID TREATMENT REPORT (a near spelling)')
  await keep('query CHIP LIST beside another new query', '6(5)', (s) => {
    s.queries.find((q) => q.name === 'MICROCHIP REMINDER')!.name = 'CHIP LIST'
  }, 'fail', 'There is no saved query')
  // With every name the paper's rules use, an object of another task is never a stand-in: a pupil
  // who made the Task 9 report but not the Task 8 one gets no Task 8 marks from it.
  const paperNames = palm.flatMap((p) => ruleObjectNames(p.rules))
  const noReport8 = structuredClone(model)
  noReport8.reports = noReport8.reports.filter((o) => o.name !== 'UNPAID TREATMENTS REPORT')
  const task8 = palm.filter((p) => p.label.startsWith('8'))
  const task8Passed: string[] = []
  for (const { label, rules } of task8) {
    const r = await evaluateQuestionRules(rules, { snapshot: noReport8, changes: diffDatabases(start, noReport8), pupilName: 'Model Answer', ruleNames: paperNames }, runner)
    r.points.forEach((p) => p.status === 'pass' && task8Passed.push(`${label}/${p.id}: ${p.reason}`))
  }
  check('no Task 8 report: the Task 9 report does not stand in for it', task8Passed.length === 0, task8Passed.join(' | '))
  const chip = structuredClone(model)
  chip.queries.find((q) => q.name === 'MICROCHIP REMINDER')!.name = 'CHIP LIST'
  const chipRules = palm.find((p) => p.label === '6(5)')!.rules
  const chipResult = await evaluateQuestionRules(chipRules, { snapshot: chip, changes: diffDatabases(start, chip), pupilName: 'Model Answer', ruleNames: paperNames }, runner)
  check('renamed model answer: CHIP LIST stands in once the other new query is known as Task 7\'s', chipResult.points[0].status === 'pass' && chipResult.points[0].reason.includes('CHIP LIST, the only saved query'), `${chipResult.points[0].status}: ${chipResult.points[0].reason}`)

  console.log(`${passed} passed, ${failed} failed`)
  if (failed) {
    console.log(`${failed} check(s) failed`)
    process.exit(1)
  }
  console.log('ALL PASSED')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
