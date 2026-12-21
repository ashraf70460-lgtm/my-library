// Text recognition (OCR) for scanned PDF pages, in Arabic and English, done on this device.
// The engine (tesseract.js) and its language data are served from the app's own /ocr folder.
// Results are kept per page in IndexedDB ('content' store, key "ocr:<file hash>:<page>").
import { create } from 'zustand';
import { get, put, loadFile } from './storage';
import { openPdf } from './pdf';
import { useStore } from '../store';
import { logError } from './safety';
import { textQuality } from './textQuality';

export type Box = [number, number, number, number]; // x, y, w, h as fractions of the page
export interface OcrWord { t: string; b: Box }
export interface OcrLine { t: string; b: Box; w: OcrWord[]; p: number; rtl: boolean } // p = paragraph number
export interface OcrPage { v: 1; at: number; lines: OcrLine[]; conf: number }

const key = (hash: string, page: number) => `ocr:${hash}:${page}`;
const mem = new Map<string, OcrPage | null>();

export async function getOcr(hash: string, page: number): Promise<OcrPage | null> {
  const k = key(hash, page);
  if (mem.has(k)) return mem.get(k)!;
  const v = ((await get<OcrPage>('content', k).catch(() => undefined)) || null) as OcrPage | null;
  mem.set(k, v);
  return v;
}
export const ocrText = (o: OcrPage) => {
  let out = '', p = -1;
  for (const l of o.lines) { out += (p === -1 ? '' : l.p !== p ? '\n\n' : '\n') + l.t; p = l.p; }
  return out;
};

/** True when a PDF page has (almost) no text of its own, i.e. it is a picture of a page. */
/** Also true when the page's text is broken (garbled font codes or letters spaced apart), so it gets recognised too. */
export async function pageIsScanned(page: any): Promise<boolean> {
  try {
    // judge the text as the reader joins it (letters stored one by one are joined back into words there)
    const { pageBlocks } = await import('./pdftext');
    const text = (await pageBlocks(page)).map((b) => b.text).join(' ');
    return textQuality(text) !== 'ok';
  } catch { return true; }
}

// ---------- the engine ----------
let worker: Promise<any> | null = null;
let idle: any;
async function engine() {
  clearTimeout(idle);
  if (!worker) {
    worker = (async () => {
      const T: any = await import('tesseract.js');
      const base = new URL('./ocr/', document.baseURI).href;
      return T.createWorker(['ara', 'eng'], 1, { workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', workerBlobURL: false, gzip: true });
    })();
    worker.catch(() => { worker = null; });
  }
  return worker;
}
function release() {
  clearTimeout(idle);
  idle = setTimeout(async () => { const w = worker; worker = null; try { (await w)?.terminate(); } catch { /* */ } }, 90_000);
}

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

/** Draw the page (without the reader's own rotation) and recognise its text. */
async function recognise(page: any): Promise<OcrPage> {
  const base = page.getViewport({ scale: 1 });
  let scale = 1800 / base.width;
  if (base.width * base.height * scale * scale > 7_000_000) scale = Math.sqrt(7_000_000 / (base.width * base.height));
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const w = await engine();
  try {
    const { data } = await w.recognize(c, {}, { blocks: true, text: false });
    const W = c.width, H = c.height;
    const box = (b: any): Box => [b.x0 / W, b.y0 / H, (b.x1 - b.x0) / W, (b.y1 - b.y0) / H];
    const lines: OcrLine[] = [];
    let p = 0, confSum = 0, confN = 0;
    for (const blk of data.blocks || []) for (const para of blk.paragraphs || []) {
      for (const ln of para.lines || []) {
        const words = (ln.words || []).filter((x: any) => x.text?.trim() && x.confidence > 15);
        if (!words.length) continue;
        words.forEach((x: any) => { confSum += x.confidence; confN++; });
        const t = words.map((x: any) => x.text.trim()).join(' ').normalize('NFKC');
        lines.push({ t, b: box(ln.bbox), w: words.map((x: any) => ({ t: x.text.trim().normalize('NFKC'), b: box(x.bbox) })), p, rtl: RTL.test(t) });
      }
      p++;
    }
    return { v: 1, at: Date.now(), lines, conf: confN ? Math.round(confSum / confN) : 0 };
  } finally {
    c.width = 0; c.height = 0;
    release();
  }
}

/** Recognise one page of an open PDF and keep the result. */
export async function ocrPage(doc: any, hash: string, num: number): Promise<OcrPage> {
  const page = await doc.getPage(num);
  const res = await recognise(page);
  mem.set(key(hash, num), res);
  await put('content', key(hash, num), res);
  window.dispatchEvent(new CustomEvent('ml-ocr', { detail: { hash, page: num } }));
  return res;
}

// ---------- whole-book job (keeps going while the app is open, even after the book is closed) ----------
export interface OcrJob { bookId: string; title: string; done: number; total: number; page: number; stop?: boolean; error?: string }
export const useOcr = create<{ job: OcrJob | null; queue: string[] }>(() => ({ job: null, queue: [] }));

export function queueBookOcr(bookId: string) {
  const st = useOcr.getState();
  if (st.job?.bookId === bookId || st.queue.includes(bookId)) return;
  useOcr.setState({ queue: [...st.queue, bookId] });
  if (!st.job) void runQueue();
}
export function stopOcr() { const j = useOcr.getState().job; if (j) useOcr.setState({ job: { ...j, stop: true }, queue: [] }); }

async function runQueue() {
  while (useOcr.getState().queue.length) {
    const [bookId, ...rest] = useOcr.getState().queue;
    useOcr.setState({ queue: rest });
    const b = useStore.getState().books[bookId];
    if (!b || b.format !== 'pdf') continue;
    let doc: any;
    try {
      const file = await loadFile(b.fileHash);
      if (!file) throw new Error('file not on this device');
      doc = await openPdf(file);
      const n = doc.numPages as number;
      useOcr.setState({ job: { bookId, title: b.title, done: 0, total: n, page: 1 } });
      let recognised = 0;
      for (let p = 1; p <= n; p++) {
        if (useOcr.getState().job?.stop) break;
        useOcr.setState((s) => ({ job: s.job && { ...s.job, page: p } }));
        if (!(await getOcr(b.fileHash, p))) {
          const page = await doc.getPage(p);
          if (await pageIsScanned(page)) { await ocrPage(doc, b.fileHash, p); recognised++; }
        } else recognised++;
        useOcr.setState((s) => ({ job: s.job && { ...s.job, done: p } }));
        if (p % 5 === 0 || p === n) useStore.getState().updateBook(bookId, { ocr: { pages: recognised, total: n, finished: p === n || undefined } });
      }
      const stopped = useOcr.getState().job?.stop;
      useStore.getState().updateBook(bookId, { ocr: { pages: recognised, total: n, finished: !stopped || undefined } });
      if (!stopped) useStore.getState().toast(useStore.getState().t('ocr.bookDone', { t: b.title }));
    } catch (e: any) {
      logError(`Text recognition failed for ${b.title}: ${e?.message || e}`, 'ocr');
      useStore.getState().toast(useStore.getState().t('ocr.failed'));
    } finally {
      try { await doc?.destroy?.(); } catch { /* */ }
      useOcr.setState({ job: null });
    }
  }
}

// ---------- search inside recognised books (for the main Search page) ----------
export interface OcrHit { bookId: string; page: number; snippet: string }
const fold = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[ً-ٰـ]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[̀-ͯ]/g, '');

/** Look for words in every page that has been recognised. Stops at `limit` hits; `isStale` lets a newer search cancel it. */
export async function searchOcr(q: string, limit = 30, isStale: () => boolean = () => false): Promise<OcrHit[]> {
  const words = fold(q.trim()).split(/\s+/).filter(Boolean);
  if (!words.length || words.join('').length < 2) return [];
  const books = Object.values(useStore.getState().books).filter((b) => !b.deleted && b.ocr?.pages);
  const out: OcrHit[] = [];
  for (const b of books) {
    for (let p = 1; p <= (b.ocr!.total || 0); p++) {
      if (isStale()) return out;
      const o = await getOcr(b.fileHash, p);
      if (!o) continue;
      const text = ocrText(o).replace(/\s+/g, ' ');
      const f = fold(text);
      if (!words.every((w) => f.includes(w))) continue;
      // folding can change length slightly; take the snippet around the first word's position
      const at = Math.max(0, f.indexOf(words[0]));
      out.push({ bookId: b.id, page: p, snippet: (at > 50 ? '…' : '') + text.slice(Math.max(0, at - 50), at + 90) + '…' });
      if (out.length >= limit) return out;
    }
  }
  return out;
}
