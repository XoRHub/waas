import { expect, it } from 'vitest';
import type { Workspace, WorkspaceEvent } from '@/types';
import { eventSeverity, isSettled, nothingToDo } from './workspaceEvents';

const at = (time: string) => `2027-01-01T${time}Z`;
const event = (over: Partial<WorkspaceEvent>): WorkspaceEvent => ({
  type: 'Normal',
  reason: 'Ready',
  message: '',
  objectKind: 'Workspace',
  objectName: 'box',
  count: 1,
  firstSeen: at('10:00:00'),
  lastSeen: at('10:00:00'),
  ...over,
});
const alert = (over: Partial<WorkspaceEvent> = {}) =>
  event({ type: 'Warning', reason: 'Unhealthy', objectKind: 'Pod', ...over });
const ready = (lastSeen: string, over: Partial<WorkspaceEvent> = {}) =>
  event({ lastSeen: at(lastSeen), firstSeen: at(lastSeen), ...over });
const workspace = (over: Partial<Workspace> = {}) =>
  ({ id: 'w1', name: 'box', phase: 'Running', paused: false, ...over }) as Workspace;

it('tells an alert by its type, whatever its reason', () => {
  expect(eventSeverity(event({ type: 'Warning' }))).toBe('warning');
  expect(eventSeverity(event({ reason: 'Pulled' }))).toBe('success');
  expect(eventSeverity(event({ reason: 'Started' }))).toBe('info');
});

it.each<[string, WorkspaceEvent, WorkspaceEvent, boolean]>([
  ['ready after it', alert(), ready('10:05:00'), true],
  ['ready before it', alert(), ready('09:55:00'), false],
  ['ready at the same instant', alert(), ready('10:00:00'), false],
  ['ready a fraction of a second later', alert(), ready('10:00:00.5'), true],
  [
    'an alert that came back since',
    alert({ count: 3, firstSeen: at('09:00:00'), lastSeen: at('10:10:00') }),
    ready('10:05:00'),
    false,
  ],
  [
    'ready again after it',
    alert(),
    ready('10:05:00', { count: 2, firstSeen: at('09:00:00') }),
    true,
  ],
  ['another object that is ready', alert(), ready('10:05:00', { objectKind: 'Pod' }), false],
])('settles an alert or not: %s', (_, warning, other, settled) => {
  expect(isSettled(warning, workspace(), [other, warning])).toBe(settled);
});

it.each<Partial<Workspace>>([{ phase: 'Provisioning' }, { phase: 'Failed' }, { paused: true }])(
  'settles nothing on a workspace that is not running: %o',
  (over) => {
    expect(isSettled(alert(), workspace(over), [ready('10:05:00')])).toBe(false);
    expect(nothingToDo(workspace(over), [])).toBeUndefined();
  },
);

it('does not settle the announced loss of the home while it waits', () => {
  const pending = alert({ reason: 'HomeVolumeDeletionPending', objectKind: 'Workspace' });
  const events = [ready('10:05:00'), pending];
  expect(isSettled(pending, workspace({ homeDeletionPending: true }), events)).toBe(false);
  expect(isSettled(pending, workspace(), events)).toBe(true);
  expect(nothingToDo(workspace({ homeDeletionPending: true }), [])).toBeUndefined();
});

it.each([
  'HomeVolumeDeleted',
  'HomeVolumeExpansionRefused',
  'NamespaceMetaRejected',
  'NamespacePodSecurityMismatch',
  'NamespaceQuotaBelowUsage',
])('does not settle %s with a start', (reason) => {
  const warning = alert({ reason, objectKind: 'Workspace' });
  const events = [ready('10:05:00'), warning];
  expect(isSettled(warning, workspace(), events)).toBe(false);
  expect(nothingToDo(workspace(), events)).toBeUndefined();
});

it('does not settle a refused change while the workspace still reports it', () => {
  const refused = alert({ reason: 'WorkloadUpdateRejected', objectKind: 'Workspace' });
  const events = [ready('10:05:00'), refused];
  expect(isSettled(refused, workspace({ message: 'pause refused' }), events)).toBe(false);
  expect(isSettled(refused, workspace(), events)).toBe(true);
});

it('says nothing when protocol settings are not applied', () => {
  expect(nothingToDo(workspace({ protocolSettingsIgnored: true }), [])).toBeUndefined();
});

it('says that there is nothing to do only when it is so', () => {
  expect(nothingToDo(workspace(), [])).toBe('noAlert');
  expect(nothingToDo(workspace(), [ready('10:05:00'), alert()])).toBe('settled');
  const back = alert({ lastSeen: at('10:06:00') });
  expect(nothingToDo(workspace(), [back, ready('10:05:00'), alert()])).toBeUndefined();
  expect(nothingToDo(workspace({ message: 'pause refused' }), [])).toBeUndefined();
});
