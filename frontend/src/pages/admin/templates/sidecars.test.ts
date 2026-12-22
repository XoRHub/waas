import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  duplicateNames,
  parseWorkload,
  readRows,
  textToTokens,
  tokensEditable,
  tokensToText,
  volumeNames,
  withKind,
  writeRows,
} from './sidecars';

const proxy = {
  name: 'proxy',
  image: 'proxy:1',
  ports: [{ name: 'http', containerPort: 8080 }],
  readinessProbe: { httpGet: { path: '/healthz', port: 8080 } },
  securityContext: { runAsNonRoot: true, capabilities: { drop: ['ALL'] } },
  resources: { limits: { cpu: '100m', memory: '64Mi' } },
};
const setup = { name: 'setup', image: 'busybox:1', command: ['sh', '-c', 'echo "hi there"'] };
const agent = { name: 'agent', image: 'agent:1', restartPolicy: 'Always', lifecycle: {} };
const workload = {
  kind: 'StatefulSet',
  podSecurityContext: { fsGroup: 1000 },
  sidecars: [proxy],
  volumes: [{ name: 'cache', emptyDir: {} }, { name: 'certs' }],
  initContainers: [setup, agent],
  nodeSelector: { 'kubernetes.io/arch': 'amd64' },
};

describe('readRows / writeRows', () => {
  it('reads sidecars first, then init containers with their kind', () => {
    expect(readRows(workload)).toEqual([
      { kind: 'sidecar', container: proxy },
      { kind: 'init', container: setup },
      { kind: 'initRestartable', container: agent },
    ]);
    expect(readRows({})).toEqual([]);
  });

  it('round-trips a workload unchanged, through YAML too, keys in place', () => {
    const snapshot = structuredClone(workload);
    const back = writeRows(workload, readRows(workload));
    expect(back).toEqual(snapshot);
    expect(Object.keys(back)).toEqual(Object.keys(snapshot));
    expect(workload).toEqual(snapshot);

    const text = stringify(workload);
    const parsed = parseWorkload(text)!;
    expect(stringify(writeRows(parsed, readRows(parsed)))).toBe(text);
  });

  it('an edit to one container leaves every other key of the workload as it was', () => {
    const rows = readRows(workload);
    rows[0] = { ...rows[0], container: { ...rows[0].container, image: 'proxy:2' } };
    expect(writeRows(workload, rows)).toEqual({
      ...workload,
      sidecars: [{ ...proxy, image: 'proxy:2' }],
    });
  });

  it('a change of kind moves the container and toggles restartPolicy only', () => {
    const rows = readRows(workload);
    // sidecar -> restartable init: first of the init containers.
    const toInit = withKind(rows, 0, 'initRestartable');
    expect(writeRows(workload, toInit)).toEqual({
      ...workload,
      sidecars: undefined,
      initContainers: [{ ...proxy, restartPolicy: 'Always' }, setup, agent],
    });
    expect('sidecars' in writeRows(workload, toInit)).toBe(false);

    // sidecar -> plain init: last, it must not run ahead of the others.
    expect(writeRows(workload, withKind(rows, 0, 'init')).initContainers).toEqual([
      setup,
      agent,
      proxy,
    ]);

    // Within the init list a row stays in place, either way.
    expect(writeRows(workload, withKind(rows, 2, 'init')).initContainers).toEqual([
      setup,
      { name: 'agent', image: 'agent:1', lifecycle: {} },
    ]);
    expect(writeRows(workload, withKind(rows, 1, 'initRestartable')).initContainers).toEqual([
      { ...setup, restartPolicy: 'Always' },
      agent,
    ]);

    // init -> sidecar: last of the sidecars, no restartPolicy.
    const moved = writeRows(workload, withKind(rows, 1, 'sidecar'));
    expect(moved.sidecars).toEqual([proxy, setup]);
    expect(moved.initContainers).toEqual([agent]);
    const unpinned = writeRows(workload, withKind(rows, 2, 'sidecar'));
    expect(unpinned.sidecars).toEqual([proxy, { name: 'agent', image: 'agent:1', lifecycle: {} }]);
    expect(rows).toEqual(readRows(workload));
  });

  it('keeps a restartPolicy other than Always, read as a plain init container', () => {
    const job = { name: 'job', image: 'job:1', restartPolicy: 'OnFailure' };
    const stored = { initContainers: [job] };
    const rows = readRows(stored);
    expect(rows[0].kind).toBe('init');
    rows[0] = { ...rows[0], container: { ...rows[0].container, image: 'job:2' } };
    expect(writeRows(stored, rows)).toEqual({ initContainers: [{ ...job, image: 'job:2' }] });
  });

  it('an emptied list drops its key; a key that was already empty stays as written', () => {
    const emptied = writeRows(workload, []);
    expect(emptied).toEqual({
      kind: workload.kind,
      podSecurityContext: workload.podSecurityContext,
      volumes: workload.volumes,
      nodeSelector: workload.nodeSelector,
    });
    expect(writeRows({ kind: 'Pod' }, [])).toEqual({ kind: 'Pod' });
    expect(writeRows({ sidecars: [], initContainers: null }, [])).toEqual({
      sidecars: [],
      initContainers: null,
    });
    expect(writeRows({}, [{ kind: 'init', container: setup }])).toEqual({
      initContainers: [setup],
    });
  });
});

describe('command / args tokens', () => {
  it('round-trips spaces, quotes and empty tokens exactly, one token per line', () => {
    for (const tokens of [
      ['sh', '-c', 'echo "hi there" && exit 0'],
      ["--label='a b'", '  padded  ', '', '--x=\t1'],
      ['a', ''],
    ]) {
      expect(tokensEditable(tokens)).toBe(true);
      expect(textToTokens(tokensToText(tokens))).toEqual(tokens);
      // …and through the YAML the dialog stores.
      expect(parse(stringify({ args: textToTokens(tokensToText(tokens)) })).args).toEqual(tokens);
    }
    expect(tokensToText(undefined)).toBe('');
    expect(textToTokens('')).toBeUndefined();
    expect(textToTokens('echo "a b"\n-n')).toEqual(['echo "a b"', '-n']);
  });

  it('refuses to edit what a line per token cannot hold', () => {
    expect(tokensEditable(undefined)).toBe(true);
    expect(tokensEditable([])).toBe(true);
    expect(tokensEditable(['sh', '-c', 'set -e\necho hi'])).toBe(false);
    expect(tokensEditable([''])).toBe(false);
    expect(tokensEditable(['sleep', 30])).toBe(false);
    expect(tokensEditable('sleep 30')).toBe(false);
  });
});

describe('volumeNames', () => {
  it('offers the workload volumes, then the home volume, once each', () => {
    expect(volumeNames(workload)).toEqual(['cache', 'certs', 'home']);
    expect(volumeNames({})).toEqual(['home']);
    expect(volumeNames({ volumes: [{ name: 'home' }, { emptyDir: {} }, 'x'] })).toEqual(['home']);
  });
});

describe('parseWorkload', () => {
  it('reads a mapping, and an empty text as an empty workload', () => {
    expect(parseWorkload('kind: Pod\nsidecars:\n  - name: a\n')).toEqual({
      kind: 'Pod',
      sidecars: [{ name: 'a' }],
    });
    expect(parseWorkload('')).toEqual({});
    expect(parseWorkload('sidecars:\n')).toEqual({ sidecars: null });
  });

  it('is null for what the form must not rewrite', () => {
    expect(parseWorkload('{bad')).toBeNull();
    expect(parseWorkload('- a\n- b\n')).toBeNull();
    expect(parseWorkload('just text')).toBeNull();
    expect(parseWorkload('sidecars: proxy\n')).toBeNull();
    expect(parseWorkload('initContainers:\n  - busybox\n')).toBeNull();
  });
});

describe('duplicateNames', () => {
  it('names shared across sidecars and init containers, empty names aside', () => {
    const rows = readRows({
      sidecars: [{ name: 'a' }, { name: '' }, { name: 'b' }],
      initContainers: [{ name: 'a' }, { name: '' }],
    });
    expect([...duplicateNames(rows)]).toEqual(['a']);
  });
});
