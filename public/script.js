// Configuration
const MASTER_URL = '/videos/master.m3u8';
const BUFFER_TARGET = 30;       // seconds of buffer to maintain ahead
const BUFFER_LOW = 5;           // emergency re-buffer threshold
const ABR_CHECK_MS = 2000;      // how often to re-evaluate quality (ms)
// Safety margin: only switch if bandwidth is comfortably above the new level's bitrate
const UPGRADE_SAFETY = 1.4;     // need 40% headroom to upgrade
const DOWNGRADE_SAFETY = 1.0;   // switch down as soon as we fall below the level

// State
const video = document.getElementById('video');
const mediaSource = new MediaSource();
let sourceBuffer;
let levels = [];              // parsed ABR levels, sorted highest→lowest bitrate
let currentLevel = -1;        // index into `levels` currently being fetched
let nextSegIdx = 0;           // next segment index to fetch (within current playlist)
let isFetching = false;
let isSwitching = false;      // true while a quality switch is in flight
let estBandwidth = Infinity;  // bits/sec, running estimate
let switchesUp = 0;
let switchesDown = 0;
let simulatedBW = null;       // null = no throttle, else max bits/sec

// Fetch a segment and stream-append its chunks directly into the sourceBuffer.
// Throttle is simulated by sleeping between chunks based on simulatedBW.
// This means MSE gets data progressively (like a real slow network) instead of
// receiving the whole segment at once after a long sleep — preventing stalls.
async function fetchAndAppend(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);

  const reader = res.body.getReader();
  let totalBytes = 0;
  const t0 = performance.now();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    totalBytes += value.byteLength;

    // Append this chunk to the sourceBuffer immediately.
    await waitForSB();
    sourceBuffer.appendBuffer(value);
    await waitForSB();

    // Throttle: sleep long enough so that cumulative bytes match the simulated rate.
    if (simulatedBW) {
      const shouldTakeSec = (totalBytes * 8) / simulatedBW;
      const elapsed = (performance.now() - t0) / 1000;
      const delay = shouldTakeSec - elapsed;
      if (delay > 0) await sleep(delay * 1000);
    }
  }

  const elapsed = (performance.now() - t0) / 1000;
  if (totalBytes > 0 && elapsed > 0) {
    updateBandwidthEstimate((totalBytes * 8) / elapsed);
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Exponential moving average for bandwidth
function updateBandwidthEstimate(bps) {
  if (!isFinite(bps) || bps <= 0) return;
  if (estBandwidth === Infinity) {
    estBandwidth = bps;
  } else {
    estBandwidth = 0.7 * estBandwidth + 0.3 * bps;
  }
  updateUI();
}

// M3U8 Parser
function parseM3U8Master(text, baseUrl) {
  const lines   = text.split('\n').map(l => l.trim()).filter(Boolean);
  const levels  = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bwMatch = lines[i].match(/BANDWIDTH=(\d+)/);
      const resMatch= lines[i].match(/RESOLUTION=([\dx]+)/);
      const uri = lines[i + 1];
      if (bwMatch && uri) {
        const base = baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1);
        levels.push({
          bandwidth: parseInt(bwMatch[1]),
          resolution: resMatch ? resMatch[1] : '?',
          url: base + uri,
          segments: null   // lazy-loaded
        });
      }
    }
  }
  // Sort highest bandwidth first
  levels.sort((a, b) => b.bandwidth - a.bandwidth);
  return levels;
}

function parseM3U8Playlist(text, baseUrl) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const segments = [];
  let duration = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXTINF')) {
      const dur = parseFloat(lines[i].split(':')[1]);
      const uri = lines[i + 1];
      if (uri && !uri.startsWith('#')) {
        const base = baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1);
        segments.push({ duration: dur, url: base + uri });
      }
    }
  }
  return segments;
}

// Level loader
async function ensureSegmentsLoaded(levelIdx) {
  const level = levels[levelIdx];
  if (level.segments) return;
  const res  = await fetch(level.url);
  const text = await res.text();
  level.segments = parseM3U8Playlist(text, level.url);
  log(`Loaded playlist for ${qualityLabel(levelIdx)} (${level.segments.length} segments)`, 'info');
}

// Core ABR logic
function chooseLevel() {
  // levels[] is sorted highest→lowest bandwidth (index 0 = best quality).
  // Walk from best to worst and return the first level we can sustain.
  for (let i = 0; i < levels.length; i++) {
    const needed = levels[i].bandwidth;
    // Upgrading (i < currentLevel) requires a safety margin to avoid thrashing.
    // Staying or downgrading (i >= currentLevel) needs no extra headroom.
    const margin = (i < currentLevel) ? UPGRADE_SAFETY : DOWNGRADE_SAFETY;
    if (estBandwidth >= needed * margin) return i;
  }
  return levels.length - 1; // fallback to lowest
}

// Segment fetching loop
async function fetchLoop() {
  if (isFetching || isSwitching) return;
  isFetching = true;
  try {
    await _fetchLoop();
  } finally {
    isFetching = false;
  }
}

async function _fetchLoop() {
  while (true) {
    // Stop if buffer is full enough
    const bufferAhead = getBufferAhead();
    if (bufferAhead >= BUFFER_TARGET) break;

    // Pick level
    const desired = chooseLevel();

    // If we need to switch, handle it
    if (desired !== currentLevel) {
      await switchToLevel(desired);
    }

    // Ensure segments are loaded
    await ensureSegmentsLoaded(currentLevel);
    const segs = levels[currentLevel].segments;

    if (nextSegIdx >= segs.length) {
      // End of stream — signal EOS if MSE is ready
      if (!sourceBuffer.updating && mediaSource.readyState === 'open') {
        try { mediaSource.endOfStream(); } catch(e) {}
      }
      break;
    }

    const seg = segs[nextSegIdx];
    log(`fetching ${qualityLabel(currentLevel)} seg[${nextSegIdx}]`, 'info');

    try {
      // fetchAndAppend streams chunks directly into the sourceBuffer,
      // so the video gets data progressively instead of waiting for the
      // full segment to download first.
      await fetchAndAppend(seg.url);
    } catch (e) {
      log(`fetch error: ${e.message}`, 'warn');
      await sleep(1000);
      continue;
    }

    nextSegIdx++;
    updateUI();
  }
}

// Quality switch
async function switchToLevel(desired) {
  isSwitching = true;
  const prev = currentLevel;
  const dir  = desired < currentLevel ? 'upgrade' : (currentLevel === -1 ? 'init' : 'downgrade');

  log(
    `${dir === 'upgrade' ? 'up' : dir === 'downgrade' ? 'down' : 'init'} ${prev === -1 ? '' : qualityLabel(prev) + ' -> '}${qualityLabel(desired)}`,
    dir === 'upgrade' ? 'upgrade' : dir === 'downgrade' ? 'downgrade' : 'info'
  );

  if (dir === 'upgrade') switchesUp++;
  if (dir === 'downgrade') switchesDown++;

  // Load the new level's segments if needed
  await ensureSegmentsLoaded(desired);

  const newSegs = levels[desired].segments;

  // Find which segment in the new playlist covers the current buffer end.
  // We never remove buffered data — in sequence mode, removing and re-appending
  // causes new data to land at the wrong timeline position, stalling playback.
  // Instead, we leave what's buffered intact and start appending the new quality
  // right after it. The old quality plays until consumed; new quality follows.
  const bufEnd = getBufferEnd();
  let t = 0;
  let newSegIdx = 0;
  for (let i = 0; i < newSegs.length; i++) {
    if (t + newSegs[i].duration > bufEnd) { newSegIdx = i; break; }
    t += newSegs[i].duration;
    newSegIdx = i + 1; // keep advancing if bufEnd is past this segment
  }
  newSegIdx = Math.min(newSegIdx, newSegs.length - 1);

  currentLevel = desired;
  nextSegIdx = newSegIdx;
  isSwitching = false;

  log(`resuming from seg[${newSegIdx}] (bufEnd=${bufEnd.toFixed(1)}s)`, 'info');
}

// ABR periodic check
// This is the key missing piece: continuously re-evaluate quality
// even while we're not actively fetching (e.g. buffer is full).
setInterval(() => {
  if (!sourceBuffer || levels.length === 0) return;

  const desired = chooseLevel();
  if (desired !== currentLevel && !isFetching && !isSwitching) {
    // Trigger a fetch cycle which will handle the switch
    fetchLoop();
  } else if (desired !== currentLevel && isFetching) {
    // The fetch loop will pick it up on next iteration naturally
    // because chooseLevel() is called at the top of each segment fetch
  }

  updateUI();
}, ABR_CHECK_MS);

// MSE bootstrap
async function initPlayer() {
  if (!MediaSource.isTypeSupported('video/mp2t')) {
    // Most browsers need a container they understand.
    // We use 'video/mp2t' — if unsupported, fall back to direct src.
    log('⚠ MediaSource TS not supported, trying direct URL fallback', 'warn');
    video.src = MASTER_URL;
    return;
  }

  video.src = URL.createObjectURL(mediaSource);

  mediaSource.addEventListener('sourceopen', async () => {
    log('MediaSource opened', 'info');
    sourceBuffer = mediaSource.addSourceBuffer('video/mp2t; codecs="avc1.4d4028, mp4a.40.2"');
    sourceBuffer.mode = 'sequence';

    // Fetch and parse master playlist
    const res  = await fetch(MASTER_URL);
    const text = await res.text();
    levels = parseM3U8Master(text, MASTER_URL);
    log(`Master loaded: ${levels.length} quality levels`, 'info');

    // Init bandwidth estimate conservatively (lowest level)
    estBandwidth = Infinity; // let first real download determine it

    // Start at lowest quality for safety, then ramp up
    currentLevel = levels.length - 1;
    nextSegIdx   = 0;

    updateUI();
    // Don't start fetching until user hits play
  });
}

// Playback event hooks
video.addEventListener('progress', updateUI);
video.addEventListener('timeupdate', () => {
  updateUI();
  // If we're running low on buffer, trigger a fetch urgently
  if (getBufferAhead() < BUFFER_LOW && !isFetching && !isSwitching && levels.length > 0) {
    fetchLoop();
  }
});
video.addEventListener('waiting', () => {
  log('⏸ Video is waiting (buffer underrun)', 'warn');
  if (!isFetching) fetchLoop();
});
video.addEventListener('canplay', () => {
  log('▶ canplay fired — video can start', 'info');
});

// Controls
const playBtn = document.getElementById('playBtn');
const volSlider = document.getElementById('volSlider');
const progressBar = document.getElementById('progressBar');
const progressFill = document.getElementById('progressFill');
const bufferedFill = document.getElementById('bufferedFill');
const timeLabel = document.getElementById('timeLabel');

playBtn.addEventListener('click', () => {
  if (video.paused) {
    video.play();
    playBtn.textContent = '⏸ Pause';
    if (!isFetching) fetchLoop();
  } else {
    video.pause();
    playBtn.textContent = '▶ Play';
  }
});

volSlider.addEventListener('input', () => { video.volume = volSlider.value; });

progressBar.addEventListener('click', (e) => {
  if (!video.duration) return;
  const r = progressBar.getBoundingClientRect();
  const pct = (e.clientX - r.left) / r.width;
  video.currentTime = pct * video.duration;
});

// Bandwidth slider
const bwSlider = document.getElementById('bwSlider');
const bwLabel  = document.getElementById('bwLabel');

bwSlider.addEventListener('input', () => {
  const kbps = parseInt(bwSlider.value);
  setBW(kbps);
});

function setBW(kbps) {
  bwSlider.value = kbps;
  simulatedBW = kbps * 1000; // to bits/sec
  bwLabel.textContent = kbps >= 1000 ? `${(kbps/1000).toFixed(1)} Mbps` : `${kbps} Kbps`;
  // Inject this as an immediate bandwidth estimate so ABR reacts right away
  estBandwidth = simulatedBW;
  updateUI();
  // Force an ABR check
  if (levels.length > 0 && !isFetching && !isSwitching) fetchLoop();
}

// Helpers
function getBufferEnd() {
  const buf = video.buffered;
  if (!buf || buf.length === 0) return 0;
  return buf.end(buf.length - 1);
}

function getBufferAhead() {
  const bufEnd = getBufferEnd();
  return Math.max(0, bufEnd - video.currentTime);
}

function waitForSB() {
  return new Promise(resolve => {
    if (!sourceBuffer.updating) { resolve(); return; }
    sourceBuffer.addEventListener('updateend', resolve, { once: true });
  });
}


function qualityLabel(idx) {
  if (idx < 0 || idx >= levels.length) return '?';
  return levels[idx].resolution;
}

function fmtBps(bps) {
  if (!isFinite(bps)) return '∞';
  if (bps >= 1e6) return `${(bps/1e6).toFixed(2)} Mbps`;
  if (bps >= 1e3) return `${(bps/1e3).toFixed(0)} Kbps`;
  return `${bps.toFixed(0)} bps`;
}

function fmtTime(s) {
  if (!isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2,'0')}`;
}

// UI update
function updateUI() {
  // Progress
  if (video.duration) {
    const pct = (video.currentTime / video.duration) * 100;
    progressFill.style.width = pct + '%';
    const bufEnd = getBufferEnd();
    bufferedFill.style.width = (bufEnd / video.duration * 100) + '%';
    timeLabel.textContent = `${fmtTime(video.currentTime)} / ${fmtTime(video.duration)}`;
  }

  // Stats
  const ql = qualityLabel(currentLevel);
  document.getElementById('statQuality').textContent = ql;
  document.getElementById('statBw').textContent = fmtBps(estBandwidth);
  document.getElementById('statSeg').textContent = `${nextSegIdx} / ${currentLevel >= 0 && levels[currentLevel].segments ? levels[currentLevel].segments.length : '?'}`;
  document.getElementById('statBuf').textContent = getBufferAhead().toFixed(1) + 's';
  document.getElementById('statDl').textContent = simulatedBW ? fmtBps(simulatedBW) : 'Off';
  document.getElementById('statSwitches').textContent= `${switchesUp} ↑ / ${switchesDown} ↓`;

  // Quality badge
  document.getElementById('qualityBadge').textContent = ql;
}

// Log
function log(msg, type = '') {
  const body = document.getElementById('logBody');
  const ts = new Date().toLocaleTimeString();
  const el = document.createElement('div');
  el.className = 'log-entry ' + type;
  el.textContent = `[${ts}] ${msg}`;
  body.appendChild(el);
  body.scrollTop = body.scrollHeight;
  // keep max 200 entries
  while (body.children.length > 200) body.removeChild(body.firstChild);
}

// Start
initPlayer();