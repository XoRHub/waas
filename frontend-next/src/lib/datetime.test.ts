import { expect, it } from 'vitest';
import { formatDaysAgo } from './datetime';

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

it('speaks the language of the page', () => {
  const iso = new Date(Date.now() - 23.5 * 86_400_000).toISOString();
  expect(formatDaysAgo(iso, 'fr')).toBe('il y a 23 jours');
});
