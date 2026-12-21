import { describe, expect, it } from 'vitest';
import { GuacViewer } from '@/components/viewers/GuacViewer';
import { KasmVNCViewer } from '@/components/viewers/KasmVNCViewer';
import { viewerComponentFor } from './components';

describe('viewerComponentFor', () => {
  it('renders kasmvnc with its own client', () => {
    expect(viewerComponentFor('kasmvnc')).toBe(KasmVNCViewer);
  });

  it.each(['vnc', 'rdp', 'ssh', 'unknown', 'constructor'])('renders %s through guacd', (p) => {
    expect(viewerComponentFor(p)).toBe(GuacViewer);
  });
});
