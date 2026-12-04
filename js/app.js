import { initUiFallbacks, yieldToMain } from './ui-fallbacks.js';

const STATE_KEY = 'popbubbles:state:v1';
const PREFS_KEY = 'popbubbles:prefs:v1';
const SCHEME_KEY = 'popbubbles:color-scheme';
const SESSION_FLAG_KEY = 'popbubbles:hasSession';

const CHEER_MESSAGES = [
  'Pop! So crispy!',
  'Keep popping!',
  'Bubble bliss!',
  'Snap, crinkle, pop!',
  'Pure tactile joy!',
  'Unstoppable popper!',
  'Sweet bubble magic!',
];

// --- DOM References ---
const sheetEl = document.getElementById('bubble-sheet');
const burstLayer = document.getElementById('burst-layer');
const scoreEl = document.getElementById('score-value');
const sheetMetaEl = document.getElementById('sheet-meta');
const sparkleCountEl = document.getElementById('sparkle-count');
const sheetsClearedEl = document.getElementById('sheets-cleared');
const cheerEl = document.getElementById('cheer-chip');
const syncDotEl = document.getElementById('sync-dot');
const syncTextEl = document.getElementById('sync-text');
const mascotEl = document.getElementById('mascot');

const soundToggleBtn = document.getElementById('sound-toggle');
const freshSheetBtn = document.getElementById('fresh-sheet-btn');
const atprotoBtn = document.getElementById('atproto-btn');
const atprotoBtnLabel = document.getElementById('atproto-btn-label');
const installBtn = document.getElementById('install-btn');

const atprotoDialog = document.getElementById('atproto-dialog');
const atprotoForm = document.getElementById('atproto-form');
const atprotoInput = document.getElementById('atproto-id');
const atprotoSigninBtn = document.getElementById('atproto-signin-btn');
const atprotoPeekBtn = document.getElementById('atproto-peek-btn');
const atprotoConnected = document.getElementById('atproto-connected');
const atprotoStatus = document.getElementById('atproto-status');
const loopbackWarning = document.getElementById('loopback-warning');
const loopbackSwitchLink = document.getElementById('loopback-switch-link');

const accHandleEl = document.getElementById('acc-handle');
const accDidEl = document.getElementById('acc-did');
const accUriEl = document.getElementById('acc-uri');
const accSyncStateEl = document.getElementById('acc-sync-state');
const syncNowBtn = document.getElementById('atproto-sync-now-btn');
const signOutBtn = document.getElementById('atproto-signout-btn');

const optFaces = document.getElementById('opt-faces');
const optAutoRefill = document.getElementById('opt-autorefill');
const optHaptics = document.getElementById('opt-haptics');
const themeToggleBtn = document.getElementById('theme-toggle');

const toastStack = document.getElementById('toast-stack');
const livePolite = document.getElementById('live-polite');
const liveAssertive = document.getElementById('live-assertive');

// --- State ---
function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
  } catch {
    return { ...fallback };
  }
}

const state = loadJson(STATE_KEY, {
  localCount: 0,
  localSparkles: 0,
  localSheets: 0,
  unsyncedPops: 0,
  unsyncedSparkles: 0,
  unsyncedSheets: 0,
  lastSyncedAt: null,
  lastSyncedDid: null,
  accountHandle: null,
  accountDid: null,
});

const prefs = loadJson(PREFS_KEY, {
  sound: true,
  pack: localStorage.getItem('popbubbles:pack') || 'candy',
  faces: localStorage.getItem('popbubbles:faces') === '1',
  autoRefill: true,
  haptics: true,
});

let soundMod = null;
let atprotoMod = null;
let activeSession = null;
let isSyncing = false;
let syncTimer = null;
let persistTimer = null;
let refillTimer = null;
let announceTimer = null;
let mascotTimer = null;
let scoreBumpTimer = null;
let sheetPoppedCount = 0;
let sheetTotalCount = 33;
let burstIndex = 0;
const burstPool = [];
let pointerPoppedEl = null;
let deferredInstallPrompt = null;

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const darkSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
const wideSheetQuery = window.matchMedia('(min-width: 560px)');

function totalPops() {
  return state.localCount;
}

function totalSparkles() {
  return state.localSparkles;
}

function totalSheets() {
  return state.localSheets;
}

function hasUnsyncedChanges() {
  return state.unsyncedPops > 0 || state.unsyncedSparkles > 0 || state.unsyncedSheets > 0;
}

function saveStateNow() {
  clearTimeout(persistTimer);
  persistTimer = null;
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // Storage quota unavailable
  }
}

function scheduleStateSave() {
  if (persistTimer) return;
  persistTimer = setTimeout(saveStateNow, 180);
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    localStorage.setItem('popbubbles:pack', prefs.pack);
    localStorage.setItem('popbubbles:faces', prefs.faces ? '1' : '0');
  } catch {
    // Non-fatal
  }
}

// --- Lazy Modules ---

async function getSound() {
  if (!soundMod) {
    soundMod = await import('./sound.js');
  }
  return soundMod;
}

async function getAtproto() {
  if (!atprotoMod) {
    atprotoMod = await import('./atproto.js');
  }
  return atprotoMod;
}

// --- Screen Reader & Toast Helpers ---

function announce(message, { assertive = false, immediate = false } = {}) {
  const region = assertive ? liveAssertive : livePolite;
  const run = () => {
    region.textContent = '';
    requestAnimationFrame(() => {
      region.textContent = message;
    });
  };
  if (immediate || assertive) {
    clearTimeout(announceTimer);
    run();
  } else {
    clearTimeout(announceTimer);
    announceTimer = setTimeout(run, 420);
  }
}

function showToast(message, durationMs = 3400) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('popover', 'manual');

  const text = document.createElement('span');
  text.textContent = message;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.textContent = '×';

  toast.append(text, closeBtn);
  toastStack.append(toast);
  updateToastOffsets();

  const dismiss = () => {
    clearTimeout(timer);
    if (typeof toast.hidePopover === 'function') {
      try { toast.hidePopover(); } catch {}
    }
    setTimeout(() => {
      toast.remove();
      updateToastOffsets();
    }, 260);
  };

  closeBtn.addEventListener('click', dismiss);

  if (typeof toast.showPopover === 'function') {
    try { toast.showPopover(); } catch {}
  } else {
    toast.classList.add(':popover-open');
  }

  const timer = setTimeout(dismiss, durationMs);
  announce(message);
}

function updateToastOffsets() {
  const toasts = toastStack.querySelectorAll('.toast');
  toasts.forEach((el, idx) => {
    el.style.setProperty('--toast-offset', String(toasts.length - 1 - idx));
  });
}

// --- Visual Burst Pool (Zero DOM churn during rapid popping) ---

function initBurstPool() {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 8; i++) {
    const ring = document.createElement('span');
    ring.className = 'pop-burst';
    frag.append(ring);
    burstPool.push(ring);
  }
  burstLayer.append(frag);
}

function triggerBurst(x, y, isStar) {
  if (reducedMotionQuery.matches || burstPool.length === 0) return;
  const ring = burstPool[burstIndex];
  burstIndex = (burstIndex + 1) % burstPool.length;
  ring.classList.remove('is-active', 'is-star-burst');
  ring.style.setProperty('--bx', `${x}px`);
  ring.style.setProperty('--by', `${y}px`);
  if (isStar) ring.classList.add('is-star-burst');
  // Restart animation next frame without forcing synchronous reflow
  requestAnimationFrame(() => {
    ring.classList.add('is-active');
  });
}

// --- HUD & Sync UI ---

function formatNumber(n) {
  return Number(n || 0).toLocaleString();
}

function renderHud() {
  scoreEl.textContent = formatNumber(totalPops());
  sheetMetaEl.textContent = `${sheetPoppedCount} / ${sheetTotalCount} on sheet`;
  sparkleCountEl.textContent = formatNumber(totalSparkles());
  sheetsClearedEl.textContent = formatNumber(totalSheets());
  renderSyncStatus();
}

function renderSyncStatus() {
  const online = navigator.onLine;

  if (activeSession || state.accountDid) {
    const handle = activeSession?.handle || state.accountHandle || state.accountDid;
    const shortHandle = handle.startsWith('did:')
      ? `${handle.slice(0, 14)}…`
      : `@${handle}`;
    atprotoBtnLabel.textContent = shortHandle.length > 18 ? `${shortHandle.slice(0, 17)}…` : shortHandle;

    if (isSyncing) {
      syncDotEl.dataset.state = 'syncing';
      syncTextEl.textContent = `Syncing to ${shortHandle}…`;
    } else if (!online) {
      syncDotEl.dataset.state = 'offline';
      syncTextEl.textContent = hasUnsyncedChanges()
        ? `Offline · +${formatNumber(state.unsyncedPops)} pops queued`
        : 'Offline · saved locally';
    } else if (hasUnsyncedChanges()) {
      syncDotEl.dataset.state = 'syncing';
      syncTextEl.textContent = `${shortHandle} · +${formatNumber(state.unsyncedPops)} pending sync`;
    } else {
      syncDotEl.dataset.state = 'synced';
      syncTextEl.textContent = `Synced to ${shortHandle}`;
    }
  } else {
    atprotoBtnLabel.textContent = 'ATproto sync';
    if (!online) {
      syncDotEl.dataset.state = 'offline';
      syncTextEl.textContent = 'Offline · saved on this device';
    } else {
      syncDotEl.dataset.state = 'local';
      syncTextEl.textContent = 'Saved on this device';
    }
  }

  renderDialogAccountState();
}

function renderDialogAccountState() {
  const connected = Boolean(activeSession);
  atprotoForm.hidden = connected;
  atprotoConnected.hidden = !connected;

  if (connected) {
    accHandleEl.textContent = activeSession.handle.startsWith('did:')
      ? activeSession.handle
      : `@${activeSession.handle}`;
    accDidEl.textContent = activeSession.did;
    accUriEl.textContent = `at://${activeSession.did}/lol.popbubbles.score/self`;
    if (isSyncing) {
      accSyncStateEl.textContent = 'Syncing now…';
    } else if (hasUnsyncedChanges()) {
      accSyncStateEl.textContent = `${formatNumber(totalPops())} pops · ★${formatNumber(totalSparkles())} · ${formatNumber(totalSheets())} sheets (+${formatNumber(state.unsyncedPops)} pending)`;
    } else if (state.lastSyncedAt) {
      const time = new Date(state.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      accSyncStateEl.textContent = `Up to date (${formatNumber(totalPops())} pops · ★${formatNumber(totalSparkles())} · ${formatNumber(totalSheets())} sheets · ${time})`;
    } else {
      accSyncStateEl.textContent = `${formatNumber(totalPops())} pops · ★${formatNumber(totalSparkles())} · ${formatNumber(totalSheets())} sheets ready to sync`;
    }
  }
}

function setDialogStatus(message, tone = 'info') {
  if (!message) {
    atprotoStatus.hidden = true;
    atprotoStatus.textContent = '';
    delete atprotoStatus.dataset.tone;
    return;
  }
  atprotoStatus.hidden = false;
  atprotoStatus.dataset.tone = tone;
  atprotoStatus.textContent = message;
}

// --- Bubble Sheet Management ---

const MIN_STAR_BUBBLES = 0;
const MAX_STAR_BUBBLES = 3;

function pickStarIndices(bubbleCount) {
  const starCount = Math.min(
    bubbleCount,
    MIN_STAR_BUBBLES + Math.floor(Math.random() * (MAX_STAR_BUBBLES - MIN_STAR_BUBBLES + 1))
  );
  const indices = new Set();
  while (indices.size < starCount) {
    indices.add(Math.floor(Math.random() * bubbleCount));
  }
  return indices;
}

function pickStarBubbles() {
  const bubbles = sheetEl.querySelectorAll('.bubble');
  sheetTotalCount = bubbles.length;
  sheetPoppedCount = 0;
  const starIndices = pickStarIndices(bubbles.length);
  bubbles.forEach((b, i) => {
    const isStar = starIndices.has(i);
    b.classList.toggle('is-star', isStar);
    b.setAttribute('aria-label', isStar ? `Star bubble ${i + 1}` : `Bubble ${i + 1}`);
  });
}

async function buildFreshSheet({ animate = true } = {}) {
  clearTimeout(refillTimer);
  refillTimer = null;

  const isWide = wideSheetQuery.matches;
  const rows = 6;
  const maxCols = isWide ? 7 : 6;
  sheetEl.style.setProperty('--bubble-cols', String(maxCols));

  const existingRows = sheetEl.querySelectorAll('.bubble-row');
  const needsRebuild =
    existingRows.length !== rows ||
    existingRows[0]?.children.length !== maxCols ||
    existingRows[1]?.children.length !== maxCols - 1;

  if (needsRebuild) {
    const frag = document.createDocumentFragment();
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      const row = document.createElement('div');
      row.className = 'bubble-row';
      // True centered honeycomb stagger: odd rows have N bubbles, even rows have N - 1
      const cols = r % 2 === 0 ? maxCols : maxCols - 1;
      for (let c = 0; c < cols; c++) {
        idx++;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bubble';
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', `Bubble ${idx}`);
        row.append(btn);
      }
      frag.append(row);
    }
    sheetEl.replaceChildren(frag);
  }

  const bubbles = Array.from(sheetEl.querySelectorAll('.bubble'));
  const starIndices = pickStarIndices(bubbles.length);
  sheetTotalCount = bubbles.length;
  sheetPoppedCount = 0;

  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i];
    const isStar = starIndices.has(i);
    b.setAttribute('aria-pressed', 'false');
    b.classList.remove('is-popping', 'is-inflating');
    b.classList.toggle('is-star', isStar);
    b.setAttribute('aria-label', isStar ? `Star bubble ${i + 1}` : `Bubble ${i + 1}`);
    if (animate && !reducedMotionQuery.matches) {
      b.style.setProperty('--i', String(i));
    }
    // Yield mid-loop if rebuilding on a slow low-end CPU
    if (i > 0 && i % 24 === 0) {
      await yieldToMain();
    }
  }

  if (animate && !reducedMotionQuery.matches) {
    requestAnimationFrame(() => {
      for (const b of bubbles) b.classList.add('is-inflating');
    });
  }

  renderHud();
}

function popBubble(bubble) {
  if (!bubble || bubble.getAttribute('aria-pressed') === 'true') return;

  // Read burst position relative to burstLayer BEFORE writing DOM styles (avoids layout thrashing
  // and stays accurate even though .bubble-row creates a layout containment boundary)
  const layerRect = burstLayer.getBoundingClientRect();
  const bubbleRect = bubble.getBoundingClientRect();
  const bx = bubbleRect.left - layerRect.left + bubbleRect.width / 2;
  const by = bubbleRect.top - layerRect.top + bubbleRect.height / 2;
  const isStar = bubble.classList.contains('is-star');

  // Synchronous tactile feedback (minimal work for <16ms INP)
  bubble.setAttribute('aria-pressed', 'true');
  bubble.classList.remove('is-inflating');
  if (!reducedMotionQuery.matches) {
    bubble.classList.add('is-popping');
  }

  state.localCount += 1;
  state.unsyncedPops += 1;
  if (isStar) {
    state.localSparkles += 1;
    state.unsyncedSparkles += 1;
    sparkleCountEl.textContent = formatNumber(totalSparkles());
  }
  sheetPoppedCount += 1;
  const count = totalPops();

  scoreEl.textContent = formatNumber(count);
  sheetMetaEl.textContent = `${sheetPoppedCount} / ${sheetTotalCount} on sheet`;

  if (!reducedMotionQuery.matches) {
    scoreEl.classList.remove('is-bump');
    mascotEl.classList.add('is-happy');
    requestAnimationFrame(() => scoreEl.classList.add('is-bump'));
    clearTimeout(scoreBumpTimer);
    scoreBumpTimer = setTimeout(() => scoreEl.classList.remove('is-bump'), 220);
    clearTimeout(mascotTimer);
    mascotTimer = setTimeout(() => mascotEl.classList.remove('is-happy'), 280);
  }

  triggerBurst(bx, by, isStar);

  if (prefs.haptics && 'vibrate' in navigator) {
    navigator.vibrate(isStar ? [14, 24, 18] : 10);
  }

  if (prefs.sound) {
    if (soundMod) {
      soundMod.playPop({ isStar });
    } else {
      getSound().then((m) => m.playPop({ isStar })).catch(() => {});
    }
  }

  if (isStar) {
    cheerEl.textContent = `★ Sparkle bubble #${formatNumber(totalSparkles())}!`;
    announce(`Sparkle bubble popped! ${totalSparkles()} sparkles, ${count} total pops.`);
  } else if (count > 0 && (count === 10 || count === 25 || count === 50 || count % 100 === 0)) {
    const cheer = CHEER_MESSAGES[Math.floor((count / 10) % CHEER_MESSAGES.length)];
    cheerEl.textContent = `${formatNumber(count)} pops! ${cheer}`;
    announce(`Milestone! ${count} bubbles popped.`);
  }

  // Sheet cleared celebration
  if (sheetPoppedCount >= sheetTotalCount) {
    state.localSheets += 1;
    state.unsyncedSheets += 1;
    sheetsClearedEl.textContent = formatNumber(totalSheets());
    cheerEl.textContent = 'Sheet cleared! Crisp!';
    announce(`Sheet cleared! ${count} total bubbles popped.`, { immediate: true });

    if (!reducedMotionQuery.matches) {
      mascotEl.classList.remove('is-celebrate');
      requestAnimationFrame(() => mascotEl.classList.add('is-celebrate'));
    }

    if (prefs.sound) {
      getSound().then((m) => m.playSheetClear()).catch(() => {});
    }

    if (prefs.autoRefill) {
      refillTimer = setTimeout(() => {
        buildFreshSheet({ animate: true });
        if (prefs.sound) getSound().then((m) => m.playInflate()).catch(() => {});
      }, 680);
    }
  }

  scheduleStateSave();
  renderSyncStatus();
  scheduleCloudSync();
}

// --- Bubble Interaction Handlers (Fast Multi-Touch + Mouse Swipe + Keyboard) ---

sheetEl.addEventListener('pointerdown', (event) => {
  const bubble = event.target.closest?.('.bubble');
  if (!bubble || bubble.getAttribute('aria-pressed') === 'true') return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  pointerPoppedEl = bubble;
  popBubble(bubble);
});

// Desktop drag-across-sheet popping
sheetEl.addEventListener('pointerover', (event) => {
  if (event.pointerType !== 'mouse' || (event.buttons & 1) !== 1) return;
  const bubble = event.target.closest?.('.bubble');
  if (bubble && bubble.getAttribute('aria-pressed') === 'false') {
    popBubble(bubble);
  }
});

// Keyboard activation (Enter / Space) & fallback click
sheetEl.addEventListener('click', (event) => {
  const bubble = event.target.closest?.('.bubble');
  if (!bubble) return;
  if (bubble === pointerPoppedEl) {
    pointerPoppedEl = null;
    return;
  }
  popBubble(bubble);
});

// Arrow-key navigation across bubble grid
sheetEl.addEventListener('keydown', (event) => {
  const bubble = event.target.closest?.('.bubble');
  if (!bubble) return;
  const row = bubble.parentElement;
  if (!row) return;
  const rows = Array.from(sheetEl.children);
  const rIdx = rows.indexOf(row);
  const cols = Array.from(row.children);
  const cIdx = cols.indexOf(bubble);

  let next = null;
  if (event.key === 'ArrowRight') next = cols[cIdx + 1] || rows[rIdx + 1]?.children[0];
  else if (event.key === 'ArrowLeft') next = cols[cIdx - 1] || rows[rIdx - 1]?.lastElementChild;
  else if (event.key === 'ArrowDown') next = rows[rIdx + 1]?.children[Math.min(cIdx, rows[rIdx + 1].children.length - 1)];
  else if (event.key === 'ArrowUp') next = rows[rIdx - 1]?.children[Math.min(cIdx, rows[rIdx - 1].children.length - 1)];

  if (next) {
    event.preventDefault();
    next.focus();
  }
});

freshSheetBtn.addEventListener('click', () => {
  buildFreshSheet({ animate: true });
  cheerEl.textContent = 'Fresh crispy sheet ready!';
  if (prefs.sound) {
    getSound().then((m) => m.playInflate()).catch(() => {});
  }
});

// --- Preferences & Two-State Theme Toggle ---

function syncSoundUi() {
  soundToggleBtn.setAttribute('aria-pressed', prefs.sound ? 'true' : 'false');
  soundToggleBtn.setAttribute('aria-label', prefs.sound ? 'Mute pop sound' : 'Unmute pop sound');
}

soundToggleBtn.addEventListener('click', () => {
  prefs.sound = !prefs.sound;
  syncSoundUi();
  savePrefs();
  if (prefs.sound) {
    getSound().then((m) => m.playPop({ isStar: false })).catch(() => {});
  }
});

for (const radio of document.querySelectorAll('input[name="pack"]')) {
  radio.checked = radio.value === prefs.pack;
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    prefs.pack = radio.value;
    document.documentElement.dataset.pack = prefs.pack;
    savePrefs();
  });
}

optFaces.checked = prefs.faces;
optFaces.addEventListener('change', () => {
  prefs.faces = optFaces.checked;
  if (prefs.faces) document.documentElement.dataset.faces = '1';
  else delete document.documentElement.dataset.faces;
  savePrefs();
});

optAutoRefill.checked = prefs.autoRefill;
optAutoRefill.addEventListener('change', () => {
  prefs.autoRefill = optAutoRefill.checked;
  savePrefs();
});

optHaptics.checked = prefs.haptics;
optHaptics.addEventListener('change', () => {
  prefs.haptics = optHaptics.checked;
  savePrefs();
});

// Two-state theme toggle (System default vs Opposite pinned scheme)
function syncThemeToggleUi() {
  const saved = localStorage.getItem(SCHEME_KEY);
  const systemIsDark = darkSchemeQuery.matches;
  const effectiveDark = saved ? saved === 'dark' : systemIsDark;

  if (saved) {
    themeToggleBtn.textContent = 'Match system theme';
    themeToggleBtn.setAttribute('aria-pressed', 'true');
  } else {
    themeToggleBtn.textContent = effectiveDark ? 'Use light theme' : 'Use dark theme';
    themeToggleBtn.setAttribute('aria-pressed', 'false');
  }
}

themeToggleBtn.addEventListener('click', () => {
  const saved = localStorage.getItem(SCHEME_KEY);
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (saved) {
    localStorage.removeItem(SCHEME_KEY);
    delete document.documentElement.dataset.scheme;
    if (meta) meta.content = 'light dark';
  } else {
    const pinned = darkSchemeQuery.matches ? 'light' : 'dark';
    localStorage.setItem(SCHEME_KEY, pinned);
    document.documentElement.dataset.scheme = pinned;
    if (meta) meta.content = pinned;
  }
  syncThemeToggleUi();
});

darkSchemeQuery.addEventListener('change', syncThemeToggleUi);

// --- ATproto Cloud Sync & OAuth Flow ---

function scheduleCloudSync() {
  if (!activeSession || !navigator.onLine) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncScoreToAtproto({ lowPriority: true, silent: true });
  }, 2600);
}

async function syncScoreToAtproto({ lowPriority = true, silent = false } = {}) {
  if (!activeSession || isSyncing) return;
  if (!navigator.onLine) {
    if (!silent) showToast('You are offline — your pops will sync when back online.');
    return;
  }

  clearTimeout(syncTimer);
  syncTimer = null;
  isSyncing = true;
  renderSyncStatus();

  const snapshotUnsyncedPops = state.unsyncedPops;
  const snapshotUnsyncedSparkles = state.unsyncedSparkles;
  const snapshotUnsyncedSheets = state.unsyncedSheets;
  const targetCount = state.localCount;
  const targetSparkles = state.localSparkles;
  const targetSheets = state.localSheets;

  try {
    const atp = await getAtproto();
    const result = await atp.saveScore(
      activeSession,
      { count: targetCount, sparkleCount: targetSparkles, sheetsCleared: targetSheets },
      { lowPriority }
    );
    activeSession = result.session;
    state.unsyncedPops = Math.max(0, state.unsyncedPops - snapshotUnsyncedPops);
    state.unsyncedSparkles = Math.max(0, state.unsyncedSparkles - snapshotUnsyncedSparkles);
    state.unsyncedSheets = Math.max(0, state.unsyncedSheets - snapshotUnsyncedSheets);
    state.lastSyncedAt = result.record.updatedAt;
    state.lastSyncedDid = activeSession.did;
    state.accountHandle = activeSession.handle;
    state.accountDid = activeSession.did;
    saveStateNow();

    if (!silent) {
      showToast(`Synced ${formatNumber(targetCount)} pops (★${formatNumber(targetSparkles)}, ${formatNumber(targetSheets)} sheets) to lol.popbubbles.score!`);
    }
  } catch (err) {
    syncDotEl.dataset.state = 'error';
    if (!silent) {
      setDialogStatus(err.message || 'Could not sync score right now.', 'error');
      showToast('Sync paused — pops stay safely saved on your device.');
    }
  } finally {
    isSyncing = false;
    renderHud();
    if (hasUnsyncedChanges() && navigator.onLine) {
      scheduleCloudSync();
    }
  }
}

async function hydrateFromRemoteSession(session, { justSignedIn = false } = {}) {
  activeSession = session;
  state.accountHandle = session.handle;
  state.accountDid = session.did;
  renderHud();

  if (!navigator.onLine) return;

  try {
    const atp = await getAtproto();
    const { session: updated, record } = await atp.fetchScore(session);
    activeSession = updated;

    const remoteCount = Number(record?.count || 0);
    const remoteSparkles = Number(record?.sparkleCount || 0);
    const remoteSheets = Number(record?.sheetsCleared || 0);
    const isFirstAccountLink = !state.lastSyncedDid;
    const isSameAccount = state.lastSyncedDid === session.did;

    let mergedCount;
    let mergedSparkles;
    let mergedSheets;

    if (isFirstAccountLink) {
      // Combine pre-login local stats with any existing score in their repo
      mergedCount = remoteCount + state.localCount;
      mergedSparkles = remoteSparkles + state.localSparkles;
      mergedSheets = remoteSheets + state.localSheets;
    } else if (isSameAccount) {
      // Never double-count already-synced stats; fold in offline delta cleanly
      mergedCount = Math.max(state.localCount, remoteCount + state.unsyncedPops);
      mergedSparkles = Math.max(state.localSparkles, remoteSparkles + state.unsyncedSparkles);
      mergedSheets = Math.max(state.localSheets, remoteSheets + state.unsyncedSheets);
    } else {
      // Switched accounts: adopt new account's score plus any unsynced pops since sign-out
      mergedCount = remoteCount + state.unsyncedPops;
      mergedSparkles = remoteSparkles + state.unsyncedSparkles;
      mergedSheets = remoteSheets + state.unsyncedSheets;
    }

    const needsPush =
      mergedCount > remoteCount ||
      mergedSparkles > remoteSparkles ||
      mergedSheets > remoteSheets ||
      !record;

    state.localCount = mergedCount;
    state.localSparkles = mergedSparkles;
    state.localSheets = mergedSheets;
    state.lastSyncedDid = session.did;
    if (record?.updatedAt && !needsPush) {
      state.lastSyncedAt = record.updatedAt;
      state.unsyncedPops = 0;
      state.unsyncedSparkles = 0;
      state.unsyncedSheets = 0;
    }
    saveStateNow();
    renderHud();

    if (needsPush && (mergedCount > 0 || justSignedIn)) {
      await syncScoreToAtproto({ lowPriority: !justSignedIn, silent: !justSignedIn });
    } else if (justSignedIn) {
      const label = session.handle.startsWith('did:') ? session.handle : `@${session.handle}`;
      showToast(`Signed in as ${label} (${formatNumber(totalPops())} pops · ★${formatNumber(totalSparkles())})`);
    }
  } catch (err) {
    if (justSignedIn) {
      showToast(`Signed in, but could not load remote score yet: ${err.message}`);
    }
  }
}

// Check localhost vs 127.0.0.1 notice whenever dialog opens
atprotoBtn.addEventListener('click', async () => {
  setDialogStatus('');
  const atp = await getAtproto();
  const cfg = atp.getClientConfig();
  if (cfg.isLocalhostMismatch) {
    loopbackWarning.hidden = false;
    loopbackSwitchLink.href = cfg.loopbackUrl;
  } else {
    loopbackWarning.hidden = true;
  }
});

atprotoForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!atprotoForm.reportValidity()) return;

  const identifier = atprotoInput.value.trim();
  atprotoSigninBtn.disabled = true;
  atprotoPeekBtn.disabled = true;
  setDialogStatus('Starting scoped ATproto OAuth sign-in…');

  try {
    const atp = await getAtproto();
    await atp.startSignIn(identifier, (msg) => setDialogStatus(msg));
  } catch (err) {
    setDialogStatus(err.message || 'Sign-in failed. Please double-check your handle or DID.', 'error');
    atprotoSigninBtn.disabled = false;
    atprotoPeekBtn.disabled = false;
  }
});

atprotoPeekBtn.addEventListener('click', async () => {
  if (!atprotoInput.reportValidity()) return;
  const identifier = atprotoInput.value.trim();
  atprotoPeekBtn.disabled = true;
  setDialogStatus('Looking up lol.popbubbles.score record…');

  try {
    const atp = await getAtproto();
    const res = await atp.lookupPublicScore(identifier);
    const who = res.handle.startsWith('did:') ? res.handle : `@${res.handle}`;
    if (res.record) {
      const count = formatNumber(res.record.count || 0);
      const sparkles = formatNumber(res.record.sparkleCount || 0);
      const sheets = formatNumber(res.record.sheetsCleared || 0);
      setDialogStatus(`${who} has popped ${count} bubbles (${sparkles} sparkles, ${sheets} sheets cleared) in lol.popbubbles.score!`, 'ok');
    } else {
      setDialogStatus(`${who} hasn’t saved a lol.popbubbles.score record yet. Sign in to start!`, 'info');
    }
  } catch (err) {
    setDialogStatus(err.message || 'Could not look up that handle or DID.', 'error');
  } finally {
    atprotoPeekBtn.disabled = false;
  }
});

syncNowBtn.addEventListener('click', () => {
  setDialogStatus('');
  syncScoreToAtproto({ lowPriority: false, silent: false });
});

signOutBtn.addEventListener('click', async () => {
  const atp = await getAtproto();
  await atp.signOut();
  // Keep visible score locally; zero out unsynced delta so re-signing in never double-counts
  state.unsyncedPops = 0;
  state.unsyncedSparkles = 0;
  state.unsyncedSheets = 0;
  state.accountHandle = null;
  state.accountDid = null;
  state.lastSyncedAt = null;
  activeSession = null;
  saveStateNow();
  renderHud();
  setDialogStatus('Signed out. Your pops remain saved on this device.', 'info');
  showToast('Signed out of ATproto');
});

// --- Network & Lifecycle Events ---

window.addEventListener('online', () => {
  renderSyncStatus();
  if (activeSession && hasUnsyncedChanges()) {
    syncScoreToAtproto({ lowPriority: true, silent: false });
  }
});

window.addEventListener('offline', () => {
  renderSyncStatus();
  showToast('Offline mode — keep popping, everything is saved locally!');
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveStateNow();
    if (activeSession && navigator.onLine && hasUnsyncedChanges()) {
      syncScoreToAtproto({ lowPriority: true, silent: true });
    }
  }
});

// --- PWA Install & Service Worker ---

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installBtn.hidden = false;
});

installBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installBtn.hidden = true;
});

window.addEventListener('appinstalled', () => {
  installBtn.hidden = true;
  showToast('PopBubbles.lol installed! Ready for offline popping.');
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }, { once: true });
}

// --- Boot ---

async function boot() {
  initUiFallbacks();
  initBurstPool();
  syncSoundUi();
  syncThemeToggleUi();
  pickStarBubbles();
  renderHud();

  // Upgrade grid softly on wider screens without shifting initial narrow mobile layout
  if (wideSheetQuery.matches) {
    await buildFreshSheet({ animate: false });
  }

  wideSheetQuery.addEventListener('change', () => {
    buildFreshSheet({ animate: false });
  });

  // Handle ATproto OAuth callback or restore saved session lazily
  const search = new URLSearchParams(window.location.search);
  const isCallback = search.has('code') || search.has('error');
  const hasSavedSession = localStorage.getItem(SESSION_FLAG_KEY) === '1';

  if (isCallback) {
    try {
      const atp = await getAtproto();
      const session = await atp.handleOAuthCallback();
      await hydrateFromRemoteSession(session, { justSignedIn: true });
    } catch (err) {
      showToast(err.message || 'ATproto sign-in did not complete.');
    }
  } else if (hasSavedSession) {
    // Defer session restore slightly so initial bubble pops are never delayed
    setTimeout(async () => {
      try {
        const atp = await getAtproto();
        const session = await atp.restoreSession();
        if (session) {
          await hydrateFromRemoteSession(session, { justSignedIn: false });
        } else {
          renderHud();
        }
      } catch {
        // Offline or storage error; keep working seamlessly
      }
    }, 150);
  }
}

boot();
