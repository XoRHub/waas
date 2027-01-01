import type { TFunction } from 'i18next';

const SECONDS = { h: 3600, m: 60, s: 1 } as const;

/** A Go duration ("30m", "720h0m0s") in seconds; NaN for what is not one,
 * or is finer than the second. */
export function durationSeconds(text: string): number {
  if (!/^(\d+(\.\d+)?[hms])+$/.test(text)) return NaN;
  return [...text.matchAll(/(\d+(?:\.\d+)?)([hms])/g)].reduce(
    (sum, [, amount, unit]) => sum + Number(amount) * SECONDS[unit as keyof typeof SECONDS],
    0,
  );
}

/** A lifetime or an idle delay the operator never acts on: zero or less. */
export const neverDue = (text: string) =>
  text.startsWith('-') || text === '0' || durationSeconds(text) === 0;

/** A Go duration in words, in the largest unit that counts it whole
 * ("30 days"); as the server wrote it otherwise. */
export function showDuration(t: TFunction, text: string): string {
  const seconds = durationSeconds(text);
  for (const [unit, size] of [
    ['days', 86400],
    ['hours', 3600],
    ['minutes', 60],
  ] as const) {
    if (seconds >= size && seconds % size === 0) {
      return t(`admin.policiesPage.duration.${unit}`, { count: seconds / size });
    }
  }
  return text;
}
