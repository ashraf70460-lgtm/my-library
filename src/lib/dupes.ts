// Finds books that are in the library more than once and joins their entries.
// Joining keeps one entry, moves notes, reading sessions and shelves onto it, and never deletes a book file.
import { useStore } from '../store';
import type { Book, BookStatus } from '../types';
import { allKeys, lsGet, lsSet } from './storage';
import { norm } from './filter';
import { takeSnapshot } from './safety';

/** same-file: identical file (same fingerprint). likely: same title, volume number and named author, file size within 1%. similar: same title, author not contradicting (review only). */
export type DupeLevel = 'same-file' | 'likely' | 'similar';
export interface DupeGroup { key: string; level: DupeLevel; books: Book[]; keepId: string }

const NOISE = /\b(pdf|epub|docx?|txt|copy|www\s*\S+|kotobati|foulabook|noor\s*book)\b|نسخه\s*\d*|عصير\s*الكتب|تحميل|مكتبه\s*نور/g;

/** A title made comparable: no diacritics, same letter forms, no "(1)" copy marks or site names. */
export function titleKey(t: string): string {
  let s = norm(t || '').replace(/\.(pdf|epub|docx?|txt|html?)$/i, '');
  s = s.replace(/[_\-–—.]+/g, ' ').replace(NOISE, ' ');
  s = s.replace(/\(\s*\d+\s*\)\s*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  s = s.replace(/^كتاب\s+/, '');
  return s.replace(/\s+/g, ' ');
}
export function authorKey(b: Pick<Book, 'authors'>): string {
  return norm(b.authors?.[0] || '').replace(/[^\p{L}\p{N}]+/gu, '');
}
const sameSize = (a: Book, b: Book) =>
  a.fileSize > 0 && b.fileSize > 0 && Math.abs(a.fileSize - b.fileSize) / Math.max(a.fileSize, b.fileSize) <= 0.01;
const authorsAgree = (a: Book, b: Book) => { const x = authorKey(a), y = authorKey(b); return !x || !y || x === y || x.includes(y) || y.includes(x); };
/** Both books name an author and the names agree (a missing author is not enough to be sure). */
const authorsMatch = (a: Book, b: Book) => !!authorKey(a) && !!authorKey(b) && authorsAgree(a, b);
const toDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
/** A trailing number in brackets, e.g. "History of Egypt (2)". It can be a volume, so books whose numbers differ are never joined on their own. */
export function volumeOf(t: string): string {
  const s = toDigits(String(t || '')).replace(/\.(pdf|epub|docx?|txt|html?)$/i, '').trim();
  const m = s.match(/\(\s*(\d+)\s*\)\s*$/);
  return m ? String(Number(m[1])) : '';
}
/** Safe to treat as the same book without asking: same volume number (or none), both authors named and agreeing, same size. */
const sureCopy = (a: Book, b: Book) => volumeOf(a.title) === volumeOf(b.title) && authorsMatch(a, b) && sameSize(a, b);

const IGNORE_KEY = 'ml-dupes-ignored';
const groupKey = (books: Book[]) => books.map((b) => b.id).sort().join('|');
export function ignoreGroup(g: DupeGroup) { lsSet(IGNORE_KEY, [...new Set([...lsGet<string[]>(IGNORE_KEY, []), g.key])]); }

const rank: Record<BookStatus, number> = { completed: 5, reading: 4, onhold: 3, want: 2, unread: 1, abandoned: 0 } as any;

/** The entry to keep: the one whose file is on this device, then the most read, then the one with notes, then the oldest. */
function pickKeep(books: Book[], local: Set<string>): Book {
  const st = useStore.getState();
  const notes = (id: string) => Object.values(st.annotations).filter((a) => a.bookId === id && !a.deleted).length;
  return [...books].sort((a, b) =>
    Number(local.has(b.fileHash)) - Number(local.has(a.fileHash)) ||
    (b.progress || 0) - (a.progress || 0) ||
    notes(b.id) - notes(a.id) ||
    (a.addedAt || 0) - (b.addedAt || 0))[0];
}

export async function findDuplicates(): Promise<DupeGroup[]> {
  const books = Object.values(useStore.getState().books).filter((b) => !b.deleted);
  const local = new Set((await allKeys('files')).map(String));
  const ignored = new Set(lsGet<string[]>(IGNORE_KEY, []));
  const out: DupeGroup[] = [];
  const inGroup = new Set<string>();

  const byHash = new Map<string, Book[]>();
  for (const b of books) byHash.set(b.fileHash, [...(byHash.get(b.fileHash) || []), b]);
  for (const g of byHash.values()) if (g.length > 1) { out.push({ key: groupKey(g), level: 'same-file', books: g, keepId: pickKeep(g, local).id }); g.forEach((b) => inGroup.add(b.id)); }

  const byTitle = new Map<string, Book[]>();
  for (const b of books) { if (inGroup.has(b.id)) continue; const k = titleKey(b.title); if (k.length < 2) continue; byTitle.set(k, [...(byTitle.get(k) || []), b]); }
  for (const g of byTitle.values()) {
    if (g.length < 2) continue;
    // split into clusters whose authors agree
    const left = [...g];
    while (left.length) {
      const first = left.shift()!;
      const cl = [first, ...left.filter((b) => authorsAgree(first, b))];
      cl.slice(1).forEach((b) => left.splice(left.indexOf(b), 1));
      if (cl.length < 2) continue;
      const key = groupKey(cl);
      if (ignored.has(key)) continue;
      // "likely" groups may be joined on their own, so they must be sure; anything else is only shown for review
      const level: DupeLevel = cl.every((b) => sureCopy(cl[0], b)) ? 'likely' : 'similar';
      out.push({ key, level, books: cl, keepId: pickKeep(cl, local).id });
    }
  }
  const order = { 'same-file': 0, likely: 1, similar: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

/** Join entries into `keepId`. Records only: every book file stays where it is. */
export function joinBooks(keepId: string, otherIds: string[]) {
  const st0 = useStore.getState();
  const keep = { ...st0.books[keepId] };
  if (!keep.id) return 0;
  let n = 0;
  for (const oid of otherIds) {
    const other = useStore.getState().books[oid];
    if (!other || other.deleted || oid === keepId) continue;
    const later = (other.lastOpenedAt || 0) > (keep.lastOpenedAt || 0);
    if ((other.progress || 0) > (keep.progress || 0) && other.fileHash === keep.fileHash) keep.progress = other.progress; // page positions only carry over for the same file
    if ((rank[other.status] ?? 0) > (rank[keep.status] ?? 0)) { keep.status = other.status; keep.completedAt = keep.completedAt || other.completedAt; keep.startedAt = keep.startedAt || other.startedAt; }
    if (other.status === 'completed') keep.progress = Math.max(keep.progress || 0, other.progress || 0);
    keep.favorite = keep.favorite || other.favorite;
    keep.rating = Math.max(keep.rating || 0, other.rating || 0) || undefined;
    keep.tags = [...new Set([...(keep.tags || []), ...(other.tags || [])])];
    keep.genres = [...new Set([...(keep.genres || []), ...(other.genres || [])])];
    keep.countries = [...new Set([...(keep.countries || []), ...(other.countries || [])])];
    if (!keep.authors.length && other.authors.length) keep.authors = other.authors;
    for (const f of ['publisher', 'year', 'isbn', 'description', 'translator', 'language'] as const) if (!keep[f] && other[f]) (keep as any)[f] = other[f];
    if (later && other.fileHash === keep.fileHash) { keep.position = other.position; keep.lastOpenedAt = other.lastOpenedAt; }
    const st = useStore.getState();
    for (const a of Object.values(st.annotations)) if (a.bookId === oid && !a.deleted) st.upsert('annotations', { ...a, bookId: keepId });
    for (const x of Object.values(st.sessions)) if ((x as any).bookId === oid && !(x as any).deleted) st.upsert('sessions', { ...(x as any), bookId: keepId });
    for (const c of Object.values(st.collections)) if (!c.deleted && c.bookIds.includes(oid)) st.upsert('collections', { ...c, bookIds: [...new Set(c.bookIds.map((id) => (id === oid ? keepId : id)))] });
    st.remove('books', oid);
    n++;
  }
  useStore.getState().upsert('books', { ...keep, updatedAt: Date.now() });
  return n;
}

/** Join a list of groups, with a restore point first. Returns how many extra entries were removed. */
export async function joinGroups(groups: DupeGroup[]): Promise<number> {
  if (!groups.length) return 0;
  await takeSnapshot();
  let n = 0;
  for (const g of groups) n += joinBooks(g.keepId, g.books.map((b) => b.id).filter((id) => id !== g.keepId));
  return n;
}

/** Runs on its own (start, restore, sync): joins identical files, and same title + author + same size. */
/** A short fingerprint of the book list; the start-up check is skipped when nothing changed since last time. */
function librarySig() {
  let n = 0, latest = 0;
  for (const b of Object.values(useStore.getState().books)) { if (b.deleted) continue; n++; if ((b.updatedAt || 0) > latest) latest = b.updatedAt || 0; }
  return `${n}:${latest}`;
}
/** Start-up version: waits until the device is idle and skips the work if the library has not changed. */
export function autoJoinWhenIdle(onJoined: (n: number) => void) {
  const run = async () => {
    const sig = librarySig();
    if (lsGet<string>('ml-dupes-sig', '') === sig) return;
    const n = await autoJoin();
    lsSet('ml-dupes-sig', librarySig());
    if (n) onJoined(n);
  };
  const ric = (window as any).requestIdleCallback as undefined | ((cb: () => void, o?: { timeout: number }) => void);
  setTimeout(() => (ric ? ric(() => { run().catch(() => {}); }, { timeout: 20000 }) : run().catch(() => {})), 8000);
}

export async function autoJoin(): Promise<number> {
  const local = new Set((await allKeys('files')).map(String));
  // different files are only joined on their own when both are on this device (a second import here);
  // across devices that would leave the other device pointing at a file it does not have
  const groups = (await findDuplicates()).filter((g) => g.level === 'same-file' || (g.level === 'likely' && g.books.every((b) => local.has(b.fileHash))));
  return joinGroups(groups);
}
export const filesOnThisDevice = async () => new Set((await allKeys('files')).map(String));

/** Before importing: is a book with this title, author and size already here (with its file on this device)? */
export async function findLikelyCopy(candidate: Book): Promise<Book | undefined> {
  const k = titleKey(candidate.title);
  if (k.length < 2) return;
  const local = new Set((await allKeys('files')).map(String));
  return Object.values(useStore.getState().books).find((b) => !b.deleted && local.has(b.fileHash) && titleKey(b.title) === k && sureCopy(b, candidate));
}
