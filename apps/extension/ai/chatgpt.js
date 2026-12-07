// Cache — chatgpt.com content script
// Iter 0: debounced input → retrieve → show chip → prepend on send

(function () {
  const DEBOUNCE_MS = 600;
  let debounceTimer = null;
  let currentItems = [];
  let chipEl = null;
  let isAttached = false;

  // ─── Find the ChatGPT composer ─────────────────────────

  function getComposer() {
    return (
      document.querySelector("#prompt-textarea") ||
      document.querySelector('[contenteditable="true"][data-id]') ||
      document.querySelector("textarea")
    );
  }

  function getComposerText() {
    const el = getComposer();
    if (!el) return "";
    return el.innerText || el.value || "";
  }

  // ─── Chip UI ───────────────────────────────────────────

  function createChip() {
    if (chipEl) return chipEl;

    chipEl = document.createElement("div");
    chipEl.id = "cache-chip";
    Object.assign(chipEl.style, {
      position: "fixed",
      bottom: "85px",
      left: "50%",
      transform: "translateX(-50%)",
      background: "#10b981",
      color: "white",
      padding: "6px 14px",
      borderRadius: "20px",
      fontSize: "13px",
      fontFamily: "system-ui, -apple-system, sans-serif",
      fontWeight: "500",
      cursor: "pointer",
      zIndex: "999999",
      boxShadow: "0 2px 12px rgba(0,0,0,0.2)",
      transition: "opacity 0.2s, transform 0.2s",
      opacity: "0",
      pointerEvents: "none",
      maxWidth: "500px",
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });

    chipEl.addEventListener("click", toggleExpand);
    document.body.appendChild(chipEl);
    return chipEl;
  }

  function showChip(items) {
    const chip = createChip();
    currentItems = items;
    isAttached = true;

    chip.textContent = `⚡ Cache: ${items.length} item${items.length !== 1 ? "s" : ""} attached`;
    chip.style.opacity = "1";
    chip.style.pointerEvents = "auto";
  }

  function hideChip() {
    if (chipEl) {
      chipEl.style.opacity = "0";
      chipEl.style.pointerEvents = "none";
    }
    currentItems = [];
    isAttached = false;
    removeExpandPanel();
  }

  // ─── Expand panel ──────────────────────────────────────

  let expandEl = null;

  function toggleExpand() {
    if (expandEl) {
      removeExpandPanel();
    } else {
      showExpandPanel();
    }
  }

  function showExpandPanel() {
    if (expandEl) return;

    expandEl = document.createElement("div");
    expandEl.id = "cache-expand";
    Object.assign(expandEl.style, {
      position: "fixed",
      bottom: "115px",
      left: "50%",
      transform: "translateX(-50%)",
      background: "#1e1e1e",
      color: "#e0e0e0",
      padding: "12px 16px",
      borderRadius: "12px",
      fontSize: "12px",
      fontFamily: "system-ui, -apple-system, sans-serif",
      zIndex: "999998",
      boxShadow: "0 4px 20px rgba(0,0,0,0.4)",
      maxWidth: "480px",
      width: "90vw",
      maxHeight: "200px",
      overflowY: "auto",
    });

    currentItems.forEach((item, i) => {
      const row = document.createElement("div");
      row.style.cssText =
        "padding: 6px 0; border-bottom: 1px solid #333; display: flex; justify-content: space-between; align-items: start; gap: 8px;";

      const textDiv = document.createElement("div");
      const titleSpan = document.createElement("div");
      titleSpan.textContent = item.title || "(untitled)";
      titleSpan.style.fontWeight = "600";

      const summarySpan = document.createElement("div");
      summarySpan.textContent = (item.summary || "").slice(0, 100);
      summarySpan.style.cssText = "color: #999; margin-top: 2px; font-size: 11px;";

      textDiv.appendChild(titleSpan);
      textDiv.appendChild(summarySpan);

      // Show key points if available
      if (item.key_points && item.key_points.length > 0) {
        const kpDiv = document.createElement("div");
        kpDiv.style.cssText = "color: #bbb; margin-top: 4px; font-size: 11px;";
        item.key_points.slice(0, 3).forEach(kp => {
          const bullet = document.createElement("div");
          bullet.textContent = `• ${kp}`;
          bullet.style.cssText = "margin-top: 1px;";
          kpDiv.appendChild(bullet);
        });
        textDiv.appendChild(kpDiv);
      }

      const removeBtn = document.createElement("button");
      removeBtn.textContent = "×";
      removeBtn.style.cssText =
        "background: none; border: none; color: #999; font-size: 16px; cursor: pointer; padding: 0 4px; flex-shrink: 0;";
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        currentItems.splice(i, 1);
        if (currentItems.length === 0) {
          hideChip();
        } else {
          removeExpandPanel();
          showChip(currentItems);
          showExpandPanel();
        }
      });

      row.appendChild(textDiv);
      row.appendChild(removeBtn);
      expandEl.appendChild(row);
    });

    document.body.appendChild(expandEl);
  }

  function removeExpandPanel() {
    if (expandEl) {
      expandEl.remove();
      expandEl = null;
    }
  }

  // ─── Toast ─────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "toast") {
      showToast(msg.text);
    }
  });

  function showToast(text) {
    const toast = document.createElement("div");
    toast.textContent = text;
    Object.assign(toast.style, {
      position: "fixed",
      top: "20px",
      right: "20px",
      background: "#10b981",
      color: "white",
      padding: "8px 16px",
      borderRadius: "8px",
      fontSize: "13px",
      fontFamily: "system-ui, sans-serif",
      zIndex: "999999",
      boxShadow: "0 2px 8px rgba(0,0,0,0.2)",
      transition: "opacity 0.3s",
    });
    document.body.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      setTimeout(() => toast.remove(), 300);
    }, 2500);
  }

  // ─── Input watcher ─────────────────────────────────────

  function watchInput() {
    const composer = getComposer();
    if (!composer) {
      console.log("CACHE: No composer found, retrying...");
      setTimeout(watchInput, 1000);
      return;
    }

    console.log("CACHE: Composer found:", composer.tagName, composer.id);

    const handler = () => {
      clearTimeout(debounceTimer);
      let text = getComposerText().trim();
      
      // Strip any previously injected Cache context block
      const cacheStart = text.indexOf("[Cache · Relevant from your vault]");
      const cacheEnd = text.indexOf("[End of Cache context]");
      if (cacheStart !== -1 && cacheEnd !== -1) {
        text = text.slice(cacheEnd + "[End of Cache context]".length).trim();
      }
      
      console.log("CACHE: Input event, text length:", text.length);

      if (text.length < 8) {
        hideChip();
        return;
      }

      debounceTimer = setTimeout(() => {
        console.log("CACHE: Sending retrieve for:", text.slice(0, 50));
        try {
          chrome.runtime.sendMessage({ type: "retrieve", query: text }, (response) => {
            if (chrome.runtime.lastError) {
              console.log("CACHE: extension reloaded, please refresh page");
              return;
            }
            console.log("CACHE: retrieve response:", response?.items?.length, "items");
            if (response && response.items && response.items.length > 0) {
              showChip(response.items);
            } else {
              hideChip();
            }
          });
        } catch (e) {
          console.log("CACHE: extension context lost, refresh page");
        }
      }, DEBOUNCE_MS);
    };

    // Listen to multiple event types — ChatGPT's React may not fire native 'input'
    composer.addEventListener("input", handler);
    composer.addEventListener("keyup", handler);

    // Also watch for DOM replacement (ChatGPT re-renders the composer)
    const observer = new MutationObserver(() => {
      const newComposer = getComposer();
      if (newComposer && newComposer !== composer) {
        console.log("CACHE: Composer replaced, re-attaching");
        newComposer.addEventListener("input", handler);
        newComposer.addEventListener("keyup", handler);
      }
    });

    const form = composer.closest("form") || composer.parentElement;
    if (form) {
      observer.observe(form, { childList: true, subtree: true });
    }
  }

  // ─── Send interception ─────────────────────────────────

  function interceptSend() {
    document.addEventListener(
      "click",
      (e) => {
        if (!isAttached || currentItems.length === 0) return;

        const btn = e.target.closest('[data-testid="send-button"], button[aria-label="Send"]');
        if (!btn) return;

        const composer = getComposer();
        if (!composer) return;

        // Build context block — dense format with key points
        const contextLines = currentItems.map(
          (item, i) => {
            let block = `${i + 1}. "${item.title}"\n   ${item.summary || ""}`;
            if (item.key_points && item.key_points.length > 0) {
              block += '\n   Key points:';
              item.key_points.forEach(kp => {
                block += `\n   • ${kp}`;
              });
            }
            return block;
          }
        );
        const contextBlock =
          "[Cache · Relevant from your vault]\n\n" +
          contextLines.join("\n\n") +
          "\n\n[End of Cache context]\n\n";

        // Prepend to the composer
        const currentText = composer.innerText || composer.value || "";
        if (composer.tagName === "TEXTAREA") {
          composer.value = contextBlock + currentText;
        } else {
          composer.innerText = contextBlock + currentText;
        }

        // Trigger input event so ChatGPT picks up the change
        composer.dispatchEvent(new Event("input", { bubbles: true }));

        // Reset chip
        hideChip();
      },
      true // capture phase — fires before ChatGPT's handler
    );
  }

  // ─── URL change watcher (SPA) ──────────────────────────

  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      hideChip();
      setTimeout(watchInput, 1000);
    }
  }, 500);

  // ─── Init ──────────────────────────────────────────────

  setTimeout(() => {
    watchInput();
    interceptSend();
  }, 2000);
})();
