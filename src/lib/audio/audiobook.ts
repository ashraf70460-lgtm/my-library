// Audiobooks: narration settings, the voice server, audio kept on this device, and background generation.
// The original book file is never changed; audio can be deleted without touching the book.
import { create } from 'zustand';
import type { AudioSettings, Book } from '../../types';
import { useStore } from '../../store';
import { get, put, del, allKeys, lsGet, lsSet } from '../storage';
import { cloudConfig } from '../cloud';
import { audioText, fp, type AudioText } from './text';
import { speechText } from '../speech';

// Which voice service the app server uses (remembered from the last status check), and its default voices.
type ProviderInfo = { provider: 'azure' | 'gemini'; defaults: { ar: string; en: string } };
const GEMINI_INFO: ProviderInfo = { provider: 'gemini', defaults: { ar: 'Charon', en: 'Kore' } };
export const providerInfo = (): ProviderInfo => lsGet<ProviderInfo | null>('ml-tts-provider', null) || GEMINI_INFO;
const isAzureVoice = (v: string) => /^[a-z]{2,3}-[A-Z]{2}-\w+Neural$/.test(v);
export const DEFAULT_SETTINGS = (lang: string): AudioSettings => ({ voice: providerInfo().defaults[lang === 'ar' ? 'ar' : 'en'], mode: 'single', quality: 'standard', preset: 'story', pace: 'normal' });
export const settingsOf = (b: Book, lang: string): AudioSettings => {
  const s = { ...DEFAULT_SETTINGS(lang), ...(b.audio || {}) };
  // a voice chosen for the other service can't be used: fall back to this service's default voice
  const azure = providerInfo().provider === 'azure';
  if (azure !== isAzureVoice(s.voice)) s.voice = DEFAULT_SETTINGS(lang).voice;
  if (azure) s.quality = 'standard';
  return s;
};
/** Everything that changes the sound; a new value means new audio (the old audio stays until deleted). */
export const settingsKey = (s: AudioSettings) => fp([s.voice, s.mode, s.quality, s.preset, s.pace, JSON.stringify(s.pron || [])].join('|'));

const PRESET = {
  story: { en: 'a warm, engaging literary storyteller', ar: 'راوٍ أدبي دافئ وجذّاب' },
  calm: { en: 'a calm, gentle, soothing narrator', ar: 'راوٍ هادئ ولطيف ومريح' },
  academic: { en: 'a clear, measured, educational narrator', ar: 'راوٍ واضح ومتّزن بأسلوب تعليمي' },
  bright: { en: 'a lively, bright, energetic narrator', ar: 'راوٍ حيوي ومشرق' },
};
const PACE = { relaxed: 'at an unhurried pace with natural pauses between paragraphs', normal: 'at a natural audiobook pace', brisk: 'at a brisk, flowing pace' };

/** The delivery instruction sent with each passage. The passage itself is read word for word. */
export function styleFor(s: AudioSettings, lang: string): string {
  const who = PRESET[s.preset][lang === 'ar' ? 'ar' : 'en'];
  const tongue = lang === 'ar' ? ' Read in Modern Standard Arabic (فصحى) with correct, careful pronunciation.' : '';
  return s.mode === 'expressive'
    ? `Audiobook narration by ${who}, ${PACE[s.pace]}. Let the feeling follow the passage (suspense, sadness, excitement, calm), but keep the same narrator voice throughout and never act out separate characters.${tongue}`
    : `Audiobook narration by ${who}, ${PACE[s.pace]}. Keep one steady, consistent narrator voice and tone throughout, including dialogue.${tongue}`;
}
/** The passage as it should be said: your pronunciation list, abbreviations, numbers and symbols (see lib/speech). */
export const applyPron = (text: string, s: AudioSettings, lang = 'ar') => speechText(text, lang, s.pron || []);

// ---------- the voice server ----------
export type AudioError = 'no-passcode' | 'unauthorized' | 'not-configured' | 'daily-limit' | 'monthly-limit' | 'provider-key' | 'provider-busy' | 'provider-failed' | 'offline' | 'failed' | 'locked';
export class AudioFail extends Error { constructor(public code: AudioError, msg?: string) { super(msg || code); } }

export interface TtsStatus {
  configured: boolean; spentToday: number; dailyLimit: number; prices?: { standard: [number, number]; high: [number, number] };
  provider?: 'azure' | 'gemini'; defaults?: { ar: string; en: string }; qualities?: string[];
  freeTier?: boolean; monthChars?: number; monthFree?: number;
}
export async function ttsStatus(): Promise<TtsStatus> {
  const key = cloudConfig().key;
  if (!key) throw new AudioFail('no-passcode');
  const r = await fetch('/api/tts', { headers: { 'x-library-key': key } }).catch(() => null);
  if (!r) throw new AudioFail('offline');
  if (r.status === 401) throw new AudioFail('unauthorized');
  if (r.status === 423) throw new AudioFail('locked');
  const st: TtsStatus = await r.json();
  if (st.provider && st.defaults) lsSet('ml-tts-provider', { provider: st.provider, defaults: st.defaults });
  return st;
}
export async function ttsVoices(lang: string): Promise<{ builtIn: { id: string; label: string; style: string; gender: string }[]; extra: { id: string; label: string; gender?: string; accent?: string; style?: string }[] }> {
  const key = cloudConfig().key;
  if (!key) throw new AudioFail('no-passcode');
  const r = await fetch(`/api/tts?op=voices&lang=${lang}`, { headers: { 'x-library-key': key } });
  if (!r.ok) { const j: any = await r.json().catch(() => ({})); throw new AudioFail(r.status === 401 ? 'unauthorized' : j.error === 'provider-key' ? 'provider-key' : 'failed', j.detail); }
  return r.json();
}

/** One passage to speech. `s` and `lang` let services that take settings (Azure) apply rhythm and style themselves. */
export async function synth(text: string, voice: string, style: string, quality: 'standard' | 'high', signal?: AbortSignal, s?: AudioSettings, lang?: string) {
  const key = cloudConfig().key;
  if (!key) throw new AudioFail('no-passcode');
  let r: Response;
  try {
    r = await fetch('/api/tts', { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-library-key': key }, body: JSON.stringify({ text, voice, style, quality, lang, preset: s?.preset, pace: s?.pace, mode: s?.mode }) });
  } catch (e: any) { if (e?.name === 'AbortError') throw e; throw new AudioFail('offline'); }
  if (!r.ok) {
    const j: any = await r.json().catch(() => ({}));
    const code: AudioError = r.status === 401 ? 'unauthorized' : r.status === 423 ? 'locked' : r.status === 503 ? 'not-configured' : j.error === 'daily-limit' ? 'daily-limit' : j.error === 'monthly-limit' ? 'monthly-limit' : j.error === 'provider-key' ? 'provider-key' : j.error === 'provider-busy' ? 'provider-busy' : 'provider-failed';
    throw new AudioFail(code, j.detail || j.error);
  }
  const blob = await r.blob();
  return { blob, sec: Number(r.headers.get('X-Seconds')) || 0, usd: Number(r.headers.get('X-Usd')) || 0, spent: Number(r.headers.get('X-Spent-Today')) || 0, limit: Number(r.headers.get('X-Daily-Limit')) || 0 };
}

// ---------- audio kept on this device ----------
// index: abk:idx:<bookId> → { [settingsKey]: { [passage fingerprint]: [seconds, bytes] } }; audio: abk:a:<bookId>:<settingsKey>:<fingerprint>
type Index = Record<string, Record<string, [number, number]>>;
const idxKey = (bookId: string) => `abk:idx:${bookId}`;
const audioKey = (bookId: string, sk: string, h: string) => `abk:a:${bookId}:${sk}:${h}`;
const idxMem = new Map<string, Index>();
export async function audioIndex(bookId: string): Promise<Index> {
  if (idxMem.has(bookId)) return idxMem.get(bookId)!;
  const v = (await get<Index>('content', idxKey(bookId))) || {};
  idxMem.set(bookId, v);
  return v;
}
async function saveSeg(bookId: string, sk: string, h: string, blob: Blob, sec: number) {
  await put('content', audioKey(bookId, sk, h), blob);
  const idx = await audioIndex(bookId);
  (idx[sk] ||= {})[h] = [sec, blob.size];
  idxMem.set(bookId, idx);
  await put('content', idxKey(bookId), idx);
}
export const loadSeg = (bookId: string, sk: string, h: string) => get<Blob>('content', audioKey(bookId, sk, h));

/** Delete a book's audio (one voice setting, or all). The book and its file are untouched. */
export async function deleteAudio(bookId: string, sk?: string) {
  const idx = await audioIndex(bookId);
  for (const k of Object.keys(idx)) {
    if (sk && k !== sk) continue;
    for (const h of Object.keys(idx[k])) await del('content', audioKey(bookId, k, h));
    delete idx[k];
  }
  idxMem.set(bookId, idx);
  await put('content', idxKey(bookId), idx);
  window.dispatchEvent(new CustomEvent('ml-audio', { detail: { bookId } }));
}

/** Books that have any audio on this device, with total length and size. */
export async function audioShelf(): Promise<{ bookId: string; seconds: number; bytes: number; settings: number }[]> {
  const keys = (await allKeys('content')).filter((k) => k.startsWith('abk:idx:'));
  const out = [];
  for (const k of keys) {
    const bookId = k.slice(8);
    const idx = await audioIndex(bookId);
    let seconds = 0, bytes = 0;
    for (const m of Object.values(idx)) for (const [s, b] of Object.values(m)) { seconds += s; bytes += b; }
    if (bytes) out.push({ bookId, seconds, bytes, settings: Object.keys(idx).length });
  }
  return out;
}

/** Per chapter: how many passages have audio for these settings, and their length. */
export function chapterStatus(t: AudioText, idx: Index, sk: string) {
  const m = idx[sk] || {};
  return t.chapters.map((c) => {
    let done = 0, sec = 0;
    for (const s of c.segs) { const x = m[s.h]; if (x) { done++; sec += x[0]; } }
    return { done, total: c.segs.length, seconds: sec };
  });
}

/** Seconds of speech for a number of characters (measured on this book once audio exists). */
export const secondsFor = (chars: number, lang: string, rate?: number) => chars / (rate || (lang === 'ar' ? 13 : 15));
export const usdFor = (seconds: number, chars: number, price: [number, number]) => ((chars / 3) * price[0] + seconds * 25 * price[1]) / 1e6;

// ---------- generation in the background (while the app is open) ----------
export interface AudioJob {
  bookId: string; title: string; sk: string; chapters: number[]; // chapters still to do, in order
  doneSegs: number; totalSegs: number; ch: number; state: 'running' | 'paused-limit' | 'stopped' | 'error' | 'done';
  failed: { ch: number; h: string; why: string }[]; usd: number; error?: string; day: string; secPerSeg?: number;
}
const riyadhDay = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const SAVED = 'ml-audio-job';
export const useAudioJob = create<{ job: AudioJob | null }>(() => ({ job: lsGet<AudioJob | null>(SAVED, null) }));
useAudioJob.subscribe((s) => lsSet(SAVED, s.job && s.job.state !== 'done' && s.job.state !== 'stopped' ? s.job : null));
let running = false;
let abort: AbortController | null = null;

export async function startAudioJob(book: Book, chapters: number[]) {
  const st = useAudioJob.getState().job;
  if (running && st && st.bookId !== book.id) throw new Error('busy');
  const t = await audioText(book);
  const s = settingsOf(book, t.lang);
  const sk = settingsKey(s);
  const idx = await audioIndex(book.id);
  const have = idx[sk] || {};
  const todo = [...new Set(chapters)].sort((a, b) => a - b);
  const totalSegs = todo.reduce((n, c) => n + t.chapters[c].segs.filter((x) => !have[x.h]).length, 0);
  useAudioJob.setState({ job: { bookId: book.id, title: book.title, sk, chapters: todo, doneSegs: 0, totalSegs, ch: todo[0] ?? 0, state: 'running', failed: [], usd: 0, day: riyadhDay() } });
  if (!running) void run();
}
export function stopAudioJob() {
  const j = useAudioJob.getState().job;
  if (j) useAudioJob.setState({ job: { ...j, state: 'stopped' } });
  abort?.abort();
}
/** Retry only the passages that failed. */
export async function retryFailed() {
  const j = useAudioJob.getState().job; const b = j && useStore.getState().books[j.bookId];
  if (!j || !b) return;
  await startAudioJob(b, [...new Set(j.failed.map((f) => f.ch))]);
}
/** On start-up: continue a job that was interrupted, or one paused by the daily limit on an earlier day. */
export function resumeAudioJob() {
  const j = useAudioJob.getState().job;
  if (!j || running) return;
  const later = j.error === 'monthly-limit' ? j.day.slice(0, 7) !== riyadhDay().slice(0, 7) : j.day !== riyadhDay();
  if (j.state === 'running' || (j.state === 'paused-limit' && later)) {
    useAudioJob.setState({ job: { ...j, state: 'running', day: riyadhDay(), error: undefined } });
    void run();
  }
}

function notify(title: string, body: string) {
  try { if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') new Notification(title, { body, icon: './icons/icon-192.png' }); } catch { /* */ }
}

async function run() {
  running = true;
  const t0 = useStore.getState().t;
  try {
    for (;;) {
      const j = useAudioJob.getState().job;
      if (!j || j.state !== 'running') break;
      const book = useStore.getState().books[j.bookId];
      if (!book) { useAudioJob.setState({ job: { ...j, state: 'error', error: 'book-missing' } }); break; }
      if (!j.chapters.length) {
        useAudioJob.setState({ job: { ...j, state: 'done' } });
        useStore.getState().toast(t0(j.failed.length ? 'abk.doneWithFails' : 'abk.done', { t: j.title, n: j.failed.length }));
        notify(t0('abk.notifyTitle'), t0('abk.done', { t: j.title, n: 0 }));
        break;
      }
      const t = await audioText(book);
      const s = settingsOf(book, t.lang);
      if (settingsKey(s) !== j.sk) { useAudioJob.setState({ job: { ...j, state: 'stopped', error: 'settings-changed' } }); break; }
      const ch = j.chapters[0];
      const style = styleFor(s, t.lang);
      const idx = await audioIndex(book.id);
      const segs = t.chapters[ch]?.segs || [];
      useAudioJob.setState({ job: { ...j, ch } });
      let stop = false;
      let inARow = 0; // failures one after another: the service is having trouble, so stop instead of going through every passage
      for (const seg of segs) {
        const cur = useAudioJob.getState().job!;
        if (cur.state !== 'running') { stop = true; break; }
        if (idx[j.sk]?.[seg.h]) continue; // already made: never pay twice
        const started = performance.now();
        let tries = 0;
        for (;;) {
          try {
            abort = new AbortController();
            const r = await synth(applyPron(seg.text, s, t.lang), s.voice, style, s.quality, abort.signal, s, t.lang);
            await saveSeg(book.id, j.sk, seg.h, r.blob, r.sec);
            const took = (performance.now() - started) / 1000;
            const c2 = useAudioJob.getState().job!;
            useAudioJob.setState({ job: { ...c2, doneSegs: c2.doneSegs + 1, usd: c2.usd + r.usd, secPerSeg: c2.secPerSeg ? c2.secPerSeg * 0.8 + took * 0.2 : took } });
            window.dispatchEvent(new CustomEvent('ml-audio', { detail: { bookId: book.id, ch, h: seg.h } }));
            inARow = 0;
            break;
          } catch (e: any) {
            if (e?.name === 'AbortError') { stop = true; break; }
            const code: AudioError = e instanceof AudioFail ? e.code : 'failed';
            if (code === 'daily-limit' || code === 'monthly-limit') {
              const c2 = useAudioJob.getState().job!;
              const msg = code === 'monthly-limit' ? 'abk.pausedMonth' : 'abk.pausedLimit';
              useAudioJob.setState({ job: { ...c2, state: 'paused-limit', day: riyadhDay(), error: code } });
              useStore.getState().toast(t0(msg));
              notify(t0('abk.notifyTitle'), t0(msg));
              stop = true; break;
            }
            if (['no-passcode', 'unauthorized', 'not-configured', 'provider-key', 'locked', 'offline'].includes(code)) {
              const c2 = useAudioJob.getState().job!;
              useAudioJob.setState({ job: { ...c2, state: 'error', error: code } });
              stop = true; break;
            }
            if (code === 'provider-busy' && tries < 4) { tries++; await new Promise((r) => setTimeout(r, 15000 * tries)); continue; }
            if (tries < 1) { tries++; await new Promise((r) => setTimeout(r, 4000)); continue; }
            const c2 = useAudioJob.getState().job!;
            inARow++;
            const failed = [...c2.failed, { ch, h: seg.h, why: String(e?.message || code).slice(0, 200) }];
            if (inARow >= 3) { useAudioJob.setState({ job: { ...c2, failed, state: 'error', error: 'many-failed' } }); stop = true; break; }
            useAudioJob.setState({ job: { ...c2, failed } });
            break;
          }
        }
        if (stop) break;
      }
      if (stop) break;
      const c3 = useAudioJob.getState().job!;
      useAudioJob.setState({ job: { ...c3, chapters: c3.chapters.slice(1) } });
    }
  } catch (e: any) {
    const j = useAudioJob.getState().job;
    if (j) useAudioJob.setState({ job: { ...j, state: 'error', error: String(e?.message || e) } });
  } finally { running = false; abort = null; }
}
