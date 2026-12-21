import { Play, Pause, Loader2 } from 'lucide-react';
import { useStore, useT } from '../store';
import { BookCover } from './books';
import { usePlayer, togglePlay, fmtDur } from '../lib/audio/player';
import { useDevice, devicePause, deviceResume, deviceListen, deviceText, deviceStop } from '../lib/audio/device';
import { X } from 'lucide-react';

/** Small player bar shown on every other page while an audiobook is open. */
export function MiniPlayer() {
  const t = useT();
  const s = useStore();
  const p = usePlayer();
  const d = useDevice();
  const dbook = d.bookId ? s.books[d.bookId] : null;
  if (dbook && !s.readerBookId && !(s.route.name === 'listen' && s.route.id === dbook.id)) {
    const toggle = () => { if (d.playing) devicePause(); else if (!deviceResume()) { const tx = deviceText(); if (tx) deviceListen(dbook, tx, d.ch, d.seg); } };
    return (
      <div className="fixed inset-x-2 bottom-20 z-30 mx-auto flex max-w-xl items-center gap-3 rounded-2xl border border-line bg-card p-2 shadow-lg lg:bottom-4 lg:start-[calc(var(--sidebar,16rem)+1rem)]">
        <button type="button" onClick={() => s.navigate({ name: 'listen', id: dbook.id })} className="flex min-w-0 flex-1 items-center gap-3 text-start">
          <BookCover book={dbook} size="sm" className="w-10 shrink-0" />
          <div className="min-w-0"><div className="truncate text-sm font-medium" dir="auto">{dbook.title}</div><div className="truncate text-xs text-muted" dir="auto">{t('dvc.title')}</div></div>
        </button>
        <button type="button" onClick={toggle} aria-label={d.playing ? t('rd.pause') : t('abk.play')} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-forest text-ivory">
          {d.playing ? <Pause size={18} /> : <Play size={18} className="ms-0.5" />}
        </button>
        <button type="button" onClick={deviceStop} aria-label={t('close')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-paper"><X size={16} /></button>
      </div>
    );
  }
  const book = p.bookId ? s.books[p.bookId] : null;
  if (!book || (s.route.name === 'listen' && s.route.id === book.id) || s.readerBookId) return null;
  return (
    <div className="fixed inset-x-2 bottom-20 z-30 mx-auto flex max-w-xl items-center gap-3 rounded-2xl border border-line bg-card p-2 shadow-lg lg:bottom-4 lg:start-[calc(var(--sidebar,16rem)+1rem)]">
      <button type="button" onClick={() => s.navigate({ name: 'listen', id: book.id })} className="flex min-w-0 flex-1 items-center gap-3 text-start">
        <BookCover book={book} size="sm" className="w-10 shrink-0" />
        <div className="min-w-0"><div className="truncate text-sm font-medium" dir="auto">{book.title}</div><div className="text-xs tabular-nums text-muted"><span dir="ltr">{fmtDur(p.t)} / {fmtDur(p.dur)}</span></div></div>
      </button>
      <button type="button" onClick={togglePlay} disabled={p.missing} aria-label={p.playing ? t('rd.pause') : t('abk.play')} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-forest text-ivory disabled:opacity-50">
        {p.loading || p.waiting ? <Loader2 size={18} className="animate-spin" /> : p.playing ? <Pause size={18} /> : <Play size={18} className="ms-0.5" />}
      </button>
    </div>
  );
}
