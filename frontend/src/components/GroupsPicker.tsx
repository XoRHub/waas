import { useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useKnownGroups } from '@/hooks/useApi';

/** Toggle a group in/out of the selection (pure, tested). */
export function toggleGroup(groups: string[], g: string): string[] {
  return groups.includes(g) ? groups.filter((x) => x !== g) : [...groups, g];
}

/** Add a custom group (trimmed, deduplicated; pure, tested). */
export function addGroup(groups: string[], raw: string): string[] {
  const g = raw.trim();
  if (!g || groups.includes(g)) return groups;
  return [...groups, g];
}

/**
 * The ONE groups selector, shared by the user create and edit dialogs
 * (they diverged: edit had regressed to a comma-separated text field).
 * Controlled component: chips for the current selection (click removes),
 * suggestions from the known groups (policy subjects ∪ users' groups),
 * free-text entry for new groups.
 */
export function GroupsPicker({
  value,
  onChange,
  hint,
}: {
  value: string[];
  onChange: (groups: string[]) => void;
  hint?: string;
}) {
  const { t } = useTranslation();
  const knownGroups = useKnownGroups();
  const [newGroup, setNewGroup] = useState('');

  const suggestions = (knownGroups.data?.data ?? []).filter((g) => !value.includes(g));

  const submitNew = () => {
    onChange(addGroup(value, newGroup));
    setNewGroup('');
  };
  // A click on a button of the picker leaves the input focused: the blur
  // would add the draft and move the button from under the pointer.
  const keepFocus = (event: MouseEvent) => event.preventDefault();

  return (
    <div>
      <span className="text-label text-muted">{t('admin.usersPage.groups')}</span>
      {value.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {value.map((g) => (
            <button
              key={g}
              type="button"
              onMouseDown={keepFocus}
              onClick={() => onChange(toggleGroup(value, g))}
              className="focus-ring chip bg-tint text-on-tint hover:bg-tint/80"
            >
              {g} ✕
            </button>
          ))}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {suggestions.map((g) => (
            <button
              key={g}
              type="button"
              onMouseDown={keepFocus}
              onClick={() => onChange(toggleGroup(value, g))}
              className="focus-ring chip border border-line-strong text-muted hover:bg-soft"
            >
              + {g}
            </button>
          ))}
        </div>
      )}
      <div className="mt-1 flex gap-2">
        <input
          className="field flex-1"
          placeholder={t('admin.usersPage.addGroupPlaceholder')}
          value={newGroup}
          onChange={(e) => setNewGroup(e.target.value)}
          // A group typed and not added would be dropped by the save.
          onBlur={() => newGroup.trim() && submitNew()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submitNew();
            }
          }}
        />
        <button type="button" onMouseDown={keepFocus} onClick={submitNew} className="btn-outline">
          {t('admin.usersPage.addGroup')}
        </button>
      </div>
      {hint && <p className="mt-1 text-hint text-muted">{hint}</p>}
    </div>
  );
}
