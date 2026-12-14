// P4.R1/R2: test-only adapter. No production import, public type or cache.
// A failed dispatch returns undefined. Callers immediately retry in JS using
// the original source and options. The borrowed words never leave run().
const failures = ['unknown', 'unsupported', 'incomplete', 'capacity', 'context', 'attribute', 'pair'];
export function createCandidate(module) {
  let api;
  try {
    api = new WebAssembly.Instance(module).exports;
    if (api.version() !== 1 || !(api.memory instanceof WebAssembly.Memory)
      || ['prepare', 'run', 'output'].some(key => typeof api[key] !== 'function')) api = undefined;
  } catch { api = undefined; }
  let counts = {};
  function run(name, source, mode, project) {
    const stat = counts[name] ??= { hits: 0, units: 0, reasons: {} };
    function reject(reason) {
      stat.reasons[reason] = (stat.reasons[reason] ?? 0) + 1;
    }
    if (!api) return reject('abi');
    if (source.length > 65_536) return reject('capacity');
    let words;
    try {
      const base = api.prepare(source.length);
      if (!base) return reject('capacity');
      const input = new Uint16Array(api.memory.buffer, base, source.length);
      for (let i = 0; i < source.length; i++) input[i] = source.charCodeAt(i);
      stat.units += input.length;
      const length = api.run(mode);
      if (length < 0) return reject(failures[-length] ?? 'invalid');
      if (length > 131_072 || length % 4) return reject('invalid');
      words = new Uint32Array(api.memory.buffer, api.output(), length);
    } catch { return reject('wasm'); }
    const result = project(source, words);
    if (result === undefined) return reject('projection');
    stat.hits++;
    return result;
  }
  return {
    parseExpressionRecords: source => run('expression', source, 1, expression),
    lex: source => run('lex', source, 1, tokens),
    call(source, start = 0) {
      if (start !== 0) return;
      return run('call', source, 1, (source, words) => {
        const root = expression(source, words)?.calls.find(call => call.start === 0);
        if (root && root.close === source.length - 1) return root;
      });
    },
    inline(text, start, end) {
      if (start !== 0 || end !== text.length || /[\r\n]/.test(text)) {
        const stat = counts.inline ??= { hits: 0, units: 0, reasons: {} };
        stat.reasons.subrange = (stat.reasons.subrange ?? 0) + 1;
        return;
      }
      return run('inline', text, 2, inline);
    },
    tag(text, allowTail = false) {
      return run('tag', text, 3, (source, words) => tag(source, words, allowTail));
    },
    pairs(tags) {
      const tape = tags.map(tag => (tag.closing ? '-' : '+') + tag.name + '\n').join('');
      return run('pairs', tape, 4, (_, words) => {
        const pairs = [];
        for (let i = 0; i < words.length; i += 4) {
          if (words[i] !== 30 || words[i+1] >= words[i+2] || words[i+2] >= tags.length) return;
          pairs.push([words[i+1], words[i+2], words[i+3]]);
        }
        return pairs;
      });
    },
    stats() { return { counts: structuredClone(counts), linearBytes: api?.memory.buffer.byteLength ?? 0 }; },
    reset() { counts = {}; },
  };
}

function tokens(source, words) {
  const tokens = [];
  for (let i = 0; i < words.length && words[i] < 10; i += 4) {
    const k = words[i], start = words[i+1], end = words[i+2];
    if (end <= start || end > source.length || k < 1 || k > 4) return;
    const value = source.slice(start, end);
    if (k === 2) {
      const number = Number(value);
      if (!Number.isFinite(number)) return;
      tokens.push({ kind: 'number', value, start, number });
    } else if (k === 4) tokens.push({ kind: 'string', value: value.slice(1, -1), start });
    else tokens.push({ kind: k === 1 ? 'ident' : 'punct', value, start });
  }
  tokens.push({ kind: 'eof', value: '', start: source.length });
  return tokens;
}

function expression(source, words) {
  const stream = tokens(source, words);
  if (!stream) return;
  const references = [], postfix = [], calls = [], slots = new Map();
  for (let i = (stream.length - 1) * 4; i < words.length; i += 4) {
    const op = words[i], start = words[i+1], end = words[i+2], extra = words[i+3];
    if (end <= start || end > source.length || op < 10 || op > 16) return;
    const name = source.slice(start, end);
    if (op === 15 || op === 16) {
      if (!slots.has(extra)) slots.set(extra, { args: [] });
      const slot = slots.get(extra);
      if (op === 15) slot.args.push({ start, end });
      else slot.close = start;
      continue;
    }
    if (op === 10) references.push({ name, range: [start, end] });
    if (op === 14) {
      const slot = slots.get(start);
      if (!slot || slot.close == null || slot.args.length !== extra) return;
      const commas = slot.args.slice(1).map(arg => source.lastIndexOf(',', arg.start - 1));
      calls.push({ name, start, nameEnd: end, open: source.indexOf('(', end),
        args: slot.args, commas, close: slot.close });
    }
    postfix.push([op, name, extra]);
  }
  return { tokens: stream, references, calls, postfix };
}

function inline(text, words) {
  const nodes = [];
  function append(from, to, value) {
    if (from === to) return;
    const previous = nodes.at(-1);
    if (previous?.type === 'text') {
      previous.to = to;
      previous.value += value;
    } else nodes.push({ type: 'text', from, to, value });
  }
  let cursor = 0;
  for (let i = 0; i < words.length; i += 4) {
    const kind = words[i], from = words[i+1], to = words[i+2], value = words[i+3];
    if (from < cursor || to <= from || to > text.length) return;
    append(cursor, from, text.slice(cursor, from));
    if (kind === 20) append(from, to, text[from+1]);
    else if (kind === 21) {
      let code = text.slice(from+value, to-value);
      if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) code = code.slice(1, -1);
      nodes.push({ type: 'inlineCode', from, to, value: code });
    } else if (kind === 22) {
      if (text[from-1] === '~') return;
      nodes.push({ type: 'interpolation', from, to, value: text.slice(from+2, to-2).trim() });
    } else if (kind === 23) {
      if (to-from-2*value > 50_000 || /[*_~]/.test(text[from-1] ?? '')) return;
      nodes.push({ type: 'inlineMath', from, to, value: text.slice(from+value, to-value) });
    } else if (kind === 24) {
      if (value <= from || value >= to) return;
      nodes.push({ type: 'link', from, to, title: null, url: text.slice(value+2, to-1),
        children: [{ type: 'text', from: from+1, to: value, value: text.slice(from+1, value) }] });
    } else return;
    cursor = to;
  }
  append(cursor, text.length, text.slice(cursor));
  return nodes;
}

function tag(text, words, allowTail) {
  const attrs = Object.create(null);
  for (let i = 0; i < words.length; i += 4) {
    const kind = words[i], start = words[i+1], end = words[i+2], extra = words[i+3];
    if (end <= start || end > text.length) return;
    const name = text.slice(start, end);
    if (kind === 28) {
      if (Object.hasOwn(attrs, name)) return;
      if (extra === 0) attrs[name] = 'true';
      else {
        i += 4;
        if (words[i] !== 29 || words[i+1] !== extra || words[i+2] < extra || words[i+2] >= text.length) return;
        attrs[name] = text.slice(extra, words[i+2]);
      }
    } else if (kind >= 25 && kind <= 27 && i+4 === words.length) {
      if (extra > text.length || (!allowTail && /[^ \t]/.test(text.slice(extra)))) return;
      return { name, end: extra, attrs, closing: kind === 26, selfClosing: kind === 27 };
    } else return;
  }
}
