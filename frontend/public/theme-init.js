// Apply the saved theme and text size before first paint; keys match theme-provider.tsx and lib/preferences.ts.
// A file, not an inline script, so the Content-Security-Policy needs no 'unsafe-inline' (frontend/deploy).
try {
  var t = localStorage.getItem('aviatlas-theme');
  var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  var size = localStorage.getItem('aviatlas-text-size');
  if (size === 'small' || size === 'large') document.documentElement.dataset.textSize = size;
} catch (e) {}
