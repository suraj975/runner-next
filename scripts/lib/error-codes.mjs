// Finds every code passed as the last string argument of `new HttpError(...)`, `new CommandError(...)` or `new ConnectorError(...)`.
export function errorCodesIn(text) {
  const out = [];
  const re = /new (?:HttpError|CommandError|ConnectorError)\(/g;
  let m;
  while ((m = re.exec(text))) {
    let i = re.lastIndex;
    let depth = 1;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (ch === "'" || ch === '"' || ch === '`') {
        let j = i + 1;
        while (j < text.length && text[j] !== ch) j += text[j] === '\\' ? 2 : 1;
        i = j + 1;
        continue;
      }
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      i++;
    }
    const lit = /'([a-z][a-z_]+)'\s*$/.exec(text.slice(re.lastIndex, i - 1).trim());
    if (lit) out.push(lit[1]);
  }
  return out;
}
