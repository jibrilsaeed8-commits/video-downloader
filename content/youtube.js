(function () {
  'use strict';

  // ─── Helpers ──────────────────────────────────────────────────────────────

  function sendEntry(partial) {
    var entry = {
      url: partial.url || '',
      kind: partial.kind || 'progressive',
      contentType: partial.contentType != null ? partial.contentType : null,
      contentLength: partial.contentLength != null ? partial.contentLength : null,
      pageUrl: partial.pageUrl || location.href,
      pageTitle: partial.pageTitle || document.title,
      source: partial.source || 'youtube',
      extractor: true,
    };
    if (partial.note != null) entry.note = partial.note;
    // Card metadata (see background/sources.js)
    ['videoId', 'title', 'thumbnail', 'duration', 'width', 'height', 'bitrateKbps',
      'container', 'group', 'ciphered'].forEach(function (k) {
      if (partial[k] != null) entry[k] = partial[k];
    });
    try {
      chrome.runtime.sendMessage({ type: 'addCapture', entry: entry });
    } catch (_) {
      // Extension reloaded — swallow
    }
  }

  function extractBalancedJson(text, startIdx) {
    if (text[startIdx] !== '{') return null;
    var depth = 0;
    var inStr = false;
    var esc = false;
    for (var i = startIdx; i < text.length; i++) {
      var c = text[i];
      if (esc) { esc = false; continue; }
      if (inStr) {
        if (c === '\\') { esc = true; continue; }
        if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return text.slice(startIdx, i + 1); }
    }
    return null;
  }

  function parseJsonLoose(text) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  // ─── Parse ytInitialPlayerResponse from inline scripts ────────────────────

  function readPlayerResponse() {
    // Primary approach: brace-balanced extraction for ytInitialPlayerResponse
    var marker = /var\s+ytInitialPlayerResponse\s*=\s*\{/;
    var scripts = document.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      var text = scripts[i].textContent || '';
      var m = marker.exec(text);
      if (m) {
        var braceIdx = m.index + m[0].length - 1; // index of the opening '{'
        var raw = extractBalancedJson(text, braceIdx);
        if (raw) {
          var parsed = parseJsonLoose(raw);
          if (parsed) return parsed;
        }
      }
    }

    return null;
  }

  // ─── Process streamingData ────────────────────────────────────────────────

  /** videoId of the page we're on, or null on non-watch pages (shorts, embeds…). */
  function currentVideoId() {
    try {
      var v = new URL(location.href).searchParams.get('v');
      if (v) return v;
      var m = location.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
      return m ? m[1] : null;
    } catch (_) {
      return null;
    }
  }

  var CONTAINERS = { 'video/mp4': 'MP4', 'video/webm': 'WEBM', 'audio/mp4': 'M4A', 'audio/webm': 'WEBM' };

  /** Thumbnail closest to 320px wide. */
  function pickThumb(list) {
    if (!Array.isArray(list) || !list.length) return null;
    var best = list[0];
    list.forEach(function (t) {
      if (Math.abs((t.width || 0) - 320) < Math.abs((best.width || 0) - 320)) best = t;
    });
    return best.url || null;
  }

  /** "1080p · video only", "audio only", "720p" (muxed) */
  function formatLabel(fmt, muxed) {
    var mime = (fmt.mimeType || '').split(';')[0];
    var isAudio = mime.indexOf('audio/') === 0;
    if (muxed) return fmt.qualityLabel || 'video';
    if (isAudio) {
      var kbps = fmt.bitrate ? ' ' + Math.round(fmt.bitrate / 1000) + 'kbps' : '';
      return 'audio only' + kbps;
    }
    return (fmt.qualityLabel || 'video') + ' · video only (no sound)';
  }

  function processPlayerResponse(pr) {
    if (!pr) return;

    var videoDetails = pr.videoDetails || {};
    var videoId = videoDetails.videoId || '';

    // Ignore a stale response for a different video than the one in the URL.
    var expected = currentVideoId();
    if (expected && videoId && videoId !== expected) return;

    var streamingData = pr.streamingData;
    if (!streamingData) return; // member-only / age-restricted / paywalled

    var baseTitle = videoDetails.title || document.title;
    var meta = {
      videoId: videoId || null,
      title: videoDetails.title || null,
      thumbnail: pickThumb(videoDetails.thumbnail && videoDetails.thumbnail.thumbnails),
      duration: videoDetails.lengthSeconds ? +videoDetails.lengthSeconds : null,
    };
    function withMeta(o) {
      for (var k in meta) if (meta[k] != null) o[k] = meta[k];
      return o;
    }

    // Live HLS
    if (streamingData.hlsManifestUrl) {
      sendEntry(withMeta({
        url: streamingData.hlsManifestUrl,
        kind: 'hls',
        source: 'youtube',
        pageTitle: baseTitle + ' - HLS (live)',
      }));
    }

    function emit(fmt, muxed) {
      if (!fmt) return;
      var itag = fmt.itag || '';
      var label = formatLabel(fmt, muxed);

      var mime = (fmt.mimeType || '').split(';')[0];
      var fields = {
        width: fmt.width || null,
        height: fmt.height || null,
        bitrateKbps: fmt.bitrate ? Math.round(fmt.bitrate / 1000) : null,
        container: CONTAINERS[mime] || null,
        group: muxed ? 'av' : (mime.indexOf('audio/') === 0 ? 'audio' : 'video'),
      };

      if (fmt.url) {
        // Clear URL — directly downloadable (no cipher)
        sendEntry(withMeta(Object.assign({
          url: fmt.url,
          kind: 'progressive',
          contentType: mime || null,
          contentLength: fmt.contentLength ? parseInt(fmt.contentLength, 10) : null,
          source: 'youtube',
          pageTitle: baseTitle + ' - ' + label + ' (itag ' + itag + ')',
        }, fields)));
      } else if (fmt.signatureCipher || fmt.cipher) {
        // Ciphered stream — cannot be downloaded without running the JS player
        sendEntry(withMeta(Object.assign({
          url: 'youtube://ciphered/' + videoId + '/' + itag,
          kind: 'ciphered',
          ciphered: true,
          source: 'youtube',
          pageTitle: 'YouTube ciphered stream — itag ' + itag + ' ' + label,
          note: 'YouTube ciphered streams require running their JS player\'s ' +
            'signature decipher. Use yt-dlp from the command line for these.',
        }, fields)));
      }
      // formats with neither url nor cipher (e.g. DRM-only) are silently skipped
    }

    if (Array.isArray(streamingData.formats)) {
      streamingData.formats.forEach(function (f) { emit(f, true); });
    }
    if (Array.isArray(streamingData.adaptiveFormats)) {
      streamingData.adaptiveFormats.forEach(function (f) { emit(f, false); });
    }
  }

  // ─── Live player response from the MAIN-world bridge (youtube-main.js) ─────
  // The bridge posts on load, on every SPA navigation, and on request.

  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data || e.data.source !== 'vdl-yt') return;
    try {
      processPlayerResponse(e.data.playerResponse);
    } catch (_) { /* swallow */ }
  });

  // ─── Force detection ──────────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === 'vdl.rescan') window.postMessage({ source: 'vdl-yt-req' }, '*');
  });

  // ─── Initial run ──────────────────────────────────────────────────────────
  // Inline script first (works even if the bridge loaded late), then ask the
  // bridge. processPlayerResponse drops it if the inline data is stale.

  try {
    processPlayerResponse(readPlayerResponse());
  } catch (_) { /* swallow */ }
  window.postMessage({ source: 'vdl-yt-req' }, '*');
})();
