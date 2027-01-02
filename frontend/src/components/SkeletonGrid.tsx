// SkeletonGrid mirrors the layout (cards, or rows with `list`) while the
// data loads, so the page doesn't jump when the real ones replace it.
export function SkeletonGrid({ count = 6, list = false }: { count?: number; list?: boolean }) {
  if (list) {
    return (
      <div
        className="panel animate-pulse divide-y divide-line motion-reduce:animate-none"
        aria-hidden
      >
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="flex h-18 items-center gap-4 px-3.5">
            <div className="size-10 rounded-control bg-soft" />
            <div className="h-5 w-40 rounded-chip bg-line" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="card-grid animate-pulse motion-reduce:animate-none" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="panel flex flex-col">
          <div className="h-[122px] rounded-t-card bg-soft" />
          <div className="space-y-3 p-4.5">
            <div className="h-5 w-32 rounded-chip bg-line" />
            <div className="h-3 w-full rounded-chip bg-soft" />
            <div className="h-5 w-16 rounded-chip bg-soft" />
            <div className="h-9 rounded-control bg-line" />
          </div>
        </div>
      ))}
    </div>
  );
}
