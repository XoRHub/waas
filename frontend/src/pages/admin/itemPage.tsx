import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { UseQueryResult } from '@tanstack/react-query';
import { FormPanel, FormStatus } from '@/components/FormPage';
import { useLatch } from '@/hooks/useLatch';
import type { ObjectVersion } from '@/types';

// The page of an item of an admin list, new (no name in the address) or
// stored.

/**
 * Where an item of the list at `list` is edited. "new" is a name the server
 * accepts, and the address of the creation: an item so named says in the
 * query that it exists.
 */
export const itemPath = (list: string) => (name?: string) =>
  name === undefined
    ? `${list}/new`
    : name === 'new'
      ? `${list}/new?existing`
      : `${list}/${encodeURIComponent(name)}`;

/** The name the address says: none for a creation. */
export function useItemName() {
  const params = useParams();
  const [search] = useSearchParams();
  return params.name ?? (search.has('existing') ? 'new' : undefined);
}

/**
 * The stored item a page opened on. A save sends the whole item back: not
 * one cached before the page opened. And the form keeps the one it opened
 * on, whatever the list becomes: read again, it must not write over what is
 * being typed, nor close the form. Until the list is read again, `opened` is the
 * cached item and `locked` says so: to show in a FormLock, never to save.
 */
export function useOpenedItem<T extends { name: string }>(
  list: UseQueryResult<{ data: T[] }>,
  name?: string,
) {
  return useOpened(
    list,
    list.data?.data.find((item) => item.name === name),
  );
}

/** The same of any read: `found` is the item in what it answered. */
export function useOpened<T>(list: UseQueryResult<unknown>, found?: T) {
  const fresh = list.isSuccess && list.isFetchedAfterMount;
  const [opened, setOpened] = useState<T>();
  if (!opened && fresh && found) setOpened(found);
  const cached = !fresh && !list.isError ? found : undefined;
  return { opened: opened ?? cached, locked: !opened && !!cached, fresh };
}

/** Which state of the item its form opened on: sent back with the save, which
 * the server refuses once the item changed. */
export const versionOf = (opened?: ObjectVersion): ObjectVersion => ({
  uid: opened?.uid,
  generation: opened?.generation,
});

/**
 * useOpenedItem for a page whose save is a PUT: creating over an unread list
 * could replace an item, so a creation (no `name`) waits for the list too.
 * `missing`: no form to show (yet). `lock`: the props of its FormLock.
 */
export function useOpenedOrNew<T extends { name: string }>(
  list: UseQueryResult<{ data: T[] }>,
  name?: string,
) {
  const { opened, locked, fresh } = useOpenedItem(list, name);
  // Latched: a later failed read must not close the form.
  const listed = useLatch(fresh);
  const blank = name === undefined;
  const missing = blank ? !listed && !list.isSuccess : !opened;
  return {
    opened,
    fresh,
    missing,
    lock: { locked: blank ? !listed && !missing : locked, blank },
  };
}

/** The read answered that the item is not there: deleted since it was listed,
 * which is said so, not shown as a failure to retry. */
export const isGone = (read: UseQueryResult<unknown>) =>
  (read.error as { problem?: { status?: number } } | null)?.problem?.status === 404;

/** In place of the form of a stored item that is not there (yet). */
export function ItemStatus({
  back,
  onBack,
  name,
  list,
  fresh,
  notFound,
}: {
  back: string;
  onBack: () => void;
  name: string;
  list: UseQueryResult<unknown>;
  fresh: boolean;
  notFound: string;
}) {
  const { t } = useTranslation();
  return (
    <FormPanel back={back} onBack={onBack} title={name}>
      <FormStatus
        pending={!fresh}
        error={!fresh && list.isError && t('app.error')}
        notFound={notFound}
        onRetry={() => void list.refetch()}
      />
    </FormPanel>
  );
}
