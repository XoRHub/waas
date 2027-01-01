import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ReviewList, type ReviewGroup } from '@/components/ReviewList';
import { RightsPanel } from '@/components/RightsPanel';
import { StepPanels } from '@/components/StepPanels';
import { TabbedPanels } from '@/components/TabbedPanels';
import { useProtocolMeta, useUpsertImage } from '@/hooks/useApi';
import { useSuggestedName } from '@/hooks/useSuggestedName';
import { showSizing } from '@/lib/quantity';
import { protocolLabel } from '@/lib/viewers/registry';
import { blank, clean, said } from '@/lib/yamlShape';
import type { CatalogImage, ObjectVersion } from '@/types';
import { ItemEditorPanel, useItemEditor } from '../itemEditor';
import { FoundImages } from './FoundImages';
import { AccessFields, DescriptionFields, SizeFields, SourceFields } from './ImageFields';
import { imageValidator, readImage, type ImageInput } from './imageYaml';

// A new image is asked for in this order; a stored one shows the same
// blocks as tabs.
const STEPS = ['source', 'description', 'access', 'check'] as const;
// The keys of an image its Source and Sizes blocks show: a change of any
// other is in the image itself.
const SOURCE = ['registry', 'image', 'catalog', 'imagePullSecretRef'] as const;
const SIZES = ['defaults', 'min', 'max'] as const;

/**
 * The catalog image create/edit form, as the panel of its page. It owns the
 * image being edited; the blocks of ImageFields show
 * facets of it. It keeps the image it opened on: what `initial` becomes
 * afterwards (a list read again) never reaches what is being typed. A new
 * image goes through the blocks as steps; either can be edited whole as
 * YAML, the same payload converted in the browser.
 */
export function ImageEditor({
  isNew,
  version,
  taken,
  usedBy,
  live,
  onClose,
  ...props
}: {
  isNew: boolean;
  initial: ImageInput;
  /** The version of the stored item the form opened on. */
  version: ObjectVersion;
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
  const meta = useProtocolMeta().data?.data;

  // A catalog with a list opens on what was found in it.
  const catalogList = !isNew && live?.registry && live.catalog ? live : undefined;
  const [section, setSection] = useState(catalogList ? 'found' : 'image');
  const [protocolMissing, setProtocolMissing] = useState(false);
  const noProtocol = !input.protocols?.length;

  const validateYaml = useMemo(
    () => imageValidator(isNew ? undefined : initial.name),
    [isNew, initial.name],
  );
  const editor = useItemEditor({
    isNew,
    initial,
    version,
    input,
    onRead: (next) => {
      // Written there counts as typed.
      if (next.name !== input.name) suggest({ name: next.name });
      setInput(next);
    },
    clean,
    read: useCallback((text: string) => readImage(text, validateYaml), [validateYaml]),
    scaffold: 'workspaceimage',
    keysOf: blank,
    steps: STEPS,
    blocks: (id) => id === 'description' && noProtocol,
    onBlocked: () => {
      setProtocolMissing(true);
      // Shown where it can be fixed: the tab may be another one.
      setSection('image');
    },
    save: useUpsertImage(isNew),
    taken,
    nameTaken: (name) => tp('nameTaken', { name }),
    created: t('toast.imageCreated'),
    leaveTitle: tp('leaveTitle'),
    onClose,
  });
  const { nav, shown } = editor;
  const sourceUnsaved =
    said(clean({ ...initial, registry: input.registry, catalog: input.catalog })) !==
    said(clean(initial));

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
  const group = (id: (typeof STEPS)[number], rows: ReviewGroup['rows']): ReviewGroup => ({
    title: tp(`steps.${id}`),
    onEdit: () => nav.open(id),
    rows,
  });
  const review = [
    group('source', [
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
          ] as ReviewGroup['rows'])
        : []),
      [tp('pullSecret'), sent.imagePullSecretRef ?? none],
    ]),
    group('description', [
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
    ]),
    group('access', [
      [tp('enabled'), tp(input.enabled ? 'enabledYes' : 'enabledNo')],
      [tp('access'), sent.allowedGroups?.join(', ') ?? t('governance.everyone')],
      ...SIZES.map((key, i): ReviewGroup['rows'][number] => [
        tp(['sizeDefault', 'sizeMin', 'sizeMax'][i]),
        showSizing(sent[key] ?? {}) || none,
      ]),
    ]),
  ];

  // Of the stored image: nothing uses one that does not exist yet.
  const aside = usedBy && (
    <div className="max-w-[236px] xl:sticky xl:top-header-5 xl:self-start">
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
    <ItemEditorPanel
      editor={editor}
      back={t('admin.images')}
      title={isNew ? t('governance.newImage') : shown.displayName || shown.name}
      yamlLabel={tp('yaml.label')}
      yamlHint={tp('yaml.hint')}
      validate={validateYaml}
      aside={aside}
    >
      {isNew ? (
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
              check: <ReviewList groups={review} />,
            }[id],
          }))}
          nav={nav}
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
              changed: editor.changedIn([...SOURCE, ...SIZES], true),
              content: (
                <>
                  {description}
                  {access}
                </>
              ),
            },
            {
              id: 'source',
              label: tp('tabSource'),
              changed: editor.changedIn(SOURCE),
              content: source,
            },
            {
              id: 'sizes',
              label: tp('tabSizes'),
              changed: editor.changedIn(SIZES),
              content: sizes,
            },
          ]}
        />
      )}
    </ItemEditorPanel>
  );
}
