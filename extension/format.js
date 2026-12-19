// Formatters for pasted text: JSON, XML and SQL. No libraries, no network.
// Each takes the text and options { indent: "  " | "    " | "\t", minify, upper }
// and returns { output, kind, notes: [] } or throws a FormatError with line/column.
//
// JSON and XML are re-indented from their own tokens, so values are kept exactly as
// written (long IDs keep every digit, entities stay as typed).

export class FormatError extends Error {
  constructor(message, text, pos) {
    const { line, col } = lineCol(text, pos);
    super(`Line ${line}, column ${col}: ${message}`);
    Object.assign(this, { line, col, pos, reason: message });
  }
}

function lineCol(text, pos) {
  const before = text.slice(0, Math.max(0, pos));
  const line = before.split("\n").length;
  return { line, col: pos - before.lastIndexOf("\n") };
}

const show = (s) => (s === undefined ? "end of text" : JSON.stringify(s.length > 20 ? s.slice(0, 20) + "…" : s));

// ---------- detect ----------

const SQL_START = /^(select|with|insert|update|delete|merge|create|alter|drop|truncate|exec|execute|declare|begin|grant|revoke|use|set|values|call|explain|replace|upsert)\b/i;

export function detect(text) {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t) return "";
  if (t.startsWith("<")) return "xml";
  if (t[0] === "{" || t[0] === "[" || (t[0] === '"' && /^\s*[{[]/.test(tryString(t)))) return "json";
  const body = t.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))+/, "").trim();
  if (SQL_START.test(body)) return "sql";
  if (/^[-\d]|^(true|false|null)$/.test(t)) return "json";
  return "";
}

function tryString(t) {
  try { return JSON.parse(t); } catch { return ""; }
}

export function format(kind, text, opts = {}) {
  const o = { indent: "  ", minify: false, upper: true, ...opts };
  const k = kind === "auto" || !kind ? detect(text) : kind;
  if (k === "json") return { kind: k, ...formatJSON(text, o) };
  if (k === "xml") return { kind: k, ...formatXML(text, o) };
  if (k === "sql") return { kind: k, ...formatSQL(text, o) };
  throw Object.assign(new Error("Couldn't tell whether this is JSON, SQL or XML. Pick one above."), { undetected: true });
}

// ---------- JSON ----------

const JSON_NUM = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const JSON_STR = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;

function jsonTokens(text) {
  const toks = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\uFEFF") { i++; continue; }
    if ("{}[]:,".includes(c)) { toks.push({ t: c, v: c, at: i }); i++; continue; }
    if (c === '"') {
      JSON_STR.lastIndex = i;
      const m = JSON_STR.exec(text);
      if (!m) {
        const end = text.indexOf("\n", i);
        const close = text.indexOf('"', i + 1);
        const bad = close < 0 || (end >= 0 && end < close) ? "string is never closed" : "bad character or escape in string";
        throw new FormatError(bad, text, i);
      }
      toks.push({ t: "s", v: m[0], at: i }); i += m[0].length; continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      JSON_NUM.lastIndex = i;
      const m = JSON_NUM.exec(text);
      if (!m) throw new FormatError(`bad number`, text, i);
      toks.push({ t: "n", v: m[0], at: i }); i += m[0].length; continue;
    }
    const w = /^[A-Za-z_]\w*/.exec(text.slice(i, i + 40))?.[0];
    if (w === "true" || w === "false" || w === "null") { toks.push({ t: "l", v: w, at: i }); i += w.length; continue; }
    if (c === "'") throw new FormatError("JSON strings need double quotes (\"), not single quotes", text, i);
    if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) throw new FormatError("JSON doesn't allow comments", text, i);
    throw new FormatError(`unexpected ${show(w || c)}`, text, i);
  }
  return toks;
}

export function formatJSON(text, { indent = "  ", minify = false } = {}) {
  const toks = jsonTokens(text);
  let p = 0;
  const notes = [];
  const peek = () => toks[p];
  const fail = (msg) => {
    const t = toks[p];
    const before = toks[p - 1];
    // The usual slip: a missing comma at the end of the previous line.
    if (t && before && /^expected ","/.test(msg) && "sn]}l".includes(before.t) && "sn[{l".includes(t.t)) {
      const end = before.at + before.v.length;
      if (text.slice(end, t.at).includes("\n")) {
        throw new FormatError(`missing "," at the end of line ${lineCol(text, end).line}`, text, end);
      }
    }
    throw new FormatError(t ? `${msg}, found ${show(t.v)}` : `${msg}, but the text ended`, text, t ? t.at : text.length);
  };
  const nl = minify ? "" : "\n";
  const sp = minify ? "" : " ";

  function value(depth) {
    const t = peek();
    if (!t) fail("expected a value");
    const pad = minify ? "" : indent.repeat(depth + 1);
    const end = minify ? "" : indent.repeat(depth);
    if (t.t === "{" || t.t === "[") {
      const close = t.t === "{" ? "}" : "]";
      p++;
      if (peek()?.t === close) { p++; return t.t + close; }
      const parts = [];
      for (;;) {
        if (t.t === "{") {
          if (peek()?.t !== "s") fail(peek()?.t === close ? "remove the trailing comma before " + close : "expected a \"key\" in double quotes");
          const key = peek().v; p++;
          if (peek()?.t !== ":") fail(`expected ":" after ${key}`);
          p++;
          parts.push(`${pad}${key}:${sp}${value(depth + 1)}`);
        } else {
          if (peek()?.t === close) fail("remove the trailing comma before " + close);
          parts.push(pad + value(depth + 1));
        }
        const n = peek();
        if (n?.t === ",") { p++; continue; }
        if (n?.t === close) { p++; break; }
        fail(`expected "," or "${close}"`);
      }
      return `${t.t}${nl}${parts.join(`,${nl}`)}${nl}${end}${close}`;
    }
    if (t.t === "s" || t.t === "n" || t.t === "l") { p++; return t.v; }
    fail("expected a value");
  }

  const values = [];
  do {
    values.push(value(0));
  } while (p < toks.length && (toks[p].t === "{" || toks[p].t === "[" || toks[p].t === "s" || toks[p].t === "n" || toks[p].t === "l"));
  if (p < toks.length) fail("expected the end of the JSON");

  // One JSON string that holds JSON (common in logs): format what's inside.
  if (values.length === 1 && toks.length === 1 && toks[0].t === "s") {
    const inner = JSON.parse(toks[0].v);
    if (/^\s*[{[]/.test(inner)) {
      try {
        const r = formatJSON(inner, { indent, minify });
        return { output: r.output, notes: ["Unescaped a JSON string that contained JSON.", ...r.notes] };
      } catch { /* not JSON inside: keep the string */ }
    }
  }
  if (values.length > 1) notes.push(`${values.length} JSON values (one per line, as in a log). Each was formatted.`);
  return { output: values.join(minify ? "\n" : "\n\n"), notes };
}

// ---------- XML ----------

const XML_NAME = /[A-Za-z_:\u00C0-\uFFFF][\w.\-:\u00B7\u00C0-\uFFFF]*/y;

function xmlNodes(text) {
  const root = { children: [] };
  const stack = [root];
  let i = 0;
  const add = (n) => stack.at(-1).children.push(n);
  const until = (end, what, from) => {
    const j = text.indexOf(end, i);
    if (j < 0) throw new FormatError(`${what} is never closed (missing ${end})`, text, from);
    const s = text.slice(i, j + end.length);
    i = j + end.length;
    return s;
  };
  while (i < text.length) {
    const at = i;
    if (text.startsWith("<!--", i)) { add({ type: "comment", raw: until("-->", "comment", at) }); continue; }
    if (text.startsWith("<![CDATA[", i)) { add({ type: "cdata", raw: until("]]>", "CDATA section", at) }); continue; }
    if (text.startsWith("<?", i)) { add({ type: "pi", raw: until("?>", "<?…?> instruction", at) }); continue; }
    if (/^<!DOCTYPE/i.test(text.slice(i, i + 9))) {
      let depth = 0, j = i;
      for (; j < text.length; j++) {
        if (text[j] === "[") depth++;
        else if (text[j] === "]") depth--;
        else if (text[j] === ">" && depth <= 0) break;
      }
      if (j >= text.length) throw new FormatError("DOCTYPE is never closed", text, at);
      add({ type: "doctype", raw: text.slice(i, j + 1) }); i = j + 1; continue;
    }
    if (text.startsWith("</", i)) {
      i += 2;
      XML_NAME.lastIndex = i;
      const name = XML_NAME.exec(text)?.[0];
      if (!name) throw new FormatError("expected a tag name after </", text, i);
      i += name.length;
      while (/\s/.test(text[i] || "")) i++;
      if (text[i] !== ">") throw new FormatError(`expected ">" to end </${name}`, text, i);
      i++;
      const open = stack.at(-1);
      if (stack.length === 1) throw new FormatError(`</${name}> has no matching <${name}>`, text, at);
      if (open.name !== name) throw new FormatError(`</${name}> doesn't match <${open.name}> (opened on line ${lineCol(text, open.at).line})`, text, at);
      stack.pop();
      continue;
    }
    if (text[i] === "<") {
      i++;
      XML_NAME.lastIndex = i;
      const name = XML_NAME.exec(text)?.[0];
      if (!name) throw new FormatError(text[i] === " " ? "no space allowed after <" : "expected a tag name after <", text, i);
      i += name.length;
      const attrs = [];
      for (;;) {
        const ws = /\s*/y; ws.lastIndex = i; i += ws.exec(text)[0].length;
        if (text.startsWith("/>", i)) { i += 2; add({ type: "el", name, attrs, children: [], selfClose: true, at }); break; }
        if (text[i] === ">") {
          i++;
          const el = { type: "el", name, attrs, children: [], at };
          add(el); stack.push(el);
          break;
        }
        if (i >= text.length) throw new FormatError(`<${name}> is never closed (missing >)`, text, at);
        XML_NAME.lastIndex = i;
        const an = XML_NAME.exec(text)?.[0];
        if (!an) throw new FormatError(`unexpected ${show(text[i])} in <${name}>`, text, i);
        i += an.length;
        ws.lastIndex = i; i += ws.exec(text)[0].length;
        if (text[i] !== "=") throw new FormatError(`attribute ${an} needs a value (${an}="…")`, text, i);
        i++;
        ws.lastIndex = i; i += ws.exec(text)[0].length;
        const q = text[i];
        if (q !== '"' && q !== "'") throw new FormatError(`the value of ${an} needs quotes`, text, i);
        const end = text.indexOf(q, i + 1);
        if (end < 0) throw new FormatError(`the value of ${an} is never closed`, text, i);
        const v = text.slice(i + 1, end);
        if (v.includes("<")) throw new FormatError(`"<" isn't allowed in an attribute value (use &lt;)`, text, i + 1 + v.indexOf("<"));
        attrs.push(`${an}=${q}${v}${q}`);
        i = end + 1;
      }
      continue;
    }
    const j = text.indexOf("<", i);
    const raw = text.slice(i, j < 0 ? text.length : j);
    i = j < 0 ? text.length : j;
    add({ type: "text", raw, at });
  }
  if (stack.length > 1) {
    const open = stack.at(-1);
    throw new FormatError(`<${open.name}> is never closed`, text, open.at);
  }
  return root.children;
}

export function formatXML(text, { indent = "  ", minify = false } = {}) {
  const nodes = xmlNodes(text.replace(/^\uFEFF/, ""));
  const notes = [];
  const tops = nodes.filter((n) => n.type === "el").length;
  if (tops > 1) notes.push(`${tops} top-level elements (an XML fragment, not a single document).`);
  if (nodes.some((n) => n.type === "text" && n.raw.trim())) notes.push("Text outside any element was kept as is.");
  const out = [];
  const open = (n) => `<${[n.name, ...n.attrs].join(" ")}`;
  const isBlank = (n) => n.type === "text" && !n.raw.trim();

  function emit(n, depth) {
    const pad = minify ? "" : indent.repeat(depth);
    if (n.type === "text") {
      const t = minify ? n.raw.replace(/\s+/g, " ").trim() : n.raw.trim();
      if (t) out.push(pad + (minify ? t : t.split(/\r?\n/).map((l) => l.trim()).join(`\n${pad}`)));
      return;
    }
    if (n.type !== "el") { out.push(pad + n.raw); return; }
    const kids = n.children.filter((c) => !isBlank(c));
    if (n.selfClose) { out.push(`${pad}${open(n)}/>`); return; }
    if (!kids.length) { out.push(`${pad}${open(n)}></${n.name}>`); return; }
    // Only text (or CDATA): keep it on one line with its tags.
    if (kids.length === 1 && (kids[0].type === "text" || kids[0].type === "cdata") && !kids[0].raw.trim().includes("\n")) {
      const inner = kids[0].type === "text" ? kids[0].raw.trim() : kids[0].raw;
      out.push(`${pad}${open(n)}>${inner}</${n.name}>`);
      return;
    }
    out.push(`${pad}${open(n)}>`);
    for (const c of kids) emit(c, depth + 1);
    out.push(`${pad}</${n.name}>`);
  }
  for (const n of nodes) if (!isBlank(n)) emit(n, 0);
  return { output: out.join(minify ? "" : "\n"), notes };
}

// ---------- SQL ----------

const CLAUSES = [
  "SELECT DISTINCT", "SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "FETCH",
  "UNION ALL", "UNION", "EXCEPT", "INTERSECT", "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM", "DELETE",
  "WITH", "RETURNING", "MERGE INTO", "USING", "WHEN MATCHED", "WHEN NOT MATCHED", "OUTPUT", "WINDOW", "QUALIFY",
  "PARTITION BY", "INTO",
];
const JOINS = [
  "LEFT OUTER JOIN", "RIGHT OUTER JOIN", "FULL OUTER JOIN", "LEFT JOIN", "RIGHT JOIN", "FULL JOIN",
  "INNER JOIN", "CROSS JOIN", "CROSS APPLY", "OUTER APPLY", "NATURAL JOIN", "JOIN",
];
const LIST_CLAUSES = new Set(["SELECT", "SELECT DISTINCT", "GROUP BY", "ORDER BY", "SET", "RETURNING", "PARTITION BY", "OUTPUT", "WITH"]);
const TABLE_CLAUSES = new Set(["INSERT INTO", "INTO", "MERGE INTO", "UPDATE", "FROM", "USING"]); // "t (a, b)", not "t(a, b)"
const KEYWORDS = new Set(`
  ADD ALL ALTER AND ANY AS ASC BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLUMN COMMIT CONSTRAINT CREATE CROSS
  CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DECLARE DEFAULT DELETE DESC DISTINCT DROP ELSE END ESCAPE
  EXCEPT EXEC EXECUTE EXISTS FETCH FIRST FOR FOREIGN FROM FULL FUNCTION GRANT GROUP HAVING IF ILIKE IN INDEX INNER
  INSERT INTERSECT INTO IS JOIN KEY LEFT LIKE LIMIT MATCHED MERGE NEXT NOT NULL NULLS OF OFFSET ON ONLY OR ORDER
  OUTER OVER PARTITION PRIMARY PROCEDURE REFERENCES RETURN RETURNING RIGHT ROLLBACK ROW ROWS SELECT SET TABLE THEN
  TOP TRANSACTION TRUNCATE UNION UNIQUE UPDATE USING VALUES VIEW WHEN WHERE WINDOW WITH APPLY NATURAL OUTPUT
  QUALIFY RECURSIVE TEMPORARY TEMP REPLACE INTERVAL TRUE FALSE NOLOCK
  COUNT SUM AVG MIN MAX COALESCE NULLIF CONVERT ISNULL IFNULL NVL ROUND UPPER LOWER TRIM LTRIM RTRIM SUBSTRING
  LENGTH LEN CONCAT DATEADD DATEDIFF GETDATE NOW EXTRACT ROW_NUMBER RANK DENSE_RANK LAG LEAD
`.trim().split(/\s+/));
const FUNCS = new Set("COUNT SUM AVG MIN MAX COALESCE NULLIF CAST CONVERT ISNULL IFNULL NVL ROUND UPPER LOWER TRIM LTRIM RTRIM SUBSTRING LENGTH LEN CONCAT DATEADD DATEDIFF GETDATE NOW EXTRACT ROW_NUMBER RANK DENSE_RANK LAG LEAD".split(" "));
// Clauses whose contents stay on the same line: "LIMIT 10", "UPDATE t", "UNION ALL".
const INLINE_CLAUSES = new Set(["LIMIT", "OFFSET", "FETCH", "UPDATE", "INSERT INTO", "DELETE FROM", "DELETE", "MERGE INTO",
  "UNION ALL", "UNION", "EXCEPT", "INTERSECT", "USING", "WHEN MATCHED", "WHEN NOT MATCHED"]);

function sqlTokens(text) {
  const toks = [];
  let i = 0;
  const push = (t, v) => toks.push({ t, v });
  while (i < text.length) {
    const c = text[i], rest = text.slice(i);
    let m;
    if (/\s/.test(c)) {
      const nlCount = (/^\s+/.exec(rest)[0].match(/\n/g) || []).length;
      if (nlCount > 1) push("blank", "");
      i += /^\s+/.exec(rest)[0].length; continue;
    }
    if (rest.startsWith("--")) { m = /^--[^\n]*/.exec(rest)[0]; push("lc", m.trimEnd()); i += m.length; continue; }
    if (rest.startsWith("/*")) {
      const j = text.indexOf("*/", i + 2);
      if (j < 0) throw new FormatError("comment is never closed (missing */)", text, i);
      push("bc", text.slice(i, j + 2)); i = j + 2; continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === close) {
          if (text[j + 1] === close && c !== "[") { j++; continue; } // '' or "" escape
          break;
        }
        if (c === "'" && text[j] === "\\" && text[j + 1]) j++;
      }
      if (j >= text.length) throw new FormatError(c === "'" ? "string is never closed (missing ')" : `quoted name is never closed (missing ${close})`, text, i);
      push(c === "'" ? "str" : "id", text.slice(i, j + 1)); i = j + 1; continue;
    }
    if ((m = /^(?:0x[0-9a-f]+|\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)/i.exec(rest))) { push("num", m[0]); i += m[0].length; continue; }
    if ((m = /^[@#$]?[A-Za-z_\u00C0-\uFFFF][\w$#@\u00C0-\uFFFF]*/.exec(rest))) { push("word", m[0]); i += m[0].length; continue; }
    if ((m = /^(?:<=|>=|<>|!=|\|\||::|:=|->>|->|=>|\*\*|[-+*/%=<>!~&|^:?])/.exec(rest))) { push("op", m[0]); i += m[0].length; continue; }
    if ("(),;.".includes(c)) { push(c, c); i++; continue; }
    push("other", c); i++;
  }
  return toks;
}

export function formatSQL(text, { indent = "  ", minify = false, upper = true } = {}) {
  const toks = sqlTokens(text);
  const notes = [];
  const kw = (t) => (t?.t === "word" ? t.v.toUpperCase() : "");
  const word = (t) => (t.t === "word" && KEYWORDS.has(t.v.toUpperCase()) && upper ? t.v.toUpperCase() : t.v);

  // Merge multi-word clauses ("GROUP BY", "LEFT OUTER JOIN") into one token.
  const merged = [];
  for (let i = 0; i < toks.length; i++) {
    let hit = null;
    for (const phrase of [...JOINS, ...CLAUSES]) {
      const parts = phrase.split(" ");
      if (parts.every((p, k) => kw(toks[i + k]) === p)) { hit = phrase; break; }
    }
    if (hit) {
      const n = hit.split(" ").length;
      const orig = toks.slice(i, i + n).map((t) => t.v).join(" ");
      merged.push({ t: JOINS.includes(hit) ? "join" : "clause", v: upper ? hit : orig, key: hit });
      i += n - 1;
    } else merged.push(toks[i]);
  }

  if (minify) {
    let s = "";
    let prev = null;
    for (const t of merged) {
      if (t.t === "blank") continue;
      let v = t.t === "lc" ? `/* ${t.v.slice(2).trim()} */` : t.t === "word" ? word(t) : t.v;
      const glue = !prev || prev.t === "(" || prev.t === "." || t.t === "," || t.t === ")" || t.t === "." || t.t === ";" ||
        (t.t === "(" && prev.t === "word" && (!KEYWORDS.has(prev.v.toUpperCase()) || FUNCS.has(prev.v.toUpperCase()))) ||
        (t.v === "::" || prev.v === "::");
      s += (glue ? "" : " ") + v;
      prev = t;
    }
    if (merged.some((t) => t.t === "lc")) notes.push("-- comments became /* */ so they survive on one line.");
    return { output: s.trim(), notes };
  }

  // Pretty: clause keyword on its own line, its contents indented one level below.
  const lines = [];
  let line = "";
  let prev = null;
  const levels = [{ base: 0, clause: "", paren: 0 }]; // one per open subquery
  let paren = 0; // parens that are NOT subqueries, at the current level
  const parenStack = []; // true = subquery paren
  let caseDepth = 0;
  let sinceClause = 0; // tokens written since the last clause keyword
  let lastClause = "";
  const cur = () => levels.at(-1);
  const pad = (n) => indent.repeat(Math.max(0, n));
  let lineDepth = 0; // indent level of the line being written
  const flush = () => { if (line.trim()) lines.push(line.replace(/\s+$/, "")); line = ""; prev = null; };
  const newLine = (depth) => { flush(); lineDepth = Math.max(0, depth); line = pad(depth); };
  const put = (v, t) => {
    const glue = !prev || prev.t === "(" || prev.t === "." || t.t === "," || t.t === ")" || t.t === "." || t.t === ";" ||
      (t.t === "(" && prev.t === "word" && (!KEYWORDS.has(prev.v.toUpperCase()) || FUNCS.has(prev.v.toUpperCase())) &&
        !(sinceClause === 1 && TABLE_CLAUSES.has(lastClause))) ||
      t.v === "::" || prev.v === "::" || (prev.t === "op" && prev.unary);
    line += (glue || /^\s*$/.test(line) ? "" : " ") + v;
    prev = t;
    sinceClause++;
  };
  const body = () => cur().base + 1 + caseDepth;

  for (let i = 0; i < merged.length; i++) {
    const t = merged[i];
    const next = merged[i + 1];
    if (t.t === "blank") continue;
    if (t.t === "clause") {
      const L = cur();
      // INTO right after INSERT/SELECT stays on the line; a SET inside UPDATE starts a clause.
      if (t.key === "INTO" && !["SELECT", "SELECT DISTINCT"].includes(L.clause)) { put(t.v, t); sinceClause = 0; lastClause = "INTO"; continue; }
      L.clause = t.key;
      newLine(L.base);
      put(t.v, t);
      if (!INLINE_CLAUSES.has(t.key)) newLine(L.base + 1);
      sinceClause = 0; lastClause = t.key;
      continue;
    }
    if (t.t === "join") {
      newLine(cur().base + 1);
      put(t.v, t);
      sinceClause = 0; lastClause = "FROM";
      continue;
    }
    const K = kw(t);
    if (K === "ON" && !paren && cur().clause === "FROM") { newLine(cur().base + 2); put(word(t), t); continue; }
    if ((K === "AND" || K === "OR") && !paren && !caseDepth && kw(merged[i - 2]) !== "BETWEEN" &&
        ["WHERE", "HAVING", "FROM", "WHEN MATCHED", "WHEN NOT MATCHED", "QUALIFY"].includes(cur().clause)) {
      newLine(cur().clause === "FROM" ? cur().base + 2 : body());
      put(word(t), t);
      continue;
    }
    if (K === "CASE") { put(word(t), t); caseDepth++; continue; }
    if ((K === "WHEN" || K === "ELSE") && caseDepth) { newLine(body()); put(word(t), t); continue; }
    if (K === "END" && caseDepth) { caseDepth--; newLine(body()); put(word(t), t); continue; }
    if (t.t === "(") {
      const sub = next && (next.t === "clause" && ["SELECT", "SELECT DISTINCT", "WITH"].includes(next.key));
      put("(", t);
      parenStack.push(sub);
      if (sub) {
        levels.push({ base: lineDepth + 1, closeAt: lineDepth, clause: "", savedParen: paren, savedCase: caseDepth });
        paren = 0;
        caseDepth = 0;
      } else paren++;
      continue;
    }
    if (t.t === ")") {
      const sub = parenStack.pop();
      if (sub) {
        const L = levels.pop();
        paren = L.savedParen; caseDepth = L.savedCase;
        newLine(L.closeAt);
      } else paren = Math.max(0, paren - 1);
      put(")", t);
      continue;
    }
    if (t.t === ",") {
      put(",", t);
      if (!paren && LIST_CLAUSES.has(cur().clause) && !caseDepth) newLine(body());
      continue;
    }
    if (t.t === ";") {
      put(";", t);
      flush(); lines.push("");
      levels.length = 1; levels[0].clause = ""; paren = 0; parenStack.length = 0; caseDepth = 0;
      continue;
    }
    if (t.t === "lc") { put(t.v, t); flush(); line = pad(body()); continue; }
    if (t.t === "op" && (t.v === "-" || t.v === "+") && (!prev || ["op", "(", ",", "clause", "join"].includes(prev.t) || (prev.t === "word" && KEYWORDS.has(prev.v.toUpperCase())))) {
      put(t.v, t); prev = { ...t, unary: true }; continue;
    }
    put(t.t === "word" ? word(t) : t.v, t);
  }
  flush();
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (parenStack.length) notes.push(`${parenStack.length} "(" never closed.`);
  return { output: lines.join("\n"), notes };
}
