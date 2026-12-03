/**
 * Minimal, display-only Markdown for AI Concierge replies.
 *
 * Supports paragraphs, line breaks, headings (shown bold), bullet and
 * numbered lists, **bold**, *italic*, `code`, [label](https://…) links and
 * bare https:// URLs. The stored message body is never modified; anything
 * unsupported is shown as the original text.
 */

export interface ConciergeTextSpan {
  kind: 'text';
  text: string;
  bold: boolean;
  italic: boolean;
  code: boolean;
}

export interface ConciergeLinkSpan {
  kind: 'link';
  text: string;
  url: string;
  /** Set for verified Bluebird flight pages: open the native flight details. */
  flightId: string | null;
  bold: boolean;
  italic: boolean;
}

export type ConciergeSpan = ConciergeTextSpan | ConciergeLinkSpan;

export type ConciergeBlock =
  | { kind: 'paragraph'; spans: ConciergeSpan[] }
  | { kind: 'heading'; spans: ConciergeSpan[] }
  | { kind: 'list'; ordered: boolean; items: { marker: string; depth: number; spans: ConciergeSpan[] }[] };

const BULLET = /^(\s*)([-*+•])\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const FLIGHT_PATH = /^\/flights\/([1-9]\d{0,9})\/?$/;

/**
 * Accepts https links without credentials. Returns the normalized URL or null.
 */
export function conciergeSafeHttpsUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname.includes('.')) {
    return null;
  }
  return parsed.toString();
}

/** Verified Bluebird flight page (https://bluebirdjets.com/flights/<id>) → flight id. */
export function conciergeFlightIdFromUrl(raw: string): string | null {
  const url = conciergeSafeHttpsUrl(raw);
  if (!url) return null;
  const parsed = new URL(url);
  if (parsed.hostname !== 'bluebirdjets.com' && parsed.hostname !== 'www.bluebirdjets.com') return null;
  if (parsed.port) return null;
  const match = FLIGHT_PATH.exec(parsed.pathname);
  return match ? match[1] : null;
}

export function parseConciergeMarkdown(body: string): ConciergeBlock[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ConciergeBlock[] = [];
  let paragraph: string[] = [];
  let list: Extract<ConciergeBlock, { kind: 'list' }> | null = null;

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', spans: parseConciergeInline(paragraph.join('\n')) });
    paragraph = [];
  };
  const flushList = () => {
    if (list) blocks.push(list);
    list = null;
  };

  for (const line of lines) {
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    if (RULE.test(line)) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({ kind: 'heading', spans: parseConciergeInline(heading[1]) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const ordered = bullet ? null : ORDERED.exec(line);
    const item = bullet ?? ordered;
    if (item) {
      flushParagraph();
      const isOrdered = ordered !== null;
      if (list && list.ordered !== isOrdered && depthOf(item[1]) === 0) flushList();
      if (!list) list = { kind: 'list', ordered: isOrdered, items: [] };
      list.items.push({
        marker: isOrdered ? `${item[2]}.` : '•',
        depth: depthOf(item[1]),
        spans: parseConciergeInline(item[3]),
      });
      continue;
    }
    const current = list as Extract<ConciergeBlock, { kind: 'list' }> | null;
    if (current && /^\s{2,}\S/.test(line) && current.items.length) {
      // Continuation of the previous list item.
      const last = current.items[current.items.length - 1];
      last.spans = [...last.spans, ...parseConciergeInline(`\n${line.trim()}`)];
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushList();
  return blocks;
}

function depthOf(indent: string): number {
  return Math.min(2, Math.floor(indent.replace(/\t/g, '  ').length / 2));
}

const INLINE = new RegExp(
  [
    String.raw`\[([^\]\n]+)\]\(\s*(https?:\/\/[^\s)]+)\s*\)`, // 1,2 link
    String.raw`\*\*(?=\S)([\s\S]+?)\*\*`, // 3 bold
    String.raw`__(?=\S)([\s\S]+?)__`, // 4 bold
    String.raw`` + '`([^`\\n]+)`', // 5 code
    String.raw`(https:\/\/[^\s<>()\[\]]*[^\s<>()\[\].,;:!?'"*_])`, // 6 bare URL
    String.raw`(?<![\w*])\*(?=\S)([^*\n]+?)\*(?![\w*])`, // 7 italic
  ].join('|'),
  'g',
);

export function parseConciergeInline(
  text: string,
  style: { bold: boolean; italic: boolean } = { bold: false, italic: false },
): ConciergeSpan[] {
  const spans: ConciergeSpan[] = [];
  const pushText = (value: string, extra: Partial<ConciergeTextSpan> = {}) => {
    if (!value) return;
    const span: ConciergeTextSpan = { kind: 'text', text: value, bold: style.bold, italic: style.italic, code: false, ...extra };
    const previous = spans[spans.length - 1];
    if (
      previous?.kind === 'text'
      && previous.bold === span.bold
      && previous.italic === span.italic
      && previous.code === span.code
    ) {
      previous.text += span.text;
    } else {
      spans.push(span);
    }
  };
  const pushLink = (label: string, rawUrl: string, original: string) => {
    const url = conciergeSafeHttpsUrl(rawUrl);
    if (!url) {
      // Not a valid https link: keep the original text, not clickable.
      pushText(original);
      return;
    }
    spans.push({ kind: 'link', text: label, url, flightId: conciergeFlightIdFromUrl(url), bold: style.bold, italic: style.italic });
  };

  let index = 0;
  INLINE.lastIndex = 0;
  const matches = [...text.matchAll(INLINE)];
  for (const match of matches) {
    const start = match.index ?? 0;
    if (start < index) continue;
    pushText(text.slice(index, start));
    if (match[1] !== undefined) {
      const label = match[1].replace(/\*\*|__/g, '');
      pushLink(label, match[2], match[0]);
    } else if (match[3] !== undefined || match[4] !== undefined) {
      for (const span of parseConciergeInline(match[3] ?? match[4], { ...style, bold: true })) {
        if (span.kind === 'link') spans.push(span);
        else pushText(span.text, span);
      }
    } else if (match[5] !== undefined) {
      pushText(match[5], { code: true });
    } else if (match[6] !== undefined) {
      pushLink(match[6], match[6], match[6]);
    } else if (match[7] !== undefined) {
      for (const span of parseConciergeInline(match[7], { ...style, italic: true })) {
        if (span.kind === 'link') spans.push(span);
        else pushText(span.text, span);
      }
    }
    index = start + match[0].length;
  }
  pushText(text.slice(index));
  return spans;
}

/** Plain text for accessibility labels: Markdown markers removed, words unchanged. */
export function conciergePlainText(blocks: readonly ConciergeBlock[]): string {
  const spansText = (spans: readonly ConciergeSpan[]) => spans.map((span) => span.text).join('');
  return blocks
    .map((block) => {
      if (block.kind === 'list') {
        return block.items.map((item) => `${item.marker} ${spansText(item.spans)}`).join('\n');
      }
      return spansText(block.spans);
    })
    .join('\n');
}
