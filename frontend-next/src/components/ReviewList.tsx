import type { ReactNode } from 'react';

/** What a stepped form is about to create, one line per choice. */
export function ReviewList({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <dl className="divide-y divide-line text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="gap-4 py-2.5 sm:flex">
          <dt className="shrink-0 font-semibold text-ink sm:w-44">{label}</dt>
          <dd className="min-w-0 break-words text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
