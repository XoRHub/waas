import { expect, it } from 'vitest';
import i18n from '@/i18n';
import { overridesRow } from './summary';

it.each([
  [['protocolParams', 'schedule', 'resources'], 'Resources, Schedule, Connection'],
  [['protocol', 'protocolParams', 'nodeSelector', 'tolerations'], 'Connection, Node placement'],
  [['brandNew', 'env'], 'Environment, brandNew'],
  [[], 'Nothing'],
])('says in words what %j opens', (allowedFields, text) => {
  const [, value] = overridesRow(i18n.t, { name: 'p', overrides: { allowedFields } });
  expect(value).toBe(text);
});
