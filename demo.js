(() => {
  const root = document.documentElement;
  const toggle = document.querySelector('[data-theme-toggle]');
  let theme = 'dark';
  try {
    if (localStorage.getItem('souldex-theme') === 'light') theme = 'light';
  } catch {}

  function showTheme() {
    root.dataset.theme = theme;
    if (!toggle) return;
    const light = theme === 'light';
    toggle.setAttribute('aria-pressed', String(light));
    toggle.querySelector('[aria-hidden]').textContent = light ? '☾' : '☀';
  }

  showTheme();
  if (toggle) {
    toggle.hidden = false;
    toggle.addEventListener('click', () => {
      theme = theme === 'light' ? 'dark' : 'light';
      try { localStorage.setItem('souldex-theme', theme); } catch {}
      showTheme();
    });
  }

  for (const button of document.querySelectorAll('[data-copy]')) {
    if (!navigator.clipboard) continue;
    const code = document.getElementById(button.dataset.copy);
    const feedback = document.getElementById(button.dataset.feedback);
    if (!code || !feedback) continue;
    button.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.innerText);
        feedback.textContent = button.dataset.success;
      } catch {
        feedback.textContent = button.dataset.failure;
      }
    });
  }
})();
