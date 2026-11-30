// /js/track.js -- site activity tracking for admin.html > Activity.
// Loaded in <head> (right after ref-capture.js) on the same 19 storefront
// pages as the chat widget, so window.fwTrack / window.fwSessionId exist
// before any page script runs. Any change to this file must bump ?v= on
// every include (see CLAUDE.md).
//
// Sends to POST /api/track (backend routes/track.js), which validates and
// whitelists everything again server-side:
//   page_view       on load (and on a Back/Forward restore from bfcache)
//   product_view    product.html renderProduct() -> fwTrack('product_view', { product_id })
//   add_to_cart     each page's addToCart()      -> fwTrack('add_to_cart', { product_id, qty })
//   checkout_start  checkout.html, once per load -> fwTrack('checkout_start', { items })
//   search          header/footer catalog search and shop.html's search box (delegated below)
//
// Privacy: no cookies. The only thing stored is a random session id in
// sessionStorage (tab-scoped, gone when the tab closes). Only the
// referrer's HOST is sent, and only when it's another site. With Global
// Privacy Control on (navigator.globalPrivacyControl), nothing is sent at
// all and fwSessionId() returns null, so checkout.html doesn't send its
// X-FW-Session header either.
//
// data-wait-for-auth on the <script> tag (home.html, shop.html): hold the
// page_view until the login gate adds gw-auth-ok, so a visitor the gate
// is redirecting away isn't counted (same idea as chat-widget.js).
//
// Never throws: a tracking problem must not break a page.
(function () {
  var ENDPOINT = '/api/track';
  var SESSION_KEY = 'forgewell_activity_session';
  var SESSION_RE = /^[A-Za-z0-9_-]{16,64}$/;
  var noop = function () {};
  var memorySessionId = null;

  var gpc = false;
  try { gpc = navigator.globalPrivacyControl === true; } catch (e) {}
  var adminPage = /^\/+admin/i.test(location.pathname);

  if (gpc || adminPage) {
    window.fwTrack = noop;
    window.fwSessionId = function () { return null; };
    return;
  }

  function newId() {
    try {
      var bytes = new Uint8Array(18);
      crypto.getRandomValues(bytes);
      var s = '';
      for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch (e) {
      var out = '';
      while (out.length < 24) out += Math.random().toString(36).slice(2);
      return out.slice(0, 24);
    }
  }

  function sessionId() {
    try {
      var id = sessionStorage.getItem(SESSION_KEY);
      if (!id || !SESSION_RE.test(id)) {
        id = newId();
        sessionStorage.setItem(SESSION_KEY, id);
      }
      return id;
    } catch (e) {
      // Storage blocked: one id for this page load only.
      if (!memorySessionId) memorySessionId = newId();
      return memorySessionId;
    }
  }

  function externalReferrerHost() {
    try {
      if (!document.referrer) return '';
      var u = new URL(document.referrer);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.host === location.host ? '' : u.hostname;
    } catch (e) { return ''; }
  }

  function send(type, metadata) {
    try {
      var payload = {
        type: type,
        url: location.pathname + location.search,
        sessionId: sessionId(),
        metadata: metadata && typeof metadata === 'object' ? metadata : {}
      };
      if (type === 'page_view') payload.referrer = externalReferrerHost();
      var body = JSON.stringify(payload);
      var queued = false;
      // A string body goes as text/plain: no CORS preflight, and allowed by
      // every browser's sendBeacon.
      if (navigator.sendBeacon) {
        try { queued = navigator.sendBeacon(ENDPOINT, body); } catch (e) { queued = false; }
      }
      if (!queued && window.fetch) {
        fetch(ENDPOINT, {
          method: 'POST', body: body, keepalive: true, credentials: 'same-origin',
          headers: { 'Content-Type': 'text/plain' }
        }).catch(noop);
      }
    } catch (e) {}
  }

  window.fwTrack = send;
  window.fwSessionId = function () { try { return sessionId(); } catch (e) { return null; } };

  // ---- page_view
  var waitForAuth = false;
  try { waitForAuth = !!(document.currentScript && document.currentScript.hasAttribute('data-wait-for-auth')); } catch (e) {}

  function sendPageView() { send('page_view'); }
  if (!waitForAuth) {
    sendPageView();
  } else {
    var waited = 0;
    (function waitThenSend() {
      if (document.documentElement.classList.contains('gw-auth-ok')) return sendPageView();
      waited += 300;
      if (waited < 30000) setTimeout(waitThenSend, 300);
    })();
  }
  // Back/Forward restored from the bfcache: a new view, no new page load.
  window.addEventListener('pageshow', function (e) { if (e.persisted) sendPageView(); });

  // ---- search (delegated, so the 16 copies of wireHeaderFooter() and
  // shop.html need no changes; capture phase runs before the page's own
  // Enter handler navigates away)
  var SEARCH_INPUTS = {
    'header-catalog-search-input': 'header',
    'footer-catalog-search-input': 'footer',
    'product-search-input': 'shop'
  };
  var SEARCH_BUTTONS = {
    'header-search-icon-btn': 'header-catalog-search-input',
    'footer-search-icon-btn': 'footer-catalog-search-input'
  };
  var lastSearch = { key: '', at: 0 };
  function trackSearch(input, source) {
    var q = String(input && input.value || '').trim();
    if (!q) return;
    var key = source + '|' + q.toLowerCase();
    var now = Date.now();
    if (key === lastSearch.key && now - lastSearch.at < 5000) return;   // Enter + change, double clicks
    lastSearch = { key: key, at: now };
    send('search', { q: q.slice(0, 200), source: source });
  }
  document.addEventListener('keydown', function (e) {
    try {
      if (e.key !== 'Enter' || !e.target || !SEARCH_INPUTS[e.target.id]) return;
      trackSearch(e.target, SEARCH_INPUTS[e.target.id]);
    } catch (err) {}
  }, true);
  // shop.html's box filters as you type, so Enter is optional there:
  // 'change' fires when it loses focus after an edit.
  document.addEventListener('change', function (e) {
    try {
      if (e.target && e.target.id === 'product-search-input') trackSearch(e.target, 'shop');
    } catch (err) {}
  }, true);
  document.addEventListener('click', function (e) {
    try {
      var btn = e.target && e.target.closest && e.target.closest('#header-search-icon-btn, #footer-search-icon-btn');
      if (!btn) return;
      var inputId = SEARCH_BUTTONS[btn.id];
      trackSearch(document.getElementById(inputId), SEARCH_INPUTS[inputId]);
    } catch (err) {}
  }, true);
})();
