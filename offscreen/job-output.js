/**
 * job-output.js — the output file of an offscreen stream job: its name in
 * ffmpeg's virtual FS, its MIME type, and whether the AAC audio needs the
 * ADTS-to-ASC filter (only MPEG-TS input — HLS — has ADTS headers).
 */

/**
 * @param {{tag: string, audioOnly: boolean, mp3: object|null, container: string|null, dash: boolean}} o
 * @returns {{file: string, type: string, adtsToAsc: boolean}}
 */
export function outputFor({ tag, audioOnly, mp3, container, dash }) {
  const adtsToAsc = !dash && !mp3;
  if (mp3) return { file: tag + '_out.mp3', type: 'audio/mpeg', adtsToAsc };
  if (audioOnly) {
    if (container === 'WEBM') return { file: tag + '_out.webm', type: 'audio/webm', adtsToAsc };
    if (container === 'MKV') return { file: tag + '_out.mka', type: 'audio/x-matroska', adtsToAsc };
    return { file: tag + '_out.m4a', type: 'audio/mp4', adtsToAsc };
  }
  if (container === 'WEBM') return { file: tag + '_out.webm', type: 'video/webm', adtsToAsc };
  if (container === 'MKV') return { file: tag + '_out.mkv', type: 'video/x-matroska', adtsToAsc };
  return { file: tag + '_out.mp4', type: 'video/mp4', adtsToAsc };
}
