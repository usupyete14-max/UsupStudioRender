import type { Story } from '../types/story';

export const LOW_RES_PREVIEW_SIZE: [number, number] = [360, 640];

export interface RenderProgress {
  frame: number;
  totalFrames: number;
  percent: number;
  elapsedMs: number;
  etaSeconds: number | null;
}

/**
 * Computes the frame index corresponding to real elapsed playback time.
 * Skips behind frames naturally so playback stays synchronized to wall-clock speed.
 */
export function computePlaybackFrame(
  elapsedMs: number,
  fps: number,
  totalFrames: number,
  loop = true,
): number {
  if (totalFrames <= 0) return 0;
  const safeFps = Math.max(1, fps);
  const safeElapsed = Math.max(0, elapsedMs);
  const rawFrame = Math.floor((safeElapsed / 1000) * safeFps);
  if (loop) {
    return rawFrame % totalFrames;
  }
  return Math.min(rawFrame, totalFrames - 1);
}

/**
 * Returns [360, 640] when low-resolution preview mode is enabled,
 * otherwise returns the exact dimensions specified in the story JSON.
 */
export function computePreviewDimensions(
  storyWidth: number,
  storyHeight: number,
  lowRes: boolean,
): [number, number] {
  if (lowRes) {
    return [...LOW_RES_PREVIEW_SIZE];
  }
  return [storyWidth, storyHeight];
}

/**
 * Calculates a balanced H.264 target bitrate proportional to pixel count and frame rate.
 */
export function computeVideoBitrate(width: number, height: number, fps: number): number {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const safeFps = Math.max(1, fps);
  const bitsPerPixelPerFrame = 0.11;
  const estimate = Math.round(safeW * safeH * safeFps * bitsPerPixelPerFrame);
  return Math.max(1_000_000, Math.min(12_000_000, estimate));
}

export function computeRenderProgress(
  completedFrames: number,
  totalFrames: number,
  elapsedMs: number,
): RenderProgress {
  const safeTotal = Math.max(1, totalFrames);
  const safeDone = Math.max(0, Math.min(completedFrames, safeTotal));
  const percent = Math.round((safeDone / safeTotal) * 100);
  const safeElapsed = Math.max(0, elapsedMs);

  let etaSeconds: number | null = null;
  if (safeDone >= 1 && safeDone < safeTotal && safeElapsed > 0) {
    const msPerFrame = safeElapsed / safeDone;
    etaSeconds = ((safeTotal - safeDone) * msPerFrame) / 1000;
  } else if (safeDone === safeTotal) {
    etaSeconds = 0;
  }

  return {
    frame: safeDone,
    totalFrames: safeTotal,
    percent,
    elapsedMs: safeElapsed,
    etaSeconds,
  };
}

export function formatRemainingTime(etaSeconds: number | null): string {
  if (etaSeconds === null || !Number.isFinite(etaSeconds)) {
    return 'Menghitung...';
  }
  if (etaSeconds <= 0) {
    return 'Selesai';
  }
  if (etaSeconds < 1) {
    return '< 1 dtk';
  }
  const rounded = Math.ceil(etaSeconds);
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  if (minutes > 0) {
    return `${minutes} mnt ${seconds} dtk`;
  }
  return `${seconds} dtk`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildOutputFileName(story: Story): string {
  const baseTitle = (story.judul || 'animasi-cerita')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  const partSuffix =
    story.part !== undefined && story.part !== null && String(story.part).trim() !== ''
      ? `-part-${String(story.part).trim().replace(/[^a-zA-Z0-9]+/g, '')}`
      : '';

  return `${baseTitle || 'animasi-cerita'}${partSuffix}.mp4`;
}
