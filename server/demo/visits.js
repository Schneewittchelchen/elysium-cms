/**
 * Elysium CMS Statistiken – meldet dem CMS, wie die Website besucht wird, ohne Cookies und ohne etwas im Browser zu speichern.
 *
 *   <script src="https://cms.example.com/visits.js" defer></script>
 *
 * Mehr braucht es nicht. Gezählt werden von selbst:
 *   – der erste Aufruf und jeder Seitenwechsel (auch ohne Neuladen)
 *   – Klicks auf Links zu anderen Websites („Externer Link: beispiel.de“)
 *   – heruntergeladene Dateien („Download: preisliste.pdf“)
 *
 * Eigene Ereignisse – zum Beispiel ein abgeschicktes Formular:
 *
 *   <button data-elysium-event="Angebot angefragt">Anfragen</button>
 *   elysiumVisits.event('Newsletter abonniert');
 *
 * In der Vorschau des Backends bleibt das Skript stumm.
 */
(function () {
  if (window.elysiumVisits) return;
  var script = document.currentScript instanceof HTMLScriptElement ? document.currentScript : null;
  var base = script && script.src ? new URL(script.src, location.href).origin : location.origin;
  var url = base + '/api/delivery/visit';
  var last = null;
  var first = true;
  function silent() {
    return window.parent !== window || navigator.webdriver || /[?&]elysium-preview(=|&|$)/.test(location.search);
  }
  function send(data) {
    var body = JSON.stringify(data);
    if (navigator.sendBeacon && navigator.sendBeacon(url, body)) return;
    if (typeof fetch === 'function') fetch(url, { method: 'POST', body: body, keepalive: true, mode: 'no-cors' }).catch(function () {});
  }
  function track() {
    if (silent()) return;
    var path = location.pathname;
    if (path === last) return;
    last = path;
    var data = { p: path, w: window.innerWidth || 0 };
    if (first) {
      // Woher jemand kam, steht nur beim ersten Aufruf fest: die verweisende Website und die Kampagne aus dem Link
      try {
        var host = new URL(document.referrer).hostname;
        if (host && host !== location.hostname) data.r = host;
      } catch (err) {
        /* kein Verweis */
      }
      try {
        var query = new URLSearchParams(location.search);
        var campaign = query.get('utm_campaign') || query.get('utm_source');
        if (campaign) data.c = campaign.slice(0, 80);
      } catch (err) {
        /* keine Kampagne */
      }
    }
    first = false;
    send(data);
  }
  function event(name) {
    if (silent() || typeof name !== 'string' || !name.trim()) return;
    send({ e: name.trim().slice(0, 80) });
  }
  // Seitenwechsel ohne Neuladen (Vue, React & Co.): kurz warten, bis die neue Adresse steht
  function later() {
    setTimeout(track, 0);
  }
  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      later();
      return result;
    };
  });
  window.addEventListener('popstate', later);
  document.addEventListener(
    'click',
    function (e) {
      var target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      var named = target.closest('[data-elysium-event]');
      if (named) event(named.getAttribute('data-elysium-event'));
      var link = target.closest('a[href]');
      if (!link) return;
      var to;
      try {
        to = new URL(link.getAttribute('href'), location.href);
      } catch (err) {
        return;
      }
      if (!/^https?:$/.test(to.protocol)) return;
      var file = /\/([^/]+\.(pdf|zip|docx?|xlsx?|pptx?|csv|txt|mp3|mp4|epub))$/i.exec(to.pathname);
      if (file || link.hasAttribute('download')) event('Download: ' + decodeURIComponent(file ? file[1] : to.pathname.split('/').pop() || 'Datei'));
      else if (to.hostname !== location.hostname) event('Externer Link: ' + to.hostname.replace(/^www\./, ''));
    },
    true,
  );
  window.elysiumVisits = { track: track, event: event };
  track();
})();
