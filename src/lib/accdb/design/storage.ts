// The MSysAccessStorage tree, from the rows mdb-json prints for it: where
// Access keeps the Blob and TypeInfo of each form and report. A port of
// jetdb 0.4.0's storage.rs (find_root_id, find_top_folder, find_dir_data,
// parse_dir_data, object_stream), MIT licence (see ./names.ts).
//
// Tree: the root (the row that is its own parent, else Id 1) holds storages
// "Forms" and "Reports". Each holds a stream whose name ends with "DirData"
// mapping each object's name to a storage number, and the storage of that
// number holds the object's "Blob" and "TypeInfo".

export type StorageEntry = {
  id: number
  parentId: number
  name: string
  // 1 a storage (folder), 2 a stream.
  type: number
  data: Uint8Array | null
}

/** One mdb-json row of MSysAccessStorage; a row without an Id, ParentId, Name or Type is left out. */
export function storageEntry(row: Record<string, unknown>): StorageEntry | null {
  const { Id: id, ParentId: parentId, Name: name, Type: type, Lv: lv } = row
  if (typeof id !== "number" || typeof parentId !== "number" || typeof name !== "string" || typeof type !== "number") return null
  const base64 = lv && typeof lv === "object" ? (lv as { $binary?: unknown }).$binary : undefined
  return { id, parentId, name, type, data: typeof base64 === "string" ? Buffer.from(base64, "base64") : null }
}

const isStorage = (entry: StorageEntry) => entry.type === 1

function rootId(entries: StorageEntry[]): number {
  return entries.find((e) => e.parentId === e.id && isStorage(e))?.id ?? 1
}

function childStorage(entries: StorageEntry[], parentId: number, name: string) {
  return entries.find((e) => e.parentId === parentId && e.name === name && isStorage(e)) ?? null
}

function childStream(entries: StorageEntry[], parentId: number, name: string) {
  return entries.find((e) => e.parentId === parentId && e.name === name && !isStorage(e)) ?? null
}

export type DirDataEntry = { name: string; storage: string }

/**
 * DirData: 4 zero bytes, then per object 0x04, a length byte, the name in
 * UTF-16LE, the storage number (u16) and 00 00. The length can be short when
 * a character's low byte is 0 (U+4E00 is 00 4E); then the entry runs to the
 * next u16-aligned 00 00 after it. Null for a name that is not UTF-16.
 */
export function parseDirData(data: Uint8Array): DirDataEntry[] | null {
  const entries: DirDataEntry[] = []
  if (data.length < 4) return entries
  let pos = 4
  for (;;) {
    if (pos + 1 >= data.length || data[pos] !== 0x04) break
    const declared = data[pos + 1]
    const start = pos + 2
    if (declared < 4 || start + declared > data.length) break
    let end: number | null = start + declared
    if (!(data[end - 2] === 0 && data[end - 1] === 0)) {
      let scan = end
      end = null
      while (scan + 1 < data.length) {
        if (data[scan] === 0 && data[scan + 1] === 0) {
          end = scan + 2
          break
        }
        scan += 2
      }
    }
    if (end === null) break
    if (end >= start + 4 && end - 4 > start) {
      const nameBytes = data.subarray(start, end - 4)
      let name: string
      try {
        name = new TextDecoder("utf-16le", { fatal: true }).decode(nameBytes)
      } catch {
        return null
      }
      entries.push({ name, storage: String(data[end - 4] | (data[end - 3] << 8)) })
    }
    pos = end
  }
  return entries
}

export type StoredObject = {
  name: string
  blob: Uint8Array | null
  typeInfo: Uint8Array | null
}

/**
 * The objects of the "Forms" or "Reports" folder, as its DirData lists them
 * (the first entry of a name repeated), with their Blob and TypeInfo. Null
 * when the folder or its DirData is missing or unreadable.
 */
export function storedObjects(entries: StorageEntry[], folder: "Forms" | "Reports"): StoredObject[] | null {
  const top = childStorage(entries, rootId(entries), folder)
  if (!top) return null
  const dir = entries.find((e) => e.parentId === top.id && !isStorage(e) && e.name.endsWith("DirData"))
  if (!dir?.data) return null
  const mapping = parseDirData(dir.data)
  if (!mapping) return null
  const seen = new Set<string>()
  const objects: StoredObject[] = []
  for (const { name, storage } of mapping) {
    if (seen.has(name)) continue
    seen.add(name)
    const object = childStorage(entries, top.id, storage)
    objects.push({
      name,
      blob: object ? childStream(entries, object.id, "Blob")?.data ?? null : null,
      typeInfo: object ? childStream(entries, object.id, "TypeInfo")?.data ?? null : null,
    })
  }
  return objects
}
