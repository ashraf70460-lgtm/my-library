import { useEffect, useState } from 'react';
import { Copy, Loader2, CheckCircle2 } from 'lucide-react';
import { useStore, useT } from '../store';
import { Button, Card } from './ui';
import { findDuplicates, joinGroups, ignoreGroup, filesOnThisDevice, type DupeGroup } from '../lib/dupes';

const mb = (n: number) => (n ? (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + ' MB' : '');

/** Lists books that are in the library more than once and joins them, one group or all at once. */
export function DuplicatesCard() {
  const t = useT();
  const s = useStore();
  const [groups, setGroups] = useState<DupeGroup[] | null>(null);
  const [local, setLocal] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const bookCount = Object.keys(s.books).length;

  const scan = async () => { setGroups(await findDuplicates()); setLocal(await filesOnThisDevice()); };
  useEffect(() => { scan(); const h = () => scan(); window.addEventListener('ml-dupes', h); return () => window.removeEventListener('ml-dupes', h); }, [bookCount]);

  const join = async (gs: DupeGroup[]) => {
    setBusy(true);
    try { const n = await joinGroups(gs); setMsg(t('dup.joinedN', { n })); await scan(); } finally { setBusy(false); }
  };
  const safe = (groups || []).filter((g) => g.level !== 'similar');

  return (
    <Card className="mb-6">
      <h2 className="mb-1 flex items-center gap-2 text-lg font-semibold"><Copy size={18} />{t('dup.title2')}</h2>
      <p className="mb-3 text-sm text-muted">{t('dup.intro')}</p>
      {groups === null ? <Loader2 size={18} className="animate-spin text-muted" /> : !groups.length ? (
        <p className="flex items-center gap-2 text-sm text-forest"><CheckCircle2 size={16} />{t('dup.none2')}</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{t('dup.found', { n: groups.length })}</span>
            {safe.length > 0 && <Button variant="primary" size="sm" disabled={busy} onClick={() => join(safe)}>{busy && <Loader2 size={14} className="animate-spin" />}{t('dup.joinSafe', { n: safe.length })}</Button>}
          </div>
          <ul className="scroll-thin max-h-[28rem] space-y-2 overflow-y-auto">
            {groups.map((g) => (
              <li key={g.key} className="rounded-xl border border-line p-3">
                <div className="mb-1 text-xs font-medium text-muted">{t('dup.lvl.' + g.level)}</div>
                <ul className="mb-2 space-y-1 text-sm">
                  {g.books.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-baseline gap-x-2">
                      <button type="button" dir="auto" className="min-w-0 truncate text-start hover:underline" onClick={() => s.navigate({ name: 'book', id: b.id })}>{b.title}{b.authors[0] ? ` — ${b.authors[0]}` : ''}</button>
                      <span className="text-xs text-muted">{[mb(b.fileSize), b.pages ? `${b.pages} ${t('dup.pages')}` : '', b.progress ? Math.round(b.progress * 100) + '%' : '', local.has(b.fileHash) ? '' : t('dup.notHere')].filter(Boolean).join(' · ')}</span>
                      {b.id === g.keepId && <span className="rounded-full bg-forest/10 px-2 text-xs text-forest">{t('dup.keep')}</span>}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy} onClick={() => join([g])}>{t('dup.join')}</Button>
                  {g.level !== 'same-file' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { ignoreGroup(g); scan(); }}>{t('dup.different')}</Button>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {msg && <p className="mt-3 text-sm text-forest">{msg}</p>}
    </Card>
  );
}
