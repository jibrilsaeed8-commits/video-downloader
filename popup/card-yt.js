/**
 * card-yt.js — the yt-dlp line on a YouTube card: the button that hands the
 * video to the helper program, and what became of it.
 */

/** `subtitleId`: the line is about that caption track's job, not the video's. */
export function ytRow(h, source, job, a, subtitleId) {
  const line = h('div', { class: 'state-line yt-line' });
  const note = (text) => line.appendChild(h('span', { class: 'why', text }));
  const button = (text, onclick) => line.appendChild(h('button', { class: 'link-btn', text, onclick }));

  if (job?.state === 'running') {
    note(`yt-dlp: ${Math.floor(job.percent || 0)}%`);
    button('Cancel', () => a.ytCancel(source.ytId + (subtitleId ? ':sub' : '')));
  } else if (job?.state === 'done') {
    note('Saved by yt-dlp to your Downloads folder.');
    button(subtitleId ? 'Save again' : 'Download again', () => a.ytStart(source.id, false, subtitleId));
  } else if (job?.reason === 'nohelper') {
    const command = navigator.platform.startsWith('Win')
      ? `powershell -ExecutionPolicy Bypass -File helper\\install.ps1 -ExtensionId ${chrome.runtime.id}`
      : `sh helper/install.sh ${chrome.runtime.id}`;
    note('Set up the helper once. In the extension folder, run: ' + command);
    button('Try again', () => a.ytStart(source.id, false, subtitleId));
  } else if (job?.reason === 'signin') {
    note('YouTube wants a sign-in. This hands your YouTube login cookies to yt-dlp for this one download; YouTube may restrict accounts used this way.');
    button('Use my sign-in', () => a.ytStart(source.id, true, subtitleId));
  } else {
    if (job?.state === 'failed') note(job.message);
    button('Download with yt-dlp', () => a.ytStart(source.id, false, subtitleId));
  }
  return line;
}
