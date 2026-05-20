// sidepanel.js — sign-in required. Everything talks to the Maytrip backend
// via api.js helpers; there is no offline/local-only mode.

document.addEventListener('DOMContentLoaded', () => {
    /* ────────────── DOM refs ────────────── */
    const signinView = document.getElementById('signin-view');
    const signinErrorEl = document.getElementById('signin-error');
    const btnGoogleSignin = document.getElementById('btn-google-signin');
    const appShell = document.getElementById('app-shell');

    const tripSelector = document.getElementById('trip-selector');
    const currencySelector = document.getElementById('currency-selector');
    const btnNewTrip = document.getElementById('btn-new-trip');
    const btnRenameTrip = document.getElementById('btn-rename-trip');
    const btnDeleteTrip = document.getElementById('btn-delete-trip');
    const btnAddSeparator = document.getElementById('btn-add-separator');
    const itemList = document.getElementById('item-list');
    const totalPriceEl = document.getElementById('total-price');
    const btnCopyText = document.getElementById('btn-copy-text');
    const btnSave = document.getElementById('btn-save');
    const btnClear = document.getElementById('btn-clear');
    const authBtn = document.getElementById('auth-btn');

    // Save & share modal
    const saveModal = document.getElementById('save-modal');
    const saveModalOverlay = saveModal.querySelector('.save-modal-overlay');
    const btnCloseSaveModal = document.getElementById('btn-close-save-modal');
    const btnSaveVisibility = document.getElementById('btn-save-visibility');
    const btnModalExportPdf = document.getElementById('btn-modal-export-pdf');
    const btnCopyLink = document.getElementById('btn-copy-link');
    const btnOpenLink = document.getElementById('btn-open-link');
    const shareLinkRow = document.getElementById('share-link-row');
    const shareLinkInput = document.getElementById('share-link-input');
    const shareLinkCaption = document.getElementById('share-link-caption');
    const saveModalStatus = document.getElementById('save-modal-status');
    const budgetVisBlock = document.getElementById('budget-vis-block');
    const visRadios = [...saveModal.querySelectorAll('input[name="visibility"]')];
    const budgetRadios = [...saveModal.querySelectorAll('input[name="budgetVisibility"]')];
    // Trip and budget options are styled the same way; keep them in one list.
    const visOptions = [...saveModal.querySelectorAll('.vis-option')];

    /* ────────────── State ────────────── */
    let remoteTrips = {};        // keyed by slug
    let remoteCurrentSlug = "";

    /* ────────────── Boot ────────────── */
    init();

    async function init() {
        const token = await getToken();
        if (token) {
            showAppShell();
            await loadRemote(true);
        } else {
            showSigninView();
        }
    }

    function showSigninView() {
        signinView.classList.remove('hidden');
        appShell.classList.add('hidden');
        signinErrorEl.classList.add('hidden');
        signinErrorEl.textContent = '';
        btnGoogleSignin.disabled = false;
    }

    function showAppShell() {
        signinView.classList.add('hidden');
        appShell.classList.remove('hidden');
    }

    /* ────────────── Auth ────────────── */

    btnGoogleSignin.addEventListener('click', async () => {
        signinErrorEl.classList.add('hidden');
        signinErrorEl.textContent = '';
        btnGoogleSignin.disabled = true;
        try {
            await signInViaWebFlow();
            showAppShell();
            await loadRemote(true);
        } catch (err) {
            if (err && err.message && err.message !== 'cancelled') {
                signinErrorEl.textContent = err.message;
                signinErrorEl.classList.remove('hidden');
            }
        } finally {
            btnGoogleSignin.disabled = false;
        }
    });

    authBtn.addEventListener('click', async () => {
        if (!confirm('Sign out of Maytrip on this device?')) return;
        await clearToken();
        await chromeSet({ remote_trips: {}, remote_current_trip_slug: '' });
        remoteTrips = {};
        remoteCurrentSlug = '';
        showSigninView();
    });

    async function signInViaWebFlow() {
        const redirectUri = chrome.identity.getRedirectURL();
        const url =
            `${MAYTRIP_WEB_URL}/connect-extension?redirect=` +
            encodeURIComponent(redirectUri);

        const responseUrl = await new Promise((resolve, reject) => {
            chrome.identity.launchWebAuthFlow(
                { url, interactive: true },
                (responseUrl) => {
                    if (chrome.runtime.lastError || !responseUrl) {
                        reject(new Error(chrome.runtime.lastError?.message || 'cancelled'));
                    } else {
                        resolve(responseUrl);
                    }
                },
            );
        });

        const hash = new URL(responseUrl).hash.slice(1);
        const params = new URLSearchParams(hash);
        const token = params.get('token');
        if (!token) throw new Error('Token missing from response');
        await setToken(token);
    }

    /* ────────────── Remote data layer ────────────── */

    async function loadRemote(refresh) {
        // Render from cache first for instant UI.
        const cached = await chromeGet(['remote_trips', 'remote_current_trip_slug']);
        remoteTrips = cached.remote_trips || {};
        remoteCurrentSlug =
            cached.remote_current_trip_slug || Object.keys(remoteTrips)[0] || '';
        renderAll();

        if (!refresh) return;

        try {
            const trips = await authFetchTrips();
            const list = Array.isArray(trips) ? trips : trips.data || [];
            const next = {};
            for (const t of list) {
                const prev = remoteTrips[t.slug];
                next[t.slug] = { ...t, lastUsedAt: prev?.lastUsedAt || 0 };
            }
            remoteTrips = next;

            if (!remoteTrips[remoteCurrentSlug]) {
                remoteCurrentSlug = Object.keys(remoteTrips)[0] || '';
            }

            await persistRemote();
            renderAll();
        } catch (err) {
            if (err && err.status === 401) {
                // Token expired/revoked — drop to sign-in.
                await clearToken();
                showSigninView();
                return;
            }
            console.warn('Failed to refresh remote trips:', err);
        }
    }

    function persistRemote() {
        return chromeSet({
            remote_trips: remoteTrips,
            remote_current_trip_slug: remoteCurrentSlug,
        });
    }

    /* ────────────── View helpers ────────────── */

    function currentTripView() {
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return null;
        return {
            key: t.slug,
            name: t.title,
            currency: t.currency,
            flatItems: flattenRemoteItems(t.items || [], t.sections || []),
        };
    }

    function tripListForSelector() {
        const list = Object.values(remoteTrips).map((t) => ({
            key: t.slug,
            name: t.title,
            lastUsedAt: t.lastUsedAt ?? 0,
        }));
        list.sort((a, b) => {
            const bv = b.lastUsedAt ?? 0;
            const av = a.lastUsedAt ?? 0;
            if (av !== bv) return bv - av;
            return (a.name || '').localeCompare(b.name || '');
        });
        return list;
    }

    function flattenRemoteItems(items, sections) {
        const orderItems = [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        const orderedSections = [...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

        const out = [];
        const orphans = orderItems.filter((it) => !it.sectionId);
        for (const it of orphans) out.push(remoteItemToView(it));

        for (const sec of orderedSections) {
            out.push({
                id: `sep_${sec.id}`,
                type: 'separator',
                remoteSectionId: sec.id,
                title: sec.title,
            });
            for (const it of orderItems.filter((x) => x.sectionId === sec.id)) {
                out.push(remoteItemToView(it));
            }
        }
        return out;
    }

    function remoteItemToView(it) {
        const url = it.sourceUrl || '';
        let domain = '';
        try { if (url) domain = new URL(url).hostname; } catch {}
        return {
            id: `r_${it.id}`,
            remoteId: it.id,
            title: it.title || '',
            price: it.price || 0,
            qty: it.quantity || 1,
            timeStart: it.timeStart || '',
            timeEnd: it.timeEnd || '',
            url,
            domain,
        };
    }

    /* ────────────── UI events ────────────── */

    tripSelector.addEventListener('change', async (e) => {
        remoteCurrentSlug = e.target.value;
        const t = remoteTrips[remoteCurrentSlug];
        if (t) currencySelector.value = t.currency || 'USD';
        await persistRemote();
        renderItems();
    });

    currencySelector.addEventListener('change', async (e) => {
        const newCurrency = e.target.value;
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;
        const prev = t.currency;
        t.currency = newCurrency;
        await persistRemote();
        renderItems();
        try {
            await authPutTrip(t);
        } catch (err) {
            console.warn('Currency sync failed:', err);
            t.currency = prev;
            await persistRemote();
            renderItems();
            alert("Couldn't sync currency change.");
        }
    });

    btnNewTrip?.addEventListener('click', handleNewTrip);
    btnRenameTrip?.addEventListener('click', handleRenameTrip);
    btnDeleteTrip?.addEventListener('click', handleDeleteTrip);
    btnAddSeparator?.addEventListener('click', handleAddSeparator);
    btnCopyText?.addEventListener('click', handleCopyToClipboard);
    btnSave?.addEventListener('click', openSaveModal);
    btnClear?.addEventListener('click', handleClear);

    // Save & share modal wiring
    btnCloseSaveModal.addEventListener('click', closeSaveModal);
    saveModalOverlay.addEventListener('click', closeSaveModal);
    btnSaveVisibility.addEventListener('click', applyVisibilityChange);
    btnModalExportPdf.addEventListener('click', handleExportPDF);
    btnCopyLink.addEventListener('click', copyShareLink);
    btnOpenLink.addEventListener('click', openShareLink);
    visRadios.forEach((r) => r.addEventListener('change', onVisibilityRadioChange));
    budgetRadios.forEach((r) => r.addEventListener('change', syncVisOptionStyling));

    /* Drag reorder. Items move freely; separators are fixed anchors. */
    itemList.addEventListener('dragover', (e) => {
        e.preventDefault();
        const afterElement = getDragAfterElement(itemList, e.clientY);
        const draggable = document.querySelector('.dragging');
        if (draggable) {
            if (afterElement == null) itemList.appendChild(draggable);
            else itemList.insertBefore(draggable, afterElement);
        }
    });

    function getDragAfterElement(container, y) {
        const cards = [...container.querySelectorAll('.item-card, .separator-card')]
            .filter((el) => !el.classList.contains('dragging'));
        return cards.reduce(
            (closest, child) => {
                const box = child.getBoundingClientRect();
                const offset = y - box.top - box.height / 2;
                if (offset < 0 && offset > closest.offset) {
                    return { offset, element: child };
                }
                return closest;
            },
            { offset: Number.NEGATIVE_INFINITY },
        ).element;
    }

    /* Storage listener — picks up changes from background (right-click sync). */
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;

        const active = document.activeElement;
        const editingField =
            active &&
            active.tagName === 'INPUT' &&
            (active.classList.contains('item-title-input') ||
                active.classList.contains('item-qty-input') ||
                active.classList.contains('input-time') ||
                active.classList.contains('price-val-input') ||
                active.classList.contains('separator-input'));
        if (editingField) return;

        if (changes[TOKEN_KEY]) {
            // Token changed externally — re-evaluate auth state.
            init();
            return;
        }

        if (changes.remote_trips || changes.remote_current_trip_slug) {
            loadRemote(false);
        }
    });

    chrome.runtime.onMessage.addListener((msg) => {
        if (msg?.type === 'SYNC_ERROR' && msg.message) {
            alert('Sync error: ' + msg.message);
        }
    });

    /* ────────────── Render ────────────── */

    function renderAll() {
        renderTripSelector();
        const t = currentTripView();
        if (t) currencySelector.value = t.currency || 'USD';
        renderItems();
    }

    function renderTripSelector() {
        tripSelector.innerHTML = '';
        for (const t of tripListForSelector()) {
            const opt = document.createElement('option');
            opt.value = t.key;
            opt.textContent = t.name;
            if (t.key === remoteCurrentSlug) opt.selected = true;
            tripSelector.appendChild(opt);
        }
    }

    function renderItems() {
        itemList.innerHTML = '';
        const t = currentTripView();
        if (!t || !t.flatItems || t.flatItems.length === 0) {
            itemList.innerHTML = `
                <div class="empty-state">
                    <p>No items in this trip.</p>
                    <p class="subtext">Right-click selected text to add costs.</p>
                </div>
            `;
            updateTotal();
            return;
        }

        for (const item of t.flatItems) {
            itemList.appendChild(renderItemCard(item));
        }
        updateTotal();
    }

    function renderItemCard(item) {
        const el = document.createElement('div');
        // Items are draggable; separators are fixed anchors marking section
        // boundaries. Where an item lands relative to separators decides its
        // sectionId on save.
        const isSeparator = item.type === 'separator';
        el.setAttribute('draggable', isSeparator ? 'false' : 'true');
        el.setAttribute('data-id', item.id);

        if (isSeparator) {
            el.className = 'separator-card';
            el.innerHTML = `
                <input class="separator-input" value="${escapeAttr(item.title)}" placeholder="SECTION NAME (E.G. DAY 1)">
                <button class="btn-delete-sep" title="Delete Section">&times;</button>
            `;
            const titleInput = el.querySelector('.separator-input');
            titleInput.addEventListener('change', (e) => updateSectionTitle(item, e.target.value));
            titleInput.addEventListener('mousedown', (e) => e.stopPropagation());
            el.querySelector('.btn-delete-sep').addEventListener('click', (e) => {
                e.stopPropagation();
                deleteSection(item);
            });
            return el;
        }

        const qty = item.qty || 1;
        const totalPrice = (item.price || 0) * qty;
        el.className = 'item-card';
        // Every interpolated user value goes through escapeAttr (attribute
        // context) or escapeText (text content) so a malicious title /
        // timeStart / timeEnd / url can't break out of the template. URLs are
        // also re-checked for safe schemes before being emitted as href —
        // anything outside http/https/mailto is dropped to "#".
        const safeUrl = makeSafeHref(item.url);
        el.innerHTML = `
            <div class="item-info">
                <input type="text" class="item-title-input" value="${escapeAttr(item.title)}">
                <div class="time-range-row">
                    <input type="time" class="input-time input-time-start" value="${escapeAttr(item.timeStart || '')}">
                    <span class="time-sep">-</span>
                    <input type="time" class="input-time input-time-end" value="${escapeAttr(item.timeEnd || '')}">
                </div>
                <a href="${escapeAttr(safeUrl)}" target="_blank" rel="noreferrer noopener" class="item-link">${escapeText(item.domain || '')}</a>
            </div>
            <div class="item-price-block">
                <div class="item-qty-row">
                    <span class="item-qty-label">x</span>
                    <input type="number" min="1" class="item-qty-input" value="${qty}">
                </div>
                <div class="item-price">
                    <span class="price-val-display" title="Click to edit">${escapeText(formatCurrency(totalPrice))}</span>
                    <input type="number" class="price-val-input" style="display:none" value="${Number(item.price) || 0}">
                </div>
                <div class="item-actions">
                    <button class="btn-action btn-duplicate">Duplicate</button>
                    <button class="btn-action btn-delete">Delete</button>
                </div>
            </div>
        `;

        el.querySelector('.item-title-input').addEventListener('change', (e) =>
            updateItemFields(item, { title: e.target.value }),
        );
        el.querySelector('.input-time-start').addEventListener('change', (e) =>
            updateItemFields(item, { timeStart: e.target.value }),
        );
        el.querySelector('.input-time-end').addEventListener('change', (e) =>
            updateItemFields(item, { timeEnd: e.target.value }),
        );
        el.querySelector('.item-qty-input').addEventListener('change', (e) => {
            const q = Math.max(1, parseInt(e.target.value, 10) || 1);
            updateItemFields(item, { qty: q });
        });

        const priceDisplay = el.querySelector('.price-val-display');
        const priceInput = el.querySelector('.price-val-input');
        priceDisplay.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            priceDisplay.style.display = 'none';
            priceInput.style.display = 'block';
            priceInput.focus();
        });
        priceInput.addEventListener('mousedown', (e) => e.stopPropagation());
        const commitPrice = () => {
            const np = parseFloat(priceInput.value) || 0;
            if (np !== item.price) {
                updateItemFields(item, { price: np });
            } else {
                priceDisplay.style.display = '';
                priceInput.style.display = 'none';
            }
        };
        priceInput.addEventListener('blur', commitPrice);
        priceInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') priceInput.blur(); });

        el.querySelector('.btn-duplicate').addEventListener('click', (e) => {
            e.stopPropagation();
            duplicateItem(item);
        });
        el.querySelector('.btn-delete').addEventListener('click', (e) => {
            e.stopPropagation();
            deleteItem(item);
        });

        el.addEventListener('dragstart', (e) => {
            if (e.target.tagName === 'INPUT' || e.target.classList.contains('price-val-display')) {
                e.preventDefault();
                return;
            }
            el.classList.add('dragging');
        });
        el.addEventListener('dragend', () => {
            el.classList.remove('dragging');
            saveNewOrder();
        });

        return el;
    }

    /* ────────────── Mutations ────────────── */

    async function updateItemFields(viewItem, patch) {
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;
        const real = (t.items || []).find((x) => x.id === viewItem.remoteId);
        if (!real) return;

        const apiPatch = {};
        if (patch.title !== undefined) apiPatch.title = patch.title;
        if (patch.price !== undefined) apiPatch.price = Math.max(0, Math.round(patch.price));
        if (patch.qty !== undefined) apiPatch.quantity = patch.qty;
        if (patch.timeStart !== undefined) apiPatch.timeStart = patch.timeStart || null;
        if (patch.timeEnd !== undefined) apiPatch.timeEnd = patch.timeEnd || null;

        Object.assign(real, {
            title: patch.title ?? real.title,
            price: patch.price ?? real.price,
            quantity: patch.qty ?? real.quantity,
            timeStart: patch.timeStart ?? real.timeStart,
            timeEnd: patch.timeEnd ?? real.timeEnd,
        });
        await persistRemote();
        renderItems();

        try {
            await authUpdateItem(t.slug, viewItem.remoteId, apiPatch);
        } catch (err) {
            console.warn('updateItem failed:', err);
            loadRemote(true);
        }
    }

    async function deleteItem(viewItem) {
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;
        t.items = (t.items || []).filter((x) => x.id !== viewItem.remoteId);
        await persistRemote();
        renderItems();
        try {
            await authDeleteItem(t.slug, viewItem.remoteId);
        } catch (err) {
            console.warn('deleteItem failed:', err);
            loadRemote(true);
        }
    }

    async function duplicateItem(viewItem) {
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;
        const source = (t.items || []).find((x) => x.id === viewItem.remoteId);
        if (!source) return;
        try {
            const created = await authAddItem(t.slug, {
                title: source.title,
                price: source.price,
                quantity: source.quantity,
                timeStart: source.timeStart,
                timeEnd: source.timeEnd,
                sectionId: source.sectionId ? parseInt(source.sectionId, 10) : null,
                sourceUrl: source.sourceUrl,
                source: 'extension',
            });
            t.items = [...(t.items || []), created];
            await persistRemote();
            renderItems();
        } catch (err) {
            console.warn('duplicate failed:', err);
            loadRemote(true);
        }
    }

    async function handleNewTrip() {
        const name = prompt("Enter Trip Name (e.g., 'Bali 2024'):");
        if (!name) return;
        try {
            const created = await authCreateTrip({
                title: name.trim(),
                currency: currencySelector.value || 'USD',
            });
            remoteTrips[created.slug] = { ...created, lastUsedAt: Date.now() };
            remoteCurrentSlug = created.slug;
            await persistRemote();
            renderAll();
        } catch (err) {
            alert("Couldn't create trip: " + (err.message || 'unknown'));
        }
    }

    async function handleRenameTrip() {
        const t = currentTripView();
        if (!t) return;
        const newName = prompt('Enter new name:', t.name);
        if (!newName || !newName.trim() || newName === t.name) return;

        const trip = remoteTrips[remoteCurrentSlug];
        const prev = trip.title;
        trip.title = newName.trim();
        await persistRemote();
        renderAll();
        try {
            await authPutTrip(trip);
        } catch (err) {
            trip.title = prev;
            await persistRemote();
            renderAll();
            alert("Couldn't rename: " + (err.message || 'unknown'));
        }
    }

    async function handleDeleteTrip() {
        const t = currentTripView();
        if (!t) return;
        if (Object.keys(remoteTrips).length <= 1) {
            alert('You cannot delete your only trip. Create another one first.');
            return;
        }
        if (!confirm(`Delete the trip "${t.name}"? This cannot be undone.`)) return;

        const slug = remoteCurrentSlug;
        try {
            await authDeleteTrip(slug);
            delete remoteTrips[slug];
            remoteCurrentSlug = Object.keys(remoteTrips)[0] || '';
            await persistRemote();
            renderAll();
        } catch (err) {
            alert("Couldn't delete: " + (err.message || 'unknown'));
        }
    }

    async function handleAddSeparator() {
        const title = prompt('Section title:', 'Day 1');
        if (!title || !title.trim()) return;

        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;
        const wasFirstSection = (t.sections || []).length === 0;
        try {
            const sec = await authAddSection(t.slug, title.trim());
            t.sections = [...(t.sections || []), sec];

            // First section: sweep any unscheduled items into it so the
            // section row doesn't dangle below a wall of orphaned items.
            if (wasFirstSection) {
                const orphans = (t.items || []).filter((it) => !it.sectionId);
                if (orphans.length > 0) {
                    const sectionIdInt = parseInt(sec.id, 10);
                    for (const it of orphans) it.sectionId = sec.id;
                    await persistRemote();
                    renderItems();
                    await Promise.allSettled(
                        orphans.map((it) =>
                            authUpdateItem(t.slug, it.id, { sectionId: sectionIdInt }),
                        ),
                    );
                    return;
                }
            }
            await persistRemote();
            renderItems();
        } catch (err) {
            alert("Couldn't add section: " + (err.message || 'unknown'));
        }
    }

    async function updateSectionTitle(viewSep, newTitle) {
        const t = remoteTrips[remoteCurrentSlug];
        const sec = (t.sections || []).find((s) => s.id === viewSep.remoteSectionId);
        if (!sec) return;
        const prev = sec.title;
        sec.title = newTitle;
        await persistRemote();
        renderItems();
        try {
            await authUpdateSection(t.slug, viewSep.remoteSectionId, { title: newTitle });
        } catch (err) {
            sec.title = prev;
            await persistRemote();
            renderItems();
            alert("Couldn't rename section.");
        }
    }

    async function deleteSection(viewSep) {
        const t = remoteTrips[remoteCurrentSlug];
        const sectionId = viewSep.remoteSectionId;
        t.sections = (t.sections || []).filter((s) => s.id !== sectionId);
        t.items = (t.items || []).map((it) =>
            it.sectionId === sectionId ? { ...it, sectionId: null } : it,
        );
        await persistRemote();
        renderItems();
        try {
            await authDeleteSection(t.slug, sectionId);
        } catch (err) {
            console.warn('deleteSection failed:', err);
            loadRemote(true);
        }
    }

    async function handleClear() {
        if (!confirm('Clear all items in this trip?')) return;
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;
        const items = [...(t.items || [])];
        t.items = [];
        await persistRemote();
        renderItems();
        await Promise.allSettled(items.map((it) => authDeleteItem(t.slug, it.id)));
    }

    async function saveNewOrder() {
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;

        // Walk every card in DOM order. Separator rows mark the section
        // boundary for any items that follow them; items get sequential global
        // `order` values so the next render matches what the user sees now.
        const cards = [...itemList.querySelectorAll('.item-card, .separator-card')];
        const order = [];
        let currentSectionId = null;

        for (const card of cards) {
            const id = card.getAttribute('data-id') || '';
            if (card.classList.contains('separator-card')) {
                const m = id.match(/^sep_(\d+)$/);
                if (m) currentSectionId = m[1];
                continue;
            }
            if (card.classList.contains('item-card')) {
                const m = id.match(/^r_(\d+)$/);
                if (!m) continue;
                order.push({
                    id: parseInt(m[1], 10),
                    sectionId: currentSectionId ? parseInt(currentSectionId, 10) : null,
                });
            }
        }
        if (order.length === 0) return;

        order.forEach((entry, idx) => {
            const item = (t.items || []).find((x) => String(x.id) === String(entry.id));
            if (!item) return;
            item.sectionId = entry.sectionId !== null ? String(entry.sectionId) : null;
            item.order = idx;
        });
        await persistRemote();

        try {
            await authReorderItems(t.slug, order);
        } catch (err) {
            console.warn('Reorder failed:', err);
            loadRemote(true);
        }
    }

    /* ────────────── Footer actions ────────────── */

    function handleCopyToClipboard() {
        const t = currentTripView();
        if (!t) return;
        let text = `Trip: ${t.name}\n`;
        text += `Total: ${totalPriceEl.textContent}\n\n`;
        for (const item of t.flatItems) {
            if (item.type === 'separator') {
                text += `\n--- ${(item.title || '').toUpperCase()} ---\n`;
                continue;
            }
            const qty = item.qty || 1;
            const itemTotal = (item.price || 0) * qty;
            let timeStr = '';
            if (item.timeStart || item.timeEnd) {
                timeStr = `[${item.timeStart || '?'} - ${item.timeEnd || '?'}] `;
            }
            text += `- ${timeStr}${item.title} (x${qty}): ${formatCurrency(itemTotal)} (${item.url || ''})\n`;
        }
        navigator.clipboard.writeText(text).then(() => alert('Copied to clipboard!'));
    }

    function handleExportPDF() {
        const t = currentTripView();
        if (!t) return;
        const printWindow = window.open('', '_blank');
        if (!printWindow) {
            alert('Please allow popups to export PDF.');
            return;
        }
        // Every user-supplied value (title, time, url, domain) is escaped
        // before going into the print window's HTML so a crafted title can't
        // execute scripts in the print preview document.
        const itemsHtml = t.flatItems
            .map((item) => {
                if (item.type === 'separator') {
                    return `
                        <tr class="separator-row">
                            <td colspan="4">${escapeText(item.title)}</td>
                        </tr>
                    `;
                }
                const qty = item.qty || 1;
                const itemTotal = (item.price || 0) * qty;
                let timeStr = '';
                if (item.timeStart || item.timeEnd) {
                    timeStr = `<span class="time-badge">${escapeText(item.timeStart || '?')} - ${escapeText(item.timeEnd || '?')}</span>`;
                }
                const safeUrl = makeSafeHref(item.url);
                return `
                    <tr>
                        <td>
                            <div class="item-title">${escapeText(item.title)}</div>
                            ${timeStr}
                            <div class="item-link"><a href="${escapeAttr(safeUrl)}">${escapeText(item.domain || 'Link')}</a></div>
                        </td>
                        <td style="text-align: center;">${qty}</td>
                        <td style="text-align: right;">${escapeText(formatCurrency(item.price || 0))}</td>
                        <td style="text-align: right; font-weight: bold;">${escapeText(formatCurrency(itemTotal))}</td>
                    </tr>
                `;
            })
            .join('');

        const logoUrl = chrome.runtime.getURL('icons/icon-white.png');
        const html = `
            <!DOCTYPE html>
            <html>
            <head>
                <title>Trip Export - ${escapeText(t.name)}</title>
                <style>
                    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; padding: 0; margin: 0; color: #333; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    .header { background-color: #3596FF; color: white; padding: 20px; border-bottom: 5px solid #FFE957; margin-bottom: 2rem; }
                    .header-content { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
                    .logo { width: 32px; height: 32px; filter: brightness(0) invert(1); }
                    .brand-text { font-weight: 700; font-size: 24px; letter-spacing: -0.5px; }
                    .text-accent { color: #FFE957; }
                    .subtitle { opacity: 0.8; font-size: 13px; margin-top: 4px; }
                    .content { padding: 0 20px 20px; }
                    table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 12px; }
                    th, td { border-bottom: 1px solid #e1e4e8; padding: 10px; text-align: left; vertical-align: top; }
                    th { background-color: #f8f9fa; font-weight: 600; text-transform: uppercase; color: #666; font-size: 11px; letter-spacing: 0.5px; }
                    .separator-row td { background-color: #eff6ff; color: #3596FF; font-weight: 700; padding: 12px; border-bottom: 2px solid #dbeafe; }
                    .item-title { font-weight: 600; font-size: 13px; color: #2d3748; }
                    .time-badge { display: inline-block; background: #eef2ff; color: #4338ca; padding: 2px 6px; border-radius: 4px; font-size: 11px; margin-top: 4px; font-weight: 600; }
                    .item-link a { color: #3596FF; text-decoration: none; font-size: 11px; }
                    .total-row { font-size: 18px; font-weight: 700; text-align: right; padding-top: 20px; border-top: 2px solid #333; margin-top: 10px;}
                    .grand-total { color: #3596FF; }
                </style>
            </head>
            <body>
                <div class="header">
                    <div class="header-content">
                        <img src="${logoUrl}" class="logo">
                        <div class="brand-text">May<span class="text-accent">trip</span>.co</div>
                    </div>
                    <div style="font-size: 18px; font-weight: 600; margin-top: 10px;">${escapeText(t.name)}</div>
                    <div class="subtitle">Budget Report</div>
                </div>
                <div class="content">
                    <table>
                        <thead>
                            <tr>
                                <th style="width: 50%">Plan List</th>
                                <th style="width: 10%; text-align: center;">Qty</th>
                                <th style="width: 20%; text-align: right;">Price</th>
                                <th style="width: 20%; text-align: right;">Subtotal</th>
                            </tr>
                        </thead>
                        <tbody>${itemsHtml}</tbody>
                    </table>
                    <div class="total-row">
                        <span>Estimated Budget Needed:</span> <span class="grand-total">${escapeText(totalPriceEl.textContent || '')}</span>
                    </div>
                </div>
            </body>
            </html>
        `;
        printWindow.document.write(html);
        printWindow.document.close();
        setTimeout(() => printWindow.print(), 500);
    }

    /* ────────────── Save & share modal ────────────── */

    function openSaveModal() {
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;

        const currentVis = t.tripVisibility || 'private';
        for (const radio of visRadios) {
            radio.checked = radio.value === currentVis;
        }
        // Default to "public" budget visibility when the cached trip doesn't
        // carry one yet (TripResource normalises it for non-public trips).
        const currentBudget = t.budgetVisibility || 'public';
        for (const radio of budgetRadios) {
            radio.checked = radio.value === currentBudget;
        }

        syncVisOptionStyling();
        renderShareLink();
        renderBudgetBlock();
        saveModalStatus.classList.add('hidden');
        saveModalStatus.textContent = '';
        btnSaveVisibility.disabled = false;
        btnSaveVisibility.textContent = 'Save changes';
        saveModal.classList.remove('hidden');
    }

    function closeSaveModal() {
        saveModal.classList.add('hidden');
    }

    function onVisibilityRadioChange() {
        syncVisOptionStyling();
        renderShareLink();
        renderBudgetBlock();
    }

    function renderBudgetBlock() {
        const selected = getSelectedVisibility();
        // Budget options are only meaningful for public trips — the backend
        // forces budget=public for unlisted/private anyway.
        if (selected === 'public') {
            budgetVisBlock.classList.remove('hidden');
        } else {
            budgetVisBlock.classList.add('hidden');
        }
    }

    function syncVisOptionStyling() {
        for (const opt of visOptions) {
            const radio = opt.querySelector('input[type="radio"]');
            opt.classList.toggle('is-active', !!radio?.checked);
        }
    }

    function renderShareLink() {
        const selected = getSelectedVisibility();
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) {
            shareLinkRow.classList.add('hidden');
            return;
        }

        // Private trips have no URL to surface.
        if (selected === 'private') {
            shareLinkRow.classList.add('hidden');
            return;
        }

        let url = '';
        let caption = '';
        if (selected === 'unlisted') {
            const token = t.shareToken;
            if (!token) {
                shareLinkRow.classList.add('hidden');
                saveModalStatus.textContent =
                    'This trip has no share token yet — save once to generate it.';
                saveModalStatus.classList.remove('hidden');
                return;
            }
            url = `${MAYTRIP_WEB_URL}/share/${token}`;
            caption = 'Anyone with this link';
        } else if (selected === 'public') {
            const username = t.creator?.username;
            if (!username) {
                shareLinkRow.classList.add('hidden');
                return;
            }
            url = `${MAYTRIP_WEB_URL}/${username}/${t.slug}`;
            caption = 'Your trip page';
        }

        shareLinkCaption.textContent = caption;
        shareLinkInput.value = url;
        shareLinkRow.classList.remove('hidden');
    }

    function getSelectedVisibility() {
        const checked = visRadios.find((r) => r.checked);
        return checked ? checked.value : 'private';
    }

    function getSelectedBudgetVisibility() {
        const checked = budgetRadios.find((r) => r.checked);
        return checked ? checked.value : 'public';
    }

    function openShareLink() {
        const url = shareLinkInput.value;
        if (!url) return;
        // Best-effort tab opener — works from the side panel context without
        // requiring the "tabs" permission.
        try {
            if (chrome.tabs?.create) {
                chrome.tabs.create({ url });
            } else {
                window.open(url, "_blank");
            }
        } catch {
            window.open(url, "_blank");
        }
    }

    async function copyShareLink() {
        const url = shareLinkInput.value;
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            btnCopyLink.textContent = 'Copied';
            btnCopyLink.classList.add('is-copied');
            setTimeout(() => {
                btnCopyLink.textContent = 'Copy';
                btnCopyLink.classList.remove('is-copied');
            }, 1500);
        } catch {
            saveModalStatus.textContent = "Couldn't copy. Select and copy the link manually.";
            saveModalStatus.classList.remove('hidden');
        }
    }

    async function applyVisibilityChange() {
        const t = remoteTrips[remoteCurrentSlug];
        if (!t) return;
        const nextTripVis = getSelectedVisibility();
        const prevTripVis = t.tripVisibility || 'private';

        // Budget visibility only takes effect when the trip is public — the
        // backend will normalise it for unlisted/private anyway.
        const nextBudgetVis =
            nextTripVis === 'public' ? getSelectedBudgetVisibility() : 'public';
        const prevBudgetVis = t.budgetVisibility || 'public';

        if (nextTripVis === prevTripVis && nextBudgetVis === prevBudgetVis) {
            closeSaveModal();
            return;
        }

        btnSaveVisibility.disabled = true;
        btnSaveVisibility.textContent = 'Saving…';
        saveModalStatus.classList.add('hidden');
        saveModalStatus.textContent = '';

        try {
            const updated = await authPutTrip(t, {
                tripVisibility: nextTripVis,
                budgetVisibility: nextBudgetVis,
            });
            remoteTrips[t.slug] = { ...updated, lastUsedAt: t.lastUsedAt };
            await persistRemote();
            renderAll();
            closeSaveModal();
        } catch (err) {
            saveModalStatus.textContent =
                "Couldn't save: " + (err.message || 'unknown error');
            saveModalStatus.classList.remove('hidden');
            btnSaveVisibility.disabled = false;
            btnSaveVisibility.textContent = 'Save changes';
        }
    }

    /* ────────────── Util ────────────── */

    function updateTotal() {
        const t = currentTripView();
        if (!t) {
            totalPriceEl.textContent = formatCurrency(0);
            return;
        }
        const total = t.flatItems.reduce((sum, item) => {
            if (item.type === 'separator') return sum;
            return sum + ((item.price || 0) * (item.qty || 1));
        }, 0);
        totalPriceEl.textContent = formatCurrency(total);
    }

    function formatCurrency(amount) {
        const t = currentTripView();
        const currency = t ? (t.currency || 'USD') : 'USD';
        const formatters = {
            IDR: (val) => 'Rp ' + val.toLocaleString('id-ID'),
            USD: (val) => '$' + val.toLocaleString('en-US', { minimumFractionDigits: 2 }),
            JPY: (val) => '¥' + val.toLocaleString('ja-JP'),
            EUR: (val) => '€' + val.toLocaleString('de-DE', { minimumFractionDigits: 2 }),
            SGD: (val) => 'S$' + val.toLocaleString('en-SG', { minimumFractionDigits: 2 }),
            MYR: (val) => 'RM ' + val.toLocaleString('en-MY', { minimumFractionDigits: 2 }),
            THB: (val) => '฿' + val.toLocaleString('th-TH'),
            KRW: (val) => '₩' + val.toLocaleString('ko-KR'),
        };
        return formatters[currency] ? formatters[currency](amount) : amount;
    }

    function escapeAttr(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function escapeText(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    /**
     * Defence-in-depth: only emit user URLs as href when they use an allow-listed
     * scheme. Anything else collapses to "#" so a javascript:/data: payload
     * smuggled into an old DB row can't execute when the user clicks the link.
     */
    function makeSafeHref(url) {
        if (!url) return '#';
        const trimmed = String(url).trim();
        if (!trimmed) return '#';
        try {
            const parsed = new URL(trimmed, 'https://maytrip.invalid');
            const scheme = parsed.protocol.toLowerCase();
            if (scheme === 'http:' || scheme === 'https:' || scheme === 'mailto:') {
                return trimmed;
            }
        } catch {}
        return '#';
    }

    function chromeGet(keys) {
        return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
    }
    function chromeSet(obj) {
        return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
    }
});
