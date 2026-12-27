import type JSZipT from 'jszip';
const loadZip = async () => (await import('jszip')).default;
import { useStore } from '../store';
import { RECORD_KINDS, loadFile, saveFile as storeFile, saveCover, loadCover, putMany, clearAll, get, hasKey, put } from './storage';
import { countryName } from './world';
import { genreLabel } from './genres';
import { pull } from './sync';

export function exportJson(): string {
  const s = useStore.getState();
  const data: any = { app: 'my-library', version: 1, exportedAt: new Date().toISOString(), settings: { ...s.settings, telegram: { ...s.settings.telegram, token: '' } } };
  for (const k of RECORD_KINDS) data[k] = Object.values((s as any)[k]);
  return JSON.stringify(data, null, 1);
}

const csvCell = (v: any) => { const x = v == null ? '' : String(v); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
const csv = (rows: any[][]) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\n');

export function exportBooksCsv(): string {
  const s = useStore.getState();
  const lang = s.settings.lang;
  const books = Object.values(s.books).filter((b) => !b.deleted);
  return csv([
    ['title', 'authors', 'translator', 'publisher', 'year', 'isbn', 'language', 'countries', 'genres', 'tags', 'status', 'progress_%', 'favorite', 'rating', 'pages', 'format', 'file', 'folder', 'added', 'started', 'completed'],
    ...books.map((b) => [b.title, b.authors.join('; '), b.translator, b.publisher, b.year, b.isbn, b.language, b.countries.map((c) => countryName(c, lang)).join('; '), b.genres.map((g) => genreLabel(g, lang)).join('; '), b.tags.join('; '), b.status, Math.round(b.progress * 100), b.favorite ? 'yes' : '', b.rating || '', b.pages || '', b.format, b.fileName, b.sourceFolder || '', iso(b.addedAt), iso(b.startedAt), iso(b.completedAt)]),
  ]);
}
const iso = (n?: number) => (n ? new Date(n).toISOString().slice(0, 10) : '');

export function exportHistoryCsv(): string {
  const s = useStore.getState();
  const rows = Object.values(s.sessions).filter((x) => !x.deleted).sort((a, b) => a.start - b.start);
  return csv([['date', 'start', 'minutes', 'pages', 'chapters', 'book', 'authors'], ...rows.map((x) => [x.day, new Date(x.start).toISOString(), Math.round(x.seconds / 6) / 10, x.pages, x.chapters, s.books[x.bookId]?.title || '', s.books[x.bookId]?.authors.join('; ') || ''])]);
}

export function exportNotesMd(): string {
  const s = useStore.getState();
  const ann = Object.values(s.annotations).filter((a) => !a.deleted);
  const byBook = new Map<string, typeof ann>();
  for (const a of ann) { if (!byBook.has(a.bookId)) byBook.set(a.bookId, []); byBook.get(a.bookId)!.push(a); }
  let out = `# ${s.t('an.title')} — ${s.t('brand')}\n\n`;
  for (const [bid, list] of byBook) {
    const b = s.books[bid]; if (!b || b.deleted) continue;
    out += `## ${b.title}${b.authors.length ? ' — ' + b.authors.join(', ') : ''}\n\n`;
    for (const a of list.sort((x, y) => (x.chapter ?? 0) - (y.chapter ?? 0) || (x.start ?? 0) - (y.start ?? 0))) {
      const where = a.target === 'author' ? a.author : a.chapterLabel || (a.page ? `p. ${a.page}` : '');
      if (a.kind === 'bookmark') out += `- 🔖 ${where || ''}${a.text ? ': ' + a.text : ''}\n`;
      else {
        if (a.text) out += `> ${a.text.replace(/\n/g, '\n> ')}\n`;
        if (a.note) out += `\n${a.note}\n`;
        out += `\n<sub>${where ? where + ' · ' : ''}${iso(a.createdAt)}${a.color ? ' · ' + a.color : ''}</sub>\n\n`;
      }
    }
    out += '\n';
  }
  return out;
}

export async function fullBackupZip(onProgress?: (p: number) => void): Promise<Blob> {
  const s = useStore.getState();
  const zip = new (await loadZip())();
  zip.file('library.json', exportJson());
  const books = Object.values(s.books).filter((b) => !b.deleted);
  const seen = new Set<string>();
  let i = 0;
  for (const b of books) {
    if (!seen.has(b.fileHash)) {
      seen.add(b.fileHash);
      const f = await loadFile(b.fileHash);
      if (f) zip.file(`files/${b.fileHash}`, f);
    }
    const c = await loadCover(b.id);
    if (c) zip.file(`covers/${b.id}.txt`, c);
    onProgress?.(++i / books.length);
  }
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

export interface RestoreResult { records: number; files: number; alreadyAt?: number }
const RESTORED_KEY = 'restored-backups';
function fingerprint(str: string) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + str.length.toString(36); }

/** Restore one backup file (or one part of a multi-part backup). A part that was already restored here is skipped. */
export async function restoreBackup(file: File, onProgress?: (done: number, total: number) => void, opts: { again?: boolean } = {}): Promise<RestoreResult> {
  let data: any;
  let zip: JSZipT | null = null;
  let jsonText: string;
  if (/\.zip$/i.test(file.name)) {
    zip = await (await loadZip()).loadAsync(file);
    const lj = zip.file('library.json');
    if (!lj) throw new Error('Not a My Library backup');
    jsonText = await lj.async('string');
  } else jsonText = await file.text();
  data = JSON.parse(jsonText);
  if (data?.app !== 'my-library') throw new Error('Not a My Library backup');
  const sig = fingerprint(jsonText + '|' + (zip ? Object.keys(zip.files).sort().join(',') : ''));
  const done = ((await get<Record<string, number>>('kv', RESTORED_KEY)) || {}) as Record<string, number>;
  if (done[sig] && !opts.again) return { records: 0, files: 0, alreadyAt: done[sig] };
  const s = useStore.getState();
  let n = 0;
  for (const k of RECORD_KINDS) {
    const incoming: any[] = data[k] || [];
    const cur = (s as any)[k] as Record<string, any>;
    const newer = incoming.filter((r) => r?.id && (!cur[r.id] || (r.updatedAt || 0) >= (cur[r.id].updatedAt || 0)));
    await putMany(k, newer);
    useStore.getState().applyRemote(k, newer);
    n += newer.length;
  }
  let files = 0;
  if (zip) {
    const names = Object.keys(zip.files);
    let i = 0;
    for (const name of names) {
      onProgress?.(++i, names.length);
      const entry = zip.files[name];
      if (entry.dir) continue; // folder entries such as "files/" and "covers/" hold nothing
      if (name.startsWith('files/')) { await storeFile(name.slice(6), await entry.async('blob')); files++; }
      else if (name.startsWith('covers/')) await saveCover(name.slice(7).replace(/\.txt$/, ''), await entry.async('string'));
    }
  }
  if (data.settings) useStore.getState().setSettings({ ...data.settings, telegram: s.settings.telegram, onboarded: true });
  await put('kv', RESTORED_KEY, { ...done, [sig]: Date.now() });
  pull().catch(() => {});
  return { records: n, files };
}

export async function wipeEverything() {
  await clearAll();
  try { localStorage.clear(); } catch { /* */ }
  location.reload();
}

// ---------- Restore point kept before the 2.0 update ----------
const RP_KEY = 'restore-point-2.0';
/** Save one snapshot of every record (not the book files, which are never changed) the first time 2.0 runs. */
export async function ensureRestorePoint() {
  try {
    if (await hasKey('kv', RP_KEY)) return; // only asks whether it is there: the copy itself is many megabytes
    const s = useStore.getState();
    if (!Object.keys(s.books).length) { await put('kv', RP_KEY, { at: Date.now(), json: '' }); return; }
    await put('kv', RP_KEY, { at: Date.now(), json: exportJson() });
  } catch (e) { console.warn('restore point', e); }
}
export async function getRestorePoint(): Promise<{ at: number; json: string } | undefined> {
  const r = await get<{ at: number; json: string }>('kv', RP_KEY);
  return r?.json ? r : undefined;
}
