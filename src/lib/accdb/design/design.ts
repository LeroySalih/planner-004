// Form and report designs from the rows of MSysAccessStorage (mdb-json):
// the jetdb-style listing of each object's properties and controls
// (readRawDesign, checked against jetdb's own output in the tests), and the
// typed FormOrReportDesign DINO keeps (buildDesign).

import type {
  DesignControl,
  DesignProperties,
  DesignSection,
  DesignSortLevel,
  DesignValue,
  FormOrReportDesign,
} from "@/lib/accdb/types"

import {
  BLOB_VERSION_2000,
  BREAK_LEVEL_TYPE,
  type BlobNode,
  type BlobProperty,
  type BlobValue,
  blobControlName,
  parseBlob,
  readTypeInfo,
  SECTION_TYPES,
} from "./blob"
import { BYTES_PROPERTY_NAMES, CONTROL_TYPE_NAMES, NUMBER_PROPERTY_NAMES, TEXT_PROPERTY_NAMES } from "./names"
import { type StorageEntry, storageEntry, storedObjects } from "./storage"

// Caps: a Blob larger than this is not read; past these counts the rest is
// left out with a warning.
export const MAX_BLOB_BYTES = 16 * 1024 * 1024
export const MAX_OBJECTS_PER_KIND = 100
export const MAX_CONTROLS_PER_OBJECT = 1000

/** The name jetdb gives a property, by the kind of its value; null for an ID it does not name. */
export function propertyName(property: BlobProperty): string | null {
  switch (property.value.kind) {
    case "text":
      return TEXT_PROPERTY_NAMES.get(property.id) ?? null
    case "bytes":
    case "guid":
      return BYTES_PROPERTY_NAMES.get(property.id) ?? null
    default:
      return NUMBER_PROPERTY_NAMES.get(property.id) ?? null
  }
}

/** jetdb's label: the name, or the ID as 0x0000. */
export function propertyLabel(property: BlobProperty): string {
  return propertyName(property) ?? hex4(property.id)
}

function hex4(n: number) {
  return `0x${n.toString(16).toUpperCase().padStart(4, "0")}`
}

/** jetdb control_type_label: the known name, or the code as 0x0000. */
export function controlTypeLabel(typeCode: number): string {
  return CONTROL_TYPE_NAMES.get(typeCode) ?? hex4(typeCode)
}

export type RawControl = { name: string; typeCode: number; blobType: number; properties: BlobProperty[] }

export type RawDesign = {
  version: number
  properties: BlobProperty[]
  controls: RawControl[]
  nodes: BlobNode[] | null
  // True when the Blob held more than `maxControls` controls and the rest were left out.
  truncated: boolean
}

/**
 * The object's properties and its sections and controls as jetdb lists them
 * (`jetdb form props`): each named by its Name, typed by the control of the
 * same name in TypeInfo (ignoring case), else by its type in the Blob.
 */
export function readRawDesign(
  blob: Uint8Array,
  typeInfo: Uint8Array | null,
  maxControls: number = Number.POSITIVE_INFINITY,
): RawDesign {
  const parsed = parseBlob(blob)
  const kept = parsed.controls.length > maxControls ? parsed.controls.slice(0, maxControls) : parsed.controls
  const names = kept.map((c) => blobControlName(c.properties)).filter((n): n is string => n !== null)
  // The first TypeInfo entry of each name (ignoring case), as jetdb's find.
  const typed = new Map<string, number>()
  for (const c of typeInfo ? readTypeInfo(typeInfo, names) ?? [] : []) {
    const key = c.name.toLowerCase()
    if (!typed.has(key)) typed.set(key, c.typeCode)
  }
  const controls = kept.map((control, i) => {
    const name = blobControlName(control.properties) ?? `Control_${i}`
    return { name, typeCode: typed.get(name.toLowerCase()) ?? control.type, blobType: control.type, properties: control.properties }
  })
  return { version: parsed.version, properties: parsed.properties, controls, nodes: parsed.nodes, truncated: kept !== parsed.controls }
}

// The properties DINO keeps, by jetdb's name: what mark schemes ask about a
// form's or report's design. Everything else (GUIDs, printer bytes, picture
// bytes, datasheet settings, layout caches) is left out.
const KEPT = new Set([
  "Caption", "ControlSource", "RecordSource", "DefaultView", "OrderBy", "OrderByOn", "Filter", "FilterOnLoad",
  "FontName", "FontSize", "FontWeight", "FontItalic", "FontUnderline", "TextAlign",
  "ForeColor", "BackColor", "BackStyle", "BorderColor", "BorderWidth", "OldBorderStyle", "SpecialEffect",
  "Left", "Top", "Width", "Height", "Visible", "Picture", "SizeMode",
  "Format", "DecimalPlaces", "InputMask", "DefaultValue", "ValidationRule", "ValidationText",
  "RowSource", "RowSourceType", "SourceObject", "LinkChildFields", "LinkMasterFields",
  "OnClick", "Locked", "Enabled", "BreakLevel", "CanGrow", "CanShrink", "ForceNewPage", "KeepTogether",
  "DisplayWhen", "RecordSelectors", "NavigationButtons", "AllowAdditions", "PopUp", "Modal", "ScrollBars",
  "HyperlinkAddress",
])

function designValue(value: BlobValue): DesignValue | null {
  switch (value.kind) {
    case "bool":
      return value.value
    case "notDefault":
      return { notDefault: true }
    case "int":
    case "double":
      return value.value
    case "text":
      return value.value
    default:
      return null
  }
}

// A property of this type holds an embedded macro (jetdb macro_def.rs,
// EMBEDDED_MACRO_PROPERTY_TYPE); which event it is on is not decoded.
const EMBEDDED_MACRO_TYPE = 0x11

function keep(properties: BlobProperty[]): DesignProperties {
  const out: DesignProperties = Object.create(null)
  for (const property of properties) {
    if (property.type === EMBEDDED_MACRO_TYPE) out.EmbeddedMacro = true
    const name = propertyName(property)
    if (!name || !KEPT.has(name) || name in out) continue
    const value = designValue(property.value)
    if (value !== null) out[name] = value
  }
  return out
}

function isSectionCode(typeCode: number, blobType: number): boolean {
  if (SECTION_TYPES.has(blobType)) return true
  const high = typeCode >> 8
  return SECTION_TYPES.has(typeCode & 0xff) && (high === 0x18 || high === 0x19 || high === 0x1f)
}

const PAPER_SIZES: Record<number, string> = { 1: "Letter", 5: "Legal", 8: "A3", 9: "A4", 11: "A5" }
// DEVMODE dmFields bits.
const DM_ORIENTATION = 0x1
const DM_PAPERSIZE = 0x2
const DEVMODEA_SIZE = 156

function bytesOf(properties: BlobProperty[], name: string): Uint8Array | null {
  const property = properties.find((p) => p.value.kind === "bytes" && propertyName(p) === name)
  return property?.value.kind === "bytes" ? property.value.bytes : null
}

/**
 * Orientation and paper from PrtDevMode (a Windows DEVMODEA: dmSize at 36,
 * dmFields at 40, dmOrientation at 44, dmPaperSize at 46), margins from
 * PrtMip (left, top, right, bottom margins in twips, the first four Longs).
 */
function pageOf(properties: BlobProperty[]): FormOrReportDesign["page"] {
  const devMode = bytesOf(properties, "PrtDevMode")
  const mip = bytesOf(properties, "PrtMip")
  if (!devMode && !mip) return null
  let orientation: "portrait" | "landscape" | null = null
  let paperSize: string | null = null
  if (devMode && devMode.length >= 48) {
    const view = new DataView(devMode.buffer, devMode.byteOffset, devMode.length)
    if (view.getUint16(36, true) === DEVMODEA_SIZE) {
      const fields = view.getUint32(40, true)
      const o = view.getInt16(44, true)
      const paper = view.getInt16(46, true)
      if (fields & DM_ORIENTATION) orientation = o === 2 ? "landscape" : o === 1 ? "portrait" : null
      if (fields & DM_PAPERSIZE) paperSize = PAPER_SIZES[paper] ?? `paper size ${paper}`
    }
  }
  let margins: NonNullable<FormOrReportDesign["page"]>["margins"] = null
  if (mip && mip.length >= 16) {
    const view = new DataView(mip.buffer, mip.byteOffset, mip.length)
    margins = { left: view.getInt32(0, true), top: view.getInt32(4, true), right: view.getInt32(8, true), bottom: view.getInt32(12, true) }
  }
  return { orientation, paperSize, margins }
}

// SortOrder: on a sort level, the one Yes/No Access stores without a value
// when the order is descending. Shown by one sample only, the Palm Grove
// model answer, whose report must sort by COST descending: its one level
// holds 0x00AE (no value) and ControlSource "COST", and it has no group
// header or footer. 0x00AE in any other form makes the order "not read".
const SORT_ORDER_DESCENDING = 0x00ae
const CONTROL_SOURCE = 0x001b

function sortLevelOf(node: BlobNode): DesignSortLevel {
  let controlSource: string | null = null
  let descending: boolean | null = false
  const unread: string[] = []
  for (const p of node.properties) {
    if (p.id === CONTROL_SOURCE && p.value.kind === "text") controlSource = p.value.value
    else if (p.id === SORT_ORDER_DESCENDING) {
      // Seen only stored without a value; any other form is not understood.
      descending = p.value.kind === "notDefault" ? true : null
    } else unread.push(hex4(p.id))
  }
  return { controlSource, descending, unread }
}

function control(raw: RawControl, parent: string | null): DesignControl {
  return {
    name: raw.name,
    type: controlTypeLabel(raw.typeCode),
    typeCode: raw.typeCode,
    blobType: raw.blobType,
    parent,
    properties: keep(raw.properties),
  }
}

const notRead = (warning: string): FormOrReportDesign => ({
  status: "not-read",
  properties: {},
  sections: [],
  controlDefaults: {},
  sortLevels: null,
  page: null,
  warnings: [warning],
})

/** The typed design of one form or report. Never throws. */
export function buildDesign(
  kind: "form" | "report",
  name: string,
  blob: Uint8Array | null,
  typeInfo: Uint8Array | null,
): FormOrReportDesign {
  const what = `${kind === "form" ? "Form" : "Report"} ${name}`
  if (!blob || blob.length === 0) return notRead(`${what}: its design is not stored where DINO can read it.`)
  if (blob.length > MAX_BLOB_BYTES) return notRead(`${what}: its design is too large for DINO to read.`)
  if (blob[0] === BLOB_VERSION_2000) {
    return notRead(`${what}: its design is saved in the Access 2000 format, which DINO does not read.`)
  }
  let raw: RawDesign
  try {
    raw = readRawDesign(blob, typeInfo, MAX_CONTROLS_PER_OBJECT)
  } catch {
    return notRead(`${what}: its design could not be read.`)
  }
  if (raw.properties.length === 0 && raw.controls.length === 0) return notRead(`${what}: its design could not be read.`)

  const warnings: string[] = []
  const controls = raw.controls
  if (raw.truncated) warnings.push(`${what}: only its first ${MAX_CONTROLS_PER_OBJECT} controls are read.`)

  const sections: DesignSection[] = []
  const controlDefaults: Record<string, DesignProperties> = {}
  let sortLevels: DesignSortLevel[] | null = null

  if (raw.nodes) {
    // Walk the tree for parents; the raw list is in the same order.
    let i = 0
    const take = () => controls[i++]
    const walk = (node: BlobNode, parent: string | null, section: DesignSection) => {
      for (const child of node.children) {
        const rawChild = take()
        if (!rawChild) return
        section.controls.push(control(rawChild, parent))
        walk(child, rawChild.name, section)
      }
    }
    sortLevels = []
    for (const node of raw.nodes) {
      if (node.type === BREAK_LEVEL_TYPE) {
        sortLevels.push(sortLevelOf(node))
        continue
      }
      if (SECTION_TYPES.has(node.type) || node.children.length > 0) {
        const rawSection = take()
        if (!rawSection) break
        const section: DesignSection = { ...control(rawSection, null), controls: [] }
        sections.push(section)
        walk(node, null, section)
        continue
      }
      if (node.properties.length > 0 && blobControlName(node.properties) === null) {
        const key = `0x${node.type.toString(16)}`
        if (!(key in controlDefaults)) controlDefaults[key] = keep(node.properties)
      }
    }
    if (kind === "form") sortLevels = null
  } else {
    warnings.push(
      `${what}: its design could only be read in part: each control's settings stored before its name (position, size, fonts) and the report's sort levels are not read.`,
    )
    let current: DesignSection | null = null
    for (const rawControl of controls) {
      if (isSectionCode(rawControl.typeCode, rawControl.blobType)) {
        current = { ...control(rawControl, null), controls: [] }
        sections.push(current)
      } else if (current) {
        current.controls.push(control(rawControl, null))
      }
    }
  }

  return {
    status: raw.nodes ? "read" : "partly-read",
    properties: keep(raw.properties),
    sections,
    controlDefaults,
    sortLevels,
    page: pageOf(raw.properties),
    warnings,
  }
}

export type DesignsRead = {
  forms: Map<string, FormOrReportDesign>
  reports: Map<string, FormOrReportDesign>
  warnings: string[]
}

/**
 * Every form's and report's design from mdb-json's rows of
 * MSysAccessStorage, keyed by name. A part that cannot be read is a warning.
 */
export function readDesigns(rows: Array<Record<string, unknown>>): DesignsRead {
  const entries = rows.map(storageEntry).filter((e): e is StorageEntry => e !== null)
  const warnings: string[] = []
  const read = (folder: "Forms" | "Reports", kind: "form" | "report") => {
    const designs = new Map<string, FormOrReportDesign>()
    const objects = storedObjects(entries, folder)
    if (objects === null) return designs
    if (objects.length > MAX_OBJECTS_PER_KIND) {
      warnings.push(`Only the first ${MAX_OBJECTS_PER_KIND} ${kind}s' designs are read.`)
    }
    for (const object of objects.slice(0, MAX_OBJECTS_PER_KIND)) {
      designs.set(object.name, buildDesign(kind, object.name, object.blob, object.typeInfo))
    }
    return designs
  }
  return { forms: read("Forms", "form"), reports: read("Reports", "report"), warnings }
}
