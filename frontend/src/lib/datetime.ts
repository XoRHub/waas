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

/** "Today, 9:42:07", "Yesterday, 20:00:00", else the day and the time;
 * `short` leaves the seconds out. */
export function formatWhen(
  iso: string,
  language: string,
  timeStyle: 'short' | 'medium' = 'medium',
  now = new Date(),
): string {
  const at = new Date(iso);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  let day = formatDate(iso, language);
  if (days === 0 || days === 1) {
    day = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-days, 'day');
  }
  const time = at.toLocaleTimeString(language, { timeStyle });
  return `${day.charAt(0).toLocaleUpperCase(language)}${day.slice(1)}, ${time}`;
}

/** The first instant of a YYYY-MM-DD day where the reader is, or its last
 * one (`end`); nothing for what is not a day. */
export function dayBound(day: string, end = false): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const at = new Date(`${day}T00:00:00`);
  // 30 February rolls over to March instead of being refused.
  if (at.getDate() !== Number(day.slice(8))) return undefined;
  if (end) {
    // By the calendar: a day is not always 24 hours.
    at.setDate(at.getDate() + 1);
    at.setTime(at.getTime() - 1);
  }
  return at.toISOString();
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
