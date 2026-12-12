import type { ScanProgress, ScanSummary } from '@layerloft/shared';

/** File size in bytes as a short label, for example "4.2 MB". */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** The file type as shown on a card, for example "STL". */
export function fileTypeLabel(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) {
    return 'FILE';
  }
  return name.slice(dot + 1).toUpperCase();
}

/** The folder a file is in. Understands both / and \ separators. */
export function parentFolder(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (index < 0) {
    return '';
  }
  // Keep the root of "/model.stl" as "/".
  return index === 0 ? filePath.slice(0, 1) : filePath.slice(0, index);
}

/** Just the name of the folder a file is in, for example "Boats". */
export function folderName(filePath: string): string {
  const parent = parentFolder(filePath);
  const index = Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\'));
  const name = parent.slice(index + 1);
  return name === '' ? parent : name;
}

/** A date such as "Dec 5". */
export function formatShortDate(iso: string, locale?: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  if (timeZone !== undefined) {
    options.timeZone = timeZone;
  }
  return new Date(iso).toLocaleDateString(locale, options);
}

/** A one-line description of what a scan changed, for example "2 added, 1 missing". */
export function summarizeScan(summary: ScanSummary): string {
  const parts: string[] = [];
  if (summary.added > 0) parts.push(`${summary.added} added`);
  if (summary.updated > 0) parts.push(`${summary.updated} updated`);
  if (summary.moved > 0) parts.push(`${summary.moved} moved`);
  if (summary.restored > 0) parts.push(`${summary.restored} restored`);
  if (summary.markedMissing > 0) parts.push(`${summary.markedMissing} missing`);
  return parts.length > 0 ? parts.join(', ') : 'No changes';
}

/** What a running scan is doing, for example "Hashing files: 412 of 1,030". */
export function describeScanProgress(progress: ScanProgress): string {
  const count = (n: number): string => n.toLocaleString('en-US');
  switch (progress.phase) {
    case 'finding':
      return `Looking for files: ${count(progress.done)} found`;
    case 'zips':
      return `Reading zips: ${count(progress.done)} of ${count(progress.total ?? progress.done)}`;
    case 'hashing':
      return `Hashing files: ${count(progress.done)} of ${count(progress.total ?? progress.done)}`;
    case 'saving':
      return 'Saving the changes…';
  }
}

/** The last part of a path, for example "puzzle.zip". Understands both / and \\ separators. */
export function lastPathPart(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return trimmed.slice(index + 1);
}

/** How often a scheduled scan runs, as a person says it: "every hour". */
export function describeRescanEvery(minutes: number): string {
  if (minutes === 60) return 'every hour';
  if (minutes === 1440) return 'every day';
  if (minutes % 60 === 0) return `every ${minutes / 60} hours`;
  return `every ${minutes} minutes`;
}

/**
 * The status line of a folder with a scan schedule, for example
 * "Rescans every hour. Next scan about 3:40 PM." The next time is left out
 * when it is not known.
 */
export function describeRescan(
  minutes: number,
  nextRescanAt: string | null,
  now: Date = new Date(),
  locale?: string,
): string {
  const every = `Rescans ${describeRescanEvery(minutes)}.`;
  if (nextRescanAt === null) {
    return every;
  }
  const next = new Date(nextRescanAt);
  const time = next.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const sameDay = next.toDateString() === now.toDateString();
  const when = sameDay
    ? time
    : `${next.toLocaleDateString(locale, { month: 'short', day: 'numeric' })}, ${time}`;
  return `${every} Next scan about ${when}.`;
}
