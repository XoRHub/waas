import { useTranslation } from 'react-i18next';
import { ScheduleEditor } from '@/components/ScheduleEditor';
import type { TemplateInput } from '@/hooks/useApi';

/** Uptime/downtime schedule — a thin fieldset around ScheduleEditor. */
export function ScheduleFieldset({
  value,
  onChange,
}: {
  value: TemplateInput['schedule'];
  onChange: (schedule: TemplateInput['schedule']) => void;
}) {
  const { t } = useTranslation();

  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{t('schedule.title')}</legend>
      <ScheduleEditor value={value} onChange={onChange} />
    </fieldset>
  );
}
