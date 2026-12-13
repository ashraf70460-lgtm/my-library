// My Library AI assistant: passes questions to Claude (Anthropic API) and streams the answer back as plain text.
// Only devices that know the library passcode (LIBRARY_PASSCODE) can use it, so nobody else can spend the key.
// Env: ANTHROPIC_API_KEY, optional AI_MODEL (default claude-sonnet-5-5) and AI_MODEL_FAST (default claude-haiku-5-5).

const digit = (c: string) => { const a = '٠١٢٣٤٥٦٧٨٩'.indexOf(c); if (a >= 0) return String(a); const f = '۰۱۲۳۴۵۶۷۸۹'.indexOf(c); return f >= 0 ? String(f) : c; };
const clean = (s: string | null | undefined) => [...(s || '')].map(digit).join('').toUpperCase().replace(/[^A-Z0-9]/g, '');
function authorized(key: string | null | undefined) {
  const expected = clean(process.env.LIBRARY_PASSCODE);
  const given = clean(key);
  if (!expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });

const MAX_SYSTEM = 400_000; // characters (a library catalogue or a long stretch of a book)
const MAX_MSG = 60_000;

export async function GET(request: Request): Promise<Response> {
  const ok = authorized(request.headers.get('x-library-key'));
  return json({ ready: ok && !!process.env.ANTHROPIC_API_KEY, configured: !!process.env.ANTHROPIC_API_KEY }, ok ? 200 : 401);
}

export async function POST(request: Request): Promise<Response> {
  if (!authorized(request.headers.get('x-library-key'))) return json({ error: 'unauthorized' }, 401);
  if (!process.env.ANTHROPIC_API_KEY) return json({ error: 'not-configured' }, 503);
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
              if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') ctl.enqueue(enc.encode(ev.delta.text));
              else if (ev.type === 'error') ctl.enqueue(enc.encode(`\n\n[error: ${ev.error?.message || 'stopped'}]`));
            } catch { /* partial line */ }
          }
        }
      } catch (e: any) { ctl.enqueue(enc.encode(`\n\n[error: ${e?.message || e}]`)); }
      ctl.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Model': model } });
}
