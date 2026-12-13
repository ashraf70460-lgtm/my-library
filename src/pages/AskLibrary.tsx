import { useEffect, useRef, useState } from 'react';
import { Send, Loader2, Sparkles, RotateCcw, Square } from 'lucide-react';
import { create } from 'zustand';
import { useStore, useT, useLang } from '../store';
import { Card } from '../components/ui';
import { aiAsk, aiAvailable, aiErrorKey, type AiMsg } from '../lib/ai';
import { AiText } from '../components/AiText';
import { countryName } from '../lib/world';
import { genreLabel } from '../lib/genres';

const useChat = create<{ msgs: AiMsg[] }>(() => ({ msgs: [] })); // kept while the app is open

/** One line per book: what the assistant knows about the library (no book text). */
function catalogue(lang: 'en' | 'ar'): string {
  const s = useStore.getState();
  const books = Object.values(s.books).filter((b) => !b.deleted);
  const yr = (n?: number) => (n ? new Date(n).getFullYear() : '');
  const lines = books.map((b) => [
    b.id, b.title, b.authors.join(' & '), b.countries.map((c) => countryName(c, 'en')).join('/'),
    b.genres.map((g) => genreLabel(g, 'en')).join('/'), b.language || '', b.year || '',
    b.status + (b.status === 'completed' && b.completedAt ? ' ' + yr(b.completedAt) : b.status === 'reading' ? ' ' + Math.round((b.progress || 0) * 100) + '%' : ''),
    b.rating ? b.rating + '/5' : '', b.favorite ? 'fav' : '', b.archived ? 'archived' : '', b.pages ? b.pages + 'p' : '',
    [...(b.tags || []), ...(b.subjects || [])].slice(0, 5).join('/'), b.sourceFolder || '',
  ].join(' | ').replace(/( \| )+$/, ''));
  const by = (st: string) => books.filter((b) => b.status === st).length;
  const recent = books.filter((b) => b.completedAt).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0)).slice(0, 15).map((b) => b.id);
  const notes = Object.values(s.annotations).filter((a) => !a.deleted);
  const noted = new Map<string, number>(); notes.forEach((a) => noted.set(a.bookId, (noted.get(a.bookId) || 0) + 1));
  const mostNoted = [...noted.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, n]) => `${id}(${n})`).join(', ');
  return `THE READER'S LIBRARY — ${books.length} books (${by('completed')} finished, ${by('reading')} reading, ${by('want')} want to read, ${by('unread')} not started). Interface language: ${lang}.
Recently finished (newest first): ${recent.join(', ') || 'none recorded'}
Books with the most highlights/notes (id(count)): ${mostNoted || 'none'}
Columns: id | title | authors | countries | genres | language | year | status | rating | favourite | archived | pages | tags/subjects | folder
<library>
${lines.join('\n')}
</library>`;
}

export default function AskLibraryPage() {
  const t = useT();
  const lang = useLang();
  const s = useStore();
  const { msgs } = useChat();
  const setMsgs = (m: AiMsg[]) => useChat.setState({ msgs: m });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const abort = useRef<AbortController | null>(null);
  const ctx = useRef<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [msgs.length, busy]);

  const ask = async (question: string) => {
    const qq = question.trim();
    if (!qq || busy) return;
    setErr(''); setQ('');
    const next: AiMsg[] = [...msgs, { role: 'user', content: qq }];
    setMsgs(next); setBusy(true);
    try {
      if (!ctx.current) ctx.current = catalogue(lang);
      abort.current = new AbortController();
      const instructions = `You are the librarian of one reader's private library (Arabic and English books). You see a catalogue of their books, not the books' text.
- Answer in the language of the question.
- When you mention a book from the library, write it ONLY as [[b:ID]] using its id from the catalogue (the app shows it as a tappable title). Never invent ids.
- For "which of my books…" questions, use titles, authors, countries, genres, tags and your general knowledge of those books; say when you are unsure what a book covers.
- For recommendations, prefer unread books in the library and explain each pick in one line, linking it to what they have read, rated or noted. If they ask for books to get, you may suggest books not in the library, clearly marked as "not in your library".
- Be concise and practical: short lists, one line per book.`;
      const out = await aiAsk({ instructions, context: ctx.current, messages: next, maxTokens: 1800, onText: (txt) => setMsgs([...next, { role: 'assistant', content: txt }]), signal: abort.current.signal });
      setMsgs([...next, { role: 'assistant', content: out }]);
    } catch (e: any) {
      if (e?.name !== 'AbortError') setErr(t(aiErrorKey(e)));
    } finally { setBusy(false); abort.current = null; }
  };
  const bookLabel = (id: string) => { const b = s.books[id]; return b && !b.deleted ? b.title + (b.authors[0] ? ' — ' + b.authors[0] : '') : undefined; };
  const quick = [t('askl.q.next'), t('askl.q.short'), t('askl.q.topic'), t('askl.q.pattern'), t('askl.q.buy')];

  return (
    <div className="mx-auto flex max-w-3xl flex-col" style={{ minHeight: 'calc(100vh - 160px)' }}>
      <h1 className="mb-1 flex items-center gap-2 font-display text-3xl font-semibold"><Sparkles size={26} />{t('nav.ask')}</h1>
      <p className="mb-5 text-muted">{t('askl.intro')}</p>
      {!aiAvailable() ? <Card><p className="text-sm">{t('ai.err.no-passcode')}</p></Card> : (
        <>
          <div className="flex-1 space-y-4">
            {!msgs.length && <div className="flex flex-wrap gap-2">{quick.map((x) => <button key={x} type="button" onClick={() => ask(x)} className="rounded-2xl border border-line bg-card px-4 py-2.5 text-start text-sm hover:bg-paper" dir="auto">{x}</button>)}</div>}
            {msgs.map((m, i) => (
              m.role === 'user'
                ? <div key={i} className="ms-auto max-w-[85%] whitespace-pre-wrap rounded-2xl bg-paper px-4 py-2.5" dir="auto">{m.content}</div>
                : <Card key={i} className="!p-4"><AiText text={m.content} bookLabel={bookLabel} onBook={(id) => s.navigate({ name: 'book', id })} /></Card>
            ))}
            {busy && msgs[msgs.length - 1]?.role === 'user' && <p className="flex items-center gap-2 text-sm text-muted"><Loader2 size={15} className="animate-spin" />{t('ai.working')}</p>}
            {err && <p className="text-sm text-wine">{err}</p>}
            <div ref={end} />
          </div>
          <form className="sticky bottom-20 mt-4 flex items-end gap-2 rounded-3xl border border-line bg-card p-2 shadow-sm lg:bottom-4" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
            {msgs.length > 0 && !busy && <button type="button" title={t('ask.new')} onClick={() => { setMsgs([]); setErr(''); ctx.current = null; }} className="mb-1.5 p-2 text-muted hover:text-ink"><RotateCcw size={17} /></button>}
            <textarea dir="auto" rows={1} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(q); } }}
              placeholder={t('askl.placeholder')} className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2.5 outline-none" />
            {busy ? <button type="button" onClick={() => abort.current?.abort()} className="rounded-full bg-paper p-3" title={t('ocr.stop')}><Square size={17} /></button>
              : <button type="submit" disabled={!q.trim()} className="rounded-full bg-forest p-3 text-ivory disabled:opacity-40"><Send size={17} className="rtl:-scale-x-100" /></button>}
          </form>
          <p className="mt-2 text-center text-xs text-muted">{t('askl.note')}</p>
        </>
      )}
    </div>
  );
}
