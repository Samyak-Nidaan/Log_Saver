// Colours, line numbers, highlighted problem lines and a fix card around the formatter's <textarea>s.
// The coloured text and highlights are drawn behind the textarea in the same font, and the
// textarea's own text is made transparent; only the lines on screen are drawn, so large logs
// stay quick. The textarea doesn't wrap, so every line is LINE px high.
import { colorize } from "./colors.js";
import { applyEdits } from "./lint.js";

const LINE = 20; // px, same as line-height in style.css
const PAD = 10; // px, the textarea's padding
const FAR = 3000; // columns after which text isn't measured, just counted
const COLOR_MAX = 2_000_000; // longer text stays plain
const TYPING_MAX = 200_000; // longer text is plain while typing, coloured when it pauses

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined));
  return n;
};

export function createEditor({ root, box, gutter, marks, card = el("div", { hidden: true }) }) {
  let starts = [0]; // where each line starts
  let kind = "";
  let colors = []; // [from, to, class], from colorize
  let colored = false;
  let length = 0; // of the text the problems were found in, to notice edits
  let current = true; // the problems are about the text as it is now
  let problems = [];
  let active = null; // the problem the card is about
  let dismissed = "";
  let cardTimer;

  const lineAt = (pos) => {
    let lo = 0;
    let hi = starts.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid;
    }
    return lo; // from 0
  };
  const lineEnd = (line) => (line + 1 < starts.length ? starts[line + 1] - 1 : box.value.length);
  const idOf = (p) => (p ? `${p.message}@${lineAt(p.from)}` : "");

  // Split into lines and colours again. The text is transparent once coloured, so this has
  // to happen on every keystroke (or switch the colours off).
  function read(max) {
    const text = box.value;
    starts = [0];
    let odd = false; // a very long line with tabs or wide letters can't be placed by counting
    for (let i = text.indexOf("\n"), from = 0; ; i = text.indexOf("\n", from)) {
      const end = i < 0 ? text.length : i;
      if (end - from > FAR && !odd) odd = /[^\x20-\x7e\r]/.test(text.slice(from, end));
      if (i < 0) break;
      starts.push(from = i + 1);
    }
    colored = !!kind && !!text && !odd && text.length <= max;
    colors = colored ? colorize(kind, text) : [];
    if (root.classList.contains("colored") !== colored) root.classList.toggle("colored", colored);
  }

  function drawText(first, last, y) {
    const text = box.value;
    let k = 0; // first colour that ends after the start of the first line
    for (let hi = colors.length; k < hi;) {
      const mid = (k + hi) >> 1;
      if (colors[mid][1] <= starts[first]) k = mid + 1;
      else hi = mid;
    }
    for (let line = first; line <= last; line++) {
      let from = starts[line];
      let end = lineEnd(line);
      const row = el("div", { className: "row-text" });
      if (end - from > FAR) { // only the part on screen
        const skip = Math.max(0, Math.floor(box.scrollLeft / charWidth()) - 20);
        row.style.paddingLeft = `${skip}ch`;
        from = Math.min(end, from + skip);
        end = Math.min(end, from + Math.ceil(box.clientWidth / charWidth()) + 60);
      }
      while (k > 0 && colors[k - 1][1] > from) k--;
      while (k < colors.length && colors[k][1] <= from) k++;
      let pos = from;
      for (let c = k; c < colors.length && colors[c][0] < end; c++) {
        const a = Math.max(colors[c][0], pos);
        const b = Math.min(colors[c][1], end);
        if (a > pos) row.append(text.slice(pos, a));
        row.append(el("span", { className: colors[c][2], textContent: text.slice(a, b) }));
        pos = b;
      }
      if (pos < end) row.append(text.slice(pos, end));
      row.style.transform = `translate(${PAD - box.scrollLeft}px, ${y(line)}px)`;
      marks.append(row);
    }
  }

  let ch = 0;
  function charWidth() {
    if (!ch) {
      const probe = el("div", { className: "row-text", textContent: "0".repeat(100) });
      marks.append(probe);
      ch = probe.getBoundingClientRect().width / 100 || 7;
      probe.remove();
    }
    return ch;
  }

  function draw() {
    // Before anything is measured: a new width later would lay out the whole text twice.
    const width = `calc(${String(starts.length).length}ch + 20px)`;
    if (gutter.style.width !== width) gutter.style.width = width;
    const top = box.scrollTop;
    const first = Math.max(0, Math.floor((top - PAD) / LINE));
    const last = Math.min(starts.length - 1, first + Math.ceil(box.clientHeight / LINE) + 1);
    const y = (line) => PAD + line * LINE - top;

    const worst = new Map(); // line -> severity
    const shown = [];
    for (const p of problems) {
      const line = lineAt(p.from);
      if (line < first || line > last) continue;
      if (p.severity === "error" || !worst.has(line)) worst.set(line, p.severity);
      shown.push([p, line]);
    }

    gutter.replaceChildren();
    for (let line = first; line <= last; line++) {
      const n = el("div", { className: `ln ${worst.get(line) || ""}`, textContent: line + 1 });
      n.style.top = `${y(line)}px`;
      if (worst.has(line)) {
        n.title = problems.filter((p) => lineAt(p.from) === line).map((p) => p.message).join("\n");
        n.onclick = () => show(problems.find((p) => lineAt(p.from) === line));
      }
      gutter.append(n);
    }

    marks.replaceChildren();
    for (const [line, severity] of worst) {
      const band = el("div", { className: `band ${severity}` });
      band.style.top = `${y(line)}px`;
      marks.append(band);
    }
    if (colored) drawText(first, last, y);
    const text = box.value;
    let activeMark = null;
    for (const [p, line] of shown) {
      const from = starts[line];
      const col = p.from - from;
      const end = Math.max(p.from + 1, Math.min(p.to, lineEnd(line), p.from + FAR));
      const squiggle = el("u", { className: p.severity, textContent: text.slice(p.from, end).replace(/[\r\n]/g, "") || " " });
      const row = el("div", { className: "row-mark" }, col <= FAR ? text.slice(from, p.from) : null, squiggle);
      if (col > FAR) row.style.paddingLeft = `${col}ch`;
      row.style.transform = `translate(${PAD - box.scrollLeft}px, ${y(line)}px)`;
      marks.append(row);
      if (p === active) activeMark = squiggle;
    }
    placeCard(activeMark, y);
    return activeMark;
  }

  // Right under the problem line; above it when there's no room, or when it would cover the line being typed.
  function placeCard(mark, y) {
    if (card.hidden || !active) return;
    const line = lineAt(active.from);
    const height = root.clientHeight;
    if (!mark || y(line) < -LINE || y(line) > height - LINE) { card.style.visibility = "hidden"; return; }
    card.style.visibility = "";
    const h = card.offsetHeight;
    const below = y(line) + LINE + 3;
    const above = y(line) - h - 3;
    const caret = document.activeElement === box ? lineAt(box.selectionStart) : -1;
    const covers = caret > line && y(caret) < below + h;
    const top = (below + h <= height && !(covers && above >= 0)) || above < 0 ? below : above;
    card.style.top = `${Math.max(4, Math.min(top, height - h - 4))}px`;
    const x = mark.getBoundingClientRect().left - root.getBoundingClientRect().left;
    card.style.left = `${Math.max(gutter.offsetWidth + 6, Math.min(x - 12, root.clientWidth - card.offsetWidth - 18))}px`;
  }

  // The change, with a few characters around it: ' "a": 1[,] '
  function preview(fix) {
    const out = el("div", { className: "preview" });
    const text = box.value;
    if (fix.edits.some((e) => e.to - e.from > 200)) return null;
    for (const e of fix.edits.slice(0, 3)) {
      const line = lineAt(e.from);
      const a = Math.max(starts[line], e.from - 16);
      const b = Math.min(Math.max(lineEnd(lineAt(e.to)), e.to), e.to + 16);
      const flat = (s) => s.replace(/\r?\n/g, "⏎").replace(/\t/g, "→");
      out.append(el("code", {},
        (a > starts[line] ? "…" : "") + flat(text.slice(a, e.from)).trimStart(),
        e.to > e.from ? el("del", { textContent: flat(text.slice(e.from, e.to)) }) : null,
        e.text ? el("ins", { textContent: flat(e.text) }) : null,
        flat(text.slice(e.to, b)).trimEnd() + (b < lineEnd(lineAt(e.to)) ? "…" : "")));
    }
    if (fix.edits.length > 3) out.append(el("span", { textContent: `and ${fix.edits.length - 3} more` }));
    return out;
  }

  function fillCard() {
    card.hidden = !active;
    if (!active) return;
    const p = active;
    const i = problems.indexOf(p);
    card.className = `fix-card ${p.severity}`;
    card.replaceChildren(...[
      el("div", { className: "msg" },
        el("b", { textContent: `Line ${lineAt(p.from) + 1}: ` }), p.message,
        el("button", { className: "x", type: "button", title: "Hide", ariaLabel: "Hide", textContent: "×", onclick: hide })),
      p.fix ? preview(p.fix) : null,
      p.fix || problems.length > 1 ? el("div", { className: "acts" },
        p.fix ? el("button", { className: "btn primary", type: "button", textContent: p.fix.label, onclick: () => applyFix(p) }) : null,
        problems.length > 1 ? el("button", { className: "linkish", type: "button", textContent: `Next (${i + 1} of ${problems.length})`, onclick: () => step(1) }) : null) : null,
    ].filter(Boolean));
  }

  function hide() {
    dismissed = idOf(active);
    card.hidden = true;
    box.focus();
  }

  // Bring a problem into view and explain it.
  function show(p, focus = true) {
    if (!p) return;
    clearTimeout(cardTimer);
    dismissed = "";
    active = p;
    fillCard();
    const line = lineAt(p.from);
    const y = PAD + line * LINE - box.scrollTop;
    if (y < 0 || y + LINE + card.offsetHeight > box.clientHeight) box.scrollTop = Math.max(0, PAD + (line - 1) * LINE);
    const mark = draw();
    if (mark) {
      const x = mark.getBoundingClientRect().left - box.getBoundingClientRect().left;
      if (x < 0 || x > box.clientWidth - 40) box.scrollLeft = Math.max(0, box.scrollLeft + x - box.clientWidth / 3);
    }
    if (focus) {
      box.focus({ preventScroll: true });
      const { scrollTop, scrollLeft } = box;
      box.setSelectionRange(p.from, p.from);
      box.scrollTop = scrollTop;
      box.scrollLeft = scrollLeft;
    }
    draw();
  }

  function step(by) {
    if (!problems.length) return;
    const i = active ? problems.indexOf(active) : by > 0 ? -1 : 0;
    show(problems[(i + by + problems.length) % problems.length]);
  }

  // Edit through the browser's own editing, so Ctrl+Z undoes it.
  function change(from, to, text) {
    if (box.value.slice(from, to) === text) return;
    box.focus({ preventScroll: true });
    const { scrollTop, scrollLeft } = box;
    box.setSelectionRange(from, to);
    // As a command, so Ctrl+Z undoes it. insertText goes line by line (minutes for a few
    // thousand lines); escaped HTML puts the same text in at once.
    const want = box.value.slice(0, from) + text + box.value.slice(to);
    if (want.length < 1_000_000) {
      if (!text) document.execCommand("delete");
      else if (!text.includes("\n")) document.execCommand("insertText", false, text);
      else document.execCommand("insertHTML", false, text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
    }
    if (box.value !== want) {
      box.value = want;
      box.setSelectionRange(from + text.length, from + text.length);
      box.dispatchEvent(new Event("input"));
    }
    box.scrollTop = scrollTop;
    box.scrollLeft = scrollLeft;
  }

  function applyFix(p) {
    if (!current) return; // typed since: new fixes are on their way
    const from = Math.min(...p.fix.edits.map((e) => e.from));
    const to = Math.max(...p.fix.edits.map((e) => e.to));
    const edits = p.fix.edits.map((e) => ({ ...e, from: e.from - from, to: e.to - from }));
    change(from, to, applyEdits(box.value.slice(from, to), edits));
    api.onfix?.();
  }

  const pick = () => {
    const caret = document.activeElement === box ? lineAt(box.selectionStart) : -1;
    return problems.find((p) => lineAt(p.from) === caret) || problems.find((p) => p.severity === "error") || null;
  };

  const api = {
    onfix: null,
    // The text or its problems changed. jump: go to the first problem (after a paste or a fix);
    // otherwise the card waits until typing pauses.
    update(newKind, list = [], jump = false) {
      cancelAnimationFrame(frame);
      frame = 0;
      kind = newKind;
      read(COLOR_MAX);
      length = box.value.length;
      current = true;
      problems = list;
      clearTimeout(cardTimer);
      if (jump && list.length) { show(list.find((p) => p.severity === "error") || list[0], false); return; }
      const next = pick();
      if (next && active && !card.hidden && idOf(next) === idOf(active)) { active = next; fillCard(); } // same one: keep it up
      else {
        active = null;
        card.hidden = true;
        if (next && idOf(next) !== dismissed) {
          cardTimer = setTimeout(() => { active = next; fillCard(); draw(); }, 700);
        }
      }
      draw();
    },
    step,
    change,
  };

  box.addEventListener("scroll", draw, { passive: true });
  let frame = 0;
  box.addEventListener("input", () => { // may fire many times for one edit; redraw once, before the next paint
    current = false;
    frame ||= requestAnimationFrame(typed);
  });
  function typed() {
    frame = 0;
    read(TYPING_MAX);
    // Keep the highlights on their lines until the text is checked again.
    const added = box.value.length - length;
    const at = box.selectionStart - Math.max(0, added);
    problems = problems.map((p) => (p.from >= at ? { ...p, from: Math.max(at, p.from + added), to: Math.max(at, p.to + added) } : p))
      .filter((p) => p.from < box.value.length);
    if (!card.hidden) { card.hidden = true; active = null; }
    length = box.value.length;
    draw();
  }
  // On the next frame: draw() can change the line numbers' width, and so the size being
  // observed, which the browser reports as an error ("ResizeObserver loop completed…").
  let resized = 0;
  new ResizeObserver(() => {
    ch = 0;
    resized ||= requestAnimationFrame(() => { resized = 0; draw(); });
  }).observe(box);
  // Clicking or moving onto a problem line explains that line.
  const moved = () => {
    if (!problems.length) return;
    const caret = lineAt(box.selectionStart);
    const p = problems.find((q) => lineAt(q.from) === caret);
    if (p && (!active || card.hidden || lineAt(active.from) !== caret)) { dismissed = ""; clearTimeout(cardTimer); active = p; fillCard(); draw(); }
  };
  box.addEventListener("click", moved);
  box.addEventListener("keyup", (e) => { if (/^(Arrow|Page|Home|End)/.test(e.key)) moved(); });
  card.addEventListener("mousedown", (e) => e.preventDefault()); // keep the cursor in the text
  return api;
}
