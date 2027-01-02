import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ButtonSwitch } from '@/components/ButtonSwitch';
import { FilterButtons } from '@/components/FilterButtons';
import { FormPage, FormStatus } from '@/components/FormPage';
import { Icon, type IconName } from '@/components/Icon';
import { AppIcon } from '@/components/ImageOptionCard';
import { StatusBadge, TONES, phaseTone, type Tone } from '@/components/StatusBadge';
import { useBranding, useWorkspaceEvents, useWorkspaces } from '@/hooks/useApi';
import { useEvents } from '@/hooks/useEvents';
import { useWorkspaceTarget } from '@/hooks/useWorkspaceTarget';
import { usePageLanguage } from '@/hooks/usePageLanguage';
import { copyText } from '@/lib/clipboard';
import { formatAgo, formatDateTime } from '@/lib/datetime';
import { effectivePhase } from '@/lib/lifecycle';
import {
  currentMessage,
  eventSeverity,
  eventsAsText,
  isRoutine,
  isSettled,
  messageReason,
  nothingToDo,
  type Severity,
} from '@/lib/workspaceEvents';
import type { Workspace, WorkspaceEvent } from '@/types';

export function WorkspaceEventsPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  useEvents(); // the phase moves while the page is open
  // The caller's own workspaces: an admin does not read the events of others.
  const workspaces = useWorkspaces();
  const workspace = workspaces.data?.data.find((ws) => ws.id === id);

  if (!workspace)
    return (
      <FormPage tab="workspaces" title={t('portal.events.menu')}>
        <FormStatus
          pending={!workspaces.isFetchedAfterMount}
          error={workspaces.isError && t('portal.loadError')}
          notFound={t('connect.notFound')}
          onRetry={() => void workspaces.refetch()}
        />
      </FormPage>
    );
  return <WorkspaceEvents key={id} workspace={workspace} />;
}

/** What a reason means in plain words, empty for one the portal does not know.
 * The operator's reasons are apart from those Kubernetes gives on the other
 * objects: "Provisioning" is a desktop in one, a volume in the other. */
function useReasonText() {
  const { t } = useTranslation();
  const product = useBranding().productName;
  return (reason: string, objectKind = 'Workspace') =>
    t(
      `portal.events.reasons.${objectKind === 'Workspace' ? 'workspace' : 'kubernetes'}.${reason}`,
      { defaultValue: '', product },
    );
}

/** What the page calls an object: several kinds share a name. */
function useObjectName() {
  const { t } = useTranslation();
  return ({ objectKind }: WorkspaceEvent) =>
    t(`portal.events.objects.${objectKind}`, { defaultValue: objectKind });
}

const SEVERITIES: Record<Severity, [Tone, IconName]> = {
  warning: ['wait', 'alert'],
  success: ['ok', 'check'],
  info: ['neutral', 'info'],
};
const FILTERS = ['all', 'warning', 'success', 'info'] as const;

// Each covers several causes: only the server's message tells which one.
const SEVERAL_CAUSES = new Set([
  'WorkloadUpdateRejected',
  'ResourcesOutOfBounds',
  'ProtocolMismatch',
]);

/**
 * The operator's milestones on the workspace, interleaved with the Kubernetes
 * events of its children, newest first. The list is aggregated and authorized
 * server-side; the refresh cadence is server-driven too (pollIntervalSeconds,
 * WAAS_EVENTS_POLL_INTERVAL).
 */
function WorkspaceEvents({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const query = useWorkspaceEvents(workspace.id);
  const target = useWorkspaceTarget()(workspace);
  // In the address, for a reload; not in the history: back leaves the page.
  const [params, setParams] = useSearchParams();
  const detailed = params.get('view') === 'detailed';
  const events = query.data?.data.events ?? [];
  const objectName = useObjectName();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [object, setObject] = useState('');
  const objects = [...new Set(events.map(objectName))].sort((a, b) => a.localeCompare(b));
  // Its last event is gone: the list no longer offers it.
  if (object && !objects.includes(object)) setObject('');
  const matching = (severity: (typeof FILTERS)[number], name = object) =>
    events.filter(
      (ev) =>
        (!name || objectName(ev) === name) &&
        (severity === 'all' || eventSeverity(ev) === severity),
    );
  const shown = matching(filter);
  // Set by the user's choices only: a refresh is not read out.
  const [announced, setAnnounced] = useState<number>();
  // Events older than the message cannot tell that its cause is unknown.
  const [since, setSince] = useState({ message: workspace.message, at: query.dataUpdatedAt });
  if (since.message !== workspace.message)
    setSince({ message: workspace.message, at: query.dataUpdatedAt });
  const eventsRead = query.isSuccess && query.dataUpdatedAt > since.at;
  const text = eventsAsText(workspace, events);
  const [copy, setCopy] = useState<{ text: string; done: boolean }>();
  const copied = copy?.done && copy.text === text;

  const onCopy = async () => setCopy({ text, done: await copyText(text) });

  return (
    <FormPage
      tab="workspaces"
      icon={<AppIcon icon={target.icon} os={target.os} size={28} />}
      title={t('portal.events.title', { name: target.displayName })}
      beside={
        <>
          <StatusBadge phase={effectivePhase(workspace)} />
          {query.data && (
            <button
              type="button"
              onClick={() => void onCopy()}
              className="btn-outline ml-auto px-3 py-2"
            >
              {t(copied ? 'portal.events.copied' : 'portal.events.copy')}
            </button>
          )}
          <span aria-live="polite" className="sr-only">
            {copied && t('portal.events.copied')}
          </span>
        </>
      }
    >
      <div className="space-y-4 pb-8 text-sm">
        {copy && !copy.done && (
          <label className="block space-y-1.5">
            <span role="alert">{t('portal.events.copyFailed')}</span>
            <textarea
              readOnly
              value={copy.text}
              rows={6}
              onFocus={(e) => e.target.select()}
              className="field font-mono text-xs"
            />
          </label>
        )}
        {query.isPending ? (
          <p role="status" className="text-muted">
            {t('app.loading')}
          </p>
        ) : (
          <>
            <Verdict
              workspace={workspace}
              events={events}
              eventsRead={eventsRead}
              detailed={detailed}
            />
            {query.isError && (
              <div className="space-y-3">
                <p role="alert" className="text-danger">
                  {query.error.message}
                </p>
                <button
                  type="button"
                  onClick={() => void query.refetch()}
                  className="btn-outline px-4 py-2"
                >
                  {t('app.retry')}
                </button>
              </div>
            )}
            {query.data && events.length === 0 && (
              <p className="py-6 text-center text-muted">{t('portal.events.empty')}</p>
            )}
            {events.length > 0 && (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <FilterButtons
                    label={t('portal.events.filter.label')}
                    options={FILTERS.map((severity) => ({
                      value: severity,
                      label: t(`portal.events.filter.${severity}`),
                      tone: severity === 'all' ? undefined : SEVERITIES[severity][0],
                      count: matching(severity).length,
                    }))}
                    value={filter}
                    onChange={(severity) => {
                      setFilter(severity);
                      setAnnounced(matching(severity).length);
                    }}
                    solid
                  />
                  <select
                    aria-label={t('portal.events.filter.object')}
                    value={object}
                    onChange={(e) => {
                      setObject(e.target.value);
                      setAnnounced(matching(filter, e.target.value).length);
                    }}
                    className="field-sm w-auto max-w-full"
                  >
                    <option value="">{t('portal.events.filter.allObjects')}</option>
                    {objects.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                  <div className="ml-auto">
                    <ButtonSwitch
                      label={t('portal.events.view.label')}
                      options={(['simple', 'detailed'] as const).map((view) => ({
                        value: view,
                        label: t(`portal.events.view.${view}`),
                      }))}
                      value={detailed ? 'detailed' : 'simple'}
                      onChange={(view) =>
                        setParams(view === 'detailed' ? { view } : {}, { replace: true })
                      }
                    />
                  </div>
                </div>
                <div>
                  {/* Always there: a region added with its text is not read. */}
                  <span aria-live="polite" className="sr-only">
                    {announced !== undefined &&
                      t('portal.events.filter.shown', { count: announced })}
                  </span>
                  {shown.length > 0 ? (
                    <ol>
                      {shown.map((ev, i) => (
                        <TimelineItem
                          key={`${ev.objectKind}-${ev.objectName}-${ev.reason}-${i}`}
                          event={ev}
                          settled={
                            eventSeverity(ev) === 'warning' && isSettled(ev, workspace, events)
                          }
                          detailed={detailed}
                          // Reading it renders each refresh, unchanged ones
                          // included: the ages keep moving.
                          now={query.dataUpdatedAt}
                        />
                      ))}
                    </ol>
                  ) : (
                    <p className="py-6 text-center text-muted">
                      {t('portal.events.filter.noMatch')}
                    </p>
                  )}
                </div>
              </>
            )}
            {query.data && (
              <p className="text-muted">
                {t('portal.events.refresh', { count: query.data.data.pollIntervalSeconds })}
              </p>
            )}
          </>
        )}
      </div>
    </FormPage>
  );
}

/** What the state of the workspace comes down to. Only what the API says: a
 * cause without a known reason is left to the server's own message. */
function Verdict({
  workspace,
  events,
  eventsRead,
  detailed,
}: {
  workspace: Workspace;
  events: WorkspaceEvent[];
  eventsRead: boolean;
  detailed: boolean;
}) {
  const { t } = useTranslation();
  const product = useBranding().productName;
  const reasonText = useReasonText();
  const phase = effectivePhase(workspace);
  const message = currentMessage(workspace);
  const notable = message && !isRoutine(message);
  const reason = messageReason(message, events);
  const cause = reason && reasonText(reason);
  const failed = phase === 'Failed';
  const attention = !failed && notable;
  const calm = eventsRead && nothingToDo(workspace, events);
  const [colors] = TONES[attention ? 'wait' : phaseTone(phase)];

  return (
    <div role="status" className={`space-y-1 rounded-control px-4 py-3 ${colors}`}>
      <p className="text-base font-bold">
        {t([`portal.events.verdict.${phase}`, 'portal.events.verdict.other'])}
      </p>
      {(cause || (failed && eventsRead)) && (
        <p>{cause || t('portal.events.unknownCause', { product })}</p>
      )}
      {calm && <p>{t(`portal.events.nothingToDo.${calm}`)}</p>}
      {/* Without events there is no switch to the detailed view, and the card
          leaves the message of a failure to this page. */}
      {message &&
        (detailed ||
          (notable &&
            (!cause || (failed && events.length === 0) || SEVERAL_CAUSES.has(reason)))) && (
          <p className="font-mono text-xs break-words">
            {detailed && reason && <b>{reason} </b>}
            {message}
          </p>
        )}
    </div>
  );
}

function TimelineItem({
  event,
  settled,
  detailed,
  now,
}: {
  event: WorkspaceEvent;
  settled: boolean;
  detailed: boolean;
  now: number;
}) {
  const { t } = useTranslation();
  const language = usePageLanguage();
  const known = useReasonText()(event.reason, event.objectKind);
  const objectName = useObjectName();
  const severity = eventSeverity(event);
  const [tone, icon] = SEVERITIES[severity];
  const [colors] = TONES[tone];

  return (
    <li className="group relative flex gap-3">
      <span
        aria-hidden="true"
        className="absolute top-3 bottom-0 left-3 w-px bg-line-strong group-last:hidden"
      />
      <span
        className={`relative mt-1 flex size-6.5 shrink-0 items-center justify-center rounded-chip ${colors}`}
      >
        <Icon name={icon} className="size-4" strokeWidth={2.2} />
        <span className="sr-only">{t(`portal.events.severity.${severity}`)}</span>
      </span>
      <div className="min-w-0 flex-1 space-y-1 border-b border-line pt-1.5 pb-3 group-last:border-0">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <p className="min-w-0 grow font-semibold text-ink">
            {known || t(`portal.events.other.${severity === 'warning' ? 'warning' : 'info'}`)}
            {event.count > 1 && (
              <span className={`chip ml-2 ${colors}`}>
                <span aria-hidden="true">× {event.count}</span>
                <span className="sr-only">{t('portal.events.times', { count: event.count })}</span>
              </span>
            )}
            {settled && (
              <span className="ml-2 text-xs text-ok-fg">{t('portal.events.settled')}</span>
            )}
          </p>
          <p className="flex gap-6 text-muted">
            <span>{objectName(event)}</span>
            <time dateTime={event.lastSeen} title={formatDateTime(event.lastSeen)}>
              {formatAgo(event.lastSeen, language, now)}
            </time>
          </p>
        </div>
        {/* Without words of ours for it, the raw event is all there is to read. */}
        {(detailed || !known || SEVERAL_CAUSES.has(event.reason)) && (
          <p className="font-mono text-xs break-words text-ink">
            <span className={`chip mr-2 ${colors}`}>{event.reason}</span>
            {event.message}
          </p>
        )}
        {detailed && (
          <p className="flex flex-wrap gap-x-5 text-xs text-muted">
            <span className="min-w-0 font-mono break-all">
              {event.objectKind}/{event.objectName}
            </span>
            <span>
              {event.count > 1
                ? t('portal.events.between', {
                    count: event.count,
                    first: formatDateTime(event.firstSeen),
                    last: formatDateTime(event.lastSeen),
                  })
                : formatDateTime(event.lastSeen)}
            </span>
          </p>
        )}
      </div>
    </li>
  );
}
