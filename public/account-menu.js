(() => {
  const menu = document.querySelector('.account-menu');
  if (!menu) return;
  const toggle = menu.querySelector('summary');
  const list = menu.querySelector('.account-menu-items');
  const items = () => [...menu.querySelectorAll('[data-menu-item]')];
  // Menu semantics only once the arrow-key handlers below exist.
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-expanded', 'false');
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', 'Account');
  items().forEach(item => item.setAttribute('role', 'menuitem'));
  const setOpen = (open, focus) => {
    menu.open = open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open && focus) items()[focus === 'last' ? items().length - 1 : 0].focus();
  };
  const close = (refocus) => { setOpen(false); if (refocus) toggle.focus(); };
  toggle.addEventListener('click', (event) => {
    event.preventDefault();
    setOpen(!menu.open, event.detail === 0 ? 'first' : undefined);
  });
  toggle.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true, event.key === 'ArrowUp' ? 'last' : 'first');
    } else if (event.key === 'Escape' && menu.open) { event.preventDefault(); close(true); }
  });
  list.addEventListener('keydown', (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);
    const moves = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: list.length - 1 };
    if (event.key in moves) {
      event.preventDefault();
      list[(moves[event.key] + list.length) % list.length].focus();
    } else if (event.key === 'Escape') { event.preventDefault(); close(true); }
    else if (event.key === 'Tab') close(false);
  });
  document.addEventListener('click', (event) => { if (menu.open && !menu.contains(event.target)) close(false); });

  const dialog = document.getElementById('connect-agent');
  const opener = menu.querySelector('[data-connect-agent]');
  if (dialog && opener && dialog.showModal) {
    opener.addEventListener('click', (event) => {
      event.preventDefault();
      close(false);
      dialog.showModal();
    });
    // After the browser's own focus restore, which targets the now-hidden menu item.
    dialog.addEventListener('close', () => setTimeout(() => toggle.focus()));
  }

  for (const button of document.querySelectorAll('[data-copy]')) {
    const field = document.getElementById(button.dataset.copy);
    const status = button.closest('dialog, section')?.querySelector('.copy-status');
    if (!field) continue;
    button.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(field.textContent);
        if (status) status.textContent = 'Copied';
        setTimeout(() => { if (status) status.textContent = ''; }, 3000);
      } catch {
        const range = document.createRange();
        range.selectNodeContents(field);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (status) status.textContent = 'Text selected. Press Ctrl+C or Command+C to copy.';
      }
    });
  }
})();
