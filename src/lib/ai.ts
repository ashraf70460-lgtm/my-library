// Talks to Claude for the assistant: through the app's own /api/ai on Vercel (needs the library passcode),
// or through the Claude page's built-in model when the app is opened inside Claude.
import { cloudConfig } from './cloud';
import { askClaude, isHostedByClaude } from './claude';

export interface AiMsg { role: 'user' | 'assistant'; content: string }
export type AiError = 'no-passcode' | 'unauthorized' | 'locked' | 'daily-limit' | 'not-configured' | 'offline' | 'failed';

export const aiAvailable = () => isHostedByClaude() || !!cloudConfig().key;

export class AiFail extends Error { constructor(public code: AiError, msg?: string) { super(msg || code); } }

/** Ask Claude. `context` is the long, unchanging part (book text or library list); `onText` receives the answer so far. */
export async function aiAsk(o: { instructions: string; context?: string; messages: AiMsg[]; speed?: 'fast' | 'smart'; maxTokens?: number; onText?: (full: string) => void; signal?: AbortSignal }): Promise<string> {
  if (isHostedByClaude()) {
    const convo = o.messages.map((m) => `${m.role === 'user' ? 'Reader' : 'Assistant'}: ${m.content}`).join('\n\n');
    const prompt = `${o.instructions}\n\n${o.context || ''}\n\n${convo}\n\nAssistant:`;
    try { return await askClaude(prompt, { onText: o.onText, tier: o.speed === 'fast' ? 'quick' : 'default' }); }
    catch (e: any) { throw new AiFail(e?.message === 'unavailable' ? 'not-configured' : 'failed', e?.message); }
  }
  const key = cloudConfig().key;
  if (!key) throw new AiFail('no-passcode');
  let r: Response;
  try {
    r = await fetch('/api/ai', {
      method: 'POST', signal: o.signal,
      headers: { 'Content-Type': 'application/json', 'x-library-key': key },
      body: JSON.stringify({ instructions: o.instructions, context: o.context, messages: o.messages, speed: o.speed, maxTokens: o.maxTokens }),
    });
  } catch (e: any) { if (e?.name === 'AbortError') throw e; throw new AiFail('offline'); }
  if (r.status === 401) throw new AiFail('unauthorized');
  if (r.status === 503) throw new AiFail('not-configured');
  if (r.status === 429) { const j: any = await r.json().catch(() => ({})); throw new AiFail(j?.error === 'daily-limit' ? 'daily-limit' : 'locked'); }
  if (!r.ok || !r.body) { const j: any = await r.json().catch(() => ({})); throw new AiFail('failed', j?.error); }
  const rd = r.body.getReader(); const dec = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await rd.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
    o.onText?.(text);
  }
  return text;
}

/** Ask for a JSON answer (used to fill in book details). */
export async function aiJson(prompt: string): Promise<any> {
  if (isHostedByClaude()) return askClaude(prompt, { json: true });
  const text = await aiAsk({ instructions: 'Reply with one JSON object only, no other text.', messages: [{ role: 'user', content: prompt }], speed: 'fast', maxTokens: 1200 });
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new AiFail('failed', 'no JSON');
  return JSON.parse(m[0]);
}

export const aiErrorKey = (e: any): string => {
  const c: AiError = e instanceof AiFail ? e.code : 'failed';
  return 'ai.err.' + c;
};
