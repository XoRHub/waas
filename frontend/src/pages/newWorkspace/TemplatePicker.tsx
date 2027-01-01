import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppIcon } from '@/components/ImageOptionCard';
import { fuzzyFilter } from '@/lib/fuzzy';
import { showSizing } from '@/lib/quantity';
import { templateSizing } from '@/lib/sizing';
import { templateIcon } from '@/lib/templates';
import { protocolLabel } from '@/lib/viewers/registry';
import type { CatalogImage, WorkspaceTemplate } from '@/types';

/** The templates as cards, one radio each, searched by name. */
export function TemplatePicker({
  templates,
  catalog,
  value,
  onChange,
}: {
  templates: WorkspaceTemplate[];
  catalog: CatalogImage[] | undefined;
  value: WorkspaceTemplate | undefined;
  onChange: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const shown = fuzzyFilter(templates, query, (tpl) => tpl.displayName);

  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{t('portal.template')}</legend>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <input
          type="search"
          className="field max-w-85"
          aria-label={t('portal.create.search')}
          placeholder={t('portal.create.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          // Not the form's Continue.
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        />
        <p className="text-sm text-muted">
          <span role="status">{t('portal.create.count', { count: shown.length })}</span>
          {value && !shown.includes(value) && (
            <span className="ml-3 font-semibold text-ink">
              {t('portal.create.selected', { name: value.displayName })}
            </span>
          )}
        </p>
      </div>
      {/* The padding holds the outline of a card, which the scroll would cut. */}
      <div className="-mx-1 mt-1.5 grid max-h-96 grid-cols-1 gap-2 overflow-y-auto p-1 sm:grid-cols-2">
        {shown.map((tpl) => (
          <label
            key={tpl.name}
            title={tpl.description}
            className="relative flex cursor-pointer gap-3 rounded-control border border-line-strong bg-surface p-3 hover:bg-soft has-checked:border-ink has-checked:ring-1 has-checked:ring-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
          >
            <input
              type="radio"
              name="template"
              className="sr-only"
              required={!value}
              checked={tpl === value}
              onChange={() => onChange(tpl.name)}
            />
            <AppIcon icon={templateIcon(tpl, catalog)} os={tpl.os} size={32} />
            <span className="min-w-0 flex-1 text-sm text-muted">
              <span className="block truncate text-[15px] font-bold text-ink">
                {tpl.displayName}
              </span>
              {tpl.description && <span className="block truncate">{tpl.description}</span>}
              <span className="block truncate">
                {[
                  showSizing(templateSizing(tpl)),
                  tpl.os,
                  tpl.protocols?.map((p) => protocolLabel(p.name)).join('/'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
