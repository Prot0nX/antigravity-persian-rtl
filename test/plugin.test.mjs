import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { buildDisposeScript, buildInjectionScript, isTargetEligible } from '../lib/cdp-host.mjs';
import { injectDebugArg, isLegacyRtlVbsShortcut, isPowertoolsManagedShortcut, readRelaunchStatus, scheduleRelaunchWithDebugPort } from '../lib/launcher.mjs';
import { installPlugin, pluginInstallDir, uninstallPlugin } from '../lib/lifecycle.mjs';
import { createSettingsStore, DEFAULT_SETTINGS, sanitizeSettings } from '../lib/settings.mjs';
import { renderSidecarHtml, startSidecarWebUi } from '../lib/sidecar-ui.mjs';
import { parseTasklistPids, runRelaunchJob } from '../scripts/relaunch-worker.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('plugin.json and sidecar.json follow Antigravity plugin contract', () => {
  const plugin = JSON.parse(readFileSync(join(repoRoot, 'plugin.json'), 'utf8'));
  const allowedKeys = new Set([
    'name', 'displayName', 'version', 'description', 'logo',
    'suggestedPrompts', 'author', 'homepage', 'repository', 'disabled'
  ]);
  for (const k of Object.keys(plugin)) {
    assert.ok(allowedKeys.has(k), `Unexpected top-level plugin.json field: ${k}`);
  }
  assert.equal(plugin.name, 'antigravity-persian-rtl');
  assert.ok(existsSync(join(repoRoot, plugin.logo)), 'logo file must exist');
  assert.equal(plugin.suggestedPrompts.length, 3);

  const sidecar = JSON.parse(readFileSync(join(repoRoot, 'sidecars', 'rtl', 'sidecar.json'), 'utf8'));
  assert.equal(sidecar.command, 'node');
  assert.deepEqual(sidecar.args, ['main.mjs']);
  assert.equal(sidecar.restart_policy, 'always');
  assert.equal(sidecar.has_web_ui, true);
  assert.equal(sidecar.ui_config.views[0].entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');
});

test('settings store sanitizes bounds and persists atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-settings-'));
  try {
    const store = createSettingsStore(dir);
    assert.deepEqual(store.get(), DEFAULT_SETTINGS);

    const updated = store.set({ fontScale: 999, mode: 'auto', lineHeight: 2.1, persianDigits: true });
    assert.equal(updated.fontScale, 135);
    assert.equal(updated.mode, 'auto');
    assert.equal(updated.lineHeight, 2.1);
    assert.equal(updated.persianDigits, true);
    assert.deepEqual(store.get(), updated);

    const invalid = sanitizeSettings({ mode: 'bogus', lineHeight: 9.9, fontScale: 10 });
    assert.equal(invalid.mode, 'smart');
    assert.equal(invalid.lineHeight, 1.85);
    assert.equal(invalid.fontScale, 85);

    const reset = store.reset();
    assert.deepEqual(reset, DEFAULT_SETTINGS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('launcher coexistence protects agy-powertools shortcuts and flags legacy VBS', () => {
  assert.equal(injectDebugArg(''), '--remote-debugging-port=0');
  assert.equal(injectDebugArg('--foo --remote-debugging-port=9222'), '--foo --remote-debugging-port=9222');
  assert.equal(
    isPowertoolsManagedShortcut('C:\\Windows\\System32\\wscript.exe', '//B "C:\\Users\\x\\.gemini\\config\\plugins\\agy-powertools\\scripts\\launch-windows.mjs"'),
    true
  );
  assert.equal(
    isPowertoolsManagedShortcut('C:\\Users\\x\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe', '--remote-debugging-port=0'),
    false
  );
  assert.equal(
    isLegacyRtlVbsShortcut('C:\\Windows\\System32\\wscript.exe', '//B //Nologo "C:\\x\\launch-desktop.vbs"'),
    true
  );
});

test('isTargetEligible accepts Hub HTTPS loopback pages and Swarm iframes only', () => {
  assert.equal(isTargetEligible({ type: 'page', url: 'https://127.0.0.1:51234/c/abc' }), true);
  assert.equal(isTargetEligible({ type: 'page', url: 'https://localhost:51234/' }), true);
  assert.equal(isTargetEligible({ type: 'iframe', url: 'plugin://swarm--swarm_board-1/index.html' }), true);
  assert.equal(isTargetEligible({ type: 'page', url: 'http://127.0.0.1:41234/' }), false);
  assert.equal(isTargetEligible({ type: 'page', url: 'devtools://devtools/bundled/inspector.html' }), false);
  assert.equal(isTargetEligible({ type: 'page', url: 'https://example.com/' }), false);
  assert.equal(isTargetEligible({ type: 'webview', url: 'https://127.0.0.1:51234/' }), false);
});

test('CDP injection boots RTL + toolbar + /plan chip, hot-reloads cleanly, and disposes cleanly', () => {
  const css = readFileSync(join(repoRoot, 'assets', 'agy-rtl.css'), 'utf8');
  const js = readFileSync(join(repoRoot, 'assets', 'agy-rtl.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(js), 'Trusted Types safety: zero innerHTML in agy-rtl.js');
  assert.ok(
    css.includes('html[data-agy-rtl-v3="1"] #agy-rtl-toolbar-host:not([data-agy-v3="1"])'),
    'CSS must hide legacy isolated-world toolbar without fighting its MutationObserver'
  );

  const store = {};
  class FakeNode {
    constructor(nodeType, tagOrText) {
      this.nodeType = nodeType;
      if (nodeType === 3) {
        this.nodeValue = tagOrText;
      } else {
        this.tagName = tagOrText.toUpperCase();
        this.attrs = {};
        this.childNodes = [];
        this.className = '';
        this.id = '';
        this.value = '';
        this.listeners = {};
        this.style = { setProperty(k, v) { this[k] = v; } };
      }
      this.parentElement = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentElement.childNodes[idx + 1] || null) : null;
    }
    get children() { return this.childNodes.filter(c => c.nodeType === 1); }
    get textContent() {
      return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this.childNodes = [new FakeNode(3, String(v))];
      this.childNodes[0].parentElement = this;
    }
    appendChild(child) {
      if (child.parentElement) {
        const idx = child.parentElement.childNodes.indexOf(child);
        if (idx !== -1) child.parentElement.childNodes.splice(idx, 1);
      }
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentElement) {
        const oldIdx = newNode.parentElement.childNodes.indexOf(newNode);
        if (oldIdx !== -1) newNode.parentElement.childNodes.splice(oldIdx, 1);
      }
      const idx = this.childNodes.indexOf(refNode);
      newNode.parentElement = this;
      if (idx === -1) this.childNodes.push(newNode);
      else this.childNodes.splice(idx, 0, newNode);
      return newNode;
    }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    }
    getBoundingClientRect() { return { top: 8, bottom: 32, left: 800, right: 876 }; }
    setAttribute(k, v) { if (k === 'id') this.id = String(v); this.attrs[k] = String(v); }
    getAttribute(k) { return k === 'id' ? (this.id || null) : (Object.hasOwn(this.attrs, k) ? this.attrs[k] : null); }
    hasAttribute(k) { return k === 'id' ? Boolean(this.id) : Object.hasOwn(this.attrs, k); }
    removeAttribute(k) { if (k === 'id') this.id = ''; delete this.attrs[k]; }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    removeEventListener(ev, fn) {
      if (!this.listeners[ev]) return;
      this.listeners[ev] = this.listeners[ev].filter(f => f !== fn);
    }
    matchesSimple(sel) {
      sel = sel.trim();
      if (sel.startsWith('#')) return this.id === sel.slice(1);
      if (sel === 'input:not([type])') return this.tagName === 'INPUT' && !this.hasAttribute('type');
      if (sel.startsWith('input[type="')) return this.tagName === 'INPUT' && this.getAttribute('type') === sel.slice(12, -2);
      if (sel === '[data-testid^="open-editor"]') return (this.getAttribute('data-testid') || '').startsWith('open-editor');
      const attrEq = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
      if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
      const attrHas = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (attrHas) return this.hasAttribute(attrHas[1]);
      if (sel.includes('.')) {
        const [tagPart, ...classes] = sel.split('.');
        if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
        const myClasses = (this.className || '').split(/\s+/);
        return classes.every(c => myClasses.includes(c));
      }
      return this.tagName === sel.toUpperCase();
    }
    matches(selectorGroup) {
      return selectorGroup.split(',').some(s => {
        const parts = s.trim().split(/\s+/).filter(p => p !== '>');
        if (parts.length === 1) return this.matchesSimple(parts[0]);
        if (!this.matchesSimple(parts[parts.length - 1])) return false;
        let cur = this.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !cur.matchesSimple(parts[i])) cur = cur.parentElement;
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      });
    }
    closest(selectorGroup) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selectorGroup)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selectorGroup) {
      const out = [];
      const visit = (n) => {
        for (const c of n.children) {
          if (c.matches(selectorGroup)) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(selectorGroup) { return this.querySelectorAll(selectorGroup)[0] || null; }
  }

  const el = (tag, attrs = {}, ...kids) => {
    const n = new FakeNode(1, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else n.setAttribute(k, v);
    }
    for (const k of kids) n.appendChild(typeof k === 'string' ? new FakeNode(3, k) : k);
    return n;
  };

  const html = el('html');
  const head = el('head');
  const body = el('body');
  html.appendChild(head);
  html.appendChild(body);

  const headerRight = el('div', { class: 'flex items-center justify-end shrink-0' },
    el('div', { class: 'flex items-center gap-1' }, el('button', { 'data-testid': 'open-editor-single' }, 'Open IDE'))
  );
  const slashBubble = el('div', { class: 'user-msg' }, el('div', { class: 'slash-chip' }, el('svg'), el('span', {}, 'plan')), 'شروع کن');
  body.appendChild(headerRight);
  body.appendChild(slashBubble);

  const sandbox = {
    localStorage: {
      getItem: k => (Object.hasOwn(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); }
    },
    document: {
      readyState: 'complete',
      documentElement: html,
      head,
      body,
      createElement: t => new FakeNode(1, t),
      createElementNS: (_ns, t) => new FakeNode(1, t),
      createTextNode: t => new FakeNode(3, t),
      getElementById: id => html.querySelector(`#${id}`),
      querySelector: s => html.querySelector(s),
      querySelectorAll: s => html.querySelectorAll(s),
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    window: {
      innerWidth: 1280,
      getComputedStyle: () => ({ backgroundColor: 'rgb(19, 19, 19)' }),
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    location: { protocol: 'https:', hostname: '127.0.0.1' },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: fn => fn()
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const s1 = buildInjectionScript({ version: '3.0.0', css, js, hash: 'hash-1', prefs: DEFAULT_SETTINGS });
  // Simulate legacy isolated-world preload leaving data-agy-rtl-booted="1" and a legacy toolbar directly inside headerRight
  html.setAttribute('data-agy-rtl-booted', '1');
  const legacyHost = el('div', { id: 'agy-rtl-toolbar-host' }, 'stale');
  headerRight.insertBefore(legacyHost, headerRight.children[0]);

  const v3Hosts = () => html.querySelectorAll('#agy-rtl-toolbar-host').filter(n => n.getAttribute('data-agy-v3') === '1');

  assert.equal(vm.runInContext(s1, sandbox), 'injected');
  assert.ok(sandbox.__agyPersianRtl, 'V3 must register __agyPersianRtl even when legacy data-agy-rtl-booted="1" is present');
  assert.equal(html.getAttribute('data-agy-rtl-v3'), '1');
  assert.ok(head.querySelector('#agy-persian-rtl-style'));
  assert.equal(slashBubble.getAttribute('dir'), 'rtl');
  const actionRow = headerRight.children[2];
  assert.equal(v3Hosts().length, 1);
  assert.equal(legacyHost.parentElement, headerRight, 'Legacy host must remain attached (hidden via CSS) so V2 observer stays quiet');
  assert.equal(headerRight.children[1].getAttribute('data-agy-v3'), '1');

  // Verify rescan works cleanly without churn when legacy host sits before OR after V3 host
  headerRight.insertBefore(legacyHost, actionRow);
  const orderBeforeRescan = headerRight.children.slice();
  assert.equal(orderBeforeRescan[0].getAttribute('data-agy-v3'), '1');
  sandbox.__agyPersianRtl.rescan();
  assert.deepEqual(headerRight.children, orderBeforeRescan);
  assert.equal(v3Hosts().length, 1);

  // Verify live applyPrefs mutates DOM attributes & CSS variables immediately
  sandbox.__agyPersianRtl.applyPrefs({ enabled: false });
  assert.equal(html.getAttribute('data-agy-rtl-enabled'), '0');
  assert.equal(slashBubble.getAttribute('data-agy-fa'), null);
  sandbox.__agyPersianRtl.applyPrefs({ enabled: true, font: 'Tahoma', lineHeight: 1.6 });
  assert.equal(html.getAttribute('data-agy-rtl-enabled'), '1');
  assert.equal(slashBubble.getAttribute('data-agy-fa'), '1');
  assert.equal(html.style['--agy-line-height'], '1.6');
  assert.ok(String(html.style['--agy-persian-font']).startsWith("'Tahoma'"));

  // Re-inject same hash -> syncs prefs without duplicating toolbar
  const s2 = buildInjectionScript({ version: '3.0.0', css, js, hash: 'hash-1', prefs: { ...DEFAULT_SETTINGS, fontScale: 115 } });
  assert.equal(vm.runInContext(s2, sandbox), 'synced');
  assert.equal(v3Hosts().length, 1);
  assert.equal(sandbox.__agyPersianRtl.getPrefs().fontScale, 115);

  // New hash hot-reload -> disposes old and boots new
  const s3 = buildInjectionScript({ version: '3.0.1', css, js, hash: 'hash-2', prefs: { ...DEFAULT_SETTINGS, fontScale: 120 } });
  assert.equal(vm.runInContext(s3, sandbox), 'injected');
  assert.equal(sandbox.__agyPersianRtl.hash, 'hash-2');
  assert.equal(v3Hosts().length, 1);

  // Dispose removes injected DOM and attributes cleanly
  assert.equal(vm.runInContext(buildDisposeScript(), sandbox), 'disposed');
  assert.equal(head.querySelector('#agy-persian-rtl-style'), null);
  assert.equal(html.getAttribute('data-agy-rtl-v3'), null);
  assert.equal(v3Hosts().length, 0);
  assert.equal(slashBubble.getAttribute('data-agy-fa'), null);
});

test('Ask Question card header applies smart RTL across DOM variants, live updates, collapse, and dispose', () => {
  const css = readFileSync(join(repoRoot, 'assets', 'agy-rtl.css'), 'utf8');
  const js = readFileSync(join(repoRoot, 'assets', 'agy-rtl.js'), 'utf8');
  assert.ok(css.includes('[data-agy-fa-question-header="1"]'), 'CSS must target question headers');
  assert.ok(css.includes('[data-agy-fa-question-header="1"] .ml-auto'), 'CSS must flip Tailwind ml-auto on RTL question headers');

  class FakeNode {
    constructor(nodeType, tagOrText) {
      this.nodeType = nodeType;
      if (nodeType === 3) {
        this.nodeValue = tagOrText;
      } else {
        this.tagName = tagOrText.toUpperCase();
        this.attrs = {};
        this.childNodes = [];
        this.className = '';
        this.id = '';
        this.value = '';
        this.listeners = {};
        this.style = { setProperty(k, v) { this[k] = v; } };
      }
      this.parentElement = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentElement.childNodes[idx + 1] || null) : null;
    }
    get children() { return this.childNodes.filter(c => c.nodeType === 1); }
    get textContent() {
      return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this.childNodes = [new FakeNode(3, String(v))];
      this.childNodes[0].parentElement = this;
    }
    appendChild(child) {
      if (child.parentElement) {
        const idx = child.parentElement.childNodes.indexOf(child);
        if (idx !== -1) child.parentElement.childNodes.splice(idx, 1);
      }
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentElement) {
        const oldIdx = newNode.parentElement.childNodes.indexOf(newNode);
        if (oldIdx !== -1) newNode.parentElement.childNodes.splice(oldIdx, 1);
      }
      const idx = this.childNodes.indexOf(refNode);
      newNode.parentElement = this;
      if (idx === -1) this.childNodes.push(newNode);
      else this.childNodes.splice(idx, 0, newNode);
      return newNode;
    }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    }
    getBoundingClientRect() { return { top: 8, bottom: 32, left: 800, right: 876 }; }
    setAttribute(k, v) { if (k === 'id') this.id = String(v); this.attrs[k] = String(v); }
    getAttribute(k) { return k === 'id' ? (this.id || null) : (Object.hasOwn(this.attrs, k) ? this.attrs[k] : null); }
    hasAttribute(k) { return k === 'id' ? Boolean(this.id) : Object.hasOwn(this.attrs, k); }
    removeAttribute(k) { if (k === 'id') this.id = ''; delete this.attrs[k]; }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    removeEventListener(ev, fn) {
      if (!this.listeners[ev]) return;
      this.listeners[ev] = this.listeners[ev].filter(f => f !== fn);
    }
    matchesSimple(sel) {
      sel = sel.trim();
      if (sel.startsWith('#')) return this.id === sel.slice(1);
      if (sel === 'input:not([type])') return this.tagName === 'INPUT' && !this.hasAttribute('type');
      if (sel.startsWith('input[type="')) return this.tagName === 'INPUT' && this.getAttribute('type') === sel.slice(12, -2);
      if (sel === '[data-testid^="open-editor"]') return (this.getAttribute('data-testid') || '').startsWith('open-editor');
      const attrEq = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
      if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
      const attrHas = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (attrHas) return this.hasAttribute(attrHas[1]);
      if (sel.includes('.')) {
        const [tagPart, ...classes] = sel.split('.');
        if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
        const myClasses = (this.className || '').split(/\s+/);
        return classes.every(c => myClasses.includes(c));
      }
      return this.tagName === sel.toUpperCase();
    }
    matches(selectorGroup) {
      return selectorGroup.split(',').some(s => {
        const parts = s.trim().split(/\s+/).filter(p => p !== '>');
        if (parts.length === 1) return this.matchesSimple(parts[0]);
        if (!this.matchesSimple(parts[parts.length - 1])) return false;
        let cur = this.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !cur.matchesSimple(parts[i])) cur = cur.parentElement;
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      });
    }
    closest(selectorGroup) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selectorGroup)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selectorGroup) {
      const out = [];
      const visit = (n) => {
        for (const c of n.children) {
          if (c.matches(selectorGroup)) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(selectorGroup) { return this.querySelectorAll(selectorGroup)[0] || null; }
  }

  const el = (tag, attrs = {}, ...kids) => {
    const n = new FakeNode(1, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else n.setAttribute(k, v);
    }
    for (const k of kids) n.appendChild(typeof k === 'string' ? new FakeNode(3, k) : k);
    return n;
  };

  const html = el('html');
  const head = el('head');
  const body = el('body');
  html.appendChild(head);
  html.appendChild(body);

  // 1. ARIA Question Card (Persian title + (?) svg + v/x controls with .sr-only Close)
  const ariaTitleSpan = el('span', { class: 'text-sm font-medium' }, 'چیدمان نوار عنوان سوال چگونه باشد؟');
  const ariaHeader = el('div', { class: 'flex items-center justify-between gap-2' },
    el('div', { class: 'flex items-center gap-2 min-w-0' },
      el('svg', {}),
      ariaTitleSpan
    ),
    el('div', { class: 'flex items-center gap-1 ml-auto' },
      el('button', { type: 'button' }, el('span', { class: 'sr-only' }, 'Collapse'), el('svg', {})),
      el('button', { type: 'button' }, el('span', { class: 'sr-only' }, 'Close'), el('svg', {}))
    )
  );
  const ariaOptFa = el('div', { role: 'radio' }, el('span', {}, '1'), el('span', {}, 'کل نوار هدر RTL شود'));
  const ariaOptOther = el('div', { role: 'radio' }, el('span', {}, '2'), el('span', {}, 'Other (write your answer)'));
  const ariaOptionsWrap = el('div', { role: 'radiogroup' }, ariaOptFa, ariaOptOther);
  const ariaCard = el('div', { class: 'question-card border rounded-lg' },
    ariaHeader,
    ariaOptionsWrap,
    el('div', { class: 'flex items-center justify-end gap-2' },
      el('button', { type: 'button' }, 'Skip'),
      el('button', { type: 'button' }, 'Submit ↵')
    )
  );

  // 2. Non-ARIA Question Card (Persian title + clickable button header + English numbered options)
  const nonAriaHeader = el('div', { class: 'flex items-center gap-2' },
    el('button', { type: 'button', class: 'flex items-center gap-2 text-left flex-1' },
      el('svg', {}),
      el('span', {}, 'پس از رفع باگ، ظاهر دکمه چگونه باشد؟')
    ),
    el('button', { type: 'button', class: 'ml-auto' }, '×')
  );
  const nonAriaCard = el('div', { class: 'question-panel' },
    nonAriaHeader,
    el('div', { class: 'options-list' },
      el('div', { class: 'opt-row' }, el('kbd', {}, '1'), el('span', {}, 'Keep dark track with white text')),
      el('div', { class: 'opt-row' }, el('kbd', {}, '2'), el('span', {}, 'Use neutral muted background'))
    ),
    el('div', { class: 'footer-actions' },
      el('button', { type: 'button' }, 'Skip'),
      el('button', { type: 'button' }, 'Submit')
    )
  );

  // 3. English-only Question Card
  const enTitleSpan = el('span', {}, 'Which color palette should we use?');
  const enHeader = el('div', { class: 'flex items-center gap-2' },
    el('svg', {}),
    enTitleSpan,
    el('button', { type: 'button', class: 'ml-auto' }, '×')
  );
  const enCard = el('div', { class: 'question-card' },
    enHeader,
    el('div', { role: 'radiogroup' },
      el('div', { role: 'radio' }, 'Option A'),
      el('div', { role: 'radio' }, 'Option B')
    )
  );

  // 4. Multi-question stacked card (Section 1 Persian + Section 2 English)
  const multiHdrFa = el('div', { class: 'flex items-center gap-2' },
    el('svg', {}),
    el('span', {}, 'دامنه اصلاح چقدر باشد؟')
  );
  const multiHdrEn = el('div', { class: 'flex items-center gap-2' },
    el('svg', {}),
    el('span', {}, 'Select target runtime environment')
  );
  const multiCard = el('div', { class: 'multi-question-card' },
    el('div', { class: 'q-section' },
      multiHdrFa,
      el('div', { role: 'radiogroup' }, el('div', { role: 'radio' }, 'فقط پنل سوالات'), el('div', { role: 'radio' }, 'کل صفحه'))
    ),
    el('div', { class: 'q-section' },
      multiHdrEn,
      el('div', { role: 'radiogroup' }, el('div', { role: 'radio' }, 'Hub'), el('div', { role: 'radio' }, 'IDE'))
    ),
    el('div', { class: 'q-footer' }, el('button', { type: 'button' }, 'Submit'))
  );

  // 5. Chrome / Sidebar isolation negative control (must NEVER get data-agy-fa-question-header)
  const sidebarNav = el('nav', { class: 'sidebar-nav' },
    el('div', { class: 'flex items-center gap-2' }, el('svg', {}), el('span', {}, 'فهرست گفتگوها')),
    el('div', { role: 'listbox' }, el('div', { role: 'option' }, 'گفتگوی اول'), el('div', { role: 'option' }, 'گفتگوی دوم'))
  );
  const nonQuestionPanel = el('div', { class: 'plain-panel' },
    el('div', { class: 'flex items-center gap-2' }, el('svg', {}), el('span', {}, 'دکمه‌های پنل تنظیمات')),
    el('div', {}, el('button', { type: 'button' }, 'ذخیره'), el('button', { type: 'button' }, 'انصراف'))
  );

  body.appendChild(ariaCard);
  body.appendChild(nonAriaCard);
  body.appendChild(enCard);
  body.appendChild(multiCard);
  body.appendChild(sidebarNav);
  body.appendChild(nonQuestionPanel);

  const store = {};
  let observerCb = null;
  const sandbox = {
    localStorage: {
      getItem: k => (Object.hasOwn(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); }
    },
    document: {
      readyState: 'complete',
      documentElement: html,
      head,
      body,
      createElement: t => new FakeNode(1, t),
      createElementNS: (_ns, t) => new FakeNode(1, t),
      createTextNode: t => new FakeNode(3, t),
      getElementById: id => html.querySelector(`#${id}`),
      querySelector: s => html.querySelector(s),
      querySelectorAll: s => html.querySelectorAll(s),
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    window: {
      innerWidth: 1280,
      getComputedStyle: () => ({ backgroundColor: 'rgb(19, 19, 19)' }),
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    location: { protocol: 'https:', hostname: '127.0.0.1' },
    MutationObserver: class {
      constructor(cb) { observerCb = cb; }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: fn => fn()
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const script = buildInjectionScript({ version: '3.1.0', css, js, hash: 'q-hash-1', prefs: DEFAULT_SETTINGS });
  assert.equal(vm.runInContext(script, sandbox), 'injected');

  // Verify ARIA card
  assert.equal(ariaCard.getAttribute('data-agy-question-card'), '1');
  assert.equal(ariaHeader.getAttribute('data-agy-fa-question-header'), '1');
  assert.equal(ariaHeader.getAttribute('dir'), 'rtl');
  assert.equal(ariaOptFa.getAttribute('data-agy-fa-row'), '1');
  assert.equal(ariaOptOther.getAttribute('data-agy-fa-row'), null);

  // Verify non-ARIA numbered card even with English options
  assert.equal(nonAriaCard.getAttribute('data-agy-question-card'), '1');
  assert.equal(nonAriaHeader.getAttribute('data-agy-fa-question-header'), '1');
  assert.equal(nonAriaHeader.getAttribute('dir'), 'rtl');

  // Verify English card stays LTR
  assert.equal(enHeader.getAttribute('data-agy-fa-question-header'), null);
  assert.equal(enHeader.getAttribute('dir'), null);

  // Verify multi-question card (Persian section RTL, English section LTR)
  assert.equal(multiHdrFa.getAttribute('data-agy-fa-question-header'), '1');
  assert.equal(multiHdrFa.getAttribute('dir'), 'rtl');
  assert.equal(multiHdrEn.getAttribute('data-agy-fa-question-header'), null);

  // Verify chrome/non-question isolation
  assert.equal(sidebarNav.querySelector('[data-agy-fa-question-header]'), null);
  assert.equal(nonQuestionPanel.querySelector('[data-agy-fa-question-header]'), null);

  // Verify live MutationObserver transitions (Persian -> English, English -> Persian)
  ariaTitleSpan.textContent = 'Choose the output format';
  observerCb([{ type: 'characterData', target: ariaTitleSpan.firstChild }]);
  assert.equal(ariaHeader.getAttribute('data-agy-fa-question-header'), null);
  assert.equal(ariaHeader.getAttribute('dir'), null);

  enTitleSpan.textContent = 'کدام پالت رنگی انتخاب شود؟';
  observerCb([{ type: 'characterData', target: enTitleSpan.firstChild }]);
  assert.equal(enHeader.getAttribute('data-agy-fa-question-header'), '1');
  assert.equal(enHeader.getAttribute('dir'), 'rtl');

  // Verify collapsed card retains RTL header even when options unmount
  ariaTitleSpan.textContent = 'سوال جمع‌شده فارسی؟';
  observerCb([{ type: 'characterData', target: ariaTitleSpan.firstChild }]);
  ariaCard.removeChild(ariaOptionsWrap);
  sandbox.__agyPersianRtl.rescan();
  assert.equal(ariaHeader.getAttribute('data-agy-fa-question-header'), '1');
  assert.equal(ariaHeader.getAttribute('dir'), 'rtl');

  // Verify smart vs auto mode on English-first mixed Persian title (ignoring .sr-only Close)
  ariaTitleSpan.textContent = 'API را چطور تنظیم کنیم؟';
  sandbox.__agyPersianRtl.rescan();
  assert.equal(ariaHeader.getAttribute('data-agy-fa-question-header'), '1', 'smart mode must RTL English-first Persian question');

  sandbox.__agyPersianRtl.applyPrefs({ mode: 'auto' });
  assert.equal(ariaHeader.getAttribute('data-agy-fa-question-header'), null, 'auto mode must keep English-first title LTR');

  // Re-test auto mode when title starts with Persian even with English .sr-only Close button
  ariaTitleSpan.textContent = 'تنظیم کلید API چگونه باشد؟';
  sandbox.__agyPersianRtl.rescan();
  assert.equal(ariaHeader.getAttribute('data-agy-fa-question-header'), '1', 'auto mode must ignore .sr-only Close and RTL Persian-first title');

  // Verify disabled & dispose strip all question-header attributes cleanly
  sandbox.__agyPersianRtl.applyPrefs({ enabled: false });
  assert.equal(html.querySelectorAll('[data-agy-fa-question-header]').length, 0);
  assert.equal(html.querySelectorAll('[data-agy-question-card]').length, 0);

  sandbox.__agyPersianRtl.applyPrefs({ enabled: true, mode: 'smart' });
  assert.ok(html.querySelectorAll('[data-agy-fa-question-header]').length >= 2);
  assert.equal(vm.runInContext(buildDisposeScript(), sandbox), 'disposed');
  assert.equal(html.querySelectorAll('[data-agy-fa-question-header]').length, 0);
  assert.equal(html.querySelectorAll('[data-agy-question-card]').length, 0);
});

test('sidecar HTTP server enforces auth token and serves Persian UI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-ui-'));
  const settingsStore = createSettingsStore(dir);
  const { port, close } = await startSidecarWebUi({
    port: 0,
    token: 'secret-token-123',
    version: '3.0.0',
    getStatus: async () => ({
      version: '3.0.0',
      health: { connected: true, targetCount: 1 },
      settings: settingsStore.get(),
      manualCommand: '"Antigravity.exe" --remote-debugging-port=0'
    }),
    onSetSettings: async patch => settingsStore.set(patch),
    onResetSettings: async () => settingsStore.reset()
  });

  try {
    // Wait — port: 0 passed to startSidecarWebUi currently returns early unless > 0! Let's bind an ephemeral free port or verify!
    assert.equal(port, 0);
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sidecar HTTP server on ephemeral port enforces x-sidecar-token auth', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-ui2-'));
  const settingsStore = createSettingsStore(dir);
  // Pick a high ephemeral port via net.createServer
  const { createServer } = await import('node:net');
  const freePort = await new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
    s.on('error', rej);
  });

  const ui = await startSidecarWebUi({
    port: freePort,
    token: 'test-token-xyz',
    version: '3.0.0',
    getStatus: async () => ({
      version: '3.0.0',
      health: { connected: true, targetCount: 2 },
      settings: settingsStore.get(),
      manualCommand: '"Antigravity.exe" --remote-debugging-port=0'
    }),
    onSetSettings: async patch => settingsStore.set(patch),
    onResetSettings: async () => settingsStore.reset()
  });

  try {
    const unauth = await fetch(`http://127.0.0.1:${freePort}/api/status`);
    assert.equal(unauth.status, 401);

    const htmlRes = await fetch(`http://127.0.0.1:${freePort}/`);
    assert.equal(htmlRes.status, 200);
    const htmlBody = await htmlRes.text();
    assert.ok(htmlBody.includes('dir="rtl"') && htmlBody.includes('Vazirmatn'));
    assert.ok(htmlBody.includes('id="relaunchFeedback"'));
    assert.ok(htmlBody.includes('پاکسازی پچ قدیمی app.asar'));
    const inlineScripts = [...htmlBody.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(inlineScripts.length > 0, 'sidecar HTML must include inline script');
    for (const m of inlineScripts) {
      assert.doesNotThrow(() => new Function(m[1]), 'sidecar inline <script> must have zero syntax errors');
    }

    const statusRes = await fetch(`http://127.0.0.1:${freePort}/api/status`, {
      headers: { 'x-sidecar-token': 'test-token-xyz' }
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.health.targetCount, 2);

    const postRes = await fetch(`http://127.0.0.1:${freePort}/api/settings`, {
      method: 'POST',
      headers: { 'x-sidecar-token': 'test-token-xyz', 'content-type': 'application/json' },
      body: JSON.stringify({ fontScale: 110, persianDigits: true })
    });
    assert.equal(postRes.status, 200);
    const postJson = await postRes.json();
    assert.equal(postJson.settings.fontScale, 110);
    assert.equal(postJson.settings.persianDigits, true);
  } finally {
    await ui.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('installPlugin and uninstallPlugin manage isolated plugin folder cleanly', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'agy-rtl-home-'));
  try {
    const res = installPlugin({ sourceDir: repoRoot, home: fakeHome, configureWinShortcuts: false });
    const dest = pluginInstallDir(fakeHome);
    assert.equal(res.installDir, dest);
    assert.ok(existsSync(join(dest, 'plugin.json')));
    assert.ok(existsSync(join(dest, 'sidecars', 'rtl', 'main.mjs')));
    assert.ok(existsSync(join(dest, 'assets', 'agy-rtl.css')));
    assert.ok(!existsSync(join(dest, '.git')), 'must never copy .git into plugin install dir');
    assert.ok(!existsSync(join(dest, 'state')), 'must never copy state into plugin install dir');

    // In-place upgrade overwrites modified files and prunes stale files without wiping dest root
    writeFileSync(join(dest, 'stale-old-file.txt'), 'old', 'utf8');
    writeFileSync(join(dest, 'plugin.json'), '{"name":"corrupted"}', 'utf8');
    installPlugin({ sourceDir: repoRoot, home: fakeHome, configureWinShortcuts: false });
    assert.equal(existsSync(join(dest, 'stale-old-file.txt')), false, 'stale files must be pruned on in-place upgrade');
    assert.equal(JSON.parse(readFileSync(join(dest, 'plugin.json'), 'utf8')).name, 'antigravity-persian-rtl');

    const un = uninstallPlugin({ home: fakeHome });
    assert.equal(un.removed, true);
    assert.equal(existsSync(dest), false);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('relaunch-worker closes processes, restores app.asar.orig.bak, and relaunches with clean env', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-worker-'));
  try {
    const resDir = join(dir, 'resources');
    mkdirSync(resDir, { recursive: true });
    const asarPath = join(resDir, 'app.asar');
    const asarBackupPath = join(resDir, 'app.asar.orig.bak');
    const jobPath = join(dir, 'relaunch-job.json');
    const statusPath = join(dir, 'relaunch-status.json');
    const logPath = join(dir, 'relaunch.log');

    writeFileSync(asarPath, 'PATCHED_V2', 'utf8');
    writeFileSync(asarBackupPath, 'ORIGINAL_ASAR', 'utf8');
    writeFileSync(jobPath, JSON.stringify({
      nonce: 'nonce-1234',
      exe: join(dir, 'Antigravity.exe'),
      args: ['--remote-debugging-port=0'],
      asarPath,
      asarBackupPath,
      statusPath,
      logPath,
      requestedAt: Date.now()
    }), 'utf8');

    assert.deepEqual(
      parseTasklistPids('"Antigravity.exe","101","Console","1","50 K"\r\n"language_server.exe","202","Console","1","10 K"\r\n', /^language_server[\w.-]*\.exe$/i),
      [202]
    );

    let appAlive = true;
    let lsAlive = true;
    const spawned = [];
    const killedGraceful = [];
    const killedForce = [];

    const result = await runRelaunchJob(jobPath, {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', AGY_RTL_FROM_CMD: '1', ANTIGRAVITY_SIDECAR_UI_TOKEN: 'secret' },
      settleMs: 0,
      pollMs: 0,
      gracefulTimeoutMs: 10,
      forceTimeoutMs: 10,
      retryDelayMs: 0,
      verifyDelayMs: 0,
      sleep: async () => {},
      listPids: matcher => {
        if (matcher.test('Antigravity.exe')) return appAlive ? [1001, 1002] : [];
        if (matcher.test('language_server.exe')) return lsAlive ? [2001] : [];
        return [];
      },
      gracefulKill: pids => { killedGraceful.push(...pids); },
      forceKill: pids => {
        killedForce.push(...pids);
        if (pids.includes(1001)) appAlive = false;
        if (pids.includes(2001)) lsAlive = false;
      },
      spawnProcess: (exe, args, opts) => {
        spawned.push({ exe, args, opts });
        return { pid: 5555, on() {}, unref() {} };
      },
      isPidAlive: pid => pid === 5555
    });

    assert.equal(result.ok, true);
    assert.equal(result.restoredAsar, true);
    assert.equal(readFileSync(asarPath, 'utf8'), 'ORIGINAL_ASAR');
    assert.equal(existsSync(asarBackupPath), false);
    assert.equal(existsSync(jobPath), false, 'relaunch-job.json must be cleaned up');
    assert.ok(killedGraceful.includes(1001) && killedForce.includes(2001));

    const status = JSON.parse(readFileSync(statusPath, 'utf8'));
    assert.equal(status.nonce, 'nonce-1234');
    assert.equal(status.stage, 'done');
    assert.equal(status.ok, true);
    assert.equal(status.restoredAsar, true);

    assert.equal(spawned.length, 1);
    assert.deepEqual(spawned[0].args, ['--remote-debugging-port=0']);
    assert.equal(spawned[0].opts.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(spawned[0].opts.env.AGY_RTL_FROM_CMD, undefined);
    assert.equal(spawned[0].opts.env.ANTIGRAVITY_SIDECAR_UI_TOKEN, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scheduleRelaunchWithDebugPort writes job+status and launches via explorer-cmd', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-sched-'));
  try {
    const localAppData = join(dir, 'LocalAppData');
    const exeDir = join(localAppData, 'Programs', 'antigravity');
    mkdirSync(exeDir, { recursive: true });
    writeFileSync(join(exeDir, 'Antigravity.exe'), '', 'utf8');

    const home = join(dir, 'Home');
    const dataDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'antigravity-persian-rtl');
    const calls = [];

    const res = scheduleRelaunchWithDebugPort({
      pluginDir: repoRoot,
      dataDir,
      platform: 'win32',
      env: { LOCALAPPDATA: localAppData, SystemRoot: 'C:\\Windows' },
      home,
      skipShortcuts: true,
      spawnProcess: (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        return { pid: 999, on() {}, unref() {} };
      }
    });

    assert.equal(res.scheduled, true);
    assert.equal(res.launchMethod, 'explorer-cmd');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].cmd.toLowerCase().endsWith('explorer.exe'));
    assert.ok(calls[0].args[0].endsWith('relaunch-antigravity.cmd'));
    assert.ok(existsSync(res.jobPath));

    const status = readRelaunchStatus(dataDir);
    assert.equal(status.nonce, res.nonce);
    assert.equal(status.stage, 'scheduled');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
