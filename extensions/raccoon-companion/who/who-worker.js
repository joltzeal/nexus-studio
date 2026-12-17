// Dedicated Web Worker for who-are-you workerNav consistency check
// Loaded via script-src 'self' (no blob: URL needed under strict MV3 CSP).
try {
  const langs = Array.isArray(navigator.languages)
    ? navigator.languages.join(',')
    : navigator.language || ''
  let tz = ''
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    tz = ''
  }
  self.postMessage({
    ua: navigator.userAgent || '',
    langs,
    plat: navigator.platform || '',
    tz,
  })
} catch {
  self.postMessage(null)
}
