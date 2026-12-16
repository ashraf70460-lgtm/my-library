// My Library AI assistant: passes questions to Claude (Anthropic API) and streams the answer back as plain text.
// Only devices that know the library passcode (LIBRARY_PASSCODE) can use it, so nobody else can spend the key.
// Env: ANTHROPIC_API_KEY, optional AI_MODEL (default claude-sonnet-5-5) and AI_MODEL_FAST (default claude-haiku-5-5),
// optional AI_DAILY_LIMIT_USD (default 3): once a day's estimated spending reaches it, the assistant pauses until tomorrow (Riyadh time).

import { json, readJson, updateJson, checkKey, authFailure } from './_shared.js';

const MAX_SYSTEM = 400_000; // characters (a library catalogue or a long stretch of a book)
const MAX_MSG = 60_000;

// ---------- daily spending limit ----------
// Prices in US dollars per million tokens (input, output). Unknown models are priced high on purpose.
const PRICES: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10], 'claude-sonnet-4-6': [3, 15],
  'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25],
};
const dailyLimit = () => { const n = Number(process.env.AI_DAILY_LIMIT_USD); return Number.isFinite(n) && n > 0 ? n : 3; };
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // the day in Riyadh
const usagePath = (day: string) => `library/auth/ai-usage/${day}.json`;
type Usage = { usd: number; calls: number };

function costOf(model: string, u: { input: number; cacheWrite: number; cacheRead: number; output: number }) {
  let [inp, out] = PRICES[model] || [5, 25];
  const prompt = u.input + u.cacheWrite + u.cacheRead;
  if (model.startsWith('claude-haiku-5-5') && prompt > 100_000) { inp *= 5; out *= 5; } // long prompts cost more on Haiku 5.5
  return (u.input * inp + u.cacheWrite * inp * 1.25 + u.cacheRead * inp * 0.1 + u.output * out) / 1e6;
}
async function spentToday(): Promise<number> {
  const u: Usage | null = await readJson(usagePath(today())).catch(() => null);
  return u?.usd || 0;
}
async function addSpending(usd: number) {
  if (!(usd > 0)) return;
  await updateJson<Usage>(usagePath(today()), (cur) => ({ usd: (cur?.usd || 0) + usd, calls: (cur?.calls || 0) + 1 })).catch(() => {});
}

export async function GET(request: Request): Promise<Response> {
  try { await checkKey(request, request.headers.get('x-library-key')); }
  catch (e) { const r = authFailure(e); if (r) return r; throw e; }
  const spent = await spentToday().catch(() => 0);
  return json({ ready: !!process.env.ANTHROPIC_API_KEY && spent < dailyLimit(), configured: !!process.env.ANTHROPIC_API_KEY, spentToday: Math.round(spent * 100) / 100, dailyLimit: dailyLimit() });
}

export async function POST(request: Request): Promise<Response> {
  try { await checkKey(request, request.headers.get('x-library-key')); }
  catch (e) { const r = authFailure(e); if (r) return r; return json({ error: 'failed' }, 500); }
  if (!process.env.ANTHROPIC_API_KEY) return json({ error: 'not-configured' }, 503);
  const spent = await spentToday().catch(() => 0);
  if (spent >= dailyLimit()) return json({ error: 'daily-limit', spentToday: Math.round(spent * 100) / 100, dailyLimit: dailyLimit() }, 429);
  let body: any;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }
  const fast = body?.speed === 'fast';
  const model = fast ? process.env.AI_MODEL_FAST || 'claude-haiku-5-5' : process.env.AI_MODEL || 'claude-sonnet-5-5';
  const messages = (Array.isArray(body?.messages) ? body.messages : [])
    .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-12)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, MAX_MSG) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') return json({ error: 'bad request' }, 400);
  // the long, unchanging part (book text or library list) is cached by Anthropic so follow-up questions cost less
  const system: any[] = [];
  if (typeof body.instructions === 'string' && body.instructions.trim()) system.push({ type: 'text', text: body.instructions.slice(0, 20_000) });
  if (typeof body.context === 'string' && body.context) system.push({ type: 'text', text: body.context.slice(0, MAX_SYSTEM), cache_control: { type: 'ephemeral' } });

  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: Math.min(Math.max(+body.maxTokens || 1500, 200), 4000), ...(system.length ? { system } : {}), messages, stream: true }),
  });
  if (!r.ok || !r.body) {
    const j: any = await r.json().catch(() => ({}));
    return json({ error: j?.error?.message || `Anthropic ${r.status}`, status: r.status }, 502);
  }
  // turn Anthropic's event stream into plain text pieces
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctl) {
      let buf = '';
      const used = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
      const send = (t: string) => { try { ctl.enqueue(enc.encode(t)); } catch { /* the reader left; keep counting what was used */ } };
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            try {
              const ev = JSON.parse(line.slice(5));
              if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') send(ev.delta.text);
              else if (ev.type === 'message_start' && ev.message?.usage) {
                const u = ev.message.usage;
                used.input = u.input_tokens || 0; used.cacheWrite = u.cache_creation_input_tokens || 0;
                used.cacheRead = u.cache_read_input_tokens || 0; used.output = u.output_tokens || 0;
              } else if (ev.type === 'message_delta' && ev.usage) {
                if (ev.usage.output_tokens != null) used.output = ev.usage.output_tokens;
              }
              else if (ev.type === 'error') send(`\n\n[error: ${ev.error?.message || 'stopped'}]`);
            } catch { /* partial line */ }
          }
        }
      } catch (e: any) { send(`\n\n[error: ${e?.message || e}]`); }
      await addSpending(costOf(model, used));
      try { ctl.close(); } catch { /* already closed */ }
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Model': model } });
}
