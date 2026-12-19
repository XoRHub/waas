// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SelkiesViewer, { selkiesBootstrapURL } from './SelkiesViewer';

const id = 'ad0b638e-2b9f-45dd-9395-5e9dd61562ea';
const labels = {
  viewer: 'Workspace viewer',
  opening: 'Opening viewer',
  failed: 'Viewer unavailable',
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SelkiesViewer bootstrap', () => {
  it('only accepts a canonical session and DNS zone', () => {
    expect(selkiesBootstrapURL(id, 'stream.example.test')?.href).toBe(
      `https://${id}.stream.example.test/selkies/${id}/bootstrap`,
    );
    expect(selkiesBootstrapURL(id, 'stream.example.test/elsewhere')).toBeNull();
    expect(selkiesBootstrapURL(id, 'user@stream.example.test')).toBeNull();
    expect(selkiesBootstrapURL(id, 'stream.example.test:8080')).toBeNull();
    expect(selkiesBootstrapURL('not-a-session', 'stream.example.test')).toBeNull();
  });

  it('submits one grant in the POST body, without a credential on the iframe URL', () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
      this: HTMLFormElement,
    ) {
      expect(this.method).toBe('post');
      expect(this.action).toBe(`https://${id}.stream.example.test/selkies/${id}/bootstrap`);
      expect(new FormData(this).get('grant')).toBe('a'.repeat(43));
    });
    const props = {
      sessionID: id,
      streamingZone: 'stream.example.test',
      bootstrapGrant: 'a'.repeat(43),
      labels,
    };
    const { rerender } = render(<SelkiesViewer {...props} />);
    rerender(<SelkiesViewer {...props} />);
    expect(submit).toHaveBeenCalledTimes(1);
    const frame = screen.getByTitle(labels.viewer);
    expect(frame.hasAttribute('src')).toBe(false);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(frame.getAttribute('allow')).toBe('fullscreen');
    expect(document.querySelector('input[name="grant"]')).toBeNull();
  });
  it('fills its pane and delegates controls to the embedded viewer and session menu', () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
    render(
      <SelkiesViewer
        sessionID={id}
        streamingZone="stream.example.test"
        bootstrapGrant={'a'.repeat(43)}
        labels={labels}
      />,
    );
    const frame = screen.getByTitle(labels.viewer);
    expect(frame.classList.contains('h-full')).toBe(true);
    expect(frame.classList.contains('w-full')).toBe(true);
    expect(screen.queryByText('Settings')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });
  it('only allows sandboxed pop-ups for a verified dual-display session', () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
    const props = {
      sessionID: id,
      streamingZone: 'stream.example.test',
      bootstrapGrant: 'a'.repeat(43),
      labels,
    };
    const { rerender } = render(
      <SelkiesViewer {...props} display={{ autoResize: true, multiScreen: false }} />,
    );
    const frame = screen.getByTitle(labels.viewer);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    rerender(<SelkiesViewer {...props} display={{ autoResize: true, multiScreen: true }} />);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-popups-to-escape-sandbox');
  });
});
