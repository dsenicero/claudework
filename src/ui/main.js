// GRIDIRON LAB — placeholder entry point (the UI team replaces this file).
// Proves the build pipeline end to end: the bundle runs from file:// and reports a successful boot.
const BOOT_MESSAGE = 'GRIDIRON LAB build OK';

function boot() {
  const app = document.getElementById('app');
  if (app) app.textContent = BOOT_MESSAGE;
  window.__GL_BOOT_OK = true;
}

boot();
