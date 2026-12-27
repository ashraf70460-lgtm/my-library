// Reliability tools: automatic verified snapshots of all records, error log, integrity check,
// import history and split full backups that fit in a tablet's memory.
import type JSZipT from 'jszip';
const loadZip = async () => (await import('jszip')).default;
import { useStore } from '../store';
import { RECORD_KINDS, get, put, del, hasFile, allKeys, loadFile, loadCover, storageEstimate, isPersisted } from './storage';
import { exportJson } from './backup';
import { lsGet, lsSet } from './storage';

// ---------- Error log (kept on this device, newest first) ----------
export interface LogEntry { at: number; msg: string; where?: string }
const ERR_KEY = 'ml-errors';
export function getErrors(): LogEntry[] { return lsGet<LogEntry[]>(ERR_KEY, []); }
export function clearErrors() { lsSet(ERR_KEY, []); }
export function logError(msg: string, where?: string) {
  const list = getErrors();
  if (list[0]?.msg === msg && Date.now() - list[0].at < 5000) return; // same error repeating
  list.unshift({ at: Date.now(), msg: msg.slice(0, 600), where });
  lsSet(ERR_KEY, list.slice(0, 150));
}
let installed = false;
export function installErrorLog() {
  if (installed) return; installed = true;
  window.addEventListener('error', (e) => logError(String(e.message || e.error), e.filename ? `${e.filename.split('/').pop()}:${e.lineno}` : undefined));
  window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => logError(String((e.reason as any)?.message || e.reason), 'promise'));
  const orig = console.error.bind(console);
  console.error = (...a: any[]) => { try { logError(a.map((x) => (x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x)?.slice(0, 200))).join(' '), 'console'); } catch { /* */ } orig(...a); };
}

// ---------- Automatic snapshots of all records (verified, last 7 kept) ----------
export interface SnapMeta { id: string; at: number; bytes: number; counts: Record<string, number>; verified: boolean }
const SNAP_LIST = 'snapshots';
/** All records as one JSON text (same content as exportJson), written in small steps so the screen never freezes on a big library. */
async function recordsJson(): Promise<{ json: string; counts: Record<string, number> }> {
  const s = useStore.getState() as any; // records are never changed in place, so this stays one consistent moment
  const parts: string[] = [JSON.stringify({ app: 'my-library', version: 1, exportedAt: new Date().toISOString(), settings: { ...s.settings, telegram: { ...s.settings.telegram, token: '' } } }).slice(0, -1)];
  const counts: Record<string, number> = {};
  for (const k of RECORD_KINDS) {
    const list = Object.values(s[k] as Record<string, any>);
    counts[k] = list.filter((r) => !r.deleted).length;
    parts.push(`,"${k}":[`);
    for (let i = 0; i < list.length; i += 100) {
      parts.push((i ? ',' : '') + list.slice(i, i + 100).map((r) => JSON.stringify(r)).join(','));
      if (document.visibilityState === 'visible') await new Promise((r) => setTimeout(r, 0));
    }
    parts.push(']');
  }
  parts.push('}');
  return { json: parts.join(''), counts };
}
export async function listSnapshots(): Promise<SnapMeta[]> { return (await get<SnapMeta[]>('kv', SNAP_LIST)) || []; }
export async function takeSnapshot(): Promise<SnapMeta> {
  const { json, counts } = await recordsJson();
  const id = 'snap-' + new Date().toISOString().slice(0, 10);
  await put('kv', id, json);
  // verify: read it back from storage; it must be exactly the text that was written
  const verified = (await get<string>('kv', id)) === json;
  const meta: SnapMeta = { id, at: Date.now(), bytes: json.length, counts, verified };
  let list = (await listSnapshots()).filter((m) => m.id !== id);
  list.unshift(meta);
  for (const old of list.slice(7)) await del('kv', old.id);
  list = list.slice(0, 7);
  await put('kv', SNAP_LIST, list);
  if (!verified) logError('Automatic snapshot could not be verified', 'backup');
  window.dispatchEvent(new Event('ml-backup'));
  return meta;
}
export async function getSnapshot(id: string) { return get<string>('kv', id); }
/** Take today's snapshot if there is none yet (runs at start-up and when the app is hidden). */
export async function autoSnapshot(force = false) {
  try {
    const s = useStore.getState();
    if (!Object.keys(s.books).length) return;
    const list = await listSnapshots();
    const today = 'snap-' + new Date().toISOString().slice(0, 10);
    if (!force && list[0]?.id === today && list[0].verified) return;
    await takeSnapshot();
  } catch (e: any) { logError('Automatic snapshot failed: ' + (e?.message || e), 'backup'); }
}

// ---------- Full backups in parts (records + book files) ----------
export interface FullBackupInfo { at: number; parts: number; files: number; bytes: number; verified: boolean }
const FB_KEY = 'ml-last-full-backup';
export const lastFullBackup = () => lsGet<FullBackupInfo | null>(FB_KEY, null);
const PART_LIMIT = 220 * 1024 * 1024; // keeps each part small enough to build in a tablet's memory

/** Check a finished ZIP without loading it: read its end record and compare the number of entries. */
async function verifyZip(blob: Blob, expectEntries: number): Promise<boolean> {
  const tail = new Uint8Array(await blob.slice(Math.max(0, blob.size - 66000)).arrayBuffer());
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
      const dv = new DataView(tail.buffer, tail.byteOffset + i);
      const entries = dv.getUint16(10, true), cdSize = dv.getUint32(12, true), cdOff = dv.getUint32(16, true);
      return entries === expectEntries && cdOff + cdSize <= blob.size;
    }
  }
  return false;
}

/** Build the full backup as one or more ZIP parts. Each part has library.json, so any part restores the records. */
export async function fullBackupParts(onPart: (blob: Blob, index: number, total: number) => Promise<boolean>, onProgress?: (p: number) => void): Promise<FullBackupInfo> {
  const s = useStore.getState();
  const books = Object.values(s.books).filter((b) => !b.deleted);
  // group files into parts by size
  const groups: { hash: string; ids: string[]; size: number }[][] = [[]];
  let cur = 0;
  const seen = new Map<string, { hash: string; ids: string[]; size: number }>();
  for (const b of books) {
    const e = seen.get(b.fileHash);
    if (e) { e.ids.push(b.id); continue; }
    const item = { hash: b.fileHash, ids: [b.id], size: b.fileSize || 0 };
    seen.set(b.fileHash, item);
    if (cur + item.size > PART_LIMIT && groups[groups.length - 1].length) { groups.push([]); cur = 0; }
    groups[groups.length - 1].push(item); cur += item.size;
  }
  const json = exportJson();
  let files = 0, bytes = 0, allOk = true, done = 0;
  for (let g = 0; g < groups.length; g++) {
    const zip = new (await loadZip())();
    zip.file('library.json', json);
    for (const it of groups[g]) {
      const f = await loadFile(it.hash);
      if (f) { zip.file(`files/${it.hash}`, f); files++; }
      for (const id of it.ids) { const c = await loadCover(id); if (c) zip.file(`covers/${id}.txt`, c); }
      onProgress?.(++done / Math.max(1, seen.size));
    }
    const entries = Object.keys(zip.files).length; // includes folder entries
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const ok = await verifyZip(blob, entries);
    if (!ok) { allOk = false; logError(`Backup part ${g + 1} failed verification`, 'backup'); }
    bytes += blob.size;
    const saved = await onPart(blob, g, groups.length);
    if (!saved) allOk = false;
  }
  const info: FullBackupInfo = { at: Date.now(), parts: groups.length, files, bytes, verified: allOk };
  if (allOk) lsSet(FB_KEY, info);
  window.dispatchEvent(new Event('ml-backup'));
  return info;
}

// ---------- Integrity check (reports only; never deletes or changes anything) ----------
export interface IntegrityReport {
  at: number; books: number; filesOk: number;
  missingFile: { id: string; title: string; inCloud: boolean }[];
  orphanNotes: number; orphanSessions: number; brokenCollectionLinks: number; unusedFiles: number;
  persisted: boolean; usage?: number; quota?: number;
}
export async function integrityCheck(): Promise<IntegrityReport> {
  const s = useStore.getState();
  const books = Object.values(s.books).filter((b) => !b.deleted);
  const ids = new Set(books.map((b) => b.id));
  const missingFile: IntegrityReport['missingFile'] = [];
  let filesOk = 0;
  for (const b of books) {
    if (await hasFile(b.fileHash)) filesOk++;
    else missingFile.push({ id: b.id, title: b.title, inCloud: !!b.cloud });
  }
  const orphanNotes = Object.values(s.annotations).filter((a) => !a.deleted && !ids.has(a.bookId)).length;
  const orphanSessions = Object.values(s.sessions).filter((x: any) => !x.deleted && !ids.has(x.bookId)).length;
  const brokenCollectionLinks = Object.values(s.collections).filter((c) => !c.deleted).reduce((n, c) => n + (c.bookIds || []).filter((id) => !ids.has(id)).length, 0);
  const hashes = new Set(books.map((b) => b.fileHash));
  const unusedFiles = (await allKeys('files')).filter((k) => !hashes.has(String(k))).length;
  const est = await storageEstimate();
  return { at: Date.now(), books: books.length, filesOk, missingFile, orphanNotes, orphanSessions, brokenCollectionLinks, unusedFiles, persisted: await isPersisted(), usage: est?.usage, quota: est?.quota };
}

// ---------- Import history ----------
export interface ImportRecord { at: number; source: string; added: number; duplicates: number; failed: number; titles: string[] }
const IH_KEY = 'import-history';
export async function getImportHistory(): Promise<ImportRecord[]> { return (await get<ImportRecord[]>('kv', IH_KEY)) || []; }
export async function addImportRecord(r: ImportRecord) {
  const list = await getImportHistory();
  list.unshift({ ...r, titles: r.titles.slice(0, 40) });
  await put('kv', IH_KEY, list.slice(0, 100));
}
