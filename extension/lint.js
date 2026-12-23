// Checks pasted JSON, XML and SQL and suggests fixes. No libraries, no network.
//
// lint(kind, text) returns problems sorted by position:
//   { from, to, severity: "error" | "warning", message, fix? }
//   fix: { label, edits: [{ from, to, text }], guess? }
// "guess" marks fixes that may not be what was meant (closing a string, a likely typo);
// they are offered one by one and left out of "Fix all".
//
// Unlike the formatters, which stop at the first error, these carry on past each one.
import { isKeyword, nearWord, sqlTokens } from "./format.js";

const MAX_PROBLEMS = 200;

let lineStarts = [0];
function lineAt(pos) {
  let lo = 0;
  let hi = lineStarts.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= pos) lo = mid;
    else hi = mid;
  }
  return lo + 1;
}

export function lint(kind, text) {
  const found = [];
  lineStarts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  const add = (severity, from, to, message, fix) => {
    if (found.length < MAX_PROBLEMS * 5) found.push({ severity, from, to: Math.max(to, from), message, ...(fix && { fix }) });
  };
  ({ json: lintJSON, xml: lintXML, sql: lintSQL })[kind]?.(text, add);
  found.sort((a, b) => a.from - b.from || a.to - b.to);
  // After a JSON string that never closes, the rest is guesswork: show that one first.
  const open = kind === "json" ? found.findIndex((p) => /string is never closed/.test(p.message)) : -1;
  return found.slice(0, open < 0 ? MAX_PROBLEMS : Math.min(open + 1, MAX_PROBLEMS));
}

export function applyEdits(text, edits) {
  let out = "";
  let pos = 0;
  for (const e of [...edits].sort((a, b) => a.from - b.from || a.to - b.to)) {
    out += text.slice(pos, e.from) + e.text;
    pos = e.to;
  }
  return out + text.slice(pos);
}

// Apply every sure fix, checking again after each round because one fix can reveal another.
export function fixAll(kind, text) {
  let fixed = 0;
  let fewest = Infinity;
  let stuck = 0; // rounds without getting closer
  for (let round = 0; round < 20; round++) {
    const edits = [];
    let n = 0;
    for (const { fix } of lint(kind, text)) {
      if (!fix || fix.guess) continue;
      const clash = fix.edits.some((e) => edits.some((x) => e.from <= x.to && x.from <= e.to));
      if (clash) continue; // next round
      edits.push(...fix.edits);
      n++;
    }
    if (!n) break;
    stuck = n < fewest ? 0 : stuck + 1;
    if (stuck > 5) break;
    fewest = Math.min(fewest, n);
    const next = applyEdits(text, edits);
    if (next === text) break;
    text = next;
    fixed += n;
  }
  return { text, fixed };
}

const quote = (s) => (s.length > 24 ? `${s.slice(0, 24)}…` : s);
const insert = (label, at, text, guess) => ({ label, edits: [{ from: at, to: at, text }], ...(guess && { guess }) });
const replace = (label, from, to, text, guess) => ({ label, edits: [{ from, to, text }], ...(guess && { guess }) });

// ---------- JSON ----------

const LITERALS = { True: "true", False: "false", TRUE: "true", FALSE: "false", None: "null", NULL: "null", Null: "null", nil: "null", undefined: "null", NaN: "null", Infinity: "null" };
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function lintJSON(text, add) {
  // Copied out of a log or code, with every quote escaped: {\"a\":1}
  if (/^\s*[{[][\s[{]*\\"/.test(text)) {
    const from = text.indexOf('\\"');
    add("error", from, from + 2, 'The quotes are escaped (\\"), as if copied from inside a string',
      replace("Remove the escaping", 0, text.length, text.replace(/\\(["\\/])/g, "$1")));
    return;
  }
  const toks = jsonTokens(text, add);
  let p = 0;
  const end = text.trimEnd().length;
  const isValue = (t) => t && "snl{[".includes(t.t);
  const last = () => toks[p - 1];

  const missingComma = () => {
    const prev = last();
    const line = lineAt(prev.end);
    const nextLine = lineAt(toks[p].at);
    add("error", prev.at, prev.end, line === nextLine ? `Missing comma after ${quote(prev.v)}` : "Missing comma at the end of this line",
      insert("Add ,", prev.end, ","));
  };

  // An open { or [ and everything in it. Loops instead of recursing, so depth doesn't matter.
  const stack = [];
  const open = (t) => stack.push({ close: t.t === "{" ? "}" : "]", at: t.at, open: t.t, keys: new Map(), want: t.t === "{" ? "key" : "value", comma: null });
  // A value is complete: go back to what it was in.
  const valueDone = () => { if (stack.length) stack.at(-1).want = "comma"; };
  let topValues = 0;

  while (p < toks.length) {
    const t = toks[p];
    const c = stack.at(-1);

    if (!c) { // top level: one value, or one per line
      if (t.t === "}" || t.t === "]") {
        add("error", t.at, t.end, `This ${t.v} closes nothing`, replace(`Remove ${t.v}`, t.at, t.end, ""));
        p++;
      } else if (t.t === "," && topValues) {
        add("error", t.at, t.end, "Several values separated by commas need to be in a list", {
          label: "Wrap in [ ]",
          edits: [{ from: toks[0].at, to: toks[0].at, text: "[" }, { from: end, to: end, text: "]" }],
        });
        return;
      } else if (t.t === ":" && topValues === 1 && toks[0].t === "s") {
        add("error", toks[0].at, toks[0].end, "Keys and values need { } around them", {
          label: "Wrap in { }",
          edits: [{ from: toks[0].at, to: toks[0].at, text: "{" }, { from: end, to: end, text: "}" }],
        });
        return;
      } else if (isValue(t)) {
        topValues++;
        p++;
        if (t.t === "{" || t.t === "[") open(t);
      } else {
        add("error", t.at, t.end, `Unexpected ${quote(t.v)}`, replace(`Remove ${quote(t.v)}`, t.at, t.end, "", true));
        p++;
      }
      continue;
    }

    if (t.t === "}" || t.t === "]") {
      if (c.comma) add("error", c.comma.at, c.comma.end, `Extra comma before ${t.v}`, replace("Remove the comma", c.comma.at, c.comma.end, ""));
      if (c.want === "colon" || c.want === "propvalue") {
        const key = c.key;
        const at = last().end;
        add("error", key.at, key.end, `${quote(key.v)} has no value`, insert(c.want === "colon" ? "Add : null" : "Add null", at, c.want === "colon" ? ": null" : " null", true));
      }
      if (t.t !== c.close) {
        const line = lineAt(c.at);
        if (stack.some((s) => s.close === t.t)) {
          // It closes something further out: this one was left open.
          add("error", t.at, t.end, `Missing ${c.close} before this ${t.v} (${c.open} opened on line ${line})`, insert(`Add ${c.close}`, last().end, c.close));
          stack.pop();
          valueDone();
          continue;
        }
        add("error", t.at, t.end, `${t.v} should be ${c.close} (${c.open} opened on line ${line})`, replace(`Change to ${c.close}`, t.at, t.end, c.close));
      }
      stack.pop();
      p++;
      valueDone();
      continue;
    }

    if (c.want === "comma") {
      if (t.t === ",") {
        c.comma = t;
        c.want = c.open === "{" ? "key" : "value";
        p++;
      } else if (t.v === ";") {
        add("error", t.at, t.end, "Use a comma here, not a semicolon", replace("Change to ,", t.at, t.end, ","));
        c.comma = null;
        c.want = c.open === "{" ? "key" : "value";
        p++;
      } else if (isValue(t)) {
        missingComma();
        c.comma = null;
        c.want = c.open === "{" ? "key" : "value";
      } else if (t.t === ":" && c.open === "[" && last().t === "s") {
        add("error", c.at, c.at + 1, 'A list [ ] can\'t hold "key": value pairs; that needs { }');
        p++;
        c.want = "value";
        c.comma = null;
      } else {
        add("error", t.at, t.end, `Unexpected ${quote(t.v)}`, replace(`Remove ${quote(t.v)}`, t.at, t.end, "", true));
        p++;
      }
      continue;
    }

    if (t.t === "," && (c.want === "key" || c.want === "value")) {
      add("error", t.at, t.end, c.comma ? "Two commas in a row" : `Nothing before this comma`, replace("Remove the comma", t.at, t.end, ""));
      p++;
      continue;
    }

    if (c.want === "key") {
      c.comma = null;
      if (t.t === "s" || t.t === "n" || t.t === "l") {
        if (t.t !== "s") add("error", t.at, t.end, "Keys need double quotes", replace(`Change to "${t.v}"`, t.at, t.end, `"${t.v}"`));
        else if (!t.bad) {
          const first = c.keys.get(t.v);
          if (first !== undefined) add("warning", t.at, t.end, `${quote(t.v)} is already on line ${lineAt(first)}; most programs keep only the last one`);
          else c.keys.set(t.v, t.at);
        }
        c.key = t;
        c.want = "colon";
        p++;
      } else {
        add("error", t.at, t.end, `Expected a "key" here, found ${quote(t.v)}`);
        p++;
        if (t.t === "{" || t.t === "[") open(t);
      }
      continue;
    }

    if (c.want === "colon") {
      if (t.t === ":") p++;
      else if (t.v === "=" || t.v === "=>") {
        add("error", t.at, t.end, `Use : after a key, not ${t.v}`, replace("Change to :", t.at, t.end, ":"));
        p++;
      } else if (isValue(t)) {
        add("error", c.key.at, c.key.end, `Missing : after ${quote(c.key.v)}`, insert("Add :", c.key.end, ":"));
      } else {
        add("error", c.key.at, c.key.end, `${quote(c.key.v)} has no value`, insert("Add : null", c.key.end, ": null", true));
        c.want = "comma";
        if (t.t !== ",") p++;
        continue;
      }
      c.want = "propvalue";
      continue;
    }

    // want a value, in a list or after "key":
    if (isValue(t)) {
      c.comma = null;
      p++;
      if (t.t === "{" || t.t === "[") open(t);
      else valueDone();
    } else if (t.t === ",") {
      add("error", c.key.at, c.key.end, `${quote(c.key.v)} has no value`, insert("Add null", last().end, " null", true));
      c.want = "comma";
    } else {
      add("error", t.at, t.end, `Unexpected ${quote(t.v)}`, replace(`Remove ${quote(t.v)}`, t.at, t.end, "", true));
      p++;
    }
  }

  if (stack.length) {
    const c = stack.at(-1);
    const closers = stack.map((s) => s.close).reverse().join("");
    const more = stack.length > 1 ? ` (${stack.length} brackets are open at the end; the text may be cut off)` : "";
    const lead = c.want === "propvalue" ? " null" : c.want === "colon" ? ": null" : "";
    const edits = [{ from: end, to: end, text: lead + closers }];
    if (c.comma) edits.unshift({ from: c.comma.at, to: c.comma.end, text: "" });
    add("error", c.at, c.at + 1, `This ${c.open} is never closed${more}`, { label: `Add ${closers.length > 12 ? "the closing brackets" : closers} at the end`, edits, guess: true });
  }
}

function jsonTokens(text, add) {
  const toks = [];
  const push = (t, at, end, extra) => toks.push({ t, v: text.slice(at, end), at, end, ...extra });
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s|\uFEFF/.test(c)) { i++; continue; }
    if ("{}[]:,".includes(c)) { push(c, i, ++i); continue; }
    if (c === '"') { i = jsonString(text, i, push, add); continue; }
    if (c === "'" || c === "`" || /[\u2018-\u201F]/.test(c)) {
      const curly = c > "\u2000";
      const close = curly ? /[\u2018-\u201F"]/ : c === "'" ? /'/ : /`/;
      let j = i + 1;
      while (j < text.length && text[j] !== "\n" && !(close.test(text[j]) && /^\s*(?:[,:}\]]|$)/.test(text.slice(j + 1, j + 40)))) j += text[j] === "\\" ? 2 : 1;
      if (j < text.length && text[j] !== "\n") {
        const inner = text.slice(i + 1, j).replace(/\\'/g, "'").replace(/(^|[^\\])"/g, '$1\\"');
        add("error", i, j + 1, curly ? "Curly quotes: JSON needs straight ones" : `JSON needs double quotes, not ${c}`,
          replace(`Change to "${quote(inner)}"`, i, j + 1, `"${inner}"`));
        push("s", i, ++j, { bad: true });
        i = j;
      } else {
        const end = Math.min(j, text.length);
        add("error", i, end, "This string is never closed, and needs double quotes");
        push("s", i, end, { bad: true });
        i = end;
      }
      continue;
    }
    if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      let j = text[i + 1] === "/" ? text.indexOf("\n", i) : text.indexOf("*/", i + 2) + 2;
      if (j < 2) j = text.length;
      if (text[j - 1] === "\r") j--;
      add("error", i, j, "JSON doesn't allow comments", replace("Remove the comment", i, j, ""));
      i = j;
      continue;
    }
    const w = /^(?:=>|\d[\w.+-]*:\d\d[\w.:+-]*|[-+.]?[\w$][\w$.+-]*)/.exec(text.slice(i, i + 200))?.[0]; // 10:30:00Z is one word
    if (!w || w === "=>") { push("?", i, i + (w?.length || 1)); i += w?.length || 1; continue; }
    const end = i + w.length;
    if (w === "true" || w === "false" || w === "null") push("l", i, end);
    else if (NUMBER.test(w)) push("n", i, end);
    else {
      const isKey = /^\s*[:=]/.test(text.slice(end, end + 40));
      if (LITERALS[w.replace(/^[-+]/, "")] && !isKey) {
        const to = LITERALS[w.replace(/^[-+]/, "")];
        add("error", i, end, `${w} isn't JSON`, replace(`Change to ${to}`, i, end, to));
      } else if (!isKey) {
        const num = w.replace(/^\+/, "").replace(/^(-?)\./, "$10.").replace(/\.$/, "");
        if (NUMBER.test(num)) add("error", i, end, `${w} isn't a valid JSON number`, replace(`Change to ${num}`, i, end, num));
        else {
          const why = /^-?0\d+$/.test(w) ? "Numbers can't start with 0; as text it keeps its zeros" : "Text needs double quotes";
          add("error", i, end, why, replace(`Change to "${quote(w)}"`, i, end, `"${w}"`));
        }
      }
      push("l", i, end); // as a key it's reported by the caller
    }
    i = end;
  }
  return toks;
}

// Reads the "…" string at i, reporting bad escapes and line breaks. Returns where it ends.
function jsonString(text, i, push, add) {
  let j = i + 1;
  let bad = false;
  for (; j < text.length && text[j] !== '"'; j++) {
    const c = text[j];
    if (c === "\\") {
      if (/^(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/.test(text.slice(j + 1, j + 6))) j++;
      else {
        add("error", j, j + 2, `\\${text[j + 1] || ""} isn't a JSON escape; a real backslash is written \\\\`, insert("Double the backslash", j, "\\"));
        bad = true;
      }
    } else if (c === "\n" || (c === "\r" && text[j + 1] === "\n")) {
      // A line break inside the string, or a missing quote? See what follows the next quote.
      const next = text.indexOf('"', j);
      const inside = next > 0 && /^\s*(?:[,}\]]|$)/.test(text.slice(next + 1, next + 60)) && !/^\s*[}\]]/.test(text.slice(j, next));
      if (!inside) {
        const body = text.slice(i, j).trimEnd();
        const at = i + Math.max(1, body.length - /[,}\]]*$/.exec(body)[0].length);
        add("error", i, i + body.length, 'This string is never closed (missing ")', insert('Add "', at, '"', true));
        push("s", i, at, { bad: true });
        return at;
      }
      const len = c === "\r" ? 2 : 1;
      add("error", j, j + len, "A line break inside a string has to be written \\n", replace("Write it as \\n", j, j + len, "\\n"));
      j += len - 1;
      bad = true;
    } else if (c < " ") {
      const code = c === "\t" ? "\\t" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
      add("error", j, j + 1, `${c === "\t" ? "A tab" : "A control character"} inside a string has to be written ${code}`, replace(`Write it as ${code}`, j, j + 1, code));
      bad = true;
    }
  }
  if (j >= text.length) {
    const body = text.slice(i).trimEnd();
    const at = i + Math.max(1, body.length - /[,}\]]*$/.exec(body)[0].length);
    add("error", i, i + body.length, 'This string is never closed (missing ")', insert('Add "', at, '"', true));
    push("s", i, at, { bad: true });
    return at;
  }
  // A letter right after the closing quote: that quote wasn't the end.
  if (/\w/.test(text[j + 1] || "")) {
    const body = text.slice(i + 1, j);
    if (/[,{[]\s*$/.test(body) && /[:,]/.test(body)) { // "a: 1, "b": 2  - the first string was left open
      const put = i + 1 + body.search(/[:,]/);
      add("error", i, put, 'This string is never closed (missing ")', insert('Add "', put, '"', true));
      push("s", i, put, { bad: true });
      return put;
    }
    const nl = text.indexOf("\n", j);
    const line = text.slice(j, nl < 0 ? text.length : nl);
    const inner = [];
    for (let k = 0; k < line.length; k++) {
      if (line[k] === "\\") k++;
      else if (line[k] === '"') {
        if (/^\s*(?:[,:}\]]|$)/.test(line.slice(k + 1))) {
          const end = j + k + 1;
          add("error", inner[0], inner.at(-1) + 1, 'Quotes inside a string have to be written \\"',
            { label: 'Write them as \\"', edits: inner.map((q) => ({ from: q, to: q, text: "\\" })) });
          push("s", i, end, { bad: true });
          return end;
        }
        inner.push(j + k);
      }
    }
  }
  push("s", i, j + 1, { bad });
  return j + 1;
}

// ---------- XML ----------

const NAME = /[A-Za-z_:\u00C0-\uFFFF][\w.\-:\u00B7\u00C0-\uFFFF]*/y;
const HTML_ENTITIES = { nbsp: 160, copy: 169, reg: 174, trade: 8482, mdash: 8212, ndash: 8211, hellip: 8230, euro: 8364, pound: 163, lsquo: 8216, rsquo: 8217, ldquo: 8220, rdquo: 8221, bull: 8226, deg: 176, middot: 183, times: 215 };

function lintXML(text, add) {
  const nameAt = (i) => { NAME.lastIndex = i; return NAME.exec(text)?.[0]; };
  const skipWs = (i) => { while (/\s/.test(text[i] || "")) i++; return i; };
  const ownEntities = /<!ENTITY/i.test(text);

  // & must start an entity
  const entities = (from, to) => {
    const amp = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/g;
    const part = text.slice(from, to); // not the whole text: this runs for every piece of it
    for (let m = amp.exec(part); m; m = amp.exec(part)) {
      m.index += from;
      const name = /^&([A-Za-z][\w.-]*);/.exec(text.slice(m.index, m.index + 40))?.[1];
      if (name && ownEntities) continue;
      if (name && HTML_ENTITIES[name]) {
        const code = `&#${HTML_ENTITIES[name]};`;
        add("error", m.index, m.index + name.length + 2, `&${name}; is HTML; XML doesn't know it`, replace(`Change to ${code}`, m.index, m.index + name.length + 2, code));
      } else {
        add("error", m.index, m.index + 1, "A plain & has to be written &amp;", replace("Change to &amp;", m.index, m.index + 1, "&amp;"));
      }
    }
  };

  const stack = [];
  let roots = 0;
  let i = text.startsWith("\uFEFF") ? 1 : 0;
  const start = i;
  const block = (open, close, what) => {
    const j = text.indexOf(close, i + open.length);
    if (j >= 0) return j + close.length;
    const nl = text.indexOf("\n", i);
    const eol = nl < 0 ? text.trimEnd().length : nl;
    add("error", i, eol, `This ${what} is never closed (missing ${close})`, insert(`Add ${close} at the end of the line`, eol, close, true));
    return eol;
  };

  while (i < text.length) {
    const at = i;
    if (text[i] !== "<") {
      const j = text.indexOf("<", i);
      const to = j < 0 ? text.length : j;
      entities(i, to);
      if (!stack.length && text.slice(i, to).trim()) {
        const a = skipWs(i);
        add("warning", a, i + text.slice(i, to).trimEnd().length, "Text outside the root element");
      }
      i = to;
      continue;
    }
    if (text.startsWith("<!--", i)) { i = block("<!--", "-->", "comment"); continue; }
    if (text.startsWith("<![CDATA[", i)) { i = block("<![CDATA[", "]]>", "CDATA section"); continue; }
    if (text.startsWith("<?", i)) {
      if (/^<\?xml\s/i.test(text.slice(i, i + 6)) && i > start) {
        const blank = !text.slice(start, i).trim();
        add("error", i, i + 5, "<?xml …?> has to be the very first thing in the file", blank ? replace("Remove the space before it", start, i, "") : undefined);
      }
      i = block("<?", "?>", "<?…?> instruction");
      continue;
    }
    if (text.startsWith("<!", i)) {
      let depth = 0;
      for (; i < text.length; i++) {
        if (text[i] === "[") depth++;
        else if (text[i] === "]") depth--;
        else if (text[i] === ">" && depth <= 0) break;
      }
      if (i >= text.length) add("error", at, at + 9, "This <!…> is never closed (missing >)");
      i++;
      continue;
    }

    if (text[i + 1] === "/") { // closing tag
      const name = nameAt(i + 2);
      if (!name) {
        const j = text.indexOf(">", i);
        const end = j < 0 ? i + 2 : j + 1;
        const o = stack.at(-1);
        add("error", i, end, "Closing tag without a name", o ? replace(`Change to </${o.name}>`, i, end, `</${o.name}>`) : undefined);
        if (o) stack.pop();
        i = end;
        continue;
      }
      let end = skipWs(i + 2 + name.length);
      if (text[end] === ">") end++;
      else {
        end = i + 2 + name.length;
        add("error", i, end, `</${name} is missing its >`, insert("Add >", end, ">"));
      }
      closeTag(name, i, end);
      i = end;
      continue;
    }

    const name = nameAt(i + 1);
    if (!name) {
      const spaced = /^<\s+([A-Za-z_][\w.:-]*)(?=[\s/>])[^<>]*>/.exec(text.slice(i, i + 2000));
      if (spaced) add("error", i, i + spaced[0].length, "No space is allowed after <", replace("Remove the space", i + 1, skipWs(i + 1), ""));
      else add("error", i, i + 1, "A plain < has to be written &lt;", replace("Change to &lt;", i, i + 1, "&lt;"));
      i++;
      if (spaced) { // carry on as if it were fixed
        i = at + spaced[0].length;
        if (!spaced[0].endsWith("/>")) opened(spaced[1], at, i);
      }
      continue;
    }
    i += 1 + name.length;
    const seen = new Map();
    let selfClose = false;
    for (;;) {
      const before = i;
      i = skipWs(i);
      if (text.startsWith("/>", i)) { i += 2; selfClose = true; break; }
      if (text[i] === ">") { i++; break; }
      if (i >= text.length || text[i] === "<") {
        const put = text.slice(0, before).trimEnd().length;
        add("error", at, put, `<${name}> is missing its >`, insert("Add >", put, ">"));
        i = before;
        break;
      }
      const an = nameAt(i);
      if (!an) {
        add("error", i, i + 1, `Unexpected ${text[i]} in <${name}>`, replace(`Remove ${text[i]}`, i, i + 1, "", true));
        i++;
        continue;
      }
      const a0 = i;
      if (before === i) add("error", a0, a0 + an.length, `Missing space before ${an}`, insert("Add a space", a0, " "));
      if (seen.has(an)) add("error", a0, a0 + an.length, `<${name}> already has ${an}; an attribute can only appear once`);
      seen.set(an, a0);
      i += an.length;
      const eq = skipWs(i);
      if (text[eq] !== "=") {
        add("error", a0, i, `${an} needs a value`, insert(`Add ="${an}"`, i, `="${an}"`, true));
        continue;
      }
      i = skipWs(eq + 1);
      const q = text[i];
      if (/[\u201C-\u201F\u2018-\u201B]/.test(q || "")) {
        const m = /^.[^\u2018-\u201F"'<>]*[\u2018-\u201F"']/.exec(text.slice(i, i + 5000))?.[0];
        if (m) {
          add("error", i, i + m.length, "Curly quotes: XML needs straight ones", replace(`Change to "${quote(m.slice(1, -1))}"`, i, i + m.length, `"${m.slice(1, -1)}"`));
          i += m.length;
          continue;
        }
      }
      if (q !== '"' && q !== "'") {
        const v = /^[^\s<>"']*?(?=\/?>|[\s<"']|$)/.exec(text.slice(i, i + 2000))?.[0] || "";
        add("error", a0, i + v.length, `The value of ${an} needs quotes`, replace(`Change to "${quote(v)}"`, i, i + v.length, `"${v}"`));
        i += v.length;
        continue;
      }
      const close = text.indexOf(q, i + 1);
      const v = text.slice(i + 1, close < 0 ? text.length : close);
      // A < in the value usually means the closing quote is missing.
      if (close < 0 || (v.includes("<") && /[\n>]/.test(v))) {
        const len = /^[^\s<>]*?(?=\/?>|[\s<]|$)/.exec(v)?.[0].length || 0;
        const put = i + 1 + len;
        add("error", i, put, `The value of ${an} is never closed (missing ${q})`, insert(`Add ${q}`, put, q, true));
        i = put;
        continue;
      }
      for (let k = v.indexOf("<"); k >= 0; k = v.indexOf("<", k + 1)) {
        add("error", i + 1 + k, i + 2 + k, "In an attribute, < has to be written &lt;", replace("Change to &lt;", i + 1 + k, i + 2 + k, "&lt;"));
      }
      entities(i + 1, close);
      i = close + 1;
    }
    if (selfClose) { if (!stack.length) root(at, i); } else opened(name, at, i);
  }

  for (const o of stack.reverse()) neverClosed(o, text.trimEnd().length);

  function root(from, to) {
    if (++roots === 2) add("warning", from, to, "A second root element; an XML document can only have one");
  }
  function opened(name, from, to) {
    if (!stack.length) root(from, to);
    stack.push({ name, at: from, end: to });
  }
  // Where </name> belongs: after the text that follows the tag, else before whatever closes its parent.
  function neverClosed(o, before) {
    const next = text.indexOf("<", o.end);
    const body = text.slice(o.end, next < 0 ? text.length : next);
    const put = body.trim() ? o.end + body.trimEnd().length : before;
    add("error", o.at, o.end, `<${o.name}> is never closed`, insert(`Add </${o.name}>`, put, `</${o.name}>`));
  }
  function closeTag(name, from, to) {
    const o = stack.at(-1);
    if (o?.name === name) { stack.pop(); return; }
    const k = stack.findLastIndex((s) => s.name === name);
    if (k >= 0) { // closes something further out: the ones inside were left open
      const before = text.slice(0, from).trimEnd().length;
      for (const inner of stack.splice(k + 1).reverse()) neverClosed(inner, before);
      stack.pop();
      return;
    }
    if (o && (o.name.toLowerCase() === name.toLowerCase() || nearWord(name, [o.name.toUpperCase()]))) {
      add("error", from, to, `</${name}> doesn't match <${o.name}> on line ${lineAt(o.at)}`, replace(`Change to </${o.name}>`, from, to, `</${o.name}>`));
      stack.pop();
      return;
    }
    add("error", from, to, `</${name}> has no opening <${name}>`, replace("Remove it", from, to, "", true));
  }
}

// ---------- SQL ----------

// The order clauses must come in within one SELECT.
const RANK = { FROM: 1, WHERE: 2, GROUP: 3, HAVING: 4, ORDER: 5, LIMIT: 6 };
const RANK_NAME = { GROUP: "GROUP BY", ORDER: "ORDER BY" };
const ENDS_LIST = new Set("FROM WHERE GROUP ORDER HAVING LIMIT UNION EXCEPT INTERSECT INTO VALUES SET".split(" "));
const TYPO_WORDS = "SELECT FROM WHERE GROUP ORDER HAVING INSERT UPDATE DELETE VALUES INNER JOIN BETWEEN DISTINCT UNION LIMIT EXISTS".split(" ");
// Words that sit between two names without being in the keyword list.
const BETWEEN_NAMES = new Set("AT TIME ZONE COLLATE DIV MOD RLIKE REGEXP SIMILAR GLOB OVERLAPS SEPARATOR PERCENT TIES STRAIGHT_JOIN FILTER WITHIN".split(" "));

function lintSQL(text, add) {
  const quoting = [];
  const toks = sqlTokens(text, quoting).filter((t) => t.t !== "lc" && t.t !== "bc");
  for (const q of quoting) add("error", q.from, q.to, q.message, q.fix);

  const kw = (t) => (t?.t === "word" ? t.v.toUpperCase() : "");
  const isName = (t) => (t?.t === "word" && !isKeyword(t.v) && !BETWEEN_NAMES.has(t.v.toUpperCase())) || t?.t === "id";
  const level = (open = null) => ({ open, select: false, rank: 0, last: "", clause: "", joins: [], cases: [] });
  let stack = [level()];
  let stmt = null; // UPDATE / DELETE that hasn't had a WHERE yet
  let fresh = true; // at the start of a statement

  const endLevel = (L) => {
    for (const j of L.joins) add("warning", j.at, j.end, "This JOIN has no ON, so it pairs every row with every row");
    for (const c of L.cases) add("error", c.at, c.end, "This CASE has no END");
    L.joins = [];
    L.cases = [];
  };
  const endChange = () => {
    if (stmt) add("warning", stmt.at, stmt.end, `${kw(stmt)} without WHERE changes every row in the table`);
    stmt = null;
  };
  const endStatement = (at) => {
    while (stack.length > 1) {
      const L = stack.pop();
      endLevel(L);
      add("error", L.open.at, L.open.end, "This ( is never closed", insert("Add )", at, ")", true));
    }
    endLevel(stack[0]);
    stack = [level()];
    endChange();
    fresh = true;
  };
  const isNull = (t) => kw(t) === "NULL";

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const prev = toks[i - 1];
    const next = toks[i + 1];
    const L = stack.at(-1);
    const K = kw(t);

    if (t.curly) {
      const q = t.t === "id" ? '"' : "'";
      add("error", t.at, t.end, "Curly quotes: SQL needs straight ones", replace(`Change to ${q}${quote(t.v.slice(1, -1))}${q}`, t.at, t.end, q + t.v.slice(1, -1) + q));
    }
    if (t.t === ";" || t.t === "go") { endStatement(prev?.end ?? t.at); continue; }

    if (t.t === "(") { stack.push(level(t)); fresh = false; continue; }
    if (t.t === ")") {
      if (stack.length > 1) endLevel(stack.pop());
      else add("error", t.at, t.end, "This ) has no opening (", replace("Remove )", t.at, t.end, ""));
      continue;
    }
    if (t.t === ",") {
      if (next?.t === ",") add("error", next.at, next.end, "Two commas in a row", replace("Remove the comma", next.at, next.end, ""));
      else if (!next || next.t === ")" || next.t === ";" || (ENDS_LIST.has(kw(next)) && toks[i + 2]?.t !== ".")) {
        add("error", t.at, t.end, `Extra comma before ${next ? quote(next.v.toUpperCase()) : "the end"}`, replace("Remove the comma", t.at, t.end, ""));
      }
      if (["SELECT", "WHERE", "FROM", "BY"].includes(kw(prev))) add("error", t.at, t.end, `Nothing between ${kw(prev)} and this comma`, replace("Remove the comma", t.at, t.end, ""));
      continue;
    }
    if (t.v === "==") add("error", t.at, t.end, "SQL compares with a single =", replace("Change to =", t.at, t.end, "="));
    if ((t.v === "=" || t.v === "<>" || t.v === "!=") && isNull(next) && ["WHERE", "HAVING", "ON", "WHEN"].includes(L.clause)) {
      const is = t.v === "=" ? "IS NULL" : "IS NOT NULL";
      add("warning", t.at, next.end, `${t.v} NULL is never true, so this matches nothing`, replace(`Change to ${is}`, t.at, next.end, is, true));
    }

    // Typos of the main keywords, only where a name can't be: SELCT at the start, "FORM orders", "GROPU BY".
    if (t.t === "word" && !isKeyword(t.v) && prev?.t !== "." && prev?.t !== "," && kw(prev) !== "AS" && next && next.t !== ".") {
      const near = nearWord(t.v, TYPO_WORDS);
      const follows = next.t === "word" || next.t === "id" || kw(next) === "BY" || kw(next) === "INTO" || kw(next) === "FROM" || next.v === "*" || next.t === "(" || next.t === "[";
      const afterOperand = isName(prev) || prev?.v === "*" || prev?.t === ")" || prev?.t === "num" || prev?.t === "str" || isNull(prev);
      if (near && t.v.length >= 4 && ((fresh && follows) || (afterOperand && (isName(next) || kw(next) === "BY")))) {
        add("error", t.at, t.end, `Did you mean ${near}?`, replace(`Change to ${near}`, t.at, t.end, near, true));
        fresh = false;
        continue;
      }
    }

    // "SELECT a, b,\n form orders": a comma left before a mistyped FROM.
    if (L.clause === "SELECT" && prev?.t === "," && isName(next) && nearWord(t.v, ["FROM"]) && t.t === "word" && !isKeyword(t.v) && text.slice(prev.end, t.at).includes("\n")) {
      add("error", t.at, t.end, "Did you mean FROM?", replace("Change to FROM", t.at, t.end, "FROM", true));
      continue;
    }

    // A new line in the SELECT list that starts with a name, after "name alias": a comma is missing.
    if (L.clause === "SELECT" && isName(t) && isName(prev) && (isName(toks[i - 2]) || kw(toks[i - 2]) === "AS") && text.slice(prev.end, t.at).includes("\n")) {
      add("error", prev.at, prev.end, `Missing comma after ${quote(prev.v)}`, insert("Add ,", prev.end, ",", true));
    }

    if (!K) { fresh = false; continue; }
    // A statement can also start on a new line, with no ; before it.
    const starts = ["SELECT", "INSERT", "UPDATE", "DELETE"].includes(K) && (fresh || (stack.length === 1 && text.slice(prev.end, t.at).includes("\n") &&
      !["FOR", "ON", "AFTER", "THEN", "KEY", "OR", "OF"].includes(kw(prev))));
    if (starts) endChange();
    if (K === "SELECT") Object.assign(L, { select: true, rank: 0, last: "", clause: "SELECT" });
    else if (RANK[K] && L.select && !(K === "GROUP" && kw(prev) === "WITHIN") && !(K === "FROM" && kw(prev) === "DISTINCT")) {
      const name = RANK_NAME[K] || K;
      endLevel({ joins: L.joins, cases: [] });
      L.joins = [];
      if (RANK[K] < L.rank) add("error", t.at, t.end, `${name} has to come before ${L.last}`);
      else if (K === "WHERE" && L.rank === RANK.WHERE) add("error", t.at, t.end, "A second WHERE; add the condition with AND", replace("Change to AND", t.at, t.end, "AND", true));
      else [L.rank, L.last] = [RANK[K], name];
      L.clause = K;
      if (K === "WHERE" && stack.length === 1) stmt = null;
    } else if (K === "WHERE") {
      L.clause = K;
      if (stack.length === 1) stmt = null;
    } else if (K === "HAVING" || K === "WHEN") L.clause = K;
    else if (K === "SET") L.clause = "SET";
    else if (K === "UNION" || K === "EXCEPT" || K === "INTERSECT") { endLevel(L); Object.assign(L, { rank: 0, last: "", clause: "" }); }
    else if (K === "JOIN") {
      L.clause = "FROM";
      if (stmt && stack.length === 1) stmt = null; // UPDATE … JOIN: the join picks the rows
      if (!["CROSS", "NATURAL"].includes(kw(prev))) L.joins.push(t);
    } else if (K === "ON" || K === "USING") { L.joins.pop(); if (K === "ON") L.clause = "ON"; }
    else if (K === "CASE") L.cases.push(t);
    else if (K === "END") { L.cases.pop(); if (L.clause === "WHEN") L.clause = L.select ? L.last || "SELECT" : ""; }
    if (K !== "SELECT" && starts) {
      if (K !== "INSERT") stmt = t;
      L.select = false;
    }
    fresh = K === "BEGIN";
  }
  endStatement(text.trimEnd().length);
}
