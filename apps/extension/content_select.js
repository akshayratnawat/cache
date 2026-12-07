// Cache — text/image selection → save to vault
// Shows floating button on selection, comet animation to pill, streaming progress

(function () {
  if (window.__cacheSelectionLoaded) return;
  window.__cacheSelectionLoaded = true;

  const PILL_BOTTOM = 24;
  const PILL_RIGHT = 24;

  let saveBtn = null;
  let hideTimeout = null;

  // ─── Styles (injected once) ─────────────────────────────

  const style = document.createElement('style');
  style.textContent = `
    #cache-sel-btn {
      position: fixed;
      z-index: 2147483647;
      display: none;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      background: rgba(17,17,17,0.92);
      backdrop-filter: blur(16px) saturate(1.4);
      -webkit-backdrop-filter: blur(16px) saturate(1.4);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 8px;
      color: #e0e0e0;
      font: 500 12px system-ui, -apple-system, sans-serif;
      cursor: pointer;
      user-select: none;
      opacity: 0;
      transform: translateY(4px);
      transition: opacity 0.15s ease, transform 0.15s ease;
      box-shadow: 0 4px 20px rgba(0,0,0,0.4);
      line-height: 1;
    }
    #cache-sel-btn.visible {
      display: flex;
      opacity: 1;
      transform: translateY(0);
    }
    #cache-sel-btn:hover {
      border-color: rgba(16,185,129,0.3);
      background: rgba(30,30,30,0.95);
    }
    #cache-sel-btn .c-dot {
      width: 6px; height: 6px;
      border-radius: 50%;
      background: #10b981;
      flex-shrink: 0;
    }

    /* ── Comet ── */
    .cache-comet-head {
      position: fixed;
      z-index: 2147483647;
      width: 8px; height: 8px;
      border-radius: 50%;
      background: #10b981;
      box-shadow: 0 0 12px 4px rgba(16,185,129,0.6), 0 0 24px 8px rgba(16,185,129,0.25);
      pointer-events: none;
    }
    .cache-comet-trail {
      position: fixed;
      z-index: 2147483646;
      border-radius: 50%;
      background: #10b981;
      pointer-events: none;
      opacity: 0;
    }

    /* ── Glow burst ── */
    .cache-glow-burst {
      position: fixed;
      z-index: 2147483645;
      width: 40px; height: 40px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(16,185,129,0.5) 0%, transparent 70%);
      pointer-events: none;
      animation: cache-s-burst 0.3s ease-out forwards;
    }

    @keyframes cache-s-breathe {
      0%, 100% { opacity: 0.4; transform: scale(0.85); }
      50% { opacity: 1; transform: scale(1.15); }
    }
    @keyframes cache-s-burst {
      0% { opacity: 1; transform: scale(0.5); }
      100% { opacity: 0; transform: scale(2.5); }
    }
  `;
  document.documentElement.appendChild(style);

  // ─── Button creation ────────────────────────────────────

  function ensureButton() {
    if (saveBtn) return saveBtn;
    saveBtn = document.createElement('div');
    saveBtn.id = 'cache-sel-btn';
    saveBtn.innerHTML = '<span class="c-dot"></span><span class="c-label">Save to Cache</span>';
    document.body.appendChild(saveBtn);

    saveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleSave();
    }, true);

    return saveBtn;
  }

  function showButton(x, y) {
    const btn = ensureButton();
    clearTimeout(hideTimeout);

    const left = Math.min(x + 8, window.innerWidth - 140);
    const top = Math.max(y - 36, 8);
    btn.style.left = left + 'px';
    btn.style.top = top + 'px';
    btn.className = '';
    btn.querySelector('.c-label').textContent = 'Save to Cache';

    // Force layout then animate in
    void btn.offsetHeight;
    btn.classList.add('visible');
  }

  function hideButton() {
    if (saveBtn) saveBtn.classList.remove('visible');
  }

  // ─── Comet animation ───────────────────────────────────

  function launchComet(startX, startY) {
    return new Promise((resolve) => {
      // Target: pill position (bottom-right)
      const endX = window.innerWidth - PILL_RIGHT - 40;
      const endY = window.innerHeight - PILL_BOTTOM - 14;

      // Control point for quadratic bezier — arcs upward
      const cpX = (startX + endX) / 2;
      const cpY = Math.min(startY, endY) - 120;

      // Create comet head
      const head = document.createElement('div');
      head.className = 'cache-comet-head';
      document.body.appendChild(head);

      // Create trail particles
      const TRAIL_COUNT = 4;
      const trails = [];
      for (let i = 0; i < TRAIL_COUNT; i++) {
        const t = document.createElement('div');
        t.className = 'cache-comet-trail';
        const size = 6 - i * 1;
        t.style.width = size + 'px';
        t.style.height = size + 'px';
        document.body.appendChild(t);
        trails.push({ el: t, progress: 0 });
      }

      const duration = 500; // ms
      const start = performance.now();
      const trailDelay = 30; // ms between trail particles

      function bezier(t, p0, p1, p2) {
        const u = 1 - t;
        return u * u * p0 + 2 * u * t * p1 + t * t * p2;
      }

      function tick(now) {
        const elapsed = now - start;
        const progress = Math.min(elapsed / duration, 1);

        // Ease-in-out
        const eased = progress < 0.5
          ? 2 * progress * progress
          : 1 - Math.pow(-2 * progress + 2, 2) / 2;

        // Head position
        const hx = bezier(eased, startX, cpX, endX);
        const hy = bezier(eased, startY, cpY, endY);
        head.style.transform = `translate(${hx - 4}px, ${hy - 4}px)`;

        // Trail particles follow with delay
        for (let i = 0; i < trails.length; i++) {
          const trailElapsed = elapsed - (i + 1) * trailDelay;
          if (trailElapsed < 0) {
            trails[i].el.style.opacity = '0';
            continue;
          }
          const tp = Math.min(trailElapsed / duration, 1);
          const te = tp < 0.5
            ? 2 * tp * tp
            : 1 - Math.pow(-2 * tp + 2, 2) / 2;
          const tx = bezier(te, startX, cpX, endX);
          const ty = bezier(te, startY, cpY, endY);
          const size = 6 - i;
          trails[i].el.style.transform = `translate(${tx - size / 2}px, ${ty - size / 2}px)`;
          trails[i].el.style.opacity = String(0.6 - i * 0.15);
        }

        if (progress < 1) {
          requestAnimationFrame(tick);
        } else {
          // Cleanup
          head.remove();
          trails.forEach(t => t.el.remove());

          // Glow burst at landing
          const burst = document.createElement('div');
          burst.className = 'cache-glow-burst';
          burst.style.left = (endX - 20) + 'px';
          burst.style.top = (endY - 20) + 'px';
          document.body.appendChild(burst);
          setTimeout(() => burst.remove(), 300);

          resolve();
        }
      }

      requestAnimationFrame(tick);
    });
  }

  // ─── Selection extraction ───────────────────────────────

  function getSelectedContent() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return null;

    const text = selection.toString().trim();
    if (text.length < 5) return null;

    // Extract images from selection
    let imageUrls = [];
    try {
      const range = selection.getRangeAt(0);
      const fragment = range.cloneContents();
      imageUrls = Array.from(fragment.querySelectorAll('img'))
        .map(img => img.src)
        .filter(src => src && src.startsWith('http'));
    } catch {}

    return { text, imageUrls };
  }

  // ─── Save handler ──────────────────────────────────────

  async function handleSave() {
    const content = getSelectedContent();
    if (!content) return;

    // Generate a save ID
    const saveId = 'sel_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

    // Get button position for comet start
    const btnRect = saveBtn.getBoundingClientRect();
    const startX = btnRect.left + btnRect.width / 2;
    const startY = btnRect.top + btnRect.height / 2;

    // Shrink button to dot then hide
    saveBtn.style.transition = 'all 0.15s ease-in';
    saveBtn.style.width = '10px';
    saveBtn.style.height = '10px';
    saveBtn.style.padding = '0';
    saveBtn.style.overflow = 'hidden';
    saveBtn.querySelector('.c-label').style.display = 'none';

    await new Promise(r => setTimeout(r, 150));
    hideButton();

    // Reset button styles for next use
    saveBtn.style.transition = '';
    saveBtn.style.width = '';
    saveBtn.style.height = '';
    saveBtn.style.padding = '';
    saveBtn.style.overflow = '';
    saveBtn.querySelector('.c-label').style.display = '';

    // Launch comet
    await launchComet(startX, startY);

    // Add to queue (pill appears via save_queue.js)
    if (window.__cacheQueueAdd) {
      window.__cacheQueueAdd(saveId, content.text.slice(0, 40) + '...', window.location.href);
    }

    // Send to service worker
    chrome.runtime.sendMessage({
      type: 'save_selection',
      saveId,
      text: content.text,
      imageUrls: content.imageUrls,
      pageUrl: window.location.href,
      pageTitle: document.title,
    });
  }

  // ─── Event listeners ───────────────────────────────────

  document.addEventListener('mouseup', (e) => {
    if (saveBtn && saveBtn.contains(e.target)) return;

    setTimeout(() => {
      const content = getSelectedContent();
      if (content) {
        showButton(e.clientX, e.clientY);
      } else {
        hideButton();
      }
    }, 10);
  });

  document.addEventListener('mousedown', (e) => {
    if (saveBtn && saveBtn.contains(e.target)) return;
    hideButton();
  });

  document.addEventListener('scroll', () => hideButton(), { passive: true });
})();
