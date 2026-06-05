'use strict';

// ============================================================
// DOM helpers
// ============================================================

/**
 * Create a DOM element with optional properties and children.
 * @param {string} tag
 * @param {object|null} props  — sets className, id, textContent, title, disabled, type, hidden, dataset
 * @param {...(Node|string)} children
 * @returns {HTMLElement}
 */
function el(tag, props) {
  var node = document.createElement(tag);
  if (props) {
    Object.keys(props).forEach(function(k) {
      if (k === 'className') { node.className = props[k]; }
      else if (k === 'textContent') { node.textContent = props[k]; }
      else if (k === 'title') { node.title = props[k]; }
      else if (k === 'disabled') { node.disabled = props[k]; }
      else if (k === 'type') { node.type = props[k]; }
      else if (k === 'hidden') { node.hidden = props[k]; }
      else { node.setAttribute(k, props[k]); }
    });
  }
  for (var i = 2; i < arguments.length; i++) {
    var child = arguments[i];
    if (child == null) continue;
    if (typeof child === 'string') {
      node.appendChild(document.createTextNode(child));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

// ============================================================
// Helpers
// ============================================================

/**
 * Humanize a byte count into a short string.
 * @param {number|null} bytes
 * @returns {string}
 */
function humanSize(bytes) {
  if (bytes == null || bytes === 0) return '—';
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + ' GB';
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
  return bytes + ' B';
}

/**
 * Replace characters forbidden in filenames and trim to 100 chars.
 * @param {string} s
 * @returns {string}
 */
function sanitizeFilename(s) {
  return s
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '_')
    .trim()
    .slice(0, 100);
}

/**
 * Derive a short extension label from kind + url + contentType.
 * @param {object} entry  MediaEntry
 * @returns {string}
 */
function extLabel(entry) {
  if (entry.kind === 'hls') return 'HLS';
  if (entry.kind === 'dash') return 'DASH';
  if (entry.kind === 'ciphered') return '✕';

  // progressive — inspect URL then content-type
  var url = entry.url || '';
  var ct = (entry.contentType || '').toLowerCase();

  if (/\.webm(\?|#|$)/i.test(url) || ct.indexOf('webm') !== -1) return 'WEBM';
  if (/\.(mov|quicktime)(\?|#|$)/i.test(url) || ct.indexOf('quicktime') !== -1) return 'MOV';
  if (/\.mkv(\?|#|$)/i.test(url) || ct.indexOf('matroska') !== -1) return 'MKV';
  if (/\.mp4(\?|#|$)/i.test(url) || ct.indexOf('mp4') !== -1) return 'MP4';
  if (/\.ts(\?|#|$)/i.test(url) || ct.indexOf('mpeg2') !== -1) return 'TS';
  return 'VID';
}

/**
 * Derive the CSS modifier class for the type badge.
 * @param {object} entry
 * @returns {string}
 */
function badgeClass(entry) {
  var label = extLabel(entry).toLowerCase();
  if (label === '✕') return 'vdl-badge vdl-badge-err';
  return 'vdl-badge vdl-badge-' + label;
}

/**
 * Infer a download filename from a MediaEntry.
 * @param {object} entry  MediaEntry
 * @returns {string}
 */
function inferFilename(entry) {
  // Try last URL path segment
  var name = '';
  try {
    var u = new URL(entry.url);
    var seg = u.pathname.split('/').pop();
    if (seg) name = decodeURIComponent(seg);
  } catch (e) {
    // non-parseable URL
  }

  // Derive extension
  var label = extLabel(entry);
  var extMap = { 'MP4': '.mp4', 'WEBM': '.webm', 'MOV': '.mov', 'MKV': '.mkv',
                 'TS': '.ts', 'HLS': '.m3u8', 'DASH': '.mpd', 'VID': '.mp4' };
  var ext = extMap[label] || '.mp4';

  if (name && name !== '') {
    // Ensure it has an extension
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += ext;
    return sanitizeFilename(name);
  }

  // Fall back to pageTitle
  if (entry.pageTitle) {
    return sanitizeFilename(entry.pageTitle.slice(0, 80)) + ext;
  }

  // Last resort: video-{short-id}
  var shortId = (entry.id || 'x').slice(0, 8);
  return 'video-' + shortId + ext;
}

// ============================================================
// Message helpers
// ============================================================

/**
 * Send a message to the extension service worker.
 * Calls callback(err, response).
 * @param {object} msg
 * @param {function} cb
 */
function sendMsg(msg, cb) {
  try {
    chrome.runtime.sendMessage(msg, function(resp) {
      if (chrome.runtime.lastError) {
        cb(chrome.runtime.lastError.message || 'Runtime error', null);
      } else {
        cb(null, resp);
      }
    });
  } catch (e) {
    cb(e.message || 'sendMessage threw', null);
  }
}

// ============================================================
// Render
// ============================================================

var currentTabId = null;

/**
 * Show a short error in the footer.
 * @param {string} msg
 */
function showFooterError(msg) {
  var countEl = document.getElementById('vdl-count');
  var prev = countEl.textContent;
  countEl.textContent = msg;
  countEl.classList.add('vdl-error');
  clearTimeout(showFooterError._t);
  showFooterError._t = setTimeout(function() {
    countEl.classList.remove('vdl-error');
    countEl.textContent = prev;
  }, 4000);
}

/**
 * Update the footer capture count.
 * @param {number} n
 */
function renderCount(n) {
  var footer = document.getElementById('vdl-count');
  footer.textContent = n + (n === 1 ? ' capture' : ' captures');
}

/**
 * Build a single list-item <li> for a MediaEntry.
 * @param {object} entry
 * @returns {DocumentFragment}
 */
function buildRow(entry) {
  var frag = document.createDocumentFragment();
  var isCiphered = entry.kind === 'ciphered';
  var isProgressive = entry.kind === 'progressive';
  var isStream = entry.kind === 'hls' || entry.kind === 'dash';

  var label = extLabel(entry);
  var filename = inferFilename(entry);

  // Badge
  var badge = el('span', { className: badgeClass(entry), textContent: label });

  // Filename
  var filenameEl = el('span', { className: 'vdl-filename', title: filename, textContent: filename });

  // Meta line: size, source, extractor badge
  var size = humanSize(entry.contentLength);
  var source = entry.source || 'network';
  var metaText = size + ' · ' + source;
  var metaEl = el('span', { className: 'vdl-meta' }, metaText);
  if (entry.extractor === true) {
    metaEl.appendChild(
      el('span', { className: 'vdl-extractor-badge', textContent: 'extractor' })
    );
  }

  var info = el('div', { className: 'vdl-info' }, filenameEl, metaEl);

  // Action button
  var btn;
  if (isProgressive) {
    btn = el('button', { className: 'vdl-btn', type: 'button', textContent: 'Download' });
    btn.addEventListener('click', function() {
      var safeName = filename;
      try {
        chrome.downloads.download({ url: entry.url, filename: safeName, saveAs: true },
          function(dlId) {
            if (chrome.runtime.lastError) {
              showRowError(li, chrome.runtime.lastError.message || 'Download failed');
            }
          }
        );
      } catch (e) {
        showRowError(li, e.message || 'Download error');
      }
    });
  } else if (isStream) {
    btn = el('button', {
      className: 'vdl-btn',
      type: 'button',
      textContent: 'Stream',
      disabled: true,
      title: 'HLS/DASH download arrives in Task 5'
    });
  } else {
    // ciphered or unknown
    var note = (entry.note) || 'Not downloadable';
    btn = el('button', {
      className: 'vdl-btn',
      type: 'button',
      textContent: '✕',
      disabled: true,
      title: note
    });
  }

  var action = el('div', { className: 'vdl-action' }, btn);

  var liClass = 'vdl-list-item' + (isCiphered ? ' vdl-row-disabled' : '');
  var li = el('li', { className: liClass }, badge, info, action);

  frag.appendChild(li);
  return frag;
}

/**
 * Show an inline error under a row for 4 seconds.
 * @param {HTMLElement} li
 * @param {string} msg
 */
function showRowError(li, msg) {
  // Remove any previous error
  var prev = li.nextSibling;
  if (prev && prev.classList && prev.classList.contains('vdl-row-error')) {
    prev.parentNode.removeChild(prev);
  }
  var errEl = el('li', { className: 'vdl-row-error', textContent: msg });
  li.parentNode.insertBefore(errEl, li.nextSibling);
  setTimeout(function() {
    if (errEl.parentNode) errEl.parentNode.removeChild(errEl);
  }, 4000);
}

/**
 * Render the full captures list (or empty state).
 * @param {Array} captures
 */
function render(captures) {
  var list = document.getElementById('vdl-list');
  var empty = document.getElementById('vdl-empty');

  // Clear list
  while (list.firstChild) list.removeChild(list.firstChild);

  if (!captures || captures.length === 0) {
    empty.hidden = false;
    list.hidden = true;
    renderCount(0);
    return;
  }

  empty.hidden = true;
  list.hidden = false;

  // Sort: most recent first
  var sorted = captures.slice().sort(function(a, b) { return b.foundAt - a.foundAt; });

  sorted.forEach(function(entry) {
    list.appendChild(buildRow(entry));
  });

  renderCount(captures.length);
}

// ============================================================
// Load captures from SW
// ============================================================

/**
 * Fetch captures for the current tab and render.
 */
function loadCaptures() {
  if (currentTabId == null) {
    render([]);
    var empty = document.getElementById('vdl-empty');
    empty.hidden = false;
    var hint = empty.querySelector('.vdl-empty-hint');
    if (hint) hint.textContent = 'Open a webpage first.';
    renderCount(0);
    return;
  }

  sendMsg({ type: 'getCaptures', tabId: currentTabId }, function(err, resp) {
    if (err) {
      showFooterError('Error: ' + err);
      render([]);
      return;
    }
    render((resp && resp.captures) ? resp.captures : []);
  });
}

// ============================================================
// Init
// ============================================================

document.addEventListener('DOMContentLoaded', function() {
  // Resolve the active tab, then load captures
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
      if (chrome.runtime.lastError) {
        showFooterError(chrome.runtime.lastError.message || 'Tab query error');
        render([]);
        return;
      }
      if (!tabs || tabs.length === 0) {
        currentTabId = null;
      } else {
        currentTabId = tabs[0].id;
      }
      loadCaptures();
    });
  } catch (e) {
    showFooterError(e.message || 'Init error');
    render([]);
  }

  // Refresh button
  document.getElementById('vdl-refresh').addEventListener('click', function() {
    loadCaptures();
  });

  // Clear button
  document.getElementById('vdl-clear').addEventListener('click', function() {
    if (currentTabId == null) {
      render([]);
      return;
    }
    sendMsg({ type: 'clearCaptures', tabId: currentTabId }, function(err) {
      if (err) {
        showFooterError('Clear error: ' + err);
        return;
      }
      render([]);
    });
  });
});
