/**
 * THE DILUTION - Meta Quest 3 WebXR Cleanroom Inspection Experience
 * - Works 100% wirelessly inside Meta Quest 3 Built-in Browser (no USB, no MQDH, no account pairing!)
 * - Renders the official Elephant Robotics myCobot 280 Pi + 6-linkage Adaptive Gripper (exact URDF kinematics)
 * - Complete Dilution enclosure (vertical 3-cup/load-cell bay, 6-slot tray, E-Stop, linear actuator, upright Tower Light, USM decals)
 * - Full ISO-5 Pharmaceutical Cleanroom Lab surrounding you
 * - 1:1 Real Lab Scale <-> 2.4x Oversized Walkthrough Scale toggle right on Quest controller A/X button!
 */

import * as THREE from '/vr-assets/vendor/three.module.min.js';

const loadingEl = document.getElementById('vr-loading');
const loadStatusEl = document.getElementById('vr-load-status');
const btnEnterVR = document.getElementById('btn-enter-vr');
const httpsWarnEl = document.getElementById('https-warn');
const scaleBadgeEl = document.getElementById('scale-badge');
const btnAutoDilution = document.getElementById('btn-auto-dilution');
const btnToggleScale = document.getElementById('btn-toggle-scale');
const btnLiveSync = document.getElementById('btn-live-sync');
const btnTowerCycle = document.getElementById('btn-tower-cycle');
const btnResetPos = document.getElementById('btn-reset-pos');

// --- Scene & WebXR Renderer ---
const container = document.getElementById('vr-canvas-wrap');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1524);

const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.02, 45);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
container.appendChild(renderer.domElement);

// Player XR Rig (floor Y = 0.00m)
const playerRig = new THREE.Group();
playerRig.position.set(0, 0, 1.18);
scene.add(playerRig);
playerRig.add(camera);

// Desktop non-VR camera fallback position
const desktopCam = { yaw: -0.45, pitch: 0.28, dist: 1.55, target: new THREE.Vector3(0, 1.18, 0) };
let isPointerDown = false;
let prevPointer = { x: 0, y: 0 };

// --- Lighting (Crisp Sterile Cleanroom Illumination) ---
const hemiLight = new THREE.HemisphereLight(0xdcebf7, 0x3b4858, 0.95);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xfcfdff, 1.25);
keyLight.position.set(-2.5, 4.5, 3.2);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xbbe1ff, 0.55);
fillLight.position.set(3.2, 2.8, 1.5);
scene.add(fillLight);

const chamberLight = new THREE.PointLight(0xf0f9ff, 0.75, 2.2);
chamberLight.position.set(0, 1.38, -0.10);
scene.add(chamberLight);

// --- Texture Helper ---
const texLoader = new THREE.TextureLoader();
function loadTex(fileName) {
  const t = texLoader.load(`/vr-assets/textures/${fileName}`);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// --- Shared PBR Materials ---
const mats = {
  alu: new THREE.MeshStandardMaterial({ color: 0xc2c9d1, metalness: 0.75, roughness: 0.35 }),
  aluSlot: new THREE.MeshStandardMaterial({ color: 0x474f59, metalness: 0.5, roughness: 0.6 }),
  whitePanel: new THREE.MeshStandardMaterial({ color: 0xf0f2f5, metalness: 0.02, roughness: 0.52 }),
  whiteBox: new THREE.MeshStandardMaterial({ color: 0xeaebee, metalness: 0.0, roughness: 0.68 }),
  blueDeck: new THREE.MeshStandardMaterial({ color: 0x245cd6, metalness: 0.05, roughness: 0.55 }),
  acrylic: new THREE.MeshPhysicalMaterial({ color: 0xd8f0ff, transparent: true, opacity: 0.17, roughness: 0.08, metalness: 0.05, depthWrite: false }),
  darkMetal: new THREE.MeshStandardMaterial({ color: 0x242930, metalness: 0.6, roughness: 0.48 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xd9e0e8, metalness: 0.88, roughness: 0.18 }),
  tube: new THREE.MeshStandardMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.58, roughness: 0.25 }),
  cup: new THREE.MeshStandardMaterial({ color: 0xf6f6f4, roughness: 0.6 }),
  liquid: new THREE.MeshStandardMaterial({ color: 0x2eb8eb, transparent: true, opacity: 0.72, roughness: 0.15 }),
  strap: new THREE.MeshStandardMaterial({ color: 0x141518, roughness: 0.8 }),
  yellow: new THREE.MeshStandardMaterial({ color: 0xf5c710, roughness: 0.4 }),
  redBtn: new THREE.MeshStandardMaterial({ color: 0xdc1a1a, roughness: 0.35 }),
  pcb: new THREE.MeshStandardMaterial({ color: 0x10527a, roughness: 0.5 }),
  dht: new THREE.MeshStandardMaterial({ color: 0x1f94eb, roughness: 0.55 }),
  qcGreen: new THREE.MeshStandardMaterial({ color: 0x2eb857, roughness: 0.6 }),
  trayBase: new THREE.MeshStandardMaterial({ color: 0x17243d, metalness: 0.2, roughness: 0.5 }),
  trayTrim: new THREE.MeshStandardMaterial({ color: 0x0585c7, metalness: 0.3, roughness: 0.4 }),
  vialGlass: new THREE.MeshStandardMaterial({ color: 0xdcf5ff, transparent: true, opacity: 0.62, roughness: 0.12 }),
  vialCap: new THREE.MeshStandardMaterial({ color: 0x0ac79e, roughness: 0.42 }),
  vialFluid: new THREE.MeshStandardMaterial({ color: 0x1fadef, roughness: 0.25 }),
  // Cleanroom
  stainless: new THREE.MeshStandardMaterial({ color: 0xbcc7cf, metalness: 0.78, roughness: 0.32 }),
  stainlessDark: new THREE.MeshStandardMaterial({ color: 0x8a949e, metalness: 0.72, roughness: 0.45 }),
  esdMat: new THREE.MeshStandardMaterial({ color: 0x1a2b40, roughness: 0.65 }),
  wallPanel: new THREE.MeshStandardMaterial({ color: 0xdbe5ec, roughness: 0.55 }),
  tealStripe: new THREE.MeshStandardMaterial({ color: 0x0d8f8c, roughness: 0.48 }),
  mullion: new THREE.MeshStandardMaterial({ color: 0xadbac4, metalness: 0.7, roughness: 0.38 }),
  epoxyFloor: new THREE.MeshStandardMaterial({ color: 0xb8c9d6, roughness: 0.42 }),
  floorSeam: new THREE.MeshStandardMaterial({ color: 0x8fa3b5, roughness: 0.6 }),
  ceiling: new THREE.MeshStandardMaterial({ color: 0xe6edf2, roughness: 0.68 }),
  hepa: new THREE.MeshStandardMaterial({ color: 0xa3b3bd, metalness: 0.62, roughness: 0.52 }),
  winGlass: new THREE.MeshStandardMaterial({ color: 0xb8e6f5, transparent: true, opacity: 0.25, roughness: 0.1, depthWrite: false }),
  corridor: new THREE.MeshStandardMaterial({ color: 0x294d66, roughness: 0.6 }),
  bezel: new THREE.MeshStandardMaterial({ color: 0x141c26, metalness: 0.3, roughness: 0.5 }),
  ledTroffer: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xeaf6ff, emissiveIntensity: 1.6 }),
  amberGlass: new THREE.MeshStandardMaterial({ color: 0x9e470d, transparent: true, opacity: 0.82, roughness: 0.14 }),
  clearGlass: new THREE.MeshStandardMaterial({ color: 0xd6f5ff, transparent: true, opacity: 0.56, roughness: 0.1 }),
  capTeal: new THREE.MeshStandardMaterial({ color: 0x0ab8a3, roughness: 0.42 }),
  capBlue: new THREE.MeshStandardMaterial({ color: 0x1470db, roughness: 0.42 }),
  capWhite: new THREE.MeshStandardMaterial({ color: 0xf0f5f7, roughness: 0.5 }),
  bin: new THREE.MeshStandardMaterial({ color: 0x247aad, roughness: 0.55 }),
};

// Interactive objects list for VR laser raycasting
const interactables = [];

function addBox(parent, w, h, d, x, y, z, mat, actionId = null) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  parent.add(m);
  if (actionId) { m.userData.actionId = actionId; interactables.push(m); }
  return m;
}
function addCyl(parent, rTop, rBot, h, x, y, z, mat, seg = 20, actionId = null) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, seg), mat);
  m.position.set(x, y, z);
  parent.add(m);
  if (actionId) { m.userData.actionId = actionId; interactables.push(m); }
  return m;
}
function addPlane(parent, w, h, x, y, z, rx, ry, rz, fileName, emissiveBoost = 0) {
  const tex = loadTex(fileName);
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.5,
    emissive: emissiveBoost > 0 ? new THREE.Color(0xffffff) : new THREE.Color(0x000000),
    emissiveMap: emissiveBoost > 0 ? tex : null,
    emissiveIntensity: emissiveBoost,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}
function addPharmaBottle(parent, x, y, z, diam, height, glassMat, capMat) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  parent.add(g);
  const r = diam * 0.5;
  const bH = height * 0.72, nH = height * 0.14, cH = height * 0.14;
  addCyl(g, r, r, bH, 0, bH * 0.5, 0, glassMat, 14);
  addCyl(g, r * 0.48, r * 0.48, nH, 0, bH + nH * 0.5, 0, glassMat, 12);
  addCyl(g, r * 0.54, r * 0.54, cH, 0, bH + nH + cH * 0.5, 0, capMat, 12);
}

// =========================================================================
// 1. ISO-5 Pharmaceutical Cleanroom Lab (Floor Y = 0.00m, Workbench = 0.88m)
// =========================================================================
const envRoot = new THREE.Group();
scene.add(envRoot);

const ceilY = 3.60;
const roomMidY = ceilY * 0.5;
const backZ = -2.45;
const sideX = 5.20;

// Epoxy floor & grid seams
addBox(envRoot, 11.0, 0.08, 10.0, 0, -0.04, 0.8, mats.epoxyFloor);
for (let gx = -4.5; gx <= 4.51; gx += 1.0) addBox(envRoot, 0.012, 0.002, 9.5, gx, 0.001, 0.8, mats.floorSeam);
for (let gz = -2.5; gz <= 4.51; gz += 1.0) addBox(envRoot, 10.5, 0.002, 0.012, 0, 0.001, gz, mats.floorSeam);

// Modular Cleanroom Walls (Back, Left, Right, Behind Player)
addBox(envRoot, 10.6, ceilY, 0.12, 0, roomMidY, backZ, mats.wallPanel);
addBox(envRoot, 0.12, ceilY, 8.8, -sideX, roomMidY, 1.3, mats.wallPanel);
addBox(envRoot, 0.12, ceilY, 8.8, sideX, roomMidY, 1.3, mats.wallPanel);
addBox(envRoot, 10.6, ceilY, 0.12, 0, roomMidY, 5.6, mats.wallPanel);

// Sanitary Kickplates & Medical Teal Accent Band
addBox(envRoot, 10.4, 0.22, 0.025, 0, 0.11, backZ + 0.07, mats.stainlessDark);
addBox(envRoot, 10.4, 0.09, 0.012, 0, 1.05, backZ + 0.065, mats.tealStripe);
addBox(envRoot, 0.012, 0.09, 8.6, -sideX + 0.065, 1.05, 1.3, mats.tealStripe);
addBox(envRoot, 0.012, 0.09, 8.6, sideX - 0.065, 1.05, 1.3, mats.tealStripe);
for (let mx = -4.5; mx <= 4.51; mx += 1.5) addBox(envRoot, 0.038, ceilY, 0.025, mx, roomMidY, backZ + 0.065, mats.mullion);

// Back-Left Cleanroom Observation Window
const winG = new THREE.Group();
winG.position.set(-2.70, 1.85, backZ + 0.07);
envRoot.add(winG);
addBox(winG, 2.30, 1.35, 0.02, 0, 0, -0.015, mats.corridor);
addBox(winG, 2.00, 0.06, 0.02, 0, 0.55, -0.004, mats.ledTroffer);
addBox(winG, 2.28, 1.32, 0.012, 0, 0, 0.01, mats.winGlass);
addBox(winG, 2.42, 0.06, 0.05, 0, 0.69, 0.02, mats.mullion);
addBox(winG, 2.42, 0.06, 0.05, 0, -0.69, 0.02, mats.mullion);
addBox(winG, 0.045, 1.36, 0.045, 0, 0, 0.02, mats.mullion);

// Center-Top ISO-5 Sign & Right-Back GMP Monitor
addBox(envRoot, 2.58, 0.66, 0.035, 0, 2.82, backZ + 0.08, mats.bezel);
addPlane(envRoot, 2.50, 0.625, 0, 2.82, backZ + 0.102, 0, 0, 0, 'pharma_cleanroom_sign.png', 0.28);

addBox(envRoot, 1.52, 0.88, 0.04, 2.45, 1.98, backZ + 0.08, mats.bezel);
addPlane(envRoot, 1.45, 0.815, 2.45, 1.98, backZ + 0.105, 0, 0, 0, 'pharma_monitor_screen.png', 0.45);

// Back-Right Reagent Shelf + Bottles
const shelfG = new THREE.Group();
shelfG.position.set(2.45, 1.24, backZ + 0.22);
envRoot.add(shelfG);
addBox(shelfG, 1.55, 0.03, 0.28, 0, 0, 0, mats.stainless);
for (let i = 0; i < 5; i++) {
  const bx = -0.56 + i * 0.28;
  const amber = i % 2 === 0;
  addPharmaBottle(shelfG, bx, 0.015, 0, 0.085, 0.22, amber ? mats.amberGlass : mats.clearGlass, amber ? mats.capWhite : mats.capTeal);
}

// Cleanroom Ceiling, HEPA Grilles & Recessed LED Troffers
addBox(envRoot, 10.8, 0.10, 9.0, 0, ceilY, 1.3, mats.ceiling);
addBox(envRoot, 1.25, 0.06, 1.25, -0.75, ceilY - 0.06, -0.10, mats.hepa);
addBox(envRoot, 1.25, 0.06, 1.25, 0.75, ceilY - 0.06, -0.10, mats.hepa);
addBox(envRoot, 1.6, 0.03, 0.38, -2.6, ceilY - 0.055, 0.0, mats.ledTroffer);
addBox(envRoot, 1.6, 0.03, 0.38, 2.6, ceilY - 0.055, 0.0, mats.ledTroffer);
addBox(envRoot, 2.2, 0.03, 0.38, 0.0, ceilY - 0.055, 2.0, mats.ledTroffer);

// True 1:1 Stainless Steel Pharmaceutical Workbench (hidden when enlarged to 2.4x walkthrough scale!)
const workbenchGroup = new THREE.Group();
envRoot.add(workbenchGroup);
addBox(workbenchGroup, 2.20, 0.05, 1.24, 0, 0.855, -0.08, mats.stainless);
addBox(workbenchGroup, 2.20, 0.14, 0.03, 0, 0.94, -0.68, mats.stainless);
addBox(workbenchGroup, 0.92, 0.003, 0.98, 0, 0.881, -0.07, mats.esdMat);
for (const [lx, lz] of [[-1.02, 0.46], [1.02, 0.46], [-1.02, -0.62], [1.02, -0.62]]) {
  addCyl(workbenchGroup, 0.028, 0.028, 0.84, lx, 0.42, lz, mats.stainlessDark, 14);
}
addBox(workbenchGroup, 2.04, 0.035, 1.08, 0, 0.24, -0.08, mats.stainlessDark);
addBox(workbenchGroup, 0.45, 0.28, 0.40, -0.62, 0.40, -0.12, mats.bin);
addBox(workbenchGroup, 0.45, 0.28, 0.40, 0.62, 0.40, -0.12, mats.bin);

// Flanking 1:1 Pharma Lab Props + VR Controls Card on Workbench
const rackG = new THREE.Group();
rackG.position.set(-0.76, 0.88, -0.08);
workbenchGroup.add(rackG);
addBox(rackG, 0.28, 0.03, 0.18, 0, 0.015, 0, mats.stainlessDark);
for (let r = 0; r < 2; r++) {
  for (let c = 0; c < 4; c++) {
    addPharmaBottle(rackG, -0.09 + c * 0.06, 0.03, -0.04 + r * 0.08, 0.032, 0.095, mats.clearGlass, (r + c) % 2 === 0 ? mats.capTeal : mats.capBlue);
  }
}
const rightPropsG = new THREE.Group();
rightPropsG.position.set(0.76, 0.88, -0.10);
workbenchGroup.add(rightPropsG);
addBox(rightPropsG, 0.28, 0.02, 0.20, 0, 0.01, 0.15, mats.stainless);
addPharmaBottle(rightPropsG, -0.06, 0, -0.16, 0.11, 0.24, mats.clearGlass, mats.capTeal);
addPharmaBottle(rightPropsG, 0.10, 0, -0.18, 0.10, 0.21, mats.amberGlass, mats.capWhite);

// VR Controls Card + Clickable Scale Toggle stand on Left Front of Workbench
const guideG = new THREE.Group();
guideG.position.set(-0.82, 1.04, 0.34);
guideG.rotation.set(-0.24, 0.48, 0);
workbenchGroup.add(guideG);
addBox(guideG, 0.38, 0.265, 0.014, 0, 0, -0.008, mats.bezel, 'vr_scale_toggle');
addPlane(guideG, 0.365, 0.252, 0, 0, 0, 0, 0, 0, 'vr_controls_card.png', 0.35);

// =========================================================================
// 2. Complete The Dilution Machine (1:1 Metric; Z flipped vs Unity so Front = +Z!)
// =========================================================================
const machineRoot = new THREE.Group();
machineRoot.position.set(0, 0.88, 0); // Starts 1:1 on top of the 0.88m stainless workbench!
scene.add(machineRoot);

const b = 0.022;
const xL = -0.36, xR = 0.36;
const yBot = 0.011, yMid = 0.21, yTop = 0.569;
const zFront = 0.33, zStep = 0.08, zBack = -0.47;

function addBeam(w, h, d, x, y, z) {
  const m = addBox(machineRoot, w, h, d, x, y, z, mats.alu);
  if (w > h && w > d) addBox(m, w * 0.995, h * 0.24, d * 1.02, 0, 0, 0, mats.aluSlot);
  else if (h > w && h > d) addBox(m, w * 0.24, h * 0.995, d * 1.02, 0, 0, 0, mats.aluSlot);
}

// T-slot Aluminum Extrusion Frame
addBeam(b, 0.58, b, xL, 0.29, zBack);
addBeam(b, 0.58, b, xR, 0.29, zBack);
addBeam(b, 0.58, b, xL, 0.29, zStep);
addBeam(b, 0.58, b, xR, 0.29, zStep);
addBeam(b, 0.22, b, xL, 0.11, zFront);
addBeam(b, 0.22, b, xR, 0.11, zFront);

addBeam(0.742, b, b, 0, yTop, zStep);
addBeam(0.742, b, b, 0, yTop, zBack);
addBeam(0.742, b, b, 0, yBot, zBack);
addBeam(0.742, b, b, 0, yMid, zStep);
addBeam(0.742, b, b, 0, yMid, zFront);
addBeam(0.742, b, b, 0, yBot, zFront);

addBeam(b, b, 0.572, xL, yTop, -0.195);
addBeam(b, b, 0.572, xR, yTop, -0.195);
addBeam(b, b, 0.822, xL, yBot, -0.07);
addBeam(b, b, 0.822, xR, yBot, -0.07);
addBeam(b, b, 0.272, xL, yMid, 0.205);
addBeam(b, b, 0.272, xR, yMid, 0.205);

// Exterior White Panels & Clear Acrylic Left Side
addBox(machineRoot, 0.72, 0.008, 0.80, 0, 0.005, -0.07, mats.whitePanel);
addBox(machineRoot, 0.74, 0.58, 0.006, 0, 0.29, -0.478, mats.whitePanel);
addBox(machineRoot, 0.74, 0.008, 0.57, 0, 0.582, -0.195, mats.whitePanel);
addBox(machineRoot, 0.73, 0.008, 0.265, 0, 0.222, 0.205, mats.whitePanel);
addBox(machineRoot, 0.74, 0.222, 0.006, 0, 0.11, 0.342, mats.whitePanel);
addBox(machineRoot, 0.006, 0.38, 0.57, 0.372, 0.39, -0.195, mats.whitePanel);
addBox(machineRoot, 0.006, 0.22, 0.65, 0.372, 0.11, 0.02, mats.whitePanel);
const flap = addBox(machineRoot, 0.006, 0.17, 0.11, 0.395, 0.11, -0.40, mats.whitePanel);
flap.rotation.z = -0.31;
addBox(machineRoot, 0.005, 0.55, 0.54, -0.372, 0.29, -0.195, mats.acrylic);
addBox(machineRoot, 0.005, 0.19, 0.24, -0.372, 0.11, 0.205, mats.acrylic);
addBox(machineRoot, 0.56, 0.145, 0.42, 0.02, 0.658, -0.21, mats.whiteBox);

// USM Purple Machine Signage Decals
addPlane(machineRoot, 0.28, 0.068, -0.185, 0.155, 0.347, 0, 0, 0, 'decal_cortex_maker.png');
addPlane(machineRoot, 0.22, 0.056, 0.215, 0.155, 0.347, 0, 0, 0, 'decal_the_dilution.png');
addPlane(machineRoot, 0.26, 0.042, 0.02, 0.045, 0.347, 0, 0, 0, 'decal_usm_cs.png');
addPlane(machineRoot, 0.14, 0.042, 0.18, 0.227, 0.145, -Math.PI / 2, 0, 0, 'decal_emergency.png');
addPlane(machineRoot, 0.12, 0.038, 0.23, 0.227, 0.275, -Math.PI / 2, 0, 0, 'decal_button.png');
addPlane(machineRoot, 0.17, 0.050, 0.377, 0.505, -0.02, 0, Math.PI / 2, 0, 'decal_tower_light.png');

// Internal Blue Stepped Deck (recessed center well for full robot headroom)
addBox(machineRoot, 0.30, 0.015, 0.52, -0.08, 0.065, -0.19, mats.blueDeck);
addBox(machineRoot, 0.14, 0.018, 0.52, -0.28, 0.205, -0.19, mats.blueDeck);
addBox(machineRoot, 0.30, 0.018, 0.46, 0.19, 0.205, -0.22, mats.blueDeck);
addBox(machineRoot, 0.012, 0.14, 0.52, -0.21, 0.135, -0.19, mats.blueDeck);
addBox(machineRoot, 0.012, 0.14, 0.46, 0.04, 0.135, -0.22, mats.blueDeck);

// Vertically Aligned (Front-to-Back along Z) 3 Dispensing Nozzles directly over 3 Load Cells + 3 Supply Cups!
// Aligned to the exact solved myCobot 280 Pi IK positions: X = 0.130, Z = [-0.062, -0.176, -0.282]
const nozzleCoords = [
  { x: 0.132, z: -0.062, color: 0x38bdf8, label: 'Reagent A' }, // Front (Nozzle 1)
  { x: 0.130, z: -0.176, color: 0x22d3ee, label: 'Diluent B' }, // Middle (Nozzle 2)
  { x: 0.128, z: -0.282, color: 0x10b981, label: 'Buffer C'  }, // Back (Nozzle 3)
];
const pourStreams = [];
const cupX = 0.275;
for (let i = 0; i < 3; i++) {
  const nc = nozzleCoords[i];
  // Supply reservoir cup tucked neatly in back-right column
  addCyl(machineRoot, 0.034, 0.030, 0.092, cupX, 0.260, nc.z, mats.cup, 20);
  addCyl(machineRoot, 0.037, 0.037, 0.008, cupX, 0.304, nc.z, mats.cup, 20);
  addCyl(machineRoot, 0.030, 0.030, 0.048, cupX, 0.276, nc.z, mats.liquid, 18);

  // Vertical Dispensing Nozzle Assembly descending directly above each Load Cell (matches recoc.mp4!)
  addCyl(machineRoot, 0.006, 0.006, 0.175, nc.x + 0.012, 0.490, nc.z, mats.whitePanel, 10);
  addCyl(machineRoot, 0.0045, 0.0045, 0.195, nc.x, 0.480, nc.z, mats.tube, 10);
  addCyl(machineRoot, 0.010, 0.008, 0.042, nc.x, 0.388, nc.z, mats.chrome, 14); // Metallic dispensing nozzle tip
  addBox(machineRoot, 0.026, 0.016, 0.020, nc.x + 0.006, 0.465, nc.z, mats.strap);

  // Animated liquid pouring stream from nozzle tip (Y=0.368) straight into vial mouth (Y=0.260)
  const streamMat = new THREE.MeshStandardMaterial({
    color: nc.color,
    emissive: nc.color,
    emissiveIntensity: 0.75,
    transparent: true,
    opacity: 0.82,
    roughness: 0.12,
  });
  const stream = addCyl(machineRoot, 0.0038, 0.0028, 0.112, nc.x, 0.312, nc.z, streamMat, 12);
  stream.visible = false;
  pourStreams.push(stream);

  // White Circular Load Cell Holder (LC1, LC2, LC3) directly under each nozzle!
  addCyl(machineRoot, 0.029, 0.029, 0.018, nc.x, 0.222, nc.z, mats.cup, 18);
  addCyl(machineRoot, 0.025, 0.025, 0.008, nc.x, 0.233, nc.z, mats.whitePanel, 18);
}

// --- Dynamic Animated Compounding Medicine Vials (Pickup Shelf / Gripper Held / Delivered Table) ---
function createCompoundVial(parent) {
  const g = new THREE.Group();
  parent.add(g);
  // Clear glass compounding cylinder (matches clear vial in recoc.mp4!)
  const glass = addCyl(g, 0.0175, 0.0175, 0.078, 0, 0, 0, mats.vialGlass, 20);
  // Subtle bottom disc & top rim
  addCyl(g, 0.0175, 0.0175, 0.004, 0, -0.037, 0, mats.whitePanel, 18);
  addCyl(g, 0.0185, 0.0185, 0.005, 0, 0.038, 0, mats.whitePanel, 18);

  // Dynamic rising & color-blending liquid column inside vial
  const fluidMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 0.35,
    transparent: true,
    opacity: 0.82,
    roughness: 0.14,
  });
  const fluidGeo = new THREE.CylinderGeometry(0.0148, 0.0148, 0.064, 18);
  fluidGeo.translate(0, 0.032, 0); // Pivot at bottom of fluid so scale.y fills smoothly upward!
  const fluid = new THREE.Mesh(fluidGeo, fluidMat);
  fluid.position.set(0, -0.034, 0);
  fluid.scale.y = 0.001;
  fluid.visible = false;
  g.add(fluid);

  return { group: g, glass, fluid, fluidMat };
}

function updateVialLiquid(vial, fill01, hexColor) {
  if (!vial) return;
  const f = THREE.MathUtils.clamp(fill01, 0, 1);
  vial.fluid.visible = f > 0.015;
  vial.fluid.scale.y = Math.max(0.001, f);
  if (hexColor !== undefined) {
    vial.fluidMat.color.setHex(hexColor);
    vial.fluidMat.emissive.setHex(hexColor);
  }
}

// 1. Fresh empty medicine vial waiting on Left Blue Pickup Shelf (-0.251, 0.253, -0.027)
const shelfVial = createCompoundVial(machineRoot);
shelfVial.group.position.set(-0.251, 0.253, -0.027);

// 2. Completed mixed vial placed onto Front Delivery Table (-0.136, 0.266, +0.083)
const deliveredVial = createCompoundVial(machineRoot);
deliveredVial.group.position.set(-0.136, 0.266, 0.083);
deliveredVial.group.visible = false;

// --- Live 3D Floating Cleanroom Automation Status Banner (Mounted cleanly on top of Machine Header) ---
const statusCanvas = document.createElement('canvas');
statusCanvas.width = 768;
statusCanvas.height = 176;
const statusCtx = statusCanvas.getContext('2d');
const statusTex = new THREE.CanvasTexture(statusCanvas);
statusTex.colorSpace = THREE.SRGBColorSpace;
const statusMat = new THREE.MeshBasicMaterial({ map: statusTex });
const statusBoardG = new THREE.Group();
statusBoardG.position.set(0.02, 0.658, 0.006); // Mounted cleanly on the front face of TopHousingBox!
machineRoot.add(statusBoardG);
addBox(statusBoardG, 0.54, 0.132, 0.012, 0, 0, -0.007, mats.bezel);
const statusPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.12), statusMat);
statusBoardG.add(statusPlane);

let lastBannerKey = '';
function drawStatusBanner(stageTitle, detailText, fillPct, batchCount, accentHex) {
  const key = `${stageTitle}|${detailText}|${Math.round(fillPct * 20)}|${batchCount}|${accentHex}`;
  if (key === lastBannerKey) return;
  lastBannerKey = key;

  const ctx = statusCtx;
  ctx.fillStyle = '#0a1525';
  ctx.fillRect(0, 0, 768, 176);
  ctx.strokeStyle = accentHex || '#14b8a6';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, 760, 168);

  ctx.fillStyle = accentHex || '#14b8a6';
  ctx.fillRect(18, 18, 12, 54);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 30px "Segoe UI", sans-serif';
  ctx.fillText(stageTitle, 44, 48);

  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 22px monospace';
  ctx.fillText(`BATCH #${batchCount}`, 600, 46);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '22px "Segoe UI", sans-serif';
  ctx.fillText(detailText, 44, 88);

  // Fill Progress Bar
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(44, 114, 540, 34);
  ctx.fillStyle = accentHex || '#14b8a6';
  ctx.fillRect(44, 114, Math.round(540 * THREE.MathUtils.clamp(fillPct, 0, 1)), 34);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.strokeRect(44, 114, 540, 34);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 24px monospace';
  ctx.fillText(`FILL ${Math.round(fillPct * 100)}%`, 602, 139);

  statusTex.needsUpdate = true;
}
drawStatusBanner('AUTONOMOUS COMPOUNDING READY', 'Initializing myCobot 280 Pi dilution sequence…', 0, 1, '#14b8a6');

// Left Electronics Breadboard, Microcontroller & Blue DHT11
addBox(machineRoot, 0.065, 0.012, 0.14, -0.28, 0.221, -0.08, mats.whitePanel);
addBox(machineRoot, 0.055, 0.014, 0.085, -0.285, 0.224, -0.23, mats.pcb);
addBox(machineRoot, 0.016, 0.020, 0.012, -0.275, 0.238, -0.06, mats.dht);

// Upper-Left Horizontal Linear Actuator
const actG = new THREE.Group();
actG.position.set(-0.315, 0.495, 0.02);
machineRoot.add(actG);
addBox(actG, 0.046, 0.085, 0.048, 0, -0.015, 0, mats.whitePanel);
const qc = addCyl(actG, 0.008, 0.008, 0.004, 0, -0.018, 0.025, mats.qcGreen, 12);
qc.rotation.x = Math.PI / 2;
const barrel = addCyl(actG, 0.018, 0.018, 0.19, 0, 0.01, -0.11, mats.alu, 14);
barrel.rotation.x = Math.PI / 2;
const actuatorRod = addCyl(actG, 0.008, 0.008, 0.15, 0, 0.01, -0.21, mats.chrome, 12);
actuatorRod.rotation.x = Math.PI / 2;

// Clickable Front Emergency Stop Button
const estopG = new THREE.Group();
estopG.position.set(0.21, 0.226, 0.21);
machineRoot.add(estopG);
addCyl(estopG, 0.034, 0.034, 0.010, 0, 0.005, 0, mats.yellow, 20, 'estop');
addCyl(estopG, 0.012, 0.012, 0.028, 0, 0.018, 0, mats.darkMetal, 14, 'estop');
const eStopCap = addCyl(estopG, 0.024, 0.024, 0.020, 0, 0.032, 0, mats.redBtn, 20, 'estop');

// Clickable 6-Slot Smart Medicine Pickup Tray (2 Rows x 3 Cols)
const trayG = new THREE.Group();
trayG.position.set(-0.135, 0.226, 0.205);
machineRoot.add(trayG);
addBox(trayG, 0.29, 0.016, 0.185, 0, 0.008, 0, mats.trayBase);
addBox(trayG, 0.292, 0.008, 0.005, 0, 0.004, 0.093, mats.trayTrim);

const traySlots = [];
const trayColXs = [-0.092, 0, 0.092];
const trayRowZs = [-0.042, 0.042];
let sIdx = 0;
for (let r = 0; r < 2; r++) {
  for (let c = 0; c < 3; c++) {
    const slotId = ++sIdx;
    const sg = new THREE.Group();
    sg.position.set(trayColXs[c], 0.017, trayRowZs[r]);
    trayG.add(sg);
    const padMat = new THREE.MeshStandardMaterial({ color: 0x243d6b, roughness: 0.55 });
    addBox(sg, 0.072, 0.005, 0.066, 0, 0.002, 0, padMat, `slot:${slotId}`);
    const ledMat = new THREE.MeshStandardMaterial({ color: 0x293340, emissive: 0x000000, emissiveIntensity: 2.0 });
    addCyl(sg, 0.0055, 0.0055, 0.006, 0.025, 0.006, 0.023, ledMat, 12);

    const vialG = new THREE.Group();
    vialG.position.set(-0.004, 0.005, -0.002);
    sg.add(vialG);
    addCyl(vialG, 0.016, 0.016, 0.052, 0, 0.026, 0, mats.vialGlass, 14);
    addCyl(vialG, 0.0135, 0.0135, 0.032, 0, 0.018, 0, mats.vialFluid, 14);
    addCyl(vialG, 0.012, 0.012, 0.014, 0, 0.056, 0, mats.vialCap, 14);
    vialG.visible = false;

    traySlots.push({ id: slotId, padMat, ledMat, vialG, occupied: false });
  }
}

function setTraySlot(slotId, occupied) {
  const s = traySlots[slotId - 1];
  if (!s) return;
  s.occupied = occupied;
  s.vialG.visible = occupied;
  s.padMat.color.setHex(occupied ? 0x127a5c : 0x243d6b);
  s.ledMat.color.setHex(occupied ? 0x10eb8f : 0x293340);
  s.ledMat.emissive.setHex(occupied ? 0x10eb8f : 0x000000);
}

// Upright Controllable Red / Amber / Green Industrial Tower Light
const towerG = new THREE.Group();
towerG.position.set(0.355, 0.586, 0.03);
machineRoot.add(towerG);
addCyl(towerG, 0.026, 0.026, 0.010, 0, 0.005, 0, mats.darkMetal, 16, 'tower_cycle');
addCyl(towerG, 0.007, 0.007, 0.160, 0, 0.085, 0, mats.chrome, 14, 'tower_cycle');
addCyl(towerG, 0.024, 0.024, 0.050, 0, 0.185, 0, mats.whitePanel, 18, 'tower_cycle');

const towerMats = {
  green: new THREE.MeshStandardMaterial({ color: 0x0e471a, emissive: 0x19f259, emissiveIntensity: 2.4, roughness: 0.25 }),
  amber: new THREE.MeshStandardMaterial({ color: 0x5c3808, emissive: 0x000000, emissiveIntensity: 2.4, roughness: 0.25 }),
  red: new THREE.MeshStandardMaterial({ color: 0x520d0d, emissive: 0x000000, emissiveIntensity: 2.6, roughness: 0.25 }),
};
addCyl(towerG, 0.025, 0.025, 0.044, 0, 0.235, 0, towerMats.green, 20, 'tower_cycle');
addCyl(towerG, 0.0255, 0.0255, 0.005, 0, 0.258, 0, mats.darkMetal, 20);
addCyl(towerG, 0.025, 0.025, 0.044, 0, 0.282, 0, towerMats.amber, 20, 'tower_cycle');
addCyl(towerG, 0.0255, 0.0255, 0.005, 0, 0.305, 0, mats.darkMetal, 20);
addCyl(towerG, 0.025, 0.025, 0.044, 0, 0.329, 0, towerMats.red, 20, 'tower_cycle');
addCyl(towerG, 0.0245, 0.0245, 0.012, 0, 0.356, 0, mats.whitePanel, 20, 'tower_cycle');

const towerHalo = new THREE.PointLight(0x19f259, 0.9, 0.9);
towerHalo.position.set(0, 0.30, 0);
towerG.add(towerHalo);

// =========================================================================
// 3. Official myCobot 280 Pi + 6-Linkage Adaptive Gripper (Exact URDF!)
// =========================================================================
function posRosToThree(x, y, z) {
  return new THREE.Vector3(y, z, x);
}
function rpyRosToThree(r, p, y) {
  const hr = r * 0.5, hp = p * 0.5, hy = y * 0.5;
  const sr = Math.sin(hr), cr = Math.cos(hr);
  const sp = Math.sin(hp), cp = Math.cos(hp);
  const sy = Math.sin(hy), cy = Math.cos(hy);
  const qx = sr * cp * cy - cr * sp * sy;
  const qy = cr * sp * cy + sr * cp * sy;
  const qz = cr * cp * sy - sr * cp * cy;
  const qw = cr * cp * cy + sr * sp * sy;
  // Exact SO(3) mapping (+X_ros->+Z, +Y_ros->+X, +Z_ros->+Y) => (qy, qz, qx, qw)
  return new THREE.Quaternion(qy, qz, qx, qw).normalize();
}

const robotState = {
  targetAngles: [0, 0, 0, 0, 0, -129],
  currentAngles: [0, 0, 0, 0, 0, -129],
  targetGripper: 100,
  currentGripper: 100,
  joints: [],
  gripperJoints: [],
  carriedVial: null,
  ledMatrixMat: null,
};

async function buildOfficialMyCobot() {
  loadStatusEl.textContent = 'Downloading official myCobot 280 Pi 3D meshes (3.5 MB)…';
  const [manifestRes, binRes] = await Promise.all([
    fetch('/vr-assets/meshes/mycobot_pack.json'),
    fetch('/vr-assets/meshes/mycobot_pack.bin'),
  ]);
  const manifest = await manifestRes.json();
  const ab = await binRes.arrayBuffer();

  function makeGeo(name) {
    const e = manifest[name];
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(ab, e.posOffset, e.posBytes / 4);
    const norm = new Float32Array(ab, e.normOffset, e.normBytes / 4);
    const uv = new Float32Array(ab, e.uvOffset, e.uvBytes / 4);
    const idx = new Uint32Array(ab, e.idxOffset, e.idxBytes / 4);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    return geo;
  }

  const matBaseDark = new THREE.MeshStandardMaterial({ color: 0x292e36, metalness: 0.35, roughness: 0.52 });
  const matGripDark = new THREE.MeshStandardMaterial({ color: 0x2e333b, metalness: 0.25, roughness: 0.5 });
  const matGripWhite = new THREE.MeshStandardMaterial({ color: 0xebedf2, metalness: 0.08, roughness: 0.45 });
  const linkMats = [null];
  for (let i = 1; i <= 7; i++) {
    linkMats[i] = new THREE.MeshStandardMaterial({ map: loadTex(`joint${i}.png`), color: 0xf7f8fa, metalness: 0.08, roughness: 0.45 });
  }

  const robotRoot = new THREE.Group();
  // Recessed center-left blue bay (deck top Y = 0.0725m, G_base bottom = -0.030m -> Y = 0.1025m)
  robotRoot.position.set(-0.085, 0.1025, -0.16);
  machineRoot.add(robotRoot);

  function frame(parent, xyz, rpy) {
    const g = new THREE.Group();
    g.position.copy(posRosToThree(...xyz));
    g.quaternion.copy(rpyRosToThree(...rpy));
    parent.add(g);
    return g;
  }
  function attachMesh(parent, name, xyz, rpy, mat) {
    const holder = frame(parent, xyz, rpy);
    const mesh = new THREE.Mesh(makeGeo(name), mat);
    holder.add(mesh);
    return holder;
  }

  // Exact URDF chain from mycobot_280_pi_adaptive_gripper.urdf
  const linkGBase = frame(robotRoot, [0, 0, 0], [0, 0, 0]);
  attachMesh(linkGBase, 'G_base', [0, 0, -0.03], [0, 0, 1.5708], matBaseDark);

  const linkJ1 = frame(linkGBase, [0, 0, 0], [0, 0, 0]);
  attachMesh(linkJ1, 'joint1_pi', [0, 0, 0], [0, 0, 0], linkMats[1]);

  const j1 = frame(linkJ1, [0, 0, 0.13956], [0, 0, 0]);
  attachMesh(j1, 'joint2', [0, 0, -0.06096], [0, 0, -1.5708], linkMats[2]);

  const j2 = frame(j1, [0, 0, -0.001], [0, 1.5708, -1.5708]);
  attachMesh(j2, 'joint3', [0, 0, 0.03256], [0, -1.5708, 0], linkMats[3]);

  const j3 = frame(j2, [-0.1104, 0, 0], [0, 0, 0]);
  attachMesh(j3, 'joint4', [0, 0, 0.03056], [0, -1.5708, 0], linkMats[4]);

  const j4 = frame(j3, [-0.096, 0, 0.06462], [0, 0, -1.5708]);
  attachMesh(j4, 'joint5', [0, -0.001, -0.0345], [0, -1.5708, 1.5708], linkMats[5]);

  const j5 = frame(j4, [0, -0.07318, -0.001], [1.5708, -1.5708, 0]);
  attachMesh(j5, 'joint6', [0, 0, -0.038], [0, 0, 0], linkMats[6]);

  const j6 = frame(j5, [0, 0.0456, 0], [-1.5708, 0, 0]);
  attachMesh(j6, 'joint7', [0, 0, -0.012], [0, 0, 0], linkMats[7]);

  const gBase = frame(j6, [0, 0, 0.034], [1.579, 0, 0]);
  attachMesh(gBase, 'gripper_base', [0, 0, -0.012], [0, 0, 0], matGripWhite);

  const gl3 = frame(gBase, [-0.012, 0.005, 0], [0, 0, 0]);
  attachMesh(gl3, 'gripper_left3', [0.012, 0.0025, -0.012], [0, 0, 0], matGripDark);
  const gl2 = frame(gBase, [-0.005, 0.027, 0], [0, 0, 0]);
  attachMesh(gl2, 'gripper_left2', [0.005, -0.0195, -0.012], [0, 0, 0], matGripDark);
  const gl1 = frame(gl3, [-0.027, 0.016, 0], [0, 0, 0]);
  attachMesh(gl1, 'gripper_left1', [0.039, -0.0133, -0.012], [0, 0, 0], matGripWhite);

  const gr3 = frame(gBase, [0.012, 0.005, 0], [0, 0, 0]);
  attachMesh(gr3, 'gripper_right3', [-0.012, 0.0025, -0.012], [0, 0, 0], matGripDark);
  const gr2 = frame(gBase, [0.005, 0.027, 0], [0, 0, 0]);
  attachMesh(gr2, 'gripper_right2', [-0.005, -0.0195, -0.012], [0, 0, 0], matGripDark);
  const gr1 = frame(gr3, [0.027, 0.016, 0], [0, 0, 0]);
  attachMesh(gr1, 'gripper_right1', [-0.039, -0.0133, -0.012], [0, 0, 0], matGripWhite);

  // Glowing 5x5 Green LED Status Matrix on wrist (seen in recoc.mp4!)
  const ledMatrixMat = new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10ff70, emissiveIntensity: 1.6, roughness: 0.3 });
  addBox(j5, 0.024, 0.024, 0.004, 0, 0.002, -0.026, ledMatrixMat);
  robotState.ledMatrixMat = ledMatrixMat;

  // Carried Compounding Vial centered cleanly between Adaptive Gripper jaws!
  const carried = createCompoundVial(gBase);
  carried.group.position.copy(posRosToThree(0, 0.055, 0));
  carried.group.visible = false;
  robotState.carriedVial = carried;

  robotState.joints = [j1, j2, j3, j4, j5, j6].map(pivot => ({ pivot, zeroQ: pivot.quaternion.clone() }));
  robotState.gripperJoints = [
    { pivot: gl3, zeroQ: gl3.quaternion.clone(), mul: 1 },
    { pivot: gl2, zeroQ: gl2.quaternion.clone(), mul: 1 },
    { pivot: gl1, zeroQ: gl1.quaternion.clone(), mul: -1 },
    { pivot: gr3, zeroQ: gr3.quaternion.clone(), mul: -1 },
    { pivot: gr2, zeroQ: gr2.quaternion.clone(), mul: -1 },
    { pivot: gr1, zeroQ: gr1.quaternion.clone(), mul: 1 },
  ];
}

// =========================================================================
// 4. Interactive State & Full Autonomous Compounding Dilution Sequencer
// =========================================================================
const appState = {
  walkthroughScale: false,
  currentScale: 1.0,
  targetScale: 1.0,
  targetMachineY: 0.88,
  targetMachineZ: 0.0,
  towerMode: 'auto', // 'auto' | 'green' | 'amber_blink' | 'red_blink' | 'off'
  estopActive: false,
  roofOpen: false,
  liveSync: false,
  autoDilution: true, // Starts running autonomously right away so you see it work inside VR!
  eyeHeightOffset: 0,
};

// Exact URDF-solved smooth waypoints matching recoc.mp4 compounding dilution workflow
const AUTO_POSES = {
  HOME:            [  0.0,    0.0,   0.0,   0.0,   0.0, -129.0],
  PICKUP_APPROACH: [ 43.9,  -94.8,  97.1, 140.0, -23.4,  -37.7],
  PICKUP_GRIP:     [ 11.2, -111.1,  68.2, 140.0, -10.1,    7.6],
  PICKUP_LIFT:     [ 20.8,  -81.5,  57.5, 116.8, -11.0,   -1.2],
  TRANSIT_MID:     [ 75.4,  -66.4, 109.6,  52.7,  62.5,    9.5],
  NOZZLE_1_LIFT:   [101.4,  -90.3,  66.8,  95.2,  47.7,  -14.2],
  NOZZLE_1_FILL:   [ 95.8, -112.1,  71.7, 115.4,  54.0,   -4.2],
  NOZZLE_2_LIFT:   [113.5,  -91.1,  68.9, 111.9,  76.6,   -0.7],
  NOZZLE_2_FILL:   [100.2, -111.0,  67.8, 130.0,  97.4,    8.1],
  NOZZLE_3_LIFT:   [135.6,  -81.7,  37.2, 132.3,  79.3,   -4.5],
  NOZZLE_3_FILL:   [125.6,  -99.5,  34.2, 140.0,  99.5,  -14.2],
  MIX_HOLD:        [ 52.4,  -67.4,  94.0,  76.9,  76.9,   17.7],
  DELIVER_LIFT:    [ 21.0,  -86.9,  55.0, 107.9,  49.8,  -11.5],
  DELIVER_PLACE:   [ 19.0, -108.5,  59.6, 128.3,  49.0,   -1.4],
};

// Complete 21-step autonomous dilution cycle (~36 seconds per batch, repeats smoothly!)
const AUTO_TIMELINE = [
  { dur: 1.5, pose: 'HOME',            grip: 100, hold: false, pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 1/6 • NEW MEDICINE VIAL',   desc: 'Empty sterile vial ready on pickup shelf', accent: '#14b8a6', state: 'new_batch' },
  { dur: 1.8, pose: 'PICKUP_APPROACH', grip: 100, hold: false, pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 1/6 • APPROACHING VIAL',    desc: 'Aligning myCobot 280 Pi adaptive gripper', accent: '#f59e0b' },
  { dur: 1.3, pose: 'PICKUP_GRIP',     grip: 100, hold: false, pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 1/6 • ENGAGING VIAL',       desc: 'Positioning jaws around clear vial',       accent: '#f59e0b' },
  { dur: 0.9, pose: 'PICKUP_GRIP',     grip:  48, hold: true,  pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 1/6 • GRIPPING MEDICINE',   desc: 'Adaptive gripper locked on vial (50)',     accent: '#f59e0b' },
  { dur: 1.3, pose: 'PICKUP_LIFT',     grip:  48, hold: true,  pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 2/6 • MOVING TO NOZZLE 1',  desc: 'Lifting vial from preparation shelf',      accent: '#f59e0b' },
  { dur: 1.4, pose: 'TRANSIT_MID',     grip:  48, hold: true,  pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 2/6 • TRANSIT TO DILUTION', desc: 'Sweeping across compounding bay',          accent: '#f59e0b' },
  { dur: 1.3, pose: 'NOZZLE_1_LIFT',   grip:  48, hold: true,  pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 2/6 • ALIGNING NOZZLE 1',   desc: 'Positioning above Load Cell 1 (Front)',    accent: '#38bdf8' },
  { dur: 1.1, pose: 'NOZZLE_1_FILL',   grip:  48, hold: true,  pour: -1, fillFrom: 0.00, fillTo: 0.00, color: 0x38bdf8, title: 'STEP 2/6 • SEATING ON LC1',      desc: 'Seating vial under Nozzle 1',              accent: '#38bdf8' },
  { dur: 2.6, pose: 'NOZZLE_1_FILL',   grip:  48, hold: true,  pour:  0, fillFrom: 0.00, fillTo: 0.30, color: 0x38bdf8, title: 'STEP 2/6 • POURING REAGENT A',   desc: 'Pump 1 dispensing active dose (LC1)',      accent: '#38bdf8' },
  { dur: 1.1, pose: 'NOZZLE_1_LIFT',   grip:  48, hold: true,  pour: -1, fillFrom: 0.30, fillTo: 0.30, color: 0x38bdf8, title: 'STEP 3/6 • MOVING TO NOZZLE 2',  desc: 'Lifting vial to Nozzle 2 (Middle)',        accent: '#22d3ee' },
  { dur: 1.2, pose: 'NOZZLE_2_LIFT',   grip:  48, hold: true,  pour: -1, fillFrom: 0.30, fillTo: 0.30, color: 0x38bdf8, title: 'STEP 3/6 • ALIGNING NOZZLE 2',   desc: 'Positioning above Load Cell 2',            accent: '#22d3ee' },
  { dur: 1.0, pose: 'NOZZLE_2_FILL',   grip:  48, hold: true,  pour: -1, fillFrom: 0.30, fillTo: 0.30, color: 0x38bdf8, title: 'STEP 3/6 • SEATING ON LC2',      desc: 'Seating vial under Nozzle 2',              accent: '#22d3ee' },
  { dur: 2.6, pose: 'NOZZLE_2_FILL',   grip:  48, hold: true,  pour:  1, fillFrom: 0.30, fillTo: 0.60, color: 0x22d3ee, title: 'STEP 3/6 • POURING DILUENT B',   desc: 'Pump 2 dispensing sterile saline (LC2)',   accent: '#22d3ee' },
  { dur: 1.1, pose: 'NOZZLE_2_LIFT',   grip:  48, hold: true,  pour: -1, fillFrom: 0.60, fillTo: 0.60, color: 0x22d3ee, title: 'STEP 4/6 • MOVING TO NOZZLE 3',  desc: 'Lifting vial to Nozzle 3 (Back)',          accent: '#14b8a6' },
  { dur: 1.2, pose: 'NOZZLE_3_LIFT',   grip:  48, hold: true,  pour: -1, fillFrom: 0.60, fillTo: 0.60, color: 0x22d3ee, title: 'STEP 4/6 • ALIGNING NOZZLE 3',   desc: 'Positioning above Load Cell 3',            accent: '#14b8a6' },
  { dur: 1.0, pose: 'NOZZLE_3_FILL',   grip:  48, hold: true,  pour: -1, fillFrom: 0.60, fillTo: 0.60, color: 0x22d3ee, title: 'STEP 4/6 • SEATING ON LC3',      desc: 'Seating vial under Nozzle 3',              accent: '#14b8a6' },
  { dur: 2.6, pose: 'NOZZLE_3_FILL',   grip:  48, hold: true,  pour:  2, fillFrom: 0.60, fillTo: 0.85, color: 0x10b981, title: 'STEP 4/6 • POURING BUFFER C',    desc: 'Pump 3 completing dilution ratio (LC3)',   accent: '#10b981' },
  { dur: 1.4, pose: 'MIX_HOLD',        grip:  48, hold: true,  pour: -1, fillFrom: 0.85, fillTo: 0.85, color: 0x10b981, title: 'STEP 5/6 • PREPARING MIX',       desc: 'Raising vial to center mixing zone',       accent: '#06b6d4' },
  { dur: 4.4, pose: 'MIX_HOLD',        grip:  48, hold: true,  pour: -1, fillFrom: 0.85, fillTo: 0.85, color: 0x06b6d4, title: 'STEP 5/6 • MIXING / SWIRLING',   desc: 'Rocking J6 wrist to homogenize compound',  accent: '#06b6d4', mix: true },
  { dur: 1.5, pose: 'DELIVER_LIFT',    grip:  48, hold: true,  pour: -1, fillFrom: 0.85, fillTo: 0.85, color: 0x06b6d4, title: 'STEP 6/6 • MOVING TO TABLE',     desc: 'Carrying compounded medicine to tray',     accent: '#10b981' },
  { dur: 1.3, pose: 'DELIVER_PLACE',   grip:  48, hold: true,  pour: -1, fillFrom: 0.85, fillTo: 0.85, color: 0x06b6d4, title: 'STEP 6/6 • PLACING ON TABLE',    desc: 'Setting diluted vial onto pickup deck',    accent: '#10b981' },
  { dur: 1.0, pose: 'DELIVER_PLACE',   grip: 100, hold: false, pour: -1, fillFrom: 0.85, fillTo: 0.85, color: 0x06b6d4, title: 'STEP 6/6 • VIAL DELIVERED!',     desc: 'Releasing gripper • Slot LED ON',          accent: '#10b981', state: 'delivered' },
  { dur: 1.4, pose: 'DELIVER_LIFT',    grip: 100, hold: false, pour: -1, fillFrom: 0.85, fillTo: 0.85, color: 0x06b6d4, title: 'COMPLETE • MEDICINE READY',      desc: 'Retracting arm to safe standby',           accent: '#10b981', deliveredVisible: true },
  { dur: 2.2, pose: 'HOME',            grip: 100, hold: false, pour: -1, fillFrom: 0.85, fillTo: 0.85, color: 0x06b6d4, title: 'COMPLETE • READY FOR PICKUP',    desc: 'Diluted batch ready on delivery table',    accent: '#10b981', deliveredVisible: true },
];

const autoSeq = {
  stepIdx: 0,
  stepElapsed: 0,
  batchCount: 1,
  nextTraySlot: 1,
  deliveredThisBatch: false,
  isRunningPhase: false,
};

function updateAutoDilutionSequence(dt, now) {
  // Hide all pouring streams by default each frame
  for (const s of pourStreams) s.visible = false;

  if (!appState.autoDilution || appState.liveSync || appState.estopActive) {
    autoSeq.isRunningPhase = false;
    if (appState.estopActive) {
      drawStatusBanner('⛔ EMERGENCY STOP ACTIVE', 'All robot motion & pumps inhibited — click E-Stop to reset', 0, autoSeq.batchCount, '#ef4444');
    } else if (appState.liveSync) {
      drawStatusBanner('📡 LIVE PHYSICAL ROBOT SYNC', 'Mirroring myCobot 280 Pi telemetry from Dashboard', 0, autoSeq.batchCount, '#38bdf8');
    } else {
      drawStatusBanner('⏸ AUTONOMOUS DILUTION PAUSED', 'Press Grip button (Quest) or Spacebar to resume', 0, autoSeq.batchCount, '#94a3b8');
    }
    return;
  }

  const st = AUTO_TIMELINE[autoSeq.stepIdx];
  autoSeq.stepElapsed += dt;
  const p = THREE.MathUtils.clamp(autoSeq.stepElapsed / st.dur, 0, 1);

  // Trigger one-shot batch events
  if (st.state === 'new_batch' && autoSeq.deliveredThisBatch) {
    autoSeq.deliveredThisBatch = false;
    deliveredVial.group.visible = false;
  }
  if (st.state === 'delivered' && !autoSeq.deliveredThisBatch) {
    autoSeq.deliveredThisBatch = true;
    deliveredVial.group.visible = true;
    updateVialLiquid(deliveredVial, 0.85, 0x06b6d4);
    setTraySlot(autoSeq.nextTraySlot, true);
    autoSeq.nextTraySlot = (autoSeq.nextTraySlot % 6) + 1;
    if (autoSeq.nextTraySlot === 1) {
      // Once all 6 slots filled on previous wrap, clear slots cleanly on next round
      for (let k = 2; k <= 6; k++) setTraySlot(k, false);
    }
  }

  // Compute target joint angles (with lively J6 mixing oscillation during MIX_HOLD!)
  const basePose = AUTO_POSES[st.pose] || AUTO_POSES.HOME;
  const target = [...basePose];
  if (st.mix) {
    // Smooth back-and-forth wrist rocking just like moverobotarm.py & recoc.mp4!
    target[5] = basePose[5] + Math.sin(p * Math.PI * 8) * 44;
    target[4] = basePose[4] + Math.cos(p * Math.PI * 4) * 10;
  }
  robotState.targetAngles = target;
  robotState.targetGripper = st.grip;

  // Vial visibility handoff: Shelf -> Gripper -> Delivered Table
  const fill = THREE.MathUtils.lerp(st.fillFrom, st.fillTo, p);
  if (st.hold) {
    shelfVial.group.visible = false;
    if (robotState.carriedVial) {
      robotState.carriedVial.group.visible = true;
      updateVialLiquid(robotState.carriedVial, fill, st.color);
    }
  } else {
    if (robotState.carriedVial) robotState.carriedVial.group.visible = false;
    const isEndStage = st.state === 'delivered' || st.deliveredVisible;
    shelfVial.group.visible = !isEndStage;
    if (!isEndStage) updateVialLiquid(shelfVial, 0, 0x38bdf8);
    if (isEndStage) {
      deliveredVial.group.visible = true;
      updateVialLiquid(deliveredVial, 0.85, 0x06b6d4);
    }
  }

  // Animated liquid pouring stream from active nozzle!
  if (st.pour >= 0 && st.pour < pourStreams.length) {
    const stream = pourStreams[st.pour];
    stream.visible = true;
    const pulse = 0.85 + 0.25 * Math.sin(now * 28);
    stream.scale.set(pulse, 1, pulse);
  }

  autoSeq.isRunningPhase = !(st.deliveredVisible || st.state === 'new_batch');
  drawStatusBanner(st.title, st.desc, fill, autoSeq.batchCount, st.accent);

  // Advance timeline
  if (autoSeq.stepElapsed >= st.dur) {
    autoSeq.stepElapsed = 0;
    autoSeq.stepIdx++;
    if (autoSeq.stepIdx >= AUTO_TIMELINE.length) {
      autoSeq.stepIdx = 0;
      autoSeq.batchCount++;
    }
  }
}

function toggleAutoDilution() {
  appState.autoDilution = !appState.autoDilution;
  if (appState.autoDilution && appState.liveSync) {
    appState.liveSync = false;
    btnLiveSync.textContent = '📡 Live Sync: OFF';
    btnLiveSync.classList.remove('active');
  }
  btnAutoDilution.textContent = appState.autoDilution ? '▶ Auto Dilution: ON' : '⏸ Auto Dilution: OFF';
  btnAutoDilution.classList.toggle('active', appState.autoDilution);
}

function setScaleMode(walkthrough) {
  appState.walkthroughScale = walkthrough;
  appState.targetScale = walkthrough ? 2.40 : 1.0;
  appState.targetMachineY = walkthrough ? 0.0 : 0.88;
  appState.targetMachineZ = walkthrough ? -0.45 : 0.0;
  workbenchGroup.visible = !walkthrough;

  scaleBadgeEl.textContent = walkthrough ? '2.4× Walkthrough Scale' : '1:1 Real Lab Scale';
  btnToggleScale.classList.toggle('active', walkthrough);

  if (renderer.xr.isPresenting) {
    playerRig.position.set(0, appState.eyeHeightOffset, walkthrough ? 2.05 : 1.18);
    playerRig.rotation.set(0, 0, 0);
  } else {
    desktopCam.target.set(0, walkthrough ? 0.96 : 1.18, walkthrough ? -0.45 : 0);
    desktopCam.dist = walkthrough ? 3.55 : 1.55;
  }
}

function resetView() {
  appState.eyeHeightOffset = 0;
  playerRig.position.set(0, 0, appState.walkthroughScale ? 2.05 : 1.18);
  playerRig.rotation.set(0, 0, 0);
  desktopCam.yaw = -0.45;
  desktopCam.pitch = 0.28;
  desktopCam.dist = appState.walkthroughScale ? 3.55 : 1.55;
  desktopCam.target.set(0, appState.walkthroughScale ? 0.96 : 1.18, appState.walkthroughScale ? -0.45 : 0);
}

function cycleTowerLight() {
  const order = ['auto', 'green', 'amber_blink', 'red_blink', 'off'];
  const next = order[(order.indexOf(appState.towerMode) + 1) % order.length];
  appState.towerMode = next;
  btnTowerCycle.textContent = `🚦 Tower: ${next.replace('_', ' ').toUpperCase()}`;
}

function handleAction(actionId) {
  if (!actionId) return;
  if (actionId === 'vr_scale_toggle') {
    setScaleMode(!appState.walkthroughScale);
  } else if (actionId === 'estop') {
    appState.estopActive = !appState.estopActive;
    if (appState.liveSync && appState.estopActive) {
      fetch('/api/stop', { method: 'POST' }).catch(() => {});
    }
  } else if (actionId === 'tower_cycle') {
    cycleTowerLight();
  } else if (actionId.startsWith('slot:')) {
    const id = parseInt(actionId.slice(5), 10);
    if (id >= 1 && id <= 6) setTraySlot(id, !traySlots[id - 1].occupied);
  }
}

// Optional Live Telemetry Poll from Dashboard /api/status
setInterval(async () => {
  if (!appState.liveSync) return;
  try {
    const r = await fetch('/api/status');
    if (!r.ok) return;
    const d = await r.json();
    if (Array.isArray(d.angles) && d.angles.length === 6) robotState.targetAngles = d.angles;
    if (typeof d.gripper_value === 'number') robotState.targetGripper = d.gripper_value;
    if (Array.isArray(d.tray)) {
      d.tray.forEach(s => setTraySlot(s.id, s.status === 'READY'));
    }
    appState.roofOpen = d.roof_interlock === 'OPEN';
    appState.estopActive = !!d.estop_active || (d.delivery && d.delivery.status === 'ERROR');
    if (d.tower_light && d.tower_light !== 'auto') {
      appState.towerMode = d.tower_light;
    } else if (appState.estopActive || appState.roofOpen) {
      appState.towerMode = 'red_blink';
    } else if (d.delivery && d.delivery.running) {
      appState.towerMode = 'amber_blink';
    } else {
      appState.towerMode = 'green';
    }
  } catch (_) {}
}, 250);

// =========================================================================
// 5. Meta Quest 3 WebXR Controllers, Lasers & Thumbstick Locomotion
// =========================================================================
const raycaster = new THREE.Raycaster();
const tempMatrix = new THREE.Matrix4();
const controllers = [];

function buildXRController(index) {
  const ctrl = renderer.xr.getController(index);
  playerRig.add(ctrl);

  // Sleek controller handle + cyan laser beam
  const handle = addCyl(ctrl, 0.015, 0.015, 0.11, 0, -0.02, 0.03, mats.darkMetal, 12);
  handle.rotation.x = 1.2;
  addCyl(ctrl, 0.011, 0.011, 0.016, 0, 0.005, -0.025, mats.capTeal, 12);

  const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -4.5)]);
  const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 });
  const laser = new THREE.Line(lineGeo, lineMat);
  ctrl.add(laser);

  ctrl.userData = { laser, lineMat, hovered: null };
  ctrl.addEventListener('selectstart', () => {
    if (ctrl.userData.hovered) handleAction(ctrl.userData.hovered);
  });

  controllers.push(ctrl);
}
buildXRController(0);
buildXRController(1);

let snapTurnReady = true;
let prevScaleBtn = false;
let prevResetBtn = false;
let prevGripBtn = false;
const moveVec = new THREE.Vector3();
const headFwd = new THREE.Vector3();
const headRight = new THREE.Vector3();

function updateXRControllersAndLocomotion(dt) {
  const session = renderer.xr.getSession();
  if (!session) return;

  let leftStickX = 0, leftStickY = 0, rightStickX = 0, rightStickY = 0;
  let scalePressed = false, resetPressed = false, gripPressed = false;

  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp) continue;
    const axX = gp.axes.length >= 4 ? gp.axes[2] : (gp.axes[0] || 0);
    const axY = gp.axes.length >= 4 ? gp.axes[3] : (gp.axes[1] || 0);

    if (src.handedness === 'left') {
      leftStickX = axX;
      leftStickY = axY;
    } else if (src.handedness === 'right') {
      rightStickX = axX;
      rightStickY = axY;
    }

    // Quest Grip = buttons[1], A/X = buttons[4], B/Y = buttons[5]
    if (gp.buttons[1] && gp.buttons[1].pressed) gripPressed = true;
    if (gp.buttons[4] && gp.buttons[4].pressed) scalePressed = true;
    if (gp.buttons[5] && gp.buttons[5].pressed) resetPressed = true;
  }

  // Smooth Walking (Left Thumbstick)
  if (Math.hypot(leftStickX, leftStickY) > 0.14) {
    const xrCam = renderer.xr.getCamera();
    xrCam.getWorldDirection(headFwd);
    headFwd.y = 0;
    if (headFwd.lengthSq() > 0.001) headFwd.normalize();
    headRight.crossVectors(headFwd, new THREE.Vector3(0, 1, 0)).normalize();

    moveVec.set(0, 0, 0)
      .addScaledVector(headFwd, -leftStickY * 1.65 * dt)
      .addScaledVector(headRight, leftStickX * 1.65 * dt);

    playerRig.position.x = THREE.MathUtils.clamp(playerRig.position.x + moveVec.x, -4.6, 4.6);
    playerRig.position.z = THREE.MathUtils.clamp(playerRig.position.z + moveVec.z, -2.0, 5.0);
  }

  // 30° Comfort Snap Turn (Right Stick Left/Right)
  if (Math.abs(rightStickX) > 0.65) {
    if (snapTurnReady) {
      playerRig.rotation.y -= Math.sign(rightStickX) * (Math.PI / 6);
      snapTurnReady = false;
    }
  } else if (Math.abs(rightStickX) < 0.25) {
    snapTurnReady = true;
  }

  // Eye Height Adjustment (Right Stick Up/Down)
  if (Math.abs(rightStickY) > 0.35) {
    appState.eyeHeightOffset = THREE.MathUtils.clamp(appState.eyeHeightOffset - rightStickY * 0.75 * dt, -0.55, 0.75);
    playerRig.position.y = appState.eyeHeightOffset;
  }

  // Grip -> Play / Pause Autonomous Compounding Dilution
  if (gripPressed && !prevGripBtn) toggleAutoDilution();
  prevGripBtn = gripPressed;

  // A / X -> Toggle 1:1 <-> 2.4x Scale
  if (scalePressed && !prevScaleBtn) setScaleMode(!appState.walkthroughScale);
  prevScaleBtn = scalePressed;

  // B / Y -> Reset Position
  if (resetPressed && !prevResetBtn) resetView();
  prevResetBtn = resetPressed;

  // Laser Raycast Highlighting
  for (const ctrl of controllers) {
    tempMatrix.identity().extractRotation(ctrl.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMatrix);
    const hits = raycaster.intersectObjects(interactables, false);
    if (hits.length > 0 && hits[0].distance <= 4.5) {
      ctrl.userData.hovered = hits[0].object.userData.actionId;
      ctrl.userData.lineMat.color.setHex(0x10eb8f);
    } else {
      ctrl.userData.hovered = null;
      ctrl.userData.lineMat.color.setHex(0x38bdf8);
    }
  }
}

// =========================================================================
// 6. WebXR Button & Secure Context Check
// =========================================================================
let activeXRSession = null;

async function setupWebXRButton() {
  const isSecure = window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!isSecure) {
    const httpsUrl = `https://${location.hostname}:8443/vr`;
    httpsWarnEl.style.display = 'block';
    httpsWarnEl.innerHTML = `Meta Quest 3 WebXR requires HTTPS! Open <a href="${httpsUrl}">${httpsUrl}</a> on your Quest 3 Browser (tap Advanced → Proceed once).`;
    btnEnterVR.textContent = '🔒 Open HTTPS (:8443) for VR';
    btnEnterVR.onclick = () => { window.location.href = httpsUrl; };
    return;
  }

  if (navigator.xr && await navigator.xr.isSessionSupported('immersive-vr')) {
    btnEnterVR.disabled = false;
    btnEnterVR.textContent = '🥽 ENTER VR (META QUEST 3)';
    btnEnterVR.onclick = async () => {
      if (activeXRSession) {
        await activeXRSession.end();
        return;
      }
      try {
        const session = await navigator.xr.requestSession('immersive-vr', {
          optionalFeatures: ['local-floor', 'bounded-floor'],
        });
        activeXRSession = session;
        session.addEventListener('end', () => {
          activeXRSession = null;
          btnEnterVR.textContent = '🥽 ENTER VR (META QUEST 3)';
        });
        await renderer.xr.setSession(session);
        btnEnterVR.textContent = 'Exit VR';
      } catch (err) {
        alert('Could not start VR session: ' + err.message);
      }
    };
  } else {
    btnEnterVR.disabled = true;
    btnEnterVR.textContent = '💻 Desktop Preview Mode (Open this URL on Meta Quest 3 Browser for VR)';
  }
}

// =========================================================================
// 7. UI & Desktop Orbit / Keyboard Controls
// =========================================================================
btnAutoDilution.addEventListener('click', toggleAutoDilution);
btnToggleScale.addEventListener('click', () => setScaleMode(!appState.walkthroughScale));
btnResetPos.addEventListener('click', resetView);
btnTowerCycle.addEventListener('click', cycleTowerLight);
btnLiveSync.addEventListener('click', () => {
  appState.liveSync = !appState.liveSync;
  if (appState.liveSync && appState.autoDilution) {
    appState.autoDilution = false;
    btnAutoDilution.textContent = '⏸ Auto Dilution: OFF';
    btnAutoDilution.classList.remove('active');
  }
  btnLiveSync.textContent = `📡 Live Sync: ${appState.liveSync ? 'ON' : 'OFF'}`;
  btnLiveSync.classList.toggle('active', appState.liveSync);
});

const keys = {};
window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'Space') { e.preventDefault(); toggleAutoDilution(); }
  if (e.code === 'KeyV') setScaleMode(!appState.walkthroughScale);
  if (e.code === 'KeyR') resetView();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

renderer.domElement.addEventListener('pointerdown', (e) => {
  isPointerDown = true;
  prevPointer = { x: e.clientX, y: e.clientY };
});
window.addEventListener('pointerup', () => { isPointerDown = false; });
window.addEventListener('pointermove', (e) => {
  if (!isPointerDown || renderer.xr.isPresenting) return;
  desktopCam.yaw -= (e.clientX - prevPointer.x) * 0.006;
  desktopCam.pitch = THREE.MathUtils.clamp(desktopCam.pitch + (e.clientY - prevPointer.y) * 0.006, -0.35, 1.35);
  prevPointer = { x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('wheel', (e) => {
  if (renderer.xr.isPresenting) return;
  desktopCam.dist = THREE.MathUtils.clamp(desktopCam.dist + e.deltaY * 0.0018, 0.55, 5.2);
}, { passive: true });

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// =========================================================================
// 8. Main Animation Loop (90 FPS Ready for Quest 3 WebXR)
// =========================================================================
const yAxis = new THREE.Vector3(0, 1, 0);
const tmpQ = new THREE.Quaternion();
const clock = new THREE.Clock();

function animate() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const now = clock.elapsedTime;
  const smooth = 1 - Math.exp(-8 * dt);

  // Smooth scale & position transition (1:1 <-> 2.4x)
  appState.currentScale = THREE.MathUtils.lerp(appState.currentScale, appState.targetScale, smooth);
  machineRoot.scale.setScalar(appState.currentScale);
  machineRoot.position.y = THREE.MathUtils.lerp(machineRoot.position.y, appState.targetMachineY, smooth);
  machineRoot.position.z = THREE.MathUtils.lerp(machineRoot.position.z, appState.targetMachineZ, smooth);
  chamberLight.position.set(0, machineRoot.position.y + 0.50 * appState.currentScale, machineRoot.position.z - 0.12 * appState.currentScale);
  chamberLight.distance = 2.2 * appState.currentScale;

  // Update Autonomous Compounding Dilution Sequencer
  updateAutoDilutionSequence(dt, now);

  // Smooth myCobot 280 Pi URDF Joints + Adaptive Gripper
  const jointSpeed = 1 - Math.exp(-6.5 * dt);
  for (let i = 0; i < robotState.joints.length; i++) {
    robotState.currentAngles[i] = THREE.MathUtils.lerp(robotState.currentAngles[i], robotState.targetAngles[i], jointSpeed);
    const rad = THREE.MathUtils.degToRad(robotState.currentAngles[i]);
    tmpQ.setFromAxisAngle(yAxis, rad);
    robotState.joints[i].pivot.quaternion.copy(robotState.joints[i].zeroQ).multiply(tmpQ);
  }
  robotState.currentGripper = THREE.MathUtils.lerp(robotState.currentGripper, robotState.targetGripper, 1 - Math.exp(-10 * dt));
  const gripRad = THREE.MathUtils.lerp(-0.70, 0.14, THREE.MathUtils.clamp(robotState.currentGripper / 100, 0, 1));
  for (const g of robotState.gripperJoints) {
    tmpQ.setFromAxisAngle(yAxis, gripRad * g.mul);
    g.pivot.quaternion.copy(g.zeroQ).multiply(tmpQ);
  }

  // Wrist 5x5 LED matrix glow (green when active, red on E-Stop)
  if (robotState.ledMatrixMat) {
    const col = appState.estopActive ? 0xff241f : (autoSeq.isRunningPhase ? 0x10ff70 : 0x38bdf8);
    robotState.ledMatrixMat.color.setHex(col);
    robotState.ledMatrixMat.emissive.setHex(col);
  }

  // E-Stop & Linear Actuator animation
  eStopCap.position.y = THREE.MathUtils.lerp(eStopCap.position.y, appState.estopActive ? 0.021 : 0.032, smooth);
  actuatorRod.position.z = THREE.MathUtils.lerp(actuatorRod.position.z, appState.roofOpen ? -0.29 : -0.21, smooth);

  // Upright Tower Light emissive state (Auto follows compounding / E-Stop state!)
  const blink = Math.sin(now * Math.PI * 4.2) >= 0;
  let effectiveTower = appState.towerMode;
  if (effectiveTower === 'auto') {
    if (appState.estopActive || appState.roofOpen) effectiveTower = 'red_blink';
    else if (autoSeq.isRunningPhase) effectiveTower = 'amber_blink';
    else effectiveTower = 'green';
  }
  const gOn = effectiveTower === 'green';
  const aOn = effectiveTower === 'amber' || (effectiveTower === 'amber_blink' && blink);
  const rOn = effectiveTower === 'red' || (effectiveTower === 'red_blink' && blink);
  towerMats.green.emissive.setHex(gOn ? 0x19f259 : 0x000000);
  towerMats.amber.emissive.setHex(aOn ? 0xffa80d : 0x000000);
  towerMats.red.emissive.setHex(rOn ? 0xff241f : 0x000000);
  if (rOn) { towerHalo.color.setHex(0xff241f); towerHalo.intensity = 1.2; }
  else if (aOn) { towerHalo.color.setHex(0xffa80d); towerHalo.intensity = 1.0; }
  else if (gOn) { towerHalo.color.setHex(0x19f259); towerHalo.intensity = 0.9; }
  else { towerHalo.intensity = 0; }

  // Update either VR XR Controllers or Desktop Preview Camera
  if (renderer.xr.isPresenting) {
    updateXRControllersAndLocomotion(dt);
  } else {
    const moveStep = 1.6 * dt;
    if (keys['KeyW']) desktopCam.dist = Math.max(0.55, desktopCam.dist - moveStep);
    if (keys['KeyS']) desktopCam.dist = Math.min(5.2, desktopCam.dist + moveStep);
    if (keys['KeyA']) desktopCam.yaw += 1.2 * dt;
    if (keys['KeyD']) desktopCam.yaw -= 1.2 * dt;

    playerRig.position.set(0, 0, 0);
    playerRig.rotation.set(0, 0, 0);
    const cx = desktopCam.target.x + Math.sin(desktopCam.yaw) * Math.cos(desktopCam.pitch) * desktopCam.dist;
    const cy = desktopCam.target.y + Math.sin(desktopCam.pitch) * desktopCam.dist;
    const cz = desktopCam.target.z + Math.cos(desktopCam.yaw) * Math.cos(desktopCam.pitch) * desktopCam.dist;
    camera.position.set(cx, cy, cz);
    camera.lookAt(desktopCam.target);
  }

  renderer.render(scene, camera);
}

// --- Boot ---
(async function boot() {
  try {
    await buildOfficialMyCobot();
    await setupWebXRButton();
    loadingEl.style.display = 'none';
    renderer.setAnimationLoop(animate);
  } catch (err) {
    loadStatusEl.textContent = 'Error loading VR scene: ' + err.message;
    console.error(err);
  }
})();
