import { parseEnv } from 'node:util';

const stateOf = value => value === undefined ? 'not set' : value.trim() === '' ? 'empty' : /^<.*>$/.test(value.trim()) ? 'placeholder' : 'set';

/** Each name of a secrets file, the example's and the file's own, with whether it is set, and never its value. */
export function envStatus(example, text) {
  const have = text === null ? {} : parseEnv(text);
  return [...new Set([...Object.keys(parseEnv(example)), ...Object.keys(have)])].sort().map(name => ({ name, state: stateOf(have[name]) }));
}

/** The names among `wanted` that no file sets. */
export function notSet(files, wanted) {
  const set = new Set(files.flat().filter(r => r.state === 'set').map(r => r.name));
  return wanted.filter(name => !set.has(name));
}
