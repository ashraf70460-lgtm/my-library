import { useState } from 'react';
import { Download, Smartphone, CheckCircle2, X, ExternalLink } from 'lucide-react';
import { lsGet, lsSet } from '../lib/storage';
import { create } from 'zustand';
import { useT, useLang } from '../store';
import { Button, Card, Modal } from './ui';
import { isHostedByClaude } from '../lib/claude';
import { fmtNum } from '../i18n';
import { isOldCopy } from './OldCopyBanner';

interface Pwa {
  /** The browser's own install offer, kept until the reader presses our button. */
  prompt: any;
  installed: boolean;
  /** What happened on this visit: shown once as a short confirmation. */
  just: null | 'adding' | 'done';
  help: boolean;
}
const usePwa = create<Pwa>(() => ({ prompt: null, installed: false, just: null, help: false }));

/** True inside the installed app's own window (on a computer the title bar can be merged into the app). */
const standalone = () => ['standalone', 'window-controls-overlay', 'minimal-ui'].some((m) => window.matchMedia?.(`(display-mode: ${m})`).matches) || (navigator as any).standalone === true;
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// Remembered on this device, so the button stays away when the page is opened in the browser after installing.
const remember = (v: boolean) => lsSet('ml-installed', { v });

export function setupPwa() {
  if (isHostedByClaude()) return;
  if (standalone()) remember(true);
  usePwa.setState({ installed: standalone() || lsGet<{ v: boolean }>('ml-installed', { v: false }).v });
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    if (standalone()) return;
    // browsers only offer this when the app is not installed (or was removed)
    remember(false);
    usePwa.setState({ prompt: e, installed: false });
  });
  window.addEventListener('appinstalled', () => { remember(true); usePwa.setState({ installed: true, prompt: null, help: false, just: 'done' }); });
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => {}); });
}

/** One press: the browser's own install window, or short steps when this browser does not offer one. */
export async function promptInstall() {
  const p = usePwa.getState().prompt;
  if (!p) { usePwa.setState({ help: true }); return; }
  // an offer works once; the browser sends a new one if this one is declined
  usePwa.setState({ prompt: null, help: false });
  try {
    await p.prompt();
    const r = await p.userChoice;
    if (r?.outcome === 'accepted') usePwa.setState((x) => ({ installed: true, just: x.just || 'adding' }));
  } catch { usePwa.setState({ help: true }); }
}

export function InstallButton({ compact }: { compact?: boolean }) {
  const t = useT();
  const { prompt, installed } = usePwa();
  if (!prompt || installed) return null;
  return <Button size="sm" variant={compact ? 'ghost' : 'primary'} onClick={promptInstall}><Download size={15} />{t('pwa.install')}</Button>;
}

export function InstallCard() {
  const t = useT();
  const installed = usePwa((s) => s.installed);
  if (isHostedByClaude()) return null;
  return (
    <Card className="mb-6">
      <h2 className="mb-1 flex items-center gap-2 text-lg font-semibold"><Smartphone size={18} />{t('pwa.title')}</h2>
      {installed ? (
        <p className="flex items-center gap-2 text-sm text-forest"><CheckCircle2 size={16} />{t('pwa.done')}</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-muted">{t('pwa.body')}</p>
          <Button variant="primary" onClick={promptInstall}><Download size={16} />{t('pwa.install')}</Button>
        </>
      )}
    </Card>
  );
}

/** The install button at the top of the home page: there until the app is installed. ✕ only makes it smaller. */
export function InstallBanner() {
  const t = useT();
  const { installed, just } = usePwa();
  const [small, setSmall] = useState(() => lsGet<{ v: boolean }>('ml-install-small', { v: false }).v);
  if (isHostedByClaude() || isOldCopy()) return null;
  const x = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-paper';
  if (just) return (
    <div role="status" className="fade-in mb-6 flex items-center gap-3 rounded-2xl border border-forest/30 bg-card p-4">
      <CheckCircle2 size={22} className="shrink-0 text-forest" />
      <span className="min-w-0 flex-1 font-medium">{t(just === 'done' ? 'pwa.justDone' : 'pwa.adding')}</span>
      <button type="button" aria-label={t('close')} onClick={() => usePwa.setState({ just: null })} className={x}><X size={18} /></button>
    </div>
  );
  if (installed) return null;
  if (small) return <div className="mb-4 flex justify-end"><Button variant="primary" onClick={promptInstall}><Download size={18} />{t('pwa.install')}</Button></div>;
  return (
    <div className="fade-in mb-6 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-forest/30 bg-card p-4">
      <img src="./icons/icon-192.png" alt="" className="h-12 w-12 shrink-0 rounded-xl" />
      <div className="min-w-[180px] flex-1">
        <div className="font-semibold">{t('pwa.title')}</div>
        <div className="text-sm text-muted">{t('pwa.short')}</div>
      </div>
      <div className="flex shrink-0 items-center gap-1 max-sm:w-full">
        <Button variant="primary" className="!min-h-[52px] !px-7 !text-[17px] max-sm:flex-1" onClick={promptInstall}><Download size={20} />{t('pwa.install')}</Button>
        <button type="button" aria-label={t('pwa.smaller')} title={t('pwa.smaller')} onClick={() => { setSmall(true); lsSet('ml-install-small', { v: true }); }} className={x}><X size={18} /></button>
      </div>
    </div>
  );
}

type Where = 'ios' | 'inapp' | 'androidSamsung' | 'androidOther' | 'androidChrome' | 'edge' | 'chrome' | 'desktopOther';
/** Which steps fit this browser. A tablet set to "desktop site" says it is Linux, so touch gives it away. */
function whereAmI(): Where {
  const ua = navigator.userAgent;
  if (isIOS()) return 'ios';
  const android = /Android/i.test(ua) || (/Linux/i.test(ua) && !/CrOS/i.test(ua) && navigator.maxTouchPoints > 1);
  if (android) return /; wv\)|FBAN|FBAV|Instagram|Telegram/i.test(ua) ? 'inapp' : /SamsungBrowser/i.test(ua) ? 'androidSamsung' : /Firefox|EdgA|OPR/i.test(ua) ? 'androidOther' : 'androidChrome';
  return /Edg\//.test(ua) ? 'edge' : /Chrome\//.test(ua) && !/OPR\//.test(ua) ? 'chrome' : 'desktopOther';
}
const STEPS: Record<Where, number> = { ios: 3, inapp: 2, androidSamsung: 2, androidOther: 3, androidChrome: 3, edge: 5, chrome: 4, desktopOther: 2 };

/** Shown when the button is pressed and the browser has no install window to offer. */
export function InstallHelp() {
  const t = useT();
  const lang = useLang();
  const { help, prompt } = usePwa();
  if (!help) return null;
  const close = () => usePwa.setState({ help: false });
  const w = whereAmI();
  return (
    <Modal open onClose={close} title={t('pwa.title')}>
      {prompt ? (
        <Button variant="primary" className="w-full !min-h-[52px] !text-[17px]" onClick={promptInstall}><Download size={20} />{t('pwa.install')}</Button>
      ) : (
        <>
          <p className="mb-4 text-sm text-muted">{t('pwa.help')}</p>
          <ol className="space-y-3">
            {Array.from({ length: STEPS[w] }, (_, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-forest text-sm font-semibold text-ivory">{fmtNum(lang, i + 1)}</span>
                <span className="min-w-0 pt-0.5">{t(`pwa.${w}.${i + 1}`)}</span>
              </li>
            ))}
          </ol>
          {w === 'inapp' && <a href={`intent://${location.host}/#Intent;scheme=https;package=com.android.chrome;end`} className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-forest px-5 font-medium text-ivory"><ExternalLink size={18} />{t('pwa.openChrome')}</a>}
          <p className="mt-5 border-t border-line pt-3 text-sm text-muted">{t('pwa.already')}</p>
        </>
      )}
    </Modal>
  );
}

export function InstallIcon() {
  const t = useT();
  const { prompt, installed } = usePwa();
  if (!prompt || installed) return null;
  return <button type="button" onClick={promptInstall} aria-label={t('pwa.install')} title={t('pwa.install')} className="inline-flex h-11 w-11 items-center justify-center rounded-full text-forest hover:bg-paper lg:hidden"><Download size={20} /></button>;
}
