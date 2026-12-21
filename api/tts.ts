// My Library voice server: turns a short passage of a book into speech, compresses it to MP3 and sends it back.
// Only devices with the library passcode can use it.
//
// Two voice services sit behind the same endpoint; whichever key is present is used (Azure first):
//  • Microsoft Azure Speech — AZURE_SPEECH_KEY + AZURE_SPEECH_REGION (e.g. uaenorth).
//      AZURE_SPEECH_TIER = free (default; the F0 tier: 500,000 characters a month, never charged) or paid (S0).
//      AZURE_TTS_USD_PER_M = price per million characters on the paid tier (default 16, an estimate — check your Azure price).
//  • Google Gemini — GEMINI_API_KEY, optional TTS_MODEL / TTS_MODEL_HQ.
// Shared: AUDIO_DAILY_LIMIT_USD (default 3).

import { Mp3Encoder } from '@breezystack/lamejs';
import { json, readJson, updateJson, checkKey, authFailure } from './_shared.js';

const MAX_TEXT = 4000; // characters per request (about 4–5 minutes of speech)
const MP3_KBPS = 40;   // mono speech: clear, about 18 MB per hour

// ---------- prices and the daily limit ----------
// US dollars per million tokens [text in, audio out]; audio is 25 tokens per second. Google raises these on 1 Jan 2027.
function prices(model: string): [number, number] {
  const late = Date.now() >= Date.UTC(2027, 0, 1) - 3 * 3600_000;
  if (/flash-lite/.test(model)) return late ? [1, 12] : [0.5, 6];
  if (/3\.8-flash/.test(model)) return late ? [1, 18] : [0.5, 9];
  if (/pro/.test(model)) return [1, 20];
  return [1, 20];
}
const dailyLimit = () => { const n = Number(process.env.AUDIO_DAILY_LIMIT_USD); return Number.isFinite(n) && n > 0 ? n : 3; };
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Riyadh day
const usagePath = (day: string) => `library/auth/audio-usage/${day}.json`;
type Usage = { usd: number; calls: number; seconds: number };
const spentToday = async () => ((await readJson(usagePath(today())).catch(() => null)) as Usage | null)?.usd || 0;
const addSpending = (usd: number, seconds: number) =>
  updateJson<Usage>(usagePath(today()), (cur) => ({ usd: (cur?.usd || 0) + usd, calls: (cur?.calls || 0) + 1, seconds: (cur?.seconds || 0) + seconds })).catch(() => {});
const monthPath = () => `library/auth/audio-usage/month-${new Date().toISOString().slice(0, 7)}.json`; // UTC month, as Azure counts
type MonthUse = { chars: number };
const monthChars = async () => ((await readJson(monthPath()).catch(() => null)) as MonthUse | null)?.chars || 0;
const addMonthChars = (n: number) => updateJson<MonthUse>(monthPath(), (cur) => ({ chars: (cur?.chars || 0) + n })).catch(() => {});
const costOf = (model: string, chars: number, seconds: number) => { const [pin, pout] = prices(model); return ((chars / 3) * pin + seconds * 25 * pout) / 1e6; };

// ---------- voices ----------
// The 30 built-in voices (name, style word from Google, voice gender as Google lists it).
const BUILT_IN: [string, string, 'female' | 'male'][] = [
  ['Zephyr', 'Bright', 'female'], ['Puck', 'Upbeat', 'male'], ['Charon', 'Informative', 'male'], ['Kore', 'Firm', 'female'],
  ['Fenrir', 'Excitable', 'male'], ['Leda', 'Youthful', 'female'], ['Orus', 'Firm', 'male'], ['Aoede', 'Breezy', 'female'],
  ['Callirrhoe', 'Easy-going', 'female'], ['Autonoe', 'Bright', 'female'], ['Enceladus', 'Breathy', 'male'], ['Iapetus', 'Clear', 'male'],
  ['Umbriel', 'Easy-going', 'male'], ['Algieba', 'Smooth', 'male'], ['Despina', 'Smooth', 'female'], ['Erinome', 'Clear', 'female'],
  ['Algenib', 'Gravelly', 'male'], ['Rasalgethi', 'Informative', 'male'], ['Laomedeia', 'Upbeat', 'female'], ['Achernar', 'Soft', 'female'],
  ['Alnilam', 'Firm', 'male'], ['Schedar', 'Even', 'male'], ['Gacrux', 'Mature', 'female'], ['Pulcherrima', 'Forward', 'female'],
  ['Achird', 'Friendly', 'male'], ['Zubenelgenubi', 'Casual', 'male'], ['Vindemiatrix', 'Gentle', 'female'], ['Sadachbia', 'Lively', 'male'],
  ['Sadaltager', 'Knowledgeable', 'male'], ['Sulafat', 'Warm', 'female'],
];

/** Regional voices from Google's extended library (e.g. Arabic or British accents), when the account offers them. */
async function extraVoices(lang: string): Promise<any[]> {
  try {
    const u = new URL('https://generativelanguage.googleapis.com/v1beta/voices');
    u.searchParams.set('language_code', lang === 'ar' ? 'ar' : 'en');
    u.searchParams.set('page_size', '200');
    const r = await fetch(u, { headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY! } });
    if (!r.ok) return [];
    const j: any = await r.json();
    const list: any[] = j.voices || j.items || [];
    return list.filter((v) => v && (v.name || v.voice)).slice(0, 120).map((v) => ({
      id: v.name || v.voice, label: v.displayName || v.display_name || v.name, gender: String(v.gender || '').toLowerCase() || undefined,
      accent: v.accent, style: v.persona || v.description, lang,
    }));
  } catch { return []; }
}

// ---------- speech ----------
/** Find the base64 audio in Gemini's reply, whichever reply shape the endpoint used. */
function findAudio(o: any): string | null {
  const steps = o?.steps || o?.outputs;
  if (Array.isArray(steps)) {
    const audio = steps.flatMap((s: any) => (Array.isArray(s?.content) ? s.content : [s])).filter((c: any) => c?.type === 'audio' && typeof c.data === 'string');
    if (audio.length) return audio[audio.length - 1].data;
  }
  const part = o?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data);
  if (part) return part.inlineData.data;
  if (o?.output_audio?.data) return o.output_audio.data;
  return null;
}

/** PCM samples (16-bit mono) from WAV bytes or bare L16 bytes. */
function toPcm(buf: Buffer): { pcm: Int16Array; rate: number } {
  let rate = 24000, off = 0, len = buf.length;
  if (buf.length > 44 && buf.toString('ascii', 0, 4) === 'RIFF') {
    rate = buf.readUInt32LE(24) || 24000;
    let p = 12;
    while (p + 8 <= buf.length) {
      const id = buf.toString('ascii', p, p + 4), size = buf.readUInt32LE(p + 4);
      if (id === 'data') { off = p + 8; len = Math.min(size, buf.length - off); break; }
      p += 8 + size + (size % 2);
    }
    if (!off) { off = 44; len = buf.length - 44; }
  }
  const n = Math.floor(len / 2);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = buf.readInt16LE(off + i * 2);
  return { pcm, rate };
}

function toMp3(pcm: Int16Array, rate: number): Buffer {
  const enc = new Mp3Encoder(1, rate, MP3_KBPS);
  const out: Uint8Array[] = [];
  const step = 1152 * 24;
  for (let i = 0; i < pcm.length; i += step) { const b = enc.encodeBuffer(pcm.subarray(i, i + step)); if (b.length) out.push(b); }
  const f = enc.flush(); if (f.length) out.push(f);
  return Buffer.concat(out.map((b) => Buffer.from(b.buffer, b.byteOffset, b.length)));
}

async function geminiSpeak(model: string, text: string, voice: string, style: string): Promise<Buffer> {
  const content: any = { type: 'text', text };
  if (style) content.annotations = [{ type: 'speech_metadata', style }];
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY! },
    body: JSON.stringify({ model, input: [{ type: 'user_input', content: [content] }], response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice }] } }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) { const e: any = new Error(j?.error?.message || `Gemini ${r.status}`); e.status = r.status; throw e; }
  const b64 = findAudio(j);
  if (!b64) throw new Error('Gemini returned no audio');
  return Buffer.from(b64, 'base64');
}


// ---------- Microsoft Azure Speech ----------
const AZ_FREE_CHARS = 500_000;
const azure = () => !!(process.env.AZURE_SPEECH_KEY && process.env.AZURE_SPEECH_REGION);
const azFree = () => (process.env.AZURE_SPEECH_TIER || 'free').toLowerCase() !== 'paid';
const azPerM = () => { const n = Number(process.env.AZURE_TTS_USD_PER_M); return Number.isFinite(n) && n >= 0 ? n : 16; };
const azHost = () => process.env.AZURE_SPEECH_ENDPOINT || `https://${String(process.env.AZURE_SPEECH_REGION).trim().toLowerCase().replace(/\s+/g, '')}.tts.speech.microsoft.com`;
const AZ_DEFAULTS = { ar: 'ar-SA-HamedNeural', en: 'en-US-AndrewNeural' };
const AZ_MAIN: Record<string, string[]> = { ar: ['ar-SA', 'ar-EG'], en: ['en-US', 'en-GB'] };

type AzVoice = { ShortName: string; LocalName?: string; DisplayName?: string; Gender?: string; Locale: string; LocaleName?: string; StyleList?: string[]; VoiceType?: string };
let azVoiceCache: { at: number; list: AzVoice[] } | null = null;
async function azVoices(): Promise<AzVoice[]> {
  if (azVoiceCache && Date.now() - azVoiceCache.at < 6 * 3600_000) return azVoiceCache.list;
  const r = await fetch(`${azHost()}/cognitiveservices/voices/list`, { headers: { 'Ocp-Apim-Subscription-Key': process.env.AZURE_SPEECH_KEY! } });
  if (!r.ok) { const e: any = new Error(`Azure voices ${r.status}`); e.status = r.status; throw e; }
  const list = ((await r.json()) as AzVoice[]).filter((v) => v && v.ShortName && /Neural/.test(v.VoiceType || 'Neural') && !/:|HD/.test(v.ShortName));
  azVoiceCache = { at: Date.now(), list };
  return list;
}
async function azVoiceList(lang: string) {
  const pre = lang === 'ar' ? 'ar-' : 'en-';
  const all = (await azVoices()).filter((v) => v.Locale.startsWith(pre));
  const card = (v: AzVoice) => ({
    id: v.ShortName, label: (v.LocalName || v.DisplayName || v.ShortName).replace(/Neural$/, ''),
    style: v.LocaleName || v.Locale, accent: v.LocaleName || v.Locale, gender: String(v.Gender || '').toLowerCase(),
  });
  const main = all.filter((v) => AZ_MAIN[lang === 'ar' ? 'ar' : 'en'].includes(v.Locale));
  const rest = all.filter((v) => !main.includes(v)).sort((a, b) => a.Locale.localeCompare(b.Locale));
  return { builtIn: main.map(card), extra: rest.map(card) };
}

const xml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const PACE_RATE: Record<string, string> = { relaxed: '-8%', normal: '0%', brisk: '+10%' };
const PRESET_PROSODY: Record<string, { rate?: number; pitch?: string }> = { story: {}, calm: { rate: -4, pitch: '-2%' }, academic: {}, bright: { rate: 3, pitch: '+3%' } };

/** SSML for one passage: the chosen voice, reading rhythm and style; paragraph breaks become short pauses. */
async function azSsml(text: string, voice: string, o: { preset?: string; pace?: string; mode?: string }) {
  const locale = voice.split('-').slice(0, 2).join('-') || 'en-US';
  const base = parseInt(PACE_RATE[o.pace || 'normal'] || '0', 10) + (PRESET_PROSODY[o.preset || 'story']?.rate || 0);
  const rate = `${base >= 0 ? '+' : ''}${base}%`;
  const pitch = PRESET_PROSODY[o.preset || 'story']?.pitch || '+0%';
  const pause = o.pace === 'relaxed' ? 800 : o.pace === 'brisk' ? 350 : 550;
  const body = text.split(/\n+/).map((p) => xml(p.trim())).filter(Boolean).join(`<break time="${pause}ms"/>`);
  let inner = `<prosody rate="${rate}" pitch="${pitch}">${body}</prosody>`;
  // speaking styles exist only for some voices (mostly English); Arabic voices read in one steady tone
  const styles = ((await azVoices().catch(() => [])).find((v) => v.ShortName === voice)?.StyleList) || [];
  const want = o.mode === 'expressive' ? ['narration-relaxed', 'storytelling', 'narration-professional'] : o.preset === 'academic' ? ['narration-professional'] : [];
  const style = want.find((w) => styles.includes(w));
  if (style) inner = `<mstts:express-as style="${style}">${inner}</mstts:express-as>`;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${locale}"><voice name="${xml(voice)}">${inner}</voice></speak>`;
}

async function azureSpeak(text: string, voice: string, o: { preset?: string; pace?: string; mode?: string }): Promise<Buffer> {
  const r = await fetch(`${azHost()}/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': process.env.AZURE_SPEECH_KEY!, 'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm', 'User-Agent': 'my-library',
    },
    body: await azSsml(text, voice, o),
  });
  if (!r.ok) { const e: any = new Error(`Azure ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`); e.status = r.status; throw e; }
  return Buffer.from(await r.arrayBuffer());
}
const azVoiceOk = (voice: string, lang: string) => /^[a-z]{2,3}-[A-Z]{2}-\w+Neural$/.test(voice) ? voice : (lang === 'ar' ? AZ_DEFAULTS.ar : AZ_DEFAULTS.en);

// ---------- endpoints ----------
export async function GET(request: Request): Promise<Response> {
  try { await checkKey(request, request.headers.get('x-library-key')); }
  catch (e) { const r = authFailure(e); if (r) return r; throw e; }
  const op = new URL(request.url).searchParams.get('op');
  const lang = new URL(request.url).searchParams.get('lang') || 'en';
  const spent = Math.round((await spentToday().catch(() => 0)) * 100) / 100;
  if (azure()) {
    if (op === 'voices') {
      try { return json(await azVoiceList(lang), 200, { 'Cache-Control': 'private, max-age=3600' }); }
      catch (e: any) { return json({ error: e?.status === 401 || e?.status === 403 ? 'provider-key' : 'provider-failed', detail: String(e?.message || e).slice(0, 200) }, 502); }
    }
    const per = azFree() ? 0 : azPerM();
    return json({
      configured: true, provider: 'azure', defaults: AZ_DEFAULTS, qualities: ['standard'],
      spentToday: spent, dailyLimit: dailyLimit(),
      // [per 3 characters, per audio token] so the app's cost formula gives "characters × price per character"
      prices: { standard: [per * 3, 0], high: [per * 3, 0] },
      freeTier: azFree(), monthChars: azFree() ? await monthChars().catch(() => 0) : undefined, monthFree: azFree() ? AZ_FREE_CHARS : undefined,
    });
  }
  const configured = !!process.env.GEMINI_API_KEY;
  if (op === 'voices' && configured) {
    return json({ builtIn: BUILT_IN.map(([id, style, gender]) => ({ id, label: id, style, gender })), extra: await extraVoices(lang) }, 200, { 'Cache-Control': 'private, max-age=3600' });
  }
  return json({
    configured, provider: configured ? 'gemini' : undefined, defaults: { ar: 'Charon', en: 'Kore' }, qualities: ['standard', 'high'],
    spentToday: spent, dailyLimit: dailyLimit(),
    models: { standard: process.env.TTS_MODEL || 'gemini-3.8-flash-lite-tts', high: process.env.TTS_MODEL_HQ || 'gemini-3.8-flash-tts' },
    prices: { standard: prices(process.env.TTS_MODEL || 'gemini-3.8-flash-lite-tts'), high: prices(process.env.TTS_MODEL_HQ || 'gemini-3.8-flash-tts') },
  });
}

export async function POST(request: Request): Promise<Response> {
  try { await checkKey(request, request.headers.get('x-library-key')); }
  catch (e) { const r = authFailure(e); if (r) return r; return json({ error: 'failed' }, 500); }
  const useAzure = azure();
  if (!useAzure && !process.env.GEMINI_API_KEY) return json({ error: 'not-configured' }, 503);
  let body: any;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }
  const text = String(body?.text || '').trim().slice(0, MAX_TEXT);
  const lang = body?.lang === 'ar' ? 'ar' : 'en';
  const opts = { preset: String(body?.preset || 'story'), pace: String(body?.pace || 'normal'), mode: String(body?.mode || 'single') };
  const style = String(body?.style || '').slice(0, 400);
  const model = useAzure ? 'azure-neural' : body?.quality === 'high' ? process.env.TTS_MODEL_HQ || 'gemini-3.8-flash-tts' : process.env.TTS_MODEL || 'gemini-3.8-flash-lite-tts';
  const voice = useAzure ? azVoiceOk(String(body?.voice || ''), lang) : String(body?.voice || 'Kore').slice(0, 120);
  if (!text) return json({ error: 'bad request' }, 400);
  const cost = (chars: number, seconds: number) => (useAzure ? (azFree() ? 0 : (chars * azPerM()) / 1e6) : costOf(model, chars, seconds));

  // stop before the limits: the free monthly allowance (Azure free tier) and the day's spending
  if (useAzure && azFree()) {
    const used = await monthChars().catch(() => 0);
    // a small margin: Azure's own count can differ slightly
    if (used + text.length > AZ_FREE_CHARS - 10_000) return json({ error: 'monthly-limit', monthChars: used, monthFree: AZ_FREE_CHARS }, 429);
  }
  const spent = await spentToday().catch(() => 0);
  const estimate = cost(text.length, text.length / 14);
  if (spent + estimate > dailyLimit()) return json({ error: 'daily-limit', spentToday: Math.round(spent * 100) / 100, dailyLimit: dailyLimit() }, 429);

  let raw: Buffer;
  try { raw = useAzure ? await azureSpeak(text, voice, opts) : await geminiSpeak(model, text, voice, style); }
  catch (e: any) {
    if (useAzure && (e?.status === 401 || e?.status === 403)) return json({ error: 'provider-key', detail: String(e?.message || e).slice(0, 300) }, 502);
    const status = e?.status === 429 ? 429 : e?.status === 400 ? 400 : 502;
    return json({ error: status === 429 ? 'provider-busy' : 'provider-failed', detail: String(e?.message || e).slice(0, 300) }, status);
  }
  const { pcm, rate } = toPcm(raw);
  const seconds = pcm.length / rate;
  if (seconds < 0.3) return json({ error: 'provider-failed', detail: 'empty audio' }, 502);
  const usd = cost(text.length, seconds);
  await addSpending(usd, seconds);
  if (useAzure) await addMonthChars(text.length);
  const mp3 = toMp3(pcm, rate);
  return new Response(new Uint8Array(mp3), {
    headers: {
      'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store',
      'X-Seconds': seconds.toFixed(2), 'X-Usd': usd.toFixed(5), 'X-Model': model, 'X-Voice': voice,
      'X-Spent-Today': (spent + usd).toFixed(4), 'X-Daily-Limit': String(dailyLimit()),
      'Access-Control-Expose-Headers': 'X-Seconds, X-Usd, X-Model, X-Voice, X-Spent-Today, X-Daily-Limit',
    },
  });
}
