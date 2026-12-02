"""Claude Limits tray — install / uninstall (Windows, current user only, no admin).

    py -3.13 install.py            install or repair
    py -3.13 install.py --uninstall

Install does exactly four things, all inside your user profile:
  1. writes host.bat next to host.py (points at this Python's python.exe);
  2. writes the host manifest com.lisin.claude_limits.json next to it, allowing
     only the Claude Limits extension ID;
  3. registers that manifest for Chrome:
     HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.lisin.claude_limits
  4. puts a "Claude Limits" shortcut in your Startup folder (runs tray.pyw
     with pythonw.exe, no console window) and starts the tray once.
Uninstall reverses all four and deletes %LOCALAPPDATA%\\ClaudeLimits.
"""
import json
import os
import shutil
import subprocess
import sys

HOST_NAME = "com.lisin.claude_limits"
EXTENSION_ID = "dkekpgdmknagdgafbljhaicdpnoeohjc"
HERE = os.path.dirname(os.path.abspath(__file__))
BAT = os.path.join(HERE, "host.bat")
MANIFEST = os.path.join(HERE, HOST_NAME + ".json")
TRAY = os.path.join(HERE, "tray.pyw")
STARTUP = os.path.join(os.environ.get("APPDATA", ""), r"Microsoft\Windows\Start Menu\Programs\Startup")
LNK = os.path.join(STARTUP, "Claude Limits.lnk")
DATA = os.path.join(os.environ.get("LOCALAPPDATA", ""), "ClaudeLimits")
REG_PATH = r"Software\Google\Chrome\NativeMessagingHosts" + "\\" + HOST_NAME


def pythonw():
    p = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    return p if os.path.exists(p) else sys.executable


def make_shortcut():
    # WScript.Shell via PowerShell: the standard way to create a .lnk without extra packages.
    ps = (
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CL_LNK);"
        "$s.TargetPath=$env:CL_TARGET;$s.Arguments='\"'+$env:CL_ARGS+'\"';"
        "$s.WorkingDirectory=$env:CL_DIR;$s.Description='Claude Limits tray';$s.Save()"
    )
    env = dict(os.environ, CL_LNK=LNK, CL_TARGET=pythonw(), CL_ARGS=TRAY, CL_DIR=HERE)
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], check=True, env=env)


def install():
    import winreg
    try:
        import pystray  # noqa: F401
        import PIL  # noqa: F401
    except ImportError:
        sys.exit("pystray/Pillow not installed. Run first:\n"
                 "  py -3.13 -m pip install --require-hashes -r requirements.txt")

    with open(BAT, "w", encoding="ascii", newline="\r\n") as f:
        f.write('@echo off\n"%s" "%s"\n' % (sys.executable, os.path.join(HERE, "host.py")))
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump({
            "name": HOST_NAME,
            "description": "Claude Limits tray bridge",
            "path": BAT,
            "type": "stdio",
            "allowed_origins": ["chrome-extension://%s/" % EXTENSION_ID],
        }, f, indent=2)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REG_PATH) as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, MANIFEST)
    make_shortcut()
    subprocess.Popen([pythonw(), TRAY], cwd=HERE, close_fds=True)
    print("Installed.")
    print("  bridge   :", BAT)
    print("  manifest :", MANIFEST)
    print("  registry : HKCU\\" + REG_PATH)
    print("  startup  :", LNK)
    print("Tray started. Reload the extension in chrome://extensions, then open", "https://claude.ai/settings/usage")


def uninstall():
    import winreg
    try:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REG_PATH)
    except FileNotFoundError:
        pass
    for p in (LNK, BAT, MANIFEST):
        if os.path.exists(p):
            os.remove(p)
    shutil.rmtree(DATA, ignore_errors=True)
    print("Uninstalled. If the tray icon is still visible: right-click it -> Выход.")


if __name__ == "__main__":
    if sys.platform != "win32":
        sys.exit("Windows only.")
    uninstall() if "--uninstall" in sys.argv else install()
