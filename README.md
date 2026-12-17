# Log Saver (Chrome / Edge extension)

Asks where to save each download and files it there, straight from the browser.
`zip_watcher.py` does not need to be running.

Browsers can only write to their own Downloads folder, so the extension uses a small
native helper (`native_host/log_saver_host.py`) to do the work.

## The "Save download" panel

Opens when a download finishes (every download by default; limit it in the popup,
for example `.zip, .dat`). Choose how it appears in the popup under **Show as**:

- **Sidebar** (default): docked to the right edge of the page you are on. The page
  stays visible and usable; nothing is dimmed or blocked.
- **Small window**: a compact window at the top-right of the browser window.

Pages that can't host the sidebar (`chrome://` / `edge://` pages, the web store, the
PDF viewer, pages that block frames) get the small window. Several downloads at once
are shown one after another. (The browser's built-in side panel can't be used: browsers
only let an extension open it from a click, not when a download finishes.)

**The panel stays away when the browser already handles the location:**

- the browser is set to **Ask where to save each file before downloading**
  (`edge://settings/downloads` / `chrome://settings/downloads`, or the
  `PromptForDownloadLocation` policy), so it showed its own Save As, or
- the file was saved **outside the default download folder** (e.g. *Save link as…*).
  The default folder is the Windows Downloads folder plus any default set in
  Chrome / Edge settings or the `DownloadDirectory` policy.

Turn this off in the popup with *Stay out of the way when the browser picks the
location*. When the browser asks for every file, the popup says so, since Log Saver
will then never appear; turn the browser setting off to use Log Saver instead.

- **File card**: name, size and the site it came from.
- **What should happen?** (zips): **Extract as logs** (default) lists only `logs`
  folders; the zip is extracted into `<logs>\Extracted` and the files renamed
  `Client_yyyyMMdd_HHmmss.ext` (`_2`, `_3`… for extra files, `.dat` → `.log`), same as
  `zip_watcher.py`. **Keep as a zip** saves the `.zip` to any folder.
- **Save as type** (`.dat` files): Keep .dat, .json, .xml, .txt, .log, .csv, or type any
  other. The last choice is remembered (first time: `.json`). Other files have it behind
  **Change file type…**.
- **Where to?**: every folder under the project folder (4 levels deep). Search matches
  every word (`acme res` → Acme-Corp › results). **Recent** folders are one click.
  The client named in the file is marked **Suggested** and pre-selected.
  **Browse…** opens a Windows folder picker for any other folder.
- The footer says exactly what will happen, e.g. *Save acme_1796.json to Acme-Corp › results*.

Keyboard: <kbd>↑</kbd>/<kbd>↓</kbd> pick a folder, <kbd>Enter</kbd> save,
<kbd>Esc</kbd> close (the file stays in Downloads). Double-click a folder to save.

After saving it shows the files written, with **Open folder**. The file is removed
from Downloads. Existing files are never overwritten: saved files get ` (2)`,
extracted logs a `-2` tag. The ` (1)` the browser adds to a name already in Downloads
is dropped. Each save is recorded in `log_saver.log` in the project folder.

The toolbar popup turns the panel on/off, picks Sidebar or Small window, sets which file types it asks about, lists
recent folders (click one to open it) and shows whether the helper is connected.

The theme is blue and orange on white, or on black when Windows / the browser is in dark mode.

## Install (per user, per machine)

The helper offers the folders around it, so clone this repo **into the folder that
holds your client folders**, and give that folder a Python venv (Python 3.10+, no
packages needed):

```
Projects\Client\            <- project folder: client folders live here
├── .venv\                  <- python -m venv .venv
├── Acme-Corp\logs\ ...
└── log_saver\              <- this repo
```

```powershell
cd <project folder>
git clone https://github.com/Samyak-Nidaan/Log_Saver.git log_saver
python -m venv .venv
```

1. Register the helper with both browsers:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\log_saver\install.ps1
   ```
2. Load the extension:
   - Chrome: `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick `log_saver\extension`.
   - Edge: `edge://extensions` → turn on **Developer mode** → **Load unpacked** → pick `log_saver\extension`.
3. Restart the browser.

After changing files in `extension\`, click **Reload** on the extension card.
Changes to the helper take effect on the next download.

The extension ID is fixed (`mdjndcpppiiakicppjfghededjedanch`) by the `key` in
`manifest.json`, so the same helper registration works in both browsers and on
every machine. If you move the project folder, run `install.ps1` again.

Remove with `log_saver\uninstall.ps1` and by removing the extension in each browser.

## Notes

- "Extract as logs" only accepts folders named `logs`; plain saves accept any existing folder.
- A bad zip is left in Downloads and the error is shown.
- The sidebar needs the extension's *site access* to be "On all sites"
  (the default). If you restrict it, the small window is used instead.
