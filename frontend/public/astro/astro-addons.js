(function () {
    function getCookie(name) {
        const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
        return m ? decodeURIComponent(m[1]) : '';
    }

    async function api(url, opts) {
        const o = Object.assign({ credentials: 'same-origin', headers: {} }, opts || {});
        const method = (o.method || 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD') {
            if (!getCookie('XSRF-TOKEN')) {
                await fetch('/sanctum/csrf-cookie', { credentials: 'same-origin' });
            }
            const csrf = getCookie('XSRF-TOKEN');
            if (csrf) o.headers['X-XSRF-TOKEN'] = csrf;
            if (o.body && typeof o.body === 'string' && !o.headers['Content-Type']) {
                o.headers['Content-Type'] = 'application/json';
            }
        }
        const res = await fetch(url, o);
        if (res.status === 204) return null;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const msg = (data && data.errors && data.errors[0] && data.errors[0].detail) || data.message || 'Request failed';
            throw new Error(msg);
        }
        return data;
    }

    function openModal(title, bodyHtml, onMount) {
        const existing = document.getElementById('astro-modal-wrap');
        if (existing) existing.remove();
        const wrap = document.createElement('div');
        wrap.id = 'astro-modal-wrap';
        wrap.className = 'astro-modal-backdrop';
        wrap.innerHTML =
            '<div class="astro-modal">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">' +
            '<strong style="font-size:16px;">' + title + '</strong>' +
            '<button id="astro-close-btn" class="astro-dock-btn">Close</button>' +
            '</div>' +
            '<div id="astro-modal-body">' + bodyHtml + '</div>' +
            '</div>';
        document.body.appendChild(wrap);
        wrap.querySelector('#astro-close-btn').onclick = () => wrap.remove();
        wrap.onclick = (e) => { if (e.target === wrap) wrap.remove(); };
        if (onMount) onMount(wrap.querySelector('#astro-modal-body'), () => wrap.remove());
    }

    function getServerId() {
        const m = window.location.pathname.match(/^\/server\/([^/]+)/);
        return m ? m[1] : null;
    }

    function renderAuthAddon() {
        if (!window.location.pathname.startsWith('/auth')) return;
        if (document.getElementById('astro-register-btn')) return;
        const btn = document.createElement('button');
        btn.id = 'astro-register-btn';
        btn.type = 'button';
        btn.className = 'astro-dock-btn';
        btn.textContent = 'First-Time Register';
        btn.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:9999;background:#2563eb;border-color:#60a5fa;padding:10px 16px;font-size:13px;';
        btn.onclick = () => {
            openModal(
                'Astro Cloud — First-Time Register',
                '<form id="astro-reg-form">' +
                '<input class="astro-input" name="first_name" placeholder="First Name" required>' +
                '<input class="astro-input" name="last_name" placeholder="Last Name" required>' +
                '<input class="astro-input" name="username" placeholder="Username" required>' +
                '<input class="astro-input" type="email" name="email" placeholder="Email" required>' +
                '<input class="astro-input" type="password" name="password" placeholder="Password (min 8 chars)" minlength="8" required>' +
                '<button type="submit" class="astro-dock-btn" style="width:100%;background:#2563eb;padding:10px;">Register Account</button>' +
                '<div id="astro-reg-msg" style="margin-top:10px;font-size:12.5px;"></div>' +
                '</form>',
                (body) => {
                    body.querySelector('#astro-reg-form').onsubmit = async (e) => {
                        e.preventDefault();
                        const fd = new FormData(e.target);
                        const msg = body.querySelector('#astro-reg-msg');
                        try {
                            const r = await api('/auth/register', {
                                method: 'POST',
                                body: JSON.stringify(Object.fromEntries(fd.entries())),
                            });
                            msg.style.color = '#34d399';
                            msg.textContent = (r && r.data && r.data.message) || 'Registered! Wait for Admin approval.';
                        } catch (err) {
                            msg.style.color = '#f87171';
                            msg.textContent = err.message;
                        }
                    };
                }
            );
        };
        document.body.appendChild(btn);
    }

    function renderServerDock() {
        const serverId = getServerId();
        let dock = document.getElementById('astro-dock');
        if (!serverId) {
            if (dock) dock.remove();
            return;
        }
        if (dock && dock.dataset.serverId === serverId) return;
        if (dock) dock.remove();

        dock = document.createElement('div');
        dock.id = 'astro-dock';
        dock.dataset.serverId = serverId;
        dock.innerHTML =
            '<button class="astro-dock-btn" data-act="players">Players</button>' +
            '<button class="astro-dock-btn" data-act="software">Software &amp; Version</button>' +
            '<button class="astro-dock-btn" data-act="plugins">Plugin Loader</button>' +
            '<button class="astro-dock-btn" data-act="minekube">Minekube IP</button>';
        document.body.appendChild(dock);

        dock.querySelector('[data-act="players"]').onclick = async () => {
            const snap = await api('/api/client/servers/' + serverId + '/players');
            const onlineHtml = (snap.online || []).length
                ? snap.online.map((p) => '<div class="astro-row" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid #1f2937;"><span>' + p.name + '</span><div class="astro-row"><button class="astro-dock-btn" data-op="' + p.name + '">OP</button><button class="astro-dock-btn" data-kick="' + p.name + '">Kick</button><button class="astro-dock-btn" data-ban="' + p.name + '">Ban</button></div></div>').join('')
                : '<div style="color:#9ca3af;font-size:13px;">No players online.</div>';
            openModal('Player Manager (' + (snap.online || []).length + '/' + (snap.maxPlayers || 20) + ')',
                '<div class="astro-row" style="margin-bottom:10px;"><input id="ap-name" class="astro-input" style="margin:0;flex:1;" placeholder="Player name"><button id="ap-op" class="astro-dock-btn">OP</button><button id="ap-wl" class="astro-dock-btn">Whitelist+</button><button id="ap-ban" class="astro-dock-btn">Ban</button></div>' +
                '<div id="ap-list">' + onlineHtml + '</div><div id="ap-msg" style="margin-top:8px;font-size:12px;color:#34d399;"></div>',
                (body) => {
                    const run = async (action, player) => {
                        const r = await api('/api/client/servers/' + serverId + '/players/action', {
                            method: 'POST',
                            body: JSON.stringify({ action, player }),
                        });
                        body.querySelector('#ap-msg').textContent = r.summary || 'Done';
                    };
                    body.querySelector('#ap-op').onclick = () => run('op', body.querySelector('#ap-name').value);
                    body.querySelector('#ap-wl').onclick = () => run('whitelist_add', body.querySelector('#ap-name').value);
                    body.querySelector('#ap-ban').onclick = () => run('ban', body.querySelector('#ap-name').value);
                    body.querySelectorAll('[data-op]').forEach((b) => (b.onclick = () => run('op', b.dataset.op)));
                    body.querySelectorAll('[data-kick]').forEach((b) => (b.onclick = () => run('kick', b.dataset.kick)));
                    body.querySelectorAll('[data-ban]').forEach((b) => (b.onclick = () => run('ban', b.dataset.ban)));
                }
            );
        };

        dock.querySelector('[data-act="software"]').onclick = async () => {
            const info = await api('/api/client/servers/' + serverId + '/software');
            const opts = (info.softwares || []).map((s) => '<option value="' + s.id + '"' + (s.id === info.currentSoftware ? ' selected' : '') + '>' + s.name + '</option>').join('');
            openModal('Software & Version Changer',
                '<label style="font-size:12px;">Software</label><select id="as-sw" class="astro-input">' + opts + '</select>' +
                '<label style="font-size:12px;">Minecraft Version</label><input id="as-ver" class="astro-input" value="' + (info.currentVersion || 'latest') + '">' +
                '<button id="as-go" class="astro-dock-btn" style="background:#2563eb;width:100%;padding:10px;">Install Selected Software &amp; Version</button>' +
                '<div id="as-msg" style="margin-top:8px;font-size:12px;"></div>',
                (body) => {
                    body.querySelector('#as-go').onclick = async () => {
                        const msg = body.querySelector('#as-msg');
                        msg.textContent = 'Installing...';
                        try {
                            const r = await api('/api/client/servers/' + serverId + '/software', {
                                method: 'POST',
                                body: JSON.stringify({
                                    software: body.querySelector('#as-sw').value,
                                    mcVersion: body.querySelector('#as-ver').value || 'latest',
                                }),
                            });
                            msg.style.color = '#34d399';
                            msg.textContent = 'Installed ' + r.software + ' (' + r.installedMcVersion + ')!';
                        } catch (err) {
                            msg.style.color = '#f87171';
                            msg.textContent = err.message;
                        }
                    };
                }
            );
        };

        dock.querySelector('[data-act="plugins"]').onclick = () => {
            openModal('Modrinth Plugin / Mod Loader',
                '<div class="astro-row" style="margin-bottom:10px;"><input id="apl-q" class="astro-input" style="margin:0;flex:1;" placeholder="Search plugins/mods..."><button id="apl-s" class="astro-dock-btn">Search</button></div>' +
                '<div id="apl-res" style="display:grid;gap:8px;"></div>',
                (body) => {
                    const search = async () => {
                        const q = body.querySelector('#apl-q').value;
                        const r = await api('/api/client/servers/' + serverId + '/plugins/search?q=' + encodeURIComponent(q));
                        const box = body.querySelector('#apl-res');
                        box.innerHTML = (r.hits || []).slice(0, 10).map((h) =>
                            '<div class="astro-row" style="justify-content:space-between;background:#1f2937;padding:8px 10px;border-radius:8px;">' +
                            '<div><strong>' + h.title + '</strong><div style="font-size:11px;color:#9ca3af;">' + h.author + '</div></div>' +
                            '<button class="astro-dock-btn" data-pid="' + h.project_id + '">Install</button></div>'
                        ).join('');
                        box.querySelectorAll('[data-pid]').forEach((b) => {
                            b.onclick = async () => {
                                b.textContent = '...';
                                await api('/api/client/servers/' + serverId + '/plugins/install', {
                                    method: 'POST',
                                    body: JSON.stringify({ projectId: b.dataset.pid }),
                                });
                                b.textContent = 'Installed!';
                            };
                        });
                    };
                    body.querySelector('#apl-s').onclick = search;
                    void search();
                }
            );
        };

        dock.querySelector('[data-act="minekube"]').onclick = async () => {
            const mk = await api('/api/client/servers/' + serverId + '/minekube');
            openModal('Minekube Connect (Public IP)',
                (mk.endpoint ? '<div style="background:#1f2937;padding:10px;border-radius:8px;margin-bottom:10px;" class="astro-row"><span style="flex:1;color:#60a5fa;font-weight:700;">' + mk.endpoint + '</span><button id="amk-copy" class="astro-dock-btn">Copy IP</button></div>' : '') +
                '<input id="amk-name" class="astro-input" placeholder="Custom name (optional, e.g. my-smp)" value="' + (mk.customName || '') + '">' +
                '<button id="amk-inst" class="astro-dock-btn" style="background:#2563eb;width:100%;padding:10px;">' + (mk.installed ? 'Update Minekube Connect' : 'Install Minekube Connect') + '</button>' +
                '<div id="amk-msg" style="margin-top:8px;font-size:12px;"></div>',
                (body) => {
                    const cp = body.querySelector('#amk-copy');
                    if (cp) cp.onclick = () => { navigator.clipboard.writeText(mk.endpoint); cp.textContent = 'Copied!'; };
                    body.querySelector('#amk-inst').onclick = async () => {
                        const r = await api('/api/client/servers/' + serverId + '/minekube', {
                            method: 'POST',
                            body: JSON.stringify({ customEndpoint: body.querySelector('#amk-name').value }),
                        });
                        body.querySelector('#amk-msg').style.color = '#34d399';
                        body.querySelector('#amk-msg').textContent = 'Installed ' + r.jarFile + '! Restart server to connect.';
                    };
                }
            );
        };
    }

    setInterval(() => {
        renderAuthAddon();
        renderServerDock();
    }, 800);
})();
