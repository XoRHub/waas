/**
 * formatDateTime renders an ISO timestamp with the browser locale's
 * default date+time format — the one idiom for every table cell showing
 * an instant (audit, fleet, users, volumes). Empty/absent input renders
 * the fallback (an em dash unless the caller has a better word, e.g.
 * "never").
 */
export function formatDateTime(
  iso: string | null | undefined,
  opts?: { fallback?: string },
): string {
  if (!iso) return opts?.fallback ?? '—';
  return new Date(iso).toLocaleString();
}

/** The day alone, in the language of the page: "Dec 12, 2026". */
export function formatDate(iso: string, language: string): string {
  return new Date(iso).toLocaleDateString(language, { dateStyle: 'medium' });
}

/** "3 min. ago", "2 hr. ago", in the language of the page. */
export function formatAgo(iso: string, language: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  const format = new Intl.RelativeTimeFormat(language, { style: 'short' });
  if (seconds < 60) return format.format(-seconds, 'second');
  if (seconds < 3600) return format.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return format.format(-Math.floor(seconds / 3600), 'hour');
  return format.format(-Math.floor(seconds / 86_400), 'day');
}

/** "today", "23 days ago", "3 months ago", in the language of the page. */
export function formatDaysAgo(iso: string, language: string): string {
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  return days < 60 ? format.format(-days, 'day') : format.format(-Math.floor(days / 30), 'month');
}
