// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import type { Workspace } from '@/types';
import { DeleteWorkspaceDialog } from './DeleteWorkspaceDialog';

const base = {
  id: 'w1',
  name: 'marc',
  displayName: 'Marc box',
  templateRef: 'xfce',
  phase: 'Running',
} as Workspace;

const withVolume = { ...base, homeVolume: { name: 'home-marc', size: '10Gi' } } as Workspace;

const open = (workspace: Workspace, pending = false) => {
  const onConfirm = vi.fn();
  renderWithProviders(
    <DeleteWorkspaceDialog
      workspace={workspace}
      pending={pending}
      onConfirm={onConfirm}
      onClose={() => {}}
    />,
  );
  return onConfirm;
};
const keep = () => screen.getByRole('radio', { name: /Keep my files/ });
const destroy = () => screen.getByRole('radio', { name: /Also delete my files/ });
const field = () => screen.getByRole('textbox', { name: /type the workspace name/ });
const button = (name = 'Delete the workspace and its files') =>
  screen.getByRole('button', { name });

describe('DeleteWorkspaceDialog', () => {
  it('defaults to KEEPING the home volume (deletion is the explicit opt-in)', async () => {
    const onConfirm = open(withVolume);

    expect(keep()).toBeChecked();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText(/home-marc \(10 Gi\) stays/)).toBeInTheDocument();
    await userEvent.click(button('Delete the workspace'));
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('deletes the volume only once the exact workspace name is typed', async () => {
    const onConfirm = open(withVolume);

    await userEvent.click(destroy());
    expect(button()).toBeDisabled();
    for (const wrong of ['Marc bo', 'marc box', 'marc', 'home-marc']) {
      await userEvent.clear(field());
      await userEvent.type(field(), `${wrong}{Enter}`);
      expect(button()).toBeDisabled();
    }
    fireEvent.submit(button().closest('form')!);
    expect(onConfirm).not.toHaveBeenCalled();

    await userEvent.clear(field());
    await userEvent.type(field(), 'Marc box');
    await userEvent.click(button());
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('forgets the typed name when going back to keeping the files', async () => {
    const onConfirm = open(withVolume);

    await userEvent.click(destroy());
    await userEvent.type(field(), 'Marc box');
    expect(button()).toBeEnabled();
    await userEvent.click(keep());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(button('Delete the workspace')).toBeEnabled();

    await userEvent.click(destroy());
    expect(field()).toHaveValue('');
    expect(button()).toBeDisabled();

    await userEvent.click(keep());
    await userEvent.click(button('Delete the workspace'));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each([undefined, '   '])(
    'asks for the technical name without a display name: %j',
    async (displayName) => {
      open({ ...withVolume, displayName });
      await userEvent.click(destroy());
      expect(button()).toBeDisabled();
      await userEvent.type(field(), 'marc');
      expect(button()).toBeEnabled();
    },
  );

  it('shows a plain confirmation when the workspace has no home volume', async () => {
    const onConfirm = open(base);

    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByText(/Delete this workspace\?/)).toBeInTheDocument();
    await userEvent.click(button('Delete the workspace'));
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('disables the destructive button while the deletion is pending', async () => {
    open(withVolume, true);
    expect(button('Delete the workspace')).toBeDisabled();
    await userEvent.click(destroy());
    await userEvent.type(field(), 'Marc box');
    expect(button()).toBeDisabled();
  });
});
