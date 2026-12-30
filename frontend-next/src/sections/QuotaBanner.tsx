import { useTranslation } from 'react-i18next';
import { useQuota } from '@/hooks/useApi';

export function QuotaBanner() {
  const { t } = useTranslation();
  const quota = useQuota();
  if (!quota.isSuccess || !quota.data.data.policy) return null;
  const q = quota.data.data;

  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-xl bg-surface px-5 py-3 text-sm shadow-sm">
      <span className="text-muted">
        {t('portal.quotaPolicy')} <span className="font-medium text-ink">{q.policy}</span>
      </span>
      {q.maxWorkspaces != null && (
        <span className="text-muted">
          {t('portal.quotaWorkspaces')}{' '}
          <span className="font-medium text-ink">
            {q.usedWorkspaces}/{q.maxWorkspaces}
          </span>
        </span>
      )}
      {q.maxRunningWorkspaces != null && (
        <span className="text-muted">
          {t('portal.quotaRunning')}{' '}
          <span className="font-medium text-ink">
            {q.runningWorkspaces}/{q.maxRunningWorkspaces}
          </span>
        </span>
      )}
      {q.limits?.memory && (
        <span className="text-muted">
          RAM{' '}
          <span className="font-medium text-ink">
            {q.used?.memory ?? '0'} / {q.limits.memory}
          </span>
        </span>
      )}
      {q.limits?.cpu && (
        <span className="text-muted">
          CPU{' '}
          <span className="font-medium text-ink">
            {q.used?.cpu ?? '0'} / {q.limits.cpu}
          </span>
        </span>
      )}
      {/* Storage used/limit is the SERVER's number (same computation as
          the admission enforcement), retained volumes included. */}
      {q.limits?.storage && (
        <span className="text-muted">
          {t('portal.quotaStorage')}{' '}
          <span className="font-medium text-ink">
            {q.used?.storage ?? '0'} / {q.limits.storage}
          </span>
          {(q.retainedVolumes ?? 0) > 0 && (
            <span className="ml-1 text-xs">
              (
              {t('portal.quotaStorageRetained', {
                size: q.retainedStorage,
                count: q.retainedVolumes,
              })}
              )
            </span>
          )}
        </span>
      )}
    </div>
  );
}
