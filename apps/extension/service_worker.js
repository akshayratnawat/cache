// Cache — service worker (background script)
// Handles: save items, retrieve context, auth token management
// Routes through desktop app proxy (localhost:9234) when available,
// falls back to direct API (localhost:8787) when desktop app not running.

const API_BASE = "http://localhost:8787"; // direct API (fallback)
const PROXY_BASE = "http://localhost:9234"; // desktop app proxy (preferred)

// Check if desktop proxy is available
let _proxyAvailable = null;
let _proxyCheckTime = 0;

async function isProxyAvailable() {
  // Cache result for 30 seconds
  if (_proxyAvailable !== null && Date.now() - _proxyCheckTime < 30000) {
    return _proxyAvailable;
  }
  try {
    const res = await fetch(PROXY_BASE + "/health", { signal: AbortSignal.timeout(500) });
    const data = await res.json();
    _proxyAvailable = data.proxy === true;
  } catch {
    _proxyAvailable = false;
  }
  _proxyCheckTime = Date.now();
  return _proxyAvailable;
}

// Track URLs currently being processed
const savingUrls = new Set();
let currentSaveController = null;
const saveControllers = new Map(); // saveId → AbortController

// ─── Message handlers ────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "save_page") {
    (async () => {
      let fallback = msg.raw_content || "";
      const tabId = msg.tabId || null;
      if (!fallback && tabId) {
        fallback = await getPageText(tabId);
      }
      const result = await handleSavePage(msg.url, msg.title, fallback, tabId);
      sendResponse(result);
    })();
    return true;
  }
  if (msg.type === "save_selection") {
    (async () => {
      const saveId = msg.saveId || 'sel_' + Date.now();
      const tabId = sender.tab?.id;

      // Broadcast progress helper
      function broadcastProgress(stage, title) {
        if (tabId) {
          chrome.tabs.sendMessage(tabId, {
            type: 'save_queue_progress',
            saveId,
            stage,
            title,
          }).catch(() => {});
        }
      }

      try {
        broadcastProgress('fetching');

        const controller = new AbortController();
        saveControllers.set(saveId, controller);

        const res = await authedFetch("/items?stream=true", {
          method: "POST",
          body: JSON.stringify({
            source_url: msg.pageUrl,
            source_type: "highlight",
            title: msg.pageTitle || "",
            raw_content: msg.text,
          }),
          signal: controller.signal,
        });

        if (res.status === 409) {
          broadcastProgress('duplicate');
          sendResponse({ error: "duplicate" });
          saveControllers.delete(saveId);
          return;
        }

        const reader = res.body?.getReader();
        if (!reader) {
          const data = await res.json();
          broadcastProgress(data.status === 'ready' ? 'done' : 'error', data.title);
          sendResponse(data);
          saveControllers.delete(saveId);
          return;
        }

        const decoder = new TextDecoder();
        let buffer = "";
        let lastResult = null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop();

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            try {
              const event = JSON.parse(line.slice(6));
              broadcastProgress(event.stage, event.item?.title);
              if (event.stage === "done") lastResult = event.item || event;
              else if (event.stage === "error") lastResult = { error: event.message };
              else if (event.stage === "duplicate") lastResult = { error: "duplicate" };
            } catch (e) {}
          }
        }

        saveControllers.delete(saveId);
        sendResponse(lastResult || { error: "No response" });
      } catch (err) {
        broadcastProgress('error');
        saveControllers.delete(saveId);
        sendResponse({ error: err.message });
      }
    })();
    return true;
  }
  if (msg.type === "retrieve") {
    handleRetrieve(msg.query).then(sendResponse);
    return true;
  }
  if (msg.type === "get_items") {
    handleGetItems().then(sendResponse);
    return true;
  }
  if (msg.type === "delete_items") {
    handleDeleteItems(msg.ids).then(sendResponse);
    return true;
  }
  if (msg.type === "cancel_save") {
    // Cancel specific save by ID, or the current page save
    if (msg.saveId && saveControllers.has(msg.saveId)) {
      saveControllers.get(msg.saveId).abort();
      saveControllers.delete(msg.saveId);
    } else if (currentSaveController) {
      currentSaveController.abort();
      currentSaveController = null;
    }
    return false;
  }
});

// Keyboard shortcut
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "save-page") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && tab.id) {
      // Check if already processing this URL
      if (savingUrls.has(tab.url)) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: (msg) => {
            if (document.getElementById("cache-notify-flash")) return;
            // Reuse flash screen with status message
            window.__cacheFlashMessage = msg;
            window.__cacheFlashType = "info";
          },
          args: ["Already saving this page..."],
        });
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["notify.js"] });
        return;
      }
      const pageText = await getPageText(tab.id);
      await handleSavePage(tab.url, tab.title || "", pageText, tab.id);
    }
  }
});

// ─── API calls ───────────────────────────────────────────

async function getPageText(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => document.body?.innerText?.slice(0, 50000) || "",
    });
    return results?.[0]?.result || "";
  } catch (e) {
    return "";
  }
}

async function getToken() {
  // Prefer Supabase session (OAuth flow)
  const { cache_session } = await chrome.storage.local.get(["cache_session"]);
  if (cache_session) {
    const session = JSON.parse(cache_session);
    // Check if token is about to expire (within 60 seconds)
    if (session.expires_at && session.expires_at * 1000 > Date.now() + 60000) {
      return session.access_token;
    }
    // Try to refresh
    if (session.refresh_token) {
      const refreshed = await refreshSession(session.refresh_token);
      if (refreshed) return refreshed.access_token;
    }
  }
  // Fallback to legacy manual JWT
  const { cache_jwt } = await chrome.storage.local.get(["cache_jwt"]);
  return cache_jwt;
}

async function refreshSession(refreshToken) {
  try {
    const SUPABASE_URL = "https://emebiaqucbvsiirwhnlf.supabase.co";
    const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVtZWJpYXF1Y2J2c2lpcndobmxmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg1MDEwNDMsImV4cCI6MjA5NDA3NzA0M30.WGjl5ZEPWVAEvY45LkSXmP9ykvHtlIpgVE0FTKzNUZc";
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at,
    };
    await chrome.storage.local.set({ cache_session: JSON.stringify(session) });
    return session;
  } catch {
    return null;
  }
}

async function authedFetch(path, opts = {}) {
  // Try desktop proxy first (no auth needed — proxy handles it)
  if (await isProxyAvailable()) {
    const res = await fetch(PROXY_BASE + path, {
      ...opts,
      headers: {
        ...(opts.headers || {}),
        "Content-Type": "application/json",
      },
    });
    return res;
  }

  // Fallback: direct API with JWT
  const token = await getToken();
  if (!token) throw new Error("Not signed in — install Cache desktop app or sign in");

  const res = await fetch(API_BASE + path, {
    ...opts,
    headers: {
      ...(opts.headers || {}),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });

  return res;
}

async function handleSavePage(url, title, fallbackContent, tabId) {
  // Track this URL as in-progress
  savingUrls.add(url);
  const saveId = 'page_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  // Inject the notification into the active tab
  if (tabId) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["notify.js"],
      });
    } catch (e) {
      console.log("Cache: could not inject dot", e.message);
    }

    // Add to unified queue pill
    chrome.tabs.sendMessage(tabId, {
      type: "save_queue_add",
      saveId,
      title: title || url,
      url,
    }).catch(() => {});
  }

  // Helper: send progress to storage (popup) + tab (pill + queue) + badge (icon)
  function sendProgress(stage, itemTitle) {
    chrome.storage.session.set({ save_progress: { stage } }).catch(() => {});
    if (tabId) {
      chrome.tabs.sendMessage(tabId, { type: "save_progress", stage }).catch(() => {});
      // Also broadcast to unified queue
      chrome.tabs.sendMessage(tabId, {
        type: "save_queue_progress",
        saveId,
        stage,
        title: itemTitle || title,
      }).catch(() => {});
    }

    // Badge on extension icon — visible even when switching tabs
    const badgeMap = {
      fetching:    { text: "...", color: "#a7f3d0" },
      fetched:     { text: "30%", color: "#6ee7b7" },
      summarizing: { text: "50%", color: "#6ee7b7" },
      embedding:   { text: "75%", color: "#34d399" },
      storing:     { text: "90%", color: "#10b981" },
      done:        { text: "✓",  color: "#10b981" },
      duplicate:   { text: "✓",  color: "#fbbf24" },
      error:       { text: "!",  color: "#f87171" },
    };
    const badge = badgeMap[stage];
    if (badge) {
      chrome.action.setBadgeText({ text: badge.text }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ color: badge.color }).catch(() => {});
    }
    // Clear badge after completion
    if (stage === "done" || stage === "duplicate" || stage === "error") {
      savingUrls.delete(url);
      setTimeout(() => {
        chrome.action.setBadgeText({ text: "" }).catch(() => {});
      }, 3500);
    }
  }

  try {
    const token = await getToken();
    if (!token) throw new Error("Not signed in");

    // Create abort controller for cancellation
    currentSaveController = new AbortController();
    const signal = currentSaveController.signal;

    const payload = { source_url: url, source_type: "article", title };
    if (fallbackContent && fallbackContent.length > 20) {
      payload.raw_content = fallbackContent;
    }

    try {
      const res = await fetch(API_BASE + "/items?stream=true", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      });

      if (res.status === 409) {
        sendProgress("duplicate");
        // Show duplicate on flash screen
        if (tabId) {
          await chrome.scripting.executeScript({
            target: { tabId },
            func: () => {
              const badge = document.querySelector("#cnf-badge");
              if (badge) {
                badge.textContent = "Already in your vault";
                badge.style.color = "#fbbf24";
              }
            },
          }).catch(() => {});
        }
        const data = await res.json();
        return { error: "duplicate", ...data };
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("No stream");

      const decoder = new TextDecoder();
      let buffer = "";
      let lastResult = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const event = JSON.parse(line.slice(6));
            sendProgress(event.stage);
            if (event.stage === "done") lastResult = event.item || event;
            else if (event.stage === "error") lastResult = { error: event.message };
            else if (event.stage === "duplicate") lastResult = { error: "duplicate", ...event };
          } catch (e) {}
        }
      }

      setTimeout(() => chrome.storage.session.remove("save_progress"), 3000);
      return lastResult || { error: "No response" };
    } catch (streamErr) {
      console.log("Cache: streaming failed, using fallback", streamErr.message);
      sendProgress("storing");
      const res = await fetch(API_BASE + "/items", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      });

      if (res.status === 409) {
        sendProgress("duplicate");
        const data = await res.json();
        return { error: "duplicate", ...data };
      }
      const data = await res.json();
      sendProgress(data.status === "ready" ? "done" : "error");
      return data;
    }
  } catch (err) {
    console.error("Cache: save failed", err);
    sendProgress("error");
    currentSaveController = null;
    return { error: err.message };
  }
}

async function handleRetrieve(query) {
  try {
    const res = await authedFetch("/retrieve", {
      method: "POST",
      body: JSON.stringify({ query, k: 3 }),
    });
    return await res.json();
  } catch (err) {
    console.error("Cache: retrieve failed", err);
    return { items: [] };
  }
}

async function handleGetItems() {
  try {
    const res = await authedFetch("/items?limit=20");
    return await res.json();
  } catch (err) {
    console.error("Cache: get items failed", err);
    return { items: [] };
  }
}

async function handleDeleteItems(ids) {
  try {
    const res = await authedFetch("/items", {
      method: "DELETE",
      body: JSON.stringify({ ids }),
    });
    return await res.json();
  } catch (err) {
    console.error("Cache: delete failed", err);
    return { error: err.message };
  }
}
