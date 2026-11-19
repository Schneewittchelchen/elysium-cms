/**
 * Mediend Bridge – verbindet ein beliebiges Frontend mit dem visuellen Editor im Backend.
 *
 *   <script src="https://cms.example.com/bridge.js"></script>
 *
 * 1. Elemente markieren:              <section data-mediend-element="42">…</section>
 * 2. Textfelder inline bearbeitbar:   <h1 data-mediend-field="headline">…</h1>
 *    (in Repeatern/verschachtelten Elementen mit Pfad, z. B. "items.0.question" oder "left.0.data.headline")
 * 3. Live-Änderungen empfangen:       mediend.onUpdate((json) => render(json))
 *
 * Außerhalb des Editors (kein iframe) tut das Skript nichts.
 *
 * Sicherheit: Die Bridge vertraut nur dem Backend, von dem dieses Skript geladen wurde (dort läuft der Editor).
 * Bettet eine fremde Website dein Frontend in einen iframe ein, bleibt die Bridge stumm: keine Bearbeitung,
 * keine untergeschobenen Inhalte. Liegt der Editor unter einer anderen Adresse als dieses Skript, gib sie an:
 *
 *   <script src="/bridge.js" data-admin-origin="https://cms.example.com"></script>
 */
(function () {
  if (window.mediend) return;
  var inEditor = window.parent !== window;
  var listeners = [];
  var last = null; // letzte Live-Änderung – auch für Listener, die sich erst später anmelden (z. B. nach Hydration)
  var deferred = null; // Update, das während des Tippens zurückgehalten wird (sonst springt der Cursor)
  var editing = null;
  var selectTimer = null; // Panel erst öffnen, wenn kein zweiter Klick folgt

  // ---------------------------------------------------------------- Wem wird vertraut?
  // Nur ein echtes <script>-Element zählt (ein Element mit name="currentScript" im Markup könnte es sonst überdecken)
  var script = document.currentScript instanceof HTMLScriptElement ? document.currentScript : null;
  var trusted = [];
  function trust(url) {
    try {
      var origin = new URL(url, location.href).origin;
      // „null“ = undurchsichtige Herkunft (file:, data:, sandbox) – der würde sonst jede solche Seite entsprechen
      if (origin && origin !== 'null' && /^https?:\/\//.test(origin)) trusted.push(origin);
    } catch (err) {
      /* ungültige Angabe → wird nicht vertraut */
    }
  }
  if (script && script.src) trust(script.src);
  if (script && script.getAttribute('data-admin-origin')) trust(script.getAttribute('data-admin-origin'));
  function isLocal(origin) {
    try {
      var host = new URL(origin).hostname;
      return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    } catch (err) {
      return false;
    }
  }
  /** Lokale Entwicklung: Backend und Editor laufen auf verschiedenen Ports desselben Rechners. */
  var localDev = trusted.some(isLocal);
  function isTrusted(origin) {
    return trusted.indexOf(origin) !== -1 || (localDev && isLocal(origin));
  }
  /** Herkunft des Editors – steht erst fest, wenn er sich gemeldet hat. Vorher ist die Bridge passiv. */
  var adminOrigin = null;

  function deliver(payload) {
    last = payload;
    listeners.forEach(function (fn) { fn(payload); });
  }

  window.mediend = {
    inEditor: inEditor,
    onUpdate: function (cb) {
      listeners.push(cb);
      if (last) cb(last);
      return function () {
        listeners = listeners.filter(function (fn) { return fn !== cb; });
      };
    },
  };
  if (!inEditor) return;

  var css = document.createElement('style'); // wird erst eingehängt, wenn der Editor verbunden ist
  css.textContent =
    '[data-mediend-element]{cursor:pointer;outline:2px solid transparent;outline-offset:4px;border-radius:2px;transition:outline-color .15s}' +
    '[data-mediend-element]:hover{outline-color:rgba(18,161,80,.35)}' +
    '[data-mediend-element].mediend-active{outline-color:#12a150}' +
    '[data-mediend-field]{cursor:text;border-radius:3px;transition:box-shadow .15s,background-color .15s}' +
    '[data-mediend-field]:hover{box-shadow:0 0 0 2px rgba(18,161,80,.45);background-color:rgba(18,161,80,.06)}' +
    '[data-mediend-field][contenteditable]{outline:none;box-shadow:0 0 0 2px #12a150;background-color:rgba(18,161,80,.08)}';

  /** Nachrichten gehen nur an den verbundenen Editor – nie an eine beliebige einbettende Seite. */
  function post(msg) {
    if (!adminOrigin) return;
    msg.source = 'mediend-bridge';
    window.parent.postMessage(msg, adminOrigin);
  }

  function elementIdOf(node) {
    var el = node.closest('[data-mediend-element]');
    return el ? Number(el.getAttribute('data-mediend-element')) : null;
  }

  function startEdit(field) {
    if (editing === field) return;
    stopEdit();
    editing = field;
    field.setAttribute('contenteditable', 'plaintext-only');
    if (field.contentEditable !== 'plaintext-only') field.setAttribute('contenteditable', 'true'); // ältere Browser
    field.setAttribute('spellcheck', 'true');
    field.focus();
    post({ type: 'focus', id: elementIdOf(field), field: field.getAttribute('data-mediend-field') });
  }

  function stopEdit() {
    if (!editing) return;
    editing.removeAttribute('contenteditable');
    editing = null;
    if (deferred) {
      var p = deferred;
      deferred = null;
      deliver(p);
    }
  }

  /** Textfeld in derselben Zeile wie der Klick (z. B. Klick rechts neben einem Richtext-Abschnitt) */
  function fieldNear(target, x, y) {
    var best = null;
    var bestDist = Infinity;
    target.querySelectorAll('[data-mediend-field]').forEach(function (f) {
      Array.prototype.forEach.call(f.getClientRects(), function (r) {
        if (y < r.top - 4 || y > r.bottom + 4) return;
        var d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        if (d < bestDist) { bestDist = d; best = f; }
      });
    });
    return best;
  }

  function caretToEnd(field) {
    var range = document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  document.addEventListener(
    'click',
    function (e) {
      if (!adminOrigin) return; // nicht im Editor → Seite verhält sich ganz normal
      var target = e.target && e.target.closest ? e.target : null;
      if (!target) return;
      var el = target.closest('[data-mediend-element]');
      if (!el) {
        // Links zu fremden Adressen im Editor nicht folgen: Sonst stünde eine fremde Seite im Vorschau-Rahmen des Backends
        var a = target.closest('a[href]');
        if (a && a.origin !== location.origin && !a.hasAttribute('download')) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      var field = target.closest('[data-mediend-field]');
      // Akkordeons (<details>) normal auf-/zuklappen lassen, damit man an die Inhalte kommt
      if (!field && target.closest('summary') && !fieldNear(target, e.clientX, e.clientY)) return;
      e.preventDefault(); // Links im Editor nicht folgen
      e.stopPropagation();
      clearTimeout(selectTimer);
      if (field && el.contains(field)) {
        startEdit(field);
        return;
      }
      // Klick neben einen Text in derselben Zeile → in diesen Text springen
      if (target !== el) {
        var near = fieldNear(target, e.clientX, e.clientY);
        if (near) {
          startEdit(near);
          caretToEnd(near);
          return;
        }
      }
      // Wer gerade tippt und daneben klickt, will nur die Eingabe beenden – kein Panel
      var wasEditing = !!editing;
      stopEdit();
      if (wasEditing || e.detail > 1) return; // Doppel-/Dreifachklick öffnet nie das Panel
      var id = Number(el.getAttribute('data-mediend-element'));
      selectTimer = setTimeout(function () { post({ type: 'select', id: id }); }, 260);
    },
    true,
  );

  document.addEventListener(
    'input',
    function (e) {
      var field = e.target && e.target.closest ? e.target.closest('[data-mediend-field]') : null;
      if (!field || field !== editing) return;
      post({ type: 'edit', id: elementIdOf(field), field: field.getAttribute('data-mediend-field'), value: field.innerText.replace(/ /g, ' ') });
    },
    true,
  );

  document.addEventListener(
    'keydown',
    function (e) {
      if (!adminOrigin) return;
      // ⌘S / Strg+S im Frontend → speichert im Editor
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (editing) editing.blur();
        post({ type: 'save' });
        return;
      }
      if (!editing) return;
      // Enter beendet die Eingabe (Shift+Enter für Zeilenumbruch in mehrzeiligen Feldern)
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') {
        e.preventDefault();
        editing.blur();
      }
    },
    true,
  );

  document.addEventListener(
    'focusout',
    function (e) {
      if (editing && e.target === editing) stopEdit();
    },
    true,
  );

  window.addEventListener('message', function (e) {
    // Nur der Editor im vertrauten Backend darf Inhalte schicken – nicht irgendeine Seite, die das Frontend einbettet
    if (e.source !== window.parent || !isTrusted(e.origin)) return;
    var d = e.data;
    if (!d || d.source !== 'mediend-admin') return;
    if (!adminOrigin) {
      adminOrigin = e.origin;
      document.head.appendChild(css);
    }
    if (d.type === 'update') {
      if (editing) deferred = d.payload;
      else deliver(d.payload);
    }
    if (d.type === 'highlight') {
      document.querySelectorAll('.mediend-active').forEach(function (n) { n.classList.remove('mediend-active'); });
      var t = document.querySelector('[data-mediend-element="' + Number(d.id) + '"]');
      if (t) {
        t.classList.add('mediend-active');
        if (!editing) t.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    if (d.type === 'reload') location.reload();
  });

  // Anklopfen: enthält bewusst keine Daten und darf deshalb an jede einbettende Seite gehen.
  // Der Editor antwortet mit „hello“ – erst danach ist die Bridge aktiv.
  window.parent.postMessage({ source: 'mediend-bridge', type: 'ready' }, '*');
})();
