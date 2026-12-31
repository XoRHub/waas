import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import Guacamole from 'guacamole-common-js';
import { useLatest } from '@/hooks/useLatest';
import { addButton, removeButton, rowInput } from '@/components/KeyValueEditor';
import {
  charKeysym,
  KEYSYM_PRESETS,
  keysymHex,
  keysymName,
  type NEW_KEY_RULE,
} from '@/lib/keyboard';

const CAPTURE = '__capture__';
const KEYBOARD = '⌨';

/** The character a keysym types, '' for a named key or none. */
const charOf = (hex: string) =>
  hex && !KEYSYM_PRESETS.some((p) => p.keysym === hex) && keysymName(hex) !== hex
    ? keysymName(hex)
    : '';

/**
 * One key of a rule (hex keysym, '' for none yet). Three ways to say
 * which, none needing a keysym name: pick a named key in the list, type
 * its character in the box, or press the key itself (the ⌨ button, also
 * the list's last entry).
 */
function KeyPicker({
  label,
  value,
  onChange: report,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const { t } = useTranslation();
  // The key already chosen is no change: a held key repeats, and a rule is saved at each change.
  const onChange = (v: string) => {
    if (v !== value) report(v);
  };
  // What a composition (dead key, IME) shows in the box until it ends.
  const [composing, setComposing] = useState<string | null>(null);
  const char = charOf(value);
  // The box shows the last character: the one typed is the other one, wherever the caret was.
  const typed = (text: string) => {
    const c = Array.from(text).find((c) => c !== char);
    if (c) onChange(keysymHex(charKeysym(c)));
  };
  const captureRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const returnFocus = useRef(false);
  const [capturing, setCapturing] = useState(false);
  // Read when the key comes: a new identity must not restart the capture.
  const latest = useLatest(onChange);

  useEffect(() => {
    const button = captureRef.current;
    if (!capturing || !button) return;
    // Safari does not focus a clicked control: the keys must land on the button.
    button.focus();
    // The same keysym translation the session's Guacamole.Keyboard applies.
    // Only bound while capturing: an armed Keyboard swallows Enter/Space.
    const kb = new Guacamole.Keyboard(button);
    kb.onkeydown = (keysym) => {
      returnFocus.current = true; // not on blur-cancel: focus moved on purpose
      latest.current(keysymHex(keysym));
      setCapturing(false);
    };
    // The captured key must not reach window: Escape would close the session menu.
    const stop = (e: KeyboardEvent) => e.stopPropagation();
    button.addEventListener('keydown', stop);
    return () => {
      button.removeEventListener('keydown', stop);
      kb.onkeydown = null;
      // Releases the held key, clearing its auto-repeat timer (it would call the null handlers).
      kb.reset();
    };
  }, [capturing, latest]);

  // The capture button unmounts: give the focus back to the list.
  useEffect(() => {
    if (!capturing && returnFocus.current) {
      returnFocus.current = false;
      selectRef.current?.focus();
    }
  }, [capturing]);

  if (capturing) {
    return (
      <button
        ref={captureRef}
        type="button"
        aria-label={t('keyRemap.pressKeyLabel')}
        onBlur={() => setCapturing(false)}
        className={`min-w-36 flex-1 truncate text-left ${rowInput}`}
      >
        {t('keyRemap.pressKey')}
      </button>
    );
  }
  return (
    // Wide enough to read a key's name: in the session menu the two keys of a new rule wrap.
    <div className="flex min-w-48 flex-1 items-center gap-1">
      <select
        ref={selectRef}
        aria-label={label}
        className={`min-w-0 flex-1 ${rowInput}`}
        value={value}
        onChange={(e) =>
          e.target.value === CAPTURE ? setCapturing(true) : onChange(e.target.value)
        }
        onKeyDown={(e) => {
          // A character typed on the list is the key wanted, not a search
          // among the names: the browser's type-ahead turns "a" into Alt_L.
          // Space opens the list, and a shortcut stays the browser's.
          const shortcut = (e.ctrlKey || e.metaKey || e.altKey) && !e.getModifierState('AltGraph');
          if (e.key.length !== 1 || e.key === ' ' || shortcut) return;
          e.preventDefault();
          onChange(keysymHex(charKeysym(e.key)));
        }}
      >
        {placeholder && <option value="">{placeholder}</option>}
        {value && !KEYSYM_PRESETS.some((p) => p.keysym === value) && (
          <option value={value}>{keysymName(value)}</option>
        )}
        <optgroup label={t('keyRemap.named')}>
          {KEYSYM_PRESETS.map((p) => (
            <option key={p.keysym} value={p.keysym}>
              {p.hint ? `${p.name} (${p.hint})` : p.name}
            </option>
          ))}
        </optgroup>
        {/* Last: a closed native select fires change on ArrowDown, which must not start a capture. */}
        <optgroup label={t('keyRemap.other')}>
          <option value={CAPTURE}>
            {KEYBOARD} {t('keyRemap.capture')}
          </option>
        </optgroup>
      </select>
      {/* A box of its own: an open native list keeps the keys to itself, and
          a touch keyboard only comes up for a text field. */}
      <input
        type="text"
        aria-label={t('keyRemap.charFor', { field: label })}
        title={t('keyRemap.charFor', { field: label })}
        placeholder={t('keyRemap.charHint')}
        className={`w-12 shrink-0 text-center ${rowInput}`}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        value={composing ?? char}
        onFocus={(e) => e.target.select()}
        onCompositionStart={(e) => setComposing(e.currentTarget.value)}
        onCompositionEnd={(e) => {
          setComposing(null);
          typed(e.currentTarget.value);
        }}
        onChange={(e) =>
          composing === null ? typed(e.target.value) : setComposing(e.target.value)
        }
      />
      <button
        type="button"
        onClick={() => setCapturing(true)}
        className={`shrink-0 ${addButton}`}
        aria-label={t('keyRemap.captureFor', { field: label })}
        title={t('keyRemap.captureFor', { field: label })}
      >
        {KEYBOARD}
      </button>
    </div>
  );
}

/**
 * The user's key remap (source keysym → sent keysym, hex strings): one
 * controlled editor shared by the profile page and the session overlay.
 */
export function KeyRemapEditor({
  value,
  onChange,
  draft: [{ source, target }, setDraft],
}: {
  value: Record<string, string>;
  onChange: (value: Record<string, string>) => void;
  /** The rule being built: the caller's, as the session menu unmounts this. */
  draft: [typeof NEW_KEY_RULE, Dispatch<SetStateAction<typeof NEW_KEY_RULE>>];
}) {
  const { t } = useTranslation();
  const setSource = (source: string) => setDraft((d) => ({ ...d, source }));
  const setTarget = (target: string) => setDraft((d) => ({ ...d, target }));

  const rules = Object.entries(value);

  return (
    <div className="space-y-2">
      {rules.length === 0 && <p className="text-xs text-muted">{t('keyRemap.empty')}</p>}
      {rules.map(([from, to]) => (
        // Wraps in the session menu: a key's name stays readable next to the three controls.
        <div key={from} className="flex flex-wrap items-center gap-2">
          <span className={`min-w-20 flex-1 truncate ${rowInput}`}>{keysymName(from)}</span>
          <span aria-hidden>→</span>
          <KeyPicker
            label={t('keyRemap.targetFor', { key: keysymName(from) })}
            value={to}
            onChange={(v) => onChange({ ...value, [from]: v })}
          />
          <button
            type="button"
            onClick={() => onChange(Object.fromEntries(rules.filter(([k]) => k !== from)))}
            className={removeButton}
            aria-label={t('app.delete')}
          >
            ✕
          </button>
        </div>
      ))}
      {/* One frame around the two keys and their button: a rule only exists once added. */}
      <div
        role="group"
        aria-label={t('keyRemap.newRule')}
        className="flex flex-wrap items-center gap-2 rounded-control border border-dashed border-line-strong p-2"
      >
        {/* Keys the browser never receives (Super…) cannot be pressed: they are in the list. */}
        <KeyPicker
          label={t('keyRemap.source')}
          placeholder={t('keyRemap.pickKey')}
          value={source}
          onChange={setSource}
        />
        <span aria-hidden>→</span>
        <KeyPicker label={t('keyRemap.target')} value={target} onChange={setTarget} />
        <button
          type="button"
          disabled={!source}
          onClick={() => {
            onChange({ ...value, [source]: target });
            setSource('');
          }}
          className="btn-primary w-full px-2 text-xs"
          title={source ? undefined : t('keyRemap.addFirst')}
        >
          <span aria-hidden>+</span> {t('keyRemap.add')}
        </button>
      </div>
      <p className="text-[11px] text-muted">{t('keyRemap.howTo', { sign: KEYBOARD })}</p>
    </div>
  );
}
