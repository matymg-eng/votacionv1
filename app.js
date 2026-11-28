'use strict';
(function () {
  /* =========================================================
   * Utilidades
   * ========================================================= */
  const $ = (sel, root = document) => root.querySelector(sel);
  const app = $('#app');
  const modalRoot = $('#modal-root');
  const LETTERS = ['A', 'B', 'C', 'D'];
  const ROLE_LABEL = { admin: 'Administrador', creador: 'Crea preguntas', votante: 'Votante' };
  const STATUS_LABEL = { borrador: 'Borrador', abierta: 'Votación abierta', cerrada: 'Votación cerrada' };
  const LOGO = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#1e3a8a"/><rect x="14" y="34" width="8" height="16" rx="2" fill="#fff"/><rect x="28" y="22" width="8" height="28" rx="2" fill="#fbbf24"/><rect x="42" y="28" width="8" height="22" rx="2" fill="#fff"/></svg>';
  const LOGO_LIGHT = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="rgba(255,255,255,.16)"/><rect x="14" y="34" width="8" height="16" rx="2" fill="#fff"/><rect x="28" y="22" width="8" height="28" rx="2" fill="#fbbf24"/><rect x="42" y="28" width="8" height="22" rx="2" fill="#fff"/></svg>';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pct(n, total) {
    return total ? Math.round((n / total) * 100) : 0;
  }

  async function api(method, url, body) {
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined || method !== 'GET') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body || {});
    }
    let res;
    try {
      res = await fetch(url, opts);
    } catch {
      throw new Error('Sin conexión con el servidor. Revisa tu internet.');
    }
    let data = {};
    try { data = await res.json(); } catch { /* vacío */ }
    if (res.status === 401 && url !== '/api/login' && url !== '/api/setup') {
      handleLoggedOut();
    }
    if (!res.ok) throw new Error(data.error || 'Ocurrió un error.');
    return data;
  }

  let toastTimer;
  function toast(msg, isError) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'show' + (isError ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = ''), isError ? 4500 : 2500);
  }

  function openModal(html, { wide = false, onClose } = {}) {
    modalRoot.innerHTML = `<div class="modal-backdrop"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
    const backdrop = modalRoot.firstElementChild;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    modalRoot._onClose = onClose;
    const first = backdrop.querySelector('input, select, textarea, button');
    if (first) setTimeout(() => first.focus(), 30);
    return backdrop.firstElementChild;
  }
  function closeModal() {
    const cb = modalRoot._onClose;
    modalRoot.innerHTML = '';
    modalRoot._onClose = null;
    if (cb) cb();
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (modalRoot.innerHTML) closeModal();
      else if (ui.projecting) closeProjector();
    }
  });

  function downloadCsv(filename, rows) {
    const csv = rows
      .map((r) => r.map((c) => {
        const s = String(c == null ? '' : c);
        return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(';'))
      .join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  /* =========================================================
   * Estado
   * ========================================================= */
  const ui = {
    me: null,
    state: null,
    users: null,
    tab: 'preguntas',
    expanded: new Set(),
    nvOpen: new Set(),
    projecting: null,
    userFilter: '',
    kicked: false,
  };

  /* =========================================================
   * Tiempo real
   * ========================================================= */
  let es = null;
  let refreshing = false;
  let refreshAgain = false;
  let pollTimer = null;

  function connectEvents() {
    disconnectEvents();
    es = new EventSource('/api/events');
    es.addEventListener('open', () => setConn(true));
    es.addEventListener('update', () => refresh());
    es.addEventListener('logout', () => {
      ui.kicked = true;
      handleLoggedOut();
    });
    es.addEventListener('error', () => {
      setConn(false);
      // Si la sesión dejó de ser válida, el navegador deja de reintentar
      if (es && es.readyState === EventSource.CLOSED) {
        setTimeout(() => { if (ui.me) refresh().then(() => ui.me && connectEvents()); }, 3000);
      }
    });
    clearInterval(pollTimer);
    pollTimer = setInterval(() => refresh(), 30000); // respaldo
  }
  function disconnectEvents() {
    if (es) { es.close(); es = null; }
    clearInterval(pollTimer);
  }
  function setConn(on) {
    const el = $('.conn');
    if (el) {
      el.classList.toggle('on', on);
      el.title = on ? 'Conectado en tiempo real' : 'Reconectando…';
    }
  }

  async function refresh() {
    if (!ui.me) return;
    if (refreshing) { refreshAgain = true; return; }
    refreshing = true;
    try {
      ui.state = await api('GET', '/api/state');
      if (ui.state.me.role !== ui.me.role) {
        ui.me = ui.state.me;
        renderShell();
      }
      ui.me = ui.state.me;
      if (ui.me.role === 'admin' && ui.tab === 'usuarios') await loadUsers();
      renderMain();
    } catch (e) {
      /* Se reintenta en el próximo aviso */
    } finally {
      refreshing = false;
      if (refreshAgain) { refreshAgain = false; refresh(); }
    }
  }

  function handleLoggedOut() {
    if (!ui.me) return;
    ui.me = null;
    ui.state = null;
    ui.users = null;
    ui.projecting = null;
    disconnectEvents();
    closeModal();
    renderLogin(ui.kicked ? 'Tu sesión se abrió en otro dispositivo o fue cerrada por el administrador.' : 'Tu sesión terminó. Vuelve a ingresar.');
    ui.kicked = false;
  }

  /* =========================================================
   * Inicio
   * ========================================================= */
  async function boot() {
    try {
      const st = await fetch('/api/state', { credentials: 'same-origin' });
      if (st.ok) {
        ui.state = await st.json();
        ui.me = ui.state.me;
        startSession();
        return;
      }
      const setup = await api('GET', '/api/setup-status');
      if (setup.needsSetup) renderSetup();
      else renderLogin();
    } catch {
      app.innerHTML = `<div class="center-screen"><div class="card login-card"><div class="error-msg">No se pudo conectar con el servidor.</div><button class="btn block" id="retry">Reintentar</button></div></div>`;
      $('#retry').onclick = boot;
    }
  }

  function startSession() {
    ui.tab = 'preguntas';
    renderShell();
    renderMain();
    connectEvents();
  }

  /* =========================================================
   * Pantallas de acceso
   * ========================================================= */
  function renderLogin(message) {
    document.title = 'Ingresar · Votación';
    app.innerHTML = `
      <div class="center-screen">
        <form class="card login-card" id="login-form" autocomplete="on">
          <div class="logo">${LOGO}</div>
          <h1>Votación</h1>
          <p class="sub">Ingresa con el usuario y la contraseña de tu dispositivo</p>
          ${message ? `<div class="info-msg">${esc(message)}</div>` : ''}
          <div id="login-error"></div>
          <label class="field"><span>Usuario</span>
            <input type="text" name="username" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username" required></label>
          <label class="field"><span>Contraseña</span>
            <input type="password" name="password" autocomplete="current-password" required></label>
          <button class="btn block" type="submit">Ingresar</button>
        </form>
      </div>`;
    const form = $('#login-form');
    form.username.focus();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      btn.textContent = 'Ingresando…';
      try {
        const r = await api('POST', '/api/login', { username: form.username.value, password: form.password.value });
        ui.me = r.me;
        ui.state = await api('GET', '/api/state');
        startSession();
      } catch (err) {
        $('#login-error').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
        btn.disabled = false;
        btn.textContent = 'Ingresar';
        form.password.select();
      }
    };
  }

  function renderSetup() {
    document.title = 'Configuración inicial · Votación';
    app.innerHTML = `
      <div class="center-screen">
        <form class="card login-card" id="setup-form">
          <div class="logo">${LOGO}</div>
          <h1>Bienvenido</h1>
          <p class="sub">Crea la cuenta de administrador. Con ella crearás los usuarios de todos los dispositivos.</p>
          <div id="setup-error"></div>
          <label class="field"><span>Tu nombre</span><input type="text" name="name" required maxlength="80"></label>
          <label class="field"><span>Usuario <span class="hint">(ej.: admin)</span></span>
            <input type="text" name="username" value="admin" autocapitalize="none" spellcheck="false" required></label>
          <label class="field"><span>Contraseña <span class="hint">(mínimo 8 caracteres)</span></span>
            <input type="password" name="password" minlength="8" autocomplete="new-password" required></label>
          <label class="field"><span>Repite la contraseña</span>
            <input type="password" name="password2" minlength="8" autocomplete="new-password" required></label>
          <button class="btn block" type="submit">Crear administrador</button>
        </form>
      </div>`;
    const form = $('#setup-form');
    form.name.focus();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (form.password.value !== form.password2.value) {
        $('#setup-error').innerHTML = '<div class="error-msg">Las contraseñas no coinciden.</div>';
        return;
      }
      try {
        const r = await api('POST', '/api/setup', { name: form.name.value, username: form.username.value, password: form.password.value });
        ui.me = r.me;
        ui.state = await api('GET', '/api/state');
        startSession();
        toast('Administrador creado. Ahora crea los usuarios en la pestaña Usuarios.');
      } catch (err) {
        $('#setup-error').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    };
  }

  /* =========================================================
   * Estructura principal
   * ========================================================= */
  function renderShell() {
    const me = ui.me;
    document.title = 'Votación';
    const isStaff = me.role !== 'votante';
    app.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <div class="brand">${LOGO_LIGHT}<span class="brand-name">Votación</span></div>
          <span class="conn" title="Conectando…"></span>
          <div class="spacer"></div>
          <div class="who"><b>${esc(me.name)}</b><span>${esc(ROLE_LABEL[me.role])}</span></div>
          <button class="menu-btn" id="account-btn" aria-label="Mi cuenta">Cuenta</button>
        </div>
      </header>
      <main class="container ${isStaff ? '' : 'narrow'}">
        ${me.role === 'admin' ? `
          <nav class="tabs">
            <button class="tab" data-tab="preguntas">Preguntas</button>
            <button class="tab" data-tab="usuarios">Usuarios</button>
          </nav>` : ''}
        <div id="main"></div>
      </main>
      <div id="projector-root"></div>`;
    $('#account-btn').onclick = openAccount;
    app.querySelectorAll('.tab').forEach((t) => {
      t.onclick = async () => {
        ui.tab = t.dataset.tab;
        renderMain(true);
        if (ui.tab === 'usuarios') { await loadUsers(); renderMain(); }
      };
    });
  }

  function renderMain(force) {
    if (!ui.me || !ui.state) return;
    app.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === ui.tab));
    const main = $('#main');
    if (!main) return;
    if (ui.me.role === 'votante') renderVoter(main);
    else if (ui.me.role === 'admin' && ui.tab === 'usuarios') renderUsers(main, force);
    else renderStaff(main, force);
    if (ui.projecting) renderProjector();
  }

  function openAccount() {
    const m = openModal(`
      <h2>Mi cuenta</h2>
      <p style="margin:0 0 14px;color:var(--muted)">Usuario: <b class="mono">${esc(ui.me.username)}</b> · ${esc(ROLE_LABEL[ui.me.role])}</p>
      <form id="pw-form">
        <div id="pw-error"></div>
        <label class="field"><span>Contraseña actual</span><input type="password" name="current" autocomplete="current-password" required></label>
        <label class="field"><span>Nueva contraseña <span class="hint">(mínimo 6 caracteres)</span></span><input type="password" name="next" minlength="6" autocomplete="new-password" required></label>
        <div class="modal-actions" style="justify-content:space-between">
          <button type="button" class="btn danger" id="logout-btn">Cerrar sesión</button>
          <div class="row">
            <button type="button" class="btn secondary" data-close>Cancelar</button>
            <button type="submit" class="btn">Cambiar contraseña</button>
          </div>
        </div>
      </form>`);
    m.querySelector('[data-close]').onclick = closeModal;
    m.querySelector('#logout-btn').onclick = async () => {
      try { await api('POST', '/api/logout'); } catch { /* ignorar */ }
      ui.me = null;
      disconnectEvents();
      closeModal();
      renderLogin();
    };
    const f = m.querySelector('#pw-form');
    f.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/me/password', { current: f.current.value, next: f.next.value });
        closeModal();
        toast('Contraseña actualizada');
      } catch (err) {
        m.querySelector('#pw-error').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    };
  }

  /* =========================================================
   * Vista votante
   * ========================================================= */
  const pendingVotes = new Set();

  function renderVoter(main) {
    const qs = ui.state.questions;
    const open = qs.filter((q) => q.status === 'abierta');
    const resultsOnly = qs.filter((q) => q.status !== 'abierta' && q.showResults);
    if (!qs.length) {
      main.innerHTML = `
        <div class="card waiting">
          <div class="pulse"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></div>
          <h2>Esperando la próxima pregunta</h2>
          <p style="margin:0">La pregunta aparecerá aquí automáticamente. No necesitas recargar la página.</p>
        </div>`;
      return;
    }
    main.innerHTML = [...open, ...resultsOnly].map(voterCard).join('');
    main.querySelectorAll('.vote-btn').forEach((b) => {
      b.onclick = () => castVote(b.dataset.q, Number(b.dataset.opt), b);
    });
  }

  function voterCard(q) {
    const voted = q.myVote !== null;
    let body = '';
    if (q.status === 'abierta' && !voted) {
      body = `<div class="vote-options">${q.options.map((o, i) => `
        <button class="vote-btn" data-q="${esc(q.id)}" data-opt="${i}" ${pendingVotes.has(q.id) ? 'disabled' : ''}>
          <span class="letter o${i}">${LETTERS[i]}</span><span>${esc(o)}</span>
        </button>`).join('')}</div>`;
    } else if (voted) {
      body = `<div class="voted-banner"><span class="letter o${q.myVote}">${LETTERS[q.myVote]}</span>
        <span>Tu voto: ${esc(q.options[q.myVote])}</span></div>`;
    } else {
      body = `<p class="participation">No votaste en esta pregunta.</p>`;
    }
    let results = '';
    if (q.showResults && q.counts) {
      results = `<h3 style="font-size:15px;margin-top:18px;color:var(--muted)">Resultados</h3>${barsHtml(q)}
        <p class="participation"><b>${q.total}</b> ${q.total === 1 ? 'voto' : 'votos'} en total</p>`;
    } else if (voted && q.status === 'abierta') {
      results = `<p class="participation">Los resultados se mostrarán cuando quien hizo la pregunta los publique.</p>`;
    }
    return `
      <article class="card vote-card">
        <div class="q-meta" style="margin:0 0 8px">
          <span class="chip ${q.status}">${STATUS_LABEL[q.status]}</span>
          <span>Pregunta de ${esc(q.creatorName)}</span>
        </div>
        <div class="q-text">${esc(q.text)}</div>
        ${body}
        ${results}
      </article>`;
  }

  async function castVote(qid, opt, btn) {
    const q = ui.state.questions.find((x) => x.id === qid);
    if (!q || pendingVotes.has(qid)) return;
    const ok = window.confirm(`¿Confirmas tu voto?\n\n${LETTERS[opt]}. ${q.options[opt]}\n\nNo podrás cambiarlo después.`);
    if (!ok) return;
    pendingVotes.add(qid);
    btn.classList.add('selected');
    btn.closest('.vote-options').querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      await api('POST', `/api/questions/${encodeURIComponent(qid)}/vote`, { option: opt });
      q.myVote = opt;
      toast('¡Voto registrado!');
    } catch (err) {
      toast(err.message, true);
    } finally {
      pendingVotes.delete(qid);
      await refresh();
    }
  }

  function barsHtml(q, big) {
    const total = q.total || 0;
    if (big) {
      return `<div class="p-bars">${q.options.map((o, i) => `
        <div>
          <div class="p-label"><span style="display:flex;align-items:center;min-width:0"><span class="letter o${i}">${LETTERS[i]}</span><span>${esc(o)}</span></span>
          <b>${pct(q.counts[i], total)}% <span style="opacity:.6;font-weight:500">(${q.counts[i]})</span></b></div>
          <div class="p-track"><div class="p-fill o${i}" style="width:${pct(q.counts[i], total)}%"></div></div>
        </div>`).join('')}</div>`;
    }
    return `<div class="bars">${q.options.map((o, i) => `
      <div class="bar-row">
        <div class="bar-label"><span><span class="letter o${i}">${LETTERS[i]}</span>${esc(o)}</span>
        <b>${q.counts[i]} · ${pct(q.counts[i], total)}%</b></div>
        <div class="bar-track"><div class="bar-fill o${i}" style="width:${pct(q.counts[i], total)}%"></div></div>
      </div>`).join('')}</div>`;
  }

  /* =========================================================
   * Vista de quien crea preguntas (y administrador)
   * ========================================================= */
  function renderStaff(main, force) {
    if (force || !$('#q-form', main)) {
      main.innerHTML = `
        <div class="stats" id="staff-stats"></div>
        <div class="card">
          <h2>Nueva pregunta</h2>
          <form id="q-form">
            <div id="q-error"></div>
            <label class="field"><span>Pregunta</span>
              <textarea name="text" maxlength="300" rows="2" placeholder="Escribe la pregunta" required></textarea></label>
            <div class="field"><span style="display:block;font-size:14px;font-weight:600;margin-bottom:5px">Alternativas <span class="hint">(entre 2 y 4)</span></span>
              <div class="option-inputs" id="opt-inputs"></div>
              <button type="button" class="btn secondary small" id="add-opt">+ Agregar alternativa</button>
            </div>
            <div class="row" style="justify-content:space-between;margin-top:6px">
              <label class="check"><input type="checkbox" name="openNow" checked> Abrir la votación de inmediato</label>
              <button type="submit" class="btn">Crear pregunta</button>
            </div>
          </form>
        </div>
        <div class="section-title"><h2>${ui.me.role === 'admin' ? 'Todas las preguntas' : 'Mis preguntas'}</h2></div>
        <div id="q-list"></div>`;
      setupQuestionForm();
    }
    const s = ui.state;
    const open = s.questions.filter((q) => q.status === 'abierta').length;
    $('#staff-stats').innerHTML = `
      <div class="stat"><div class="n">${s.voterCount}</div><div class="l">Votantes registrados</div></div>
      <div class="stat"><div class="n">${s.onlineVoters}</div><div class="l">Votantes conectados</div></div>
      <div class="stat"><div class="n">${s.questions.length}</div><div class="l">Preguntas</div></div>
      <div class="stat"><div class="n">${open}</div><div class="l">Votaciones abiertas</div></div>`;
    renderQuestionList();
  }

  function setupQuestionForm() {
    const form = $('#q-form');
    const wrap = $('#opt-inputs');
    const addBtn = $('#add-opt');
    function addOption(value = '') {
      const n = wrap.children.length;
      if (n >= 4) return;
      const div = document.createElement('div');
      div.className = 'option-input';
      div.innerHTML = `<span class="letter o${n}">${LETTERS[n]}</span><input type="text" maxlength="120" placeholder="Alternativa ${LETTERS[n]}" value="${esc(value)}"><button type="button" class="btn ghost small" aria-label="Quitar alternativa">✕</button>`;
      div.querySelector('button').onclick = () => {
        if (wrap.children.length <= 2) return;
        div.remove();
        relabel();
      };
      wrap.appendChild(div);
      relabel();
    }
    function relabel() {
      [...wrap.children].forEach((d, i) => {
        const l = d.querySelector('.letter');
        l.className = `letter o${i}`;
        l.textContent = LETTERS[i];
        d.querySelector('input').placeholder = `Alternativa ${LETTERS[i]}`;
        d.querySelector('button').style.visibility = wrap.children.length > 2 ? 'visible' : 'hidden';
      });
      addBtn.style.display = wrap.children.length >= 4 ? 'none' : '';
    }
    addOption();
    addOption();
    addBtn.onclick = () => {
      addOption();
      wrap.lastElementChild.querySelector('input').focus();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const options = [...wrap.querySelectorAll('input')].map((i) => i.value.trim());
      const err = $('#q-error');
      err.innerHTML = '';
      if (options.some((o) => !o)) {
        err.innerHTML = '<div class="error-msg">Completa todas las alternativas o quita las que estén vacías.</div>';
        return;
      }
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        await api('POST', '/api/questions', { text: form.text.value, options, openNow: form.openNow.checked });
        form.text.value = '';
        wrap.innerHTML = '';
        addOption();
        addOption();
        toast(form.openNow.checked ? 'Pregunta creada y votación abierta' : 'Pregunta guardada como borrador');
        await refresh();
      } catch (e2) {
        err.innerHTML = `<div class="error-msg">${esc(e2.message)}</div>`;
      } finally {
        btn.disabled = false;
      }
    };
  }

  function renderQuestionList() {
    const list = $('#q-list');
    const qs = ui.state.questions;
    if (!qs.length) {
      list.innerHTML = `<div class="card" style="color:var(--muted);text-align:center">Todavía no hay preguntas. Crea la primera arriba.</div>`;
      return;
    }
    list.innerHTML = qs.map(staffCard).join('');
    list.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => questionAction(b.dataset.id, b.dataset.act);
    });
    list.querySelectorAll('details[data-nv]').forEach((d) => {
      d.addEventListener('toggle', () => {
        if (d.open) ui.nvOpen.add(d.dataset.nv);
        else ui.nvOpen.delete(d.dataset.nv);
      });
    });
  }

  function staffCard(q) {
    const s = ui.state;
    const voters = s.voterCount;
    const expanded = ui.expanded.has(q.id);
    const btn = (act, label, cls = 'secondary') =>
      `<button class="btn small ${cls}" data-id="${esc(q.id)}" data-act="${act}">${label}</button>`;
    const actions = [];
    if (q.status === 'borrador') actions.push(btn('open', 'Abrir votación', 'ok'));
    if (q.status === 'abierta') actions.push(btn('close', 'Cerrar votación', ''));
    if (q.status === 'cerrada') actions.push(btn('open', 'Reabrir votación'));
    actions.push(q.showResults ? btn('hide', 'Ocultar resultados a votantes') : btn('show', 'Mostrar resultados a votantes', ''));
    actions.push(btn('project', 'Proyectar en pantalla'));
    actions.push(btn('details', expanded ? 'Ocultar quién votó' : 'Ver quién votó qué'));
    actions.push(btn('csv', 'Descargar CSV'));
    actions.push(btn('reset', 'Reiniciar votos', 'danger'));
    actions.push(btn('delete', 'Eliminar', 'danger'));

    let details = '';
    if (expanded) {
      details = `<div class="details">
        ${q.options.map((o, i) => `
          <h4><span class="letter o${i}">${LETTERS[i]}</span>${esc(o)} · ${q.votersByOption[i].length}</h4>
          <div class="names">${q.votersByOption[i].length
            ? q.votersByOption[i].map((v) => `<span class="name-pill">${esc(v.name)}</span>`).join('')
            : '<span class="empty-names">Nadie</span>'}</div>`).join('')}
        ${q.notVoted.length
          ? `<details class="nv" data-nv="${esc(q.id)}" ${ui.nvOpen.has(q.id) ? 'open' : ''}>
              <summary>Aún no votan · ${q.notVoted.length} <span class="hint">(${q.notVoted.filter((v) => v.online).length} conectados)</span></summary>
              <div class="names">${q.notVoted.map((v) => `<span class="name-pill"><span class="dot ${v.online ? 'on' : ''}" title="${v.online ? 'Conectado' : 'Desconectado'}"></span>${esc(v.name)}</span>`).join('')}</div>
            </details>`
          : '<h4 style="margin-top:14px">Todos votaron ✓</h4>'}
      </div>`;
    }
    return `
      <article class="card q-card">
        <div class="q-head">
          <div style="min-width:0">
            <div class="q-text">${esc(q.text)}</div>
            <div class="q-meta">
              <span class="chip ${q.status}">${STATUS_LABEL[q.status]}</span>
              ${q.showResults ? '<span class="chip visible">Resultados visibles</span>' : ''}
              ${ui.me.role === 'admin' ? `<span>Creada por ${esc(q.creatorName)}</span>` : ''}
            </div>
          </div>
        </div>
        ${barsHtml(q)}
        <p class="participation"><b>${q.total}</b> de <b>${voters}</b> votantes han votado (${pct(q.total, voters)}%)</p>
        ${details}
        <div class="q-actions">${actions.join('')}</div>
      </article>`;
  }

  async function questionAction(id, act) {
    const q = ui.state.questions.find((x) => x.id === id);
    if (!q) return;
    if (act === 'details') {
      if (ui.expanded.has(id)) ui.expanded.delete(id);
      else ui.expanded.add(id);
      renderQuestionList();
      return;
    }
    if (act === 'project') {
      ui.projecting = id;
      renderProjector();
      return;
    }
    if (act === 'csv') {
      exportQuestionCsv(q);
      return;
    }
    if (act === 'delete' && !confirm('¿Eliminar esta pregunta y todos sus votos? Esta acción no se puede deshacer.')) return;
    if (act === 'reset' && !confirm('¿Borrar todos los votos de esta pregunta? Volverá a quedar como borrador.')) return;
    try {
      if (act === 'delete') {
        await api('DELETE', `/api/questions/${encodeURIComponent(id)}`, {});
        toast('Pregunta eliminada');
      } else {
        await api('POST', `/api/questions/${encodeURIComponent(id)}/action`, { action: act });
        const msg = { open: 'Votación abierta', close: 'Votación cerrada', show: 'Resultados visibles para los votantes', hide: 'Resultados ocultos', reset: 'Votos reiniciados' };
        toast(msg[act] || 'Listo');
      }
      await refresh();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function exportQuestionCsv(q) {
    const rows = [['Pregunta', q.text], [], ['Alternativa', 'Votos', 'Porcentaje']];
    q.options.forEach((o, i) => rows.push([`${LETTERS[i]}. ${o}`, q.counts[i], pct(q.counts[i], q.total) + '%']));
    rows.push(['Total', q.total, '']);
    rows.push([]);
    rows.push(['Votante', 'Voto']);
    q.options.forEach((o, i) => q.votersByOption[i].forEach((v) => rows.push([v.name, `${LETTERS[i]}. ${o}`])));
    q.notVoted.forEach((v) => rows.push([v.name, '(no votó)']));
    const slug = q.text.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '');
    downloadCsv(`resultados-${slug || 'pregunta'}.csv`, rows);
  }

  /* ---------- Proyección ---------- */
  function renderProjector() {
    const root = $('#projector-root');
    if (!root) return;
    const q = ui.state && ui.state.questions.find((x) => x.id === ui.projecting);
    if (!q) { closeProjector(); return; }
    const voters = ui.state.voterCount;
    const content = q.showResults
      ? barsHtml(q, true)
      : `<div class="p-bars">${q.options.map((o, i) => `
          <div class="p-label" style="justify-content:flex-start"><span class="letter o${i}">${LETTERS[i]}</span><span>${esc(o)}</span></div>`).join('')}</div>`;
    root.innerHTML = `
      <div class="projector">
        <div class="p-top">
          <span class="chip ${q.status}">${STATUS_LABEL[q.status]}</span>
          <div class="row">
            ${q.status === 'abierta' ? '<button class="btn secondary small" data-p="close">Cerrar votación</button>' : ''}
            ${q.status !== 'abierta' ? '<button class="btn secondary small" data-p="open">Abrir votación</button>' : ''}
            ${q.showResults ? '<button class="btn secondary small" data-p="hide">Ocultar resultados</button>' : '<button class="btn small" data-p="show" style="background:#fbbf24;color:#141824">Mostrar resultados</button>'}
            <button class="btn secondary small" data-p="exit">Salir ✕</button>
          </div>
        </div>
        <div class="p-q">${esc(q.text)}</div>
        ${content}
        <div class="p-foot">
          <div><span class="p-count">${q.total}</span> <span style="opacity:.75">de ${voters} ${voters === 1 ? 'votante' : 'votantes'} ${q.total === 1 ? 'ha votado' : 'han votado'}</span></div>
          ${q.showResults ? '' : '<div style="opacity:.6">Los resultados están ocultos</div>'}
        </div>
      </div>`;
    root.querySelectorAll('[data-p]').forEach((b) => {
      b.onclick = async () => {
        const act = b.dataset.p;
        if (act === 'exit') return closeProjector();
        try {
          await api('POST', `/api/questions/${encodeURIComponent(q.id)}/action`, { action: act });
          await refresh();
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
    if (!document.fullscreenElement && document.documentElement.requestFullscreen && !root._fs) {
      root._fs = true;
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }
  function closeProjector() {
    ui.projecting = null;
    const root = $('#projector-root');
    if (root) { root.innerHTML = ''; root._fs = false; }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  /* =========================================================
   * Vista de usuarios (administrador)
   * ========================================================= */
  async function loadUsers() {
    try {
      ui.users = (await api('GET', '/api/users')).users;
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderUsers(main, force) {
    if (force || !$('#users-view', main)) {
      main.innerHTML = `
        <div id="users-view">
          <div class="stats" id="user-stats"></div>
          <div class="grid-2">
            <div class="card">
              <h2>Crear muchos usuarios</h2>
              <form id="bulk-form">
                <div id="bulk-error"></div>
                <div class="row">
                  <label class="field grow"><span>Prefijo</span><input type="text" name="prefix" value="votante" autocapitalize="none" spellcheck="false" required></label>
                  <label class="field" style="width:110px"><span>Cantidad</span><input type="number" name="count" value="150" min="1" max="500" required></label>
                </div>
                <div class="row">
                  <label class="field" style="width:130px"><span>Desde el n.º</span><input type="number" name="start" value="1" min="0" required></label>
                  <label class="field grow"><span>Rol</span><select name="role"><option value="votante">Votante</option><option value="creador">Crea preguntas</option></select></label>
                </div>
                <p class="hint" id="bulk-preview" style="margin:0 0 12px"></p>
                <button class="btn block" type="submit">Crear usuarios</button>
              </form>
            </div>
            <div class="card">
              <h2>Crear un usuario</h2>
              <form id="single-form">
                <div id="single-error"></div>
                <div class="row">
                  <label class="field grow"><span>Usuario</span><input type="text" name="username" autocapitalize="none" spellcheck="false" required></label>
                  <label class="field grow"><span>Nombre <span class="hint">(opcional)</span></span><input type="text" name="name" maxlength="80"></label>
                </div>
                <div class="row">
                  <label class="field grow"><span>Rol</span><select name="role"><option value="votante">Votante</option><option value="creador">Crea preguntas</option><option value="admin">Administrador</option></select></label>
                  <label class="field grow"><span>Contraseña <span class="hint">(vacío = automática)</span></span><input type="text" name="password" autocomplete="off"></label>
                </div>
                <button class="btn block" type="submit">Crear usuario</button>
              </form>
            </div>
          </div>
          <div class="section-title">
            <h2>Usuarios</h2>
            <div class="row">
              <input type="text" id="user-search" placeholder="Buscar…" style="width:200px;min-height:40px;padding:8px 12px" value="${esc(ui.userFilter)}">
              <button class="btn secondary small" id="export-users">Descargar lista</button>
            </div>
          </div>
          <p class="hint" style="margin:-4px 0 10px">Por seguridad las contraseñas no se guardan a la vista. Si alguien olvida la suya, usa “Nueva contraseña”.</p>
          <div id="user-table"></div>
        </div>`;
      setupUserForms();
    }
    renderUserStats();
    renderUserTable();
  }

  function renderUserStats() {
    const users = ui.users || [];
    const by = (r) => users.filter((u) => u.role === r).length;
    $('#user-stats').innerHTML = `
      <div class="stat"><div class="n">${users.length}</div><div class="l">Usuarios en total</div></div>
      <div class="stat"><div class="n">${by('votante')}</div><div class="l">Votantes</div></div>
      <div class="stat"><div class="n">${by('creador') + by('admin')}</div><div class="l">Crean preguntas / admin.</div></div>
      <div class="stat"><div class="n">${users.filter((u) => u.online).length}</div><div class="l">Conectados ahora</div></div>`;
  }

  function setupUserForms() {
    const bulk = $('#bulk-form');
    const preview = () => {
      const p = bulk.prefix.value.trim().toLowerCase();
      const c = Number(bulk.count.value) || 0;
      const s = Number(bulk.start.value) || 0;
      const w = Math.max(3, String(s + c - 1).length);
      $('#bulk-preview').textContent = c > 0 && p
        ? `Se crearán ${c} usuarios: ${p}${String(s).padStart(w, '0')}${c > 1 ? ` … ${p}${String(s + c - 1).padStart(w, '0')}` : ''}, cada uno con una contraseña distinta.`
        : '';
    };
    bulk.addEventListener('input', preview);
    preview();
    bulk.onsubmit = async (e) => {
      e.preventDefault();
      const btn = bulk.querySelector('button');
      btn.disabled = true;
      btn.textContent = 'Creando…';
      $('#bulk-error').innerHTML = '';
      try {
        const r = await api('POST', '/api/users/bulk', {
          prefix: bulk.prefix.value, count: Number(bulk.count.value), start: Number(bulk.start.value), role: bulk.role.value,
        });
        await loadUsers();
        renderMain();
        showCredentials(r.created, `Se crearon ${r.created.length} usuarios`);
      } catch (err) {
        $('#bulk-error').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Crear usuarios';
      }
    };

    const single = $('#single-form');
    single.onsubmit = async (e) => {
      e.preventDefault();
      $('#single-error').innerHTML = '';
      try {
        const r = await api('POST', '/api/users', {
          username: single.username.value, name: single.name.value, role: single.role.value, password: single.password.value,
        });
        single.reset();
        await loadUsers();
        renderMain();
        showCredentials([{ ...r.user, password: r.password }], 'Usuario creado');
      } catch (err) {
        $('#single-error').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    };

    $('#user-search').addEventListener('input', (e) => {
      ui.userFilter = e.target.value;
      renderUserTable();
    });
    $('#export-users').onclick = () => {
      const rows = [['Usuario', 'Nombre', 'Rol']];
      (ui.users || []).forEach((u) => rows.push([u.username, u.name, ROLE_LABEL[u.role]]));
      downloadCsv('usuarios.csv', rows);
    };
  }

  function renderUserTable() {
    const wrap = $('#user-table');
    if (!wrap) return;
    if (!ui.users) { wrap.innerHTML = '<div class="card">Cargando…</div>'; return; }
    const f = ui.userFilter.trim().toLowerCase();
    const users = ui.users.filter((u) => !f || u.username.includes(f) || (u.name || '').toLowerCase().includes(f));
    if (!users.length) { wrap.innerHTML = '<div class="card" style="color:var(--muted)">No hay usuarios que coincidan.</div>'; return; }
    wrap.innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th></th><th>Usuario</th><th>Nombre</th><th>Rol</th><th style="text-align:right">Acciones</th></tr></thead>
        <tbody>${users.map((u) => `
          <tr>
            <td style="width:24px"><span class="dot ${u.online ? 'on' : ''}" title="${u.online ? 'Conectado' : 'Desconectado'}"></span></td>
            <td class="mono">${esc(u.username)}</td>
            <td>${esc(u.name)}</td>
            <td><span class="chip role-${u.role}">${esc(ROLE_LABEL[u.role])}</span></td>
            <td class="actions">
              <button class="btn secondary small" data-u="${esc(u.id)}" data-ua="edit">Editar</button>
              <button class="btn secondary small" data-u="${esc(u.id)}" data-ua="reset">Nueva contraseña</button>
              ${u.id !== ui.me.id ? `<button class="btn danger small" data-u="${esc(u.id)}" data-ua="delete">Eliminar</button>` : ''}
            </td>
          </tr>`).join('')}</tbody>
      </table></div>`;
    wrap.querySelectorAll('[data-ua]').forEach((b) => {
      b.onclick = () => userAction(b.dataset.u, b.dataset.ua);
    });
  }

  async function userAction(id, act) {
    const u = ui.users.find((x) => x.id === id);
    if (!u) return;
    if (act === 'edit') {
      const m = openModal(`
        <h2>Editar usuario <span class="mono">${esc(u.username)}</span></h2>
        <form id="edit-form">
          <div id="edit-error"></div>
          <label class="field"><span>Nombre que verán los demás</span><input type="text" name="name" maxlength="80" value="${esc(u.name)}"></label>
          <label class="field"><span>Rol</span><select name="role">
            ${['votante', 'creador', 'admin'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}
          </select></label>
          <div class="modal-actions">
            <button type="button" class="btn secondary" data-close>Cancelar</button>
            <button type="submit" class="btn">Guardar</button>
          </div>
        </form>`);
      m.querySelector('[data-close]').onclick = closeModal;
      const f = m.querySelector('form');
      f.onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api('PATCH', `/api/users/${encodeURIComponent(id)}`, { name: f.name.value, role: f.role.value });
          closeModal();
          toast('Usuario actualizado');
          await loadUsers();
          renderMain();
        } catch (err) {
          m.querySelector('#edit-error').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
        }
      };
      return;
    }
    if (act === 'reset') {
      if (!confirm(`¿Crear una nueva contraseña para "${u.username}"? La anterior dejará de funcionar y se cerrará su sesión.`)) return;
      try {
        const r = await api('POST', `/api/users/${encodeURIComponent(id)}/reset-password`, {});
        showCredentials([{ ...u, password: r.password }], 'Nueva contraseña');
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }
    if (act === 'delete') {
      if (!confirm(`¿Eliminar el usuario "${u.username}"? Sus votos se mantendrán en los resultados.`)) return;
      try {
        await api('DELETE', `/api/users/${encodeURIComponent(id)}`, {});
        toast('Usuario eliminado');
        await loadUsers();
        renderMain();
      } catch (err) {
        toast(err.message, true);
      }
    }
  }

  function showCredentials(list, title) {
    const siteUrl = location.origin;
    const m = openModal(`
      <h2>${esc(title)}</h2>
      <div class="info-msg"><b>Guarda o imprime estas contraseñas ahora.</b> Por seguridad no se podrán volver a ver; si se pierden, deberás crear una nueva.</div>
      <div class="table-wrap" style="max-height:45vh;overflow:auto">
        <table><thead><tr><th>Usuario</th><th>Contraseña</th><th>Rol</th></tr></thead>
        <tbody>${list.map((u) => `<tr><td class="mono">${esc(u.username)}</td><td class="mono"><b>${esc(u.password)}</b></td><td>${esc(ROLE_LABEL[u.role])}</td></tr>`).join('')}</tbody></table>
      </div>
      <div class="modal-actions">
        <button class="btn secondary" id="cred-csv">Descargar CSV</button>
        <button class="btn secondary" id="cred-print">Imprimir tarjetas</button>
        <button class="btn" data-close>Listo</button>
      </div>`, { wide: true });
    m.querySelector('[data-close]').onclick = closeModal;
    m.querySelector('#cred-csv').onclick = () => {
      const rows = [['Usuario', 'Contraseña', 'Rol', 'Dirección']];
      list.forEach((u) => rows.push([u.username, u.password, ROLE_LABEL[u.role], siteUrl]));
      downloadCsv(`credenciales-${new Date().toISOString().slice(0, 10)}.csv`, rows);
    };
    m.querySelector('#cred-print').onclick = () => {
      $('#print-root').innerHTML = `<div class="cred-grid">${list.map((u) => `
        <div class="cred">
          <div>Usuario</div><div class="u">${esc(u.username)}</div>
          <div style="margin-top:6px">Contraseña</div><div class="p">${esc(u.password)}</div>
          <div class="url" style="margin-top:6px">${esc(siteUrl)}</div>
        </div>`).join('')}</div>`;
      window.print();
    };
  }

  boot();
})();
