import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ButtonSwitch } from '@/components/ButtonSwitch';
import { YamlEditor, type YamlIssue } from '@/components/YamlEditor';
import { copyText } from '@/lib/clipboard';
import { issueLine } from '@/lib/yamlShape';
import { toastSuccess, useToastStore } from '@/stores/toastStore';

/**
 * A form edited whole as YAML, while it is: the text, the one it opened on,
 * and the object it says. `read` must keep its identity between renders.
 */
export function useYamlMode<T>(read: (text: string) => { value?: T; issues: YamlIssue[] }) {
  const [state, setState] = useState<{ text: string; opened: string }>();
  const [error, setError] = useState('');
  const typed = useMemo(() => (state ? read(state.text) : undefined), [state, read]);
  return {
    on: state !== undefined,
    text: state?.text ?? '',
    /** What the text says, as far as it reads. */
    typed: typed?.value,
    /** Typing that parses to nothing new still is typing. */
    changed: state !== undefined && state.text !== state.opened,
    error,
    fail: setError,
    open: (text: string) => setState({ text, opened: text }),
    close: () => {
      setState(undefined);
      setError('');
    },
    type: (text: string) => {
      setState((prev) => prev && { ...prev, text });
      setError('');
    },
    /** What the text says, or nothing and why. */
    value: () => {
      if (!typed?.value) setError(issueLine(typed?.issues[0]));
      return typed?.value;
    },
  };
}

/** Between the form (the steps of a creation) and its YAML. */
export function ModeSwitch({
  stepped,
  yaml,
  onChange,
}: {
  stepped: boolean;
  yaml: boolean;
  onChange: (mode: 'form' | 'yaml') => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="ml-auto">
      <ButtonSwitch
        label={t('admin.editor.mode')}
        options={[
          { value: 'form', label: t(`admin.editor.${stepped ? 'modeSteps' : 'modeForm'}`) },
          { value: 'yaml', label: 'YAML' },
        ]}
        value={yaml ? 'yaml' : 'form'}
        onChange={onChange}
      />
    </div>
  );
}

/** The YAML of a form, tall as the window allows, never under the editor's
 * own rows. */
export function YamlPane({
  mode,
  label,
  hint,
  validate,
  quiet,
}: {
  mode: { text: string; type: (text: string) => void; changed: boolean; error: string };
  label: string;
  hint: string;
  validate: (value: unknown) => YamlIssue[];
  /** A new object is not wrong before it is typed in, or submitted. */
  quiet: boolean;
}) {
  const { t } = useTranslation();
  const copy = async () => {
    // A retry that works must not leave the last "Copy blocked" up.
    useToastStore.getState().dismiss();
    if (await copyText(mode.text)) toastSuccess(t('toast.yamlCopied'));
    else useToastStore.getState().show(t('toast.copyBlocked'));
  };
  return (
    <div className="flex min-h-[calc(100dvh-22rem-var(--footer-height))] flex-col gap-2">
      <div className="flex flex-wrap items-start justify-end gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 basis-64 text-sm text-muted">{hint}</p>
        <button type="button" onClick={() => void copy()} className="btn-outline px-3 py-1.5">
          {t('app.copy')}
        </button>
      </div>
      <YamlEditor
        fill
        label={label}
        value={mode.text}
        onChange={mode.type}
        rows={24}
        validate={validate}
        quiet={quiet && !mode.changed && !mode.error}
      />
      {mode.error && (
        <p role="alert" className="text-sm break-words text-danger">
          {mode.error}
        </p>
      )}
    </div>
  );
}
