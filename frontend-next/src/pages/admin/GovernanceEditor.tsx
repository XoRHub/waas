import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isMap, isSeq, parseDocument, stringify as yamlStringify } from 'yaml';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { YamlEditor, parseYaml, type YamlIssue } from '@/components/YamlEditor';
import { useScaffold, type OverrideFieldMeta } from '@/hooks/useApi';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';

type Kind = 'workspacepolicy' | 'workspaceimage';

// deepMerge fills missing keys of `over` from `base` (the schema
// scaffold), so an edited object shows EVERY field — populated values win,
// absent ones fall back to the scaffold placeholder. Arrays and scalars
// are replaced wholesale by `over`.
function deepMerge(base: unknown, over: unknown): unknown {
  if (
    base &&
    over &&
    typeof base === 'object' &&
    typeof over === 'object' &&
    !Array.isArray(base) &&
    !Array.isArray(over)
  ) {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
      out[k] =
        k in (base as Record<string, unknown>)
          ? deepMerge((base as Record<string, unknown>)[k], v)
          : v;
    }
    return out;
  }
  return over === undefined ? base : over;
}

// GovernanceEditor is the shared YAML editor for policies and images.
// The editor is seeded from the server-generated schema scaffold (every
// field present, even empty), deep-merged with the object being edited —
// so admins never go back to the docs to find a field. On create it asks
// for the object name; the API server re-validates and writes the CR
// directly (no GitOps round-trip; if ArgoCD manages these objects, Git
// wins on the next sync).
export function GovernanceEditor({
  kind,
  title,
  name: initialName,
  isNew,
  body,
  validate,
  fieldToggles,
  onSave,
  pending,
  error,
  onClose,
}: {
  kind: Kind;
  title: string;
  name: string;
  isNew: boolean;
  body: Record<string, unknown> | undefined;
  validate?: (value: unknown) => YamlIssue[];
  // fieldToggles renders a chip per governable override field, synced
  // both ways with the YAML's overrides.allowedFields — the multi-select
  // derives from the server registry, never from a local list.
  fieldToggles?: OverrideFieldMeta[];
  onSave: (name: string, body: unknown) => void;
  pending: boolean;
  error?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const scaffold = useScaffold(kind);
  const [name, setName] = useState(initialName);
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const [parseError, setParseError] = useState('');

  // Selected allowedFields read from the CURRENT YAML text (the YAML
  // stays the single source of the payload; chips are a view over it).
  const selectedFields = useMemo(() => {
    const parsed = parseYaml(text).value as Record<string, unknown> | undefined;
    const overrides = parsed?.overrides as Record<string, unknown> | undefined;
    const fields = overrides?.allowedFields;
    return Array.isArray(fields) ? fields.map(String) : [];
  }, [text]);

  // Edits the document in place, so the admin's comments survive; the
  // library may still reflow what it rewrites (a flow list becomes a block
  // one). An empty text is an empty mapping.
  const toggleField = (field: string) => {
    // Unparseable, an unknown alias, or not a mapping: fix the YAML first.
    if (parseYaml(text).issues.length > 0) return;
    const doc = parseDocument(text);
    if (doc.contents !== null && !isMap(doc.contents)) return;
    const list = doc.getIn(['overrides', 'allowedFields'], true);
    if (isSeq(list)) {
      // In place: replacing the sequence would drop its comments.
      list.flow = false;
      if (!selectedFields.includes(field)) list.add(doc.createNode(field));
      else
        for (let i = selectedFields.length - 1; i >= 0; i--) {
          if (selectedFields[i] === field) list.delete(i);
        }
    } else {
      const next = doc.createNode(
        selectedFields.includes(field)
          ? selectedFields.filter((f) => f !== field)
          : [...selectedFields, field],
      );
      // The scaffold's empty `overrides:` is a null, not a mapping to set into.
      if (isMap(doc.get('overrides', true))) doc.setIn(['overrides', 'allowedFields'], next);
      else doc.set('overrides', doc.createNode({ allowedFields: next }));
    }
    setTouched(true);
    // lineWidth 0: never fold the admin's long lines.
    setText(doc.toString({ lineWidth: 0 }));
  };

  // Seed once the scaffold is loaded: scaffold for create, scaffold
  // deep-merged with the object for edit (all fields, real values win).
  const seed = useMemo(() => {
    const base = scaffold.data?.data.scaffold;
    if (base === undefined) return undefined;
    const scaffoldObj = parseYaml(base).value;
    const merged = body ? deepMerge(scaffoldObj, body) : scaffoldObj;
    return yamlStringify(merged);
  }, [scaffold.data, body]);

  if (seed !== undefined && !touched && text === '') {
    setText(seed);
  }

  const onSaveClick = () => {
    if (isNew && !new RegExp(`^${K8S_NAME_PATTERN}$`).test(name)) {
      setParseError(t('governance.invalidName'));
      return;
    }
    const { value, issues } = parseYaml(text, validate);
    if (issues.length > 0 || value === undefined) {
      setParseError(t('governance.invalidYaml'));
      return;
    }
    setParseError('');
    onSave(name, value);
  };

  return (
    <Dialog
      title={`${title}${!isNew && name ? ` — ${name}` : ''}`}
      onClose={onClose}
      maxWidth="max-w-2xl"
      footer={
        <DialogActions
          error={parseError || error}
          onCancel={onClose}
          label={t('app.save')}
          onAction={onSaveClick}
          disabled={pending || seed === undefined}
        />
      }
    >
      {isNew && (
        <label className="block">
          <span className="text-sm text-muted">{t('governance.name')}</span>
          <input
            className="field mt-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
            pattern={K8S_NAME_PATTERN}
            placeholder={kind === 'workspaceimage' ? 'my-image' : 'my-policy'}
          />
        </label>
      )}
      {seed === undefined ? (
        <p className="text-sm text-muted">{t('app.loading')}</p>
      ) : (
        <>
          {fieldToggles && fieldToggles.length > 0 && (
            <div className="mb-3">
              <span className="text-sm text-muted">{t('governance.allowedFields')}</span>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {fieldToggles.map((f) => {
                  const active = selectedFields.includes(f.name);
                  return (
                    <button
                      key={f.name}
                      type="button"
                      title={f.description}
                      aria-pressed={active}
                      onClick={() => toggleField(f.name)}
                      className={`chip border transition-colors ${
                        active
                          ? 'border-primary bg-primary text-on-primary'
                          : 'border-line-strong text-muted hover:bg-soft'
                      }`}
                    >
                      {f.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <YamlEditor
            value={text}
            onChange={(v) => {
              setTouched(true);
              setText(v);
            }}
            rows={18}
            validate={validate}
          />
        </>
      )}
    </Dialog>
  );
}
