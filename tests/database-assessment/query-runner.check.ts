import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { readAccessDatabase } from '@/lib/accdb/read'
import { MAX_COMBINED_ROWS, runSelectQuery, type QueryRunResult } from '@/lib/accdb/query-runner'
import type { DatabaseField, DatabaseQuery, DatabaseSnapshot, DatabaseTable } from '@/lib/accdb/types'

// The select-query runner: each feature on small hand-built snapshots (joins,
// criteria, Like, In, Null, Yes/No, dates, text case, sort, shown fields),
// each refusal (never a guess), then the saved queries of the Palm Grove Vets
// model answer against the results its mark scheme gives, with the mark
// scheme's wrong variants (criteria left out, the Or row not repeated, the
// Task 2 record missing). No database connection, no model; needs mdbtools
// for the fixture.
//   npx tsx tests/database-assessment/query-runner.check.ts

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
}

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'database')

function field(name: string, type: string): DatabaseField {
  return {
    name,
    type,
    size: type === 'Text' ? 255 : null,
    required: null,
    notNull: false,
    validationRule: null,
    validationText: null,
    defaultValue: null,
    inputMask: null,
    format: null,
    caption: null,
    lookup: null,
  }
}

function table(name: string, fields: Array<[string, string]>, rows: Array<Array<string | null>>): DatabaseTable {
  return {
    name,
    fields: fields.map(([n, t]) => field(n, t)),
    sort: { orderBy: null, orderByOn: null },
    filter: null,
    rowCount: rows.length,
    rows: rows.map((values) => Object.fromEntries(fields.map(([n], i) => [n, values[i]]))),
    rowsTruncated: false,
  }
}

const OWNERS = table(
  'OWNERS',
  [['OWNER ID', 'Text'], ['SURNAME', 'Text'], ['AREA', 'Text']],
  [
    ['O1', 'Smith', 'Al Ulaya'],
    ['O2', 'al-harbi', 'Olaya'],
    ['O3', 'Al-Dosari', null],
    ['O4', 'Alba', 'Malqa'],
  ],
)
const PETS = table(
  'PETS',
  [['PET ID', 'Long Integer'], ['OWNER ID', 'Text'], ['PET NAME', 'Text'], ['SPECIES', 'Text'], ['DATE OF BIRTH', 'DateTime'], ['MICROCHIPPED', 'Boolean']],
  [
    ['1', 'O1', 'Rex', 'Dog', '15-03-2019', 'No'],
    ['2', 'O1', 'Tom', 'Cat', '01-01-2020', 'Yes'],
    ['3', 'o2', 'Buddy', 'dog', '31-12-2019', 'No'],
    ['4', 'O3', 'Kiwi', 'Bird', null, 'Yes'],
    ['5', 'O9', 'Stray', null, '02-02-2021 14:30:00', 'No'],
  ],
)
const VISITS = table(
  'VISITS',
  [['VISIT ID', 'Long Integer'], ['PET ID', 'Long Integer'], ['COST', 'Currency'], ['PAID', 'Boolean']],
  [
    ['10', '1', '150', 'No'],
    ['11', '1', '150.5', 'Yes'],
    ['12', '3', '99.99', 'No'],
    ['13', '7', '20', 'No'],
  ],
)

function snapshot(...tables: DatabaseTable[]): DatabaseSnapshot {
  return { version: 'ACE14', tables, relationships: [], queries: [], forms: [], reports: [], warnings: [] }
}

const SNAP = snapshot(OWNERS, PETS, VISITS)

function query(partial: Omit<Partial<DatabaseQuery>, 'outputs'> & { outputs: string[] }): DatabaseQuery {
  const { outputs, ...rest } = partial
  return {
    name: 'Q',
    type: 'select',
    sql: 'SELECT …',
    tables: [{ name: 'PETS', alias: null }],
    joins: [],
    hiddenFields: [],
    where: null,
    groupBy: [],
    having: null,
    orderBy: [],
    ...rest,
    outputs: outputs.map((expression) => ({ expression, alias: null })),
  }
}

function rowsOf(result: QueryRunResult) {
  return result.ok ? JSON.stringify(result.rows) : `refused: ${result.reason}`
}

/** The first output column of a query on PETS with this WHERE. */
function petIds(where: string, snap: DatabaseSnapshot = SNAP) {
  const result = runSelectQuery(snap, query({ outputs: ['PETS.[PET ID]'], where }))
  return result.ok ? result.rows.map((r) => r[0]).join(',') : `refused: ${result.reason}`
}

function refusedWith(result: QueryRunResult, pattern: RegExp): [boolean, string] {
  return [!result.ok && pattern.test(result.reason), result.ok ? 'not refused' : result.reason]
}

async function main() {
  // --- Shown fields and values
  {
    const r = runSelectQuery(SNAP, query({ outputs: ['PETS.[PET ID]', 'PETS.[PET NAME]', 'PETS.[DATE OF BIRTH]', 'PETS.MICROCHIPPED'] }))
    check('plain fields: columns named by field', r.ok && JSON.stringify(r.columns) === '["PET ID","PET NAME","DATE OF BIRTH","MICROCHIPPED"]', JSON.stringify(r))
    check(
      'values typed: number, text, date DD-MM-YYYY (time kept), Yes/No as boolean, null',
      rowsOf(r) ===
        JSON.stringify([
          [1, 'Rex', '15-03-2019', false],
          [2, 'Tom', '01-01-2020', true],
          [3, 'Buddy', '31-12-2019', false],
          [4, 'Kiwi', null, true],
          [5, 'Stray', '02-02-2021 14:30:00', false],
        ]),
      rowsOf(r),
    )
    const star = runSelectQuery(SNAP, query({ outputs: ['OWNERS.*'], tables: [{ name: 'OWNERS', alias: null }] }))
    check('Table.* shows every field in order', star.ok && star.columns.join('|') === 'OWNER ID|SURNAME|AREA' && star.rows.length === 4, JSON.stringify(star))
    const aliased = runSelectQuery(SNAP, {
      ...query({ outputs: [] }),
      outputs: [{ expression: '[PET NAME]', alias: 'Name' }],
    })
    check('unqualified [Field] resolves; alias names the column', aliased.ok && aliased.columns[0] === 'Name' && aliased.rows[0][0] === 'Rex', JSON.stringify(aliased))
    const dup = runSelectQuery(SNAP, query({
      outputs: ['OWNERS.[OWNER ID]', 'PETS.[OWNER ID]', 'PETS.[PET NAME]'],
      tables: [{ name: 'OWNERS', alias: null }, { name: 'PETS', alias: null }],
      joins: [{ left: 'OWNERS', right: 'PETS', on: 'OWNERS.[OWNER ID] = PETS.[OWNER ID]', kind: 'inner' }],
    }))
    check('two shown fields with one name are Table.Field', dup.ok && dup.columns.join('|') === 'OWNERS.OWNER ID|PETS.OWNER ID|PET NAME', JSON.stringify(dup))
    check('inner join matches text keys ignoring case (o2 = O2)', dup.ok && dup.rows.map((r) => r[2]).join(',') === 'Rex,Tom,Buddy,Kiwi', rowsOf(dup))
  }

  // --- Criteria
  check('text = is case-insensitive', petIds('PETS.SPECIES="DOG"') === '1,3', petIds('PETS.SPECIES="DOG"'))
  check("single-quoted text", petIds("PETS.SPECIES='cat'") === '2', petIds("PETS.SPECIES='cat'"))
  check('<> never matches Null', petIds('PETS.SPECIES<>"Dog"') === '2,4', petIds('PETS.SPECIES<>"Dog"'))
  check('Not (x = …) leaves Null out', petIds('Not (PETS.SPECIES="Dog")') === '2,4', petIds('Not (PETS.SPECIES="Dog")'))
  check('Is Null', petIds('PETS.SPECIES Is Null') === '5', petIds('PETS.SPECIES Is Null'))
  check('Is Not Null', petIds('PETS.[DATE OF BIRTH] Is Not Null') === '1,2,3,5', petIds('PETS.[DATE OF BIRTH] Is Not Null'))
  check('date < #m/d/yyyy# (month first)', petIds('PETS.[DATE OF BIRTH]<#1/1/2020#') === '1,3', petIds('PETS.[DATE OF BIRTH]<#1/1/2020#'))
  check('date <= keeps the day', petIds('PETS.[DATE OF BIRTH]<=#1/1/2020#') === '1,2,3', petIds('PETS.[DATE OF BIRTH]<=#1/1/2020#'))
  check('date > #12/31/2019#', petIds('PETS.[DATE OF BIRTH]>#12/31/2019#') === '2,5', petIds('PETS.[DATE OF BIRTH]>#12/31/2019#'))
  check('Between dates (inclusive)', petIds('PETS.[DATE OF BIRTH] Between #3/15/2019# And #1/1/2020#') === '1,2,3', petIds('PETS.[DATE OF BIRTH] Between #3/15/2019# And #1/1/2020#'))
  check('Not Between', petIds('PETS.[DATE OF BIRTH] Not Between #3/15/2019# And #1/1/2020#') === '5', petIds('PETS.[DATE OF BIRTH] Not Between #3/15/2019# And #1/1/2020#'))
  check('a time counts: #2/2/2021# is before 14:30 that day', petIds('PETS.[DATE OF BIRTH]=#2/2/2021#') === '' && petIds('PETS.[DATE OF BIRTH]>#2/2/2021#') === '5')
  check('date literal with a time', petIds('PETS.[DATE OF BIRTH]=#2/2/2021 2:30:00 PM#') === '5', petIds('PETS.[DATE OF BIRTH]=#2/2/2021 2:30:00 PM#'))
  check('Yes/No = No', petIds('PETS.MICROCHIPPED=No') === '1,3,5', petIds('PETS.MICROCHIPPED=No'))
  check('Yes/No = True / Yes / -1 / On', ['True', 'Yes', '-1', 'On'].every((v) => petIds(`PETS.MICROCHIPPED=${v}`) === '2,4'))
  check('Yes/No = False / 0 / Off', ['False', '0', 'Off'].every((v) => petIds(`PETS.MICROCHIPPED=${v}`) === '1,3,5'))
  check('Yes/No field alone as the criteria', petIds('PETS.MICROCHIPPED') === '2,4' && petIds('Not PETS.MICROCHIPPED') === '1,3,5')
  check('numbers: > and <>', petIds('PETS.[PET ID]>2 And PETS.[PET ID]<>4') === '3,5')
  check('And binds tighter than Or', petIds('PETS.SPECIES="Cat" Or PETS.SPECIES="Dog" And PETS.[PET ID]>1') === '2,3')
  check('brackets change it', petIds('(PETS.SPECIES="Cat" Or PETS.SPECIES="Dog") And PETS.[PET ID]>1') === '2,3' && petIds('(PETS.SPECIES="Cat" Or PETS.SPECIES="Dog") And PETS.[PET ID]>2') === '3')
  check("Access's own bracketing", petIds('(((PETS.[DATE OF BIRTH])<#1/1/2020#) AND ((PETS.SPECIES)="Dog") AND ((PETS.MICROCHIPPED)=No))') === '1,3')
  check('In (…)', petIds('PETS.SPECIES In ("cat","Bird")') === '2,4', petIds('PETS.SPECIES In ("cat","Bird")'))
  check('Not In leaves Null out', petIds('PETS.SPECIES Not In ("cat","Bird")') === '1,3', petIds('PETS.SPECIES Not In ("cat","Bird")'))
  check('Like with * (case-insensitive)', petIds('PETS.[PET NAME] Like "b*"') === '3', petIds('PETS.[PET NAME] Like "b*"'))
  check('Like with ?', petIds('PETS.[PET NAME] Like "?o?"') === '2', petIds('PETS.[PET NAME] Like "?o?"'))
  check('Like with # and [list]', petIds('PETS.[OWNER ID] Like "O#"') === '1,2,3,4,5' && petIds('PETS.[PET NAME] Like "[k-t]*"') === '1,2,4,5')
  check('Like with [!list]', petIds('PETS.[PET NAME] Like "[!r]*"') === '2,3,4,5')
  check('Not Like', petIds('PETS.[PET NAME] Not Like "*e*"') === '2,3,4,5', petIds('PETS.[PET NAME] Not Like "*e*"'))
  check('Like treats regex characters as plain', petIds('PETS.[PET NAME] Like "R.x"') === '')
  check('field = field', petIds('PETS.[PET NAME]=PETS.[PET NAME]') === '1,2,3,4,5')
  check('Table!Field and [Table].[Field]', petIds('PETS!SPECIES="Cat"') === '2' && petIds('[PETS].[SPECIES]="Cat"') === '2')
  {
    const r = runSelectQuery(SNAP, query({ outputs: ['VISITS.[VISIT ID]'], tables: [{ name: 'VISITS', alias: null }], where: 'VISITS.COST>150' }))
    check('currency compares as a number (150.5 > 150)', rowsOf(r) === '[[11]]', rowsOf(r))
    const r2 = runSelectQuery(SNAP, query({ outputs: ['VISITS.[VISIT ID]'], tables: [{ name: 'VISITS', alias: null }], where: 'VISITS.COST>=150' }))
    check('currency >= 150', rowsOf(r2) === '[[10],[11]]', rowsOf(r2))
  }
  check('text < compares as text', petIds('PETS.[PET NAME]<"c"') === '3', petIds('PETS.[PET NAME]<"c"'))

  // --- Joins
  const JOINED = ['OWNERS', 'PETS', 'VISITS'].map((name) => ({ name, alias: null }))
  {
    const r = runSelectQuery(SNAP, query({
      outputs: ['OWNERS.SURNAME', 'PETS.[PET NAME]', 'VISITS.COST'],
      tables: JOINED,
      joins: [
        { left: 'OWNERS', right: 'PETS', on: 'OWNERS.[OWNER ID] = PETS.[OWNER ID]', kind: 'inner' },
        { left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] = VISITS.[PET ID]', kind: 'inner' },
      ],
    }))
    check('chained inner joins', rowsOf(r) === JSON.stringify([['Smith', 'Rex', 150], ['Smith', 'Rex', 150.5], ['al-harbi', 'Buddy', 99.99]]), rowsOf(r))
    const reversed = runSelectQuery(SNAP, query({
      outputs: ['OWNERS.SURNAME', 'PETS.[PET NAME]', 'VISITS.COST'],
      tables: JOINED,
      joins: [
        { left: 'PETS', right: 'VISITS', on: 'VISITS.[PET ID] = PETS.[PET ID]', kind: 'inner' },
        { left: 'OWNERS', right: 'PETS', on: 'PETS.[OWNER ID] = OWNERS.[OWNER ID]', kind: 'inner' },
      ],
    }))
    check('join order and ON sides do not matter for inner joins', reversed.ok && JSON.stringify([...reversed.rows].sort()) === JSON.stringify([...(r.ok ? r.rows : [])].sort()), rowsOf(reversed))
  }
  {
    const r = runSelectQuery(SNAP, query({
      outputs: ['PETS.[PET NAME]', 'VISITS.[VISIT ID]'],
      tables: [{ name: 'PETS', alias: null }, { name: 'VISITS', alias: null }],
      joins: [{ left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] = VISITS.[PET ID]', kind: 'left' }],
    }))
    check('left join keeps pets with no visit (Null)', rowsOf(r) === JSON.stringify([['Rex', 10], ['Rex', 11], ['Tom', null], ['Buddy', 12], ['Kiwi', null], ['Stray', null]]), rowsOf(r))
    const isNull = runSelectQuery(SNAP, query({
      outputs: ['PETS.[PET NAME]'],
      tables: [{ name: 'PETS', alias: null }, { name: 'VISITS', alias: null }],
      joins: [{ left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] = VISITS.[PET ID]', kind: 'left' }],
      where: 'VISITS.[VISIT ID] Is Null',
    }))
    check('left join + Is Null finds pets never seen', rowsOf(isNull) === '[["Tom"],["Kiwi"],["Stray"]]', rowsOf(isNull))
    const right = runSelectQuery(SNAP, query({
      outputs: ['PETS.[PET NAME]', 'VISITS.[VISIT ID]'],
      tables: [{ name: 'PETS', alias: null }, { name: 'VISITS', alias: null }],
      joins: [{ left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] = VISITS.[PET ID]', kind: 'right' }],
    }))
    check('right join keeps visits with no pet', rowsOf(right) === JSON.stringify([['Rex', 10], ['Rex', 11], ['Buddy', 12], [null, 13]]), rowsOf(right))
    const chain = runSelectQuery(SNAP, query({
      outputs: ['OWNERS.SURNAME', 'PETS.[PET NAME]', 'VISITS.[VISIT ID]'],
      tables: JOINED,
      joins: [
        { left: 'OWNERS', right: 'PETS', on: 'OWNERS.[OWNER ID] = PETS.[OWNER ID]', kind: 'left' },
        { left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] = VISITS.[PET ID]', kind: 'left' },
      ],
    }))
    check(
      'chained left joins',
      rowsOf(chain) === JSON.stringify([['Smith', 'Rex', 10], ['Smith', 'Rex', 11], ['Smith', 'Tom', null], ['al-harbi', 'Buddy', 12], ['Al-Dosari', 'Kiwi', null], ['Alba', null, null]]),
      rowsOf(chain),
    )
    const ambiguous = runSelectQuery(SNAP, query({
      outputs: ['OWNERS.SURNAME'],
      tables: JOINED,
      joins: [
        { left: 'OWNERS', right: 'PETS', on: 'OWNERS.[OWNER ID] = PETS.[OWNER ID]', kind: 'left' },
        { left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] = VISITS.[PET ID]', kind: 'inner' },
      ],
    }))
    check('left join then inner join on its optional side is refused (ambiguous)', ...refusedWith(ambiguous, /ambiguous/))
    const aliased = runSelectQuery(SNAP, query({
      outputs: ['P.[PET NAME]', 'V.COST'],
      tables: [{ name: 'PETS', alias: 'P' }, { name: 'VISITS', alias: 'V' }],
      joins: [{ left: 'P', right: 'V', on: 'P.[PET ID] = V.[PET ID]', kind: 'inner' }],
      where: 'V.PAID=No',
    }))
    check('aliases in joins, outputs and criteria', rowsOf(aliased) === '[["Rex",150],["Buddy",99.99]]', rowsOf(aliased))
    const cross = runSelectQuery(SNAP, query({
      outputs: ['PETS.[PET ID]', 'VISITS.[VISIT ID]'],
      tables: [{ name: 'PETS', alias: null }, { name: 'VISITS', alias: null }],
    }))
    check('tables with no join: every pairing (as Access)', cross.ok && cross.rows.length === 20, rowsOf(cross))
    const twoFields = runSelectQuery(SNAP, query({
      outputs: ['PETS.[PET NAME]'],
      tables: [{ name: 'OWNERS', alias: null }, { name: 'PETS', alias: null }],
      joins: [{ left: 'OWNERS', right: 'PETS', on: 'OWNERS.[OWNER ID] = PETS.[OWNER ID] AND OWNERS.SURNAME = PETS.[PET NAME]', kind: 'inner' }],
    }))
    check('join on two fields', rowsOf(twoFields) === '[]', rowsOf(twoFields))
  }

  // --- Sort
  {
    const sorted = (orderBy: DatabaseQuery['orderBy'], t = 'PETS', out = 'PETS.[PET NAME]') => {
      const r = runSelectQuery(SNAP, query({ outputs: [out], tables: [{ name: t, alias: null }], orderBy }))
      return r.ok ? r.rows.map((x) => x[0]).join(',') : `refused: ${r.reason}`
    }
    check('sort on a hidden date field, Null first', sorted([{ expression: 'PETS.[DATE OF BIRTH]', descending: false }]) === 'Kiwi,Rex,Buddy,Tom,Stray')
    check('sort descending, Null last', sorted([{ expression: 'PETS.[DATE OF BIRTH]', descending: true }]) === 'Stray,Tom,Buddy,Rex,Kiwi')
    check(
      'sort on two fields (Yes before No ascending, as -1 < 0), then name descending',
      sorted([{ expression: 'PETS.MICROCHIPPED', descending: false }, { expression: 'PETS.[PET NAME]', descending: true }]) === 'Tom,Kiwi,Stray,Rex,Buddy',
      sorted([{ expression: 'PETS.MICROCHIPPED', descending: false }, { expression: 'PETS.[PET NAME]', descending: true }]),
    )
    check(
      'text sorts ignoring case and hyphens (Alba before Al-Dosari, as Access)',
      sorted([{ expression: 'OWNERS.SURNAME', descending: false }], 'OWNERS', 'OWNERS.SURNAME') === 'Alba,Al-Dosari,al-harbi,Smith',
      sorted([{ expression: 'OWNERS.SURNAME', descending: false }], 'OWNERS', 'OWNERS.SURNAME'),
    )
    check('currency sorts as a number', (() => {
      const r = runSelectQuery(SNAP, query({ outputs: ['VISITS.COST'], tables: [{ name: 'VISITS', alias: null }], orderBy: [{ expression: 'VISITS.COST', descending: true }] }))
      return rowsOf(r) === '[[150.5],[150],[99.99],[20]]'
    })())
  }

  // --- Refusals
  const refusals: Array<[string, DatabaseQuery, RegExp, DatabaseSnapshot?]> = [
    ['a non-select query', query({ outputs: ['PETS.[PET ID]'], type: 'other' }), /not a select query/],
    ['group by', query({ outputs: ['PETS.SPECIES'], groupBy: ['PETS.SPECIES'] }), /Totals/],
    ['having', query({ outputs: ['PETS.SPECIES'], having: 'Count(*)>1' }), /Totals/],
    ['an aggregate output', query({ outputs: ['Count(PETS.[PET ID])'] }), /calculated field/],
    ['a calculated output', query({ outputs: ['PETS.[PET ID]*2'] }), /calculated field/],
    ['a joined-text output', query({ outputs: ['PETS.[PET NAME] & " " & PETS.SPECIES'] }), /calculated field/],
    ['a parameter in the criteria', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.SPECIES=[Enter species]' }), /parameter/],
    ['a parameter with a table name not in the query', query({ outputs: ['PETS.[PET ID]'], where: 'OWNERS.SURNAME="Smith"' }), /parameter/],
    ['a form value', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.SPECIES=[Forms]![Find]![Species]' }), /outside the query/],
    ['Date()', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.[DATE OF BIRTH]<Date()' }), /function Date\(\)/],
    ['Year()', query({ outputs: ['PETS.[PET ID]'], where: 'Year(PETS.[DATE OF BIRTH])=2019' }), /function Year\(\)/],
    ['arithmetic in criteria', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.[PET ID]>1+1' }), /calculates/],
    ['DISTINCT', query({ outputs: ['PETS.SPECIES'], sql: 'SELECT DISTINCT PETS.SPECIES FROM [PETS]' }), /DISTINCT/],
    ['TOP', query({ outputs: ['PETS.SPECIES'], sql: 'SELECT TOP 3 PETS.SPECIES FROM [PETS]' }), /TOP/],
    ['no SQL to check', query({ outputs: ['PETS.SPECIES'], sql: null }), /could not be read/],
    ['text compared with a number', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.SPECIES=5' }), /compares text with a number/],
    ['a date compared with text', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.[DATE OF BIRTH]>"1/1/2020"' }), /compares a date with text/],
    ['Like on a number', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.[PET ID] Like "1*"' }), /Like on a number/],
    ['an impossible date', query({ outputs: ['PETS.[PET ID]'], where: 'PETS.[DATE OF BIRTH]<#31/12/2019#' }), /not a real date/],
    ['a sort on a calculation', query({ outputs: ['PETS.[PET ID]'], orderBy: [{ expression: 'Len(PETS.[PET NAME])', descending: false }] }), /function Len/],
    ['an unknown join kind', query({ outputs: ['PETS.[PET ID]'], tables: [{ name: 'PETS', alias: null }, { name: 'VISITS', alias: null }], joins: [{ left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] = VISITS.[PET ID]', kind: 'unknown' }] }), /kind DINO cannot read/],
    ['a join not on equal fields', query({ outputs: ['PETS.[PET ID]'], tables: [{ name: 'PETS', alias: null }, { name: 'VISITS', alias: null }], joins: [{ left: 'PETS', right: 'VISITS', on: 'PETS.[PET ID] > VISITS.[PET ID]', kind: 'inner' }] }), /not a join on equal fields/],
    ['a join on mismatched types', query({ outputs: ['PETS.[PET ID]'], tables: [{ name: 'PETS', alias: null }, { name: 'VISITS', alias: null }], joins: [{ left: 'PETS', right: 'VISITS', on: 'PETS.[PET NAME] = VISITS.[PET ID]', kind: 'inner' }] }), /type mismatch/],
    ['a table not in the database', query({ outputs: ['X.[A]'], tables: [{ name: 'X', alias: null }] }), /not a table/],
    ['an ambiguous unqualified field', query({ outputs: ['[OWNER ID]'], tables: [{ name: 'OWNERS', alias: null }, { name: 'PETS', alias: null }] }), /more than one table/],
    [
      'a table whose records were not all read',
      query({ outputs: ['PETS.[PET ID]'] }),
      /Not all records of PETS/,
      snapshot(OWNERS, { ...PETS, rowCount: 2000, rowsTruncated: true }, VISITS),
    ],
    [
      'a table with records that could not be read',
      query({ outputs: ['PETS.[PET ID]'] }),
      /Some records of PETS/,
      { ...SNAP, warnings: ['2 records of table PETS could not be read.'] },
    ],
    [
      'a query based on another query',
      query({ outputs: ['DOGS.[PET ID]'], tables: [{ name: 'DOGS', alias: null }] }),
      /based on the query DOGS/,
      { ...SNAP, queries: [query({ name: 'DOGS', outputs: ['PETS.[PET ID]'] })] },
    ],
  ]
  for (const [name, q, pattern, snap] of refusals) check(`refused: ${name}`, ...refusedWith(runSelectQuery(snap ?? SNAP, q), pattern))

  // --- Palm Grove Vets model answer against its mark scheme
  const model = await readAccessDatabase(await readFile(path.join(FIXTURES, 'palm-grove-model-answer.accdb')))
  const saved = (name: string) => model.queries.find((q) => q.name === name)!

  const q1 = runSelectQuery(model, saved('MICROCHIP REMINDER'))
  check('Query 1 MICROCHIP REMINDER: 3 columns PET ID, PET NAME, OWNER ID', q1.ok && q1.columns.join('|') === 'PET ID|PET NAME|OWNER ID', JSON.stringify(q1.ok ? q1.columns : q1))
  check(
    'Query 1: 5 records – 21 Buddy O002, 3 Max O016, 19 Snowy O021, 13 Leo O003, 7 Nala O013',
    rowsOf(q1) === JSON.stringify([[21, 'Buddy', 'O002'], [3, 'Max', 'O016'], [19, 'Snowy', 'O021'], [13, 'Leo', 'O003'], [7, 'Nala', 'O013']]),
    rowsOf(q1),
  )

  const q2Query = saved('UNPAID TREATMENTS')
  const q2 = runSelectQuery(model, q2Query)
  check(
    'Query 2 UNPAID TREATMENTS: the 7 fields in order',
    q2.ok && q2.columns.join('|') === 'FIRST NAME|SURNAME|MOBILE|PET NAME|APPOINTMENT DATE|REASON|COST',
    JSON.stringify(q2.ok ? q2.columns : q2),
  )
  const summary = (r: QueryRunResult) =>
    r.ok ? r.rows.map((x) => [x[0], x[1], x[3], x[4], x[5], x[6]].join(' ')).join('; ') : `refused: ${r.reason}`
  check(
    'Query 2: 5 records, COST descending, as the mark scheme',
    summary(q2) ===
      'James Al-Otaibi Leo 30-03-2027 Surgery 1940; Raj Taylor Max 19-03-2027 Surgery 1740; Samir Al-Harbi Daisy 22-03-2027 Dental 450; Hassan Al-Harbi Bella 23-02-2027 Dental 440; Raj Taylor Hazel 14-02-2027 Dental 410',
    summary(q2),
  )
  const count = (where: string, snap = model) => {
    const r = runSelectQuery(snap, { ...q2Query, where })
    return r.ok ? r.rows.length : -1
  }
  const DATE = '((APPOINTMENTS.[APPOINTMENT DATE]) Between #2/1/2027# And #3/31/2027#)'
  const REST = '((APPOINTMENTS.COST)>150) AND ((APPOINTMENTS.PAID)=No)'
  check('Query 2 without the REASON criteria: 6', count(`(${DATE} AND ${REST})`) === 6, String(count(`(${DATE} AND ${REST})`)))
  check(
    'Query 2 with the Or row not repeated: 15',
    count(`(${DATE} AND ((APPOINTMENTS.REASON)="Dental") AND ${REST}) OR (((APPOINTMENTS.REASON)="Surgery"))`) === 15,
    String(count(`(${DATE} AND ((APPOINTMENTS.REASON)="Dental") AND ${REST}) OR (((APPOINTMENTS.REASON)="Surgery"))`)),
  )
  check(
    'Query 2 with the Or row repeated: 5',
    count(`(${DATE} AND ((APPOINTMENTS.REASON)="Dental") AND ${REST}) OR (${DATE} AND ((APPOINTMENTS.REASON)="Surgery") AND ${REST})`) === 5,
  )
  check(
    'Query 2 with no date criteria: 8',
    count('(((APPOINTMENTS.REASON)="Dental" Or (APPOINTMENTS.REASON)="Surgery") AND ' + REST + ')') === 8,
    String(count('(((APPOINTMENTS.REASON)="Dental" Or (APPOINTMENTS.REASON)="Surgery") AND ' + REST + ')')),
  )
  check('Query 2 with COST >=150: same 5', count(q2Query.where!.replace('>150', '>=150')) === 5)
  const withoutTask2: DatabaseSnapshot = {
    ...model,
    tables: model.tables.map((t) =>
      t.name !== 'APPOINTMENTS' ? t : { ...t, rows: t.rows.filter((r) => !(r['APPOINTMENT DATE'] === '22-03-2027' && r.COST === '450')) },
    ),
  }
  check('Query 2 without the Task 2 record: 4', count(q2Query.where!, withoutTask2) === 4, String(count(q2Query.where!, withoutTask2)))

  const start = await readAccessDatabase(await readFile(path.join(FIXTURES, 'palm-grove-start.accdb')))
  const onStart = runSelectQuery(start, saved('MICROCHIP REMINDER'))
  check('the model answer\'s Query 1 runs on the starting database too', onStart.ok && onStart.rows.length > 0, rowsOf(onStart))

  // --- Combined-row cap (a cross join of big tables is refused, not run)
  const big = (name: string, n: number) => table(name, [[`${name} ID`, 'Long Integer']], Array.from({ length: n }, (_, i) => [String(i + 1)]))
  const bigSnap = snapshot(big('A', 1000), big('B', 1000), big('C', 1000))
  const crossed = runSelectQuery(bigSnap, query({ tables: [{ name: 'A', alias: null }, { name: 'B', alias: null }, { name: 'C', alias: null }], outputs: ['A.[A ID]'] }))
  check('cross join of 1000 x 1000 x 1000 records is refused', ...refusedWith(crossed, /more than 200,000 combinations.*joined/))
  const smallCross = runSelectQuery(snapshot(big('A', 400), big('B', 400)), query({ tables: [{ name: 'A', alias: null }, { name: 'B', alias: null }], outputs: ['A.[A ID]'], where: '[A].[A ID]=[B].[B ID]' }))
  check('cross join of 400 x 400 (160 000) still runs', smallCross.ok && smallCross.rows.length === 400, rowsOf(smallCross).slice(0, 80))
  check('MAX_COMBINED_ROWS is 200 000', MAX_COMBINED_ROWS === 200_000)
  const likeNumber = runSelectQuery(SNAP, query({ tables: [{ name: 'VISITS', alias: null }], outputs: ['VISITS.[VISIT ID]'], where: 'VISITS.COST Like "15*"' }))
  check('Like on a number field is refused', ...refusedWith(likeNumber, /Like on/))

  console.log(failed === 0 ? 'ALL PASSED' : `${failed} FAILED`)
  if (failed > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
