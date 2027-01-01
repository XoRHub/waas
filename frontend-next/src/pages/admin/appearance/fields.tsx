import { useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import {
  MAX_LINKS,
  NEW_LINK,
  slotTypes,
  TEXT_LIMITS,
  textAccepted,
  urlAccepted,
} from '@/lib/appearance';
import type { BrandingSlot } from '@/lib/branding';
import type { BrandingLink } from '@/types';

export const LINK = 'focus-ring rounded-control text-sm text-ink underline underline-offset-4';
export const VISIBILITIES = ['everywhere', 'before-sign-in', 'after-sign-in'];

const useTp = () => {
  const { t } = useTranslation();
  return (key: string, params?: Record<string, string | number>) =>
    t(`admin.appearancePage.${key}`, params ?? {});
};

/** A heading inside a tab, with what it is about. */
export function Section({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mt-2 border-t border-line pt-4">
      <h2 className="text-base font-bold text-ink">{title}</h2>
      {hint && <p className="mt-1 text-sm text-muted">{hint}</p>}
    </div>
  );
}

/** One image slot: the file picker, showing the image it holds, and the way
 * to empty it. `tone`: the surface the image is meant for. */
export function ImagePick({
  slot,
  label,
  src,
  tone = 'bg-surface text-ink',
  onPick,
  onRemove,
}: {
  slot: BrandingSlot;
  label: string;
  /** The image the slot shows now, picked or stored. */
  src?: string;
  tone?: string;
  onPick: (file: File) => void;
  onRemove: () => void;
}) {
  const tp = useTp();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col items-start gap-1">
      <label
        className={`relative flex min-h-16 min-w-36 cursor-pointer flex-col items-center justify-center gap-1 rounded-control border border-dashed border-line-strong px-3.5 py-2 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus ${tone}`}
      >
        <input
          ref={input}
          type="file"
          accept={slotTypes(slot).join(',')}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // The same file can be picked again after a removal.
            e.target.value = '';
            if (file) onPick(file);
          }}
        />
        {src && <img src={src} alt="" className="max-h-8 max-w-28 object-contain" />}
        <span>{label}</span>
      </label>
      {src && (
        <button
          type="button"
          onClick={() => {
            onRemove();
            // This button goes with the image: the focus stays on its slot.
            input.current?.focus();
          }}
          aria-label={tp('removeNamed', { name: label })}
          className={LINK}
        >
          {tp('remove')}
        </button>
      )}
    </div>
  );
}

/** Colors to pick from, each a button under its name, then any other one. */
export function Swatches({
  options,
  value,
  onChange,
  other,
}: {
  options: readonly (readonly [name: string, color: string])[];
  value: string;
  onChange: (color: string) => void;
  /** The name of the free color picker; without one, the options only. */
  other?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {options.map(([name, color]) => (
        <button
          key={color}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={value.toLowerCase() === color}
          onClick={() => onChange(color)}
          style={{ background: color }}
          className="focus-ring size-7 rounded-chip border border-line-strong aria-pressed:outline-2 aria-pressed:outline-offset-2 aria-pressed:outline-ink"
        />
      ))}
      {other && (
        <input
          type="color"
          aria-label={other}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="focus-ring h-7 w-10.5 cursor-pointer rounded-chip border border-line-strong bg-surface p-0.5"
        />
      )}
    </div>
  );
}

/** One choice among a few, each drawn above its name. */
export function Choices<T extends string>({
  options,
  value,
  onChange,
}: {
  /** `radius`: the card's own corners, when they are what is being chosen. */
  options: { value: T; label: string; sample: ReactNode; radius?: string }[];
  value: string;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div className="flex flex-wrap gap-3">
      {options.map((option) => (
        <label
          key={option.value}
          className="relative flex w-24 cursor-pointer flex-col gap-1.5 text-sm text-ink"
        >
          <input
            type="radio"
            name={name}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="peer absolute inset-0 size-full cursor-pointer opacity-0"
          />
          <span
            aria-hidden
            style={{ borderRadius: option.radius }}
            className="block overflow-hidden rounded-chip border border-line-strong peer-checked:outline-2 peer-checked:outline-offset-2 peer-checked:outline-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"
          >
            {option.sample}
          </span>
          <span className="peer-checked:font-bold">{option.label}</span>
        </label>
      ))}
    </div>
  );
}

/** The footer links: a label, an address or none, who sees it and where. */
export function FooterLinksEditor({
  links,
  onChange,
}: {
  links: BrandingLink[];
  onChange: (links: BrandingLink[]) => void;
}) {
  const tp = useTp();
  const patch = (index: number, change: Partial<BrandingLink>) =>
    onChange(links.map((link, i) => (i === index ? { ...link, ...change } : link)));
  const full = links.length >= MAX_LINKS;
  const badUrl = useId();
  const removers = useRef<(HTMLButtonElement | null)[]>([]);
  const add = useRef<HTMLButtonElement>(null);
  const remove = (index: number) => {
    onChange(links.filter((_, i) => i !== index));
    // The row after takes the place and the focus with it; after the last
    // row there is none: the one before, or the way to add one.
    if (index === links.length - 1) (removers.current[index - 1] ?? add.current)?.focus();
  };
  return (
    <div className="flex flex-col items-start gap-3">
      {links.map((link, i) => (
        <div
          key={i}
          role="group"
          aria-label={tp('link', { n: i + 1 })}
          className="grid w-full grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_auto] gap-1.5"
        >
          <input
            className="field-sm"
            aria-label={tp('linkLabel')}
            placeholder={tp('linkLabelPlaceholder')}
            maxLength={TEXT_LIMITS.linkLabel}
            aria-invalid={
              !textAccepted(link.label) ||
              (link.url.trim() !== '' && !link.label.trim()) ||
              undefined
            }
            value={link.label}
            onChange={(e) => patch(i, { label: e.target.value })}
          />
          <input
            className="field-sm"
            aria-label={tp('linkUrl')}
            placeholder="https://"
            inputMode="url"
            spellCheck={false}
            aria-invalid={!urlAccepted(link.url) || undefined}
            aria-describedby={urlAccepted(link.url) ? undefined : badUrl}
            value={link.url}
            onChange={(e) => patch(i, { url: e.target.value })}
          />
          <button
            type="button"
            title={tp('remove')}
            aria-label={tp('removeNamed', { name: link.label.trim() || tp('thisLine') })}
            ref={(button) => {
              removers.current[i] = button;
            }}
            onClick={() => remove(i)}
            className="focus-ring row-span-2 self-start rounded-control p-1.5 text-muted hover:text-danger"
          >
            <Icon name="trash" className="size-4.5" />
          </button>
          <select
            className="field-sm"
            aria-label={tp('linkVisibility')}
            value={link.visibility}
            onChange={(e) => patch(i, { visibility: e.target.value })}
          >
            {VISIBILITIES.map((visibility) => (
              <option key={visibility} value={visibility}>
                {tp(`visibility.${visibility}`)}
              </option>
            ))}
          </select>
          <select
            className="field-sm"
            aria-label={tp('linkPosition')}
            value={link.position === 'right' ? 'right' : 'center'}
            onChange={(e) => patch(i, { position: e.target.value })}
          >
            <option value="center">{tp('position.center')}</option>
            <option value="right">{tp('position.right')}</option>
          </select>
        </div>
      ))}
      {/* Not an alert, read out again at each key typed: its field names it. */}
      {links.some((link) => !urlAccepted(link.url)) && (
        <p id={badUrl} className="text-xs text-danger">
          {tp('badUrl')}
        </p>
      )}
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          ref={add}
          disabled={full}
          onClick={() => onChange([...links, NEW_LINK])}
          className="btn-outline px-3 py-1.5"
        >
          <span aria-hidden="true">+ </span>
          {tp('addLink')}
        </button>
        {full && <span className="text-xs text-muted">{tp('maxLinks', { count: MAX_LINKS })}</span>}
      </div>
    </div>
  );
}
