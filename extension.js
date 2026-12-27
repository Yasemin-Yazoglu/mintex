const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const store = require('./notes');

const ARROW_OR_WRAPPED = /=\s*(async\s+)?(function\b|(<[^>]*>\s*)?(\([^]*?\)|[\w$]+)\s*(:[^=;]+)?=>)|=\s*(React\.)?(memo|forwardRef)\b/;

// The source of a symbol, as whole lines.
function codeOf(document, symbol) {
  const lines = [];
  for (let i = symbol.range.start.line; i <= symbol.range.end.line; i++) lines.push(document.lineAt(i).text);
  return lines.join('\n');
}

function isFunction(document, symbol) {
  const K = vscode.SymbolKind;
  if ([K.Function, K.Method, K.Constructor, K.Class].includes(symbol.kind)) return true;
  // `const Button = () => ...` is reported as a variable.
  return [K.Variable, K.Constant, K.Property].includes(symbol.kind)
    && ARROW_OR_WRAPPED.test(codeOf(document, symbol));
}

// Every function of a document, asked from the installed language extension.
async function functionsOf(document) {
  const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri);
  const found = [];
  const visit = (list, parents) => {
    for (const s of list || []) {
      const names = [...parents, s.name];
      if (s.range && isFunction(document, s)) found.push({ symbol: s, name: names.join('.') });
      visit(s.children, names);
    }
  };
  visit(symbols, []);
  return found;
}

function target(document, fn) {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) return;
  const file = path.relative(folder.uri.fsPath, document.uri.fsPath).split(path.sep).join('/');
  if (file.startsWith('..')) return;
  return {
    root: folder.uri.fsPath, file, name: fn.name, uri: document.uri.toString(),
    line: fn.symbol.range.start.line, key: `${file}#${fn.name}`, code: codeOf(document, fn.symbol),
  };
}

const namedAt = (functions, position) => functions.find((f) => f.symbol.selectionRange.contains(position));

// The function behind the word: declared right here, or defined somewhere else.
async function resolve(document, position) {
  const here = namedAt(await functionsOf(document), position);
  if (here) return target(document, here);
  const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', document.uri, position);
  for (const d of definitions || []) {
    const uri = d.targetUri || d.uri;
    const range = d.targetSelectionRange || d.range;
    const other = await vscode.workspace.openTextDocument(uri);
    const fn = namedAt(await functionsOf(other), range.start);
    if (fn) return target(other, fn);
  }
}

// Reads the code again, so an open panel never works with an old version.
async function reload(t) {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(t.uri));
  const fn = (await functionsOf(document)).find((f) => f.name === t.name);
  if (!fn) throw new Error(`${t.name} no longer exists in ${t.file}.`);
  return target(document, fn);
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function activate(context) {
  let requested; // The word whose popup was asked for.
  let panel;
  let current;

  const marker = vscode.window.createTextEditorDecorationType({
    after: { margin: '0 0 0 2em', color: new vscode.ThemeColor('editorWarning.foreground') },
  });

  async function run(action) {
    try {
      await action();
    } catch (error) {
      vscode.window.showErrorMessage(`mintex: ${error.message}`);
    }
  }

  async function mark(editor) {
    const { document } = editor;
    const flags = [];
    try {
      for (const fn of await functionsOf(document)) {
        const t = target(document, fn);
        if (!t || !store.get(t.root, t.key, t.code).stale) continue;
        flags.push({
          range: document.lineAt(t.line).range,
          renderOptions: { after: { contentText: `⚠ ${t.name}: explanation may be outdated` } },
        });
      }
      editor.setDecorations(marker, flags);
    } catch (error) {
      vscode.window.setStatusBarMessage(`mintex: ${error.message}`, 5000);
    }
  }
  const markAll = () => Promise.all(vscode.window.visibleTextEditors.map(mark));

  async function show() {
    const editor = vscode.window.activeTextEditor;
    const range = editor?.document.getWordRangeAtPosition(editor.selection.start);
    if (!range) return;
    requested = { uri: editor.document.uri.toString(), range };
    await vscode.commands.executeCommand('editor.action.showHover');
  }

  const hover = vscode.languages.registerHoverProvider({ scheme: 'file' }, {
    async provideHover(document, position) {
      if (requested?.uri !== document.uri.toString() || !requested.range.contains(position)) return;
      const md = new vscode.MarkdownString();
      try {
        const t = await resolve(document, requested.range.start);
        if (!t) return;
        const note = store.get(t.root, t.key, t.code);
        const link = (label, action) =>
          `[${label}](command:mintex.${action}?${encodeURIComponent(JSON.stringify([t]))})`;
        md.isTrusted = { enabledCommands: ['mintex.open', 'mintex.approve', 'mintex.delete'] };
        md.appendMarkdown('**Explanation** of ').appendText(`${t.name} (${t.file})`).appendMarkdown('\n\n');
        if (note.stale) md.appendMarkdown('⚠ **The code changed after this was written.**\n\n');
        if (note.text) md.appendText(note.text); // Escaped: a note cannot contain working links.
        else md.appendMarkdown('_No explanation yet._');
        const links = note.text
          ? [note.stale && link('✓ Still correct', 'approve'), link('Edit', 'open'), link('Delete', 'delete')]
          : [link('Add explanation', 'open')];
        md.appendMarkdown(`\n\n---\n${links.filter(Boolean).join(' · ')}`);
      } catch (error) {
        md.appendText(error.message);
      }
      return new vscode.Hover(md, requested.range);
    },
  });

  async function change(t, action, text) {
    if (action === 'delete') {
      const answer = await vscode.window.showWarningMessage(
        `Delete the explanation of ${t.name}?`, { modal: true }, 'Delete');
      if (answer === 'Delete') store.remove(t.root, t.key);
    } else {
      const fresh = await reload(t);
      const value = action === 'approve' ? store.get(fresh.root, fresh.key, fresh.code).text : text;
      if (value === undefined) throw new Error('There is no explanation to approve.');
      store.set(fresh.root, fresh.key, value, fresh.code);
    }
    await markAll();
  }

  async function render() {
    const t = await reload(current);
    const note = store.get(t.root, t.key, t.code);
    const nonce = crypto.randomBytes(16).toString('hex');
    panel.title = `Explain ${t.name}`;
    panel.webview.html = `<!DOCTYPE html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
body { font-family: var(--vscode-font-family); padding: 12px; }
textarea { width: 100%; box-sizing: border-box; font-family: inherit; padding: 8px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); }
button { margin: 8px 6px 0 0; padding: 5px 14px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 0; cursor: pointer; }
.warn { color: var(--vscode-editorWarning-foreground); }
</style></head><body>
<h2>${escapeHtml(t.name)}</h2><p>${escapeHtml(t.file)}</p>
${note.stale ? '<p class="warn">⚠ The code changed after this was written.</p>' : ''}
<textarea id="text" rows="14" placeholder="What does it do, and why does it exist?">${escapeHtml(note.text || '')}</textarea>
<button data-action="save">Save</button>
${note.stale ? '<button data-action="approve">✓ Still correct</button>' : ''}
${note.text ? '<button data-action="delete">Delete</button>' : ''}
<script nonce="${nonce}">
const api = acquireVsCodeApi();
for (const button of document.querySelectorAll('button')) {
  button.onclick = () => api.postMessage({ action: button.dataset.action, text: document.getElementById('text').value });
}
</script></body></html>`;
  }

  const open = (t) => run(async () => {
    current = t;
    if (!panel) {
      panel = vscode.window.createWebviewPanel('mintex', 'Explanation', vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true });
      panel.onDidDispose(() => { panel = undefined; });
      panel.webview.onDidReceiveMessage(({ action, text }) => run(async () => {
        await change(current, action, text);
        await render();
      }));
    }
    await render();
    panel.reveal();
  });

  // There is no double-click event: a double click selects exactly one word by mouse.
  let timer;
  const selection = vscode.window.onDidChangeTextEditorSelection((event) => {
    clearTimeout(timer);
    const chosen = event.selections[0];
    if (event.kind !== vscode.TextEditorSelectionChangeKind.Mouse || chosen.isEmpty) return;
    const word = event.textEditor.document.getWordRangeAtPosition(chosen.start);
    if (word?.isEqual(chosen)) timer = setTimeout(show, 200);
  });

  context.subscriptions.push(
    marker, hover, selection,
    vscode.commands.registerCommand('mintex.show', show),
    vscode.commands.registerCommand('mintex.open', open),
    vscode.commands.registerCommand('mintex.approve', (t) => run(() => change(t, 'approve'))),
    vscode.commands.registerCommand('mintex.delete', (t) => run(() => change(t, 'delete'))),
    vscode.window.onDidChangeVisibleTextEditors(markAll),
    vscode.workspace.onDidSaveTextDocument(markAll),
  );
  markAll();
  // Language extensions may need a moment after startup.
  setTimeout(markAll, 5000);
}

module.exports = { activate };
