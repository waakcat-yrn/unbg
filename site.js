// Shared on every page. Reads window.UNBG_CONFIG (config.js) and shows the optional
// donation and contact links only when they are configured. Nothing here is required
// for the tool to work; it only reveals links that have a real destination.
(function () {
  const CFG = Object.assign({ donateUrl: '', contactEmail: '' }, window.UNBG_CONFIG || {});
  const isUrl = (u) => /^https?:\/\//.test(u || '');

  // Donation: every `.donate-only` element stays hidden until a URL exists;
  // every `.donate-link` then points at it.
  function applyDonate(root) {
    const hasDonate = isUrl(CFG.donateUrl);
    for (const el of root.querySelectorAll('.donate-only')) el.hidden = !hasDonate;
    if (hasDonate) {
      for (const a of root.querySelectorAll('.donate-link')) { a.href = CFG.donateUrl; a.target = '_blank'; a.rel = 'noopener'; }
    }
    return hasDonate;
  }

  // Contact: `.contact-only` shows and `.contact-link` becomes a mailto when an email is set;
  // `.no-contact` (the GitHub-issues fallback) hides.
  function applyContact(root) {
    const hasContact = /@/.test(CFG.contactEmail || '');
    for (const el of root.querySelectorAll('.contact-only')) el.hidden = !hasContact;
    for (const el of root.querySelectorAll('.no-contact')) el.hidden = hasContact;
    if (hasContact) for (const a of root.querySelectorAll('.contact-link')) a.href = 'mailto:' + CFG.contactEmail;
    return hasContact;
  }

  // Mark the current page in the header nav.
  const here = location.pathname.split('/').pop() || 'index.html';
  for (const a of document.querySelectorAll('.top nav a[href]')) {
    const href = a.getAttribute('href');
    if (href.startsWith('#') || /^https?:/.test(href)) continue;
    if ((href.split('#')[0] || 'index.html') === here) a.setAttribute('aria-current', 'page');
  }

  applyDonate(document);
  applyContact(document);

  // Contact card: a mailto link alone does nothing on machines without a mail app, so every
  // contact link opens a small card with the address, a Copy button, Gmail and the mail app.
  function contactCard(anchor) {
    const email = CFG.contactEmail;
    let card = document.getElementById('contact-card');
    if (card) { card.remove(); return; }
    card = document.createElement('div');
    card.id = 'contact-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Contact');
    card.innerHTML = `
      <div class="cc-title">Say hello</div>
      <div class="cc-email">${email}</div>
      <div class="cc-actions">
        <button type="button" class="btn white cc-copy">Copy address</button>
        <a class="btn outline" href="https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(email)}" target="_blank" rel="noopener">Open in Gmail</a>
        <a class="btn outline" href="mailto:${email}">Mail app</a>
      </div>
      <div class="cc-note">Bug reports, photos that fail, ideas. Replies are human.</div>`;
    document.body.appendChild(card);
    const r = anchor.getBoundingClientRect();
    const w = Math.min(340, innerWidth - 24);
    card.style.width = w + 'px';
    card.style.top = (r.bottom + 10 + scrollY) + 'px';
    card.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.right - w)) + 'px';
    const copy = card.querySelector('.cc-copy');
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(email); copy.textContent = 'Copied ✓'; }
      catch { copy.textContent = 'Select and copy above'; }
      setTimeout(() => { copy.textContent = 'Copy address'; }, 1800);
    });
    const close = (ev) => { if (!card.contains(ev.target) && ev.target !== anchor && !anchor.contains(ev.target)) { card.remove(); document.removeEventListener('click', close); } };
    setTimeout(() => document.addEventListener('click', close), 0);
    document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { card.remove(); document.removeEventListener('keydown', esc); } });
  }
  if (/@/.test(CFG.contactEmail || '')) {
    for (const a of document.querySelectorAll('a[href^="mailto:"], .contact-link')) {
      a.addEventListener('click', (ev) => { ev.preventDefault(); contactCard(a); });
    }
  }
  window.UNBG = { config: CFG, isUrl, applyDonate, applyContact };
})();
