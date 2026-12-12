// Keeps the tablet and the computer matched: syncs records through the cloud shelf, merges
// records that two devices made for the same book file, and lists books missing on each device.
import { create } from 'zustand';
import { useStore, uid } from '../store';
import type { Book, BookStatus } from '../types';
import { allKeys, lsGet, lsSet } from './storage';
import { cloudConfig, cloudReady, flushCloud, pullCloud, startCloud } from './cloud';
import { takeSnapshot, logError } from './safety';

export interface DeviceInventory { id: string; name: string; at: number; hashes: string[] }
export interface CompareRow { device: DeviceInventory; missingHere: Book[]; missingThere: Book[] }
export interface SyncReport { at: number; merged: number; rows: CompareRow[]; noFileAnywhere: Book[]; error?: string }

const DEV_KEY = 'ml-device';
export function thisDevice(): { id: string; name: string } {
  let d = lsGet<{ id: string; name: string } | null>(DEV_KEY, null);
  if (!d) {
    const ua = navigator.userAgent;
    const name = /Android/i.test(ua) ? (/Mobile/i.test(ua) ? 'Android phone' : 'Android tablet') : /iPad/i.test(ua) ? 'iPad' : /iPhone/i.test(ua) ? 'iPhone' : /Windows/i.test(ua) ? 'Windows computer' : /Mac/i.test(ua) ? 'Mac' : 'Computer';
    d = { id: uid('d'), name };
    lsSet(DEV_KEY, d);
  }
  return d;
}
export function renameDevice(name: string) { lsSet(DEV_KEY, { ...thisDevice(), name: name.trim() || thisDevice().name }); }

export const useDevices = create<{ syncing: boolean; report: SyncReport | null }>(() => ({ syncing: false, report: lsGet<SyncReport | null>('ml-sync-report-lite', null) }));

async function api(op: string, init: RequestInit = {}) {
  const r = await fetch(`/api/cloud?op=${op}`, { ...init, headers: { 'x-library-key': cloudConfig().key, 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error(r.status === 401 ? 'unauthorized' : 'HTTP ' + r.status);
  return r.json();
}

const rank: Record<BookStatus, number> = { completed: 5, reading: 4, onhold: 3, want: 2, unread: 1, abandoned: 0 } as any;

/** Two devices imported the same file separately: keep one record, move notes, sessions and shelves onto it. */
export async function mergeSameFileRecords(): Promise<number> {
  const s = useStore.getState();
  const groups = new Map<string, Book[]>();
  for (const b of Object.values(s.books)) if (!b.deleted) { const g = groups.get(b.fileHash) || []; g.push(b); groups.set(b.fileHash, g); }
  const dupes = [...groups.values()].filter((g) => g.length > 1);
  if (!dupes.length) return 0;
  await takeSnapshot(); // restore point before changing anything
  let merged = 0;
  for (const g of dupes) {
    g.sort((a, b) => (b.progress || 0) - (a.progress || 0) || (a.addedAt || 0) - (b.addedAt || 0));
    const keep = { ...g[0] };
    for (const other of g.slice(1)) {
      const later = (other.lastOpenedAt || 0) > (keep.lastOpenedAt || 0);
      keep.progress = Math.max(keep.progress || 0, other.progress || 0);
      if ((rank[other.status] ?? 0) > (rank[keep.status] ?? 0)) { keep.status = other.status; keep.completedAt = keep.completedAt || other.completedAt; }
      keep.favorite = keep.favorite || other.favorite;
      keep.rating = Math.max(keep.rating || 0, other.rating || 0) || undefined;
      keep.tags = [...new Set([...(keep.tags || []), ...(other.tags || [])])];
      keep.genres = [...new Set([...(keep.genres || []), ...(other.genres || [])])];
      keep.countries = [...new Set([...(keep.countries || []), ...(other.countries || [])])];
      if (later) { keep.position = other.position; keep.lastOpenedAt = other.lastOpenedAt; }
      const st = useStore.getState();
      for (const a of Object.values(st.annotations)) if (a.bookId === other.id && !a.deleted) st.upsert('annotations', { ...a, bookId: keep.id });
      for (const x of Object.values(st.sessions)) if ((x as any).bookId === other.id && !(x as any).deleted) st.upsert('sessions', { ...(x as any), bookId: keep.id });
      for (const c of Object.values(st.collections)) if (!c.deleted && c.bookIds.includes(other.id)) st.upsert('collections', { ...c, bookIds: [...new Set(c.bookIds.map((id) => (id === other.id ? keep.id : id)))] });
      st.remove('books', other.id); // record only; the shared file stays
      merged++;
    }
    useStore.getState().upsert('books', keep);
  }
  return merged;
}

/** Sync button: push and pull records, merge same-file duplicates, share this device's list of files, compare devices. */
export async function syncNow(): Promise<SyncReport> {
  useDevices.setState({ syncing: true });
  const report: SyncReport = { at: Date.now(), merged: 0, rows: [], noFileAnywhere: [] };
  try {
    if (!cloudConfig().key) throw new Error('no-cloud');
    if (!cloudReady()) { const ok = await startCloud(); if (!ok) throw new Error('offline'); }
    await flushCloud();
    await pullCloud();
    report.merged = await mergeSameFileRecords();
    if (report.merged) await flushCloud();
    const me = thisDevice();
    const s = useStore.getState();
    const books = Object.values(s.books).filter((b) => !b.deleted);
    const local = new Set((await allKeys('files')).map(String));
    const mine: DeviceInventory = { id: me.id, name: me.name, at: Date.now(), hashes: books.filter((b) => local.has(b.fileHash)).map((b) => b.fileHash) };
    await api('devices', { method: 'POST', body: JSON.stringify(mine) });
    const all: DeviceInventory[] = (await api('devices')).devices || [];
    const others = all.filter((d) => d.id !== me.id);
    const byHash = new Map(books.map((b) => [b.fileHash, b]));
    for (const d of others) {
      const theirs = new Set(d.hashes);
      report.rows.push({
        device: { ...d, hashes: [] },
        missingHere: [...theirs].filter((h) => !local.has(h)).map((h) => byHash.get(h)).filter(Boolean) as Book[],
        missingThere: [...local].filter((h) => byHash.has(h) && !theirs.has(h)).map((h) => byHash.get(h)!) as Book[],
      });
    }
    const anywhere = new Set([...local, ...others.flatMap((d) => d.hashes)]);
    report.noFileAnywhere = books.filter((b) => !anywhere.has(b.fileHash) && !b.cloud);
  } catch (e: any) {
    report.error = String(e?.message || e);
    if (report.error !== 'no-cloud') logError('Sync failed: ' + report.error, 'sync');
  }
  useDevices.setState({ syncing: false, report });
  lsSet('ml-sync-report-lite', { ...report, rows: [], noFileAnywhere: [] });
  return report;
}
