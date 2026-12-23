// Splits JSON, XML and SQL into coloured pieces: [from, to, class] in order, gaps left out.
// Classes (style.css): kw keyword, fn function, st text, nu number, co comment, va variable,
// ke JSON key or XML attribute, li true/false/null. Works on broken text too.
import { isFunction, isKeyword, sqlTokens } from "./format.js";

export function colorize(kind, text) {
  return ({ json: colorJSON, xml: colorXML, sql: colorSQL })[kind]?.(text) || [];
}

function colorJSON(text) {
  const out = [];
  const re = /"(?:[^"\\\n]|\\.)*"?|-?\d[\d.eE+-]*|\b(?:true|false|null)\b/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let cls = "nu";
    if (m[0][0] === '"') {
      let j = re.lastIndex;
      while (text[j] === " " || text[j] === "\t") j++;
      cls = text[j] === ":" ? "ke" : "st";
    } else if (/^[tfn]/.test(m[0])) cls = "li";
    out.push([m.index, re.lastIndex, cls]);
  }
  return out;
}

function colorXML(text) {
  const out = [];
  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<![^>]*>?|<\/?[^\s<>/="']+|&[#\w]+;/g;
  // name, "value" pairs up to the end of the tag
  const inTag = /\s+|[^\s=<>/"']+|=|"[^"<]*"?|'[^'<]*'?|\/?>|\//y;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const s = m[0];
    const end = re.lastIndex;
    if (s.startsWith("<!--") || s.startsWith("<?") || (s.startsWith("<!") && !s.startsWith("<![CDATA["))) out.push([m.index, end, "co"]);
    else if (s.startsWith("<![CDATA[")) out.push([m.index, end, "st"]);
    else if (s[0] === "&") out.push([m.index, end, "li"]);
    else {
      out.push([m.index, end, "kw"]);
      inTag.lastIndex = end;
      for (let a = inTag.exec(text); a; a = inTag.exec(text)) {
        const at = a.index;
        re.lastIndex = inTag.lastIndex;
        if (a[0] === ">" || a[0] === "/>") { out.push([at, re.lastIndex, "kw"]); break; }
        if (/^["']/.test(a[0])) out.push([at, re.lastIndex, "st"]);
        else if (/^[^\s=/]/.test(a[0])) out.push([at, re.lastIndex, "ke"]);
      }
    }
  }
  return out;
}

const TYPES = /^(?:big|small|tiny)?int$|^(?:integer|bit|bool|boolean|n?varchar|n?char|n?text|date|time|datetime2?|timestamp|decimal|numeric|money|float|real|double|uniqueidentifier|uuid|xml|jsonb?|blob|clob|varbinary)$/i;

function colorSQL(text) {
  const out = [];
  const toks = sqlTokens(text, []);
  toks.forEach((t, i) => {
    let cls = "";
    if (t.t === "lc" || t.t === "bc") cls = "co";
    else if (t.t === "str") cls = "st";
    else if (t.t === "num") cls = "nu";
    else if (t.t === "ph") cls = "va";
    else if (t.t === "go") cls = "kw";
    else if (t.t === "word") {
      const next = toks[i + 1];
      const call = next?.t === "(";
      if (/^[@#]/.test(t.v)) cls = "va";
      else if (/^(?:null|true|false)$/i.test(t.v)) cls = "li";
      else if (toks[i - 1]?.t === ".") cls = call ? "fn" : "";
      else if (isKeyword(t.v)) cls = isFunction(t.v) && call ? "fn" : "kw";
      else if (TYPES.test(t.v)) cls = "kw";
      else if (call && !next.gap) cls = "fn";
    }
    if (cls) out.push([t.at, t.end, cls]);
  });
  return out;
}
