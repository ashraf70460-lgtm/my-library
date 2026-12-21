// Read-aloud using the device's own voices (Web Speech API). Works offline where the OS has voices.
import { create } from 'zustand';
import { lsGet, lsSet } from '../lib/storage';
import { speechText } from '../lib/speech';

export interface TtsSource {
  units: number; // chapters or pages
  getText: (unit: number) => Promise<string> | string;
  onSentence: (unit: number, start: number, end: number) => void;
  onUnitChange: (unit: number) => void;
  lang: string; // 'ar' | 'en' | ...
  prep?: (sentence: string) => string; // how a sentence is said (numbers, symbols, your pronunciation list)
}

interface TtsState { status: 'idle' | 'playing' | 'paused'; rate: number; pitch: number; voices: Record<string, string>; supported: boolean; error?: string }
const saved = lsGet('ml-tts', { rate: 1, pitch: 1, voices: {} as Record<string, string> });
export const useTts = create<TtsState>(() => ({ status: 'idle', ...saved, supported: typeof window !== 'undefined' && 'speechSynthesis' in window }));
useTts.subscribe((s) => lsSet('ml-tts', { rate: s.rate, pitch: s.pitch, voices: s.voices }));

export function listVoices(lang: string): SpeechSynthesisVoice[] {
  if (!('speechSynthesis' in window)) return [];
  const all = speechSynthesis.getVoices();
  const pre = lang.slice(0, 2).toLowerCase();
  const match = all.filter((v) => v.lang.toLowerCase().startsWith(pre));
  // natural-sounding voices first (Edge "… Online (Natural)", Google), then voices that work offline
  const score = (v: SpeechSynthesisVoice) => (/natural/i.test(v.name) ? 4 : 0) + (/online/i.test(v.name) ? 2 : 0) + (/google/i.test(v.name) ? 1 : 0) + (v.localService ? 0.5 : 0);
  return match.sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
}
export function onVoicesChanged(cb: () => void) {
  if (!('speechSynthesis' in window)) return () => {};
  speechSynthesis.addEventListener('voiceschanged', cb);
  return () => speechSynthesis.removeEventListener('voiceschanged', cb);
}

// words ending in "." that do not end a sentence
const ABBR = /^(?:dr|mr|mrs|ms|prof|st|sr|jr|vs|etc|e\.g|i\.e|no|nos|p|pp|fig|figs|ch|vol|approx|cf|al|[A-Za-z]|د|أ\.د|ق\.م|ص|ج|ط|م|هـ)$/i;
export function splitSentences(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const push = (s: number, e: number) => {
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e - s < 1 || !/[\p{L}\p{N}]/u.test(text.slice(s, e))) return;
    // break very long sentences at commas so voices don't stall
    while (e - s > 260) {
      const slice = text.slice(s, s + 260);
      const cut = Math.max(slice.lastIndexOf('، '), slice.lastIndexOf(', '), slice.lastIndexOf('؛ '), slice.lastIndexOf('; '), slice.lastIndexOf(' '));
      const at = s + (cut > 60 ? cut + 1 : 260);
      out.push({ start: s, end: at });
      s = at; while (s < e && /\s/.test(text[s])) s++;
    }
    if (e > s) out.push({ start: s, end: e });
  };
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') { push(start, i); start = i + 1; continue; }
    if (!/[.!?؟…]/.test(c)) continue;
    let j = i;
    while (j + 1 < text.length && /[.!?؟…"'»”)\]]/.test(text[j + 1])) j++;
    const next = text[j + 1];
    if (next !== undefined && !/\s/.test(next)) { i = j; continue; }          // 3.5, e.g., www.site — not an end
    if (c === '.' && j === i) {
      const word = /(\S+)$/.exec(text.slice(start, i))?.[1] || '';
      if (ABBR.test(word.replace(/^[("«]+/, ''))) { i = j; continue; }       // Dr. / د. / ص.
    }
    push(start, j + 1); start = j + 1; i = j;
  }
  push(start, text.length);
  return out;
}

let src: TtsSource | null = null;
let unit = 0;
let sentences: { start: number; end: number }[] = [];
let idx = 0;
let text = '';
let token = 0;
// Android/Chrome quirks: keep spoken utterances referenced (otherwise their 'end' event can be lost),
// and watch for a voice that never starts, so the app reports it instead of staying silent.
const keep: SpeechSynthesisUtterance[] = [];
let failsInARow = 0;
const LANG_TAG: Record<string, string> = { ar: 'ar-SA', en: 'en-US' };

async function loadUnit(u: number, fromOffset = 0) {
  unit = u;
  text = String(await src!.getText(u) || '');
  sentences = splitSentences(text);
  idx = Math.max(0, sentences.findIndex((s) => s.end > fromOffset));
  if (idx < 0) idx = 0;
}

function speakNext(my: number) {
  if (my !== token || !src) return;
  if (idx >= sentences.length) {
    if (unit + 1 >= src.units) { stop(); return; }
    loadUnit(unit + 1).then(() => { if (my !== token) return; src!.onUnitChange(unit); speakNext(my); });
    return;
  }
  const s = sentences[idx];
  const st = useTts.getState();
  const lang = src.lang || 'en';
  const raw = text.slice(s.start, s.end);
  let said = raw;
  try { said = src.prep ? src.prep(raw) : speechText(raw, lang); } catch { /* speak the sentence as written */ }
  const u = new SpeechSynthesisUtterance(said || raw);
  const voices = listVoices(lang);
  const chosen = voices.find((v) => v.voiceURI === st.voices[lang.slice(0, 2)]) || voices[0];
  if (chosen) u.voice = chosen;
  // some Android versions list no voices at all but still speak when given the language
  u.lang = chosen?.lang?.replace('_', '-') || LANG_TAG[lang.slice(0, 2)] || lang;
  u.rate = st.rate; u.pitch = st.pitch;
  let started = false;
  const fail = (code: string) => {
    if (my !== token) return;
    failsInARow++;
    if (code === 'not-allowed' || failsInARow >= 3) { token++; try { speechSynthesis.cancel(); } catch { /* */ } useTts.setState({ status: 'paused', error: code }); return; }
    setTimeout(() => speakNext(my), 300); // try the same sentence once more
  };
  u.onstart = () => { started = true; failsInARow = 0; if (my === token) { if (useTts.getState().error) useTts.setState({ error: undefined }); src?.onSentence(unit, s.start, s.end); } };
  u.onend = () => { if (my !== token) return; started = true; idx++; speakNext(my); };
  u.onerror = (e) => {
    if (my !== token) return;
    const code = (e as any).error || 'failed';
    if (code === 'interrupted' || code === 'canceled') return;
    if (started) { idx++; setTimeout(() => speakNext(my), 50); return; }
    fail(code);
  };
  keep.push(u); if (keep.length > 8) keep.shift();
  try { speechSynthesis.resume(); } catch { /* a stuck 'paused' engine on Chrome */ }
  speechSynthesis.speak(u);
  setTimeout(() => { if (my === token && !started && !speechSynthesis.speaking && keep.includes(u)) { try { speechSynthesis.cancel(); } catch { /* */ } fail('no-start'); } }, 6000);
}

export async function play(source: TtsSource, fromUnit: number, fromOffset = 0) {
  if (!('speechSynthesis' in window)) return;
  stopSpeech();
  src = source;
  const my = ++token;
  failsInARow = 0;
  await loadUnit(fromUnit, fromOffset);
  useTts.setState({ status: 'playing', error: undefined });
  speakNext(my);
}
export function pause() {
  if (useTts.getState().status !== 'playing') return;
  token++; speechSynthesis.cancel();
  useTts.setState({ status: 'paused' });
}
export function resume() {
  if (useTts.getState().status !== 'paused' || !src) return;
  const my = ++token;
  failsInARow = 0;
  useTts.setState({ status: 'playing', error: undefined });
  speakNext(my);
}
export function skip(delta: number) {
  if (!src) return;
  const my = ++token; speechSynthesis.cancel();
  idx = Math.max(0, Math.min(sentences.length, idx + delta));
  useTts.setState({ status: 'playing' });
  speakNext(my);
}
export function setRate(rate: number) {
  useTts.setState({ rate });
  if (useTts.getState().status === 'playing') { const my = ++token; speechSynthesis.cancel(); speakNext(my); }
}
export function setVoice(lang: string, uri: string) {
  useTts.setState((s) => ({ voices: { ...s.voices, [lang.slice(0, 2)]: uri } }));
  if (useTts.getState().status === 'playing') { const my = ++token; speechSynthesis.cancel(); speakNext(my); }
}
function stopSpeech() { token++; try { speechSynthesis.cancel(); } catch { /* */ } }
export function stop() {
  stopSpeech();
  src = null;
  useTts.setState({ status: 'idle' });
}
export const currentSource = () => src;
/** Speak one short line straight from a tap (no waiting first), to check the device's voice. */
export function testVoice(lang: string, line: string, report: (r: 'ok' | string) => void) {
  if (!('speechSynthesis' in window)) return report('unsupported');
  stopSpeech();
  const u = new SpeechSynthesisUtterance(line);
  const voices = listVoices(lang);
  const chosen = voices.find((v) => v.voiceURI === useTts.getState().voices[lang.slice(0, 2)]) || voices[0];
  if (chosen) u.voice = chosen;
  u.lang = chosen?.lang?.replace('_', '-') || LANG_TAG[lang.slice(0, 2)] || lang;
  u.rate = useTts.getState().rate;
  let done = false;
  u.onstart = () => { if (!done) { done = true; report('ok'); } };
  u.onerror = (e) => { if (!done) { done = true; report((e as any).error || 'failed'); } };
  keep.push(u);
  try { speechSynthesis.resume(); } catch { /* */ }
  speechSynthesis.speak(u);
  setTimeout(() => { if (!done) { done = true; report(speechSynthesis.speaking ? 'ok' : 'no-start'); } }, 6000);
}
export const ttsActive = () => useTts.getState().status !== 'idle';
