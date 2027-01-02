import { useTranslation } from 'react-i18next';
import { LockMark } from '@/components/Icon';
import { KeyValueEditor, addButton, removeButton, rowInput } from '@/components/KeyValueEditor';
import type { OverrideChange, OverrideDraft } from '@/lib/overrideDraft';
import { FieldGroup } from '@/pages/admin/templates/fields';
import type { Toleration } from '@/types';

const TOLERATION_OPERATORS = ['Equal', 'Exists'];
const TOLERATION_EFFECTS = ['', 'NoSchedule', 'PreferNoSchedule', 'NoExecute'];

/** On which nodes the workspace may run: its node selector and its
 * tolerations, two rights of their own. */
export function PlacementSection({
  draft,
  onChange,
  canSelector,
  canTolerations,
}: {
  draft: Pick<OverrideDraft, 'nodeSelector' | 'tolerations'>;
  onChange: OverrideChange;
  canSelector: boolean;
  canTolerations: boolean;
}) {
  const { t } = useTranslation();
  // Said on the half that is closed, when the other one is open.
  const locked = (can: boolean) =>
    !can &&
    (canSelector || canTolerations) && (
      <>
        <LockMark /> {t('portal.runtime.locked')}
      </>
    );
  const patch = (index: number, change: Partial<Toleration>) =>
    onChange((d) => ({
      tolerations: d.tolerations.map((tol, i) => (i === index ? { ...tol, ...change } : tol)),
    }));

  return (
    <div className="space-y-4">
      <FieldGroup label={t('portal.runtime.nodeSelector')} hint={locked(canSelector)}>
        <KeyValueEditor
          value={draft.nodeSelector}
          onChange={(nodeSelector) => onChange({ nodeSelector })}
          disabled={!canSelector}
          keyPlaceholder={t('portal.runtime.selectorKey')}
          valuePlaceholder={t('portal.runtime.selectorValue')}
          addLabel={t('portal.runtime.addSelector')}
        />
      </FieldGroup>

      <FieldGroup label={t('portal.runtime.tolerations')} hint={locked(canTolerations)}>
        <div className="space-y-2">
          {draft.tolerations.map((tol, i) => (
            // Narrow: the key, the operator and ✕, then the value and the effect.
            <div
              key={i}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-1 max-sm:pb-2 sm:flex"
            >
              <input
                className={`sm:w-1/4 ${rowInput}`}
                aria-label={t('portal.runtime.tolKey')}
                placeholder={t('portal.runtime.tolKey')}
                value={tol.key ?? ''}
                disabled={!canTolerations}
                onChange={(e) => patch(i, { key: e.target.value || undefined })}
              />
              <select
                className="field-sm px-1 sm:w-auto"
                aria-label={t('portal.runtime.tolOperator')}
                value={tol.operator ?? 'Equal'}
                disabled={!canTolerations}
                onChange={(e) => patch(i, { operator: e.target.value })}
              >
                {TOLERATION_OPERATORS.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>
              <input
                className={`sm:w-1/5 ${rowInput}`}
                aria-label={t('portal.runtime.tolValue')}
                placeholder={t('portal.runtime.tolValue')}
                value={tol.value ?? ''}
                disabled={!canTolerations || tol.operator === 'Exists'}
                onChange={(e) => patch(i, { value: e.target.value || undefined })}
              />
              <select
                className="field-sm px-1 sm:w-auto"
                aria-label={t('portal.runtime.tolEffect')}
                value={tol.effect ?? ''}
                disabled={!canTolerations}
                onChange={(e) => patch(i, { effect: e.target.value || undefined })}
              >
                {TOLERATION_EFFECTS.map((effect) => (
                  <option key={effect} value={effect}>
                    {effect === '' ? t('portal.runtime.tolAnyEffect') : effect}
                  </option>
                ))}
              </select>
              {canTolerations && (
                <button
                  type="button"
                  onClick={() =>
                    onChange((d) => ({ tolerations: d.tolerations.filter((_, j) => j !== i) }))
                  }
                  className={`max-sm:col-start-3 max-sm:row-start-1 ${removeButton}`}
                  aria-label={t('app.delete')}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
          {canTolerations && (
            <button
              type="button"
              onClick={() =>
                onChange((d) => ({ tolerations: [...d.tolerations, { operator: 'Equal' }] }))
              }
              className={addButton}
            >
              + {t('portal.runtime.addToleration')}
            </button>
          )}
        </div>
      </FieldGroup>
    </div>
  );
}
