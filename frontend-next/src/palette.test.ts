import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>(['./**/*.{ts,tsx}', '!./palette.test.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const HUES =
  'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const UTILITIES =
  'text|bg|border(?:-[xytrblse])?|divide|ring|ring-offset|outline|accent|caret|fill|stroke|from|via|to|shadow|decoration|placeholder';
const RAW_COLOR = new RegExp(
  `(?<![\\w-])(?:${UTILITIES})-(?:(?:${HUES})-\\d{2,3}|white|black|\\[(?:#|rgb|hsl|oklch))(?:/\\d+)?`,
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
  it('come from tokens.css, never from the raw Tailwind palette', () => {
    const found = Object.entries(sources).flatMap(([file, source]) =>
      [...source.matchAll(RAW_COLOR)].map(([color]) => `${file}: ${color}`),
    );
    expect([...new Set(found)].sort()).toEqual(ALLOWED);
  });
});
