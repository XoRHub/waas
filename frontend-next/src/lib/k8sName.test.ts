import { describe, expect, it } from 'vitest';
import { K8S_NAME_PATTERN } from './k8sName';

describe('K8S_NAME_PATTERN', () => {
  // HTML `pattern` is compiled with the `v` flag, like the browser does.
  const re = new RegExp('^(?:' + K8S_NAME_PATTERN + ')$', 'v');
  it('compiles with the v flag', () => {
    expect(re).toBeInstanceOf(RegExp);
  });
  it.each(['a', 'a-b', 'a1', 'ab-c-d'])('accepts %s', (n) => {
    expect(re.test(n)).toBe(true);
  });
  it.each(['-a', 'a-', 'A', '', 'a_b'])('rejects %s', (n) => {
    expect(re.test(n)).toBe(false);
  });
});
