import { useEffect, useMemo, useState } from 'react';
import { Headphones, Play, Loader2, HardDrive, Search as SearchIcon } from 'lucide-react';
import { useStore, useT, useLang } from '../store';
import { Card, Chip } from '../components/ui';
import { BookCover } from '../components/books';
import { fmtDate } from '../i18n';
import { audioShelf, useAudioJob } from '../lib/audio/audiobook';
import { usePlayer, openAudiobook, fmtDur } from '../lib/audio/player';

const mb = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

/** Everything you can listen to: audiobooks made on this device, with progress, length and storage. */
export default function AudioLibraryPage() {
  const t = useT();
  const lang = useLang();
  const s = useStore();
  const job = useAudioJob((x) => x.job);
  const p = usePlayer();
  const [shelf, setShelf] = useState<{ bookId: string; seconds: number; bytes: number }[] | null>(null);
  const [q, setQ] = useState('');
  const [fLang, setFLang] = useState<'' | 'ar' | 'en'>('');
  useEffect(() => {
    const load = () => audioShelf().then(setShelf);
    load();
    window.addEventListener('ml-audio', load);
    return () => window.removeEventListener('ml-audio', load);
  }, []);

  const items = useMemo(() => (shelf || []).map((x) => ({ ...x, book: s.books[x.bookId] })).filter((x) => x.book && !x.book.deleted)
    .filter((x) => !fLang || (x.book.language || 'ar') === fLang)
    .filter((x) => !q.trim() || (x.book.title + ' ' + x.book.authors.join(' ')).toLowerCase().includes(q.trim().toLowerCase())), [shelf, s.books, q, fLang]);
  const cont = [...items].filter((x) => x.book.listen?.at).sort((a, b) => (b.book.listen!.at || 0) - (a.book.listen!.at || 0));
  const total = (shelf || []).reduce((n, x) => n + x.bytes, 0);
  const totalSec = (shelf || []).reduce((n, x) => n + x.seconds, 0);

  const Row = ({ x }: { x: (typeof items)[number] }) => (
    <li className="flex items-center gap-3 py-3">
      <button type="button" onClick={() => s.navigate({ name: 'listen', id: x.bookId })} className="flex min-w-0 flex-1 items-center gap-3 text-start">
        <BookCover book={x.book} size="sm" className="w-14 shrink-0" />
        <div className="min-w-0">
          <div className="truncate font-medium" dir="auto">{x.book.title}</div>
          <div className="truncate text-sm text-muted" dir="auto">{x.book.authors.join('، ')}</div>
          <div className="text-xs text-muted">{t('aud.typeBook')} · {(x.book.language || 'ar') === 'ar' ? 'العربية' : 'English'} · {fmtDur(x.seconds)} · {mb(x.bytes)}
            {x.book.listen?.at ? ` · ${t('abk.lastListened', { d: fmtDate(lang, x.book.listen.at) })}` : ''}
            {job?.bookId === x.bookId && job.state === 'running' ? ` · ${t('abk.makingNow')}` : ''}</div>
        </div>
      </button>
      <button type="button" onClick={() => openAudiobook(x.book)} aria-label={t('abk.play')} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-forest text-ivory">
        {p.bookId === x.bookId && p.loading ? <Loader2 size={18} className="animate-spin" /> : <Play size={18} className="ms-0.5" />}
      </button>
    </li>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-1 flex items-center gap-2 font-display text-3xl font-semibold"><Headphones size={26} />{t('nav.audio')}</h1>
      <p className="mb-5 text-muted">{t('aud.intro')}</p>
      {shelf === null ? <Loader2 className="animate-spin text-muted" /> : !shelf.length ? (
        <Card><p className="text-sm">{t('aud.empty')}</p></Card>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <label className="relative min-w-[12rem] flex-1"><SearchIcon size={16} className="absolute start-3 top-1/2 -translate-y-1/2 text-muted" /><input className="field !ps-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('aud.search')} dir="auto" /></label>
            {(['', 'ar', 'en'] as const).map((l) => <Chip key={l || 'all'} active={fLang === l} onClick={() => setFLang(l)}>{l === '' ? t('aud.allLangs') : l === 'ar' ? 'العربية' : 'English'}</Chip>)}
          </div>
          {cont.length > 0 && (
            <section className="mb-6"><h2 className="mb-1 font-semibold">{t('aud.continue')}</h2><ul className="divide-y divide-line">{cont.slice(0, 3).map((x) => <Row key={x.bookId} x={x} />)}</ul></section>
          )}
          <section><h2 className="mb-1 font-semibold">{t('aud.mine')} · {items.length}</h2><ul className="divide-y divide-line">{items.map((x) => <Row key={x.bookId} x={x} />)}</ul></section>
          <p className="mt-6 flex items-center gap-2 text-sm text-muted"><HardDrive size={15} />{t('aud.storage', { s: mb(total), d: fmtDur(totalSec) })}</p>
        </>
      )}
      <p className="mt-4 text-xs text-muted">{t('aud.later')}</p>
    </div>
  );
}
