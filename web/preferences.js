(function (target) {
  function minutes(value) { if (!/^\d{2}:\d{2}$/.test(value || '')) return null; const [h, m] = value.split(':').map(Number); return h < 24 && m < 60 ? h * 60 + m : null; }
  function resolveTheme(mode, systemLight, now, lightStart = '07:00', darkStart = '19:00') {
    if (mode === 'system') return systemLight ? 'light' : 'dark';
    if (mode !== 'auto') return mode === 'light' ? 'light' : 'dark';
    const start = minutes(lightStart) ?? 420, end = minutes(darkStart) ?? 1140;
    const current = now.getHours() * 60 + now.getMinutes();
    return (start < end ? current >= start && current < end : start > end ? current >= start || current < end : false) ? 'light' : 'dark';
  }
  function validImage(mime) { return ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime); }
  function validScreenMedia(mime) { return validImage(mime) || ['video/mp4', 'video/webm'].includes(mime); }
  const api = { minutes, resolveTheme, validImage, validScreenMedia };
  target.LaunchpadPrefs = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
