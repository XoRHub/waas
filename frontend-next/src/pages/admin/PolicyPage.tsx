import { useTranslation } from 'react-i18next';
import { FormLock } from '@/components/FormPage';
import { said } from '@/lib/yamlShape';
import { useAdminPolicies } from '@/hooks/useApi';
import { useLatch } from '@/hooks/useLatch';
import { useSlideTo } from '@/hooks/useSlideTo';
import { ItemStatus, itemPath, useItemName, useOpenedItem } from './itemPage';
import { PolicyEditor } from './policies/PolicyEditor';
import { cleanPolicy, type PolicyInput } from './policies/policyYaml';

const LIST = '/admin/policies';

/** Where a policy is edited. */
export const policyPath = itemPath(LIST);

// A group policy by the convention of priorities, and closed: no override
// until one is ticked. The rest is left out, with what that means.
const EMPTY: PolicyInput = { name: '', priority: 100, overrides: { allowedFields: [] } };

/** The page of a policy, new (no name in the address) or stored. */
export function PolicyPage() {
  const name = useItemName();
  return <PolicyOf key={name ?? ''} name={name} />;
}

function PolicyOf({ name }: { name?: string }) {
  const { t } = useTranslation();
  const slideTo = useSlideTo();
  const policies = useAdminPolicies();
  const { opened, locked, fresh } = useOpenedItem(policies, name);
  // The save is a PUT: creating over an unread list could replace a policy.
  // Latched: a later failed read must not close the form.
  const listed = useLatch(fresh);
  const missing = name === undefined ? !listed && !policies.isSuccess : !opened;
  const toList = () => slideTo(LIST);

  // The list read again: someone else may have saved it since.
  const stored = policies.data?.data.find((policy) => policy.name === opened?.name);
  return (
    <FormLock locked={name === undefined ? !listed && !missing : locked} blank={name === undefined}>
      {missing ? (
        <ItemStatus
          back={t('admin.policies')}
          onBack={toList}
          name={name ?? t('governance.newPolicy')}
          list={policies}
          fresh={fresh}
          notFound={t('admin.policiesPage.notFound')}
        />
      ) : (
        <PolicyEditor
          changedMeanwhile={
            !!opened && !!stored && said(cleanPolicy(stored)) !== said(cleanPolicy(opened))
          }
          isNew={!opened}
          initial={opened ?? EMPTY}
          others={(policies.data?.data ?? []).filter((policy) => policy.name !== opened?.name)}
          onClose={toList}
        />
      )}
    </FormLock>
  );
}
