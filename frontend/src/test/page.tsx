import type { ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation, useNavigate } from 'react-router';
import { renderWithProviders } from './render';

const Browser = () => {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return (
    <>
      <span data-testid="path">{pathname + search}</span>
      <span data-testid="tab">{state?.tab}</span>
      <button onClick={() => navigate(-1)}>browser back</button>
      <button onClick={() => navigate(1)}>browser forward</button>
      <button onClick={() => void queryClient.invalidateQueries()}>poll</button>
    </>
  );
};

/** Renders a page on its route, as the app does: leaving it unmounts it. */
export const renderPage = (route: string, page: ReactElement, path: string | string[]) =>
  renderWithProviders(
    <>
      <Routes>
        <Route path={route} element={page} />
        <Route path="*" element={null} />
      </Routes>
      <Browser />
    </>,
    path,
  );

/** The name of a tab, with or without the mark of a change not saved yet. */
export const tabName = (label: string) =>
  new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( changed)?$`);

export const address = () => screen.getByTestId('path').textContent;
/** The portal tab the current history entry opens. */
export const portalTab = () => screen.getByTestId('tab').textContent;
export const browserBack = () =>
  userEvent.click(screen.getByRole('button', { name: 'browser back' }));
export const browserForward = () =>
  userEvent.click(screen.getByRole('button', { name: 'browser forward' }));
/** Reads everything again, as an event of the server would. */
export const poll = () => userEvent.click(screen.getByRole('button', { name: 'poll' }));
/** A form opened on the cached item is locked until it is read again, then
 * starts over: what a test does to it before that is lost. jsdom ignores
 * `inert`. */
export const unlocked = () =>
  waitFor(() => expect(document.querySelector('.form-locked')).toBeNull());
export const leftTo = (path: string) => waitFor(() => expect(address()).toBe(path));
