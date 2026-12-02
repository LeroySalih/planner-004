// A form's or report's design in plain English for the marker: record
// source, view, sort, page, then each section and one line per control.
// Facts only, as stored in the file. Pure (no Node APIs), so describe.ts can
// run anywhere.
//
// Access stores a property only when it is not Access's default. A value not
// stored is given with a marker:
//   "~": the object's own default for that kind of control (the default
//     control blocks at the top of its Blob), which Access's Database
//     Documenter confirms controls take;
//   "*": Access's default, where the Documenter's output for a model answer
//     showed that value for controls that store nothing (ACCESS_DEFAULTS);
//   "not set (Access default)": anything else. DINO never guesses it.

import type { DatabaseFormOrReport, DesignControl, DesignProperties, DesignValue, FormOrReportDesign } from "@/lib/accdb/types"

/** At most this many characters per form or report; the rest of its controls are left out. */
export const DESIGN_TEXT_MAX_CHARS = 10_000

export const LABEL = 0x64
export const RECTANGLE = 0x65
export const LINE = 0x66
export const IMAGE = 0x67
export const BUTTON = 0x68
export const OPTION_BUTTON = 0x69
export const CHECK_BOX = 0x6a
export const TEXT_BOX = 0x6d
export const LIST_BOX = 0x6e
export const COMBO_BOX = 0x6f
export const SUBFORM = 0x70
export const TOGGLE = 0x7a
export const EMPTY_CELL = 0x7f

const KIND_NAMES: Record<number, string> = {
  [LABEL]: "Label",
  [RECTANGLE]: "Rectangle",
  [LINE]: "Line",
  [IMAGE]: "Image",
  [BUTTON]: "Command button",
  [OPTION_BUTTON]: "Option button",
  [CHECK_BOX]: "Check box",
  0x6b: "Option group",
  0x6c: "Bound object frame",
  [TEXT_BOX]: "Text box",
  [LIST_BOX]: "List box",
  [COMBO_BOX]: "Combo box",
  [SUBFORM]: "Subform/subreport",
  0x72: "Object frame",
  0x76: "Page break",
  0x77: "ActiveX control",
  [TOGGLE]: "Toggle button",
  0x7b: "Tab control",
  0x7c: "Tab page",
  [EMPTY_CELL]: "Empty layout cell",
}

export const SECTION_NAMES: Record<number, [string, string]> = {
  0x98: ["Detail", "Detail"],
  0x99: ["Form Header", "Report Header"],
  0x9a: ["Form Footer", "Report Footer"],
  0x9b: ["Page Header", "Page Header"],
  0x9c: ["Page Footer", "Page Footer"],
  0x9d: ["Group Header", "Group Header"],
  0x9e: ["Group Footer", "Group Footer"],
}

// Access's defaults for a property a control does not store, by control
// kind, each confirmed by Access's Database Documenter on the Gulf Star
// model answer (a control storing nothing, whose form's default block has
// nothing either, listed with this value). Nothing else is assumed.
export const ACCESS_DEFAULTS: Record<string, DesignProperties> = {
  [LABEL]: { Left: 0, FontWeight: 400, FontItalic: false, FontUnderline: false, TextAlign: 0, BackColor: 16777215, OldBorderStyle: 0, BorderWidth: 0, Visible: true },
  [TEXT_BOX]: { Left: 0, FontWeight: 400, FontItalic: false, FontUnderline: false, TextAlign: 0, BackColor: 16777215, BackStyle: 1, OldBorderStyle: 1, BorderWidth: 0, Visible: true },
  [COMBO_BOX]: { FontWeight: 400, FontItalic: false, FontUnderline: false, TextAlign: 0, BackColor: 16777215, BackStyle: 1, OldBorderStyle: 1, BorderWidth: 0, Visible: true },
  [IMAGE]: { Left: 0, BackColor: 16777215, BackStyle: 1, BorderWidth: 0, Visible: true },
  [BUTTON]: { FontItalic: false, FontUnderline: false, BackStyle: 1, OldBorderStyle: 1, BorderWidth: 0, Visible: true },
  [CHECK_BOX]: { OldBorderStyle: 1, BorderWidth: 0, Visible: true },
  section: { BackColor: 16777215, Visible: true },
  // A form that stores no DefaultView is a continuous form; a report opens in Report View.
  form: { DefaultView: 1, OrderByOn: false },
  report: { DefaultView: 1, OrderByOn: false },
}

const TEXT_KINDS = new Set([LABEL, TEXT_BOX, COMBO_BOX, LIST_BOX, BUTTON, TOGGLE])
export const BOUND_KINDS = new Set([TEXT_BOX, COMBO_BOX, LIST_BOX, CHECK_BOX, OPTION_BUTTON, TOGGLE, 0x6b, 0x6c])

const SERIF = new Set([
  "times new roman", "georgia", "cambria", "garamond", "book antiqua", "bookman old style", "century", "century schoolbook",
  "palatino linotype", "baskerville old face", "bodoni mt", "rockwell", "courier new", "constantia", "perpetua",
  "goudy old style", "californian fb", "high tower text", "sylfaen", "lucida bright", "bell mt", "calisto mt",
])
const SANS_SERIF = new Set([
  "calibri", "calibri light", "arial", "arial black", "arial narrow", "verdana", "tahoma", "segoe ui", "segoe ui light",
  "aptos", "aptos display", "century gothic", "gill sans mt", "trebuchet ms", "franklin gothic book", "franklin gothic medium",
  "candara", "corbel", "lucida sans", "lucida sans unicode", "helvetica", "microsoft sans serif", "comic sans ms", "leelawadee ui",
])

/** "serif" or "sans serif" for a font DINO knows, else null. */
export function fontFamilyClass(name: string): "serif" | "sans serif" | null {
  const key = name.trim().toLowerCase()
  if (SERIF.has(key)) return "serif"
  if (SANS_SERIF.has(key)) return "sans serif"
  return null
}

function fontClass(name: string): string {
  const family = fontFamilyClass(name)
  return family ? ` (${family})` : ""
}

type Resolved = { value: DesignValue; note: string } | null

// Markers after a value that is not stored on the control itself.
const ACCESS_DEFAULT = "*"
const OWN_DEFAULT = "~"
const NOT_SET = "not set (Access default)"

/** The control's kind: its Blob type (0x64 a label …), else the low byte of its type code. */
export function kindOf(control: DesignControl): number {
  return control.blobType || control.typeCode & 0xff
}

function cm(twips: number): string {
  return (Math.round((twips / 567) * 10) / 10).toFixed(1)
}

// Lightness (HSL, 0..1) below which a colour is "dark" and above which "pale".
export const DARK_LIGHTNESS = 0.35
export const PALE_LIGHTNESS = 0.8

export type ColourInfo = { hex: string; lightness: number; name: "white" | "black" | "dark" | "pale" | "medium" }

/** An Access colour (a Long, 0x00BBGGRR) as #RRGGBB with its rough class; null for a system or theme colour. */
export function colourInfo(value: number): ColourInfo | null {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffff) return null
  const r = value & 0xff
  const g = (value >> 8) & 0xff
  const b = (value >> 16) & 0xff
  const hex = `#${[r, g, b].map((n) => n.toString(16).toUpperCase().padStart(2, "0")).join("")}`
  const lightness = (Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255
  const name = value === 0xffffff ? "white" : value === 0 ? "black" : lightness < DARK_LIGHTNESS ? "dark" : lightness > PALE_LIGHTNESS ? "pale" : "medium"
  return { hex, lightness, name }
}

/** An Access colour (a Long, 0x00BBGGRR) as #RRGGBB, with a rough lightness. */
export function colourText(value: DesignValue): string {
  if (typeof value !== "number" || !Number.isInteger(value)) return String(value)
  const info = colourInfo(value)
  if (!info) return `a Windows system or theme colour (${value}), not read`
  return `${info.hex} ${info.name}`
}

export function yes(value: DesignValue, defaultValue: boolean): boolean {
  if (typeof value === "object") return !defaultValue
  if (typeof value === "number") return value !== 0
  return value === true
}

export const TEXT_ALIGN = ["General", "Left", "Center", "Right", "Distribute"]
export const BORDER_STYLES = ["Transparent", "Solid", "Dashes", "Short dashes", "Dots", "Sparse dots", "Dash dot", "Dash dot dot", "Double solid"]
export const FORM_VIEWS = ["Single Form", "Continuous Forms", "Datasheet", "PivotTable", "PivotChart", "Split Form"]
export const REPORT_VIEWS = ["Print Preview", "Report View"]
const SIZE_MODES: Record<number, string> = { 0: "Clip", 1: "Stretch", 3: "Zoom" }

function weightName(n: number): string {
  return n >= 900 ? "heavy" : n >= 800 ? "extra bold" : n >= 700 ? "bold" : n >= 600 ? "semi-bold" : n >= 500 ? "medium" : n >= 400 ? "normal" : "light"
}

function enumText(list: string[] | Record<number, string>, value: DesignValue): string {
  if (typeof value !== "number") return String(value)
  return (list as Record<number, string>)[value] ?? `value ${value}`
}

/** A control's own value, else its object's default for its kind, else a confirmed Access default. */
export function resolver(defaults: Record<string, DesignProperties>) {
  return (control: DesignControl, name: string, defaultsKey?: string): Resolved => {
    if (name in control.properties) return { value: control.properties[name], note: "" }
    const kind = kindOf(control)
    const block = defaults[`0x${kind.toString(16)}`]
    if (block && name in block) return { value: block[name], note: OWN_DEFAULT }
    const access = ACCESS_DEFAULTS[defaultsKey ?? String(kind)]
    if (access && name in access) return { value: access[name], note: ACCESS_DEFAULT }
    return null
  }
}

function quote(text: string) {
  return `"${text}"`
}

function controlLine(control: DesignControl, resolve: ReturnType<typeof resolver>, parentKind: number | null): string {
  const kind = kindOf(control)
  const p = control.properties
  const parts: string[] = []
  const show = (name: string, format: (v: DesignValue) => string) => {
    const r = resolve(control, name)
    return r ? `${format(r.value)}${r.note}` : NOT_SET
  }

  if (typeof p.Caption === "string") parts.push(`caption ${quote(p.Caption)}`)
  else if (kind === LABEL || kind === BUTTON) parts.push("no caption")
  if (BOUND_KINDS.has(kind)) parts.push(typeof p.ControlSource === "string" ? `control source ${quote(p.ControlSource)}` : "unbound (no control source)")
  if ((kind === COMBO_BOX || kind === LIST_BOX) && typeof p.RowSource === "string") {
    parts.push(`row source ${p.RowSource}${typeof p.RowSourceType === "string" ? ` (${p.RowSourceType})` : ""}`)
  }
  if (typeof p.Picture === "string") parts.push(`picture ${quote(p.Picture)}`)
  else if (kind === IMAGE) parts.push("picture name not stored")
  if (typeof p.SourceObject === "string") parts.push(`source object ${quote(p.SourceObject)}`)
  if (typeof p.Format === "string") parts.push(`format ${quote(p.Format)}`)

  const length = (v: DesignValue) => (typeof v === "number" ? cm(v) : String(v))
  parts.push(`left ${show("Left", length)} top ${show("Top", length)} width ${show("Width", length)} height ${show("Height", length)}`)

  if (TEXT_KINDS.has(kind)) {
    const font = resolve(control, "FontName")
    const size = resolve(control, "FontSize")
    const fontText = font ? `${String(font.value)}${font.note}${fontClass(String(font.value))}` : `font ${NOT_SET}`
    const sizeText = size ? `${String(size.value)} pt${size.note}` : `size ${NOT_SET}`
    const weight = resolve(control, "FontWeight")
    const italic = resolve(control, "FontItalic")
    const underline = resolve(control, "FontUnderline")
    const style: string[] = []
    style.push(weight ? `${weightName(typeof weight.value === "number" ? weight.value : 400)}${weight.note}` : `weight ${NOT_SET}`)
    style.push(italic ? `${yes(italic.value, false) ? "italic" : "not italic"}${italic.note}` : `italic ${NOT_SET}`)
    style.push(underline ? `${yes(underline.value, false) ? "underlined" : "not underlined"}${underline.note}` : `underline ${NOT_SET}`)
    parts.push(`${fontText} ${sizeText} ${style.join(" ")}`)
    parts.push(`align ${show("TextAlign", (v) => enumText(TEXT_ALIGN, v))}`)
    parts.push(`text ${show("ForeColor", colourText)}`)
  }
  if (kind !== LINE && kind !== EMPTY_CELL && kind !== CHECK_BOX) {
    const backStyle = resolve(control, "BackStyle")
    if (backStyle && backStyle.value === 0) parts.push(`back Transparent${backStyle.note}`)
    else {
      const style = backStyle ? `${backStyle.value === 1 ? "Normal" : `style ${String(backStyle.value)}`}${backStyle.note}` : `style ${NOT_SET}`
      parts.push(`back ${style} ${show("BackColor", colourText)}`)
    }
  }
  const border = resolve(control, "OldBorderStyle")
  if (border && border.value === 0) parts.push(`border Transparent${border.note}`)
  else {
    const style = border ? `${enumText(BORDER_STYLES, border.value)}${border.note}` : `style ${NOT_SET}`
    const width = show("BorderWidth", (v) => (v === 0 ? "Hairline" : typeof v === "number" ? `${v} pt` : String(v)))
    parts.push(`border ${style} ${width}${"BorderColor" in p ? ` ${colourText(p.BorderColor)}` : ""}`)
  }
  if (kind === IMAGE && "SizeMode" in p) parts.push(`size mode ${enumText(SIZE_MODES, p.SizeMode)}`)
  if (typeof p.OnClick === "string") parts.push(`On Click ${quote(p.OnClick)}`)
  if (p.EmbeddedMacro === true) parts.push("an embedded macro is stored on one of its events (which event, and its actions, are not read)")
  else if (kind === BUTTON && typeof p.OnClick !== "string") parts.push("no event action stored")
  const visible = resolve(control, "Visible")
  if (visible && !yes(visible.value, true)) parts.push(`HIDDEN (Visible No)${visible.note}`)
  else if (!visible) parts.push(`visible ${NOT_SET}`)

  const name = KIND_NAMES[kind] ?? `Control (type ${control.type})`
  const where = control.parent ? (kind === LABEL && parentKind !== null && BOUND_KINDS.has(parentKind) ? ` (label of ${quote(control.parent)})` : ` (in ${quote(control.parent)})`) : ""
  return `    ${name} ${quote(control.name)}${where}: ${parts.join("; ")}`
}

function sortText(design: FormOrReportDesign, kind: "form" | "report"): string[] {
  const lines: string[] = []
  const p = design.properties
  const orderBy = typeof p.OrderBy === "string" ? p.OrderBy : null
  const on = "OrderByOn" in p ? yes(p.OrderByOn, false) : false
  lines.push(`  Saved sort (Order By property): ${orderBy ? `${orderBy} (Order By On ${on ? "Yes" : `No${"OrderByOn" in p ? "" : ACCESS_DEFAULT}`})` : "none"}`)
  lines.push(`  Saved filter: ${typeof p.Filter === "string" ? p.Filter : "none"}`)
  if (kind === "report") {
    if (design.sortLevels === null) lines.push("  Sorting and grouping (Group, Sort and Total): not read")
    else if (design.sortLevels.length === 0) {
      lines.push("  Sorting and grouping (Group, Sort and Total): none stored, so the records come in the order of the record source")
    } else {
      lines.push(
        "  Sorting and grouping (Group, Sort and Total), read from the file, in order (DINO reads the order from a descending flag confirmed on one sample file; group headers and footers are matched to levels by DINO and not yet confirmed on a real grouped report, so check grouping in a screenshot):",
      )
      design.sortLevels.forEach((level, i) => {
        const groups = design.sections
          .filter((s) => isGroupSection(s) && groupLevel(s) === i)
          .map((s) => (s.blobType === 0x9d ? "group header" : "group footer"))
        const field = level.controlSource ? level.controlSource : "(no field stored)"
        const order = level.descending === true
          ? "descending (descending flag stored)"
          : level.descending === false
            ? "ascending (no descending flag stored)"
            : "sort order not read"
        const extra = level.unread.length ? `; other settings stored but not read (${level.unread.join(", ")})` : ""
        lines.push(`    ${i + 1}. ${field}, ${order}${groups.length ? `, with a ${groups.join(" and ")} (unconfirmed)` : ", no group header or footer section found"}${extra}`)
      })
    }
  }
  return lines
}

function isGroupSection(section: DesignControl) {
  return section.blobType === 0x9d || section.blobType === 0x9e
}

/**
 * The sort level (0-based) a group header or footer belongs to: its
 * BreakLevel, or 0 when none is stored (Access stores only values that are
 * not its default, and 0 is the first level).
 */
function groupLevel(section: DesignControl): number {
  return typeof section.properties.BreakLevel === "number" ? section.properties.BreakLevel : 0
}

/** The title line and the lines of one form's or report's design. */
export function describeFormOrReport(kind: "form" | "report", object: DatabaseFormOrReport): { title: string; lines: string[] } {
  const title = `${kind === "form" ? "FORM" : "REPORT"} ${quote(object.name)}`
  const design = object.design
  if (!design) {
    return { title: `${title}: design not read`, lines: ["  Its design is not stored where DINO can read it; judge it from screenshots."] }
  }
  if (design.status === "not-read") {
    return { title: `${title}: design not read`, lines: [...design.warnings.map((w) => `  ${w}`), "  Judge its design from screenshots."] }
  }
  const resolve = resolver(design.controlDefaults)
  const p = design.properties
  const lines: string[] = []
  if (design.status === "partly-read") lines.push(...design.warnings.map((w) => `  ${w}`))
  lines.push(
    `  (Read from the file, exact. Left, top, width, height in cm from the top left of the section. A value with ${ACCESS_DEFAULT} is not stored, so it is Access's default; with ${OWN_DEFAULT}, the ${kind}'s own default for that kind of control; "${NOT_SET}": not stored and not known. Text style: weight, italic, underline. Controls are visible unless HIDDEN.)`,
  )
  lines.push(`  Record source: ${typeof p.RecordSource === "string" ? p.RecordSource : "none (unbound)"}`)
  const view = "DefaultView" in p ? { value: p.DefaultView, note: "" } : { value: ACCESS_DEFAULTS[kind].DefaultView, note: ACCESS_DEFAULT }
  lines.push(`  Default view: ${enumText(kind === "form" ? FORM_VIEWS : REPORT_VIEWS, view.value)}${view.note}`)
  if (typeof p.Caption === "string") lines.push(`  Caption (title bar): ${quote(p.Caption)}`)
  if (typeof p.Width === "number") lines.push(`  ${kind === "form" ? "Form" : "Report"} width: ${cm(p.Width)} cm`)
  if (design.page) {
    const page = design.page
    const m = page.margins
    lines.push(
      `  Page (printer settings stored with the ${kind}): ${page.paperSize ?? "paper size not stored"}, ${page.orientation ?? "orientation not stored"}${
        m ? `; margins left ${cm(m.left)}, top ${cm(m.top)}, right ${cm(m.right)}, bottom ${cm(m.bottom)} cm` : ""
      }`,
    )
  }
  lines.push(...sortText(design, kind))
  if (p.EmbeddedMacro === true) lines.push(`  An embedded macro is stored on one of the ${kind}'s own events (which event, and its actions, are not read).`)

  const sectionNameOf = (blobType: number, name: string) => {
    const known = SECTION_NAMES[blobType]
    return known ? known[kind === "form" ? 0 : 1] : name
  }
  for (const section of design.sections) {
    const s = section.properties
    const label = sectionNameOf(section.blobType || (section.typeCode & 0xff), section.name)
    const parts = [`height ${typeof s.Height === "number" ? `${cm(s.Height)} cm` : NOT_SET}`]
    const back = resolve(section, "BackColor", "section")
    parts.push(`back colour ${back ? `${colourText(back.value)}${back.note}` : NOT_SET}`)
    const visible = resolve(section, "Visible", "section")
    if (visible && !yes(visible.value, true)) parts.push("HIDDEN (Visible No)")
    if (isGroupSection(section)) {
      parts.push(`for sort level ${groupLevel(section) + 1}${typeof s.BreakLevel === "number" ? "" : " (no level stored, so taken as the first; unconfirmed)"}`)
    }
    if ("ForceNewPage" in s && typeof s.ForceNewPage === "number" && s.ForceNewPage !== 0) parts.push(`force new page ${s.ForceNewPage}`)
    lines.push(`  SECTION ${label} (${quote(section.name)}): ${parts.join("; ")}`)
    const shown = section.controls.filter((c) => kindOf(c) !== EMPTY_CELL)
    const empty = section.controls.length - shown.length
    if (shown.length === 0) lines.push(section.controls.length === 0 ? "    no controls" : "    no controls but empty layout cells")
    const kinds = new Map(section.controls.map((c) => [c.name, kindOf(c)]))
    for (const control of shown) lines.push(controlLine(control, resolve, control.parent ? (kinds.get(control.parent) ?? null) : null))
    if (empty > 0) lines.push(`    (${empty} empty layout ${empty === 1 ? "cell" : "cells"}, not listed)`)
  }
  if (design.sections.length === 0) lines.push("  No sections were read.")
  return { title, lines: capLines(title, lines) }
}

function capLines(title: string, lines: string[]): string[] {
  let used = title.length
  for (let i = 0; i < lines.length; i++) {
    used += lines[i].length + 1
    if (used > DESIGN_TEXT_MAX_CHARS) {
      const left = lines.length - i
      return [...lines.slice(0, i), `  (${left} more ${left === 1 ? "line" : "lines"} of this design not shown: DINO's limit for one form or report.)`]
    }
  }
  return lines
}

/** One line for the list of forms and reports. */
export function designSummary(kind: "form" | "report", object: DatabaseFormOrReport): string {
  const based = object.baseTables ? `based on ${object.baseTables.join(", ")}` : "its base tables are not recorded where DINO can read them"
  const design = object.design
  if (!design || design.status === "not-read") return `${object.name} (${based}; design not read)`
  const controls = design.sections.reduce((n, s) => n + s.controls.filter((c) => kindOf(c) !== EMPTY_CELL).length, 0)
  const source = typeof design.properties.RecordSource === "string" ? `record source ${design.properties.RecordSource}` : "no record source"
  return `${object.name} (${based}; ${source}; ${design.sections.length} sections, ${controls} controls${design.status === "partly-read" ? "; design read in part" : ""})`
}
