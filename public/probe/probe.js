'use strict';

(() => {
  const VERSION = 'probe-v1';
  const TIMEOUT_MS = 10000;
  const RTT_SAMPLES = 5;

  // ---------- results model ----------
  /** @type {Map<string, {label: string, status: string, ms: number|null, detail: string}>} */
  const results = new Map();
  const order = [];

  function set(id, label, status, ms, detail) {
    if (!results.has(id)) order.push(id);
    results.set(id, { label, status, ms: ms == null ? null : Math.round(ms), detail: detail || '' });
    render();
  }

  const $ = (sel) => document.querySelector(sel);

  function render() {
    const tbody = $('#table tbody');
    tbody.replaceChildren();
    for (const id of order) {
      const r = results.get(id);
      const tr = document.createElement('tr');
      const cells = [
        ['status ' + r.status, r.status.toUpperCase()],
        ['label', `${id}  ${r.label}`],
        ['ms', r.ms == null ? '' : `${r.ms} ms`],
        ['detail', r.detail],
      ];
      for (const [cls, text] of cells) {
        const td = document.createElement('td');
        td.className = cls;
        td.textContent = text;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    $('#report').value = reportText();
  }

  function reportText() {
    const lines = [
      `Drop reachability probe (${VERSION}), ${new Date().toISOString()}`,
      `Page: ${location.origin}${location.pathname}`,
      `UA: ${navigator.userAgent}`,
      `Supabase: ${sbHostDescr()}`,
      '',
    ];
    for (const id of order) {
      const r = results.get(id);
      const tag = `[${r.status.toUpperCase()}]`.padEnd(10);
      const ms = r.ms == null ? '' : ` ${r.ms} ms`;
      lines.push(`${tag}${id.padEnd(5)}${r.label}${ms}${r.detail ? ' | ' + r.detail : ''}`);
    }
    return lines.join('\n');
  }

  // ---------- config ----------
  function readConfig() {
    const cfg = window.PROBE_CONFIG || {};
    const hash = new URLSearchParams(location.hash.slice(1));
    const url = (hash.get('url') || cfg.supabaseUrl || '').trim();
    const key = (hash.get('key') || cfg.supabaseKey || '').trim();
    if (url) $('#sb-url').value = url;
    if (key) $('#sb-key').value = key;
  }

  function sbConfig() {
    const url = $('#sb-url').value.trim().replace(/\/+$/, '');
    const key = $('#sb-key').value.trim();
    return { url, key };
  }

  function keyKind(key) {
    if (!key) return 'none';
    if (key.startsWith('eyJ')) return 'legacy anon JWT';
    if (key.startsWith('sb_publishable_')) return 'publishable key';
    if (key.startsWith('sb_secret_')) return 'SECRET KEY (do not use here)';
    return 'unknown key format';
  }

  function sbHostDescr() {
    const { url, key } = sbConfig();
    if (!url) return 'not configured';
    try { return `${new URL(url).host} (key: ${keyKind(key)})`; } catch { return 'invalid URL'; }
  }

  function sbHeaders(key) {
    const h = { apikey: key };
    // Legacy anon keys are JWTs and go in Authorization too; publishable keys must not.
    if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
    return h;
  }

  // ---------- helpers ----------
  const now = () => performance.now();

  function errText(e) {
    if (!e) return 'unknown error';
    if (e.name === 'AbortError' || e.name === 'TimeoutError') return `timeout after ${TIMEOUT_MS / 1000}s`;
    return `${e.name || 'Error'}: ${e.message || e}`;
  }

  async function timedFetch(url, init) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      return await fetch(url, { cache: 'no-store', credentials: 'omit', ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function httpCheck(id, label, url, headers) {
    set(id, label, 'pending', null, 'running...');
    const t0 = now();
    try {
      const res = await timedFetch(url, { headers });
      set(id, label, 'pass', now() - t0, `HTTP ${res.status} (reachable)`);
    } catch (e) {
      const ms = now() - t0;
      // Diagnostic only: an opaque no-cors request tells a CORS/proxy problem
      // apart from a network-level block. It does not change the verdict.
      let diag;
      try {
        await timedFetch(url, { mode: 'no-cors' });
        diag = 'no-cors request got through, so likely CORS or proxy interference';
      } catch (e2) {
        diag = `no-cors also failed (${errText(e2)}), so likely a network-level block`;
      }
      set(id, label, 'fail', ms, `${errText(e)}; ${diag}`);
    }
  }

  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  // ---------- network checks ----------
  function checkGitHub() {
    return httpCheck('1', 'api.github.com GET /zen (no auth)', 'https://api.github.com/zen', undefined);
  }

  function supabaseMissing(ids) {
    for (const [id, label] of ids) set(id, label, 'fail', null, 'skipped: Supabase URL and key not set');
  }

  function checkSupabaseRest({ url, key }) {
    return httpCheck('2', 'Supabase REST GET /rest/v1/', `${url}/rest/v1/`, sbHeaders(key));
  }

  function checkSupabaseStorage({ url, key }) {
    return httpCheck('3', 'Supabase Storage GET /storage/v1/bucket', `${url}/storage/v1/bucket`, sbHeaders(key));
  }

  // Supabase Realtime speaks the Phoenix channel protocol (JSON serializer, vsn 1.0.0).
  function checkRealtime({ url, key }) {
    const L = {
      a: ['4a', 'Realtime websocket opens'],
      b: ['4b', 'Realtime join random broadcast channel'],
      c: ['4c', `Realtime self-broadcast round trip (${RTT_SAMPLES} samples)`],
    };
    set(...L.a, 'pending', null, 'running...');
    set(...L.b, 'pending', null, 'waiting for 4a');
    set(...L.c, 'pending', null, 'waiting for 4b');

    return new Promise((resolve) => {
      const wsUrl = `${url.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(key)}&vsn=1.0.0`;
      const topic = `realtime:probe-${crypto.getRandomValues(new Uint32Array(2)).join('')}`;
      const isJwt = key.startsWith('eyJ');
      let ws;
      let stage = 'open';
      let ref = 0;
      let joinRef = null;
      let timer = null;
      let tStage = now();
      const rtts = [];
      let pending = null; // { nonce, t0 }
      let heartbeat = null;

      const finish = () => {
        clearTimeout(timer);
        clearInterval(heartbeat);
        try {
          if (ws && ws.readyState === WebSocket.OPEN) {
            send({ topic, event: 'phx_leave', payload: {}, ref: String(++ref), join_ref: joinRef });
            ws.close(1000, 'probe done');
          }
        } catch { /* ignore */ }
        resolve();
      };

      const failRest = (fromStage, reason) => {
        const stages = ['open', 'join', 'rtt'];
        const keys = { open: 'a', join: 'b', rtt: 'c' };
        const idx = stages.indexOf(fromStage);
        set(...L[keys[stages[idx]]], 'fail', now() - tStage, reason);
        for (const s of stages.slice(idx + 1)) set(...L[keys[s]], 'fail', null, `skipped: ${stages[idx]} step failed`);
        stage = 'done';
        finish();
      };

      const arm = (what) => {
        clearTimeout(timer);
        timer = setTimeout(() => failRest(stage, `timeout after ${TIMEOUT_MS / 1000}s waiting for ${what}`), TIMEOUT_MS);
      };

      const send = (msg) => ws.send(JSON.stringify(msg));

      const ping = () => {
        const nonce = crypto.getRandomValues(new Uint32Array(1))[0];
        pending = { nonce, t0: now() };
        send({ topic, event: 'broadcast', payload: { type: 'broadcast', event: 'probe', payload: { nonce } }, ref: String(++ref), join_ref: joinRef });
        arm('self-broadcast echo');
      };

      try {
        ws = new WebSocket(wsUrl);
      } catch (e) {
        failRest('open', errText(e));
        return;
      }
      arm('websocket open');

      ws.onopen = () => {
        set(...L.a, 'pass', now() - tStage, 'websocket open');
        stage = 'join';
        tStage = now();
        set(...L.b, 'pending', null, 'running...');
        heartbeat = setInterval(() => send({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++ref) }), 25000);
        joinRef = String(++ref);
        const payload = { config: { broadcast: { self: true, ack: false }, presence: { key: '' }, private: false } };
        if (isJwt) payload.access_token = key;
        send({ topic, event: 'phx_join', payload, ref: joinRef, join_ref: joinRef });
        arm('join reply');
      };

      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (stage === 'join' && msg.topic === topic && msg.event === 'phx_reply' && msg.ref === joinRef) {
          if (msg.payload && msg.payload.status === 'ok') {
            set(...L.b, 'pass', now() - tStage, `joined ${topic}`);
            stage = 'rtt';
            tStage = now();
            set(...L.c, 'pending', null, 'running...');
            ping();
          } else {
            failRest('join', `join rejected: ${JSON.stringify(msg.payload)}`);
          }
          return;
        }
        if (stage === 'rtt' && msg.topic === topic && msg.event === 'broadcast' && pending
            && msg.payload && msg.payload.payload && msg.payload.payload.nonce === pending.nonce) {
          rtts.push(now() - pending.t0);
          pending = null;
          if (rtts.length < RTT_SAMPLES) {
            ping();
          } else {
            clearTimeout(timer);
            const r = (x) => Math.round(x);
            set(...L.c, 'pass', median(rtts), `median ${r(median(rtts))} ms, min ${r(Math.min(...rtts))}, max ${r(Math.max(...rtts))}`);
            stage = 'done';
            finish();
          }
          return;
        }
        if (msg.topic === topic && (msg.event === 'phx_error' || msg.event === 'phx_close') && stage !== 'done') {
          failRest(stage, `server sent ${msg.event}: ${JSON.stringify(msg.payload)}`);
        }
      };

      ws.onerror = () => { /* details arrive in onclose */ };

      ws.onclose = (ev) => {
        if (stage === 'done') return;
        failRest(stage, `websocket closed (code ${ev.code}${ev.reason ? ', ' + ev.reason : ''}${ev.code === 1006 ? ', abnormal: blocked or refused' : ''})`);
      };
    });
  }

  // ---------- browser capability checks ----------
  async function capCrypto() {
    const id = '5a';
    const label = 'crypto.subtle (AES-GCM-256 + SHA-256 round trip)';
    if (!window.isSecureContext) return set(id, label, 'fail', null, 'not a secure context');
    if (!(window.crypto && crypto.subtle)) return set(id, label, 'fail', null, 'crypto.subtle missing');
    try {
      const t0 = now();
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const aad = new TextEncoder().encode('item:probe:envelope');
      const pt = new TextEncoder().encode('drop-v1-key-check');
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, pt);
      const back = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct);
      await crypto.subtle.digest('SHA-256', pt);
      const ok = new TextDecoder().decode(back) === 'drop-v1-key-check';
      set(id, label, ok ? 'pass' : 'fail', now() - t0, ok ? 'ok' : 'decrypt mismatch');
    } catch (e) {
      set(id, label, 'fail', null, errText(e));
    }
  }

  async function capPbkdf2() {
    const id = '5b';
    const label = 'PBKDF2-SHA256 600k iterations (unlock cost)';
    if (!(window.crypto && crypto.subtle)) return set(id, label, 'fail', null, 'crypto.subtle missing');
    set(id, label, 'pending', null, 'running...');
    try {
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode('probe passphrase'), 'PBKDF2', false, ['deriveKey']);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const t0 = now();
      await crypto.subtle.deriveKey(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
      );
      set(id, label, 'pass', now() - t0, 'time to derive the vault key once');
    } catch (e) {
      set(id, label, 'fail', null, errText(e));
    }
  }

  async function capCompression() {
    const id = '5c';
    const label = 'CompressionStream / DecompressionStream (gzip round trip)';
    if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
      return set(id, label, 'fail', null, `CompressionStream ${typeof CompressionStream}, DecompressionStream ${typeof DecompressionStream}`);
    }
    try {
      const t0 = now();
      const input = new TextEncoder().encode('drop '.repeat(20000));
      const gz = await new Response(new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      const out = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      const ok = out.byteLength === input.byteLength;
      set(id, label, ok ? 'pass' : 'fail', now() - t0, `${input.byteLength} B -> ${gz.byteLength} B gzip${ok ? '' : ', length mismatch after decompress'}`);
    } catch (e) {
      set(id, label, 'fail', null, errText(e));
    }
  }

  async function makeTestBitmap() {
    // Draw on a regular canvas, then decode the PNG with createImageBitmap.
    const c = document.createElement('canvas');
    c.width = 64; c.height = 48;
    const g = c.getContext('2d');
    g.fillStyle = '#3a7'; g.fillRect(0, 0, 64, 48);
    g.fillStyle = '#fff'; g.fillRect(8, 8, 20, 20);
    const png = await new Promise((res) => c.toBlob(res, 'image/png'));
    return createImageBitmap(png);
  }

  async function encodeWebp(bitmap, w, h) {
    // Prefer OffscreenCanvas; fall back to a DOM canvas.
    if (typeof OffscreenCanvas !== 'undefined') {
      const oc = new OffscreenCanvas(w, h);
      oc.getContext('2d').drawImage(bitmap, 0, 0, w, h);
      const blob = await oc.convertToBlob({ type: 'image/webp', quality: 0.85 });
      return { blob, via: 'OffscreenCanvas.convertToBlob' };
    }
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise((res) => c.toBlob(res, 'image/webp', 0.85));
    return { blob, via: 'HTMLCanvasElement.toBlob' };
  }

  async function capImage() {
    set('5d', 'createImageBitmap', typeof createImageBitmap === 'function' ? 'pass' : 'fail', null, typeof createImageBitmap);
    set('5e', 'OffscreenCanvas', typeof OffscreenCanvas !== 'undefined' ? 'pass' : 'fail', null, typeof OffscreenCanvas);
    const id = '5f';
    const label = 'WebP encoding';
    if (typeof createImageBitmap !== 'function') return set(id, label, 'fail', null, 'skipped: no createImageBitmap');
    try {
      const t0 = now();
      const bmp = await makeTestBitmap();
      const { blob, via } = await encodeWebp(bmp, bmp.width, bmp.height);
      bmp.close && bmp.close();
      const ok = blob && blob.type === 'image/webp';
      set(id, label, ok ? 'pass' : 'fail', now() - t0, ok ? `${via} -> image/webp, ${blob.size} B` : `${via} returned ${blob ? blob.type : 'null'} (browser cannot encode WebP)`);
    } catch (e) {
      set(id, label, 'fail', null, errText(e));
    }
  }

  function capNotification() {
    const id = '5g';
    const label = 'Notification permission state';
    if (typeof Notification === 'undefined') return set(id, label, 'fail', null, 'Notification API missing');
    set(id, label, 'info', null, `permission: ${Notification.permission} (not requested by the probe)`);
  }

  async function capClipboard(fromClick) {
    const id = '5h';
    const label = 'navigator.clipboard.writeText';
    if (!(navigator.clipboard && navigator.clipboard.writeText)) return set(id, label, 'fail', null, 'API missing');
    try {
      const t0 = now();
      // writeText can hang on a permission prompt; never let it stall the run.
      await Promise.race([
        navigator.clipboard.writeText('drop probe clipboard test'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('no answer within 3s (permission prompt?)')), 3000)),
      ]);
      set(id, label, 'pass', now() - t0, `write ok${fromClick ? ' (from click)' : ' (no click needed)'}`);
    } catch (e) {
      set(id, label, fromClick ? 'fail' : 'pending', null,
        fromClick ? errText(e) : `${errText(e)}; press "Test clipboard write" to retry with a click`);
    }
  }

  function capStorage() {
    for (const [id, name] of [['5i', 'localStorage'], ['5j', 'sessionStorage']]) {
      try {
        const s = window[name];
        const k = '__drop_probe__';
        s.setItem(k, '1');
        const ok = s.getItem(k) === '1';
        s.removeItem(k);
        set(id, `${name} writable`, ok ? 'pass' : 'fail', null, ok ? 'ok (test key removed)' : 'read-back mismatch');
      } catch (e) {
        set(id, `${name} writable`, 'fail', null, errText(e));
      }
    }
  }

  function capMisc() {
    set('5k', 'IntersectionObserver', typeof IntersectionObserver === 'function' ? 'pass' : 'fail', null, typeof IntersectionObserver);
    // Keep an earlier paste result if there is one.
    if (!results.has('5l')) set('5l', 'Paste-event image read', 'pending', null, 'paste a screenshot into the box above');
  }

  // ---------- paste test ----------
  let previewUrl = null;

  async function onPaste(e) {
    const id = '5l';
    const label = 'Paste-event image read';
    const items = e.clipboardData ? Array.from(e.clipboardData.items || []) : [];
    const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
    if (!imgItem) {
      const kinds = items.map((it) => `${it.kind}:${it.type}`).join(', ') || 'none';
      set(id, label, 'fail', null, `no image in paste (clipboard items: ${kinds})`);
      return;
    }
    e.preventDefault();
    const t0 = now();
    const file = imgItem.getAsFile();
    if (!file) return set(id, label, 'fail', null, `getAsFile() returned null for ${imgItem.type}`);
    let detail = `${file.type}, ${file.size} B`;
    try {
      const bmp = await createImageBitmap(file);
      detail += `, ${bmp.width}x${bmp.height}`;
      try {
        const long = Math.max(bmp.width, bmp.height);
        const scale = long > 2560 ? 2560 / long : 1;
        const w = Math.round(bmp.width * scale);
        const h = Math.round(bmp.height * scale);
        const { blob } = await encodeWebp(bmp, w, h);
        if (blob && blob.type === 'image/webp') {
          const pct = Math.round((1 - blob.size / file.size) * 100);
          detail += `; WebP q0.85 ${w}x${h} = ${blob.size} B (${pct}% smaller)`;
        } else {
          detail += `; WebP encode unavailable (${blob ? blob.type : 'null'})`;
        }
      } catch (e2) {
        detail += `; WebP encode failed: ${errText(e2)}`;
      }
      bmp.close && bmp.close();
    } catch (e1) {
      detail += `; decode failed: ${errText(e1)}`;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    const img = $('#paste-preview');
    img.src = previewUrl;
    img.hidden = false;
    set(id, label, 'pass', now() - t0, detail);
  }

  // ---------- run ----------
  let running = false;

  async function runAll() {
    if (running) return;
    running = true;
    $('#run').disabled = true;
    try {
      const sb = sbConfig();
      const sbOk = /^https:\/\/[^/]+\.supabase\.co$/.test(sb.url) && sb.key;

      const net = [checkGitHub()];
      if (sbOk) {
        net.push(checkSupabaseRest(sb), checkSupabaseStorage(sb), checkRealtime(sb));
      } else {
        supabaseMissing([
          ['2', 'Supabase REST GET /rest/v1/'],
          ['3', 'Supabase Storage GET /storage/v1/bucket'],
          ['4a', 'Realtime websocket opens'],
          ['4b', 'Realtime join random broadcast channel'],
          ['4c', 'Realtime self-broadcast round trip'],
        ]);
        if (sb.url && !/^https:\/\/[^/]+\.supabase\.co$/.test(sb.url)) {
          set('2', 'Supabase REST GET /rest/v1/', 'fail', null, 'skipped: URL must look like https://<ref>.supabase.co');
        }
      }
      await Promise.all(net);

      await capCrypto();
      const pbkdf2 = capPbkdf2(); // slowest; row 5b shows as pending meanwhile
      await capCompression();
      await capImage();
      capNotification();
      const clip = capClipboard(false); // may wait on a prompt; don't block the rest
      capStorage();
      capMisc();
      await Promise.all([pbkdf2, clip]);
    } finally {
      running = false;
      $('#run').disabled = false;
    }
  }

  async function copyReport() {
    const text = $('#report').value;
    const status = $('#copy-status');
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = 'copied';
    } catch {
      $('#report').select();
      status.textContent = 'clipboard blocked: text selected, press Cmd/Ctrl+C';
    }
  }

  readConfig();
  $('#run').addEventListener('click', runAll);
  $('#clip').addEventListener('click', () => capClipboard(true));
  $('#copy').addEventListener('click', copyReport);
  $('#paste').addEventListener('paste', onPaste);
  runAll();
})();
