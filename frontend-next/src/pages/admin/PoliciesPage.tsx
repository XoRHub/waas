import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import {
  useAdminPolicies,
  useAdminUsage,
  useDeletePolicy,
  useOverrideFields,
  useUpsertPolicy,
} from '@/hooks/useApi';
import type { YamlIssue } from '@/components/YamlEditor';
import { parseCpu, parseMemory } from '@/lib/quantity';
import type { PolicyModel } from '@/types';
import { GovernanceEditor } from './GovernanceEditor';
import { AdminPanel } from './shared';

// Policies are edited as YAML — the shape is exactly the PUT /admin/policies
// payload — which keeps this page honest with the API instead of hiding
// fields behind a partial form.
export function PoliciesPage() {
  const { t } = useTranslation();
  const policies = useAdminPolicies();
  const upsert = useUpsertPolicy();
  const remove = useDeletePolicy();
  const overrideFields = useOverrideFields();
  const [editing, setEditing] = useState<PolicyModel | 'new' | null>(null);
  const validate = useMemo(
    () => makeValidatePolicy(overrideFields.data?.data.map((f) => f.name)),
    [overrideFields.data],
  );

  return (
    <AdminPanel
      title={t('admin.policies')}
      intro={t('admin.policiesPage.intro')}
      action={
        <button type="button" onClick={() => setEditing('new')} className="btn-outline py-2">
          <span aria-hidden="true">+ </span>
          {t('governance.newPolicy')}
        </button>
      }
    >
      {policies.isPending && <p className="text-muted">{t('app.loading')}</p>}
      {policies.isError && <p className="text-danger">{t('app.error')}</p>}
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {policies.isSuccess &&
          policies.data.data
            .slice()
            .sort((a, b) => b.priority - a.priority)
            .map((pol) => (
              <div key={pol.name} className="panel border border-line p-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-medium text-ink">{pol.name}</h2>
                  <span className="text-xs text-muted">
                    {t('governance.priority')} {pol.priority}
                  </span>
                </div>
                <dl className="mt-2 space-y-1 text-xs text-muted">
                  <div>
                    <dt className="inline font-medium">{t('governance.subjects')}: </dt>
                    <dd className="inline">
                      {pol.subjects?.map((s) => `${s.kind}:${s.name}`).join(', ') ||
                        t('governance.everyone')}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline font-medium">{t('governance.maxWorkspaces')}: </dt>
                    <dd className="inline">{pol.limits.maxWorkspaces ?? '∞'}</dd>
                  </div>
                  <div>
                    <dt className="inline font-medium">{t('governance.images')}: </dt>
                    <dd className="inline">
                      {pol.images?.join(', ') || t('governance.allCatalog')}
                    </dd>
                  </div>
                  {pol.limits.perWorkspace?.sidecars && (
                    <div>
                      <dt className="inline font-medium">{t('governance.sidecarsCap')}: </dt>
                      <dd className="inline">
                        {Object.entries(pol.limits.perWorkspace.sidecars)
                          .map(([k, v]) => `${k}=${v}`)
                          .join(', ')}
                      </dd>
                    </div>
                  )}
                  {pol.limits.defaults && (
                    <div>
                      <dt className="inline font-medium">{t('governance.defaults')}: </dt>
                      <dd className="inline">
                        {Object.entries(pol.limits.defaults)
                          .map(([k, v]) => `${k}=${v}`)
                          .join(', ')}
                      </dd>
                    </div>
                  )}
                </dl>
                <div className="mt-3 flex gap-2">
                  <button onClick={() => setEditing(pol)} className="btn-outline py-1 text-xs">
                    {t('app.edit')}
                  </button>
                  <button
                    onClick={() => {
                      if (window.confirm(t('governance.deletePolicyConfirm'))) {
                        remove.mutate(pol.name);
                      }
                    }}
                    disabled={remove.isPending}
                    className="btn-danger py-1 text-xs"
                  >
                    {t('app.delete')}
                  </button>
                </div>
              </div>
            ))}
      </div>
      {editing && (
        <GovernanceEditor
          kind="workspacepolicy"
          title={t('governance.editPolicy')}
          name={editing === 'new' ? '' : editing.name}
          isNew={editing === 'new'}
          body={editing === 'new' ? undefined : policyBody(editing)}
          validate={validate}
          fieldToggles={overrideFields.data?.data}
          onSave={(name, body) =>
            upsert.mutate({ name, body }, { onSuccess: () => setEditing(null) })
          }
          pending={upsert.isPending}
          error={upsert.error?.message}
          onClose={() => setEditing(null)}
        />
      )}
      <UsageSection />
      <p className="mt-6 text-xs text-muted">{t('governance.gitopsNote')}</p>
    </AdminPanel>
  );
}

function policyBody(pol: PolicyModel): Record<string, unknown> {
  const { name: _n, ...body } = pol;
  void _n;
  return body;
}

const msg = (key: string, params: Record<string, string> = {}) =>
  i18n.t(`governance.validation.${key}`, params);

// Semantic checks over the parsed YAML: field-level messages the API
// would reject anyway, surfaced before submit with readable wording.
// The known override fields come from GET /meta/override-fields (the
// server's single registry) — this page carries NO copy of the list, so
// it can never drift from what the server accepts again. While the list
// is still loading, the membership check is skipped: the server remains
// the barrier, this is only comfort.
function makeValidatePolicy(knownFields: string[] | undefined) {
  return (value: unknown): YamlIssue[] => validatePolicy(value, knownFields);
}

function validatePolicy(value: unknown, knownFields?: string[]): YamlIssue[] {
  const issues: YamlIssue[] = [];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [{ line: 0, message: msg('policyMustBeMapping') }];
  }
  const pol = value as Record<string, unknown>;
  if (pol.priority !== undefined && typeof pol.priority !== 'number') {
    issues.push({ line: 0, message: msg('priorityMustBeNumber') });
  }
  if (pol.subjects !== undefined) {
    if (!Array.isArray(pol.subjects)) {
      issues.push({ line: 0, message: msg('subjectsMustBeList') });
    } else {
      for (const s of pol.subjects as Record<string, unknown>[]) {
        if (s?.kind !== 'User' && s?.kind !== 'Group') {
          issues.push({
            line: 0,
            message: msg('subjectKind', { kind: String(s?.kind) }),
          });
        }
      }
    }
  }
  const overrides = pol.overrides as Record<string, unknown> | undefined;
  if (overrides?.allowedFields !== undefined) {
    const fields = overrides.allowedFields;
    if (!Array.isArray(fields)) {
      issues.push({ line: 0, message: msg('allowedFieldsMustBeList') });
    } else if (knownFields !== undefined) {
      for (const f of fields) {
        if (!knownFields.includes(String(f))) {
          issues.push({
            line: 0,
            message: msg('unknownField', { name: String(f), known: knownFields.join(', ') }),
          });
        }
      }
    }
  }
  if (pol.remoteWorkspaces !== undefined && typeof pol.remoteWorkspaces !== 'boolean') {
    issues.push({ line: 0, message: msg('mustBeBoolean', { field: 'remoteWorkspaces' }) });
  }
  for (const [block, dirs] of [
    ['fileTransfer', ['upload', 'download']],
    ['audio', ['playback', 'microphone']],
  ] as const) {
    const grants = pol[block] as Record<string, unknown> | undefined | null;
    for (const dir of dirs) {
      if (grants?.[dir] !== undefined && typeof grants[dir] !== 'boolean') {
        issues.push({ line: 0, message: msg('mustBeBoolean', { field: `${block}.${dir}` }) });
      }
    }
  }
  // Mirrors the CRD Minimum and Maximum (Xvnc reads the size into an int);
  // the scaffold's empty key parses as null: no limit.
  for (const field of ['maxCopyBytes', 'maxPasteBytes']) {
    const max = (pol.clipboard as Record<string, unknown> | undefined | null)?.[field];
    if (
      max != null &&
      !(Number.isInteger(max) && (max as number) >= 1 && (max as number) <= 2147483647)
    ) {
      issues.push({
        line: 0,
        message: msg('clipboardBytes', { field: `clipboard.${field}` }),
      });
    }
  }
  // Mirrors the CRD Minimum; the scaffold's empty key parses as null.
  const maxUpload = (pol.fileTransfer as Record<string, unknown> | undefined | null)
    ?.maxUploadBytes;
  if (maxUpload != null && !(Number.isInteger(maxUpload) && (maxUpload as number) >= 1024)) {
    issues.push({
      line: 0,
      message: msg('maxUploadBytes'),
    });
  }
  // limits.perWorkspace.sidecars: {cpu, memory}, each optional. The API
  // takes quantities as strings: an unquoted `cpu: 1` would be a number.
  const limits = pol.limits as Record<string, unknown> | undefined | null;
  const sidecars = (limits?.perWorkspace as Record<string, unknown> | undefined | null)?.sidecars;
  if (sidecars != null) {
    const field = 'limits.perWorkspace.sidecars';
    if (typeof sidecars !== 'object' || Array.isArray(sidecars)) {
      issues.push({ line: 0, message: msg('sidecarsMustBeMapping', { field }) });
    } else {
      for (const [key, qty] of Object.entries(sidecars)) {
        if (key !== 'cpu' && key !== 'memory') {
          issues.push({ line: 0, message: msg('sidecarsUnknownKey', { field, key }) });
        } else if (typeof qty === 'string' && qty.trim().startsWith('-')) {
          // A negative bound would deny every template; 0 is the way to forbid sidecars.
          issues.push({ line: 0, message: msg('mustNotBeNegative', { field: `${field}.${key}` }) });
        } else if (
          typeof qty !== 'string' ||
          qty.trim() === '' ||
          Number.isNaN(key === 'cpu' ? parseCpu(qty) : parseMemory(qty))
        ) {
          issues.push({
            line: 0,
            message: msg('mustBeQuantity', {
              field: `${field}.${key}`,
              example: key === 'cpu' ? '"500m"' : '256Mi',
            }),
          });
        }
      }
    }
  }
  // The scaffold's empty `watermark:` parses as null — that is "none".
  if (pol.watermark != null && typeof pol.watermark !== 'string') {
    issues.push({ line: 0, message: msg('watermarkMustBeText') });
  } else if (typeof pol.watermark === 'string') {
    // Mirrors the CRD markers (kasmcfg.ValidateWatermark): KasmVNC's
    // vncserver expands ${NAME} and single-quotes the text unescaped.
    if ([...pol.watermark].length > 200) {
      issues.push({ line: 0, message: msg('watermarkTooLong') });
    }
    if (/['$\x00-\x1f\x7f]/.test(pol.watermark)) {
      issues.push({
        line: 0,
        message: msg('watermarkCharacters'),
      });
    }
  }
  return issues;
}

function UsageSection() {
  const { t } = useTranslation();
  const usage = useAdminUsage();

  return (
    <section className="mt-10">
      <h2 className="mb-3 text-lg font-semibold text-ink">{t('governance.usage')}</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line text-muted">
            <tr>
              <th className="px-4 py-3">{t('governance.user')}</th>
              <th className="px-4 py-3">{t('governance.groups')}</th>
              <th className="px-4 py-3">{t('governance.policy')}</th>
              <th className="px-4 py-3">{t('governance.workspaces')}</th>
              <th className="px-4 py-3">CPU</th>
              <th className="px-4 py-3">RAM</th>
              <th className="px-4 py-3">{t('governance.storage')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {usage.isSuccess &&
              usage.data.data.map((row) => (
                <tr key={row.userId} className="text-ink">
                  <td className="px-4 py-3">{row.username || row.userId}</td>
                  <td className="px-4 py-3 text-xs">{row.groups?.join(', ') || '—'}</td>
                  <td className="px-4 py-3">{row.policy || '—'}</td>
                  <td className="px-4 py-3">{row.workspaces}</td>
                  <td className="px-4 py-3">{row.used?.cpu ?? '—'}</td>
                  <td className="px-4 py-3">{row.used?.memory ?? '—'}</td>
                  <td className="px-4 py-3">{row.used?.storage ?? '—'}</td>
                </tr>
              ))}
          </tbody>
        </table>
        {usage.isSuccess && usage.data.data.length === 0 && (
          <p className="p-4 text-sm text-muted">{t('governance.noUsage')}</p>
        )}
      </div>
    </section>
  );
}
