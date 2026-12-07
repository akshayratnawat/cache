const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

let items = [];
let focusIndex = 0;
let selectedIds = new Set();

const queryDot = () => document.querySelector('.query-dot');
const queryText = () => document.getElementById('query-text');
const itemsList = () => document.getElementById('items-list');
const emptyState = () => document.getElementById('empty-state');
const footer = () => document.getElementById('overlay-footer');

// ─── Clipboard helpers ───────────────────────────────────

async function readClipboard() {
  try {
    // Tauri v2 clipboard plugin
    return await invoke('plugin:clipboard-manager|read_text');
  } catch {
    try {
      // Fallback: browser clipboard API
      return await navigator.clipboard.readText();
    } catch {
      return '';
    }
  }
}

async function writeClipboard(text) {
  try {
    await invoke('plugin:clipboard-manager|write_text', { text });
  } catch {
    try {
      await navigator.clipboard.writeText(text);
    } catch {}
  }
}

// ─── Text reading (UI Automation → clipboard fallback) ──

async function readActiveText() {
  // Try UI Automation first (reads directly from focused text field)
  try {
    const text = await invoke('read_active_text');
    if (text && text.trim().length >= 3) return text.trim();
  } catch {}

  // Fallback: read clipboard
  try {
    const result = await readClipboard();
    const text = (typeof result === 'string' ? result : result?.text || '').trim();
    if (text.length >= 3) return text;
  } catch {}

  return '';
}

// ─── Save selection trigger ──────────────────────────────

listen('save-selection', async () => {
  const text = await readActiveText();
  if (text.length < 5) return;

  try {
    await invoke('save_to_vault', { text });
  } catch (err) {
    console.error('Save failed:', err);
  }
});

// ─── Overlay trigger ─────────────────────────────────────

listen('show-overlay', async () => {
  const query = await readActiveText();

  if (query.length < 3) {
    showEmpty('Type or select text in an AI app, then press Ctrl+Shift+Space');
    return;
  }

  // Show loading state
  queryDot().className = 'query-dot';
  queryText().textContent = query.length > 50 ? query.slice(0, 50) + '...' : query;
  itemsList().innerHTML = '<div class="empty-state"><div class="empty-dot" style="background:#a7f3d0;animation:breathe 1.4s ease-in-out infinite"></div><span>Searching vault...</span></div>';
  footer().style.display = 'none';

  // Retrieve
  try {
    items = await invoke('retrieve', { query });

    if (!items || items.length === 0) {
      showEmpty('No matches found');
      queryDot().className = 'query-dot empty';
      return;
    }

    // Auto-select high-score items
    selectedIds.clear();
    items.forEach((item, i) => {
      if ((item.score || 0) > 0.5) selectedIds.add(i);
    });
    if (selectedIds.size === 0 && items.length > 0) selectedIds.add(0);

    focusIndex = 0;
    queryDot().className = 'query-dot done';
    renderItems();
    footer().style.display = 'block';
  } catch (err) {
    showEmpty(err.toString());
    queryDot().className = 'query-dot error';
  }
});

// ─── Render ──────────────────────────────────────────────

function showEmpty(msg) {
  itemsList().innerHTML = `<div class="empty-state"><div class="empty-dot"></div><span>${msg}</span></div>`;
  footer().style.display = 'none';
  items = [];
}

function renderItems() {
  const list = itemsList();
  list.innerHTML = '';

  items.forEach((item, i) => {
    const el = document.createElement('div');
    el.className = 'item' + (i === focusIndex ? ' focused' : '') + (selectedIds.has(i) ? ' selected' : '');

    const scoreClass = (item.score || 0) > 0.7 ? 'high' : (item.score || 0) > 0.4 ? 'mid' : '';

    el.innerHTML = `
      <div class="item-check"></div>
      <div class="item-body">
        <div class="item-title">${escHtml(item.title || '(untitled)')}</div>
        <div class="item-summary">${escHtml(item.summary || '')}</div>
        ${item.tags && item.tags.length ? `<div class="item-tags">${item.tags.slice(0, 4).map(t => `<span class="item-tag">${escHtml(t)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="item-score ${scoreClass}"></div>
    `;

    el.addEventListener('click', () => {
      toggleItem(i);
    });

    list.appendChild(el);
  });
}

function toggleItem(i) {
  if (selectedIds.has(i)) {
    selectedIds.delete(i);
  } else {
    selectedIds.add(i);
  }
  focusIndex = i;
  renderItems();
}

// ─── Keyboard navigation ─────────────────────────────────

document.addEventListener('keydown', (e) => {
  if (items.length === 0) {
    if (e.key === 'Escape') window.close();
    return;
  }

  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault();
      focusIndex = Math.min(focusIndex + 1, items.length - 1);
      renderItems();
      break;
    case 'ArrowUp':
      e.preventDefault();
      focusIndex = Math.max(focusIndex - 1, 0);
      renderItems();
      break;
    case ' ':
      e.preventDefault();
      toggleItem(focusIndex);
      break;
    case 'Enter':
      e.preventDefault();
      injectContext();
      break;
    case 'Escape':
      window.close();
      break;
  }
});

// ─── Inject ──────────────────────────────────────────────

async function injectContext() {
  const selected = items.filter((_, i) => selectedIds.has(i));
  if (selected.length === 0) return;

  // Build context block
  let context = '[Cache · From your vault]\n\n';
  selected.forEach((item, i) => {
    context += `${i + 1}. "${item.title || '(untitled)'}"\n`;
    if (item.summary) context += `   ${item.summary}\n`;
    if (item.key_points && item.key_points.length > 0) {
      context += '   Key points:\n';
      item.key_points.forEach(kp => {
        context += `   • ${kp}\n`;
      });
    }
    context += '\n';
  });
  context += '[End of Cache context]\n\n';

  // Read current text from the AI app's text field
  let original = '';
  try {
    original = await invoke('read_active_text');
  } catch {
    try {
      const result = await readClipboard();
      original = (typeof result === 'string' ? result : result?.text || '');
    } catch {}
  }

  // Build full text: context + original prompt
  const full = context + original;

  // Try writing directly to the text field via UI Automation
  try {
    await invoke('write_active_text', { text: full });
  } catch {
    // Fallback: write to clipboard for manual paste
    await writeClipboard(full);
  }

  // Close overlay — user will Ctrl+V manually
  // (We can't simulate keystrokes from Tauri easily — user pastes)
  window.close();
}

// ─── Utils ───────────────────────────────────────────────

function escHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
