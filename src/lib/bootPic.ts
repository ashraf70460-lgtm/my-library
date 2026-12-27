// A picture of the home page, kept on the device and shown the instant the app opens, while the library is being read.
// It is only a picture: the real page replaces it as soon as it is ready. index.html shows it; nothing here touches the library.
import { useStore } from '../store';
import { lsSet } from './storage';

const KEY = 'ml-boot-pic';
const MAX = 1_200_000; // characters; localStorage holds about 5 million for the whole app

/** Keep a picture of the home page as it looks now (first screen only). Skipped when anything else is on top or it is scrolled. */
export function saveBootPic() {
  try {
    const st = useStore.getState();
    const root = document.getElementById('root'), main = document.getElementById('main-scroll');
    const page = root?.firstElementChild;
    if (!st.ready || !st.settings.onboarded || st.route.name !== 'home' || st.readerBookId || !page || !main || main.scrollTop > 0) return;
    if (document.getElementById('boot-pic') || root!.querySelector('[role="dialog"], .fixed.inset-0')) return;
    const copy = page.cloneNode(true) as HTMLElement;
    // the copy has the same elements in the same order, so what is off the screen here is left out there
    const seen = page.querySelectorAll('section, img, .snap-start'), kept = copy.querySelectorAll('section, img, .snap-start');
    const w = window.innerWidth, h = window.innerHeight;
    const out: Element[] = [];
    seen.forEach((el, i) => { const r = el.getBoundingClientRect(); if (r.top > h || r.right < 0 || r.left > w) out.push(kept[i]); });
    out.forEach((el) => el.remove());
    while (copy.children.length > 2) copy.lastElementChild!.remove(); // sidebar and page; not the player, messages and pop-ups
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    copy.querySelectorAll('.fade-in').forEach((el) => el.classList.remove('fade-in'));
    copy.querySelectorAll('img').forEach((el) => el.removeAttribute('loading'));
    const html = copy.outerHTML;
    if (html.length > MAX) { localStorage.removeItem(KEY); return; }
    const v = document.querySelector('script[type="module"]')?.getAttribute('src') || '';
    lsSet(KEY, { v, lang: st.settings.lang, dark: document.documentElement.classList.contains('dark'), html });
  } catch { /* only a picture */ }
}

/** The real page is ready underneath: taps go to it at once, and the picture goes when the covers are in, or at the first touch. */
export function dropBootPic() {
  const el = document.getElementById('boot-pic');
  if (!el) return;
  el.classList.add('live');
  const want = el.querySelectorAll('.spine img').length, t0 = performance.now();
  const events = ['pointerdown', 'wheel', 'touchmove', 'keydown'];
  const drop = () => { el.remove(); events.forEach((n) => window.removeEventListener(n, drop, true)); };
  events.forEach((n) => window.addEventListener(n, drop, true));
  const look = () => {
    if (!el.isConnected) return;
    if (performance.now() - t0 > 1200 || document.querySelectorAll('#main-scroll .spine img').length >= want) requestAnimationFrame(drop);
    else setTimeout(look, 40);
  };
  look();
}
