import { useEffect, useMemo, useState } from 'react';
import { Sparkles, BadgeCheck, ChevronLeft, ChevronRight, Loader2, Search as SearchIcon, ArrowLeftRight, Wand2, FolderOpen, ExternalLink, CheckCircle2 } from 'lucide-react';
import { useStore, useT, useLang } from '../store';
import { Button, Card, Chip, Field } from '../components/ui';
import { BookCover } from '../components/books';
import { countries, countryName } from '../lib/world';
import { genreDefs, genreLabel } from '../lib/genres';
import { searchOpenLibrary, askClaudeForBook } from '../lib/net';
import { aiAvailable, aiErrorKey } from '../lib/ai';
import { queueFor, inMode, cleanTitle, countryForAuthor, sameFolderUnchecked, sameAuthorNoCountry, confirmBook, type CheckMode } from '../lib/check';
import type { Book } from '../types';

const split = (v: string) => v.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
const MODES: CheckMode[] = ['guessed', 'author', 'country', 'genre'];

/** Go through books whose details were guessed, one at a time: confirm, fix, or skip. */
export default function CheckDetailsPage() {
  const t = useT();
  const lang = useLang();
  const s = useStore();
  const [mode, setMode] = useState<CheckMode>('guessed');
  const [stamp, setStamp] = useState(0);
  const queue = useMemo(() => queueFor(mode).map((b) => b.id), [mode, stamp]);
  const [idx, setIdx] = useState(0);
  const [checked, setChecked] = useState(0);
  const counts = useMemo(() => Object.fromEntries(MODES.map((m) => [m, Object.values(s.books).filter((b) => inMode(b, m)).length])), [s.books]);
  const book = s.books[queue[idx]] as Book | undefined;

  useEffect(() => { setIdx(0); }, [mode]);

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-1 flex items-center gap-2 font-display text-3xl font-semibold"><BadgeCheck size={26} />{t('chk.title')}</h1>
      <p className="mb-4 text-muted">{t('chk.intro')}</p>
      <div className="mb-4 flex flex-wrap gap-2">
        {MODES.map((m) => <Chip key={m} active={mode === m} onClick={() => { setMode(m); setStamp(Date.now()); }}>{t('chk.m.' + m)} · {counts[m]}</Chip>)}
      </div>
      {!book ? (
        <Card><p className="flex items-center gap-2 text-forest"><CheckCircle2 size={18} />{queue.length ? t('chk.endOfList') : t('chk.allDone')}</p>
          {queue.length > 0 && <Button className="mt-3" size="sm" onClick={() => { setStamp(Date.now()); setIdx(0); }}>{t('chk.again')}</Button>}</Card>
      ) : (
        <>
          <div className="mb-2 flex items-center justify-between text-sm text-muted">
            <span>{t('chk.pos', { i: idx + 1, n: queue.length })}</span>
            {checked > 0 && <span className="text-forest">{t('chk.doneNow', { n: checked })}</span>}
          </div>
          <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full bg-forest transition-all" style={{ width: `${((idx) / Math.max(1, queue.length)) * 100}%` }} /></div>
          <CheckCard key={book.id + stamp} book={book} mode={mode} lang={lang}
            onDone={() => { setChecked((n) => n + 1); setIdx((i) => i + 1); }}
            onSkip={() => setIdx((i) => i + 1)}
            onBack={idx > 0 ? () => setIdx((i) => i - 1) : undefined} />
        </>
      )}
    </div>
  );
}

function CheckCard({ book, mode, lang, onDone, onSkip, onBack }: { book: Book; mode: CheckMode; lang: 'en' | 'ar'; onDone: () => void; onSkip: () => void; onBack?: () => void }) {
  const t = useT();
  const s = useStore();
  const [title, setTitle] = useState(book.title);
  const [authors, setAuthors] = useState(book.authors.join('، '));
  const [cs, setCs] = useState<string[]>(book.countries);
  const [gs, setGs] = useState<string[]>(book.genres);
  const [language, setLanguage] = useState(book.language || '');
  const [cq, setCq] = useState('');
  const [ol, setOl] = useState<'' | 'busy' | 'none' | 'error'>('');
  const [ai, setAi] = useState<'' | 'busy' | 'done' | string>('');
  const suggestAi = async () => {
    setAi('busy');
    try {
      const r = await askClaudeForBook({ ...book, title, authors: split(authors), language: language || book.language }, lang);
      const f = r.fields;
      if (!Object.keys(f).length) { setAi(t('bd.noResults')); return; }
      if (f.title) setTitle(f.title);
      if (f.authors?.length) setAuthors(f.authors.join('، '));
      if (f.countries?.length) setCs([...new Set([...cs, ...f.countries])]);
      if (f.genres?.length) setGs([...new Set([...gs, ...f.genres])]);
      if (f.language) setLanguage(f.language);
      setAi('done');
    } catch (e) { setAi(t(aiErrorKey(e))); }
  };
  const [offers, setOffers] = useState<{ folder?: { name: string; books: Book[] }; country?: { id: string; name: string; books: Book[] } } | null>(null);
  const Next = lang === 'ar' ? ChevronLeft : ChevronRight;
  const Prev = lang === 'ar' ? ChevronRight : ChevronLeft;

  const allAuthors = useMemo(() => [...new Set(Object.values(s.books).filter((b) => !b.deleted).flatMap((b) => b.authors))].sort(), []);
  const topCountries = useMemo(() => {
    const c = new Map<string, number>();
    Object.values(s.books).forEach((b) => !b.deleted && b.countries.forEach((x) => c.set(x, (c.get(x) || 0) + 1)));
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id]) => id);
  }, []);
  const topGenres = useMemo(() => {
    const c = new Map<string, number>();
    Object.values(s.books).forEach((b) => !b.deleted && b.genres.forEach((x) => c.set(x, (c.get(x) || 0) + 1)));
    const used = [...c.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    return [...new Set([...used, ...genreDefs.map((g) => g.id)])].slice(0, 14);
  }, []);

  const cleaned = cleanTitle(title);
  const firstAuthor = split(authors)[0] || '';
  const sugCountry = !cs.length ? countryForAuthor(firstAuthor, book.id) : undefined;
  const matches = cq.trim() ? countries.filter((c) => c.keys.some((k) => k.includes(cq.trim().toLowerCase())) || c[lang].includes(cq.trim())).slice(0, 8) : [];
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const lookUp = async () => {
    setOl('busy');
    try {
      const r = await searchOpenLibrary({ ...book, title, authors: split(authors) });
      const f = r[0]?.fields;
      if (!f) { setOl('none'); return; }
      if (f.title) setTitle(f.title);
      if (f.authors?.length) setAuthors(f.authors.join('، '));
      if (f.countries?.length) setCs([...new Set([...cs, ...f.countries])]);
      if (f.language) setLanguage(f.language);
      setOl('');
    } catch { setOl('error'); }
  };

  const confirm = () => {
    const a = split(authors);
    confirmBook(book.id, { title, authors: a, countries: cs, genres: gs, language: language || undefined }, mode);
    const folderMates = a.length && book.sourceFolder ? sameFolderUnchecked(book, mode).filter((x) => !x.authors.length || x.unverified?.includes('authors')) : [];
    const authorMates = a.length && cs.length ? sameAuthorNoCountry(a[0], book.id) : [];
    if (folderMates.length || authorMates.length) {
      setOffers({
        folder: folderMates.length ? { name: a[0], books: folderMates } : undefined,
        country: authorMates.length ? { id: cs[0], name: a[0], books: authorMates } : undefined,
      });
    } else onDone();
  };
  const applyFolder = () => {
    const st = useStore.getState();
    for (const x of offers!.folder!.books) {
      const unv = (x.unverified || []).filter((f) => f !== 'authors');
      st.updateBook(x.id, { authors: [offers!.folder!.name], unverified: unv.length ? unv : undefined, metaSource: { ...(x.metaSource || {}), authors: 'you' } as any });
    }
    s.toast(t('chk.appliedN', { n: offers!.folder!.books.length }));
    setOffers((o) => (o?.country ? { country: o.country } : null));
    if (!offers?.country) onDone();
  };
  const applyCountry = () => {
    const st = useStore.getState();
    for (const x of offers!.country!.books) st.updateBook(x.id, { countries: [offers!.country!.id], metaSource: { ...(x.metaSource || {}), countries: 'you' } as any });
    s.toast(t('chk.appliedN', { n: offers!.country!.books.length }));
    setOffers((o) => (o?.folder ? { folder: o.folder } : null));
    if (!offers?.folder) onDone();
  };

  if (offers) {
    return (
      <Card>
        <p className="mb-3 flex items-center gap-2 font-medium text-forest"><CheckCircle2 size={18} />{t('chk.saved')}</p>
        {offers.folder && (
          <div className="mb-3 rounded-xl border border-line p-3">
            <p className="mb-2 text-sm" dir="auto">{t('chk.offerFolder', { n: offers.folder.books.length, a: offers.folder.name, f: book.sourceFolder || '' })}</p>
            <ul className="scroll-thin mb-2 max-h-32 overflow-y-auto text-xs text-muted">{offers.folder.books.map((x) => <li key={x.id} dir="auto" className="truncate">{x.title}</li>)}</ul>
            <Button size="sm" variant="primary" onClick={applyFolder}>{t('chk.applyFolder')}</Button>
          </div>
        )}
        {offers.country && (
          <div className="mb-3 rounded-xl border border-line p-3">
            <p className="mb-2 text-sm" dir="auto">{t('chk.offerCountry', { n: offers.country.books.length, a: offers.country.name, c: countryName(offers.country.id, lang) })}</p>
            <Button size="sm" variant="primary" onClick={applyCountry}>{t('chk.applyCountry')}</Button>
          </div>
        )}
        <Button onClick={onDone}>{t('chk.next')}<Next size={16} /></Button>
      </Card>
    );
  }

  return (
    <Card>
      <form onSubmit={(e) => { e.preventDefault(); confirm(); }}>
        <div className="mb-4 flex gap-4">
          <BookCover book={book} size="sm" className="w-20 shrink-0 sm:w-24" />
          <div className="min-w-0 text-sm">
            <div className="text-muted">{t('chk.file')}</div>
            <div className="mb-1 break-all font-medium" dir="auto">{book.fileName}</div>
            {book.sourceFolder && <div className="flex items-center gap-1 text-muted" dir="auto"><FolderOpen size={14} className="shrink-0" />{book.sourceFolder}</div>}
            <div className="mt-1 text-xs text-muted">{[book.format.toUpperCase(), book.pages ? `${book.pages} ${t('dup.pages')}` : ''].filter(Boolean).join(' · ')}</div>
            <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs text-forest hover:underline" onClick={() => s.navigate({ name: 'book', id: book.id })}><ExternalLink size={12} />{t('chk.openBook')}</button>
          </div>
        </div>

        <Field label={t('bd.title')}>
          <input className="field" dir="auto" value={title} onChange={(e) => setTitle(e.target.value)} />
          {cleaned && cleaned !== title && <button type="button" className="mt-1 inline-flex items-center gap-1 text-sm text-forest hover:underline" dir="auto" onClick={() => setTitle(cleaned)}><Wand2 size={13} />{t('chk.useClean')} «{cleaned}»</button>}
        </Field>
        <Field label={t('bd.authors')} hint={t('bd.authorsHint')}>
          <input className="field" dir="auto" list="chk-authors" value={authors} onChange={(e) => setAuthors(e.target.value)} placeholder={t('chk.authorUnknown')} />
          <datalist id="chk-authors">{allAuthors.map((a) => <option key={a} value={a} />)}</datalist>
          {split(authors).length === 1 && <button type="button" className="mt-1 inline-flex items-center gap-1 text-sm text-forest hover:underline" onClick={() => { const a = authors; setAuthors(title); setTitle(a); }}><ArrowLeftRight size={13} />{t('chk.swap')}</button>}
        </Field>

        <Field label={t('bd.origin')}>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {cs.map((c) => <Chip key={c} active onClick={() => toggle(cs, setCs, c)}>{countryName(c, lang)} ×</Chip>)}
            {sugCountry && <Chip onClick={() => setCs([sugCountry.id])}><Wand2 size={13} />{countryName(sugCountry.id, lang)} <span className="text-xs text-muted">{sugCountry.from === 'author' ? t('chk.fromAuthor') : t('chk.fromBooks', { n: sugCountry.n })}</span></Chip>}
            {topCountries.filter((c) => !cs.includes(c) && c !== sugCountry?.id).map((c) => <Chip key={c} onClick={() => toggle(cs, setCs, c)}>{countryName(c, lang)}</Chip>)}
          </div>
          <input className="field !min-h-[38px]" value={cq} onChange={(e) => setCq(e.target.value)} placeholder={t('chk.findCountry')} />
          {matches.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{matches.map((c) => <Chip key={c.id} onClick={() => { toggle(cs, setCs, c.id); setCq(''); }}>{c.flag} {c[lang]}</Chip>)}</div>}
        </Field>

        <Field label={t('bd.genres')}>
          <div className="flex flex-wrap gap-1.5">{[...new Set([...gs, ...topGenres])].map((g) => <Chip key={g} active={gs.includes(g)} onClick={() => toggle(gs, setGs, g)}>{genreLabel(g, lang)}</Chip>)}</div>
        </Field>

        <Field label={t('bd.language')}>
          <div className="flex flex-wrap gap-1.5">
            {[['ar', 'العربية'], ['en', 'English']].map(([id, l]) => <Chip key={id} active={language === id} onClick={() => setLanguage(language === id ? '' : id)}>{l}</Chip>)}
            {language && !['ar', 'en'].includes(language) && <Chip active>{language}</Chip>}
          </div>
        </Field>

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={ol === 'busy'} onClick={lookUp}>{ol === 'busy' ? <Loader2 size={14} className="animate-spin" /> : <SearchIcon size={14} />}{t('chk.lookUp')}</Button>
          {aiAvailable() && <Button type="button" size="sm" variant="ghost" disabled={ai === 'busy'} onClick={suggestAi}>{ai === 'busy' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}{t('chk.aiSuggest')}</Button>}
          {ai === 'done' && <span className="text-sm text-[#b07a2a]">{t('chk.aiNote')}</span>}
          {ai && ai !== 'busy' && ai !== 'done' && <span className="text-sm text-wine">{ai}</span>}
          {ol === 'none' && <span className="text-sm text-muted">{t('bd.noResults')}</span>}
          {ol === 'error' && <span className="text-sm text-wine">{t('chk.lookUpFail')}</span>}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <Button type="submit" variant="primary"><BadgeCheck size={16} />{t('chk.confirm')}</Button>
          <Button type="button" variant="ghost" onClick={onSkip}>{t('chk.skip')}<Next size={16} /></Button>
          {onBack && <Button type="button" variant="ghost" onClick={onBack}><Prev size={16} />{t('chk.back')}</Button>}
        </div>
      </form>
    </Card>
  );
}
