/**
 * job-kinds.js — pure: what kind of job a download request makes, and which
 * jobs need the offscreen document or ffmpeg. Shared by the queue modules
 * and the service worker.
 */

/** States in which the offscreen document or the browser is working on a job. */
export const BUSY = new Set(['running', 'muxing', 'recording']);

/** Jobs the offscreen document is fetching: HLS streams, MP3 conversions and refused direct files. */
export function usesOffscreen(job) {
  return usesFfmpeg(job) || job.kind === 'live' || Boolean(job.viaOffscreen);
}

/** Jobs that need ffmpeg, which runs one job at a time. */
export function usesFfmpeg(job) {
  return job.kind === 'hls' || job.kind === 'convert' || job.kind === 'dash';
}

/**
 * 'dash' / 'hls': offscreen stream download (MP3 rows of a stream too);
 * 'convert': offscreen file fetch + MP3; else chrome.downloads.
 */
export function kindOf(option) {
  if (option && option.live) return 'live';
  if (option && option.dashUrl) return 'dash';
  if (option && option.hlsVariantUrl) return 'hls';
  return option && option.mp3Kbps ? 'convert' : 'direct';
}
