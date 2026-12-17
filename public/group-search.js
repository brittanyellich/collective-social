// Group search typeahead. Suggestions come only from groups Discover has
// already verified. Typing and pressing Enter still submits the GET form.
const input = document.getElementById('group-search');
const list = document.getElementById('group-search-suggestions');
const status = document.getElementById('group-search-status');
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

  const close = () => {
    list.hidden = true;
    list.replaceChildren();
    options = [];
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  // Drop any pending request so a late answer can't reopen the list.
  const cancel = () => {
    clearTimeout(timer);
    controller?.abort();
    controller = undefined;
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
    cancel();
    input.value = option.dataset.label;
    close();
    status.textContent = 'Opening ' + option.dataset.label;
    location.assign('/groups/' + encodeURIComponent(option.dataset.id));
  };
  const render = groups => {
    list.replaceChildren();
    options = groups.filter(group => typeof group?.id === 'string').map((group, i) => {
      const label = group.name || group.handle || group.id;
      const option = document.createElement('li');
      option.id = 'group-search-option-' + i;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.dataset.id = group.id;
      option.dataset.label = label;
      const face = document.createElement('span');
      face.className = 'avatar';
      face.setAttribute('aria-hidden', 'true');
      face.textContent = Array.from(label)[0]?.toUpperCase() ?? '';
      if (typeof group.avatar === 'string' && group.avatar.startsWith('/avatars/')) {
        const image = document.createElement('img');
        image.alt = '';
        image.src = group.avatar;
        face.append(image);
      }
      const text = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = label;
      text.append(name);
      if (group.handle && group.handle !== label) {
        const small = document.createElement('small');
        small.textContent = group.handle;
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
    const query = input.value.trim();
    if (query.length < 2 || query.length > 100) return;
    timer = setTimeout(async () => {
      const mine = controller = new AbortController();
      try {
        const response = await fetch('/groups/suggest?' + new URLSearchParams({ q: query }), {
          signal: AbortSignal.any([mine.signal, AbortSignal.timeout(4000)]), credentials: 'same-origin' });
        const { groups } = await response.json();
        // Ignore answers to anything but the latest keystroke.
        if (mine !== controller || input.value.trim() !== query) return;
        render(Array.isArray(groups) ? groups.slice(0, 6) : []);
      } catch {
        // Suggestions are optional; the search form still works.
        if (mine === controller) close();
      }
    }, 250);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      cancel();
      if (!list.hidden) event.preventDefault();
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
  input.addEventListener('blur', () => {
    cancel();
    setTimeout(close, 100);
  });
}
