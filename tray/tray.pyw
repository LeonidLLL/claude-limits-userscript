"""Claude Limits — Windows tray.

Shows the 5-hour window percent as a number in the tray, coloured by the
server's severity. Click: panel styled like the in-page widget. Menu:
Refresh (opens claude.ai's Usage page in the default browser) and Exit.

Data source: %LOCALAPPDATA%/ClaudeLimits/usage.json, written by host.py when
the Chrome extension captures a /usage response. This program only reads that
local file. No network, no listening sockets, no tokens.
Dependencies: pystray, Pillow (pinned with hashes in requirements.txt), tkinter.
"""
import json
import os
import queue
import sys
import time
import webbrowser
from datetime import datetime

from PIL import Image, ImageDraw, ImageFont

VERSION = "33.0"
USAGE_URL = "https://claude.ai/settings/usage"
STALE_S = 30 * 60
FILE_CHECK_MS = 5000
TICK_MS = 15000
WEEK_S = 7 * 86400

COL = {
    "normal": "#4ade80", "warning": "#fbbf24", "critical": "#ef4444",
    "muted": "#8b8b94", "grey": "#5b5b66", "accent": "#D97757",
    "bg": "#17171c", "line": "#26262d", "text": "#e8e8ee", "text2": "#c9c9d2", "dim": "#5f5f68",
}
KIND_RU = {"session": "5 часов", "weekly_all": "Неделя"}


def data_path():
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return os.path.join(base, "ClaudeLimits", "usage.json")


def load(path=None):
    try:
        with open(path or data_path(), encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) and d.get("v") == 1 else None
    except (OSError, ValueError):
        return None


# ---------------- model / formatting ----------------
def find(summary, kind):
    for l in (summary or {}).get("limits") or []:
        if l.get("kind") == kind:
            return l
    return None


def ts(ms):
    return ms / 1000.0 if ms else None


def fmt_countdown(sec):
    if sec is None or sec < 0:
        return "—"
    m = int(sec // 60)
    d, h, mm = m // 1440, (m % 1440) // 60, m % 60
    return f"{d}д {h}ч" if d else f"{h}:{mm:02d}"


def fmt_ago(sec):
    m = int(sec // 60)
    if m < 1:
        return "только что"
    if m < 60:
        return f"{m} мин назад"
    if m < 1440:
        return f"{m // 60} ч назад"
    return f"{m // 1440} д назад"


def fmt_hm(epoch):
    return datetime.fromtimestamp(epoch).strftime("%H:%M")


def session_state(summary, now):
    """-> (text, colour_key, stale) for the tray number."""
    if not summary:
        return "?", "grey", False
    if summary.get("error"):
        return "!", "critical", False
    stale = now - ts(summary.get("t")) > STALE_S
    s = find(summary, "session")
    if not s:
        return "—", "grey", stale
    reset = ts(s.get("resetsAt"))
    if reset is None:
        return "0", "normal", stale                 # window not started yet
    if reset <= now:
        return "↻", "grey", stale                   # reset passed: data outdated
    pct = s.get("percent")
    return (str(int(round(pct))) if pct is not None else "—"), s.get("severity") or "normal", stale


def tooltip(summary, now):
    if not summary:
        return "Claude Limits — нет данных, открой Usage"
    if summary.get("error"):
        return "Claude Limits — схема ответа изменилась"
    lines = []
    for l in summary.get("limits") or []:
        name = KIND_RU.get(l.get("kind")) or l.get("label") or "?"
        reset = ts(l.get("resetsAt"))
        pct = l.get("percent")
        if reset and reset <= now:
            lines.append(f"{name}: сброс прошёл")
        elif reset:
            lines.append(f"{name}: {round(pct or 0)}% · сброс через {fmt_countdown(reset - now)}")
        else:
            lines.append(f"{name}: {round(pct or 0)}%")
    lines.append("обновлено " + fmt_ago(now - ts(summary.get("t"))))
    return "\n".join(lines)[:120]                   # Windows tooltip limit is 127 chars


# ---------------- tray icon ----------------
def _font(size):
    for name in ("segoeuib.ttf", "C:/Windows/Fonts/segoeuib.ttf", "arialbd.ttf",
                 "/usr/share/fonts/opentype/inter/Inter-Bold.otf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _dim(hex_col, k=0.45):
    """Blend a colour toward the neutral grey: used when data is older than 30 min."""
    a = [int(hex_col[i:i + 2], 16) for i in (1, 3, 5)]
    g = [int(COL["grey"][i:i + 2], 16) for i in (1, 3, 5)]
    return "#%02x%02x%02x" % tuple(int(x * k + y * (1 - k)) for x, y in zip(a, g))


def make_icon(text, colour_key, stale, size=64):
    bg = COL.get(colour_key, COL["grey"])
    if stale and colour_key != "grey":
        bg = _dim(bg)
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((1, 1, size - 2, size - 2), radius=size // 5, fill=bg)
    fg = "#111114" if colour_key in ("normal", "warning") and not stale else "#ffffff"
    fsize = {1: 46, 2: 44, 3: 32}.get(len(text), 30) * size // 64
    if text == "↻":
        # draw a refresh arc instead of relying on a font glyph
        m = size // 4
        d.arc((m, m, size - m, size - m), start=40, end=330, fill=fg, width=max(3, size // 12))
        d.polygon([(size - m + 2, size // 2 - 8), (size - m - 9, size // 2 - 2), (size - m + 6, size // 2 + 5)], fill=fg)
        return img
    f = _font(fsize)
    box = d.textbbox((0, 0), text, font=f)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text(((size - w) / 2 - box[0], (size - h) / 2 - box[1]), text, font=f, fill=fg)
    return img


# ---------------- panel (tkinter) ----------------
class Panel:
    def __init__(self, root, on_refresh):
        import tkinter as tk
        self.tk = tk
        self.root = root
        self.on_refresh = on_refresh
        self.win = None
        self.k = max(1.0, root.winfo_fpixels("1i") / 96.0)   # pixel scale for high-DPI screens
        fam = "Segoe UI" if sys.platform == "win32" else "Inter"
        self.f = {"h": (fam, 8, "bold"), "n": (fam, 10), "v": (fam, 10, "bold"),
                  "r": (fam, 9), "rb": (fam, 9, "bold"), "ft": (fam, 8), "btn": (fam, 10)}

    def px(self, v):
        return int(round(v * self.k))

    def visible(self):
        return self.win is not None and self.win.winfo_exists()

    def toggle(self, summary):
        if self.visible():
            self.close()
        else:
            self.show(summary)

    def close(self):
        if self.visible():
            self.win.destroy()
        self.win = None

    def show(self, summary):
        tk = self.tk
        self.close()
        w = tk.Toplevel(self.root)
        w.overrideredirect(True)
        w.attributes("-topmost", True)
        w.configure(bg=COL["line"])                # 1px border colour
        w.bind("<Escape>", lambda e: self.close())
        self.win = w
        self.body = tk.Frame(w, bg=COL["bg"], padx=self.px(14), pady=self.px(10))
        self.body.pack(padx=1, pady=1)
        self.render(summary)
        w.update_idletasks()
        self.place()
        w.focus_force()
        w.bind("<FocusOut>", lambda e: self.root.after(150, self._close_if_unfocused))

    def _close_if_unfocused(self):
        if self.visible() and self.win.focus_get() is None:
            self.close()

    def place(self):
        w = self.win
        ww, wh = w.winfo_reqwidth(), w.winfo_reqheight()
        left, top, right, bottom = work_area(self.root)
        m = self.px(12)
        w.geometry(f"+{right - ww - m}+{bottom - wh - m}")

    def render(self, summary):
        tk, b = self.tk, self.body
        for c in b.winfo_children():
            c.destroy()
        now = time.time()

        hd = tk.Frame(b, bg=COL["bg"])
        hd.pack(fill="x", pady=(0, self.px(6)))
        tk.Label(hd, text="CLAUDE LIMITS", font=self.f["h"], fg=COL["muted"], bg=COL["bg"]).pack(side="left")
        for txt, cmd in (("✕", self.close), ("↻", self.on_refresh)):
            tk.Button(hd, text=txt, command=cmd, font=self.f["btn"], fg=COL["muted"], bg=COL["bg"],
                      activebackground=COL["line"], activeforeground="#ffffff", bd=0, relief="flat",
                      highlightthickness=0, cursor="hand2", padx=self.px(5), pady=0).pack(side="right")

        def row(name, value, vcol, right="", right_bold="", first=False):
            if not first:
                tk.Frame(b, bg=COL["line"], height=1).pack(fill="x")
            r = tk.Frame(b, bg=COL["bg"])
            r.pack(fill="x", pady=self.px(5))
            tk.Label(r, text=name, font=self.f["n"], fg=COL["text2"], bg=COL["bg"]).pack(side="left")
            tk.Label(r, text=value, font=self.f["v"], fg=vcol, bg=COL["bg"]).pack(side="left", padx=(self.px(8), 0))
            if right_bold:
                tk.Label(r, text=right_bold, font=self.f["rb"], fg=COL["text"], bg=COL["bg"]).pack(side="right")
            if right:
                tk.Label(r, text=right, font=self.f["r"], fg=COL["muted"], bg=COL["bg"]).pack(side="right")

        if not summary:
            row("данных нет — нажми ↻", "", COL["muted"], first=True)
        elif summary.get("error"):
            row("⚠ схема изменилась", "", COL["critical"], first=True)
        else:
            first = True
            for l in summary.get("limits") or []:
                name = KIND_RU.get(l.get("kind")) or l.get("label") or "?"
                reset, pct = ts(l.get("resetsAt")), l.get("percent")
                sev_col = COL.get(l.get("severity"), COL["muted"])
                if l.get("kind") == "session" and reset is None:
                    row(name, "0%", sev_col, "не начато", first=first)
                elif reset is not None and reset <= now:
                    row(name, "—", COL["muted"], "сброс прошёл — обнови", first=first)
                else:
                    val = f"{round(pct)}%" if pct is not None else "—"
                    if reset:
                        row(name, val, sev_col, "сброс через ", fmt_countdown(reset - now), first=first)
                    else:
                        row(name, val, sev_col, first=first)
                    if l.get("kind") == "weekly_all" and reset and pct is not None:
                        self.weekly_bar(reset, pct, now)
                first = False
            sp = summary.get("spend") or {}
            if sp.get("enabled") and sp.get("limit") is not None and sp.get("used") is not None:
                p = sp.get("percent")
                p = round(p) if p is not None else (round(sp["used"] / sp["limit"] * 100) if sp["limit"] else 0)
                row("Кредиты", f"${sp['used']:.2f} / ${sp['limit']:.2f}", COL.get(sp.get("severity"), COL["muted"]), f"({p}%)")
            if sp.get("headroom") is not None:
                d = datetime.now()
                nm = datetime(d.year + (d.month == 12), d.month % 12 + 1, 1)
                months = ["янв.", "февр.", "мар.", "апр.", "мая", "июн.", "июл.", "авг.", "сент.", "окт.", "нояб.", "дек."]
                row("Запас", f"${sp['headroom']:.2f}", COL["text"], f"до 1 {months[nm.month - 1]}")
            w = summary.get("warn") or {}
            for flag, txt in (("creditsOff", "⚠ credits выключены — при исчерпании лимита работа встанет"),
                              ("spendLimitReached", "⚠ месячный лимит трат достигнут"),
                              ("userDisabled", "credits выключены вручную")):
                if w.get(flag):
                    tk.Label(b, text=txt, font=self.f["r"], fg=COL["critical"], bg=COL["bg"],
                             wraplength=self.px(250), justify="left").pack(anchor="w")

        tk.Frame(b, bg=COL["line"], height=1).pack(fill="x", pady=(self.px(6), 0))
        ft = tk.Frame(b, bg=COL["bg"])
        ft.pack(fill="x", pady=(self.px(5), 0))
        link = tk.Label(ft, text="Страница Usage", font=self.f["ft"] + ("bold",), fg=COL["accent"], bg=COL["bg"], cursor="hand2")
        link.pack(side="left")
        link.bind("<Button-1>", lambda e: self.on_refresh())
        tk.Label(ft, text=f"v{VERSION}", font=self.f["ft"], fg=COL["dim"], bg=COL["bg"]).pack(side="right")
        if summary and summary.get("t"):
            age = now - ts(summary["t"])
            tk.Label(ft, text="обновлено " + fmt_ago(age), font=self.f["ft"],
                     fg=COL["warning"] if age > STALE_S else COL["dim"], bg=COL["bg"]).pack(side="right", padx=(0, self.px(6)))
        tk.Frame(b, bg=COL["bg"], width=self.px(250), height=0).pack()   # min width

    def weekly_bar(self, reset, pct, now):
        tk = self.tk
        width, h = self.px(250), self.px(3)
        c = tk.Canvas(self.body, width=width, height=h + self.px(6), bg=COL["bg"], highlightthickness=0, bd=0)
        c.pack(fill="x", pady=(0, self.px(5)))
        top = self.px(3)
        elapsed = min(max(now - (reset - WEEK_S), 0), WEEK_S)
        tick = elapsed / WEEK_S
        fill = min(100, max(0, pct)) / 100
        c.create_rectangle(0, top, width, top + h, fill="#2a2a31", width=0)
        c.create_rectangle(0, top, width * fill, top + h, fill=COL["accent"] if fill > tick else COL["normal"], width=0)
        x = width * tick
        c.create_rectangle(x - 1, 0, x + 1, top + h + self.px(3), fill="#b9b9c2", width=0)


def work_area(root):
    """Screen area without the taskbar: (left, top, right, bottom)."""
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes
        r = wintypes.RECT()
        if ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(r), 0):   # SPI_GETWORKAREA
            return r.left, r.top, r.right, r.bottom
    return 0, 0, root.winfo_screenwidth(), root.winfo_screenheight()


# ---------------- app ----------------
def single_instance():
    if sys.platform != "win32":
        return True
    import ctypes
    ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\ClaudeLimitsTray")
    return ctypes.windll.kernel32.GetLastError() != 183                 # ERROR_ALREADY_EXISTS


def main():
    if not single_instance():
        return
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception:
            pass
    import tkinter as tk
    import pystray

    root = tk.Tk()
    root.withdraw()
    events = queue.Queue()
    state = {"summary": load(), "mtime": None}

    def refresh():
        webbrowser.open(USAGE_URL)

    panel = Panel(root, refresh)

    def menu_panel(icon, item):
        events.put("panel")

    def menu_refresh(icon, item):
        events.put("refresh")

    def menu_exit(icon, item):
        events.put("exit")

    icon = pystray.Icon("ClaudeLimits", make_icon("?", "grey", False), "Claude Limits", menu=pystray.Menu(
        pystray.MenuItem("Панель", menu_panel, default=True),
        pystray.MenuItem("Обновить (открыть Usage)", menu_refresh),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Выход", menu_exit),
    ))

    def update_icon():
        now = time.time()
        text, colour, stale = session_state(state["summary"], now)
        icon.icon = make_icon(text, colour, stale)
        icon.title = tooltip(state["summary"], now)

    def check_file():
        try:
            m = os.path.getmtime(data_path())
        except OSError:
            m = None
        if m != state["mtime"]:
            state["mtime"] = m
            state["summary"] = load()
            update_icon()
            if panel.visible():
                panel.render(state["summary"])
        root.after(FILE_CHECK_MS, check_file)

    def tick():
        update_icon()
        if panel.visible():
            panel.render(state["summary"])
        root.after(TICK_MS, tick)

    def pump():
        try:
            while True:
                ev = events.get_nowait()
                if ev == "panel":
                    panel.toggle(state["summary"])
                elif ev == "refresh":
                    refresh()
                elif ev == "exit":
                    icon.stop()
                    root.destroy()
                    return
        except queue.Empty:
            pass
        root.after(150, pump)

    icon.run_detached()
    update_icon()
    root.after(200, pump)
    root.after(500, check_file)
    root.after(TICK_MS, tick)
    root.mainloop()


if __name__ == "__main__":
    main()
