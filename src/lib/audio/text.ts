// Book → audio-ready text: chapters, cleaned of headers, footers and page numbers, cut into short passages.
// Shared by every audio feature (audiobook now; character voices and podcasts later). The original file is only read.
import type { Book } from '../../types';
import { get, put, loadFile } from '../storage';
import { textQuality } from '../textQuality';

export interface Seg { h: string; text: string; page?: number; start?: number; end?: number } // start/end: offsets in the chapter text (flow books)
export interface AudioChapter { title: string; segs: Seg[]; chars: number; skipped?: 'contents'; firstPage?: number; lastPage?: number; missingPages?: number; ocrPages?: number }
export interface AudioText { v: number; fileHash: string; lang: string; chapters: AudioChapter[]; chars: number; at: number }

const VERSION = 6;
const memo = new Map<string, AudioText>();
const SEG_MAX = 1500;      // characters per passage (about 1.5–2 minutes of speech)
const SEG_MIN = 300;

/** Short fingerprint of a passage: the same words give the same fingerprint, so unchanged passages are never regenerated. */
export function fp(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 + c, 2246822519) ^ (h2 >>> 13); }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
}

const SENT_END = /[.!?؟…»"”:)\]]$/;
const clean = (s: string) => s
  .replace(/ا([أإآ])ل/g, 'ال$1')                            // "األصلية" → "الأصلية": the لأ pair comes out of many PDFs in the wrong order
  .replace(/\[\d{1,3}\]|\(\d{1,3}\)(?=\s|$)/g, '')        // footnote markers
  .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '') // soft hyphens, direction marks
  .replace(/ـ+/g, '')                                       // Arabic tatweel (stretching) — not spoken
  .replace(/\s+([\u064b-\u065f\u0670])/g, '$1')            // a vowel mark split from its letter ("الم ُتهرب")
  .replace(/\s+/g, ' ').trim();

/** Cut paragraphs into passages of about SEG_MAX characters, breaking at sentence ends where possible. */
function segment(paras: { text: string; page?: number; start?: number }[]): Seg[] {
  const out: Seg[] = [];
  let buf = '', page: number | undefined, start: number | undefined, end: number | undefined;
  const flush = () => { const t = buf.trim(); if (t) out.push({ h: fp(t), text: t, page, start, end }); buf = ''; page = undefined; start = undefined; };
  for (const p of paras) {
    let t = clean(p.text);
    if (!t || !/[\p{L}\p{N}]/u.test(t)) continue;
    if (buf && buf.length + t.length + 1 > SEG_MAX && buf.length >= SEG_MIN) flush();
    if (page === undefined) page = p.page;
    if (start === undefined) start = p.start;
    end = p.start !== undefined ? p.start + p.text.length : undefined;
    while (t.length > SEG_MAX) {
      // a very long paragraph: break after a sentence near the limit
      const room = Math.max(SEG_MIN, SEG_MAX - buf.length);
      const slice = t.slice(0, room);
      const m = [...slice.matchAll(/[.!?؟…;؛](?:["”»)\]]*)\s/g)].pop();
      const cut = m && m.index! > room * 0.4 ? m.index! + m[0].length : Math.max(slice.lastIndexOf('، '), slice.lastIndexOf(', '), slice.lastIndexOf(' ')) + 1 || room;
      buf += (buf ? ' ' : '') + t.slice(0, cut).trim();
      flush(); page = p.page; t = t.slice(cut).trim();
    }
    buf += (buf ? '\n' : '') + t;
  }
  flush();
  return out;
}

// ---------- flow books (EPUB, DOCX, FB2, TXT, HTML, MD) ----------
async function flowChapters(book: Book, file: Blob): Promise<AudioChapter[]> {
  const { openFlow } = await import('../parse');
  const c = await openFlow(file, book);
  try {
    const out: AudioChapter[] = [];
    let carryTitle = '';
    c.chapters.forEach((ch, i) => {
      const paras: { text: string; start: number }[] = [];
      const re = /[^\n]+/g; let m: RegExpExecArray | null;
      while ((m = re.exec(ch.text))) paras.push({ text: m[0], start: m.index });
      const segs = segment(paras);
      const chars = segs.reduce((n, s) => n + s.text.length, 0);
      const title = (ch.title || c.toc.find((x) => x.chapter === i)?.label || '').trim();
      // title pages and very short sections are joined to the next chapter instead of standing alone
      if (chars < 200 && i < c.chapters.length - 1) { carryTitle = carryTitle || title; out.push({ title: title || `${i + 1}`, segs, chars }); return; }
      out.push({ title: title || carryTitle || `${i + 1}`, segs, chars });
      carryTitle = '';
    });
    return out;
  } finally { c.cleanup(); }
}

// ---------- PDF ----------
const norm = (s: string) => s.replace(/[\d٠-٩۰-۹]+/g, '#').replace(/\s+/g, ' ').trim();

async function pdfChapters(book: Book, file: Blob, onProgress?: (p: number) => void): Promise<AudioChapter[]> {
  const [{ openPdf }, { pageBlocks }, ocr, { pdfOutline }] = await Promise.all([import('../pdf'), import('../pdftext'), import('../ocr'), import('../parse')]);
  const doc = await openPdf(file);
  try {
    const n: number = doc.numPages;
    const pages: { blocks: { type: string; text: string }[]; scanned: boolean; ocr: boolean }[] = [];
    for (let p = 1; p <= n; p++) {
      const page = await doc.getPage(p);
      let blocks = await pageBlocks(page);
      let scanned = false, usedOcr = false;
      // no text, or text that would be read as nonsense: use the recognised text instead, or skip the page
      if (textQuality(blocks.map((b) => b.text).join(' ')) !== 'ok') {
        const o = await ocr.getOcr(book.fileHash, p);
        if (o) { usedOcr = true; blocks = ocr.ocrText(o).split(/\n{2,}/).map((t) => ({ type: 'p' as const, text: t.replace(/\n/g, ' ') })); }
        else scanned = true;
      }
      pages.push({ blocks, scanned, ocr: usedOcr });
      if (p % 10 === 0) onProgress?.(p / n);
    }
    // running headers/footers: first or last line that repeats on many pages (page numbers ignored)
    const counts = new Map<string, number>();
    for (const pg of pages) for (const b of [pg.blocks[0], pg.blocks[pg.blocks.length - 1]]) if (b && b.text.length < 120) { const k = norm(b.text); counts.set(k, (counts.get(k) || 0) + 1); }
    const textPages = pages.filter((p) => p.blocks.length).length || 1;
    const repeated = new Set([...counts.entries()].filter(([, c]) => c >= Math.max(3, textPages * 0.2)).map(([k]) => k));
    for (const pg of pages) {
      while (pg.blocks.length && repeated.has(norm(pg.blocks[0].text))) pg.blocks.shift();
      while (pg.blocks.length && repeated.has(norm(pg.blocks[pg.blocks.length - 1].text))) pg.blocks.pop();
    }
    // chapters: the book's own contents (top level) when it has page numbers, otherwise every 12 pages
    const toc = (book.toc?.length ? book.toc : await pdfOutline(doc)).filter((t) => t.page && t.page >= 1 && t.page <= n);
    const top = toc.length ? Math.min(...toc.map((t) => t.level || 0)) : 0;
    let starts = toc.filter((t) => (t.level || 0) === top).map((t) => ({ page: t.page!, title: t.label }));
    starts = starts.filter((s, i) => i === 0 || s.page > starts[i - 1].page);
    if (starts.length < 2) starts = Array.from({ length: Math.ceil(n / 12) }, (_, i) => ({ page: i * 12 + 1, title: '' }));
    if (starts[0].page > 1) starts.unshift({ page: 1, title: '' });
    const out: AudioChapter[] = [];
    starts.forEach((s, i) => {
      const last = (starts[i + 1]?.page || n + 1) - 1;
      const paras: { text: string; page: number }[] = [];
      let missing = 0, ocrPages = 0;
      for (let p = s.page; p <= last; p++) {
        const pg = pages[p - 1];
        if (pg.scanned) { missing++; continue; }
        if (pg.ocr) ocrPages++;
        for (const b of pg.blocks) {
          const prev = paras[paras.length - 1];
          // a paragraph that runs on from the previous page joins it
          if (prev && prev.page === p - 1 && b === pg.blocks[0] && b.type === 'p' && !SENT_END.test(prev.text)) prev.text += ' ' + b.text;
          else paras.push({ text: b.text, page: p });
        }
      }
      const segs = segment(paras);
      out.push({ title: s.title || '', segs, chars: segs.reduce((k, x) => k + x.text.length, 0), firstPage: s.page, lastPage: last, missingPages: missing || undefined, ocrPages: ocrPages || undefined });
    });
    return out;
  } finally { try { await doc.destroy(); } catch { /* */ } }
}

const isArabic = (s: string) => (s.match(/[\u0600-\u06ff]/g) || []).length > (s.match(/[a-z]/gi) || []).length;

// a list of chapters or an index is not read aloud (as in published audiobooks)
const CONTENTS = /^\s*(table of contents|contents|index|المحتويات|محتويات الكتاب|الفهرس|فهرس(?: المحتويات)?)\s*$/i;
function skipContents(chs: AudioChapter[]) {
  for (const c of chs) if (CONTENTS.test(c.title) && c.segs.length) { c.skipped = 'contents'; c.segs = []; c.chars = 0; }
  return chs;
}

/** The book prepared for listening. Kept on the device, and made again only when the file or this code changes. */
export async function audioText(book: Book, opts: { fresh?: boolean; onProgress?: (p: number) => void } = {}): Promise<AudioText> {
  const key = `abt:${book.fileHash}`;
  if (!opts.fresh) {
    const m = memo.get(key);
    if (m) return m;
    const cached = await get<AudioText>('content', key);
    if (cached?.v === VERSION) { memo.set(key, cached); return cached; }
  }
  const file = await loadFile(book.fileHash);
  if (!file) throw new Error('no-file');
  const chapters = skipContents(book.format === 'pdf' ? await pdfChapters(book, file, opts.onProgress) : await flowChapters(book, file));
  const sample = chapters.flatMap((c) => c.segs.slice(0, 2).map((s) => s.text)).join(' ').slice(0, 4000);
  const res: AudioText = { v: VERSION, fileHash: book.fileHash, lang: book.language || (isArabic(sample) ? 'ar' : 'en'), chapters, chars: chapters.reduce((n, c) => n + c.chars, 0), at: Date.now() };
  await put('content', key, res);
  memo.set(key, res);
  return res;
}
