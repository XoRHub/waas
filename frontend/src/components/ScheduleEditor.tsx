import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePageLanguage } from '@/hooks/usePageLanguage';
import { nextOccurrence, validateCron, validateTimezone } from '@/lib/cron';
import { Field } from '@/pages/admin/templates/fields';
import type { WorkspaceSchedule } from '@/types';

/** One cron per line ↔ string[]; blank lines are dropped. */
function linesToCrons(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
}

/**
 * Textarea for one cron list, keeping ITS OWN text draft: the parsed
 * value trims every line, so a controlled textarea re-rendered from it
 * ate the trailing space of a cron as it was typed — keyboard entry was
 * impossible, only pasting worked. The draft re-seeds only when the
 * parent value diverges from what the draft parses to (an external
 * change, e.g. a template switch) — never mid-typing, where trailing
 * spaces and blank lines must survive in the box.
 */
function CronLinesField({
  label,
  placeholder,
  crons,
  disabled,
  onChange,
  invalid,
  status,
}: {
  label: string;
  placeholder: string;
  crons: string[] | undefined;
  disabled?: boolean;
  onChange: (crons: string[]) => void;
  /** The first cron that does not read. */
  invalid?: string;
  /** Said under the field when all of them do. */
  status?: string;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => (crons ?? []).join('\n'));
  // Read as the draft is: a cron given untrimmed is no external change.
  const given = (crons ?? []).join('\n');
  if (JSON.stringify(linesToCrons(draft)) !== JSON.stringify(linesToCrons(given))) {
    setDraft(given);
  }
  return (
    <Field
      label={label}
      hint={
        invalid ? (
          <span className="text-danger">{t('schedule.invalidCron', { cron: invalid })}</span>
        ) : (
          status
        )
      }
    >
      <textarea
        className="field-sm font-mono"
        aria-invalid={!!invalid || undefined}
        rows={3}
        spellCheck={false}
        disabled={disabled}
        placeholder={placeholder}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(linesToCrons(e.target.value));
        }}
      />
    </Field>
  );
}

/**
 * Editor for a workspace uptime/downtime schedule: an explicit IANA
 * timezone plus one standard 5-field cron per line for uptime (start)
 * and downtime (stop). Each side is validated live and previews its next
 * occurrence ("next stop: tonight 22:00"); server-side validation
 * (operator/pkg/schedule) stays authoritative.
 */
export function ScheduleEditor({
  value,
  onChange,
  disabled,
}: {
  value: WorkspaceSchedule | undefined;
  onChange: (schedule: WorkspaceSchedule | undefined) => void;
  /** Read-only rendering (the caller shows its own 🔒 marker). */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const schedule = value ?? {};

  const patch = (next: WorkspaceSchedule) => {
    // Empty in every field ⇒ no schedule at all.
    if (!next.timezone && (next.uptime?.length ?? 0) === 0 && (next.downtime?.length ?? 0) === 0) {
      onChange(undefined);
    } else {
      onChange(next);
    }
  };

  const hasCrons = (schedule.uptime?.length ?? 0) > 0 || (schedule.downtime?.length ?? 0) > 0;
  const tz = schedule.timezone ?? '';
  const tzInvalid = hasCrons && !validateTimezone(tz);

  const sideStatus = (crons: string[] = [], up: boolean) => {
    const invalid = crons.find((c) => !validateCron(c));
    if (invalid) return { invalid };
    if (crons.length === 0 || tzInvalid || !tz) return {};
    const next = nextOccurrence(crons, tz);
    if (!next) return {};
    const when = next.toLocaleString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    return { status: t(up ? 'schedule.nextUp' : 'schedule.nextDown', { when }) };
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">{t('schedule.hint')}</p>
      <Field
        label={t('schedule.timezone')}
        hint={tzInvalid && <span className="text-danger">{t('schedule.invalidTimezone')}</span>}
      >
        <input
          className="field-sm max-w-sm"
          aria-invalid={tzInvalid || undefined}
          placeholder="Europe/Paris"
          value={tz}
          disabled={disabled}
          onChange={(e) => patch({ ...schedule, timezone: e.target.value })}
        />
      </Field>
      <CronLinesField
        label={t('schedule.uptime')}
        placeholder={'0 8 * * 1-5'}
        crons={schedule.uptime}
        disabled={disabled}
        onChange={(uptime) => patch({ ...schedule, uptime })}
        {...sideStatus(schedule.uptime, true)}
      />
      <CronLinesField
        label={t('schedule.downtime')}
        placeholder={'0 20 * * *'}
        crons={schedule.downtime}
        disabled={disabled}
        onChange={(downtime) => patch({ ...schedule, downtime })}
        {...sideStatus(schedule.downtime, false)}
      />
    </div>
  );
}

const SIX_DAYS = 6 * 24 * 60 * 60 * 1000;

/** Label for the next scheduled transition, in the language of the page: the
 * time alone today. Further than six days away, a weekday alone would read as
 * this week's: add the date. */
export function useNextTransitionLabel() {
  const { t } = useTranslation();
  const language = usePageLanguage();
  return (next: { time: string; up: boolean } | undefined): string | null => {
    if (!next) return null;
    const at = new Date(next.time);
    const today = at.toDateString() === new Date().toDateString();
    const far = at.getTime() - Date.now() > SIX_DAYS;
    const when = at.toLocaleString(language, {
      ...(!today && { weekday: 'short' }),
      ...(far && { day: 'numeric', month: 'short' }),
      hour: '2-digit',
      minute: '2-digit',
    });
    return next.up ? t('schedule.cardUp', { when }) : t('schedule.cardDown', { when });
  };
}
