import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { CardPreview } from '@/components/CardPreview';
import { DialogActions } from '@/components/DialogActions';
import { FormFooter, FormPage, FormStatus } from '@/components/FormPage';
import { ProtocolParamsForm } from '@/components/ProtocolTabs';
import { ReviewList } from '@/components/ReviewList';
import { OpenedLogo, TargetLogo } from '@/components/SessionCard';
import { StepActions } from '@/components/StepActions';
import { StepPanels } from '@/components/StepPanels';
import { TabbedPanels } from '@/components/TabbedPanels';
import {
  useProtocolMeta,
  useQuota,
  useRemoteWorkspaces,
  useSaveRemoteWorkspace,
} from '@/hooks/useApi';
import { useEvents } from '@/hooks/useEvents';
import { useLatch } from '@/hooks/useLatch';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';
import { useSteps } from '@/hooks/useSteps';
import { sameOverride } from '@/lib/overrides';
import { addProtocolEntry, makeDefaultProtocol, removeProtocolEntry } from '@/lib/protocolList';
import { targetFromRemote } from '@/lib/target';
import { defaultPort, protocolMetaOf } from '@/lib/viewers/registry';
import {
  heldCredentials,
  isSftp,
  NO_CREDENTIALS,
  sentCredentials,
  storedName,
  type CredentialKey,
} from '@/pages/remoteMachine/credentials';
import {
  CredentialsSection,
  type CredentialInputs,
} from '@/pages/remoteMachine/CredentialsSection';
import { FilesSection } from '@/pages/remoteMachine/FilesSection';
import { MachineSection, type Machine } from '@/pages/remoteMachine/MachineSection';
import { ProtocolPanels } from '@/pages/remoteMachine/ProtocolPanels';
import { machineReview, SECTIONS, type Section } from '@/pages/remoteMachine/review';
import { toastSuccess } from '@/stores/toastStore';
import type { RemoteProtocol, RemoteWorkspace, RemoteWorkspaceInput } from '@/types';

/** Registers a machine, or edits the one of the address. */
export function RemoteMachinePage() {
  const { id } = useParams();
  return <RemoteMachine key={id ?? 'new'} id={id} />;
}

function RemoteMachine({ id }: { id?: string }) {
  const { t } = useTranslation();
  useEvents(); // the policy moves while the form is open
  const quota = useQuota();
  const enabled = useRemoteEnabled('remote');
  const remotes = useRemoteWorkspaces(!!id);
  // The form keeps the machine it opens on, and a save sends it all back: not
  // one cached before the page opened.
  const ready = useLatch(!id || (remotes.isSuccess && remotes.isFetchedAfterMount));
  const remote = remotes.data?.data.find((r) => r.id === id);

  const blocked = quota.isPending || !enabled || (id && !remote);
  // Meanwhile the cached one is shown, and the form starts over once read.
  const locked = !blocked && !ready && !remotes.isError;
  const waiting = blocked || (!ready && !locked);
  const rightsUnknown = quota.isError && !quota.data;
  const notLoaded = !quota.isPending && enabled && !ready && remotes.isError;
  const [tries, setTries] = useState(0); // see WorkspaceSettingsOf

  return (
    <FormPage
      key={tries}
      locked={locked}
      tab="remote"
      icon={remote && <OpenedLogo target={targetFromRemote(remote)} size={28} />}
      title={id ? t('remote.edit') : t('remote.add')}
    >
      {waiting ? (
        <FormStatus
          pending={quota.isPending || (enabled && !ready)}
          error={rightsUnknown ? t('app.error') : notLoaded && t('remote.loadError')}
          notFound={enabled ? t('remote.notFound') : t('remote.notAllowed')}
          onRetry={() => {
            setTries(tries + 1);
            void (rightsUnknown ? quota : remotes).refetch();
          }}
        />
      ) : (
        <RemoteMachineForm key={String(locked)} opened={remote} />
      )}
    </FormPage>
  );
}

// The endpoints as a save sends them.
const cleaned = (protocols: RemoteProtocol[]) =>
  protocols.map((p) => {
    const params = Object.fromEntries(Object.entries(p.params ?? {}).filter(([, v]) => v !== ''));
    return { ...p, params: Object.keys(params).length > 0 ? params : undefined };
  });
/** What each section shows of them, to compare. */
const shownIn = (protocols: RemoteProtocol[]) => {
  const byName = (shown: (p: RemoteProtocol) => unknown) =>
    Object.fromEntries(cleaned(protocols).map((p) => [p.name, shown(p)]));
  return {
    // An absent default means no.
    machine: protocols.map((p) => ({ name: p.name, port: p.port, default: !!p.default })),
    files: byName(({ files, sftp }) => ({ files, sftp })),
    settings: byName((p) => p.params),
  };
};

const STEPS = [...SECTIONS, 'check'] as const;

/**
 * The form of a machine: its state and its save. A new one goes through the
 * sections as steps, a stored one shows them as tabs. Credentials are
 * write-only (stored in a Kubernetes Secret server-side, never echoed back)
 * and never leave this component's state but to be saved. The protocols a
 * machine may serve and their ports come from the registry (/meta/protocols).
 */
function RemoteMachineForm({ opened }: { opened?: RemoteWorkspace }) {
  // The list is polled: edits compare with the machine as it was opened.
  const [remote] = useState(opened);
  const { t } = useTranslation();
  const metaData = useProtocolMeta().data?.data;
  const portOf = (name: string) => defaultPort(metaData, name, { remote: true });
  const save = useSaveRemoteWorkspace({ inlineError: true });
  const [openedMachine] = useState<Machine>({
    name: remote?.name ?? '',
    hostname: remote?.hostname ?? '',
    macAddress: remote?.macAddress ?? '',
  });
  const [machine, setMachine] = useState(openedMachine);
  // One endpoint per protocol, same rules as the admin template editor:
  // unique names, one default. Legacy rows are synthesized by the target
  // adapter (single entry). A new machine starts on ssh (editor choice).
  // Until the first edit the list is derived, not stored: a port the
  // registry fills in shows up once it has loaded.
  const [edited, setEdited] = useState<RemoteProtocol[] | null>(null);
  const seed: RemoteProtocol[] = remote
    ? targetFromRemote(remote).protocols.map((p) => ({
        name: p.name,
        port: p.port ?? portOf(p.name),
        default: p.default,
        params: p.params,
        files: p.files,
        sftp: p.sftp,
      }))
    : [{ name: 'ssh', port: portOf('ssh'), default: true }];
  const protocols = edited ?? seed;
  const setProtocols = (update: (prev: RemoteProtocol[]) => RemoteProtocol[]) =>
    setEdited((prev) => update(prev ?? protocols));
  const patchProtocol = (name: string, change: Partial<RemoteProtocol>) =>
    setProtocols((prev) => prev.map((p) => (p.name === name ? { ...p, ...change } : p)));
  const [tab, setTab] = useState(() => protocols[0]?.name ?? '');
  const [typed, setTyped] = useState(NO_CREDENTIALS);

  const names = protocols.map((p) => p.name);
  const ownLogin = (name: string) => !!protocolMetaOf(metaData, name)?.remoteSftpLogin;
  // The server deletes stored secrets once their target moves: every one on
  // another host, the SSH login of the files on another SSH port.
  const sftpPortOf = (list: { name: string; sftp?: { port?: number } }[]) =>
    list.find((p) => ownLogin(p.name))?.sftp?.port || 22;
  const hostMoved =
    !!remote && machine.hostname.trim().toLowerCase() !== remote.hostname.toLowerCase();
  const sftpMoved =
    !!remote &&
    (hostMoved || sftpPortOf(protocols) !== sftpPortOf(targetFromRemote(remote).protocols));
  const stored = remote?.credentialKeys ?? [];
  const keeps = (key: CredentialKey) =>
    stored.includes(storedName(key)) &&
    !(isSftp(key) ? sftpMoved : hostMoved && key !== 'username');
  const credentials = sentCredentials(
    typed,
    protocols.some((p) => p.files && ownLogin(p.name)),
  );
  const held = heldCredentials(credentials, keeps);

  const [now, was] = [shownIn(protocols), shownIn(seed)];
  const typedIn = (sftp: boolean) =>
    Object.entries(typed).some(([key, value]) => value !== '' && isSftp(key) === sftp);
  const changedIn: Record<Section, boolean> = {
    machine: !sameOverride(machine, openedMachine) || !sameOverride(now.machine, was.machine),
    credentials: typedIn(false),
    files: typedIn(true) || !sameOverride(now.files, was.files),
    settings: !sameOverride(now.settings, was.settings),
  };
  const changed = Object.values(changedIn).includes(true);
  const toPortal = useToPortal();
  const guard = useLeaveGuard({
    changed,
    lostOnReload: changed,
    title: t('remote.leaveTitle'),
  });

  // In the address: the section of a stored machine, the step of a new one.
  const [params, setParams] = useSearchParams();
  // Nothing typed survives a reload: it starts over, and the address with it,
  // which would otherwise lead on as soon as the first step is filled in.
  const unset = machine.name === '' || machine.hostname === '';
  const nav = useSteps({ steps: STEPS, unset });
  const astray = !remote && unset && (params.get('step') ?? STEPS[0]) !== STEPS[0];
  useEffect(() => {
    if (astray) setParams({}, { replace: true });
  }, [astray, setParams]);

  // Taken by a save, given back only by its failure: isPending comes a render
  // late, and a saved page is still there for the length of the transition.
  const sent = useRef(false);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!remote && !nav.last) {
      nav.open(STEPS[nav.position + 1]);
      return;
    }
    if (sent.current || (!remote && nav.held())) return;
    sent.current = true;
    const input: RemoteWorkspaceInput = {
      name: machine.name,
      hostname: machine.hostname,
      protocols: cleaned(protocols),
      macAddress: machine.macAddress.trim() || undefined,
      credentials: Object.keys(credentials).length > 0 ? credentials : undefined,
    };
    save.mutate(
      { id: remote?.id, input },
      {
        onSuccess: () => {
          guard.release();
          // Back must not reopen a form ready to add it again.
          toPortal('remote', { replace: true });
          toastSuccess(t(remote ? 'toast.remoteSaved' : 'toast.remoteAdded'));
        },
        onError: () => (sent.current = false),
      },
    );
  };

  const inputs: CredentialInputs = {
    values: typed,
    onChange: (change) => setTyped((prev) => ({ ...prev, ...change })),
    keeps,
  };
  // The protocol shown is the same one in both sections that have tabs.
  const tabs = { protocols, active: tab, onSelect: setTab };
  const content: Record<Section, ReactNode> = {
    machine: (
      <MachineSection
        {...tabs}
        machine={machine}
        onChange={(change) => setMachine((prev) => ({ ...prev, ...change }))}
        onPatch={patchProtocol}
        onMakeDefault={(name) => setProtocols((prev) => makeDefaultProtocol(prev, name))}
        // A pre-lot-4 body the browser still caches has no remoteAllowed.
        addable={(metaData ?? [])
          .filter((p) => (p.remoteAllowed ?? false) && !names.includes(p.name))
          .map((p) => p.name)}
        onAdd={(name) => {
          setProtocols((prev) =>
            addProtocolEntry<RemoteProtocol>(prev, { name, port: portOf(name) }),
          );
          setTab(name);
        }}
        onRemove={(name) => {
          const next = removeProtocolEntry(protocols, name);
          setEdited(next);
          setTab(next[0]?.name ?? '');
        }}
      />
    ),
    credentials: <CredentialsSection inputs={inputs} protocols={protocols} />,
    files: (
      <FilesSection
        protocols={protocols}
        meta={metaData}
        onPatch={patchProtocol}
        inputs={inputs}
        loginSet={
          held.includes('sftpUsername') &&
          (held.includes('sftpPassword') || held.includes('sftpPrivateKey'))
        }
      />
    ),
    // The owner may tune any non-platform param.
    settings: (
      <ProtocolPanels {...tabs}>
        {({ name, params: values = {} }) => (
          <ProtocolParamsForm
            meta={metaData}
            protocol={name}
            values={values}
            onChange={(param, value) => {
              const params = { ...values };
              if (value === '') delete params[param];
              else params[param] = value;
              patchProtocol(name, { params });
            }}
          />
        )}
      </ProtocolPanels>
    ),
  };
  // An edit made during a save would be left behind with the page. The way from
  // a section to another stays usable.
  const section = (id: Section) => (
    <fieldset disabled={save.isPending} className="contents">
      {content[id]}
    </fieldset>
  );

  const target = targetFromRemote({
    id: '',
    protocol: '',
    port: 0,
    ...machine,
    protocols,
  } as RemoteWorkspace);
  const aside = (
    <CardPreview
      remote
      title={t('portal.create.preview')}
      label={machine.hostname || t('remote.hostname')}
      logo={<TargetLogo target={target} protocol={target.defaultProtocol} size={36} />}
      name={machine.name || t('remote.previewName')}
      description={
        held.length > 0
          ? t('remote.credentialsStored', { keys: held.map(storedName).sort().join(', ') })
          : t('remote.noCredentials')
      }
      specs={machine.macAddress.trim() && `WoL ${machine.macAddress.trim()}`}
      protocols={[
        target.defaultProtocol,
        ...names.filter((name) => name !== target.defaultProtocol),
      ]}
    />
  );
  const onCancel = () => toPortal('remote');

  return (
    <>
      {/* The steps check their own fields. */}
      <form onSubmit={onSubmit} noValidate={!remote}>
        <div className="pb-8">
          {remote ? (
            <>
              {/* Above the sections: what moves and what it deletes are not in
                  the same one. */}
              <div role="status" className="space-y-1 text-hint text-wait-fg not-empty:mb-4">
                {hostMoved &&
                  stored.some((k) => ['password', 'private-key', 'passphrase'].includes(k)) && (
                    <p>{t('remote.hostMoved')}</p>
                  )}
                {sftpMoved && stored.some(isSftp) && <p>{t('remote.sftpLoginMoved')}</p>}
              </div>
              <TabbedPanels
                // For a reload; not in the history: back leaves the page.
                active={params.get('section') ?? SECTIONS[0]}
                onSelect={(section) => setParams({ section }, { replace: true })}
                tabs={SECTIONS.map((id) => ({
                  id,
                  label: t(`remote.sections.${id}`),
                  changed: changedIn[id],
                  content: section(id),
                }))}
                aside={aside}
              />
            </>
          ) : (
            <StepPanels
              steps={STEPS.map((id) => ({
                id,
                label: t(`remote.sections.${id}`),
                title: t(`remote.title.${id}`),
                intro: t(`remote.intro.${id}`),
                content:
                  id === 'check' ? (
                    <ReviewList
                      groups={machineReview({
                        t,
                        onEdit: nav.open,
                        machine,
                        protocols: cleaned(protocols),
                        meta: metaData,
                        held,
                      })}
                    />
                  ) : (
                    section(id)
                  ),
              }))}
              nav={nav}
              asideFrom="lg"
              aside={aside}
            />
          )}
        </div>
        <FormFooter className="-mx-4 sm:-mx-9">
          {remote ? (
            <DialogActions
              error={save.error?.message}
              onCancel={onCancel}
              label={t('app.save')}
              disabled={save.isPending}
              changed={changed}
            />
          ) : (
            <StepActions
              nav={nav}
              error={save.error?.message}
              onCancel={onCancel}
              disabled={save.isPending}
            />
          )}
        </FormFooter>
      </form>
      {guard.dialog}
    </>
  );
}
