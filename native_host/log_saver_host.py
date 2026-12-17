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
  {"cmd": "dirs"}  -> {"ok": true, "downloads": [<default download folders>]}
      The Windows Downloads folder plus any default folder set in Chrome / Edge
      profiles. A download saved anywhere else was placed there by the user.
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
import zipfile
from datetime import datetime
from pathlib import Path

# ===== CONFIG =====
# Folder whose subfolders are offered as destinations: the project folder (two levels up).
ROOT = Path(__file__).resolve().parents[2]
LIST_DEPTH = 4  # how deep under ROOT to list folders
LOGS_NAME = "logs"  # folders with this name (case-insensitive) can take "logs" extraction
LOGS_OUT = "Extracted"  # output subfolder inside a logs folder
LOGS_MAP = {".dat": ".log"}  # type change applied when extracting logs
SKIP_DIRS = {".venv", ".git", "node_modules", "__pycache__", "log_saver"}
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
        dirnames[:] = [n for n in dirnames if not skip_dir(n)]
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


def move(src: Path, folder: Path, ext: str) -> Path:
    """Copy under a temp name, rename into place, delete the source."""
    dest = free_name(folder, BROWSER_DUP.sub("", src.stem), ext or src.suffix)
    tmp = dest.with_name(dest.name + ".part")
    shutil.copy2(src, tmp)
    os.replace(tmp, dest)
    src.unlink()
    return dest


def extract_logs(src: Path, folder: Path) -> tuple[Path, list[Path]]:
    out = folder / LOGS_OUT
    out.mkdir(exist_ok=True)
    written = []
    with tempfile.TemporaryDirectory(dir=out, prefix="_tmp_") as tmp:
        if src.suffix.lower() == ".zip":
            try:
                with zipfile.ZipFile(src) as zf:
                    zf.extractall(tmp)
            except zipfile.BadZipFile:
                raise ValueError(f"Not a valid zip, left in Downloads: {src.name}") from None
        else:
            shutil.copy2(src, Path(tmp) / src.name)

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

    src.unlink()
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


def browser_download_dirs() -> list[Path]:
    """Default download folders set in Chrome / Edge settings, every profile."""
    local = os.environ.get("LOCALAPPDATA")
    if not local:
        return []
    found = []
    for base in (r"Google\Chrome\User Data", r"Microsoft\Edge\User Data"):
        for prefs in Path(local, base).glob("*/Preferences"):
            try:
                d = json.loads(prefs.read_text(encoding="utf-8")).get("download", {}).get("default_directory")
            except (OSError, ValueError):
                continue
            if d:
                found.append(Path(d))
    return found


def download_dirs() -> list[str]:
    dirs = [windows_downloads() or Path.home() / "Downloads", *browser_download_dirs()]
    unique = {}
    for d in dirs:
        unique.setdefault(os.path.normcase(str(d)), str(d))
    return list(unique.values())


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
        return {"ok": True, "downloads": download_dirs()}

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
        log.info("%s -> %s (%s): %s", src.name, out, action, ", ".join(f.name for f in files))
        return {"ok": True, "out": str(out), "files": [f.name for f in files]}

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
