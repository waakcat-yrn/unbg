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
  window.UNBG = { config: CFG, isUrl, applyDonate, applyContact };
})();
