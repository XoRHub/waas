import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAdminImages, useTemplates } from '@/hooks/useApi';
import { canMorph } from '@/lib/openWorkspace';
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
  const navigate = useNavigate();
  const images = useAdminImages();
  const templates = useTemplates();
  const { opened, fresh } = useOpenedItem(images, name);
  // The save is a PUT: creating over an unread list could replace an image.
  // Latched: a later failed read must not close the form.
  const [listed, setListed] = useState(false);
  if (fresh && !listed) setListed(true);
  const toList = () => void navigate(LIST, { viewTransition: canMorph() });
  const catalog = images.data?.data ?? [];

  if (name === undefined ? !listed : !opened)
    return (
      <ItemStatus
        back={t('admin.images')}
        onBack={toList}
        name={name ?? t('governance.newImage')}
        list={images}
        fresh={fresh}
        notFound={t('admin.imagesPage.notFound')}
      />
    );
  return (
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
  );
}
