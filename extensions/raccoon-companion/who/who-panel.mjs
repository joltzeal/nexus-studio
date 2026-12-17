// Raccoon Companion Who-Are-You UI Renderer (ShardX UI Kit — High-Contrast Highlight Edition)
// Renders full-page (2-column) and sidepanel (compact stack) views for the Who-Are-You controller.
// Uses native <details>/<summary> disclosures (no headings inside <summary>) and accessible controls.

const SVG_NS = 'http://www.w3.org/2000/svg'
const TYPING_PHRASE = 'the quick brown fox jumps over the lazy dog'

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function svgIcon(paths, size = 14, viewBox = '0 0 16 16') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
  }
  return svg
}

function buildFpArtSvgElement(hexSvgMarkup) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 64 64')
  svg.setAttribute('class', 'rc-who-fp-art')
  svg.setAttribute('aria-hidden', 'true')
  if (hexSvgMarkup) {
    // Markup is deterministically generated from SHA-256 hex inside buildFpArtSvg().
    svg.innerHTML = hexSvgMarkup
  }
  return svg
}

function buildHistorySparkline(history, controller) {
  const W = 120
  const H = 26
  const top = Math.max(1, ...history.map((x) => x.n))
  const xOf = (i) => ((i * W) / (history.length - 1)).toFixed(1)
  const yOf = (v) => (H - 3 - (v / top) * (H - 6)).toFixed(1)
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
  svg.setAttribute('class', 'rc-who-sparkline')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', controller.t('runs_v', { n: history.length }))

  const poly = document.createElementNS(SVG_NS, 'polyline')
  poly.setAttribute('points', history.map((p, i) => `${xOf(i)},${yOf(p.n)}`).join(' '))
  svg.appendChild(poly)

  history.forEach((p, i) => {
    const c = document.createElementNS(SVG_NS, 'circle')
    c.setAttribute('cx', xOf(i))
    c.setAttribute('cy', yOf(p.n))
    c.setAttribute('r', '2.5')
    const title = document.createElementNS(SVG_NS, 'title')
    title.textContent = `${p.n} · ${new Date(p.at).toLocaleTimeString()}`
    c.appendChild(title)
    svg.appendChild(c)
  })
  return svg
}

function openModalDialog(modalRoot, titleText, buildContent) {
  if (!modalRoot) return () => {}
  modalRoot.textContent = ''
  const backdrop = el('div', 'rc-modal-backdrop')
  const dialog = el('div', 'rc-modal rc-who-modal')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')

  const head = el('div', 'rc-who-modal-head')
  head.appendChild(el('h3', 'rc-modal-title', titleText))
  const closeBtn = el('button', 'rc-icon-btn')
  closeBtn.type = 'button'
  closeBtn.setAttribute('aria-label', '关闭')
  closeBtn.appendChild(svgIcon(['M4 4l8 8', 'M12 4l-8 8'], 14))
  head.appendChild(closeBtn)

  const body = el('div', 'rc-who-modal-body')
  const close = () => {
    modalRoot.textContent = ''
    document.removeEventListener('keydown', onKey)
  }
  const onKey = (e) => {
    if (e.key === 'Escape') close()
  }
  closeBtn.addEventListener('click', close)
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close()
  })
  document.addEventListener('keydown', onKey)

  buildContent(body, close)
  dialog.append(head, body)
  backdrop.appendChild(dialog)
  modalRoot.appendChild(backdrop)
  return close
}

export function mountWhoPanel(container, controller, options = {}) {
  const mode = options.mode === 'sidepanel' ? 'sidepanel' : 'page'
  const onCopy = typeof options.onCopy === 'function' ? options.onCopy : async () => {}
  const onToast = typeof options.onToast === 'function' ? options.onToast : () => {}
  const modalRoot = options.modalRoot || document.getElementById('modal-root')

  const openGroups = new Set(
    mode === 'page' ? controller.GROUPS.map(([k]) => k) : ['net', 'exit', 'fp'],
  )
  const openTips = new Set()
  const openMeta = { stab: false, adp: false }
  let snifferFilter = 'all' // 'all' | 'active' | 'interactive' | 'flagged'
  let targetQuery = ''
  let targetMenuOpen = false
  let highlightedIds = new Set()

  // Hidden reusable file input for EXIF check
  const exifInput = document.createElement('input')
  exifInput.type = 'file'
  exifInput.accept = 'image/jpeg,image/jpg'
  exifInput.hidden = true
  exifInput.addEventListener('change', () => {
    const file = exifInput.files?.[0]
    exifInput.value = ''
    if (file) void controller.runExifFile(file)
  })

  function openTypingModal() {
    openModalDialog(modalRoot, controller.t('s_typing'), (body) => {
      body.appendChild(el('p', 'rc-who-muted', controller.t('tp_lead')))
      const phrase = el('p', 'rc-who-typing-phrase', TYPING_PHRASE)
      phrase.lang = 'en'
      body.appendChild(phrase)

      const inp = el('input', 'rc-input mono')
      inp.type = 'text'
      inp.autocomplete = 'off'
      inp.spellcheck = false
      inp.placeholder = TYPING_PHRASE
      body.appendChild(inp)

      const out = el('p', 'rc-who-typing-out')
      out.setAttribute('aria-live', 'polite')
      body.appendChild(out)
      body.appendChild(el('p', 'rc-who-muted', controller.t('tp_saved')))

      const againBtn = el('button', 'rc-btn rc-btn-stroke', controller.t('tp_again'))
      againBtn.type = 'button'
      againBtn.hidden = true
      body.appendChild(againBtn)

      let pairs = []
      let down = 0
      let finished = false
      let pasted = false

      const reset = () => {
        pairs = []
        down = 0
        finished = false
        pasted = false
        inp.value = ''
        out.textContent = ''
        againBtn.hidden = true
        inp.focus()
      }
      const finish = () => {
        if (finished) return
        finished = true
        out.textContent = controller.evaluateTyping(pairs, pasted)
        againBtn.hidden = false
      }
      inp.addEventListener('keydown', (e) => {
        if (finished || !e.isTrusted || e.isComposing || e.key.length !== 1) return
        down = performance.now()
      })
      inp.addEventListener('keyup', (e) => {
        if (finished || !e.isTrusted || e.isComposing || e.key.length !== 1 || !down)
          return
        pairs.push([down, performance.now()])
        down = 0
        if (inp.value === TYPING_PHRASE) finish()
      })
      inp.addEventListener('input', () => {
        if (!finished && inp.value === TYPING_PHRASE) setTimeout(finish, 120)
      })
      inp.addEventListener('paste', () => {
        pasted = true
      })
      againBtn.addEventListener('click', reset)
      reset()
    })
  }

  function openFaqModal() {
    const docs = controller.getFaqDocs()
    openModalDialog(modalRoot, controller.t('faq_h'), (body) => {
      if (!docs.length) {
        body.appendChild(el('p', 'rc-who-muted', '暂无说明'))
        return
      }
      const listEl = el('div', 'rc-who-faq-list')
      docs.forEach(([q, a], idx) => {
        const det = el('details', 'rc-who-disclosure')
        det.open = idx === 0
        const sum = el('summary', 'rc-who-disclosure-summary', q)
        det.appendChild(sum)
        const content = el('div', 'rc-who-disclosure-body')
        for (const para of String(a || '').split(/\n+/)) {
          content.appendChild(el('p', '', para))
        }
        det.appendChild(content)
        listEl.appendChild(det)
      })
      body.appendChild(listEl)
    })
  }

  function setHighlight(fromIds) {
    highlightedIds = new Set(fromIds || [])
    container.querySelectorAll('.rc-who-row[data-s]').forEach((row) => {
      row.classList.toggle('is-lit', highlightedIds.has(row.dataset.s))
    })
  }

  function renderToolbar(s) {
    const bar = el('div', 'rc-who-toolbar')
    const total = controller.SNIFFERS.length
    const done = s.doneIds.size
    const ratio = total ? Math.min(1, done / total) : 0

    const progWrap = el('div', 'rc-who-prog-wrap')
    const track = el('div', 'rc-who-prog-track')
    const fill = el('div', 'rc-who-prog-fill')
    fill.style.width = `${Math.round(ratio * 100)}%`
    if (s.completed) fill.classList.add('is-done')
    track.appendChild(fill)

    const brName = s.R?.br?.name || controller.t('br_this')
    const progText = s.completed
      ? controller.t('done_n', { n: total }) +
        (s.unsupIds.size >= 5
          ? ` · ${controller.t('unsup_n', { b: brName, k: s.unsupIds.size })}`
          : '')
      : controller.t('progress', { n: done, of: total })
    progWrap.append(track, el('span', 'rc-who-prog-text', progText))

    const acts = el('div', 'rc-who-acts')

    const maskBtn = el(
      'button',
      `rc-btn rc-btn-stroke rc-who-btn-sm${s.masked ? ' is-active' : ''}`,
      controller.t(s.masked ? 'show' : 'hide'),
    )
    maskBtn.type = 'button'
    maskBtn.setAttribute('aria-pressed', String(s.masked))
    maskBtn.addEventListener('click', () => controller.toggleMask())

    const langBtn = el(
      'button',
      'rc-btn rc-btn-stroke rc-who-btn-sm',
      s.lang === 'zh-CN' ? 'EN' : '中文',
    )
    langBtn.type = 'button'
    langBtn.setAttribute('aria-label', controller.t('lang_label'))
    langBtn.addEventListener('click', () =>
      controller.setLang(s.lang === 'zh-CN' ? 'en' : 'zh-CN'),
    )

    const copyBtn = el(
      'button',
      'rc-btn rc-btn-stroke rc-who-btn-sm',
      controller.t('copy_txt'),
    )
    copyBtn.type = 'button'
    copyBtn.disabled = !s.completed
    copyBtn.addEventListener(
      'click',
      () => void onCopy(controller.asText(), controller.t('card_me')),
    )

    const jsonBtn = el(
      'button',
      'rc-btn rc-btn-stroke rc-who-btn-sm',
      controller.t('dl_json'),
    )
    jsonBtn.type = 'button'
    jsonBtn.disabled = !s.completed
    jsonBtn.addEventListener('click', () => {
      const payload = JSON.stringify(controller.exportData(), null, 2)
      const blob = new Blob([payload], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `raccoon-who-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      onToast(s.lang === 'zh-CN' ? '已导出 JSON 报告' : 'Exported JSON report')
    })

    const printBtn = el(
      'button',
      'rc-btn rc-btn-stroke rc-who-btn-sm',
      controller.t('print_pg'),
    )
    printBtn.type = 'button'
    printBtn.disabled = !s.completed
    printBtn.addEventListener('click', () => window.print())

    const faqBtn = el(
      'button',
      'rc-btn rc-btn-stroke rc-who-btn-sm',
      controller.t('faq_h'),
    )
    faqBtn.type = 'button'
    faqBtn.addEventListener('click', openFaqModal)

    const rerunBtn = el(
      'button',
      'rc-btn rc-btn-primary rc-who-btn-sm',
      s.running ? controller.t('checking') : controller.t('rerun'),
    )
    rerunBtn.type = 'button'
    rerunBtn.disabled = s.running
    rerunBtn.addEventListener('click', () => void controller.run())

    acts.append(maskBtn, langBtn, copyBtn, jsonBtn, printBtn, faqBtn, rerunBtn)
    bar.append(progWrap, acts)
    return bar
  }

  function renderQuickFacts(s) {
    const P = s.portrait
    const ipRow = s.rows.ip
    const dnsBlank = s.blanks.dns
    const cityBlank = s.blanks.city
    const tzCheck = s.checks.tz
    const dnsCheck = s.checks.dns

    const strip = el('div', 'rc-who-facts')
    const facts = [
      {
        label: s.lang === 'zh-CN' ? '出口位置' : 'Exit Location',
        value: cityBlank?.text || '…',
        sub: ipRow?.rawText || '',
        sensitive: true,
        tone: s.checks.dc?.level === 'warn' ? 'warn' : 'neutral',
      },
      {
        label: s.lang === 'zh-CN' ? 'DNS 归属' : 'DNS Resolver',
        value: dnsBlank?.text || '…',
        sub: s.R?.dnsOrg || '',
        sensitive: true,
        tone:
          dnsCheck?.level === 'bad'
            ? 'bad'
            : dnsCheck?.level === 'warn'
              ? 'warn'
              : dnsCheck?.level === 'ok'
                ? 'ok'
                : 'neutral',
      },
      {
        label: s.lang === 'zh-CN' ? '时区核验' : 'Time Zone',
        value: s.R?.tz || '…',
        sub: tzCheck?.text || '',
        sensitive: false,
        tone:
          tzCheck?.level === 'bad'
            ? 'bad'
            : tzCheck?.level === 'warn'
              ? 'warn'
              : tzCheck?.level === 'ok'
                ? 'ok'
                : 'neutral',
      },
      {
        label: s.lang === 'zh-CN' ? '设备与内核' : 'Environment',
        value: P?.os || '…',
        sub: P?.browser || '',
        sensitive: false,
        tone:
          s.checks.ua?.level === 'bad' || s.checks.fpb?.level === 'bad'
            ? 'bad'
            : 'neutral',
      },
    ]

    for (const f of facts) {
      const tile = el(
        'div',
        `rc-who-fact rc-who-fact-${f.tone}${f.sensitive ? ' rc-who-sensitive' : ''}`,
      )
      tile.appendChild(el('span', 'rc-who-fact-k', f.label))
      tile.appendChild(el('strong', 'rc-who-fact-v', f.value))
      if (f.sub) tile.appendChild(el('span', 'rc-who-fact-s mono', f.sub))
      strip.appendChild(tile)
    }
    return strip
  }

  function renderPortraitCol(s) {
    const col = el('div', 'rc-who-col-portrait')
    const headRow = el('div', 'rc-who-head-row')
    headRow.appendChild(
      el(
        'span',
        'rc-who-eyebrow',
        controller.t('eyebrow', { n: controller.SNIFFERS.length }),
      ),
    )
    col.appendChild(headRow)
    col.appendChild(el('h2', 'rc-who-h1', controller.t('h1')))

    if (s.networkNotice) {
      col.appendChild(el('div', 'rc-who-notice', s.networkNotice))
    }

    col.appendChild(renderQuickFacts(s))

    // Story paragraphs with unmistakable interactive highlight chips & elevated `wow` banner
    const storyEl = el('div', 'rc-who-story')
    const paragraphs = controller.getStoryParagraphs()
    const wowCleanText = controller.t('pt_wow_none')

    for (const tokens of paragraphs) {
      // Elevate single-blank `{wow}` paragraph into a vivid semantic callout banner
      if (tokens.length === 1 && tokens[0].type === 'blank' && tokens[0].key === 'wow') {
        const data = tokens[0].data
        const isClean = !data || data.text === wowCleanText
        const banner = el(
          'div',
          `rc-who-wow-banner ${!data ? 'is-wait' : isClean ? 'is-ok' : 'is-bad'}`,
        )
        banner.dataset.b = 'wow'
        const badge = el('span', 'rc-who-wow-icon', isClean ? '✓' : '!')
        const textSpan = el('span', 'rc-who-wow-text', data ? data.text : '…')
        banner.append(badge, textSpan)
        if (data?.why) banner.title = data.why
        if (data?.from?.length) {
          banner.tabIndex = 0
          banner.addEventListener('mouseenter', () => setHighlight(data.from))
          banner.addEventListener('mouseleave', () => setHighlight([]))
          banner.addEventListener('focus', () => setHighlight(data.from))
          banner.addEventListener('blur', () => setHighlight([]))
        }
        storyEl.appendChild(banner)
        continue
      }

      const p = el('p', 'rc-who-story-p')
      for (const tok of tokens) {
        if (tok.type === 'text') {
          p.appendChild(document.createTextNode(tok.text))
        } else {
          const data = tok.data
          const isReadWarn = tok.key === 'read' && s.verdict && s.verdict.count > 0
          const isReadOk = tok.key === 'read' && s.verdict && s.verdict.count === 0
          const toneCls = isReadWarn
            ? ' is-tone-warn'
            : isReadOk
              ? ' is-tone-ok'
              : tok.key === 'city' ||
                  tok.key === 'isp' ||
                  tok.key === 'dns' ||
                  tok.key === 'nat'
                ? ' is-tone-accent'
                : ''
          const span = el(
            'span',
            `rc-who-blank${!data ? ' is-wait' : ''}${data?.sensitive ? ' rc-who-sensitive' : ''}${toneCls}`,
            data ? data.text : '…',
          )
          span.dataset.b = tok.key
          if (data?.why) span.title = data.why
          if (data?.from?.length) {
            span.tabIndex = 0
            span.addEventListener('mouseenter', () => setHighlight(data.from))
            span.addEventListener('mouseleave', () => setHighlight([]))
            span.addEventListener('focus', () => setHighlight(data.from))
            span.addEventListener('blur', () => setHighlight([]))
          }
          p.appendChild(span)
        }
      }
      storyEl.appendChild(p)
    }
    col.appendChild(storyEl)

    // Labels
    if (s.labels.length) {
      const lbsWrap = el('div', 'rc-who-labels')
      lbsWrap.appendChild(el('span', 'rc-who-labels-h', controller.t('lb_h')))
      for (const item of s.labels) {
        const isRisk = item.key === 'lb_proxy' || item.key === 'lb_priv_lo'
        const isSafe = item.key === 'lb_priv_hi'
        const chip = el(
          'span',
          `rc-badge ${isRisk ? 'rc-badge-warning' : isSafe ? 'rc-badge-success' : 'rc-badge-primary'}`,
          item.label,
        )
        chip.title = item.why
        lbsWrap.appendChild(chip)
      }
      col.appendChild(lbsWrap)
    }

    // Fingerprint ID Card
    const idc = el('div', `rc-who-idc${s.portrait?.rand ? ' is-rand' : ''}`)
    const artWrap = el('div', 'rc-who-fp-art-wrap')
    artWrap.appendChild(buildFpArtSvgElement(s.fpSvg))
    idc.appendChild(artWrap)

    const idcBody = el('div', 'rc-who-idc-body')
    idcBody.appendChild(el('span', 'rc-who-idc-h', controller.t('id_h')))
    const fpText = s.portrait
      ? s.portrait.rand
        ? controller.t('fp_rand')
        : s.portrait.fp || controller.t('masked')
      : '…'

    const fpRow = el('div', 'rc-who-idc-v-row')
    fpRow.appendChild(el('strong', 'rc-who-idc-v mono', fpText))
    if (s.portrait?.fp && !s.portrait.rand) {
      const copyIdBtn = el('button', 'rc-icon-btn')
      copyIdBtn.type = 'button'
      copyIdBtn.title = s.lang === 'zh-CN' ? '复制指纹 ID' : 'Copy Fingerprint ID'
      copyIdBtn.setAttribute('aria-label', copyIdBtn.title)
      copyIdBtn.appendChild(
        svgIcon(
          [
            'M6 6.5A1.5 1.5 0 0 1 7.5 5h5A1.5 1.5 0 0 1 14 6.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 6 11.5v-5Z',
            'M4.5 11H4A1.5 1.5 0 0 1 2.5 9.5v-5A1.5 1.5 0 0 1 4 3h5A1.5 1.5 0 0 1 10.5 4.5V5',
          ],
          13,
        ),
      )
      copyIdBtn.addEventListener(
        'click',
        () => void onCopy(s.portrait.fp, controller.t('id_h')),
      )
      fpRow.appendChild(copyIdBtn)
    }
    idcBody.appendChild(fpRow)

    const fpNote = s.portrait?.rand
      ? controller.t('id_note_rand')
      : s.portrait?.fz
        ? controller.t('id_note_site')
        : controller.t('id_note')
    idcBody.appendChild(el('span', 'rc-who-idc-n', fpNote))
    if (s.returnVisit?.text) {
      idcBody.appendChild(el('span', 'rc-who-idc-r', s.returnVisit.text))
    }
    idc.appendChild(idcBody)

    if (s.returnVisit?.canForget) {
      const forgetBtn = el('button', 'rc-icon-btn rc-who-forget-btn')
      forgetBtn.type = 'button'
      forgetBtn.title = controller.t('rv_forget')
      forgetBtn.setAttribute('aria-label', controller.t('rv_forget'))
      forgetBtn.appendChild(svgIcon(['M4 4l8 8', 'M12 4l-8 8'], 13))
      forgetBtn.addEventListener('click', () => {
        void controller.forgetHistory()
        onToast(controller.t('rv_forgot'))
      })
      idc.appendChild(forgetBtn)
    }
    col.appendChild(idc)

    // Stability Diff disclosure
    if (s.returnVisit?.stability) {
      const det = el('details', 'rc-who-disclosure')
      det.open = openMeta.stab
      det.addEventListener('toggle', () => {
        openMeta.stab = det.open
      })
      det.appendChild(
        el('summary', 'rc-who-disclosure-summary', s.returnVisit.stability.summary),
      )
      const ul = el('ul', 'rc-who-stab-list')
      for (const item of s.returnVisit.stability.rows) {
        const li = el('li', `rc-who-stab-item ${item.same ? 'is-ok' : 'is-bad'}`)
        li.append(
          el('span', '', item.label),
          el('strong', item.same ? 'is-ok' : 'is-bad', item.same ? '=' : '≠'),
        )
        ul.appendChild(li)
      }
      det.append(ul, el('p', 'rc-who-muted', controller.t('stab_note')))
      col.appendChild(det)
    }

    // OpenRTB disclosure
    if (s.openRtb) {
      const det = el('details', 'rc-who-disclosure')
      det.open = openMeta.adp
      det.addEventListener('toggle', () => {
        openMeta.adp = det.open
      })
      det.appendChild(el('summary', 'rc-who-disclosure-summary', controller.t('adp_h')))
      const pre = el('pre', 'rc-who-pre mono', JSON.stringify(s.openRtb, null, 2))
      det.append(pre, el('p', 'rc-who-muted', controller.t('adp_note')))
      col.appendChild(det)
    }

    return col
  }

  function renderChecksCol(s) {
    const col = el('aside', 'rc-who-col-checks')

    // Verdict Hero Card with colored accent border & high-contrast grade pill
    const tone = s.verdict?.tone || 'neutral'
    const heroBox = el('div', `rc-who-verdict-box is-${tone}`)
    const topLabelRow = el('div', 'rc-who-verdict-label-row')
    topLabelRow.appendChild(el('span', 'rc-who-sec-label', controller.t('h_checks')))
    if (s.grade) {
      const gBadge = el(
        'span',
        `rc-who-grade g-${s.grade.grade.replace('+', 'p')}`,
        `${controller.t('grade_v', { g: s.grade.grade })} · ${s.grade.score}`,
      )
      gBadge.title = controller.t('grade_why', { s: s.grade.score })
      topLabelRow.appendChild(gBadge)
    }
    heroBox.appendChild(topLabelRow)

    const meter = el('div', 'rc-who-meter')
    const num = el(
      'strong',
      `rc-who-meter-num is-${tone}`,
      s.verdict ? String(s.verdict.count) : '–',
    )
    const meterText = el('div', 'rc-who-meter-body')
    meterText.appendChild(
      el(
        'p',
        `rc-who-verdict-h is-${tone}`,
        s.verdict ? s.verdict.headline : controller.t('checking'),
      ),
    )
    meterText.appendChild(el('p', 'rc-who-verdict-d', s.verdict ? s.verdict.desc : ''))
    meter.append(num, meterText)
    heroBox.appendChild(meter)

    // 15 Segments health bar
    const segs = el('div', 'rc-who-segs')
    for (const id of controller.CHECKS) {
      const ck = s.checks[id]
      const seg = el(
        'i',
        `rc-who-seg${ck ? ` st-${ck.level}` : ''}${ck && !ck.counted ? ' is-off' : ''}`,
      )
      seg.title = ck ? `${ck.name}: ${ck.text}` : controller.t(`c_${id}`)
      segs.appendChild(seg)
    }
    heroBox.appendChild(segs)

    // History sparkline + compare badge
    if (s.history.length >= 2 || s.compare) {
      const meta = el('div', 'rc-who-vmeta')
      if (s.history.length >= 2) {
        meta.appendChild(buildHistorySparkline(s.history, controller))
      }
      if (s.compare) {
        const cmp = el('span', `rc-who-cmp is-${s.compare.tone}`, s.compare.badgeText)
        cmp.title = s.compare.title
        meta.appendChild(cmp)
      }
      heroBox.appendChild(meta)
    }
    col.appendChild(heroBox)

    // Scene radiogroup (装成在别处 / 只看隐私)
    const sceneRow = el('div', 'rc-who-scene')
    sceneRow.setAttribute('role', 'radiogroup')
    sceneRow.appendChild(el('span', 'rc-who-scene-l', controller.t('sc_h')))
    const sceneTrack = el('div', 'rc-who-scene-track')
    for (const [val, key] of [
      ['all', 'sc_all'],
      ['priv', 'sc_priv'],
    ]) {
      const btn = el('button', 'rc-who-scene-btn', controller.t(key))
      btn.type = 'button'
      btn.setAttribute('role', 'radio')
      btn.setAttribute('aria-checked', String(s.scene === val))
      btn.addEventListener('click', () => controller.setScene(val))
      sceneTrack.appendChild(btn)
    }
    sceneRow.appendChild(sceneTrack)
    col.appendChild(sceneRow)

    // Top-3 priority fixes
    if (s.todo.length) {
      const todoBox = el('div', 'rc-who-todo')
      todoBox.appendChild(el('p', 'rc-who-todo-h', controller.t('todo_h')))
      const ol = el('ol', 'rc-who-todo-list')
      for (const item of s.todo) {
        const li = el('li', `rc-who-todo-item is-${item.level}`)
        const btn = el('button', 'rc-who-todo-btn')
        btn.type = 'button'
        btn.title = item.step
        const left = el('div', 'rc-who-todo-copy')
        const titleLine = el('div', 'rc-who-todo-title-line')
        titleLine.append(
          el(
            'span',
            `rc-who-todo-tag is-${item.level}`,
            item.level === 'bad'
              ? s.lang === 'zh-CN'
                ? '高风险'
                : 'High'
              : s.lang === 'zh-CN'
                ? '注意'
                : 'Warn',
          ),
          el('strong', '', item.name),
        )
        left.append(titleLine, el('span', 'rc-who-todo-step', item.step))
        btn.append(left, el('span', 'rc-who-todo-arrow', '→'))
        btn.addEventListener('click', () => {
          openTips.add(item.id)
          render()
          const targetRow = container.querySelector(`.rc-who-ckr[data-c="${item.id}"]`)
          targetRow?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
        })
        li.appendChild(btn)
        ol.appendChild(li)
      }
      todoBox.appendChild(ol)
      col.appendChild(todoBox)
    }

    // Check list renderer with bold severity contrast (bad/warn pop immediately)
    const renderCheckList = (ids) => {
      const listEl = el('ul', 'rc-who-checks-list')
      for (const id of ids) {
        const ck = s.checks[id]
        const lv = ck?.level || 'info'
        const isOff = controller.CHECKS.includes(id) && ck && !ck.counted
        const li = el('li', `rc-who-ckr st-${lv}${isOff ? ' is-off' : ''}`)
        li.dataset.c = id
        if (isOff) li.title = controller.t(id === 'fp' ? 'sc_off_fp' : 'sc_off')

        const top = el('div', 'rc-who-ckr-top')
        const mark = el(
          'span',
          'rc-who-st',
          lv === 'ok' ? '✓' : lv === 'info' ? 'i' : '!',
        )
        const textCol = el('div', 'rc-who-ck-body')
        const headLine = el('div', 'rc-who-ck-head')
        headLine.appendChild(
          el('span', 'rc-who-ck-n', ck?.name || controller.t(`c_${id}`)),
        )
        if (lv === 'bad' || lv === 'warn') {
          headLine.appendChild(
            el(
              'span',
              `rc-who-sev-pill is-${lv}`,
              lv === 'bad'
                ? s.lang === 'zh-CN'
                  ? '矛盾'
                  : 'Mismatch'
                : s.lang === 'zh-CN'
                  ? '提示'
                  : 'Hint',
            ),
          )
        }
        textCol.append(headLine, el('span', 'rc-who-ck-v', ck ? ck.text : '…'))
        top.append(mark, textCol)
        li.appendChild(top)

        const steps = s.osTips[id] || []
        if ((lv === 'bad' || lv === 'warn') && steps.length) {
          const det = el('details', 'rc-who-fix-details')
          det.open = openTips.has(id)
          det.addEventListener('toggle', () => {
            if (det.open) openTips.add(id)
            else openTips.delete(id)
          })
          det.appendChild(el('summary', 'rc-who-fix-summary', controller.t('fix')))
          const ul = el('ul', 'rc-who-fix-steps')
          for (const step of steps) ul.appendChild(el('li', '', step))
          det.appendChild(ul)
          li.appendChild(det)
        }
        listEl.appendChild(li)
      }
      return listEl
    }

    col.appendChild(renderCheckList(controller.CHECKS))
    col.appendChild(el('div', 'rc-who-sec-label rc-who-proto-h', controller.t('h_proto')))
    col.appendChild(renderCheckList(controller.PROTO))
    return col
  }

  function renderTargetCard(s) {
    const card = el('section', 'rc-card rc-who-target-card')
    const head = el('div', 'rc-who-tg-head')
    head.appendChild(el('h3', 'rc-card-title', controller.t('tg_h')))

    const opts = controller.getCountryOptions()
    const currentOpt = opts.find((o) => o.cc === s.targetCC) || opts[0]
    const combo = el('div', 'rc-who-tg-combo')
    const input = el('input', 'rc-input rc-who-tg-input')
    input.type = 'text'
    input.setAttribute('role', 'combobox')
    input.setAttribute('aria-label', controller.t('tg_label'))
    input.setAttribute('aria-expanded', String(targetMenuOpen))
    input.placeholder = controller.t('tg_find')
    input.value = targetMenuOpen
      ? targetQuery
      : currentOpt
        ? `${currentOpt.flag ? `${currentOpt.flag} ` : ''}${currentOpt.name}`
        : ''

    const menu = el('ul', 'rc-who-tg-menu')
    menu.setAttribute('role', 'listbox')
    menu.hidden = !targetMenuOpen

    const fillMenu = (q) => {
      const needle = String(q || '')
        .trim()
        .toLowerCase()
      const matches = needle ? opts.filter((o) => o.search.includes(needle)) : opts
      menu.textContent = ''
      if (!matches.length) {
        menu.appendChild(el('li', 'rc-who-tg-empty', controller.t('tg_none')))
        return
      }
      for (const opt of matches.slice(0, 60)) {
        const li = el('li', `rc-who-tg-opt${opt.cc === s.targetCC ? ' is-selected' : ''}`)
        li.setAttribute('role', 'option')
        li.setAttribute('aria-selected', String(opt.cc === s.targetCC))
        li.textContent = `${opt.flag ? `${opt.flag} ` : ''}${opt.name}`
        li.addEventListener('pointerdown', (e) => {
          e.preventDefault()
          targetMenuOpen = false
          targetQuery = ''
          controller.setTargetCC(opt.cc)
        })
        menu.appendChild(li)
      }
    }

    input.addEventListener('focus', () => {
      targetMenuOpen = true
      targetQuery = ''
      input.value = ''
      input.setAttribute('aria-expanded', 'true')
      menu.hidden = false
      fillMenu('')
    })
    input.addEventListener('input', (e) => {
      targetQuery = e.target.value
      menu.hidden = false
      fillMenu(targetQuery)
    })
    input.addEventListener('blur', () => {
      targetMenuOpen = false
      menu.hidden = true
      input.setAttribute('aria-expanded', 'false')
      input.value = currentOpt
        ? `${currentOpt.flag ? `${currentOpt.flag} ` : ''}${currentOpt.name}`
        : ''
    })
    if (targetMenuOpen) fillMenu(targetQuery)

    combo.append(input, menu)
    head.appendChild(combo)

    const tc = s.targetChecklist
    if (tc) {
      head.appendChild(
        el('span', `rc-who-tg-sum ${tc.left ? 'is-bad' : 'is-ok'}`, tc.summary),
      )
    }
    card.appendChild(head)

    const listEl = el('ul', 'rc-who-tg-list')
    const items = tc?.items || [
      { id: 'ip', ok: null, label: '…', fix: '' },
      { id: 'tz', ok: null, label: '…', fix: '' },
      { id: 'lang', ok: null, label: '…', fix: '' },
      { id: 'dns', ok: null, label: '…', fix: '' },
      { id: 'rtc', ok: null, label: '…', fix: '' },
    ]
    for (const item of items) {
      const cls = item.ok == null ? 'is-na' : item.ok ? 'is-ok' : 'is-bad'
      const li = el('li', `rc-who-tg-item ${cls}`)
      li.dataset.t = item.id
      li.appendChild(
        el('span', 'rc-who-tg-i', item.ok == null ? '–' : item.ok ? '✓' : '✗'),
      )
      const body = el('div', 'rc-who-tg-b')
      body.appendChild(el('span', 'rc-who-tg-l', item.label))
      if (item.fix) body.appendChild(el('span', 'rc-who-tg-x', item.fix))
      li.appendChild(body)
      listEl.appendChild(li)
    }
    card.appendChild(listEl)
    return card
  }

  function renderSnifferRow(meta, s) {
    const data = s.rows[meta.id]
    const row = el(
      'div',
      `rc-who-row${!data ? ' is-wait' : ''}${data?.na ? ' is-na' : ''}${meta.s ? ' rc-who-sensitive' : ''}${highlightedIds.has(meta.id) ? ' is-lit' : ''}${data?.noteLie ? ' is-lie-row' : ''}`,
    )
    row.dataset.s = meta.id
    if (data?.why) row.title = data.why

    const left = el('div', 'rc-who-row-left')
    left.appendChild(el('span', 'rc-who-row-name', controller.t(`s_${meta.id}`)))
    left.appendChild(el('span', 'rc-who-row-method mono', meta.m))

    const right = el('div', 'rc-who-row-right')
    const valRow = el('div', 'rc-who-row-val-line')

    const interactive = data?.interactive
    const actionBtnCls = 'rc-btn rc-who-action-pill rc-who-row-btn'
    if (interactive === 'typing') {
      if (data.text && data.text !== controller.t('tp_btn')) {
        valRow.appendChild(el('span', 'rc-who-row-val', data.text))
      }
      const btn = el('button', actionBtnCls, controller.t('tp_btn'))
      btn.type = 'button'
      btn.addEventListener('click', openTypingModal)
      valRow.appendChild(btn)
    } else if (interactive === 'exif') {
      valRow.appendChild(el('span', 'rc-who-row-val', data.text))
      const btn = el(
        'button',
        actionBtnCls,
        s.interactiveBusy.exif ? controller.t('ex_wait') : controller.t('ex_btn'),
      )
      btn.type = 'button'
      btn.disabled = s.interactiveBusy.exif
      btn.addEventListener('click', () => exifInput.click())
      valRow.appendChild(btn)
    } else if (interactive === 'trackers') {
      if (data.text && data.text !== controller.t('tk_btn')) {
        valRow.appendChild(el('span', 'rc-who-row-val', data.text))
      }
      const btn = el(
        'button',
        actionBtnCls,
        s.interactiveBusy.trackers ? controller.t('re_wait') : controller.t('tk_btn'),
      )
      btn.type = 'button'
      btn.disabled = s.interactiveBusy.trackers
      btn.addEventListener('click', () => void controller.runTrackers())
      valRow.appendChild(btn)
    } else if (interactive === 'gamepad') {
      if (data.text && data.text !== controller.t('gp_btn')) {
        valRow.appendChild(el('span', 'rc-who-row-val', data.text))
      }
      const btn = el(
        'button',
        actionBtnCls,
        s.interactiveBusy.gamepad ? controller.t('gp_wait') : controller.t('gp_btn'),
      )
      btn.type = 'button'
      btn.disabled = s.interactiveBusy.gamepad
      btn.addEventListener('click', () => void controller.runGamepad())
      valRow.appendChild(btn)
    } else if (interactive === 'geoloc') {
      if (data.text && data.text !== controller.t('gl_btn')) {
        valRow.appendChild(el('span', 'rc-who-row-val', data.text))
      }
      const btn = el(
        'button',
        actionBtnCls,
        s.interactiveBusy.geoloc ? controller.t('re_wait') : controller.t('gl_btn'),
      )
      btn.type = 'button'
      btn.disabled = s.interactiveBusy.geoloc
      btn.addEventListener('click', () => controller.runGeoloc())
      valRow.appendChild(btn)
    } else if (interactive === 'sensors') {
      if (data.text && data.text !== controller.t('sn_btn')) {
        valRow.appendChild(el('span', 'rc-who-row-val', data.text))
      }
      const btn = el(
        'button',
        actionBtnCls,
        s.interactiveBusy.sensors ? controller.t('sn_hold') : controller.t('sn_btn'),
      )
      btn.type = 'button'
      btn.disabled = s.interactiveBusy.sensors
      btn.addEventListener('click', () => void controller.runSensors())
      valRow.appendChild(btn)
    } else if (interactive === 'localFonts') {
      valRow.appendChild(el('span', 'rc-who-row-val', data.text))
      const btn = el(
        'button',
        actionBtnCls,
        s.interactiveBusy.fonts ? controller.t('lf_wait') : controller.t('lf_btn'),
      )
      btn.type = 'button'
      btn.disabled = s.interactiveBusy.fonts
      btn.addEventListener('click', () => void controller.runLocalFonts())
      valRow.appendChild(btn)
    } else {
      const isCodeVal =
        meta.s ||
        [
          'canvas',
          'webgl',
          'audio',
          'fontfp',
          'fpid',
          'hwid',
          'mathfp',
          'domrect',
          'svgrect',
          'textm',
          'glimg',
          'gpulim',
        ].includes(meta.id)
      valRow.appendChild(
        el('span', `rc-who-row-val${isCodeVal ? ' mono' : ''}`, data ? data.text : '…'),
      )
    }

    right.appendChild(valRow)
    if (data?.note) {
      right.appendChild(
        el(
          'div',
          `rc-who-row-note${data.noteLie ? ' is-lie' : ''}`,
          mode === 'sidepanel' && data.noteShort ? data.noteShort : data.note,
        ),
      )
    }

    row.append(left, right)
    return row
  }

  function renderSniffersCard(s) {
    const card = el('section', 'rc-card rc-who-probes-card')
    const head = el('div', 'rc-who-probes-head')
    const titleWrap = el('div', 'rc-who-probes-titles')
    titleWrap.appendChild(el('h3', 'rc-card-title', controller.t('h_src')))
    titleWrap.appendChild(el('p', 'rc-who-muted', controller.t('src_sub')))

    const controls = el('div', 'rc-who-probes-controls')
    const filterRow = el('div', 'rc-who-filter-pills')
    filterRow.setAttribute('role', 'radiogroup')
    const filterDefs =
      s.lang === 'zh-CN'
        ? [
            ['all', '全部'],
            ['active', '已检出'],
            ['interactive', '交互实测'],
          ]
        : [
            ['all', 'All'],
            ['active', 'Detected'],
            ['interactive', 'Interactive'],
          ]
    for (const [fKey, fLabel] of filterDefs) {
      const btn = el('button', 'rc-who-scene-btn', fLabel)
      btn.type = 'button'
      btn.setAttribute('role', 'radio')
      btn.setAttribute('aria-checked', String(snifferFilter === fKey))
      btn.addEventListener('click', () => {
        snifferFilter = fKey
        render()
      })
      filterRow.appendChild(btn)
    }

    const searchWrap = el('div', 'rc-who-search-wrap')
    const searchInput = el('input', 'rc-input rc-who-search-input')
    searchInput.type = 'search'
    searchInput.dataset.whoSearch = '1'
    searchInput.placeholder =
      s.lang === 'zh-CN' ? '筛选 136 项探测指标…' : 'Filter 136 sniffers…'
    searchInput.value = s.searchQuery
    searchInput.addEventListener('input', (e) => {
      controller.setSearchQuery(e.target.value)
    })
    searchWrap.appendChild(searchInput)
    controls.append(filterRow, searchWrap)
    head.append(titleWrap, controls)
    card.appendChild(head)

    const q = s.searchQuery.trim().toLowerCase()
    const groupMap = new Map(controller.GROUPS)
    const grid = el(
      'div',
      mode === 'page' ? 'rc-who-pgroups-grid' : 'rc-who-pgroups-stack',
    )

    const buildGroupEl = (gKey) => {
      const items = groupMap.get(gKey) || []
      const filtered = items.filter((item) => {
        const data = s.rows[item.id]
        if (snifferFilter === 'active' && (!data || data.na)) return false
        if (snifferFilter === 'interactive' && !data?.interactive) return false
        if (!q) return true
        const name = controller.t(`s_${item.id}`).toLowerCase()
        const val = (data?.text || '').toLowerCase()
        return (
          name.includes(q) ||
          item.m.toLowerCase().includes(q) ||
          item.id.includes(q) ||
          val.includes(q)
        )
      })
      if (!filtered.length) return null

      const det = el('details', 'rc-who-group')
      det.open = Boolean(q) || snifferFilter !== 'all' || openGroups.has(gKey)
      det.addEventListener('toggle', () => {
        if (q || snifferFilter !== 'all') return
        if (det.open) openGroups.add(gKey)
        else openGroups.delete(gKey)
      })
      const sum = el('summary', 'rc-who-group-summary')
      const sumLeft = el('span', 'rc-who-group-title-wrap')
      sumLeft.append(
        el('span', 'rc-who-group-dot'),
        el('span', 'rc-who-group-title', controller.t(`g_${gKey}`)),
      )
      sum.append(sumLeft, el('span', 'rc-badge', `${filtered.length}`))
      det.appendChild(sum)

      const rowsWrap = el('div', 'rc-who-group-rows')
      for (const meta of filtered) {
        rowsWrap.appendChild(renderSnifferRow(meta, s))
      }
      det.appendChild(rowsWrap)
      return det
    }

    if (mode === 'page') {
      for (const colKeys of controller.COLUMNS) {
        const colDiv = el('div', 'rc-who-pg-col')
        for (const gKey of colKeys) {
          const gEl = buildGroupEl(gKey)
          if (gEl) colDiv.appendChild(gEl)
        }
        grid.appendChild(colDiv)
      }
    } else {
      for (const [gKey] of controller.GROUPS) {
        const gEl = buildGroupEl(gKey)
        if (gEl) grid.appendChild(gEl)
      }
    }

    card.appendChild(grid)
    return card
  }

  function render() {
    const s = controller.state
    const active = document.activeElement
    const wasSearchFocused = Boolean(
      active && container.contains(active) && active.dataset?.whoSearch === '1',
    )
    const searchSelStart = wasSearchFocused ? active.selectionStart : null
    const searchSelEnd = wasSearchFocused ? active.selectionEnd : null

    container.textContent = ''
    const root = el('div', `rc-who-root rc-who-${mode}${s.masked ? ' is-masked' : ''}`)

    const heroCard = el('section', 'rc-card rc-who-hero-card')
    const heroBody = el('div', mode === 'page' ? 'rc-who-hero-grid' : 'rc-who-hero-stack')
    heroBody.append(renderPortraitCol(s), renderChecksCol(s))
    heroCard.append(heroBody, renderToolbar(s))

    root.append(heroCard, renderTargetCard(s), renderSniffersCard(s), exifInput)
    container.appendChild(root)

    if (wasSearchFocused) {
      const nextInput = container.querySelector('input[data-who-search="1"]')
      if (nextInput) {
        nextInput.focus()
        if (searchSelStart != null && searchSelEnd != null) {
          try {
            nextInput.setSelectionRange(searchSelStart, searchSelEnd)
          } catch {
            // Ignore.
          }
        }
      }
    }
  }

  const unsubscribe = controller.subscribe(render)
  render()

  return {
    rerender: render,
    destroy() {
      unsubscribe()
    },
  }
}
