// "How it's read": rules (numbers, symbols, abbreviations, spelled capitals) and your pronunciation list,
// for all books (kept on this device) or for this book (synced with the book). Includes a try-it box.
import { useEffect, useState } from 'react';
import { Plus, X, Volume2, Wand2 } from 'lucide-react';
import { useStore, useT, useLang } from '../store';
import { Button, Card, Chip } from './ui';
import type { Book } from '../types';
import { DEFAULT_SPEECH, speechText, type PronEntry, type SpeechPrefs } from '../lib/speech';
import { settingsOf } from '../lib/audio/audiobook';
import { testVoice } from '../reader/tts';

const SAMPLES = {
  ar: 'قال د. أحمد عام 1998م إن 25% من مرضى COPD — أي نحو 3.5 مليون — يعالَجون بين 10-20 يوماً (انظر ص 45).',
  en: 'Dr. Smith wrote in Chapter IV that 25% of COPD cases — about 3.5 million — cost $120 & more (see p. 45).',
};

export function SpeechSettings({ book, lang, sample }: { book: Book; lang: string; sample?: string }) {
  const t = useT();
  const ui = useLang();
  const s = useStore();
  const L = lang === 'ar' ? 'ar' : 'en';
  const prefs: SpeechPrefs = { ...DEFAULT_SPEECH, ...(s.settings.speech || {}) };
  const bookDict: PronEntry[] = book.audio?.pron || [];
  const [scope, setScope] = useState<'all' | 'book'>('book');
  const [pf, setPf] = useState({ from: '', to: '' });
  const [tryText, setTryText] = useState(sample || SAMPLES[L]);
  const [heard, setHeard] = useState('');
  useEffect(() => { if (sample) setTryText(sample); }, [sample]);

  const setPrefs = (patch: Partial<SpeechPrefs>) => s.setSettings({ speech: { ...prefs, ...patch } });
  const setBookDict = (pron: PronEntry[]) => s.updateBook(book.id, { audio: { ...settingsOf(book, L), ...(book.audio || {}), pron } });
  const list = scope === 'all' ? prefs.dict : bookDict;
  const save = (next: PronEntry[]) => (scope === 'all' ? setPrefs({ dict: next }) : setBookDict(next));
  const add = () => {
    const from = pf.from.trim(), to = pf.to.trim();
    if (!from || !to) return;
    save([...list.filter((e) => e.from !== from), { from, to }]);
    setPf({ from: '', to: '' });
  };
  const prepared = speechText(tryText, L, bookDict, prefs);

  const Toggle = ({ k, label }: { k: 'numbers' | 'symbols' | 'abbreviations' | 'spellCaps'; label: string }) => (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1 accent-[rgb(var(--c-forest))]" checked={!!prefs[k]} onChange={(e) => setPrefs({ [k]: e.target.checked })} />
      <span>{label}</span>
    </label>
  );

  return (
    <Card className="mb-5">
      <h3 className="mb-1 flex items-center gap-2 font-semibold"><Wand2 size={17} className="text-forest" />{t('sp.title')}</h3>
      <p className="mb-3 text-sm text-muted">{t('sp.intro')}</p>
      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <Toggle k="numbers" label={t('sp.numbers')} />
        <Toggle k="symbols" label={t('sp.symbols')} />
        <Toggle k="abbreviations" label={t('sp.abbr')} />
        <Toggle k="spellCaps" label={t('sp.caps')} />
      </div>

      <h4 className="mb-1 text-sm font-semibold">{t('abk.pron')}</h4>
      <p className="mb-2 text-xs text-muted">{t('sp.dictHint')}</p>
      <div className="mb-2 flex flex-wrap gap-1.5">
        <Chip active={scope === 'book'} onClick={() => setScope('book')}>{t('sp.thisBook')} · {bookDict.length}</Chip>
        <Chip active={scope === 'all'} onClick={() => setScope('all')}>{t('sp.allBooks')} · {prefs.dict.length}</Chip>
      </div>
      {list.map((r, i) => (
        <div key={r.from + i} className="mb-1 flex items-center gap-2 text-sm">
          <span className="rounded bg-paper px-2 py-0.5" dir="auto">{r.from}</span><span className="text-muted">{ui === 'ar' ? '←' : '→'}</span><span className="rounded bg-paper px-2 py-0.5" dir="auto">{r.to}</span>
          <button type="button" className="ms-auto p-1 text-muted hover:text-wine" onClick={() => save(list.filter((_, k) => k !== i))} aria-label={t('delete')}><X size={14} /></button>
        </div>
      ))}
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input className="field !min-h-[38px] min-w-[8rem] flex-1" dir="auto" placeholder={t('abk.pronFrom')} value={pf.from} onChange={(e) => setPf({ ...pf, from: e.target.value })} />
        <input className="field !min-h-[38px] min-w-[8rem] flex-1" dir="auto" placeholder={t('abk.pronTo')} value={pf.to} onChange={(e) => setPf({ ...pf, to: e.target.value })} />
        <Button type="button" size="sm" variant="ghost" disabled={!pf.to.trim()} onClick={() => testVoice(L, pf.to.trim(), setHeard)}><Volume2 size={14} />{t('sp.hear')}</Button>
        <Button type="submit" size="sm"><Plus size={14} />{t('add')}</Button>
      </form>
      <p className="mt-2 text-xs text-muted">{t('sp.examples')}</p>

      <h4 className="mb-1 mt-4 text-sm font-semibold">{t('sp.try')}</h4>
      <textarea className="field min-h-[72px] w-full text-sm" dir="auto" value={tryText} onChange={(e) => setTryText(e.target.value)} />
      <div className="mt-2 rounded-xl bg-paper px-3 py-2 text-sm" dir="auto"><span className="text-xs text-muted">{t('sp.willSay')} </span>{prepared}</div>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => testVoice(L, prepared, setHeard)}><Volume2 size={14} />{t('sp.hearIt')}</Button>
        {heard && heard !== 'ok' && <span className="text-xs text-wine" dir="ltr">({heard})</span>}
      </div>
      <p className="mt-3 text-xs text-muted">{t('sp.note')}</p>
    </Card>
  );
}
