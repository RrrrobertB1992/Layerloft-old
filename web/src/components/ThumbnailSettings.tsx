import { useState } from 'react';
import type { LibraryApi } from '../api';
import {
  isSizeId,
  loadPictureSize,
  loadPieceSize,
  savePictureSize,
  savePieceSize,
  SIZE_IDS,
  SIZE_LABELS,
  type SizeId,
} from '../thumbnailSizes';
import { ThumbnailLimit } from './ThumbnailLimit';

/** A choice of one of the five sizes. It is saved as soon as it is chosen. */
function SizeChoice({
  label,
  load,
  save,
}: {
  label: string;
  load: () => SizeId;
  save: (size: SizeId) => void;
}) {
  const [size, setSize] = useState<SizeId>(load);
  return (
    <label className="field-inline">
      {label}
      <select
        value={size}
        onChange={(event) => {
          if (isSizeId(event.target.value)) {
            setSize(event.target.value);
            save(event.target.value);
          }
        }}
      >
        {SIZE_IDS.map((id) => (
          <option key={id} value={id}>
            {SIZE_LABELS[id]}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The thumbnail settings. The sizes are saved in this browser only. The size
 * limit for drawing is kept by the server, which draws the thumbnails.
 */
export function ThumbnailSettings({
  api,
  readOnly = false,
}: {
  api: Pick<LibraryApi, 'getSettings' | 'saveSettings'>;
  /** Show the limit but don't let it change, for someone who is not signed in. */
  readOnly?: boolean;
}) {
  return (
    <>
      <h3>Thumbnails</h3>
      <SizeChoice label="Picture on a model’s page" load={loadPictureSize} save={savePictureSize} />
      <SizeChoice
        label="Pictures next to the pieces of a zip"
        load={loadPieceSize}
        save={savePieceSize}
      />
      <p className="settings-help">
        The size of the thumbnails in the library is set with the slider above the library. These
        sizes are saved in this browser only.
      </p>
      <ThumbnailLimit api={api} readOnly={readOnly} />
    </>
  );
}
