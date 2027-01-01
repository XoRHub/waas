// Maps the browser locale to a guacd RDP `server-layout` value, so the
// keyboard layout defaults to "auto" (the client's own layout) without
// the user configuring anything. An explicit template/user server-layout
// still wins — this is only the default the platform sends when none is
// set (see wwt ClientLayout). The values match the server-layout enum in
// operator/pkg/params.

// BCP-47 language(-region) → guacd server-layout. Longest keys first.
const LAYOUT_MAP: Record<string, string> = {
  'fr-CA': 'fr-ca-qwerty',
  'fr-CH': 'fr-ch-qwertz',
  'fr-BE': 'fr-be-azerty',
  'de-CH': 'de-ch-qwertz',
  'en-GB': 'en-gb-qwerty',
  'pt-BR': 'pt-br-qwerty',
  'es-419': 'es-latam-qwerty',
  fr: 'fr-fr-azerty',
  de: 'de-de-qwertz',
  en: 'en-us-qwerty',
  es: 'es-es-qwerty',
  it: 'it-it-qwerty',
  pt: 'pt-pt-qwerty',
  nl: 'nl-nl-qwerty',
  no: 'no-no-qwerty',
  sv: 'sv-se-qwerty',
  da: 'da-dk-qwerty',
  pl: 'pl-pl-qwertz',
  hu: 'hu-hu-qwertz',
  cs: 'cs-cz-qwertz',
  ro: 'ro-ro-qwerty',
  tr: 'tr-tr-qwerty',
  ja: 'ja-jp-qwerty',
};

/** Detects the guacd RDP server-layout from the browser locales. */
export function detectServerLayout(): string {
  const locales = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const raw of locales) {
    if (!raw) continue;
    // Try the full tag (fr-CA), then the language subtag (fr).
    const exact = Object.keys(LAYOUT_MAP).find((k) => k.toLowerCase() === raw.toLowerCase());
    if (exact) return LAYOUT_MAP[exact];
    const lang = raw.split('-')[0].toLowerCase();
    if (LAYOUT_MAP[lang]) return LAYOUT_MAP[lang];
  }
  return 'en-us-qwerty';
}

// Keyboard Lock API (Chromium only): not in lib.dom typings.
type KeyboardLock = { lock(keys?: string[]): Promise<void>; unlock(): void };

const keyboardLock = () => (navigator as { keyboard?: KeyboardLock }).keyboard;

/** Locks OS/browser-reserved keys (Meta, Alt+Tab…) while fullscreen, else unlocks. */
export function syncKeyboardLock(): void {
  const kb = keyboardLock();
  if (!kb) return;
  if (document.fullscreenElement) kb.lock().catch(() => {});
  else kb.unlock();
}

/** Keeps the lock in step with the Fullscreen API (session menu button, Esc); returns the cleanup. */
export function bindKeyboardLock(): () => void {
  // The overlay remounts on reconnect while still fullscreen: no fullscreenchange fires.
  syncKeyboardLock();
  document.addEventListener('fullscreenchange', syncKeyboardLock);
  return () => {
    document.removeEventListener('fullscreenchange', syncKeyboardLock);
    keyboardLock()?.unlock();
  };
}

/** A keysym as stored in the keyRemap preference: lowercase hex ("0xffeb"). */
export const keysymHex = (keysym: number) => `0x${keysym.toString(16)}`;

/** The keysym of a typed character, as guacamole-common-js derives it:
 *  Latin-1 is its code point, the rest of Unicode is offset. */
export function charKeysym(char: string): number {
  const cp = char.codePointAt(0) ?? 0;
  return cp <= 0xff ? cp : 0x1000000 + cp;
}

/** The keysym to send for `keysym` under the user's keyRemap preference. */
export function remapKeysym(keysym: number, table?: Record<string, string>): number {
  const to = table?.[keysymHex(keysym)];
  return to ? parseInt(to, 16) : keysym;
}

// Well-known X11 keysyms (keysymdef.h): the remap targets, and the names
// shown for captured keys. The hint (select labels only) tells which physical
// key guacamole-common-js reports as that keysym: Windows/Command is Meta, not Super.
export const KEYSYM_PRESETS: { keysym: string; name: string; hint?: string }[] = [
  { keysym: '0xffeb', name: 'Super_L' },
  { keysym: '0xffec', name: 'Super_R' },
  { keysym: '0xffe7', name: 'Meta_L', hint: 'Windows/Command' },
  { keysym: '0xffe8', name: 'Meta_R', hint: 'Windows/Command' },
  { keysym: '0xffe9', name: 'Alt_L' },
  { keysym: '0xffea', name: 'Alt_R' },
  { keysym: '0xfe03', name: 'AltGr (ISO_Level3_Shift)' },
  { keysym: '0xffe3', name: 'Control_L' },
  { keysym: '0xffe4', name: 'Control_R' },
  { keysym: '0xffe1', name: 'Shift_L' },
  { keysym: '0xffe2', name: 'Shift_R' },
  { keysym: '0xffe5', name: 'Caps_Lock' },
  { keysym: '0xff67', name: 'Menu' },
  { keysym: '0xff1b', name: 'Escape' },
  { keysym: '0xff09', name: 'Tab' },
  { keysym: '0xff0d', name: 'Return' },
  { keysym: '0xff08', name: 'BackSpace' },
  { keysym: '0xffff', name: 'Delete' },
  { keysym: '0xff63', name: 'Insert' },
  { keysym: '0xff50', name: 'Home' },
  { keysym: '0xff57', name: 'End' },
  { keysym: '0xff61', name: 'Print' },
  { keysym: '0x20', name: 'space' },
  { keysym: '0xff51', name: 'Left' },
  { keysym: '0xff52', name: 'Up' },
  { keysym: '0xff53', name: 'Right' },
  { keysym: '0xff54', name: 'Down' },
  { keysym: '0xff55', name: 'Page_Up' },
  { keysym: '0xff56', name: 'Page_Down' },
  { keysym: '0xff7f', name: 'Num_Lock' },
  { keysym: '0xff14', name: 'Scroll_Lock' },
  { keysym: '0xff13', name: 'Pause' },
  ...Array.from({ length: 12 }, (_, i) => ({ keysym: keysymHex(0xffbe + i), name: `F${i + 1}` })),
];

/** A remap rule before the user picks its source key. */
export const NEW_KEY_RULE = { source: '', target: KEYSYM_PRESETS[0].keysym };

/** Display name of a stored keysym: preset name, the character it types, else the hex. */
export function keysymName(hex: string): string {
  const preset = KEYSYM_PRESETS.find((p) => p.keysym === hex);
  if (preset) return preset.name;
  const k = parseInt(hex, 16);
  // Latin-1 keysyms are their code point; Unicode ones are offset by 0x1000000.
  if ((k > 0x20 && k < 0x7f) || (k >= 0xa0 && k <= 0xff)) return String.fromCharCode(k);
  if (k >= 0x1000100 && k <= 0x110ffff) return String.fromCodePoint(k - 0x1000000);
  return hex;
}
