import type { Db } from '../db/database.js';
import { listFolders } from './repository.js';

interface Entry {
  /** How often, in minutes, so a changed choice starts a new wait. */
  minutes: number;
  /** When the next scan is due, in milliseconds since 1970. */
  due: number;
}

/**
 * Scans the library on a schedule, for folders that can't be watched. Each
 * folder can have its own interval. A scan always covers every folder, so when
 * a folder is due the whole library is scanned. Any finished scan, from the
 * button, from Auto-scan, or from this schedule, starts every wait again, so a
 * library is not scanned twice for the same wait.
 */
export class RescanSchedule {
  private readonly entries = new Map<number, Entry>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    private readonly db: Db,
    /** Starts a scan. It does nothing if a scan is already running. */
    private readonly startScan: () => Promise<void>,
    private readonly now: () => number = Date.now,
    /** Called when a scheduled scan fails. */
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {}

  /** Reads the folders again. Call it when a folder is added, changed, or removed. */
  sync(): void {
    const folders = listFolders(this.db);
    const wanted = new Set<number>();
    for (const folder of folders) {
      if (folder.rescanMinutes === null) {
        continue;
      }
      wanted.add(folder.id);
      if (this.entries.get(folder.id)?.minutes !== folder.rescanMinutes) {
        this.entries.set(folder.id, {
          minutes: folder.rescanMinutes,
          due: this.now() + folder.rescanMinutes * 60_000,
        });
      }
    }
    for (const id of [...this.entries.keys()]) {
      if (!wanted.has(id)) {
        this.entries.delete(id);
      }
    }
    this.arm();
  }

  /** Call after every scan: all waits start again from now. */
  scanFinished(): void {
    for (const entry of this.entries.values()) {
      entry.due = this.now() + entry.minutes * 60_000;
    }
    this.arm();
  }

  /** When the folder's next scheduled scan is due (an ISO date), or null if it has no schedule. */
  nextRescanAt(folderId: number): string | null {
    const entry = this.entries.get(folderId);
    return entry === undefined ? null : new Date(entry.due).toISOString();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (this.closed || this.entries.size === 0) {
      return;
    }
    const soonest = Math.min(...[...this.entries.values()].map((entry) => entry.due));
    // A timer holds at most about 24 days. The longest wait is a day.
    this.timer = setTimeout(() => void this.fire(), Math.max(0, soonest - this.now()));
    this.timer.unref();
  }

  private async fire(): Promise<void> {
    if (this.closed) {
      return;
    }
    try {
      await this.startScan();
    } catch (error) {
      this.onError(error);
    } finally {
      // Whether the scan ran, was already running, or failed, wait for the next one.
      this.scanFinished();
    }
  }
}
