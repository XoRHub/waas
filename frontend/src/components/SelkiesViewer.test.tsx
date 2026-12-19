// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SelkiesViewer, { selkiesBootstrapURL } from './SelkiesViewer';

const id = 'ad0b638e-2b9f-45dd-9395-5e9dd61562ea';
const labels = {
  viewer: 'Workspace viewer',
  opening: 'Opening viewer',
  failed: 'Viewer unavailable',
  reconnect: 'Reconnect',
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
      onReconnect: vi.fn(),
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
  it('changes only the browser viewport and reflects the enforced clipboard directions', () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
    const props = {
      sessionID: id, streamingZone: 'stream.example.test', bootstrapGrant: 'a'.repeat(43),
      onReconnect: vi.fn(), labels,
    };
    const { rerender } = render(<SelkiesViewer {...props} />);
    expect(screen.getByText('Copy from desktop: Blocked')).toBeTruthy();
    expect(screen.getByText('Paste into desktop: Blocked')).toBeTruthy();

    rerender(<SelkiesViewer {...props} clipboard={{copy: false, paste: true}} />);
    expect(screen.getByText('Copy from desktop: Blocked')).toBeTruthy();
    expect(screen.getByText('Paste into desktop: Allowed')).toBeTruthy();

    const size = screen.getByLabelText('Viewport size');
    fireEvent.change(size, {target: {value:'native'}});
    const frame = screen.getByTitle(labels.viewer);
    expect(frame.classList.contains('w-[1920px]')).toBe(true);
    fireEvent.change(size, {target: {value:'fit'}});
    expect(frame.classList.contains('w-full')).toBe(true);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(frame.getAttribute('allow')).toBe('fullscreen');
  });
  it('only allows sandboxed pop-ups for a verified dual-display session', () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
    const props = {
      sessionID: id, streamingZone: 'stream.example.test', bootstrapGrant: 'a'.repeat(43),
      onReconnect: vi.fn(), labels,
    };
    const { rerender } = render(<SelkiesViewer {...props} display={{autoResize:true,multiScreen:false}} />);
    const frame = screen.getByTitle(labels.viewer);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    rerender(<SelkiesViewer {...props} display={{autoResize:true,multiScreen:true}} />);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-popups-to-escape-sandbox');
  });
});
