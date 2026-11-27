// Minimal markdown structure reader for the two input documents.
// Only headings, "- Key: value" bullets (with nested bullets), and pipe tables are understood.

export function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function parseMarkdown(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const doc = { title: '', sections: [] };
  let sec = null;
  let sub = null;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence) {
      let m;
      if ((m = /^#\s+(.+?)\s*#*\s*$/.exec(line)) && !doc.title) { doc.title = m[1]; continue; }
      if ((m = /^##\s+(.+?)\s*#*\s*$/.exec(line))) {
        sec = { name: m[1], body: [], subsections: [] };
        sub = null;
        doc.sections.push(sec);
        continue;
      }
      if ((m = /^###\s+(.+?)\s*#*\s*$/.exec(line)) && sec) {
        sub = { name: m[1], body: [] };
        sec.subsections.push(sub);
        continue;
      }
    }
    if (sub) sub.body.push(line);
    else if (sec) sec.body.push(line);
  }
  for (const s of doc.sections) {
    s.body = s.body.join('\n').trim();
    for (const ss of s.subsections) ss.body = ss.body.join('\n').trim();
  }
  return doc;
}

export function findSection(doc, ...names) {
  const wanted = names.map(norm);
  return doc.sections.find((s) => wanted.some((w) => norm(s.name).startsWith(w))) || null;
}

function splitRow(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  const cells = [];
  let cur = '';
  let tick = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '`') tick = !tick;
    if (c === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '|' && !tick) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

export function parseTable(body) {
  const rows = [];
  const lines = String(body || '').split('\n').filter((l) => /^\s*\|/.test(l));
  if (lines.length < 2) return rows;
  const header = splitRow(lines[0]).map(norm);
  for (const line of lines.slice(1)) {
    if (/^\s*\|?\s*:?-{2,}/.test(line)) continue;
    const cells = splitRow(line);
    const row = {};
    header.forEach((h, i) => { row[h] = (cells[i] || '').trim(); });
    if (Object.values(row).some((v) => v)) rows.push(row);
  }
  return rows;
}

// "- Key: value" bullets. Nested bullets under a key become a list value.
export function parseFields(body) {
  const fields = {};
  let last = null;
  let inFence = false;
  for (const raw of String(body || '').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      if (last) fields[last.key].fence = (fields[last.key].fence || '') + raw + '\n';
      continue;
    }
    if (inFence) {
      if (last) fields[last.key].fence = (fields[last.key].fence || '') + raw + '\n';
      continue;
    }
    let m;
    if ((m = /^[-*]\s+([A-Za-z][A-Za-z0-9 _/-]*?)\s*:\s*(.*)$/.exec(raw))) {
      last = { key: norm(m[1]) };
      fields[last.key] = { value: m[2].trim(), items: [], label: m[1] };
      continue;
    }
    if ((m = /^\s{2,}(?:[-*]|\d+[.)])\s+(.*)$/.exec(raw)) && last) {
      fields[last.key].items.push(m[1].trim());
      continue;
    }
    if (/^\s{2,}\S/.test(raw) && last) {
      const f = fields[last.key];
      if (f.items.length) f.items[f.items.length - 1] += ' ' + raw.trim();
      else f.value = (f.value + ' ' + raw.trim()).trim();
    }
  }
  return fields;
}

export function fieldText(fields, ...keys) {
  for (const k of keys) {
    const f = fields[norm(k)];
    if (!f) continue;
    const parts = [];
    if (f.value) parts.push(f.value);
    if (f.items.length) parts.push(...f.items);
    if (f.fence) parts.push(f.fence.trim());
    return parts.join('\n').trim();
  }
  return '';
}

export function fieldList(fields, ...keys) {
  for (const k of keys) {
    const f = fields[norm(k)];
    if (!f) continue;
    const out = [];
    if (f.value) out.push(...splitList(f.value));
    for (const it of f.items) out.push(...(f.value ? [it] : splitList(it)));
    return out.filter(Boolean);
  }
  return [];
}

export function splitList(s) {
  return String(s || '')
    .split(/,(?![^`]*`)/)
    .map((x) => x.trim().replace(/^`|`$/g, '').trim())
    .filter((x) => x && !/^(none|n\/a|-)$/i.test(x));
}

export function stripTicks(s) {
  return String(s || '').trim().replace(/^`+|`+$/g, '').trim();
}
