// Limited YAML reader for ord wallet batch files.
// Supports block mappings, block sequences, plain and quoted scalars,
// comments, and folded/literal block scalars used in the handbook example
// (docs.ordinals.com/guides/batch-inscribing.html). Flow collections,
// anchors, aliases, tags, and directives are rejected with a line number.

const BLOCKED_PLAIN = /^(?:[&*!|>%@`]|---$|\.\.\.$)/;
export const MAX_YAML_BYTES = 5 * 1024 * 1024;
export const MAX_YAML_DEPTH = 64;

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? `Line ${line}: ${message}` : message);
    this.name = 'YamlError';
    this.line = line || 0;
  }
}

function isSpace(ch) {
  return ch === ' ' || ch === '\t';
}

function trimEnd(text) {
  let end = text.length;
  while (end > 0 && isSpace(text[end - 1])) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

function trim(text) {
  let start = 0;
  let end = text.length;
  while (start < end && isSpace(text[start])) start += 1;
  while (end > start && isSpace(text[end - 1])) end -= 1;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}

function isBlank(text) {
  for (let i = 0; i < text.length; i++) {
    if (!isSpace(text[i]) && text[i] !== '\r') return false;
  }
  return true;
}

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && line[i + 1] === "'") {
          i += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || isSpace(line[i - 1]))) {
      return trimEnd(line.slice(0, i));
    }
  }
  return trimEnd(line);
}

function indentOf(raw, line) {
  let n = 0;
  while (n < raw.length && raw[n] === ' ') n += 1;
  if (raw[n] === '\t') throw new YamlError('Tabs are not allowed for indentation.', line);
  return n;
}

function unescapeDouble(text, line) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = text[++i];
    if (next == null) throw new YamlError('Unterminated escape in a double-quoted string.', line);
    const map = { '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\u0085', _: '\u00a0' };
    if (map[next] != null) {
      out += map[next];
      continue;
    }
    if (next === 'x' || next === 'u' || next === 'U') {
      const width = next === 'x' ? 2 : next === 'u' ? 4 : 8;
      const hex = text.slice(i + 1, i + 1 + width);
      if (!new RegExp(`^[0-9a-fA-F]{${width}}$`).test(hex)) {
        throw new YamlError('Invalid hex escape in a double-quoted string.', line);
      }
      out += String.fromCodePoint(Number.parseInt(hex, 16));
      i += width;
      continue;
    }
    throw new YamlError(`Unknown escape \\${next} in a double-quoted string.`, line);
  }
  return out;
}

function parseQuoted(text, line) {
  const quote = text[0];
  let i = 1;
  let raw = '';
  while (i < text.length) {
    const ch = text[i];
    if (quote === '"' && ch === '\\') {
      raw += ch + (text[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (ch === quote) {
      if (quote === "'" && text[i + 1] === "'") {
        raw += "'";
        i += 2;
        continue;
      }
      const rest = trim(text.slice(i + 1));
      if (rest) throw new YamlError('Unexpected text after a quoted string.', line);
      return quote === '"' ? unescapeDouble(raw, line) : raw;
    }
    raw += ch;
    i += 1;
  }
  throw new YamlError('Unterminated quoted string.', line);
}

function parsePlain(text, line) {
  const value = trim(text);
  if (!value) return '';
  if (BLOCKED_PLAIN.test(value) || value.startsWith('{') || value.startsWith('[')) {
    throw new YamlError('This YAML construct is not supported. Use block mappings, sequences, and scalars.', line);
  }
  if (value === '~' || value === 'null' || value === 'Null' || value === 'NULL') return null;
  if (value === 'true' || value === 'True' || value === 'TRUE') return true;
  if (value === 'false' || value === 'False' || value === 'FALSE') return false;
  if (value === '.inf' || value === '.Inf' || value === '.INF') return Infinity;
  if (value === '-.inf' || value === '-.Inf' || value === '-.INF') return -Infinity;
  if (value === '.nan' || value === '.NaN' || value === '.NAN') return NaN;
  if (/^[-+]?[0-9]+$/.test(value)) {
    const n = Number(value);
    if (!Number.isSafeInteger(n)) return value;
    return n;
  }
  if (/^[-+]?[0-9]+\.[0-9]+$/.test(value)) {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new YamlError('Number is not finite.', line);
    return n;
  }
  return value;
}

function parseScalarToken(text, line) {
  const value = trim(text);
  if (!value) return { kind: 'empty' };
  if (value[0] === '"' || value[0] === "'") return { kind: 'value', value: parseQuoted(value, line) };
  if (value === '|' || value === '>' || /^[|>][+-]?$/.test(value) || /^[|>][+-]?\d+$/.test(value) || /^[|>]\d+[+-]?$/.test(value)) {
    return { kind: 'block', header: value };
  }
  return { kind: 'value', value: parsePlain(value, line) };
}

function findColon(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") {
          i += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ':' && (i === text.length - 1 || isSpace(text[i + 1]))) return i;
  }
  return -1;
}

function parseKey(text, line) {
  const key = trim(text);
  if (!key) throw new YamlError('Missing mapping key.', line);
  if (key[0] === '"' || key[0] === "'") return String(parseQuoted(key, line));
  if (BLOCKED_PLAIN.test(key) || key.startsWith('{') || key.startsWith('[')) {
    throw new YamlError('This YAML construct is not supported in a mapping key.', line);
  }
  return key;
}

function readLines(source) {
  const rawLines = String(source ?? '').replace(/^\uFEFF/, '').split(/\n/);
  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i].endsWith('\r') ? rawLines[i].slice(0, -1) : rawLines[i];
    const line = i + 1;
    if (isBlank(raw)) {
      lines.push({ line, indent: indentOf(raw, line), text: '', raw, blank: true });
      continue;
    }
    const indent = indentOf(raw, line);
    const afterIndent = raw.slice(indent);
    if (afterIndent[0] === '#') {
      lines.push({ line, indent, text: '', raw, blank: true });
      continue;
    }
    const text = stripComment(afterIndent);
    if (!text) {
      lines.push({ line, indent, text: '', raw, blank: true });
      continue;
    }
    if (text === '---' || text === '...') {
      throw new YamlError('Document markers are not supported.', line);
    }
    lines.push({ line, indent, text, raw, blank: false });
  }
  return lines;
}

function skipBlank(lines, i) {
  while (i < lines.length && lines[i].blank) i += 1;
  return i;
}

function checkDepth(depth, line) {
  if (depth > MAX_YAML_DEPTH) {
    throw new YamlError(`Nesting is deeper than ${MAX_YAML_DEPTH} levels.`, line);
  }
}

function parseBlockScalar(lines, start, parentIndent, header, line) {
  const folded = header[0] === '>';
  const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
  const explicit = header.match(/[1-9]/);
  let i = start;
  let contentIndent = explicit ? parentIndent + Number(explicit[0]) : null;
  const collected = [];
  while (i < lines.length) {
    const row = lines[i];
    if (row.blank) {
      if (contentIndent == null) {
        collected.push('');
        i += 1;
        continue;
      }
      const rawIndent = indentOf(row.raw, row.line);
      if (isBlank(row.raw) || rawIndent >= contentIndent) {
        collected.push('');
        i += 1;
        continue;
      }
      break;
    }
    if (row.indent <= parentIndent) break;
    if (contentIndent == null) contentIndent = row.indent;
    if (row.indent < contentIndent) break;
    collected.push(row.raw.slice(contentIndent));
    i += 1;
  }
  if (contentIndent == null) return { value: '', next: start };
  let text;
  if (folded) {
    const parts = [];
    let buf = [];
    const flush = () => {
      parts.push(buf.join(' '));
      buf = [];
    };
    for (const piece of collected) {
      if (piece === '') {
        if (buf.length) flush();
        parts.push('');
      } else buf.push(piece);
    }
    if (buf.length) flush();
    text = parts.join('\n');
  } else {
    text = collected.join('\n');
  }
  if (chomp === 'strip') text = text.replace(/\n+$/, '');
  else if (chomp === 'clip') text = `${text.replace(/\n+$/, '')}\n`;
  else if (!text.endsWith('\n')) text += '\n';
  return { value: text, next: i };
}

function parseNode(lines, start, indent, depth) {
  checkDepth(depth, lines[Math.min(start, lines.length - 1)]?.line || 1);
  let i = skipBlank(lines, start);
  if (i >= lines.length) return { value: null, next: i };
  const row = lines[i];
  if (row.indent < indent) return { value: null, next: i };
  if (row.indent > indent) throw new YamlError('Unexpected indentation.', row.line);
  if (row.text === '-' || row.text.startsWith('- ')) return parseSequence(lines, i, indent, depth);
  if (findColon(row.text) !== -1) return parseMapping(lines, i, indent, depth);
  const token = parseScalarToken(row.text, row.line);
  if (token.kind === 'block') {
    const block = parseBlockScalar(lines, i + 1, row.indent, token.header, row.line);
    return { value: block.value, next: block.next };
  }
  if (token.kind === 'empty') return { value: null, next: i + 1 };
  return { value: token.value, next: i + 1 };
}

function parseSequence(lines, start, indent, depth) {
  checkDepth(depth, lines[start]?.line || 1);
  const items = [];
  let i = start;
  while (true) {
    i = skipBlank(lines, i);
    if (i >= lines.length) break;
    const row = lines[i];
    if (row.indent < indent) break;
    if (row.indent > indent) throw new YamlError('Unexpected indentation in a sequence.', row.line);
    if (!(row.text === '-' || row.text.startsWith('- '))) break;
    const rest = row.text === '-' ? '' : row.text.slice(2);
    if (!rest) {
      const nested = parseNode(lines, i + 1, indent + 2, depth + 1);
      const look = skipBlank(lines, i + 1);
      if (look >= lines.length || lines[look].indent <= indent) {
        items.push(null);
        i += 1;
        continue;
      }
      items.push(nested.value);
      i = nested.next;
      continue;
    }
    if (findColon(rest) !== -1) {
      const mapped = parseMapping(lines, i + 1, indent + 2, depth + 1, {
        line: row.line,
        indent: indent + 2,
        text: rest,
        raw: row.raw,
        blank: false,
      });
      items.push(mapped.value);
      i = mapped.next;
      continue;
    }
    const token = parseScalarToken(rest, row.line);
    if (token.kind === 'block') {
      const block = parseBlockScalar(lines, i + 1, indent, token.header, row.line);
      items.push(block.value);
      i = block.next;
      continue;
    }
    items.push(token.kind === 'empty' ? null : token.value);
    i += 1;
  }
  return { value: items, next: i };
}

function parseMapping(lines, start, indent, depth, firstRow = null) {
  checkDepth(depth, firstRow?.line || lines[start]?.line || 1);
  const value = Object.create(null);
  const seen = new Set();
  let i = start;
  let pending = firstRow;
  while (true) {
    let row;
    if (pending) {
      row = pending;
      pending = null;
    } else {
      i = skipBlank(lines, i);
      if (i >= lines.length) break;
      row = lines[i];
      if (row.indent < indent) break;
      if (row.indent > indent) throw new YamlError('Unexpected indentation in a mapping.', row.line);
      if (row.text === '-' || row.text.startsWith('- ')) break;
    }
    const colon = findColon(row.text);
    if (colon === -1) throw new YamlError('Expected a mapping key followed by ":".', row.line);
    const key = parseKey(row.text.slice(0, colon), row.line);
    if (seen.has(key)) throw new YamlError(`Duplicate key "${key}".`, row.line);
    seen.add(key);
    const rest = row.text.slice(colon + 1);
    const token = parseScalarToken(rest, row.line);
    const after = pending ? start : i + 1;
    if (token.kind === 'block') {
      const block = parseBlockScalar(lines, after, indent, token.header, row.line);
      value[key] = block.value;
      i = block.next;
      continue;
    }
    if (token.kind === 'value') {
      value[key] = token.value;
      if (!firstRow || row !== firstRow) i += 1;
      else i = start;
      continue;
    }
    const look = skipBlank(lines, after);
    if (look < lines.length && lines[look].indent > indent) {
      const nested = parseNode(lines, look, lines[look].indent, depth + 1);
      value[key] = nested.value;
      i = nested.next;
      continue;
    }
    // YAML allows a block sequence at the same indent as its parent key:
    // inscriptions:
    // - file: mango.avif
    if (look < lines.length && lines[look].indent === indent && (lines[look].text === '-' || lines[look].text.startsWith('- '))) {
      const nested = parseSequence(lines, look, indent, depth + 1);
      value[key] = nested.value;
      i = nested.next;
      continue;
    }
    value[key] = null;
    if (!firstRow || row !== firstRow) i += 1;
    else i = start;
  }
  return { value, next: i };
}

export function parseYaml(source) {
  const text = String(source ?? '');
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_YAML_BYTES) {
    throw new YamlError(`The batch file is larger than ${MAX_YAML_BYTES} bytes.`, 1);
  }
  if (!trim(text)) throw new YamlError('The batch file is empty.', 1);
  const lines = readLines(text);
  const start = skipBlank(lines, 0);
  if (start >= lines.length) throw new YamlError('The batch file is empty.', 1);
  try {
    const parsed = parseNode(lines, start, lines[start].indent, 1);
    const leftover = skipBlank(lines, parsed.next);
    if (leftover < lines.length) {
      throw new YamlError('Unexpected content after the document.', lines[leftover].line);
    }
    return parsed.value;
  } catch (error) {
    if (error instanceof YamlError) throw error;
    if (error instanceof RangeError) {
      throw new YamlError('Nesting is too deep to parse.', lines[start].line);
    }
    throw error;
  }
}
