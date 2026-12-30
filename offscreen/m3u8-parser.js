/**
 * m3u8-parser.js — minimal HLS playlist parser.
 * Pure functions, no DOM, no imports.
 */

/**
 * Resolve a potentially-relative URL against a base URL.
 * @param {string} url
 * @param {string} base
 * @returns {string}
 */
function resolveUrl(url, base) {
  if (!url) return url;
  try {
    return new URL(url, base).href;
  } catch {
    return url;
  }
}

/**
 * Parse an attribute list string from a tag like:
 *   BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
 * Returns an object with upper-cased keys.
 * @param {string} attrStr
 * @returns {Record<string, string>}
 */
function parseAttrs(attrStr) {
  var result = {};
  // Match KEY=VALUE or KEY="VALUE" pairs
  var re = /([A-Z0-9_-]+)=("(?:[^"\\]|\\.)*"|[^,]*)/g;
  var m;
  while ((m = re.exec(attrStr)) !== null) {
    var key = m[1];
    var val = m[2];
    // Strip surrounding quotes
    if (val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

/**
 * Build a human-readable variant name.
 * @param {object} attrs — parsed EXT-X-STREAM-INF attrs
 * @returns {string}
 */
function variantName(attrs) {
  var bw = attrs['BANDWIDTH'];
  var res = attrs['RESOLUTION'];
  var mbps = bw ? (parseInt(bw, 10) / 1e6).toFixed(1) + ' Mbps' : null;

  var height = null;
  if (res) {
    var parts = res.split('x');
    if (parts.length === 2) height = parts[1] + 'p';
  }

  if (height && mbps) return height + ' · ' + mbps;
  if (height) return height;
  if (mbps) return mbps;
  return 'audio';
}

/**
 * Parse an M3U8 playlist text.
 *
 * Returns one of:
 *   { kind: 'master', variants: Array<{url, bandwidth, resolution, codecs, name, audioUrl}> }
 *     audioUrl — separate audio rendition (EXT-X-MEDIA TYPE=AUDIO) for the
 *     variant's AUDIO group, or null when audio is muxed into the variant.
 *   { kind: 'media', segments: Array<{url, duration, byteRange?, init?}>,
 *     totalDuration: number, targetDuration: number, encrypted: boolean, live: boolean }
 *
 * @param {string} text       — raw playlist text
 * @param {string} baseUrl    — used to resolve relative URIs
 * @returns {object}
 */
export function parseM3U8(text, baseUrl) {
  var lines = text.split(/\r?\n/);
  var isMaster = false;

  // Master detection pass
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      isMaster = true;
      break;
    }
  }

  if (isMaster) return parseMaster(lines, baseUrl);
  return parseMedia(lines, text, baseUrl);
}

/**
 * The variants of a master playlist, best first, with their audio renditions.
 * @param {string[]} lines
 * @param {string} baseUrl
 * @returns {{kind: 'master', variants: object[], audioOnly: Array<{url: string, name: string}>,
 *   subtitles: Array<{url: string, lang: ?string, name: string, isDefault: boolean, forced: boolean}>}}
 */
function parseMaster(lines, baseUrl) {
  var variants = [];
  var pendingVariant = null;
  /** GROUP-ID → Array<{uri, isDefault}> for TYPE=AUDIO renditions */
  var audioGroups = {};
  var subtitles = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line === '#EXTM3U') continue;

    if (line.startsWith('#EXT-X-MEDIA:')) {
      var media = parseAttrs(line.slice('#EXT-X-MEDIA:'.length));
      if (media['TYPE'] === 'SUBTITLES' && media['URI']) {
        var subUrl = resolveUrl(media['URI'], baseUrl);
        if (!subtitles.some(function(t) { return t.url === subUrl; })) {
          subtitles.push({
            url: subUrl,
            lang: media['LANGUAGE'] || null,
            name: media['NAME'] || media['LANGUAGE'] || 'subtitles',
            isDefault: media['DEFAULT'] === 'YES',
            forced: media['FORCED'] === 'YES',
          });
        }
      }
      if (media['TYPE'] === 'AUDIO' && media['GROUP-ID']) {
        var g = audioGroups[media['GROUP-ID']] || (audioGroups[media['GROUP-ID']] = []);
        g.push({
          uri: media['URI'] ? resolveUrl(media['URI'], baseUrl) : null,
          isDefault: media['DEFAULT'] === 'YES',
          name: media['NAME'] || media['LANGUAGE'] || 'audio',
        });
      }
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      var attrStr = line.slice('#EXT-X-STREAM-INF:'.length);
      pendingVariant = parseAttrs(attrStr);
      continue;
    }

    if (pendingVariant && !line.startsWith('#')) {
      var url = resolveUrl(line, baseUrl);
      variants.push({
        url,
        bandwidth: pendingVariant['BANDWIDTH'] ? parseInt(pendingVariant['BANDWIDTH'], 10) : 0,
        resolution: pendingVariant['RESOLUTION'] || null,
        codecs: pendingVariant['CODECS'] || null,
        frameRate: parseFloat(pendingVariant['FRAME-RATE']) || null,
        name: variantName(pendingVariant),
        audioGroup: pendingVariant['AUDIO'] || null,
      });
      pendingVariant = null;
      continue;
    }
  }

  // Attach the audio rendition for each variant's AUDIO group: the DEFAULT
  // one, else the first that has a URI. A rendition without a URI means the
  // audio is already inside the variant stream.
  variants.forEach(function(v) {
    var group = v.audioGroup ? audioGroups[v.audioGroup] : null;
    var pick = null;
    if (group && group.length) {
      pick = group.find(function(r) { return r.isDefault && r.uri; }) ||
             group.find(function(r) { return r.uri; }) || null;
    }
    v.audioUrl = pick && pick.uri !== v.url ? pick.uri : null;
    delete v.audioGroup;

    var dims = (v.resolution || '').split('x');
    v.width = dims.length === 2 ? parseInt(dims[0], 10) || null : null;
    v.height = dims.length === 2 ? parseInt(dims[1], 10) || null : null;
    // In-stream audio if CODECS names an audio codec; unknown CODECS is
    // assumed to carry audio (most muxed streams omit it).
    v.hasAudio = !!v.audioUrl || !v.codecs || /mp4a|ac-3|ec-3|opus|mp3/i.test(v.codecs);
  });

  // Audio renditions that have their own playlist (for "audio only").
  var audioOnly = [];
  var seenAudio = {};
  Object.keys(audioGroups).forEach(function(gid) {
    audioGroups[gid].forEach(function(r) {
      if (r.uri && !seenAudio[r.uri]) {
        seenAudio[r.uri] = true;
        audioOnly.push({ url: r.uri, name: r.name });
      }
    });
  });

  // Sort descending by bandwidth
  variants.sort(function(a, b) { return b.bandwidth - a.bandwidth; });

  return { kind: 'master', variants, audioOnly, subtitles };
}

/**
 * The segments of a media playlist, init segments included.
 * @param {string[]} lines
 * @param {string} text  the whole playlist (for the ENDLIST check)
 * @param {string} baseUrl
 * @returns {{kind: 'media', segments: object[], totalDuration: number,
 *   targetDuration: number, encrypted: boolean, live: boolean}}
 */
function parseMedia(lines, text, baseUrl) {
  var segments = [];
  var totalDuration = 0;
  var targetDuration = 0;
  var encrypted = false;
  var pendingDuration = null;
  var pendingByteRange = null;
  var byteRangeOffset = 0; // running offset for relative byte-ranges
  var lastMapKey = null; // skip repeats of the same init segment
  var nextSeq = 0; // EXT-X-MEDIA-SEQUENCE of the next media segment

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line === '#EXTM3U') continue;

    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length)) || 0;
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      nextSeq = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      var keyAttrs = parseAttrs(line.slice('#EXT-X-KEY:'.length));
      if (keyAttrs['METHOD'] && keyAttrs['METHOD'] !== 'NONE') {
        encrypted = true;
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      var mapAttrs = parseAttrs(line.slice('#EXT-X-MAP:'.length));
      if (mapAttrs['URI']) {
        var mapUrl = resolveUrl(mapAttrs['URI'], baseUrl);
        var initSeg = { init: true, url: mapUrl };
        if (mapAttrs['BYTERANGE']) {
          var mbr = mapAttrs['BYTERANGE'].split('@');
          var mlen = parseInt(mbr[0], 10);
          if (!isNaN(mlen)) {
            initSeg.byteRange = { offset: mbr.length > 1 ? parseInt(mbr[1], 10) || 0 : 0, length: mlen };
          }
        }
        var mapKey = mapUrl + '|' + (mapAttrs['BYTERANGE'] || '');
        if (mapKey !== lastMapKey) segments.push(initSeg);
        lastMapKey = mapKey;
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      var durStr = line.slice('#EXTINF:'.length).split(',')[0];
      pendingDuration = parseFloat(durStr) || 0;
      continue;
    }

    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      var brStr = line.slice('#EXT-X-BYTERANGE:'.length);
      var atParts = brStr.split('@');
      var length = parseInt(atParts[0], 10);
      var offset = atParts.length > 1 ? parseInt(atParts[1], 10) : byteRangeOffset;
      pendingByteRange = { offset, length };
      byteRangeOffset = offset + length;
      continue;
    }

    // URI line (non-tag, non-empty)
    if (!line.startsWith('#')) {
      if (pendingDuration !== null) {
        var seg = {
          url: resolveUrl(line, baseUrl),
          duration: pendingDuration,
          seq: nextSeq++,
        };
        if (pendingByteRange) {
          seg.byteRange = pendingByteRange;
          pendingByteRange = null;
        }
        segments.push(seg);
        totalDuration += pendingDuration;
        pendingDuration = null;
      }
      continue;
    }
  }

  // VOD playlists end with #EXT-X-ENDLIST; without it the playlist is live
  // (a sliding window that keeps growing).
  var live = !/^#EXT-X-ENDLIST\s*$/m.test(text);

  return { kind: 'media', segments, totalDuration, targetDuration, encrypted, live };
}
