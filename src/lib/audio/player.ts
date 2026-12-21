// The audiobook player. One chapter plays as one stream (its passages joined), so seeking and timing are simple.
// Playback goes on with the screen off; the lock screen and headphones get play/pause/skip controls.
import { create } from 'zustand';
import type { Book } from '../../types';
import { useStore } from '../../store';
import { lsGet, lsSet, loadCover } from '../storage';
import { audioText, type AudioText } from './text';
import { audioIndex, loadSeg, settingsKey, settingsOf } from './audiobook';

export const fmtDur = (sec: number) => {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
};
export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
interface P {
  bookId: string | null; ch: number; playing: boolean; t: number; dur: number; loading: boolean;
  waiting: boolean;            // the next part is still being made
  rate: number; volume: number;
  sleepAt: number | null; sleepEndOfChapter: boolean;
  seg: number;                 // passage being spoken (for follow-along)
  offsets: number[];           // where each available passage starts, in seconds
  missing: boolean;            // this chapter has no audio yet
}
const prefs = lsGet('ml-player', { rate: 1, volume: 1 });
export const usePlayer = create<P>(() => ({ bookId: null, ch: 0, playing: false, t: 0, dur: 0, loading: false, waiting: false, rate: prefs.rate, volume: prefs.volume, sleepAt: null, sleepEndOfChapter: false, seg: 0, offsets: [], missing: false }));
usePlayer.subscribe((s) => lsSet('ml-player', { rate: s.rate, volume: s.volume }));

let audio: HTMLAudioElement | null = null;
let url: string | null = null;
let text: AudioText | null = null;
let segHashes: string[] = [];   // passages included in the current stream
let lastSave = 0, lastTick = 0, sleepTimer: any = null;

function el(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'auto';
  (audio as any).preservesPitch = true;
  audio.addEventListener('timeupdate', onTime);
  audio.addEventListener('play', () => usePlayer.setState({ playing: true }));
  audio.addEventListener('pause', () => { usePlayer.setState({ playing: false }); savePos(true); });
  audio.addEventListener('loadedmetadata', () => usePlayer.setState({ dur: audio!.duration || 0 }));
  audio.addEventListener('ended', onEnded);
  window.addEventListener('ml-audio', onNewAudio as any);
  return audio;
}

function onTime() {
  const a = audio!; const s = usePlayer.getState();
  const t = a.currentTime;
  let seg = 0; while (seg + 1 < s.offsets.length && s.offsets[seg + 1] <= t + 0.05) seg++;
  usePlayer.setState({ t, seg });
  const now = Date.now();
  if (s.playing && lastTick) addListened(Math.min(5, (now - lastTick) / 1000));
  lastTick = now;
  if (now - lastSave > 5000) savePos();
  if (s.sleepAt && now >= s.sleepAt) { a.pause(); usePlayer.setState({ sleepAt: null }); }
}
let listened = 0;
function addListened(sec: number) { listened += sec; }
function savePos(force = false) {
  const s = usePlayer.getState();
  if (!s.bookId || (!force && Date.now() - lastSave < 5000)) return;
  lastSave = Date.now();
  const b = useStore.getState().books[s.bookId];
  if (!b) return;
  const add = listened; listened = 0;
  useStore.getState().updateBook(b.id, { listen: { ch: s.ch, t: Math.max(0, s.t), at: Date.now(), seconds: (b.listen?.seconds || 0) + add } });
}

/** Build the chapter stream from the passages that exist, in order, stopping at the first one not made yet. */
async function buildStream(book: Book, ch: number) {
  text = await audioText(book);
  const s = settingsOf(book, text.lang);
  const sk = settingsKey(s);
  const idx = (await audioIndex(book.id))[sk] || {};
  const blobs: Blob[] = []; const offsets: number[] = []; const hashes: string[] = [];
  let at = 0;
  for (const seg of text.chapters[ch]?.segs || []) {
    const meta = idx[seg.h];
    if (!meta) break;
    const b = await loadSeg(book.id, sk, seg.h);
    if (!b) break;
    offsets.push(at); at += meta[0]; blobs.push(b); hashes.push(seg.h);
  }
  return { blobs, offsets, hashes };
}

async function load(book: Book, ch: number, startAt: number, autoplay: boolean) {
  const a = el();
  usePlayer.setState({ bookId: book.id, ch, loading: true, waiting: false, missing: false });
  const { blobs, offsets, hashes } = await buildStream(book, ch);
  segHashes = hashes;
  if (url) URL.revokeObjectURL(url);
  url = null;
  if (!blobs.length) { a.removeAttribute('src'); a.load(); usePlayer.setState({ loading: false, missing: true, offsets: [], dur: 0, t: 0, playing: false }); setSession(book, ch); return; }
  url = URL.createObjectURL(new Blob(blobs, { type: 'audio/mpeg' }));
  a.src = url;
  a.playbackRate = usePlayer.getState().rate;
  a.volume = usePlayer.getState().volume;
  await new Promise<void>((res) => { const done = () => { a.removeEventListener('loadedmetadata', done); res(); }; a.addEventListener('loadedmetadata', done); setTimeout(res, 3000); });
  a.currentTime = Math.min(Math.max(0, startAt), Math.max(0, (a.duration || 0) - 0.5));
  usePlayer.setState({ loading: false, offsets, t: a.currentTime });
  setSession(book, ch);
  if (autoplay) await a.play().catch(() => usePlayer.setState({ playing: false }));
}

/** Open a book in the player (at its last listening place unless told otherwise). */
export async function openAudiobook(book: Book, at?: { ch: number; t?: number }, autoplay = true) {
  const pos = at || book.listen || { ch: 0, t: 0 };
  await load(book, pos.ch, pos.t || 0, autoplay);
}
export function togglePlay() { const a = el(); if (a.src && !a.paused) a.pause(); else if (a.src) a.play().catch(() => {}); }
export function seekBy(sec: number) { const a = el(); if (a.src) a.currentTime = Math.max(0, Math.min((a.duration || 0) - 0.2, a.currentTime + sec)); }
export function seekTo(sec: number) { const a = el(); if (a.src) a.currentTime = Math.max(0, Math.min((a.duration || 0) - 0.2, sec)); }
export function setRate(r: number) { el().playbackRate = r; usePlayer.setState({ rate: r }); }
export function setVolume(v: number) { el().volume = v; usePlayer.setState({ volume: v }); }
export function setSleep(min: number | 'chapter' | null) {
  clearTimeout(sleepTimer);
  if (min === 'chapter') usePlayer.setState({ sleepAt: null, sleepEndOfChapter: true });
  else usePlayer.setState({ sleepAt: min ? Date.now() + min * 60_000 : null, sleepEndOfChapter: false });
}
export async function goChapter(ch: number, autoplay = true) {
  const s = usePlayer.getState(); const b = s.bookId && useStore.getState().books[s.bookId];
  if (b) { savePos(true); await load(b, ch, 0, autoplay); }
}
export function closePlayer() { savePos(true); const a = el(); a.pause(); a.removeAttribute('src'); a.load(); if (url) URL.revokeObjectURL(url); url = null; usePlayer.setState({ bookId: null, playing: false, missing: false }); try { navigator.mediaSession.metadata = null; } catch { /* */ } }
export function addMark(note?: string) {
  const s = usePlayer.getState(); const b = s.bookId && useStore.getState().books[s.bookId];
  if (!b) return;
  const a = settingsOf(b, text?.lang || 'ar');
  useStore.getState().updateBook(b.id, { audio: { ...a, marks: [...(a.marks || []), { ch: s.ch, t: Math.round(s.t), at: Date.now(), note }] } });
}

async function onEnded() {
  const s = usePlayer.getState(); const b = s.bookId && useStore.getState().books[s.bookId];
  if (!b || !text) return;
  const chapter = text.chapters[s.ch];
  if (segHashes.length < (chapter?.segs.length || 0)) {
    // more of this chapter may have been made since the stream was built
    const endAt = el().duration || 0;
    const { hashes } = await buildStream(b, s.ch);
    if (hashes.length > segHashes.length) { await load(b, s.ch, endAt, true); return; }
    usePlayer.setState({ waiting: true }); // keep waiting: onNewAudio picks it up
    return;
  }
  if (s.sleepEndOfChapter) { usePlayer.setState({ sleepEndOfChapter: false }); savePos(true); return; }
  if (s.ch + 1 < text.chapters.length) await load(b, s.ch + 1, 0, true);
  else { savePos(true); useStore.getState().toast(useStore.getState().t('abk.finished')); }
}
async function onNewAudio(e: CustomEvent) {
  const s = usePlayer.getState();
  if (!s.bookId || e.detail?.bookId !== s.bookId) return;
  const b = useStore.getState().books[s.bookId];
  if (!b) return;
  if (s.waiting && (e.detail.ch === s.ch || e.detail.ch === undefined)) { const endAt = el().duration || 0; await load(b, s.ch, endAt, true); }
  else if (s.missing && e.detail.ch === s.ch) await load(b, s.ch, 0, false);
}

async function setSession(book: Book, ch: number) {
  if (!('mediaSession' in navigator)) return;
  try {
    const cover = await loadCover(book.id);
    const c = text?.chapters[ch];
    navigator.mediaSession.metadata = new MediaMetadata({ title: c?.title || (c?.firstPage ? `${c.firstPage}–${c.lastPage}` : book.title), artist: book.authors.join('، '), album: book.title, artwork: cover ? [{ src: cover, sizes: '360x540', type: cover.startsWith('data:image/png') ? 'image/png' : 'image/jpeg' }] : [] });
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => el().play());
    ms.setActionHandler('pause', () => el().pause());
    ms.setActionHandler('seekbackward', () => seekBy(-15));
    ms.setActionHandler('seekforward', () => seekBy(30));
    ms.setActionHandler('previoustrack', () => { const s = usePlayer.getState(); if (s.t > 5) seekTo(0); else if (s.ch > 0) goChapter(s.ch - 1); });
    ms.setActionHandler('nexttrack', () => { const s = usePlayer.getState(); if (text && s.ch + 1 < text.chapters.length) goChapter(s.ch + 1); });
    ms.setActionHandler('seekto', (d: any) => d.seekTime != null && seekTo(d.seekTime));
  } catch { /* some browsers lack parts of this */ }
}
export const currentText = () => text;
