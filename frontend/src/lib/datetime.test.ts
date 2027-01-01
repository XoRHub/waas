import { expect, it } from 'vitest';
import { dayBound, formatAgo, formatDaysAgo, formatWhen } from './datetime';

it.each([
  [-1, 'today'],
  [0.9, 'today'],
  [1.1, 'yesterday'],
  [59.5, '59 days ago'],
  [60, '2 months ago'],
  [95, '3 months ago'],
])('%s days ago reads %s', (days, text) => {
  const iso = new Date(Date.now() - days * 86_400_000).toISOString();
  expect(formatDaysAgo(iso, 'en')).toBe(text);
});

it.each([
  [-5, '0 sec. ago'],
  [59, '59 sec. ago'],
  [60, '1 min. ago'],
  [3600, '1 hr. ago'],
  [86_400, '1 day ago'],
])('%s seconds ago reads %s', (seconds, text) => {
  const now = Date.parse('2026-12-30T10:00:00Z');
  expect(formatAgo(new Date(now - seconds * 1000).toISOString(), 'en', now)).toBe(text);
});

it('speaks the language of the page', () => {
  const iso = new Date(Date.now() - 23.5 * 86_400_000).toISOString();
  expect(formatDaysAgo(iso, 'fr')).toBe('il y a 23 jours');
});

it('covers the whole of a day where the reader is', () => {
  expect(dayBound('2026-03-29')).toBe(new Date(2026, 2, 29).toISOString());
  expect(dayBound('2026-03-29', true)).toBe(new Date(2026, 2, 30, 0, 0, 0, -1).toISOString());
  expect(dayBound('')).toBeUndefined();
  expect(dayBound('yesterday')).toBeUndefined();
  expect(dayBound('2026-13-40', true)).toBeUndefined();
  expect(dayBound('2026-02-30')).toBeUndefined();
});

it.each([
  [new Date(2026, 11, 30, 9, 42), /^Aujourd’hui, 09:42:00$/],
  [new Date(2026, 11, 29, 20, 0), /^Hier, 20:00:00$/],
  [new Date(2026, 11, 24, 15, 40), /^24 déc\. 2026, 15:40:00$/],
])('dates %s', (at, text) => {
  const now = new Date(2026, 11, 30, 10, 0);
  expect(formatWhen(at.toISOString(), 'fr', undefined, now)).toMatch(text);
});

it('leaves the seconds out when asked', () => {
  const at = new Date(2026, 11, 30, 9, 42, 7);
  expect(formatWhen(at.toISOString(), 'fr', 'short', at)).toBe('Aujourd’hui, 09:42');
});
