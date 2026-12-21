import { useEffect, useMemo, useState } from 'react';
import { Play, Pause, RotateCcw, RotateCw, SkipBack, SkipForward, Loader2, Moon, Bookmark, Volume2, BookOpen, Headphones, Sparkles, Trash2, AlertTriangle, CheckCircle2, Square, Plus, X, ScanText } from 'lucide-react';
import { useStore, useT, useLang } from '../store';
import { Button, Card, Chip } from '../components/ui';
import { BookCover } from '../components/books';
import type { AudioSettings, Book } from '../types';
import { fmtDate } from '../i18n';
import { get, put } from '../lib/storage';
import { audioText, type AudioText } from '../lib/audio/text';
import ListenDevice from './ListenDevice';
import {
  settingsOf, settingsKey, styleFor, audioIndex, chapterStatus, startAudioJob, stopAudioJob, retryFailed, useAudioJob, deleteAudio,
  ttsStatus, ttsVoices, synth, secondsFor, usdFor, AudioFail, type TtsStatus,
} from '../lib/audio/audiobook';
import { usePlayer, openAudiobook, togglePlay, seekBy, seekTo, setRate, setVolume, setSleep, goChapter, addMark, SPEEDS, fmtDur } from '../lib/audio/player';

const hrs = (sec: number, lang: string) => { const h = sec / 3600; return h >= 1 ? (lang === 'ar' ? `${h.toFixed(1)} ساعة` : `${h.toFixed(1)} h`) : (lang === 'ar' ? `${Math.max(1, Math.round(sec / 60))} دقيقة` : `${Math.max(1, Math.round(sec / 60))} min`); };
const fmtInt = (n: number, lang: string) => new Intl.NumberFormat(lang === 'ar' ? 'ar' : 'en').format(Math.round(n));
const money = (usd: number) => (usd < 0.01 ? '< $0.01' : `$${usd.toFixed(usd < 1 ? 2 : 1)}`);

/** A chapter's name: its own title, or the pages it covers. */
export const chTitle = (c: AudioText['chapters'][number] | undefined, i: number, t: (k: string, v?: any) => string) =>
  !c ? '' : c.title || (c.firstPage ? t('abk.pagesRange', { a: c.firstPage, b: c.lastPage }) : t('abk.chapterN', { i: i + 1, n: '' }).replace(/ (of|من) $/, ''));

/** Reading place → listening place (same chapter list as the reader for flow books; page ranges for PDFs). */
/** Reading place → chapter and passage of the listening text. */
export function readingPlace(book: Book, t: AudioText) {
  const pos = book.position || {};
  let ch = 0, segI = 0;
  if (book.format === 'pdf') {
    const page = pos.page || 1;
    ch = Math.max(0, t.chapters.findIndex((c) => (c.firstPage || 0) <= page && page <= (c.lastPage || 0)));
    const segs = t.chapters[ch]?.segs || [];
    segI = Math.max(0, segs.reduce((k, s, i) => ((s.page || 0) <= page ? i : k), 0));
  } else {
    ch = Math.min(pos.chapter || 0, t.chapters.length - 1);
    const segs = t.chapters[ch]?.segs || [];
    const end = segs[segs.length - 1]?.end || 1;
    const at = (pos.ratio || 0) * end;
    segI = Math.max(0, segs.reduce((k, s, i) => ((s.start || 0) <= at ? i : k), 0));
  }
  return { ch, segI };
}
function readingToListen(book: Book, t: AudioText, idx: Record<string, [number, number]>) {
  const pos = book.position || {};
  let ch = 0, segI = 0;
  if (book.format === 'pdf') {
    const page = pos.page || 1;
    ch = Math.max(0, t.chapters.findIndex((c) => (c.firstPage || 0) <= page && page <= (c.lastPage || 0)));
    const segs = t.chapters[ch]?.segs || [];
    segI = Math.max(0, segs.reduce((k, s, i) => ((s.page || 0) <= page ? i : k), 0));
  } else {
    ch = Math.min(pos.chapter || 0, t.chapters.length - 1);
    const segs = t.chapters[ch]?.segs || [];
    const end = segs[segs.length - 1]?.end || 1;
    const at = (pos.ratio || 0) * end;
    segI = Math.max(0, segs.reduce((k, s, i) => ((s.start || 0) <= at ? i : k), 0));
  }
  let sec = 0;
  for (const s of (t.chapters[ch]?.segs || []).slice(0, segI)) { const m = idx[s.h]; if (!m) break; sec += m[0]; }
  return { ch, t: sec };
}
/** Listening place → reading place. */
export function listenToReading(book: Book, t: AudioText, ch: number, segI: number) {
  const segs = t.chapters[ch]?.segs || [];
  const s = segs[Math.min(segI, segs.length - 1)];
  if (book.format === 'pdf') return { page: s?.page || t.chapters[ch]?.firstPage || 1 };
  const end = segs[segs.length - 1]?.end || 1;
  return { chapter: ch, ratio: Math.min(1, (s?.start || 0) / end), start: s?.start };
}

export default function ListenPage() {
  const t = useT();
  const lang = useLang();
  const s = useStore();
  const id = s.route.id!;
  const book = s.books[id];
  const [text, setText] = useState<AudioText | null>(null);
  const [prep, setPrep] = useState<number | null>(0);
  const [err, setErr] = useState('');
  const [statusErr, setStatusErr] = useState('');
  const [modePick, setModePick] = useState<'device' | 'ai' | null>(() => { try { const v = localStorage.getItem('ml-listen-mode'); return v === 'device' || v === 'ai' ? v : null; } catch { return null; } });
  const [idx, setIdx] = useState<Record<string, Record<string, [number, number]>>>({});
  const [status, setStatus] = useState<TtsStatus | null>(null);
  const [tab, setTab] = useState<'chapters' | 'voice' | 'marks'>('chapters');
  const p = usePlayer();
  const job = useAudioJob((x) => (x.job?.bookId === id ? x.job : null));

  useEffect(() => {
    if (!book) return;
    let off = false;
    setPrep(0);
    audioText(book, { onProgress: (x) => !off && setPrep(x) }).then((tx) => { if (!off) { setText(tx); setPrep(null); } }).catch((e) => { if (!off) { setErr(e?.message === 'no-file' ? t('abk.noFile') : String(e?.message || e)); setPrep(null); } });
    ttsStatus().then(setStatus).catch((e) => setStatusErr(e instanceof AudioFail ? t('abk.err.' + e.code) : ''));
    return () => { off = true; };
  }, [id]);
  // keep "spending today" current while audio is being made (every 5 passages, and when a run stops)
  const spendTick = job ? `${job.state}:${Math.floor(job.doneSegs / 5)}` : '';
  useEffect(() => { if (spendTick) ttsStatus().then(setStatus).catch(() => {}); }, [spendTick]);
  useEffect(() => {
    const load = () => audioIndex(id).then((v) => setIdx({ ...v }));
    load();
    const h = (e: any) => { if (e.detail?.bookId === id) load(); };
    window.addEventListener('ml-audio', h);
    return () => window.removeEventListener('ml-audio', h);
  }, [id]);
  // open this book in the player (paused) the first time
  useEffect(() => { const m = modePick ?? (status?.configured ? 'ai' : 'device'); if (m === 'ai' && text && book && p.bookId !== id) openAudiobook(book, undefined, false); }, [text, modePick, status]);

  if (!book) return null;
  const set = settingsOf(book, text?.lang || book.language || 'ar');
  const sk = settingsKey(set);
  const st = text ? chapterStatus(text, idx, sk) : [];
  const madeSec = st.reduce((n, c) => n + c.seconds, 0);
  const madeChars = text ? text.chapters.reduce((n, c) => n + c.segs.filter((x) => idx[sk]?.[x.h]).reduce((k, x) => k + x.text.length, 0), 0) : 0;
  const rate = madeChars > 2000 && madeSec ? madeChars / madeSec : undefined; // characters per second measured on this book
  const lng = text?.lang || 'ar';
  const fullSec = text ? secondsFor(text.chars, lng, rate) : 0;
  const leftChars = text ? text.chapters.reduce((n, c) => n + c.segs.filter((x) => !idx[sk]?.[x.h]).reduce((k, x) => k + x.text.length, 0), 0) : 0;
  const price = status?.prices?.[set.quality] || (set.quality === 'high' ? [0.5, 9] as [number, number] : [0.5, 6] as [number, number]);
  const leftSec = secondsFor(leftChars, lng, rate);
  const playingHere = p.bookId === id;
  const chapterSec = (i: number) => (st[i]?.done === st[i]?.total ? st[i].seconds : secondsFor(text!.chapters[i].chars, lng, rate));
  const remainingBook = text ? Math.max(0, (playingHere ? chapterSec(p.ch) - p.t : 0) + text.chapters.slice((playingHere ? p.ch : (book.listen?.ch || 0)) + 1).reduce((n, _c, k) => n + chapterSec(k + (playingHere ? p.ch : (book.listen?.ch || 0)) + 1), 0)) : 0;
  const readAt = text && idx[sk] ? readingToListen(book, text, idx[sk]) : null;

  const make = async (chs: number[]) => {
    setErr('');
    try {
      if ('Notification' in window && Notification.permission === 'default' && chs.length > 1) Notification.requestPermission().catch(() => {});
      await startAudioJob(book, chs);
    } catch (e: any) { setErr(e?.message === 'busy' ? t('abk.busy') : String(e?.message || e)); }
  };

  const mode = modePick ?? (status?.configured ? 'ai' : 'device');
  const pickMode = (m: 'device' | 'ai') => { setModePick(m); try { localStorage.setItem('ml-listen-mode', m); } catch { /* */ } };

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex flex-wrap gap-2">
        <Chip active={mode === 'device'} onClick={() => pickMode('device')}>{t('dvc.tab')}</Chip>
        <Chip active={mode === 'ai'} onClick={() => pickMode('ai')}>{t('dvc.tabAi')}</Chip>
      </div>
      {mode === 'device' ? (
        <>
          {err && <Card className="mb-4 !border-wine/30"><p className="flex items-start gap-2 text-sm text-wine"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{err}</p></Card>}
          {prep !== null && !err && <Card className="mb-4"><p className="flex items-center gap-2 text-sm text-muted"><Loader2 size={16} className="animate-spin" />{t('abk.preparing')}{prep ? ` ${Math.round(prep * 100)}%` : ''}</p></Card>}
          {text && <ListenDevice book={book} text={text} />}
        </>
      ) : (<>
      {statusErr && <Card className="mb-4 !border-wine/30"><p className="flex items-start gap-2 text-sm text-wine"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{statusErr} {t('dvc.tryFree')}</p></Card>}
      {/* the player */}
      <section className="mb-6 overflow-hidden rounded-3xl border border-line bg-card">
        <div className="flex flex-col gap-5 p-5 sm:flex-row sm:p-6">
          <BookCover book={book} size="lg" className="mx-auto w-40 shrink-0 shadow-xl sm:mx-0 sm:w-44" />
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-forest"><Headphones size={14} />{t('abk.audiobook')}</div>
            <h1 className="font-display text-2xl font-semibold leading-tight sm:text-3xl" dir="auto">{book.title}</h1>
            {book.authors[0] && <p className="text-muted" dir="auto">{book.authors.join('، ')}</p>}
            {text && <p className="mt-1 text-sm text-muted" dir="auto">{chTitle(text.chapters[playingHere ? p.ch : (book.listen?.ch || 0)], playingHere ? p.ch : (book.listen?.ch || 0), t)} · {t('abk.chapterN', { i: (playingHere ? p.ch : (book.listen?.ch || 0)) + 1, n: text.chapters.length })}</p>}

            <div className="mt-4">
              <input type="range" min={0} max={Math.max(1, p.dur)} step={1} value={playingHere ? p.t : 0} onChange={(e) => seekTo(+e.target.value)} disabled={!playingHere || p.missing}
                className="w-full accent-[rgb(var(--c-forest))]" aria-label={t('abk.position')} />
              <div className="flex justify-between text-xs tabular-nums text-muted">
                <span dir="ltr">{fmtDur(playingHere ? p.t : 0)}</span>
                <span dir="ltr">{playingHere && p.dur ? `-${fmtDur((p.dur - p.t) / (p.rate || 1))}` : '—'}</span>
              </div>
              {text && <p className="mt-1 text-center text-xs text-muted">{t('abk.bookLeft', { d: hrs(remainingBook / (p.rate || 1), lang) })}</p>}
            </div>

            <div className="mt-2 flex items-center justify-center gap-2 sm:gap-3" dir="ltr">
              <IconBtn label={t('abk.prevCh')} onClick={() => p.ch > 0 && goChapter(p.ch - 1)}><SkipBack size={20} /></IconBtn>
              <IconBtn label={t('abk.back15')} onClick={() => seekBy(-15)}><RotateCcw size={22} /><span className="absolute text-[9px] font-bold">15</span></IconBtn>
              <button type="button" onClick={() => (playingHere ? togglePlay() : openAudiobook(book))} disabled={p.loading || (playingHere && p.missing)} aria-label={p.playing ? t('rd.pause') : t('abk.play')}
                className="grid h-16 w-16 place-items-center rounded-full bg-forest text-ivory shadow-lg transition hover:scale-105 disabled:opacity-50">
                {p.loading || (playingHere && p.waiting) ? <Loader2 size={28} className="animate-spin" /> : playingHere && p.playing ? <Pause size={28} /> : <Play size={28} className="ms-1" />}
              </button>
              <IconBtn label={t('abk.fwd30')} onClick={() => seekBy(30)}><RotateCw size={22} /><span className="absolute text-[9px] font-bold">30</span></IconBtn>
              <IconBtn label={t('abk.nextCh')} onClick={() => text && p.ch + 1 < text.chapters.length && goChapter(p.ch + 1)}><SkipForward size={20} /></IconBtn>
            </div>
            {playingHere && p.missing && <p className="mt-2 text-center text-sm text-muted">{t('abk.notMadeYet')}</p>}
            {playingHere && p.waiting && <p className="mt-2 text-center text-sm text-muted">{t('abk.waitingNext')}</p>}

            <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
              {SPEEDS.map((r) => <Chip key={r} active={p.rate === r} onClick={() => setRate(r)}>{r}×</Chip>)}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-3 text-sm">
              <label className="flex items-center gap-2 text-muted"><Volume2 size={16} /><input type="range" min={0} max={1} step={0.05} value={p.volume} onChange={(e) => setVolume(+e.target.value)} className="w-24 accent-[rgb(var(--c-forest))]" aria-label={t('abk.volume')} /></label>
              <SleepMenu />
              <Button size="sm" variant="ghost" disabled={!playingHere || p.missing} onClick={() => { addMark(); s.toast(t('abk.marked')); }}><Bookmark size={15} />{t('abk.mark')}</Button>
            </div>
          </div>
        </div>
        {/* switch between reading and listening */}
        {text && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper/50 px-5 py-3 text-sm">
            {readAt && (book.position?.page || book.position?.chapter || book.position?.ratio) ? (
              <Button size="sm" variant="ghost" onClick={() => openAudiobook(book, readAt)}><Headphones size={15} />{t('abk.listenFromReading')}</Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => { const pos = listenToReading(book, text, playingHere ? p.ch : (book.listen?.ch || 0), playingHere ? p.seg : 0); s.openReader(book.id, pos); }}><BookOpen size={15} />{t('abk.readFromHere')}</Button>
            {book.listen?.at && <span className="ms-auto text-xs text-muted">{t('abk.lastListened', { d: fmtDate(lang, book.listen.at) })}</span>}
          </div>
        )}
      </section>

      {err && <Card className="mb-4 !border-wine/30"><p className="flex items-start gap-2 text-sm text-wine"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{err}</p></Card>}
      {prep !== null && !err && <Card className="mb-4"><p className="flex items-center gap-2 text-sm text-muted"><Loader2 size={16} className="animate-spin" />{t('abk.preparing')}{prep ? ` ${Math.round(prep * 100)}%` : ''}</p></Card>}

      {text && (
        <>
          {/* generation */}
          <GenerateCard book={book} text={text} st={st} leftSec={leftSec} leftChars={leftChars} fullSec={fullSec} price={price} status={status} job={job} onMake={make} lang={lang} />

          <div className="mb-4 flex gap-2">
            {(['chapters', 'voice', 'marks'] as const).map((k) => <Chip key={k} active={tab === k} onClick={() => setTab(k)}>{t('abk.tab.' + k)}</Chip>)}
          </div>
          {tab === 'chapters' && <Chapters book={book} text={text} st={st} lang={lang} onMake={make} job={job} />}
          {tab === 'voice' && <VoiceSetup book={book} set={set} lang={text.lang} status={status} hasAudio={madeSec > 0} />}
          {tab === 'marks' && <Marks book={book} text={text} />}
          <p className="mt-6 text-xs text-muted">{t(status?.provider === 'azure' ? 'abk.privacy.azure' : 'abk.privacy')}</p>
        </>
      )}
      </>)}
    </div>
  );
}

function IconBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" title={label} aria-label={label} onClick={onClick} className="relative grid h-12 w-12 place-items-center rounded-full text-ink hover:bg-paper">{children}</button>;
}

function SleepMenu() {
  const t = useT();
  const p = usePlayer();
  const [open, setOpen] = useState(false);
  const left = p.sleepAt ? Math.max(0, Math.round((p.sleepAt - Date.now()) / 60000)) : null;
  return (
    <div className="relative">
      <Button size="sm" variant={p.sleepAt || p.sleepEndOfChapter ? 'outline' : 'ghost'} onClick={() => setOpen(!open)}><Moon size={15} />{p.sleepEndOfChapter ? t('abk.sleepChapterOn') : left !== null ? t('abk.sleepIn', { m: left }) : t('abk.sleep')}</Button>
      {open && (
        <div className="absolute bottom-full z-20 mb-2 w-48 rounded-2xl border border-line bg-card p-1.5 shadow-lg">
          {[15, 30, 45, 60].map((m) => <button key={m} type="button" className="block w-full rounded-xl px-3 py-2 text-start text-sm hover:bg-paper" onClick={() => { setSleep(m); setOpen(false); }}>{t('abk.sleepMin', { m })}</button>)}
          <button type="button" className="block w-full rounded-xl px-3 py-2 text-start text-sm hover:bg-paper" onClick={() => { setSleep('chapter'); setOpen(false); }}>{t('abk.sleepChapter')}</button>
          <button type="button" className="block w-full rounded-xl px-3 py-2 text-start text-sm text-muted hover:bg-paper" onClick={() => { setSleep(null); setOpen(false); }}>{t('abk.sleepOff')}</button>
        </div>
      )}
    </div>
  );
}

function GenerateCard({ book, text, st, leftSec, leftChars, fullSec, price, status, job, onMake, lang }: any) {
  const t = useT();
  const p = usePlayer();
  const allDone = st.every((c: any) => c.done === c.total);
  const missingPages = text.chapters.reduce((n: number, c: any) => n + (c.missingPages || 0), 0);
  const ocrPages = text.chapters.reduce((n: number, c: any) => n + (c.ocrPages || 0), 0);
  const chNow = p.bookId === book.id ? p.ch : (book.listen?.ch || 0);
  const chLeftChars = text.chapters[chNow]?.segs.reduce((n: number, x: any, i: number) => n + (i >= st[chNow]?.done ? x.text.length : 0), 0) || 0;
  const eta = job?.secPerSeg ? (job.totalSegs - job.doneSegs) * job.secPerSeg : null;
  return (
    <Card className="mb-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-medium">{t('abk.length', { d: hrs(fullSec, lang) })}</span>
        <span className="text-muted">{t('abk.made', { p: Math.round(((text.chars - leftChars) / Math.max(1, text.chars)) * 100) })}</span>
        {status && (status.freeTier
          ? <span className="text-muted">{t('abk.monthFree', { u: fmtInt(status.monthChars || 0, lang), f: fmtInt(status.monthFree || 0, lang) })}</span>
          : <span className="text-muted">{t('abk.today', { s: money(status.spentToday), l: `$${status.dailyLimit}` })}</span>)}
      </div>
      {missingPages > 0 && <p className="mt-2 flex items-start gap-2 text-sm text-[#b07a2a]"><ScanText size={15} className="mt-0.5 shrink-0" />{t('abk.scanned', { n: missingPages })}</p>}
      {ocrPages > 0 && <p className="mt-1 flex items-start gap-2 text-xs text-muted"><ScanText size={14} className="mt-0.5 shrink-0" />{t('abk.ocrUsed', { n: ocrPages })}</p>}
      {job?.failed.length > 0 && job.state !== 'running' && (
        <p className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-wine/10 px-3 py-2 text-sm text-wine">
          <AlertTriangle size={15} className="shrink-0" />{t('abk.failedN', { n: job.failed.length })}
          <Button size="sm" variant="outline" onClick={retryFailed}>{t('abk.retry')}</Button>
        </p>
      )}
      {job?.failed.length > 0 && job.state === 'running' && <p className="mt-2 text-sm text-wine">{t('abk.failedN', { n: job.failed.length })}</p>}
      {job && job.state !== 'done' && job.state !== 'stopped' ? (
        <div className="mt-3">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>{job.state === 'running' ? t('abk.making', { c: job.ch + 1, d: job.doneSegs, n: job.totalSegs }) : job.state === 'paused-limit' ? t(job.error === 'monthly-limit' ? 'abk.pausedMonth' : 'abk.pausedLimit') : t('abk.err.' + (job.error || 'failed'))}</span>
            <span className="text-muted">{job.usd ? money(job.usd) : ''}{eta && job.state === 'running' ? ` · ${t('abk.eta', { d: hrs(eta, lang) })}` : ''}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-line"><div className="h-full bg-forest transition-all" style={{ width: `${(job.doneSegs / Math.max(1, job.totalSegs)) * 100}%` }} /></div>
          <div className="mt-2 flex gap-2">
            {job.state === 'running' ? <Button size="sm" variant="ghost" onClick={stopAudioJob}><Square size={14} />{t('ocr.stop')}</Button> : <Button size="sm" variant="ghost" onClick={() => onMake(job.chapters)}>{t('abk.continueMaking')}</Button>}
          </div>
          <p className="mt-2 text-xs text-muted">{t('abk.keepOpen')}</p>
        </div>
      ) : allDone ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-forest"><CheckCircle2 size={16} />{t('abk.allMade')}</p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {chLeftChars > 0 && <Button size="sm" variant="primary" onClick={() => onMake([chNow])}><Sparkles size={15} />{t('abk.makeChapter', { c: chNow + 1, d: hrs(secondsFor(chLeftChars, text.lang), lang), u: status?.freeTier ? t('abk.freeCost') : money(usdFor(secondsFor(chLeftChars, text.lang), chLeftChars, price)) })}</Button>}
          <Button size="sm" variant={chLeftChars > 0 ? 'outline' : 'primary'} onClick={() => onMake(text.chapters.map((_: any, i: number) => i).filter((i: number) => st[i].done < st[i].total))}>
            <Sparkles size={15} />{t('abk.makeAll', { d: hrs(leftSec, lang), u: status?.freeTier ? t('abk.freeCost') : money(usdFor(leftSec, leftChars, price)) })}
          </Button>
        </div>
      )}
    </Card>
  );
}

function Chapters({ book, text, st, lang, onMake, job }: { book: Book; text: AudioText; st: { done: number; total: number; seconds: number }[]; lang: 'en' | 'ar'; onMake: (c: number[]) => void; job: any }) {
  const t = useT();
  const p = usePlayer();
  const [confirmDel, setConfirmDel] = useState(false);
  const mine = p.bookId === book.id;
  return (
    <Card className="!p-2">
      <ul className="divide-y divide-line">
        {text.chapters.map((c, i) => {
          const x = st[i]; const full = x.done === x.total && x.total > 0; const some = x.done > 0;
          const now = mine && p.ch === i;
          return (
            <li key={i} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 ${now ? 'bg-forest/5' : ''}`}>
              <button type="button" disabled={!some} onClick={() => (mine ? goChapter(i) : openAudiobook(book, { ch: i, t: 0 }))} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-paper text-ink disabled:opacity-40" aria-label={t('abk.play')}>
                {now && p.playing ? <Pause size={15} /> : <Play size={15} className="ms-0.5" />}
              </button>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" dir="auto">{chTitle(c, i, t)}</div>
                <div className="text-xs text-muted">
                  {c.skipped ? t('abk.skippedContents') : full ? fmtDur(x.seconds) : some ? t('abk.partly', { p: Math.round((x.done / x.total) * 100) }) : x.total ? t('abk.notMade') : t('abk.noText')}
                  {c.missingPages ? ` · ${t('abk.scannedShort', { n: c.missingPages })}` : ''}
                  {job?.state === 'running' && job.ch === i ? ` · ${t('abk.makingNow')}` : ''}
                </div>
              </div>
              {full ? <CheckCircle2 size={16} className="shrink-0 text-forest" /> : x.total > 0 && <Button size="sm" variant="ghost" onClick={() => onMake([i])}>{t('abk.make')}</Button>}
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line px-3 pt-3 text-sm">
        {!confirmDel ? <Button size="sm" variant="ghost" onClick={() => setConfirmDel(true)}><Trash2 size={14} />{t('abk.deleteAudio')}</Button> : (
          <><span className="text-wine">{t('abk.deleteSure')}</span>
            <Button size="sm" variant="danger" onClick={async () => { await deleteAudio(book.id); setConfirmDel(false); }}>{t('abk.deleteYes')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmDel(false)}>{t('cancel')}</Button></>
        )}
      </div>
    </Card>
  );
}

const SAMPLE = {
  ar: 'في تلك الليلة، جلس عند النافذة يتأمّل المدينة النائمة، وقال لنفسه: غداً يبدأ كل شيء من جديد.',
  en: 'That night he sat by the window, watching the sleeping city, and told himself: tomorrow, everything begins again.',
};
let previewAudio: HTMLAudioElement | null = null;

function VoiceSetup({ book, set, lang, status, hasAudio }: { book: Book; set: AudioSettings; lang: string; status: TtsStatus | null; hasAudio: boolean }) {
  const t = useT();
  const s = useStore();
  const [voices, setVoices] = useState<{ builtIn: any[]; extra: any[] } | null>(null);
  const [busy, setBusy] = useState('');
  const [verr, setVerr] = useState('');
  const [pf, setPf] = useState({ from: '', to: '' });
  useEffect(() => { ttsVoices(lang).then(setVoices).catch((e) => setVerr(e instanceof AudioFail ? t('abk.err.' + e.code) : String(e))); }, [lang]);
  const update = (patch: Partial<AudioSettings>) => s.updateBook(book.id, { audio: { ...set, ...patch } });

  const preview = async (voice: string) => {
    setBusy(voice); setVerr('');
    try {
      const key = `abk:prev:${voice}:${lang}:${set.quality}:${set.mode}:${set.preset}:${set.pace}`;
      let blob = await get<Blob>('content', key);
      if (!blob) { blob = (await synth(SAMPLE[lang === 'ar' ? 'ar' : 'en'], voice, styleFor(set, lang), set.quality, undefined, set, lang)).blob; await put('content', key, blob); }
      previewAudio?.pause();
      previewAudio = new Audio(URL.createObjectURL(blob));
      await previewAudio.play();
    } catch (e: any) { setVerr(e instanceof AudioFail ? t('abk.err.' + e.code) : String(e?.message || e)); }
    finally { setBusy(''); }
  };
  const groups = useMemo(() => {
    const list = voices?.builtIn || [];
    return [['female', list.filter((v) => v.gender === 'female')], ['male', list.filter((v) => v.gender === 'male')]] as const;
  }, [voices]);
  const styleWord = (v: any) => (lang === 'ar' ? t('voice.' + String(v.style).toLowerCase().replace(/[^a-z]/g, '')) : v.style);

  return (
    <div className="space-y-5">
      {hasAudio && <p className="rounded-2xl bg-paper px-4 py-3 text-sm text-muted">{t('abk.changeNote')}</p>}
      <Card>
        <h3 className="mb-2 font-semibold">{t('abk.mode')}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {(['single', 'expressive'] as const).map((m) => (
            <button key={m} type="button" onClick={() => update({ mode: m })} className={`rounded-2xl border p-3 text-start ${set.mode === m ? 'border-forest bg-forest/5' : 'border-line'}`}>
              <div className="font-medium">{t('abk.mode.' + m)}</div><div className="text-sm text-muted">{t('abk.mode.' + m + '.d')}</div>
            </button>
          ))}
        </div>
        {status?.provider === 'azure' && <p className="mt-2 text-xs text-muted">{t('abk.azureExpressive')}</p>}
        <p className="mt-2 text-xs text-muted">{t('abk.multiLater')}</p>
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">{t('abk.styleTitle')}</h3>
        <div className="mb-3 flex flex-wrap gap-1.5">{(['story', 'calm', 'academic', 'bright'] as const).map((k) => <Chip key={k} active={set.preset === k} onClick={() => update({ preset: k })}>{t('abk.preset.' + k)}</Chip>)}</div>
        <h4 className="mb-1 text-sm font-medium">{t('abk.pace')}</h4>
        <div className="mb-3 flex flex-wrap gap-1.5">{(['relaxed', 'normal', 'brisk'] as const).map((k) => <Chip key={k} active={set.pace === k} onClick={() => update({ pace: k })}>{t('abk.pace.' + k)}</Chip>)}</div>
        {(status?.qualities?.length ?? 2) > 1 && <>
          <h4 className="mb-1 text-sm font-medium">{t('abk.quality')}</h4>
          <div className="flex flex-wrap gap-1.5">
            {(['standard', 'high'] as const).map((k) => <Chip key={k} active={set.quality === k} onClick={() => update({ quality: k })}>{t('abk.quality.' + k)}{status?.prices && !status.freeTier ? ` · ~$${usdFor(3600, 3600 * (lang === 'ar' ? 13 : 15), status.prices[k]).toFixed(2)}/${lang === 'ar' ? 'ساعة' : 'h'}` : ''}</Chip>)}
          </div>
        </>}
      </Card>
      <Card>
        <h3 className="mb-1 font-semibold">{t('abk.voice')}</h3>
        <p className="mb-3 text-sm text-muted">{t('abk.voiceHint')}</p>
        {verr && <p className="mb-2 text-sm text-wine">{verr}</p>}
        {!voices && !verr && <Loader2 size={18} className="animate-spin text-muted" />}
        {groups.map(([g, list]) => list.length > 0 && (
          <div key={g} className="mb-4">
            <h4 className="mb-2 text-sm font-medium text-muted">{t('abk.voices.' + g)}</h4>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {list.map((v: any) => (
                <div key={v.id} className={`flex items-center gap-2 rounded-2xl border p-2 ${set.voice === v.id ? 'border-forest bg-forest/5' : 'border-line'}`}>
                  <button type="button" onClick={() => preview(v.id)} disabled={!!busy} aria-label={t('abk.listenSample')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-paper">
                    {busy === v.id ? <Loader2 size={15} className="animate-spin" /> : <Play size={14} className="ms-0.5" />}
                  </button>
                  <button type="button" onClick={() => update({ voice: v.id })} className="min-w-0 flex-1 text-start">
                    <div className="truncate text-sm font-medium">{v.label}</div><div className="truncate text-xs text-muted">{styleWord(v)}</div>
                  </button>
                </div>
              ))}
            </div>
          </div>
        ))}
        {voices?.extra?.length ? (
          <div>
            <h4 className="mb-2 text-sm font-medium text-muted">{t('abk.voices.extra')}</h4>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {voices.extra.map((v: any) => (
                <div key={v.id} className={`flex items-center gap-2 rounded-2xl border p-2 ${set.voice === v.id ? 'border-forest bg-forest/5' : 'border-line'}`}>
                  <button type="button" onClick={() => preview(v.id)} disabled={!!busy} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-paper">{busy === v.id ? <Loader2 size={15} className="animate-spin" /> : <Play size={14} className="ms-0.5" />}</button>
                  <button type="button" onClick={() => update({ voice: v.id })} className="min-w-0 flex-1 text-start"><div className="truncate text-sm font-medium">{v.label}</div><div className="truncate text-xs text-muted">{[v.accent, v.gender, v.style].filter(Boolean).join(' · ')}</div></button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <p className="mt-2 text-xs text-muted">{t(status?.freeTier ? 'abk.previewFree' : 'abk.previewCost')}</p>
      </Card>
      <Card>
        <h3 className="mb-1 font-semibold">{t('abk.pron')}</h3>
        <p className="mb-3 text-sm text-muted">{t('abk.pronHint')}</p>
        {(set.pron || []).map((r, i) => (
          <div key={i} className="mb-1 flex items-center gap-2 text-sm" dir="auto">
            <span className="rounded bg-paper px-2 py-0.5">{r.from}</span><span className="text-muted">→</span><span className="rounded bg-paper px-2 py-0.5">{r.to}</span>
            <button type="button" className="ms-auto p-1 text-muted hover:text-wine" onClick={() => update({ pron: (set.pron || []).filter((_, k) => k !== i) })} aria-label={t('delete')}><X size={14} /></button>
          </div>
        ))}
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (pf.from.trim() && pf.to.trim()) { update({ pron: [...(set.pron || []), { from: pf.from.trim(), to: pf.to.trim() }] }); setPf({ from: '', to: '' }); } }}>
          <input className="field !min-h-[38px] flex-1" dir="auto" placeholder={t('abk.pronFrom')} value={pf.from} onChange={(e) => setPf({ ...pf, from: e.target.value })} />
          <input className="field !min-h-[38px] flex-1" dir="auto" placeholder={t('abk.pronTo')} value={pf.to} onChange={(e) => setPf({ ...pf, to: e.target.value })} />
          <Button type="submit" size="sm"><Plus size={14} />{t('add')}</Button>
        </form>
      </Card>
    </div>
  );
}

function Marks({ book, text }: { book: Book; text: AudioText }) {
  const t = useT();
  const lang = useLang();
  const s = useStore();
  const set = settingsOf(book, text.lang);
  const marks = [...(set.marks || [])].sort((a, b) => b.at - a.at);
  if (!marks.length) return <Card><p className="text-sm text-muted">{t('abk.noMarks')}</p></Card>;
  return (
    <Card className="!p-2">
      <ul className="divide-y divide-line">
        {marks.map((m) => (
          <li key={m.at} className="flex items-center gap-3 px-3 py-2.5">
            <Bookmark size={16} className="shrink-0 text-forest" />
            <button type="button" className="min-w-0 flex-1 text-start" onClick={() => openAudiobook(book, { ch: m.ch, t: m.t })}>
              <div className="truncate text-sm" dir="auto">{chTitle(text.chapters[m.ch], m.ch, t)} · {fmtDur(m.t)}</div>
              <div className="text-xs text-muted">{fmtDate(lang, m.at)}</div>
            </button>
            <button type="button" className="p-1 text-muted hover:text-wine" aria-label={t('delete')} onClick={() => s.updateBook(book.id, { audio: { ...set, marks: (set.marks || []).filter((x) => x.at !== m.at) } })}><X size={15} /></button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

