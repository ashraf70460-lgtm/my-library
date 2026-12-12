// A folder on the computer that the app remembers (Chrome / Edge on Windows, Mac, Linux).
// Once linked, "Check for new books" adds only files it has not handled before — the folder itself is only read, never changed.
import { create } from 'zustand';
import { get, put, del } from './storage';
import { enqueue, settledListeners } from './importer';
import { SUPPORTED, extOf } from './parse';
import { logError } from './safety';

const HANDLE_KEY = 'linked-folder';
const INDEX_KEY = 'linked-folder-index';
const META_KEY = 'linked-folder-meta';

export interface LinkedMeta { name: string; linkedAt: number; lastScan?: number; lastFound?: number; lastAdded?: number; total?: number; auto: boolean }
interface State { supported: boolean; meta: LinkedMeta | null; permission: 'granted' | 'prompt' | 'denied' | 'none'; scanning: boolean; found: number }
export const useLinked = create<State>(() => ({ supported: typeof (window as any).showDirectoryPicker === 'function', meta: null, permission: 'none', scanning: false, found: 0 }));

let index: Record<string, string> | null = null; // relative path -> "size:lastModified"
let rootName = '';
const sig = (f: File) => `${f.size}:${f.lastModified}`;
let saveTimer: any;
const saveIndex = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { if (index) put('kv', INDEX_KEY, index).catch(() => {}); }, 1500); };

// remember every file from the linked folder once the importer has handled it
settledListeners.add((path, file, status) => {
  if (!index || !rootName || !path.startsWith(rootName + '/') || !(file instanceof File)) return;
  if (status === 'done' || status === 'duplicate' || status === 'relinked' || status === 'failed') { index[path] = sig(file); saveIndex(); }
});

async function loadState() {
  const handle = await get<any>('kv', HANDLE_KEY);
  const meta = await get<LinkedMeta>('kv', META_KEY);
  index = (await get<Record<string, string>>('kv', INDEX_KEY)) || {};
  rootName = meta?.name || '';
  let permission: State['permission'] = 'none';
  if (handle) { try { permission = await handle.queryPermission({ mode: 'read' }); } catch { permission = 'prompt'; } }
  useLinked.setState({ meta: meta || null, permission });
  return handle;
}

/** Ask the user to pick the folder (must be called from a click). */
export async function linkFolder(): Promise<boolean> {
  try {
    const handle = await (window as any).showDirectoryPicker({ id: 'my-library-books', mode: 'read' });
    const meta: LinkedMeta = { name: handle.name, linkedAt: Date.now(), auto: true };
    await put('kv', HANDLE_KEY, handle);
    await put('kv', META_KEY, meta);
    index = (await get<Record<string, string>>('kv', INDEX_KEY)) || {};
    rootName = handle.name;
    useLinked.setState({ meta, permission: 'granted' });
    await scan(handle);
    return true;
  } catch (e: any) {
    if (e?.name !== 'AbortError') logError('Link folder failed: ' + (e?.message || e), 'folder');
    return false;
  }
}

export async function unlinkFolder() {
  await del('kv', HANDLE_KEY); await del('kv', META_KEY);
  useLinked.setState({ meta: null, permission: 'none' });
}

export async function setAuto(auto: boolean) {
  const meta = useLinked.getState().meta; if (!meta) return;
  const m = { ...meta, auto }; await put('kv', META_KEY, m); useLinked.setState({ meta: m });
}

/** Check the linked folder for books not handled before (from a click, or at start-up when permission is still granted). */
export async function checkForNewBooks(fromClick = false): Promise<number> {
  const handle = await loadState();
  if (!handle) return 0;
  let perm = useLinked.getState().permission;
  if (perm !== 'granted' && fromClick) {
    try { perm = await handle.requestPermission({ mode: 'read' }); } catch { perm = 'denied'; }
    useLinked.setState({ permission: perm });
  }
  if (perm !== 'granted') return 0;
  return scan(handle);
}

async function scan(handle: any): Promise<number> {
  if (useLinked.getState().scanning) return 0;
  useLinked.setState({ scanning: true, found: 0 });
  const files: { file: File; name: string; path: string }[] = [];
  let total = 0;
  try {
    const walk = async (dir: any, prefix: string) => {
      for await (const entry of dir.values()) {
        if (entry.name.startsWith('.')) continue;
        if (entry.kind === 'directory') await walk(entry, prefix + entry.name + '/');
        else if (SUPPORTED[extOf(entry.name)]) {
          total++;
          const path = prefix + entry.name;
          const f: File = await entry.getFile();
          if (index![path] === sig(f)) continue; // already handled
          files.push({ file: f, name: f.name, path });
          useLinked.setState({ found: files.length });
        }
      }
    };
    await walk(handle, handle.name + '/');
    if (files.length) enqueue(files);
    const meta = { ...(useLinked.getState().meta as LinkedMeta), lastScan: Date.now(), lastFound: files.length, total };
    await put('kv', META_KEY, meta);
    useLinked.setState({ meta });
  } catch (e: any) {
    logError('Folder check failed: ' + (e?.message || e), 'folder');
  } finally { useLinked.setState({ scanning: false }); }
  return files.length;
}

/** At start-up: refresh state and, if the user allowed automatic checks and the browser still has permission, look for new books. */
export async function startLinkedFolder(onFound?: (n: number) => void) {
  if (!useLinked.getState().supported) return;
  await loadState();
  const st = useLinked.getState();
  if (st.meta?.auto && st.permission === 'granted') {
    const n = await scan(await get<any>('kv', HANDLE_KEY));
    if (n && onFound) onFound(n);
  }
}
