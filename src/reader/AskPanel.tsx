import { useEffect, useRef, useState } from 'react';
import { Send, Loader2, Sparkles, RotateCcw, Square } from 'lucide-react';
import { useT } from '../store';
import { aiAsk, aiAvailable, aiErrorKey, type AiMsg } from '../lib/ai';
import { AiText } from '../components/AiText';
import type { Book } from '../types';
import type { FlowContent } from '../lib/parse';
import type { Loc } from './FlowReader';

type Scope = 'sofar' | 'whole';
const chats = new Map<string, { scope: Scope; msgs: AiMsg[] }>(); // kept while the app is open
const LIMIT = { sofar: 160_000, whole: 320_000 }; // characters of book text sent with a question

/** The book text the assistant reads: up to the reader's place (no spoilers) or the whole book, with page or chapter marks. */
async function bookContext(book: Book, isPdf: boolean, pages: number, content: FlowContent | null, api: any, loc: Loc, scope: Scope, onProgress: (p: number) => void): Promise<string> {
  const limit = LIMIT[scope];
  const parts: string[] = [];
  if (isPdf) {
    const last = scope === 'whole' ? pages : Math.min(pages, (loc.page || 1));
    let size = 0;
    // read backwards from the place reached, so the nearest pages are always included
    for (let p = last; p >= 1 && size < limit; p--) {
      const txt = ((await api?.pageText?.(p)) || '').trim();
      if (txt) { const chunk = `[p. ${p}]\n${txt}`; parts.unshift(chunk); size += chunk.length; }
      if (p % 10 === 0) onProgress((last - p) / last);
    }
  } else if (content) {
    const last = scope === 'whole' ? content.chapters.length - 1 : loc.chapter;
    let size = 0;
    for (let c = last; c >= 0 && size < limit; c--) {
      const ch = content.chapters[c];
      let txt = ch.text.trim();
      if (scope === 'sofar' && c === last && loc.ratio < 0.98) txt = txt.slice(0, Math.max(2000, Math.ceil(txt.length * Math.min(1, loc.ratio + 0.05))));
      if (txt) { const chunk = `[ch. ${c + 1}] ${ch.title || ''}\n${txt}`; parts.unshift(chunk); size += chunk.length; }
    }
  }
  let text = parts.join('\n\n');
  if (text.length > limit) text = '…' + text.slice(text.length - limit);
  const head = `BOOK: ${book.title}${book.authors.length ? ' — ' + book.authors.join(', ') : ''}${book.year ? ' (' + book.year + ')' : ''}\n` +
    (scope === 'sofar' ? `The reader is at ${isPdf ? 'page ' + (loc.page || 1) + ' of ' + pages : 'chapter ' + (loc.chapter + 1) + ' of ' + (content?.chapters.length || '?')}. The text below ends at that point.\n` : 'The text below is the whole book (or as much of it as fits).\n');
  return `${head}\n<book_text>\n${text || '(no text could be read from this book — it may be scanned pages whose text has not been recognised yet)'}\n</book_text>`;
}

export function AskPanel({ book, isPdf, pages, content, api, loc, onPage, onChapter }: {
  book: Book; isPdf: boolean; pages: number; content: FlowContent | null; api: React.RefObject<any>; loc: Loc;
  onPage: (p: number) => void; onChapter: (c: number) => void;
}) {
  const t = useT();
  const saved = chats.get(book.id);
  const [scope, setScope] = useState<Scope>(saved?.scope || 'sofar');
  const [msgs, setMsgs] = useState<AiMsg[]>(saved?.msgs || []);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<'' | 'reading' | 'thinking'>('');
  const [readPct, setReadPct] = useState(0);
  const [err, setErr] = useState('');
  const ctxCache = useRef<{ key: string; text: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const [selection] = useState(() => (window.getSelection()?.toString() || '').replace(/\s+/g, ' ').trim().slice(0, 1500));
  useEffect(() => { chats.set(book.id, { scope, msgs }); end.current?.scrollIntoView({ block: 'end' }); }, [msgs, scope]);

  const place = isPdf ? `p${loc.page}` : `c${loc.chapter}`;
  const ask = async (question: string) => {
    const qq = question.trim();
    if (!qq || busy) return;
    setErr(''); setQ('');
    const next: AiMsg[] = [...msgs, { role: 'user', content: qq }];
    setMsgs(next);
    try {
      const key = `${scope}:${scope === 'sofar' ? place : 'all'}`;
      if (ctxCache.current?.key !== key) {
        setBusy('reading'); setReadPct(0);
        ctxCache.current = { key, text: await bookContext(book, isPdf, pages, content, api.current, loc, scope, setReadPct) };
      }
      setBusy('thinking');
      abort.current = new AbortController();
      const ref = isPdf ? '[p. N]' : '[ch. N]';
      const instructions = `You are a reading companion inside the reader's personal library app. Help them understand and enjoy the book.
- Answer in the language of the question (Arabic or English).
- Base answers on the book text provided. If something is not in that text, say so plainly; you may add general background only when it helps, and label it as background.
- Point to where things are with references like ${ref} using the marks in the text (for example ${isPdf ? '[p. 12]' : '[ch. 3]'}), so the reader can jump there.
- ${scope === 'sofar' ? 'The reader has only read up to the end of the text given. Never reveal or hint at what happens later in the book.' : 'The whole book is provided; the reader chose to allow discussion of all of it.'}
- Be concise: usually under 200 words, short paragraphs or a few bullets. No long quotations; quote a few words at most.`;
      const out = await aiAsk({ instructions, context: ctxCache.current.text, messages: next, onText: (txt) => setMsgs([...next, { role: 'assistant', content: txt }]), signal: abort.current.signal });
      setMsgs([...next, { role: 'assistant', content: out }]);
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      setErr(t(aiErrorKey(e)));
      setMsgs(next);
    } finally { setBusy(''); abort.current = null; }
  };

  if (!aiAvailable()) return <p className="text-sm" style={{ color: 'var(--r-muted)' }}>{t('ai.err.no-passcode')}</p>;

  const quick = [t('ask.q.summary'), t(isPdf ? 'ask.q.explainPage' : 'ask.q.explainChapter'), t('ask.q.people'), t('ask.q.think')];
  return (
    <div className="flex h-full flex-col">
      <div className="mb-3 flex gap-1.5 text-xs">
        {(['sofar', 'whole'] as Scope[]).map((sc) => (
          <button key={sc} type="button" onClick={() => { setScope(sc); ctxCache.current = null; }} className="rounded-full border px-3 py-1" style={scope === sc ? { background: 'var(--r-accent, #2f4f3e)', color: '#fff', borderColor: 'transparent' } : { borderColor: 'var(--r-line)' }}>{t('ask.scope.' + sc)}</button>
        ))}
      </div>
      <div className="flex-1 space-y-3 text-sm">
        {!msgs.length && (
          <>
            <p style={{ color: 'var(--r-muted)' }}>{t('ask.intro')}</p>
            {selection && <button type="button" onClick={() => ask(t('ask.q.selection', { s: selection }))} className="block w-full rounded-xl border p-2.5 text-start" style={{ borderColor: 'var(--r-line)' }} dir="auto"><Sparkles size={13} className="me-1 inline" />{t('ask.explainSel')} «{selection.slice(0, 120)}{selection.length > 120 ? '…' : ''}»</button>}
            <div className="flex flex-col gap-1.5">{quick.map((x) => <button key={x} type="button" onClick={() => ask(x)} className="rounded-xl border px-3 py-2 text-start" style={{ borderColor: 'var(--r-line)' }} dir="auto">{x}</button>)}</div>
          </>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={m.role === 'user' ? 'ms-8 rounded-2xl px-3 py-2' : ''} style={m.role === 'user' ? { background: 'var(--r-line, #eee)' } : undefined} dir="auto">
            {m.role === 'user' ? <span className="whitespace-pre-wrap">{m.content.length > 400 ? m.content.slice(0, 400) + '…' : m.content}</span> : <AiText text={m.content} onPage={isPdf ? onPage : undefined} onChapter={!isPdf ? (c) => onChapter(c - 1) : undefined} />}
          </div>
        ))}
        {busy === 'reading' && <p className="flex items-center gap-2" style={{ color: 'var(--r-muted)' }}><Loader2 size={14} className="animate-spin" />{t('ask.reading')}{readPct > 0 ? ` ${Math.round(readPct * 100)}%` : ''}</p>}
        {busy === 'thinking' && msgs[msgs.length - 1]?.role === 'user' && <p className="flex items-center gap-2" style={{ color: 'var(--r-muted)' }}><Loader2 size={14} className="animate-spin" />{t('ai.working')}</p>}
        {err && <p className="text-wine">{err}</p>}
        <div ref={end} />
      </div>
      <form className="sticky bottom-0 mt-3 flex items-end gap-2 pt-2" style={{ background: 'var(--r-bg)' }} onSubmit={(e) => { e.preventDefault(); ask(q); }}>
        {msgs.length > 0 && !busy && <button type="button" title={t('ask.new')} onClick={() => { setMsgs([]); setErr(''); }} className="mb-1 p-1.5 opacity-60 hover:opacity-100"><RotateCcw size={16} /></button>}
        <textarea dir="auto" rows={2} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(q); } }}
          placeholder={t('ask.placeholder')} className="min-h-[44px] flex-1 resize-none rounded-2xl border px-3 py-2 text-sm outline-none" style={{ background: 'transparent', borderColor: 'var(--r-line)', color: 'inherit' }} />
        {busy ? <button type="button" title={t('ocr.stop')} onClick={() => abort.current?.abort()} className="mb-0.5 rounded-full p-2.5" style={{ background: 'var(--r-line)' }}><Square size={16} /></button>
          : <button type="submit" disabled={!q.trim()} className="mb-0.5 rounded-full bg-forest p-2.5 text-ivory disabled:opacity-40"><Send size={16} className="rtl:-scale-x-100" /></button>}
      </form>
      <p className="mt-2 text-[11px]" style={{ color: 'var(--r-muted)' }}>{t('ask.note')}</p>
    </div>
  );
}
