// My Library cloud shelf: private Vercel Blob storage shared by your devices, protected by LIBRARY_PASSCODE.
import { get, put, del, list } from '@vercel/blob';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { json, readJson, updateJson, checkKey, authFailure } from './_shared.js';

const ROOT = 'library';
const STATE = `${ROOT}/state.json`;
const KINDS = ['books', 'annotations', 'sessions', 'journal', 'collections', 'authors', 'challenges', 'wishlist'];

const safeHash = (h: string | null) => (h && /^[a-zA-Z0-9]{6,80}$/.test(h) ? h : null);

async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url, 'https://localhost');
  const op = url.searchParams.get('op');
  try {
    if (op === 'upload' && request.method === 'POST') {
      const body = (await request.json()) as HandleUploadBody;
      const result = await handleUpload({
        body,
        request,
        onBeforeGenerateToken: async (pathname, clientPayload) => {
          await checkKey(request, clientPayload);
          if (!/^library\/books\/[a-zA-Z0-9]{6,80}$/.test(pathname)) throw new Error('Invalid path');
          return { maximumSizeInBytes: 400 * 1024 * 1024, addRandomSuffix: false, allowOverwrite: true };
        },
        onUploadCompleted: async () => {},
      });
      return json(result);
    }

    await checkKey(request, request.headers.get('x-library-key'));

    switch (op) {
      case 'ping':
        return json({ ok: true });

      case 'state': {
        if (request.method === 'GET') return json((await readJson(STATE)) || {});
        // merge incoming records (last write wins per record); the file is only replaced if no other
        // device wrote it in the meantime, otherwise the merge is redone on the newer copy
        const incoming = (await request.json()) as Record<string, any[]>;
        let changed = 0;
        await updateJson<Record<string, Record<string, any>>>(STATE, (cur) => {
          const state = cur || {};
          changed = 0;
          for (const kind of KINDS) {
            const recs = incoming[kind];
            if (!Array.isArray(recs)) continue;
            const map = (state[kind] ||= {});
            for (const r of recs) {
              if (!r || typeof r.id !== 'string') continue;
              const was = map[r.id];
              if (!was || (r.updatedAt || 0) >= (was.updatedAt || 0)) { map[r.id] = r; changed++; }
            }
          }
          return changed ? state : false;
        });
        return json({ ok: true, changed });
      }

      case 'covers': {
        const n = Number(url.searchParams.get('n'));
        if (!Number.isInteger(n) || n < 0 || n > 15) return json({ error: 'bad shard' }, 400);
        const path = `${ROOT}/covers/${n}.json`;
        if (request.method === 'GET') return json((await readJson(path)) || {});
        const incoming = (await request.json()) as Record<string, string | null>;
        await updateJson<Record<string, string>>(path, (was) => {
          const cur = was || {};
          for (const [id, v] of Object.entries(incoming)) { if (v) cur[id] = v; else delete cur[id]; }
          return cur;
        });
        return json({ ok: true });
      }

      case 'file': {
        const hash = safeHash(url.searchParams.get('hash'));
        if (!hash) return json({ error: 'bad hash' }, 400);
        const path = `${ROOT}/books/${hash}`;
        if (request.method === 'DELETE' || url.searchParams.get('delete') === '1') { await del(path); return json({ ok: true }); }
        const r = await get(path, { access: 'private', useCache: false });
        if (!r || r.statusCode !== 200) return json({ error: 'not found' }, 404);
        return new Response(r.stream as ReadableStream, { headers: { 'Content-Type': 'application/octet-stream', 'X-Blob-Size': String(r.blob.size), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
      }

      case 'devices': {
        // each device publishes which book files it holds, so devices can be compared
        if (request.method === 'POST') {
          const d = (await request.json()) as { id?: string; name?: string; hashes?: string[] };
          if (!d?.id || !/^[a-z0-9]{4,40}$/i.test(d.id) || !Array.isArray(d.hashes)) return json({ error: 'bad device' }, 400);
          const rec = { id: d.id, name: String(d.name || 'Device').slice(0, 60), at: Date.now(), hashes: d.hashes.filter((h) => typeof h === 'string' && /^[a-zA-Z0-9]{6,80}$/.test(h)).slice(0, 50000) };
          await put(`${ROOT}/devices/${d.id}.json`, JSON.stringify(rec), { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
          return json({ ok: true });
        }
        const page = await list({ prefix: `${ROOT}/devices/`, limit: 50 });
        const devices = (await Promise.all(page.blobs.map((b) => readJson(b.pathname).catch(() => null)))).filter(Boolean);
        return json({ devices });
      }

      case 'usage': {
        let size = 0, count = 0, cursor: string | undefined;
        do {
          const page = await list({ prefix: `${ROOT}/`, cursor, limit: 1000 });
          for (const b of page.blobs) { size += b.size; count++; }
          cursor = page.hasMore ? page.cursor : undefined;
        } while (cursor);
        return json({ size, count });
      }
    }
    return json({ error: 'unknown op' }, 400);
  } catch (e: any) {
    const denied = authFailure(e);
    if (denied) return denied;
    // handleUpload may pass on only the message of a lockout or a wrong passcode
    if (e?.message === 'locked') return json({ error: 'locked' }, 429);
    if (e?.message === 'unauthorized') return json({ error: 'unauthorized', configured: !!process.env.LIBRARY_PASSCODE }, 401);
    return json({ error: String(e?.message || e) }, 500);
  }
}

export function GET(request: Request) { return handler(request); }
export function POST(request: Request) { return handler(request); }
export function DELETE(request: Request) { return handler(request); }
