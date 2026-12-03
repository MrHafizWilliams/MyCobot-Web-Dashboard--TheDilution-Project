#!/usr/bin/env python3
"""
THE DILUTION - Smart Medicine Delivery System (CAT403)
myCobot 280 Pi High-Speed Serial Bridge Daemon (Account: er)
Runs directly on the Raspberry Pi inside the robot arm base.

HIGH-EFFICIENCY ARCHITECTURE (v3.0):
1. Single-Owner Serial Worker Thread (/dev/ttyAMA0 @ 1,000,000 baud):
   - Zero UART contention: network I/O never blocks serial commands, and telemetry
     polling never collides with motion or gripper packets.
   - Smart command coalescing: rapid teleoperation jogs coalesce to the newest
     target (zero lag buildup), while discrete commands (Standby/Home, calibrated
     poses, Open/Grip container, E-Stop, Torque Lock/Release) are NEVER dropped.
   - Clean initialization: power_on(), focus_all_servos(), set_fresh_mode(1), and
     set_gripper_mode(0) run ONCE at startup (not spammed before every command!).
   - Command deduplication prevents duplicate execution across channels.
2. Persistent HTTP Keep-Alive + Sub-5ms Long-Poll Reverse Sync:
   - Reuses a single persistent TCP socket to the laptop dashboard (/api/pi/sync)
     over LAN Wi-Fi, Tailscale VPN, or HTTPS tunnel.
   - Server wakes the long-poll in <1ms on any button click or keypress while
     keeping idle CPU & Wi-Fi overhead near zero.
3. Multi-Strategy Auto-Discovery Engine:
   - Strategy A: CLI --laptop override (recommended for Tailscale / different Wi-Fi).
   - Strategy B: UDP Beacon Receiver (port 8888) + Cached last-known URL.
   - Strategy C: High-speed parallel /24 subnet scanner for port 8000.
4. Non-Blocking Local HTTP Server (Port 8080):
   - Instant <1ms cached /api/status responses & direct command intake.
"""

import os
import sys
import ssl
import json
import time
import socket
import argparse
import threading
import subprocess
import http.client
import urllib.parse
import urllib.request
import urllib.error
import concurrent.futures
from collections import deque
from http.server import HTTPServer, BaseHTTPRequestHandler
from socketserver import ThreadingMixIn

DEFAULT_PORT = 8080
DEFAULT_SERIAL = "/dev/ttyAMA0"
DEFAULT_BAUD = 1000000
MIN_UART_SPACING_SEC = 0.030  # 30ms half-duplex Atom bus spacing
GRIPPER_PRE_SPACING_SEC = 0.050  # 50ms quiet window before gripper bus packet

# Thread-safe Robot & Serial Queue State
robot_lock = threading.Lock()
robot_instance = None
last_motion_command_time = 0.0
last_uart_write_time = 0.0
last_executed_seq = 0
gripper_mode_ready = False

serial_queue_lock = threading.Lock()
serial_queue = deque()
serial_wakeup = threading.Event()
executed_cmd_ids = deque(maxlen=256)
executed_cmd_set = set()

hardware_status = {
    "connected": False,
    "platform": "TheDilution Smart Medicine Delivery",
    "arm": "Elephant Robotics myCobot 280 Pi",
    "port_used": None,
    "baud_used": None,
    "library": None,
    "message": "Initializing hardware connection...",
    "angles": [0.0, 0.0, 0.0, 0.0, 0.0, -129.0],
    "coords": [100.0, 0.0, 200.0, -180.0, 0.0, 0.0],
    "gripper_value": 100,  # 100: Open, 50: Closed (Grip)
    "pump": 0,
    "is_powered": True,
    "local_ip": "127.0.0.1",
    "laptop_url": None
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

# Calibrated Joint Angles from TheDilution moverobotarm.py & CAT403 System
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


def clamp_to_hardware_limits(angles):
    """Clamps an angle vector strictly within pymycobot physical safety limits."""
    clamped = []
    for i, a in enumerate(angles[:6]):
        min_lim, max_lim = ROBOT_JOINT_LIMITS[i]
        clamped.append(round(max(min_lim, min(max_lim, float(a))), 2))
    return clamped


def detect_local_ip():
    """Accurately determine the Pi's active Wi-Fi or Tailscale IPv4 address."""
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
    try:
        out = subprocess.check_output(["hostname", "-I"], timeout=1.0).decode().strip()
        for ip in out.split():
            if "." in ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                return ip
    except Exception:
        pass
    return "127.0.0.1"


CACHE_FILE = os.path.expanduser("~/.thedilution_laptop_url")


def load_cached_laptop_url():
    try:
        if os.path.exists(CACHE_FILE):
            with open(CACHE_FILE, "r") as f:
                url = f.read().strip()
                if url.startswith("http"):
                    return url
    except Exception:
        pass
    return None


def save_cached_laptop_url(url):
    try:
        with open(CACHE_FILE, "w") as f:
            f.write(url.strip())
    except Exception:
        pass


def verify_laptop_url(url, timeout=0.5):
    """Verify if a candidate URL hosts TheDilution FastAPI Dashboard."""
    try:
        test_url = f"{url.rstrip('/')}/api/status"
        req = urllib.request.Request(test_url)
        ctx = ssl._create_unverified_context() if test_url.startswith("https://") else None
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if "tray" in data or "angles" in data:
                return url.rstrip("/")
    except Exception:
        pass
    return None


def listen_for_udp_beacon(timeout=2.5):
    """Listen on UDP port 8888 for the laptop dashboard discovery beacon."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        except Exception:
            pass
        sock.bind(("", 8888))
        sock.settimeout(timeout)
        start = time.time()
        while time.time() - start < timeout:
            try:
                data, _addr = sock.recvfrom(1024)
                msg = data.decode("utf-8", errors="ignore").strip()
                if msg.startswith("THEDILUTION_BEACON:"):
                    found_url = msg.split("THEDILUTION_BEACON:", 1)[1].strip()
                    if found_url.startswith("http"):
                        sock.close()
                        return found_url
            except socket.timeout:
                break
        sock.close()
    except Exception:
        pass
    return None


def discover_laptop(local_ip):
    """
    Multi-strategy Zero-Config Auto-Discovery:
    1. Check cached last-known laptop URL.
    2. Listen for UDP Broadcast Beacon on port 8888.
    3. Parallel fast sweep of all 254 hosts on the local /24 subnet for port 8000.
    """
    cached = load_cached_laptop_url()
    if cached:
        verified = verify_laptop_url(cached, timeout=0.45)
        if verified:
            print(f"[TheDilution Auto-Discovery] Verified cached laptop URL: {verified}")
            return verified

    beacon_url = listen_for_udp_beacon(timeout=2.2)
    if beacon_url:
        verified = verify_laptop_url(beacon_url, timeout=0.6)
        if verified:
            print(f"[TheDilution Auto-Discovery] Found Laptop via UDP Beacon: {verified}")
            save_cached_laptop_url(verified)
            return verified

    if "." in local_ip and not local_ip.startswith("127."):
        prefix = local_ip.rsplit(".", 1)[0]
        print(f"[TheDilution Auto-Discovery] Scanning subnet {prefix}.1-254 for Dashboard (port 8000)...")

        priority_ips = [f"{prefix}.{i}" for i in [129, 234, 248, 100, 101, 2, 10, 50, 1]]
        all_ips = priority_ips + [
            f"{prefix}.{i}" for i in range(1, 255)
            if f"{prefix}.{i}" not in priority_ips and f"{prefix}.{i}" != local_ip
        ]

        def probe_ip(ip):
            try:
                return verify_laptop_url(f"http://{ip}:8000", timeout=0.25)
            except Exception:
                return None

        with concurrent.futures.ThreadPoolExecutor(max_workers=50) as executor:
            futures = [executor.submit(probe_ip, ip) for ip in all_ips]
            for fut in concurrent.futures.as_completed(futures):
                res = fut.result()
                if res:
                    print(f"[TheDilution Auto-Discovery] Found Laptop Dashboard on Subnet Sweep: {res}")
                    save_cached_laptop_url(res)
                    return res

    return None


def try_open_firewall(port=8080):
    """Best-effort attempt to open port 8080 without requiring user input."""
    for cmd in [
        ["sudo", "-n", "ufw", "allow", str(port)],
        ["sudo", "-n", "iptables", "-I", "INPUT", "-p", "tcp", "--dport", str(port), "-j", "ACCEPT"]
    ]:
        try:
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=1.0)
        except Exception:
            pass


def find_pymycobot_class():
    """Import MyCobot dynamically from pymycobot."""
    global hardware_status
    candidates = [
        ("pymycobot.mycobot", "MyCobot"),
        ("pymycobot", "MyCobot"),
        ("pymycobot", "MyCobot280"),
        ("pymycobot.mycobot280", "MyCobot280"),
    ]
    for mod_name, cls_name in candidates:
        try:
            mod = __import__(mod_name, fromlist=[cls_name])
            cls = getattr(mod, cls_name)
            hardware_status["library"] = f"{mod_name}.{cls_name}"
            return cls
        except Exception:
            continue
    return None


def _pace_uart(min_gap=MIN_UART_SPACING_SEC):
    """Ensure clean spacing between half-duplex UART packets on /dev/ttyAMA0."""
    global last_uart_write_time
    elapsed = time.time() - last_uart_write_time
    if elapsed < min_gap:
        time.sleep(min_gap - elapsed)
    last_uart_write_time = time.time()


def _init_gripper_transparent_mode(dev):
    """Put myCobot 280 Adaptive Electric Gripper into transparent control mode (0)."""
    global gripper_mode_ready
    if hasattr(dev, "set_gripper_mode"):
        try:
            _pace_uart(0.05)
            dev.set_gripper_mode(0)
            time.sleep(0.15)
            gripper_mode_ready = True
        except Exception as e:
            print(f"[TheDilution Pi Bridge] set_gripper_mode(0) notice: {e}")


def _ensure_servos_energized(dev, force=False):
    """
    Energize servos cleanly with proper Atom settle timing.
    Called ONLY on startup, explicit power_on, or after release/power-off —
    NEVER spammed before every single move/gripper packet!
    """
    global hardware_status
    need_power = force or (not hardware_status.get("is_powered", True))
    if not need_power and hasattr(dev, "is_power_on"):
        try:
            pwr = dev.is_power_on()
            if pwr == 0:
                need_power = True
        except Exception:
            pass

    if need_power:
        try:
            if hasattr(dev, "power_on"):
                _pace_uart(0.05)
                dev.power_on()
                time.sleep(0.25)
            if hasattr(dev, "focus_all_servos"):
                _pace_uart(0.05)
                dev.focus_all_servos()
                time.sleep(0.15)
            hardware_status["is_powered"] = True
            print("[TheDilution Pi Bridge] Servos energized & torque locked.")
        except Exception as e:
            print(f"[TheDilution Pi Bridge] Servo power-on warning: {e}")


def hardware_connection_supervisor():
    """
    Continuous background monitor that connects and keeps the myCobot hardware live.
    Initializes power_on, focus_all_servos, set_fresh_mode(1), and set_gripper_mode(0)
    cleanly ONCE on connection so every motion and gripper command works immediately.
    """
    global robot_instance, hardware_status
    print("[TheDilution Pi Bridge] Hardware connection supervisor started.")

    cls = find_pymycobot_class()
    if not cls:
        msg = "pymycobot not found. Run on Pi: pip install pymycobot"
        print(f"[TheDilution Pi Bridge] {msg}")
        hardware_status["message"] = msg
        return

    ports_to_try = [
        (DEFAULT_SERIAL, DEFAULT_BAUD),   # /dev/ttyAMA0 @ 1,000,000 baud (Primary myCobot 280 Pi UART)
        ("/dev/ttyAMA0", 115200),
        ("/dev/ttyUSB0", 115200),
        ("/dev/ttyS0", 1000000)
    ]

    while True:
        if not robot_instance or not hardware_status["connected"]:
            for port, baud in ports_to_try:
                if not os.path.exists(port):
                    continue

                try:
                    with robot_lock:
                        dev = cls(port, baud)
                        time.sleep(0.20)

                        if hasattr(dev, "power_on"):
                            try:
                                dev.power_on()
                                time.sleep(0.25)
                            except Exception:
                                pass

                        if hasattr(dev, "focus_all_servos"):
                            try:
                                dev.focus_all_servos()
                                time.sleep(0.15)
                            except Exception:
                                pass

                        if hasattr(dev, "set_fresh_mode"):
                            try:
                                dev.set_fresh_mode(1)
                                time.sleep(0.05)
                            except Exception:
                                pass

                        _init_gripper_transparent_mode(dev)

                        if hasattr(dev, "set_color"):
                            try:
                                dev.set_color(0, 150, 50)
                            except Exception:
                                pass

                        # Read initial angles gently
                        angles_res = []
                        def query_angles():
                            try:
                                a = dev.get_angles()
                                if a and isinstance(a, list) and len(a) == 6:
                                    angles_res.extend(a)
                            except Exception:
                                pass

                        t = threading.Thread(target=query_angles, daemon=True)
                        t.start()
                        t.join(timeout=0.7)

                        robot_instance = dev
                        hardware_status["connected"] = True
                        hardware_status["is_powered"] = True
                        hardware_status["port_used"] = port
                        hardware_status["baud_used"] = baud

                        if angles_res:
                            hardware_status["angles"] = [round(float(a), 2) for a in angles_res]
                            hardware_status["message"] = f"Connected to {port} @ {baud} baud. Arm & Gripper Ready."
                            print(f"[TheDilution Pi Bridge] SUCCESS: myCobot 280 Pi connected on {port} @ {baud} baud! Angles: {hardware_status['angles']}")
                        else:
                            hardware_status["message"] = f"Serial port {port} active @ {baud} baud. Arm commands enabled."
                            print(f"[TheDilution Pi Bridge] Port {port} active @ {baud} baud. Arm control ready.")
                        break
                except Exception as e:
                    print(f"[TheDilution Pi Bridge] Port {port}@{baud} init skipped: {e}")

        time.sleep(2.5)


def enqueue_serial_command(cmd):
    """
    Thread-safe, deduplicated intake for commands arriving from either Reverse Sync
    or Local HTTP port 8080. Immediately wakes the dedicated serial worker (<0.1ms).
    """
    if not isinstance(cmd, dict):
        return
    cmd_id = cmd.get("id")
    action = cmd.get("action") or cmd.get("type", "")

    with serial_queue_lock:
        # Strict deduplication so a command can NEVER execute twice on the UART
        if cmd_id:
            if cmd_id in executed_cmd_set:
                return
            if len(executed_cmd_ids) == executed_cmd_ids.maxlen:
                old = executed_cmd_ids.popleft()
                executed_cmd_set.discard(old)
            executed_cmd_ids.append(cmd_id)
            executed_cmd_set.add(cmd_id)

        if action == "stop":
            # Emergency Stop preempts everything immediately
            serial_queue.clear()
            serial_queue.append(cmd)
        elif action in ("jog", "jog_angle", "angles"):
            # Coalesce rapid jogs if the tail is also a jog/angles command
            if serial_queue and (serial_queue[-1].get("action") in ("jog", "jog_angle", "angles")):
                serial_queue[-1] = cmd
            else:
                serial_queue.append(cmd)
        else:
            # Discrete commands (move_pose, gripper, release, power_on) are NEVER dropped
            serial_queue.append(cmd)

        serial_wakeup.set()


def _execute_serial_command(cmd):
    """Runs strictly on the single-owner serial_command_worker thread."""
    global robot_instance, hardware_status, last_motion_command_time, last_executed_seq

    action = cmd.get("action") or cmd.get("type", "")
    seq = cmd.get("seq")

    if not robot_instance:
        print(f"[TheDilution Pi Bridge] Cannot execute '{action}': Robot hardware not connected yet.")
        if seq:
            last_executed_seq = max(last_executed_seq, int(seq))
        return

    with robot_lock:
        if action == "stop":
            last_motion_command_time = time.time()
            try:
                _pace_uart(0.01)
                robot_instance.stop()
                print("[TheDilution Pi Bridge] >>> EMERGENCY STOP EXECUTED")
            except Exception as e:
                print(f"[TheDilution Pi Bridge] Stop error: {e}")

        elif action == "release":
            last_motion_command_time = time.time()
            try:
                _pace_uart(0.03)
                robot_instance.release_all_servos()
                hardware_status["is_powered"] = False
                print("[TheDilution Pi Bridge] >>> Servos RELEASED (Free Mode)")
            except Exception as e:
                print(f"[TheDilution Pi Bridge] Release error: {e}")

        elif action == "power_on":
            last_motion_command_time = time.time()
            _ensure_servos_energized(robot_instance, force=True)
            _init_gripper_transparent_mode(robot_instance)

        elif action in ("jog", "jog_angle"):
            last_motion_command_time = time.time()
            _ensure_servos_energized(robot_instance, force=False)

            joint = int(cmd.get("joint", 1))
            speed = max(1, min(100, int(cmd.get("speed", 40))))
            idx = max(0, min(5, joint - 1))

            if "angles" in cmd and isinstance(cmd["angles"], list) and len(cmd["angles"]) == 6:
                target_vec = [float(a) for a in cmd["angles"]]
            else:
                target_vec = list(hardware_status["angles"])
                if "target_angle" in cmd:
                    target_vec[idx] = float(cmd["target_angle"])
                else:
                    direction = int(cmd.get("direction", 1))
                    step = float(cmd.get("step", 5.0))
                    target_vec[idx] = target_vec[idx] + (direction * step)

            safe_angles = clamp_to_hardware_limits(target_vec)
            hardware_status["angles"] = safe_angles

            moved = False
            try:
                _pace_uart(MIN_UART_SPACING_SEC)
                robot_instance.send_angles(safe_angles, speed)
                moved = True
            except Exception as e1:
                print(f"[TheDilution Pi Bridge] Jog send_angles fallback ({e1})")

            if not moved and hasattr(robot_instance, "send_angle"):
                try:
                    _pace_uart(MIN_UART_SPACING_SEC)
                    robot_instance.send_angle(joint, safe_angles[idx], speed)
                    moved = True
                except Exception as e2:
                    err_msg = f"Jog error J{joint}: {e2}"
                    hardware_status["message"] = err_msg
                    print(f"[TheDilution Pi Bridge] {err_msg}")

            print(f"[TheDilution Pi Bridge] >>> Jog J{joint} -> {safe_angles[idx]}° @ {speed}% | {safe_angles}")

        elif action == "angles":
            last_motion_command_time = time.time()
            _ensure_servos_energized(robot_instance, force=False)

            speed = max(1, min(100, int(cmd.get("speed", 35))))
            safe_angles = clamp_to_hardware_limits(cmd.get("angles", hardware_status["angles"]))
            hardware_status["angles"] = safe_angles
            try:
                _pace_uart(MIN_UART_SPACING_SEC)
                robot_instance.send_angles(safe_angles, speed)
                print(f"[TheDilution Pi Bridge] >>> Send Angles: {safe_angles} @ {speed}%")
            except Exception as e:
                err_msg = f"send_angles error: {e}"
                hardware_status["message"] = err_msg
                print(f"[TheDilution Pi Bridge] {err_msg}")

        elif action == "move_pose":
            last_motion_command_time = time.time()
            _ensure_servos_energized(robot_instance, force=False)

            pose_name = str(cmd.get("pose_name", "home")).strip().lower()
            speed = max(1, min(100, int(cmd.get("speed", 35))))

            if "angles" in cmd and isinstance(cmd["angles"], list) and len(cmd["angles"]) == 6:
                raw_target = cmd["angles"]
            elif pose_name in CALIBRATED_POSES:
                raw_target = CALIBRATED_POSES[pose_name]
            else:
                print(f"[TheDilution Pi Bridge] Unknown pose '{pose_name}'")
                raw_target = None

            if raw_target is not None:
                safe_target = clamp_to_hardware_limits(raw_target)
                hardware_status["angles"] = safe_target
                try:
                    _pace_uart(MIN_UART_SPACING_SEC)
                    robot_instance.send_angles(safe_target, speed)
                    print(f"[TheDilution Pi Bridge] >>> Move Pose '{pose_name.upper()}': {safe_target} @ {speed}%")
                except Exception as e:
                    err_msg = f"move_pose '{pose_name}' error: {e}"
                    hardware_status["message"] = err_msg
                    print(f"[TheDilution Pi Bridge] {err_msg}")

        elif action == "gripper":
            last_motion_command_time = time.time()
            _ensure_servos_energized(robot_instance, force=False)

            val = max(0, min(100, int(cmd.get("value", 100))))
            speed = max(1, min(100, int(cmd.get("speed", 50))))
            hardware_status["gripper_value"] = val

            if not gripper_mode_ready:
                _init_gripper_transparent_mode(robot_instance)

            ok = False
            try:
                _pace_uart(GRIPPER_PRE_SPACING_SEC)
                if hasattr(robot_instance, "set_gripper_value"):
                    robot_instance.set_gripper_value(val, speed)
                    ok = True
            except Exception as e1:
                print(f"[TheDilution Pi Bridge] set_gripper_value retry after mode reset ({e1})")
                _init_gripper_transparent_mode(robot_instance)
                try:
                    _pace_uart(GRIPPER_PRE_SPACING_SEC)
                    robot_instance.set_gripper_value(val, speed)
                    ok = True
                except Exception as e2:
                    print(f"[TheDilution Pi Bridge] set_gripper_value failed ({e2}), trying set_gripper_state fallback...")

            if not ok and hasattr(robot_instance, "set_gripper_state"):
                try:
                    # pymycobot convention: 0 = OPEN, 1 = CLOSE
                    state_flag = 0 if val >= 75 else 1
                    _pace_uart(GRIPPER_PRE_SPACING_SEC)
                    robot_instance.set_gripper_state(state_flag, speed)
                    ok = True
                except Exception as e3:
                    print(f"[TheDilution Pi Bridge] Gripper state fallback error: {e3}")

            label = "OPEN" if val >= 75 else "GRIP"
            print(f"[TheDilution Pi Bridge] >>> Gripper {label} (value={val}, speed={speed}%) | ok={ok}")

    if seq:
        last_executed_seq = max(last_executed_seq, int(seq))


def serial_command_worker():
    """
    Single-owner serial bus manager:
    - Drains incoming commands with zero contention and sub-millisecond wakeup.
    - Reads physical joint encoders & coordinates ONLY when arm is resting
      (>1.5s after last motion) so serial traffic never stalls commands!
    """
    global robot_instance, hardware_status
    last_angle_poll = 0.0
    last_coord_poll = 0.0

    print("[TheDilution Pi Bridge] Single-owner high-speed serial worker active.")

    while True:
        cmd = None
        with serial_queue_lock:
            if serial_queue:
                cmd = serial_queue.popleft()
            else:
                serial_wakeup.clear()

        if cmd is not None:
            _execute_serial_command(cmd)
            continue

        # Idle telemetry sync: poll physical encoders only when arm is idle
        now = time.time()
        if hardware_status["connected"] and robot_instance and (now - last_motion_command_time > 1.5):
            if now - last_angle_poll >= 0.45:
                with robot_lock:
                    try:
                        read_a = robot_instance.get_angles()
                        if read_a and isinstance(read_a, list) and len(read_a) == 6:
                            hardware_status["angles"] = [round(float(a), 2) for a in read_a]
                    except Exception:
                        pass
                last_angle_poll = time.time()

            if now - last_coord_poll >= 1.80:
                with robot_lock:
                    try:
                        read_c = robot_instance.get_coords()
                        if read_c and isinstance(read_c, list) and len(read_c) == 6:
                            hardware_status["coords"] = [round(float(c), 2) for c in read_c]
                    except Exception:
                        pass
                last_coord_poll = time.time()

        # Sleep up to 50ms, waking IMMEDIATELY (<0.1ms) on any queued command
        serial_wakeup.wait(timeout=0.05)


class KeepAliveSyncClient:
    """Persistent HTTP/HTTPS Keep-Alive client eliminating per-request TCP handshake latency."""

    def __init__(self, base_url):
        self.base_url = base_url.rstrip("/")
        parsed = urllib.parse.urlparse(self.base_url)
        self.scheme = parsed.scheme or "http"
        self.host = parsed.hostname
        self.port = parsed.port or (443 if self.scheme == "https" else 80)
        self.base_path = parsed.path.rstrip("/")
        self.conn = None

    def _connect(self):
        self.close()
        if self.scheme == "https":
            ctx = ssl._create_unverified_context()
            self.conn = http.client.HTTPSConnection(self.host, self.port, timeout=1.8, context=ctx)
        else:
            self.conn = http.client.HTTPConnection(self.host, self.port, timeout=1.8)

    def post_json(self, path, payload_dict):
        body = json.dumps(payload_dict).encode("utf-8")
        full_path = f"{self.base_path}{path}"
        headers = {
            "Content-Type": "application/json",
            "Connection": "keep-alive",
            "Content-Length": str(len(body))
        }
        for attempt in range(2):
            try:
                if self.conn is None:
                    self._connect()
                self.conn.request("POST", full_path, body=body, headers=headers)
                resp = self.conn.getresponse()
                raw = resp.read().decode("utf-8")
                if resp.status != 200:
                    raise RuntimeError(f"HTTP {resp.status}")
                return json.loads(raw)
            except Exception:
                self.close()
                if attempt == 1:
                    raise

    def close(self):
        if self.conn is not None:
            try:
                self.conn.close()
            except Exception:
                pass
            self.conn = None


def reverse_sync_worker(initial_laptop_url, manual_override=False):
    """
    Persistent Keep-Alive Long-Poll Sync Worker:
    - Uses wait_ms=200 long-poll so commands execute in <5ms while cutting idle HTTP traffic by 85%.
    - Automatically reconnects and re-discovers if the laptop IP changes (unless --laptop was specified).
    """
    global hardware_status, last_executed_seq
    laptop_url = initial_laptop_url
    hardware_status["laptop_url"] = laptop_url

    client = KeepAliveSyncClient(laptop_url) if laptop_url else None
    consecutive_success = 0
    consecutive_errors = 0

    while True:
        if not laptop_url or (consecutive_errors >= 5 and not manual_override):
            if client:
                client.close()
                client = None
            print("[TheDilution Auto-Discovery] Searching for laptop dashboard...")
            discovered = discover_laptop(hardware_status["local_ip"])
            if discovered:
                laptop_url = discovered
                hardware_status["laptop_url"] = laptop_url
                client = KeepAliveSyncClient(laptop_url)
                consecutive_errors = 0
            else:
                time.sleep(2.0)
                continue

        if client is None:
            client = KeepAliveSyncClient(laptop_url)

        try:
            payload = {
                "platform": "TheDilution",
                "hardware_connected": hardware_status["connected"],
                "port": hardware_status["port_used"],
                "message": hardware_status["message"],
                "angles": hardware_status["angles"],
                "coords": hardware_status["coords"],
                "gripper_value": hardware_status["gripper_value"],
                "is_powered": hardware_status["is_powered"],
                "pi_ip": hardware_status.get("local_ip", "127.0.0.1"),
                "last_executed_seq": last_executed_seq,
                "wait_ms": 200
            }

            res_data = client.post_json("/api/pi/sync", payload)

            if consecutive_success == 0:
                print("\n==================================================================")
                print(" >>> [TheDilution] CONNECTED TO DASHBOARD (KEEP-ALIVE LONG-POLL) <<<")
                print(f"     Target URL:          {laptop_url}")
                print(f"     Pi Local IP:         {hardware_status['local_ip']}")
                print(f"     Hardware Arm Status: {'LIVE' if hardware_status['connected'] else 'CONNECTING...'}")
                print("==================================================================\n")

            consecutive_success += 1
            consecutive_errors = 0

            commands = res_data.get("commands", [])
            if not commands and res_data.get("command"):
                commands = [res_data["command"]]
            for c in commands:
                enqueue_serial_command(c)

            # Immediately re-enter long-poll if commands arrived, else tiny 10ms yield
            if not commands:
                time.sleep(0.01)

        except Exception as e:
            consecutive_errors += 1
            consecutive_success = 0
            if client:
                client.close()
            if consecutive_errors == 1:
                print(f"[TheDilution Pi Bridge] Contact lost with {laptop_url} ({e}). Retrying...")
            elif consecutive_errors % 10 == 0:
                print(f"[TheDilution Pi Bridge] Retrying connection to {laptop_url}...")
            time.sleep(0.6)


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True


class RobotRequestHandler(BaseHTTPRequestHandler):
    """Non-blocking Local HTTP API Server on port 8080 (Direct LAN Fallback)."""

    def _send_json(self, data, status_code=200):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send_json({"cors": "ok"}, 200)

    def do_GET(self):
        # Strictly non-blocking: returns cached telemetry in <1ms without stalling UART!
        if self.path in ("/status", "/api/status", "/"):
            self._send_json({
                "success": True,
                "platform": "TheDilution",
                "hardware_connected": hardware_status["connected"],
                "port": hardware_status["port_used"],
                "message": hardware_status["message"],
                "angles": hardware_status["angles"],
                "coords": hardware_status["coords"],
                "gripper_value": hardware_status["gripper_value"],
                "pump": hardware_status["pump"],
                "is_powered": hardware_status["is_powered"],
                "laptop_url": hardware_status.get("laptop_url"),
                "last_executed_seq": last_executed_seq
            })
        elif self.path in ("/api/poses", "/poses"):
            self._send_json({"success": True, "poses": CALIBRATED_POSES})
        else:
            self._send_json({"error": "Endpoint not found"}, 404)

    def do_POST(self):
        content_length = int(self.headers.get("Content-Length", 0))
        body_bytes = self.rfile.read(content_length) if content_length > 0 else b"{}"
        try:
            payload = json.loads(body_bytes.decode("utf-8")) if body_bytes else {}
        except Exception:
            payload = {}

        path_to_action = {
            "/api/angles": "angles", "/angles": "angles",
            "/api/jog_angle": "jog", "/jog_angle": "jog",
            "/api/move_pose": "move_pose", "/move_pose": "move_pose",
            "/api/gripper": "gripper", "/gripper": "gripper",
            "/api/stop": "stop", "/stop": "stop",
            "/api/release": "release", "/release": "release",
            "/api/power_on": "power_on", "/power_on": "power_on",
        }
        action = path_to_action.get(self.path)
        if action:
            enqueue_serial_command({"action": action, **payload})
            self._send_json({
                "success": True,
                "queued": True,
                "action": action,
                "angles": hardware_status["angles"],
                "gripper_value": hardware_status["gripper_value"]
            })
        else:
            self._send_json({"error": "Endpoint not found"}, 404)

    def log_message(self, format, *args):
        return


def run_hardware_self_test():
    """Quick standalone verification of Standby Home Pose + Adaptive Gripper Open/Close."""
    cls = find_pymycobot_class()
    if not cls:
        print("[Self-Test] ERROR: pymycobot is not installed!")
        sys.exit(1)
    print(f"[Self-Test] Connecting to {DEFAULT_SERIAL} @ {DEFAULT_BAUD} baud...")
    mc = cls(DEFAULT_SERIAL, DEFAULT_BAUD)
    time.sleep(0.2)
    mc.power_on()
    time.sleep(0.3)
    if hasattr(mc, "focus_all_servos"):
        mc.focus_all_servos()
        time.sleep(0.2)
    if hasattr(mc, "set_fresh_mode"):
        mc.set_fresh_mode(1)
        time.sleep(0.05)
    if hasattr(mc, "set_gripper_mode"):
        mc.set_gripper_mode(0)
        time.sleep(0.2)
    print("[Self-Test] Moving to Standby Home Pose [0, 0, 0, 0, 0, -129] @ 35%...")
    mc.send_angles([0, 0, 0, 0, 0, -129], 35)
    time.sleep(2.5)
    print("[Self-Test] Opening Adaptive Gripper (100)...")
    mc.set_gripper_value(100, 50)
    time.sleep(2.0)
    print("[Self-Test] Closing Adaptive Gripper to Grip Container (50)...")
    mc.set_gripper_value(50, 50)
    time.sleep(2.0)
    print("[Self-Test] Re-opening Adaptive Gripper (100)...")
    mc.set_gripper_value(100, 50)
    time.sleep(1.5)
    print("[Self-Test] COMPLETE! Angles:", mc.get_angles())


def main():
    parser = argparse.ArgumentParser(description="TheDilution myCobot 280 Pi High-Speed Serial Bridge")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"HTTP Server Port (default {DEFAULT_PORT})")
    parser.add_argument("--laptop", type=str, default=None, help="Laptop Dashboard URL (e.g. http://100.x.y.z:8000)")
    parser.add_argument("--test", action="store_true", help="Run standalone Standby + Gripper hardware test and exit")
    args = parser.parse_args()

    if args.test:
        run_hardware_self_test()
        return

    detected_ip = detect_local_ip()
    hardware_status["local_ip"] = detected_ip

    print("==================================================================")
    print("   THE DILUTION - Smart Medicine Delivery System (CAT403)")
    print("   myCobot 280 Pi High-Speed Serial Bridge v3.0 (Account: er)")
    print("==================================================================")
    print(f" [1] Raspberry Pi Detected IP:  http://{detected_ip}:{args.port}")

    manual_override = bool(args.laptop)
    laptop_url = args.laptop.rstrip("/") if args.laptop else None
    if not laptop_url:
        print(" [2] Laptop Dashboard:          AUTO-DISCOVERING on network...")
        laptop_url = discover_laptop(detected_ip)
        if not laptop_url:
            print("     (Auto-discovery will keep searching in background)")
    else:
        save_cached_laptop_url(laptop_url)
        print(f" [2] Laptop Dashboard:          {laptop_url} (Pinned)")

    print(" [3] Transport & Serial Bus:    HTTP Keep-Alive Long-Poll + Dedicated UART Worker")
    print("==================================================================\n")

    try_open_firewall(args.port)

    # 1. Start continuous hardware connection supervisor thread
    threading.Thread(target=hardware_connection_supervisor, daemon=True).start()

    # 2. Start dedicated single-owner serial worker thread (zero UART contention)
    threading.Thread(target=serial_command_worker, daemon=True).start()

    # 3. Start Keep-Alive Long-Poll reverse synchronization worker
    threading.Thread(target=reverse_sync_worker, args=(laptop_url, manual_override), daemon=True).start()

    # 4. Start non-blocking local HTTP server on port 8080
    server_address = ("0.0.0.0", args.port)
    try:
        httpd = ThreadedHTTPServer(server_address, RobotRequestHandler)
        print(f"[TheDilution Pi Bridge] Local server listening on http://0.0.0.0:{args.port}/")
        print("Press Ctrl+C to terminate.\n")
        httpd.serve_forever()
    except OSError as e:
        print(f"[Note] Port {args.port} bind notice: {e} (Reverse sync to laptop remains 100% active)")
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\nShutting down TheDilution Bridge...")
        if robot_instance and hardware_status["connected"]:
            try:
                with robot_lock:
                    robot_instance.stop()
            except Exception:
                pass


if __name__ == "__main__":
    main()
