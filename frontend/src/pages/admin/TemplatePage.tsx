import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { FormLock } from '@/components/FormPage';
import { useTemplates, type TemplateInput } from '@/hooks/useApi';
import { useSlideTo } from '@/hooks/useSlideTo';
import type { WorkspaceTemplate } from '@/types';
import { ItemStatus, itemPath, useItemName, useOpenedItem, versionOf } from './itemPage';
import { TemplateEditor } from './templates/TemplateEditor';

const LIST = '/admin/templates';

/** Where a template is edited. */
export const templatePath = itemPath(LIST);

/** The creation page, started from an image a catalog lists. */
export const templateFromImagePath = (catalog: string, image: string) =>
  `${templatePath()}?${new URLSearchParams({ catalog, image })}`;

const EMPTY: TemplateInput = {
  name: '',
  displayName: '',
  description: '',
  os: 'linux',
  image: '',
  homeVolume: { volumeClaimTemplate: { spec: { resources: { requests: { storage: '10Gi' } } } } },
  // No protocol: none is derived from the OS, and what a new template
  // serves follows the image the admin picks.
};

/** The page of a template, new (no name in the address) or stored. */
export function TemplatePage() {
  const name = useItemName();
  return <TemplateOf key={name ?? ''} name={name} />;
}

function TemplateOf({ name }: { name?: string }) {
  const { t } = useTranslation();
  const slideTo = useSlideTo();
  const templates = useTemplates();
  const { opened, locked, fresh } = useOpenedItem(templates, name);
  const [search] = useSearchParams();
  const catalog = search.get('catalog');
  const image = search.get('image');

  // What the server said of a save is shown by the list; back from there
  // must not reopen what was just saved.
  const toList = (warnings?: string[]) =>
    slideTo(LIST, warnings && { replace: true, state: { warnings } });

  return (
    <FormLock locked={locked}>
      {name !== undefined && !opened ? (
        <ItemStatus
          back={t('admin.templates')}
          onBack={() => toList()}
          name={name}
          list={templates}
          fresh={fresh}
          notFound={t('admin.templatesPage.notFound')}
        />
      ) : (
        <TemplateEditor
          isNew={!opened}
          initial={opened ? toInput(opened) : EMPTY}
          version={versionOf(opened)}
          picked={!opened && catalog && image ? { catalog, image } : undefined}
          overhead={opened?.sidecarOverhead}
          onClose={toList}
        />
      )}
    </FormLock>
  );
}

// toInput rebuilds the full edit payload from the API projection, so
// editing round-trips every CR facet the form exposes.
function toInput(tpl: WorkspaceTemplate): TemplateInput {
  return {
    name: tpl.name,
    displayName: tpl.displayName,
    description: tpl.description ?? '',
    logo: tpl.logo ?? '',
    allowedGroups: tpl.allowedGroups,
    os: tpl.os,
    image: tpl.image,
    requests: tpl.requests,
    limits: tpl.limits,
    env: tpl.env,
    workload: tpl.workloadSpec,
    protocols: (tpl.protocols ?? []).map((p) => ({
      name: p.name,
      // Required on the CR (minimum 1): no default to fill in.
      port: p.port ?? 0,
      default: p.default,
      params: p.params,
      // The RAW list (cat: selectors intact) — the editor edits the
      // configuration itself, not the resolved expansion.
      userParams: p.userParams,
      credentialsSecretRef: p.credentialsSecretRef,
      exposeAudioPort: p.exposeAudioPort,
      config: p.config,
      options: p.options,
      agent: p.agent,
    })),
    overrides:
      tpl.allowedOverrides || tpl.overridesOwner
        ? { allowedFields: tpl.allowedOverrides, owner: tpl.overridesOwner }
        : undefined,
    schedule: tpl.schedule,
    placement: tpl.placement,
    homeVolume: tpl.homeVolume,
    imageProfile: tpl.imageProfile,
  };
}
