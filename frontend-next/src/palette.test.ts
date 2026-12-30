import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>(['./**/*.{ts,tsx}', '!./palette.test.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const HUES =
  'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|mauve|olive|mist|taupe';
const UTILITIES =
  'text|bg|border(?:-[xytrblse])?|divide|ring|ring-offset|inset-ring|outline|accent|caret|fill|stroke|from|via|to|shadow|inset-shadow|drop-shadow|text-shadow|decoration|placeholder';
// A palette class, a literal or named colour in brackets, a [color:...] value,
// or a --color-* variable (@theme inline does not emit those for the tokens).
const RAW_COLOR = new RegExp(
  [
    `(?<![\\w-])(?:${UTILITIES})-(?:(?:${HUES})-\\d{2,3}|white|black|\\[(?:#|rgb|hsl|hwb|lab|lch|oklab|oklch|[a-z]+(?=\\])))(?:/\\d+)?`,
    '\\[(?:[a-z-]+-)?color:',
    '\\(--color-[\\w-]+',
  ].join('|'),
  'g',
);

// Black in both themes: what sits behind a remote desktop, and the dialog scrim.
const ALLOWED = [
  './components/DesktopPane.tsx: bg-black',
  './components/Dialog.tsx: bg-black/40',
  './pages/ConnectPage.tsx: bg-black',
  './pages/SplitViewPage.tsx: bg-black',
];

describe('colors', () => {
  it.each([
    'bg-mauve-500',
    'text-olive-50/40',
    'border-t-mist-200',
    'fill-taupe-950',
    'inset-ring-red-500',
    'inset-shadow-black',
    'drop-shadow-blue-600',
    'text-shadow-white',
    'bg-[#fff]',
    'text-[rebeccapurple]',
    'text-[color:red]',
    'hover:[background-color:red]',
    'bg-(--color-red-500)',
    'fill-[var(--color-blue-600)]',
  ])('flags %s', (sample) => {
    expect(sample.match(RAW_COLOR)).not.toBeNull();
  });

  it.each(['bg-surface', 'text-[11px]', 'shadow-card', 'bg-[url(x.png)]', 'var(--waas-ink)'])(
    'accepts %s',
    (sample) => {
      expect(sample.match(RAW_COLOR)).toBeNull();
    },
  );

  it('come from tokens.css, never from the raw Tailwind palette', () => {
    const found = Object.entries(sources).flatMap(([file, source]) =>
      [...source.matchAll(RAW_COLOR)].map(([color]) => `${file}: ${color}`),
    );
    expect([...new Set(found)].sort()).toEqual(ALLOWED);
  });
});
