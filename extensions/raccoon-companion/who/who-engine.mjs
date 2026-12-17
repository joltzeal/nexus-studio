// Raccoon Companion Who-Are-You Detection Engine
// Full feature migration of https://github.com/yt1988/who-are-you (MIT License, Copyright (c) 2026 yt1988)
// Adapted for Raccoon Companion MV3 zero-fingerprint isolation:
// - All local browser/API/fingerprint probes run natively in the Profile's Chromium context.
// - All outbound network/exit/DNS/Tor/tracker probes execute out-of-band via Raccoon Rust Native Messaging
//   through the Profile's exact proxy (preserving manifest CSP `connect-src 'none'` and zero host_permissions).

import { GROUPS, COLUMNS, SNIFFERS, BLANKS, CHECKS, PROTO, COUNTED } from './sniffers.mjs'
import { TW, flagEmoji } from './regions.mjs'
import {
  nationality,
  device,
  browser,
  gpuName,
  gpuOS,
  kbdLayout,
  netKind,
  fontHints,
  checks,
  giveaways,
  protocols,
  offTxt,
  splitOf,
  tzCC,
  langCC,
  sysLangs,
  SYS_FONT_LIST,
  grade,
  physicalScreen,
  isSoftGpu,
  vmOf,
  looksLikeAddress,
  discreteGpu,
  rfpClock,
  idLies,
  FEATURES,
  engineRange,
  engineOff,
  rigOf,
  freshOf,
  isPublicDns,
  platformOff,
  glVendorOff,
  armSay,
  armGpu,
  macOf,
  v6Type,
  keystrokeStats,
} from './infer.mjs'
import { wasmProbe } from './wasm.mjs'
import { TZ_CC } from './egress.mjs'
import { appleModel, pcKind, batteryReading } from './models.mjs'
import { exifOf } from './exif.mjs'
import ZH_CN from './i18n-zh.mjs'
import EN_US from './i18n-en.mjs'
import CITIES_ZH_CN from './cities-zh-cn.mjs'

const DICTS = { 'zh-CN': ZH_CN, en: EN_US }
const PRIV_CHECKS = ['webrtc', 'dns', 'fp', 'fpb', 'tamper', 'bot']
const WEIGHT = {
  bot: 9,
  webrtc: 9,
  dns: 8,
  tz: 8,
  tamper: 7,
  fpb: 7,
  conn: 7,
  ua: 6,
  rtt: 6,
  split: 5,
  dc: 5,
  via: 4,
  lang: 4,
  syslang: 3,
  fp: 2,
}

const STORAGE_KEYS = {
  scene: 'who:scene',
  lang: 'who:lang',
  mask: 'who:mask',
  last: 'who:last',
  prev: 'who:prev',
  target: 'who:target',
  hist: 'who:hist',
}

const CC_ALIAS = {
  China: 'CN',
  'China mainland': 'CN',
  'Mainland China': 'CN',
  "People's Republic of China": 'CN',
  'Hong Kong': 'HK',
  'Hong Kong SAR': 'HK',
  Macao: 'MO',
  Macau: 'MO',
  'Macao SAR': 'MO',
  'Macau SAR': 'MO',
  Taiwan: 'TW',
  'South Korea': 'KR',
  Russia: 'RU',
  Vietnam: 'VN',
  Turkey: 'TR',
  Türkiye: 'TR',
  Czechia: 'CZ',
  'The Netherlands': 'NL',
  Netherlands: 'NL',
  'United States': 'US',
  'United Kingdom': 'GB',
}

const FONTS = [
  'Segoe UI',
  'Calibri',
  'Cambria',
  'Consolas',
  'Microsoft YaHei',
  'SimSun',
  'Microsoft JhengHei',
  'Yu Gothic',
  'Meiryo',
  'MS Gothic',
  'Malgun Gothic',
  'Leelawadee UI',
  'Nirmala UI',
  'Helvetica Neue',
  'PingFang SC',
  'PingFang TC',
  'Hiragino Sans',
  'Apple SD Gothic Neo',
  'Menlo',
  'Avenir',
  'Songti SC',
  'Ubuntu',
  'DejaVu Sans',
  'Liberation Sans',
  'Noto Sans CJK SC',
  'WenQuanYi Micro Hei',
  'Cantarell',
  'Roboto',
  'Noto Color Emoji',
  'Aptos',
  'Myriad Pro',
  'Minion Pro',
  'Source Han Sans',
  'Adobe Clean',
  'JetBrains Mono',
  'Fira Code',
  'Cascadia Code',
  'Source Code Pro',
  'Hack',
  'Inconsolata',
  'Comic Sans MS',
  'Arial',
  'Times New Roman',
  'Courier New',
  'Verdana',
  'Georgia',
]

const AGENTS = [
  ['ChatGPT-User', /ChatGPT-User/i],
  ['Claude-User', /Claude-User/i],
  ['Claude-SearchBot', /Claude-SearchBot/i],
  ['PerplexityBot', /PerplexityBot/i],
  ['Perplexity-User', /Perplexity-User/i],
  ['Operator', /OpenAI-Operator/i],
]

const LIE_GET = [
  [
    'Navigator',
    [
      'userAgent',
      'appVersion',
      'platform',
      'vendor',
      'language',
      'languages',
      'hardwareConcurrency',
      'deviceMemory',
      'maxTouchPoints',
      'webdriver',
      'plugins',
      'mimeTypes',
      'userAgentData',
      'connection',
      'doNotTrack',
      'pdfViewerEnabled',
    ],
  ],
  [
    'Screen',
    ['width', 'height', 'availWidth', 'availHeight', 'colorDepth', 'pixelDepth'],
  ],
  ['HTMLElement', ['offsetWidth', 'offsetHeight']],
]

const LIE_FN = [
  ['HTMLCanvasElement', ['toDataURL', 'toBlob', 'getContext']],
  [
    'CanvasRenderingContext2D',
    ['getImageData', 'measureText', 'fillText', 'isPointInPath'],
  ],
  [
    'WebGLRenderingContext',
    [
      'getParameter',
      'getExtension',
      'getSupportedExtensions',
      'readPixels',
      'getShaderPrecisionFormat',
    ],
  ],
  ['WebGL2RenderingContext', ['getParameter', 'readPixels']],
  ['AudioBuffer', ['getChannelData', 'copyFromChannel']],
  ['AnalyserNode', ['getFloatFrequencyData']],
  ['OfflineAudioContext', ['startRendering']],
  ['Date', ['getTimezoneOffset', 'toString']],
  ['Element', ['getBoundingClientRect', 'getClientRects']],
  ['Range', ['getBoundingClientRect', 'getClientRects']],
  ['Navigator', ['getBattery', 'sendBeacon']],
  ['MediaDevices', ['enumerateDevices']],
  ['Permissions', ['query']],
  ['Function', ['toString']],
  ['Math', ['random']],
]

const APIS = [
  ['WebUSB', () => 'usb' in navigator],
  ['Web Serial', () => 'serial' in navigator],
  ['WebHID', () => 'hid' in navigator],
  ['Web MIDI', () => 'requestMIDIAccess' in navigator],
  ['Web NFC', () => 'NDEFReader' in window],
  ['Idle Detection', () => 'IdleDetector' in window],
  ['Compute Pressure', () => 'PressureObserver' in window],
  ['Local Font Access', () => 'queryLocalFonts' in window],
  ['Window Management', () => 'getScreenDetails' in window],
  ['Contact Picker', () => 'contacts' in navigator],
  ['Installed Related Apps', () => 'getInstalledRelatedApps' in navigator],
  ['File System Access', () => 'showOpenFilePicker' in window],
]

const CSSV = [
  [105, 'selector(:has(*))'],
  [111, 'color: color-mix(in srgb, red, blue)'],
  [114, 'text-wrap: balance'],
  [115, 'animation-timeline: scroll()'],
  [117, 'transition-behavior: allow-discrete'],
  [123, 'field-sizing: content'],
  [125, 'anchor-name: --a'],
  [129, 'interpolate-size: allow-keywords'],
  [133, 'text-box: trim-both cap alphabetic'],
  [137, 'reading-flow: flex-visual'],
]

const AI_LANGS = [
  'zh',
  'zh-Hant',
  'ja',
  'ko',
  'es',
  'fr',
  'de',
  'pt',
  'ru',
  'ar',
  'hi',
  'it',
  'vi',
  'th',
  'id',
  'tr',
  'pl',
  'nl',
  'uk',
]

const TAG_KEY = 'who:tag'
const CACHE_NAME = 'who-tag'
const EXIT_IDS = ['ex_cn', 'ex_intl', 'ex_gpt', 'ex_claude', 'ex_cf']

const store = {
  get(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key, val) {
    try {
      window.localStorage.setItem(key, val)
    } catch {
      // Ignore unavailable storage.
    }
  },
  remove(key) {
    try {
      window.localStorage.removeItem(key)
    } catch {
      // Ignore unavailable storage.
    }
  },
}

const within = (promise, ms, fallback) =>
  Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ])

async function sha256Hex(str) {
  try {
    if (globalThis.crypto?.subtle?.digest) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
      return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('')
    }
  } catch {
    // Fallback below.
  }
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619)
  }
  const part = (h >>> 0).toString(16).padStart(8, '0')
  let h2 = 0x9e3779b9
  for (let i = str.length - 1; i >= 0; i--) {
    h2 = Math.imul(h2 ^ str.charCodeAt(i), 2246822519)
  }
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0')
  return `${part}${part2}${part}${part2}`
}

const shortHash = (h) => `${h.slice(0, 8)}·${h.slice(8, 16)}`

function safeMq(query) {
  try {
    return typeof window.matchMedia === 'function'
      ? Boolean(window.matchMedia(query).matches)
      : false
  } catch {
    return false
  }
}

function safeCssSupports(a, b) {
  try {
    if (!window.CSS || typeof window.CSS.supports !== 'function') return false
    return b !== undefined ? window.CSS.supports(a, b) : window.CSS.supports(a)
  } catch {
    return false
  }
}

function shortOrg(s) {
  let x = String(s || '')
    .replace(/\s*\([^)]*\)/g, '')
    .trim()
  let y
  do {
    y = x
    x = x
      .replace(
        /[,.]?\s+(inc|llc|l\.l\.c|ltd|limited|co|corp|corporation|company|gmbh|ag|s\.?a\.?|b\.?v\.?|pte|private|plc|oy|ab|as|srl|sas|kg)\.?$/i,
        '',
      )
      .trim()
  } while (x !== y && x)
  return x || String(s || '')
}

function orgName(s, asn) {
  return s && !looksLikeAddress(s) ? shortOrg(s) : asn ? `AS${asn}` : null
}

function tzOffset(tz) {
  try {
    const part = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    })
      .formatToParts(new Date())
      .find((x) => x.type === 'timeZoneName')?.value
    const m = part && part.match(/GMT([+-−])(\d{2}):?(\d{2})?/)
    return m ? (m[1] === '+' ? 1 : -1) * (+m[2] * 60 + +(m[3] || 0)) : 0
  } catch {
    return null
  }
}

let EN_CC = null
function ccOfName(name) {
  if (CC_ALIAS[name]) return CC_ALIAS[name]
  if (!EN_CC) {
    EN_CC = {}
    try {
      const en = new Intl.DisplayNames(['en'], { type: 'region' })
      const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
      const retired = new Set(
        'AN BU CS DD DY FX HV NH NT QU RH SU TP UK VD YD YU ZR'.split(' '),
      )
      for (const x of alpha) {
        for (const y of alpha) {
          const c = x + y
          const n = en.of(c)
          if (n && n !== c && !retired.has(c) && !(n in EN_CC)) {
            EN_CC[n] = c
          }
        }
      }
    } catch {
      // Ignore if Intl.DisplayNames unavailable.
    }
  }
  return EN_CC[name] || null
}

function ccOfText(s) {
  const text = String(s || '').trim()
  if (!text) return null
  const exact = ccOfName(text)
  if (exact) return exact
  if (!EN_CC) ccOfName('')
  for (const [name, cc] of [...Object.entries(EN_CC), ...Object.entries(CC_ALIAS)]) {
    if (name.length < 5) continue
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(^|[^A-Za-z])${escaped}([^A-Za-z]|$)`, 'i').test(text)) return cc
  }
  return null
}

function haversineKm(a, b, c, d) {
  const rad = (x) => (x * Math.PI) / 180
  const h =
    Math.sin(rad(c - a) / 2) ** 2 +
    Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

function maskIp(ip) {
  const s = String(ip || '')
  return s.includes(':')
    ? `${s.split(':').slice(0, 2).join(':')}:…`
    : `${s.split('.').slice(0, 2).join('.')}.•.•`
}

export function buildFpArtSvg(hex) {
  if (!hex || hex.length < 16) return ''
  const by = (i) =>
    parseInt(hex.slice((i * 2) % hex.length, ((i * 2) % hex.length) + 2), 16)
  const pt = (r, deg) => {
    const rad = ((deg - 90) * Math.PI) / 180
    return `${(32 + r * Math.cos(rad)).toFixed(2)} ${(32 + r * Math.sin(rad)).toFixed(2)}`
  }
  let d = ''
  let k = 0
  for (let i = 0; i < 7; i++) {
    const r = 6 + i * 3.9
    const parts = 1 + (by(k++) % 3)
    const turn = 360 / parts
    for (let p = 0; p < parts; p++) {
      const s = p * turn + (by(k++) / 255) * turn * 0.5
      const len = turn * (0.45 + (by(k++) / 255) * 0.45)
      d += `M${pt(r, s)}A${r} ${r} 0 ${len > 180 ? 1 : 0} 1 ${pt(r, s + len)}`
    }
  }
  return `<circle cx="32" cy="32" r="2.2"/><path d="${d}"/>`
}

function idbOp(mode, fn) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('no indexedDB'))
      return
    }
    const open = indexedDB.open('who', 1)
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('kv')) {
        open.result.createObjectStore('kv')
      }
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      try {
        const db = open.result
        const tx = db.transaction('kv', mode)
        const req = fn(tx.objectStore('kv'))
        tx.oncomplete = () => {
          db.close()
          resolve(req.result)
        }
        tx.onerror = () => reject(tx.error)
      } catch (err) {
        reject(err)
      }
    }
  })
}

const TRACE_STORES = [
  [
    'ls',
    {
      get: async () => store.get(TAG_KEY),
      set: async (v) => store.set(TAG_KEY, v),
      del: async () => store.remove(TAG_KEY),
    },
  ],
  [
    'idb',
    {
      get: () => idbOp('readonly', (s) => s.get('tag')),
      set: (v) => idbOp('readwrite', (s) => s.put(v, 'tag')),
      del: async () => {
        if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase('who')
      },
    },
  ],
  [
    'cache',
    {
      get: async () => {
        if (typeof caches === 'undefined') return null
        const r = await (await caches.open(CACHE_NAME)).match('/__who_tag')
        return r ? r.text() : null
      },
      set: async (v) => {
        if (typeof caches === 'undefined') return
        await (await caches.open(CACHE_NAME)).put('/__who_tag', new Response(v))
      },
      del: async () => {
        if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME)
      },
    },
  ],
  [
    'wname',
    {
      get: async () => (/^who:/.test(window.name || '') ? window.name.slice(4) : null),
      set: async (v) => {
        if (!window.name || /^who:/.test(window.name)) window.name = `who:${v}`
      },
      del: async () => {
        if (/^who:/.test(window.name || '')) window.name = ''
      },
    },
  ],
]

const runOnStores = (fn) =>
  Promise.all(
    TRACE_STORES.map(([, s]) =>
      within(
        Promise.resolve()
          .then(() => fn(s))
          .catch(() => null),
        1200,
        null,
      ),
    ),
  )

export function createWhoController(options = {}) {
  const rpc = typeof options.rpc === 'function' ? options.rpc : null
  const getSnapshot =
    typeof options.getSnapshot === 'function' ? options.getSnapshot : () => null
  const resolveAssetUrl =
    typeof options.resolveAssetUrl === 'function'
      ? options.resolveAssetUrl
      : (rel) => {
          try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
              return chrome.runtime.getURL(rel)
            }
          } catch {
            // Fall through.
          }
          return rel
        }

  const savedLang = store.get(STORAGE_KEYS.lang)
  const state = {
    lang: savedLang === 'en' ? 'en' : 'zh-CN',
    scene: store.get(STORAGE_KEYS.scene) === 'priv' ? 'priv' : 'all',
    masked: store.get(STORAGE_KEYS.mask) === '1',
    targetCC: store.get(STORAGE_KEYS.target) || '',
    searchQuery: '',
    running: false,
    completed: false,
    hasStarted: false,
    gen: 0,
    doneIds: new Set(),
    unsupIds: new Set(),
    rows: {},
    blanks: {},
    R: {},
    portrait: null,
    checks: {},
    grade: null,
    verdict: null,
    labels: [],
    todo: [],
    osTips: {},
    targetChecklist: null,
    returnVisit: null,
    compare: null,
    history: [],
    openRtb: null,
    fpSvg: '',
    networkNotice: null,
    interactiveBusy: {
      trackers: false,
      fonts: false,
      exif: false,
      gamepad: false,
      geoloc: false,
      sensors: false,
    },
  }

  const listeners = new Set()
  let emitTimer = null

  function emitNow() {
    if (emitTimer) {
      clearTimeout(emitTimer)
      emitTimer = null
    }
    for (const fn of listeners) {
      try {
        fn(state)
      } catch {
        // Keep other listeners running.
      }
    }
  }

  function emitSoon() {
    if (emitTimer) return
    emitTimer = setTimeout(emitNow, 45)
  }

  function subscribe(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function dict() {
    return DICTS[state.lang] || ZH_CN
  }

  function t(key, vars) {
    const L = dict()
    let s = L[key] ?? ZH_CN[key] ?? key
    if (vars) {
      for (const k of Object.keys(vars)) {
        s = s.split(`{${k}}`).join(String(vars[k] ?? ''))
      }
    }
    return s
  }

  function tn(key, n, vars) {
    const L = dict()
    let cat
    try {
      cat = new Intl.PluralRules(state.lang).select(n)
    } catch {
      cat = n === 1 ? 'one' : 'other'
    }
    const chosen = L[`${key}_${cat}`] != null ? `${key}_${cat}` : `${key}_other`
    return t(chosen, vars)
  }

  function list(arr) {
    return arr.join(t('v_join'))
  }

  function listSep() {
    return /^(zh|ja)/.test(state.lang) ? '、' : ', '
  }

  function displayNames(type) {
    try {
      return new Intl.DisplayNames([state.lang], { type })
    } catch {
      return null
    }
  }

  function cityName(s) {
    if (!s) return s
    if (state.lang === 'zh-CN') {
      return CITIES_ZH_CN[String(s).toLowerCase()] || s
    }
    return s
  }

  function citySep() {
    return state.lang === 'zh-CN' ? CITIES_ZH_CN._sep || '，' : ', '
  }

  function place(...parts) {
    return parts
      .filter(Boolean)
      .map(cityName)
      .filter((p, i, a) => a.indexOf(p) === i)
  }

  function country(cc) {
    if (!cc) return ''
    if (cc === 'TW') return TW[state.lang] || TW['zh-CN']
    const reg = displayNames('region')
    try {
      return reg ? reg.of(cc) : cc
    } catch {
      return cc
    }
  }

  function languageName(tag) {
    const lng = displayNames('language')
    const reg = displayNames('region')
    let s
    try {
      s = lng ? lng.of(tag) : tag
    } catch {
      s = tag
    }
    if (/-TW\b/i.test(tag) && reg) {
      try {
        const sys = reg.of('TW')
        if (sys && s.includes(sys)) s = s.replace(sys, TW[state.lang] || TW['zh-CN'])
      } catch {
        // Ignore.
      }
    }
    return s
  }

  function geoLine(c) {
    return c.city
      ? {
          text:
            [...place(c.city, c.region), country(c.country)].join(citySep()) +
            t('ex_geo'),
          note: t('s_geo_note'),
          short: t('s_geo_note_short'),
        }
      : {
          text: country(c.country) + t('geo_nocity'),
          note: c.region
            ? t('s_geo_note_region', { r: cityName(c.region) })
            : t('s_geo_note_short'),
          short: t('s_geo_note_short'),
        }
  }

  function tzNote(tz) {
    return tz === 'Asia/Shanghai' ? t('tz_cn') : ''
  }

  function tzLabel(tz) {
    try {
      return (
        new Intl.DateTimeFormat(state.lang, {
          timeZone: tz,
          timeZoneName: 'longGeneric',
        })
          .formatToParts(new Date())
          .find((x) => x.type === 'timeZoneName')?.value || tz
      )
    } catch {
      return tz
    }
  }

  function zoneLabel(tz, off, cc) {
    let name = ''
    try {
      if (tz) {
        name =
          new Intl.DateTimeFormat(state.lang, {
            timeZone: tz,
            timeZoneName: 'longGeneric',
          })
            .formatToParts(new Date())
            .find((x) => x.type === 'timeZoneName')?.value || ''
      }
    } catch {
      name = ''
    }
    if (!name && cc) name = country(cc)
    return `${name && !/^GMT|^UTC/.test(name) ? `${name} ` : ''}UTC${off}`
  }

  function ago(ts) {
    const s = Math.max(1, (Date.now() - ts) / 1000)
    const [n, unit] =
      s < 60
        ? [s, 'second']
        : s < 3600
          ? [s / 60, 'minute']
          : s < 86400
            ? [s / 3600, 'hour']
            : s < 2592000
              ? [s / 86400, 'day']
              : s < 31536000
                ? [s / 2592000, 'month']
                : [s / 31536000, 'year']
    try {
      return new Intl.RelativeTimeFormat(state.lang, { numeric: 'auto' }).format(
        -Math.floor(n),
        unit,
      )
    } catch {
      return `${Math.floor(n)} ${unit}`
    }
  }

  const rowName = (id) => t(`s_${id}`)
  const exitName = (id) => (id === 'ip' ? t('ex_self') : rowName(id))

  function setRow(id, text, opt = {}) {
    const existing = state.rows[id]
    if (!opt.force && state.doneIds.has(id) && existing) return
    state.doneIds.add(id)
    const flag = opt.flagCC ? flagEmoji(opt.flagCC) : ''
    const displayText = flag ? `${flag} ${text}` : text
    state.rows[id] = {
      id,
      text: displayText,
      rawText: text,
      flagCC: opt.flagCC || null,
      na: Boolean(opt.na),
      why: opt.why || '',
      note: opt.note ?? existing?.note ?? '',
      noteShort: opt.noteShort ?? existing?.noteShort ?? '',
      noteLie: Boolean(opt.noteLie ?? existing?.noteLie),
      interactive: opt.interactive || null,
    }
    emitSoon()
  }

  function setRowNote(id, full, short = '', lie = false) {
    if (!state.rows[id]) return
    state.rows[id] = {
      ...state.rows[id],
      note: full || '',
      noteShort: short || '',
      noteLie: Boolean(lie),
    }
    emitSoon()
  }

  function setNa(id, key = 'v_unsup', why = '') {
    if (key === 'v_unsup' && !state.doneIds.has(id)) {
      state.unsupIds.add(id)
    }
    setRow(id, t(key), { na: true, why })
  }

  const guard = async (ids, fn) => {
    try {
      await fn()
    } catch {
      for (const id of [].concat(ids)) {
        setNa(id, 'v_fail')
      }
    }
  }

  // ---- FP-Agent live pointer & click monitor (kept in memory) ----
  const ACT = {
    moves: [],
    last: null,
    smooth: 0,
    human: 0,
    jump: 0,
    untrusted: 0,
    state: null,
    attached: false,
  }

  function actState() {
    if (ACT.untrusted) return 'script'
    if (ACT.jump >= 2 && !ACT.human) return 'agent'
    if (ACT.human || ACT.smooth >= 30) return 'human'
    return null
  }

  function actPaint() {
    const s = ACT.state
    const fine = safeMq('(any-pointer: fine)')
    const text = t(
      { human: 'ag_human', agent: 'ag_agent', script: 'ag_script' }[s] ||
        (fine ? 'ag_wait' : 'ag_touch'),
    )
    setRow('agent', text, { force: true })
  }

  function actNote() {
    const s = actState()
    if (s === ACT.state) return
    ACT.state = s
    actPaint()
    if ((s === 'agent' || s === 'script') && state.R && state.completed) {
      recomputeDerived(false)
      emitNow()
    }
  }

  function onMouseMove(e) {
    if (!e.isTrusted) return
    const now = e.timeStamp
    const d = ACT.last
      ? Math.hypot(e.clientX - ACT.last[0], e.clientY - ACT.last[1])
      : null
    ACT.moves.push([now, d])
    if (ACT.moves.length > 40) ACT.moves.shift()
    if (d != null && d < 60) ACT.smooth++
    ACT.last = [e.clientX, e.clientY]
    if (ACT.smooth === 30) actNote()
  }

  function onPointerDown(e) {
    if (!e.isTrusted) return
    if (e.pointerType === 'pen' && state.R && !state.R.pen) {
      state.R.pen = true
      if (state.rows.touch && state.doneIds.has('touch')) {
        setRow('touch', `${state.rows.touch.rawText} · ${t('ptr_pen')}`, { force: true })
      }
      return
    }
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const recent = ACT.moves.filter(([at]) => e.timeStamp - at < 300)
    if (recent.length >= 4) ACT.human++
    else if (recent.length && (recent[0][1] == null || recent[0][1] >= 80)) ACT.jump++
    actNote()
  }

  function onClickCapture(e) {
    if (!e.isTrusted) {
      ACT.untrusted++
      actNote()
    }
  }

  function attachAgentListeners() {
    if (ACT.attached || typeof window === 'undefined') return
    ACT.attached = true
    window.addEventListener('mousemove', onMouseMove, { capture: true, passive: true })
    window.addEventListener('pointerdown', onPointerDown, {
      capture: true,
      passive: true,
    })
    window.addEventListener('click', onClickCapture, { capture: true, passive: true })
  }

  function detachAgentListeners() {
    if (!ACT.attached || typeof window === 'undefined') return
    ACT.attached = false
    window.removeEventListener('mousemove', onMouseMove, { capture: true })
    window.removeEventListener('pointerdown', onPointerDown, { capture: true })
    window.removeEventListener('click', onClickCapture, { capture: true })
  }

  // ---- Sniffer helpers ----
  const rfp = () =>
    rfpClock(/Firefox\//.test(navigator.userAgent || ''), state.R.tz, state.R.gpuRaw)

  function allExits() {
    const R = state.R
    if (!R.exDone || !R.srv) return null
    const anchorCn = R.ex?.ex_cn || null
    const anchorIntl = R.ex?.ex_intl || R.ex?.ex_cf || null
    return [
      ['anchor_cn', anchorCn],
      ['anchor_intl', anchorIntl],
      ['ip', R.srv.ip],
      ...EXIT_IDS.map((id) => [id, R.ex?.[id]]),
      ...(R.stack || []).map((ip) => ['stack', ip]),
    ].filter(([, ip]) => ip)
  }

  function inApp() {
    const R = state.R
    if (
      R.br &&
      /^(X|WeChat|Weibo|QQ|Instagram|Facebook|LINE|TikTok|Telegram)$/.test(R.br.name)
    ) {
      return R.br.name
    }
    return /; wv\)/.test(navigator.userAgent || '') ? 'wv' : null
  }

  function sysOf() {
    const R = state.R
    return R.dev
      ? sysLangs({
          os: R.dev.os,
          fonts: [...(R.fonts || []), ...(R.sysFonts || [])],
          voices: R.voices || [],
          kbd: R.kbd,
        })
      : undefined
  }

  function jobsOf() {
    const R = state.R
    const out = [
      ...fontHints(R.fonts || [], R.dev && R.dev.os),
      ...(R.ext || []).filter(([k]) => k),
    ]
    return out.filter(([k], i) => out.findIndex(([x]) => x === k) === i)
  }

  function winByFonts() {
    let c = null
    try {
      c = document.createElement('canvas').getContext('2d')
    } catch {
      return null
    }
    if (!c || typeof c.measureText !== 'function') return null
    const sample = 'mmmmmmmmmlli1WO@'
    const base = ['monospace', 'sans-serif', 'serif']
    const measure = (f) => {
      c.font = `72px ${f}`
      return c.measureText(sample).width
    }
    const baseW = base.map(measure)
    const has = (f) => base.some((g, i) => measure(`"${f}", ${g}`) !== baseW[i])
    if (!has('Segoe UI')) return null
    return has('Segoe UI Variable Text') || has('Segoe UI Variable Display')
      ? '11'
      : has('Bahnschrift') || has('Segoe UI Historic') || has('Ink Free')
        ? '10'
        : has('Segoe UI Emoji')
          ? '8'
          : '7'
  }

  function autoTraces() {
    const w = window
    const ua = navigator.userAgent || ''
    const says = []
    const chromeUA = /Chrome\/|Chromium\/|Edg\//.test(ua) && !/Android/.test(ua)
    const headlessUA = /HeadlessChrome/i.test(ua)
    if (
      document.visibilityState === 'visible' &&
      (w.outerWidth === 0 || w.outerHeight === 0 || window.innerWidth === 0)
    ) {
      says.push('zero-size window')
    }
    const noLangs = !(navigator.languages || []).length
    if (noLangs) says.push('navigator.languages empty')
    const noChrome = chromeUA && !/OPR\//.test(ua) && !w.chrome
    if (noChrome) says.push('no window.chrome')
    if (headlessUA) says.push('HeadlessChrome in userAgent')
    const headless = headlessUA || (noLangs && noChrome)
    const globals = Object.keys(w).filter((k) =>
      /^(cdc_|__playwright|__puppeteer|__nightmare|callPhantom|_phantom|domAutomation|_selenium)/.test(
        k,
      ),
    )
    const electron = Boolean(w.process?.versions?.electron)
    const found = [
      ...(headless ? ['headless'] : []),
      ...(globals.length ? ['cdp'] : []),
      ...(electron ? ['electron'] : []),
    ]
    return {
      list: found,
      why: [
        ...says,
        ...(globals.length ? [`driver globals: ${globals.join(', ')}`] : []),
        ...(electron ? [`process.versions.electron ${w.process.versions.electron}`] : []),
      ].join(' · '),
    }
  }

  function tampered() {
    const R = state.R
    const out = []
    const own = (f) =>
      typeof f !== 'function' ||
      /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(f))
    const props = [
      'userAgent',
      'platform',
      'language',
      'languages',
      'hardwareConcurrency',
      'deviceMemory',
      'webdriver',
      'vendor',
      'maxTouchPoints',
    ]
    const desc = (o, k) => {
      for (let p = o; p; p = Object.getPrototypeOf(p)) {
        const d = Object.getOwnPropertyDescriptor(p, k)
        if (d) return [p, d]
      }
      return [null, null]
    }
    if (
      props.some((k) => {
        const [p, d] = desc(navigator, k)
        return p === navigator || (d && d.get && !own(d.get))
      }) ||
      ['width', 'height', 'colorDepth'].some((k) => {
        const [p, d] = desc(screen, k)
        return p === screen || (d && d.get && !own(d.get))
      })
    ) {
      out.push('tp_props')
    }
    const fns = [
      window.HTMLCanvasElement?.prototype?.toDataURL,
      window.CanvasRenderingContext2D?.prototype?.getImageData,
      window.WebGLRenderingContext?.prototype?.getParameter,
      window.AudioBuffer?.prototype?.getChannelData,
      Date.prototype.getTimezoneOffset,
      Intl.DateTimeFormat.prototype.resolvedOptions,
    ]
    if (fns.some((f) => f && !own(f))) out.push('tp_fn')
    const name = R.br?.name
    const ios = Boolean(R.dev && /^iOS|^iPadOS/.test(R.dev.os || ''))
    const want =
      ios || name === 'Safari' || name === 'WebKit'
        ? 'JavaScriptCore'
        : name === 'Firefox'
          ? 'SpiderMonkey'
          : /^(Chrome|Edge|Opera|Brave|Vivaldi|Yandex|Samsung Internet)$/.test(name || '')
            ? 'V8'
            : null
    if (want && R.engine && R.engine !== want) out.push('tp_engine')
    if (R.tzOff != null && -new Date().getTimezoneOffset() !== R.tzOff) out.push('tp_tz')
    const nc = navigator.connection
    if (nc) {
      if (
        desc(navigator, 'connection')[0] === navigator ||
        ['type', 'effectiveType', 'rtt', 'downlink', 'saveData'].some((k) => {
          const [p, d] = desc(nc, k)
          return p === nc || (d && d.get && !own(d.get))
        })
      ) {
        out.push('tp_props')
      }
      const TY = [
        'bluetooth',
        'cellular',
        'ethernet',
        'none',
        'wifi',
        'wimax',
        'other',
        'unknown',
      ]
      const ET = ['slow-2g', '2g', '3g', '4g']
      if (
        (nc.type != null && !TY.includes(nc.type)) ||
        (nc.effectiveType != null && !ET.includes(nc.effectiveType)) ||
        (R.engine === 'V8' &&
          typeof nc.rtt === 'number' &&
          nc.rtt !== 0 &&
          nc.rtt % 25 !== 0)
      ) {
        out.push('tp_conn')
      }
    }
    if (R.osClaim) out.push('tp_os')
    if (
      want === 'V8' &&
      name !== 'Brave' &&
      !navigator.brave &&
      (R.pxNoise || R.auNoise)
    ) {
      out.push('tp_noise')
    }
    if (R.lies?.list?.length && !(ios && name !== 'Safari')) out.push('tp_lies')
    if (R.lies?.frame?.length) out.push('tp_frame')
    if (idLies({ name: R.br?.name, ios, vendor: R.vendor, productSub: R.productSub })) {
      out.push('tp_id')
    }
    return [...new Set(out)]
  }

  function fpbTraces() {
    const R = state.R
    if (R.wdiff === undefined || !R.dev) return null
    const out = []
    const cv = Number((/Chrome\/(\d+)/.exec(navigator.userAgent || '') || [])[1]) || 0
    if (R.engine === 'V8' && engineOff(cv, R.engVer)) out.push('fb_ver')
    else if (R.engine === 'V8' && R.cssv?.miss && cv >= R.cssv.miss + 2)
      out.push('fb_css')
    if (R.wdiff?.length) out.push('fb_worker')
    if (platformOff(navigator.platform, R.dev.os)) out.push('fb_plat')
    if (glVendorOff(R.gpuVen, R.gpuRaw)) out.push('fb_gl')
    return out
  }

  // ---- Individual sniffers ----
  function runReferrer() {
    setRow('h_ref', document.referrer || t('v_none'), { na: !document.referrer })
    setRow('history', tn('hist_v', window.history.length, { n: window.history.length }))
  }

  function runLocale() {
    const R = state.R
    let langs = []
    try {
      const L = navigator.languages
      if (Array.isArray(L)) langs = L.map(String).filter(Boolean)
      else if (L && typeof L.length === 'number') {
        langs = Array.prototype.slice.call(L).map(String).filter(Boolean)
      }
      if (!langs.length && navigator.language) langs = [String(navigator.language)]
    } catch {
      langs = []
    }
    R.langs = langs
    setRow('langs', langs.join(', ') || '–')
    const ro = Intl.DateTimeFormat().resolvedOptions()
    R.tz = ro.timeZone
    R.tzOff = tzOffset(ro.timeZone)

    let dOff = null
    let sOff = null
    try {
      const n = -new Date().getTimezoneOffset()
      if (Number.isInteger(n)) dOff = n
    } catch {
      // Ignore.
    }
    try {
      const m = /GMT([+−-])(\d{1,2})(\d{2})?/.exec(new Date().toString())
      if (m) sOff = (m[1] === '+' ? 1 : -1) * (+m[2] * 60 + +(m[3] || 0))
    } catch {
      // Ignore.
    }
    R.tzAlt =
      R.tzOff == null
        ? null
        : ([dOff, sOff].find((o) => o != null && o !== R.tzOff) ?? null)

    setRow(
      'locale',
      [ro.locale, ro.calendar, ro.numberingSystem].filter(Boolean).join(' · '),
    )
    const tzn = tzLabel(R.tz)
    R.tzName = tzn || R.tz
    setRow('tz', `${R.tz} · UTC${offTxt(R.tzOff)}${tzNote(R.tz)}`, { why: tzn })

    let hc
    let now
    try {
      hc = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
        .hourCycle
    } catch {
      hc = null
    }
    try {
      now = new Intl.DateTimeFormat(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date())
    } catch {
      now = new Date().toTimeString().slice(0, 5)
    }
    R.h12 = hc === 'h11' || hc === 'h12'
    setRow('hour', `${t(R.h12 ? 'ck_12' : 'ck_24')} · ${now}`, { why: t('hour_why') })

    try {
      const loc = new Intl.Locale(langs[0] || ro.locale)
      const wi = loc.getWeekInfo ? loc.getWeekInfo() : loc.weekInfo
      if (!wi) throw new Error('no weekInfo')
      setRow(
        'week',
        t('week_v', {
          d: new Intl.DateTimeFormat(state.lang, { weekday: 'long' }).format(
            new Date(2024, 0, wi.firstDay),
          ),
        }),
      )
    } catch {
      setNa('week')
    }

    let fmt
    try {
      fmt = `${new Intl.NumberFormat().format(1234567.89)} · ${new Intl.DateTimeFormat().format(new Date())}`
    } catch {
      fmt = null
    }
    if (fmt) setRow('fmt', fmt)
    else setNa('fmt')
  }

  function runPrefs() {
    const R = state.R
    R.dark = safeMq('(prefers-color-scheme: dark)')
    setRow(
      'scheme',
      t(R.dark ? 'sch_dark' : 'sch_light') +
        (safeMq('(prefers-contrast: more)') ? ` · ${t('sch_contrast')}` : '') +
        (safeMq('(forced-colors: active)') ? ' · forced-colors' : ''),
    )
    R.rm = safeMq('(prefers-reduced-motion: reduce)')
    R.hc = safeMq('(prefers-contrast: more)') || safeMq('(forced-colors: active)')
    setRow('motion', t(R.rm ? 'mo_reduce' : 'mo_no'))
    const gamut = safeMq('(color-gamut: rec2020)')
      ? 'Rec.2020'
      : safeMq('(color-gamut: p3)')
        ? 'Display P3'
        : safeMq('(color-gamut: srgb)')
          ? 'sRGB'
          : '–'
    setRow(
      'gamut',
      `${gamut} · ${safeMq('(dynamic-range: high)') ? 'HDR' : 'SDR'}${safeMq('(video-dynamic-range: high)') ? ` · ${t('gamut_hdrv')}` : ''}`,
    )
    const dnt = navigator.doNotTrack === '1' || window.doNotTrack === '1'
    setRow(
      'dnt',
      `DNT ${t(dnt ? 'v_on' : 'v_off')} · GPC ${t(navigator.globalPrivacyControl ? 'v_on' : 'v_off')}`,
    )
    setRow('cookies', t(navigator.cookieEnabled ? 'v_on' : 'v_off'))
    if (navigator.pdfViewerEnabled != null)
      setRow('pdf', t(navigator.pdfViewerEnabled ? 'v_yes' : 'v_no'))
    else setNa('pdf')

    R.webdriver = Boolean(navigator.webdriver)
    setRow('webdriver', t(R.webdriver ? 'wd_yes' : 'wd_no'))

    const at = autoTraces()
    R.auto = at.list
    R.autoWhy = at.why
    setRow(
      'auto',
      R.auto.length ? R.auto.map((k) => t(`auto_${k}`)).join(' · ') : t('auto_none'),
      { why: at.why },
    )

    R.vendor = navigator.vendor
    R.productSub = navigator.productSub
    const plugins = navigator.plugins
      ? Array.prototype.map.call(navigator.plugins, (x) => x.name)
      : []
    setRow(
      'idstr',
      [
        navigator.vendor || '–',
        navigator.productSub || '–',
        t('id_plugins', { n: plugins.length }),
      ].join(' · '),
      { why: plugins.join('\n') },
    )

    setRow(
      'win',
      t('win_v', {
        w: window.innerWidth,
        h: window.innerHeight,
        tb: Math.max(0, (screen.height || 0) - (screen.availHeight || 0)),
      }),
    )

    const a11y = [
      ['(prefers-contrast: more)', 'a11y_contrast'],
      ['(forced-colors: active)', 'a11y_forced'],
      ['(prefers-reduced-transparency: reduce)', 'a11y_transp'],
      ['(inverted-colors: inverted)', 'a11y_invert'],
      ['(prefers-reduced-data: reduce)', 'a11y_data'],
      ['(update: slow)', 'a11y_slow'],
    ]
      .filter(([q]) => safeMq(q))
      .map(([, k]) => t(k))
    setRow('a11y', a11y.length ? list(a11y) : t('a11y_none'))

    const dm = ['fullscreen', 'standalone', 'minimal-ui'].find((m) =>
      safeMq(`(display-mode: ${m})`),
    )
    const pos = navigator.devicePosture?.type
    setRow(
      'display',
      t(dm === 'fullscreen' ? 'dm_full' : dm ? 'dm_app' : 'dm_tab') +
        (safeMq('(device-posture: folded)') ? ` · ${t('dm_folded')}` : '') +
        (pos ? ` · ${t('dm_posture', { p: pos })}` : ''),
    )
  }

  function runEngine() {
    let msg = ''
    try {
      JSON.parse('null').x
    } catch (e) {
      msg = String(e.message || '')
    }
    const eng = /Cannot read prop/.test(msg)
      ? 'V8'
      : /is null|has no properties/.test(msg)
        ? 'SpiderMonkey'
        : /not an object/.test(msg)
          ? 'JavaScriptCore'
          : null
    state.R.engine = eng
    setRow(
      'engine',
      eng
        ? `${eng} · ${{ V8: 'Chromium', SpiderMonkey: 'Firefox', JavaScriptCore: 'WebKit' }[eng]}`
        : t('v_unknown'),
      { why: msg },
    )
  }

  function runGpu() {
    const R = state.R
    let gl = null
    try {
      const cv = document.createElement('canvas')
      gl = cv.getContext('webgl') || cv.getContext('experimental-webgl')
    } catch {
      gl = null
    }
    const fn = (o, m) => Boolean(o && typeof o[m] === 'function')
    if (!gl || !fn(gl, 'getExtension') || !fn(gl, 'getParameter')) {
      R.gpuRaw = null
      setNa('gpu')
      setNa('webgl')
      setNa('glx')
      return null
    }
    const param = (k) => {
      try {
        return gl.getParameter(k)
      } catch {
        return null
      }
    }
    let ext
    try {
      ext = gl.getExtension('WEBGL_debug_renderer_info')
    } catch {
      ext = null
    }
    let ren = ext ? param(ext.UNMASKED_RENDERER_WEBGL) : param(gl.RENDERER)
    let ven = ext ? param(ext.UNMASKED_VENDOR_WEBGL) : param(gl.VENDOR)
    if (typeof ren !== 'string') ren = ''
    if (typeof ven !== 'string') ven = ''
    R.gpuVen = ven

    const mask =
      ren === 'Apple GPU' && !/Macintosh|iPhone|iPad|iPod/.test(navigator.userAgent || '')
    R.gpuRaw = ren
    R.gpuSoft = isSoftGpu(ren)
    R.gpu = R.gpuSoft || mask ? null : gpuName(ren)
    const standIn = ren === 'Mozilla' || ren === 'Brave' || mask || R.gpuSoft
    R.gpuStandIn = standIn

    try {
      const hg = document
        .createElement('canvas')
        .getContext('webgl', { powerPreference: 'high-performance' })
      const he =
        hg && fn(hg, 'getExtension') && fn(hg, 'getParameter')
          ? hg.getExtension('WEBGL_debug_renderer_info')
          : null
      R.gpuHiRaw = he ? hg.getParameter(he.UNMASKED_RENDERER_WEBGL) : null
      R.gpuHi = gpuName(R.gpuHiRaw)
    } catch {
      R.gpuHi = null
    }

    const dg = discreteGpu(R.gpu, R.gpuHi, null)
    const gpuLabel = R.gpuSoft
      ? `${ren || '–'} · ${t('gpu_soft')}`
      : mask
        ? `${ren} · ${t('gpu_webkit')}`
        : ren === 'Mozilla'
          ? `Mozilla · ${t('gpu_rfp')}`
          : ren === 'Brave'
            ? t('gpu_brave')
            : /or similar$/.test(ren || '') && R.gpu
              ? t('gpu_like', { g: R.gpu })
              : (R.gpu || ren || '–') + (dg ? ` · ${t('gpu_d', { d: dg })}` : '')
    setRow('gpu', gpuLabel, {
      why:
        (/or similar$/.test(ren || '') ? `${t('gpu_like_why')}\n` : '') +
        [ven, ren, R.gpuHiRaw && R.gpuHiRaw !== ren ? R.gpuHiRaw : '']
          .filter(Boolean)
          .join(' · '),
    })
    if (!standIn) setRowNote('gpu', t('gpu_note'), t('gpu_note_short'))

    let gl2
    try {
      gl2 = Boolean(document.createElement('canvas').getContext('webgl2'))
    } catch {
      gl2 = false
    }
    const prec = (sh) => {
      try {
        const p = gl.getShaderPrecisionFormat(sh, gl.HIGH_FLOAT)
        return p && p.precision ? p : null
      } catch {
        return null
      }
    }
    const pv = prec(gl.VERTEX_SHADER)
    const pf = prec(gl.FRAGMENT_SHADER)
    const pa = pv ? pv.precision : '–'
    const pb = pf ? pf.precision : '–'
    const exts = (() => {
      try {
        return fn(gl, 'getSupportedExtensions') ? gl.getSupportedExtensions() || [] : []
      } catch {
        return []
      }
    })()

    setRow(
      'glx',
      t('glx_v', {
        v: gl2 ? 'WebGL 2' : 'WebGL 1',
        tex: param(gl.MAX_TEXTURE_SIZE) ?? '–',
        n: exts.length,
      }) + (pv || pf ? ` · ${t('glx_shader', { a: pa, b: pb })}` : ''),
      pv || pf
        ? {
            why: t('glx_shader_why', {
              a: pa,
              b: pb,
              r: Math.max(pv ? pv.rangeMax : 0, pf ? pf.rangeMax : 0),
            }),
          }
        : {},
    )

    const params = [
      'MAX_TEXTURE_SIZE',
      'MAX_RENDERBUFFER_SIZE',
      'MAX_VIEWPORT_DIMS',
      'MAX_VERTEX_ATTRIBS',
      'MAX_VERTEX_UNIFORM_VECTORS',
      'MAX_FRAGMENT_UNIFORM_VECTORS',
      'MAX_VARYING_VECTORS',
      'MAX_COMBINED_TEXTURE_IMAGE_UNITS',
      'ALIASED_LINE_WIDTH_RANGE',
      'ALIASED_POINT_SIZE_RANGE',
      'SHADING_LANGUAGE_VERSION',
      'VERSION',
    ]
    return [
      ven,
      ren,
      ...params.map((p) => String(param(gl[p]))),
      pa,
      pb,
      exts.join(','),
    ].join('|')
  }

  function runVirt() {
    const k = (state.R.vm = vmOf(state.R.gpuRaw))
    const name = {
      vmware: 'VMware',
      virtualbox: 'VirtualBox',
      qemu: 'QEMU / KVM',
      parallels: 'Parallels',
      hyperv: 'Hyper-V',
      citrix: 'Citrix',
    }[k]
    setRow('vm', k === 'soft' ? t('vm_soft') : k ? t('vm_yes', { name }) : t('vm_no'), {
      why: t('vm_why'),
    })
  }

  function runFonts() {
    const R = state.R
    let c = null
    try {
      c = document.createElement('canvas').getContext('2d')
    } catch {
      c = null
    }
    if (!c || typeof c.measureText !== 'function') {
      R.fonts = []
      R.sysFonts = []
      setNa('fonts')
      return
    }
    const sample = 'mmmmmmmmmlli你是谁あア한1WO@'
    const base = ['monospace', 'sans-serif', 'serif']
    const measure = (f) => {
      c.font = `72px ${f}`
      return c.measureText(sample).width
    }
    const baseW = base.map(measure)
    R.fonts = FONTS.filter((f) =>
      base.some((g, i) => measure(`"${f}", ${g}`) !== baseW[i]),
    )
    R.sysFonts = SYS_FONT_LIST.filter((f) =>
      base.some((g, i) => measure(`"${f}", ${g}`) !== baseW[i]),
    )
    const val = `${t('fonts_v', { n: R.fonts.length, of: FONTS.length })} ${R.fonts.join(', ')}`
    setRow('fonts', val, {
      why: R.fonts.join(', '),
      interactive: typeof window.queryLocalFonts === 'function' ? 'localFonts' : null,
    })
  }

  async function runHardware() {
    const R = state.R
    const ua = navigator.userAgent || ''
    const uad = navigator.userAgentData
    let hi = {}
    if (uad) {
      hi = { platform: uad.platform, mobile: uad.mobile, brands: uad.brands }
      try {
        Object.assign(
          hi,
          await within(
            uad.getHighEntropyValues([
              'platformVersion',
              'architecture',
              'bitness',
              'model',
              'fullVersionList',
              'formFactors',
              'wow64',
            ]),
            1500,
            {},
          ),
        )
      } catch {
        // Ignore.
      }
    }
    R.hi = hi
    const dv = device(ua, hi, navigator.maxTouchPoints || 0)
    R.dev = dv
    const claim =
      dv.os === 'Windows' && dv.osv === '11' && !navigator.brave ? winByFonts() : null
    if (claim && claim !== '11') {
      R.osClaim = 'Windows 11'
      dv.osv = claim
    }
    R.osTxt = [dv.os, dv.osv].filter(Boolean).join(' ')
    setRow(
      'os',
      (R.osClaim
        ? t('os_claim', { os: R.osTxt, claim: R.osClaim })
        : R.osTxt || navigator.platform || '–') + (rfp() ? t('os_rfp') : ''),
    )

    const br = browser(ua, hi.fullVersionList || hi.brands || [])
    R.br = br
    R.browser = [br.name, br.v].filter(Boolean).join(' ')
    setRow('browser', R.browser || '–')

    const say = armSay({
      arch: hi.architecture,
      platform: navigator.platform,
      os: dv.os,
      gpu: R.gpuRaw,
    })
    if (say) {
      setRow(
        'arch',
        t('arch_off', { a: armGpu(R.gpuRaw) ? 'ARM' : t('v_unknown'), said: say.said }),
      )
    } else if (hi.architecture) {
      setRow(
        'arch',
        t('arch_v', { a: hi.architecture, b: hi.bitness || '?' }) +
          (dv.model ? ` · ${dv.model}` : '') +
          (hi.wow64 ? ` · ${t('arch_32')}` : ''),
      )
    } else if (navigator.platform) {
      setRow('arch', navigator.platform)
    } else {
      setNa('arch')
    }

    if (hi.formFactors?.length) setRow('form', hi.formFactors.join(' · '))
    else setNa('form')

    // Local browser header equivalents (honest local readings; server-only headers stay v_nocfg)
    setRow('h_ua', ua || t('v_none'), {
      na: !ua,
      why:
        state.lang === 'zh-CN'
          ? '来自浏览器本地 navigator.userAgent'
          : 'Read locally from navigator.userAgent',
    })
    setRow('h_lang', (R.langs || []).join(', ') || t('v_none'), {
      na: !(R.langs || []).length,
      why:
        state.lang === 'zh-CN'
          ? '来自浏览器本地 navigator.languages'
          : 'Read locally from navigator.languages',
    })
    const chuaStr =
      Array.isArray(hi.brands) && hi.brands.length
        ? hi.brands.map((x) => `"${x.brand}";v="${x.version}"`).join(', ')
        : ''
    if (chuaStr) setRow('h_chua', chuaStr)
    else setNa('h_chua', 'v_unsup')

    const platStr = [hi.platform, hi.mobile ? 'mobile' : ''].filter(Boolean).join(' · ')
    if (platStr) setRow('h_plat', platStr)
    else setNa('h_plat', 'v_unsup')

    const chParts = [
      hi.architecture && `arch ${hi.architecture}`,
      hi.bitness && `bitness ${hi.bitness}`,
      hi.model && `model ${hi.model}`,
      hi.platformVersion && `platform ${hi.platformVersion}`,
      hi.wow64 != null && `wow64 ${hi.wow64 ? '?1' : '?0'}`,
      hi.formFactors?.length && `forms ${hi.formFactors.join(',')}`,
    ].filter(Boolean)
    if (chParts.length) setRow('ch', chParts.join(' · '))
    else setNa('ch', 'v_unsup')

    const dntHdr = [
      navigator.doNotTrack != null ? `DNT: ${navigator.doNotTrack}` : '',
      navigator.globalPrivacyControl != null
        ? `Sec-GPC: ${navigator.globalPrivacyControl ? '1' : '0'}`
        : '',
    ]
      .filter(Boolean)
      .join(' · ')
    if (dntHdr) setRow('h_dnt', dntHdr)
    else setNa('h_dnt', 'v_none')

    const serverHdrNote =
      state.lang === 'zh-CN'
        ? '本地离线检测模式不向远端回传原始 HTTP 请求头'
        : 'Local offline mode does not echo raw HTTP request headers to a remote server'
    setNa('h_enc', 'v_nocfg', serverHdrNote)
    setNa('h_acc', 'v_nocfg', serverHdrNote)
    setNa('via', 'v_nocfg', serverHdrNote)

    const saidAgent = (AGENTS.find(([, re]) => re.test(ua)) || [])[0]
    setRow('wba', saidAgent ? t('wba_ua', { a: saidAgent }) : t('wba_none'))

    // Screen & hardware
    const s = screen
    const raw = window.devicePixelRatio || 1
    const [pw, ph] = s.width
      ? physicalScreen(s.width, s.height, raw, {
          w: window.innerWidth,
          h: window.innerHeight,
        })
      : [0, 0]
    const sc =
      s.width && pw ? Math.round((pw / s.width) * 100) / 100 : Math.round(raw * 100) / 100
    R.screen = s.width ? `${pw}×${ph}` : t('v_unknown')
    if (!s.width) setNa('screen')
    else {
      setRow('screen', t('scr_v', { w: pw, h: ph, dpr: sc, d: s.colorDepth || 24 }), {
        why: `${t('scr_which')}\n${t('scr_css', { w: s.width, h: s.height })}\n${t(
          'scr_avail',
          {
            w: s.availWidth,
            h: s.availHeight,
            iw: window.innerWidth,
            ih: window.innerHeight,
          },
        )}`,
      })
    }

    if (navigator.hardwareConcurrency) {
      setRow(
        'cpu',
        tn('cores', navigator.hardwareConcurrency, { n: navigator.hardwareConcurrency }),
      )
    } else setNa('cpu')

    if (navigator.deviceMemory) setRow('mem', t('mem_v', { n: navigator.deviceMemory }))
    else setNa('mem')

    setRow(
      'touch',
      [
        t('touch_v', { n: navigator.maxTouchPoints || 0 }),
        t(safeMq('(pointer: coarse)') ? 'ptr_coarse' : 'ptr_fine'),
        navigator.maxTouchPoints > 0 && safeMq('(any-hover: hover)')
          ? t('touch_hybrid')
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    )

    const conn = navigator.connection
    if (conn && (conn.effectiveType || conn.type)) {
      setRow(
        'conn',
        [
          conn.type,
          conn.effectiveType,
          conn.rtt != null ? `${conn.rtt} ms` : '',
          conn.downlink ? `${conn.downlink} Mbps` : '',
          conn.saveData ? 'save-data' : '',
        ]
          .filter(Boolean)
          .join(' · '),
      )
    } else setNa('conn')
  }

  async function runNetworkProbe(myGen) {
    const R = state.R
    const netIds = [
      'ip',
      'geo',
      'coords',
      'isp',
      'tor',
      'dns',
      'tzip',
      'ptr',
      'edge',
      'proto',
      'kex',
      'warp',
      'clock',
      ...EXIT_IDS,
      'stack',
    ]
    const rawProbeNote =
      state.lang === 'zh-CN'
        ? '需专用公网原始套接字探针服务（TCP SYN / JA4 / H2 / QUIC）'
        : 'Requires dedicated raw-socket server probe (TCP SYN / JA4 / H2 / QUIC)'
    setNa('tlsfp', 'v_nocfg', rawProbeNote)
    setNa('tcpfp', 'v_nocfg', rawProbeNote)
    setNa('ja4', 'v_nocfg', rawProbeNote)
    setNa('h2fp', 'v_nocfg', rawProbeNote)
    setNa('quicfp', 'v_nocfg', rawProbeNote)
    R.probe = null

    if (!rpc) {
      state.networkNotice =
        state.lang === 'zh-CN'
          ? '未连接到 Raccoon 主程序通道，网络与出口探测已跳过（本地浏览器与指纹检测已完成）。'
          : 'Raccoon host bridge unavailable; network & exit probes skipped (local browser & fingerprint probes still ran).'
      for (const id of netIds) setNa(id, 'v_fail')
      R.srv = {}
      R.ex = {}
      R.exDone = true
      R.dnsCC = null
      return
    }

    const t0 = Date.now()
    let data
    try {
      data = await within(rpc('companion.who.networkProbe', {}), 25_000, null)
    } catch (err) {
      state.networkNotice = err instanceof Error ? err.message : String(err)
      data = null
    }
    const t1 = Date.now()
    if (state.gen !== myGen) return

    if (!data) {
      for (const id of netIds) setNa(id, 'v_fail')
      R.srv = {}
      R.ex = {}
      R.exDone = true
      R.dnsCC = null
      return
    }

    if (data.providerProxyUnsupported) {
      state.networkNotice =
        data.error ||
        (state.lang === 'zh-CN'
          ? '当前外部环境使用厂商内置代理，宿主无法离线读取凭据以执行网络探测。'
          : 'External profile uses provider-managed proxy; host cannot run out-of-band network probes.')
      for (const id of netIds) setNa(id, 'v_nocfg', state.networkNotice)
      R.srv = {}
      R.ex = {}
      R.exDone = true
      R.dnsCC = null
      return
    }

    state.networkNotice = null
    const srv = data.srv || {}
    const cf = srv.cf || {}
    const tr = data.trace || {}
    R.srv = srv
    R.tr = tr
    R.adblockNet = data.adblockNet || null

    if (srv.ip) setRow('ip', `${srv.ip} · IPv${srv.v || (srv.ip.includes(':') ? 6 : 4)}`)
    else setNa('ip', 'v_fail')

    const g = cf.country ? geoLine(cf) : null
    if (g) {
      setRow('geo', g.text, { flagCC: cf.country, why: t('ex_geo_why') })
      setRowNote('geo', g.note, g.short)
    } else {
      setNa('geo', 'v_empty')
    }

    if (cf.latitude != null && cf.longitude != null) {
      setRow(
        'coords',
        [
          `${Number(cf.latitude).toFixed(2)}, ${Number(cf.longitude).toFixed(2)}`,
          cf.postalCode,
        ]
          .filter(Boolean)
          .join(' · ') + t('ex_geo'),
        { why: t('ex_geo_why') },
      )
    } else setNa('coords', 'v_empty')

    if (cf.asn) {
      const kind = netKind(cf.asn, cf.asOrganization)
      setRow(
        'isp',
        `AS${cf.asn} · ${cf.asOrganization || ''}${kind === 'vpn' ? ` · ${t('nk_vpn')}` : kind === 'dc' ? ` · ${t('nk_dc')}` : ''}`,
        { why: t('nk_why') },
      )
    } else setNa('isp', 'v_empty')

    // Tor exit list
    const tor = data.tor
    if (!tor) setNa('tor', 'v_fail')
    else if (tor.v6) setNa('tor', 'tor_v6')
    else if (!tor.ok) setNa('tor', 'v_fail')
    else {
      R.tor = Boolean(tor.tor)
      setRow('tor', t(R.tor ? 'tor_yes' : 'tor_no'), { why: t('tor_why') })
    }

    if (cf.timezone) {
      setRow(
        'tzip',
        `${cf.timezone} · UTC${offTxt(tzOffset(cf.timezone))}${tzNote(cf.timezone)}`,
      )
    } else setNa('tzip', 'v_empty')

    if (srv.ptr) setRow('ptr', srv.ptr)
    else setNa('ptr', 'v_empty')

    if (cf.colo) {
      const rttTxt = cf.clientTcpRtt ? ` · RTT ${cf.clientTcpRtt} ms` : ''
      const samples =
        Array.isArray(data.rtt?.samples) && data.rtt.samples.length
          ? `RTT: ${data.rtt.samples.join(' / ')} ms`
          : ''
      setRow('edge', `${cf.colo}${rttTxt}`, { why: samples })
    } else setNa('edge', 'v_empty')

    const protoStr = [cf.httpProtocol, cf.tlsVersion].filter(Boolean).join(' · ')
    if (protoStr) {
      setRow('proto', protoStr, {
        why:
          state.lang === 'zh-CN'
            ? '通过当前 Profile 代理链路探测 Cloudflare Edge 所协商的协议版本'
            : 'Protocol negotiated via Profile proxy channel to Cloudflare Edge',
      })
    } else setNa('proto', 'v_empty')

    if (tr.kex) {
      setRow(
        'kex',
        `${tr.kex}${/MLKEM|Kyber/i.test(tr.kex) ? ` · ${t('kex_pq')}` : ''} · ECH ${t(tr.sni === 'encrypted' ? 'v_on' : 'v_off')}`,
      )
    } else setNa('kex', 'v_empty')

    if (tr.warp || tr.gateway) {
      setRow('warp', `WARP ${tr.warp || '–'} · Gateway ${tr.gateway || '–'}`)
    } else setNa('warp', 'v_empty')

    if (srv.at) {
      const skew = (t0 + t1) / 2 - srv.at
      const sec = Math.abs(skew) / 1000
      setRow(
        'clock',
        sec < 1
          ? t('clk_ok', { ms: Math.round(Math.abs(skew)) })
          : t(skew > 0 ? 'clk_fast' : 'clk_slow', {
              s: sec < 10 ? sec.toFixed(1) : Math.round(sec),
            }),
      )
    } else setNa('clock', 'v_empty')

    // DNS resolver (1st + 2nd rotation)
    const dns1 = data.dns?.first
    const dns2 = data.dns?.second
    if (!dns1) {
      R.dnsCC = null
      setNa('dns', 'v_fail')
    } else {
      const geoStr = String(dns1.geo || '')
      const parts = geoStr.split(' - ')
      const cname = parts[0].trim()
      const org = parts.slice(1).join(' - ').trim()
      R.dnsCC = ccOfName(cname) || ccOfText(cname) || ccOfText(org)
      R.dnsOrg = org
      const ecs = dns1.ecs ? `ECS ${dns1.ecs}` : ''
      let why2 = ''
      if (dns2) {
        const g2 = String(dns2.geo || '')
        const p2 = g2.split(' - ')
        const org2 = p2.slice(1).join(' - ').trim()
        const c2 = ccOfName(p2[0].trim()) || ccOfText(p2[0].trim()) || ccOfText(org2)
        const e2 = dns2.ecs ? `ECS ${dns2.ecs}` : ''
        R.dns2CC = c2
        if (R.dnsCC && c2 && c2 !== R.dnsCC) R.dnsRot = true
        if (dns2.ip !== dns1.ip || c2 !== R.dnsCC || e2 !== ecs) {
          why2 = [dns2.ip, g2, e2].filter(Boolean).join('\n')
        }
      }
      setRow('dns', [dns1.ip, R.dnsOrg || cname, ecs].filter(Boolean).join(' · '), {
        flagCC: R.dnsCC,
        why: [dns1.ip, geoStr, ecs, why2 ? `— ${why2}` : ''].filter(Boolean).join('\n'),
      })
    }

    // Multi-exit split routing
    const exits = data.exits || {}
    R.ex = {}
    for (const id of EXIT_IDS) {
      const item = exits[id]
      if (!item || !item.ip) {
        R.ex[id] = null
        setNa(id, 'v_fail')
        continue
      }
      R.ex[id] = item.ip
      const cc = /^[A-Z]{2}$/.test(item.cc || '') && item.cc !== 'XX' ? item.cc : null
      const isCnGeo = id === 'ex_cn' && item.note
      const text = [item.ip, isCnGeo ? item.note + t('ex_geo') : item.note]
        .filter(Boolean)
        .join(' · ')
      setRow(id, text, { flagCC: cc, why: isCnGeo ? t('ex_geo_why') : '' })
      if (isCnGeo) setRowNote(id, t('s_geo_note'), t('s_geo_note_short'))
    }
    R.exDone = true

    // IPv4 / IPv6 dual stack
    const v4 = data.stack?.v4 || null
    const v6 = data.stack?.v6 || null
    R.stack = [v4, v6].filter(Boolean)
    if (!v4 && !v6) setNa('stack', 'v_empty')
    else setRow('stack', `IPv4 ${v4 || '–'} · IPv6 ${v6 || '–'}`)
  }

  async function runKeyboard() {
    if (!navigator.keyboard || typeof navigator.keyboard.getLayoutMap !== 'function')
      return setNa('kbd')
    const map = await within(navigator.keyboard.getLayoutMap(), 1500, null)
    const k = kbdLayout(map)
    state.R.kbd = k
    if (k) setRow('kbd', k)
    else setNa('kbd')
  }

  async function runVoices() {
    if (
      !window.speechSynthesis ||
      typeof window.speechSynthesis.getVoices !== 'function'
    ) {
      return setNa('voices')
    }
    let v = window.speechSynthesis.getVoices()
    if (!v.length) {
      v = await within(
        new Promise((res) =>
          window.speechSynthesis.addEventListener(
            'voiceschanged',
            () => res(window.speechSynthesis.getVoices()),
            { once: true },
          ),
        ),
        1200,
        [],
      )
    }
    if (!v.length) return setNa('voices', 'v_none')
    state.R.voices = v.filter((x) => x.localService).map((x) => x.lang || '')
    const langs = [
      ...new Set(v.map((x) => (x.lang || '').split(/[-_]/)[0]).filter(Boolean)),
    ]
    setRow(
      'voices',
      t('voices_v', {
        n: v.length,
        list: list(langs.slice(0, 6).map(languageName)) + (langs.length > 6 ? '…' : ''),
      }),
      { why: langs.map(languageName).join(', ') },
    )
  }

  async function runBattery() {
    if (typeof navigator.getBattery !== 'function') return setNa('battery')
    const b = await within(navigator.getBattery(), 1500, null)
    const r = b && batteryReading(b)
    if (!r) return setNa('battery', 'v_fail')
    state.R.battery = r
    if (r.level === 1 && r.charging && r.chargingTime === 0)
      setRow('battery', t('bat_ac'))
    else
      setRow(
        'battery',
        t('bat_v', {
          p: Math.round(r.level * 100),
          s: t(r.charging ? 'bat_chg' : 'bat_dis'),
        }),
      )
  }

  async function runMedia() {
    if (
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      return setNa('media')
    }
    const l = await within(navigator.mediaDevices.enumerateDevices(), 1500, null)
    if (!l) return setNa('media')
    const count = (kind) => l.filter((d) => d.kind === kind).length
    setRow(
      'media',
      t('med_v', {
        c: count('videoinput'),
        m: count('audioinput'),
        s: count('audiooutput'),
      }),
    )
  }

  async function runAudioHw() {
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return setNa('audiohw')
    const ac = new AC()
    try {
      const lat =
        typeof ac.baseLatency === 'number' && ac.baseLatency > 0
          ? Math.round(ac.baseLatency * 1000)
          : null
      setRow(
        'audiohw',
        t('aud_v', {
          r: +(ac.sampleRate / 1000).toFixed(1),
          c: ac.destination.maxChannelCount,
        }) + (lat ? ` · ${t('aud_lat', { l: lat })}` : ''),
      )
    } finally {
      ac.close?.().catch(() => {})
    }
  }

  async function runBiometric() {
    const PK = window.PublicKeyCredential
    if (!PK || typeof PK.isUserVerifyingPlatformAuthenticatorAvailable !== 'function')
      return setNa('bio')
    const ok = await within(
      PK.isUserVerifyingPlatformAuthenticatorAvailable(),
      1500,
      null,
    )
    if (ok == null) return setNa('bio')
    let caps = null
    if (typeof PK.getClientCapabilities === 'function') {
      caps = await within(PK.getClientCapabilities(), 2000, null)
    }
    const more = caps
      ? [
          ['passkeyPlatformAuthenticator', 'bio_pk'],
          ['hybridTransport', 'bio_hy'],
          ['conditionalGet', 'bio_cg'],
        ]
          .filter(([k]) => caps[k])
          .map(([, s]) => t(s))
      : []
    setRow('bio', [t(ok ? 'v_yes' : 'v_no'), ...more].join(' · '))
  }

  async function runBluetooth() {
    if (!navigator.bluetooth || typeof navigator.bluetooth.getAvailability !== 'function')
      return setNa('bt')
    const ok = await within(navigator.bluetooth.getAvailability(), 1500, null)
    if (ok == null) return setNa('bt')
    setRow('bt', t(ok ? 'v_yes' : 'v_no'))
  }

  async function runDevices() {
    let u = 0
    let h = 0
    let s = 0
    let b = 0
    try {
      if (navigator.usb) u = (await navigator.usb.getDevices()).length
    } catch {
      // Ignore.
    }
    try {
      if (navigator.hid) h = (await navigator.hid.getDevices()).length
    } catch {
      // Ignore.
    }
    try {
      if (navigator.serial) s = (await navigator.serial.getPorts()).length
    } catch {
      // Ignore.
    }
    try {
      if (navigator.bluetooth?.getDevices)
        b = (await navigator.bluetooth.getDevices()).length
    } catch {
      // Ignore.
    }
    setRow('devs', u + h + s + b ? t('devs_v', { u, h, s, b }) : t('devs_none'))
  }

  async function runStorage() {
    if (!navigator.storage || typeof navigator.storage.estimate !== 'function')
      return setNa('storage')
    const [est, keep] = await Promise.all([
      within(navigator.storage.estimate(), 1500, null),
      typeof navigator.storage.persisted === 'function'
        ? within(navigator.storage.persisted(), 1500, null)
        : null,
    ])
    if (!est || !est.quota) return setNa('storage')
    const sz = (b) =>
      b >= 1e9 ? `${Math.round(b / 1e9)} GB` : `${Math.round(b / 1e6)} MB`
    const val = [
      t('sto_v', { n: sz(est.quota) }),
      est.usage != null ? t('sto_used', { n: sz(est.usage) }) : '',
      keep ? t('sto_keep') : '',
    ]
      .filter(Boolean)
      .join(' · ')
    const why = est.usageDetails
      ? Object.entries(est.usageDetails)
          .filter(([, v]) => v > 0)
          .map(([k, v]) => `${k}: ${sz(v)}`)
          .join('\n')
      : ''
    setRow('storage', val, why ? { why } : {})
  }

  async function runSandbox() {
    const found = []
    let topics
    try {
      topics =
        typeof document.browsingTopics === 'function' ? document.browsingTopics() : null
    } catch {
      topics = null
    }
    if (
      topics &&
      (await within(
        topics.then(
          () => true,
          () => false,
        ),
        1500,
        false,
      ))
    ) {
      found.push('Topics')
    }
    if (typeof navigator.runAdAuction === 'function') found.push('Protected Audience')
    if (window.sharedStorage) found.push('Shared Storage')
    if (window.attributionReporting) found.push('Attribution Reporting')
    state.R.psb = found
    setRow('psb', found.length ? t('psb_v', { list: found.join(' · ') }) : t('psb_none'))
  }

  async function runAdblock(netPromise) {
    await new Promise((r) => setTimeout(r, 120))
    const bait = document.getElementById('rc-who-ad-slot')
    const cs =
      bait && typeof getComputedStyle === 'function' ? getComputedStyle(bait) : null
    const hid = Boolean(
      bait &&
      (bait.offsetHeight === 0 || cs?.display === 'none' || cs?.visibility === 'hidden'),
    )
    if (!hid && netPromise) {
      await within(netPromise, 6000, null)
    }
    const netInfo = state.R.adblockNet
    const net =
      !hid && netInfo?.adReachable === false && netInfo?.googleReachable === true
    state.R.adblock = hid || net
    setRow('adblock', t(hid ? 'ab_on' : net ? 'ab_on_net' : 'ab_off'))
  }

  async function runExtensions() {
    await new Promise((r) => setTimeout(r, 350))
    const w = window
    const d = document.documentElement
    const b = document.body
    const q = (sel) => {
      try {
        return Boolean(document.querySelector(sel))
      } catch {
        return false
      }
    }
    const found = []
    const eth = w.ethereum
    if (eth) {
      found.push([
        'crypto',
        eth.isRabby
          ? 'Rabby'
          : eth.isCoinbaseWallet
            ? 'Coinbase Wallet'
            : eth.isBraveWallet
              ? 'Brave Wallet'
              : eth.isOkxWallet || w.okxwallet
                ? 'OKX Wallet'
                : eth.isTrust
                  ? 'Trust Wallet'
                  : eth.isTokenPocket
                    ? 'TokenPocket'
                    : eth.isMetaMask
                      ? 'MetaMask'
                      : 'Ethereum wallet',
      ])
    } else if (w.okxwallet) {
      found.push(['crypto', 'OKX Wallet'])
    }
    if (w.phantom || w.solana?.isPhantom) found.push(['crypto', 'Phantom'])
    if (w.tronLink || w.tronWeb) found.push(['crypto', 'TronLink'])
    if (w.__REACT_DEVTOOLS_GLOBAL_HOOK__) found.push(['dev', 'React DevTools'])
    if (w.__VUE_DEVTOOLS_GLOBAL_HOOK__) found.push(['dev', 'Vue DevTools'])
    if (w.__REDUX_DEVTOOLS_EXTENSION__) found.push(['dev', 'Redux DevTools'])
    if (
      b?.hasAttribute('data-gr-ext-installed') ||
      b?.hasAttribute('data-new-gr-c-s-check-loaded')
    ) {
      found.push(['', 'Grammarly'])
    }
    if (
      d.hasAttribute('data-darkreader-mode') ||
      d.hasAttribute('data-darkreader-scheme') ||
      q('meta[name="darkreader"]')
    ) {
      found.push(['', 'Dark Reader'])
    }
    if (
      q('[id*="immersive-translate"],[class*="immersive-translate"]') ||
      d.hasAttribute('imt-state')
    ) {
      found.push(['', 'Immersive Translate'])
    }
    if (w.keplr) found.push(['crypto', 'Keplr'])
    if (w.bitkeep) found.push(['crypto', 'Bitget Wallet'])
    if (w.coinbaseWalletExtension && !found.some(([, n]) => n === 'Coinbase Wallet')) {
      found.push(['crypto', 'Coinbase Wallet'])
    }
    if (q('#loom-companion-mv3')) found.push(['', 'Loom'])
    if (q('script[src*="kaspersky-labs"],link[href*="kaspersky-labs"]'))
      found.push(['', 'Kaspersky'])
    if (
      d.classList.contains('translated-ltr') ||
      d.classList.contains('translated-rtl')
    ) {
      found.push(['', 'Google Translate'])
    }
    state.R.ext = found
    if (found.length) setRow('ext', found.map(([, n]) => n).join(' · '))
    else setRow('ext', t('ext_none'), { na: true })

    // Strict zero-fingerprint MV3 CSP blocks `fetch('chrome-extension://...')` (`connect-src 'none'`).
    setNa(
      'extwar',
      'v_nocfg',
      state.lang === 'zh-CN'
        ? '窗口助手启用严格 connect-src none 零指纹策略，不扫描外部扩展资源'
        : "Companion enforces strict connect-src 'none' zero-fingerprint CSP and does not probe external extensions",
    )
  }

  function canvasPrint() {
    try {
      const cv = document.createElement('canvas')
      cv.width = 280
      cv.height = 60
      const c = cv.getContext('2d')
      if (!c) return null
      const g = c.createLinearGradient(0, 0, 280, 0)
      g.addColorStop(0, '#f60')
      g.addColorStop(1, '#06c')
      c.fillStyle = g
      c.fillRect(0, 0, 280, 60)
      c.textBaseline = 'top'
      c.font = '18px Arial'
      c.fillStyle = '#069'
      c.fillText('Who are you? 你是谁 😃 1ms', 4, 8)
      c.font = 'bold 15px serif'
      c.fillStyle = 'rgba(255,255,255,.7)'
      c.fillText('Cwm fjordbank glyphs vext quiz', 6, 32)
      c.beginPath()
      c.arc(250, 30, 18, 0, Math.PI * 2)
      c.strokeStyle = '#fc0'
      c.lineWidth = 3
      c.stroke()
      return cv.toDataURL()
    } catch {
      return null
    }
  }

  async function audioPrint() {
    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext
    if (!AC) return null
    const ctx = new AC(1, 5000, 44100)
    const o = ctx.createOscillator()
    const k = ctx.createDynamicsCompressor()
    o.type = 'triangle'
    o.frequency.value = 10000
    k.threshold.value = -50
    k.knee.value = 40
    k.ratio.value = 12
    k.attack.value = 0
    k.release.value = 0.25
    o.connect(k)
    k.connect(ctx.destination)
    o.start(0)
    const buf = await within(ctx.startRendering(), 2000, null)
    if (!buf) return null
    const d = buf.getChannelData(0)
    let sum = 0
    for (let i = 4500; i < 5000; i++) sum += Math.abs(d[i])
    return sum.toString()
  }

  async function audioNoise() {
    const O = window.OfflineAudioContext || window.webkitOfflineAudioContext
    if (!O || !window.ConstantSourceNode) return false
    const c = new O(1, 4096, 44100)
    const s = c.createConstantSource()
    s.offset.value = 0.5
    s.connect(c.destination)
    s.start()
    const b = await within(c.startRendering(), 1500, null)
    if (!b) return false
    return b.getChannelData(0).some((v) => v !== 0.5)
  }

  async function runPrints(glInfo) {
    const R = state.R
    const c1 = canvasPrint()
    const c2 = canvasPrint()
    const ch = c1 ? await sha256Hex(c1) : null
    if (ch) setRow('canvas', shortHash(ch))
    else setNa('canvas')

    const gh = glInfo ? await sha256Hex(glInfo) : null
    if (gh) setRow('webgl', shortHash(gh))

    const a = await audioPrint().catch(() => null)
    const ah = a ? await sha256Hex(a) : null
    if (ah) setRow('audio', shortHash(ah))
    else setNa('audio')

    const fh = await sha256Hex((R.fonts || []).join(','))
    setRow('fontfp', shortHash(fh))

    R.rand = Boolean(c1 && c2 && c1 !== c2)

    try {
      const cv = document.createElement('canvas')
      cv.width = cv.height = 32
      const x = cv.getContext('2d')
      if (x) {
        x.fillStyle = 'rgb(100,150,200)'
        x.fillRect(0, 0, 16, 32)
        x.fillStyle = 'rgb(200,90,40)'
        x.fillRect(16, 0, 16, 32)
        const px = x.getImageData(0, 0, 32, 32).data
        const want = (i, k) =>
          ((i >> 2) % 32 < 16 ? [100, 150, 200, 255] : [200, 90, 40, 255])[k]
        R.noise = px.some((v, i) => v !== want(i, i % 4))
      } else {
        R.noise = false
      }
    } catch {
      R.noise = false
    }

    try {
      const cv = document.createElement('canvas')
      cv.width = cv.height = 16
      const x = cv.getContext('2d')
      if (x) {
        const A = [30, 160, 90]
        const B = [220, 60, 140]
        for (let y = 0; y < 16; y++) {
          for (let i = 0; i < 16; i++) {
            x.fillStyle = `rgb(${(i + y) % 2 ? B : A})`
            x.fillRect(i, y, 1, 1)
          }
        }
        const px = x.getImageData(0, 0, 16, 16).data
        R.pxNoise = px.some((v, i) => {
          const p = i >> 2
          const k = i % 4
          return v !== (k === 3 ? 255 : ((p % 16) + (p >> 4)) % 2 ? B : A)[k]
        })
        if (R.pxNoise) R.noise = true
      } else {
        R.pxNoise = false
      }
    } catch {
      R.pxNoise = false
    }

    R.auNoise = await audioNoise().catch(() => false)
    setRow('rand', t(R.rand ? 'rand_yes' : 'rand_no'))

    const all = [
      ch,
      gh,
      ah,
      fh,
      `${screen.width}x${screen.height}x${screen.colorDepth}`,
      window.devicePixelRatio,
      R.tz,
      (R.langs || []).join(),
      navigator.hardwareConcurrency,
      navigator.deviceMemory,
      navigator.platform,
      navigator.maxTouchPoints,
    ].join('|')
    R.fpHex = await sha256Hex(all)
    R.fp = shortHash(R.fpHex)
    R.fpParts = {
      canvas: ch ? ch.slice(0, 8) : null,
      webgl: gh ? gh.slice(0, 8) : null,
      audio: ah ? ah.slice(0, 8) : null,
      fontfp: fh.slice(0, 8),
      screen: `${screen.width}x${screen.height}`,
      tz: R.tz,
      langs: (R.langs || []).join(),
    }
    setRow('fpid', R.fp)
  }

  async function runWebRtc() {
    const R = state.R
    if (!window.RTCPeerConnection) {
      R.rtc = false
      setNa('lan', 'rtc_off')
      setRow('webrtc', t('rtc_off'))
      return
    }
    const ips = new Set()
    const lan = new Set()
    const one = async (url) => {
      let pc
      try {
        pc = new RTCPeerConnection({ iceServers: [{ urls: url }] })
        pc.createDataChannel('x')
        const fin = new Promise((res) => {
          pc.onicecandidate = (e) => {
            if (!e.candidate) return res()
            const cand = e.candidate.candidate || ''
            const m = cand.match(/ ([0-9a-f.:]+) \d+ typ srflx/i)
            if (m) ips.add(m[1])
            const h = cand.match(/ (\S+) \d+ typ host/i)
            if (h) lan.add(h[1])
          }
          setTimeout(res, 3200)
        })
        await pc.setLocalDescription(await pc.createOffer())
        await fin
      } catch {
        // Ignore ICE failure.
      } finally {
        try {
          pc?.close()
        } catch {
          // Ignore.
        }
      }
    }
    await Promise.all(
      ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'].map(one),
    )
    R.rtc = [...ips].sort((x, y) => Number(x.includes(':')) - Number(y.includes(':')))
    if (R.rtc.length) setRow('webrtc', R.rtc.join(', '))
    else setNa('webrtc', 'rtc_none')

    const local = [...lan]
    const shown = local.filter((x) => !/\.local$/i.test(x))
    const mdns = local.length > shown.length
    if (shown.length || mdns) {
      setRow('lan', [...shown, mdns ? t('lan_mdns') : ''].filter(Boolean).join(', '), {
        why: mdns ? t('lan_mdns_why') : '',
      })
    } else setNa('lan', 'v_empty')
  }

  async function runWebGpu() {
    if (!navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
      setNa('webgpu')
      setNa('gpulim')
      return
    }
    const info = async (ad) => {
      if (!ad) return null
      const i =
        ad.info ||
        (ad.requestAdapterInfo ? await within(ad.requestAdapterInfo(), 1000, {}) : {})
      return {
        vendor: i.vendor,
        architecture: i.architecture,
        device: i.device,
        description: i.description,
      }
    }
    const ad = await within(
      navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }),
      2000,
      null,
    )
    if (!ad) {
      setNa('webgpu', 'v_empty')
      setNa('gpulim', 'v_empty')
      return
    }
    const i = await info(ad)
    state.R.wgpu = i
    state.R.wgpuLo = await info(
      await within(
        navigator.gpu.requestAdapter({ powerPreference: 'low-power' }),
        2000,
        null,
      ),
    )
    const s = [i.vendor, i.architecture, i.device, i.description]
      .filter(Boolean)
      .join(' · ')
    if (s) setRow('webgpu', s)
    else setNa('webgpu', 'v_empty')

    try {
      const lim = []
      for (const k in ad.limits) lim.push(`${k}=${ad.limits[k]}`)
      const f = [...(ad.features || [])].sort()
      const h = await sha256Hex(`${lim.sort().join(',')}|${f.join(',')}`)
      setRow('gpulim', `${t('gl_v', { n: f.length })} · ${shortHash(h)}`, {
        why: t('gpl_why') + (f.length ? `\n${f.join(' · ')}` : ''),
      })
    } catch {
      setNa('gpulim', 'v_fail')
    }
  }

  async function runRefresh() {
    if (typeof requestAnimationFrame !== 'function') return setNa('hz')
    const ts = await within(
      new Promise((res) => {
        const a = []
        const f = (x) => {
          a.push(x)
          if (a.length < 24) requestAnimationFrame(f)
          else res(a)
        }
        requestAnimationFrame(f)
      }),
      1500,
      null,
    )
    if (!ts || ts.length < 3) return setNa('hz')
    const diffs = ts
      .slice(1)
      .map((x, i) => x - ts[i])
      .filter((x) => x > 0)
      .sort((x, y) => x - y)
    if (!diffs.length) return setNa('hz')
    const hz = 1000 / diffs[diffs.length >> 1]
    const near = [
      24, 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240, 360,
    ].reduce((b, x) => (Math.abs(x - hz) < Math.abs(b - hz) ? x : b))
    state.R.hz = Math.abs(near - hz) < 4 ? near : Math.round(hz)
    setRow('hz', t('hz_v', { n: state.R.hz }))
  }

  function runWasmFeatures() {
    const r = (state.R.wasm = wasmProbe())
    if (!r) return setNa('wasm')
    const yes = r.filter(([, ok]) => ok)
    setRow('wasm', t('wasm_v', { n: yes.length, of: r.length }), {
      why: r.map(([k, ok]) => `${k}${ok ? ' ✓' : ' ✗'}`).join(' · '),
    })
  }

  function runEngineVer() {
    const probe = {
      findLast: () => [].findLast,
      structuredClone: () => window.structuredClone,
      groupBy: () => Object.groupBy,
      withResolvers: () => Promise.withResolvers,
      fromAsync: () => Array.fromAsync,
      union: () => Set.prototype.union,
      try: () => Promise.try,
      DurationFormat: () => Intl.DurationFormat,
      isError: () => Error.isError,
      Float16Array: () => window.Float16Array,
      escape: () => RegExp.escape,
    }
    const has = {}
    for (const [k, f] of Object.entries(probe)) {
      try {
        has[k] = typeof f() === 'function'
      } catch {
        has[k] = false
      }
    }
    const r = (state.R.engVer = engineRange(has))
    setRow(
      'engver',
      state.R.engine === 'V8'
        ? r.hi == null
          ? t('ev_all', { v: r.lo })
          : t('ev_range', { lo: r.lo, hi: r.hi })
        : t('ev_n', { n: r.n, of: FEATURES.length }),
      { why: FEATURES.map(([v, k]) => `${k} ${v}${has[k] ? ' ✓' : ' ✗'}`).join(' · ') },
    )
  }

  async function runMathPrint() {
    const v = [
      Math.tan(-1e300),
      Math.sin(1e300),
      Math.cos(1e10),
      Math.exp(100 / 3),
      Math.atanh(0.5),
      Math.cbrt(Math.PI),
      Math.expm1(1),
      Math.log1p(10),
      Math.sinh(1),
      Math.cosh(10),
      Math.pow(Math.PI, -100),
      Math.acosh(1e300),
    ]
      .map(String)
      .join(',')
    const h = await sha256Hex(v)
    state.R.mathfp = h ? h.slice(0, 8) : null
    if (h) setRow('mathfp', h.slice(0, 16), { why: v })
    else setNa('mathfp')
  }

  function runEmoji() {
    let c = null
    try {
      c = document.createElement('canvas').getContext('2d')
    } catch {
      c = null
    }
    if (!c || typeof c.measureText !== 'function') return setNa('emoji')
    c.font = '32px sans-serif'
    const w = (s) => c.measureText(s).width
    const base = w('\u{1F600}')
    const box = w('\u{10FFFD}')
    if (!base || Math.abs(base - box) < base * 0.1) return setNa('emoji')
    const versions = [
      ['16.0', '\u{1FAE9}'],
      ['15.1', '\u{1F642}\u200D\u2194\uFE0F'],
      ['15.0', '\u{1FAE8}'],
      ['14.0', '\u{1FAE0}'],
      ['13.0', '\u{1F978}'],
      ['12.0', '\u{1F971}'],
    ]
    const v = versions.find(
      ([, s]) => Math.abs(w(s) - base) < base * 0.2 && Math.abs(w(s) - box) > base * 0.1,
    )
    state.R.emoji = v ? v[0] : '<12'
    setRow('emoji', v ? t('em_v', { v: v[0] }) : t('em_old'))
  }

  async function runHwDec() {
    const mc = navigator.mediaCapabilities
    if (!mc || typeof mc.decodingInfo !== 'function') return setNa('hwdec')
    const listItems = [
      ['H.264', 'video/mp4; codecs="avc1.640028"'],
      ['HEVC', 'video/mp4; codecs="hvc1.1.6.L120.90"'],
      ['VP9', 'video/webm; codecs="vp09.00.40.08"'],
      ['AV1', 'video/mp4; codecs="av01.0.08M.08"'],
    ]
    const r = await Promise.all(
      listItems.map(([n, ct]) =>
        within(
          mc.decodingInfo({
            type: 'media-source',
            video: {
              contentType: ct,
              width: 1920,
              height: 1080,
              bitrate: 8e6,
              framerate: 30,
            },
          }),
          1500,
          null,
        ).then(
          (i) => (i && i.supported && i.powerEfficient ? n : null),
          () => null,
        ),
      ),
    )
    const yes = r.filter(Boolean)
    state.R.hwdec = yes.join(' · ') || '-'
    setRow('hwdec', yes.length ? yes.join(' · ') : t('hw_none'))
  }

  function runHeap() {
    const m = performance.memory
    if (!m || !m.jsHeapSizeLimit) return setNa('heap')
    setRow('heap', t('heap_v', { g: +(m.jsHeapSizeLimit / 2 ** 30).toFixed(1) }), {
      why: String(m.jsHeapSizeLimit),
    })
  }

  function runSysUi() {
    const d = document.createElement('div')
    const hasAccent = safeCssSupports('color', 'AccentColor')
    d.style.cssText = `position:absolute;visibility:hidden;font-size:medium${hasAccent ? ';color:AccentColor' : ''}`
    document.body.appendChild(d)
    const cs = getComputedStyle(d)
    const px = (state.R.fontPx = Math.round(parseFloat(cs.fontSize)) || 16)
    const acc = hasAccent ? cs.color : ''
    d.remove()
    setRow(
      'sysui',
      [t('ui_font', { n: px }), acc && t('ui_accent', { c: acc })]
        .filter(Boolean)
        .join(' · '),
    )
  }

  async function runWorkerNav() {
    if (typeof Worker !== 'function') {
      state.R.wdiff = null
      return setNa('worker')
    }
    let w
    try {
      w = new Worker(resolveAssetUrl('who/who-worker.js'))
    } catch {
      state.R.wdiff = null
      return setNa('worker')
    }
    const m = await within(
      new Promise((res) => {
        w.onmessage = (e) => res(e.data)
        w.onerror = () => res(null)
      }),
      2000,
      null,
    )
    try {
      w.terminate()
    } catch {
      // Ignore.
    }
    if (!m) {
      state.R.wdiff = null
      return setNa('worker', 'v_empty')
    }
    const main = {
      ua: navigator.userAgent,
      langs: [...(navigator.languages || [])].join(),
      plat: navigator.platform,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
    const labelsMap = {
      ua: 'userAgent',
      langs: 'languages',
      plat: 'platform',
      tz: 'timeZone',
    }
    state.R.wdiff = Object.keys(main).filter(
      (k) => m[k] != null && m[k] !== '' && m[k] !== main[k],
    )
    setRow(
      'worker',
      state.R.wdiff.length
        ? t('wk_diff', { list: state.R.wdiff.map((k) => labelsMap[k]).join(', ') })
        : t('wk_same'),
      { why: state.R.wdiff.map((k) => `${labelsMap[k]}: ${m[k]}`).join(' · ') },
    )
  }

  function runScreens() {
    const ext = screen.isExtended
    state.R.multi = ext
    setRow(
      'screens',
      `${ext == null ? t('v_unsup') : t(ext ? 'scr_multi' : 'scr_single')} · ${t(
        'win_at',
        {
          x: window.screenX || 0,
          y: window.screenY || 0,
        },
      )}`,
    )
    if (ext != null) setRowNote('screens', t('screens_note'), t('screens_note_short'))
  }

  function runCodecs() {
    const v = document.createElement('video')
    const ok = (type) => {
      try {
        return window.MediaSource?.isTypeSupported
          ? MediaSource.isTypeSupported(type)
          : Boolean(v.canPlayType?.(type))
      } catch {
        return false
      }
    }
    const listItems = [
      ['H.264', 'video/mp4; codecs="avc1.42E01E"'],
      ['VP9', 'video/webm; codecs="vp9"'],
      ['AV1', 'video/mp4; codecs="av01.0.05M.08"'],
      ['HEVC', 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
      ['Dolby Vision', 'video/mp4; codecs="dvh1.05.06"'],
      ['E-AC-3', 'audio/mp4; codecs="ec-3"'],
    ]
    const yes = listItems.filter(([, ty]) => ok(ty)).map(([n]) => n)
    if (yes.length) setRow('codecs', yes.join(' · '))
    else setNa('codecs', 'v_empty')
  }

  async function runDrm() {
    if (
      typeof navigator.requestMediaKeySystemAccess !== 'function' ||
      /Firefox\//.test(navigator.userAgent || '')
    ) {
      return setNa('drm')
    }
    const cfg = [
      {
        initDataTypes: ['cenc'],
        videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
      },
    ]
    const listItems = [
      ['Widevine', 'com.widevine.alpha'],
      ['PlayReady', 'com.microsoft.playready.recommendation'],
      ['FairPlay', 'com.apple.fps'],
      ['ClearKey', 'org.w3.clearkey'],
    ]
    const r = await Promise.all(
      listItems.map(([n, ks]) =>
        within(
          navigator.requestMediaKeySystemAccess(ks, cfg).then(
            () => n,
            () => null,
          ),
          1500,
          null,
        ),
      ),
    )
    const yes = r.filter(Boolean)
    if (yes.length) setRow('drm', yes.join(' · '))
    else setNa('drm', 'v_empty')
  }

  async function runPerms() {
    if (!navigator.permissions || typeof navigator.permissions.query !== 'function')
      return setNa('perms')
    const listItems = [
      ['geolocation', 'perm_geo'],
      ['notifications', 'perm_notif'],
      ['camera', 'perm_cam'],
      ['microphone', 'perm_mic'],
      ['clipboard-read', 'perm_clip_r'],
      ['clipboard-write', 'perm_clip_w'],
      ['midi', 'perm_midi'],
      ['push', 'perm_push'],
      ['persistent-storage', 'perm_store'],
      ['storage-access', 'perm_sa'],
      ['local-fonts', 'perm_fonts'],
      ['window-management', 'perm_win'],
      ['screen-wake-lock', 'perm_wake'],
      ['bluetooth', 'perm_bt'],
      ['idle-detection', 'perm_idle'],
      ['accelerometer', 'perm_acc'],
      ['gyroscope', 'perm_gyro'],
      ['magnetometer', 'perm_mag'],
      ['local-network-access', 'perm_lan'],
      ['display-capture', 'perm_capture'],
      ['speaker-selection', 'perm_speaker'],
    ]
    const r = (
      await Promise.all(
        listItems.map(([p, k]) =>
          navigator.permissions.query({ name: p }).then(
            (s) => [k, s.state],
            () => null,
          ),
        ),
      )
    ).filter(Boolean)
    if (!r.length) return setNa('perms')
    state.R.perms = r
    const yes = r.filter(([, s]) => s !== 'prompt')
    setRow(
      'perms',
      yes.length
        ? yes.map(([k, s]) => `${t(k)} ${t(`ps_${s}`)}`).join(' · ')
        : t('perm_ask_all'),
      { why: t('perm_why') },
    )
  }

  async function runTraces() {
    const got = await runOnStores((s) => s.get())
    const tag = got.find(Boolean) || Math.random().toString(36).slice(2, 10)
    const first = !got.some(Boolean)
    await runOnStores((s) => s.set(tag))
    const held = await runOnStores((s) => s.get())
    const kept = TRACE_STORES.filter((_, i) => got[i] === tag).map(([k]) => k)
    const lost = first
      ? []
      : TRACE_STORES.filter((_, i) => got[i] !== tag).map(([k]) => k)
    const now = TRACE_STORES.filter((_, i) => held[i] === tag).map(([k]) => k)
    const nm = (ks) => list(ks.map((k) => t(`tr_${k}`)))
    state.R.traces = { first, kept, lost, blocked: first && !now.length }
    setRow(
      'traces',
      first
        ? now.length
          ? tn('tr_first', now.length, { n: now.length, list: nm(now) })
          : t('tr_none')
        : lost.length
          ? t('tr_some', { kept: nm(kept), lost: nm(lost) })
          : t('tr_all', { list: nm(kept) }),
      { why: t('tr_why') },
    )
  }

  function runApis() {
    const on = APIS.filter(([, f]) => {
      try {
        return f()
      } catch {
        return false
      }
    }).map(([n]) => n)
    state.R.apis = on
    setRow(
      'apis',
      on.length
        ? t('api_v', { n: on.length, of: APIS.length, list: on.join(' · ') })
        : t('api_none'),
      {
        why: t('api_why'),
      },
    )
  }

  async function runBuiltinAi() {
    const LM = window.LanguageModel || window.Summarizer
    const TR = window.Translator
    if (!LM && !TR) return setNa('ai')
    const ask = (f) =>
      within(
        Promise.resolve()
          .then(f)
          .catch(() => null),
        1800,
        null,
      )
    const [m, pairs] = await Promise.all([
      LM ? ask(() => LM.availability()) : null,
      TR
        ? Promise.all(
            AI_LANGS.map((l) =>
              ask(() =>
                TR.availability({ sourceLanguage: 'en', targetLanguage: l }),
              ).then((a) => [l, a]),
            ),
          )
        : [],
    ])
    const have = pairs.filter(([, a]) => a === 'available').map(([l]) => l)
    state.R.aiLangs = have
    const name = state.R.br?.name === 'Edge' ? 'Phi-4-mini' : 'Gemini Nano'
    const parts = []
    if (m) {
      parts.push(
        t(
          { available: 'ai_ready', downloadable: 'ai_can', downloading: 'ai_dl' }[m] ||
            'ai_no',
          { m: name },
        ),
      )
    }
    if (TR && pairs.some(([, a]) => a)) {
      parts.push(
        have.length ? t('ai_tr', { l: have.map(languageName).join(', ') }) : t('ai_tr0'),
      )
    }
    if (!parts.length) return setNa('ai')
    setRow('ai', parts.join(' · '))
  }

  async function runXr() {
    const X = navigator.xr
    if (!X || typeof X.isSessionSupported !== 'function') return setNa('xr')
    const modes = []
    for (const [m, n] of [
      ['immersive-vr', 'VR'],
      ['immersive-ar', 'AR'],
    ]) {
      if (await within(X.isSessionSupported(m), 1200, false)) modes.push(n)
    }
    setRow('xr', modes.length ? modes.join(' · ') : t('xr_none'), { why: t('xr_why') })
  }

  function runLies() {
    const fr = document.createElement('iframe')
    fr.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden'
    fr.setAttribute('aria-hidden', 'true')
    fr.tabIndex = -1
    document.body.appendChild(fr)
    const w = fr.contentWindow
    const src = (w && w.Function?.prototype?.toString) || Function.prototype.toString
    const out = []
    const native = (f) => {
      try {
        return /\{\s*\[native code\]\s*\}\s*$/.test(src.call(f))
      } catch {
        return false
      }
    }
    const check = (name, f, getterOf) => {
      if (typeof f !== 'function') return
      let bad = !native(f) || Object.prototype.hasOwnProperty.call(f, 'prototype')
      if (!bad && getterOf) {
        try {
          f.call(Object.create(getterOf))
          bad = true
        } catch (e) {
          bad =
            !(e instanceof TypeError) && !(w && w.TypeError && e instanceof w.TypeError)
        }
      }
      if (bad) out.push(name)
    }
    let n = 0
    for (const [c, ks] of LIE_GET) {
      const p = window[c]?.prototype
      if (!p) continue
      for (const k of ks) {
        const d = Object.getOwnPropertyDescriptor(p, k)
        if (d && d.get) {
          n++
          check(`${c}.${k}`, d.get, p)
        }
      }
    }
    for (const [c, ks] of LIE_FN) {
      const o = c === 'Math' ? Math : window[c]?.prototype
      if (!o) continue
      for (const k of ks) {
        const d = Object.getOwnPropertyDescriptor(o, k)
        if (d && typeof d.value === 'function') {
          n++
          check(`${c}.${k}`, d.value)
        }
      }
    }
    for (const [o, nm] of [
      [navigator, 'navigator'],
      [screen, 'screen'],
    ]) {
      for (const k of Object.getOwnPropertyNames(o)) out.push(`${nm}.${k}`)
    }
    const frame = []
    try {
      if (w && w.navigator) {
        const a = navigator
        const b = w.navigator
        const same = (k, x, y) => {
          if (String(x) !== String(y)) frame.push(k)
        }
        same('userAgent', a.userAgent, b.userAgent)
        same('platform', a.platform, b.platform)
        same('languages', a.languages, b.languages)
        same('hardwareConcurrency', a.hardwareConcurrency, b.hardwareConcurrency)
        same('deviceMemory', a.deviceMemory, b.deviceMemory)
        same(
          'screen',
          `${screen.width}x${screen.height}`,
          `${w.screen.width}x${w.screen.height}`,
        )
        same(
          'timeZone',
          Intl.DateTimeFormat().resolvedOptions().timeZone,
          w.Intl.DateTimeFormat().resolvedOptions().timeZone,
        )
        same(
          'timezoneOffset',
          new Date().getTimezoneOffset(),
          new w.Date().getTimezoneOffset(),
        )
      }
    } catch {
      // Ignore cross-frame issues.
    }
    fr.remove()
    state.R.lies = { n, list: [...new Set(out)], frame }
    const k = state.R.lies.list.length + frame.length
    const allItems = [...state.R.lies.list, ...frame.map((x) => `iframe ≠ ${x}`)]
    setRow(
      'lies',
      k ? t('ls_v', { k, list: allItems.slice(0, 6).join(' · ') }) : t('ls_none', { n }),
      {
        why: t('ls_why') + (k ? `\n${allItems.join('\n')}` : ''),
      },
    )
  }

  function runShield() {
    const R = state.R
    const name = R.br?.name || ''
    const L = R.lies?.list || []
    const noisy = Boolean(R.noise || R.rand)
    const ext = L.some((x) => /Canvas|WebGL|AudioBuffer|Analyser|OfflineAudio/.test(x))
    const ua = L.some((x) => /userAgent|platform|appVersion/.test(x))
    const apple = name === 'Safari' || /^(iOS|iPadOS)/.test(R.dev?.os || '')
    const k = navigator.brave
      ? noisy
        ? 'sh_brave'
        : 'sh_brave_off'
      : rfp()
        ? 'sh_rfp'
        : /Firefox/.test(name) && noisy
          ? 'sh_fpp'
          : apple && noisy
            ? 'sh_atfp'
            : ext
              ? 'sh_ext'
              : ua
                ? 'sh_ua'
                : noisy
                  ? 'sh_noise'
                  : 'sh_none'
    R.shield = k
    setRow('shield', t(k), { why: t('sh_why') })
  }

  function runAdsp() {
    const R = state.R
    const L = []
    const ua = navigator.userAgent || ''
    const mob = /Mobile|Android|iPhone|iPad/.test(ua)
    if (mob && navigator.maxTouchPoints === 0) L.push(t('adsp_mobile'))
    if (screen.availWidth > screen.width || screen.availHeight > screen.height)
      L.push(t('adsp_screen'))
    if (
      !window.outerWidth ||
      !window.outerHeight ||
      (window.outerWidth && window.innerWidth > window.outerWidth + 2)
    ) {
      L.push(t('adsp_win'))
    }
    if (!mob && R.fonts?.length && R.fonts.length < 8) L.push(t('adsp_fonts'))
    R.adsp = L
    setRow('adsp', L.length ? t('adsp_v', { list: L.join(' · ') }) : t('adsp_none'))
  }

  async function runDomRect() {
    const d = document.createElement('div')
    d.style.cssText =
      'position:absolute;left:-9999px;top:0;font:16px serif;width:max-content'
    const s1 = document.createElement('span')
    s1.style.cssText = 'display:inline-block;transform:rotate(7.3deg) skewX(3deg)'
    s1.textContent = 'Who are you 你是谁 😃'
    const s2 = document.createElement('span')
    s2.style.cssText = 'font:italic 13px monospace;letter-spacing:.37px'
    s2.textContent = '0.123 WWW'
    d.append(s1, s2)
    document.body.appendChild(d)
    const v = []
    for (const sp of [s1, s2]) {
      const rc = sp.getClientRects?.() || []
      for (let j = 0; j < rc.length; j++) {
        const r = rc[j]
        v.push(
          [r.x, r.y, r.width, r.height].map((x) => Number(x || 0).toFixed(6)).join(','),
        )
      }
    }
    const rg = document.createRange()
    rg.selectNodeContents(d)
    const rr = rg.getBoundingClientRect()
    v.push(`${Number(rr.width || 0).toFixed(6)},${Number(rr.height || 0).toFixed(6)}`)
    d.remove()
    setRow('domrect', shortHash(await sha256Hex(v.join('|'))), { why: t('dr_why') })
  }

  async function runSvgRect() {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    const tx = document.createElementNS(ns, 'text')
    svg.setAttribute('style', 'position:absolute;left:-9999px;top:0')
    tx.setAttribute('x', '0')
    tx.setAttribute('y', '20')
    tx.setAttribute('font-size', '17')
    tx.textContent = 'Cwm fjordbank glyphs vext quiz 你是谁 😃'
    svg.appendChild(tx)
    document.body.appendChild(svg)
    try {
      if (typeof tx.getBBox !== 'function') {
        svg.remove()
        return setNa('svgrect')
      }
      const b = tx.getBBox()
      const ctl =
        typeof tx.getComputedTextLength === 'function' ? tx.getComputedTextLength() : 0
      const ssl =
        typeof tx.getSubStringLength === 'function' ? tx.getSubStringLength(0, 10) : 0
      const v = [b.width, b.height, ctl, ssl]
        .map((x) => Number(x || 0).toFixed(6))
        .join(',')
      svg.remove()
      setRow('svgrect', shortHash(await sha256Hex(v)), { why: t('dr_why') })
    } catch {
      svg.remove()
      setNa('svgrect')
    }
  }

  async function runTextMetrics() {
    let c = null
    try {
      c = document.createElement('canvas').getContext('2d')
    } catch {
      c = null
    }
    if (!c || typeof c.measureText !== 'function') return setNa('textm')
    const v = [
      '16px serif',
      '16px sans-serif',
      '16px monospace',
      'italic 15px cursive',
    ].map((f) => {
      c.font = f
      const m = c.measureText('Who are you? 你是谁 😃 1ms')
      return [
        m.width,
        m.actualBoundingBoxAscent,
        m.actualBoundingBoxDescent,
        m.actualBoundingBoxLeft,
        m.actualBoundingBoxRight,
      ]
        .map((x) => (+x || 0).toFixed(5))
        .join(',')
    })
    setRow('textm', shortHash(await sha256Hex(v.join('|'))), { why: t('tm_why') })
  }

  async function runGlImage() {
    let gl = null
    try {
      const cv = document.createElement('canvas')
      cv.width = cv.height = 64
      gl = cv.getContext('webgl', { preserveDrawingBuffer: true })
    } catch {
      gl = null
    }
    if (
      !gl ||
      typeof gl.createShader !== 'function' ||
      typeof gl.readPixels !== 'function'
    ) {
      return setNa('glimg')
    }
    try {
      const sh = (type, src) => {
        const s = gl.createShader(type)
        gl.shaderSource(s, src)
        gl.compileShader(s)
        return s
      }
      const p = gl.createProgram()
      gl.attachShader(
        p,
        sh(
          gl.VERTEX_SHADER,
          'attribute vec2 a;varying vec2 v;void main(){v=a;gl_Position=vec4(a,0.,1.);}',
        ),
      )
      gl.attachShader(
        p,
        sh(
          gl.FRAGMENT_SHADER,
          'precision mediump float;varying vec2 v;void main(){gl_FragColor=vec4(sin(v.x*9.7)*.5+.5,cos(v.y*7.3)*.5+.5,fract(v.x*v.y*37.1),1.);}',
        ),
      )
      gl.linkProgram(p)
      gl.useProgram(p)
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-0.9, -0.8, 0.85, -0.7, -0.1, 0.95]),
        gl.STATIC_DRAW,
      )
      const loc = gl.getAttribLocation(p, 'a')
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      const px = new Uint8Array(64 * 64 * 4)
      gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, px)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
      setRow('glimg', shortHash(await sha256Hex(Array.from(px).join(','))), {
        why: t('gi_why'),
      })
    } catch {
      setNa('glimg')
    }
  }

  function runRtcCodecs() {
    if (!window.RTCRtpSender || typeof RTCRtpSender.getCapabilities !== 'function')
      return setNa('rtccodecs')
    const cap = (k) => {
      try {
        return (RTCRtpSender.getCapabilities(k) || {}).codecs || []
      } catch {
        return []
      }
    }
    const a = cap('audio')
    const v = cap('video')
    const names = [...new Set([...a, ...v].map((c) => c.mimeType.split('/')[1]))].filter(
      (x) => !/^(rtx|red|ulpfec|flexfec-03|CN|telephone-event)$/i.test(x),
    )
    setRow(
      'rtccodecs',
      `${t('rc_v', { a: a.length, v: v.length })} · ${names.join(' ')}`,
      {
        why: [...a, ...v]
          .map((c) => c.mimeType + (c.sdpFmtpLine ? ` ${c.sdpFmtpLine}` : ''))
          .join('\n'),
      },
    )
  }

  function runRecMime() {
    if (!window.MediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function')
      return setNa('recmime')
    const listItems = [
      'video/webm;codecs=vp8',
      'video/webm;codecs=vp9',
      'video/webm;codecs=av1',
      'video/webm;codecs=h264',
      'video/mp4;codecs=avc1',
      'video/mp4;codecs=hvc1',
      'video/mp4;codecs=av01',
      'video/x-matroska;codecs=avc1',
      'audio/webm;codecs=opus',
      'audio/mp4;codecs=mp4a.40.2',
      'audio/ogg;codecs=opus',
      'audio/mpeg',
    ]
    const ok = listItems.filter((x) => {
      try {
        return MediaRecorder.isTypeSupported(x)
      } catch {
        return false
      }
    })
    setRow('recmime', t('rm_v', { n: ok.length, of: listItems.length }), {
      why: ok.join('\n'),
    })
  }

  function runEngineKeys() {
    const w = Object.getOwnPropertyNames(window).length
    const h = Object.getOwnPropertyNames(HTMLElement.prototype).length
    const c = getComputedStyle(document.documentElement).length
    setRow('keys', `window ${w} · HTMLElement ${h} · CSS ${c}`, { why: t('ky_why') })
  }

  function runTimerRes() {
    let m = Infinity
    let a = performance.now()
    for (let i = 0; i < 8000; i++) {
      const b = performance.now()
      if (b > a) {
        m = Math.min(m, b - a)
        a = b
      }
    }
    setRow('timer', m === Infinity ? t('v_unknown') : t('ti_v', { v: +m.toFixed(4) }), {
      why: t('ti_why'),
    })
  }

  function runStackDepth() {
    let n = 0
    const f = () => {
      n++
      f()
    }
    try {
      f()
    } catch {
      // Expected overflow.
    }
    setRow('callstack', n.toLocaleString(state.lang), { why: t('sk_why') })
  }

  function runIcu() {
    if (typeof Intl.supportedValuesOf !== 'function') return setNa('icu')
    const keys = [
      'timeZone',
      'currency',
      'unit',
      'calendar',
      'collation',
      'numberingSystem',
    ]
    const counts = keys.map((k) => {
      try {
        return Intl.supportedValuesOf(k).length
      } catch {
        return 0
      }
    })
    setRow(
      'icu',
      t('icu_v', { tz: counts[0], cur: counts[1], u: counts[2], cal: counts[3] }),
      {
        why: `${t('icu_why')}\n${keys.map((k, i) => `${k} ${counts[i]}`).join(' · ')}`,
      },
    )
  }

  function runScrollbar() {
    const d = document.createElement('div')
    d.style.cssText =
      'position:absolute;top:-999px;left:0;width:100px;height:100px;overflow:scroll;scrollbar-width:auto'
    document.body.appendChild(d)
    const w = d.offsetWidth - d.clientWidth
    d.remove()
    state.R.sbw = w
    setRow('scrollbar', w ? t('sb_v', { w }) : t('sb_overlay'), { why: t('sb_why') })
  }

  function runCssLevel() {
    if (
      state.R.engine !== 'V8' ||
      !window.CSS ||
      typeof window.CSS.supports !== 'function'
    ) {
      return setNa('cssv', 'xw_na')
    }
    let v = 0
    let miss = null
    for (const [ver, q] of CSSV) {
      let ok
      try {
        ok = window.CSS.supports(q)
      } catch {
        ok = false
      }
      if (ok) v = ver
      else if (miss == null) miss = ver
    }
    state.R.cssv = { v, miss }
    setRow('cssv', v ? t('cv_v', { v }) : t('v_unknown'), { why: t('cv_why') })
  }

  function runSmoothing() {
    let x
    try {
      const c = document.createElement('canvas')
      c.width = 140
      c.height = 30
      x = c.getContext('2d', { alpha: false })
    } catch {
      x = null
    }
    if (!x) return setNa('smooth')
    try {
      x.fillStyle = '#fff'
      x.fillRect(0, 0, 140, 30)
      x.fillStyle = '#000'
      x.font = '16px sans-serif'
      x.fillText('Wwg ii 你好 Ma', 2, 21)
      const d = x.getImageData(0, 0, 140, 30).data
      let gray = 0
      let color = 0
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i]
        const g = d[i + 1]
        const b = d[i + 2]
        if (Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) > 8) color++
        else if (r > 0 && r < 255) gray++
      }
      setRow('smooth', t(color > 10 ? 'sm_sub' : gray > 10 ? 'sm_gray' : 'sm_off'), {
        why: t('sm_why'),
      })
    } catch {
      setNa('smooth')
    }
  }

  function runV6Mac() {
    const R = state.R
    const ips = [
      R.srv?.ip,
      ...(R.stack || []),
      ...(Array.isArray(R.rtc) ? R.rtc : []),
    ].filter((ip) => ip && String(ip).includes(':'))
    if (!ips.length) return setNa('v6mac', 'v_empty')
    const mac = ips.map(macOf).find(Boolean)
    const type = (R.v6type = v6Type(ips))
    R.v6mac = mac || null
    const val = mac
      ? t('mac_v', { mac })
      : type === '6to4'
        ? t('v6_6to4')
        : type === 'teredo'
          ? t('v6_teredo')
          : type === 'temporary'
            ? `${t('mac_none')} · ${t('v6_tmp')}`
            : t('mac_none')
    setRow('v6mac', val, { why: t('mac_why') })
  }

  async function runHwid() {
    const R = state.R
    const fam = (R.dev?.os || '').split(' ')[0]
    const gpuClean = (R.gpu || '').replace(/,? or similar$/, '')
    const parts = [
      fam,
      R.screen,
      `${screen.colorDepth}-bit`,
      navigator.hardwareConcurrency,
      gpuClean,
      R.tz,
      `${(R.fonts || []).length} fonts`,
    ]
    const h = await sha256Hex(
      [
        fam,
        R.screen,
        screen.colorDepth,
        navigator.hardwareConcurrency,
        gpuClean,
        R.tz,
        (R.fonts || []).slice().sort().join(','),
      ].join('|'),
    )
    R.hwid = h.slice(0, 8)
    setRow('hwid', `${h.slice(0, 4)}·${h.slice(4, 8)} · ${t('hw_v')}`, {
      why: `${t('hw_why')}\n${parts.filter(Boolean).join(' · ')}`,
    })
  }

  function runDeviceModel() {
    const R = state.R
    const d = R.dev
    if (!d || !d.os) return setNa('model')
    const am = appleModel({
      kind: d.kind,
      os: d.os,
      ua: navigator.userAgent || '',
      w: screen.width,
      h: screen.height,
      dpr: window.devicePixelRatio || 1,
      gpu: R.gpuRaw || '',
    })
    if (am) {
      R.model = am
      if (am.name) {
        d.model = am.name
        return setRow('model', am.name)
      }
      const shortList = (l) =>
        l.map((n, i) => (i ? n.replace(/^(iPhone|iPad) /, '') : n)).join(' / ')
      d.model =
        am.list.length > 3 ? `${shortList(am.list.slice(0, 3))} …` : shortList(am.list)
      return setRow('model', t('md_list', { l: shortList(am.list) }))
    }
    if (d.os === 'iOS' || d.os === 'iPadOS') {
      return setRow('model', t('md_new', { w: screen.width, h: screen.height }))
    }
    const code = R.hi?.model || d.model
    if ((d.os === 'Android' || d.os === 'HarmonyOS') && code) {
      R.model = { name: null, code }
      return setRow('model', t('md_code', { c: code }))
    }
    const batteryTrusted = !(R.lies?.list || []).some((x) => /getBattery/i.test(x))
    if (
      d.kind === 'pc' &&
      pcKind({ battery: R.battery, gpu: R.gpuRaw || '', batteryTrusted }) === 'laptop'
    ) {
      R.laptop = true
      return setRow('model', t('md_laptop'))
    }
    if (d.kind === 'pc') return setRow('model', t('md_pc'))
    setNa('model')
  }

  function seedInteractiveRows() {
    actPaint()
    setRow('typing', t('tp_btn'), { why: t('tp_why'), interactive: 'typing' })
    setRow('exif', t('ex_none'), { why: t('ex_why'), interactive: 'exif' })
    if (typeof navigator.getGamepads === 'function') {
      setRow('gamepad', t('gp_btn'), { why: t('gp_why'), interactive: 'gamepad' })
    } else setNa('gamepad')

    if (navigator.geolocation) {
      setRow('geoloc', t('gl_btn'), { why: t('gl_why'), interactive: 'geoloc' })
    } else setNa('geoloc')

    if (window.DeviceMotionEvent && safeMq('(pointer: coarse)')) {
      setRow('sensors', t('sn_btn'), { why: t('sn_why'), interactive: 'sensors' })
    } else setNa('sensors')

    setRow('trackers', t('tk_btn'), { why: t('tk_why'), interactive: 'trackers' })

    // Server-side cache/cross-site probes not applicable in zero-fingerprint offline extension
    const localNote =
      state.lang === 'zh-CN'
        ? '需公网同源/跨站测试域，本地离线模式跳过'
        : 'Requires public server / cross-site test domain; skipped in offline extension mode'
    setNa('etag', 'v_nocfg', localNote)
    setNa('xsite', 'v_nocfg', localNote)
  }

  // ---- Interactive actions ----
  async function runTrackers() {
    if (state.interactiveBusy.trackers) return
    if (!rpc) {
      setRow('trackers', t('v_fail'), { force: true, na: true })
      emitNow()
      return
    }
    state.interactiveBusy.trackers = true
    emitNow()
    try {
      const res = await rpc('companion.who.trackerProbe', {})
      const items = Array.isArray(res?.items) ? res.items : []
      const by = (k) =>
        items
          .filter((item) => item.status === k)
          .map((item) => (item.name === '百度统计' ? t('tk_baidu') : item.name))
      const blocked = by('blocked')
      const ok = by('ok')
      const net = by('net')
      const text =
        t('tk_v', { b: blocked.length, n: items.length || 7 }) +
        (ok.length ? ` · ${t('tk_ok', { list: ok.join(listSep()) })}` : '') +
        (net.length ? ` · ${t('tk_net', { list: net.join(listSep()) })}` : '')
      setRow('trackers', text, {
        force: true,
        why:
          t('tk_why') +
          (blocked.length
            ? `\n${t('tk_blocked', { list: blocked.join(listSep()) })}`
            : ''),
        interactive: 'trackers',
      })
    } catch (err) {
      setRow('trackers', err instanceof Error ? err.message : t('v_fail'), {
        force: true,
        na: true,
        interactive: 'trackers',
      })
    } finally {
      state.interactiveBusy.trackers = false
      emitNow()
    }
  }

  async function runLocalFonts() {
    if (state.interactiveBusy.fonts || typeof window.queryLocalFonts !== 'function')
      return
    state.interactiveBusy.fonts = true
    emitNow()
    const baseVal = `${t('fonts_v', { n: (state.R.fonts || []).length, of: FONTS.length })} ${(state.R.fonts || []).join(', ')}`
    try {
      const all = await window.queryLocalFonts()
      const fam = [...new Set(all.map((f) => f.family))].sort((a, b) =>
        a.localeCompare(b),
      )
      state.R.localFonts = fam
      const extra =
        t('lf_n', { n: fam.length }) +
        (fam.length
          ? ` ${fam.slice(0, 24).join(', ')}${fam.length > 24 ? ' …' : ''}`
          : '')
      setRow('fonts', `${baseVal} · ${extra}`, { force: true, why: fam.join(', ') })
    } catch {
      setRow('fonts', `${baseVal} · ${t('lf_no')}`, {
        force: true,
        why: (state.R.fonts || []).join(', '),
      })
    } finally {
      state.interactiveBusy.fonts = false
      emitNow()
    }
  }

  async function runExifFile(file) {
    if (!file) return
    state.interactiveBusy.exif = true
    emitNow()
    try {
      const buf = new Uint8Array(await file.arrayBuffer())
      const e = exifOf(buf)
      const val = e
        ? [
            e.cam,
            e.time,
            e.lat != null
              ? t('ex_gps', { lat: e.lat.toFixed(4), lon: e.lon.toFixed(4) })
              : null,
            e.soft,
          ]
            .filter(Boolean)
            .join(' · ')
        : ''
      setRow('exif', val || t('ex_read0'), {
        force: true,
        why: t('ex_why'),
        interactive: 'exif',
      })
    } catch {
      setRow('exif', t('ex_read0'), {
        force: true,
        why: t('ex_why'),
        interactive: 'exif',
      })
    } finally {
      state.interactiveBusy.exif = false
      emitNow()
    }
  }

  async function runGamepad() {
    if (state.interactiveBusy.gamepad || typeof navigator.getGamepads !== 'function')
      return
    state.interactiveBusy.gamepad = true
    emitNow()
    try {
      const pads = () => [...(navigator.getGamepads() || [])].filter(Boolean)
      let found = pads()[0] || null
      for (let i = 0; i < 40 && !found; i++) {
        await new Promise((r) => setTimeout(r, 200))
        found = pads()[0] || null
      }
      if (!found) {
        setRow('gamepad', t('gp_none'), { force: true, interactive: 'gamepad' })
      } else {
        setRow(
          'gamepad',
          t('gp_v', {
            id: found.id || '–',
            b: (found.buttons || []).length,
            a: (found.axes || []).length,
          }) + (found.mapping ? ` · ${found.mapping}` : ''),
          { force: true, interactive: 'gamepad' },
        )
      }
    } finally {
      state.interactiveBusy.gamepad = false
      emitNow()
    }
  }

  function runGeoloc() {
    if (state.interactiveBusy.geoloc || !navigator.geolocation) return
    state.interactiveBusy.geoloc = true
    emitNow()
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const cf = state.R.srv?.cf || {}
        const { latitude: la, longitude: lo, accuracy: ac } = p.coords
        const d =
          cf.latitude != null ? haversineKm(+cf.latitude, +cf.longitude, la, lo) : null
        setRow(
          'geoloc',
          t('geo_v', { acc: Math.round(ac) }) +
            (d == null
              ? ''
              : ` · ${t(d < 25 ? 'gl_near' : 'gl_far', { km: Math.round(d).toLocaleString(state.lang) })}`),
          { force: true, why: t('gl_why'), interactive: 'geoloc' },
        )
        state.interactiveBusy.geoloc = false
        emitNow()
      },
      (err) => {
        setRow('geoloc', t(err.code === 1 ? 'gl_denied' : 'gl_fail'), {
          force: true,
          why: t('gl_why'),
          interactive: 'geoloc',
        })
        state.interactiveBusy.geoloc = false
        emitNow()
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    )
  }

  async function runSensors() {
    if (state.interactiveBusy.sensors || !window.DeviceMotionEvent) return
    state.interactiveBusy.sensors = true
    emitNow()
    try {
      if (typeof DeviceMotionEvent.requestPermission === 'function') {
        try {
          if ((await DeviceMotionEvent.requestPermission()) !== 'granted') {
            setRow('sensors', t('gl_denied'), { force: true, interactive: 'sensors' })
            return
          }
        } catch {
          setRow('sensors', t('gl_denied'), { force: true, interactive: 'sensors' })
          return
        }
      }
      const samples = []
      const onMotion = (ev) => {
        const g = ev.accelerationIncludingGravity || {}
        const r = ev.rotationRate || {}
        samples.push([g.x, g.y, g.z, r.alpha, r.beta, r.gamma, ev.interval])
      }
      window.addEventListener('devicemotion', onMotion)
      await new Promise((r) => setTimeout(r, 1500))
      window.removeEventListener('devicemotion', onMotion)
      if (samples.length < 5) {
        setRow('sensors', t('sn_none'), { force: true, interactive: 'sensors' })
        return
      }
      const col = (i) => samples.map((x) => +x[i] || 0)
      const mean = (v) => v.reduce((p, q) => p + q, 0) / v.length
      const sd = (v) => {
        const m = mean(v)
        return Math.sqrt(mean(v.map((x) => (x - m) ** 2)))
      }
      const hz =
        Math.round(1000 / (mean(col(6)) || 1500 / samples.length)) ||
        Math.round(samples.length / 1.5)
      const noise = mean([0, 1, 2].map((i) => sd(col(i))))
      const id = shortHash(
        await sha256Hex([0, 1, 2, 3, 4, 5].map((i) => mean(col(i)).toFixed(3)).join(',')),
      )
      setRow('sensors', `${t('sn_v', { hz, n: noise.toFixed(4) })} · ${id}`, {
        force: true,
        why: t('sn_why'),
        interactive: 'sensors',
      })
    } finally {
      state.interactiveBusy.sensors = false
      emitNow()
    }
  }

  function evaluateTyping(pairs, pasted) {
    const s = keystrokeStats(pairs)
    const msg =
      pasted || s.keys < 5
        ? t('tp_paste')
        : t('tp_v', {
            h: Math.round(s.held),
            f: Math.round(s.gap),
            k: s.keys,
            p: s.pattern,
          })
    if (!pasted && s.keys >= 5) {
      setRow('typing', msg, { force: true, why: t('tp_why'), interactive: 'typing' })
      emitNow()
    }
    return msg
  }

  // ---- Portrait, Checks, Verdict, Target, History, Export ----
  function counted(id) {
    return state.scene === 'priv' ? PRIV_CHECKS.includes(id) : COUNTED.includes(id)
  }

  function buildPortrait() {
    const R = state.R
    const c = R.srv?.cf || {}
    const d = R.dev || {}
    const nat = nationality({
      langs: R.langs,
      tz: rfp() ? null : R.tz,
      ipcc: c.country,
      sys: sysOf() || undefined,
      ios: Boolean(R.dev && /^(iOS|iPadOS)/.test(R.dev.os || '')),
    })
    const ex = allExits()
    const split = ex && splitOf(ex)
    const dg = discreteGpu(R.gpu, R.gpuHi, R.wgpu, R.wgpuLo)
    return {
      v: 1,
      nat: nat ? nat.cc : null,
      natFrom: nat ? nat.from : null,
      cc: c.country || null,
      city: c.city || null,
      langs: R.langs || [],
      tz: R.tz || null,
      rf: rfp() || undefined,
      h12: Boolean(R.h12),
      os: R.osTxt || null,
      kind: d.kind || null,
      model: d.model || null,
      lt: R.laptop || undefined,
      browser: R.browser || null,
      screen: R.screen || null,
      gpu: dg || R.gpu || null,
      gi: dg ? R.gpu : undefined,
      gl: /or similar$/.test(R.gpuRaw || '') || undefined,
      gs: R.gpuSoft || undefined,
      org: orgName(c.asOrganization, c.asn),
      asn: c.asn ?? null,
      nt: split
        ? 'split'
        : R.tor === true
          ? 'tor'
          : c.asn == null
            ? null
            : netKind(c.asn, c.asOrganization),
      nx: split ? split.n : 0,
      dns: R.dnsCC || null,
      dark: Boolean(R.dark),
      ab: Boolean(R.adblock),
      jobs: jobsOf(),
      fp: R.fp || null,
      rand: Boolean(R.rand),
      app: inApp() || undefined,
      fz: Boolean(R.noise) || undefined,
      tb: R.traces?.blocked || undefined,
      hz: R.hz || null,
      cna: true,
      sh: R.shield || undefined,
      ln: R.lies ? R.lies.list.length + R.lies.frame.length || undefined : undefined,
      et: undefined,
      lost: R.traces?.lost?.length ? R.traces.lost : undefined,
      kept: R.traces && !R.traces.first ? R.traces.kept : undefined,
      hw: R.hwid || undefined,
      mc: R.v6mac || undefined,
      xs: undefined,
      psb: R.psb?.length ? R.psb : undefined,
      adp: R.adsp?.length ? R.adsp.length : undefined,
      cpu: navigator.hardwareConcurrency || null,
      multi: R.multi === true || undefined,
      fs: R.fontPx || null,
      rm: R.rm || undefined,
      hc: R.hc || undefined,
      bat: !R.battery
        ? undefined
        : R.battery.level === 1 && R.battery.charging && R.battery.chargingTime === 0
          ? 'ac'
          : (R.battery.charging ? 'c' : 'b') + Math.round(R.battery.level * 100),
      x: {
        split,
        fullOrg: [c.asn ? `AS${c.asn}` : '', c.asOrganization]
          .filter(Boolean)
          .join(' · '),
        dnsOrg: R.dnsOrg || '',
        fpHex: R.fpHex,
      },
    }
  }

  function tierOf(P) {
    if (P.kind === 'phone' || P.kind === 'tablet')
      return { lv: null, text: t('tr_phone') }
    const g = P.gpu || ''
    const hiG =
      Boolean(P.gi) ||
      /RTX\s?(20|30|40|50)\d0|RX\s?[679]\d{3}|Arc A7|Apple M\d+ (Pro|Max|Ultra)/i.test(g)
    const lowG =
      /UHD|HD Graphics|Iris|Radeon\(TM\) Graphics|Radeon Graphics|Vega \d+ Graphics|Radeon \d{3}M|Arc\(TM\) Graphics/i.test(
        g,
      )
    const big = Math.max(
      ...String(P.screen || '')
        .split('×')
        .map(Number)
        .filter(Boolean),
      0,
    )
    const score =
      (hiG ? 2 : lowG ? 0 : 1) +
      (big >= 3840 ? 1 : 0) +
      (P.hz >= 120 ? 1 : 0) +
      (P.cpu >= 16 ? 1 : 0)
    const lv = score >= 3 ? 'high' : score >= 2 ? 'mid' : 'low'
    const spec = list(
      [
        { 7680: '8K', 6016: '6K', 5120: '5K', 3840: '4K', 2560: '2K', 1920: '1080p' }[
          big
        ] || P.screen,
        P.hz >= 90 ? `${P.hz} Hz` : '',
        g,
        P.cpu ? tn('cores', P.cpu, { n: P.cpu }) : '',
      ].filter(Boolean),
    )
    return { lv, text: t(`tr_${lv}`, { spec }) + (P.multi ? t('tr_multi') : '') }
  }

  function whenOf(P) {
    if (!P.tz || P.rf) return t('wh_na')
    let h
    try {
      h =
        +new Intl.DateTimeFormat('en-US', {
          timeZone: P.tz,
          hour: 'numeric',
          hourCycle: 'h23',
        }).format(new Date()) % 24
    } catch {
      return t('wh_na')
    }
    const part =
      h < 5 ? 0 : h < 8 ? 1 : h < 11 ? 2 : h < 13 ? 3 : h < 18 ? 4 : h < 22 ? 5 : 6
    return t('wh_v', { part: t(`wh_${part}`), h, h12: h % 12 || 12 })
  }

  function formatCheckText(id, entry, ipc) {
    if (!entry) return t('c_na')
    const [, key, vars = {}] = entry
    const vv = Object.fromEntries(
      Object.entries(vars).map(([k, x]) => [
        k,
        k === 'cc' || k === 'cc2'
          ? country(x)
          : id === 'split'
            ? exitName(x)
            : id === 'conn' && k === 'a'
              ? t(`tos_${x}`)
              : x,
      ]),
    )
    if (id === 'tz' || id === 'lang' || id === 'dns' || id === 'syslang')
      vv.ipc = ipc ? country(ipc) : '?'
    if (id === 'syslang' && vars.from)
      vv.from = list(String(vars.from).split(',').map(rowName))
    if ((id === 'tamper' || id === 'fpb') && vars.list) {
      vv.list = list(
        String(vars.list)
          .split(',')
          .map((k) => t(k)),
      )
    }
    if (id === 'tz') {
      vv.A = zoneLabel(vars.za, vars.a, ipc)
      vv.B = zoneLabel(vars.zb, vars.b)
    }
    return t(key, vv)
  }

  function computeOsTips(res) {
    const R = state.R
    const os = R.dev?.os || ''
    const plat = /^Windows/.test(os)
      ? 'win'
      : /^macOS/.test(os)
        ? 'mac'
        : /^(iOS|iPadOS)/.test(os)
          ? 'ios'
          : /^Android/.test(os)
            ? 'and'
            : /Linux|Chrome OS/.test(os)
              ? 'linux'
              : ''
    const bn = R.br?.name || ''
    const brw =
      bn === 'Firefox'
        ? 'ff'
        : bn === 'Safari'
          ? 'sf'
          : /^(Chrome|Edge|Opera|Brave|Vivaldi|Yandex)$/.test(bn)
            ? 'cr'
            : ''
    const overrides = {
      tz: plat ? `tip_tz_${plat}` : '',
      lang:
        plat === 'ios' || plat === 'and'
          ? `tip_lang_${plat}`
          : brw
            ? `tip_lang_${brw}`
            : '',
      dns: plat && plat !== 'linux' ? `tip_dns_${plat}` : '',
      webrtc:
        plat === 'ios'
          ? 'tip_webrtc_ios'
          : plat === 'and'
            ? 'tip_webrtc_and'
            : plat
              ? 'tip_webrtc_desk'
              : '',
      fp: plat === 'ios' ? 'tip_fp_ios' : '',
    }
    if (res.tz?.[1] === 'c_tz_self') overrides.tz = 'tip_tz_self'
    if (res.tamper?.[2]?.list === 'tp_noise') overrides.tamper = 'tip_tamper_noise'
    const L = dict()
    const out = {}
    for (const id of [...CHECKS, ...PROTO]) {
      const k = overrides[id] && L[overrides[id]] ? overrides[id] : `tip_${id}`
      out[id] = (L[k] || ZH_CN[k] || '').split('\n').filter(Boolean)
    }
    return out
  }

  function computeBlanks(P, ck) {
    const X = P.x || {}
    const U = t('v_unknown')
    const out = {}
    const put = (k, text, from = BLANKS[k] || [], why = '', sensitive = false) => {
      out[k] = {
        text,
        from,
        why: why || (from.length ? t('from', { list: list(from.map(rowName)) }) : ''),
        sensitive,
      }
    }

    const nf = P.natFrom || []
    const own = P.nat && nf.length === 1 ? nf[0] : null
    put(
      'nat',
      P.nat
        ? t(
            own === 'tz'
              ? 'pt_nat_clock'
              : own === 'langs'
                ? 'pt_nat_soft'
                : 'pt_nat_sure',
            {
              c: `${flagEmoji(P.nat)} ${country(P.nat)}`.trim(),
            },
          )
        : t('pt_nat_na'),
      P.natFrom || BLANKS.nat,
      own === 'tz' ? t('pt_nat_clock_why') : own === 'langs' ? t('pt_nat_soft_why') : '',
    )
    put(
      'city',
      P.cc
        ? `${flagEmoji(P.cc)} ${[...place(P.city), country(P.cc)].join(citySep())}`.trim()
        : U,
      BLANKS.city,
      P.cc ? t('ex_geo_why') : '',
      true,
    )
    put(
      'lang',
      P.langs.length ? languageName(P.langs[0]) : U,
      BLANKS.lang,
      P.langs.map(languageName).join(', '),
    )
    put('tz', P.rf ? t('pt_tz_rfp') : P.tz ? tzLabel(P.tz) : U, BLANKS.tz, P.tz || '')
    put('clock', t(P.h12 ? 'ck_12' : 'ck_24'), BLANKS.clock, t('hour_why'))
    put(
      'device',
      !P.os
        ? t('dv_unknown')
        : (P.kind === 'phone' || P.kind === 'tablet' || P.kind === 'mac') && P.model
          ? t('dv_model', { model: P.model, os: P.os })
          : t(P.lt ? 'dv_laptop' : `dv_${P.kind || 'pc'}`, { os: P.os }),
    )
    put('browser', P.browser || U)
    put('screen', P.screen ? `${P.screen}${P.hz ? ` · ${P.hz} Hz` : ''}` : U)
    put(
      'gpu',
      P.gs
        ? t('gpu_soft')
        : P.rf && !P.gpu
          ? t('gpu_rfp')
          : !P.gpu && /^Brave\b/.test(P.browser || '')
            ? t('gpu_brave')
            : P.gl && P.gpu
              ? t('gpu_like', { g: P.gpu })
              : P.gi
                ? t('gpu_dual', { d: P.gpu, i: P.gi })
                : P.gpu || t('gpu_unknown'),
      BLANKS.gpu,
      P.gl ? t('gpu_like_why') : '',
    )
    put('isp', P.org || U, BLANKS.isp, X.fullOrg || '', true)
    put(
      'dns',
      P.dns ? `${flagEmoji(P.dns)} ${country(P.dns)}`.trim() : t('dns_na'),
      BLANKS.dns,
      X.dnsOrg || '',
      true,
    )
    const sp = X.split
    put(
      'nettype',
      P.nt === 'split' ? t('nt_split', { n: P.nx }) : P.nt ? t(`nt_${P.nt}`) : U,
      BLANKS.nettype,
      sp ? `${exitName(sp.a)}: ${sp.ipA}\n${exitName(sp.b)}: ${sp.ipB}` : '',
    )
    put('age', t('age_v'), [], t('age_why'))
    put(
      'theme',
      P.app
        ? t('pt_app', {
            m: t(P.dark ? 'pt_dark' : 'pt_light'),
            app: P.app === 'wv' ? t('pt_app_any') : P.app,
          })
        : t(P.dark ? 'pt_dark' : 'pt_light'),
    )
    put('adblock', t(P.ab ? 'pt_ab' : 'pt_noab'))
    put(
      'shield',
      P.sh
        ? tn(`pt_sh_${P.sh.replace(/^sh_/, '')}`, P.ln || 0, { n: P.ln || 0 })
        : t('pt_sh_none'),
    )
    const ua = String(P.os || '').split(' ')[0] || '?'
    put(
      'conn',
      P.cna
        ? t('cn_na')
        : P.mitm
          ? t('cn_mitm')
          : P.cos
            ? t('cn_os', { os: t(`tos_${P.tos}`), ua })
            : P.cloud
              ? t('cn_cloud')
              : P.tun && P.tun !== 'pppoe'
                ? P.tun === 'other'
                  ? t('cn_tun2', { m: P.mtu })
                  : t('cn_tun', {
                      t: { wireguard: 'WireGuard', openvpn: 'OpenVPN', ipsec: 'IPsec' }[
                        P.tun
                      ],
                      m: P.mtu,
                    })
                : P.tos || P.mtu
                  ? t('cn_self', { ua })
                  : t('cn_na'),
    )
    put(
      'wow',
      P.nt === 'tor'
        ? t('pt_wow_tor')
        : P.mc
          ? t('pt_wow_mac', { mac: P.mc })
          : P.mitm
            ? t('pt_wow_mitm')
            : P.cos
              ? t('pt_wow_os', { os: t(`tos_${P.tos}`), ua })
              : P.et && (P.lost || []).includes('ls')
                ? t('pt_wow_etag')
                : P.ln >= 3
                  ? tn('pt_wow_lies', P.ln, { n: P.ln })
                  : P.adp
                    ? tn('pt_wow_adsp', P.adp, { n: P.adp })
                    : t('pt_wow_none'),
      BLANKS.wow,
    )
    put(
      'job',
      P.jobs.length ? list(P.jobs.map(([k]) => t(`jb_${k}`))) : t('jb_none'),
      BLANKS.job,
      P.jobs.length ? t('from', { list: P.jobs.map(([, f]) => f).join(', ') }) : '',
    )

    // Conclusions
    if (ck) {
      const { away, spots, strong, one } = giveaways(ck, P)
      const ipc = P.cc && country(P.cc)
      const each =
        strong && ipc && spots.length && !one
          ? list(spots.map(([k, c]) => t(`gs_p_${k}`, { c: country(c) })))
          : null
      const home = one
        ? country(one)
        : !spots.length && P.nat && P.nat !== P.cc
          ? country(P.nat)
          : !spots.length && P.dns && P.dns !== P.cc
            ? country(P.dns)
            : null
      put(
        'read',
        P.nt === 'tor'
          ? t('rd_tor')
          : each
            ? t(P.nt === 'dc' || P.nt === 'split' ? 'rd_off_each' : 'rd_proxy_each', {
                ipc,
                list: each,
              })
            : strong && ipc && home
              ? t(P.nt === 'dc' || P.nt === 'split' ? 'rd_off' : 'rd_proxy', {
                  ipc,
                  home,
                  list: list(away.map((k) => t(`gs_i_${k}`))),
                })
              : P.nt === 'split'
                ? t('rd_split')
                : P.nt === 'dc'
                  ? t('rd_dc')
                  : P.nt === 'vpn'
                    ? t('rd_vpn')
                    : away.length && ipc && home
                      ? t('rd_abroad', { ipc, home })
                      : ipc
                        ? t('rd_home', { ipc })
                        : t('rd_none'),
      )
    }
    put('rig', t(rigOf(P)))
    const kept = (P.kept || []).filter((k) => k !== 'ls')
    put(
      'track',
      P.rand
        ? t('tk_rand')
        : P.fz
          ? t('tk_site')
          : P.et
            ? t('tk_etag')
            : (P.lost || []).includes('ls') && kept.length
              ? t('tk_revive', { list: list(kept.map((k) => t(`tr_${k}`))) })
              : P.hw
                ? t('tk_hw', { id: `${P.hw.slice(0, 4)}·${P.hw.slice(4, 8)}` })
                : t('tk_same'),
      BLANKS.track,
    )
    put('cross', t('xs_story_na'), BLANKS.cross)
    put(
      'adapi',
      P.psb ? t('pt_ad_v', { list: list(P.psb) }) : t('pt_ad_none'),
      BLANKS.adapi,
    )
    const tier = tierOf(P)
    put('tier', tier.text)
    const b = freshOf(P)
    put(
      'fresh',
      b == null ? t('fr_na') : b === 0 ? t('fr_new') : tn('fr_old', b, { n: b }),
      BLANKS.fresh,
      P.browser || '',
    )
    put('when', whenOf(P))
    put(
      'power',
      !P.bat
        ? t('pw_na')
        : P.bat === 'ac'
          ? t('pw_ac')
          : t(P.bat[0] === 'c' ? 'pw_chg' : 'pw_bat', { p: P.bat.slice(1) }),
    )
    const pf = [
      P.fs && P.fs !== 16 && t('pf_font', { n: P.fs }),
      P.rm && t('pf_motion'),
      P.hc && t('pf_contrast'),
    ].filter(Boolean)
    put(
      'prefs',
      P.fs == null && P.rm == null ? t('pf_na') : pf.length ? list(pf) : t('pf_none'),
    )
    put('stand', t('st_off'))

    return { blanks: out, tier }
  }

  function computeLabels(P, ck, tier) {
    const lv = (id) => ck?.[id]?.[0]
    const jobs = (P.jobs || []).map(([k]) => k)
    const pc = P.kind === 'pc' || P.kind === 'mac'
    const g = P.gpu || ''
    const hiG =
      Boolean(P.gi) ||
      /RTX\s?(20|30|40|50)\d0|RX\s?[679]\d{3}|Arc A7|Apple M\d+ (Pro|Max|Ultra)/i.test(g)
    let hour = null
    try {
      if (P.tz && !P.rf) {
        hour =
          +new Intl.DateTimeFormat('en-US', {
            timeZone: P.tz,
            hour: 'numeric',
            hourCycle: 'h23',
          }).format(new Date()) % 24
      }
    } catch {
      hour = null
    }
    const proxy =
      lv('tz') === 'bad' || lv('dns') === 'bad' || P.nt === 'dc' || P.nt === 'split'
    const found = [
      [
        tier.lv === 'high' || /Apple M\d+ (Pro|Max|Ultra)/i.test(g),
        'lb_rich',
        ['gpu', 'screen', 'cpu'],
      ],
      [pc && hiG && P.hz >= 120, 'lb_game', ['gpu', 'hz']],
      [jobs.includes('dev'), 'lb_dev', ['fonts']],
      [jobs.includes('design'), 'lb_design', ['fonts']],
      [jobs.includes('crypto'), 'lb_crypto', ['ext']],
      [proxy, 'lb_proxy', ['isp', 'dns', 'tz', 'ex_cn']],
      [!proxy && lv('lang') === 'warn', 'lb_abroad', ['langs', 'geo']],
      [/^(macOS|iOS|iPadOS)/.test(P.os || ''), 'lb_apple', ['os']],
      [Boolean(P.multi), 'lb_multi', ['screens']],
      [hour != null && hour < 5, 'lb_night', ['tz']],
      [Boolean(P.tun && P.tun !== 'pppoe'), 'lb_tunnel', ['tcpfp']],
      [Boolean(P.et), 'lb_back', ['etag']],
    ]
      .filter(([on]) => on)
      .slice(0, 5)
    found.push([
      true,
      P.rand || P.fz || P.rf || P.tb || /^sh_(brave|rfp|fpp|atfp|ext)$/.test(P.sh || '')
        ? 'lb_priv_hi'
        : P.ab
          ? 'lb_priv_mid'
          : 'lb_priv_lo',
      ['rand', 'adblock', 'traces'],
    ])
    return found.map(([, key, from]) => ({
      key,
      label: t(key),
      why: t('from', { list: list(from.map(rowName)) }),
    }))
  }

  function computeTargetChecklist(P, ck) {
    const c = state.R.srv?.cf || {}
    const T = state.targetCC || c.country || ''
    if (!T || !ck) return null
    const name = country(T)
    const wr = ck.webrtc?.[0]
    const pub = isPublicDns(state.R.dnsOrg || '')
    const items = [
      ['ip', c.country ? c.country === T : null],
      ['tz', state.R.tz ? tzCC(state.R.tz) === T : null],
      ['lang', state.R.langs?.length ? langCC(state.R.langs[0]) === T : null],
      ['dns', pub ? true : state.R.dnsCC ? state.R.dnsCC === T : null],
      ['rtc', wr ? wr !== 'bad' : null],
    ].map(([id, ok]) => ({
      id,
      ok,
      label:
        id === 'dns'
          ? pub
            ? t('tg_dns_public')
            : !state.R.dnsCC
              ? t('tg_dns_na')
              : t('tg_dns', { c: country(state.R.dnsCC) })
          : t(`tg_${id}`, { c: name }),
      fix: ok === false ? t(`tg_${id}_fix`, { c: name }) : '',
    }))
    const left = items.filter((i) => i.ok === false).length
    return {
      targetCC: T,
      targetName: name,
      items,
      left,
      summary: left ? t('tg_left', { n: left, c: name }) : t('tg_all', { c: name }),
    }
  }

  function computeOpenRtb() {
    const R = state.R
    const c = R.srv?.cf || {}
    const d = R.dev || {}
    const snap = getSnapshot()
    return {
      site: {
        domain: snap?.profile?.name || 'raccoon-companion',
        page: 'chrome://raccoon',
      },
      device: {
        ua: navigator.userAgent,
        ip: R.srv?.ip || undefined,
        lang: (R.langs || [])[0],
        languages: R.langs || [],
        tz: R.tz,
        w: screen.width,
        h: screen.height,
        dpr: window.devicePixelRatio || 1,
        devicetype: { phone: 4, tablet: 5, pc: 2 }[d.kind] || 2,
        os: d.os,
        osv: d.osv,
        js: 1,
        dnt: navigator.doNotTrack === '1' ? 1 : 0,
        geo: c.country
          ? {
              country: c.country,
              city: c.city || undefined,
              lat: c.latitude != null ? +c.latitude : undefined,
              lon: c.longitude != null ? +c.longitude : undefined,
              type: 2,
            }
          : undefined,
      },
      user: { ext: { consent: 'none' } },
    }
  }

  function recordReturnVisit(P, writeStorage) {
    let last = null
    try {
      last = JSON.parse(store.get(STORAGE_KEYS.last) || 'null')
    } catch {
      last = null
    }
    const where = cityName(P.city) || (P.cc ? country(P.cc) : '')
    const parts = state.R.fpParts || {}
    if (writeStorage) {
      store.set(
        STORAGE_KEYS.last,
        JSON.stringify({
          at: Date.now(),
          fp: P.rand ? null : P.fp,
          where,
          br: state.R.browser || '',
          parts,
        }),
      )
    }
    if (P.rand) {
      return { text: t('rv_rand'), stability: null, canForget: true }
    }
    const other =
      state.R.traces && !state.R.traces.first
        ? state.R.traces.kept.filter((k) => k !== 'ls')
        : []
    if ((!last || !last.at) && other.length) {
      return {
        text: t('rv_revived', { list: list(other.map((k) => t(`tr_${k}`))) }),
        stability: null,
        canForget: true,
      }
    }
    if (!last || !last.at) {
      return { text: t('rv_first'), stability: null, canForget: true }
    }
    const said = t(last.fp === P.fp ? 'rv_same' : 'rv_diff', {
      ago: ago(last.at),
      where: last.where || '?',
    })
    let stability = null
    if (last.parts && Object.keys(parts).length) {
      const keys = Object.keys(parts)
      const rows = keys.map((k) => ({
        key: k,
        label: rowName(k),
        same: last.parts[k] === parts[k],
      }))
      const same = rows.filter((r) => r.same).length
      stability = {
        summary: `${t('stab_h')} · ${t('stab_same', { a: same, b: keys.length })}`,
        rows,
      }
    }
    if (last.fp === P.fp || !last.parts) {
      return { text: said, stability, canForget: true }
    }
    const moved = Object.keys(parts).filter((k) => last.parts[k] !== parts[k])
    const why =
      last.br && state.R.browser && last.br !== state.R.browser
        ? t('rv_why_br', { a: last.br, b: state.R.browser })
        : moved.length
          ? t('rv_why', { list: list(moved.map(rowName)) })
          : ''
    return {
      text: said + (why ? (/^(zh|ja)/.test(state.lang) ? '' : ' ') + why : ''),
      stability,
      canForget: true,
    }
  }

  function recordCompareAndHistory(res, writeStorage) {
    const isBad = (l) => l === 'bad' || l === 'warn'
    const lvl = Object.fromEntries(CHECKS.map((id) => [id, res[id]?.[0] || null]))
    const nAll = COUNTED.filter((id) => isBad(lvl[id])).length
    let prev = null
    try {
      prev = JSON.parse(store.get(STORAGE_KEYS.prev) || 'null')
    } catch {
      prev = null
    }
    if (writeStorage) {
      store.set(STORAGE_KEYS.prev, JSON.stringify({ at: Date.now(), n: nAll, ck: lvl }))
    }
    if (prev?.ck) {
      const fixed = COUNTED.filter((id) => isBad(prev.ck[id]) && lvl[id] === 'ok')
      const worse = COUNTED.filter((id) => prev.ck[id] === 'ok' && isBad(lvl[id]))
      const lines = [
        t(prev.n === nAll ? 'cmp_same' : 'cmp_v', {
          ago: ago(prev.at),
          a: prev.n,
          b: nAll,
        }),
      ]
      if (fixed.length)
        lines.push(t('cmp_fixed', { list: list(fixed.map((id) => t(`c_${id}`))) }))
      if (worse.length)
        lines.push(t('cmp_new', { list: list(worse.map((id) => t(`c_${id}`))) }))
      state.compare = {
        badgeText: t(nAll < prev.n ? 'cmp_down' : nAll > prev.n ? 'cmp_up' : 'cmp_eq', {
          d: Math.abs(nAll - prev.n),
        }),
        title: lines.join(/^(zh|ja)/.test(state.lang) ? '' : ' '),
        tone: nAll < prev.n ? 'ok' : nAll > prev.n ? 'bad' : 'neutral',
      }
    } else {
      state.compare = null
    }

    let hist
    try {
      hist = JSON.parse(store.get(STORAGE_KEYS.hist) || '[]')
    } catch {
      hist = []
    }
    const nScene = CHECKS.filter(
      (id) => counted(id) && res[id] && isBad(res[id][0]),
    ).length
    if (writeStorage) {
      hist = [...(Array.isArray(hist) ? hist : []), { at: Date.now(), n: nScene }].slice(
        -10,
      )
      store.set(STORAGE_KEYS.hist, JSON.stringify(hist))
    }
    state.history = Array.isArray(hist) ? hist : []
  }

  function recomputeDerived(persistRun = false) {
    const R = state.R
    const c = R.srv?.cf || {}
    const tr = R.tr || {}

    const res = checks({
      tz: R.tz,
      rfp: rfp(),
      tzOff: R.tzOff == null ? null : offTxt(R.tzOff),
      tzAlt: R.tzAlt == null ? null : offTxt(R.tzAlt),
      ipTzOff: c.timezone ? offTxt(tzOffset(c.timezone)) : null,
      ipTz: c.timezone || null,
      ipcc: c.country,
      langs: R.langs,
      dnsCC: R.dnsCC,
      dns2CC: R.dns2CC,
      dnsRot: R.dnsRot,
      dnsOrg: R.dnsOrg || '',
      exits: allExits(),
      rtc: R.rtc,
      ip: R.srv?.ip,
      asn: c.asn,
      org: orgName(c.asOrganization, c.asn),
      uaOS: R.dev?.os,
      real: Boolean(R.dev),
      hintOS: R.hi?.platform,
      gpuOS: gpuOS(R.gpuRaw),
      rand: R.rand,
      noise: R.noise,
      webdriver: R.webdriver,
      agent: ACT.state,
      auto: R.auto,
      rttB: null,
      coarse: false,
      rttCf: c.clientTcpRtt || null,
      sys: sysOf(),
      tamper: R.dev ? tampered() : null,
      fpb: fpbTraces(),
      via: null,
      conn: null,
      brName: R.br?.name,
    })
    if (res.dc === null && R.srv && !c.asn) res.dc = ['info', 'c_na', {}]

    // Only pass warp/gateway into protocols() to avoid false MITM warnings from host TLS stack.
    Object.assign(
      res,
      protocols({
        http: null,
        rtc: R.rtc,
        br: R.br,
        sni: null,
        kex: null,
        warp: tr.warp,
        gateway: tr.gateway,
        ios: Number((/^(iOS|iPadOS) (\d+)/.exec(R.dev?.os || '') || [])[2]) || 0,
      }),
    )

    for (const id of [...CHECKS, ...PROTO]) {
      if (!res[id]) res[id] = ['info', 'c_na', {}]
    }

    const formattedChecks = {}
    let bad = 0
    let warn = 0
    for (const id of [...CHECKS, ...PROTO]) {
      const entry = res[id]
      const lv = entry[0]
      const isCounted = CHECKS.includes(id) ? counted(id) : false
      if (isCounted) {
        if (lv === 'bad') bad++
        if (lv === 'warn') warn++
      }
      formattedChecks[id] = {
        id,
        level: lv,
        counted: isCounted,
        raw: entry,
        name: t(`c_${id}`),
        text: formatCheckText(id, entry, c.country),
      }
    }

    const P = buildPortrait()
    const { blanks, tier } = computeBlanks(P, res)
    const gr = grade(
      res,
      CHECKS.filter((id) => res[id] && counted(id)),
    )
    const totalBadWarn = bad + warn
    const tips = computeOsTips(res)
    const topTodo = CHECKS.filter(
      (id) => counted(id) && (res[id]?.[0] === 'bad' || res[id]?.[0] === 'warn'),
    )
      .sort(
        (a, b) =>
          (res[a][0] === 'bad' ? 0 : 1) - (res[b][0] === 'bad' ? 0 : 1) ||
          (WEIGHT[b] || 0) - (WEIGHT[a] || 0),
      )
      .slice(0, 3)
      .map((id) => ({
        id,
        level: res[id][0],
        name: t(`c_${id}`),
        step: (tips[id] || [])[0] || '',
      }))

    state.portrait = P
    state.checks = formattedChecks
    state.R.ck = res
    state.blanks = blanks
    state.grade = gr
    state.verdict = {
      count: totalBadWarn,
      bad,
      warn,
      tone: bad ? 'bad' : warn ? 'warn' : 'ok',
      headline: totalBadWarn
        ? tn('v_found', totalBadWarn, { n: totalBadWarn })
        : t('v_clean'),
      desc: t(totalBadWarn ? 'v_found_d' : 'v_clean_d'),
    }
    state.labels = computeLabels(P, res, tier)
    state.osTips = tips
    state.todo = topTodo
    state.targetChecklist = computeTargetChecklist(P, res)
    state.fpSvg = P.rand || !P.x?.fpHex ? '' : buildFpArtSvg(P.x.fpHex)
    state.openRtb = computeOpenRtb()

    if (persistRun) {
      state.returnVisit = recordReturnVisit(P, true)
      recordCompareAndHistory(res, true)
    } else if (state.returnVisit == null && state.completed) {
      state.returnVisit = recordReturnVisit(P, false)
    }
  }

  async function run() {
    attachAgentListeners()
    const myGen = ++state.gen
    state.running = true
    state.completed = false
    state.hasStarted = true
    state.doneIds = new Set()
    state.unsupIds = new Set()
    state.rows = {}
    state.blanks = {}
    state.R = { t0: performance.now() }
    state.networkNotice = null
    emitNow()

    // Synchronous baseline sniffers
    runReferrer()
    runLocale()
    runPrefs()
    runEngine()
    const glInfo = runGpu()
    runVirt()
    runFonts()
    seedInteractiveRows()

    // Async parallel probes (local + Rust proxy-aware network probe)
    const netPromise = runNetworkProbe(myGen)
    const tasks = [
      netPromise,
      guard(
        ['os', 'browser', 'arch', 'form', 'screen', 'cpu', 'mem', 'touch', 'conn'],
        runHardware,
      ),
      guard('webrtc', runWebRtc),
      guard('kbd', runKeyboard),
      guard('voices', runVoices),
      guard('battery', runBattery),
      guard('media', runMedia),
      guard('audiohw', runAudioHw),
      guard('bio', runBiometric),
      guard('bt', runBluetooth),
      guard('devs', runDevices),
      guard('storage', runStorage),
      guard('psb', runSandbox),
      guard('adblock', () => runAdblock(netPromise)),
      guard('ext', runExtensions),
      guard(['canvas', 'audio', 'fontfp', 'rand', 'fpid'], () => runPrints(glInfo)),
      guard(['webgpu', 'gpulim'], runWebGpu),
      guard('hz', runRefresh),
      guard('wasm', runWasmFeatures),
      guard('engver', runEngineVer),
      guard('mathfp', runMathPrint),
      guard('emoji', runEmoji),
      guard('hwdec', runHwDec),
      guard('heap', runHeap),
      guard('sysui', runSysUi),
      guard('worker', runWorkerNav),
      guard('screens', runScreens),
      guard('codecs', runCodecs),
      guard('drm', runDrm),
      guard('perms', runPerms),
      guard('traces', runTraces),
      guard('apis', runApis),
      guard('ai', runBuiltinAi),
      guard('xr', runXr),
      guard('lies', runLies),
      guard('domrect', runDomRect),
      guard('svgrect', runSvgRect),
      guard('textm', runTextMetrics),
      guard('glimg', runGlImage),
      guard('rtccodecs', runRtcCodecs),
      guard('recmime', runRecMime),
      guard('keys', runEngineKeys),
      guard('timer', runTimerRes),
      guard('callstack', runStackDepth),
      guard('icu', runIcu),
      guard('scrollbar', runScrollbar),
      guard('cssv', runCssLevel),
      guard('smooth', runSmoothing),
    ]

    await Promise.all(tasks)
    if (state.gen !== myGen) return

    // Post-collection derived sniffers
    runShield()
    runAdsp()
    if (typeof state.R.gpuRaw === 'string' && !state.R.gpuStandIn) {
      if (state.R.lies && (state.R.lies.list.length || state.R.lies.frame.length)) {
        setRowNote('gpu', t('gpu_note_lie'), t('gpu_note_lie_short'), true)
      } else {
        setRowNote('gpu', t('gpu_note'), t('gpu_note_short'), false)
      }
    }
    runV6Mac()
    await guard('hwid', runHwid)
    guard('model', runDeviceModel)

    for (const item of SNIFFERS) {
      if (!state.doneIds.has(item.id)) setNa(item.id)
    }

    state.running = false
    state.completed = true
    recomputeDerived(true)
    emitNow()
  }

  function setLang(lang) {
    const next = lang === 'en' ? 'en' : 'zh-CN'
    if (next === state.lang) return
    state.lang = next
    store.set(STORAGE_KEYS.lang, next)
    if (state.hasStarted && !state.running) {
      // Re-run quickly so every localized row string updates cleanly.
      void run()
    } else {
      emitNow()
    }
  }

  function setScene(nextScene) {
    const sc = nextScene === 'priv' ? 'priv' : 'all'
    if (sc === state.scene) return
    state.scene = sc
    store.set(STORAGE_KEYS.scene, sc)
    if (state.completed) recomputeDerived(false)
    emitNow()
  }

  function toggleMask() {
    state.masked = !state.masked
    store.set(STORAGE_KEYS.mask, state.masked ? '1' : '0')
    emitNow()
  }

  function setTargetCC(cc) {
    state.targetCC = String(cc || '')
      .trim()
      .toUpperCase()
    store.set(STORAGE_KEYS.target, state.targetCC)
    if (state.completed && state.portrait && state.R.ck) {
      state.targetChecklist = computeTargetChecklist(state.portrait, state.R.ck)
    }
    emitNow()
  }

  function setSearchQuery(q) {
    state.searchQuery = String(q || '')
    emitNow()
  }

  async function forgetHistory() {
    await runOnStores((s) => s.del())
    store.remove(STORAGE_KEYS.last)
    store.remove(STORAGE_KEYS.prev)
    store.remove(STORAGE_KEYS.hist)
    state.history = []
    state.compare = null
    state.returnVisit = { text: t('rv_forgot'), stability: null, canForget: false }
    emitNow()
  }

  function getCountryOptions() {
    let enNames = null
    try {
      enNames = new Intl.DisplayNames(['en'], { type: 'region' })
    } catch {
      enNames = null
    }
    const ccs = [...new Set(Object.values(TZ_CC))]
      .filter((cc) => cc !== 'UN')
      .map((cc) => [cc, country(cc)])
      .filter(([cc, n]) => n && n !== cc)
      .sort((a, b) => {
        try {
          return a[1].localeCompare(b[1], state.lang)
        } catch {
          return a[1] < b[1] ? -1 : 1
        }
      })
    return [
      { cc: '', name: t('tg_auto'), search: t('tg_auto').toLowerCase() },
      ...ccs.map(([cc, name]) => ({
        cc,
        name,
        flag: flagEmoji(cc),
        search: `${name} ${enNames?.of(cc) || ''} ${cc}`.toLowerCase(),
      })),
    ]
  }

  function getStoryParagraphs() {
    const tpl = t('story')
    return tpl.split('\n').map((line) => {
      const tokens = []
      const re = /\{([a-z]+)\}/g
      let idx = 0
      let match
      while ((match = re.exec(line)) !== null) {
        if (match.index > idx) {
          tokens.push({ type: 'text', text: line.slice(idx, match.index) })
        }
        const key = match[1]
        tokens.push({
          type: 'blank',
          key,
          data: state.blanks[key] || null,
        })
        idx = match.index + match[0].length
      }
      if (idx < line.length) tokens.push({ type: 'text', text: line.slice(idx) })
      return tokens
    })
  }

  function asText() {
    const colon = /^(zh|ja)/.test(state.lang) ? '：' : ': '
    const paragraphs = getStoryParagraphs()
      .map((tokens) =>
        tokens
          .map((tok) => {
            if (tok.type === 'text') return tok.text
            if (tok.key === 'city' || tok.key === 'isp') return t('masked')
            return tok.data?.text || '…'
          })
          .join('')
          .trim(),
      )
      .filter(Boolean)
    const mark = { ok: '✓', warn: '!', bad: '✗', info: '·' }
    const formatRows = (ids) =>
      ids
        .filter((id) => state.checks[id])
        .map((id) => {
          const item = state.checks[id]
          const raw = item.raw
          const maskedRaw = raw
            ? [
                raw[0],
                raw[1],
                Object.fromEntries(
                  Object.entries(raw[2] || {}).map(([k, v]) => [
                    k,
                    k === 'ip' ? maskIp(v) : k === 'org' ? t('masked') : v,
                  ]),
                ),
              ]
            : raw
          const txt = formatCheckText(id, maskedRaw, state.R.srv?.cf?.country)
          return `${mark[item.level] || '·'} ${item.name}${colon}${txt}`
        })
    const gr = state.grade ? t('grade_v', { g: state.grade.grade }) : ''
    const head = `${state.verdict?.headline || ''}${gr ? ` · ${gr}` : ''}`
    return [
      `${t('card_me')} · Raccoon Companion`,
      '',
      paragraphs.join('\n\n'),
      '',
      head,
      ...formatRows(CHECKS),
      '',
      t('h_proto'),
      ...formatRows(PROTO),
    ].join('\n')
  }

  function exportData() {
    const readings = SNIFFERS.map((s) => ({
      id: s.id,
      name: t(`s_${s.id}`),
      method: s.m,
      value: state.rows[s.id]?.text || '',
    }))
    const checkList = [...CHECKS, ...PROTO].map((id) => ({
      id,
      name: t(`c_${id}`),
      level: state.checks[id]?.level || 'info',
      verdict: state.checks[id]?.text || '',
    }))
    const portraitText = getStoryParagraphs()
      .map((tokens) =>
        tokens
          .map((tok) => (tok.type === 'text' ? tok.text : tok.data?.text || '…'))
          .join('')
          .trim(),
      )
      .filter(Boolean)
      .join('\n\n')
    return {
      source: 'Raccoon Companion (who-are-you)',
      when: new Date().toISOString(),
      profile: getSnapshot()?.profile?.name || null,
      portrait: portraitText,
      grade: state.grade ? t('grade_v', { g: state.grade.grade }) : null,
      score: state.grade?.score ?? null,
      fingerprint: state.portrait?.rand ? t('fp_rand') : state.portrait?.fp || null,
      readings,
      checks: checkList,
    }
  }

  function getFaqDocs() {
    return dict().docs || ZH_CN.docs || []
  }

  return {
    state,
    t,
    tn,
    subscribe,
    run,
    runTrackers,
    runLocalFonts,
    runExifFile,
    runGamepad,
    runGeoloc,
    runSensors,
    evaluateTyping,
    setLang,
    setScene,
    toggleMask,
    setTargetCC,
    setSearchQuery,
    forgetHistory,
    getCountryOptions,
    getStoryParagraphs,
    getFaqDocs,
    asText,
    exportData,
    detachAgentListeners,
    GROUPS,
    COLUMNS,
    SNIFFERS,
    CHECKS,
    PROTO,
  }
}
