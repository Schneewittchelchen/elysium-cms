/**
 * Elysium CMS Bridge – verbindet ein beliebiges Frontend mit dem visuellen Editor im Backend.
 *
 *   <script src="https://cms.example.com/bridge.js"></script>
 *
 * 1. Elemente markieren:              <section data-elysium-element="42">…</section>
 * 2. Textfelder inline bearbeitbar:   <h1 data-elysium-field="headline">…</h1>
 *    (in Repeatern/verschachtelten Elementen mit Pfad, z. B. "items.0.question" oder "left.0.data.headline")
 * 3. Live-Änderungen empfangen:       elysium.onUpdate((json) => render(json))
 *
 * Über Elementen der obersten Ebene blendet die Bridge im Editor Knöpfe ein: neues Element davor/danach, verschieben,
 * duplizieren, löschen. Dafür ist im Frontend nichts weiter nötig.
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
  if (window.elysium) return;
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

  window.elysium = {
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
    '[data-elysium-element]{cursor:pointer;outline:2px solid transparent;outline-offset:4px;border-radius:2px;transition:outline-color .15s}' +
    '[data-elysium-element]:hover{outline-color:rgba(18,161,80,.35)}' +
    '[data-elysium-element].elysium-active{outline-color:#12a150}' +
    '[data-elysium-field]{cursor:text;border-radius:3px;transition:box-shadow .15s,background-color .15s}' +
    '[data-elysium-field]:hover{box-shadow:0 0 0 2px rgba(18,161,80,.45);background-color:rgba(18,161,80,.06)}' +
    '[data-elysium-field][contenteditable]{outline:none;box-shadow:0 0 0 2px #12a150;background-color:rgba(18,161,80,.08)}' +
    // Knöpfe der Bridge: unabhängig vom Stylesheet des Frontends (all:initial), immer über dem Inhalt
    '.elysium-ui{all:initial;position:absolute;top:0;left:0;z-index:2147483000;pointer-events:none}' +
    '.elysium-ui div{all:initial;position:absolute;display:flex;gap:2px;padding:3px;border-radius:10px;background:#18181b;box-shadow:0 0 0 1px rgba(255,255,255,.22),0 4px 14px rgba(0,0,0,.25);pointer-events:auto}' +
    '.elysium-ui button{all:initial;display:grid;place-items:center;width:32px;height:32px;border-radius:8px;color:#fff;cursor:pointer}' +
    '.elysium-ui button:hover{background:rgba(255,255,255,.16)}' +
    '.elysium-ui button[disabled]{opacity:.3;cursor:default;background:none}' +
    '.elysium-ui button.elysium-labeled{display:flex;align-items:center;gap:6px;width:auto;padding:0 11px 0 9px;margin-right:2px;font:600 13.5px/1 system-ui,-apple-system,sans-serif;color:#fff;white-space:nowrap}' +
    '.elysium-ui button.elysium-ai{color:#e9b8ff}' +
    // Einfügen: gestrichelte Leisten vor, zwischen und nach den Elementen – immer sichtbar, aber zurückhaltend,
    // wie „Element hinzufügen“ im Seiteneditor
    '.elysium-rails{all:initial;position:absolute;top:0;left:0;z-index:2147482999;pointer-events:none}' +
    '.elysium-rails .elysium-rail{all:initial;position:absolute;display:flex;align-items:center;justify-content:center;gap:6px;height:26px;box-sizing:border-box;border:1.5px dashed #a1a1aa;border-radius:8px;background:rgba(255,255,255,.88);color:#71717a;font:500 12.5px/1 system-ui,-apple-system,sans-serif;white-space:nowrap;cursor:pointer;opacity:.6;pointer-events:auto;transition:opacity .15s,color .15s,border-color .15s,background-color .15s}' +
    '.elysium-rails .elysium-rail:hover,.elysium-rails .elysium-rail:focus-visible{opacity:1;border-color:#12a150;color:#12a150;background:#f2fbf5;outline:none}' +
    '.elysium-rails svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;pointer-events:none}' +
    '.elysium-ui svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}';

  /** Nachrichten gehen nur an den verbundenen Editor – nie an eine beliebige einbettende Seite. */
  function post(msg) {
    if (!adminOrigin) return;
    msg.source = 'elysium-bridge';
    window.parent.postMessage(msg, adminOrigin);
  }

  function elementIdOf(node) {
    var el = node.closest('[data-elysium-element]');
    return el ? Number(el.getAttribute('data-elysium-element')) : null;
  }

  // ---------------------------------------------------------------- Aufbau der Seite direkt in der Vorschau
  var structure = false; // darf die Person hier Elemente anlegen, verschieben, löschen? (sagt der Editor)
  var aiOn = false; // bietet der Editor eine KI für Elemente an?
  var uiScale = 1; // Ausgleich für die verkleinerte Darstellung der Vorschau (1 = unverkleinert)
  var ui = null; // Knöpfe am Element unter der Maus
  var uiFor = null;
  var placed = ''; // zuletzt gesetzte Position – nur schreiben, wenn sie sich ändert
  var hideTimer = null;
  var ICONS = {
    add: 'M12 5v14M5 12h14',
    ai: 'M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9zM19 16v4M17 18h4',
    fields: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
    up: 'M12 19V5M6 11l6-6 6 6',
    down: 'M12 5v14M6 13l6 6 6-6',
    duplicate: 'M9 9h10v10H9zM5 15V5h10',
    remove: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12',
  };
  var LABELS = { up: 'Nach oben', down: 'Nach unten', duplicate: 'Duplizieren', remove: 'Löschen' };

  /** Element der obersten Ebene (mit eigener Nummer) – verschachtelte Elemente gehören zu ihrem äußeren */
  function topLevel(node) {
    var el = node && node.closest ? node.closest('[data-elysium-element]') : null;
    while (el && el.parentElement && el.parentElement.closest('[data-elysium-element]')) el = el.parentElement.closest('[data-elysium-element]');
    return el && /^\d+$/.test(el.getAttribute('data-elysium-element')) ? el : null;
  }
  function topLevelList() {
    return Array.prototype.filter.call(document.querySelectorAll('[data-elysium-element]'), function (el) { return topLevel(el) === el; });
  }
  function button(name, title, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + ICONS[name] + '"/></svg>';
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (!b.disabled) onClick(e);
    });
    return b;
  }
  function buildUi() {
    ui = document.createElement('div');
    ui.className = 'elysium-ui';
    ui.setAttribute('data-elysium-ui', '');
    var id = function () { return Number(uiFor.getAttribute('data-elysium-element')); };
    var tools = document.createElement('div');
    // Was sich nicht direkt im Bild tippen lässt (Link eines Buttons, Bild, Auswahl …): kleines Fenster im Editor, gleich hier am Element
    var fields = button('fields', 'Alles, was sich nicht direkt anklicken lässt: Auswahlen, Listen, leere Felder, Einstellungen', function (e) {
      select(uiFor, uiFor, { kind: 'element' }, e);
      hideUi();
    });
    // Beschriftet: ein Symbol allein verrät nicht, was dahinter liegt
    fields.className = 'elysium-labeled';
    fields.appendChild(document.createTextNode('Felder'));
    tools.appendChild(fields);
    // KI am Element (nur wenn der Editor sie anbietet): beschreiben, was anders werden soll – gleich hier
    var ai = button('ai', 'Mit KI überarbeiten: beschreiben, was anders werden soll', function (e) {
      select(uiFor, uiFor, { kind: 'ai' }, e);
      hideUi();
    });
    ai.className = 'elysium-labeled elysium-ai';
    ai.appendChild(document.createTextNode('KI'));
    tools.appendChild(ai);
    ['up', 'down', 'duplicate', 'remove'].forEach(function (action) {
      tools.appendChild(button(action, LABELS[action], function () { post({ type: 'structure', action: action, id: id() }); hideUi(); }));
    });
    ui.appendChild(tools);
    ui.addEventListener('mouseenter', function () { clearTimeout(hideTimer); });
    ui.addEventListener('mouseleave', scheduleHide);
    document.body.appendChild(ui);
  }
  function placeUi() {
    if (!ui || !uiFor) return;
    if (!uiFor.isConnected) return hideUi();
    var r = uiFor.getBoundingClientRect();
    var top = r.top + window.scrollY;
    var left = r.left + window.scrollX;
    var parts = ui.children;
    // Werkzeuge über der oberen rechten Ecke – außerhalb, damit sie nichts vom Element verdecken (z. B. das „+“ eines
    // Akkordeons). Die Vorschau ist im Editor oft verkleinert – die Knöpfe gleichen das aus (uiScale).
    // Eine einzige, durchgehende Regel, damit beim Scrollen nichts springt: Die Leiste sitzt über dem Element; reicht
    // der Platz darüber nicht (Element am oberen Rand oder sein Anfang schon weggescrollt), steht sie fest am oberen
    // Rand des Fensters – unter einer festen Kopfzeile der Website – und verlässt das Bild erst mit dem Ende des Elements.
    var h = (parts[0].offsetHeight || 38) * uiScale;
    var min = topInset + 8;
    var above = r.top - h - 6 * uiScale;
    var mode = above >= min ? 'above' : r.bottom - h - 10 >= min ? 'pinned' : 'end';
    var toolsTop = mode === 'above' ? top - h - 6 * uiScale : mode === 'pinned' ? min : Math.max(4, top + r.height - h - 10);
    var right = r.left + r.width - 10 - parts[0].offsetWidth;
    var toolsLeft = Math.max(4, mode === 'pinned' ? right : right + window.scrollX);
    var key = [mode, toolsTop, toolsLeft, top, left, r.width, r.height, uiScale].join(',');
    if (key === placed) return;
    placed = key;
    // Fest am Fensterrand statt mitgeführt: so ruckelt beim Scrollen nichts
    parts[0].style.position = mode === 'pinned' ? 'fixed' : 'absolute';
    parts[0].style.transformOrigin = 'right top';
    parts[0].style.transform = 'scale(' + uiScale + ')';
    parts[0].style.top = toolsTop + 'px';
    parts[0].style.left = toolsLeft + 'px';
  }
  // ---------------------------------------------------------------- Einfügen: Leisten zwischen den Elementen
  var rails = null; // Ebene mit den Leisten
  var railsKey = ''; // zuletzt gesetzte Positionen – nur schreiben, wenn sie sich ändern
  function railButton() {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'elysium-rail';
    b.title = 'Hier ein neues Element einfügen';
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + ICONS.add + '"/></svg>';
    b.appendChild(document.createTextNode('Element einfügen'));
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var spot = b.elysiumSpot;
      if (!spot) return;
      post(spot.beforeId != null ? { type: 'structure', action: 'insert', beforeId: spot.beforeId } : { type: 'structure', action: 'insert', afterId: spot.afterId });
    });
    return b;
  }
  function placeRails() {
    var list = structure && !editing && adminOrigin ? topLevelList() : [];
    if (!list.length) {
      if (rails) rails.style.display = 'none';
      railsKey = '';
      return;
    }
    if (!rails) {
      rails = document.createElement('div');
      rails.className = 'elysium-rails';
      rails.setAttribute('data-elysium-ui', '');
      document.body.appendChild(rails);
    }
    rails.style.display = '';
    measureInset();
    var sx = window.scrollX, sy = window.scrollY;
    var boxes = list.map(function (el) { return el.getBoundingClientRect(); });
    var idOf = function (el) { return Number(el.getAttribute('data-elysium-element')); };
    var spots = [];
    for (var k = 0; k <= list.length; k++) {
      var a = boxes[k - 1], b = boxes[k];
      var left = Math.min(a ? a.left : Infinity, b ? b.left : Infinity);
      var right = Math.max(a ? a.right : -Infinity, b ? b.right : -Infinity);
      var y = !a ? b.top : !b ? a.bottom : (a.bottom + b.top) / 2;
      spots.push({ x: left + sx + 16, w: Math.max(120, right - left - 32), y: Math.max(14 * uiScale, y + sy), beforeId: b ? idOf(list[k]) : null, afterId: b ? null : idOf(list[k - 1]) });
    }
    var key = JSON.stringify(spots) + uiScale + ',' + topInset;
    if (key === railsKey) return;
    railsKey = key;
    while (rails.children.length < spots.length) rails.appendChild(railButton());
    while (rails.children.length > spots.length) rails.removeChild(rails.lastChild);
    spots.forEach(function (spot, i) {
      var r = rails.children[i];
      r.elysiumSpot = spot;
      r.style.left = spot.x + 'px';
      r.style.top = spot.y + 'px';
      r.style.width = spot.w / uiScale + 'px';
      r.style.transformOrigin = 'left center';
      r.style.transform = 'translateY(-50%) scale(' + uiScale + ')';
      // Unter einer festen Kopfzeile der Website: ausblenden statt darüberlegen
      r.style.visibility = spot.y - sy < topInset + 13 * uiScale ? 'hidden' : '';
    });
  }
  setInterval(placeRails, 250);
  window.addEventListener('resize', placeRails);
  window.addEventListener('scroll', placeRails, { passive: true });

  /** Höhe einer Kopfzeile, die die Website oben festhält (fixed/sticky) – darunter bleibt die Leiste stehen */
  var topInset = 0;
  function measureInset() {
    topInset = 0;
    var stack = document.elementsFromPoint ? document.elementsFromPoint(Math.round(window.innerWidth / 2), 4) : [];
    for (var i = 0; i < stack.length; i++) {
      for (var n = stack[i]; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        if (n.closest('[data-elysium-ui]')) break;
        var pos = getComputedStyle(n).position;
        if (pos !== 'fixed' && pos !== 'sticky') continue;
        var box = n.getBoundingClientRect();
        if (box.top <= 4 && box.bottom < window.innerHeight / 3 && box.width > window.innerWidth / 2) topInset = Math.max(topInset, box.bottom);
        break;
      }
      if (topInset) break;
    }
  }
  /** Solange die Knöpfe zu sehen sind, folgen sie ihrem Element (Bilder laden nach, das Frontend zeichnet neu, …) */
  function follow() {
    if (!uiFor) return;
    placeUi();
    requestAnimationFrame(follow);
  }
  function showUi(el) {
    clearTimeout(hideTimer);
    if (uiFor === el && ui && ui.style.display !== 'none') return;
    if (!ui) buildUi();
    var following = !!uiFor; // dann läuft die Schleife schon
    uiFor = el;
    var list = topLevelList();
    var i = list.indexOf(el);
    var tools = ui.children[0].children; // Felder, KI, hoch, runter, duplizieren, löschen
    tools[1].style.display = aiOn ? '' : 'none';
    tools[2].disabled = i <= 0;
    tools[3].disabled = i === list.length - 1;
    ui.style.display = '';
    placed = '';
    measureInset();
    placeUi();
    if (!following) requestAnimationFrame(follow);
  }
  function hideUi() {
    clearTimeout(hideTimer);
    if (ui) ui.style.display = 'none';
    uiFor = null;
  }
  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideUi, 280);
  }
  document.addEventListener(
    'mouseover',
    function (e) {
      if (!structure || editing) return;
      if (e.target && e.target.closest && e.target.closest('[data-elysium-ui]')) return;
      var el = topLevel(e.target);
      if (el) showUi(el);
      else scheduleHide();
    },
    true,
  );
  document.addEventListener('mouseleave', scheduleHide);

  function selectAll(field) {
    var range = document.createRange();
    range.selectNodeContents(field);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  /** Element hervorheben; nach dem Anlegen wartet das kurz, bis das Frontend es gezeichnet hat */
  function highlight(id, edit, tries) {
    var t = document.querySelector('[data-elysium-element="' + id + '"]');
    if (!t) {
      if (tries < 25) setTimeout(function () { highlight(id, edit, tries + 1); }, 120);
      return;
    }
    document.querySelectorAll('.elysium-active').forEach(function (n) { n.classList.remove('elysium-active'); });
    t.classList.add('elysium-active');
    if (!editing) t.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // Frisch angelegt: gleich im ersten Text weiterschreiben – der Platzhalter ist markiert und wird beim Tippen ersetzt
    var first = edit && !editing ? t.querySelector('[data-elysium-field]') : null;
    if (first) {
      window.focus();
      startEdit(first);
      selectAll(first);
    }
  }

  // ---------------------------------------------------------------- Miniatur: nur ein Element zeigen
  var isolated = null; // Nummer des Elements, auf das diese Ansicht zugeschnitten ist (Seitenansicht im Backend)
  var isolatedSize = null;
  /** Alles außer dem Element und seinen Vorfahren ausblenden, dann melden, wo es liegt und wie hoch es ist */
  function isolate(id, tries) {
    isolated = id;
    var el = document.querySelector('[data-elysium-element="' + id + '"]');
    if (!el) {
      if (tries < 40) setTimeout(function () { if (isolated === id) isolate(id, tries + 1); }, 150);
      else post({ type: 'isolated', id: id, top: 0, height: 0 });
      return;
    }
    for (var node = el; node && node !== document.body && node.parentElement; node = node.parentElement) {
      Array.prototype.forEach.call(node.parentElement.children, function (sib) {
        if (sib !== node && !/^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(sib.tagName)) sib.style.setProperty('display', 'none', 'important');
      });
    }
    document.documentElement.style.setProperty('overflow', 'hidden', 'important');
    var report = function () {
      if (isolated !== id || !el.isConnected) return;
      var r = el.getBoundingClientRect();
      // Hat das Element eine eigene Fläche (farbiges Band, Bild)? Dann endet die Miniatur genau an seinen Kanten –
      // sonst bekommt es etwas Luft. Die Farbe der Seite füllt, was um das Element herum zu sehen ist.
      var clear = function (c) { return !c || c === 'transparent' || /,\s*0\)$/.test(c); };
      var own = getComputedStyle(el);
      var page = getComputedStyle(document.body).backgroundColor;
      if (clear(page)) page = getComputedStyle(document.documentElement).backgroundColor;
      post({
        type: 'isolated',
        id: id,
        top: Math.round(r.top + window.scrollY),
        height: Math.round(r.height),
        pad: clear(own.backgroundColor) && own.backgroundImage === 'none',
        bg: clear(page) ? '' : page,
      });
    };
    report();
    // Bilder und Schriften laden nach – die Höhe ändert sich dann noch
    if (isolatedSize) isolatedSize.disconnect();
    if (window.ResizeObserver) {
      isolatedSize = new ResizeObserver(report);
      isolatedSize.observe(el);
      isolatedSize.observe(document.body);
    }
    [300, 1000, 2500].forEach(function (ms) { setTimeout(report, ms); });
  }

  /**
   * Dem Editor melden: Dieses Element wurde angeklickt – er öffnet daneben ein kleines Fenster für alles, was sich
   * nicht direkt im Bild tippen lässt. `near` ist die Stelle des Klicks (z. B. der Button), `field` das Feld dazu.
   */
  function select(el, near, hit, click) {
    var top = topLevel(el);
    if (!top) return;
    var r = (near || top).getBoundingClientRect();
    var msg = { type: 'select', id: Number(top.getAttribute('data-elysium-element')), rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } };
    // Wo geklickt wurde: Genau dort geht im Editor das kleine Fenster auf
    if (click && typeof click.clientX === 'number') msg.point = { x: click.clientX, y: click.clientY };
    for (var k in hit || {}) msg[k] = hit[k];
    post(msg);
  }
  /** Pfad eines Textfeldes in der Nähe – daran erkennt der Editor, in welchem Teil des Elements der Klick lag (z. B. welche Kachel) */
  function fieldNearby(node, el) {
    for (var a = node.parentElement; a; a = a.parentElement) {
      var f = a.querySelector('[data-elysium-field]');
      if (f) return f.getAttribute('data-elysium-field');
      if (a === el) break;
    }
    return null;
  }

  function startEdit(field) {
    if (editing === field) return;
    stopEdit();
    hideUi();
    editing = field;
    placeRails();
    field.setAttribute('contenteditable', 'plaintext-only');
    if (field.contentEditable !== 'plaintext-only') field.setAttribute('contenteditable', 'true'); // ältere Browser
    field.setAttribute('spellcheck', 'true');
    field.focus();
    post({ type: 'focus', id: elementIdOf(field), field: field.getAttribute('data-elysium-field') });
  }

  function stopEdit() {
    if (!editing) return;
    editing.removeAttribute('contenteditable');
    editing = null;
    placeRails();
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
    target.querySelectorAll('[data-elysium-field]').forEach(function (f) {
      Array.prototype.forEach.call(f.getClientRects(), function (r) {
        if (y < r.top - 4 || y > r.bottom + 4) return;
        var d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        if (d < bestDist) { bestDist = d; best = f; }
      });
    });
    // Nur wirklich „daneben“: Ein Klick weit links oder rechts in derselben Zeile meint das Element, nicht diesen Text
    return bestDist <= 48 ? best : null;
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
      if (!adminOrigin || isolated !== null) return; // nicht im Editor (oder nur als Miniatur) → Seite verhält sich ganz normal
      var target = e.target && e.target.closest ? e.target : null;
      if (!target) return;
      if (target.closest('[data-elysium-ui]')) return; // eigene Knöpfe der Bridge
      var el = target.closest('[data-elysium-element]');
      if (!el) {
        // Links zu fremden Adressen im Editor nicht folgen: Sonst stünde eine fremde Seite im Vorschau-Rahmen des Backends
        var a = target.closest('a[href]');
        if (a && a.origin !== location.origin && !a.hasAttribute('download')) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      // Klick auf einen Button oder Link des Elements: direkt im Button weiterschreiben – und daneben geht ein kleines
      // Fenster nur für das Ziel des Links auf. (Links mitten in einem Fließtext sind Text und werden wie dieser bearbeitet.)
      var link = target.closest('a[href]');
      if (link && el.contains(link)) {
        var label = link.hasAttribute('data-elysium-field') ? link : link.querySelector('[data-elysium-field]');
        if (label || !link.closest('[data-elysium-field]')) {
          e.preventDefault();
          e.stopPropagation();
          clearTimeout(selectTimer);
          if (label) startEdit(label);
          else stopEdit();
          select(el, link, {
            kind: 'link',
            field: label ? label.getAttribute('data-elysium-field') : fieldNearby(link, el),
            exact: !!label,
            // Frontends können das Link-Feld ausdrücklich nennen: <a data-elysium-link="ctaLink">
            key: link.getAttribute('data-elysium-link'),
          }, e);
          return;
        }
      }
      // Klick auf ein Bild: kleines Fenster nur für dieses Bild
      var image = target.closest('img, picture');
      if (image && el.contains(image) && !target.closest('[data-elysium-field]')) {
        var img = image.tagName === 'IMG' ? image : image.querySelector('img');
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(selectTimer);
        stopEdit();
        select(el, image, { kind: 'image', field: fieldNearby(image, el), src: img ? img.currentSrc || img.src : '' }, e);
        return;
      }
      var field = target.closest('[data-elysium-field]');
      // Akkordeons (<details>): Ein Klick in die Zeile neben den Text (z. B. auf das „+“) klappt normal auf und zu –
      // sonst käme man nie an den Inhalt darunter.
      var summary = target.closest('summary');
      if (!field && summary) return;
      e.preventDefault(); // Links im Editor nicht folgen
      e.stopPropagation();
      clearTimeout(selectTimer);
      if (field && el.contains(field)) {
        // Text der Akkordeon-Zeile angeklickt: aufklappen (nie zu), damit der Inhalt dazu beim Schreiben zu sehen ist
        if (summary && summary.parentElement && summary.parentElement.tagName === 'DETAILS') summary.parentElement.open = true;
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
      var at = { clientX: e.clientX, clientY: e.clientY };
      selectTimer = setTimeout(function () { select(el, el, { kind: 'element' }, at); }, 260);
    },
    true,
  );

  // Jeder Klick in die Seite: Der Editor schließt damit ein offenes kleines Fenster (wie ein Klick daneben)
  document.addEventListener(
    'pointerdown',
    function (e) {
      if (adminOrigin && isolated === null && !(e.target && e.target.closest && e.target.closest('[data-elysium-ui]'))) post({ type: 'pointer' });
    },
    true,
  );

  document.addEventListener(
    'input',
    function (e) {
      var field = e.target && e.target.closest ? e.target.closest('[data-elysium-field]') : null;
      if (!field || field !== editing) return;
      post({ type: 'edit', id: elementIdOf(field), field: field.getAttribute('data-elysium-field'), value: field.innerText.replace(/ /g, ' ') });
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
      // Escape ohne offene Eingabe: Der Editor schließt damit ein offenes kleines Fenster (die Tasten landen hier, nicht bei ihm)
      if (!editing && e.key === 'Escape') post({ type: 'pointer' });
      if (!editing) return;
      // Enter beendet die Eingabe (Shift+Enter für Zeilenumbruch in mehrzeiligen Feldern)
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') {
        e.preventDefault();
        editing.blur();
      }
    },
    true,
  );

  // Ein Leerzeichen in der Akkordeon-Zeile soll schreiben, nicht zuklappen (manche Browser schalten beim Loslassen der Taste um)
  document.addEventListener(
    'keyup',
    function (e) {
      if (editing && e.key === ' ' && editing.closest('summary')) e.preventDefault();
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
    if (!d || d.source !== 'elysium-admin') return;
    if (!adminOrigin) {
      adminOrigin = e.origin;
      // Als Miniatur ohne die Hervorhebungen des Editors
      if (!d.thumbnail) document.head.appendChild(css);
    }
    if (d.type === 'update') {
      if (editing) deferred = d.payload;
      else deliver(d.payload);
    }
    if (d.type === 'hello' || d.type === 'mode') {
      structure = !!d.structure;
      aiOn = !!d.ai;
      if (typeof d.scale === 'number' && d.scale > 0) uiScale = Math.min(2.5, Math.max(1, 1 / d.scale));
      placed = '';
      if (!structure) hideUi();
      railsKey = '';
      placeRails();
    }
    if (d.type === 'highlight') highlight(Number(d.id), !!d.edit, 0);
    if (d.type === 'isolate') isolate(Number(d.id), 0);
    if (d.type === 'reload') location.reload();
  });

  // Anklopfen: enthält bewusst keine Daten und darf deshalb an jede einbettende Seite gehen.
  // Der Editor antwortet mit „hello“ – erst danach ist die Bridge aktiv.
  window.parent.postMessage({ source: 'elysium-bridge', type: 'ready' }, '*');
})();
