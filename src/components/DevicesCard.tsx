import { useState } from 'react';
import { RefreshCw, Loader2, MonitorSmartphone, CheckCircle2, AlertTriangle, CloudDownload, Download } from 'lucide-react';
import { useStore, useT, useLang } from '../store';
import { Button, Card } from './ui';
import { fmtDate } from '../i18n';
import { useDevices, syncNow, thisDevice, renameDevice } from '../lib/devices';
import { cloudConfig, downloadBook } from '../lib/cloud';
import { saveFile as storeFile } from '../lib/storage';
import { saveFile } from '../lib/claude';
import type { Book } from '../types';

function BookList({ books, canDownload }: { books: Book[]; canDownload?: boolean }) {
  const t = useT();
  const s = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <ul className="scroll-thin max-h-60 overflow-y-auto rounded-lg bg-paper/60 p-2 text-sm">
      {books.map((b) => (
        <li key={b.id} className="flex items-center gap-2 py-1">
          <button type="button" className="min-w-0 flex-1 truncate text-start hover:underline" dir="auto" onClick={() => s.navigate({ name: 'book', id: b.id })}>
            {b.title}{b.authors[0] ? ` — ${b.authors[0]}` : ''}<span className="text-xs text-muted">{b.sourceFolder ? ` · ${b.sourceFolder}` : ''}</span>
          </button>
          {canDownload && b.cloud && (
            <button type="button" disabled={!!busy} className="text-forest" title={t('dev.fromCloud')} onClick={async () => { setBusy(b.id); try { const f = await downloadBook(b); await storeFile(b.fileHash, f); } finally { setBusy(null); } }}>
              {busy === b.id ? <Loader2 size={15} className="animate-spin" /> : <CloudDownload size={15} />}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Keep the tablet and the computer matched, and show which books each one is missing. */
export function DevicesCard() {
  const t = useT();
  const lang = useLang();
  const { syncing, report } = useDevices();
  const [name, setName] = useState(thisDevice().name);
  const connected = !!cloudConfig().key;
  const stamp = new Date().toISOString().slice(0, 10);
  const exportList = (books: Book[], label: string) => saveFile(`my-library-missing-${label}-${stamp}.txt`, books.map((b) => `${b.title}${b.authors[0] ? ' — ' + b.authors[0] : ''}${b.sourceFolder ? '   [' + b.sourceFolder + ']' : ''}   (${b.fileName})`).join('\n'), 'text/plain');
  return (
    <Card className="mb-6">
      <h2 className="mb-1 flex items-center gap-2 text-lg font-semibold"><MonitorSmartphone size={18} />{t('dev.title')}</h2>
      <p className="mb-3 text-sm text-muted">{t('dev.intro')}</p>
      {!connected ? <p className="rounded-lg bg-paper/70 p-3 text-sm">{t('dev.needCloud')}</p> : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <label className="text-sm text-muted">{t('dev.thisName')}</label>
            <input className="field !min-h-[36px] !w-48 !py-1" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => renameDevice(name)} />
            <Button variant="primary" disabled={syncing} onClick={() => syncNow()}>{syncing ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}{t('dev.sync')}</Button>
            {report && !syncing && <span className="text-xs text-muted">{t('dev.last', { d: fmtDate(lang, report.at) })}</span>}
          </div>
          {report?.error && <p className="mb-2 text-sm text-wine">{report.error === 'unauthorized' ? t('dev.errKey') : report.error === 'locked' ? t('cloud.locked') : report.error === 'offline' ? t('dev.errOffline') : t('dev.errOther')}</p>}
          {report && !report.error && (
            <div className="space-y-4">
              {report.merged > 0 && <p className="text-sm text-forest">{t('dev.merged', { n: report.merged })}</p>}
              {!report.rows.length && <p className="text-sm text-muted">{t('dev.onlyOne')}</p>}
              {report.rows.map((r) => {
                const ok = !r.missingHere.length && !r.missingThere.length;
                return (
                  <div key={r.device.id} className="rounded-xl border border-line p-3">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      {ok ? <CheckCircle2 size={18} className="text-forest" /> : <AlertTriangle size={18} className="text-[#b07a2a]" />}
                      <span className="font-medium">{thisDevice().name} ↔ {r.device.name}</span>
                      <span className="text-xs text-muted">{t('dev.seen', { d: fmtDate(lang, r.device.at) })}</span>
                    </div>
                    {ok ? <p className="text-sm text-forest">{t('dev.matched')}</p> : (
                      <div className="space-y-3">
                        {r.missingHere.length > 0 && (
                          <div>
                            <div className="mb-1 flex items-center justify-between gap-2 text-sm font-medium"><span>{t('dev.missingHere', { n: r.missingHere.length, d: r.device.name })}</span>
                              <Button size="sm" variant="ghost" onClick={() => exportList(r.missingHere, 'here')}><Download size={14} />{t('dev.saveList')}</Button></div>
                            <BookList books={r.missingHere} canDownload />
                            <DownloadAll books={r.missingHere.filter((b) => b.cloud)} />
                          </div>
                        )}
                        {r.missingThere.length > 0 && (
                          <div>
                            <div className="mb-1 flex items-center justify-between gap-2 text-sm font-medium"><span>{t('dev.missingThere', { n: r.missingThere.length, d: r.device.name })}</span>
                              <Button size="sm" variant="ghost" onClick={() => exportList(r.missingThere, 'other')}><Download size={14} />{t('dev.saveList')}</Button></div>
                            <BookList books={r.missingThere} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {report.noFileAnywhere.length > 0 && (
                <div><div className="mb-1 text-sm font-medium text-wine">{t('dev.nowhere', { n: report.noFileAnywhere.length })}</div><BookList books={report.noFileAnywhere} /></div>
              )}
            </div>
          )}
        </>
      )}
      <p className="mt-3 text-xs text-muted">{t('dev.note')}</p>
    </Card>
  );
}

function DownloadAll({ books }: { books: Book[] }) {
  const t = useT();
  const [p, setP] = useState<string | null>(null);
  if (!books.length) return null;
  return (
    <Button size="sm" variant="outline" className="mt-2" disabled={p !== null} onClick={async () => {
      let i = 0;
      for (const b of books) { setP(`${++i}/${books.length}`); try { await storeFile(b.fileHash, await downloadBook(b)); } catch (e) { console.error('download failed', b.title, e); } }
      setP(null); syncNow();
    }}><CloudDownload size={14} />{p ?? t('dev.allFromCloud', { n: books.length })}</Button>
  );
}
