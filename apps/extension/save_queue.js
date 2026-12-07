// Cache — unified save queue pill
// Manages multiple concurrent saves with expand/collapse UI
// Receives progress updates from service worker via save IDs

(function () {
  if (window.__cacheQueueLoaded) return;
  window.__cacheQueueLoaded = true;

  // ─── State ─────────────────────────────────────────────
  const saves = new Map(); // saveId → { title, stage, pct }
  let pill = null;
  let expanded = false;
  let dismissTimer = null;

  // ─── Styles ────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    #cache-queue-pill {
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 2147483647;
      background: rgba(17,17,17,0.92);
      backdrop-filter: blur(16px) saturate(1.4);
      -webkit-backdrop-filter: blur(16px) saturate(1.4);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 22px;
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
      box-shadow: 0 8px 32px rgba(0,0,0,0.35),
                  0 0 0 0.5px rgba(255,255,255,0.05) inset;
      transform: translateY(20px) scale(0.9);
      opacity: 0;
      pointer-events: none;
      transition: transform 0.4s cubic-bezier(0.34,1.56,0.64,1),
                  opacity 0.3s ease;
      min-width: 160px;
      max-width: 320px;
      overflow: hidden;
    }
    #cache-queue-pill.visible {
      transform: translateY(0) scale(1);
      opacity: 1;
      pointer-events: auto;
    }
    #cache-queue-pill.exit {
      transform: translateY(12px) scale(0.95);
      opacity: 0;
      transition: transform 0.2s ease-in, opacity 0.15s ease-in;
    }

    /* ── Collapsed header ── */
    .cq-header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 18px 10px 14px;
      cursor: pointer;
      user-select: none;
    }
    .cq-header:hover { background: rgba(255,255,255,0.03); }
    .cq-dot {
      width: 10px; height: 10px;
      border-radius: 50%;
      flex-shrink: 0;
      transition: background 0.3s;
    }
    .cq-dot.saving {
      background: #a7f3d0;
      animation: cq-breathe 1.4s ease-in-out infinite;
    }
    .cq-dot.done { background: #10b981; animation: none; }
    .cq-dot.error { background: #f87171; animation: none; }
    .cq-label {
      font-size: 13px;
      font-weight: 500;
      color: rgba(255,255,255,0.8);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1;
    }
    .cq-chevron {
      font-size: 10px;
      color: rgba(255,255,255,0.3);
      transition: transform 0.2s;
      flex-shrink: 0;
    }
    .cq-chevron.up { transform: rotate(180deg); }

    /* ── Expanded list ── */
    .cq-list {
      max-height: 0;
      overflow: hidden;
      transition: max-height 0.25s ease;
    }
    .cq-list.open {
      max-height: 300px;
    }
    .cq-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 14px;
      border-top: 1px solid rgba(255,255,255,0.04);
      transition: opacity 0.3s;
    }
    .cq-item.fading { opacity: 0.3; }
    .cq-item-dot {
      width: 6px; height: 6px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .cq-item-dot.saving {
      background: #a7f3d0;
      animation: cq-breathe 1.4s ease-in-out infinite;
    }
    .cq-item-dot.done { background: #10b981; animation: none; }
    .cq-item-dot.error { background: #f87171; animation: none; }
    .cq-item-dot.duplicate { background: #fbbf24; animation: none; }
    .cq-item-title {
      font-size: 11px;
      color: rgba(255,255,255,0.7);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1;
      min-width: 0;
    }
    .cq-item-pct {
      font-size: 10px;
      color: rgba(255,255,255,0.35);
      font-variant-numeric: tabular-nums;
      min-width: 28px;
      text-align: right;
      flex-shrink: 0;
    }
    .cq-item-cancel {
      width: 16px; height: 16px;
      border-radius: 50%;
      border: none;
      background: rgba(255,255,255,0.06);
      color: rgba(255,255,255,0.3);
      font-size: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      padding: 0;
      transition: background 0.15s, color 0.15s;
    }
    .cq-item-cancel:hover {
      background: rgba(248,113,113,0.2);
      color: #f87171;
    }

    /* ── Footer ── */
    .cq-footer {
      display: none;
      padding: 6px 14px 8px;
      border-top: 1px solid rgba(255,255,255,0.04);
      text-align: right;
    }
    .cq-footer.open { display: block; }
    .cq-cancel-all {
      font-size: 10px;
      font-weight: 500;
      color: rgba(255,255,255,0.3);
      background: none;
      border: none;
      cursor: pointer;
      padding: 2px 0;
      transition: color 0.15s;
    }
    .cq-cancel-all:hover { color: #f87171; }

    @keyframes cq-breathe {
      0%, 100% { opacity: 0.5; transform: scale(0.85); }
      50% { opacity: 1; transform: scale(1.15); }
    }
  `;
  document.documentElement.appendChild(style);

  // ─── Stage info ────────────────────────────────────────
  const STAGE_INFO = {
    fetching:    { state: 'saving', pct: '15%' },
    fetched:     { state: 'saving', pct: '30%' },
    summarizing: { state: 'saving', pct: '50%' },
    embedding:   { state: 'saving', pct: '75%' },
    storing:     { state: 'saving', pct: '90%' },
    done:        { state: 'done',   pct: '' },
    duplicate:   { state: 'duplicate', pct: '' },
    error:       { state: 'error',  pct: '' },
    cancelled:   { state: 'error',  pct: '' },
  };

  // ─── Pill DOM ──────────────────────────────────────────
  function ensurePill() {
    if (pill) return pill;
    pill = document.createElement('div');
    pill.id = 'cache-queue-pill';
    pill.innerHTML = `
      <div class="cq-header">
        <div class="cq-dot saving"></div>
        <span class="cq-label"></span>
        <span class="cq-chevron">▾</span>
      </div>
      <div class="cq-list"></div>
      <div class="cq-footer">
        <button class="cq-cancel-all">Cancel all</button>
      </div>
    `;
    document.body.appendChild(pill);

    // Toggle expand
    pill.querySelector('.cq-header').addEventListener('click', () => {
      expanded = !expanded;
      render();
    });

    // Cancel all
    pill.querySelector('.cq-cancel-all').addEventListener('click', (e) => {
      e.stopPropagation();
      for (const [saveId, info] of saves) {
        if (info.state === 'saving') {
          chrome.runtime.sendMessage({ type: 'cancel_save', saveId });
          info.state = 'error';
          info.pct = '';
          info.stage = 'cancelled';
        }
      }
      render();
    });

    return pill;
  }

  // ─── Render ────────────────────────────────────────────
  function render() {
    const p = ensurePill();
    const headerDot = p.querySelector('.cq-dot');
    const label = p.querySelector('.cq-label');
    const chevron = p.querySelector('.cq-chevron');
    const list = p.querySelector('.cq-list');
    const footer = p.querySelector('.cq-footer');

    const entries = Array.from(saves.entries());
    const activeCount = entries.filter(([, v]) => v.state === 'saving').length;
    const total = entries.length;

    if (total === 0) {
      p.classList.remove('visible');
      return;
    }

    // Show pill
    clearTimeout(dismissTimer);
    p.classList.remove('exit');
    void p.offsetHeight;
    p.classList.add('visible');

    // Header dot state
    headerDot.className = 'cq-dot';
    if (activeCount > 0) {
      headerDot.classList.add('saving');
    } else {
      const hasError = entries.some(([, v]) => v.state === 'error');
      headerDot.classList.add(hasError ? 'error' : 'done');
    }

    // Header label
    if (total === 1) {
      const [, info] = entries[0];
      const stageText = {
        saving: 'Saving...',
        done: 'Saved',
        duplicate: 'Already in vault',
        error: 'Failed',
      };
      const titlePart = info.title ? `: ${info.title.slice(0, 25)}` : '';
      label.textContent = (stageText[info.state] || 'Saving...') + titlePart;
    } else if (activeCount > 0) {
      label.textContent = `Saving ${activeCount} item${activeCount > 1 ? 's' : ''}`;
    } else {
      label.textContent = `${total} item${total > 1 ? 's' : ''} saved`;
    }

    // Chevron
    chevron.className = 'cq-chevron' + (expanded ? ' up' : '');

    // Expanded list
    list.className = 'cq-list' + (expanded ? ' open' : '');
    footer.className = 'cq-footer' + (expanded && activeCount > 0 ? ' open' : '');

    if (expanded) {
      list.innerHTML = '';
      for (const [saveId, info] of entries) {
        const item = document.createElement('div');
        item.className = 'cq-item' + (info.state === 'done' || info.state === 'duplicate' ? ' fading' : '');

        const dot = document.createElement('div');
        dot.className = 'cq-item-dot ' + (info.state === 'duplicate' ? 'duplicate' : info.state);

        const title = document.createElement('span');
        title.className = 'cq-item-title';
        title.textContent = info.title || info.url || 'Saving...';

        const pct = document.createElement('span');
        pct.className = 'cq-item-pct';
        pct.textContent = info.pct || '';

        item.appendChild(dot);
        item.appendChild(title);
        item.appendChild(pct);

        if (info.state === 'saving') {
          const cancel = document.createElement('button');
          cancel.className = 'cq-item-cancel';
          cancel.textContent = '\u00d7';
          cancel.title = 'Cancel';
          cancel.addEventListener('click', (e) => {
            e.stopPropagation();
            chrome.runtime.sendMessage({ type: 'cancel_save', saveId });
            info.state = 'error';
            info.pct = '';
            render();
          });
          item.appendChild(cancel);
        }

        list.appendChild(item);
      }
    }

    // Auto-dismiss when all done
    if (activeCount === 0) {
      dismissTimer = setTimeout(() => {
        expanded = false;
        p.classList.remove('visible');
        p.classList.add('exit');
        setTimeout(() => saves.clear(), 300);
      }, 3500);
    }
  }

  // ─── Add a new save to the queue ───────────────────────
  function addSave(saveId, title, url) {
    saves.set(saveId, {
      title: title || '',
      url: url || '',
      state: 'saving',
      stage: 'fetching',
      pct: '15%',
    });
    render();
  }

  // ─── Update save progress ─────────────────────────────
  function updateSave(saveId, stage, title) {
    // Auto-create entry if it doesn't exist yet (race condition with __cacheQueueAdd)
    if (!saves.has(saveId)) {
      saves.set(saveId, {
        title: title || '',
        url: '',
        state: 'saving',
        stage: 'fetching',
        pct: '15%',
      });
    }

    const info = saves.get(saveId);
    const stageInfo = STAGE_INFO[stage];
    if (stageInfo) {
      info.state = stageInfo.state;
      info.pct = stageInfo.pct;
      info.stage = stage;
    }
    if (title) info.title = title;
    render();
  }

  // ─── Listen for messages from service worker ──────────
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'save_queue_add') {
      addSave(msg.saveId, msg.title, msg.url);
    }
    if (msg.type === 'save_queue_progress') {
      updateSave(msg.saveId, msg.stage, msg.title);
    }
  });

  // ─── Expose for content_select.js comet landing ───────
  window.__cacheQueueAdd = addSave;
  window.__cacheQueueUpdate = updateSave;
})();
