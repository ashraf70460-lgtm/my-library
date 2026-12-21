// Free listening with the device's own voice: same chapters, place saved, nothing sent anywhere.
import { useEffect, useState } from 'react';
import { Play, Pause, RotateCcw, RotateCw, SkipBack, SkipForward, BookOpen, Headphones, Moon, Smartphone, Volume2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useStore, useT } from '../store';
import { Button, Card, Chip } from '../components/ui';
import { BookCover } from '../components/books';
import type { Book } from '../types';
import type { AudioText } from '../lib/audio/text';
import { useDevice, deviceListen, devicePause, deviceResume, deviceSkip, deviceRate, deviceSleep } from '../lib/audio/device';
import { useTts, listVoices, onVoicesChanged, setVoice, testVoice } from '../reader/tts';
import { SPEEDS } from '../lib/audio/player';
import { chTitle, listenToReading, readingPlace } from './Listen';
import { SpeechSettings } from '../components/SpeechSettings';

const errKey = (code: string) => (code === 'not-allowed' ? 'dvc.err.notAllowed' : code === 'network' ? 'dvc.err.network' : code === 'unsupported' ? 'dvc.unsupported' : 'dvc.err.engine');

export default function ListenDevice({ book, text }: { book: Book; text: AudioText }) {
  const t = useT();
  const s = useStore();
  const d = useDevice();
  const tts = useTts();
  const [, setTick] = useState(0);
  const [test, setTest] = useState<string | null>(null);
  useEffect(() => onVoicesChanged(() => setTick((x) => x + 1)), []);
  const lang = text.lang === 'ar' ? 'ar' : 'en';
  const voices = listVoices(lang);
  const chosen = voices.find((v) => v.voiceURI === tts.voices[lang]) || voices[0];
  const here = d.bookId === book.id;
  const saved = book.listenDevice;
  const ch = here ? d.ch : saved?.ch || 0;
  const seg = here ? d.seg : saved?.seg || 0;
  const readAt = readingPlace(book, text);
  const total = Math.max(1, text.chars);
  const done = text.chapters.slice(0, ch).reduce((n, c) => n + c.segs.reduce((k, x) => k + x.text.length, 0), 0)
    + (text.chapters[ch]?.segs || []).slice(0, seg).reduce((k, x) => k + x.text.length, 0);
  const pct = Math.min(100, Math.round((done / total) * 100));
  const hasText = text.chapters[ch]?.segs.length > 0;

  const start = (c = ch, sg = seg) => deviceListen(book, text, c, sg);
  const toggle = () => { if (here && d.playing) devicePause(); else if (!(here && deviceResume())) start(); };
  const goCh = (delta: number) => { let c = ch + delta; while (c >= 0 && c < text.chapters.length && !text.chapters[c].segs.length) c += delta; if (c >= 0 && c < text.chapters.length) start(c, 0); };

  if (!tts.supported) return <Card><p className="text-sm text-wine">{t('dvc.unsupported')}</p></Card>;
  return (
    <>
      <section className="mb-6 overflow-hidden rounded-3xl border border-line bg-card">
        <div className="flex flex-col gap-5 p-5 sm:flex-row sm:p-6">
          <BookCover book={book} size="lg" className="mx-auto w-40 shrink-0 shadow-xl sm:mx-0 sm:w-44" />
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-forest"><Smartphone size={14} />{t('dvc.title')}</div>
            <h1 className="font-display text-2xl font-semibold leading-tight sm:text-3xl" dir="auto">{book.title}</h1>
            {book.authors[0] && <p className="text-muted" dir="auto">{book.authors.join('، ')}</p>}
            <p className="mt-1 flex flex-wrap gap-x-2 text-sm text-muted"><bdi>{chTitle(text.chapters[ch], ch, t)}</bdi><span>·</span><bdi>{t('abk.chapterN', { i: ch + 1, n: text.chapters.length })}</bdi><span>·</span><bdi>{t('dvc.pct', { p: pct })}</bdi></p>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full bg-forest" style={{ width: `${pct}%` }} /></div>

            <div className="mt-3 min-h-[4.5rem] rounded-2xl bg-paper px-4 py-3 text-[1.05rem] leading-relaxed" dir="auto">
              {here && d.sentence ? d.sentence : <span className="text-sm text-muted">{hasText ? t('dvc.hint') : t('abk.noText')}</span>}
            </div>

            {tts.error && here && <p className="mt-2 flex items-start gap-2 text-sm text-wine"><AlertTriangle size={15} className="mt-0.5 shrink-0" />{t(errKey(tts.error))}</p>}
            <div className="mt-4 flex items-center justify-center gap-2 sm:gap-4" dir="ltr">
              <button type="button" onClick={() => goCh(-1)} className="grid h-11 w-11 place-items-center rounded-full hover:bg-paper" aria-label={t('abk.prevCh')}><SkipBack size={20} /></button>
              <button type="button" onClick={() => deviceSkip(-2)} disabled={!here} className="grid h-11 w-11 place-items-center rounded-full hover:bg-paper disabled:opacity-40" aria-label={t('dvc.back')}><RotateCcw size={20} /></button>
              <button type="button" onClick={toggle} className="grid h-16 w-16 place-items-center rounded-full bg-forest text-white shadow-lg disabled:opacity-40" aria-label={here && d.playing ? t('dvc.pause') : t('abk.play')}>
                {here && d.playing ? <Pause size={28} /> : <Play size={28} className="ms-1" />}
              </button>
              <button type="button" onClick={() => deviceSkip(2)} disabled={!here} className="grid h-11 w-11 place-items-center rounded-full hover:bg-paper disabled:opacity-40" aria-label={t('dvc.fwd')}><RotateCw size={20} /></button>
              <button type="button" onClick={() => goCh(1)} className="grid h-11 w-11 place-items-center rounded-full hover:bg-paper" aria-label={t('abk.nextCh')}><SkipForward size={20} /></button>
            </div>

            <div className="mt-3 flex flex-wrap justify-center gap-1.5">
              {SPEEDS.map((r) => <Chip key={r} active={Math.abs(tts.rate - r) < 0.01} onClick={() => deviceRate(r)}>{r}×</Chip>)}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5 text-sm">
              <Moon size={15} className="text-muted" />
              {([null, 15, 30, 60, 'chapter'] as const).map((m) => (
                <Chip key={String(m)} active={d.sleepMin === m} onClick={() => deviceSleep(m)}>
                  {m === null ? t('abk.sleepOff') : m === 'chapter' ? t('dvc.endChapter') : t('dvc.min', { m })}
                </Chip>
              ))}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper/60 px-5 py-3">
          <Button size="sm" variant="ghost" onClick={() => start(readAt.ch, readAt.segI)}><Headphones size={15} />{t('abk.listenFromReading')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { devicePause(); s.openReader(book.id, listenToReading(book, text, ch, seg)); }}><BookOpen size={15} />{t('abk.readFromHere')}</Button>
        </div>
      </section>

      <Card className="mb-5">
        <h3 className="mb-2 font-semibold">{t('dvc.voice')}</h3>
        {voices.length ? (
          <select className="field w-full" value={chosen?.voiceURI} onChange={(e) => setVoice(lang, e.target.value)} dir="auto">
            {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name}{v.localService ? '' : ` — ${t('dvc.online')}`}</option>)}
          </select>
        ) : <p className="text-sm text-wine">{t(lang === 'ar' ? 'dvc.noArabic' : 'dvc.noVoice')}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => { setTest('…'); testVoice(lang, lang === 'ar' ? 'مرحباً، هذا اختبار لصوت جهازك.' : 'Hello, this is a test of your device voice.', setTest); }}><Volume2 size={15} />{t('dvc.test')}</Button>
          {test === 'ok' && <span className="flex items-center gap-1 text-sm text-forest"><CheckCircle2 size={15} />{t('dvc.testOk')}</span>}
          {test && test !== 'ok' && test !== '…' && <span className="text-sm text-wine">{t(errKey(test))} <span className="text-xs text-muted" dir="ltr">({test})</span></span>}
        </div>
        <p className="mt-2 text-xs text-muted">{t('dvc.found', { n: (typeof speechSynthesis !== 'undefined' ? speechSynthesis.getVoices().length : 0), a: voices.length })}</p>
        <p className="mt-1 text-xs text-muted">{t('dvc.voiceHint')}</p>
      </Card>

      <SpeechSettings book={book} lang={lang} />

      <Card className="mb-5 !p-0">
        <ul className="divide-y divide-line">
          {text.chapters.map((c, i) => (
            <li key={i} className={`flex items-center gap-3 px-4 py-2.5 ${i === ch ? 'bg-paper' : ''}`}>
              <button type="button" disabled={!c.segs.length} onClick={() => start(i, 0)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-paper disabled:opacity-40" aria-label={t('abk.play')}><Play size={14} className="ms-0.5" /></button>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" dir="auto">{chTitle(c, i, t)}</div>
                {!c.segs.length && <div className="text-xs text-muted">{c.skipped === 'contents' ? t('abk.skippedContents') : t('abk.noText')}</div>}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <p className="text-xs text-muted">{t('dvc.privacy')}</p>
    </>
  );
}
