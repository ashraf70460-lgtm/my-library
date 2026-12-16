// Shared by /api/ai and /api/cloud: passcode check with a lockout after repeated wrong tries,
// and a small JSON store in the private Blob space (used for the lockout and the daily AI spending total).
import { get, put, BlobPreconditionFailedError } from '@vercel/blob';

export const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', ...extra } });

const digit = (c: string) => { const a = '٠١٢٣٤٥٦٧٨٩'.indexOf(c); if (a >= 0) return String(a); const f = '۰۱۲۳۴۵۶۷۸۹'.indexOf(c); return f >= 0 ? String(f) : c; };
const clean = (s: string | null | undefined) => [...(s || '')].map(digit).join('').toUpperCase().replace(/[^A-Z0-9]/g, '');

function matches(key: string | null | undefined) {
  const expected = clean(process.env.LIBRARY_PASSCODE);
  const given = clean(key);
  if (!expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

// ---------- small JSON files in private Blob storage, with safe (conditional) updates ----------

export async function readJsonTagged(pathname: string): Promise<{ data: any; etag?: string }> {
  const r = await get(pathname, { access: 'private', useCache: false });
  if (!r || r.statusCode !== 200) return { data: null };
  return { data: JSON.parse(await new Response(r.stream).text()), etag: r.blob.etag };
}
export const readJson = async (pathname: string) => (await readJsonTagged(pathname)).data;

/**
 * Read, change and write a JSON file so that two devices writing at the same moment can't wipe out each
 * other's changes: the write only succeeds if nobody changed the file since it was read, otherwise it starts again.
 * `change` returns false when there is nothing to write.
 */
export async function updateJson<T>(pathname: string, change: (cur: T | null) => T | false): Promise<T | false> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data, etag } = await readJsonTagged(pathname);
    const next = change(data);
    if (next === false) return false;
    try {
      await put(pathname, JSON.stringify(next), {
        access: 'private', addRandomSuffix: false, contentType: 'application/json',
        // replace only the version we read; a brand-new file must not already exist
        ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }),
      });
      return next;
    } catch (e: any) {
      const conflict = e instanceof BlobPreconditionFailedError || /precondition|already exists|412|409/i.test(String(e?.message));
      if (!conflict) throw e;
      await new Promise((r) => setTimeout(r, 80 + Math.random() * 250 * (attempt + 1)));
    }
  }
  throw new Error('busy, try again');
}

// ---------- passcode lockout ----------

const GUARD = 'library/auth/guard.json';
const MAX_FAILS = 8;               // wrong tries allowed from one address...
const WINDOW_MS = 15 * 60_000;     // ...within 15 minutes
const LOCK_MS = 30 * 60_000;       // then that address is locked out for 30 minutes
const DAY_MAX_FAILS = 60;          // wrong tries from all addresses together in 24 hours before every address must wait
type Guard = { ips: Record<string, { n: number; first: number; until?: number }>; day?: { n: number; first: number; until?: number } };

let memo: { at: number; data: Guard } | null = null;
async function loadGuard(fresh = false): Promise<Guard> {
  if (!fresh && memo && Date.now() - memo.at < 20_000) return memo.data;
  const data: Guard = (await readJson(GUARD).catch(() => null)) || { ips: {} };
  data.ips ||= {};
  memo = { at: Date.now(), data };
  return data;
}

async function caller(request: Request) {
  const ip = request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('my-library:' + ip));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function lockedFor(g: Guard, id: string, now: number) {
  const until = Math.max(g.ips[id]?.until || 0, g.day?.until || 0);
  return until > now ? until : 0;
}

export class LockedError extends Error { constructor(public retryAfter: number) { super('locked'); } }
export class WrongKeyError extends Error { constructor() { super('unauthorized'); } }

/**
 * Checks the passcode. Throws LockedError when this address (or everyone, after a flood of wrong tries) must wait,
 * WrongKeyError when the passcode is wrong. A wrong try is counted and answered slowly.
 */
export async function checkKey(request: Request, key: string | null | undefined): Promise<void> {
  const now = Date.now();
  const id = await caller(request);
  let g = await loadGuard();
  let until = lockedFor(g, id, now);
  if (until) throw new LockedError(Math.ceil((until - now) / 1000));
  if (matches(key)) return;
  if (!process.env.LIBRARY_PASSCODE || !clean(key)) throw new WrongKeyError(); // nothing set up, or no passcode sent: not a guess
  g = (await updateJson<Guard>(GUARD, (cur) => {
    const d: Guard = cur || { ips: {} };
    d.ips ||= {};
    for (const [k, v] of Object.entries(d.ips)) if (now - v.first > WINDOW_MS && !(v.until && v.until > now)) delete d.ips[k];
    const rec = d.ips[id] && now - d.ips[id].first <= WINDOW_MS ? d.ips[id] : { n: 0, first: now };
    rec.n++;
    if (rec.n >= MAX_FAILS) rec.until = now + LOCK_MS;
    d.ips[id] = rec;
    const day = d.day && now - d.day.first <= 24 * 3600_000 ? d.day : { n: 0, first: now };
    day.n++;
    if (day.n >= DAY_MAX_FAILS && !(day.until && day.until > now)) day.until = now + LOCK_MS;
    d.day = day;
    return d;
  }).catch(() => g)) || g;
  memo = { at: Date.now(), data: g };
  await new Promise((r) => setTimeout(r, 700));
  until = lockedFor(g, id, now);
  if (until) throw new LockedError(Math.ceil((until - now) / 1000));
  throw new WrongKeyError();
}

/** Turns a lockout or a wrong passcode into the reply the app expects. */
export function authFailure(e: unknown): Response | null {
  if (e instanceof LockedError) return json({ error: 'locked', retryAfter: e.retryAfter }, 429, { 'Retry-After': String(e.retryAfter) });
  if (e instanceof WrongKeyError) return json({ error: 'unauthorized', configured: !!process.env.LIBRARY_PASSCODE }, 401);
  return null;
}
