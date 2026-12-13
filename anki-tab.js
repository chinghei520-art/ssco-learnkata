import { ankiScreenHtml } from './anki.js';

export function renderAnkiTab({ container, view, onReveal, onGrade, onImport }) {
  container.innerHTML = ankiScreenHtml(view);
  const file = container.querySelector('#ankiFile');
  if (file) {
    file.addEventListener('change', async (ev) => {
      const picked = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!picked) return;
      try {
        const text = await picked.text();
        await onImport(text);
      } catch (_) {
        await onImport('');
      }
    });
  }
  const reveal = container.querySelector('#ankiReveal');
  if (reveal) reveal.addEventListener('click', () => onReveal());
  container.querySelectorAll('[data-anki-grade]').forEach((btn) => {
    btn.addEventListener('click', () => onGrade(Number(btn.dataset.ankiGrade)));
  });
}
