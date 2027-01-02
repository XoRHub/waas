import { expect, it } from 'vitest';
import { refused } from '@/test/apiMock';
import { isUnauthorized } from './toastStore';

it.each([
  ['a 401 of the API', refused(401), true],
  ['another refusal', refused(403), false],
  ['something else of the same shape', { problem: refused(401).problem }, false],
  ['no error', null, false],
])('tells %s', (_what, error, expected) => {
  expect(isUnauthorized(error)).toBe(expected);
});
