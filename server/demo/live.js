/**
 * Elysium CMS Live – meldet dem Frontend, sobald sich für Besucher etwas geändert hat.
 *
 *   <script src="https://cms.example.com/live.js"></script>
 *   <script>
 *     elysiumLive.onChange(function (change) {
 *       // change = { event: 'publish' | 'unpublish' | 'update' | 'move' | 'delete', pageId, path }
 *       location.reload(); // oder gezielt die Daten der Seite neu laden
 *     });
 *   </script>
 *
 * Die Verbindung wird erst aufgebaut, wenn jemand zuhört, und stellt sich nach einem Abbruch von selbst wieder her.
 * Im Editor (Vorschau im Backend) bleibt das Skript stumm – dort kommen die Änderungen über die Bridge.
 */
(function () {
  if (window.elysiumLive) return;
  var script = document.currentScript instanceof HTMLScriptElement ? document.currentScript : null;
  var base = script && script.src ? new URL(script.src, location.href).origin : location.origin;
  var listeners = [];
  var source = null;
  function connect() {
    if (source || window.parent !== window || typeof EventSource !== 'function') return;
    source = new EventSource(base + '/api/delivery/events');
    source.addEventListener('change', function (e) {
      var change;
      try {
        change = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      listeners.slice().forEach(function (fn) { fn(change); });
    });
  }
  window.elysiumLive = {
    onChange: function (cb) {
      listeners.push(cb);
      connect();
      return function () {
        listeners = listeners.filter(function (fn) { return fn !== cb; });
        if (!listeners.length && source) {
          source.close();
          source = null;
        }
      };
    },
  };
})();
