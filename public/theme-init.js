// Apply the reading appearance before first paint: saved choice first,
// otherwise the system preference. Prevents a light flash for dark users.
// Externalisé depuis index.html pour que la CSP puisse rester en `script-src 'self'`.
(function () {
  var theme = 'light';
  try {
    var saved = localStorage.getItem('site-theme');
    if (saved === 'sepia') saved = 'reading';
    if (saved === 'light' || saved === 'reading' || saved === 'dark') {
      theme = saved;
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      theme = 'dark';
    }
  } catch (error) {
    theme = 'light';
  }
  var root = document.documentElement;

  // Language and direction come from the URL prefix, before first paint. The
  // router used to set them after mount, which switched every title from the
  // Arabic display face to the Latin serif one frame later — the biggest
  // layout shift on /fr and /en. `/admin` builds share this file but set their
  // own language, so they are left alone.
  try {
    var match = location.pathname.match(/^\/(ar|en|fr)(?:\/|$)/);
    var lang = match ? match[1] : 'ar';
    root.lang = lang;
    root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  } catch (error) {
    root.lang = 'ar';
    root.dir = 'rtl';
  }

  root.dataset.theme = theme;
  root.dataset.siteTheme = theme;
  if (theme === 'dark') root.classList.add('dark');
  root.style.colorScheme = theme === 'dark' ? 'dark' : 'light';
})();
