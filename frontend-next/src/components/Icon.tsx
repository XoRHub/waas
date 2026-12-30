const PATHS = {
  alert: 'M12 4l9 16H3zM12 10v4M12 17v.2',
  cards: 'M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z',
  chevron: 'M6 9l6 6 6-6',
  flask: 'M9 3h6M10 3v6L4.8 18a2 2 0 0 0 1.8 3h10.8a2 2 0 0 0 1.8-3L14 9V3M7.5 15h9',
  folder: 'M3 6h6l2 2h10v11H3z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5M12 7.6v.2',
  key: 'M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8M11 12l8-8M16 7l3 3',
  list: 'M4 7h16M4 12h16M4 17h16',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  pause: 'M9 6v12M15 6v12',
  power: 'M12 4v8M7.5 7a7 7 0 1 0 9 0',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  screen: 'M3 4h18v12H3zM12 16v4M8 20h8',
  terminal: 'M3 4h18v16H3zM7 9l3 3-3 3M13 15h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
};

/** A line icon in the color of the text around it, always decorative. */
export function Icon({
  name,
  className = 'size-5',
  strokeWidth = 1.8,
}: {
  name: keyof typeof PATHS;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
