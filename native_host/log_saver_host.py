"""
Native messaging host for the Log Saver browser extension (Chrome / Edge).

Files a finished download into a folder the user picks:

  move   any download -> chosen folder, optionally changing its type
         (e.g. data.dat -> data.json). Never overwrites: "name (2).ext".
  logs   a zip (or single file) is extracted into <logs folder>/Extracted and the
         files renamed Client_yyyyMMdd_HHmmss[_n].ext (.dat -> .log), like zip_watcher.py.

The download is deleted from Downloads afterwards.
Browsers can only write to their own Downloads folder, which is why this helper exists.

Messages (JSON, length-prefixed, per the native messaging protocol):
  {"cmd": "list"}  -> {"ok": true, "root": ..., "folders": [...], "logs": [...]}
  {"cmd": "browse", "initial": <folder>?}  -> {"ok": true, "path": <folder> | null}
  {"cmd": "save", "src": ..., "dest": <folder>, "action": "move"|"logs", "ext": ".json"?}
      -> {"ok": true, "out": <folder written to>, "files": [<names>]}
  {"cmd": "open", "path": <folder>, "sub": "Extracted"?}  -> {"ok": true}
  {"cmd": "dirs"}  -> {"ok": true, "downloads": [<default download folders>],
                       "asks": {"chrome": bool, "edge": bool}}
      downloads: the Windows Downloads folder plus any default folder set in
      Chrome / Edge settings or policy; a file saved anywhere else was placed by
      the user. asks: the browser is set to ask where to save each file.
"""
import json
import logging
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zipfile
from datetime import datetime
from pathlib import Path

# ===== CONFIG =====
# Folder whose subfolders are offered as destinations: the project folder (two levels up).
ROOT = Path(__file__).resolve().parents[2]
# This tool's own folder (log_saver, Log_Saver-main, ...): never offered as a destination.
SELF_DIR = Path(__file__).resolve().parents[1]
LIST_DEPTH = 4  # how deep under ROOT to list folders
LOGS_NAME = "logs"  # folders with this name (case-insensitive) can take "logs" extraction
LOGS_OUT = "Extracted"  # output subfolder inside a logs folder
LOGS_MAP = {".dat": ".log"}  # type change applied when extracting logs
SKIP_DIRS = {".venv", ".git", "node_modules", "__pycache__"}
# ==================

SKIP_FILES = ("__MACOSX/", ".DS_Store", "Thumbs.db")
# Browsers add " (1)", " (2)" when a name already exists in Downloads.
BROWSER_DUP = re.compile(r"\s\(\d+\)$")

log = logging.getLogger("log_saver")


def setup_logging() -> None:
    # Never log to stdout: it carries the native messaging protocol.
    handler = logging.FileHandler(ROOT / "log_saver.log", encoding="utf-8")
    handler.setFormatter(logging.Formatter("[%(asctime)s] %(levelname)s %(message)s"))
    log.addHandler(handler)
    log.setLevel(logging.INFO)


def skip_dir(name: str) -> bool:
    return name in SKIP_DIRS or name.lower() == LOGS_OUT.lower() or name.startswith(("_tmp_", "."))


def list_folders() -> tuple[list[Path], list[Path]]:
    """All folders under ROOT (to LIST_DEPTH) and, separately, every logs folder (any depth)."""
    folders, logs = [], []
    base_depth = len(ROOT.parts)
    for dirpath, dirnames, _ in os.walk(ROOT):
        dirnames[:] = [
            n for n in dirnames
            if not skip_dir(n) and os.path.normcase(os.path.join(dirpath, n)) != os.path.normcase(str(SELF_DIR))
        ]
        for n in dirnames:
            p = Path(dirpath) / n
            if len(p.parts) - base_depth <= LIST_DEPTH:
                folders.append(p)
            if n.lower() == LOGS_NAME:
                logs.append(p)
    key = lambda p: str(p).lower()  # noqa: E731
    return sorted(folders, key=key), sorted(logs, key=key)


def existing_dir(path: str) -> Path:
    p = Path(path or "")
    if not p.is_absolute() or not p.is_dir():
        raise ValueError(f"Folder not found: {path}")
    return p.resolve()


def logs_dir(path: str) -> Path:
    p = existing_dir(path)
    if p.name.lower() != LOGS_NAME:
        raise ValueError(f"Logs can only be extracted into a '{LOGS_NAME}' folder: {path}")
    return p


def norm_ext(e: str | None) -> str:
    e = (e or "").strip().lower()
    return e if not e or e.startswith(".") else "." + e


def free_name(folder: Path, stem: str, ext: str, taken=()) -> Path:
    t, n = folder / f"{stem}{ext}", 1
    while t.exists() or t in taken:
        n += 1
        t = folder / f"{stem} ({n}){ext}"
    return t


# Right after a download finishes, the browser's safety scan or an antivirus may hold
# the file for a moment (WinError 32). Wait for it instead of failing.
IN_USE = {5, 32, 33}  # access denied, sharing violation, lock violation


def when_free(fn, *args, wait=10.0):
    deadline = time.monotonic() + wait
    pause = 0.2
    while True:
        try:
            return fn(*args)
        except PermissionError as e:
            if getattr(e, "winerror", None) not in IN_USE or time.monotonic() > deadline:
                raise
            time.sleep(pause)
            pause = min(pause * 2, 1.0)


def remove_source(src: Path) -> bool:
    """Delete the file from Downloads. False if it stayed locked (the save still counts)."""
    try:
        when_free(src.unlink)
        return True
    except PermissionError as e:
        log.warning("could not remove %s from Downloads: %s", src, e)
        return False


def move(src: Path, folder: Path, ext: str) -> Path:
    """Copy under a temp name, rename into place. The caller removes the source."""
    dest = free_name(folder, BROWSER_DUP.sub("", src.stem), ext or src.suffix)
    tmp = dest.with_name(dest.name + ".part")
    try:
        when_free(shutil.copy2, src, tmp)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    os.replace(tmp, dest)
    return dest


def extract_logs(src: Path, folder: Path) -> tuple[Path, list[Path]]:
    out = folder / LOGS_OUT
    out.mkdir(exist_ok=True)
    written = []
    with tempfile.TemporaryDirectory(dir=out, prefix="_tmp_") as tmp:
        if src.suffix.lower() == ".zip":
            try:
                with when_free(zipfile.ZipFile, src) as zf:
                    zf.extractall(tmp)
            except zipfile.BadZipFile:
                raise ValueError(f"Not a valid zip, left in Downloads: {src.name}") from None
        else:
            when_free(shutil.copy2, src, Path(tmp) / src.name)

        files = sorted(
            p for p in Path(tmp).rglob("*")
            if p.is_file() and not any(s in p.as_posix() for s in SKIP_FILES)
        )
        if not files:
            raise ValueError(f"Nothing to extract in {src.name}")

        client = BROWSER_DUP.sub("", src.stem)
        ts = datetime.now().strftime("%Y%m%d_%H%M%S")

        def names(base: str) -> list[Path]:
            return [
                out / f"{base}{'' if n == 1 else f'_{n}'}{LOGS_MAP.get(f.suffix.lower(), f.suffix)}"
                for n, f in enumerate(files, start=1)
            ]

        # Same client in the same second: tag the batch -2, -3... instead of overwriting.
        base, k = f"{client}_{ts}", 1
        while any(p.exists() for p in names(base)):
            k += 1
            base = f"{client}_{ts}-{k}"
        for f, dest in zip(files, names(base)):
            shutil.move(str(f), dest)
            written.append(dest)

    return out, written


def windows_downloads() -> Path | None:
    """The Downloads known folder (follows OneDrive / moved-folder redirection)."""
    if sys.platform != "win32":
        return None
    import ctypes
    import uuid
    from ctypes import wintypes

    class GUID(ctypes.Structure):
        _fields_ = [("d1", wintypes.DWORD), ("d2", wintypes.WORD), ("d3", wintypes.WORD), ("d4", ctypes.c_ubyte * 8)]

    u = uuid.UUID("374DE290-123F-4565-9164-39C4925E467B")  # FOLDERID_Downloads
    guid = GUID(u.fields[0], u.fields[1], u.fields[2], (ctypes.c_ubyte * 8)(*u.bytes[8:]))
    ptr = ctypes.c_wchar_p()
    if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(guid), 0, None, ctypes.byref(ptr)) != 0:
        return None
    try:
        return Path(ptr.value)
    finally:
        ctypes.windll.ole32.CoTaskMemFree(ptr)


BROWSERS = {
    # name: (profile folder under %LOCALAPPDATA%, policy key under HKLM/HKCU)
    "chrome": (r"Google\Chrome\User Data", r"Software\Policies\Google\Chrome"),
    "edge": (r"Microsoft\Edge\User Data", r"Software\Policies\Microsoft\Edge"),
}


def read_policy(key: str, name: str):
    """A browser policy value (machine policy wins over user policy), or None."""
    if sys.platform != "win32":
        return None
    import winreg

    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, key) as k:
                return winreg.QueryValueEx(k, name)[0]
        except OSError:
            continue
    return None


def browser_download_settings(name: str) -> tuple[list[Path], bool]:
    """(default download folders, asks where to save each file) for one browser.

    Reads every profile's Preferences ("Ask where to save each file before
    downloading" is download.prompt_for_download) and the browser's policies,
    which override the profile settings.
    """
    profiles, policy_key = BROWSERS[name]
    dirs, asks = [], False
    local = os.environ.get("LOCALAPPDATA")
    if local:
        for prefs in Path(local, profiles).glob("*/Preferences"):
            try:
                dl = json.loads(prefs.read_text(encoding="utf-8")).get("download", {})
            except (OSError, ValueError):
                continue
            if dl.get("default_directory"):
                dirs.append(Path(dl["default_directory"]))
            asks = asks or bool(dl.get("prompt_for_download"))

    policy_dir = read_policy(policy_key, "DownloadDirectory")
    if policy_dir:
        dirs = [Path(os.path.expandvars(str(policy_dir)))]
    policy_ask = read_policy(policy_key, "PromptForDownloadLocation")
    if policy_ask is not None:
        asks = bool(policy_ask)
    return dirs, asks


def download_settings() -> dict:
    """Default download folders (all browsers) and, per browser, whether it asks where to save."""
    dirs = [windows_downloads() or Path.home() / "Downloads"]
    asks = {}
    for name in BROWSERS:
        b_dirs, asks[name] = browser_download_settings(name)
        dirs += b_dirs
    unique = {}
    for d in dirs:
        unique.setdefault(os.path.normcase(str(d)), str(d))
    return {"downloads": list(unique.values()), "asks": asks}


def browse(initial: str | None) -> str | None:
    import tkinter
    from tkinter import filedialog

    root = tkinter.Tk()
    root.withdraw()
    root.attributes("-topmost", True)  # show above the browser
    start = initial if initial and Path(initial).is_dir() else str(ROOT)
    path = filedialog.askdirectory(parent=root, initialdir=start, title="Save download to folder")
    root.destroy()
    return str(Path(path)) if path else None


def handle(msg: dict) -> dict:
    cmd = msg.get("cmd")
    if cmd == "list":
        folders, logs = list_folders()
        return {"ok": True, "root": str(ROOT), "folders": [str(p) for p in folders],
                "logs": [str(p) for p in logs]}

    if cmd == "dirs":
        return {"ok": True, **download_settings()}

    if cmd == "browse":
        return {"ok": True, "path": browse(msg.get("initial"))}

    if cmd == "save":
        src = Path(msg.get("src", ""))
        if not src.is_file():
            raise FileNotFoundError(f"Downloaded file not found: {src}")
        action = msg.get("action", "move")
        if action == "logs":
            out, files = extract_logs(src, logs_dir(msg.get("dest", "")))
        elif action == "move":
            out = existing_dir(msg.get("dest", ""))
            files = [move(src, out, norm_ext(msg.get("ext")))]
        else:
            raise ValueError(f"Unknown action: {action!r}")
        removed = remove_source(src)
        log.info("%s -> %s (%s): %s", src.name, out, action, ", ".join(f.name for f in files))
        reply = {"ok": True, "out": str(out), "files": [f.name for f in files]}
        if not removed:
            reply["note"] = f"Saved, but {src.name} is still open in another program, so a copy stayed in Downloads."
        return reply

    if cmd == "open":
        folder = existing_dir(msg.get("path", ""))
        if msg.get("sub") == LOGS_OUT and (folder / LOGS_OUT).is_dir():
            folder = folder / LOGS_OUT
        if sys.platform == "win32":
            os.startfile(folder)  # noqa: S606 - opens Explorer on an existing folder
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(folder)])
        else:
            subprocess.Popen(["xdg-open", str(folder)])
        return {"ok": True}

    raise ValueError(f"Unknown command: {cmd!r}")


def read_message():
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    (length,) = struct.unpack("<I", raw_len)
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))


def send_message(obj: dict) -> None:
    data = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def main() -> None:
    setup_logging()
    while True:
        msg = read_message()
        if msg is None:
            break
        try:
            reply = handle(msg)
        except Exception as e:  # report every failure back to the extension
            log.error("%s failed: %s", msg.get("cmd"), e)
            reply = {"ok": False, "error": str(e)}
        send_message(reply)


if __name__ == "__main__":
    main()
