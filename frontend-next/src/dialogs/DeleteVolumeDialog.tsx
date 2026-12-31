import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import type { useDeleteVolume } from '@/hooks/useApi';
import { useConfirmByName } from '@/hooks/useConfirmByName';
import { ownerFullLabel } from '@/lib/owner';
import { volumeLabel } from '@/lib/quantity';
import type { RetainedVolume } from '@/types';

/** Destroys a retained volume, confirmed by typing its name. Shared by the
 * portal (own volumes) and the admin fleet: the caller brings its route. */
export function DeleteVolumeDialog({
  volume,
  remove,
  setDeleting,
  onDeleted,
}: {
  volume: RetainedVolume;
  remove: ReturnType<typeof useDeleteVolume>;
  setDeleting: Dispatch<SetStateAction<RetainedVolume | null>>;
  /** Once the server deleted it: what the caller has to say of it. */
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const confirm = useConfirmByName(t('volumes.typeVolumeName'), volume.name);
  const blocked = remove.isPending || !confirm.confirmed;

  return (
    <Dialog
      title={t('volumes.deleteVolumeTitle', { name: volume.originWorkspace || volume.name })}
      onClose={() => setDeleting(null)}
      onSubmit={(e) => {
        e.preventDefault();
        if (blocked) return;
        remove.mutate(
          { namespace: volume.namespace, name: volume.name },
          {
            // Another volume's dialog may be open by then.
            onSuccess: () => {
              setDeleting((shown) =>
                shown?.namespace === volume.namespace && shown.name === volume.name ? null : shown,
              );
              onDeleted?.();
            },
          },
        );
      }}
      danger
      footer={
        <DialogActions
          onCancel={() => setDeleting(null)}
          label={t('volumes.deleteVolume')}
          disabled={blocked}
          danger="destroy"
        />
      }
    >
      <div className="space-y-3 text-sm break-words text-ink">
        <p>
          {t('volumes.deleteVolumeWarning', {
            volume: volumeLabel(volume),
            namespace: volume.namespace,
          })}
        </p>
        {volume.ownerUsername && (
          <p>{t('volumes.deleteVolumeOwner', { owner: ownerFullLabel(volume) })}</p>
        )}
        {confirm.field}
      </div>
    </Dialog>
  );
}
