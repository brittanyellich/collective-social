// Prompt chips fill the response box; they never post. An existing draft is
// kept: the prompt is added on a new line below it instead of replacing it.
export function promptDraft(draft, prompt) {
  if (!draft.trim()) return prompt;
  if (draft.includes(prompt)) return draft;
  return draft.replace(/\s*$/, '') + '\n\n' + prompt;
}

if (typeof document !== 'undefined') {
  const picker = document.querySelector('[data-prompt-chips]');
  const box = document.getElementById('thread-response');
  if (picker && box) {
    picker.hidden = false;
    picker.addEventListener('click', event => {
      const chip = event.target.closest('button[data-prompt]');
      if (!chip) return;
      box.value = promptDraft(box.value, chip.dataset.prompt);
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  }
}
