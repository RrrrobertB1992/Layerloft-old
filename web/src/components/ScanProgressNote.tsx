import type { ScanProgress } from '@layerloft/shared';
import { describeScanProgress, lastPathPart } from '../format';

/** Where a running scan is: what it is doing, a bar when the total is known, and the file it is on. */
export function ScanProgressNote({ progress }: { progress: ScanProgress }) {
  const known = progress.total !== null && progress.total > 0;
  return (
    <span className="scan-progress">
      <span className="scan-note" role="status" aria-live="off">
        {describeScanProgress(progress)}
      </span>
      {known ? (
        <progress aria-label="Scan progress" value={progress.done} max={progress.total ?? 1} />
      ) : (
        <progress aria-label="Scan progress" />
      )}
      {progress.current !== null && (
        <span className="scan-file" title={progress.current}>
          {lastPathPart(progress.current)}
        </span>
      )}
    </span>
  );
}
