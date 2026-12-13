import { useState } from 'react';
import { AlertTriangle, Download, ExternalLink, Loader2 } from 'lucide-react';
import { useStore, useT } from '../store';
import { Button } from './ui';
import { fullBackupParts } from '../lib/safety';
import { saveFile } from '../lib/claude';

export const MAIN_APP = 'https://my-library-eta-ten.vercel.app';
/** True on the accidental second Vercel copy of the app (my-library-2m8u…), which has no cloud shelf. */
export const isOldCopy = () => /^my-library-2m8u/i.test(location.hostname);

/** Shown only on the old copy: explains it and moves the books to the main app via a full backup. */
export function OldCopyBanner() {
  const t = useT();
  const books = useStore((s) => Object.values(s.books).filter((b) => !b.deleted).length);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (!isOldCopy()) return null;
  const stamp = new Date().toISOString().slice(0, 10);
  return (
    <div className="mb-6 rounded-2xl border-2 border-[#c9a46b] bg-[#c9a46b]/10 p-4 sm:p-5">
      <h2 className="mb-1 flex items-center gap-2 text-lg font-semibold"><AlertTriangle size={20} className="text-[#b07a2a]" />{t('old.title')}</h2>
      <p className="mb-3 text-sm">{t('old.body', { n: books })}</p>
      <ol className="mb-4 list-decimal space-y-1 ps-5 text-sm">
        <li>{t('old.step1')}</li><li>{t('old.step2')}</li><li>{t('old.step3')}</li>
      </ol>
      <div className="flex flex-wrap gap-2">
        {books > 0 && <Button variant="primary" disabled={!!busy} onClick={async () => {
          setBusy('0%');
          const info = await fullBackupParts((blob, i, n) => saveFile(n > 1 ? `my-library-move-${stamp}-part${i + 1}of${n}.zip` : `my-library-move-${stamp}.zip`, blob), (p) => setBusy(`${Math.round(p * 100)}%`));
          setBusy(null); setDone(info.verified);
        }}>{busy ? <><Loader2 size={16} className="animate-spin" />{busy}</> : <><Download size={16} />{t('old.backup')}</>}</Button>}
        <a href={`${MAIN_APP}/#settings`} target="_blank" rel="noopener" className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-line bg-card px-4 text-sm font-medium"><ExternalLink size={16} />{t('old.open')}</a>
      </div>
      {done && <p className="mt-3 text-sm text-forest">{t('old.saved')}</p>}
    </div>
  );
}
