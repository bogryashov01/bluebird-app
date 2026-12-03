import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conciergeFlightIdFromUrl,
  conciergePlainText,
  conciergeSafeHttpsUrl,
  parseConciergeInline,
  parseConciergeMarkdown,
} from '../scripts/.ai-concierge-markdown.test.mjs';

const text = (spans) => spans.map((span) => span.text).join('');

test('paragraphs, line breaks, headings and bold', () => {
  const blocks = parseConciergeMarkdown('Hello **there**.\nSecond line.\n\n### Baggage\nOne **carry-on** bag.');
  assert.deepEqual(blocks.map((block) => block.kind), ['paragraph', 'heading', 'paragraph']);
  assert.equal(text(blocks[0].spans), 'Hello there.\nSecond line.');
  assert.deepEqual(blocks[0].spans.filter((span) => span.bold).map((span) => span.text), ['there']);
  assert.equal(text(blocks[1].spans), 'Baggage');
  assert.deepEqual(blocks[2].spans.map((span) => [span.text, span.bold]), [['One ', false], ['carry-on', true], [' bag.', false]]);
});

test('bullet and numbered lists keep their numbers, nesting and inline formatting', () => {
  const blocks = parseConciergeMarkdown('Options:\n1. **Dallas → Austin** – Dec 5\n2. Houston\n   Seats: 4\n\n- Bags\n  - Carry-on\n* Pets');
  assert.deepEqual(blocks.map((block) => block.kind), ['paragraph', 'list', 'list']);
  assert.equal(blocks[1].ordered, true);
  assert.deepEqual(blocks[1].items.map((item) => item.marker), ['1.', '2.']);
  assert.equal(blocks[1].items[0].spans[0].bold, true);
  assert.equal(text(blocks[1].items[1].spans), 'Houston\nSeats: 4');
  assert.equal(blocks[2].ordered, false);
  assert.deepEqual(blocks[2].items.map((item) => [item.marker, item.depth, text(item.spans)]), [['•', 0, 'Bags'], ['•', 1, 'Carry-on'], ['•', 0, 'Pets']]);
});

test('links: https clickable, verified flight pages open natively, others stay text', () => {
  const spans = parseConciergeInline('See [this flight](https://bluebirdjets.com/flights/23444), https://bluebirdjets.com/flight-policy. Or http://example.com and [bad](javascript:alert(1)).');
  const links = spans.filter((span) => span.kind === 'link');
  assert.deepEqual(links.map((link) => [link.text, link.url, link.flightId]), [
    ['this flight', 'https://bluebirdjets.com/flights/23444', '23444'],
    ['https://bluebirdjets.com/flight-policy', 'https://bluebirdjets.com/flight-policy', null],
  ]);
  // Trailing punctuation is not part of a bare URL; unsafe links are shown as written.
  assert.match(text(spans), /flight-policy\. Or http:\/\/example\.com and \[bad\]\(javascript:alert\(1\)\)\.$/);
  assert.equal(conciergeFlightIdFromUrl('https://www.bluebirdjets.com/flights/7/'), '7');
  for (const url of [
    'https://bluebirdjets.com/flight/7',
    'https://bluebirdjets.com/flights/abc',
    'https://bluebirdjets.com/flights/0',
    'https://evil.example/flights/7',
    'https://bluebirdjets.com.evil.example/flights/7',
    'https://user:pw@bluebirdjets.com/flights/7',
    'http://bluebirdjets.com/flights/7',
  ]) assert.equal(conciergeFlightIdFromUrl(url), null, url);
  assert.equal(conciergeSafeHttpsUrl('https://user:pw@example.com/x'), null);
  assert.equal(conciergeSafeHttpsUrl('https://example.com/x'), 'https://example.com/x');
  // Bold link.
  const bold = parseConciergeInline('**[Book](https://bluebirdjets.com/flights/9)**');
  assert.deepEqual(bold.map((span) => [span.kind, span.bold, span.flightId]), [['link', true, '9']]);
});

test('ordinary text is never mangled: asterisks, underscores, code', () => {
  const plain = 'Use 5 * 3 = 15 and snake_case_name, or a*b.';
  assert.equal(text(parseConciergeInline(plain)), plain);
  assert.equal(parseConciergeInline(plain).every((span) => span.kind === 'text' && !span.bold && !span.italic), true);
  const code = parseConciergeInline('Limit `30 lb`, *really*.');
  assert.deepEqual(code.map((span) => [span.text, span.code, span.italic]), [['Limit ', false, false], ['30 lb', true, false], [', ', false, false], ['really', false, true], ['.', false, false]]);
  // Unclosed markers stay as written.
  assert.equal(text(parseConciergeInline('A **dangling marker')), 'A **dangling marker');
});

test('plain text for accessibility drops markers only', () => {
  const body = 'Here are **2 flights**:\n1. [View](https://bluebirdjets.com/flights/5)\n2. Miami';
  assert.equal(conciergePlainText(parseConciergeMarkdown(body)), 'Here are 2 flights:\n1. View\n2. Miami');
});
