import { FORMATS, applyFormat, exportFileName } from './formats.js';
import type { FormatId, WallState } from './formats.js';
import type { QuickEditorState } from './model.js';

export type ExportJobStatus = 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';

/**
 * One file of an export. `id` is the card it draws, or null for a Pro layout no
 * card makes, which goes out as the edit shows it.
 */
export type ExportJob = {
  id: FormatId | null;
  fileName: string;
  status: ExportJobStatus;
  error?: string;
};

const order = (id: FormatId | null) => (id === null ? -1 : FORMATS.findIndex((f) => f.id === id));

/**
 * One waiting job per card, in wall order, named by card. `captioned` is true
 * only when captions will be burned in; `smaller` marks the smaller-file export.
 */
export function createExportQueue(
  ids: Array<FormatId | null>,
  sourceBase: string,
  captioned: boolean,
  smaller = false,
): ExportJob[] {
  return [...new Set(ids)]
    .sort((a, b) => order(a) - order(b))
    .map((id) => ({
      id,
      fileName:
        id === null
          ? `${sourceBase}-edit${captioned ? '-captioned' : ''}${smaller ? '-small' : ''}.mp4`
          : exportFileName(sourceBase, id, captioned, smaller),
      status: 'waiting' as const,
    }));
}

/** The edit one job renders: its card's format, or the edit as shown for a Pro layout no card makes. */
export function jobState(edit: QuickEditorState, wall: WallState, id: FormatId | null): QuickEditorState {
  return id === null ? edit : applyFormat(edit, wall, id);
}

/** The next job to run, or null while one runs or when none wait. */
export function nextJob(jobs: ExportJob[]): ExportJob | null {
  if (jobs.some((j) => j.status === 'running')) return null;
  return jobs.find((j) => j.status === 'waiting') ?? null;
}

export function setJobStatus(jobs: ExportJob[], fileName: string, status: ExportJobStatus, error?: string): ExportJob[] {
  return jobs.map((j) => (j.fileName === fileName ? { id: j.id, fileName: j.fileName, status, ...(error ? { error } : {}) } : j));
}

/** Running and waiting jobs become cancelled; finished and failed ones stay. Unchanged gives the same array. */
export function cancelQueue(jobs: ExportJob[]): ExportJob[] {
  if (!jobs.some((j) => j.status === 'running' || j.status === 'waiting')) return jobs;
  return jobs.map((j) => (j.status === 'running' || j.status === 'waiting' ? { ...j, status: 'cancelled' } : j));
}
