/**
 * THE DILUTION - Cleanroom Robot Controller & Automation Deck (CAT403 Biomedical Robotics)
 * Unity 6.6 WebGL Digital Twin, 6-Axis Teleoperation, Adaptive Gripper & Automation Engine
 */

// Calibrated Joint Angles (TheDilution cleanroom work envelope from moverobotarm.py)
const CALIBRATED_POSES = {
  "home": [0.0, 0.0, 0.0, 0.0, 0.0, -129.0],
  "door": [25.48, -94.48, -2.1, 103.62, -114.08, -131.13],
  "dosing": [35.0, -25.0, 45.0, -20.0, 0.0, -129.0],
  "slot_1": [44.64, -108.98, 43.68, 90.0, 22.0, -136.0],     // Point A
  "slot_2": [44.64, -108.98, 43.68, 90.0, 22.0, -110.0],     // Point B
  "slot_3": [42.0, -102.65, 75.0, 60.0, 68.0, -136.0],       // Point C
  "slot_4": [54.84, -123.57, 74.61, 65.65, 65.21, -123.57],
  "slot_5": [59.0, -123.57, 74.61, 60.65, 65.21, -136.57],
  "slot_6": [6.67, -94.48, -2.1, 103.62, -90.7, -131.13]
};

// Strict Hardware Joint Limits enforced by pymycobot on myCobot 280 Pi
const JOINT_LIMITS = [
  [-165, 165], // J1 Base Waist
  [-135, 135], // J2 Shoulder (STRICT: -135 ~ 135)
  [-150, 150], // J3 Elbow (-150 ~ 150)
  [-145, 145], // J4 Wrist Pitch (STRICT: -145 ~ 145)
  [-165, 165], // J5 Wrist Roll (-165 ~ 165)
  [-175, 175]  // J6 Gripper Rotation (-175 ~ 175)
];

// Application State
const state = {
  stepSize: 5.0,
  speed: 35,
  angles: [0.0, 0.0, 0.0, 0.0, 0.0, -129.0],
  coords: [100.0, 0.0, 200.0],
  connected: false,
  hardwareConnected: false,
  simulationMode: false,
  gripperValue: 100,
  roofInterlock: "CLOSED",
  towerLight: "auto",
  estopActive: false,
  isPowered: true,
  tray: [],
  waypoints: {},
  delivery: { status: "IDLE", current_step_text: "Standby", running: false },
  lastJogTime: 0,
  commandHoldUntil: 0,     // Prevents stale telemetry snapback while arm moves
  gripperHoldUntil: 0,     // Prevents stale telemetry snapback while gripper actuates
  throttleMs: 35,          // Low-latency teleoperation throttle (28 Hz)
  theme: localStorage.getItem('cleanroom_theme') || 'dark',
  currentPoseName: 'home',
  currentCamView: 'iso'
};

// --- Unity 6.6 WebGL Digital Twin Manager (Unity-Only) ---
const unityTwin = {
  instance: null,
  ready: false,
  loading: false,
  scriptLoaded: false
};

function unitySend(method, value = '') {
  if (!unityTwin.instance || !unityTwin.ready) return;
  try {
    unityTwin.instance.SendMessage('DigitalTwinBridge', method, String(value));
  } catch (e) {
    console.warn('[UnityTwin] SendMessage error:', method, e);
  }
}

function pushFullStateToUnity(statusPayload = null) {
  if (!unityTwin.instance || !unityTwin.ready) return;
  const now = Date.now();
  const base = statusPayload || {};
  const snapshot = {
    connected: typeof base.connected === 'boolean' ? base.connected : state.connected,
    simulation_mode: typeof base.simulation_mode === 'boolean' ? base.simulation_mode : state.simulationMode,
    angles: (now < state.commandHoldUntil) ? state.angles : (base.angles || state.angles),
    gripper_value: (now < state.gripperHoldUntil) ? state.gripperValue : (typeof base.gripper_value === 'number' ? base.gripper_value : state.gripperValue),
    roof_interlock: base.roof_interlock || state.roofInterlock,
    tower_light: base.tower_light || state.towerLight,
    estop_active: typeof base.estop_active === 'boolean' ? base.estop_active : state.estopActive,
    tray: base.tray || state.tray,
    delivery: base.delivery || state.delivery
  };
  unitySend('ApplyDashboardState', JSON.stringify(snapshot));
}

async function initUnityDigitalTwin() {
  if (unityTwin.loading || unityTwin.instance) return;

  const unityCanvas = document.getElementById('unity-twin-canvas');
  const overlay = document.getElementById('unity-loading-overlay');
  const progressFill = document.getElementById('unity-progress-fill');
  const loaderSub = document.getElementById('unity-loader-sub');
  const retryBtn = document.getElementById('btn-retry-unity');
  if (!unityCanvas) return;

  unityTwin.loading = true;
  if (overlay) overlay.classList.remove('hidden');
  if (retryBtn) retryBtn.classList.add('hidden');
  if (progressFill) progressFill.style.width = '5%';
  if (loaderSub) loaderSub.textContent = 'Checking Unity 6.6 WebGL manifest...';

  try {
    const manifestRes = await fetch('/unity-twin/twin-manifest.json', { cache: 'no-store' });
    if (!manifestRes.ok) {
      throw new Error('Unity 6.6 WebGL build not found at /unity-twin/twin-manifest.json');
    }

    const manifest = await manifestRes.json();
    if (!manifest || !manifest.loaderUrl || !manifest.codeUrl) {
      throw new Error('Invalid Unity WebGL twin-manifest.json');
    }

    if (loaderSub) loaderSub.textContent = 'Loading Unity 6.6 WebGL runtime loader...';
    if (progressFill) progressFill.style.width = '15%';

    if (!unityTwin.scriptLoaded || typeof createUnityInstance === 'undefined') {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `${manifest.loaderUrl}?v=${encodeURIComponent(manifest.builtAt || Date.now())}`;
        script.onload = () => { unityTwin.scriptLoaded = true; resolve(); };
        script.onerror = () => reject(new Error('Failed to load Unity WebGL loader script'));
        document.body.appendChild(script);
      });
    }

    const cacheBust = `?v=${encodeURIComponent(manifest.builtAt || '1')}`;
    const config = {
      dataUrl: manifest.dataUrl + cacheBust,
      frameworkUrl: manifest.frameworkUrl + cacheBust,
      codeUrl: manifest.codeUrl + cacheBust,
      streamingAssetsUrl: '/unity-twin/StreamingAssets',
      companyName: manifest.companyName || 'USM_CortexMaker',
      productName: manifest.productName || 'TheDilutionTwin',
      productVersion: manifest.productVersion || '1.0.0'
    };

    const instance = await createUnityInstance(unityCanvas, config, (progress) => {
      const pct = Math.max(15, Math.round(progress * 100));
      if (progressFill) progressFill.style.width = `${pct}%`;
      if (loaderSub) loaderSub.textContent = `Loading TheDilution Unity 6.6 Digital Twin (${pct}%)`;
    });

    unityTwin.instance = instance;
    unityTwin.loading = false;
    unityTwin.ready = true;
    if (overlay) overlay.classList.add('hidden');

    // Synchronize current theme, camera preset, angles, gripper, and machine state immediately
    unitySend('SetTheme', state.theme);
    unitySend('SetCameraPreset', state.currentCamView);
    unitySend('SetJointAngles', state.angles.join(','));
    unitySend('SetGripper', state.gripperValue);
    pushFullStateToUnity();
    showStatus('Unity 6.6 3D Digital Twin active and synchronized.');
  } catch (err) {
    console.error('[UnityTwin] Initialization failed:', err);
    unityTwin.loading = false;
    if (progressFill) progressFill.style.width = '0%';
    if (loaderSub) {
      loaderSub.textContent = `Unity 6.6 WebGL unavailable: ${err.message}`;
    }
    if (retryBtn) retryBtn.classList.remove('hidden');
    showStatus(`Unity 6.6 Digital Twin error: ${err.message}`, false);
  }
}

// Callbacks invoked from Unity Assets/Plugins/WebGL/TheDilutionBridge.jslib
window.onUnityDigitalTwinReady = function() {
  unityTwin.ready = true;
  const overlay = document.getElementById('unity-loading-overlay');
  if (overlay) overlay.classList.add('hidden');
  unitySend('SetTheme', state.theme);
  unitySend('SetCameraPreset', state.currentCamView);
  unitySend('SetJointAngles', state.angles.join(','));
  unitySend('SetGripper', state.gripperValue);
  pushFullStateToUnity();
};

window.onUnityDigitalTwinEvent = function(eventType, payload) {
  if (eventType === 'tcp') {
    const parts = String(payload || '').split(',').map(Number);
    if (parts.length >= 3 && parts.every(Number.isFinite)) {
      state.coords = [parts[0], parts[1], parts[2]];
      updateCoordsHUD();
    }
  } else if (eventType === 'estop') {
    showToast('⛔ 3D Emergency Stop Pressed!');
    triggerStop();
  } else if (eventType === 'collect_slot') {
    const slotId = parseInt(payload, 10);
    if (slotId >= 1 && slotId <= 6) {
      const slot = state.tray.find(s => s.id === slotId);
      if (slot && slot.status === 'READY') {
        collectMedicineSlot(slotId);
      } else {
        showToast(`Slot ${slotId} is currently EMPTY`);
      }
    }
  } else if (eventType === 'tower_light') {
    setTowerLight(payload || 'auto');
  }
};

function updateTowerLightUI(mode) {
  state.towerLight = mode || 'auto';
  document.querySelectorAll('.btn-tower').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tower === state.towerLight);
  });
  const dot = document.getElementById('tower-status-dot');
  if (dot) {
    let col = 'var(--green)';
    if (state.towerLight.includes('red') || state.estopActive || state.roofInterlock === 'OPEN') col = 'var(--red)';
    else if (state.towerLight.includes('amber')) col = 'var(--amber)';
    else if (state.towerLight === 'off') col = 'var(--text-dim)';
    dot.style.background = col;
    dot.style.boxShadow = state.towerLight === 'off' ? 'none' : `0 0 8px ${col}`;
  }
}

async function setTowerLight(mode) {
  updateTowerLightUI(mode);
  unitySend('SetTowerLight', mode);
  await apiPost('/api/tower_light', { mode });
  showToast(`Tower Light: ${mode.replace('_', ' ').toUpperCase()}`);
}

// Comprehensive 6-Axis Key Mappings (Supports code, lower/upper key, and arrow keys)
const KEY_MAPPINGS = {
  'KeyA': { joint: 1, dir: -1 },
  'KeyD': { joint: 1, dir: 1 },
  'KeyS': { joint: 2, dir: -1 },
  'KeyW': { joint: 2, dir: 1 },
  'KeyE': { joint: 3, dir: -1 },
  'KeyQ': { joint: 3, dir: 1 },
  'KeyF': { joint: 4, dir: -1 },
  'KeyR': { joint: 4, dir: 1 },
  'KeyG': { joint: 5, dir: -1 },
  'KeyT': { joint: 5, dir: 1 },
  'KeyH': { joint: 6, dir: -1 },
  'KeyY': { joint: 6, dir: 1 },

  'a': { joint: 1, dir: -1 }, 'A': { joint: 1, dir: -1 },
  'd': { joint: 1, dir: 1 },  'D': { joint: 1, dir: 1 },
  's': { joint: 2, dir: -1 }, 'S': { joint: 2, dir: -1 },
  'w': { joint: 2, dir: 1 },  'W': { joint: 2, dir: 1 },
  'e': { joint: 3, dir: -1 }, 'E': { joint: 3, dir: -1 },
  'q': { joint: 3, dir: 1 },  'Q': { joint: 3, dir: 1 },
  'f': { joint: 4, dir: -1 }, 'F': { joint: 4, dir: -1 },
  'r': { joint: 4, dir: 1 },  'R': { joint: 4, dir: 1 },
  'g': { joint: 5, dir: -1 }, 'G': { joint: 5, dir: -1 },
  't': { joint: 5, dir: 1 },  'T': { joint: 5, dir: 1 },
  'h': { joint: 6, dir: -1 }, 'H': { joint: 6, dir: -1 },
  'y': { joint: 6, dir: 1 },  'Y': { joint: 6, dir: 1 },

  'ArrowLeft':  { joint: 1, dir: -1 },
  'ArrowRight': { joint: 1, dir: 1 },
  'ArrowDown':  { joint: 2, dir: -1 },
  'ArrowUp':    { joint: 2, dir: 1 },
  'PageDown':   { joint: 3, dir: -1 },
  'PageUp':     { joint: 3, dir: 1 }
};

// DOM References
const piIpInput = document.getElementById('pi-ip');
const btnConnect = document.getElementById('btn-connect');
const btnAutoDetect = document.getElementById('btn-auto-detect');
const statusBadge = document.getElementById('status-badge');
const statusLabel = document.getElementById('status-label');
const btnEstop = document.getElementById('btn-estop');
const btnToggleInterlock = document.getElementById('btn-toggle-interlock');
const interlockIcon = document.getElementById('interlock-icon');
const interlockText = document.getElementById('interlock-text');

const trayCounterLabel = document.getElementById('tray-counter-label');
const trayGrid = document.getElementById('tray-grid');

const speedSlider = document.getElementById('speed-slider');
const speedLabel = document.getElementById('speed-label');
const footerText = document.getElementById('footer-text');
const footerDot = document.getElementById('footer-dot');
const simCheckbox = document.getElementById('sim-checkbox');

const themeToggleBtn = document.getElementById('theme-toggle');
const themeIcon = document.getElementById('theme-icon');
const themeText = document.getElementById('theme-text');
const themeToast = document.getElementById('theme-toast');

const digitalClockTime = document.getElementById('digital-clock-time');
const digitalClockAmpm = document.getElementById('digital-clock-ampm');
const digitalClockDate = document.getElementById('digital-clock-date');

const autoStatusPill = document.getElementById('auto-status-pill');
const autoStatusText = document.getElementById('auto-status-text');
const autoStepLiveText = document.getElementById('auto-step-live-text');
const autoTargetSlot = document.getElementById('auto-target-slot');
const btnRunTransfer = document.getElementById('btn-run-transfer');
const btnRunSweep = document.getElementById('btn-run-sweep');
const btnAbortAuto = document.getElementById('btn-abort-auto');
const customWpName = document.getElementById('custom-wp-name');
const btnSaveWp = document.getElementById('btn-save-wp');
const customWaypointsList = document.getElementById('custom-waypoints-list');


// --- API Helpers (Properly surface HTTP 4xx/5xx error details) ---
async function apiPost(endpoint, data = {}) {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { success: false, status: res.status, detail: body.detail || body.error || `HTTP ${res.status}`, ...body };
    }
    return body;
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function apiGet(endpoint) {
  try {
    const res = await fetch(endpoint, { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { success: false, status: res.status, detail: body.detail || `HTTP ${res.status}`, ...body };
    }
    return body;
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function apiDelete(endpoint) {
  try {
    const res = await fetch(endpoint, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { success: false, status: res.status, detail: body.detail || `HTTP ${res.status}`, ...body };
    }
    return body;
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function showStatus(msg, isSuccess = true) {
  if (!footerText) return;
  footerText.textContent = msg;
  if (footerDot) {
    footerDot.style.background = isSuccess ? 'var(--green)' : 'var(--amber)';
  }
}

let toastTimeout = null;
function showToast(message) {
  if (!themeToast) return;
  themeToast.textContent = message;
  themeToast.classList.add('show');
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    themeToast.classList.remove('show');
  }, 2400);
}


// --- High-Precision Cleanroom Digital Clock ---
function updateCleanroomClock() {
  if (!digitalClockTime || !digitalClockAmpm || !digitalClockDate) return;

  const now = new Date();
  const hours = now.getHours();
  const mins = String(now.getMinutes()).padStart(2, '0');
  const secs = String(now.getSeconds()).padStart(2, '0');
  const h12 = String(hours % 12 || 12).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';

  digitalClockTime.textContent = `${h12}:${mins}:${secs}`;
  digitalClockAmpm.textContent = ampm;

  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  digitalClockDate.textContent = `${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}`;
}


// --- Theme Engine (Dark & Light Mode) ---
function applyTheme(theme, notify = false) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('cleanroom_theme', theme);

  if (theme === 'light') {
    if (themeIcon) themeIcon.textContent = '🌙';
    if (themeText) themeText.textContent = 'Dark';
    if (notify) showToast('Switched to Light Mode');
  } else {
    if (themeIcon) themeIcon.textContent = '☀️';
    if (themeText) themeText.textContent = 'Light';
    if (notify) showToast('Switched to Dark Mode');
  }

  unitySend('SetTheme', theme);
}

function toggleTheme() {
  const newTheme = state.theme === 'dark' ? 'light' : 'dark';
  applyTheme(newTheme, true);
}


// --- Cleanroom Tab Navigation Engine ---
function switchTab(tabName) {
  document.querySelectorAll('.cleanroom-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-content').forEach(pane => {
    pane.classList.toggle('active', pane.id === `tab-content-${tabName}`);
  });

  if (tabName === 'teleop') {
    // Ensure Unity WebGL canvas updates its bounding box cleanly after tab becomes visible
    setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
  }

  try {
    localStorage.setItem('cleanroom_active_tab', tabName);
  } catch (e) {}

  showStatus(tabName === 'teleop'
    ? "Manual Teleoperation & Unity 6.6 Digital Twin Active"
    : "Robot Automation Deck & Autonomous Routines Active");
}


// --- Camera Angle Presets (Unity 6.6 Digital Twin) ---
function setCameraView(viewName) {
  state.currentCamView = viewName || 'iso';
  document.querySelectorAll('.btn-cam').forEach(b => b.classList.remove('active'));
  const btn = document.querySelector(`.btn-cam[data-cam="${viewName}"]`);
  if (btn) btn.classList.add('active');
  unitySend('SetCameraPreset', state.currentCamView);
}

function updateDigitalTwinAngles(angles) {
  if (!angles || angles.length !== 6) return;

  // Stream joint angles straight to Unity 6.6 WebGL Digital Twin
  unitySend('SetJointAngles', angles.join(','));

  const hud = document.getElementById('twin-angles-hud');
  if (hud) {
    hud.textContent = `J1: ${Math.round(angles[0])}° J2: ${Math.round(angles[1])}° J3: ${Math.round(angles[2])}° J4: ${Math.round(angles[3])}° J5: ${Math.round(angles[4])}° J6: ${Math.round(angles[5])}°`;
  }
}

function updateCoordsHUD() {
  if (!state.coords || state.coords.length < 3) return;
  const x = Math.round(state.coords[0]);
  const y = Math.round(state.coords[1]);
  const z = Math.round(state.coords[2]);
  const coordsEl = document.getElementById('twin-coords-text');
  if (coordsEl) coordsEl.textContent = `Pose: X: ${x}mm Y: ${y}mm Z: ${z}mm`;
  const autoCoordsEl = document.getElementById('disp-auto-coords');
  if (autoCoordsEl) autoCoordsEl.textContent = `X: ${x}mm Y: ${y}mm Z: ${z}mm`;
}

function updateGripperUI(val) {
  const numVal = Math.round(Number(val));
  state.gripperValue = numVal;
  const isOpen = numVal >= 75;
  const btnOpen = document.getElementById('btn-gripper-open');
  const btnClose = document.getElementById('btn-gripper-close');
  const badge = document.getElementById('gripper-state-badge');
  if (btnOpen) btnOpen.classList.toggle('active', isOpen);
  if (btnClose) btnClose.classList.toggle('active', !isOpen);
  if (badge) {
    badge.textContent = isOpen ? `OPEN (${numVal})` : `GRIP (${numVal})`;
    badge.style.color = isOpen ? 'var(--teal)' : 'var(--amber)';
    badge.style.borderColor = isOpen ? 'rgba(20,184,166,0.45)' : 'rgba(245,158,11,0.45)';
  }
}


// --- 6-Slot Smart Tray UI Renderer (Boxy Compartments) ---
function renderSmartTray(slots) {
  if (!trayGrid) return;
  trayGrid.innerHTML = '';

  slots.forEach(slot => {
    const isOccupied = slot.status === "READY";
    const box = document.createElement('div');
    box.className = `slot-box ${isOccupied ? 'occupied' : ''}`;
    box.innerHTML = `
      <div class="slot-top">
        <span class="slot-num-badge">SLOT ${slot.id}</span>
        <div class="slot-led-wrap ${slot.led ? 'led-active' : ''}">
          <span class="slot-led-dot"></span>
          <span>LED ${slot.led ? 'ON' : 'OFF'}</span>
        </div>
      </div>
      <div class="slot-center">
        <div class="slot-status-row">
          <span class="slot-status-badge ${isOccupied ? 'badge-ready' : 'badge-empty'}">${slot.status}</span>
        </div>
        ${isOccupied
          ? `<span class="slot-medicine-name" title="${slot.medicine}">${slot.medicine}</span>`
          : '<span class="slot-empty-sub">Ready for container</span>'}
      </div>
      ${isOccupied ? `
        <button class="btn-slot-collect" onclick="collectMedicineSlot(${slot.id})">
          <span>👋 Staff Collect</span>
        </button>
      ` : ''}
    `;
    trayGrid.appendChild(box);
  });
}

// Staff collection handler
window.collectMedicineSlot = async function(slotId) {
  showStatus(`Staff collecting container from Slot ${slotId}...`);
  const res = await apiPost(`/api/tray/collect_slot/${slotId}`);
  if (res.success) {
    showStatus(`Slot ${slotId} collected: LED turned OFF. Slot is now EMPTY.`);
    showToast(`Slot ${slotId} Collected`);
    syncTelemetry();
  } else {
    showStatus(`Error: ${res.detail || res.error}`, false);
  }
};


// --- ROBOT AUTOMATION DECK ENGINE ---

function checkInterlockBeforeMove() {
  if (state.roofInterlock === "OPEN") {
    showToast("⚠️ Roof Cover OPEN — Close interlock before moving arm!");
    showStatus("Motion blocked: Roof cover interlock is OPEN.", false);
    return false;
  }
  return true;
}

// 1. Move to Calibrated Pose (One-Touch — Standby Home Pose, Pickup Window, Dosing, Slots 1-6)
async function moveToPose(poseName) {
  if (!checkInterlockBeforeMove()) return;

  state.currentPoseName = poseName;
  state.estopActive = false;
  state.commandHoldUntil = Date.now() + 2800; // Prevent stale telemetry snapback while arm travels!

  document.querySelectorAll('.auto-pose-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.pose === poseName);
  });

  const targetAngles = CALIBRATED_POSES[poseName];
  if (targetAngles) {
    updateAnglesDisplay([...targetAngles]);
    if (autoStatusText) autoStatusText.textContent = `Aligning to ${poseName.toUpperCase()}`;
    if (autoStepLiveText) autoStepLiveText.textContent = `Automated motion: Moving arm to ${poseName.toUpperCase()} pose @ ${state.speed}%...`;
    showStatus(`Moving arm to ${poseName.toUpperCase()} pose @ ${state.speed}%...`);
  }

  const res = await apiPost('/api/move_pose', {
    pose_name: poseName,
    angles: targetAngles,
    speed: state.speed
  });

  if (res.success) {
    if (res.angles) updateAnglesDisplay(res.angles);
    pushFullStateToUnity();
    const label = poseName === 'home' ? 'STANDBY (HOME)' : poseName.toUpperCase();
    const modeNote = res.simulated ? ' [Simulation]' : (state.connected ? '' : ' [Queued]');
    showToast(`🏠 Moved to ${label}${modeNote}`);
    showStatus(`Command sent: ${label} @ ${state.speed}% speed.${!state.connected && !state.simulationMode ? ' (Pi disconnected — enable Offline Simulation or start pi_bridge.py)' : ''}`);
  } else {
    const errText = res.detail || res.error || 'Unknown error';
    showToast(`⚠️ Move failed: ${errText}`);
    showStatus(`Move Pose Error: ${errText}`, false);
  }
}

// 2. Start Automated Delivery Sequence
async function startAutomatedTransfer() {
  if (!checkInterlockBeforeMove()) return;

  const slotVal = autoTargetSlot ? autoTargetSlot.value : "auto";
  const targetSlot = slotVal === "auto" ? null : parseInt(slotVal, 10);

  showStatus(`Initiating automated transfer sequence to ${slotVal === "auto" ? "next free slot" : `Slot ${slotVal}`}...`);
  if (autoStatusPill) {
    autoStatusPill.className = "badge badge-auto-running";
    if (autoStatusText) autoStatusText.textContent = "Executing";
  }

  const res = await apiPost('/api/delivery/start', {
    medicine_name: "Automated Compounding Container",
    target_slot: targetSlot,
    speed: state.speed
  });

  if (res.success) {
    showStatus(res.message);
    showToast(`▶ Transfer Sequence Started: Slot ${targetSlot || 'Auto'}`);
  } else {
    const errText = res.detail || res.error || 'Failed to start transfer';
    showStatus(`Automation Error: ${errText}`, false);
    showToast(`⚠️ ${errText}`);
    if (autoStatusPill) {
      autoStatusPill.className = "badge badge-auto-error";
      if (autoStatusText) autoStatusText.textContent = "Error";
    }
  }
}

// 3. Run Diagnostic Calibration Sweep
async function runDiagnosticSweep() {
  if (!checkInterlockBeforeMove()) return;

  showStatus("Running kinematic diagnostic calibration sweep across work envelope...");
  if (autoStatusPill) {
    autoStatusPill.className = "badge badge-auto-running";
    if (autoStatusText) autoStatusText.textContent = "Diagnostic Sweep";
  }
  const res = await apiPost('/api/automation/sweep', { speed: state.speed });
  if (res.success) {
    showToast("🔄 Kinematic Sweep Started");
  } else {
    const errText = res.detail || res.error || 'Sweep failed';
    showStatus(`Sweep Error: ${errText}`, false);
    showToast(`⚠️ ${errText}`);
  }
}

// 4. Abort Active Automation
async function abortAutomation() {
  showStatus("⚠️ Aborting active automation routine...");
  await apiPost('/api/delivery/abort', {});
  if (autoStatusPill) {
    autoStatusPill.className = "badge badge-auto-standby";
    if (autoStatusText) autoStatusText.textContent = "Standby";
  }
  if (autoStepLiveText) autoStepLiveText.textContent = "Automation aborted by operator";
  updateStepperDisplay(null);
  showToast("⏹ Automation Aborted");
}

// 5. Update Sequence Stepper Visuals
function updateStepperDisplay(delivery) {
  if (!autoStepLiveText) return;
  const steps = ['home', 'pick', 'grip', 'place', 'release', 'ready'];
  const status = (delivery && delivery.status ? delivery.status : 'IDLE').toUpperCase();

  if (delivery && delivery.running) {
    if (autoStatusPill) {
      autoStatusPill.className = "badge badge-auto-running";
      if (autoStatusText) autoStatusText.textContent = `Running: ${status}`;
    }
    if (delivery.current_step_text) {
      autoStepLiveText.textContent = delivery.current_step_text;
    }
  } else {
    if (autoStatusPill && autoStatusText && autoStatusText.textContent !== "Standby") {
      autoStatusPill.className = "badge badge-auto-standby";
      autoStatusText.textContent = "Standby";
    }
    if (delivery && delivery.current_step_text && status === 'READY') {
      autoStepLiveText.textContent = delivery.current_step_text;
    }
  }

  const activeIdxMap = {
    'PREPARING': 0,
    'PICKING': 1,
    'GRIPPING': 2,
    'PLACING': 3,
    'RELEASING': 4,
    'READY': 5,
    'SWEEPING': 1
  };
  const activeIdx = activeIdxMap[status];

  steps.forEach((name, idx) => {
    const el = document.getElementById(`step-node-${name}`);
    if (el) {
      if (activeIdx !== undefined && idx === activeIdx) {
        el.className = "stepper-step active";
      } else if (activeIdx !== undefined && idx < activeIdx) {
        el.className = "stepper-step completed";
      } else {
        el.className = "stepper-step";
      }
    }
  });
}

// 6. Custom Waypoint Management (Teach & Save)
async function loadWaypoints() {
  const res = await apiGet('/api/waypoints');
  if (res.success && res.waypoints) {
    state.waypoints = res.waypoints;
    renderWaypointsList(res.waypoints);
  }
}

function renderWaypointsList(waypoints) {
  if (!customWaypointsList) return;
  customWaypointsList.innerHTML = '';
  const entries = Object.entries(waypoints);

  if (entries.length === 0) {
    customWaypointsList.innerHTML = '<div style="font-size:0.72rem; color:var(--text-dim); padding:4px;">No custom waypoints saved yet. Jog the arm and click Save.</div>';
    return;
  }

  entries.forEach(([name, data]) => {
    const item = document.createElement('div');
    item.className = 'wp-item';
    const safeName = name.replace(/'/g, "\\'");
    item.innerHTML = `
      <div class="wp-item-info">
        <span class="wp-item-name">📍 ${name}</span>
        <span class="wp-item-desc">[${data.angles ? data.angles.map(a => Math.round(a)).join('°, ') + '°' : ''}]</span>
      </div>
      <div class="wp-item-actions">
        <button class="btn-wp-run" onclick="runCustomWaypoint('${safeName}')">▶ Move</button>
        <button class="btn-wp-del" onclick="deleteCustomWaypoint('${safeName}')" title="Delete">✕</button>
      </div>
    `;
    customWaypointsList.appendChild(item);
  });
}

window.runCustomWaypoint = async function(name) {
  if (!checkInterlockBeforeMove()) return;
  const wp = state.waypoints[name];
  if (wp && wp.angles) {
    state.commandHoldUntil = Date.now() + 2800;
    showStatus(`Moving to custom waypoint: ${name}...`);
    updateAnglesDisplay([...wp.angles]);
    const res = await apiPost('/api/angles', { angles: wp.angles, speed: state.speed });
    if (res.success) {
      showToast(`📍 Moved to '${name}'`);
    } else {
      showToast(`⚠️ ${res.detail || res.error}`);
    }
  }
};

window.deleteCustomWaypoint = async function(name) {
  const res = await apiDelete(`/api/waypoints/${encodeURIComponent(name)}`);
  if (res.success) {
    state.waypoints = res.waypoints;
    renderWaypointsList(res.waypoints);
    showToast(`Deleted Waypoint '${name}'`);
  }
};

async function saveCurrentAsWaypoint() {
  const name = customWpName ? customWpName.value.trim() : '';
  if (!name) {
    showToast("Please enter a waypoint name");
    return;
  }
  const res = await apiPost('/api/waypoints/save', {
    name: name,
    angles: state.angles,
    coords: state.coords,
    description: "Custom user-taught pose"
  });
  if (res.success) {
    state.waypoints = res.waypoints;
    renderWaypointsList(res.waypoints);
    if (customWpName) customWpName.value = '';
    showToast(`💾 Saved Waypoint: '${name}'`);
  }
}


// --- Zero-Lag Manual Teleoperation Engine ---
async function jogJoint(joint, direction) {
  if (!checkInterlockBeforeMove()) return;

  const now = Date.now();
  if (now - state.lastJogTime < state.throttleMs) return;
  state.lastJogTime = now;
  state.commandHoldUntil = now + 900;

  const idx = joint - 1;
  const currentAngle = state.angles[idx];
  const delta = direction * state.stepSize;
  const limits = JOINT_LIMITS[idx];
  const targetAngle = Math.min(Math.max(currentAngle + delta, limits[0]), limits[1]);

  state.angles[idx] = targetAngle;

  // Immediate UI & Unity 3D update
  const disp = document.getElementById(`disp-j${joint}`);
  const slider = document.getElementById(`slider-j${joint}`);
  const autoDisp = document.getElementById(`disp-auto-j${joint}`);
  if (disp) disp.textContent = `${Math.round(targetAngle)}°`;
  if (autoDisp) autoDisp.textContent = `${Math.round(targetAngle)}°`;
  if (slider && !slider.matches(':active')) slider.value = targetAngle;
  updateDigitalTwinAngles(state.angles);

  showStatus(`Jogging J${joint} ${direction > 0 ? '+' : ''}${state.stepSize}° → ${Math.round(targetAngle)}°`);
  apiPost('/api/jog', {
    joint: joint,
    direction: direction,
    step: state.stepSize,
    speed: state.speed
  }).then(res => {
    if (!res.success && (res.detail || res.error)) {
      showStatus(`Jog response: ${res.detail || res.error}`, false);
    }
  }).catch(() => {});
}

function updateAnglesDisplay(angles) {
  if (!angles || angles.length !== 6) return;
  state.angles = angles.map(Number);

  state.angles.forEach((angle, idx) => {
    const disp = document.getElementById(`disp-j${idx + 1}`);
    const slider = document.getElementById(`slider-j${idx + 1}`);
    if (disp) disp.textContent = `${Math.round(angle)}°`;
    if (slider && !slider.matches(':active')) slider.value = angle;

    const autoDisp = document.getElementById(`disp-auto-j${idx + 1}`);
    if (autoDisp) autoDisp.textContent = `${Math.round(angle)}°`;
  });

  updateDigitalTwinAngles(state.angles);
  updateCoordsHUD();

  const autoSpeedEl = document.getElementById('auto-telemetry-speed');
  if (autoSpeedEl) {
    autoSpeedEl.textContent = `${state.speed}%`;
  }
}


// --- Emergency Stop, Interlock & Adaptive Gripper ---
async function triggerStop() {
  state.estopActive = true;
  unitySend('SetEmergencyStop', 'true');
  showStatus("⚠️ EMERGENCY STOP ACTIVATED: Robot motion inhibited immediately!", false);
  showToast("⛔ EMERGENCY STOP TRIGGERED");
  await apiPost('/api/stop', {});
  abortAutomation();
}

async function toggleRoofInterlock() {
  const res = await apiPost('/api/interlock/toggle', {});
  if (res.success) {
    state.roofInterlock = res.roof_interlock;
    unitySend('SetRoofInterlock', state.roofInterlock);
    const isClosed = state.roofInterlock === "CLOSED";
    if (btnToggleInterlock) btnToggleInterlock.className = `safety-interlock-btn ${isClosed ? '' : 'open'}`;
    if (interlockIcon) interlockIcon.textContent = isClosed ? '🔒' : '⚠️';
    if (interlockText) interlockText.textContent = `Roof Interlock: ${state.roofInterlock}`;
    showStatus(
      isClosed ? "Roof cover closed: Robot motion permitted." : "Roof cover OPEN: Robot motion inhibited for staff safety.",
      isClosed
    );
    showToast(`Roof Interlock: ${state.roofInterlock}`);
  }
}

async function setGripper(val) {
  if (!checkInterlockBeforeMove()) return;

  const targetVal = Math.max(0, Math.min(100, Math.round(Number(val))));
  const gripSpeed = Math.max(35, Math.min(100, state.speed));
  state.gripperHoldUntil = Date.now() + 2400; // Prevent stale telemetry overwrite during actuation

  // Immediate UI & Unity 6.6 Adaptive Gripper animation
  updateGripperUI(targetVal);
  unitySend('SetGripper', targetVal);

  const label = targetVal >= 75 ? `OPEN (${targetVal})` : `GRIP CONTAINER (${targetVal})`;
  showStatus(`Actuating Adaptive Gripper → ${label} @ ${gripSpeed}%...`);

  const res = await apiPost('/api/gripper', { value: targetVal, speed: gripSpeed });
  if (res.success) {
    pushFullStateToUnity();
    showToast(`🦾 Gripper: ${label}`);
    showStatus(`Gripper set to ${label}.${!state.connected && !state.simulationMode ? ' (Pi disconnected — start pi_bridge.py to move hardware)' : ''}`);
  } else {
    const errText = res.detail || res.error || 'Gripper command failed';
    showToast(`⚠️ Gripper error: ${errText}`);
    showStatus(`Gripper error: ${errText}`, false);
  }
}


// --- Keyboard Teleoperation Listener ---
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') {
    if (e.key === 'Escape') {
      e.target.blur();
    }
    return;
  }

  if (e.key === 'Escape') {
    e.preventDefault();
    triggerStop();
    return;
  }

  if (e.code === 'Space' || e.key === ' ') {
    e.preventDefault();
    const nextVal = (state.gripperValue >= 75) ? 50 : 100;
    setGripper(nextVal);
    return;
  }

  const map = KEY_MAPPINGS[e.code] || KEY_MAPPINGS[e.key];
  if (map) {
    e.preventDefault();
    const { joint, dir } = map;
    const btn = document.querySelector(`.btn-jog[data-key="${e.code}"]`) ||
                document.querySelector(`.btn-jog[data-joint="${joint}"][data-dir="${dir}"]`);
    if (btn) btn.classList.add('active');
    jogJoint(joint, dir);
  }
});

window.addEventListener('keyup', (e) => {
  const map = KEY_MAPPINGS[e.code] || KEY_MAPPINGS[e.key];
  if (map) {
    const { joint, dir } = map;
    const btn = document.querySelector(`.btn-jog[data-key="${e.code}"]`) ||
                document.querySelector(`.btn-jog[data-joint="${joint}"][data-dir="${dir}"]`);
    if (btn) btn.classList.remove('active');
  }
});

// Click handlers for Jog Buttons
document.querySelectorAll('.btn-jog').forEach(btn => {
  btn.addEventListener('click', () => {
    btn.blur();
    const joint = parseInt(btn.dataset.joint, 10);
    const dir = parseInt(btn.dataset.dir, 10);
    jogJoint(joint, dir);
  });
});

// Slider direct change with live dragging support
let sliderThrottleTimers = {};
for (let j = 1; j <= 6; j++) {
  const slider = document.getElementById(`slider-j${j}`);
  if (slider) {
    const handleSlider = (val) => {
      if (!checkInterlockBeforeMove()) return;
      state.commandHoldUntil = Date.now() + 1200;
      const newAngles = [...state.angles];
      newAngles[j - 1] = val;
      updateAnglesDisplay(newAngles);
      showStatus(`Moving J${j} to ${Math.round(val)}°`);
      apiPost('/api/angles', { angles: newAngles, speed: state.speed });
    };

    slider.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      if (sliderThrottleTimers[j]) return;
      sliderThrottleTimers[j] = setTimeout(() => {
        sliderThrottleTimers[j] = null;
        handleSlider(val);
      }, 45);
    });

    slider.addEventListener('change', (e) => {
      const val = parseFloat(e.target.value);
      handleSlider(val);
    });
  }
}

// Step & Speed Buttons
document.querySelectorAll('.btn-step[data-step]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.btn-step[data-step]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.stepSize = parseFloat(btn.dataset.step);
    showStatus(`Step size: ${state.stepSize}°`);
  });
});

if (speedSlider && speedLabel) {
  speedSlider.addEventListener('input', (e) => {
    state.speed = parseInt(e.target.value, 10);
    speedLabel.textContent = `${state.speed}%`;
    const autoSpeed = document.getElementById('auto-telemetry-speed');
    if (autoSpeed) autoSpeed.textContent = `${state.speed}%`;
  });
}

// Calibrated Pose One-Touch Buttons
document.querySelectorAll('.auto-pose-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    btn.blur();
    const pose = btn.dataset.pose;
    if (pose) moveToPose(pose);
  });
});

// Automation Sequence Buttons
btnRunTransfer?.addEventListener('click', startAutomatedTransfer);
btnRunSweep?.addEventListener('click', runDiagnosticSweep);
btnAbortAuto?.addEventListener('click', abortAutomation);
btnSaveWp?.addEventListener('click', saveCurrentAsWaypoint);

// Gripper & Quick Standby Buttons (Both Top & Bottom Standby Buttons + Open/Grip)
document.getElementById('btn-gripper-open')?.addEventListener('click', (e) => {
  e.currentTarget.blur();
  setGripper(100);
});
document.getElementById('btn-gripper-close')?.addEventListener('click', (e) => {
  e.currentTarget.blur();
  setGripper(50);
});
document.getElementById('btn-quick-home')?.addEventListener('click', (e) => {
  e.currentTarget.blur();
  moveToPose('home');
});
document.getElementById('btn-quick-home-top')?.addEventListener('click', (e) => {
  e.currentTarget.blur();
  moveToPose('home');
});

// Torque Management Buttons
document.getElementById('btn-torque-lock')?.addEventListener('click', async (e) => {
  e.currentTarget.blur();
  showStatus('Energizing & locking all 6 joint servos...');
  const res = await apiPost('/api/power_on', {});
  if (res.success) {
    state.isPowered = true;
    state.estopActive = false;
    unitySend('SetEmergencyStop', 'false');
    showToast('⚡ All 6 Servos Energized & Locked!');
    showStatus('Servos energized with holding torque.');
  } else {
    showToast(`⚠️ Lock Torque failed: ${res.detail || res.error}`);
  }
});

document.getElementById('btn-torque-release')?.addEventListener('click', async (e) => {
  e.currentTarget.blur();
  if (confirm('Release all servos? The arm will become free/limp. Support the arm with your hand first!')) {
    const res = await apiPost('/api/release', {});
    if (res.success) {
      state.isPowered = false;
      showToast('🔓 Servos Released (Free Teach Mode)');
      showStatus('Servos released — free positioning mode active.');
    } else {
      showToast(`⚠️ Release failed: ${res.detail || res.error}`);
    }
  }
});

// Unity Retry Button
document.getElementById('btn-retry-unity')?.addEventListener('click', () => {
  initUnityDigitalTwin();
});

// Safety Listeners
btnEstop?.addEventListener('click', triggerStop);
btnToggleInterlock?.addEventListener('click', toggleRoofInterlock);

// Theme Toggle Listener
themeToggleBtn?.addEventListener('click', toggleTheme);

// Camera Angle Preset Buttons
document.querySelectorAll('.btn-cam').forEach(btn => {
  btn.addEventListener('click', () => {
    btn.blur();
    const cam = btn.dataset.cam;
    if (cam) setCameraView(cam);
  });
});

document.getElementById('btn-reset-cam')?.addEventListener('click', (e) => {
  e.currentTarget.blur();
  setCameraView('iso');
});

// Connection Handling
if (btnConnect) {
  btnConnect.addEventListener('click', async () => {
    const ip = piIpInput.value.trim();
    showStatus(`Connecting to Pi at ${ip}...`);
    const res = await apiPost('/api/config', { pi_url: ip, simulation_mode: false });
    updateConnectionBadge(res.connected_to_pi, res.simulation_mode);
  });
}

if (btnAutoDetect) {
  btnAutoDetect.addEventListener('click', async () => {
    btnAutoDetect.textContent = '⏳ Scanning...';
    btnAutoDetect.disabled = true;
    showStatus('Scanning local subnet for myCobot 280 Pi...');
    const res = await apiGet('/api/scan_pi');
    btnAutoDetect.disabled = false;
    btnAutoDetect.textContent = '🔍 Auto-Detect';
    if (res.success && res.pi_url) {
      piIpInput.value = res.pi_url.replace('http://', '');
      showStatus(`Found myCobot Pi at ${res.pi_ip}! Connecting...`);
      const cfg = await apiPost('/api/config', { pi_url: res.pi_url, simulation_mode: false });
      updateConnectionBadge(cfg.connected_to_pi, cfg.simulation_mode);
    } else {
      showStatus('No myCobot Pi found on subnet. Verify Pi is powered and on same Wi-Fi.', false);
    }
  });
}

if (simCheckbox) {
  simCheckbox.addEventListener('change', async (e) => {
    const isSim = e.target.checked;
    state.simulationMode = isSim;
    await apiPost('/api/config', { simulation_mode: isSim });
    updateConnectionBadge(false, isSim);
    showStatus(isSim ? "Offline simulation mode active." : "Live hardware mode.");
  });
}

function updateConnectionBadge(connected, isSim) {
  state.connected = !!connected;
  state.simulationMode = !!isSim;
  if (!statusBadge || !statusLabel) return;
  if (isSim) {
    statusBadge.className = 'badge badge-simulated';
    statusLabel.textContent = 'Simulated';
  } else if (connected) {
    statusBadge.className = 'badge badge-connected';
    statusLabel.textContent = 'Live (Pi Connected)';
  } else {
    statusBadge.className = 'badge badge-disconnected';
    statusLabel.textContent = 'Disconnected';
  }
}


// --- Telemetry Sync Loop ---
async function syncTelemetry() {
  try {
    const data = await apiGet('/api/status');
    if (!data || data.success === false) return;

    const now = Date.now();
    updateConnectionBadge(data.connected, data.simulation_mode);
    state.hardwareConnected = !!data.hardware_connected;

    // Only adopt backend angles when user isn't mid-command (prevents snapback!)
    if (data.angles && now >= state.commandHoldUntil) {
      updateAnglesDisplay(data.angles);
    }

    // Only adopt backend gripper value when not mid-actuation
    if (typeof data.gripper_value === 'number' && now >= state.gripperHoldUntil) {
      updateGripperUI(data.gripper_value);
    }

    if (data.coords && (!unityTwin.ready || state.connected)) {
      state.coords = data.coords;
      updateCoordsHUD();
    }

    // Update 6-Slot Smart Tray
    if (data.tray) {
      state.tray = data.tray;
      renderSmartTray(data.tray);
    }
    if (data.tray_summary && trayCounterLabel) {
      trayCounterLabel.textContent = `Occupied: ${data.tray_summary.occupied} / 6`;
    }

    // Update Automation Stepper
    if (data.delivery) {
      state.delivery = data.delivery;
      updateStepperDisplay(data.delivery);
    }

    // Sync Tower Light & Safety State
    if (data.tower_light) {
      updateTowerLightUI(data.tower_light);
    }
    if (typeof data.estop_active === 'boolean') {
      state.estopActive = data.estop_active;
    }
    if (data.roof_interlock) {
      state.roofInterlock = data.roof_interlock;
      const isClosed = state.roofInterlock === "CLOSED";
      if (btnToggleInterlock) btnToggleInterlock.className = `safety-interlock-btn ${isClosed ? '' : 'open'}`;
      if (interlockIcon) interlockIcon.textContent = isClosed ? '🔒' : '⚠️';
      if (interlockText) interlockText.textContent = `Roof Interlock: ${state.roofInterlock}`;
    }

    // Push synchronized snapshot to Unity 6.6 Digital Twin
    pushFullStateToUnity(data);
  } catch (e) {}
}


// --- Initializer ---
async function init() {
  applyTheme(state.theme, false);

  updateCleanroomClock();
  setInterval(updateCleanroomClock, 1000);

  const savedTab = window.location.hash.includes('auto')
    ? 'automation'
    : (localStorage.getItem('cleanroom_active_tab') || 'teleop');
  switchTab(savedTab);

  document.querySelectorAll('.cleanroom-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  const btnViewTwin = document.getElementById('btn-view-twin');
  if (btnViewTwin) {
    btnViewTwin.addEventListener('click', () => switchTab('teleop'));
  }

  // Upright Tower Light Controls
  document.querySelectorAll('.btn-tower').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.tower;
      if (mode) setTowerLight(mode);
    });
  });

  // Load Unity 6.6 WebGL 3D Digital Twin (Exclusive 3D engine — Three.js removed)
  initUnityDigitalTwin();

  // Load custom automation waypoints
  await loadWaypoints();

  // Load backend configuration
  const config = await apiGet('/api/config');
  if (config && config.pi_url && piIpInput) {
    piIpInput.value = config.pi_url.replace('http://', '');
    if (simCheckbox) simCheckbox.checked = !!config.simulation_mode;
    updateConnectionBadge(config.connected_to_pi, config.simulation_mode);
  }

  // Wire Meta Quest 3 Wireless VR helper button
  const btnQuestVR = document.getElementById('btn-open-quest-vr');
  if (btnQuestVR) {
    const vrUrl = (config && config.vr_https_url) ? config.vr_https_url : `https://${location.hostname}:8443/vr`;
    btnQuestVR.title = `Open on Quest 3 Browser: ${vrUrl}`;
    btnQuestVR.addEventListener('click', () => {
      const openNow = confirm(
        `🥽 META QUEST 3 WIRELESS VR (No USB / No Account Pairing Needed!)\n\n` +
        `1. Put on your Meta Quest 3 (connected to the same Wi-Fi as this laptop).\n` +
        `2. Open the built-in Browser app inside the Quest 3.\n` +
        `3. Type this exact link:\n\n      ${vrUrl}\n\n` +
        `4. Tap "Advanced → Proceed" once (local lab certificate), then tap "ENTER VR"!\n\n` +
        `Click OK to preview the VR Cleanroom on this laptop too, or Cancel to stay here.`
      );
      if (openNow) window.open('/vr', '_blank');
    });
  }

  // Initial telemetry sync + 2.5 Hz steady sync
  await syncTelemetry();
  setInterval(syncTelemetry, 400);
  showStatus("Cleanroom Robot Controller Ready • Unity 6.6 Digital Twin & Automation Active");
}

document.addEventListener('DOMContentLoaded', init);
