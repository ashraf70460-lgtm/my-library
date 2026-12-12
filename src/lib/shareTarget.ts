// Picks up books shared to the installed app from another app (Android share sheet) and adds them.
import { enqueue } from './importer';
import { useStore } from '../store';

export async function consumeShared() {
  const params = new URLSearchParams(location.search);
  if (!params.has('shared') || !('caches' in window)) return;
  history.replaceState(null, '', location.pathname + location.hash);
  const cache = await caches.open('ml-share');
  const keys = await cache.keys();
  const files: { file: File; name: string; path: string }[] = [];
  for (const k of keys) {
    const r = await cache.match(k);
    if (r) {
      const name = decodeURIComponent(r.headers.get('x-name') || 'book');
      const blob = await r.blob();
      files.push({ file: new File([blob], name, { type: blob.type }), name, path: name });
    }
    await cache.delete(k);
  }
  if (files.length) {
    useStore.getState().navigate({ name: 'import' });
    enqueue(files);
  }
}
