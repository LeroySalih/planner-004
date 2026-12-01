// The design of an Access form or report as Access stores it: the Blob and
// TypeInfo streams of its storage in MSysAccessStorage. A port of the reader
// of jetdb 0.4.0 (crates/jetdb/src/form.rs: parse_blob, parse_nodes,
// parse_entry, entry_value, scan_control_sections, parse_type_info,
// type_info_named), MIT licence (see ./names.ts), with one change:
//
// A node whose 4 bytes after its type are 253, 254 or 255 has no property
// entries: those bytes are its group's end. The report "UNPAID TREATMENTS
// REPORT" of tests/fixtures/database/palm-grove-model-answer.accdb has two such
// nodes (an empty one of type 0, then its sort level of type 0x9F); without
// the change jetdb cannot read it as a tree and falls back to a scan that
// keeps only each control's properties from its Name on. With it, every Blob
// of the test data reads to its last byte as a tree.
//
// Pure: bytes in, values out. Nothing here throws on bad bytes; a stream that
// does not read gives what could be read and says so.

export type BlobValue =
  | { kind: "bool"; value: boolean }
  // A Yes/No stored without a value: set to the value that is not its default.
  | { kind: "notDefault" }
  | { kind: "int"; value: number }
  | { kind: "double"; value: number }
  | { kind: "guid"; value: string }
  | { kind: "text"; value: string }
  | { kind: "bytes"; bytes: Uint8Array }

export type BlobProperty = { id: number; type: number; value: BlobValue }

export type BlobNode = {
  // Access's acControlType: 100 a label, 109 a text box, 152 the detail section …
  type: number
  properties: BlobProperty[]
  children: BlobNode[]
}

export type ParsedBlob = {
  // The first byte: 0x14 or 0x15 (Access 2002 and later), 0x13 the Access 2000 format.
  version: number
  properties: BlobProperty[]
  // The whole tree, or null when the bytes did not read to the end as one.
  nodes: BlobNode[] | null
  // jetdb's list: each section followed by its controls (and their children),
  // with the type of the Blob (0 when the tree did not read).
  controls: Array<{ type: number; properties: BlobProperty[] }>
}

export const BLOB_VERSION_2000 = 0x13
// A section: detail, header and footer of the form or report, of the page, of a group.
export const SECTION_TYPES = new Set([0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e])
// The sort and group levels of a report ("BreakLevel" in SaveAsText).
export const BREAK_LEVEL_TYPE = 0x9f
// As jetdb: deeper trees are refused rather than recursed into.
export const MAX_TREE_DEPTH = 256

const GROUP_END = new Set([253, 254, 255])

function u16(data: Uint8Array, pos: number): number {
  return data[pos] | (data[pos + 1] << 8)
}

function u32(data: Uint8Array, pos: number): number {
  return (data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16)) + data[pos + 3] * 0x1000000
}

function i32(data: Uint8Array, pos: number): number {
  return data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16) | (data[pos + 3] << 24)
}

const HEX = (b: number) => b.toString(16).toUpperCase().padStart(2, "0")

/** A GUID as SaveAsText writes it: the first three groups little-endian. */
export function formatGuid(b: Uint8Array): string {
  const h = (indexes: number[]) => indexes.map((i) => HEX(b[i])).join("")
  return `{${h([3, 2, 1, 0])}-${h([5, 4])}-${h([7, 6])}-${h([8, 9])}-${h([10, 11, 12, 13, 14, 15])}}`
}

function decodeUtf16(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-16le", { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder("utf-8").decode(bytes)
  }
}

/** A little-endian integer of 1 byte (unsigned), 2 or 4 bytes (signed). */
function integerValue(bytes: Uint8Array): number | null {
  if (bytes.length === 1) return bytes[0]
  if (bytes.length === 2) return (bytes[0] | (bytes[1] << 8)) << 16 >> 16
  if (bytes.length === 4) return i32(bytes, 0)
  return null
}

/** jetdb entry_value: how a type code reads its value bytes. */
export function entryValue(type: number, bytes: Uint8Array): BlobValue {
  const raw: BlobValue = { kind: "bytes", bytes }
  switch (type) {
    case 0x01: {
      if (bytes.length === 0) return { kind: "notDefault" }
      if (bytes.length === 1) return { kind: "bool", value: bytes[0] !== 0 }
      const n = integerValue(bytes)
      return n === null ? raw : { kind: "int", value: n }
    }
    case 0x02: {
      const n = integerValue(bytes)
      return n === null || n < -32768 || n > 32767 ? raw : { kind: "int", value: n }
    }
    case 0x03:
    case 0x04: {
      const n = integerValue(bytes)
      return n === null ? raw : { kind: "int", value: n }
    }
    case 0x06:
      return bytes.length === 4
        ? { kind: "double", value: new DataView(bytes.buffer, bytes.byteOffset, 4).getFloat32(0, true) }
        : raw
    case 0x08:
      return bytes.length === 8
        ? { kind: "double", value: new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true) }
        : raw
    case 0x09:
      return bytes.length === 16 ? { kind: "guid", value: formatGuid(bytes) } : raw
    case 0x0a:
    case 0x0c:
      return { kind: "text", value: decodeUtf16(bytes) }
    default:
      return raw
  }
}

type Entry = { property: BlobProperty; next: number; end: number | null }

/**
 * The entry at `pos`, ending by `limit`: prop_id u16, type u32, B u32 (not
 * used), length u32, the value, a trailer u32 (253..255 ends the group).
 */
function parseEntry(data: Uint8Array, pos: number, limit: number): Entry | null {
  if (pos + 14 > data.length) return null
  const id = u16(data, pos)
  const type = u32(data, pos + 2)
  const length = u32(data, pos + 10)
  const start = pos + 14
  const valueEnd = start + length
  if (valueEnd + 4 > limit) return null
  const trailer = u32(data, valueEnd)
  return {
    property: { id, type, value: entryValue(type, data.subarray(start, valueEnd)) },
    next: valueEnd + 4,
    end: GROUP_END.has(trailer) ? trailer : null,
  }
}

/** The entries from `start` through the one whose trailer ends the group. */
function parseGroup(data: Uint8Array, start: number, limit: number) {
  const properties: BlobProperty[] = []
  let pos = start
  for (;;) {
    const entry = parseEntry(data, pos, limit)
    if (!entry) return { properties, next: pos, end: null as number | null }
    properties.push(entry.property)
    pos = entry.next
    if (entry.end !== null) return { properties, next: pos, end: entry.end as number | null }
  }
}

/** The nodes after a group that ended with `end`: none (253), one (254), a u16 count (255). */
function parseNodes(data: Uint8Array, cursor: { pos: number }, end: number, depth: number): BlobNode[] | null {
  let count: number
  if (end === 253) count = 0
  else if (end === 254) count = 1
  else {
    if (cursor.pos + 2 > data.length) return null
    count = u16(data, cursor.pos)
    cursor.pos += 2
  }
  const nodes: BlobNode[] = []
  for (let i = 0; i < count; i++) {
    const node = parseNode(data, cursor, depth)
    if (!node) return null
    nodes.push(node)
  }
  return nodes
}

function parseNode(data: Uint8Array, cursor: { pos: number }, depth: number): BlobNode | null {
  if (depth >= MAX_TREE_DEPTH || cursor.pos + 6 > data.length) return null
  const type = u16(data, cursor.pos)
  const marker = u32(data, cursor.pos + 2)
  let properties: BlobProperty[]
  let end: number | null
  if (GROUP_END.has(marker)) {
    // A node with no entries: its 4 bytes are the end of its (empty) group.
    properties = []
    end = marker
    cursor.pos += 6
  } else {
    const group = parseGroup(data, cursor.pos + 6, data.length)
    properties = group.properties
    end = group.end
    cursor.pos = group.next
  }
  if (end === null) return null
  const children = parseNodes(data, cursor, end, depth + 1)
  if (!children) return null
  return { type, properties, children }
}

function nameOf(properties: BlobProperty[]): string | null {
  const name = properties.find((p) => p.id === 0x14)
  return name?.value.kind === "text" ? name.value.value : null
}

/** jetdb scan_control_sections: each control found by its Name entry, read from there. */
function scanControls(data: Uint8Array, start: number): BlobProperty[][] {
  const starts: number[] = []
  let pos = start
  while (pos + 6 <= data.length) {
    if (data[pos] === 0x14 && data[pos + 1] === 0 && data[pos + 2] === 0x0a && data[pos + 3] === 0 && data[pos + 4] === 0 && data[pos + 5] === 0) {
      starts.push(pos)
      pos += 6
    } else pos += 1
  }
  const groups: BlobProperty[][] = []
  starts.forEach((s, i) => {
    const properties = parseGroup(data, s, starts[i + 1] ?? data.length).properties
    if (properties.length > 0) groups.push(properties)
  })
  return groups
}

function flatten(node: BlobNode, out: ParsedBlob["controls"]) {
  out.push({ type: node.type, properties: node.properties })
  for (const child of node.children) flatten(child, out)
}

/**
 * Reads a Blob of Access 2002 or later. An Access 2000 Blob (first byte
 * 0x13) or one too short gives no properties and no controls.
 */
export function parseBlob(data: Uint8Array): ParsedBlob {
  const version = data.length > 0 ? data[0] : 0
  if (data.length < 14 || version === BLOB_VERSION_2000) return { version, properties: [], nodes: null, controls: [] }
  const top = parseGroup(data, 14, data.length)
  let nodes: BlobNode[] | null = null
  if (top.end !== null) {
    const cursor = { pos: top.next }
    const read = parseNodes(data, cursor, top.end, 0)
    if (read && cursor.pos === data.length) nodes = read
  }
  const controls: ParsedBlob["controls"] = []
  if (nodes) {
    // The top nodes are the default controls, the sort levels and the
    // sections; jetdb keeps the sections and any node with nodes in it.
    for (const node of nodes) if (SECTION_TYPES.has(node.type) || node.children.length > 0) flatten(node, controls)
  } else {
    for (const properties of scanControls(data, top.next)) controls.push({ type: 0, properties })
  }
  return { version, properties: top.properties, nodes, controls }
}

export function blobControlName(properties: BlobProperty[]): string | null {
  return nameOf(properties)
}

// ---------------------------------------------------------------------------
// TypeInfo
// ---------------------------------------------------------------------------

export type TypeInfoControl = { name: string; typeCode: number; index: number }

const TYPEINFO_MAGIC = 0xaccdeaf7
const ACTIVEX = 0x77
const ACTIVEX_TAIL = 36
const METADATA = 0x1eff

// The code page of the database's header is not read here (mdbtools does not
// print it), so 1252 is tried first, then those of Windows, as jetdb does.
const CODE_PAGES = [1252, 874, 932, 936, 949, 950, 1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258]
const ENCODINGS: Record<number, string> = {
  874: "windows-874",
  932: "shift_jis",
  936: "gbk",
  949: "euc-kr",
  950: "big5",
}

function decoderFor(codePage: number): TextDecoder | null {
  try {
    return new TextDecoder(ENCODINGS[codePage] ?? `windows-${codePage}`)
  } catch {
    return null
  }
}

function nulTerminated(data: Uint8Array, start: number): { bytes: Uint8Array; next: number } {
  let end = start
  while (end < data.length && data[end] !== 0) end++
  return { bytes: data.subarray(start, end), next: Math.min(end + 1, data.length) }
}

/** The entries of TypeInfo, names read with `decoder`; null when the header is not TypeInfo's. */
function parseTypeInfo(data: Uint8Array, decoder: TextDecoder): TypeInfoControl[] | null {
  if (data.length < 32 || u32(data, 0) !== TYPEINFO_MAGIC) return null
  const count = u32(data, 12)
  if (count > Math.floor((data.length - 32) / 8)) return null
  const controls: TypeInfoControl[] = []
  let pos = 32
  for (let i = 0; i < count; i++) {
    if (pos + 8 > data.length) break
    const typeCode = u16(data, pos)
    const index = u32(data, pos + 4)
    const prefix = nulTerminated(data, pos + 8)
    const real = nulTerminated(data, prefix.next)
    let next = real.next
    if ((typeCode & 0xff) === ACTIVEX) next = Math.min(next + ACTIVEX_TAIL, data.length)
    pos = next
    if (typeCode === METADATA) continue
    controls.push({ name: decoder.decode(real.bytes.length ? real.bytes : prefix.bytes), typeCode, index })
  }
  return controls
}

const isAscii = (s: string) => /^[\x00-\x7f]*$/.test(s)

/**
 * TypeInfo's controls, in the code page in which the most names that are not
 * ASCII are among `blobNames` (ignoring case), as jetdb type_info_named.
 * Null when it is not a TypeInfo stream.
 */
export function readTypeInfo(data: Uint8Array, blobNames: string[]): TypeInfoControl[] | null {
  const names = new Set(blobNames.map((n) => n.toLowerCase()))
  let best: TypeInfoControl[] | null = null
  let most = -1
  for (const codePage of CODE_PAGES) {
    const decoder = decoderFor(codePage)
    if (!decoder) continue
    const controls = parseTypeInfo(data, decoder)
    if (!controls) return null
    const matched = controls.filter((c) => !isAscii(c.name) && names.has(c.name.toLowerCase())).length
    if (matched > most) {
      most = matched
      best = controls
    }
  }
  return best
}
