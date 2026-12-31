// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { useEscape } from '@/hooks/useEscape';
import { toastSuccess, useToastStore } from '@/stores/toastStore';
import { Dialog } from './Dialog';
import { Toast } from './Toast';

function Dropdown() {
  const [open, setOpen] = useState(false);
  useEscape(open, () => setOpen(false));
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Pick
      </button>
      {open && <span>options</span>}
    </>
  );
}

function Page({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <Dialog
          title="Settings"
          onClose={() => {
            onClose?.();
            setOpen(false);
          }}
          footer={null}
        >
          <Dropdown />
        </Dialog>
      )}
      <Toast />
    </>
  );
}

const open = () => userEvent.click(screen.getByRole('button', { name: 'Open' }));

describe('Dialog', () => {
  it('is a named modal that takes the focus and gives it back', async () => {
    const onClose = vi.fn();
    renderWithProviders(
      <StrictMode>
        <Page onClose={onClose} />
      </StrictMode>,
    );
    await open();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pick' })).toHaveFocus();
    // The close events of StrictMode's extra cleanup must not close it.
    await act(() => new Promise<void>((done) => setTimeout(done)));
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('Escape closes an inner dropdown first, and cancel never closes on its own', async () => {
    renderWithProviders(<Page />);
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText('options')).not.toBeInTheDocument();

    const dialog = screen.getByRole('dialog');
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    expect(dialog).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('follows a browser that closes it anyway, calling onClose once', async () => {
    const onClose = vi.fn();
    renderWithProviders(<Page onClose={onClose} />);
    await open();
    screen.getByRole<HTMLDialogElement>('dialog').close();
    await act(() => new Promise<void>((done) => setTimeout(done)));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the error toast usable: inside the dialog while one is open', async () => {
    renderWithProviders(<Page />);
    await open();
    act(() => useToastStore.getState().show('volume is in use'));
    expect(screen.getByRole('dialog')).toContainElement(screen.getByRole('alert'));

    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('alert')).toHaveTextContent('volume is in use');
    act(() => useToastStore.getState().dismiss());
  });

  // A region that appears with its text is not read out: the body's must
  // outlive the dialog, and get the text once it is gone.
  it('puts the success that closes a dialog in a region that was already there', async () => {
    renderWithProviders(<Page />);
    const region = screen.getByRole('status');
    await open();
    act(() => {
      screen.getByRole<HTMLDialogElement>('dialog').close();
      toastSuccess('Saved');
    });
    await act(() => new Promise<void>((done) => setTimeout(done)));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Saved');
    act(() => useToastStore.getState().dismiss());
  });
});
