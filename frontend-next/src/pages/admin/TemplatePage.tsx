import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { FormPanel, FormStatus } from '@/components/FormPage';
import { useTemplates, type TemplateInput } from '@/hooks/useApi';
import type { WorkspaceTemplate } from '@/types';
import { TemplateEditor } from './templates/TemplateEditor';

const LIST = '/admin/templates';
const NEW = `${LIST}/new`;

/**
 * Where a template is edited. "new" is a name the server accepts, and the
 * address of the creation: a template so named says in the query that it
 * exists.
 */
export const templatePath = (name?: string) =>
  name === undefined
    ? NEW
    : name === 'new'
      ? `${NEW}?existing`
      : `${LIST}/${encodeURIComponent(name)}`;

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
  const params = useParams();
  const [search] = useSearchParams();
  const name = params.name ?? (search.has('existing') ? 'new' : undefined);
  return <TemplateOf key={name ?? ''} name={name} />;
}

function TemplateOf({ name }: { name?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const templates = useTemplates();
  // A save sends the whole template back: not one cached before the page
  // opened.
  const fresh = templates.isSuccess && templates.isFetchedAfterMount;
  const found = templates.data?.data.find((tpl) => tpl.name === name);
  // The form keeps the template it opened on, whatever the list becomes: read
  // again, it must not write over what is being typed, nor close the form.
  const [opened, setOpened] = useState<WorkspaceTemplate>();
  if (!opened && fresh && found) setOpened(found);

  // What the server said of a save is shown by the list; back from there
  // must not reopen what was just saved.
  const toList = (warnings?: string[]) =>
    navigate(LIST, warnings ? { replace: true, state: { warnings } } : undefined);

  if (name !== undefined && !opened)
    return (
      <FormPanel back={t('admin.templates')} onBack={() => toList()} title={name}>
        <FormStatus
          pending={!fresh}
          error={!fresh && templates.isError && t('app.error')}
          notFound={t('admin.templatesPage.notFound')}
          onRetry={() => void templates.refetch()}
        />
      </FormPanel>
    );
  return (
    <TemplateEditor
      isNew={!opened}
      initial={opened ? toInput(opened) : EMPTY}
      overhead={opened?.sidecarOverhead}
      onClose={toList}
    />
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
