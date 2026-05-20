// Shared API helper used by both the service worker (importScripts) and the
// side panel (<script src>). Bearer-token auth against the Maytrip backend.

// Switch these to production URLs when shipping. Both background and side
// panel read these globals.
const MAYTRIP_API_URL = "http://localhost:8080";
const MAYTRIP_WEB_URL = "http://localhost:3000";

const TOKEN_KEY = "maytrip_token";

async function getToken() {
  return new Promise((resolve) => {
    chrome.storage.local.get([TOKEN_KEY], (r) => resolve(r[TOKEN_KEY] || null));
  });
}

async function setToken(token) {
  return new Promise((resolve) =>
    chrome.storage.local.set({ [TOKEN_KEY]: token }, () => resolve()),
  );
}

async function clearToken() {
  return new Promise((resolve) =>
    chrome.storage.local.remove([TOKEN_KEY], () => resolve()),
  );
}

class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

async function apiFetch(path, opts = {}) {
  const token = await getToken();
  if (!token) throw new ApiError("Not signed in", 401);

  const { body, headers, method = "GET" } = opts;
  const finalHeaders = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    ...(headers || {}),
  };
  if (body && typeof body === "string" && !finalHeaders["Content-Type"]) {
    finalHeaders["Content-Type"] = "application/json";
  }

  let res;
  try {
    res = await fetch(`${MAYTRIP_API_URL}${path}`, {
      method,
      headers: finalHeaders,
      body,
    });
  } catch (err) {
    throw new ApiError("Network error", 0, err?.message);
  }

  if (res.status === 401) {
    await clearToken();
    throw new ApiError("Unauthorized", 401);
  }
  if (!res.ok) {
    let payload;
    try { payload = await res.json(); } catch {}
    throw new ApiError(`Request failed: ${res.status}`, res.status, payload);
  }
  if (res.status === 204) return null;
  return res.json();
}

/* ────────────── Auth ────────────── */

async function authFetchMe() {
  return apiFetch("/api/me");
}

/* ────────────── Trips (remote shape) ────────────── */

async function authFetchTrips() {
  return apiFetch("/api/me/trips");
}

async function authCreateTrip({ title, destination, currency }) {
  return apiFetch("/api/me/trips", {
    method: "POST",
    body: JSON.stringify({
      title,
      destination: destination || title,
      currency: currency || "USD",
      // Sensible defaults; user can adjust on the web app later.
      tripVisibility: "private",
      budgetVisibility: "public",
    }),
  });
}

/**
 * PUT a full trip update using the given cached `trip` as the source of
 * truth, optionally overriding fields via `patch`. Caller is responsible for
 * passing in a trip object that reflects the desired final state.
 */
async function authPutTrip(trip, patch = {}) {
  const t = { ...trip, ...patch };
  return apiFetch(`/api/me/trips/${encodeURIComponent(t.slug)}`, {
    method: "PUT",
    body: JSON.stringify({
      title: t.title,
      destination: t.destination,
      currency: t.currency,
      durationDays: t.durationDays,
      description: t.description,
      coverUrl: t.coverUrl,
      galleryUrls: t.galleryUrls || [],
      budgetVisibility: t.budgetVisibility,
      tripVisibility: t.tripVisibility,
      sections: (t.sections || []).map((s) => ({ id: s.id, title: s.title })),
      items: (t.items || []).map((it) => ({
        title: it.title,
        note: it.note,
        category: it.category,
        price: it.price,
        sectionId: it.sectionId,
        timeStart: it.timeStart,
        timeEnd: it.timeEnd,
        quantity: it.quantity,
        sourceUrl: it.sourceUrl,
        status: it.status,
        source: it.source,
      })),
    }),
  });
}

async function authDeleteTrip(slug) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}`, { method: "DELETE" });
}

/* ────────────── Items ────────────── */

async function authAddItem(slug, body) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}/items`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

async function authUpdateItem(slug, id, patch) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}/items/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

async function authDeleteItem(slug, id) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}/items/${id}`, {
    method: "DELETE",
  });
}

async function authReorderItems(slug, order) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}/items/reorder`, {
    method: "PATCH",
    body: JSON.stringify({ order }),
  });
}

/* ────────────── Sections ────────────── */

async function authAddSection(slug, title) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}/sections`, {
    method: "POST",
    body: JSON.stringify({ title }),
  });
}

async function authUpdateSection(slug, id, patch) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}/sections/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

async function authDeleteSection(slug, id) {
  return apiFetch(`/api/me/trips/${encodeURIComponent(slug)}/sections/${id}`, {
    method: "DELETE",
  });
}
