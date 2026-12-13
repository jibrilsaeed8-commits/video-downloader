/**
 * Scripts to inject into a frame that has no content script yet (a tab opened
 * before the extension loaded): the manifest's isolated-world entry that holds
 * content.js, in its order, so Force detection runs everything a fresh page
 * would (e.g. hls-hints.js before content.js).
 * @param {object} manifest  chrome.runtime.getManifest()
 * @returns {string[]}
 */
export function contentScriptFiles(manifest) {
  const entry = (manifest.content_scripts || []).find(
    (c) => c.world !== 'MAIN' && (c.js || []).includes('content/content.js'));
  return entry ? [...entry.js] : ['content/content.js'];
}
