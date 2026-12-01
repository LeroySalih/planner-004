import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { parseBlob, readTypeInfo } from '@/lib/accdb/design/blob'
import { buildDesign, controlTypeLabel, propertyLabel, readDesigns, readRawDesign } from '@/lib/accdb/design/design'
import { parseDirData, storageEntry, storedObjects, type StorageEntry } from '@/lib/accdb/design/storage'
import { runMdb, withTempDatabase } from '@/lib/accdb/mdbtools'
import { DATABASE_MESSAGES, UnreadableDatabaseError } from '@/lib/accdb/errors'
import { readAccessDatabase, readStorageDesigns } from '@/lib/accdb/read'

// The form and report design reader (src/lib/accdb/design/) on the Palm
// Grove model answer, against jetdb 0.4.0's own output for its four objects
// (tests/fixtures/database/jetdb-0.4.0): every control, in order, with its
// type, and every property value jetdb prints. Then DirData's short-length
// case, damaged Blobs and TypeInfo (a warning, never a throw), and the typed
// design: sections, controls, defaults, the report's sort level and page.
// Needs mdbtools; no database connection, no network, no model.
//   npx tsx tests/database-assessment/design.check.ts

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
}

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'database')
const ORACLE = path.join(FIXTURES, 'jetdb-0.4.0')

type Listing = { title: string; blocks: Array<{ head: string; props: Array<[string, string]> }> }

/** jetdb-cli's quoted(): text values in double quotes, escapes as Rust writes them. */
function quoted(s: string) {
  let out = '"'
  for (const c of s) {
    if (c === '\\') out += '\\\\'
    else if (c === '"') out += '\\"'
    else if (c === '\r') out += '\\r'
    else if (c === '\n') out += '\\n'
    else if (c === '\t') out += '\\t'
    else if (/[\u0000-\u001f\u007f-\u009f]/.test(c)) out += `\\u{${c.codePointAt(0)!.toString(16)}}`
    else out += c
  }
  return `${out}"`
}

function formatValue(value: ReturnType<typeof readRawDesign>['properties'][number]['value']): string {
  switch (value.kind) {
    case 'bool': return value.value ? 'yes' : 'no'
    case 'notDefault': return 'NotDefault'
    case 'int':
    case 'double': return String(value.value)
    case 'guid': return value.value
    case 'text': return quoted(value.value)
    case 'bytes': return `(${value.bytes.length} bytes)`
  }
}

function parseListing(text: string): Listing {
  const lines = text.split('\n')
  const listing: Listing = { title: lines[0], blocks: [] }
  let block: Listing['blocks'][number] | null = null
  for (const line of lines.slice(1)) {
    if (/^  \S/.test(line)) {
      block = { head: line.trim(), props: [] }
      listing.blocks.push(block)
    } else if (/^    \S/.test(line) && block) {
      const m = line.match(/^    (\S+)\s{2,}(.*)$/)
      if (m) block.props.push([m[1], m[2]])
    }
  }
  return listing
}

function myListing(kind: 'Form' | 'Report', name: string, blob: Uint8Array, typeInfo: Uint8Array | null): Listing {
  const raw = readRawDesign(blob, typeInfo)
  const listing: Listing = { title: `${kind}: ${name}`, blocks: [] }
  if (raw.properties.length) {
    listing.blocks.push({ head: `${kind} Properties:`, props: raw.properties.map((p) => [propertyLabel(p), formatValue(p.value)]) })
  }
  for (const c of raw.controls) {
    listing.blocks.push({ head: `Control: ${c.name} (${controlTypeLabel(c.typeCode)})`, props: c.properties.map((p) => [propertyLabel(p), formatValue(p.value)]) })
  }
  return listing
}

async function storageRows(file: Buffer) {
  return withTempDatabase(file, async (db) => {
    const text = await runMdb('mdb-json', ['--', db, 'MSysAccessStorage'], { maxBytes: 64 * 1024 * 1024 })
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
  })
}

async function main() {
  const model = await readFile(path.join(FIXTURES, 'palm-grove-model-answer.accdb'))
  const rows = await storageRows(model)
  const entries = rows.map(storageEntry).filter((e): e is StorageEntry => e !== null)
  check('mdb-json prints MSysAccessStorage with its Lv streams', entries.some((e) => e.name === 'Blob' && e.data && e.data.length > 1000))

  const forms = storedObjects(entries, 'Forms') ?? []
  const reports = storedObjects(entries, 'Reports') ?? []
  check('DirData lists the two forms', JSON.stringify(forms.map((f) => f.name)) === JSON.stringify(['APPOINTMENT FORM', 'PETS LIST FORM']), forms.map((f) => f.name).join(','))
  check('DirData lists the two reports', JSON.stringify(reports.map((f) => f.name)) === JSON.stringify(['MICROCHIP REMINDER REPORT', 'UNPAID TREATMENTS REPORT']), reports.map((f) => f.name).join(','))

  // --- Against jetdb 0.4.0
  const oracleFiles = await readdir(ORACLE)
  for (const [kind, objects] of [['Form', forms], ['Report', reports]] as const) {
    for (const object of objects) {
      const name = object.name
      check(`${name}: has its oracle files`, oracleFiles.includes(`${name}--props.txt`) && oracleFiles.includes(`${name}--controls.txt`))
      const tree = parseBlob(object.blob!).nodes !== null
      check(`${name}: the Blob reads to its end as a tree`, tree)
      const mine = myListing(kind, name, object.blob!, object.typeInfo)
      const theirs = parseListing(await readFile(path.join(ORACLE, `${name}--props.txt`), 'utf8'))
      check(`${name}: same title`, mine.title === theirs.title, `${mine.title} / ${theirs.title}`)
      check(`${name}: same controls, in order, with jetdb's types`,
        JSON.stringify(mine.blocks.map((b) => b.head)) === JSON.stringify(theirs.blocks.map((b) => b.head)),
        `${mine.blocks.length} / ${theirs.blocks.length}`)

      const controls = (await readFile(path.join(ORACLE, `${name}--controls.txt`), 'utf8')).split('\n').filter(Boolean)
      const raw = readRawDesign(object.blob!, object.typeInfo)
      check(`${name}: controls.txt lines (name, type, index)`,
        JSON.stringify(raw.controls.map((c, i) => `${c.name}\t${controlTypeLabel(c.typeCode)}\t${i}`)) === JSON.stringify(controls))

      // jetdb read UNPAID TREATMENTS REPORT by its fallback scan: each
      // control's properties from its Name on. Every other object exactly.
      const fallback = name === 'UNPAID TREATMENTS REPORT'
      let same = 0
      let total = 0
      const differences: string[] = []
      theirs.blocks.forEach((block, i) => {
        const ours = mine.blocks[i]?.props ?? []
        total += block.props.length
        const isObject = i === 0
        const fromName = fallback && !isObject ? ours.slice(ours.findIndex(([label]) => label === 'Name')) : ours
        if (JSON.stringify(fromName) === JSON.stringify(block.props)) same += block.props.length
        else differences.push(block.head)
      })
      check(`${name}: every property value jetdb prints (${total})${fallback ? ', from each Name on' : ''}`, differences.length === 0, differences.slice(0, 3).join('; '))
      if (fallback) {
        const auto = mine.blocks.find((b) => b.head === 'Control: Auto_Header0 (Label)')
        check(`${name}: DINO also reads what jetdb's scan misses (Auto_Header0's Left, Width, FontSize)`,
          ['Left', 'Width', 'FontSize'].every((label) => auto?.props.some(([l]) => l === label)))
      }
      void same
    }
  }

  // --- DirData: a declared length short by the low byte of U+4E00 (00 4E)
  {
    const name = Buffer.from('一表', 'utf16le')
    const entry = (bytes: Buffer, storage: number, declared: number) =>
      Buffer.concat([Buffer.from([0x04, declared]), bytes, Buffer.from([storage, 0, 0, 0])])
    const good = Buffer.from('FORM A', 'utf16le')
    const data = Buffer.concat([Buffer.alloc(4), entry(good, 3, good.length + 4), entry(name, 7, name.length + 2), Buffer.alloc(4)])
    const parsed = parseDirData(data)
    check('DirData: a normal entry and one whose length is short both read',
      JSON.stringify(parsed) === JSON.stringify([{ name: 'FORM A', storage: '3' }, { name: '一表', storage: '7' }]), JSON.stringify(parsed))
    check('DirData: bad UTF-16 gives null, never a throw', parseDirData(Buffer.concat([Buffer.alloc(4), entry(Buffer.from([0x00, 0xd8, 0x41, 0x00]), 1, 8)])) === null)
    check('DirData: too short is empty', JSON.stringify(parseDirData(Buffer.from([0, 0]))) === '[]')
  }

  // --- Damaged streams: a warning, never a throw
  {
    const blob = forms[0].blob!
    const truncated = blob.subarray(0, Math.floor(blob.length / 2))
    let threw = false
    let design
    try {
      design = buildDesign('form', 'APPOINTMENT FORM', truncated, forms[0].typeInfo)
    } catch {
      threw = true
    }
    check('truncated Blob: no throw', !threw)
    check('truncated Blob: partly read, with a warning', design?.status === 'partly-read' && design.warnings.length === 1, JSON.stringify(design?.warnings))
    check('truncated Blob: the controls up to the cut still found by name', (design?.sections.flatMap((s) => s.controls).length ?? 0) > 3)

    const garbled = Buffer.from(blob)
    for (let i = 14; i < garbled.length; i += 7) garbled[i] ^= 0x5a
    let garbledDesign
    threw = false
    try {
      garbledDesign = buildDesign('form', 'APPOINTMENT FORM', garbled, Buffer.from('not typeinfo'))
    } catch {
      threw = true
    }
    check('garbled Blob and TypeInfo: no throw, a warning', !threw && (garbledDesign?.warnings.length ?? 0) > 0, garbledDesign?.status)
    check('random bytes: not read, no throw', buildDesign('report', 'R', Buffer.from('0123456789abcdefgh'), null).status !== 'read')
    check('empty Blob: not read', buildDesign('report', 'R', Buffer.alloc(0), null).status === 'not-read')
    check('Access 2000 Blob: not read, said so', /Access 2000 format/.test(buildDesign('form', 'F', Buffer.from([0x13, 0, 0x14, 0, 0, 0, 0, 0, 0x96, 0, 0, 0, 0, 0, 0]), null).warnings[0] ?? ''))
    check('TypeInfo with a bad magic: null', readTypeInfo(Buffer.alloc(40), []) === null)
    const storageGarbage = readDesigns([{ Id: 1, ParentId: 1, Name: 'MSysAccessStorage_ROOT', Type: 1 }, { Id: 2, ParentId: 1, Name: 'Forms', Type: 1 }, { Id: 3, ParentId: 2, Name: '\u0003DirData', Type: 2, Lv: { $binary: Buffer.from([0, 0, 0, 0, 4, 200, 1]).toString('base64') } }])
    check('storage with a broken DirData: no designs, no throw', storageGarbage.forms.size === 0)
  }

  // --- The typed design
  {
    const designs = readDesigns(rows)
    const appointment = designs.forms.get('APPOINTMENT FORM')!
    check('APPOINTMENT FORM: read', appointment.status === 'read')
    check('APPOINTMENT FORM: record source APPOINTMENTS, single form (DefaultView 0)',
      appointment.properties.RecordSource === 'APPOINTMENTS' && appointment.properties.DefaultView === 0)
    check('APPOINTMENT FORM: sections in order', JSON.stringify(appointment.sections.map((s) => s.name)) === JSON.stringify(['FormHeader', 'Detail', 'FormFooter']), appointment.sections.map((s) => s.name).join(','))
    const header = appointment.sections[0]
    check('APPOINTMENT FORM: Form Header height 1134 twips (2 cm), back colour', header.properties.Height === 1134 && header.properties.BackColor === 6567967)
    const title = header.controls.find((c) => c.name === 'Auto_Header0')
    check('APPOINTMENT FORM: title label caption, font, size, colour',
      title?.type === 'Label' && title.properties.Caption === 'Palm Grove Vets – Appointments' && title.properties.FontName === 'Calibri Light' && title.properties.FontSize === 18 && title.properties.ForeColor === 16777215)
    check('APPOINTMENT FORM: no GUIDs or printer bytes kept', !('GUID' in appointment.properties) && !('PrtDevMode' in appointment.properties))
    check('APPOINTMENT FORM: default label settings (0x64) kept', typeof appointment.controlDefaults['0x64']?.FontName === 'string')
    check('a form has no sort levels', appointment.sortLevels === null)
    check('APPOINTMENT FORM: page A4 portrait', appointment.page?.orientation === 'portrait' && appointment.page.paperSize === 'A4')

    const unpaid = designs.reports.get('UNPAID TREATMENTS REPORT')!
    check('UNPAID TREATMENTS REPORT: read as a tree', unpaid.status === 'read')
    check('UNPAID TREATMENTS REPORT: one sort level, COST descending, nothing else stored',
      JSON.stringify(unpaid.sortLevels) === JSON.stringify([{ controlSource: 'COST', descending: true, unread: [] }]), JSON.stringify(unpaid.sortLevels))
    check('UNPAID TREATMENTS REPORT: A4 landscape', unpaid.page?.orientation === 'landscape' && unpaid.page.paperSize === 'A4')
    check('UNPAID TREATMENTS REPORT: logo picture name kept, no picture bytes',
      unpaid.sections[0].controls.find((c) => c.name === 'Auto_Logo0')?.properties.Picture === 'PAW PRINT.png' && !('PictureData' in (unpaid.sections[0].controls.find((c) => c.name === 'Auto_Logo0')?.properties ?? {})))
    check('UNPAID TREATMENTS REPORT: empty layout cells are controls of the Report Footer',
      unpaid.sections.find((s) => s.name === 'ReportFooter')?.controls.every((c) => c.blobType === 0x7f) === true)

    const microchip = designs.reports.get('MICROCHIP REMINDER REPORT')!
    check('MICROCHIP REMINDER REPORT: no sort levels', JSON.stringify(microchip.sortLevels) === '[]')
    check('MICROCHIP REMINDER REPORT: attached labels have their text box as parent',
      microchip.sections.find((s) => s.name === 'Detail')?.controls.find((c) => c.name === 'PET ID_Label')?.parent === 'PET ID')
    check('MICROCHIP REMINDER REPORT: portrait', microchip.page?.orientation === 'portrait')
  }

  // --- Sort order: 0x00AE with no value is descending; absent, ascending; any other form, not read
  {
    const u16 = (n: number) => Buffer.from([n & 0xff, n >> 8])
    const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
    const entry = (id: number, type: number, value: Buffer, trailer: number) =>
      Buffer.concat([u16(id), u32(type), u32(4), u32(value.length), value, u32(trailer)])
    const text = (t: string) => Buffer.from(t, 'utf16le')
    const blobWith = (sortOrder: Buffer | null) => Buffer.concat([
      Buffer.from([0x15, 0, 0x14, 0, 0, 0, 0, 0, 0x97, 0, 2, 0, 0, 0]),
      entry(0x9c, 0x0c, text('Q'), 255), u16(2),
      u16(0x9f), u32(0x30),
      ...(sortOrder ? [entry(0x1b, 0x0c, text('COST'), 0x31), entry(0xae, 0x01, sortOrder, 253)] : [entry(0x1b, 0x0c, text('COST'), 253)]),
      u16(0x98), u32(0x30), entry(0x14, 0x0a, text('Detail'), 253),
    ])
    const level = (b: Buffer) => buildDesign('report', 'R', b, null).sortLevels
    check('a built Blob reads as a tree', parseBlob(blobWith(null)).nodes !== null)
    check('0x00AE with no value: descending', JSON.stringify(level(blobWith(Buffer.alloc(0)))) === JSON.stringify([{ controlSource: 'COST', descending: true, unread: [] }]), JSON.stringify(level(blobWith(Buffer.alloc(0)))))
    check('no 0x00AE: ascending (no flag)', JSON.stringify(level(blobWith(null))) === JSON.stringify([{ controlSource: 'COST', descending: false, unread: [] }]))
    check('0x00AE with a value: sort order not read (null)', JSON.stringify(level(blobWith(Buffer.from([1])))) === JSON.stringify([{ controlSource: 'COST', descending: null, unread: [] }]), JSON.stringify(level(blobWith(Buffer.from([1])))))
  }

  // --- The control cap is applied before TypeInfo is matched
  {
    const raw = readRawDesign(forms[0].blob!, forms[0].typeInfo, 3)
    check('maxControls: only the first 3 controls, marked truncated, still typed by TypeInfo',
      raw.controls.length === 3 && raw.truncated && raw.controls[1].typeCode === 0x0d64, JSON.stringify(raw.controls.map((c) => [c.name, c.typeCode])))
    check('no cap: not truncated', readRawDesign(forms[0].blob!, forms[0].typeInfo).truncated === false)
  }

  // --- Reading the storage: retry on a plain Error, a warning for the file's own faults
  {
    const failWith = (error: Error) => (async () => { throw error }) as never
    let rethrown = false
    try {
      await readStorageDesigns('/nowhere', 1000, [], failWith(new Error('The database reader (mdb-json) failed: it may not be installed, or it took too long.')))
    } catch {
      rethrown = true
    }
    check('a plain Error (timeout, mdbtools missing) is thrown, so the job retries', rethrown)
    const tooLarge = new Error('too much output', { cause: Object.assign(new Error('maxBuffer'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }) })
    const warnings: string[] = []
    const big = await readStorageDesigns('/nowhere', 1000, warnings, failWith(tooLarge))
    check('output over the 64 MB cap: a warning, no designs', big === null && warnings[0] === 'The design of the forms and reports is too large for DINO to read.', JSON.stringify(warnings))
    const refusedWarnings: string[] = []
    const refusedRead = await readStorageDesigns('/nowhere', 1000, refusedWarnings, failWith(new UnreadableDatabaseError(DATABASE_MESSAGES.unopenable)))
    check('mdbtools refusing the storage: a warning', refusedRead === null && refusedWarnings[0] === 'The design of the forms and reports could not be read.')
    const okWarnings: string[] = []
    const garbage = await readStorageDesigns('/nowhere', 1000, okWarnings, (async () => '{"Id":1,"ParentId":1,"Name":"MSysAccessStorage_ROOT","Type":1}\nnot json\n') as never)
    check('rows that do not parse: no throw, no designs', garbage !== null && garbage.forms.size === 0)
  }

  // --- Through the whole reader
  {
    const snapshot = await readAccessDatabase(model)
    check('snapshot: every form and report has its design',
      [...snapshot.forms, ...snapshot.reports].every((o) => o.design?.status === 'read'))
    check('snapshot: the design is plain JSON', JSON.stringify(JSON.parse(JSON.stringify(snapshot.reports))) === JSON.stringify(snapshot.reports))
    const start = await readAccessDatabase(await readFile(path.join(FIXTURES, 'palm-grove-start.accdb')))
    check('starting database: no forms or reports, no design warning', start.forms.length === 0 && !start.warnings.some((w) => /design/.test(w)))
  }

  console.log(failed === 0 ? 'ALL PASSED' : `${failed} FAILED`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
