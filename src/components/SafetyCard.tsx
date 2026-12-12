import { useEffect, useState } from 'react';
import { ShieldCheck, AlertTriangle, CheckCircle2, Bug, Download, RefreshCw } from 'lucide-react';
import { useStore, useT, useLang } from '../store';
import { Button, Card, Modal } from './ui';
import { fmtDate } from '../i18n';
import { saveFile } from '../lib/claude';
import { listSnapshots, takeSnapshot, getSnapshot, lastFullBackup, fullBackupParts, integrityCheck, getErrors, clearErrors, type SnapMeta, type IntegrityReport } from '../lib/safety';

const DAY = 86400000;
const mb = (n?: number) => (n ? `${(n / 1e6).toFixed(n > 1e9 ? 0 : 1)} MB` : '—');

/** Backup status: shows what is protected, when, and whether it was checked. */
export function SafetyCard() {
  const t = useT();
  const lang = useLang();
  const s = useStore();
  const [snaps, setSnaps] = useState<SnapMeta[]>([]);
  const [full, setFull] = useState(lastFullBackup());
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<IntegrityReport | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => { listSnapshots().then(setSnaps); }, []);
  const last = snaps[0];
  const stamp = new Date().toISOString().slice(0, 10);
  const fullAge = full ? Date.now() - full.at : Infinity;
  const errors = getErrors();

  const runFull = async () => {
    setBusy('0%'); setMsg('');
    try {
      const info = await fullBackupParts(
        (blob, i, n) => saveFile(n > 1 ? `my-library-full-${stamp}-part${i + 1}of${n}.zip` : `my-library-full-${stamp}.zip`, blob),
        (p) => setBusy(`${Math.round(p * 100)}%`));
      setFull(lastFullBackup());
      setMsg(info.verified ? t('safe.fullOk', { n: info.parts, f: info.files }) : t('safe.fullBad'));
    } catch (e: any) { setMsg(t('safe.fullBad') + ' ' + (e?.message || '')); }
    setBusy(null);
  };

  const Row = ({ ok, warn, title, body, action }: { ok: boolean; warn?: boolean; title: string; body: string; action?: React.ReactNode }) => (
    <div className="flex flex-wrap items-start gap-3 border-b border-line/70 py-3 last:border-0">
      <span className={`mt-0.5 ${ok ? 'text-forest' : warn ? 'text-[#b07a2a]' : 'text-wine'}`}>{ok ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}</span>
      <div className="min-w-0 flex-1"><div className="font-medium">{title}</div><div className="text-sm text-muted">{body}</div></div>
      {action}
    </div>
  );

  return (
    <Card className="mb-6">
      <h2 className="mb-1 flex items-center gap-2 text-lg font-semibold"><ShieldCheck size={18} />{t('safe.title')}</h2>
      <p className="mb-2 text-sm text-muted">{t('safe.intro')}</p>
      <Row ok={!!last?.verified && Date.now() - last.at < 2 * DAY} warn={!last}
        title={t('safe.snap')}
        body={last ? `${fmtDate(lang, last.at)} · ${last.verified ? t('safe.checked') : t('safe.notChecked')} · ${t('books.count', { n: last.counts.books || 0 })} · ${t('safe.kept', { n: snaps.length })}` : t('safe.snapNone')}
        action={<div className="flex gap-1">
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={async () => { setBusy('snap'); await takeSnapshot(); setSnaps(await listSnapshots()); setBusy(null); }}><RefreshCw size={14} />{t('safe.now')}</Button>
          {last && <Button size="sm" variant="ghost" onClick={async () => { const j = await getSnapshot(last.id); if (j) saveFile(`my-library-records-${last.id.slice(5)}.json`, j, 'application/json'); }}><Download size={14} /></Button>}
        </div>} />
      <Row ok={fullAge < 14 * DAY} warn={fullAge < 45 * DAY}
        title={t('safe.full')}
        body={full ? `${fmtDate(lang, full.at)} · ${t('safe.fullDesc', { n: full.parts, f: full.files })} · ${mb(full.bytes)}` : t('safe.fullNone')}
        action={<Button size="sm" disabled={!!busy} onClick={runFull}>{busy && busy !== 'snap' && busy !== 'check' ? busy : t('safe.fullNow')}</Button>} />
      {report && (
        <Row ok={!report.missingFile.length && !report.orphanNotes && !report.brokenCollectionLinks} warn
          title={t('safe.checkTitle')}
          body={[
            t('safe.filesOk', { a: report.filesOk, b: report.books }),
            report.missingFile.length ? t('safe.missing', { n: report.missingFile.length, c: report.missingFile.filter((m) => m.inCloud).length }) : '',
            report.orphanNotes ? t('safe.orphans', { n: report.orphanNotes }) : '',
            report.brokenCollectionLinks ? t('safe.broken', { n: report.brokenCollectionLinks }) : '',
            report.unusedFiles ? t('safe.unused', { n: report.unusedFiles }) : '',
            `${t('safe.storage')}: ${mb(report.usage)} / ${mb(report.quota)}`,
            report.persisted ? t('safe.persistOn') : t('safe.persistOff'),
          ].filter(Boolean).join(' · ')} />
      )}
      {report?.missingFile.length ? (
        <ul className="mb-2 max-h-40 overflow-auto rounded-lg bg-paper/60 p-2 text-sm">
          {report.missingFile.slice(0, 50).map((m) => <li key={m.id}><button type="button" className="hover:underline" dir="auto" onClick={() => s.navigate({ name: 'book', id: m.id })}>{m.title}</button>{m.inCloud ? ` · ${t('safe.inCloud')}` : ''}</li>)}
        </ul>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!!busy} onClick={async () => { setBusy('check'); setReport(await integrityCheck()); setBusy(null); }}><ShieldCheck size={14} />{busy === 'check' ? '…' : t('safe.check')}</Button>
        <Button size="sm" variant="ghost" onClick={() => setLogOpen(true)}><Bug size={14} />{t('safe.log')}{errors.length ? ` · ${errors.length}` : ''}</Button>
      </div>
      <p className="mt-3 text-xs text-muted">{t('safe.note')}</p>
      {msg && <p className="mt-2 text-sm text-forest">{msg}</p>}
      <Modal open={logOpen} onClose={() => setLogOpen(false)} title={t('safe.log')} wide>
        {!errors.length ? <p className="text-muted">{t('safe.logEmpty')}</p> : (
          <>
            <div className="mb-3 flex gap-2">
              <Button size="sm" variant="outline" onClick={() => saveFile(`my-library-errors-${stamp}.txt`, errors.map((e) => `${new Date(e.at).toISOString()}  [${e.where || ''}]  ${e.msg}`).join('\n'), 'text/plain')}><Download size={14} />{t('safe.logExport')}</Button>
              <Button size="sm" variant="ghost" onClick={() => { clearErrors(); setLogOpen(false); }}>{t('safe.logClear')}</Button>
            </div>
            <ul className="max-h-[60vh] space-y-2 overflow-auto text-sm" dir="ltr">
              {errors.map((e, i) => <li key={i} className="rounded-lg bg-paper/60 p-2"><div className="text-xs text-muted">{new Date(e.at).toLocaleString()} {e.where && `· ${e.where}`}</div><div className="break-words">{e.msg}</div></li>)}
            </ul>
          </>
        )}
      </Modal>
    </Card>
  );
}

/** Small sidebar indicator: green when today's records copy is checked and a full backup is recent. */
export function BackupBadge() {
  const t = useT();
  const s = useStore();
  const [snap, setSnap] = useState<SnapMeta | undefined>();
  const [, bump] = useState(0);
  useEffect(() => { const f = () => { listSnapshots().then((l) => setSnap(l[0])); bump((x) => x + 1); }; f(); const id = setInterval(f, 60000); window.addEventListener('ml-backup', f); return () => { clearInterval(id); window.removeEventListener('ml-backup', f); }; }, []);
  const full = lastFullBackup();
  const ok = !!snap?.verified && Date.now() - snap.at < 2 * DAY;
  const fullOk = !!full && Date.now() - full.at < 14 * DAY;
  if (!Object.keys(s.books).length) return null;
  return (
    <button type="button" onClick={() => s.navigate({ name: 'settings' })} className="flex items-center gap-2 px-1 text-xs text-muted hover:text-ink">
      <span className={`h-2 w-2 rounded-full ${ok && fullOk ? 'bg-forest' : ok ? 'bg-[#c9a46b]' : 'bg-wine'}`} />
      {ok && fullOk ? t('safe.badgeOk') : ok ? t('safe.badgeFull') : t('safe.badgeNone')}
    </button>
  );
}
