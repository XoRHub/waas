import { useState, type FormEvent } from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DialogActions } from '@/components/DialogActions';
import { FormLock, FormPanel } from '@/components/FormPage';
import { GroupsPicker } from '@/components/GroupsPicker';
import { RightsPanel } from '@/components/RightsPanel';
import { Beside } from '@/components/StepPanels';
import { useCreateUser, useEffectivePolicy, useUpdateUser, useUser } from '@/hooks/useApi';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { useSlideTo } from '@/hooks/useSlideTo';
import { said } from '@/lib/yamlShape';
import { useAuthStore } from '@/stores/authStore';
import type { User } from '@/types';
import { ItemStatus, isGone, itemPath, useItemName, useOpened } from './itemPage';
import { Field } from '@/components/fields';
import { nameOf } from './UsersPage';

const LIST = '/admin/users';

/** The page of an account, by its id; without one, where one is created. */
export const userPath = itemPath(LIST);

/** Where a stored account is edited. */
export const userEditPath = (id: string) => `${LIST}/${encodeURIComponent(id)}/edit`;

/** What `userEditPath` is opened with from the page of the account: leaving
 * the form leads back there, not to the list. */
export const FROM_PAGE = { fromPage: true };

/** The form of an account, new (no id in the address) or stored. */
export function UserPage() {
  const id = useItemName();
  return <UserOf key={id ?? ''} id={id} />;
}

function UserOf({ id }: { id?: string }) {
  const { t } = useTranslation();
  const slideTo = useSlideTo();
  const user = useUser(id);
  const { opened, locked, fresh } = useOpened(user, user.data?.data);
  const gone = isGone(user);
  const { state } = useLocation() as { state: typeof FROM_PAGE | null };
  const fromPage = id !== undefined && state?.fromPage === true;
  const back = fromPage ? t('admin.usersPage.account') : t('admin.users');
  const toList = () => slideTo(fromPage ? userPath(id) : LIST);

  return (
    <FormLock locked={locked}>
      {id !== undefined && !opened ? (
        <ItemStatus
          back={back}
          onBack={toList}
          name={t('admin.usersPage.account')}
          list={user}
          fresh={fresh || gone}
          notFound={t('admin.usersPage.notFound')}
        />
      ) : (
        <UserEditor user={opened} back={back} onClose={toList} />
      )}
    </FormLock>
  );
}

/** What the form holds: a new account sends the first three, a stored one
 * the activation. */
const start = (user?: User) => ({
  username: '',
  email: '',
  password: '',
  role: user?.role ?? 'user',
  active: user?.active ?? true,
  groups: user?.groups ?? [],
});

/**
 * The account create/edit form, as the panel of its page. A stored account
 * shows beside it the policy its saved groups resolve to, as the server
 * evaluates it.
 */
function UserEditor({
  user,
  back,
  onClose,
}: {
  user?: User;
  /** The name of where `onClose` leads. */
  back: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string>) =>
    t(`admin.usersPage.${key}`, params ?? {});
  const me = useAuthStore((s) => s.user);
  const create = useCreateUser();
  const update = useUpdateUser();
  const [initial] = useState(() => start(user));
  const [input, setInput] = useState(initial);
  const set = (patch: Partial<typeof input>) => setInput((prev) => ({ ...prev, ...patch }));
  const report = useEffectivePolicy(user?.id ?? null).data?.data;

  const changed = said(input) !== said(initial);
  const guard = useLeaveGuard({ changed, lostOnReload: changed, title: tp('leaveTitle') });
  const saving = user ? update : create;
  const done = {
    onSuccess: () => {
      guard.release();
      onClose();
    },
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const { username, email, password, role, active, groups } = input;
    if (!user) {
      create.mutate(
        { username, email, password, role, groups: groups.length > 0 ? groups : undefined },
        done,
      );
      return;
    }
    update.mutate(
      {
        id: user.id,
        input: {
          // The server writes each of these as sent: left out unchanged,
          // they never undo what another admin, or a sign-in, just set.
          ...(role !== initial.role && { role }),
          ...(active !== initial.active && { active }),
          // The complete list (state, not a diff).
          ...(said(groups) !== said(initial.groups) && { groups }),
        },
      },
      done,
    );
  };

  // The server revokes the tokens of an account demoted or deactivated:
  // done to one's own, it ends this session.
  const signsOut =
    user?.id === me?.id && (input.role !== initial.role || (initial.active && !input.active));

  const aside = report && (
    <div className="flex flex-col gap-3">
      <RightsPanel
        title={
          report.effective
            ? tp('appliedPolicy', { name: report.effective.name })
            : tp('noPolicyTitle')
        }
        rights={report.evaluated.map((policy) => ({
          label: [
            tp(policy.selected ? 'policyApplies' : policy.matched ? 'policyAlso' : 'policyNot', {
              name: policy.name,
            }),
            tp('policyPriority', { priority: String(policy.priority) }),
            policy.via &&
              (policy.via === '*' ? tp('policyEveryone') : tp('policyVia', { via: policy.via })),
          ]
            .filter(Boolean)
            .join(' · '),
          on: policy.matched,
          // The label says it: a policy is not a right granted or refused.
          said: '',
        }))}
        note={tp(report.effective ? 'policyNote' : 'noPolicyNote')}
      />
      {!!report.warnings?.length && (
        <ul role="status" className="rounded-control bg-wait-bg px-3 py-2 text-sm text-wait-fg">
          {report.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <>
      <FormPanel
        back={back}
        onBack={onClose}
        title={user ? nameOf(user) : tp('new')}
        onSubmit={onSubmit}
        footer={
          <DialogActions
            error={saving.error?.message}
            onCancel={onClose}
            label={t(user ? 'app.save' : 'app.create')}
            // A stored account with nothing changed has nothing to save.
            disabled={saving.isPending || (!!user && !changed)}
            changed={changed}
          />
        }
      >
        <div className="pb-8">
          <Beside aside={aside}>
            <div className="flex flex-col gap-4">
              {!user && (
                <>
                  <Field label={tp('username')}>
                    <input
                      className="field max-w-sm"
                      value={input.username}
                      onChange={(e) => set({ username: e.target.value })}
                      autoComplete="off"
                      required
                    />
                  </Field>
                  <Field label={tp('email')}>
                    <input
                      type="email"
                      className="field max-w-sm"
                      value={input.email}
                      onChange={(e) => set({ email: e.target.value })}
                      autoComplete="off"
                    />
                  </Field>
                  <Field label={tp('password')} hint={tp('passwordHint')}>
                    <input
                      type="password"
                      className="field max-w-sm"
                      value={input.password}
                      onChange={(e) => set({ password: e.target.value })}
                      autoComplete="new-password"
                      required
                    />
                  </Field>
                </>
              )}
              {/* Whether admin groups are configured is not known here. */}
              <Field label={tp('role')} hint={user?.sso ? tp('roleSsoHint') : undefined}>
                <select
                  className="field max-w-sm"
                  value={input.role}
                  onChange={(e) => set({ role: e.target.value as User['role'] })}
                >
                  <option value="user">{tp('roleUser')}</option>
                  <option value="admin">{tp('roleAdmin')}</option>
                </select>
              </Field>
              {user && (
                <>
                  <Field label={tp('active')} hint={tp('activeHint')}>
                    <input
                      type="checkbox"
                      role="switch"
                      className="switch justify-self-start"
                      checked={input.active}
                      onChange={(e) => set({ active: e.target.checked })}
                    />
                  </Field>
                  {signsOut && (
                    <p
                      role="status"
                      className="rounded-control bg-wait-bg px-3 py-2 text-sm text-wait-fg"
                    >
                      {tp('signsOut')}
                    </p>
                  )}
                </>
              )}
              <GroupsPicker
                value={input.groups}
                onChange={(groups) => set({ groups })}
                hint={tp(!user ? 'createGroupsHint' : user.sso ? 'groupsSsoHint' : 'groupsHint')}
              />
            </div>
          </Beside>
        </div>
      </FormPanel>
      {guard.dialog}
    </>
  );
}
