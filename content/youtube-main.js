/**
 * youtube-main.js — MAIN-world bridge for youtube.js (declared in manifest.json
 * with "world": "MAIN").
 *
 * The inline ytInitialPlayerResponse <script> only describes the first video
 * loaded; YouTube navigates as an SPA after that. This bridge reads the
 * current player response from the live page and posts it to the isolated
 * world on load, on every yt-navigate-finish, and on request.
 */
(function () {
  'use strict';

  function currentResponse(navDetail) {
    try {
      var fromNav = navDetail && navDetail.response && navDetail.response.playerResponse;
      if (fromNav) return fromNav;
    } catch (_) {}
    try {
      var player = document.getElementById('movie_player');
      if (player && typeof player.getPlayerResponse === 'function') {
        var pr = player.getPlayerResponse();
        if (pr) return pr;
      }
    } catch (_) {}
    try {
      if (window.ytInitialPlayerResponse) return window.ytInitialPlayerResponse;
    } catch (_) {}
    return null;
  }

  function post(navDetail) {
    var pr = currentResponse(navDetail);
    if (!pr) return;
    try {
      // Send only what youtube.js uses, so structured clone stays small.
      window.postMessage({
        source: 'vdl-yt',
        playerResponse: {
          videoDetails: pr.videoDetails ? {
            videoId: pr.videoDetails.videoId,
            title: pr.videoDetails.title,
            lengthSeconds: pr.videoDetails.lengthSeconds,
            thumbnail: pr.videoDetails.thumbnail || null,
          } : null,
          streamingData: pr.streamingData || null,
        },
      }, '*');
    } catch (_) { /* ignore */ }
  }

  document.addEventListener('yt-navigate-finish', function (e) { post(e && e.detail); });
  window.addEventListener('message', function (e) {
    if (e.source === window && e.data && e.data.source === 'vdl-yt-req') post(null);
  });
  post(null);
})();
