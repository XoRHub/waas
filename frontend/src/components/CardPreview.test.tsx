// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import en from '@/i18n/locales/en.json';
import { renderWithProviders } from '@/test/render';
import { CardPreview } from './CardPreview';

it('shows the state and the badge of a running workspace, neither before it exists', () => {
  const card = (ready: boolean) => (
    <CardPreview
      title="Preview"
      label="Firefox"
      logo={null}
      name="box"
      description="A browser."
      specs="2 vCPU, 4 Gi"
      protocols={['kasmvnc']}
      ready={ready}
    />
  );
  const { rerender } = renderWithProviders(card(true));
  expect(screen.getByText(en.portal.phase.Running)).toBeInTheDocument();
  expect(screen.getByText('A browser.')).toHaveClass('truncate');
  expect(screen.getByText('KasmVNC')).toHaveClass('chip');

  rerender(card(false));
  expect(screen.queryByText(en.portal.phase.Running)).toBeNull();
  expect(screen.getByText('A browser.')).not.toHaveClass('truncate');
  expect(screen.getByText('KasmVNC')).not.toHaveClass('chip');
});
