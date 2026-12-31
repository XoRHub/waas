import { useCallback, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { stringify as yamlStringify } from 'yaml';
import { DialogActions } from '@/components/DialogActions';
import { FormPanel } from '@/components/FormPage';
import { ReviewList } from '@/components/ReviewList';
import { RightsPanel } from '@/components/RightsPanel';
import { StepActions } from '@/components/StepActions';
import { Beside, StepPanels } from '@/components/StepPanels';
import { TabbedPanels } from '@/components/TabbedPanels';
import { parseYaml } from '@/components/YamlEditor';
import { ModeSwitch, YamlPane, useYamlMode } from '@/components/YamlMode';
import { useProtocolMeta, useScaffold, useUpsertImage } from '@/hooks/useApi';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { reportInvalid, useStepParam } from '@/hooks/useSteps';
import { useSuggestedName } from '@/hooks/useSuggestedName';
import { showSizing } from '@/lib/quantity';
import { protocolLabel } from '@/lib/viewers/registry';
import { isMapping } from '@/lib/yamlShape';
import type { CatalogImage } from '@/types';
import { deepMerge } from '../GovernanceEditor';
import { FoundImages } from './FoundImages';
import { AccessFields, DescriptionFields, SizeFields, SourceFields } from './ImageFields';
import { clean, imageValidator, readImage, type ImageInput } from './imageYaml';

// A new image is asked for in this order; a stored one shows the same
// blocks as tabs.
const STEPS = ['source', 'description', 'access', 'check'] as const;
type Step = (typeof STEPS)[number];

/** What an image says, whatever the order of its keys and the fields left
 * empty. */
const comparable = (input: ImageInput) =>
  JSON.stringify(clean(input), (_key, value: unknown) =>
    isMapping(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );

/** The keys of the server's scaffold, without its examples. */
const blank = (value: unknown): unknown =>
  Array.isArray(value)
    ? []
    : isMapping(value)
      ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, blank(v)]))
      : typeof value === 'string'
        ? ''
        : value;

/**
 * The catalog image create/edit form, as the panel of its page. It owns the
 * image being edited and the submit flow; the blocks of ImageFields show
 * facets of it. It keeps the image it opened on: what `initial` becomes
 * afterwards (a list read again) never reaches what is being typed. A new
 * image goes through the blocks as steps; either can be edited whole as
 * YAML, the same payload converted in the browser.
 */
export function ImageEditor({
  isNew,
  taken,
  usedBy,
  live,
  onClose,
  ...props
}: {
  isNew: boolean;
  initial: ImageInput;
  /** The names of the catalog: the save of a new image under one of them
   * would write over it. */
  taken: string[];
  /** The templates that use the stored image, once known. */
  usedBy?: string[];
  /** The stored image as the list last read it: what its sync found. */
  live?: CatalogImage;
  /** The way back to the list: on Cancel, and on a successful save. */
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string>) =>
    t(`admin.imagesPage.${key}`, params ?? {});
  const [initial] = useState(props.initial);
  const [input, setInput] = useState(initial);
  const suggest = useSuggestedName(input, isNew);
  const set = (patch: Partial<ImageInput>) => {
    const next = suggest(patch);
    setInput((prev) => ({ ...prev, ...next }));
  };
  const save = useUpsertImage();
  const meta = useProtocolMeta().data?.data;
  const scaffold = useScaffold('workspaceimage').data?.data.scaffold;

  const stepped = isNew;
  const [step, goTo] = useStepParam(STEPS);
  const position = STEPS.indexOf(step);
  // A catalog with a list opens on what was found in it.
  const catalogList = !isNew && live?.registry && live.catalog ? live : undefined;
  const [section, setSection] = useState(catalogList ? 'found' : 'image');
  const [protocolMissing, setProtocolMissing] = useState(false);
  // The name refused, and what was typed then: editing either drops it.
  const [taking, setTaking] = useState<{ name: string; typed: string }>();

  const validateYaml = useMemo(
    () => imageValidator(isNew ? undefined : initial.name),
    [isNew, initial.name],
  );
  // The whole image as YAML, while it is edited so.
  const yaml = useYamlMode(
    useCallback((text: string) => readImage(text, validateYaml), [validateYaml]),
  );
  const toYaml = () => {
    const { name, ...body } = input;
    // Every key the server knows, the ones the image leaves out empty: none
    // has to be looked up. Without the scaffold, the image alone.
    const keys = scaffold === undefined ? {} : blank(parseYaml(scaffold).value);
    yaml.open(yamlStringify({ name, ...(deepMerge(keys, clean(body)) as object) }));
  };
  const toForm = () => {
    // Nothing typed: the form is as it was left.
    if (yaml.changed) {
      const next = yaml.value();
      if (!next) return;
      // Written there counts as typed.
      if (next.name !== input.name) suggest({ name: next.name });
      setInput(next);
    }
    yaml.close();
  };

  const typed = yaml.on ? yaml.text : input.name;
  const refused = taking?.typed === typed ? tp('nameTaken', { name: taking.name }) : '';

  const changed = comparable(input) !== comparable(initial) || yaml.changed;
  const sourceUnsaved =
    comparable({ ...initial, registry: input.registry, catalog: input.catalog }) !==
    comparable(initial);
  const guard = useLeaveGuard({
    changed,
    lostOnReload: changed,
    title: tp('leaveTitle'),
  });

  const send = ({ name, ...body }: ImageInput) => {
    // The save is a PUT: it would replace the image of that name.
    if (isNew && taken.includes(name)) {
      setTaking({ name, typed });
      return;
    }
    setTaking(undefined);
    save.mutate(
      { name, body },
      {
        onSuccess: () => {
          guard.release();
          onClose();
        },
      },
    );
  };

  const formRoot = useRef<HTMLDivElement>(null);
  const noProtocol = !input.protocols?.length;
  /** Whether one of these steps cannot be left: the first is shown, with
   * what holds it. */
  const heldAt = (ids: readonly Step[]) => {
    for (const id of ids) {
      if (reportInvalid(formRoot.current, id, () => goTo(id))) return true;
      if (id === 'description' && noProtocol) {
        setProtocolMissing(true);
        goTo(id);
        return true;
      }
    }
    return false;
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (yaml.on) {
      const full = yaml.value();
      if (full) send(full);
      return;
    }
    if (stepped) {
      if (heldAt(step === 'check' ? STEPS : [step])) return;
      if (step !== 'check') {
        goTo(STEPS[position + 1]);
        return;
      }
    } else if (noProtocol) {
      // Shown where it can be fixed: the tab may be another one.
      setProtocolMissing(true);
      setSection('image');
      return;
    }
    send(clean(input));
  };

  // What the title shows: the YAML being typed, as far as it reads.
  const shown = yaml.typed ?? input;
  const blocks = { input, onPatch: set };
  const source = <SourceFields {...blocks} />;
  const description = (
    <DescriptionFields {...blocks} isNew={isNew} meta={meta} protocolMissing={protocolMissing} />
  );
  const access = <AccessFields {...blocks} />;
  const sizes = <SizeFields {...blocks} />;

  const sent = clean(input);
  const none = tp('none');
  const from = sent.catalog?.from;
  const review: [string, ReactNode][] = [
    [
      tp(sent.registry !== undefined ? 'registry' : 'reference'),
      <span className="font-mono">{sent.registry ?? sent.image ?? none}</span>,
    ],
    ...(from
      ? ([
          [
            tp('listSource'),
            <span className="font-mono">
              {from.url ??
                (from.configMapKeyRef ?? from.secretKeyRef)?.name ??
                from.registryAPI?.type}
            </span>,
          ],
        ] as [string, ReactNode][])
      : []),
    [tp('pullSecret'), sent.imagePullSecretRef ?? none],
    [
      tp('displayName'),
      <>
        {input.displayName} <span className="font-mono text-muted">{input.name}</span>
      </>,
    ],
    [t('governance.protocols'), sent.protocols?.map(protocolLabel).join(', ') ?? none],
    [
      tp('tagPolicy'),
      sent.tagPolicy ??
        tp(`tag.${sent.registry !== undefined ? 'defaultCatalog' : 'defaultImage'}`),
    ],
    [tp('architectures'), sent.architectures?.join(', ') ?? tp('architecturesHint')],
    [tp('enabled'), tp(input.enabled ? 'enabledYes' : 'enabledNo')],
    [tp('access'), sent.allowedGroups?.join(', ') ?? t('governance.everyone')],
    ...(['defaults', 'min', 'max'] as const).map((key, i): [string, ReactNode] => [
      tp(['sizeDefault', 'sizeMin', 'sizeMax'][i]),
      showSizing(sent[key] ?? {}) || none,
    ]),
  ];

  // Of the stored image: nothing uses one that does not exist yet.
  const aside = usedBy && (
    <div className="max-w-[236px] xl:sticky xl:top-5 xl:self-start">
      <RightsPanel
        title={tp('usedBy')}
        rights={usedBy}
        note={tp(
          usedBy.length === 0 ? 'usedByNone' : initial.enabled ? 'usedByNote' : 'usedByDisabled',
        )}
      />
    </div>
  );

  return (
    <>
      <FormPanel
        back={t('admin.images')}
        onBack={onClose}
        title={isNew ? t('governance.newImage') : shown.displayName || shown.name}
        beside={
          <ModeSwitch
            stepped={stepped}
            yaml={yaml.on}
            onChange={(mode) => (mode === 'yaml' ? toYaml() : toForm())}
          />
        }
        onSubmit={onSubmit}
        // The steps check their own fields, and the YAML stands for the
        // whole form: the fields hidden behind it have no say.
        noValidate={stepped || yaml.on}
        footer={
          stepped && !yaml.on ? (
            <StepActions
              position={position}
              total={STEPS.length}
              error={step === 'check' ? refused || save.error?.message : undefined}
              onCancel={onClose}
              onBack={position > 0 ? () => goTo(STEPS[position - 1]) : undefined}
              label={step === 'check' ? t('app.create') : t('portal.create.continue')}
              disabled={save.isPending}
            />
          ) : (
            <DialogActions
              error={refused || save.error?.message}
              onCancel={onClose}
              label={isNew ? t('app.create') : t('app.save')}
              // A stored image with nothing changed has nothing to save.
              disabled={save.isPending || (!isNew && !changed)}
            />
          )
        }
      >
        <div ref={formRoot} className="pb-8">
          {yaml.on && (
            <Beside aside={aside}>
              <YamlPane
                mode={yaml}
                label={tp('yaml.label')}
                hint={tp('yaml.hint')}
                validate={validateYaml}
                quiet={isNew}
              />
            </Beside>
          )}
          {/* Mounted behind the YAML: the form is found as it was. */}
          <div hidden={yaml.on}>
            {stepped ? (
              <StepPanels
                steps={STEPS.map((id) => ({
                  id,
                  label: tp(`steps.${id}`),
                  title: tp(`stepTitle.${id}`),
                  intro: tp(`stepIntro.${id}`),
                  content: {
                    source,
                    description,
                    access: (
                      <>
                        {access}
                        <div className="flex flex-col gap-4 border-t border-line pt-5">{sizes}</div>
                      </>
                    ),
                    check: <ReviewList rows={review} />,
                  }[id],
                }))}
                current={step}
                onSelect={goTo}
              />
            ) : (
              <TabbedPanels
                asideFrom="xl"
                active={section}
                onSelect={setSection}
                aside={aside}
                tabs={[
                  ...(catalogList
                    ? [
                        {
                          id: 'found',
                          label: tp('tabFound'),
                          content: <FoundImages image={catalogList} unsaved={sourceUnsaved} />,
                        },
                      ]
                    : []),
                  {
                    id: 'image',
                    label: tp('tabImage'),
                    content: (
                      <>
                        {description}
                        {access}
                      </>
                    ),
                  },
                  { id: 'source', label: tp('tabSource'), content: source },
                  { id: 'sizes', label: tp('tabSizes'), content: sizes },
                ]}
              />
            )}
          </div>
        </div>
      </FormPanel>
      {guard.dialog}
    </>
  );
}
