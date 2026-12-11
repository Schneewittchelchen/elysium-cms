{
  const root = document.documentElement;
  for (const t of document.querySelectorAll('.js-theme')) {
    t.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      if (next === 'dark') root.dataset.theme = 'dark'; else delete root.dataset.theme;
      try { localStorage.setItem('elysium-site-theme', next); } catch {}
    });
  }
  const nav = document.querySelector('nav');
  const burger = document.getElementById('burger');
  const setMenu = (open) => {
    nav.classList.toggle('open', open);
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  };
  burger.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  // Auf kleinen Bildschirmen ist die Seitenleiste eingeklappt
  const side = document.querySelector('.docs-nav details');
  const small = matchMedia('(max-width: 900px)');
  const fit = () => { if (side) side.open = !small.matches; };
  fit();
  small.addEventListener('change', fit);
  for (const b of document.querySelectorAll('.code .copy')) {
    b.addEventListener('click', async () => {
      const text = b.parentElement.querySelector('code').textContent;
      try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; }
      catch { b.textContent = 'Select & copy'; }
      setTimeout(() => { b.textContent = 'Copy'; }, 1600);
    });
  }
}
