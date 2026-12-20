import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import Guacamole from 'guacamole-common-js';
import { removeButton, rowInput } from '@/components/KeyValueEditor';
import { KEYSYM_PRESETS, keysymHex, keysymName } from '@/lib/keyboard';

const CAPTURE = '__capture__';

function KeysymSelect({
  label,
  value,
  onChange,
  placeholder,
  children,
  ref,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  /** Options after the presets: a native select fires change on ArrowDown, so the capture sentinel must come last. */
  children?: ReactNode;
  ref?: Ref<HTMLSelectElement>;
}) {
  return (
    <select
      ref={ref}
      aria-label={label}
      className={`min-w-0 flex-1 ${rowInput}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {placeholder && <option value="">{placeholder}</option>}
      {KEYSYM_PRESETS.map((p) => (
        <option key={p.keysym} value={p.keysym}>
          {p.hint ? `${p.name} (${p.hint})` : p.name}
        </option>
      ))}
      {children}
    </select>
  );
}

/**
 * The user's key remap (source keysym → sent keysym, hex strings): one
 * controlled editor shared by the profile page and the session overlay.
 */
export function KeyRemapEditor({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (value: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const captureRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const returnFocus = useRef(false);
  const [source, setSource] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [target, setTarget] = useState(KEYSYM_PRESETS[0].keysym);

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
      setSource(keysymHex(keysym));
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
  }, [capturing]);

  // The captured button unmounts: give the focus back to the source select.
  useEffect(() => {
    if (!capturing && returnFocus.current) {
      returnFocus.current = false;
      selectRef.current?.focus();
    }
  }, [capturing]);

  const rules = Object.entries(value);

  return (
    <div className="space-y-2">
      {rules.length === 0 && <p className="text-xs text-slate-400">{t('keyRemap.empty')}</p>}
      {rules.map(([from, to]) => (
        <div key={from} className="flex items-center gap-2">
          <span className={`min-w-0 flex-1 truncate ${rowInput}`}>{keysymName(from)}</span>
          <span aria-hidden>→</span>
          <KeysymSelect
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
      <div className="flex items-center gap-2">
        {capturing ? (
          <button
            ref={captureRef}
            type="button"
            aria-label={t('keyRemap.pressKeyLabel')}
            onBlur={() => setCapturing(false)}
            className={`min-w-0 flex-1 truncate text-left ${rowInput}`}
          >
            {t('keyRemap.pressKey')}
          </button>
        ) : (
          // Keys the browser never receives (Super…) cannot be captured: pick them in the list.
          <KeysymSelect
            label={t('keyRemap.source')}
            placeholder={t('keyRemap.pickKey')}
            ref={selectRef}
            value={source ?? ''}
            onChange={(v) => (v === CAPTURE ? setCapturing(true) : setSource(v || null))}
          >
            {source && !KEYSYM_PRESETS.some((p) => p.keysym === source) && (
              <option value={source}>{keysymName(source)}</option>
            )}
            <option value={CAPTURE}>⌨ {t('keyRemap.capture')}</option>
          </KeysymSelect>
        )}
        <span aria-hidden>→</span>
        <KeysymSelect label={t('keyRemap.target')} value={target} onChange={setTarget} />
        <button
          type="button"
          disabled={!source}
          onClick={() => {
            onChange({ ...value, [source!]: target });
            setSource(null);
          }}
          className={`${removeButton} disabled:opacity-50`}
          aria-label={t('keyRemap.add')}
          title={t('keyRemap.add')}
        >
          +
        </button>
      </div>
    </div>
  );
}
