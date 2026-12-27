import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPHDate, formatPHDateTime, formatPHP, getPHDateInputValue } from '../src/utils/formatters.ts';

test('date and time formatting is pinned to Philippine time', () => {
  const instant = new Date('2026-12-21T18:30:00.000Z');
  assert.equal(getPHDateInputValue(instant), '2026-12-22');
  assert.match(formatPHDateTime(instant), /Dec 22, 2026/);
  assert.match(formatPHDate('2026-12-22'), /22/);
});

test('currency formatting is Philippine peso', () => {
  const formatted = formatPHP(1234.5);
  assert.match(formatted, /₱/);
  assert.match(formatted, /1,234\.50/);
});
