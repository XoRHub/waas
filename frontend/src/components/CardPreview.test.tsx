// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import en from '@/i18n/locales/en.json';
import { renderWithProviders } from '@/test/render';
import type { ProtocolMeta } from '@/types';
import { CardPreview } from './CardPreview';

const { experimental } = en.admin.templatesPage;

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
      meta={[{ name: 'kasmvnc', experimental: true } as ProtocolMeta]}
    />
  );
  const { rerender } = renderWithProviders(card(true));
  expect(screen.getByText(en.portal.phase.Running)).toBeInTheDocument();
  expect(screen.getByText('A browser.')).toHaveAttribute('title', 'A browser.');
  // The badge alone carries the experimental mark.
  expect(screen.getByText('KasmVNC')).toContainElement(screen.getByText(experimental));

  rerender(card(false));
  expect(screen.queryByText(en.portal.phase.Running)).toBeNull();
  expect(screen.getByText('A browser.')).not.toHaveAttribute('title');
  expect(screen.getByText('KasmVNC')).toBeInTheDocument();
  expect(screen.queryByText(experimental)).toBeNull();
});
