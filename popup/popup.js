'use strict';

// ============================================================
// Settings
// ============================================================

/**
 * In-memory settings cache, populated by loadSettings().
 * @type {{ folder: string, concurrency: number, saveAs: boolean }}
 */
var _settings = { folder: '', concurrency: 4, saveAs: true };

/**
 * Load settings from chrome.storage.local into _settings.
 * @param {function} [cb]  optional callback()
 */
function loadSettings(cb) {
  try {
    chrome.storage.local.get(
      { folder: '', concurrency: 4, saveAs: true },
      function(data) {
        if (chrome.runtime.lastError) {
          // Non-fatal: keep defaults
        } else {
          _settings.folder = typeof data.folder === 'string' ? data.folder : '';
          _settings.concurrency = typeof data.concurrency === 'number' ? data.concurrency : 4;
          _settings.saveAs = typeof data.saveAs === 'boolean' ? data.saveAs : true;
        }
        if (cb) cb();
      }
    );
  } catch (e) {
    if (cb) cb();
  }
}

/**
 * Save settings from the panel form to chrome.storage.local and _settings.
 * @param {function} [cb]
 */
function saveSettings(cb) {
  var folder = (document.getElementById('vdl-setting-folder').value || '').trim();
  var concurrency = parseInt(document.getElementById('vdl-setting-concurrency').value, 10) || 4;
  var saveAs = document.getElementById('vdl-setting-saveas').checked;

  _settings.folder = folder;
  _settings.concurrency = concurrency;
  _settings.saveAs = saveAs;

  try {
    chrome.storage.local.set({ folder: folder, concurrency: concurrency, saveAs: saveAs }, function() {
      if (cb) cb();
    });
  } catch (e) {
    if (cb) cb();
  }
}

/**
 * Populate the settings panel form fields from _settings.
 */
function populateSettingsForm() {
  document.getElementById('vdl-setting-folder').value = _settings.folder;
  var concInput = document.getElementById('vdl-setting-concurrency');
  concInput.value = String(_settings.concurrency);
  document.getElementById('vdl-setting-concurrency-val').textContent = String(_settings.concurrency);
  document.getElementById('vdl-setting-saveas').checked = _settings.saveAs;
}

/**
 * Open the settings panel (hides list and HLS panel).
 */
function openSettingsPanel() {
  populateSettingsForm();
  document.getElementById('vdl-list-view').hidden = true;
  document.getElementById('vdl-hls-panel').hidden = true;
  document.getElementById('vdl-settings-panel').hidden = false;

  // Populate version
  try {
    var manifest = chrome.runtime.getManifest();
    document.getElementById('vdl-about-version').textContent = 'v' + (manifest.version || '0.1.0');
  } catch (e) {
    document.getElementById('vdl-about-version').textContent = 'v0.1.0';
  }
}

/**
 * Close the settings panel and return to list view.
 */
function closeSettingsPanel() {
  document.getElementById('vdl-settings-panel').hidden = true;
  document.getElementById('vdl-list-view').hidden = false;
}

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
      var safe = sanitizeFilename(filename);
      var dlFilename = (_settings.folder ? _settings.folder + '/' + safe : safe);
      try {
        chrome.downloads.download(
          { url: entry.url, filename: dlFilename, saveAs: _settings.saveAs },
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
  } else if (entry.kind === 'hls') {
    btn = el('button', { className: 'vdl-btn', type: 'button', textContent: 'Open' });
    btn.addEventListener('click', function() {
      openHlsPanel(entry);
    });
  } else if (entry.kind === 'dash') {
    btn = el('button', {
      className: 'vdl-btn',
      type: 'button',
      textContent: 'DASH',
      disabled: true,
      title: 'DASH download not yet supported',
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
  // Load settings first, then resolve the active tab and render captures
  loadSettings(function() {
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
  });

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

  // Settings gear button
  document.getElementById('vdl-settings-open').addEventListener('click', function() {
    openSettingsPanel();
  });

  // Settings panel — back / cancel
  document.getElementById('vdl-settings-back').addEventListener('click', function() {
    closeSettingsPanel();
  });
  document.getElementById('vdl-settings-cancel').addEventListener('click', function() {
    closeSettingsPanel();
  });

  // Settings panel — save button
  document.getElementById('vdl-settings-save').addEventListener('click', function() {
    saveSettings(function() {
      closeSettingsPanel();
    });
  });

  // Settings concurrency slider live-update
  document.getElementById('vdl-setting-concurrency').addEventListener('input', function() {
    document.getElementById('vdl-setting-concurrency-val').textContent = this.value;
  });

  // HLS panel wiring
  initHlsPanel();
});

// ============================================================
// HLS Panel
// ============================================================

var _hlsEntry = null;          // current MediaEntry
var _hlsRequestId = null;      // current download requestId
var _hlsPort = null;           // long-lived port for progress
var _hlsVariants = [];         // parsed variants (master) or []
var _hlsIsMaster = false;
var _hlsStartPending = false;  // waiting for large-size confirmation

/**
 * Wire up static HLS panel elements (called once on DOMContentLoaded).
 */
function initHlsPanel() {
  var backBtn = document.getElementById('vdl-hls-back');
  var concurrencyInput = document.getElementById('vdl-concurrency');
  var concurrencyVal = document.getElementById('vdl-concurrency-val');
  var startBtn = document.getElementById('vdl-hls-start');
  var cancelBtn = document.getElementById('vdl-hls-cancel');
  var warnContinue = document.getElementById('vdl-hls-warn-continue');
  var warnCancel = document.getElementById('vdl-hls-warn-cancel');

  backBtn.addEventListener('click', function() {
    closeHlsPanel();
  });

  concurrencyInput.addEventListener('input', function() {
    concurrencyVal.textContent = concurrencyInput.value;
  });

  startBtn.addEventListener('click', function() {
    startHlsDownload(false);
  });

  cancelBtn.addEventListener('click', function() {
    cancelHlsDownload();
  });

  warnContinue.addEventListener('click', function() {
    document.getElementById('vdl-hls-warning').hidden = true;
    _hlsStartPending = false;
    startHlsDownload(true);
  });

  warnCancel.addEventListener('click', function() {
    document.getElementById('vdl-hls-warning').hidden = true;
    _hlsStartPending = false;
    setHlsStatus('');
  });
}

/**
 * Show the HLS panel for a given MediaEntry.
 * @param {object} entry
 */
function openHlsPanel(entry) {
  _hlsEntry = entry;
  _hlsVariants = [];
  _hlsIsMaster = false;
  _hlsRequestId = null;
  _hlsPort = null;
  _hlsStartPending = false;

  // Switch views
  document.getElementById('vdl-list-view').hidden = true;
  var panel = document.getElementById('vdl-hls-panel');
  panel.hidden = false;

  // Header title
  var title = inferFilename(entry).replace(/\.m3u8$/i, '.mp4');
  document.getElementById('vdl-hls-title').textContent = title;

  // Apply settings defaults to HLS concurrency slider
  var concInput = document.getElementById('vdl-concurrency');
  var concVal = document.getElementById('vdl-concurrency-val');
  concInput.value = String(_settings.concurrency);
  concVal.textContent = String(_settings.concurrency);

  // Reset UI
  document.getElementById('vdl-hls-warning').hidden = true;
  document.getElementById('vdl-hls-progress-section').hidden = true;
  document.getElementById('vdl-hls-progress').value = 0;
  document.getElementById('vdl-hls-progress-text').textContent = '';
  document.getElementById('vdl-hls-start').disabled = true;
  document.getElementById('vdl-hls-cancel').hidden = true;
  document.getElementById('vdl-variants').innerHTML = '';
  document.getElementById('vdl-hls-variants-section').hidden = false;
  setHlsStatus('Probing playlist...');

  // Probe via SW → offscreen
  sendMsg({ type: 'hls.probe', url: entry.url }, function(err, resp) {
    if (err || !resp || !resp.ok) {
      setHlsStatus('Probe failed: ' + (err || (resp && resp.error) || 'unknown'), true);
      return;
    }

    if (resp.encrypted) {
      setHlsStatus('Encrypted HLS (AES-128) is not supported.', true);
      return;
    }

    if (resp.kind === 'master') {
      _hlsIsMaster = true;
      _hlsVariants = resp.variants || [];
      renderVariants(_hlsVariants);
      setHlsStatus('');
      document.getElementById('vdl-hls-start').disabled = false;
    } else {
      // Single media playlist
      _hlsIsMaster = false;
      _hlsVariants = [];
      document.getElementById('vdl-hls-variants-section').hidden = true;
      setHlsStatus('');
      // Single media playlist: bandwidth unknown, so we cannot estimate total size.
      // 2 GB warning is only shown when the master playlist provides bandwidth info.
      document.getElementById('vdl-hls-start').disabled = false;
    }
  });
}

/**
 * Close HLS panel and return to list view.
 */
function closeHlsPanel() {
  // Cancel any active download
  if (_hlsRequestId) {
    cancelHlsDownload();
  }
  document.getElementById('vdl-hls-panel').hidden = true;
  document.getElementById('vdl-list-view').hidden = false;
  _hlsEntry = null;
}

/**
 * Render variant radio buttons.
 * @param {Array} variants
 */
function renderVariants(variants) {
  var ul = document.getElementById('vdl-variants');
  ul.innerHTML = '';

  if (!variants || variants.length === 0) {
    var li = el('li', null, el('label', { className: 'vdl-hls-label' }, 'No variants found'));
    ul.appendChild(li);
    return;
  }

  variants.forEach(function(v, i) {
    var radioId = 'vdl-variant-' + i;
    var radio = el('input', { type: 'radio', id: radioId });
    radio.name = 'vdl-variant';
    radio.value = String(i);
    if (i === 0) radio.checked = true; // highest bandwidth first

    var label = el('label', { textContent: v.name });
    label.setAttribute('for', radioId);

    var li = el('li', null, radio, label);
    li.addEventListener('click', function() { radio.checked = true; });
    ul.appendChild(li);
  });
}

/**
 * Estimate total bytes and warn if > 2 GB.
 * @param {number} totalDuration  — seconds
 * @param {number|null} bandwidth — bits/s, or null
 */
function annotateMediaSize(totalDuration, bandwidth) {
  if (!totalDuration || !bandwidth) return;
  var estimatedBytes = totalDuration * (bandwidth / 8);
  var twoGB = 2 * 1024 * 1024 * 1024;
  if (estimatedBytes > twoGB) {
    return estimatedBytes;
  }
  return null;
}

/**
 * Set the status line text and styling.
 * @param {string} msg
 * @param {boolean} [isError]
 * @param {boolean} [isDone]
 */
function setHlsStatus(msg, isError, isDone) {
  var el2 = document.getElementById('vdl-hls-status');
  el2.textContent = msg;
  el2.className = 'vdl-hls-status' +
    (isError ? ' vdl-hls-error' : '') +
    (isDone  ? ' vdl-hls-done'  : '');
}

/**
 * Begin the HLS download. Checks large-size warning first unless bypassWarn=true.
 * @param {boolean} bypassWarn
 */
function startHlsDownload(bypassWarn) {
  if (!_hlsEntry) return;

  // Determine chosen variant URL
  var variantUrl = null;
  if (_hlsIsMaster && _hlsVariants.length > 0) {
    var checked = document.querySelector('input[name="vdl-variant"]:checked');
    var idx = checked ? parseInt(checked.value, 10) : 0;
    var chosen = _hlsVariants[idx] || _hlsVariants[0];
    variantUrl = chosen.url;

    // Large-file warning
    if (!bypassWarn) {
      var bandwidth = chosen.bandwidth || 0;
      // Re-probe media playlist duration is expensive; use rough estimate via
      // bandwidth alone is not possible without duration. Skip size check if
      // we don't have it. The media probe path handles single playlists.
      // For master we show a reminder only when bandwidth > 8 Mbps.
      if (bandwidth > 8e6) {
        showHlsSizeWarning('Selected quality is ' + (bandwidth / 1e6).toFixed(1) + ' Mbps. Large files may take a while — continue?');
        return;
      }
    }
  }

  var concurrency = parseInt(document.getElementById('vdl-concurrency').value, 10) || 4;
  var baseName = inferFilename(_hlsEntry).replace(/\.[a-z0-9]{2,5}$/i, '') + '.mp4';
  baseName = sanitizeFilename(baseName);
  if (!baseName.endsWith('.mp4')) baseName += '.mp4';
  var filename = _settings.folder ? _settings.folder + '/' + baseName : baseName;

  // Connect port before sending hls.start (SW registers it on connect)
  var requestId = 'pending-' + Date.now(); // temporary; SW returns real one
  // We need SW to echo back the requestId before opening the port.
  // Strategy: send hls.start first, get requestId, then connect port.
  // Port is connected immediately after; SW queues progress messages until port arrives.

  // UI: disable start, show cancel
  document.getElementById('vdl-hls-start').disabled = true;
  document.getElementById('vdl-hls-cancel').hidden = false;
  document.getElementById('vdl-hls-progress-section').hidden = false;
  document.getElementById('vdl-hls-progress').value = 0;
  document.getElementById('vdl-hls-progress-text').textContent = 'Starting...';
  setHlsStatus('Downloading segments...');

  sendMsg({
    type: 'hls.start',
    tabId: currentTabId,
    entry: _hlsEntry,
    variantUrl: variantUrl || null,
    concurrency: concurrency,
    filename: filename,
    saveAs: _settings.saveAs,
  }, function(err, resp) {
    if (err || !resp || !resp.ok) {
      setHlsStatus('Failed to start: ' + (err || (resp && resp.error) || 'unknown'), true);
      resetHlsPanelAfterFinish();
      return;
    }

    _hlsRequestId = resp.requestId;

    // Open long-lived port so SW can relay progress
    try {
      _hlsPort = chrome.runtime.connect({ name: 'hls-' + _hlsRequestId });
      _hlsPort.onMessage.addListener(function(msg) {
        handleHlsPortMessage(msg);
      });
      _hlsPort.onDisconnect.addListener(function() {
        _hlsPort = null;
      });
    } catch (e) {
      setHlsStatus('Port error: ' + e.message, true);
    }
  });
}

/**
 * Show the large-file size warning.
 * @param {string} msg
 */
function showHlsSizeWarning(msg) {
  _hlsStartPending = true;
  document.getElementById('vdl-hls-warning-text').textContent = msg;
  document.getElementById('vdl-hls-warning').hidden = false;
}

/**
 * Handle a progress/done/error message arriving on the long-lived port.
 * @param {object} msg
 */
function handleHlsPortMessage(msg) {
  if (msg.type === 'hls.progress') {
    if (msg.phase === 'muxing') {
      setHlsStatus('Muxing to MP4...');
      document.getElementById('vdl-hls-progress').value = 100;
      document.getElementById('vdl-hls-progress-text').textContent = 'Finalising...';
      return;
    }
    var done = msg.done || 0;
    var total = msg.total || 1;
    var pct = Math.round((done / total) * 100);
    document.getElementById('vdl-hls-progress').value = pct;
    document.getElementById('vdl-hls-progress-text').textContent =
      'Downloaded ' + done + '/' + total + ' segments' +
      (msg.bytes ? ', ' + humanSize(msg.bytes) : '');
    return;
  }

  if (msg.type === 'hls.done') {
    setHlsStatus('Done — saved to Downloads.', false, true);
    document.getElementById('vdl-hls-progress').value = 100;
    document.getElementById('vdl-hls-progress-text').textContent =
      msg.sizeBytes ? humanSize(msg.sizeBytes) : '';
    resetHlsPanelAfterFinish();
    // Auto-close after 2 s
    setTimeout(function() { closeHlsPanel(); }, 2000);
    return;
  }

  if (msg.type === 'hls.error') {
    setHlsStatus((msg.error || 'Download failed.'), true);
    resetHlsPanelAfterFinish();
    return;
  }
}

/**
 * Cancel the current HLS download.
 */
function cancelHlsDownload() {
  if (_hlsRequestId) {
    sendMsg({ type: 'hls.cancel', requestId: _hlsRequestId }, function() {});
    _hlsRequestId = null;
  }
  if (_hlsPort) {
    try { _hlsPort.disconnect(); } catch {}
    _hlsPort = null;
  }
  setHlsStatus('Cancelled.');
  resetHlsPanelAfterFinish();
}

/**
 * Re-enable start button, hide cancel after completion.
 */
function resetHlsPanelAfterFinish() {
  _hlsRequestId = null;
  _hlsPort = null;
  document.getElementById('vdl-hls-start').disabled = false;
  document.getElementById('vdl-hls-cancel').hidden = true;
}
