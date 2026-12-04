/* Elysium CMS Demo-Frontend – zeigt, wie ein Frontend die Delivery-API nutzt. Kein Framework, kein Build. */
(function () {
  var BASE = '/demo';
  var app = document.getElementById('app');

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      if (attrs[k] == null || attrs[k] === false) continue;
      if (k === 'text') el.textContent = attrs[k];
      else el.setAttribute(k, attrs[k]);
    }
    (children || []).forEach(function (c) { if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }

  // TipTap-JSON → DOM (nur bekannte Knoten, Text immer als Text – kein innerHTML)
  // field/path: Feldpfad für die Inline-Bearbeitung (jeder Textabschnitt einzeln, Formatierung bleibt)
  function rich(node, field, path) {
    if (!node) return null;
    if (node.type === 'text') {
      var t = field ? h('span', { 'data-elysium-field': field + '.' + path, text: node.text || '' }) : document.createTextNode(node.text || '');
      var out = t;
      (node.marks || []).forEach(function (m) {
        var tag = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code', link: 'a' }[m.type];
        if (!tag) return;
        var w = document.createElement(tag);
        if (tag === 'a' && m.attrs && /^(https?:|mailto:|tel:|\/|#)/.test(m.attrs.href)) w.setAttribute('href', m.attrs.href);
        w.appendChild(out);
        out = w;
      });
      return out;
    }
    var map = { doc: 'div', paragraph: 'p', bulletList: 'ul', orderedList: 'ol', listItem: 'li', blockquote: 'blockquote', codeBlock: 'pre', hardBreak: 'br', horizontalRule: 'hr' };
    var tag = node.type === 'heading' ? 'h' + Math.min(6, Math.max(2, (node.attrs && node.attrs.level) || 2)) : map[node.type];
    if (!tag) return null;
    var el = document.createElement(tag);
    (node.content || []).forEach(function (c, i) { var n = rich(c, field, (path ? path + '.' : '') + 'content.' + i); if (n) el.appendChild(n); });
    return el;
  }

  function img(m, w) {
    if (!m || !m.url || !/^image\//.test(m.mime)) return null;
    return h('img', { src: m.url + '?w=' + w + '&format=webp', alt: m.alt || '', loading: 'lazy' });
  }

  // Zweite Verteidigungslinie: Das Backend prüft Links beim Speichern – das Frontend verlässt sich nicht darauf.
  function safeUrl(u) {
    return typeof u === 'string' && /^(https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i.test(u) ? u : null;
  }

  function href(link) {
    if (!link) return null;
    return link.type === 'page' ? BASE + (link.path === '/' ? '/' : link.path) : safeUrl(link.url);
  }

  // f(p, key): Feldpfad für die Inline-Bearbeitung im Editor (data-elysium-field), p = Präfix bei verschachtelten Elementen
  function f(p, key) { return (p || '') + key; }
  var F = 'data-elysium-field';
  function attrs(base, p, key) { base[F] = f(p, key); return base; }

  var R = {
    hero: function (d, p) {
      return h('section', { class: 'hero' }, [h('h1', attrs({ text: d.headline }, p, 'headline')), d.subline && h('p', attrs({ text: d.subline }, p, 'subline')), d.ctaLabel && d.ctaLink && h('a', attrs({ class: 'btn', href: href(d.ctaLink), 'data-nav': d.ctaLink.type === 'page' ? '' : null, text: d.ctaLabel }, p, 'ctaLabel')), img(d.image, 1600)]);
    },
    text: function (d, p) { return h('section', {}, [d.headline && h('h2', attrs({ text: d.headline }, p, 'headline')), rich(d.body, f(p, 'body'), '')]); },
    'text-image': function (d, p) {
      return h('section', { class: 'ti ' + (d.imagePosition === 'right' ? 'right' : '') }, [h('div', { class: 'media' }, [img(d.image, 1000)]), h('div', {}, [d.headline && h('h2', attrs({ text: d.headline }, p, 'headline')), rich(d.body, f(p, 'body'), '')])]);
    },
    faq: function (d, p) {
      return h('section', { class: 'faq' }, [d.headline && h('h2', attrs({ text: d.headline }, p, 'headline'))].concat((d.items || []).map(function (i, n) {
        return h('details', {}, [h('summary', {}, [h('span', attrs({ text: i.question }, p, 'items.' + n + '.question'))]), h('p', attrs({ text: i.answer }, p, 'items.' + n + '.answer'))]);
      })));
    },
    gallery: function (d, p) {
      return h('section', { class: 'gallery' }, [d.headline && h('h2', attrs({ text: d.headline }, p, 'headline')), h('div', { class: 'grid' }, (d.images || []).map(function (i, n) { return h('figure', {}, [img(i.image, 600), i.caption && h('figcaption', attrs({ text: i.caption }, p, 'images.' + n + '.caption'))]); }))]);
    },
    cta: function (d, p) {
      return h('section', { class: 'cta ' + (d.tone || '') }, [h('h2', attrs({ text: d.title }, p, 'title')), d.text && h('p', attrs({ text: d.text }, p, 'text')), d.buttonLabel && d.link && h('a', attrs({ class: 'btn', href: href(d.link), text: d.buttonLabel }, p, 'buttonLabel'))]);
    },
    quote: function (d, p) {
      return h('section', { class: 'quote' }, [h('blockquote', attrs({ text: d.quote }, p, 'quote')), (d.author || d.role) && h('cite', {}, [d.author && h('span', attrs({ text: d.author }, p, 'author')), d.author && d.role && ', ', d.role && h('span', attrs({ text: d.role }, p, 'role'))])]);
    },
  };

  // Verschachtelte Elemente (Feldtyp „Elemente“) generisch rendern; Feldpfad z. B. "left.<uid>.data."
  function blocks(list, prefix) { return (list || []).map(function (b) { return element(b, prefix + b.id + '.data.'); }); }

  function element(el, prefix) {
    var nested = prefix != null;
    var render = R[el.type];
    var node;
    if (render) node = render(el.data, prefix || '');
    else {
      var nestedLists = Object.keys(el.data).filter(function (k) { return Array.isArray(el.data[k]) && el.data[k].length && el.data[k][0] && el.data[k][0].type && el.data[k][0].data; });
      node = nestedLists.length
        ? h('section', { class: 'cols' }, nestedLists.map(function (k) { return h('div', {}, blocks(el.data[k], (prefix || '') + k + '.')); }))
        : h('div', { class: 'generic', text: 'Element „' + el.type + '“ – für diesen Typ gibt es im Demo-Frontend noch keine Vorlage.' });
    }
    if (!nested) node.setAttribute('data-elysium-element', el.id);
    if (el.anchor) node.id = el.anchor;
    return node;
  }

  function render(json) {
    var page = json.page;
    document.title = page.meta.seoTitle + ' · ' + json.site.name;
    document.documentElement.lang = page.lang;
    document.querySelector('.brand').textContent = json.site.name;
    var nav = document.querySelector('.nav');
    nav.innerHTML = '';
    (json.navigation || []).forEach(function (n) {
      nav.appendChild(h('a', { href: n.kind === 'link' ? safeUrl(n.url) : BASE + n.path, class: page.path.indexOf(n.path) === 0 ? 'active' : null, 'data-nav': n.kind === 'link' ? null : '', text: n.title }));
    });
    var langs = document.querySelector('.langs');
    langs.innerHTML = '';
    if ((page.alternates || []).length > 1) {
      page.alternates.forEach(function (a) { langs.appendChild(h('a', { href: BASE + (a.path === '/' ? '/' : a.path), class: a.lang === page.lang ? 'active' : null, 'data-nav': '', text: a.lang })); });
    }
    app.innerHTML = '';
    page.elements.forEach(function (el) { app.appendChild(element(el, null)); });
    if (!page.elements.length) app.appendChild(h('p', { class: 'loading', text: 'Diese Seite hat noch keine Inhalte.' }));
  }

  function load() {
    var path = location.pathname.replace(/^\/demo/, '') || '/';
    var api = '/page' + (path === '/' ? '' : path.replace(/\/$/, '')) + location.search;
    document.getElementById('src').textContent = 'GET ' + api;
    fetch(api, { credentials: 'same-origin' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, json: j }; }); })
      .then(function (res) {
        // Im Editor ist inzwischen der Arbeitsstand angekommen – der ist neuer als der veröffentlichte von hier
        if (live) return;
        // Externe Weiterleitungen stehen im JSON (kein Location-Header) – der Browser wechselt selbst dorthin
        var to = res.json && res.json.redirect && safeUrl(res.json.redirect.to);
        if (to && /^https?:\/\//i.test(to)) {
          if (!(window.elysium && window.elysium.inEditor)) location.href = to;
          app.innerHTML = '';
          app.appendChild(h('p', { class: 'loading', text: 'Weiterleitung nach ' + to }));
          return;
        }
        if (!res.ok) { app.innerHTML = ''; app.appendChild(h('p', { class: 'error', text: res.json.message || 'Seite nicht gefunden.' })); return; }
        render(res.json);
      });
  }

  // Interne Links ohne Neuladen
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-nav]');
    if (!a || (window.elysium && window.elysium.inEditor)) return;
    e.preventDefault();
    history.pushState({}, '', a.getAttribute('href'));
    load();
    window.scrollTo(0, 0);
  });
  window.addEventListener('popstate', load);

  // Live-Vorschau: Backend schickt die Seite mit ungespeicherten Änderungen
  var live = false;
  if (window.elysium) window.elysium.onUpdate(function (json) { live = true; render(json); });
  load();
})();
