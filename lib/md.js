// Reads the Markdown that PROJECT.md and HACKATHON.md may contain: headings, tables and "- Field: value" lines.
// A line is an object { text, line, fenced }. Whoever understands a line sets `used` on it; reportUnused names the others.
// A `file` is what parseMarkdown returns, with the functions error(line, text) and warn(line, text) for the messages about it.

const FENCE_RE = /^\s*(```+|~~~+)/;
const SEPARATOR_RE = /^\s*\|?\s*:?-{2,}/;
const FIELD_RE = /^[-*+]\s+(?:\*\*)?([A-Za-z][A-Za-z0-9 _/-]*?)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/;
const NESTED_ITEM_RE = /^(\s{2,}|\t+)(?:[-*+]|\d+[.)])\s+(.*)$/;

// What the value of a key looks like: the forms of hk_redact in tools/lib/hack-common.sh, and a JWT. One with sk- has a digit.
const KEY_RE = new RegExp([
  /\bsk-(?=[\w-]*\d)[\w-]{16,}/, /gh[pousr]_[A-Za-z0-9]{20,}/, /github_pat_\w{20,}/, /xox[abporsx]-[A-Za-z0-9-]{10,}/,
  /AKIA[0-9A-Z]{16}/, /AIza[\w-]{30,}/, /eyJ[\w-]+\.eyJ[\w.-]+/, /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY(?:[^]*?-----END [A-Z ]*PRIVATE KEY)?.*/,
  // Any other one stands behind a name such as MAPS_KEY= and has a digit before a letter, as in 9f86, but not in v2 or prod-2026.
  // With a / or + in its first 16 characters it is base64, which has a capital letter, or a path such as /api/v2beta/places.
  /(?<=(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*["'`* ]*[=:]["'`* ]*)(?=[\w+/-]*\d[A-Za-z])(?=[\w-]{16}|[\w+/-]*[A-Z])[\w+/-]{16,}[^\s"'`]*/,
].map((form) => form.source).join('|'), 'g');

// Names are compared without letter case, spaces and punctuation.
export const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// The text inside backticks. The first line of a code block goes as a whole, because it may name a language: ```sh
export const stripTicks = (s) => String(s || '').trim().replace(/^`{3,}[^`\n]*\n|^`+|`+$/g, '').trim();
export const isNone = (s) => /^(none|n\/a|-)$/i.test(s);

// The entries of a comma list. A name in backticks may have a comma itself: `web/{a,b}.js` is one entry, `a.js, b.js` are two.
export function splitList(s) {
  const parts = String(s || '').match(/(?:`[^`\s]+`|[^,`])+/g) || [];
  return parts.map(stripTicks).filter((part) => part && !isNone(part));
}

// Splits at every | that is not inside backticks.
export function splitPipes(text) {
  const marked = text.replace(/`[^`]*`?|\|/g, (part) => (part === '|' ? '\n' : part));
  return marked.split('\n').map((part) => part.trim());
}

// Takes the HTML comments out of a line. `inComment` says whether a comment is open before the line, in the result after it.
function withoutComments(raw, inComment) {
  const text = (inComment ? `<!--${raw}` : raw).replace(/<!--.*?-->/g, '');
  const open = text.indexOf('<!--');
  return open < 0 ? { text, inComment: false } : { text: text.slice(0, open), inComment: true };
}

// Splits the text into lines. The lines inside a code fence are marked and stay as they are, the others lose their comments.
// The values of keys are taken out before, so that no message and no plan can show them; `keyLines` says where they stood.
function readLines(text) {
  const written = String(text).replace(/^\uFEFF/, '').replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n')
    .replace(/[\0-\x08\x0B-\x1F\x7F-\x9F\u202A-\u202E\u2066-\u2069]/g, ''); // they hide or turn text in a terminal
  const keyLines = [];
  const source = written.replace(KEY_RE, (value, at) => {
    keyLines.push(written.slice(0, at).split('\n').length);
    return value.replace(/\S.*/g, '[key]');
  });
  let openComment = 0; // the line where the comment began that is still open
  let fence = null;
  const lines = source.split('\n').map((raw, index) => {
    const item = { text: raw, line: index + 1, fenced: fence !== null };
    if (!fence) {
      const { text: rest, inComment } = withoutComments(raw, openComment > 0);
      item.text = rest;
      openComment = inComment ? (openComment || item.line) : 0;
    }
    const mark = FENCE_RE.exec(item.text)?.[1];
    if (mark && !fence) fence = { mark, line: item.line };
    else if (mark && mark.startsWith(fence.mark)) fence = null;
    return item;
  });
  return { lines, openFence: fence?.line, openComment, keyLines };
}

// Returns the title, the intro above the first section, the ## sections with their ### headings, and what readLines returns.
export function parseMarkdown(text) {
  const doc = { title: '', intro: { lines: [] }, sections: [], ...readLines(text) };
  let part = doc.intro; // the section or subsection that the next lines belong to
  for (const item of doc.lines) {
    const [, marks, name] = (!item.fenced && /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(item.text)) || [];
    const heading = { name, line: item.line, lines: [], subsections: [] };
    if (marks === '#' && !doc.title) {
      doc.title = name;
    } else if (marks === '##') {
      part = heading;
      doc.sections.push(heading);
    } else if (marks === '###' && doc.sections.length) {
      part = heading;
      doc.sections.at(-1).subsections.push(heading);
    } else {
      part.lines.push(item);
    }
  }
  return doc;
}

// A heading may go on after the name of its section: "Team members" is the section Team.
export const isSection = ({ name }, names) => names.some((wanted) => norm(name).startsWith(norm(wanted)));
export const findSections = (doc, names) => doc.sections.filter((section) => isSection(section, names));

// All sections of one kind as one: their lines and their ### headings.
export function joinSections(doc, { sections }) {
  const found = findSections(doc, sections);
  return { lines: found.flatMap((section) => section.lines), subsections: found.flatMap((section) => section.subsections) };
}

// Things with several names stand in the lists of model.js like this: "kind/type", the usual name first.
const allSpellings = (names) => names.flatMap((name) => name.split('/'));

// The usual one of all names for a column or field, written as norm() does it. It is empty when the list does not have the name.
export function usualName(names, name) {
  const spellings = names.map((group) => group.split('/').map(norm)).find((group) => group.includes(norm(name)));
  return spellings ? spellings[0] : '';
}

function tablesIn(lines) {
  const tables = [[]];
  for (const item of lines) {
    if (/^\s*\|/.test(item.text)) tables.at(-1).push(item);
    else tables.push([]);
  }
  return tables.filter((table) => table.length);
}

// The cells of a table row. \| is a bar inside a cell.
function splitRow(text) {
  const inner = text.trim().replace(/^\|/, '').replace(/\|$/, '').replaceAll('\\|', '\0');
  return splitPipes(inner).map((cell) => cell.replaceAll('\0', '|'));
}

// Returns every table row as an object: `_line` and its cells by the usual name of their column.
// `names` lists the accepted columns.
function readRows(lines, names, file) {
  const emptyRow = Object.fromEntries(names.map((group) => [norm(group.split('/')[0]), '']));
  const rows = [];
  for (const table of tablesIn(lines)) {
    const header = table[0];
    for (const item of table) item.used = true;
    if (!table.some((item) => SEPARATOR_RE.test(item.text))) {
      file.error(header.line, 'this table has no separator row');
      continue;
    }
    const titles = splitRow(header.text);
    const columns = titles.map((title) => usualName(names, title));
    const isUnknown = (i) => norm(titles[i]) && !columns[i];
    for (const [i, title] of titles.entries()) {
      const first = columns.indexOf(columns[i]);
      if (isUnknown(i)) file.error(header.line, `unknown column "${title}" (known: ${allSpellings(names).join(', ')})`);
      else if (columns[i] && first < i) file.error(header.line, `column "${title}" appears twice (before as "${titles[first]}")`);
    }
    for (const item of table.slice(1)) {
      const cells = splitRow(item.text);
      if (SEPARATOR_RE.test(item.text) || !cells.some(Boolean)) continue;
      if (cells.length > columns.length) file.error(item.line, 'row has more cells than its header');
      const row = { _line: item.line, ...emptyRow };
      for (const [i, column] of columns.entries()) row[column] ||= cells[i] || '';
      rows.push(row);
    }
  }
  return rows;
}

// Reads the tables in all sections of one kind. `toItem` turns a row into an entry or nothing; it also gets the earlier entries.
export function readTable(file, kind, toItem) {
  const section = joinSections(file, kind);
  const items = [];
  for (const row of readRows(section.lines, kind.columns, file)) {
    const item = toItem(row, row._line, items);
    if (item) items.push(item);
  }
  reportUnused(section, kind.sections[0], file);
  return items;
}

// Reads the "- Field: value" lines of a part. Returns { name, value, items, fence, line } by the usual name of the field; its items
// are the bullets below it, each { text, line }. `names` lists the accepted fields and `lists` those that may have bullets.
export function readFields(part, { fields: names, lists = [] }, what, file) {
  const fields = {};
  let field = null; // the field that the next lines belong to
  for (const item of part.lines) {
    const start = FIELD_RE.exec(item.text);
    const nested = NESTED_ITEM_RE.exec(item.text);
    if (item.fenced || FENCE_RE.test(item.text)) {
      if (!field || field.isList) continue;
      field.fence += `${item.text}\n`;
      item.used = true;
    } else if (start) {
      const [, name, value] = start;
      const key = usualName(names, name);
      const earlier = fields[key];
      field = null;
      item.used = true;
      if (!key) file.error(item.line, `unknown field "${name}" (known: ${allSpellings(names).join(', ')})`);
      else if (earlier) file.error(item.line, `field "${name}" appears twice (before as "${earlier.name}" in line ${earlier.line})`);
      else {
        field = { name, value: value.trim(), items: [], fence: '', line: item.line, isList: Boolean(usualName(lists, name)) };
        fields[key] = field;
      }
    } else if (field && nested) {
      const depth = nested[1].replaceAll('\t', '    ').length;
      field.depth ??= depth;
      if (field.isList && depth <= field.depth) {
        field.items.push({ text: nested[2].trim(), line: item.line });
        item.used = true;
      }
    } else if (field?.isList && !field.value && /^[-*+]\s/.test(item.text)) {
      field.items.push({ text: item.text.slice(1).trim(), line: item.line });
      item.used = true;
    } else if (field && /^\s{2,}\S/.test(item.text)) {
      const more = item.text.trim();
      if (field.items.length) field.items.at(-1).text += ` ${more}`;
      else field.value = `${field.value} ${more}`.trim();
      item.used = true;
    }
  }
  reportUnused(part, what, file);
  return fields;
}

// Reports every line and ### heading of a section that nobody has read.
export function reportUnused({ lines, subsections = [] }, what, file) {
  for (const { text, line, fenced, used } of lines) {
    if (used || fenced || !text.trim()) continue;
    if (/^\s*\|/.test(text)) file.error(line, `unexpected table row in ${what}`);
    else if (/^\s*\d+[.)]\s/.test(text)) file.error(line, `unexpected numbered item in ${what}`);
    else if (/^\s*[-*+]\s/.test(text)) file.error(line, `unexpected bullet in ${what}`);
    else file.warn(line, `unexpected text in ${what}`);
  }
  for (const { name, line } of subsections) file.error(line, `unexpected ### heading "${name}" in ${what}`);
}

// The value of a field and the bullets below it. A missing field has none.
export const fieldLines = (field) => (field ? [field.value, ...field.items.map((item) => item.text)].filter(Boolean) : []);
// All that a field says, as one text.
export const fieldText = (field) => (field ? [...fieldLines(field), field.fence.trim()].join('\n').trim() : '');

// The sentences that start with "Guess:", each with its first line. One ends at a full stop before a capital letter, not at the
// one in 0.5 or a.js, or with its paragraph: before a blank line, a table row, a bullet, a heading or a numbered item.
export function findGuesses(lines) {
  const text = lines.map((item) => (item.fenced || FENCE_RE.test(item.text) ? '' : item.text)).join('\n');
  const sentences = text.matchAll(/Guess:(?:(?!\.\s+[A-Z]).|\n(?![ \t]*(?:$|[\n|]|(?:[-*+]|#+|\d+[.)])\s)))*\.?/g);
  return [...sentences].map(({ 0: sentence, index }) => {
    const line = text.slice(0, index).split('\n').length;
    return { line, text: sentence.replace(/\s*\n\s*/g, ' ').trim() };
  });
}
