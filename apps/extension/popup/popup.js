// Cache popup — Iter 0
// Shows recent items, save button, JWT auth (dev mode)

document.addEventListener("DOMContentLoaded", async () => {
  const authView = document.getElementById("auth-view");
  const mainView = document.getElementById("main-view");
  const jwtInput = document.getElementById("jwt-input");
  const jwtSave = document.getElementById("jwt-save");
  const itemsList = document.getElementById("items-list");
  const saveCurrent = document.getElementById("save-current");
  const tokenDisplay = document.getElementById("token-display");
  const signOut = document.getElementById("sign-out");
  const manageBtn = document.getElementById("manage-btn");
  const deleteBtn = document.getElementById("delete-btn");

  let isManageMode = false;
  let selectedIds = new Set();

  // Check for existing session or token
  const { cache_session, cache_jwt } = await chrome.storage.local.get(["cache_session", "cache_jwt"]);

  if (cache_session) {
    try {
      const session = JSON.parse(cache_session);
      showMain(session.access_token, 'oauth');
    } catch {
      await chrome.storage.local.remove(["cache_session"]);
      authView.style.display = "block";
      mainView.style.display = "none";
    }
  } else if (cache_jwt) {
    showMain(cache_jwt, 'jwt');
  } else {
    authView.style.display = "block";
    mainView.style.display = "none";
  }

  // ─── Auth ──────────────────────────────────────────────

  // Google Sign-In via chrome.identity
  const googleSignIn = document.getElementById("google-sign-in");
  if (googleSignIn) {
    googleSignIn.addEventListener("click", async () => {
      try {
        googleSignIn.textContent = "Signing in...";
        googleSignIn.disabled = true;

        const SUPABASE_URL = "https://emebiaqucbvsiirwhnlf.supabase.co";
        const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVtZWJpYXF1Y2J2c2lpcndobmxmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg1MDEwNDMsImV4cCI6MjA5NDA3NzA0M30.WGjl5ZEPWVAEvY45LkSXmP9ykvHtlIpgVE0FTKzNUZc";

        // Use Supabase's OAuth redirect flow via launchWebAuthFlow
        // Works with unpublished extensions (no Chrome Web Store listing needed)
        const redirectUrl = chrome.identity.getRedirectURL();
        const authUrl = `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectUrl)}`;

        const responseUrl = await new Promise((resolve, reject) => {
          chrome.identity.launchWebAuthFlow(
            { url: authUrl, interactive: true },
            (url) => {
              if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
              else resolve(url);
            }
          );
        });

        // Extract tokens from the redirect URL hash fragment
        // Supabase redirects back with #access_token=...&refresh_token=...&expires_at=...
        const hashParams = new URLSearchParams(responseUrl.split('#')[1]);
        const accessToken = hashParams.get('access_token');
        const refreshToken = hashParams.get('refresh_token');
        const expiresAt = hashParams.get('expires_at');

        if (!accessToken) throw new Error("No access token in response");

        const session = {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_at: parseInt(expiresAt),
        };
        await chrome.storage.local.set({ cache_session: JSON.stringify(session) });
        showMain(session.access_token, 'oauth');
      } catch (err) {
        console.error("Google Sign-In error:", err);
        googleSignIn.textContent = err.message.length > 40 ? "Sign-in failed" : err.message;
        setTimeout(() => {
          googleSignIn.textContent = "Sign in with Google";
          googleSignIn.disabled = false;
        }, 3000);
      }
    });
  }

  // Legacy JWT auth (dev mode)
  jwtSave.addEventListener("click", async () => {
    const jwt = jwtInput.value.trim();
    if (!jwt) return;
    await chrome.storage.local.set({ cache_jwt: jwt });
    showMain(jwt, 'jwt');
  });

  signOut.addEventListener("click", async () => {
    // Revoke Google token if using OAuth
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
      if (token) {
        chrome.identity.removeCachedAuthToken({ token }, () => {});
        // Also revoke at Google
        fetch(`https://accounts.google.com/o/oauth2/revoke?token=${token}`).catch(() => {});
      }
    });
    await chrome.storage.local.remove(["cache_jwt", "cache_session"]);
    authView.style.display = "block";
    mainView.style.display = "none";
  });

  // ─── Main ──────────────────────────────────────────────

  async function showMain(jwt, authMethod) {
    authView.style.display = "none";
    mainView.style.display = "block";

    // Show auth info
    if (authMethod === 'oauth') {
      tokenDisplay.textContent = "Signed in with Google";
      tokenDisplay.style.cursor = "default";
    } else {
      // Legacy JWT display
      tokenDisplay.textContent = jwt.slice(0, 30) + "...";
      tokenDisplay.addEventListener("click", () => {
        navigator.clipboard.writeText(jwt);
        tokenDisplay.textContent = "Copied!";
        setTimeout(() => {
          tokenDisplay.textContent = jwt.slice(0, 30) + "...";
        }, 1500);
      });
    }

    // Load recent items
    loadItems();
  }

  async function loadItems() {
    chrome.runtime.sendMessage({ type: "get_items" }, (response) => {
      if (chrome.runtime.lastError) {
        console.error("Cache:", chrome.runtime.lastError.message);
        itemsList.innerHTML = '<div class="empty">Extension loading... try again</div>';
        return;
      }
      if (!response || !response.items || response.items.length === 0) {
        itemsList.innerHTML = '<div class="empty">Save something to get started</div>';
        return;
      }

      itemsList.innerHTML = "";
      response.items.forEach((item) => {
        const div = document.createElement("div");
        div.className = "item";

        const content = document.createElement("div");
        content.className = "item-content";

        const title = document.createElement("div");
        title.className = "item-title";
        title.textContent = item.title || "(untitled)";

        const meta = document.createElement("div");
        meta.className = "item-meta";
        let domain = "—";
        try { domain = item.source_url ? new URL(item.source_url).hostname : "—"; } catch(e) {}
        const ago = timeAgo(new Date(item.created_at));
        meta.textContent = `${domain} · ${ago}`;

        content.appendChild(title);
        content.appendChild(meta);

        // Select dot (right side, only visible in manage mode)
        const dot = document.createElement("div");
        dot.className = "select-dot";
        dot.addEventListener("click", (e) => {
          e.stopPropagation();
          if (dot.classList.contains("selected")) {
            dot.classList.remove("selected");
            selectedIds.delete(item.id);
          } else {
            dot.classList.add("selected");
            selectedIds.add(item.id);
          }
          deleteBtn.disabled = selectedIds.size === 0;
          deleteBtn.textContent = selectedIds.size > 0
            ? `🗑 Delete selected (${selectedIds.size})`
            : "🗑 Delete selected";
        });

        div.appendChild(content);
        div.appendChild(dot);

        // Click item to open URL (only when not in manage mode)
        if (item.source_url) {
          div.style.cursor = "pointer";
          div.addEventListener("click", () => {
            if (!isManageMode) {
              chrome.tabs.create({ url: item.source_url });
            }
          });
        }

        itemsList.appendChild(div);
      });
    });
  }

  // ─── Manage mode ──────────────────────────────────────

  manageBtn.addEventListener("click", () => {
    isManageMode = !isManageMode;
    selectedIds.clear();

    if (isManageMode) {
      manageBtn.textContent = "Cancel";
      manageBtn.style.color = "#999";
      deleteBtn.style.display = "block";
      deleteBtn.disabled = true;
      deleteBtn.textContent = "🗑 Delete selected";
      itemsList.classList.add("manage-mode");
    } else {
      manageBtn.textContent = "Manage";
      manageBtn.style.color = "";
      deleteBtn.style.display = "none";
      itemsList.classList.remove("manage-mode");
      itemsList.querySelectorAll('.select-dot').forEach(d => d.classList.remove("selected"));
    }
  });

  deleteBtn.addEventListener("click", () => {
    if (selectedIds.size === 0) return;
    showConfirmDialog(selectedIds.size, () => {
      chrome.runtime.sendMessage(
        { type: "delete_items", ids: Array.from(selectedIds) },
        (response) => {
          if (response && !response.error) {
            selectedIds.clear();
            isManageMode = false;
            manageBtn.textContent = "Manage";
            manageBtn.style.color = "";
            deleteBtn.style.display = "none";
            itemsList.classList.remove("manage-mode");
            loadItems();
          }
        }
      );
    });
  });

  function showConfirmDialog(count, onConfirm) {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";

    const box = document.createElement("div");
    box.className = "confirm-box";

    const msg = document.createElement("p");
    msg.textContent = `Delete ${count} item${count !== 1 ? "s" : ""} from your vault?`;

    const actions = document.createElement("div");
    actions.className = "confirm-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn-secondary";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => overlay.remove());

    const confirmBtn = document.createElement("button");
    confirmBtn.style.background = "#dc2626";
    confirmBtn.style.color = "white";
    confirmBtn.style.border = "none";
    confirmBtn.style.borderRadius = "6px";
    confirmBtn.style.cursor = "pointer";
    confirmBtn.textContent = "Delete";
    confirmBtn.addEventListener("click", () => {
      overlay.remove();
      onConfirm();
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);
    box.appendChild(msg);
    box.appendChild(actions);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }

  // ─── Save current page ────────────────────────────────

  const btnText = document.getElementById("btn-text");
  const progressFill = document.getElementById("progress-fill");

  function setProgress(text, pct) {
    if (btnText) btnText.textContent = text;
    if (progressFill) progressFill.style.width = pct + "%";
  }

  function resetButton(delay = 2000) {
    setTimeout(() => {
      setProgress("⚡ Save this page", 0);
      saveCurrent.disabled = false;
      loadItems();
    }, delay);
  }

  // Watch for progress updates from service worker
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.save_progress) {
      const progress = changes.save_progress.newValue;
      if (!progress) return;

      const stages = {
        fetching:    { pct: 15,  text: "🌐 Getting info..." },
        fetched:     { pct: 30,  text: "📄 Got it!" },
        summarizing: { pct: 50,  text: "🧠 Extracting key points..." },
        embedding:   { pct: 75,  text: "📐 Embedding..." },
        storing:     { pct: 90,  text: "💾 Saving to vault..." },
        done:        { pct: 100, text: "✅ Ready in vault!" },
        duplicate:   { pct: 100, text: "📌 Already in vault!" },
        error:       { pct: 100, text: "❌ " + (progress.message || "Error") },
      };

      const stage = stages[progress.stage] || { pct: 0, text: "Processing..." };
      setProgress(stage.text, stage.pct);
    }
  });

  saveCurrent.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;

    setProgress("🔄 Starting...", 5);
    saveCurrent.disabled = true;

    chrome.runtime.sendMessage(
      { type: "save_page", url: tab.url, title: tab.title, tabId: tab.id },
      (response) => {
        if (response && response.error === "duplicate") {
          setProgress("📌 Already in vault!", 100);
          resetButton();
        } else if (response && !response.error) {
          setProgress("✅ Ready in vault!", 100);
          resetButton();
        } else {
          setProgress("❌ " + (response?.error || "Error"), 100);
          resetButton(3000);
        }
      }
    );
  });

  // ─── Helpers ──────────────────────────────────────────

  function timeAgo(date) {
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
    if (seconds < 60) return "just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
  }
});
