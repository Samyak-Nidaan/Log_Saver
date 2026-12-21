# Log Saver (Chrome / Edge extension) — no-helper version

Files each download **straight into the client folder you pick**, from the browser.
Nothing to install besides the extension: no Python, no PowerShell, no helper program.

How it works: the browser's download folder is set to your **project folder** (the one
that holds the client folders). When a download starts, Log Saver asks where it goes
and tells the browser to write it directly into that subfolder. Files never pass
through Downloads. Unzipping and file-type changes are done by the extension itself,
with access to the project folder that you grant once.

> This is the `no-helper` branch. The `main` branch uses a small Python helper instead,
> which allows any destination folder but needs Python and `install.ps1`.

## Set up (once per browser)

1. **Install the extension**
   - From a store listing (when published): click **Add to Chrome / Add to Edge**.
   - Or from this repo: `chrome://extensions` / `edge://extensions` → turn on
     **Developer mode** → **Load unpacked** → pick the `extension` folder.
     (Download the repo with **Code → Download ZIP** and extract it anywhere; it no
     longer has to sit inside the project folder.)
2. The **Set up Log Saver** page opens by itself (later: toolbar icon → **Setup…**):
   1. **Choose your project folder**, e.g. `Projects\Client`.
   2. **Allow access** so Log Saver can list folders, unzip logs and change types.
      If the browser offers **Allow on every visit**, choose it.
   3. **Make the browser save downloads there too.** This is the browser's own setting,
      separate from step 1: click **Open download settings**, next to **Location** click
      **Change** and pick the same project folder, and turn off **Ask me where to save
      each file before downloading**. Come back to the setup tab and it checks by itself
      (or click **Check**): Log Saver downloads a tiny test file to confirm, and deletes it.
      Until this step passes, downloads keep going to Downloads.

The toolbar icon shows an orange **!** until setup is complete, or if the browser's
download location is changed away from the project folder later (Log Saver then stays
out of the way and downloads behave normally).

## The "Save download" panel

Opens **as soon as a download starts** (every download by default; limit it in the
popup, for example `.zip, .dat`):

1. Click the site's download button: the panel opens with a progress bar. The browser
   holds the file's name and location until you choose.
2. Pick the folder (and type) and click **Save** / **Extract**.
3. The browser writes the file directly into that folder. Zips you extract are
   unpacked the moment they finish. You can close the panel meanwhile.

**Leave unfiled** (or <kbd>Esc</kbd> / ×) puts the download in `_Unfiled` in the
project folder. Downloads whose type you excluded in the popup go there too. If no
panel answers for about 25 seconds (for example the page was closed), the download is
released to `_Unfiled`; picking a folder in the panel afterwards still moves it there.

Choose how the panel appears in the popup under **Show as**:

- **Sidebar** (default): docked to the right edge of the page you are on. The page
  stays visible and usable.
- **Small window**: a compact window at the top-right of the browser window.

Pages that can't host the sidebar (`chrome://` / `edge://` pages, the web store, the
PDF viewer, pages that block frames) get the small window.

- **File card**: name, progress or size, and the site it came from.
- **What should happen?** (zips): **Extract as logs** or **Keep as a zip**; see
  [Downloaded .zip files](#downloaded-zip-files-extract-as-logs).
- **Save as type**: Keep, .json, .xml, .txt, .log, .csv, or type any other. For `.dat`
  files it is shown straight away and the last choice is remembered (first time:
  `.json`); other files have it behind **Change file type…**.
- **Where to?**: every folder in the project folder (4 levels deep). Search matches
  every word (`acme res` → Acme-Corp › results). **Recent** folders are one click. The
  client named in the file is marked **Suggested** and pre-selected.
- The footer says exactly what will happen, e.g. *Save acme_1796.json to Acme-Corp › results*.

Keyboard: <kbd>↑</kbd>/<kbd>↓</kbd> pick a folder, <kbd>Enter</kbd> save,
<kbd>Esc</kbd> leave unfiled. Double-click a folder to save.

When it's done the panel lists the files written. **Show in folder** opens Explorer
at the file (for extracted logs: **Open project folder**). Existing files are never
overwritten: the browser adds ` (1)` to a repeated name, extracted logs get a `-2` tag.

The toolbar popup opens the [formatter](#formatter-json-sql-xml), turns the panel on/off, picks Sidebar or Small window, sets which
file types it asks about, lists recent folders and shows whether setup is complete.

The theme is blue and orange on white, or on black in dark mode.

## Downloaded .zip files (Extract as logs)

When a `.zip` starts downloading, the panel asks **What should happen?**

| Choice | Where it can go | What you get |
|---|---|---|
| **Extract as logs** (default) | Only folders named `logs` (any client, up to 8 levels deep) | The files inside, renamed, in `<logs>\Extracted` |
| **Keep as a zip** | Any folder in the project folder | The `.zip` itself, unchanged |

Your last choice is remembered for the next zip. For **Extract as logs** the panel
pre-selects the `logs` folder of the client named in the file (`acme_logs.zip` →
Acme-Corp › logs), otherwise the last one you used.

### Extract as logs

This does what `zip_watcher.py` did:

1. The zip downloads into a temporary `_tmp_…` folder inside `<logs>\Extracted`
   (which `zip_watcher.py` ignores), so nothing half-written shows up.
2. When the download finishes, every file in the zip is unpacked, including files in
   subfolders, which are flattened into `Extracted`. System junk is skipped:
   `__MACOSX\`, `.DS_Store`, `Thumbs.db`.
3. Files are renamed `<zip name>_<yyyyMMdd>_<HHmmss>`, with the time of extraction.
   Files are numbered in path order: the first has no number, then `_2`, `_3`…
4. `.dat` files become `.log`; other types keep their extension.
5. The zip and the temporary folder are deleted.

Example: `Acme-Corp.zip` containing `server.dat`, `app\worker.dat`, `notes.txt` and a
`__MACOSX\` folder, extracted into `Acme-Corp\logs` at 15:51:43 on 17 Dec 2026:

```
Acme-Corp\logs\Extracted\
├── Acme-Corp_20261217_155143.log      <- app\worker.dat
├── Acme-Corp_20261217_155143_2.txt    <- notes.txt
└── Acme-Corp_20261217_155143_3.log    <- server.dat
```

- **Client name** = the zip's file name. The ` (1)` a browser adds to a repeated
  download is dropped.
- **Same client, same second**: nothing is overwritten; the second batch gets a `-2` tag.
- **Bad, empty, encrypted or ZIP64 zip** (over 4 GB): nothing is extracted, the zip
  is moved to `_Unfiled`, and the panel shows the error.

## Formatter (JSON, SQL, XML)

Click the Log Saver icon → **Open formatter**, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>
(change the shortcut at `chrome://extensions/shortcuts` / `edge://extensions/shortcuts`).
It opens in the browser's **side panel**, next to the page you're on, and stays open as you
switch tabs. Paste text, or drop a file on it, and it is formatted as you type; input sits
above output. The text is kept if you close the panel (until the browser closes). For long
text, the ↗ button opens the same formatter in a full tab, side by side, with your text.
Everything runs inside the extension; nothing is sent anywhere.

- **Auto** detects JSON, SQL or XML; or pick one. Indent with 2 spaces, 4 spaces or a
  tab, or **Minify** to one line. SQL keywords are UPPERCASED (switch off to keep case).
- **JSON** keeps values exactly as written (long IDs keep every digit, `1.50` stays
  `1.50`). Logs with one JSON object per line are formatted object by object, and a
  JSON string that contains JSON (`"{\"a\":1}"`) is unescaped first.
- **XML** keeps the declaration, comments, CDATA and entities as typed. Elements with
  only text stay on one line.
- **SQL** puts each clause on its own line with its contents indented, one column per
  line, `AND` / `OR` and joins on their own lines, subqueries and `CASE` indented.
  Strings, quoted names (`"…"`, `[…]`, `` `…` ``) and comments are left untouched.
- **Errors** name the line and column (e.g. *missing "," at the end of line 4*);
  **Show in input** jumps there. The last good result stays visible, greyed out.
- **Copy** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd>), **Use as input**, and **Save as file…**,
  which downloads it as `formatted_<date>_<time>.json/.sql/.xml` so the Log Saver panel
  can file it into a client folder.

## Compared with the `main` branch (Python helper)

| | `no-helper` (this branch) | `main` |
|---|---|---|
| Install | Extension only, plus the 3-step setup page | Extension + Python venv + `install.ps1` |
| Where files go first | Straight into the chosen folder | Downloads, then moved |
| Destinations | Folders inside the project folder | Any folder (**Browse…**) |
| Browser download folder | Must be the project folder | Anything |
| "Ask where to save each file" | Should be off (otherwise the browser's dialog also appears, pre-filled with Log Saver's choice) | Respected: Log Saver stays away |
| Open a folder in Explorer | Only the saved file's folder / the project folder | Any folder |
| Access after a browser restart | May need one click on **Allow access** | Always works |
| Save log | None | `log_saver.log` in the project folder |

## Notes

- If access to the project folder lapses (e.g. after a restart), the panel and popup
  say so with a button to the setup page. Zips that finished meanwhile are extracted
  as soon as access is allowed again.
- The sidebar needs the extension's *site access* to be "On all sites" (the default).
  If you restrict it, the small window is used instead.
- The extension ID is fixed (`mdjndcpppiiakicppjfghededjedanch`) by the `key` in
  `manifest.json` for unpacked installs. Remove the `key` before uploading to a store.
