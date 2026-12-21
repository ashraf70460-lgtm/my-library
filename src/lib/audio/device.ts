// Listening with the device's own voice (free, nothing sent anywhere): uses the reader's read-aloud engine on the
// cleaned chapters made for audiobooks. Nothing is recorded; the place is saved so listening continues later.
import { create } from 'zustand';
import type { Book } from '../../types';
import { useStore } from '../../store';
import type { AudioText } from './text';
import { play as ttsPlay, pause as ttsPause, resume as ttsResume, stop as ttsStop, skip as ttsSkip, setRate as ttsRate, useTts, currentSource, type TtsSource } from '../../reader/tts';
import { usePlayer, togglePlay } from './player';
import { speechText } from '../speech';

interface DevState { bookId: string | null; title: string; ch: number; seg: number; sentence: string; playing: boolean; sleepAt: number | null; sleepChapter: boolean; sleepMin: number | 'chapter' | null }
export const useDevice = create<DevState>(() => ({ bookId: null, title: '', ch: 0, seg: 0, sentence: '', playing: false, sleepAt: null, sleepChapter: false, sleepMin: null }));

let source: TtsSource | null = null;
let text: AudioText | null = null;
let lastSave = 0;
let sleepTimer: any = null;
let wake: any = null;

/** Text of a chapter as spoken, with where each passage starts in it. */
function chapterText(t: AudioText, ch: number) {
  const segs = t.chapters[ch]?.segs || [];
  const starts: number[] = []; let n = 0; const parts: string[] = [];
  for (const s of segs) { starts.push(n); parts.push(s.text); n += s.text.length + 2; }
  return { text: parts.join('\n\n'), starts };
}
const segAt = (starts: number[], off: number) => { let k = 0; for (let i = 0; i < starts.length; i++) if (starts[i] <= off) k = i; return k; };

function savePlace(force = false) {
  const d = useDevice.getState();
  if (!d.bookId || (!force && Date.now() - lastSave < 8000)) return;
  lastSave = Date.now();
  const cur = useStore.getState().books[d.bookId]?.listenDevice;
  const off = cur && cur.ch === d.ch && cur.seg === d.seg ? cur.off : 0;
  useStore.getState().updateBook(d.bookId, { listenDevice: { ch: d.ch, seg: d.seg, off, at: Date.now() } });
}

async function keepAwake(on: boolean) {
  try {
    if (on && !wake && (navigator as any).wakeLock) { wake = await (navigator as any).wakeLock.request('screen'); wake.addEventListener?.('release', () => { wake = null; }); }
    if (!on && wake) { await wake.release(); wake = null; }
  } catch { /* not allowed here: the screen may turn off and stop the voice */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && useDevice.getState().playing) keepAwake(true); });

/** Start (or restart) listening at a chapter and passage. */
export async function deviceListen(book: Book, t: AudioText, ch: number, seg = 0) {
  if (usePlayer.getState().playing) togglePlay(); // one sound at a time
  text = t;
  const tables = new Map<number, number[]>();
  const tableOf = (u: number) => { if (!tables.has(u)) tables.set(u, chapterText(t, u).starts); return tables.get(u)!; };
  source = {
    units: t.chapters.length,
    lang: t.lang === 'ar' ? 'ar' : 'en',
    prep: (x) => speechText(x, t.lang, useStore.getState().books[book.id]?.audio?.pron || []),
    getText: (u) => chapterText(t, u).text,
    onSentence: (u, start, end) => {
      const tx = chapterText(t, u).text;
      useDevice.setState({ ch: u, seg: segAt(tableOf(u), start), sentence: tx.slice(start, end) });
      savePlace();
    },
    onUnitChange: (u) => {
      useDevice.setState({ ch: u, seg: 0 });
      savePlace(true);
      if (useDevice.getState().sleepChapter) { useDevice.setState({ sleepChapter: false, sleepMin: null }); devicePause(); }
    },
  };
  useDevice.setState({ bookId: book.id, title: book.title, ch, seg, sentence: '', playing: true });
  await ttsPlay(source, ch, tableOf(ch)[seg] || 0);
  keepAwake(true);
  savePlace(true);
}
export function devicePause() { ttsPause(); useDevice.setState({ playing: false }); savePlace(true); keepAwake(false); }
export function deviceResume() {
  if (usePlayer.getState().playing) togglePlay();
  if (currentSource() === source && useTts.getState().status === 'paused') { ttsResume(); useDevice.setState({ playing: true }); keepAwake(true); return true; }
  return false; // the engine was used by something else meanwhile: start again from the saved place
}
export function deviceSkip(sentences: number) { if (currentSource() === source) ttsSkip(sentences); }
export function deviceRate(r: number) { ttsRate(r); }
export function deviceStop() {
  if (currentSource() === source) ttsStop();
  savePlace(true); keepAwake(false);
  clearTimeout(sleepTimer);
  useDevice.setState({ bookId: null, playing: false, sleepAt: null, sleepChapter: false, sleepMin: null, sentence: '' });
  source = null; text = null;
}
export function deviceSleep(min: number | 'chapter' | null) {
  clearTimeout(sleepTimer);
  if (min === 'chapter') return useDevice.setState({ sleepChapter: true, sleepAt: null, sleepMin: 'chapter' });
  if (!min) return useDevice.setState({ sleepChapter: false, sleepAt: null, sleepMin: null });
  useDevice.setState({ sleepAt: Date.now() + min * 60000, sleepChapter: false, sleepMin: min });
  sleepTimer = setTimeout(() => { useDevice.setState({ sleepAt: null, sleepMin: null }); devicePause(); }, min * 60000);
}
export const deviceText = () => text;

// keep the state honest when the engine stops or is taken over (e.g. read-aloud in the reader)
useTts.subscribe((s) => {
  const d = useDevice.getState();
  if (!d.bookId) return;
  const ours = currentSource() === source && source !== null;
  const playing = ours && s.status === 'playing';
  if (playing !== d.playing) useDevice.setState({ playing });
  if (!ours || s.status === 'idle') keepAwake(false);
});
// the AI audiobook player starting pauses the device voice
usePlayer.subscribe((p) => { if (p.playing && useDevice.getState().playing) devicePause(); });
