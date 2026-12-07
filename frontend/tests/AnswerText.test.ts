import { expect, it } from 'vitest';
import { prepareAnswer } from '../src/lib/answer-text';

it('turns citations outside math into links and leaves math alone', () => {
  expect(prepareAnswer('Speed [1][2] and $x[1]$.')).toBe('Speed [\\[1\\]](#cite-1)[\\[2\\]](#cite-2) and $x[1]$.');
  expect(prepareAnswer('See [ref](http://a) and [1]: note')).toBe('See [ref](http://a) and [1]: note');
});

it('puts display math on its own lines inside list items, with trailing citations below', () => {
  const raw = '2. Apply\n   \\[\n   A = \\operatorname{softmax}(S)\n   \\] [1].';
  expect(prepareAnswer(raw)).toBe('2. Apply\n   $$\n   A = \\operatorname{softmax}(S)\n   $$\n\n   [\\[1\\]](#cite-1).');
});

it('converts inline delimiters', () => {
  expect(prepareAnswer('Scale by \\(1/\\sqrt{d_k}\\) and \\[x\\] here')).toBe('Scale by $1/\\sqrt{d_k}$ and $x$ here');
});
