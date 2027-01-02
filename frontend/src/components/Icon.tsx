const PATHS = {
  alert: 'M12 4l9 16H3zM12 10v4M12 17v.2',
  box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  cards: 'M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  chevron: 'M6 9l6 6 6-6',
  clipboard: 'M8 5H5v16h14V5h-3M8 3h8v4H8z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2',
  close: 'M6 6l12 12M18 6L6 18',
  file: 'M6 3h8l4 4v14H6zM9 12h6M9 16h6',
  flask: 'M9 3h6M10 3v6L4.8 18a2 2 0 0 0 1.8 3h10.8a2 2 0 0 0 1.8-3L14 9V3M7.5 15h9',
  folder: 'M3 6h6l2 2h10v11H3z',
  fullscreen: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5M12 7.6v.2',
  key: 'M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8M11 12l8-8M16 7l3 3',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M8 14h8',
  list: 'M4 7h16M4 12h16M4 17h16',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  pause: 'M9 6v12M15 6v12',
  pin: 'M9 4h6l-1 6 3 3v2H7v-2l3-3zM12 15v6',
  power: 'M12 4v8M7.5 7a7 7 0 1 0 9 0',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  screen: 'M3 4h18v12H3zM12 16v4M8 20h8',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  sound: 'M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6',
  split: 'M4 5h16v14H4zM12 5v14',
  swap: 'M4 8h13l-3-3M20 16H7l3 3',
  terminal: 'M3 4h18v16H3zM7 9l3 3-3 3M13 15h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
};

export type IconName = keyof typeof PATHS;

/** A line icon in the color of the text around it, always decorative. */
export function Icon({
  name,
  className = 'size-5',
  strokeWidth = 1.8,
}: {
  name: IconName;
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

/** The lock in a line of text. Give `label` where no words beside it say it. */
export function LockMark({ label }: { label?: string }) {
  const icon = <Icon name="lock" className="inline size-3.5 align-text-bottom" />;
  return label ? (
    <span role="img" aria-label={label} title={label}>
      {icon}
    </span>
  ) : (
    icon
  );
}
