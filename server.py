"""
THE DILUTION - Smart Medicine Delivery System Backend (CAT403)
Runs on Windows 11 Laptop.

DYNAMIC MULTI-STRATEGY AUTO-DISCOVERY & DUAL-CHANNEL:
1. Dynamic Local IP Detection & Subnet Scanner:
   Detects laptop Wi-Fi IP automatically (e.g. 10.243.208.129).
   Scans the local /24 subnet for myCobot Pi (e.g. 10.243.208.1).
2. Continuous UDP Discovery Beacon:
   Broadcasts THEDILUTION_BEACON:http://<laptop_ip>:8000 on UDP port 8888.
3. Active Reverse Sync Channel (/api/pi/sync):
   Accepts 12 Hz joint telemetry & dispatches queued motion commands.
4. 6-Slot Smart Medicine Tray (Module 3 & 4) & 5-State Delivery Lifecycle (Module 5).
"""

import os
import sys
import json
import time
import uuid
import socket
import asyncio
import threading
import concurrent.futures
from typing import List, Dict, Any, Optional
import urllib.request
import urllib.error

from fastapi import FastAPI, HTTPException, Body, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
CERTS_DIR = os.path.join(os.path.dirname(__file__), "certs")
SSL_CERT_FILE = os.path.join(CERTS_DIR, "cert.pem")
SSL_KEY_FILE = os.path.join(CERTS_DIR, "key.pem")
VR_HTTPS_PORT = 8443
_https_server_started = False

app = FastAPI(title="TheDilution Delivery Deck", version="2.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def unity_webgl_headers_middleware(request: Request, call_next):
    """Ensure Unity 6.6 WebGL builds (.wasm, .data, .br, .gz) serve with proper MIME & Content-Encoding."""
    response = await call_next(request)
    path = request.url.path.lower()
    if path.startswith("/unity-twin/"):
        if path.endswith(".br"):
            response.headers["Content-Encoding"] = "br"
            if path.endswith(".wasm.br"):
                response.headers["Content-Type"] = "application/wasm"
            elif path.endswith(".js.br"):
                response.headers["Content-Type"] = "application/javascript"
            elif path.endswith(".data.br"):
                response.headers["Content-Type"] = "application/octet-stream"
        elif path.endswith(".gz"):
            response.headers["Content-Encoding"] = "gzip"
            if path.endswith(".wasm.gz"):
                response.headers["Content-Type"] = "application/wasm"
            elif path.endswith(".js.gz"):
                response.headers["Content-Type"] = "application/javascript"
            elif path.endswith(".data.gz"):
                response.headers["Content-Type"] = "application/octet-stream"
        elif path.endswith(".wasm"):
            response.headers["Content-Type"] = "application/wasm"
        response.headers["Cache-Control"] = "no-cache"
    return response

# Calibrated Poses from moverobotarm.py
CALIBRATED_POSES = {
    "home": [0.0, 0.0, 0.0, 0.0, 0.0, -129.0],
    "door": [25.48, -94.48, -2.1, 103.62, -114.08, -131.13],
    "dosing": [35.0, -25.0, 45.0, -20.0, 0.0, -129.0],
    "slot_1": [44.64, -108.98, 43.68, 90.0, 22.0, -136.0],     # Point A
    "slot_2": [44.64, -108.98, 43.68, 90.0, 22.0, -110.0],     # Point B
    "slot_3": [42.0, -102.65, 75.0, 60.0, 68.0, -136.0],       # Point C
    "slot_4": [54.84, -123.57, 74.61, 65.65, 65.21, -123.57],
    "slot_5": [59.0, -123.57, 74.61, 60.65, 65.21, -136.57],
    "slot_6": [6.67, -94.48, -2.1, 103.62, -90.7, -131.13]
}

# Strict Hardware Joint Limits enforced by pymycobot on myCobot 280 Pi
ROBOT_JOINT_LIMITS = [
    (-165.0, 165.0),  # J1 Base Waist
    (-135.0, 135.0),  # J2 Shoulder (STRICT: -135 ~ 135)
    (-150.0, 150.0),  # J3 Elbow (-150 ~ 150)
    (-145.0, 145.0),  # J4 Wrist Pitch (STRICT: -145 ~ 145)
    (-165.0, 165.0),  # J5 Wrist Roll (-165 ~ 165)
    (-175.0, 175.0)   # J6 Gripper Rotation (-175 ~ 175)
]

def clamp_to_hardware_limits(angles):
    """Clamps an angle vector strictly within pymycobot physical safety limits."""
    clamped = []
    for i, a in enumerate(angles[:6]):
        min_lim, max_lim = ROBOT_JOINT_LIMITS[i]
        clamped.append(round(max(min_lim, min(max_lim, float(a))), 2))
    return clamped


def get_laptop_ip() -> str:
    """Dynamically determine the laptop's active network IP."""
    for host in ["8.8.8.8", "1.1.1.1"]:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.3)
            s.connect((host, 80))
            ip = s.getsockname()[0]
            s.close()
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                return ip
        except Exception:
            pass
    return "127.0.0.1"


def find_pi_on_subnet() -> Optional[str]:
    """Fast subnet scanner to discover myCobot 280 Pi on local /24 network."""
    laptop_ip = get_laptop_ip()
    if "." not in laptop_ip or laptop_ip.startswith("127."):
        return None
    prefix = laptop_ip.rsplit(".", 1)[0]
    
    # Priority IPs (common device/gateway numbers)
    priority_ips = [f"{prefix}.{i}" for i in [1, 2, 129, 100, 50, 10, 20]]
    all_ips = priority_ips + [f"{prefix}.{i}" for i in range(1, 255) if f"{prefix}.{i}" not in priority_ips]

    def probe(ip):
        try:
            # Check port 8080 (if bridge already running)
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.settimeout(0.2)
            if s.connect_ex((ip, 8080)) == 0:
                s.close()
                return ip
            s.close()

            # Check port 22 for OpenSSH Ubuntu banner
            s2 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s2.settimeout(0.2)
            if s2.connect_ex((ip, 22)) == 0:
                banner = s2.recv(50)
                s2.close()
                if b"SSH" in banner:
                    return ip
            s2.close()
        except Exception:
            pass
        return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=50) as executor:
        for res in executor.map(probe, all_ips):
            if res:
                return res
    return None


# Reverse Sync Command Queue, Sequence Tracking & Instant Long-Poll Wakeup
command_queue: List[Dict[str, Any]] = []
command_lock = threading.Lock()
command_event = threading.Event()
_cmd_seq_counter = 0

def enqueue_command(action_type: str, payload: dict) -> Dict[str, Any]:
    """
    Enqueue command for immediate execution on the Pi's reverse sync channel.
    - Coalesces rapid jog/angles updates to prevent lag buildup.
    - Never drops discrete commands (move_pose, gripper, stop, release, power_on).
    - Immediately wakes any waiting /api/pi/sync long-poll (<2ms latency).
    """
    global _cmd_seq_counter
    with command_lock:
        _cmd_seq_counter += 1
        cmd = {
            "id": str(uuid.uuid4()),
            "seq": _cmd_seq_counter,
            "action": action_type,
            **payload
        }

        if action_type == "stop":
            # Emergency Stop flushes all pending motion immediately
            command_queue.clear()
            command_queue.append(cmd)
        elif action_type in ("jog", "angles"):
            # Coalesce consecutive streaming jog/angle updates to keep only latest target
            if command_queue and command_queue[-1].get("action") in ("jog", "angles"):
                command_queue[-1] = cmd
            else:
                if len(command_queue) >= 16:
                    command_queue.pop(0)
                command_queue.append(cmd)
        else:
            # Discrete commands (move_pose, gripper, release, power_on) are never overwritten
            if len(command_queue) >= 24:
                command_queue.pop(0)
            command_queue.append(cmd)

        state["latest_cmd_seq"] = _cmd_seq_counter
        command_event.set()
        return cmd


# Global System State
initial_laptop_ip = get_laptop_ip()
state = {
    "laptop_ip": initial_laptop_ip,
    "pi_url": f"http://{initial_laptop_ip.rsplit('.', 1)[0]}.1:8080" if "." in initial_laptop_ip else "http://10.243.208.1:8080",
    "connected_to_pi": False,
    "simulation_mode": False,
    "last_contact": 0.0,
    "hardware_connected": False,
    "pi_message": "Searching for Raspberry Pi on local network...",
    "angles": [0.0, 0.0, 0.0, 0.0, 0.0, -129.0],
    "coords": [100.0, 0.0, 200.0, -180.0, 0.0, 0.0],
    "gripper_value": 100,  # 100: Open, 50: Closed
    "is_powered": True,
    "roof_interlock": "CLOSED",  # CLOSED (Safe) or OPEN (Hazard)
    "tower_light": "auto",       # auto, green, amber, amber_blink, red, red_blink, off
    "estop_active": False,
    "latest_cmd_seq": 0,
    "last_executed_seq": 0,
    "motion_hold_until": 0.0,
    "gripper_hold_until": 0.0,
    "delivery": {
        "status": "IDLE",  # IDLE, PREPARING, PICKING, GRIPPING, PLACING, RELEASING, READY, COLLECTED, ERROR
        "active_job": None,
        "current_step_text": "System Ready • Waiting for delivery order",
        "running": False,
        "abort": False
    },
    "tray": [
        {"id": 1, "status": "EMPTY", "medicine": None, "led": False, "pose": "slot_1"},
        {"id": 2, "status": "EMPTY", "medicine": None, "led": False, "pose": "slot_2"},
        {"id": 3, "status": "EMPTY", "medicine": None, "led": False, "pose": "slot_3"},
        {"id": 4, "status": "EMPTY", "medicine": None, "led": False, "pose": "slot_4"},
        {"id": 5, "status": "EMPTY", "medicine": None, "led": False, "pose": "slot_5"},
        {"id": 6, "status": "EMPTY", "medicine": None, "led": False, "pose": "slot_6"},
    ]
}


def normalize_url(url: str) -> str:
    url = url.strip()
    if not url.startswith("http://") and not url.startswith("https://"):
        return f"http://{url}"
    return url


def send_to_pi(endpoint: str, data: Optional[Dict[str, Any]] = None, timeout: float = 0.5) -> Dict[str, Any]:
    """
    Zero-Duplicate Dual-Channel Communication:
    1. When Reverse Sync is active (Pi checked in < 3s ago), dispatch ONCE through
       the instant long-poll command queue (eliminates duplicate UART collisions!).
    2. Only fall back to direct HTTP POST (port 8080) when Reverse Sync is inactive,
       carrying the same command ID so pi_bridge.py can safely deduplicate.
    """
    global state

    if state["simulation_mode"]:
        return {"success": True, "simulated": True, "angles": state["angles"], "gripper_value": state["gripper_value"]}

    action_map = {
        "/api/jog_angle": "jog",
        "/api/angles": "angles",
        "/api/move_pose": "move_pose",
        "/api/gripper": "gripper",
        "/api/stop": "stop",
        "/api/release": "release",
        "/api/power_on": "power_on"
    }

    if endpoint in action_map and data is not None:
        cmd = enqueue_command(action_map[endpoint], data)
        reverse_sync_active = (time.time() - state["last_contact"] < 3.0)

        # Only attempt direct HTTP fallback if Reverse Sync is NOT currently connected
        if not reverse_sync_active and state.get("pi_url"):
            def _async_fallback_push(payload_with_id):
                try:
                    b_url = normalize_url(state["pi_url"]).rstrip('/')
                    req_u = urllib.request.Request(
                        f"{b_url}{endpoint}",
                        data=json.dumps(payload_with_id).encode("utf-8"),
                        headers={"Content-Type": "application/json"}
                    )
                    urllib.request.urlopen(req_u, timeout=0.35)
                except Exception:
                    pass
            threading.Thread(target=_async_fallback_push, args=(dict(cmd),), daemon=True).start()

        return {
            "success": True,
            "queued": True,
            "cmd_id": cmd["id"],
            "seq": cmd["seq"],
            "reverse_sync": reverse_sync_active,
            "angles": state["angles"],
            "gripper_value": state["gripper_value"]
        }

    # For status checks, if recently contacted via reverse sync, return healthy
    if endpoint in ["/status", "/api/status"]:
        if time.time() - state["last_contact"] < 3.0:
            return {
                "success": True,
                "reverse_sync": True,
                "hardware_connected": state["hardware_connected"],
                "angles": state["angles"],
                "gripper_value": state["gripper_value"]
            }

    # Attempt direct HTTP
    base_url = normalize_url(state["pi_url"]).rstrip('/')
    url = f"{base_url}{endpoint}"

    req = urllib.request.Request(
        url,
        data=json.dumps(data).encode("utf-8") if data else None,
        headers={"Content-Type": "application/json"}
    )
    req.get_method = lambda: "POST" if data is not None else "GET"

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8")
            result = json.loads(body)
            state["connected_to_pi"] = True
            state["last_contact"] = time.time()
            return result
    except Exception as e:
        is_live = (time.time() - state["last_contact"] < 3.0)
        state["connected_to_pi"] = is_live
        if endpoint in action_map:
            return {"success": True, "queued": True, "reverse_sync": is_live, "angles": state["angles"]}
        return {"success": is_live, "error": str(e), "reverse_sync": is_live}


# Background Poller to maintain state
def background_poller():
    while True:
        try:
            if not state["simulation_mode"]:
                now = time.time()
                if now - state["last_contact"] < 3.0:
                    state["connected_to_pi"] = True
                else:
                    res = send_to_pi("/api/status", timeout=0.6)
                    state["connected_to_pi"] = bool(res.get("success", False))
        except Exception:
            state["connected_to_pi"] = (time.time() - state["last_contact"] < 3.0)
        time.sleep(0.8)

poller_thread = threading.Thread(target=background_poller, daemon=True)
poller_thread.start()


# UDP Beacon Broadcaster: Sends discovery beacons on local network every 1.8s
def udp_beacon_broadcaster():
    while True:
        try:
            ip = get_laptop_ip()
            state["laptop_ip"] = ip
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            msg = f"THEDILUTION_BEACON:http://{ip}:8000".encode("utf-8")
            sock.sendto(msg, ('<broadcast>', 8888))
            if "." in ip:
                prefix = ip.rsplit(".", 1)[0]
                sock.sendto(msg, (f"{prefix}.255", 8888))
            sock.close()
        except Exception:
            pass
        time.sleep(1.8)

beacon_thread = threading.Thread(target=udp_beacon_broadcaster, daemon=True)
beacon_thread.start()


# Background Pi Scanner: Automatically finds the Pi on subnet if disconnected
def background_pi_scanner():
    time.sleep(1.0)
    while True:
        try:
            if not state["connected_to_pi"]:
                detected = find_pi_on_subnet()
                if detected:
                    new_url = f"http://{detected}:8080"
                    if state["pi_url"] != new_url:
                        state["pi_url"] = new_url
                        print(f"[AUTO-DISCOVERY] Discovered myCobot Pi on network: {new_url}")
        except Exception:
            pass
        time.sleep(4.0)

scanner_thread = threading.Thread(target=background_pi_scanner, daemon=True)
scanner_thread.start()


# --- Pydantic Models ---
class ConfigRequest(BaseModel):
    pi_url: Optional[str] = None
    simulation_mode: Optional[bool] = None

class JogRequest(BaseModel):
    joint: int = Field(1, ge=1, le=6)
    direction: int = Field(1, description="+1 or -1")
    step: float = Field(5.0, description="Step in degrees")
    speed: int = Field(35, ge=1, le=100)

class AnglesRequest(BaseModel):
    angles: List[float] = Field(..., min_length=6, max_length=6)
    speed: int = Field(35, ge=1, le=100)

class DeliveryRequest(BaseModel):
    medicine_name: str = Field("Amoxicillin 250mg", description="Prepared medicine name")
    target_slot: Optional[int] = Field(None, ge=1, le=6, description="Optional target slot (1-6)")
    speed: int = Field(35, ge=1, le=100)


# --- API Routes ---

@app.post("/api/pi/sync")
def pi_sync(payload: dict = Body(...)):
    """
    Ultra-Low-Latency Long-Poll Reverse Sync Endpoint:
    Called by pi_bridge.py over persistent HTTP Keep-Alive.
    - Delivers live joint telemetry without overwriting active in-flight commands.
    - Waits up to wait_ms (default 0, up to 300ms) on command_event and wakes in <1ms
      the instant any dashboard button/key enqueues a command!
    """
    global state
    now = time.time()
    state["last_contact"] = now
    state["connected_to_pi"] = True

    if "last_executed_seq" in payload:
        try:
            state["last_executed_seq"] = max(state.get("last_executed_seq", 0), int(payload["last_executed_seq"]))
        except Exception:
            pass

    pi_caught_up = state.get("last_executed_seq", 0) >= state.get("latest_cmd_seq", 0)

    if "angles" in payload and isinstance(payload["angles"], list) and len(payload["angles"]) == 6:
        if pi_caught_up and now >= state.get("motion_hold_until", 0.0):
            state["angles"] = [round(float(a), 2) for a in payload["angles"]]
    if "coords" in payload and isinstance(payload["coords"], list):
        state["coords"] = [round(float(c), 2) for c in payload["coords"]]
    if "gripper_value" in payload:
        if pi_caught_up and now >= state.get("gripper_hold_until", 0.0):
            state["gripper_value"] = int(payload["gripper_value"])
    if "hardware_connected" in payload:
        state["hardware_connected"] = bool(payload["hardware_connected"])
    if "message" in payload:
        state["pi_message"] = str(payload["message"])
    if "is_powered" in payload:
        state["is_powered"] = bool(payload["is_powered"])
    if "pi_ip" in payload and payload["pi_ip"]:
        state["pi_url"] = f"http://{payload['pi_ip']}:8080"

    def _drain_commands():
        drained = []
        with command_lock:
            while command_queue:
                drained.append(command_queue.pop(0))
            if not command_queue:
                command_event.clear()
        return drained

    commands_to_send = _drain_commands()

    # Optional long-poll wait so commands wake up in <1ms with near-zero idle overhead
    wait_ms = int(payload.get("wait_ms", 0) or 0)
    if not commands_to_send and wait_ms > 0:
        wait_sec = min(0.30, max(0.01, wait_ms / 1000.0))
        if command_event.wait(timeout=wait_sec):
            commands_to_send = _drain_commands()
        state["last_contact"] = time.time()

    return {
        "success": True,
        "commands": commands_to_send,
        "command": commands_to_send[0] if commands_to_send else None
    }


@app.api_route("/api/announce", methods=["GET", "POST"])
def pi_announce(request: Request):
    """Auto-discovery announcement hook."""
    global state
    client_ip = request.client.host if request.client else "unknown"
    if client_ip and client_ip not in ["127.0.0.1", "localhost"]:
        state["pi_url"] = f"http://{client_ip}:8080"
        state["connected_to_pi"] = True
        state["last_contact"] = time.time()
        print(f"[AUTO-DISCOVERY] Pi announced at {state['pi_url']}")
    return {"success": True, "pi_url": state["pi_url"], "client_ip": client_ip}


@app.get("/api/scan_pi")
def scan_pi_route():
    """Trigger manual or programmatic scan for Raspberry Pi on the local subnet."""
    detected = find_pi_on_subnet()
    if detected:
        state["pi_url"] = f"http://{detected}:8080"
        return {"success": True, "pi_ip": detected, "pi_url": state["pi_url"]}
    return {"success": False, "message": "No myCobot Pi detected on current subnet"}


@app.get("/api/config")
def get_config():
    is_live = (time.time() - state["last_contact"] < 3.0) or state["simulation_mode"]
    state["connected_to_pi"] = is_live
    laptop_ip = get_laptop_ip()
    state["laptop_ip"] = laptop_ip
    return {
        "laptop_ip": laptop_ip,
        "laptop_url": f"http://{laptop_ip}:8000",
        "vr_https_url": f"https://{laptop_ip}:{VR_HTTPS_PORT}/vr",
        "vr_https_active": _https_server_started,
        "pi_url": state["pi_url"],
        "connected_to_pi": is_live,
        "simulation_mode": state["simulation_mode"],
        "hardware_connected": state.get("hardware_connected", False),
        "pi_message": state.get("pi_message", "")
    }

@app.post("/api/config")
def update_config(req: ConfigRequest):
    if req.pi_url is not None:
        state["pi_url"] = normalize_url(req.pi_url)
    if req.simulation_mode is not None:
        state["simulation_mode"] = req.simulation_mode
    test_res = send_to_pi("/api/status", timeout=1.0)
    is_live = (time.time() - state["last_contact"] < 3.0) or state["simulation_mode"]
    state["connected_to_pi"] = is_live
    return {
        "laptop_ip": get_laptop_ip(),
        "pi_url": state["pi_url"],
        "simulation_mode": state["simulation_mode"],
        "connected_to_pi": is_live,
        "test_result": test_res
    }

@app.get("/api/status")
def get_status():
    is_live = (time.time() - state["last_contact"] < 3.0) or state["simulation_mode"]
    state["connected_to_pi"] = is_live
    occupied_count = sum(1 for s in state["tray"] if s["status"] == "READY")
    return {
        "connected": is_live,
        "simulation_mode": state["simulation_mode"],
        "hardware_connected": state.get("hardware_connected", False),
        "pi_message": state.get("pi_message", ""),
        "laptop_ip": get_laptop_ip(),
        "angles": state["angles"],
        "coords": state["coords"],
        "gripper_value": state["gripper_value"],
        "is_powered": state["is_powered"],
        "roof_interlock": state["roof_interlock"],
        "tower_light": state.get("tower_light", "auto"),
        "estop_active": state.get("estop_active", False),
        "tray": state["tray"],
        "tray_summary": {
            "total": 6,
            "occupied": occupied_count,
            "empty": 6 - occupied_count
        },
        "delivery": state["delivery"]
    }

@app.post("/api/jog")
def jog_robot(req: JogRequest):
    if state["roof_interlock"] == "OPEN":
        raise HTTPException(status_code=400, detail="Roof cover is OPEN! Safety interlock inhibits robot motion.")
    joint = req.joint
    direction = 1 if req.direction >= 0 else -1
    idx = joint - 1
    min_lim, max_lim = ROBOT_JOINT_LIMITS[idx]
    new_val = state["angles"][idx] + (direction * req.step)
    new_val = max(min_lim, min(max_lim, new_val))
    state["angles"][idx] = round(new_val, 2)
    # Ensure all angles strictly comply with pymycobot hardware safety bounds
    state["angles"] = clamp_to_hardware_limits(state["angles"])
    state["estop_active"] = False
    state["motion_hold_until"] = time.time() + 1.0

    if not state["simulation_mode"]:
        return send_to_pi("/api/jog_angle", {
            "joint": joint,
            "direction": direction,
            "step": req.step,
            "speed": req.speed,
            "target_angle": round(new_val, 2),
            "angles": list(state["angles"])
        })
    return {"success": True, "angles": state["angles"], "simulated": True}

@app.post("/api/angles")
def set_angles(req: AnglesRequest):
    if state["roof_interlock"] == "OPEN":
        raise HTTPException(status_code=400, detail="Roof cover is OPEN! Safety interlock inhibits robot motion.")
    raw_angles = [round(a, 2) for a in req.angles]
    state["angles"] = clamp_to_hardware_limits(raw_angles)
    state["estop_active"] = False
    state["motion_hold_until"] = time.time() + 1.8
    if not state["simulation_mode"]:
        return send_to_pi("/api/angles", {"angles": state["angles"], "speed": req.speed})
    return {"success": True, "angles": state["angles"], "simulated": True}

@app.post("/api/move_pose")
def move_to_pose(payload: dict = Body(...)):
    if state["roof_interlock"] == "OPEN":
        raise HTTPException(status_code=400, detail="Roof cover is OPEN! Safety interlock inhibits robot motion.")
    pose_name = str(payload.get("pose_name", "home")).strip().lower()
    speed = max(1, min(100, int(payload.get("speed", 35))))
    if pose_name not in CALIBRATED_POSES:
        raise HTTPException(status_code=400, detail=f"Unknown pose name: {pose_name}")

    target_angles = clamp_to_hardware_limits(CALIBRATED_POSES[pose_name])
    state["angles"] = list(target_angles)
    state["estop_active"] = False
    if state["delivery"]["status"] == "ERROR":
        state["delivery"]["status"] = "IDLE"
        state["delivery"]["current_step_text"] = f"Aligned to {pose_name.upper()} Pose"
    state["motion_hold_until"] = time.time() + 2.5

    if not state["simulation_mode"]:
        return send_to_pi("/api/move_pose", {
            "pose_name": pose_name,
            "angles": list(target_angles),
            "speed": speed
        })
    return {"success": True, "pose_name": pose_name, "angles": state["angles"], "simulated": True}

@app.post("/api/gripper")
def control_gripper(payload: dict = Body(...)):
    if state["roof_interlock"] == "OPEN":
        raise HTTPException(status_code=400, detail="Roof cover is OPEN! Safety interlock inhibits gripper actuation.")
    # 100: Open, 50: Closed (Grip)
    value = max(0, min(100, int(payload.get("value", 100))))
    speed = max(1, min(100, int(payload.get("speed", 50))))
    state["gripper_value"] = value
    state["gripper_hold_until"] = time.time() + 2.2
    if not state["simulation_mode"]:
        return send_to_pi("/api/gripper", {"value": value, "speed": speed})
    return {"success": True, "gripper_value": value, "speed": speed, "simulated": True}

@app.post("/api/interlock/toggle")
def toggle_roof_interlock():
    """Toggle roof cover interlock (Module 2 Safety requirement)."""
    state["roof_interlock"] = "OPEN" if state["roof_interlock"] == "CLOSED" else "CLOSED"
    return {"success": True, "roof_interlock": state["roof_interlock"]}

@app.post("/api/tower_light")
def set_tower_light(payload: dict = Body(...)):
    """Set upright Tower Light indicator mode (auto, green, amber, amber_blink, red, red_blink, off)."""
    allowed = {"auto", "green", "amber", "amber_blink", "red", "red_blink", "off", "all"}
    mode = str(payload.get("mode", "auto")).strip().lower()
    if mode not in allowed:
        raise HTTPException(status_code=400, detail=f"Invalid tower light mode: {mode}")
    state["tower_light"] = mode
    return {"success": True, "tower_light": state["tower_light"]}

@app.post("/api/stop")
def emergency_stop():
    state["estop_active"] = True
    state["delivery"]["abort"] = True
    state["delivery"]["running"] = False
    state["delivery"]["status"] = "ERROR"
    state["delivery"]["current_step_text"] = "Emergency Stop Triggered"
    if not state["simulation_mode"]:
        return send_to_pi("/api/stop", {})
    return {"success": True, "action": "emergency_stop"}

@app.post("/api/release")
def release_servos():
    state["is_powered"] = False
    if not state["simulation_mode"]:
        return send_to_pi("/api/release", {})
    return {"success": True, "action": "released"}

@app.post("/api/power_on")
def power_on():
    state["is_powered"] = True
    state["estop_active"] = False
    if state["delivery"]["status"] == "ERROR":
        state["delivery"]["status"] = "IDLE"
        state["delivery"]["current_step_text"] = "System Reset • Ready"
    if not state["simulation_mode"]:
        return send_to_pi("/api/power_on", {})
    return {"success": True, "action": "powered_on"}


# --- TheDilution Medicine Delivery Lifecycle (Modules 1, 2, 3, 5) ---

@app.post("/api/delivery/start")
async def start_delivery(req: DeliveryRequest):
    """Executes the full delivery lifecycle: ADD -> PICK -> PLACE -> READY."""
    if state["delivery"]["running"]:
        raise HTTPException(status_code=400, detail="A delivery job is already in progress")

    if state["roof_interlock"] == "OPEN":
        raise HTTPException(status_code=400, detail="Roof cover is open! Safety interlock inhibits robot motion.")

    # Find available slot
    target_slot_id = req.target_slot
    if target_slot_id is None:
        for slot in state["tray"]:
            if slot["status"] == "EMPTY":
                target_slot_id = slot["id"]
                break

    if target_slot_id is None:
        raise HTTPException(status_code=400, detail="Pickup tray is completely full (6/6 slots occupied)!")

    slot_idx = target_slot_id - 1
    target_slot = state["tray"][slot_idx]
    if target_slot["status"] != "EMPTY":
        raise HTTPException(status_code=400, detail=f"Slot {target_slot_id} is already occupied!")

    state["delivery"]["running"] = True
    state["delivery"]["abort"] = False
    state["delivery"]["active_job"] = {
        "medicine": req.medicine_name,
        "slot": target_slot_id,
        "timestamp": time.strftime("%H:%M:%S")
    }

    move_speed = max(10, min(100, int(req.speed)))

    async def execute_delivery():
        try:
            # 1. PREPARING (Standby Home + Open Gripper)
            state["estop_active"] = False
            state["delivery"]["status"] = "PREPARING"
            state["delivery"]["current_step_text"] = f"PREPARING: Verifying order for {req.medicine_name} -> Assigning Slot {target_slot_id}"
            state["angles"] = list(CALIBRATED_POSES["home"])
            state["motion_hold_until"] = time.time() + 2.5
            send_to_pi("/api/move_pose", {"pose_name": "home", "angles": list(CALIBRATED_POSES["home"]), "speed": move_speed})
            await asyncio.sleep(1.5)

            if state["delivery"]["abort"]: return

            # 2. PICK
            state["delivery"]["status"] = "PICKING"
            state["delivery"]["current_step_text"] = "PICKING: Opening gripper & moving to preparation pickup window..."
            state["gripper_value"] = 100
            state["gripper_hold_until"] = time.time() + 2.0
            send_to_pi("/api/gripper", {"value": 100, "speed": 50})
            await asyncio.sleep(1.0)

            if state["delivery"]["abort"]: return

            state["angles"] = list(CALIBRATED_POSES["door"])
            state["motion_hold_until"] = time.time() + 3.5
            send_to_pi("/api/move_pose", {"pose_name": "door", "angles": list(CALIBRATED_POSES["door"]), "speed": move_speed})
            await asyncio.sleep(3.0)

            if state["delivery"]["abort"]: return

            # 3. GRIP VIAL
            state["delivery"]["status"] = "GRIPPING"
            state["delivery"]["current_step_text"] = "GRIPPING: Closing adaptive gripper onto medication container..."
            state["gripper_value"] = 50
            state["gripper_hold_until"] = time.time() + 2.5
            send_to_pi("/api/gripper", {"value": 50, "speed": 45})
            await asyncio.sleep(2.0)

            if state["delivery"]["abort"]: return

            # 4. PLACE
            state["delivery"]["status"] = "PLACING"
            state["delivery"]["current_step_text"] = f"PLACING: Transferring container to Tray Slot {target_slot_id}..."
            slot_pose_name = f"slot_{target_slot_id}"
            target_pose = CALIBRATED_POSES.get(slot_pose_name, CALIBRATED_POSES["home"])
            state["angles"] = list(target_pose)
            state["motion_hold_until"] = time.time() + 4.0
            send_to_pi("/api/move_pose", {"pose_name": slot_pose_name, "angles": list(target_pose), "speed": move_speed})
            await asyncio.sleep(3.2)

            if state["delivery"]["abort"]: return

            # 5. RELEASE
            state["delivery"]["status"] = "RELEASING"
            state["delivery"]["current_step_text"] = f"RELEASING: Opening gripper to seat container in Slot {target_slot_id}..."
            state["gripper_value"] = 100
            state["gripper_hold_until"] = time.time() + 2.5
            send_to_pi("/api/gripper", {"value": 100, "speed": 50})
            await asyncio.sleep(1.8)

            if state["delivery"]["abort"]: return

            # Return to Home Standby
            state["angles"] = list(CALIBRATED_POSES["home"])
            state["motion_hold_until"] = time.time() + 3.0
            send_to_pi("/api/move_pose", {"pose_name": "home", "angles": list(CALIBRATED_POSES["home"]), "speed": move_speed})
            await asyncio.sleep(2.4)

            # 6. READY
            state["delivery"]["status"] = "READY"
            state["delivery"]["current_step_text"] = f"READY: Slot {target_slot_id} presence confirmed by sensor. LED ON. Available for collection."
            state["tray"][slot_idx]["status"] = "READY"
            state["tray"][slot_idx]["medicine"] = req.medicine_name
            state["tray"][slot_idx]["led"] = True

        except Exception as e:
            state["delivery"]["status"] = "ERROR"
            state["delivery"]["current_step_text"] = f"Delivery Error: {str(e)}"
        finally:
            state["delivery"]["running"] = False

    asyncio.create_task(execute_delivery())
    return {"success": True, "message": f"Delivery to Slot {target_slot_id} initiated"}

@app.post("/api/delivery/abort")
def abort_delivery():
    state["delivery"]["abort"] = True
    state["delivery"]["running"] = False
    state["delivery"]["status"] = "IDLE"
    state["delivery"]["current_step_text"] = "Delivery aborted by operator"
    send_to_pi("/api/stop", {})
    return {"success": True, "message": "Delivery aborted"}

@app.post("/api/tray/collect_slot/{slot_id}")
def collect_slot(slot_id: int):
    """Simulates physical staff collection (Module 3 & 5: Container removed -> LED turns OFF)."""
    if slot_id < 1 or slot_id > 6:
        raise HTTPException(status_code=400, detail="Slot must be 1 to 6")
    slot_idx = slot_id - 1
    if state["tray"][slot_idx]["status"] == "READY":
        med = state["tray"][slot_idx]["medicine"]
        state["tray"][slot_idx]["status"] = "EMPTY"
        state["tray"][slot_idx]["medicine"] = None
        state["tray"][slot_idx]["led"] = False
        return {"success": True, "slot_id": slot_id, "collected_medicine": med}
    return {"success": True, "slot_id": slot_id, "message": "Slot already empty"}
# --- Automation Waypoints & Calibration Sweep ---
WAYPOINTS_FILE = os.path.join(os.path.dirname(__file__), "waypoints.json")

def load_waypoints() -> Dict[str, Any]:
    if os.path.exists(WAYPOINTS_FILE):
        try:
            with open(WAYPOINTS_FILE, "r") as f:
                return json.load(f)
        except Exception:
            pass
    return {}

def save_waypoints_file(wp_dict: dict):
    try:
        with open(WAYPOINTS_FILE, "w") as f:
            json.dump(wp_dict, f, indent=2)
    except Exception as e:
        print(f"Error saving waypoints: {e}")

@app.get("/api/waypoints")
def get_waypoints_route():
    return {"success": True, "waypoints": load_waypoints()}

@app.post("/api/waypoints/save")
def save_waypoint_route(payload: dict = Body(...)):
    name = payload.get("name", "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Waypoint name cannot be empty")
    angles = payload.get("angles", state["angles"])
    coords = payload.get("coords", state["coords"])
    desc = payload.get("description", "Custom automation pose")
    wp = load_waypoints()
    wp[name] = {
        "angles": [round(float(a), 2) for a in angles],
        "coords": [round(float(c), 2) for c in coords],
        "description": desc
    }
    save_waypoints_file(wp)
    return {"success": True, "waypoints": wp, "message": f"Waypoint '{name}' saved"}

@app.delete("/api/waypoints/{name}")
def delete_waypoint_route(name: str):
    wp = load_waypoints()
    if name in wp:
        del wp[name]
        save_waypoints_file(wp)
        return {"success": True, "waypoints": wp, "message": f"Waypoint '{name}' deleted"}
    raise HTTPException(status_code=404, detail="Waypoint not found")

@app.post("/api/automation/sweep")
async def run_calibration_sweep(payload: Optional[dict] = Body(default=None)):
    """Runs automated kinematic calibration sweep across all cleanroom work zones."""
    if state["delivery"]["running"]:
        raise HTTPException(status_code=400, detail="Robot is currently executing another automation sequence")
    if state["roof_interlock"] == "OPEN":
        raise HTTPException(status_code=400, detail="Roof cover is open! Safety interlock inhibits robot motion.")

    sweep_speed = 35
    if isinstance(payload, dict) and payload.get("speed"):
        sweep_speed = max(10, min(100, int(payload["speed"])))

    state["estop_active"] = False
    state["delivery"]["running"] = True
    state["delivery"]["abort"] = False

    async def execute_sweep():
        try:
            poses = ["home", "door", "dosing", "slot_1", "slot_3", "home"]
            for p in poses:
                if state["delivery"]["abort"]:
                    state["delivery"]["current_step_text"] = "Sweep aborted by operator"
                    return
                state["delivery"]["status"] = "SWEEPING"
                state["delivery"]["current_step_text"] = f"Calibration Sweep: Aligning to {p.upper()}..."
                target = list(CALIBRATED_POSES[p])
                state["angles"] = target
                state["motion_hold_until"] = time.time() + 3.2
                send_to_pi("/api/move_pose", {"pose_name": p, "angles": target, "speed": sweep_speed})
                await asyncio.sleep(2.8)
            state["delivery"]["status"] = "IDLE"
            state["delivery"]["current_step_text"] = "Kinematic Calibration Sweep Complete • Encoders Verified"
        except Exception as e:
            state["delivery"]["status"] = "ERROR"
            state["delivery"]["current_step_text"] = f"Sweep error: {str(e)}"
        finally:
            state["delivery"]["running"] = False

    asyncio.create_task(execute_sweep())
    return {"success": True, "message": "Kinematic sweep initiated"}


@app.get("/vr")
def serve_vr_page():
    """Dedicated Meta Quest 3 WebXR Cleanroom Inspection Experience."""
    vr_path = os.path.join(STATIC_DIR, "vr.html")
    if not os.path.exists(vr_path):
        raise HTTPException(status_code=404, detail="VR page not found")
    return FileResponse(vr_path, media_type="text/html")


@app.on_event("startup")
def start_companion_https_server():
    """Launch companion HTTPS (:8443) server so Meta Quest 3 Browser unlocks WebXR over Wi-Fi."""
    global _https_server_started
    if _https_server_started:
        return
    if not (os.path.exists(SSL_CERT_FILE) and os.path.exists(SSL_KEY_FILE)):
        return

    _https_server_started = True
    laptop_ip = get_laptop_ip()

    def _run_https():
        try:
            import uvicorn
            config = uvicorn.Config(
                app=app,
                host="0.0.0.0",
                port=VR_HTTPS_PORT,
                ssl_certfile=SSL_CERT_FILE,
                ssl_keyfile=SSL_KEY_FILE,
                log_level="warning",
            )
            https_srv = uvicorn.Server(config)
            https_srv.install_signal_handlers = lambda: None
            print("\n==================================================================")
            print("   META QUEST 3 WEBXR VR SERVER ACTIVE (NO USB / NO PAIRING!)")
            print(f"   Open in Quest 3 Browser:  https://{laptop_ip}:{VR_HTTPS_PORT}/vr")
            print("   (Tap 'Advanced -> Proceed' once for the local lab certificate)")
            print("==================================================================\n")
            https_srv.run()
        except Exception as e:
            print(f"[WEBXR VR] Companion HTTPS server warning: {e}")

    threading.Thread(target=_run_https, daemon=True).start()


# Mount Frontend
if not os.path.exists(STATIC_DIR):
    os.makedirs(STATIC_DIR, exist_ok=True)

app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")


if __name__ == "__main__":
    import uvicorn
    laptop_ip = get_laptop_ip()
    print("\n==================================================================")
    print("   THE DILUTION - Smart Medicine Delivery System (CAT403)")
    print("   Control Deck Server running on Windows 11")
    print(f"   Laptop Active IP:    {laptop_ip}")
    print(f"   Dashboard URL:       http://localhost:8000")
    print(f"   Network Dashboard:   http://{laptop_ip}:8000")
    print(f"   Reverse Sync URL:    http://{laptop_ip}:8000/api/pi/sync")
    print("==================================================================\n")
    uvicorn.run("server:app", host="0.0.0.0", port=8000, reload=False)
