import { expect, test } from 'vitest';

import { commandData, commandProperty, untrusted } from '../src/log.ts';

test('untrusted text is printed between a stop-commands pair', () => {
  expect(untrusted('::add-mask::x\nplain', 'tok')).toBe('::stop-commands::tok\n::add-mask::x\nplain\n::tok::');
});

test('each call has its own end token', () => {
  const first = /^::stop-commands::([0-9a-f-]{36})\n/.exec(untrusted('a'))?.[1];
  const second = /^::stop-commands::([0-9a-f-]{36})\n/.exec(untrusted('a'))?.[1];
  expect(first).toBeDefined();
  expect(first).not.toBe(second);
});

test("a command's data cannot start another line", () => {
  expect(commandData('50% a\r\n::error::b')).toBe('50%25 a%0D%0A::error::b');
});

test("a command's property cannot end the property or the command", () => {
  expect(commandProperty('a 1.0\n::x, b:c')).toBe('a 1.0%0A%3A%3Ax%2C b%3Ac');
});
