"""Claude Limits — native messaging host (the bridge between Chrome and the tray).

Chrome starts this process for ONE message from the Claude Limits extension
(only that extension ID is allowed, see the host manifest), then it exits.

What it does: reads one length-prefixed JSON message from stdin, keeps only a
whitelisted summary (percentages, reset times, spend), writes it atomically to
%LOCALAPPDATA%/ClaudeLimits/usage.json, answers {"ok": true}.

What it does not do: no network, no other files, no command execution.
Standard library only.
"""
import json
import os
import struct
import sys
import tempfile

MAX_BYTES = 64 * 1024          # a summary is ~1 KB; anything larger is refused
SEVERITIES = {"normal", "warning", "critical"}


def data_dir():
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return os.path.join(base, "ClaudeLimits")


def read_message(stream):
    raw_len = stream.read(4)
    if len(raw_len) != 4:
        return None
    (length,) = struct.unpack("<I", raw_len)
    if length == 0 or length > MAX_BYTES:
        raise ValueError("bad message length")
    body = stream.read(length)
    if len(body) != length:
        raise ValueError("truncated message")
    return json.loads(body.decode("utf-8"))


def write_message(stream, obj):
    body = json.dumps(obj).encode("utf-8")
    stream.write(struct.pack("<I", len(body)))
    stream.write(body)
    stream.flush()


def _num(v, lo=None, hi=None):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    if v != v or v in (float("inf"), float("-inf")):
        return None
    if lo is not None and v < lo:
        return None
    if hi is not None and v > hi:
        return None
    return v


def _str(v, maxlen=40):
    return v[:maxlen] if isinstance(v, str) else None


def clean_summary(msg):
    """Rebuild the summary from whitelisted fields only. Raises on bad shape."""
    if not isinstance(msg, dict) or msg.get("v") != 1:
        raise ValueError("unknown message version")
    t = _num(msg.get("t"), 0)
    if t is None:
        raise ValueError("missing t")
    out = {"v": 1, "t": t}
    if msg.get("error"):
        out["error"] = _str(msg.get("error")) or "error"
        return out

    limits = msg.get("limits")
    if not isinstance(limits, list) or len(limits) > 20:
        raise ValueError("bad limits")
    out["limits"] = []
    for l in limits:
        if not isinstance(l, dict):
            continue
        sev = l.get("severity")
        out["limits"].append({
            "kind": _str(l.get("kind")),
            "label": _str(l.get("label")),
            "percent": _num(l.get("percent"), 0, 1000),
            "severity": sev if sev in SEVERITIES else "normal",
            "resetsAt": _num(l.get("resetsAt"), 0),
        })

    sp = msg.get("spend")
    if isinstance(sp, dict):
        sev = sp.get("severity")
        out["spend"] = {
            "used": _num(sp.get("used")),
            "limit": _num(sp.get("limit")),
            "headroom": _num(sp.get("headroom")),
            "percent": _num(sp.get("percent")),
            "severity": sev if sev in SEVERITIES else "normal",
            "enabled": sp.get("enabled") is not False,
        }

    w = msg.get("warn")
    if isinstance(w, dict):
        out["warn"] = {k: bool(w.get(k)) for k in ("creditsOff", "spendLimitReached", "userDisabled")}
    return out


def save(summary, directory=None):
    directory = directory or data_dir()
    os.makedirs(directory, exist_ok=True)
    target = os.path.join(directory, "usage.json")
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".usage-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False)
        os.replace(tmp, target)          # atomic: the tray never sees a half-written file
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
    return target


def main():
    stdin, stdout = sys.stdin.buffer, sys.stdout.buffer
    try:
        msg = read_message(stdin)
        if msg is None:
            return 0
        save(clean_summary(msg))
        write_message(stdout, {"ok": True})
    except Exception as e:  # report the failure type to the extension, nothing else
        write_message(stdout, {"ok": False, "error": type(e).__name__})
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
