import { describe, expect, it } from 'vitest';
import conf from '../nginx.conf?raw';

describe('frontend nginx.conf', () => {
  // With desktops.host the ingress leaves these on the portal's hostname to
  // the SPA catch-all: they must not answer it.
  it('answers 404, not the SPA, under the desktop routes', () => {
    const found = /location ~ (\S+) \{\s*return 404;/.exec(conf);
    expect(found).not.toBeNull();
    const route = new RegExp(found![1]!);
    for (const path of ['/p/kasmvnc', '/p/kasmvnc/s1/waas/frame', '/p/selkies/s1/a.js']) {
      expect(route.test(path), path).toBe(true);
    }
    for (const path of ['/', '/p', '/p/agent/s1', '/p/kasmvncx', '/profile']) {
      expect(route.test(path), path).toBe(false);
    }
    // nginx takes the first matching regex location.
    expect(found!.index).toBeLessThan(conf.indexOf('location ~* '));
  });
});
