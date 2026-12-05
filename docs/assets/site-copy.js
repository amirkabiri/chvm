'use strict';

for (const button of document.querySelectorAll('button[data-copy]')) {
  const commands = document.getElementById(button.dataset.copy);
  const message = button.parentElement.querySelector('[role="status"]');
  if (!commands || !message) continue;

  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(commands.textContent);
      message.textContent = 'Copied.';
    } catch {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(commands);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      message.textContent = 'Use your keyboard or menu to copy the commands.';
    }
  });
}
