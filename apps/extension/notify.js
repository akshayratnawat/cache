// Cache — Save Notification
// Flash capture → collapse to corner pill → background processing → auto-dismiss

(function () {
  if (document.getElementById("cache-notify-flash")) return;
  if (document.getElementById("cache-notify-pill")) return;

  const pageTitle = document.title || "(untitled)";
  let pageDomain = "";
  try { pageDomain = new URL(window.location.href).hostname; } catch(e) {}

  const s = document.createElement("style");
  s.textContent = `
    /* ── Full-screen capture flash ── */
    #cache-notify-flash {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      background: rgba(0,0,0,0.55);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.2s ease;
    }
    #cache-notify-flash.visible { opacity: 1; }
    #cache-notify-flash.collapsing {
      opacity: 0;
      transition: opacity 0.35s ease-out;
    }
    #cnf-badge {
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 1px;
      text-transform: uppercase;
      color: #10b981;
      margin-bottom: 14px;
      opacity: 0;
      transform: translateY(6px);
      transition: opacity 0.2s ease 0.05s, transform 0.25s ease 0.05s;
    }
    #cache-notify-flash.visible #cnf-badge {
      opacity: 1;
      transform: translateY(0);
    }
    #cnf-title {
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', system-ui, sans-serif;
      font-size: 26px;
      font-weight: 600;
      color: #ffffff;
      text-align: center;
      max-width: 520px;
      line-height: 1.3;
      overflow: hidden;
      text-overflow: ellipsis;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      text-shadow: 0 2px 16px rgba(0,0,0,0.4);
      opacity: 0;
      transform: scale(0.95);
      transition: opacity 0.2s ease 0.08s, transform 0.3s cubic-bezier(0.34,1.56,0.64,1) 0.08s;
    }
    #cache-notify-flash.visible #cnf-title {
      opacity: 1;
      transform: scale(1);
    }
    #cnf-domain {
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
      font-size: 13px;
      color: rgba(255,255,255,0.55);
      margin-top: 8px;
      text-shadow: 0 1px 8px rgba(0,0,0,0.3);
      opacity: 0;
      transition: opacity 0.2s ease 0.12s;
    }
    #cache-notify-flash.visible #cnf-domain { opacity: 1; }

    /* ── Corner pill ── */
    #cache-notify-pill {
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 2147483647;
      display: flex;
      align-items: center;
      gap: 10px;
      background: rgba(17,17,17,0.92);
      border: 1px solid rgba(255,255,255,0.08);
      backdrop-filter: blur(16px) saturate(1.4);
      -webkit-backdrop-filter: blur(16px) saturate(1.4);
      border-radius: 22px;
      padding: 10px 18px 10px 14px;
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
      box-shadow: 0 8px 32px rgba(0,0,0,0.35),
                  0 0 0 0.5px rgba(255,255,255,0.05) inset;
      transform: translateY(20px) scale(0.9);
      opacity: 0;
      pointer-events: none;
      transition: transform 0.4s cubic-bezier(0.34,1.56,0.64,1),
                  opacity 0.3s ease;
    }
    #cache-notify-pill.visible {
      transform: translateY(0) scale(1);
      opacity: 1;
      pointer-events: auto;
    }
    #cache-notify-pill.exit {
      transform: translateY(12px) scale(0.95) !important;
      opacity: 0 !important;
      transition: transform 0.25s ease-in, opacity 0.2s ease-in;
    }

    /* ── Dot ── */
    #cn-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #a7f3d0;
      flex-shrink: 0;
      transition: background 1s ease, box-shadow 1s ease;
    }
    #cn-dot.breathing { animation: cn-breathe 1.8s ease-in-out infinite; }
    #cn-dot.s1 { background: #a7f3d0; box-shadow: 0 0 8px rgba(167,243,208,0.5); }
    #cn-dot.s2 { background: #6ee7b7; box-shadow: 0 0 10px rgba(110,231,183,0.5); }
    #cn-dot.s3 { background: #34d399; box-shadow: 0 0 12px rgba(52,211,153,0.5); }
    #cn-dot.s4 { background: #10b981; box-shadow: 0 0 14px rgba(16,185,129,0.6); }
    #cn-dot.done {
      background: #10b981;
      box-shadow: 0 0 18px rgba(16,185,129,0.7);
      animation: cn-pulse 0.4s ease-out;
    }
    #cn-dot.error {
      background: #f87171;
      box-shadow: 0 0 10px rgba(248,113,113,0.5);
      animation: cn-shake 0.4s ease;
    }
    #cn-dot.duplicate {
      background: #fbbf24;
      box-shadow: 0 0 10px rgba(251,191,36,0.5);
    }
    #cn-text {
      font-size: 13px;
      font-weight: 500;
      color: rgba(255,255,255,0.8);
      white-space: nowrap;
    }
    #cn-kill {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      border: none;
      background: rgba(255,255,255,0.08);
      color: rgba(255,255,255,0.4);
      font-size: 12px;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 0.15s, color 0.15s;
      padding: 0;
      pointer-events: auto;
    }
    #cn-kill:hover {
      background: rgba(248,113,113,0.2);
      color: #f87171;
    }
    @keyframes cn-breathe {
      0%, 100% { transform: scale(1); }
      50% { transform: scale(1.3); }
    }
    @keyframes cn-pulse {
      0% { transform: scale(1); }
      50% { transform: scale(1.8); }
      100% { transform: scale(1); }
    }
    @keyframes cn-shake {
      0%, 100% { transform: translateX(0); }
      20% { transform: translateX(-3px); }
      40% { transform: translateX(3px); }
      60% { transform: translateX(-2px); }
      80% { transform: translateX(1px); }
    }
  `;
  document.head.appendChild(s);

  // ── Create flash ──
  const flash = document.createElement("div");
  flash.id = "cache-notify-flash";

  // Check for override message (duplicate/already-saving)
  const overrideMsg = window.__cacheFlashMessage || null;
  const overrideType = window.__cacheFlashType || null;
  delete window.__cacheFlashMessage;
  delete window.__cacheFlashType;

  const badgeText = overrideMsg ? overrideMsg : "Saving to Cache";
  const badgeColor = overrideType === "info" ? "#fbbf24" : "#10b981";

  flash.innerHTML = '<div id="cnf-badge"></div><div id="cnf-title"></div><div id="cnf-domain"></div>';
  flash.querySelector("#cnf-badge").textContent = badgeText;
  flash.querySelector("#cnf-badge").style.color = badgeColor;
  flash.querySelector("#cnf-title").textContent = pageTitle;
  flash.querySelector("#cnf-domain").textContent = pageDomain;
  document.body.appendChild(flash);

  // ── Create pill ──
  const pill = document.createElement("div");
  pill.id = "cache-notify-pill";
  pill.innerHTML = '<div id="cn-dot"></div><span id="cn-text">Saving...</span><span id="cn-pct" style="font-size:12px;font-weight:500;color:rgba(255,255,255,0.5);min-width:34px;text-align:right;font-variant-numeric:tabular-nums;"></span><button id="cn-kill" title="Cancel">×</button>';
  document.body.appendChild(pill);

  const dot = pill.querySelector("#cn-dot");
  const text = pill.querySelector("#cn-text");
  const pct = pill.querySelector("#cn-pct");
  const killBtn = pill.querySelector("#cn-kill");

  // Kill button — cancel the save
  killBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "cancel_save" });
    clearDot();
    dot.classList.add("error");
    text.textContent = "Cancelled";
    pct.textContent = "";
    killBtn.style.display = "none";
    setTimeout(() => {
      pill.classList.remove("visible");
      pill.classList.add("exit");
      setTimeout(() => { pill.remove(); s.remove(); }, 300);
    }, 2000);
  });

  // ── Sequence: flash → collapse → pill ──
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      flash.classList.add("visible");
    });
  });

  const flashHoldTime = overrideMsg ? 2000 : 1800;

  setTimeout(() => {
    flash.classList.remove("visible");
    flash.classList.add("collapsing");
    setTimeout(() => {
      flash.remove();
      // If override (already saving / duplicate from shortcut), don't show pill
      if (overrideMsg) {
        s.remove();
        return;
      }
      // If unified queue is active, let it handle the pill
      if (window.__cacheQueueLoaded) {
        s.remove();
        return;
      }
      pill.classList.add("visible");
      dot.classList.add("breathing", "s1");
    }, 350);
  }, flashHoldTime);

  // ── Progress ──
  const stages = {
    fetching:    { cls: "s1", text: "Getting info...", pct: "15%" },
    fetched:     { cls: "s2", text: "Parsing content", pct: "30%" },
    summarizing: { cls: "s2", text: "Extracting key points...", pct: "50%" },
    embedding:   { cls: "s3", text: "Almost there...", pct: "75%" },
    storing:     { cls: "s4", text: "Saving to vault...", pct: "90%" },
    done:        { cls: "done", text: "Saved to Cache", pct: "" },
    duplicate:   { cls: "duplicate", text: "Already in your vault", pct: "" },
    error:       { cls: "error", text: "Something went wrong", pct: "" },
  };

  function clearDot() {
    dot.classList.remove("s1","s2","s3","s4","done","error","duplicate","breathing");
  }

  function update(stage) {
    const info = stages[stage];
    if (!info) return;
    clearDot();
    dot.classList.add(info.cls);
    text.textContent = info.text;
    pct.textContent = info.pct || "";
    if (stage === "done" || stage === "duplicate" || stage === "error") {
      killBtn.style.display = "none";
      setTimeout(() => {
        pill.classList.remove("visible");
        pill.classList.add("exit");
        setTimeout(() => { pill.remove(); s.remove(); }, 300);
      }, stage === "error" ? 4000 : 3500);
    } else {
      dot.classList.add("breathing");
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "save_progress") update(msg.stage);
  });
})();
