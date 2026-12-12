// Plain-language reasons for suggestions ("why is this book here?"), based only on your own library.
import type { Book } from '../types';
import { genreLabel } from './genres';
import { countryById } from './world';

type T = (k: string, v?: Record<string, any>) => string;

export const likedBooks = (books: Book[]) => books.filter((b) => b.favorite || b.status === 'completed' || (b.rating || 0) >= 4 || b.status === 'reading');

/** The single strongest link between a suggested book and the books you liked. */
export function explain(b: Book, liked: Book[], t: T, lang: 'ar' | 'en'): string {
  let best: { sc: number; text: string } = { sc: 0, text: '' };
  const consider = (sc: number, text: string) => { if (sc > best.sc) best = { sc, text }; };
  for (const l of liked) {
    if (l.id === b.id) continue;
    const title = l.title.length > 40 ? l.title.slice(0, 38) + '…' : l.title;
    const a = b.authors.find((x) => l.authors.includes(x));
    if (a) consider(5, t('why.author', { a, title }));
    const subj = b.subjects?.find((x) => l.subjects?.includes(x));
    if (subj) consider(4, t('why.subject', { s: subj, title }));
    const g = b.genres.find((x) => l.genres.includes(x));
    const c = b.countries.find((x) => l.countries.includes(x));
    const lit = c ? countryById(c)?.lit[lang] : undefined;
    if (g && lit) consider(3, t('why.genreLit', { g: genreLabel(g, lang), lit, title }));
    else if (g) consider(2, t('why.genre', { g: genreLabel(g, lang), title }));
    else if (lit) consider(1.5, t('why.lit', { lit, title }));
  }
  if (!best.text && b.status === 'want') return t('why.want');
  return best.text;
}

export const reasonsFor = (list: Book[], liked: Book[], t: T, lang: 'ar' | 'en') =>
  Object.fromEntries(list.map((b) => [b.id, explain(b, liked, t, lang)]).filter(([, r]) => r));
