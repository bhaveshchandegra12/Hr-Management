(() => {
  const TOKEN_KEY = 'hr_apply_token';
  const API_BASE_KEY = 'hr_apply_api_base';
  const THEME_KEY = 'hr_apply_theme';

  let authToken = localStorage.getItem(TOKEN_KEY) || '';
  let apiBase = (localStorage.getItem(API_BASE_KEY) || '').replace(/\/+$/, '');
  let appState = null;
  let waMode = 'qr';
  let waPollTimer = null;
  let deferredInstallPrompt = null;

  const $ = (id) => document.getElementById(id);

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    if ($('theme-icon-sun') && $('theme-icon-moon')) {
      $('theme-icon-sun').classList.toggle('hidden', !isDark);
      $('theme-icon-moon').classList.toggle('hidden', isDark);
    }
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  }

  applyTheme(localStorage.getItem(THEME_KEY) || 'light');

  if ($('theme-toggle-btn')) {
    $('theme-toggle-btn').addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'dark' ? 'light' : 'dark');
    });
  }

  function showToast(message, type = 'info') {
    const container = $('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 4200);
  }

  function apiUrl(path) {
    return `${apiBase}${path}`;
  }

  async function apiFetch(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    if (!(options.body instanceof FormData) && !headers.has('Content-Type') && options.body) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(apiUrl(path), { ...options, headers });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));

    if (res.status === 401 && path !== '/api/auth/login') {
      lockApp(false);
    }

    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function setBusy(btn, busy, busyText) {
    if (!btn) return;
    if (busy) {
      btn.dataset.origText = btn.textContent;
      btn.textContent = busyText;
      btn.disabled = true;
    } else {
      btn.textContent = btn.dataset.origText || btn.textContent;
      btn.disabled = false;
    }
  }

  // PWA Service Worker & Install prompt
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  async function triggerAppInstall() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice && choice.outcome === 'accepted') {
        deferredInstallPrompt = null;
        $('install-pwa-btn').classList.add('hidden');
        $('auth-install-guide').classList.add('hidden');
        showToast('Mobile App installing!', 'success');
      }
      return;
    }

    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (isStandalone) {
      showToast('App is already installed on your device!', 'success');
      return;
    }

    $('auth-install-guide').classList.toggle('hidden');
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('install-pwa-btn').classList.remove('hidden');
    if ($('auth-install-btn')) {
      $('auth-install-btn').querySelector('span').textContent = 'Install Mobile App';
    }
  });

  $('install-pwa-btn').addEventListener('click', triggerAppInstall);
  if ($('auth-install-btn')) {
    $('auth-install-btn').addEventListener('click', triggerAppInstall);
  }

  // Auth Flow
  async function initAuth() {
    $('api-base-input').value = apiBase;
    try {
      const status = await apiFetch('/api/auth/status');
      if (status.authenticated) {
        await enterApp();
        return;
      }
      renderAuthScreen(status.hasPassword);
    } catch (err) {
      renderAuthScreen(true);
      showToast(`Cannot reach server: ${err.message}`, 'error');
    }
  }

  function renderAuthScreen(hasPassword) {
    $('app-shell').classList.add('hidden');
    $('auth-screen').classList.remove('hidden');
    $('auth-password').value = '';
    $('auth-password-confirm').value = '';

    if (hasPassword) {
      $('auth-title').textContent = 'Unlock HR Apply Hub';
      $('auth-subtitle').textContent = 'Enter your password to send applications and manage connections.';
      $('auth-confirm-wrap').classList.add('hidden');
      $('auth-password-confirm').required = false;
      $('auth-submit-btn').textContent = 'Unlock App';
      $('auth-form').dataset.mode = 'login';
    } else {
      $('auth-title').textContent = 'Create Password';
      $('auth-subtitle').textContent = 'Set a password to protect your Gmail, WhatsApp, and JSON application data.';
      $('auth-confirm-wrap').classList.remove('hidden');
      $('auth-password-confirm').required = true;
      $('auth-submit-btn').textContent = 'Create Password & Continue';
      $('auth-form').dataset.mode = 'setup';
    }
  }

  function lockApp(clearMessage = true) {
    stopWaPolling();
    authToken = '';
    localStorage.removeItem(TOKEN_KEY);
    renderAuthScreen(true);
    if (clearMessage) showToast('App locked');
  }

  $('lock-btn').addEventListener('click', () => lockApp(true));

  $('save-api-base-btn').addEventListener('click', () => {
    apiBase = $('api-base-input').value.trim().replace(/\/+$/, '');
    localStorage.setItem(API_BASE_KEY, apiBase);
    showToast('Server URL saved');
    initAuth();
  });

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = e.target.dataset.mode || 'login';
    const password = $('auth-password').value;
    const confirm = $('auth-password-confirm').value;

    if (mode === 'setup' && password !== confirm) {
      showToast('Passwords do not match', 'error');
      return;
    }

    const btn = $('auth-submit-btn');
    setBusy(btn, true, mode === 'setup' ? 'Creating...' : 'Unlocking...');
    try {
      const endpoint = mode === 'setup' ? '/api/auth/setup' : '/api/auth/login';
      const data = await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({ password })
      });
      authToken = data.token;
      localStorage.setItem(TOKEN_KEY, authToken);
      await enterApp();
      showToast(mode === 'setup' ? 'Password created!' : 'Unlocked!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(btn, false);
    }
  });

  function switchTab(tab) {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tab}`);
    });
  }

  function handleOAuthRedirectParams() {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('gmail_connected');
    const gmailEmail = params.get('gmail_email');
    const gmailErr = params.get('gmail_error');
    const shortcutTab = params.get('tab');

    if (connected === '1') {
      showToast(`Google connected: ${gmailEmail || 'Gmail ready'}!`, 'success');
      switchTab('connect');
    } else if (gmailErr) {
      showToast(`Google connection failed: ${gmailErr}`, 'error');
      switchTab('connect');
    } else if (shortcutTab && ['send', 'template', 'connect', 'history'].includes(shortcutTab)) {
      switchTab(shortcutTab);
    }

    if (connected || gmailErr || shortcutTab) {
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  }

  async function enterApp() {
    $('auth-screen').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    await refreshState();
    handleOAuthRedirectParams();
  }

  async function refreshState() {
    const data = await apiFetch('/api/state');
    appState = data.state;
    renderState();
  }

  function renderState() {
    if (!appState) return;
    const { gmail, whatsapp, template, history, jsonStorageFile } = appState;

    // Header & Mobile Status Bar pills
    const gmailPill = $('pill-gmail');
    const mGmailPill = $('m-pill-gmail');
    const gmailText = gmail.connected ? `Gmail: ${gmail.email}` : 'Gmail: Off';
    gmailPill.textContent = gmailText;
    gmailPill.className = `status-pill ${gmail.connected ? 'on' : 'off'}`;
    if (mGmailPill) {
      mGmailPill.textContent = gmail.connected ? `Gmail: ${gmail.email}` : 'Gmail: Tap to Connect';
      mGmailPill.className = `m-pill ${gmail.connected ? 'on' : 'off'}`;
    }

    const waLive = whatsapp.live || {};
    const waConnected = waLive.status === 'connected';
    const waPill = $('pill-wa');
    const mWaPill = $('m-pill-wa');
    const waText = waConnected
      ? `WhatsApp: +${waLive.connectedNumber || whatsapp.phoneNumber || 'On'}`
      : 'WhatsApp: Off';
    waPill.textContent = waText;
    waPill.className = `status-pill ${waConnected ? 'on' : 'off'}`;
    if (mWaPill) {
      mWaPill.textContent = waConnected
        ? `WA: +${waLive.connectedNumber || whatsapp.phoneNumber || 'On'}`
        : 'WhatsApp: Tap to Connect';
      mWaPill.className = `m-pill ${waConnected ? 'on' : 'off'}`;
    }

    $('resume-badge-header').textContent = template.resumeExists
      ? `PDF: ${template.resumeFileName}`
      : 'Resume PDF missing!';

    // Send tab status notes
    $('send-email-conn-note').textContent = gmail.connected
      ? `Connected (${gmail.email})`
      : 'Not connected — open Connect tab';
    $('send-wa-conn-note').textContent = waConnected
      ? `Connected (+${waLive.connectedNumber || whatsapp.phoneNumber})`
      : 'Not connected — open Connect tab';

    // Preview box
    $('preview-subject').textContent = template.subject;
    $('preview-body').textContent = template.body;
    $('preview-resume').textContent = template.resumeExists
      ? `${template.resumeFileName} (Attached)`
      : `${template.resumePath} (Missing!)`;

    // Template tab
    $('tpl-subject').value = template.subject;
    $('tpl-body').value = template.body;
    $('tpl-resume-path').value = template.resumePath;
    $('current-resume-status').textContent = template.resumeExists
      ? `${template.resumeFileName} (Found)`
      : `${template.resumePath} (File not found!)`;

    // Connect Gmail tab (Direct Google OAuth)
    const banner = $('gmail-connected-banner');
    const connectBtn = $('connect-google-btn');
    if (gmail.redirectUri) {
      $('google-redirect-uri').textContent = gmail.redirectUri;
    }
    if (gmail.connected && gmail.email) {
      banner.classList.remove('hidden');
      $('gmail-connected-email').textContent = gmail.email;
      connectBtn.classList.add('hidden');
    } else {
      banner.classList.add('hidden');
      connectBtn.classList.remove('hidden');
    }

    // Connect WhatsApp tab
    $('wa-country-code').value = whatsapp.defaultCountryCode || '91';
    if (whatsapp.phoneNumber && !$('wa-my-number').value) {
      $('wa-my-number').value = whatsapp.phoneNumber;
    }
    renderWaStatus(waLive);

    if (jsonStorageFile) {
      $('json-file-path').textContent = jsonStorageFile;
    }

    renderHistory(history || []);
  }

  function renderWaStatus(live) {
    const statusText = $('wa-status-text');
    const qrWrap = $('wa-qr-wrap');
    const codeWrap = $('wa-code-wrap');
    const disconnectBtn = $('wa-disconnect-btn');

    qrWrap.classList.add('hidden');
    codeWrap.classList.add('hidden');
    disconnectBtn.classList.toggle('hidden', live.status === 'disconnected');

    if (live.status === 'connected') {
      statusText.textContent = `Connected to +${live.connectedNumber || 'WhatsApp'}`;
      statusText.className = 'wa-status-label is-connected';
      stopWaPolling();
    } else if (live.status === 'qr' && live.qrDataUrl) {
      statusText.textContent = 'Scan QR Code with your WhatsApp';
      statusText.className = 'wa-status-label is-active';
      $('wa-qr-img').src = live.qrDataUrl;
      qrWrap.classList.remove('hidden');
    } else if (live.status === 'pairing' && live.pairingCode) {
      statusText.textContent = 'Enter Pairing Code on your WhatsApp';
      statusText.className = 'wa-status-label is-active';
      $('wa-pairing-code').textContent = live.pairingCode;
      codeWrap.classList.remove('hidden');
    } else if (live.status === 'connecting') {
      statusText.textContent = 'Connecting to WhatsApp... please wait';
      statusText.className = 'wa-status-label is-connecting';
    } else {
      statusText.textContent = live.lastError
        ? `Disconnected: ${live.lastError}`
        : 'Status: Disconnected';
      statusText.className = `wa-status-label ${live.lastError ? 'is-error' : ''}`;
      stopWaPolling();
    }
  }

  function startWaPolling() {
    stopWaPolling();
    waPollTimer = setInterval(async () => {
      try {
        const res = await apiFetch('/api/whatsapp/status');
        if (appState) {
          appState.whatsapp.live = res.whatsapp;
        }
        renderWaStatus(res.whatsapp);
        if (res.whatsapp.status === 'connected') {
          await refreshState();
          showToast('WhatsApp connected!', 'success');
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2000);
  }

  function stopWaPolling() {
    if (waPollTimer) {
      clearInterval(waPollTimer);
      waPollTimer = null;
    }
  }

  // Navigation Tabs
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  if ($('m-pill-gmail')) {
    $('m-pill-gmail').addEventListener('click', () => switchTab('connect'));
  }
  if ($('m-pill-wa')) {
    $('m-pill-wa').addEventListener('click', () => switchTab('connect'));
  }

  // WhatsApp Mode Toggle
  document.querySelectorAll('[data-wa-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      waMode = btn.dataset.waMode;
      document.querySelectorAll('[data-wa-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      $('wa-pairing-input-wrap').classList.toggle('hidden', waMode !== 'pairing');
    });
  });

  // Copy Redirect URI
  $('copy-redirect-uri-btn').addEventListener('click', async () => {
    const uri = $('google-redirect-uri').textContent;
    try {
      await navigator.clipboard.writeText(uri);
      showToast('Redirect URI copied!', 'success');
    } catch {
      showToast(uri);
    }
  });

  // Direct Connect to Gmail (opens Google Sign-In page immediately)
  $('connect-google-btn').addEventListener('click', async () => {
    const btn = $('connect-google-btn');
    setBusy(btn, true, 'Opening Google...');
    try {
      const returnTo = `${window.location.origin}${window.location.pathname}`;
      const res = await apiFetch(`/api/gmail/google/auth-url?returnTo=${encodeURIComponent(returnTo)}`);
      window.location.href = res.url;
    } catch (err) {
      showToast(err.message, 'error');
      setBusy(btn, false);
    }
  });

  $('gmail-disconnect-btn').addEventListener('click', async () => {
    try {
      const data = await apiFetch('/api/gmail/disconnect', { method: 'POST' });
      appState = data.state;
      renderState();
      showToast('Gmail disconnected');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Connect WhatsApp
  $('wa-connect-btn').addEventListener('click', async () => {
    const btn = $('wa-connect-btn');
    setBusy(btn, true, 'Starting...');
    try {
      const res = await apiFetch('/api/whatsapp/connect', {
        method: 'POST',
        body: JSON.stringify({
          mode: waMode,
          phoneNumber: $('wa-my-number').value,
          defaultCountryCode: $('wa-country-code').value
        })
      });
      renderWaStatus(res.whatsapp);
      startWaPolling();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(btn, false);
    }
  });

  $('wa-disconnect-btn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/whatsapp/disconnect', { method: 'POST' });
      renderWaStatus(res.whatsapp);
      await refreshState();
      showToast('WhatsApp disconnected');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Save Template
  $('template-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await apiFetch('/api/template', {
        method: 'PUT',
        body: JSON.stringify({
          subject: $('tpl-subject').value,
          body: $('tpl-body').value
        })
      });
      appState = data.state;
      renderState();
      showToast('Template saved to JSON!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('view-resume-btn').addEventListener('click', () => {
    window.open(apiUrl(`/api/template/resume?token=${encodeURIComponent(authToken)}`), '_blank');
  });

  $('resume-upload-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = $('resume-file-input').files[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('resume', file);
    try {
      const data = await apiFetch('/api/template/upload-resume', {
        method: 'POST',
        body: formData
      });
      appState = data.state;
      $('resume-file-input').value = '';
      renderState();
      showToast('Resume PDF updated!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Change Password
  $('change-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: $('cur-pass').value,
          newPassword: $('new-pass').value
        })
      });
      authToken = data.token;
      localStorage.setItem(TOKEN_KEY, authToken);
      $('cur-pass').value = '';
      $('new-pass').value = '';
      showToast('Password updated!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Send Email & WhatsApp
  async function sendEmail() {
    const hrEmail = $('hr-email-input').value.trim();
    if (!hrEmail) {
      showToast('Please enter HR email address', 'error');
      return false;
    }
    const btn = $('send-email-btn');
    setBusy(btn, true, 'Sending Email...');
    try {
      const data = await apiFetch('/api/send/email', {
        method: 'POST',
        body: JSON.stringify({
          hrEmail,
          hrName: $('hr-name').value,
          companyName: $('company-name').value,
          personalizeGreeting: $('personalize-greeting').checked
        })
      });
      appState = data.state;
      renderState();
      const okCount = data.results.filter((r) => r.ok).length;
      showToast(`Sent ${okCount} email(s) with resume!`, 'success');
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      await refreshState().catch(() => {});
      return false;
    } finally {
      setBusy(btn, false);
    }
  }

  async function sendWhatsApp() {
    const hrPhone = $('hr-phone-input').value.trim();
    if (!hrPhone) {
      showToast('Please enter HR WhatsApp number', 'error');
      return false;
    }
    const btn = $('send-wa-btn');
    setBusy(btn, true, 'Sending WhatsApp...');
    try {
      const data = await apiFetch('/api/send/whatsapp', {
        method: 'POST',
        body: JSON.stringify({
          hrPhone,
          hrName: $('hr-name').value,
          companyName: $('company-name').value,
          personalizeGreeting: $('personalize-greeting').checked
        })
      });
      appState = data.state;
      renderState();
      const okCount = data.results.filter((r) => r.ok).length;
      showToast(`Sent ${okCount} WhatsApp message(s) + PDF!`, 'success');
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      await refreshState().catch(() => {});
      return false;
    } finally {
      setBusy(btn, false);
    }
  }

  $('send-email-btn').addEventListener('click', sendEmail);
  $('send-wa-btn').addEventListener('click', sendWhatsApp);

  $('send-both-btn').addEventListener('click', async () => {
    const hasEmail = Boolean($('hr-email-input').value.trim());
    const hasPhone = Boolean($('hr-phone-input').value.trim());
    if (!hasEmail && !hasPhone) {
      showToast('Enter at least an HR Email or WhatsApp Number', 'error');
      return;
    }
    const btn = $('send-both-btn');
    setBusy(btn, true, 'Sending...');
    try {
      if (hasEmail) await sendEmail();
      if (hasPhone) await sendWhatsApp();
    } finally {
      setBusy(btn, false);
    }
  });

  $('open-wa-fallback-btn').addEventListener('click', () => {
    if (!appState) return;
    const raw = $('hr-phone-input').value.trim().split(/[\n,;]+/)[0] || '';
    let digits = raw.replace(/\D+/g, '');
    if (digits.length === 10) {
      digits = `${(appState.whatsapp.defaultCountryCode || '91')}${digits}`;
    }
    if (!digits) {
      showToast('Enter an HR phone number first', 'error');
      return;
    }
    const hrName = $('hr-name').value.trim();
    let body = appState.template.body;
    if ($('personalize-greeting').checked && hrName) {
      body = body.replace(/^Dear\s+Hiring\s+Team,/i, `Dear ${hrName},`);
    }
    const text = `*${appState.template.subject}*\n\n${body}`;
    window.open(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`, '_blank');
  });

  // History
  $('history-filter').addEventListener('change', () => {
    renderHistory((appState && appState.history) || []);
  });

  $('clear-history-btn').addEventListener('click', async () => {
    if (!confirm('Clear all sent history from JSON?')) return;
    const data = await apiFetch('/api/history', { method: 'DELETE' });
    appState = data.state;
    renderState();
    showToast('History cleared');
  });

  function renderHistory(history) {
    const filter = $('history-filter').value;
    const items = history.filter((item) => filter === 'all' || item.channel === filter);
    const sentEmails = history.filter((i) => i.channel === 'email' && i.status === 'sent').length;
    const sentWa = history.filter((i) => i.channel === 'whatsapp' && i.status === 'sent').length;
    $('history-stats').textContent = `${sentEmails} Email(s) sent · ${sentWa} WhatsApp sent · ${history.length} total logs`;

    const list = $('history-list');
    list.innerHTML = '';

    if (items.length === 0) {
      list.innerHTML = '<p class="muted">No applications sent yet.</p>';
      return;
    }

    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'history-item';

      const meta = document.createElement('div');
      meta.className = 'history-meta';

      const title = document.createElement('div');
      title.className = 'history-title';
      const badge = document.createElement('span');
      badge.className = `channel-badge ${item.channel}`;
      badge.textContent = item.channel === 'email' ? 'Email' : 'WhatsApp';

      const rec = document.createElement('span');
      rec.textContent = item.recipient;

      const status = document.createElement('span');
      status.className = `status-dot ${item.status}`;
      status.textContent = item.status === 'sent' ? 'Sent' : 'Failed';

      title.append(badge, rec, status);
      meta.appendChild(title);

      const sub = document.createElement('div');
      sub.className = 'muted small';
      const parts = [];
      if (item.companyName) parts.push(item.companyName);
      if (item.hrName) parts.push(`HR: ${item.hrName}`);
      parts.push(new Date(item.sentAt).toLocaleString());
      sub.textContent = parts.join(' · ');
      meta.appendChild(sub);

      if (item.error) {
        const errEl = document.createElement('div');
        errEl.className = 'small err-text';
        errEl.textContent = item.error;
        meta.appendChild(errEl);
      }

      const actions = document.createElement('div');
      actions.className = 'history-actions';

      const reuseBtn = document.createElement('button');
      reuseBtn.type = 'button';
      reuseBtn.className = 'btn btn-ghost btn-sm';
      reuseBtn.textContent = 'Use Again';
      reuseBtn.addEventListener('click', () => {
        if (item.channel === 'email') {
          $('hr-email-input').value = item.recipient;
        } else {
          $('hr-phone-input').value = item.recipient;
        }
        if (item.hrName) $('hr-name').value = item.hrName;
        if (item.companyName) $('company-name').value = item.companyName;
        document.querySelector('[data-tab="send"]').click();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger-outline btn-sm';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        const res = await apiFetch(`/api/history/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        appState = res.state;
        renderState();
      });

      actions.append(reuseBtn, delBtn);
      card.append(meta, actions);
      list.appendChild(card);
    });
  }

  initAuth();
})();
