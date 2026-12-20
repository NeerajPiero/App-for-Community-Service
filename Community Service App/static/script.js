/* ===========================================================================
   Emerald Community Services - frontend (talks to the Flask API in app.py)
   =========================================================================== */
(function () {
    'use strict';

    const S = {
        user: null, services: [], society: null,
        service: null, preset: null, workers: [], workerId: null, urgency: 'normal',
        map: null, myRequests: [], jobs: [], admin: null,
        ratingReq: null, ratingVal: 5, ratingTags: [],
        payReq: null, payTab: 'upi', billReq: null, reg: {}, demoOtp: null
    };

    // ---------------------------------------------------------------- helpers
    // Where the API lives. Same site as the page when served by Flask; when the page
    // is opened with VS Code Live Server (another port) it talks to Flask on :5000.
    // Override with  ?api=http://127.0.0.1:5001  if you changed the port.
    const API_BASE = (() => {
        const q = new URLSearchParams(location.search).get('api');
        if (q) { try { localStorage.setItem('apiBase', q); } catch (_) {} return q.replace(/\/$/, ''); }
        try { const saved = localStorage.getItem('apiBase'); if (saved) return saved; } catch (_) {}
        if (location.protocol === 'file:') return 'http://127.0.0.1:5000';
        const local = ['localhost', '127.0.0.1'].includes(location.hostname);
        if (local && location.port && location.port !== '5000') return `${location.protocol}//${location.hostname}:5000`;
        return '';
    })();
    const SERVER_HELP = 'Cannot reach the server. Start it first: run  python app.py  in the project folder, then open http://127.0.0.1:5000';

    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const val = (id) => ($(id)?.value || '').trim();
    const fmtTime = (iso) => iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Recently';
    const firstName = (n) => String(n || '').replace(/^(Dr|Mr|Mrs|Ms)\.?\s+/i, '').split(' ')[0];
    const statusLabel = (s) => String(s || '').replace('_', ' ');

    async function api(path, { method = 'GET', body } = {}) {
        let res;
        try {
            res = await fetch(API_BASE + '/api' + path, {
                method,
                credentials: 'include',
                headers: body ? { 'Content-Type': 'application/json' } : undefined,
                body: body ? JSON.stringify(body) : undefined
            });
        } catch (_) {
            const err = new Error(SERVER_HELP);
            err.status = 0;
            throw err;
        }
        let data = {};
        try { data = await res.json(); } catch (_) { /* empty body */ }
        if (!res.ok) {
            const err = new Error(data.error || 'Something went wrong. Please try again.');
            err.status = res.status;
            throw err;
        }
        return data;
    }

    function showToast(message, type = 'info', duration = 4000) {
        const container = $('toastContainer');
        if (!container) return;
        const icons = { success: '✅', emergency: '🚨', warning: '⚠️', info: 'ℹ️' };
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        const icon = document.createElement('span');
        icon.textContent = icons[type] || icons.info;
        const msg = document.createElement('div');
        msg.textContent = message;           // textContent: no HTML injection
        toast.append(icon, ' ', msg);
        container.appendChild(toast);
        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateX(50px)';
            setTimeout(() => toast.remove(), 300);
        }, duration);
    }

    function handleError(e) {
        if (e.status === 401 && S.user) {            // session expired
            S.user = null;
            routeByRole();
            openAuthModal('step-login');
            showToast('Your session expired. Please log in again.', 'warning');
            return;
        }
        showToast(e.message || 'Request failed', 'warning');
    }

    // ------------------------------------------------------- roles & routing
    const roleKey = () => (S.user ? S.user.role : 'guest');
    const ROLE_VIEWS = { 'view-home': ['guest', 'resident'], 'view-emergency-radar': ['guest', 'resident'], 'view-worker': ['worker'], 'view-admin': ['admin'] };

    function applyRoleUI() {
        const r = roleKey();
        const shownRole = r === 'guest' ? 'resident' : r;
        document.querySelectorAll('.role-btn').forEach((btn) => {
            const on = btn.dataset.role === shownRole;
            btn.style.display = on ? '' : 'none';
            btn.classList.toggle('active', on);
        });
        document.querySelectorAll('.nav-tab-btn').forEach((tab) => {
            tab.style.display = (ROLE_VIEWS[tab.dataset.targetView] || []).includes(r) ? '' : 'none';
        });
        document.querySelector('.app-container')?.classList.toggle('admin-mode', r === 'admin');
        const join = $('joinBanner');
        if (join) join.style.display = r === 'guest' ? '' : 'none';
        updateRolePill();
    }

    function updateRolePill() {
        const pill = $('roleUserPill');
        if (!pill) return;
        if (!S.user) {
            pill.innerHTML = '<button class="btn-primary" id="btnPillLogin" style="padding:4px 12px; font-size:11px;">Login / Register</button>';
            $('btnPillLogin').onclick = () => openAuthModal('step-login');
            return;
        }
        const labels = { resident: 'Resident', worker: 'Worker', admin: 'President (Admin)' };
        const extra = S.user.role === 'resident' ? ` (${esc(S.user.flatNo)})` : '';
        pill.innerHTML = `<span>${labels[S.user.role]}: <strong>${esc(S.user.name)}${extra}</strong></span> <button id="btnPillLogout">Log out</button>`;
        $('btnPillLogout').onclick = logout;
    }

    function showView(viewId) {
        document.querySelectorAll('.view-panel').forEach((p) => p.classList.toggle('active', p.id === viewId));
        document.querySelectorAll('.nav-tab-btn').forEach((t) => t.classList.toggle('active', t.dataset.targetView === viewId));
        window.scrollTo(0, 0);
    }

    async function routeByRole() {
        applyRoleUI();
        const r = roleKey();
        try {
            if (r === 'worker') { showView('view-worker'); await renderWorkerPortal(); }
            else if (r === 'admin') { showView('view-admin'); await renderAdmin(); }
            else { showView('view-home'); await renderHomeView(); }
        } catch (e) { handleError(e); }
    }

    function switchRole(role) {
        const allowed = { guest: 'resident', resident: 'resident', worker: 'worker', admin: 'admin' }[roleKey()];
        if (role === allowed) return routeByRole();
        showToast('Please log in with a ' + role + ' account to open that area.', 'warning');
        openAuthModal('step-login');
    }

    // ---------------------------------------------------------- resident home
    async function loadMyRequests() {
        S.myRequests = S.user && S.user.role === 'resident' ? await api('/requests/mine') : [];
    }

    async function renderHomeView() {
        const u = S.user;
        if ($('homeResidentName')) $('homeResidentName').textContent = u ? firstName(u.name) : 'Guest';
        if ($('homeResidentFlat')) $('homeResidentFlat').textContent = u?.flatNo || 'Not logged in';
        renderServicesGrid($('globalSearchInput')?.value || '');
        await loadMyRequests();
        renderRecentBookings();
    }

    function renderServicesGrid(filter = '') {
        const grid = $('servicesGrid');
        if (!grid) return;
        const f = filter.toLowerCase();
        grid.innerHTML = S.services
            .filter((s) => s.name.toLowerCase().includes(f) || s.desc.toLowerCase().includes(f))
            .map((s) => `
                <button class="service-card-btn" onclick="window.AppEngine.openServiceDetail('${esc(s.id)}')">
                    <div class="service-card-icon-box" style="background:${esc(s.color)}15; color:${esc(s.color)};">${s.icon}</div>
                    <div class="service-card-name">${esc(s.shortName)}</div>
                    <div class="service-card-price">From ₹${s.basePrice}</div>
                </button>`).join('');
    }

    function serviceIcon(id) { return S.services.find((s) => s.id === id)?.icon || '🔧'; }

    function renderRecentBookings() {
        const box = $('recentBookingsList');
        if (!box) return;
        const emptyStyle = 'background:white; border:1px dashed var(--border); border-radius:var(--radius-md); padding:24px; text-align:center; color:var(--text-muted); font-size:13px;';
        if (!S.user) {
            box.innerHTML = `<div style="${emptyStyle}">Log in to book a service and track your requests.
                <br><button class="btn-primary" style="margin-top:12px; width:auto; padding:8px 18px;" onclick="window.AppEngine.openAuthModal('step-login')">Login / Register</button></div>`;
            return;
        }
        if (S.myRequests.length === 0) {
            box.innerHTML = `<div style="${emptyStyle}">No service requests yet. Pick a service above to book your first assistance!</div>`;
            return;
        }
        box.innerHTML = S.myRequests.slice(0, 5).map((req) => {
            const needsAction = req.status === 'completed' && (!req.rating || req.invoice.paymentStatus === 'pending');
            return `
                <div class="booking-item-card" onclick="window.AppEngine.handleBookingCardClick('${esc(req.id)}')">
                    <div class="booking-item-icon">${serviceIcon(req.serviceId)}</div>
                    <div class="booking-item-details">
                        <h4>${esc(req.problemTitle || req.serviceName)}</h4>
                        <p>${req.workerId ? 'Worker: ' + esc(req.workerName) : 'Awaiting a professional'} • ${fmtTime(req.createdAt)}</p>
                        ${needsAction ? '<span style="color:var(--primary); font-weight:700; font-size:11px;">👉 Tap to Rate / Pay Invoice</span>' : ''}
                    </div>
                    <div class="booking-item-meta">
                        <span class="status-badge status-${esc(req.status)}">${req.urgency === 'emergency' ? '🚨 SOS' : esc(statusLabel(req.status))}</span>
                        <div style="font-size:12px; font-weight:800; color:var(--text-main); margin-top:4px;">₹${req.invoice.total}</div>
                    </div>
                </div>`;
        }).join('');
    }

    // ---------------------------------------------------------- booking flow
    function openServiceDetail(serviceId) {
        const service = S.services.find((s) => s.id === serviceId);
        if (!service) return;
        S.service = service;
        $('serviceDetailTitle').textContent = service.name;
        $('serviceDetailDesc').textContent = service.desc;
        $('serviceDetailIcon').textContent = service.icon;
        $('problemPresetsList').innerHTML = service.problems.map((p) => `
            <button class="problem-preset-card" onclick="window.AppEngine.selectProblemPreset('${esc(p.id)}')">
                <div class="problem-preset-icon" style="background:${esc(service.color)}15; color:${esc(service.color)};">${service.icon}</div>
                <div class="problem-preset-info">
                    <h3>${esc(p.title)}</h3>
                    <p>${esc(p.desc)}</p>
                    <div class="problem-tags-row">
                        <span class="time-tag">⏱️ ${esc(p.estTime)}</span>
                        <span class="cost-tag">💰 ${esc(p.estCost)}</span>
                    </div>
                </div>
                <span class="problem-card-arrow">➔</span>
            </button>`).join('');
        showView('view-service-detail');
    }

    async function selectProblemPreset(presetId) {
        if (!S.service) return;
        if (roleKey() !== 'resident') {
            showToast('Please log in as a resident to book a service.', 'warning');
            openAuthModal('step-login');
            return;
        }
        S.preset = S.service.problems.find((p) => p.id === presetId) || null;   // 'custom' -> null
        $('problemFormHeading').textContent = S.preset ? S.preset.title : S.service.name;
        $('problemTitleInput').value = S.preset ? S.preset.title : '';
        $('problemMainDescInput').value = '';
        $('formResidentLocationText').innerHTML = `<strong>${esc(S.user.flatNo)}</strong> • ${esc(S.user.address || '')}`;
        setUrgency('normal');
        showView('view-problem-form');
        await renderDomainWorkersList();
    }

    async function renderDomainWorkersList() {
        const box = $('workersSelectionList');
        if (!box || !S.service) return;
        box.innerHTML = '<div style="padding:15px; text-align:center; color:var(--text-muted); font-size:13px;">Loading professionals…</div>';
        try { S.workers = await api('/workers?domain=' + encodeURIComponent(S.service.id)); }
        catch (e) { handleError(e); S.workers = []; }

        if (S.workers.length === 0) {
            S.workerId = null;
            box.innerHTML = '<div style="padding:15px; text-align:center; color:var(--text-muted); font-size:13px;">No professionals are registered in this category yet. Your request will be open to anyone who joins.</div>';
            return;
        }
        S.workerId = S.workers[0].id;
        box.innerHTML = S.workers.map((w) => `
            <div class="worker-select-card ${w.id === S.workerId ? 'selected' : ''}" id="workerCard_${w.id}" onclick="window.AppEngine.pickWorker(${w.id})">
                <div class="worker-card-header">
                    <div class="worker-avatar">${w.avatar}</div>
                    <div class="worker-info-main">
                        <div class="worker-name-row"><h3>${esc(w.name)}</h3><span class="verified-badge" title="Approved by society">✓</span></div>
                        <div class="worker-meta-line">
                            <span>💼 ${w.experience} yrs exp</span>
                            <span class="rating-star-pill">${w.reviewsCount ? '★ ' + w.rating + ' (' + w.reviewsCount + ')' : 'New'}</span>
                            <span style="color:${w.status === 'available' ? 'var(--success)' : 'var(--warning)'}; font-weight:700;">● ${w.status === 'available' ? 'Available Today' : 'Busy'}</span>
                        </div>
                    </div>
                </div>
                <div class="worker-bio">${esc(w.bio)}</div>
                <div class="worker-bottom-stats">
                    <div class="worker-rate">₹${w.hourlyRate}/hr <span style="font-weight:normal; font-size:11px; color:var(--text-muted);">(Est. Labor)</span></div>
                    <div class="worker-distance">📍 ~${w.distanceKm} km away (${w.etaMins}m ETA)</div>
                </div>
            </div>`).join('');
    }

    function pickWorker(id) {
        S.workerId = Number(id);
        document.querySelectorAll('.worker-select-card').forEach((c) => c.classList.remove('selected'));
        $('workerCard_' + id)?.classList.add('selected');
    }

    function setUrgency(u) {
        S.urgency = u;
        document.querySelectorAll('.urgency-btn').forEach((b) => {
            b.classList.remove('selected-normal', 'selected-urgent', 'selected-emergency');
            if (b.dataset.urgency === u) b.classList.add('selected-' + u);
        });
    }

    async function submitServiceBooking() {
        if (!S.user) { openAuthModal('step-login'); return; }
        const title = val('problemTitleInput');
        const desc = val('problemMainDescInput');
        if (!title || !desc) { showToast('Please enter the problem type and describe the problem.', 'warning'); return; }
        try {
            const { request } = await api('/requests', {
                method: 'POST',
                body: {
                    serviceId: S.service.id, problemTitle: title, problemDescription: desc,
                    urgency: S.urgency, preferredSlot: val('problemTimeSlotSelect'), workerId: S.workerId
                }
            });
            showToast(request.workerId ? `Request ${request.id} sent to ${request.workerName}.` : `Request ${request.id} created.`, 'success');
            showView('view-home');
            await renderHomeView();
        } catch (e) { handleError(e); }
    }

    // --------------------------------------------------------- emergency / SOS
    async function openEmergencyRadar() {
        showView('view-emergency-radar');
        await initEmergencyMap();
    }

    async function initEmergencyMap() {
        const mapDiv = $('emergencyMap');
        const callout = $('nearestWorkerCallout');
        if (!mapDiv) return;
        let workers = [];
        try { workers = (await api('/workers')).filter((w) => w.isOnline && w.status === 'available'); }
        catch (e) { handleError(e); }

        const nearest = workers.slice().sort((a, b) => a.distanceKm - b.distanceKm)[0];
        if (callout) {
            callout.innerHTML = nearest ? `
                <div class="nearest-worker-avatar">${nearest.avatar}</div>
                <div class="nearest-worker-info">
                    <h4>${esc(nearest.name)} (${esc(nearest.domainName)})</h4>
                    <p>📍 ${nearest.distanceKm} km away${nearest.phone ? ' • ' + esc(nearest.phone) : ''}</p>
                </div>
                <div class="eta-pill">ETA ~${nearest.etaMins}m</div>` :
                '<div class="nearest-worker-info"><h4>No professional is online right now</h4><p>Please call the gate hotline.</p></div>';
        }

        if (typeof L === 'undefined') {
            mapDiv.innerHTML = '<div style="padding:30px; text-align:center; color:var(--text-muted);">Map could not load (check your internet connection).</div>';
            return;
        }
        const { lat, lng } = S.society.societyLocation;
        if (S.map) { S.map.remove(); S.map = null; }
        const map = L.map('emergencyMap', { zoomControl: false, attributionControl: false }).setView([lat, lng], 16);
        L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', { maxZoom: 19 }).addTo(map);
        S.map = map;

        const homeIcon = L.divIcon({
            className: 'custom-leaflet-resident', iconSize: [34, 34], iconAnchor: [17, 17],
            html: '<div style="position:relative; width:34px; height:34px; display:flex; align-items:center; justify-content:center; background:#4f46e5; border:3px solid white; border-radius:50%; box-shadow:0 0 15px rgba(79,70,229,0.8); color:white; font-size:16px;">🏠<div style="position:absolute; width:60px; height:60px; border-radius:50%; border:2px solid #4f46e5; animation:beaconPulse 1.5s infinite;"></div></div>'
        });
        L.marker([lat, lng], { icon: homeIcon }).addTo(map)
            .bindPopup(`<b>Your Flat: ${esc(S.user?.flatNo || 'Emerald Heights')}</b><br>Emergency Beacon Active`).openPopup();

        workers.forEach((w) => {
            const icon = L.divIcon({
                className: 'custom-leaflet-worker', iconSize: [32, 32], iconAnchor: [16, 16],
                html: `<div style="display:flex; align-items:center; justify-content:center; width:32px; height:32px; background:#0f172a; border:2px solid #10b981; border-radius:50%; font-size:16px; box-shadow:0 2px 8px rgba(0,0,0,0.3);">${w.avatar}</div>`
            });
            L.marker([w.coords.lat, w.coords.lng], { icon }).addTo(map)
                .bindPopup(`<b>${esc(w.name)}</b><br>${esc(w.domainName)} (${w.distanceKm} km, ETA ~${w.etaMins}m)`);
        });
        if (nearest) {
            const line = L.polyline([[lat, lng], [nearest.coords.lat, nearest.coords.lng]],
                { color: '#e11d48', weight: 4, dashArray: '8, 8', opacity: 0.8 }).addTo(map);
            map.fitBounds(line.getBounds(), { padding: [40, 40] });
        }
    }

    async function dispatchInstantEmergencySOS() {
        if (roleKey() !== 'resident') {
            showToast('Please log in as a resident to use SOS.', 'warning');
            openAuthModal('step-login');
            return;
        }
        try {
            const { worker } = await api('/sos', { method: 'POST' });
            showToast(`SOS sent! ${worker.name} is on the way to ${S.user.flatNo}.`, 'emergency', 6000);
            showView('view-home');
            await renderHomeView();
        } catch (e) { handleError(e); }
    }

    // ----------------------------------------------------------- worker portal
    async function renderWorkerPortal() {
        if (roleKey() !== 'worker') return;
        const me = await api('/me');
        S.user = me.user;
        const w = S.user.worker;
        S.jobs = await api('/worker/jobs');

        $('workerHeroAvatar').textContent = w.avatar;
        $('workerHeroName').textContent = S.user.name;
        $('workerHeroDomain').textContent = `${w.domainName} • ${w.experience} yrs exp`;
        $('workerStatRating').textContent = w.reviewsCount ? '★ ' + w.rating : 'New';
        document.querySelector('#workerStatRating + .lbl').textContent = `Rating (${w.reviewsCount} reviews)`;
        $('workerStatJobs').textContent = S.jobs.filter((j) => j.workerId === S.user.id && j.status === 'completed').length;
        $('workerStatEarnings').textContent = `₹${w.hourlyRate}/hr`;
        $('workerOnlineText').textContent = w.isOnline ? 'Online' : 'Offline';
        document.querySelector('.online-toggle-switch')?.classList.toggle('offline', !w.isOnline);

        const banner = $('workerApprovalBanner');
        if (w.approval === 'pending') {
            banner.innerHTML = '<div class="approval-banner pending"><strong>⏳ Application under review.</strong> The society admin must approve you before you appear to residents and can accept jobs.</div>';
        } else if (w.approval === 'rejected') {
            banner.innerHTML = '<div class="approval-banner rejected"><strong>Application not approved.</strong> Please contact the society office for details.</div>';
        } else { banner.innerHTML = ''; }
        renderWorkerJobsList(w);
    }

    function renderWorkerJobsList(w) {
        const box = $('workerJobsList');
        if (!box) return;
        if (w.approval !== 'approved') { box.innerHTML = ''; return; }
        if (S.jobs.length === 0) {
            box.innerHTML = '<div style="background:white; border:1px dashed var(--border); border-radius:var(--radius-md); padding:30px; text-align:center; color:var(--text-muted); font-size:13.5px;">🎉 All caught up! No requests right now. Stay Online to receive new ones.</div>';
            return;
        }
        box.innerHTML = S.jobs.map((job) => {
            const emergency = job.urgency === 'emergency';
            const id = esc(job.id);
            let action = '';
            if (job.status === 'pending') {
                action = `<div class="job-action-buttons">
                    <button class="btn-accept" onclick="window.AppEngine.workerAcceptJob('${id}')">✓ Accept Request</button>
                    <button class="btn-reject" onclick="window.AppEngine.workerRejectJob('${id}')">✕ Reject</button></div>`;
            } else if (job.status === 'accepted') {
                action = `<button class="btn-primary" onclick="window.AppEngine.workerStartJob('${id}')" style="background:#0284c7;">🚀 Mark "On The Way / Start Work"</button>`;
            } else if (job.status === 'in_progress') {
                action = `<button class="btn-primary" onclick="window.AppEngine.workerCompleteJobModal('${id}')" style="background:var(--success);">✅ Work Done & Generate Bill</button>`;
            } else if (job.status === 'completed') {
                action = `<div style="font-size:12.5px; color:var(--success); font-weight:700; background:var(--success-light); padding:8px 12px; border-radius:var(--radius-sm); text-align:center;">✓ Work Completed • Payment: ${esc(job.invoice.paymentStatus.toUpperCase())}</div>`;
            }
            return `
                <div class="worker-job-card ${emergency ? 'is-emergency' : ''}">
                    <div class="job-header">
                        <div class="job-flat-badge">${esc(job.flatNo)}</div>
                        <span class="status-badge status-${esc(job.status)}">${emergency ? '🚨 SOS Urgent' : esc(statusLabel(job.status))}</span>
                    </div>
                    <div class="job-body"><h4>${esc(job.problemTitle)}</h4><p>${esc(job.problemDescription)}</p></div>
                    <div class="job-resident-meta">
                        <div><strong>${esc(job.residentName)}</strong><br><span style="color:var(--text-muted); font-size:11.5px;">📞 ${esc(job.contactNumber)}</span></div>
                        <div style="text-align:right;"><span style="font-size:11px; color:var(--text-muted);">Slot:</span><br><strong>${esc(job.preferredSlot || 'Immediate')}</strong></div>
                    </div>
                    ${action}
                </div>`;
        }).join('');
    }

    async function workerAction(reqId, action, okMsg, body) {
        try {
            await api(`/worker/jobs/${encodeURIComponent(reqId)}/${action}`, { method: 'POST', body });
            if (okMsg) showToast(okMsg, 'success');
            await renderWorkerPortal();
            return true;
        } catch (e) { handleError(e); await renderWorkerPortal().catch(() => {}); return false; }
    }
    const workerAcceptJob = (id) => workerAction(id, 'accept', `Request ${id} accepted.`);
    const workerRejectJob = (id) => workerAction(id, 'reject', 'Request released to other professionals.');
    const workerStartJob = (id) => workerAction(id, 'start', 'Marked as in progress.');

    function workerCompleteJobModal(reqId) {
        const job = S.jobs.find((j) => j.id === reqId);
        if (!job) return;
        S.billReq = reqId;
        $('billLaborCost').value = job.invoice.baseCost || S.user.worker.hourlyRate;
        $('billPartsCost').value = job.invoice.materialsCost || 0;
        $('billPartsDesc').value = '';
        openModal('modalWorkerComplete');
    }

    async function submitWorkerBill() {
        const labor = Number($('billLaborCost').value);
        const parts = Number($('billPartsCost').value || 0);
        if (!Number.isFinite(labor) || labor < 0 || !Number.isFinite(parts) || parts < 0) {
            showToast('Enter valid amounts.', 'warning');
            return;
        }
        const ok = await workerAction(S.billReq, 'complete', 'Bill generated. Waiting for the resident to pay.',
            { labor, parts, partsDesc: val('billPartsDesc') });
        if (ok) closeModal('modalWorkerComplete');
    }

    async function toggleWorkerOnlineStatus() {
        try {
            const { user } = await api('/worker/online', { method: 'POST', body: { isOnline: !S.user.worker.isOnline } });
            S.user = user;
            showToast(user.worker.isOnline ? 'You are online.' : 'You are offline.', 'info');
            await renderWorkerPortal();
        } catch (e) { handleError(e); }
    }

    function openWorkerProfileEditor() {
        const w = S.user?.worker;
        if (!w) return;
        $('workerEditName').value = S.user.name;
        $('workerEditExp').value = w.experience;
        $('workerEditRate').value = w.hourlyRate;
        $('workerEditBio').value = w.bio;
        $('workerEditDomain').value = w.domain;
        openModal('modalWorkerProfile');
    }

    async function saveWorkerProfile() {
        try {
            const { user } = await api('/worker/profile', {
                method: 'PUT',
                body: {
                    name: val('workerEditName'), experience: val('workerEditExp'),
                    hourlyRate: val('workerEditRate'), bio: val('workerEditBio')
                }
            });
            S.user = user;
            closeModal('modalWorkerProfile');
            showToast('Profile updated.', 'success');
            applyRoleUI();
            await renderWorkerPortal();
        } catch (e) { handleError(e); }
    }

    // ------------------------------------------------------------------ admin
    async function renderAdmin() {
        if (roleKey() !== 'admin') return;
        S.admin = await api('/admin/overview');
        const { stats, society } = S.admin;
        $('adminPresidentName').textContent = society.president;
        $('adminVPName').textContent = society.vicePresident;
        $('kpiTotalRequests').textContent = stats.total;
        $('kpiActiveRequests').textContent = stats.active;
        $('kpiCompletedRequests').textContent = stats.completed;
        $('kpiAvgRating').textContent = stats.avgRating ? '★ ' + stats.avgRating : '—';
        $('kpiEmergencyCount').textContent = stats.emergency;
        renderAdminApplications();
        renderAdminLedgerTable();
        renderAdminWorkersDirectory();
    }

    function renderAdminApplications() {
        const box = $('adminApplications');
        const pending = S.admin.workers.filter((w) => w.approval === 'pending');
        if (pending.length === 0) {
            box.innerHTML = '<div style="background:white; border:1px dashed var(--border); border-radius:var(--radius-md); padding:18px; text-align:center; color:var(--text-muted); font-size:13px;">No pending applications.</div>';
            return;
        }
        box.innerHTML = pending.map((w) => `
            <div class="application-card">
                <div style="font-size:28px;">${w.avatar}</div>
                <div class="app-main">
                    <h4>${esc(w.name)} <span class="approval-chip pending">pending</span></h4>
                    <p>${esc(w.domainName)} • ${w.experience} yrs • ₹${w.hourlyRate}/hr • 📞 ${esc(w.phone)}<br>
                    ${esc(w.bio || 'No description provided.')}<br>
                    ${w.certifications.length ? '🎓 ' + esc(w.certifications.join(', ')) : 'No certifications listed'}</p>
                </div>
                <div class="application-actions">
                    <button class="btn-accept" onclick="window.AppEngine.reviewApplication(${w.id}, 'approve')">Approve</button>
                    <button class="btn-reject" onclick="window.AppEngine.reviewApplication(${w.id}, 'reject')">Reject</button>
                </div>
            </div>`).join('');
    }

    async function reviewApplication(id, action) {
        try {
            await api(`/admin/workers/${id}/approval`, { method: 'POST', body: { action } });
            showToast(action === 'approve' ? 'Professional approved.' : 'Application rejected.', 'success');
            await renderAdmin();
        } catch (e) { handleError(e); }
    }

    function renderAdminLedgerTable() {
        const body = $('adminLedgerTableBody');
        if (!body || !S.admin) return;
        const q = val('adminSearchInput').toLowerCase();
        const st = $('adminFilterStatus')?.value || 'all';
        const dm = $('adminFilterDomain')?.value || 'all';
        const rows = S.admin.requests.filter((r) =>
            (`${r.flatNo} ${r.residentName} ${r.workerName} ${r.problemTitle}`.toLowerCase().includes(q)) &&
            (st === 'all' || r.status === st) && (dm === 'all' || r.serviceId === dm));
        if (rows.length === 0) {
            body.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--text-muted);">No records match the current search/filters.</td></tr>';
            return;
        }
        body.innerHTML = rows.map((r) => {
            const paid = r.invoice.paymentStatus === 'paid';
            return `<tr>
                <td style="font-weight:700; color:var(--primary); font-size:12px;">${esc(r.id)}</td>
                <td><span class="table-flat-no">${esc(r.flatNo)}</span><br><span style="font-size:11.5px; color:var(--text-muted);">${esc(r.residentName)}</span></td>
                <td><strong>${esc(r.serviceName)}</strong><br><span style="font-size:11.5px; color:var(--text-muted);">${esc(r.problemTitle)}</span></td>
                <td style="max-width:240px; font-size:12px; color:var(--text-muted); line-height:1.35;">${esc(r.problemDescription)}</td>
                <td>${r.workerId ? `<span class="table-worker-chip">${r.workerAvatar} ${esc(r.workerName)}</span>` : '<span style="color:var(--text-muted); font-style:italic;">Unassigned</span>'}</td>
                <td><span class="status-badge status-${esc(r.status)}">${r.urgency === 'emergency' ? '🚨 SOS' : esc(statusLabel(r.status))}</span></td>
                <td><span style="color:${paid ? 'var(--success)' : 'var(--warning)'}; font-weight:700;">₹${r.invoice.total} ${paid ? 'Paid' : 'Unpaid'}</span><br>
                    <span style="font-size:11px;">${r.rating ? '★ ' + r.rating + '/5' : '<span style="color:var(--text-muted);">Not rated</span>'}</span></td>
            </tr>`;
        }).join('');
    }

    function renderAdminWorkersDirectory() {
        const box = $('adminWorkersDirectory');
        if (!box || !S.admin) return;
        box.innerHTML = S.admin.workers.map((w) => `
            <div style="background:white; border:1px solid var(--border); border-radius:var(--radius-md); padding:14px; display:flex; align-items:center; gap:12px;">
                <div style="font-size:28px; width:46px; height:46px; border-radius:50%; background:var(--bg-subtle); display:flex; align-items:center; justify-content:center; flex-shrink:0;">${w.avatar}</div>
                <div style="flex:1; min-width:0;">
                    <h4 style="font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(w.name)}</h4>
                    <p style="font-size:11.5px; color:var(--text-muted);">${esc(w.domainName)} • ${w.experience} yrs • ${w.reviewsCount ? '★ ' + w.rating : 'No ratings'}</p>
                </div>
                <div style="text-align:right;">
                    <span class="approval-chip ${esc(w.approval)}">${esc(w.approval)}</span>
                    ${w.approval === 'approved' ? `<div style="font-size:11px; font-weight:700; margin-top:4px; color:${w.isOnline ? 'var(--success)' : 'var(--text-muted)'};">● ${w.isOnline ? 'Active' : 'Offline'}</div>` : ''}
                    ${w.approval === 'rejected' ? `<div style="margin-top:4px;"><a href="javascript:void(0)" class="auth-link" style="font-size:11px;" onclick="window.AppEngine.reviewApplication(${w.id}, 'approve')">Approve</a></div>` : ''}
                </div>
            </div>`).join('');
    }

    // --------------------------------------------------- rating, pay, receipt
    function findMine(id) { return S.myRequests.find((r) => r.id === id); }

    function handleBookingCardClick(reqId) {
        const req = findMine(reqId);
        if (!req) return;
        if (req.status === 'completed') {
            if (!req.rating) openRatingModal(reqId);
            else if (req.invoice.paymentStatus === 'pending') openPaymentModal(reqId);
            else openInvoiceReceiptModal(reqId);
        } else {
            showToast(`Request ${req.id} is ${statusLabel(req.status)}. ${req.workerId ? 'Worker: ' + req.workerName : 'Waiting for a professional to accept.'}`, 'info');
        }
    }

    function openRatingModal(reqId) {
        const req = findMine(reqId);
        if (!req) return;
        S.ratingReq = reqId; S.ratingTags = [];
        $('ratingFeedbackText').value = '';
        $('ratingWorkerTarget').innerHTML = `Rating for <strong>${esc(req.workerName)}</strong> (${esc(req.serviceName)})`;
        document.querySelectorAll('.rating-pill-opt').forEach((p) => p.classList.remove('selected'));
        updateStarDisplay(5);
        openModal('modalRating');
    }

    function updateStarDisplay(v) {
        S.ratingVal = v;
        document.querySelectorAll('.star-rating-box span').forEach((s) => s.classList.toggle('active', Number(s.dataset.val) <= v));
    }

    function toggleRatingTag(tag) {
        const i = S.ratingTags.indexOf(tag);
        if (i >= 0) S.ratingTags.splice(i, 1); else S.ratingTags.push(tag);
        document.querySelectorAll('.rating-pill-opt').forEach((p) => p.classList.toggle('selected', S.ratingTags.includes(p.dataset.tag)));
    }

    async function submitResidentRating() {
        try {
            await api(`/requests/${encodeURIComponent(S.ratingReq)}/rate`, {
                method: 'POST', body: { rating: S.ratingVal, tags: S.ratingTags, feedback: val('ratingFeedbackText') }
            });
            closeModal('modalRating');
            showToast('Thanks for your feedback!', 'success');
            await loadMyRequests();
            renderRecentBookings();
            const req = findMine(S.ratingReq);
            if (req && req.invoice.paymentStatus === 'pending') setTimeout(() => openPaymentModal(req.id), 300);
        } catch (e) { handleError(e); }
    }

    function openPaymentModal(reqId) {
        const req = findMine(reqId);
        if (!req) return;
        S.payReq = reqId;
        const inv = req.invoice;
        $('payInvBase').textContent = `₹${inv.baseCost}`;
        $('payInvParts').textContent = `₹${inv.materialsCost} (${inv.materialsDesc || 'None'})`;
        $('payInvSubsidy').textContent = `-₹${Math.abs(inv.societySubsidy)}`;
        $('payInvTax').textContent = `₹${inv.tax}`;
        $('payInvTotal').textContent = `₹${inv.total}`;
        $('btnExecutePayment').textContent = `Pay ₹${inv.total} & Generate Receipt`;
        $('btnExecutePayment').disabled = false;
        switchPaymentTab('upi');
        openModal('modalPayment');
    }

    function switchPaymentTab(tab) {
        S.payTab = tab;
        const panes = { upi: 'payTabContentUPI', card: 'payTabContentCard', net: 'payTabContentNet', cash: 'payTabContentCash' };
        Object.entries(panes).forEach(([k, id]) => { if ($(id)) $(id).style.display = k === tab ? 'block' : 'none'; });
        document.querySelectorAll('.payment-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    }

    async function executePayment() {
        const btn = $('btnExecutePayment');
        btn.disabled = true;
        btn.textContent = 'Processing…';
        try {
            await api(`/requests/${encodeURIComponent(S.payReq)}/pay`, { method: 'POST', body: { method: S.payTab } });
            closeModal('modalPayment');
            showToast('Payment successful.', 'success');
            await loadMyRequests();
            renderRecentBookings();
            openInvoiceReceiptModal(S.payReq);
        } catch (e) { btn.disabled = false; handleError(e); }
    }

    function openInvoiceReceiptModal(reqId) {
        const req = findMine(reqId);
        if (!req) return;
        const i = req.invoice;
        $('invoiceReceiptContent').innerHTML = `
            <div style="text-align:center; margin-bottom:16px;">
                <div style="font-size:32px; color:var(--success);">✅</div>
                <h3 style="font-size:18px;">Emerald Heights Society Receipt</h3>
                <p style="font-size:12px; color:var(--text-muted);">Payment voucher & work summary</p>
            </div>
            <div class="invoice-summary-card">
                <div class="invoice-row"><span>Receipt ID:</span> <strong>${esc(i.transactionId || '-')}</strong></div>
                <div class="invoice-row"><span>Request No:</span> <strong>${esc(req.id)}</strong></div>
                <div class="invoice-row"><span>Resident Flat:</span> <strong>${esc(req.flatNo)}</strong></div>
                <div class="invoice-row"><span>Service:</span> <strong>${esc(req.serviceName)}</strong></div>
                <div class="invoice-row"><span>Attending Worker:</span> <strong>${esc(req.workerName)}</strong></div>
                <div class="invoice-row"><span>Labor Charge:</span> <strong>₹${i.baseCost}</strong></div>
                <div class="invoice-row"><span>Materials & Spares:</span> <strong>₹${i.materialsCost}</strong></div>
                <div class="invoice-row"><span>Society Subsidy:</span> <strong style="color:var(--success);">-₹${Math.abs(i.societySubsidy)}</strong></div>
                <div class="invoice-row"><span>GST / Tax:</span> <strong>₹${i.tax}</strong></div>
                <div class="invoice-row total-row"><span>Total Paid:</span> <strong>₹${i.total}</strong></div>
                <div class="invoice-row" style="margin-top:8px;"><span>Mode:</span> <strong>${esc(i.paymentMethod || '-')}</strong></div>
            </div>
            <button class="btn-secondary" onclick="window.print()" style="width:100%;">🖨️ Print / Download Receipt</button>`;
        openModal('modalInvoiceReceipt');
    }

    // ------------------------------------------------------------------- auth
    function openModal(id) { $(id)?.classList.add('active'); }
    function closeModal(id) { $(id)?.classList.remove('active'); }

    function openAuthModal(step) {
        fillApplyDomains();
        if (S.user) {
            $('accountName').textContent = S.user.name;
            $('accountMeta').textContent = `${S.user.role === 'resident' ? S.user.flatNo : S.user.role} • @${S.user.username}`;
            showAuthStep('step-account');
        } else {
            showAuthStep(step || 'step-login');
        }
        openModal('modalAuth');
    }

    function showAuthStep(id) {
        document.querySelectorAll('.auth-step-panel').forEach((p) => { p.style.display = 'none'; });
        if ($(id)) $(id).style.display = 'block';
    }

    function fillApplyDomains() {
        const sel = $('wapDomain');
        if (sel && sel.options.length === 0) {
            sel.innerHTML = S.services.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
        }
    }

    async function afterLogin(user, message) {
        S.user = user;
        closeModal('modalAuth');
        ['authLoginPassword', 'authNewPassword', 'wapPass'].forEach((id) => { if ($(id)) $(id).value = ''; });
        showToast(message, 'success');
        await routeByRole();
    }

    async function handleReturningLogin() {
        const username = val('authLoginUsername'), password = $('authLoginPassword').value;
        if (!username || !password) { showToast('Enter your username and password.', 'warning'); return; }
        try {
            const { user } = await api('/auth/login', { method: 'POST', body: { username, password } });
            await afterLogin(user, `Welcome back, ${firstName(user.name)}!`);
        } catch (e) { showToast(e.message, 'warning'); }
    }

    function quickLoginDemoUser(username, password) {
        $('authLoginUsername').value = username;
        $('authLoginPassword').value = password;
        handleReturningLogin();
    }

    async function sendOnboardingOtp() {
        const reg = {
            name: val('authRegName'), phone: val('authRegPhone'), email: val('authRegEmail'),
            flatNo: val('authRegFlat'), address: val('authRegAddress')
        };
        if (!reg.name || !reg.phone || !reg.flatNo) { showToast('Name, mobile number and flat number are required.', 'warning'); return; }
        try {
            const res = await api('/auth/otp', { method: 'POST', body: { phone: reg.phone } });
            S.reg = reg;
            S.demoOtp = res.demoOtp || null;
            $('demoOtpBox').style.display = S.demoOtp ? '' : 'none';
            $('demoOtpDisplay').textContent = S.demoOtp || '';
            for (let i = 1; i <= 6; i++) $('otp' + i).value = '';
            showAuthStep('step-otp');
            showToast('Verification code sent.', 'info');
        } catch (e) { showToast(e.message, 'warning'); }
    }

    function fillDemoOtp() {
        if (!S.demoOtp) return;
        S.demoOtp.split('').forEach((d, i) => { $('otp' + (i + 1)).value = d; });
    }

    async function verifyOtpAndProceed() {
        const otp = [1, 2, 3, 4, 5, 6].map((i) => $('otp' + i).value).join('');
        if (otp.length !== 6) { showToast('Enter the 6-digit code.', 'warning'); return; }
        try {
            await api('/auth/verify-otp', { method: 'POST', body: { phone: S.reg.phone, otp } });
            showAuthStep('step-credentials');
        } catch (e) { showToast(e.message, 'warning'); }
    }

    async function finalizeAccountCreation() {
        try {
            const { user } = await api('/auth/register', {
                method: 'POST',
                body: { ...S.reg, username: val('authNewUsername'), password: $('authNewPassword').value }
            });
            S.reg = {};
            await afterLogin(user, `Welcome to Emerald Heights, ${firstName(user.name)}!`);
        } catch (e) { showToast(e.message, 'warning'); }
    }

    async function submitWorkerApplication() {
        const body = {
            name: val('wapName'), phone: val('wapPhone'), email: val('wapEmail'), domain: val('wapDomain'),
            experience: val('wapExp'), hourlyRate: val('wapRate'), bio: val('wapBio'), certifications: val('wapCerts'),
            username: val('wapUser'), password: $('wapPass').value
        };
        if (!body.name || !body.phone || !body.username || !body.password) {
            showToast('Name, mobile, username and password are required.', 'warning');
            return;
        }
        try {
            const { user } = await api('/auth/worker-apply', { method: 'POST', body });
            await afterLogin(user, 'Application submitted! You will be able to take jobs once the admin approves you.');
        } catch (e) { showToast(e.message, 'warning'); }
    }

    async function logout() {
        try { await api('/auth/logout', { method: 'POST' }); } catch (_) { /* ignore */ }
        S.user = null; S.myRequests = []; S.jobs = []; S.admin = null;
        closeModal('modalAuth');
        showToast('Logged out.', 'info');
        await routeByRole();
    }

    // ------------------------------------------------------------------- init
    async function refreshCurrentView() {
        if (document.hidden || document.querySelector('.modal-overlay.active')) return;
        try {
            const active = document.querySelector('.view-panel.active')?.id;
            if (active === 'view-home' && roleKey() === 'resident') { await loadMyRequests(); renderRecentBookings(); }
            else if (active === 'view-worker') await renderWorkerPortal();
            else if (active === 'view-admin') await renderAdmin();
        } catch (_) { /* transient errors are ignored during background refresh */ }
    }

    async function init() {
        try {
            [S.services, S.society] = await Promise.all([api('/services'), api('/society')]);
            S.user = (await api('/me')).user;
            if ($('serverBanner')) $('serverBanner').style.display = 'none';
        } catch (e) {
            if ($('serverBanner')) {
                $('serverBanner').style.display = 'block';
                $('serverBanner').textContent = e.status === 0 ? SERVER_HELP : e.message;
            }
        }
        await routeByRole();

        $('globalSearchInput')?.addEventListener('input', (e) => renderServicesGrid(e.target.value));
        ['adminSearchInput', 'adminFilterStatus', 'adminFilterDomain'].forEach((id) => {
            $(id)?.addEventListener(id === 'adminSearchInput' ? 'input' : 'change', renderAdminLedgerTable);
        });
        ['authLoginUsername', 'authLoginPassword'].forEach((id) =>
            $(id)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') handleReturningLogin(); }));
        for (let i = 1; i <= 6; i++) {
            const box = $('otp' + i);
            box?.addEventListener('input', (e) => { if (e.target.value && i < 6) $('otp' + (i + 1))?.focus(); });
            box?.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && !e.target.value && i > 1) $('otp' + (i - 1))?.focus(); });
        }
        setInterval(refreshCurrentView, 15000);   // pick up changes made by other users
    }

    window.AppEngine = {
        switchRole, showView, openServiceDetail, selectProblemPreset, pickWorker, setUrgency, submitServiceBooking,
        openEmergencyRadar, dispatchInstantEmergencySOS,
        toggleWorkerOnlineStatus, openWorkerProfileEditor, saveWorkerProfile,
        workerAcceptJob, workerRejectJob, workerStartJob, workerCompleteJobModal, submitWorkerBill, renderWorkerPortal,
        reviewApplication,
        handleBookingCardClick, openRatingModal, updateStarDisplay, toggleRatingTag, submitResidentRating,
        openPaymentModal, switchPaymentTab, executePayment, openInvoiceReceiptModal,
        openAuthModal, showAuthStep, sendOnboardingOtp, fillDemoOtp, verifyOtpAndProceed, finalizeAccountCreation,
        handleReturningLogin, quickLoginDemoUser, submitWorkerApplication, logout, openModal, closeModal
    };

    document.addEventListener('DOMContentLoaded', init);
})();
