// Attach before the UI assigns its media URL. Sample dialogs loop; finished works normally end.
async function monitorPlayback(frame, id) {
  await frame.locator('#' + id).evaluate(video => {
    const metrics = { events: [], layoutChanges: [], renderedCallbacks: 0, sourceChanges: 0, maxPresentationGapMs: 0, longCallbacks: [] };
    const listeners = [];
    let started, previousTime, previousPresentation, previousFrame, lastBox, src, callback;
    let baseline = video.getVideoPlaybackQuality();
    const geometry = () => {
      return [video, window.frameElement].filter(Boolean).map(element => {
        const r = element.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height].map(v => Math.round(v * 10) / 10).join(',');
      }).join('/');
    };
    function finish(reason) {
      if (metrics.done) return;
      metrics.done = reason;
      const quality = video.getVideoPlaybackQuality();
      metrics.totalFrames = quality.totalVideoFrames - baseline.totalVideoFrames;
      metrics.droppedFrames = quality.droppedVideoFrames - baseline.droppedVideoFrames;
      metrics.duration = video.duration;
      metrics.elapsedMs = Math.round(performance.now() - started);
      metrics.playedTo = video.played.length ? video.played.end(0) : 0;
      for (const [name, listener] of listeners) video.removeEventListener(name, listener);
      if (callback) video.cancelVideoFrameCallback(callback);
    }
    function onFrame(_now, meta) {
      if (!started) {
        callback = video.requestVideoFrameCallback(onFrame);
        return;
      }
      const box = geometry();
      if (lastBox && box !== lastBox) metrics.layoutChanges.push({time:Number(meta.mediaTime.toFixed(3)), from:lastBox, to:box});
      lastBox = box;
      if (src && src !== video.currentSrc) metrics.sourceChanges++;
      src = video.currentSrc;
      if (previousTime != null && meta.mediaTime < previousTime && previousTime > video.duration - 0.25) return finish('loop');
      metrics.renderedCallbacks++;
      if (previousPresentation != null) {
        const gapMs = Math.round(meta.expectedDisplayTime - previousPresentation);
        metrics.maxPresentationGapMs = Math.max(metrics.maxPresentationGapMs, gapMs);
        if (gapMs >= 65) metrics.longCallbacks.push({ time:Number(meta.mediaTime.toFixed(3)), gapMs, frames:meta.presentedFrames - previousFrame });
      }
      previousTime = meta.mediaTime;
      previousPresentation = meta.expectedDisplayTime;
      previousFrame = meta.presentedFrames;
      callback = video.requestVideoFrameCallback(onFrame);
    }
    for (const name of ['loadstart','loadedmetadata','playing','waiting','stalled','seeking','seeked','pause','emptied','ended','error']) {
      const listener = () => {
        if (name === 'loadstart' && !started) baseline = video.getVideoPlaybackQuality();
        if (name === 'playing' && !started) started = performance.now();
        metrics.events.push([name, Number(video.currentTime.toFixed(3))]);
        if (name === 'ended' || name === 'error') finish(name);
      };
      video.addEventListener(name, listener);
      listeners.push([name, listener]);
    }
    callback = video.requestVideoFrameCallback(onFrame);
    video.playbackAudit = metrics;
  });
}
async function playbackReport(frame, id) {
  await frame.waitForFunction(key => document.getElementById(key).playbackAudit?.done, id, { timeout:45000 });
  return frame.locator('#' + id).evaluate(video => video.playbackAudit);
}
module.exports = { monitorPlayback, playbackReport };
