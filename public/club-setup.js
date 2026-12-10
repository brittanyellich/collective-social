const rows = document.querySelector('[data-section-rows]');
const template = document.querySelector('[data-section-template]');
const addSection = document.querySelector('[data-add-section]');
if (rows && template && addSection) {
  addSection.hidden = false;
  addSection.addEventListener('click', () => {
    rows.append(template.content.cloneNode(true));
    rows.lastElementChild.querySelector('input').focus();
    addSection.disabled = rows.childElementCount >= 30;
  });
}
const timeZone = document.querySelector('input[name="timeZone"]');
if (timeZone && !timeZone.value) {
  timeZone.value = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
}
