import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { stringify as yamlStringify } from 'yaml';
import { DialogActions } from '@/components/DialogActions';
import { FormPanel } from '@/components/FormPage';
import { StepActions } from '@/components/StepActions';
import { Beside } from '@/components/StepPanels';
import { parseYaml, type YamlIssue } from '@/components/YamlEditor';
import { ModeSwitch, YamlPane, useYamlMode } from '@/components/YamlMode';
import { useScaffold } from '@/hooks/useApi';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { useSteps, type Steps } from '@/hooks/useSteps';
import { deepMerge, said } from '@/lib/yamlShape';
import { toastSuccess } from '@/stores/toastStore';
import type { ObjectVersion } from '@/types';

// The editor of an item saved whole by a PUT under its name (a catalog
// image, a policy): steps for a new one, and the same payload as YAML,
// converted in the browser.

/**
 * What such an editor does whatever the item: its YAML mode, its steps, the
 * save and what holds it back. The caller owns `input` and shows its fields.
 */
export function useItemEditor<T extends { name: string }, S extends string>({
  isNew,
  initial,
  version,
  input,
  onRead,
  clean,
  read,
  scaffold: kind,
  keysOf,
  steps,
  blocks,
  onBlocked,
  save,
  taken,
  nameTaken,
  created,
  leaveTitle,
  onClose,
}: {
  isNew: boolean;
  /** The item the editor opened on. */
  initial: T;
  /** Its version, as it was then. */
  version: ObjectVersion;
  input: T;
  /** The YAML was read into this item: it is the form's now. */
  onRead: (item: T) => void;
  /** The item as it is sent. */
  clean: (item: T) => T;
  /** The item a YAML text says, or why none. Must keep its identity. */
  read: (text: string) => { value?: T; issues: YamlIssue[] };
  scaffold: Parameters<typeof useScaffold>[0];
  /** The keys the YAML shows empty, from the server's scaffold. */
  keysOf: (scaffold: unknown) => unknown;
  /** Of a creation: the last one is the check. */
  steps: readonly S[];
  /** Whether what a step holds cannot be sent, beyond what the browser
   * checks. */
  blocks?: (step: S) => boolean;
  /** `blocks` holds the save back: to show why. */
  onBlocked?: () => void;
  save: {
    mutate: (
      item: { name: string; body: Omit<T, 'name'> },
      options: { onSuccess: () => void },
    ) => void;
    isPending: boolean;
    error: Error | null;
  };
  /** The names stored: the save of a new item under one of them would write
   * over it. */
  taken: string[];
  nameTaken: (name: string) => string;
  /** The word that a new item was created. */
  created: string;
  leaveTitle: string;
  /** The way back to the list: on Cancel, and on a successful save. */
  onClose: () => void;
}) {
  const scaffold = useScaffold(kind).data?.data.scaffold;
  const nav = useSteps({ steps, blocks, onBlocked });
  // The name refused, and what was typed then: editing either drops it.
  const [taking, setTaking] = useState<{ name: string; typed: string }>();

  const yaml = useYamlMode(read);
  const toYaml = () => {
    const { name: _name, ...body } = clean(input);
    void _name;
    // Every key the server knows, the ones the item leaves out empty: none
    // has to be looked up. Without the scaffold, the item alone.
    const keys = scaffold === undefined ? {} : keysOf(parseYaml(scaffold).value);
    yaml.open(
      yamlStringify({ name: input.name, ...(deepMerge(keys, body) as object) }, { nullStr: '' }),
    );
  };
  const toForm = () => {
    // Nothing typed: the form is as it was left.
    if (yaml.changed) {
      const next = yaml.value();
      if (!next) return;
      onRead(next);
    }
    yaml.close();
  };

  const typed = yaml.on ? yaml.text : input.name;
  const refused = taking?.typed === typed ? nameTaken(taking.name) : '';
  const now: Record<string, unknown> = clean(input);
  const was: Record<string, unknown> = clean(initial);
  // Of a stored item: a new one is all new.
  const changedKeys = isNew
    ? []
    : Object.keys({ ...was, ...now }).filter((key) => said(now[key]) !== said(was[key]));
  const changed = said(now) !== said(was) || yaml.changed;
  const guard = useLeaveGuard({ changed, lostOnReload: changed, title: leaveTitle });

  const send = ({ name, ...body }: T) => {
    // The save is a PUT: it would replace the item of that name.
    if (isNew && taken.includes(name)) {
      setTaking({ name, typed });
      return;
    }
    setTaking(undefined);
    save.mutate(
      { name, body: { ...body, ...version } },
      {
        onSuccess: () => {
          guard.release();
          onClose();
          toastSuccess(isNew ? created : i18n.t('toast.saved'));
        },
      },
    );
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (yaml.on) {
      const full = yaml.value();
      if (full) send(full);
      return;
    }
    if (isNew) {
      if (!nav.last) {
        nav.open(steps[nav.position + 1]);
        return;
      }
      if (nav.held()) return;
    } else if (blocks && steps.some(blocks)) {
      onBlocked?.();
      return;
    }
    send(clean(input));
  };

  return {
    isNew,
    nav,
    yaml,
    toYaml,
    toForm,
    /** What the title and the side panel show: the YAML being typed, as far
     * as it reads. */
    shown: yaml.typed ?? input,
    refused,
    changed,
    /** Whether a tab showing these keys holds a change not saved yet: its
     * dot. `others`: whether one showing every other key does. */
    changedIn: (keys: readonly (keyof T)[], others = false) =>
      changedKeys.some((key) => keys.includes(key as keyof T) !== others),
    pending: save.isPending,
    error: refused || save.error?.message,
    guard,
    onSubmit,
    onClose,
  };
}

/** What the panel shows of the editor, whatever its item. */
interface PanelEditor<S extends string> {
  isNew: boolean;
  nav: Steps<S>;
  yaml: { on: boolean } & Parameters<typeof YamlPane>[0]['mode'];
  toYaml: () => void;
  toForm: () => void;
  changed: boolean;
  pending: boolean;
  error?: string;
  guard: { dialog: ReactNode };
  onSubmit: (event: FormEvent) => void;
  onClose: () => void;
}

/** The panel of such an editor: the title, the switch to YAML, the form or
 * its YAML, and the buttons. `children` is the form, steps or tabs. */
export function ItemEditorPanel<S extends string>({
  editor,
  back,
  title,
  yamlLabel,
  yamlHint,
  validate,
  aside,
  children,
}: {
  editor: PanelEditor<S>;
  /** The name of the list. */
  back: string;
  title: string;
  yamlLabel: string;
  yamlHint: string;
  validate: (value: unknown) => YamlIssue[];
  /** Beside the YAML: the form lays its own out. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { isNew, yaml, guard } = editor;
  return (
    <>
      <FormPanel
        back={back}
        onBack={editor.onClose}
        title={title}
        beside={
          <ModeSwitch
            stepped={isNew}
            yaml={yaml.on}
            onChange={(mode) => (mode === 'yaml' ? editor.toYaml() : editor.toForm())}
          />
        }
        onSubmit={editor.onSubmit}
        // The steps check their own fields, and the YAML stands for the
        // whole form: the fields hidden behind it have no say.
        noValidate={isNew || yaml.on}
        footer={
          isNew && !yaml.on ? (
            <StepActions
              nav={editor.nav}
              error={editor.error}
              onCancel={editor.onClose}
              disabled={editor.pending}
            />
          ) : (
            <DialogActions
              error={editor.error}
              onCancel={editor.onClose}
              label={isNew ? t('app.create') : t('app.save')}
              // A stored item with nothing changed has nothing to save.
              disabled={editor.pending || (!isNew && !editor.changed)}
              changed={editor.changed}
            />
          )
        }
      >
        <div className="pb-8">
          {yaml.on && (
            <Beside aside={aside}>
              <YamlPane
                mode={yaml}
                label={yamlLabel}
                hint={yamlHint}
                validate={validate}
                quiet={isNew}
              />
            </Beside>
          )}
          {/* Mounted behind the YAML: the form is found as it was. */}
          <div hidden={yaml.on}>{children}</div>
        </div>
      </FormPanel>
      {guard.dialog}
    </>
  );
}
