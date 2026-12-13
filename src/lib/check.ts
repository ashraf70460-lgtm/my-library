// Which book details still need a person to look at them, and small helpers for the check screen.
import { useStore, authorKey } from '../store';
import type { Book } from '../types';

export type CheckMode = 'guessed' | 'author' | 'country' | 'genre';

const confirmed = (b: Book, f: string) => ['you', 'folder', 'openlibrary'].includes((b.metaSource as any)?.[f]);

/** Title or author was guessed (from the file name, or flagged), or the book has no author. */
export function needsCheck(b: Book): boolean {
  if (b.deleted || b.archived) return false;
  if (b.unverified?.length) return true;
  // EPUB files carry their own title; a match with the file name is not a guess there
  if ((b.metaSource as any)?.title === 'filename' && b.format !== 'epub') return true;
  if (!b.authors.length && !confirmed(b, 'authors')) return true;
  return false;
}
export function inMode(b: Book, m: CheckMode): boolean {
  if (b.deleted || b.archived) return false;
  if (m === 'guessed') return needsCheck(b);
  if (m === 'author') return !b.authors.length && !confirmed(b, 'authors');
  if (m === 'country') return !b.countries.length && !confirmed(b, 'countries');
  return !b.genres.length && !confirmed(b, 'genres');
}

/** Same folder together, then by title, so a folder of one author can be done in a row. */
export function queueFor(m: CheckMode): Book[] {
  return Object.values(useStore.getState().books).filter((b) => inMode(b, m))
    .sort((a, b) => (a.sourceFolder || '').localeCompare(b.sourceFolder || '') || a.title.localeCompare(b.title));
}

const NOISE = /\s*[\[(]?\s*(pdf|epub|www\.\S+|kotobati|foulabook|noor-?book|عصير الكتب|مكتبة نور|تحميل)\s*[\])]?\s*/gi;
/** A tidier version of a title taken from a file name: no underscores, "(1)" copy marks or site names. */
export function cleanTitle(t: string): string {
  return t.replace(/\.(pdf|epub|docx?|txt)$/i, '').replace(/[_]+/g, ' ').replace(NOISE, ' ')
    .replace(/\s*\(\s*\d+\s*\)\s*$/, '').replace(/\s*[-–—]\s*$/, '').replace(/\s+/g, ' ').trim();
}

/** A country for this author: their author page first, then the most common country on their other books. */
export function countryForAuthor(name: string, exceptId?: string): { id: string; from: 'author' | 'books'; n: number } | undefined {
  if (!name.trim()) return;
  const s = useStore.getState();
  const meta = s.authors[authorKey(name)];
  if (meta?.country && !meta.deleted) return { id: meta.country, from: 'author', n: 0 };
  const k = authorKey(name);
  const count = new Map<string, number>();
  for (const b of Object.values(s.books)) {
    if (b.deleted || b.id === exceptId || !b.authors.some((a) => authorKey(a) === k)) continue;
    for (const c of b.countries) count.set(c, (count.get(c) || 0) + 1);
  }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? { id: best[0], from: 'books', n: best[1] } : undefined;
}

/** Other books still unchecked in the same folder (for "same author for the whole folder"). */
export function sameFolderUnchecked(b: Book, m: CheckMode): Book[] {
  if (!b.sourceFolder) return [];
  return Object.values(useStore.getState().books).filter((x) => x.id !== b.id && x.sourceFolder === b.sourceFolder && inMode(x, m));
}
/** Other books by this author that have no country yet. */
export function sameAuthorNoCountry(name: string, exceptId: string): Book[] {
  const k = authorKey(name);
  if (!k) return [];
  return Object.values(useStore.getState().books).filter((x) => !x.deleted && x.id !== exceptId && !x.countries.length && x.authors.some((a) => authorKey(a) === k));
}

/** Save what the person confirmed or changed: every field they saw counts as checked by them. */
export function confirmBook(id: string, v: { title: string; authors: string[]; countries: string[]; genres: string[]; language?: string }, mode: CheckMode) {
  const s = useStore.getState();
  const b = s.books[id];
  if (!b) return;
  const metaSource = { ...(b.metaSource || {}), title: 'you', authors: 'you' } as any;
  // an empty country or genre only counts as checked when that is what the person was checking
  if (v.countries.length || mode === 'country') metaSource.countries = 'you';
  if (v.genres.length || mode === 'genre') metaSource.genres = 'you';
  if (v.language) metaSource.language = 'you';
  s.updateBook(id, {
    title: v.title.trim() || b.title, authors: v.authors, countries: v.countries, genres: v.genres,
    language: v.language || b.language, rtl: v.language === 'ar' ? true : b.rtl,
    unverified: undefined, metaSource,
  });
}
