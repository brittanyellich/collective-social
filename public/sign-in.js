// Handle typeahead for the sign-in form. Typing a full handle and pressing Enter
// still submits normally; suggestions only fill the field.
const input = document.getElementById('account');
const list = document.getElementById('account-suggestions');
const status = document.getElementById('account-status');
if (input && list && status) {
  let timer;
  let controller;
  let options = [];
  let active = -1;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');
  input.autocomplete = 'off';

  // Dropping pending work means a late answer can't reopen a dismissed or edited list.
  const cancel = () => {
    clearTimeout(timer);
    controller?.abort();
    controller = undefined;
  };
  const close = () => {
    list.hidden = true;
    list.replaceChildren();
    options = [];
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const highlight = index => {
    active = index;
    options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    if (index >= 0) {
      input.setAttribute('aria-activedescendant', options[index].id);
      options[index].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const choose = option => {
    input.value = option.dataset.handle;
    close();
    status.textContent = '@' + option.dataset.handle + ' selected';
    input.focus();
  };
  const render = actors => {
    close();
    options = actors.map((actor, i) => {
      const option = document.createElement('li');
      option.id = 'account-option-' + i;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.dataset.handle = actor.handle;
      const face = document.createElement('span');
      face.className = 'avatar';
      face.setAttribute('aria-hidden', 'true');
      face.textContent = Array.from(actor.displayName || actor.handle)[0]?.toUpperCase() ?? '';
      if (actor.avatar?.startsWith('/avatars/')) {
        const image = document.createElement('img');
        image.alt = '';
        image.src = actor.avatar;
        face.append(image);
      }
      const text = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = actor.displayName || '@' + actor.handle;
      text.append(name);
      if (actor.displayName) {
        const small = document.createElement('small');
        small.textContent = '@' + actor.handle;
        text.append(small);
      }
      option.append(face, text);
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', () => choose(option));
      return option;
    });
    list.append(...options);
    list.hidden = !options.length;
    input.setAttribute('aria-expanded', String(options.length > 0));
    active = -1;
    status.textContent = options.length ? `${options.length} suggestion${options.length === 1 ? '' : 's'}. Use the up and down arrows to choose.` : '';
  };

  input.addEventListener('input', () => {
    cancel();
    close();
    const query = input.value.trim().replace(/^@/, '');
    if (query.length < 2 || query.length > 64) return;
    timer = setTimeout(async () => {
      const mine = controller = new AbortController();
      try {
        const response = await fetch('/typeahead?' + new URLSearchParams({ q: query }), {
          signal: AbortSignal.any([mine.signal, AbortSignal.timeout(4000)]), credentials: 'omit' });
        const { actors } = await response.json();
        // Ignore answers to anything but the latest keystroke.
        if (mine !== controller || input.value.trim().replace(/^@/, '') !== query) return;
        render(Array.isArray(actors) ? actors : []);
      } catch {
        // Suggestions are optional; the typed handle still signs in.
        if (mine === controller) close();
      }
    }, 250);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (!list.hidden) event.preventDefault();
      cancel();
      close();
      return;
    }
    if (list.hidden || !options.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      highlight(active < 0 && step < 0 ? options.length - 1 : (active + step + options.length) % options.length);
    } else if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      choose(options[active]);
    }
  });
  input.addEventListener('blur', () => setTimeout(() => { cancel(); close(); }, 100));
}
