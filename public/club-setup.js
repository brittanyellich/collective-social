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
const zoneSelect = document.querySelector('select[data-time-zone]');
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
if (zoneSelect && browserZone && [...zoneSelect.options].some(option => option.value === browserZone)) zoneSelect.value = browserZone;
// Only the field for the chosen location kind is required.
const kinds = document.querySelectorAll('input[name="locationKind"]');
const link = document.querySelector('input[name="meetingUrl"]');
const place = document.querySelector('input[name="place"]');
const syncLocation = () => {
  const kind = document.querySelector('input[name="locationKind"]:checked')?.value;
  if (link) { link.required = kind === 'online'; link.closest('label').hidden = kind === 'in-person'; }
  if (place) { place.required = kind === 'in-person'; place.closest('label').hidden = kind === 'online'; }
};
for (const input of kinds) input.addEventListener('change', syncLocation);
syncLocation();
