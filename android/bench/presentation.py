"""Optional Android SurfaceFlinger corroboration for ThreeRT's own Vulkan layer.

Rows are desired present, actual present and frame ready in ns. A submitted
frame and a displayed buffer need not be in one-to-one correspondence.
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from math import ceil
import re
import threading

PENDING = 2**62


def activity_pattern(package):
    # A side-by-side build changes the package but retains the Java class.
    return re.escape(package) + r"/(?:dev\.threert\.play)?\.MainActivity"


def layer_name(data, package="dev.threert.play"):
    """Refuse ambiguous layers, including split-screen duplicate activities."""
    pattern = re.compile(r"SurfaceView\[" + activity_pattern(package) + r"\]\(BLAST\)#\d+")
    matches = []
    for name in data.decode(errors="replace").splitlines():
        m = pattern.search(name)
        if m and m.group(0) not in matches:
            matches.append(m.group(0))
    return matches[0] if len(matches) == 1 else None


def parse_poll(raw):
    lines = raw.splitlines()
    if not lines or not lines[0].strip().isdigit():
        return None, []
    period = int(lines[0])
    if not 1_000_000 <= period <= 100_000_000:
        return None, []
    rows = []
    for row in lines[1:]:
        tokens = row.split()
        if len(tokens) != 3 or not all(s.isdigit() for s in tokens):
            continue
        values = [int(x) for x in tokens]
        if 0 < values[1] < PENDING:
            rows.append(values)
    return period, rows


class Presentations:
    """Read-only observer. Never clear the system-wide latency history."""
    def __init__(self, shell, package="dev.threert.play"):
        self.shell = shell
        self.package = package
        self.layer = None
        self.rows = {}
        self.period = None
        self.refresh_changes = []
        self.gaps = self.polls = 0
        self.issue = None
        self.stop = threading.Event()
        self.worker = threading.Thread(target=self.observe, name="threert-present", daemon=True)

    def start(self):
        self.worker.start()

    def poll(self):
        if self.layer is None:
            self.layer = layer_name(self.shell("dumpsys", "SurfaceFlinger", "--list", timeout=3), self.package)
            if self.layer is None:
                return
        raw = self.shell("dumpsys", "SurfaceFlinger", "--latency", self.layer, timeout=3)
        period, rows = parse_poll(raw)
        if period is None:
            return
        self.polls += 1
        if self.period is not None and self.period != period:
            # A launcher can switch refresh rates before the first frame. Use
            # the latest observed present as a conservative boundary, including
            # the entire poll in which we first saw the new refresh period.
            through = max((r[1] for r in rows), default=0)
            self.refresh_changes.append([max(through, max(self.rows, default=0)), self.period, period])
        self.period = period
        if rows and self.rows and not any(x[1] in self.rows for x in rows):
            self.gaps += 1
        for row in rows:
            self.rows[row[1]] = row

    def observe(self):
        while True:
            try:
                self.poll()
            except Exception as exc:
                self.issue = "SurfaceFlinger poll failed (" + type(exc).__name__ + ")"
                break
            if self.stop.is_set():
                break
            # On high-refresh displays poll more frequently than the ring wraps.
            self.stop.wait(min(.45, (self.period or 16_666_667)*48/1e9))

    def finish(self):
        self.stop.set()
        self.worker.join(7)
        if self.worker.is_alive():
            return dict(rows=[], issue="SurfaceFlinger did not return in time", refreshNs=None,
                        gaps=self.gaps, polls=self.polls)
        return dict(rows=[self.rows[t] for t in sorted(self.rows)], issue=self.issue,
                    refreshNs=self.period, refreshChanges=self.refresh_changes, gaps=self.gaps, polls=self.polls)


def summarize_presents(report, capture):
    """Bracket the same wall-time window on both sides, including its final stall.

    Sampling only the interior can hide a multi-second stall straddling an edge.
    Return no rate for a broken capture. Never backfill from application FPS.
    """
    def reject(why):
        return {"complete": False, "reason": why}

    if report.get("renderer") != "native":
        return reject("No native SurfaceView")
    if capture.get("issue"):
        return reject(capture["issue"])
    if capture.get("gaps") != 0 or not capture.get("polls"):
        return reject("Missing or non-overlapping polls")
    period = capture.get("refreshNs")
    if type(period) is not int or not 1_000_000 <= period <= 100_000_000:
        return reject("Missing display period")
    try:
        frames = report["frames"]
        columns = report["columns"].split(",")
        stamp, delta = columns.index("vsyncNs"), columns.index("vsyncDeltaNs")
        start = frames[0][stamp] - frames[0][delta]
        end = frames[-1][stamp]
        rows = capture["rows"]
        if any(len(x) != 3 or type(x[1]) is not int or not 0 < x[1] < PENDING for x in rows):
            return reject("Invalid display timestamp")
        times = [x[1] for x in rows]
    except (KeyError, IndexError, AttributeError, TypeError, ValueError):
        return reject("Missing frame timestamps")
    if end <= start or not times or any(x >= y for x, y in zip(times, times[1:])):
        return reject("Empty or unordered display data")
    first, last = bisect_right(times, start)-1, bisect_left(times, end)
    if first < 0 or last >= len(times):
        return reject("Display data do not cover the measurement")
    if any(t >= times[first] for t, _, _ in capture.get("refreshChanges", [])):
        return reject("Display refresh period changed")
    window = times[first:last+1]
    gaps = [y-x for x, y in zip(window, window[1:])]
    ordered = sorted(gaps)
    if len(gaps) < 2:
        return reject("Fewer than two displayed intervals")
    def percentile(p):
        return ordered[ceil(p*len(gaps)/100)-1]*1e-6

    thresholds = {}
    for hz in [30, 60]:
        # Match both 59.94 and 60.0 Hz. Half a 60 Hz tick absorbs phase jitter
        # on 60 Hz screens. At 120 Hz use the smaller physical period.
        threshold = 1e9/hz + min(period, 1e9/60)/2
        late = sum(x > threshold for x in gaps)
        thresholds[str(hz)] = dict(lateCount=late, latePct=100*late/len(gaps),
                                   thresholdMs=threshold*1e-6)
    duration = window[-1]-window[0]
    # Keep the full edge intervals above as evidence of starvation. Also
    # count only presentations in (start, end] over exactly the same elapsed
    # time as the app. A previous buffer may predate asset loading by seconds.
    timed = window[1:bisect_right(window, end)]
    clipped = [start, *timed, end]
    longest = max(b-a for a, b in zip(clipped, clipped[1:]))
    # Count actual buffers in (t, t+1s] inside the timed interval. Each
    # minimum starts at the left boundary or just as a present falls out.
    # A stall lasting a full second correctly contributes zero presents.
    second = 1_000_000_000
    starts = [start, *(t for t in window if t > start)]
    minimum = min((bisect_right(window, t + second) - bisect_right(window, t)
                   for t in starts if t + second <= end), default=None)
    return dict(complete=True, count=len(gaps), fps=len(gaps)*1e9/duration, ms=duration*1e-6,
                windowCount=len(timed), windowFps=len(timed)*1e9/(end-start),
                windowMs=(end-start)*1e-6, windowLongestMs=longest*1e-6,
                minimumPresents1s=minimum,
                p50Ms=percentile(50), p95Ms=percentile(95), p99Ms=percentile(99),
                longestMs=ordered[-1]*1e-6, misses=thresholds, refreshNs=period,
                leadMs=(start-window[0])*1e-6, tailMs=(window[-1]-end)*1e-6,
                firstRow=first, lastRow=last)
