// Storage and change detection. No VS Code imports, so it can be tested alone.
const fs = require('fs');
const path = require('path');

const FILE = 'mintex.json';

function load(root) {
  let json;
  try {
    json = fs.readFileSync(path.join(root, FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  try {
    return JSON.parse(json);
  } catch {
    // Never treat a broken file as empty: the next save would erase it.
    throw new Error(`${FILE} is not valid JSON (merge conflict?). Fix it first.`);
  }
}

function save(root, notes) {
  const sorted = Object.fromEntries(Object.keys(notes).sort().map((k) => [k, notes[k]]));
  const tmp = path.join(root, `${FILE}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(sorted, null, 2)}\n`);
  fs.renameSync(tmp, path.join(root, FILE));
}

// FNV-1a over the words of the code, so indentation and line breaks don't count.
function hash(code) {
  let value = 0xcbf29ce484222325n;
  for (const word of code.split(/\s+/).filter(Boolean)) {
    for (const byte of Buffer.from(`${word} `)) {
      value = BigInt.asUintN(64, (value ^ BigInt(byte)) * 0x100000001b3n);
    }
  }
  return value.toString(16).padStart(16, '0');
}

function set(root, key, text, code) {
  if (!text.trim()) throw new Error('The explanation is empty. Use Delete to remove it.');
  const notes = load(root);
  notes[key] = { text: text.trim(), code_hash: hash(code) };
  save(root, notes);
}

function remove(root, key) {
  const notes = load(root);
  delete notes[key];
  save(root, notes);
}

function get(root, key, code) {
  const note = load(root)[key];
  return { text: note?.text, stale: Boolean(note) && note.code_hash !== hash(code) };
}

module.exports = { get, set, remove };
