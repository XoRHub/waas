import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { parseDocument, LineCounter } from 'yaml';
import { useEscape } from '@/hooks/useEscape';

export interface YamlIssue {
  /** 1-based line, 0 = document-level. */
  line: number;
  message: string;
}

/** Result of one parse: the JS value (undefined on error) + issues. */
export interface YamlParseResult {
  value: unknown;
  issues: YamlIssue[];
}

/**
 * parseYaml turns editor text into a JS value with line-anchored issues,
 * running the caller's semantic validation on top of the syntax check.
 * Exported for reuse (form submission) and unit tests.
 */
export function parseYaml(
  text: string,
  validate?: (value: unknown) => YamlIssue[],
): YamlParseResult {
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter });
  const issues: YamlIssue[] = doc.errors.map((err) => ({
    line: err.pos.length > 0 ? counter.linePos(err.pos[0]).line : 0,
    // err.message repeats the position; keep the first sentence.
    message: err.message.split(' at line')[0],
  }));
  if (issues.length > 0) {
    return { value: undefined, issues };
  }
  // toJS throws on what only resolution finds (an unknown alias).
  let value: unknown;
  try {
    value = doc.toJS();
  } catch (err) {
    return { value: undefined, issues: [{ line: 0, message: (err as Error).message }] };
  }
  return { value, issues: validate ? validate(value) : [] };
}

/** One Tab/Shift+Tab edit: replace [replaceStart, replaceEnd) with
 * `insert`, then select [selStart, selEnd). */
export interface TabEdit {
  replaceStart: number;
  replaceEnd: number;
  insert: string;
  selStart: number;
  selEnd: number;
}

/**
 * computeTabEdit maps a Tab keypress onto a 2-space indent edit: a
 * caret (or intra-line selection) gets two spaces inserted in place; a
 * multi-line selection — and any Shift+Tab — works on whole lines,
 * indenting or dedenting every line the selection touches. Returns null
 * when a dedent finds nothing to remove. Exported for unit tests.
 */
export function computeTabEdit(
  value: string,
  selStart: number,
  selEnd: number,
  shift: boolean,
): TabEdit | null {
  if (!shift && !value.slice(selStart, selEnd).includes('\n')) {
    return {
      replaceStart: selStart,
      replaceEnd: selEnd,
      insert: '  ',
      selStart: selStart + 2,
      selEnd: selStart + 2,
    };
  }
  const lineStart = value.lastIndexOf('\n', selStart - 1) + 1;
  const afterEnd = value.indexOf('\n', selEnd);
  const lineEnd = afterEnd === -1 ? value.length : afterEnd;
  const lines = value.slice(lineStart, lineEnd).split('\n');
  if (!shift) {
    return {
      replaceStart: lineStart,
      replaceEnd: lineEnd,
      insert: lines.map((line) => '  ' + line).join('\n'),
      selStart: selStart + 2,
      selEnd: selEnd + 2 * lines.length,
    };
  }
  const removed = lines.map((line) => Math.min(2, /^ */.exec(line)![0].length));
  const total = removed.reduce((sum, n) => sum + n, 0);
  if (total === 0) return null;
  const nextStart = Math.max(lineStart, selStart - removed[0]);
  return {
    replaceStart: lineStart,
    replaceEnd: lineEnd,
    insert: lines.map((line, i) => line.slice(removed[i])).join('\n'),
    selStart: nextStart,
    selEnd: Math.max(nextStart, selEnd - total),
  };
}

// Minimal YAML syntax highlighting: line comments, keys, and scalar
// classes. Regex-per-line is enough for config-sized documents and keeps
// the page free of a full editor dependency (CSP forbids CDNs anyway).
function highlight(line: string): ReactNode {
  const comment = line.indexOf('#');
  // Naive comment split is fine for config docs (quoted '#' is rare and
  // only loses coloring, never content).
  const code = comment >= 0 ? line.slice(0, comment) : line;
  const trailer = comment >= 0 ? line.slice(comment) : '';
  const keyMatch = /^(\s*(?:- )?)([^\s:#][^:#]*)(:)(\s|$)/.exec(code);
  const nodes: ReactNode[] = [];
  if (keyMatch) {
    const [, indent, key, colon] = keyMatch;
    const rest = code.slice(indent.length + key.length + colon.length);
    nodes.push(
      indent,
      <span key="k" className="text-primary-ink">
        {key}
      </span>,
      colon,
      <span key="v" className="text-wait-fg">
        {rest}
      </span>,
    );
  } else {
    nodes.push(
      <span key="v" className="text-wait-fg">
        {code}
      </span>,
    );
  }
  if (trailer) {
    nodes.push(
      <span key="c" className="text-muted">
        {trailer}
      </span>,
    );
  }
  return nodes;
}

/**
 * YAML editor: transparent textarea over a highlighted mirror, gutter
 * with line numbers, and live syntax + schema validation. The caller
 * owns the text state and receives parse results through `issues`
 * computed by parseYaml — call parseYaml again on submit for the value.
 */
export function YamlEditor({
  value,
  onChange,
  rows = 16,
  fill = false,
  validate,
  readOnly = false,
  placeholder,
  label,
  quiet = false,
}: {
  value: string;
  onChange: (text: string) => void;
  rows?: number;
  /** Grow into the free height of a flex-column parent (min `rows`),
   *  instead of the fixed `rows` height. */
  fill?: boolean;
  validate?: (value: unknown) => YamlIssue[];
  /** Keeps native selection/scroll/copy; only blocks typing. */
  readOnly?: boolean;
  placeholder?: string;
  /** Names the editor where no visible label does. */
  label?: string;
  /** Holds the issue list back: nothing typed yet. */
  quiet?: boolean;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  // Tab indents, so the keyboard needs another way out: Escape hands Tab
  // back to the browser until the editor is left or typed in again.
  // Through useEscape, so that this Escape does not also close the dialog
  // the editor sits in.
  const [focused, setFocused] = useState(false);
  const [released, setReleased] = useState(false);
  const capturesTab = !readOnly && !released;
  useEscape(focused && capturesTab, () => setReleased(true));

  const { issues } = useMemo(() => parseYaml(value, validate), [value, validate]);
  const badLines = useMemo(() => new Set(issues.map((i) => i.line)), [issues]);
  const lines = value.split('\n');

  const syncScroll = () => {
    if (mirrorRef.current && textareaRef.current) {
      mirrorRef.current.scrollTop = textareaRef.current.scrollTop;
      mirrorRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Modified Tab keeps its native meaning (focus traversal etc.), and
    // a readOnly editor must stay tabbable-through.
    if (!capturesTab || e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const el = e.currentTarget;
    const edit = computeTabEdit(el.value, el.selectionStart, el.selectionEnd, e.shiftKey);
    if (!edit) return;
    el.setSelectionRange(edit.replaceStart, edit.replaceEnd);
    // execCommand is deprecated but is the only route that keeps the
    // browser's native undo stack (it also fires the input event React's
    // onChange listens to); anywhere it is missing or refuses (jsdom),
    // fall back to setRangeText + a manual onChange, losing undo only.
    const viaCommand =
      typeof document.execCommand === 'function' &&
      (edit.insert === ''
        ? document.execCommand('delete', false)
        : document.execCommand('insertText', false, edit.insert));
    if (!viaCommand) {
      el.setRangeText(edit.insert, edit.replaceStart, edit.replaceEnd, 'end');
      onChange(el.value);
    }
    el.setSelectionRange(edit.selStart, edit.selEnd);
  };

  return (
    <div className={fill ? 'flex flex-1 flex-col' : undefined}>
      <div
        className={`relative overflow-hidden rounded-control border border-line-strong bg-surface font-mono text-xs leading-5 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus ${fill ? 'flex-1' : ''}`}
        style={{ [fill ? 'minHeight' : 'height']: `${rows * 1.25 + 1.5}rem` }}
      >
        {/* Highlighted mirror (behind the transparent textarea). */}
        <div
          ref={mirrorRef}
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre py-2"
        >
          {lines.map((line, i) => (
            <div key={i} className={`flex ${badLines.has(i + 1) ? 'bg-error/10' : ''}`}>
              <span className="w-10 shrink-0 select-none pr-2 text-right text-muted">{i + 1}</span>
              <span className="pr-3 text-ink">
                {highlight(line)}
                {'\n'}
              </span>
            </div>
          ))}
        </div>
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => {
            setReleased(false);
            onChange(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setReleased(false);
          }}
          aria-label={label}
          aria-describedby={readOnly ? undefined : hintId}
          onScroll={syncScroll}
          rows={rows}
          readOnly={readOnly}
          placeholder={placeholder}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          // Transparent text over the mirror: the caret stays native.
          // The placeholder needs its own color — it would inherit the
          // transparent text color in Firefox otherwise.
          className="absolute inset-0 resize-none overflow-auto whitespace-pre bg-transparent py-2 pl-10 pr-3 text-transparent caret-ink outline-none placeholder:text-muted"
          style={{ lineHeight: '1.25rem' }}
        />
      </div>
      {/* Under the editor, never over its text. */}
      {!readOnly && (
        <p id={hintId} className="mt-1 text-xs text-muted">
          {t(released ? 'app.yamlTabReleasedHint' : 'app.yamlTabHint')}
        </p>
      )}
      {!readOnly && !quiet && issues.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-danger">
          {issues.slice(0, 5).map((issue, i) => (
            <li key={i}>
              {issue.line > 0 ? `L${issue.line}: ` : ''}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
