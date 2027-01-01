import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { canMorph } from '@/lib/openWorkspace';
import { said } from '@/lib/yamlShape';
import { useAdminPolicies } from '@/hooks/useApi';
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
  const navigate = useNavigate();
  const policies = useAdminPolicies();
  const { opened, fresh } = useOpenedItem(policies, name);
  // The save is a PUT: creating over an unread list could replace a policy.
  // Latched: a later failed read must not close the form.
  const [listed, setListed] = useState(false);
  if (fresh && !listed) setListed(true);
  const toList = () => void navigate(LIST, { viewTransition: canMorph() });

  if (name === undefined ? !listed : !opened)
    return (
      <ItemStatus
        back={t('admin.policies')}
        onBack={toList}
        name={name ?? t('governance.newPolicy')}
        list={policies}
        fresh={fresh}
        notFound={t('admin.policiesPage.notFound')}
      />
    );
  // The list read again: someone else may have saved it since.
  const stored = policies.data?.data.find((policy) => policy.name === opened?.name);
  return (
    <PolicyEditor
      changedMeanwhile={
        !!opened && !!stored && said(cleanPolicy(stored)) !== said(cleanPolicy(opened))
      }
      isNew={!opened}
      initial={opened ?? EMPTY}
      others={(policies.data?.data ?? []).filter((policy) => policy.name !== opened?.name)}
      onClose={toList}
    />
  );
}
