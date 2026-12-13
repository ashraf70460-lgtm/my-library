import { Fragment, type ReactNode } from 'react';

/**
 * Shows an assistant answer: paragraphs, "- " bullets, **bold**, and turns references into buttons:
 * [p. 12] / [ص 12] → a page, [ch. 3] / [ف 3] → a chapter, [[b:ID]] → a book in the library.
 */
export function AiText({ text, onPage, onChapter, bookLabel, onBook }: {
  text: string;
  onPage?: (p: number) => void;
  onChapter?: (c: number) => void;
  bookLabel?: (id: string) => string | undefined;
  onBook?: (id: string) => void;
}) {
  const inline = (s: string, key: string): ReactNode[] => {
    const out: ReactNode[] = [];
    const re = /\[\[b:([\w-]+)\]\]|\[(?:p\.?|ص\.?|صفحة)\s*([\d٠-٩]+)(?:\s*[-–]\s*[\d٠-٩]+)?\]|\[(?:ch\.?|ف\.?|فصل)\s*([\d٠-٩]+)\]|\*\*([^*]+)\*\*|\*([^*\n]+)\*/g;
    let last = 0, m: RegExpExecArray | null, i = 0;
    const num = (x: string) => Number(x.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const k = `${key}-${i++}`;
      if (m[1]) {
        const label = bookLabel?.(m[1]);
        out.push(label ? <button key={k} type="button" onClick={() => onBook?.(m![1])} className="mx-0.5 inline rounded-full bg-forest/10 px-2 py-0.5 align-baseline text-[0.92em] font-medium text-forest hover:bg-forest/20" dir="auto">{label}</button> : '');
      } else if (m[2]) {
        const p = num(m[2]);
        out.push(onPage ? <button key={k} type="button" onClick={() => onPage(p)} className="mx-0.5 inline rounded px-1 text-[0.85em] underline decoration-dotted underline-offset-2 opacity-80 hover:opacity-100">{m[0]}</button> : m[0]);
      } else if (m[3]) {
        const c = num(m[3]);
        out.push(onChapter ? <button key={k} type="button" onClick={() => onChapter(c)} className="mx-0.5 inline rounded px-1 text-[0.85em] underline decoration-dotted underline-offset-2 opacity-80 hover:opacity-100">{m[0]}</button> : m[0]);
      } else if (m[4]) out.push(<strong key={k}>{m[4]}</strong>);
      else if (m[5]) out.push(<em key={k}>{m[5]}</em>);
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  };
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  return (
    <div className="space-y-2 leading-relaxed" dir="auto">
      {blocks.map((b, bi) => {
        const lines = b.split('\n').filter((l) => l.trim());
        if (!lines.length) return null;
        if (lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) {
          return <ul key={bi} className="list-disc space-y-1 ps-5">{lines.map((l, li) => <li key={li}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''), `${bi}-${li}`)}</li>)}</ul>;
        }
        if (/^#{1,4}\s/.test(lines[0]) && lines.length === 1) return <p key={bi} className="font-semibold">{inline(lines[0].replace(/^#+\s*/, ''), `${bi}`)}</p>;
        return <p key={bi}>{lines.map((l, li) => <Fragment key={li}>{li > 0 && <br />}{inline(l.replace(/^#+\s*/, ''), `${bi}-${li}`)}</Fragment>)}</p>;
      })}
    </div>
  );
}
