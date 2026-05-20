// Background Service Worker for Maytrip - Trip Budget Calculator
// Sign-in is mandatory — the right-click menu is either signed-in (trips list)
// or a "Sign in to Maytrip" prompt that opens the side panel.

importScripts("api.js");

const MENU_PARENT = "add_to_trip";
const MENU_SIGNIN_PROMPT = "signin_prompt";
const MENU_EMPTY = "no_trips_yet";
const MENU_HINT_MORE = "more_trips_hint";
const MAX_TRIPS_IN_MENU = 12;

chrome.runtime.onInstalled.addListener(() => {
  console.log("Maytrip installed.");
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  initializeMenus();
});

chrome.runtime.onStartup.addListener(() => {
  initializeMenus();
});

// Re-render menus on any state change that affects them.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (
    changes.remote_trips ||
    changes.remote_current_trip_slug ||
    changes.maytrip_token
  ) {
    initializeMenus();
  }
});

async function initializeMenus() {
  await new Promise((r) => chrome.contextMenus.removeAll(r));

  chrome.contextMenus.create({
    id: MENU_PARENT,
    title: "Add to Maytrip",
    contexts: ["selection"],
  });

  const token = await getToken();
  if (!token) {
    chrome.contextMenus.create({
      id: MENU_SIGNIN_PROMPT,
      parentId: MENU_PARENT,
      title: "Sign in to Maytrip first",
      contexts: ["selection"],
    });
    return;
  }

  await renderRemoteMenu();
}

async function renderRemoteMenu() {
  const { remote_trips: cache, remote_current_trip_slug: currentSlug } =
    await new Promise((r) =>
      chrome.storage.local.get(["remote_trips", "remote_current_trip_slug"], r),
    );

  const trips = Object.values(cache || {});

  // Best-effort refresh so the menu eventually catches up with the web app.
  authFetchTrips()
    .then((remote) => {
      if (!Array.isArray(remote)) return;
      const next = {};
      for (const t of remote) {
        const prev = (cache || {})[t.slug];
        next[t.slug] = { ...t, lastUsedAt: prev?.lastUsedAt || 0 };
      }
      chrome.storage.local.set({ remote_trips: next });
    })
    .catch(() => {});

  if (trips.length === 0) {
    chrome.contextMenus.create({
      id: MENU_EMPTY,
      parentId: MENU_PARENT,
      title: "Open Maytrip to create your first trip",
      contexts: ["selection"],
      enabled: false,
    });
    return;
  }

  trips.sort(compareTripsByRecency);
  const visible = trips.slice(0, MAX_TRIPS_IN_MENU);
  for (const t of visible) {
    chrome.contextMenus.create({
      id: `remote_${t.slug}`,
      parentId: MENU_PARENT,
      title: t.slug === currentSlug ? `${t.title}  ✓` : t.title,
      contexts: ["selection"],
    });
  }
  if (trips.length > visible.length) {
    chrome.contextMenus.create({
      id: MENU_HINT_MORE,
      parentId: MENU_PARENT,
      title: `+ ${trips.length - visible.length} more in the side panel`,
      contexts: ["selection"],
      enabled: false,
    });
  }
}

function compareTripsByRecency(a, b) {
  const at = a.lastUsedAt ?? a.createdAt ?? 0;
  const bt = b.lastUsedAt ?? b.createdAt ?? 0;
  const av = typeof at === "string" ? Date.parse(at) : at;
  const bv = typeof bt === "string" ? Date.parse(bt) : bt;
  if (av !== bv) return bv - av;
  return (a.title || "").localeCompare(b.title || "");
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const id = String(info.menuItemId || "");
  if (
    id === MENU_SIGNIN_PROMPT ||
    id === MENU_EMPTY ||
    id === MENU_HINT_MORE
  ) {
    // All of these are "go open the side panel"-style affordances.
    openSidePanel(tab);
    return;
  }
  if (id.startsWith("remote_")) {
    handleRemoteClip(info, tab, id.slice("remote_".length));
  }
});

function openSidePanel(tab) {
  if (tab?.windowId) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }
}

async function handleRemoteClip(info, tab, slug) {
  openSidePanel(tab);
  const selectionText = info.selectionText || "";
  const pageUrl = info.pageUrl || tab?.url || "";

  // Items land in the most-recently-added section of the trip, mirroring the
  // webapp's "items go to the active bucket" model. Falls back to unscheduled.
  const { remote_trips: cache } = await new Promise((r) =>
    chrome.storage.local.get(["remote_trips"], r),
  );
  const cachedTrip = (cache || {})[slug];
  const sections = cachedTrip?.sections || [];
  const lastSection = sections.length > 0 ? sections[sections.length - 1] : null;

  const payload = {
    title: tab?.title || selectionText.slice(0, 60) || "Untitled",
    price: parsePrice(selectionText),
    quantity: 1,
    sourceUrl: pageUrl || undefined,
    source: "extension",
  };
  if (lastSection) {
    payload.sectionId = parseInt(lastSection.id, 10);
  }

  try {
    const created = await authAddItem(slug, payload);
    await mergeRemoteItemIntoCache(slug, created);
    await chrome.storage.local.set({ remote_current_trip_slug: slug });
  } catch (err) {
    console.error("Add to remote trip failed:", err);
    chrome.runtime.sendMessage({ type: "SYNC_ERROR", message: err.message || "Sync failed" })
      .catch(() => {});
  }
}

async function mergeRemoteItemIntoCache(slug, item) {
  const { remote_trips: cache } = await new Promise((r) =>
    chrome.storage.local.get(["remote_trips"], r),
  );
  const next = { ...(cache || {}) };
  const trip = next[slug];
  if (trip) {
    trip.items = [...(trip.items || []), item];
    trip.lastUsedAt = Date.now();
    next[slug] = trip;
    await new Promise((r) => chrome.storage.local.set({ remote_trips: next }, r));
  }
}

/**
 * Parses a price string into a number.
 * Handles "Rp 1.500.000", "$1,200.00", "1500000"
 */
function parsePrice(text) {
  if (!text) return 0;
  const cleanText = text.trim();
  if (cleanText.toLowerCase().includes("rp") || cleanText.match(/\d{1,3}(\.\d{3})+/)) {
    const numeric = cleanText.replace(/[^0-9,]/g, "");
    return parseFloat(numeric.replace(",", ".")) || 0;
  }
  const numeric = cleanText.replace(/[^0-9.]/g, "");
  return parseFloat(numeric) || 0;
}
