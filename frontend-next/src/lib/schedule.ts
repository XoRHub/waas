import type { TFunction } from 'i18next';
import { parseCron } from '@/lib/cron';
import type { WorkspaceSchedule } from '@/types';

// Monday first, so that "Mon-Fri" and "Fri-Sun" both read as one range.
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** A cron naming one time of day on some weekdays, else null. */
function simple(exprs: string[]) {
  const cron = exprs.length === 1 ? parseCron(exprs[0]) : null;
  if (!cron || cron.minute.size !== 1 || cron.hour.size !== 1) return null;
  if (cron.domRestricted || cron.month.size !== 12) return null;
  const [hour] = cron.hour;
  const [minute] = cron.minute;
  return { hour, minute, days: WEEK.filter((d) => cron.dow.has(d)) };
}

/**
 * The schedule in a few words: "08:00 AM to 08:00 PM, Mon-Fri". What does not
 * fit that shape is only called custom. Times are in the schedule's own timezone.
 */
export function describeSchedule(
  schedule: WorkspaceSchedule | undefined,
  t: TFunction,
  language: string,
): string {
  const uptime = schedule?.uptime ?? [];
  const downtime = schedule?.downtime ?? [];
  if (uptime.length === 0 && downtime.length === 0) return t('admin.templatesPage.scheduleManual');

  const up = simple(uptime);
  const down = simple(downtime);
  const custom = t('admin.templatesPage.scheduleCustom');
  if ((uptime.length > 0 && !up) || (downtime.length > 0 && !down)) return custom;
  if (up && down) {
    if (up.days.join() !== down.days.join()) return custom;
    // The operator takes the latest edge, start winning a tie: a stop at the
    // start time never stops, an earlier one runs overnight into the next
    // listed day, which only reads as "from-to" when every day is listed.
    const span = (down.hour - up.hour) * 60 + down.minute - up.minute;
    if (span === 0 || (span < 0 && up.days.length < 7)) return custom;
  }

  const time = (at: { hour: number; minute: number }) =>
    new Intl.DateTimeFormat(language, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(Date.UTC(2024, 0, 1, at.hour, at.minute));
  // 2024-01-07 was a Sunday: cron's day d is the 7 + d.
  const day = (d: number) =>
    new Intl.DateTimeFormat(language, { weekday: 'short', timeZone: 'UTC' }).format(
      Date.UTC(2024, 0, 7 + d),
    );
  const { days } = (up ?? down)!;
  const from = WEEK.indexOf(days[0]);
  const range = days.length > 2 && days.every((d, i) => d === WEEK[from + i]);
  let when = days.map(day).join(', ');
  if (days.length === 7) when = t('admin.templatesPage.everyDay');
  else if (range) when = `${day(days[0])}-${day(days[days.length - 1])}`;

  if (up && down)
    return t('admin.templatesPage.scheduleRange', { from: time(up), to: time(down), days: when });
  return up
    ? t('admin.templatesPage.scheduleStart', { at: time(up), days: when })
    : t('admin.templatesPage.scheduleStop', { at: time(down!), days: when });
}
