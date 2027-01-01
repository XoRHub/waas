// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import en from '@/i18n/locales/en.json';
import { renderWithProviders } from '@/test/render';
import { CardPreview } from './SidePanel';

it('shows no state and no badge before the workspace exists', () => {
  renderWithProviders(
    <CardPreview
      title="Preview"
      label="Firefox"
      os="linux"
      name="box"
      description="A browser."
      size="2 vCPU, 4 Gi"
      protocol="kasmvnc"
    />,
  );
  expect(screen.queryByText(en.portal.phase.Running)).toBeNull();
  expect(screen.getByText('A browser.')).not.toHaveClass('truncate');
  expect(screen.getByText('KasmVNC')).not.toHaveClass('chip');
});
