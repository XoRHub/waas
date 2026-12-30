// SkeletonGrid mirrors the card layout while the list loads, so the page
// doesn't jump when real cards replace it.
export function SkeletonGrid({ count = 6 }: { count?: number }) {
  return (
    <div className="card-grid animate-pulse motion-reduce:animate-none" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="panel flex flex-col">
          <div className="h-[122px] rounded-t-card bg-soft" />
          <div className="space-y-3 p-4.5">
            <div className="h-5 w-32 rounded bg-line" />
            <div className="h-3 w-full rounded bg-soft" />
            <div className="h-5 w-16 rounded-chip bg-soft" />
            <div className="h-9 rounded-control bg-line" />
          </div>
        </div>
      ))}
    </div>
  );
}
