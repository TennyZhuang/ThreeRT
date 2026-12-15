#!/usr/bin/env python3
"""Benchmark all 5 games on Retroid Pocket Duo Lite via x1nano ADB.
Uses exact Android 15 SurfaceFlinger --latency presentation timestamps
plus ThreeRTFast logcat telemetry and screenshots.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

GAMES = ["candy", "derby", "snowball", "ent", "bull"]
PENDING = (1 << 63) - 1


def ssh_run(cmd: str, timeout: int = 60) -> str:
    full = f'export PATH="$HOME/Android/Sdk/platform-tools:$PATH"; {cmd}'
    p = subprocess.run(["ssh", "x1nano", full], capture_output=True, text=True, timeout=timeout)
    return p.stdout + ("\n" + p.stderr if p.stderr else "")


def bench_game(game: str, warmup_s: int, sample_s: int, res_tier: int, screenshot_dir: str | None) -> dict:
    print(f"\n=== Benchmarking {game.upper()} (warmup={warmup_s}s, sample={sample_s}s, tier={res_tier}) ===", flush=True)
    # Run the entire launch + SurfaceFlinger sampling loop remotely on x1nano (zero Tailscale RTT jitter!)
    py_remote = f"""
import re, subprocess, time, json

GAME = {game!r}
WARMUP = {warmup_s}
SAMPLE = {sample_s}
TIER = {res_tier}
PENDING = (1 << 63) - 1

def adb(args):
    return subprocess.run(["adb"] + args, capture_output=True, text=True).stdout

adb(["shell", "am", "force-stop", "dev.threert.fast"])
adb(["logcat", "-c"])
adb(["shell", "input", "keyevent", "KEYCODE_WAKEUP"])
adb(["shell", "am", "start", "-W", "-n", "dev.threert.fast/.MainActivity",
     "--es", "game", GAME, "--ez", "auto_play", "true", "--ei", "res_tier", str(TIER)])

# Wait for warmup (loading + first frames + active gameplay)
t_start = time.time()
time.sleep(WARMUP)

# Find active SurfaceView BLAST layer
layers_raw = adb(["shell", "dumpsys", "SurfaceFlinger", "--list"])
m = re.findall(r"SurfaceView\\[dev\\.threert\\.fast/[^\\]]+\\]\\(BLAST\\)#[0-9]+", layers_raw)
layer = m[-1] if m else ""

# Clear latency ring and sample over SAMPLE seconds
rows = {{}}
refresh_ns = 16666666
if layer:
    adb(["shell", f'dumpsys SurfaceFlinger --latency-clear "{{layer}}"'])
    t0 = time.time()
    while time.time() - t0 < SAMPLE:
        time.sleep(0.85)
        raw = adb(["shell", f'dumpsys SurfaceFlinger --latency "{{layer}}"'])
        lines = raw.splitlines()
        if lines and lines[0].strip().isdigit():
            refresh_ns = int(lines[0].strip()) or refresh_ns
        for ln in lines[1:]:
            parts = ln.split()
            if len(parts) == 3 and all(p.isdigit() for p in parts):
                a, b, c = int(parts[0]), int(parts[1]), int(parts[2])
                if 0 < b < PENDING:
                    rows[b] = (a, b, c)

# Capture screenshot on primary display
adb(["shell", "screencap", "-d", "4630947073007009410", "-p", f"/sdcard/threert_{{GAME}}.png"])
adb(["pull", f"/sdcard/threert_{{GAME}}.png", f"/tmp/threert_{{GAME}}.png"])

# Collect ThreeRTFast logcat lines
logs = adb(["logcat", "-d", "-s", "ThreeRTFast:*", "AndroidRuntime:E"])
adb(["shell", "am", "force-stop", "dev.threert.fast"])

pts = sorted(rows.keys())
intervals_ms = [(pts[i] - pts[i-1]) / 1e6 for i in range(1, len(pts)) if 1e6 < (pts[i] - pts[i-1]) < 2e9]
fps = 0.0
p50 = p95 = p99 = max_ms = 0.0
if len(pts) >= 2:
    span_s = (pts[-1] - pts[0]) / 1e9
    if span_s > 0.1:
        fps = (len(pts) - 1) / span_s
if intervals_ms:
    s_iv = sorted(intervals_ms)
    n = len(s_iv)
    p50 = s_iv[int(n * 0.50)]
    p95 = s_iv[min(n - 1, int(n * 0.95))]
    p99 = s_iv[min(n - 1, int(n * 0.99))]
    max_ms = s_iv[-1]

perf_lines = [l for l in logs.splitlines() if "PERF " in l]
err_lines = [l for l in logs.splitlines() if ("ERROR" in l or "Fatal" in l or "Exception" in l or " E " in l)][:10]

print(json.dumps({{
    "game": GAME,
    "layer": layer,
    "frames": len(pts),
    "fps": round(fps, 2),
    "p50_ms": round(p50, 2),
    "p95_ms": round(p95, 2),
    "p99_ms": round(p99, 2),
    "max_ms": round(max_ms, 2),
    "perf_tail": perf_lines[-3:],
    "errors": err_lines,
}}))
"""
    out = ssh_run(f"python3 - <<'PY'\n{py_remote}\nPY", timeout=warmup_s + sample_s + 45)
    # Parse last JSON line
    res = {"game": game, "raw": out[-800:]}
    for line in reversed(out.splitlines()):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            try:
                res = json.loads(line)
                break
            except Exception:
                pass
    print(json.dumps(res, indent=2), flush=True)

    if screenshot_dir:
        os.makedirs(screenshot_dir, exist_ok=True)
        # Pull downscaled JPEG/PNG quickly via zstd pipe
        local_png = os.path.join(screenshot_dir, f"{game}.png")
        subprocess.run(
            f"ssh x1nano 'zstd -3 -c /tmp/threert_{game}.png 2>/dev/null' | zstd -d > '{local_png}'",
            shell=True,
        )
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("games", nargs="*", default=GAMES)
    ap.add_argument("--warmup", type=int, default=8)
    ap.add_argument("--sample", type=int, default=12)
    ap.add_argument("--tier", type=int, default=0)
    ap.add_argument("--shots", default="/Users/evan/.gemini/antigravity-cli/brain/e48734f2-5f3a-4e13-9e92-e418b6d94fd1/scratch/shots")
    args = ap.parse_args()

    results = []
    for g in args.games:
        results.append(bench_game(g, args.warmup, args.sample, args.tier, args.shots))

    print("\n" + "=" * 72)
    print(f"{'GAME':12s} {'FRAMES':>7s} {'FPS':>7s} {'p50ms':>7s} {'p95ms':>7s} {'maxms':>7s}")
    print("-" * 72)
    for r in results:
        print(f"{r.get('game','?'):12s} {r.get('frames',0):7d} {r.get('fps',0):7.2f} {r.get('p50_ms',0):7.2f} {r.get('p95_ms',0):7.2f} {r.get('max_ms',0):7.2f}")


if __name__ == "__main__":
    main()
