import { describe, expect, it } from 'vitest';
import {
  fileTypeLabel,
  folderName,
  formatBytes,
  formatShortDate,
  parentFolder,
  summarizeScan,
  describeRescan,
  describeRescanEvery,
} from './format';

describe('formatBytes', () => {
  it('formats sizes with a sensible unit and precision', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1000)).toBe('1.0 KB');
    expect(formatBytes(95_000)).toBe('95.0 KB');
    expect(formatBytes(620_000)).toBe('620 KB');
    expect(formatBytes(4_200_000)).toBe('4.2 MB');
    expect(formatBytes(2_500_000_000)).toBe('2.5 GB');
  });
});

describe('fileTypeLabel', () => {
  it('uses the upper-case extension', () => {
    expect(fileTypeLabel('benchy.stl')).toBe('STL');
    expect(fileTypeLabel('gear.set.3mf')).toBe('3MF');
  });

  it('falls back to FILE when there is no usable extension', () => {
    expect(fileTypeLabel('README')).toBe('FILE');
    expect(fileTypeLabel('.hidden')).toBe('FILE');
    expect(fileTypeLabel('ends-with-dot.')).toBe('FILE');
  });
});

describe('parentFolder and folderName', () => {
  it('handles Unix paths', () => {
    expect(parentFolder('/models/boats/benchy.stl')).toBe('/models/boats');
    expect(folderName('/models/boats/benchy.stl')).toBe('boats');
  });

  it('handles Windows paths', () => {
    expect(parentFolder('C:\\models\\boats\\benchy.stl')).toBe('C:\\models\\boats');
    expect(folderName('C:\\models\\boats\\benchy.stl')).toBe('boats');
  });

  it('handles a file in the root', () => {
    expect(parentFolder('/benchy.stl')).toBe('/');
    expect(folderName('/benchy.stl')).toBe('/');
  });

  it('handles a bare file name', () => {
    expect(parentFolder('benchy.stl')).toBe('');
    expect(folderName('benchy.stl')).toBe('');
  });
});

describe('formatShortDate', () => {
  it('formats the month and day', () => {
    expect(formatShortDate('2026-12-05T10:00:00.000Z', 'en-US', 'UTC')).toBe('Dec 5');
  });
});

describe('summarizeScan', () => {
  const empty = {
    added: 0,
    updated: 0,
    moved: 0,
    restored: 0,
    markedMissing: 0,
    unchanged: 5,
    errors: [],
  };

  it('says when nothing changed', () => {
    expect(summarizeScan(empty)).toBe('No changes');
  });

  it('lists only what changed', () => {
    expect(summarizeScan({ ...empty, added: 2, markedMissing: 1 })).toBe('2 added, 1 missing');
    expect(summarizeScan({ ...empty, updated: 1, moved: 3, restored: 1 })).toBe(
      '1 updated, 3 moved, 1 restored',
    );
  });
});

describe('describeRescanEvery', () => {
  it('says the choices the way a person does', () => {
    expect(describeRescanEvery(15)).toBe('every 15 minutes');
    expect(describeRescanEvery(60)).toBe('every hour');
    expect(describeRescanEvery(360)).toBe('every 6 hours');
    expect(describeRescanEvery(1440)).toBe('every day');
  });
});

describe('describeRescan', () => {
  const now = new Date('2026-12-12T15:00:00');

  it('says when the next scan is, as a time today', () => {
    expect(describeRescan(60, '2026-12-12T15:40:00', now, 'en-US')).toBe(
      'Rescans every hour. Next scan about 3:40 PM.',
    );
  });

  it('adds the day when the next scan is not today', () => {
    expect(describeRescan(1440, '2026-12-13T09:05:00', now, 'en-US')).toBe(
      'Rescans every day. Next scan about Dec 13, 9:05 AM.',
    );
  });

  it('leaves the time out when it is not known', () => {
    expect(describeRescan(15, null, now)).toBe('Rescans every 15 minutes.');
  });
});
