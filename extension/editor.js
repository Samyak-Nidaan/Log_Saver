// Line numbers, highlighted problem lines and a fix card around the formatter's <textarea>.
// The highlights are drawn behind the (transparent) textarea in the same font; only the lines
// on screen are drawn, so large logs stay quick. The textarea doesn't wrap, so every line is LINE px high.
import { applyEdits } from "./lint.js";

const LINE = 20; // px, same as line-height in style.css
const PAD = 10; // px, the textarea's padding
const FAR = 3000; // columns after which text isn't measured, just counted

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined));
  return n;
};

export function createEditor({ root, box, gutter, marks, card }) {
  let starts = [0]; // where each line starts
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

  function draw() {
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

    gutter.style.width = `calc(${String(starts.length).length}ch + 20px)`;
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
    const ok = text.length + to - from < 300_000 && document.execCommand(text ? "insertText" : "delete", false, text);
    if (!ok) {
      box.setRangeText(text, from, to, "end");
      box.dispatchEvent(new Event("input"));
    }
    box.scrollTop = scrollTop;
    box.scrollLeft = scrollLeft;
  }

  function applyFix(p) {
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
    update(list, jump = false) {
      starts = [0];
      const text = box.value;
      for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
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
  new ResizeObserver(draw).observe(box);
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
