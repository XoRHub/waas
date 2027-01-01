import { useTranslation } from 'react-i18next';
import { FormLock } from '@/components/FormPage';
import { useAdminImages, useTemplates } from '@/hooks/useApi';
import { useLatch } from '@/hooks/useLatch';
import { useSlideTo } from '@/hooks/useSlideTo';
import { approvingImage } from '@/lib/templates';
import { ImageEditor } from './images/ImageEditor';
import { toInput, type ImageInput } from './images/imageYaml';
import { ItemStatus, itemPath, useItemName, useOpenedItem } from './itemPage';

const LIST = '/admin/images';

/** Where a catalog image is edited. */
export const imagePath = itemPath(LIST);

// No protocol: what a new image serves is the admin's to say.
const EMPTY: ImageInput = { name: '', displayName: '', image: '', enabled: true };

/** The page of a catalog image, new (no name in the address) or stored. */
export function ImagePage() {
  const name = useItemName();
  return <ImageOf key={name ?? ''} name={name} />;
}

function ImageOf({ name }: { name?: string }) {
  const { t } = useTranslation();
  const slideTo = useSlideTo();
  const images = useAdminImages();
  const templates = useTemplates();
  const { opened, locked, fresh } = useOpenedItem(images, name);
  // The save is a PUT: creating over an unread list could replace an image.
  // Latched: a later failed read must not close the form.
  const listed = useLatch(fresh);
  const missing = name === undefined ? !listed && !images.isSuccess : !opened;
  const toList = () => slideTo(LIST);
  const catalog = images.data?.data ?? [];

  return (
    <FormLock locked={name === undefined ? !listed && !missing : locked} blank={name === undefined}>
      {missing ? (
        <ItemStatus
          back={t('admin.images')}
          onBack={toList}
          name={name ?? t('governance.newImage')}
          list={images}
          fresh={fresh}
          notFound={t('admin.imagesPage.notFound')}
        />
      ) : (
        <ImageEditor
          isNew={!opened}
          initial={opened ? toInput(opened) : EMPTY}
          taken={catalog.map((image) => image.name)}
          live={catalog.find((image) => image.name === name)}
          // The admin listing does not say which templates use an image: they
          // are told apart here, as the admission does.
          usedBy={
            opened &&
            templates.data?.data
              .filter((tpl) => approvingImage(catalog, tpl.image)?.name === opened.name)
              .map((tpl) => tpl.displayName)
          }
          onClose={toList}
        />
      )}
    </FormLock>
  );
}
