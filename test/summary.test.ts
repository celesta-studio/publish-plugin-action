import { expect, test } from 'vitest';

import { summary } from '../src/summary.ts';

test('a row per plugin', () => {
  const text = summary([
    { id: 'demo', version: '1.2.3', targets: ['linux-x86_64', 'macos-aarch64'], result: 'published', body: '' },
    { id: 'other', version: '0.1.0', targets: ['any'], result: 'dry run, not sent', body: '' },
  ]);
  expect(text).toBe(
    [
      '## Registry publish',
      '',
      '| Plugin | Version | Targets | Result |',
      '| --- | --- | --- | --- |',
      '| `demo` | `1.2.3` | `linux-x86_64`, `macos-aarch64` | published |',
      '| `other` | `0.1.0` | `any` | dry run, not sent |',
      '',
    ].join('\n'),
  );
});

test('a row with a body shows it in a details block', () => {
  const text = summary([{ id: 'demo', version: '1.2.3', targets: ['any'], result: 'failed: 403', body: '{"error":"not_owner"}\n' }]);
  expect(text).toContain(
    ['', "<details><summary>demo: the registry's answer</summary>", '', '```json', '{"error":"not_owner"}', '```', '', '</details>', ''].join('\n'),
  );
});

test('a result cannot break the table or the page', () => {
  const text = summary([{ id: 'demo', version: '1.2.3', targets: ['any'], result: 'failed: a|b\nc', body: 'x\n```\n<script>' }]);
  expect(text).toContain('| failed: a\\|b c |');
  expect(text).toContain('````json\nx\n```\n<script>\n````');
});
