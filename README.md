# Log Saver (Chrome / Edge extension)

Asks where to save each download and files it there, straight from the browser.
`zip_watcher.py` does not need to be running.

Browsers can only write to their own Downloads folder, so the extension uses a small
native helper (`native_host/log_saver_host.py`) to do the work.

## The "Save download" panel

Opens **as soon as a download starts** (every download by default; limit it in the
popup, for example `.zip, .dat`), so you pick the folder while the file is still
downloading:

1. Click the site's download button: the panel opens with a progress bar.
2. Pick the folder (and type) and click **Save** / **Extract**. If the download is
   still running, the button says *Waiting for download…*.
3. The moment the download finishes, the file is moved (or extracted) into that folder.
   You can close the panel before then; it is still filed. **Don't file it** cancels.

Chrome and Edge only let extensions write to the Downloads folder, so the file is
always written there first and moved out the instant it is complete; it never has to
be filed by hand. If the download is cancelled or fails, nothing is moved and the
panel says so. If the browser's safety scan or an antivirus is still holding the file,
Log Saver waits up to 10 seconds for it; if it is still locked after that, the file is
saved and the panel notes that a copy stayed in Downloads.

Choose how the panel appears in the popup under **Show as**:

- **Sidebar** (default): docked to the right edge of the page you are on. The page
  stays visible and usable; nothing is dimmed or blocked.
- **Small window**: a compact window at the top-right of the browser window.

Pages that can't host the sidebar (`chrome://` / `edge://` pages, the web store, the
PDF viewer, pages that block frames) get the small window. Several downloads at once
are shown one after another. (The browser's built-in side panel can't be used: browsers
only let an extension open it from a click, not when a download starts.)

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
- **What should happen?** (zips): **Extract the files** or **Keep as a zip**; see
  [Downloaded .zip files](#downloaded-zip-files).
- **Save as type** (`.dat` files): Keep .dat, .json, .xml, .txt, .log, .csv, or type any
  other. The last choice is remembered (first time: `.json`). Other files have it behind
  **Change file type…**.
- **Where to?**: every folder under the project folder (4 levels deep). Search matches
  every word (`acme res` → Acme-Corp › results). **Recent** folders are one click.
  The client named in the file is marked **Suggested** and pre-selected.
  **Browse…** opens a Windows folder picker for any other folder; the one you pick is
  selected straight away, so all that's left is **Save** (<kbd>Enter</kbd>). When a file
  doesn't name a client, the folder used last is pre-selected, including browsed ones.
- The footer says exactly what will happen, e.g. *Save acme_1796.json to Acme-Corp › results*.

Keyboard: <kbd>↑</kbd>/<kbd>↓</kbd> pick a folder, <kbd>Enter</kbd> save,
<kbd>Esc</kbd> close (the file stays in Downloads). Double-click a folder to save.

After saving it shows the files written, with **Open folder**. The file is removed
from Downloads. Existing files are never overwritten: saved files get ` (2)`,
extracted logs a `-2` tag. The ` (1)` the browser adds to a name already in Downloads
is dropped. Each save is recorded in `log_saver.log` in the project folder.

The toolbar popup opens the [formatter](#formatter-json-sql-xml), turns the panel on/off, picks Sidebar or Small window, sets which file types it asks about, lists
recent folders (click one to open it) and shows whether the helper is connected.

The theme is blue and orange on white, or on black when Windows / the browser is in dark mode.

## Downloaded .zip files

This is about zips you download while Log Saver is running (not about installing
Log Saver; for that see [Install](#install-per-user-per-machine)). When a `.zip`
starts downloading, the panel asks **What should happen?**

| Choice | Where it can go | What you get |
|---|---|---|
| **Extract the files** (default) | Any folder (or **Browse…**) | The files inside, renamed, in that folder (in a folder named `logs`: in its `Extracted` subfolder) |
| **Keep as a zip** | Any folder (or **Browse…**) | The `.zip` itself, unchanged |

Your last choice is remembered for the next zip. For **Extract the files** the
panel pre-selects the folder last used for the client named in the file, or that client's
`logs` folder (`acme_logs.zip` → Acme-Corp › logs), otherwise the last one you extracted to.

### Extract the files

This does what `zip_watcher.py` did, for any folder. Files go straight into the folder you
pick; only a folder named `logs` gets an `Extracted` subfolder (created if missing).

1. The zip is unpacked into a temporary folder there, so nothing half-written ever shows up.
2. Every file in the zip is kept, including files in subfolders, which are
   flattened into one folder. System junk is skipped: `__MACOSX\`, `.DS_Store`, `Thumbs.db`.
3. Files are renamed `<zip name>_<yyyyMMdd>_<HHmmss>`, with the time of extraction.
   Files are numbered in path order: the first has no number, then `_2`, `_3`…
4. `.dat` files become `.log`; other types keep their extension.
5. The zip is deleted from Downloads.

Example: `Acme-Corp.zip` containing `server.dat`, `app\worker.dat`, `notes.txt` and a
`__MACOSX\` folder, extracted into `Acme-Corp\logs` at 15:51:43 on 17 Dec 2026:

```
Acme-Corp\logs\Extracted\
├── Acme-Corp_20261217_155143.log      <- app\worker.dat
├── Acme-Corp_20261217_155143_2.txt    <- notes.txt
└── Acme-Corp_20261217_155143_3.log    <- server.dat
```

- **Client name** = the zip's file name. Name the zip after the client
  (`Acme-Corp.zip`) to get `Acme-Corp_…` files. The ` (1)` the browser adds to a
  repeated download (`Acme-Corp (1).zip`) is dropped.
- **Same client, same second**: nothing is overwritten. The second batch gets a `-2`
  tag (`Acme-Corp_20261217_155143-2.log`, `…-2_2.txt`, …).
- **Bad or empty zip**: nothing is extracted, the zip stays in Downloads, and the
  panel shows the error.

### Keep as a zip

The `.zip` is moved, unchanged, into the folder you pick and removed from Downloads.
If a zip with that name is already there, the new one is saved as `Acme-Corp (2).zip`.
File types can't be changed for zips. (If `zip_watcher.py` is still running and you
keep a zip in a `logs` folder, the watcher will extract it.)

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
  Strings (also `''%%''` and `N'…'`), quoted names (`"…"`, `[…]`, `` `…` ``), placeholders
  (`:id`, `@@x`, `${x}`) and comments are left untouched; `GO` stays on its own line.
- **Syntax colours** and line numbers in both panes: keywords, functions, strings, numbers,
  comments, keys and variables. Text over 2 MB stays plain, to keep typing quick.
- **Check result next to Input**: "✓ No problems", or the number of errors and warnings;
  click it to go to the next one.
- **Checks as you type** (linting). Every problem is highlighted on its own line, red for
  errors and orange for warnings, and a card on that line says what's wrong, shows the
  suggested change and applies it with one click (<kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes it).
  **Next problem** or <kbd>F8</kbd> moves on; **Fix all** applies every fix that has only one
  sensible answer. Guesses (a likely typo, where a string should end) are only ever applied
  one by one. The last good result stays visible, greyed out, until the text is valid.
  - JSON: missing or extra commas, brackets and quotes, single or curly quotes, unquoted keys,
    comments, `True` / `None`, backslashes, line breaks in strings, escaped JSON, duplicate keys.
  - XML: unclosed or mismatched tags, a plain `&` or `<`, unquoted or repeated attributes,
    HTML entities such as `&nbsp;`, more than one root element.
  - SQL: unclosed strings and brackets, extra or missing commas, curly quotes, mistyped keywords
    (`FORM`, `WHER`), `= NULL`, clauses in the wrong order, `CASE` without `END`, `JOIN` without
    `ON`, `UPDATE` / `DELETE` without `WHERE`. It doesn't know your tables or columns.
- **Copy** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd>), **Use as input**, and **Save as file…**,
  which downloads it as `formatted_<date>_<time>.json/.sql/.xml` so the Log Saver panel
  can file it into a client folder.

## Install (per user, per machine)

Log Saver offers the folders around it, so it must sit **directly inside the folder
that holds your client folders** (the *project folder*), next to a Python venv
(Python 3.10+, no packages needed):

```
Projects\Client\            <- project folder: client folders live here
├── .venv\                  <- python -m venv .venv
├── Acme-Corp\logs\ ...
└── log_saver\              <- Log Saver (from the ZIP or git clone)
    ├── extension\
    ├── native_host\
    └── install.ps1
```

Get the files with **either** option A or option B, then
[register and load it](#register-the-helper-and-load-the-extension).

### Option A: Download ZIP (no git needed)

1. On https://github.com/Samyak-Nidaan/Log_Saver click **Code → Download ZIP**.
   You get `Log_Saver-main.zip` in Downloads. (If Log Saver is already installed and
   its panel opens, click **Keep in Downloads**.)
2. **Unblock the ZIP** so Windows doesn't flag the scripts as "from the internet":
   right-click `Log_Saver-main.zip` → **Properties** → tick **Unblock** → **OK**. Or:
   ```powershell
   Unblock-File "$HOME\Downloads\Log_Saver-main.zip"
   ```
3. **Extract it into the project folder**: right-click the ZIP → **Extract All…** →
   **Browse…** → pick the project folder (e.g. `Projects\Client`) → **Extract**.
   Windows creates `Projects\Client\Log_Saver-main\`.
4. **Check the depth.** Open `Log_Saver-main`: you must see `extension`, `native_host`
   and `install.ps1` straight away. If you see another `Log_Saver-main` folder instead,
   move that inner folder up into the project folder and delete the empty outer one.
5. **Rename** `Log_Saver-main` to `log_saver` (recommended; the commands below use
   that name). Any name works, as long as the folder sits directly in the project folder.
6. Create the venv in the project folder, if it doesn't have one yet:
   ```powershell
   cd <project folder>
   python -m venv .venv
   ```

### Option B: git clone

```powershell
cd <project folder>
git clone https://github.com/Samyak-Nidaan/Log_Saver.git log_saver
python -m venv .venv
```

### Register the helper and load the extension

1. Register the helper with both browsers (run from the project folder):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\log_saver\install.ps1
   ```
   If it says *Python venv not found at …*, either the venv is missing (step A6) or
   Log Saver is one folder too deep (step A4): the path it shows is where it expects
   `.venv`.
2. Load the extension:
   - Chrome: `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick `log_saver\extension`.
   - Edge: `edge://extensions` → turn on **Developer mode** → **Load unpacked** → pick `log_saver\extension`.
3. Restart the browser.

Check it: click the Log Saver icon in the toolbar. The bottom line should say
**Helper connected** with the number of folders it found.

The extension ID is fixed (`mdjndcpppiiakicppjfghededjedanch`) by the `key` in
`manifest.json`, so the same helper registration works in both browsers and on
every machine.

### Updating

- **Installed from the ZIP:** download the ZIP again, unblock and extract it (steps
  A1–A4), delete the old `log_saver` folder and rename the new one to `log_saver`.
  Then **run `install.ps1` again**: deleting the old folder also deleted the helper's
  registration file. Finally click **Reload** on the extension card.
- **Installed with git:** `git pull` inside `log_saver`, then click **Reload** on
  the extension card.

Changes to the helper take effect on the next download; changes to `extension\`
need **Reload**. If you move or rename the project folder or the Log Saver folder,
run `install.ps1` again.

### Uninstall

Run `log_saver\uninstall.ps1`, remove the extension from `chrome://extensions` /
`edge://extensions`, then delete the `log_saver` folder.

## Notes

- Saving and extracting accept any existing folder.
- The sidebar needs the extension's *site access* to be "On all sites"
  (the default). If you restrict it, the small window is used instead.
