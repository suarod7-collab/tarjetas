'use strict';
/* Tarjetas para imprimir: todo ocurre en el navegador, sin enviar nada a internet. */
(() => {
  // ------------------------------------------------------------------ ajustes
  const DPI = 300;
  const MARGIN = 0.5;   // cm, margen seguro para impresoras de tinta
  const GAP = 0.35;     // cm entre tarjetas
  const MAX_SRC = 3600; // px, lado mayor de la foto abierta (alcanza para hoja completa)
  const MAX_COPIES = 500;
  const PAPERS = {
    carta:  { name: 'Carta',      label: 'Carta',       w: 21.59, h: 27.94 },
    oficio: { name: 'Oficio',     label: 'Oficio',      w: 21.6,  h: 33.0 },
    a4:     { name: 'A4',         label: 'A4',          w: 21.0,  h: 29.7 },
    media:  { name: 'MediaCarta', label: 'Media carta', w: 13.97, h: 21.59 },
  };
  const EASE_CSS = 'cubic-bezier(0.16, 1, 0.3, 1)';
  const easeOut = t => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
  const easeInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  const $ = id => document.getElementById(id);
  const px = cm => Math.max(1, Math.round(cm / 2.54 * DPI));
  const fmt = v => v.toFixed(1).replace('.', ',');
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const S = {
    photos: [], selId: null,
    paper: 'carta', mode: 'count', count: 9, width: 6, marks: true, fit: 'cover',
    level: 60, useEnh: true, layout: null, ratio: 1,
    job: 0, srcCache: null, page: 0, introDone: false,
    pdfUrl: '', pdfFile: null,
  };
  let nextId = 1;

  // ---------------------------------------------------------------- fotos
  const dims = p => (p.rot % 180 ? { w: p.h, h: p.w } : { w: p.w, h: p.h });
  const ratioOf = p => { const d = dims(p); return d.w / d.h; };
  const selected = () => S.photos.find(p => p.id === S.selId) || null;

  function sequence() {
    const seq = [];
    for (const p of S.photos) for (let i = 0; i < p.copies; i++) seq.push(p);
    return seq;
  }

  // ---------------------------------------------------------- distribucion
  function layoutByCount(paper, n, ratio) {
    let best = null;
    for (const [pw, ph] of [[paper.w, paper.h], [paper.h, paper.w]]) {
      for (let cols = 1; cols <= n; cols++) {
        const rows = Math.ceil(n / cols);
        const aw = pw - 2 * MARGIN - (cols - 1) * GAP;
        const ah = ph - 2 * MARGIN - (rows - 1) * GAP;
        if (aw <= 0 || ah <= 0) continue;
        const cw = Math.min(aw / cols, (ah / rows) * ratio);
        if (!best || cw > best.cardW + 1e-6) best = { pageW: pw, pageH: ph, cardW: cw, cardH: cw / ratio, cols, rows, count: n };
      }
    }
    return best;
  }

  function layoutByWidth(paper, cw, ratio) {
    const ch = cw / ratio;
    let best = null;
    for (const [pw, ph] of [[paper.w, paper.h], [paper.h, paper.w]]) {
      const cols = Math.floor((pw - 2 * MARGIN + GAP) / (cw + GAP));
      const rows = Math.floor((ph - 2 * MARGIN + GAP) / (ch + GAP));
      if (cols < 1 || rows < 1) continue;
      if (!best || cols * rows > best.count) best = { pageW: pw, pageH: ph, cardW: cw, cardH: ch, cols, rows, count: cols * rows };
    }
    return best;
  }

  function slotPositions(lay) {
    const out = [];
    const tw = lay.cols * lay.cardW + (lay.cols - 1) * GAP;
    const th = lay.rows * lay.cardH + (lay.rows - 1) * GAP;
    const x0 = (lay.pageW - tw) / 2, y0 = (lay.pageH - th) / 2;
    for (let r = 0; r < lay.rows; r++) {
      for (let c = 0; c < lay.cols; c++) {
        if (out.length >= lay.count) break;
        out.push({ x: x0 + c * (lay.cardW + GAP), y: y0 + r * (lay.cardH + GAP) });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- imagen
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  const ctxOf = c => c.getContext('2d', { willReadFrequently: true });

  function resizeHQ(src, w, h) {
    let cur = src, cw = src.width, ch = src.height;
    while (cw > w * 2 && ch > h * 2) { // reducir a la mitad por pasos evita el aliasing
      cw = Math.round(cw / 2); ch = Math.round(ch / 2);
      const c = makeCanvas(cw, ch);
      const x = c.getContext('2d');
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(cur, 0, 0, cw, ch);
      cur = c;
    }
    const out = makeCanvas(w, h);
    const x = ctxOf(out);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, w, h);
    return out;
  }

  // Ajusta la foto a la forma de la tarjeta: recortando o con borde blanco
  function fitToCard(src, ratio, fit) {
    const sr = src.width / src.height;
    if (Math.abs(sr / ratio - 1) < 0.005) return src;
    if (fit === 'cover') {
      let w = src.width, h = src.height, x = 0, y = 0;
      if (sr > ratio) { w = Math.round(src.height * ratio); x = Math.round((src.width - w) / 2); }
      else { h = Math.round(src.width / ratio); y = Math.round((src.height - h) / 2); }
      const c = makeCanvas(w, h);
      c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);
      return c;
    }
    const w = sr > ratio ? src.width : Math.round(src.height * ratio);
    const h = sr > ratio ? Math.round(src.width / ratio) : src.height;
    const c = makeCanvas(w, h), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
    x.drawImage(src, Math.round((w - src.width) / 2), Math.round((h - src.height) / 2));
    return c;
  }

  function boxH(s, t, w, h) {
    const row = w * 4;
    for (let y = 0; y < h; y++) {
      const o = y * row;
      for (let x = 0; x < w; x++) {
        const i = o + x * 4, l = x > 0 ? i - 4 : i, r = x < w - 1 ? i + 4 : i;
        t[i] = (s[l] + s[i] + s[r]) / 3;
        t[i + 1] = (s[l + 1] + s[i + 1] + s[r + 1]) / 3;
        t[i + 2] = (s[l + 2] + s[i + 2] + s[r + 2]) / 3;
        t[i + 3] = 255;
      }
    }
  }
  function boxV(s, t, w, h) {
    const row = w * 4;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * row + x * 4, u = y > 0 ? i - row : i, d = y < h - 1 ? i + row : i;
        t[i] = (s[u] + s[i] + s[d]) / 3;
        t[i + 1] = (s[u + 1] + s[i + 1] + s[d + 1]) / 3;
        t[i + 2] = (s[u + 2] + s[i + 2] + s[d + 2]) / 3;
        t[i + 3] = 255;
      }
    }
  }
  // Tres pasadas de caja ~ desenfoque gaussiano (sigma ~1,4)
  function blur(src, w, h) {
    const a = new Uint8ClampedArray(src), t = new Uint8ClampedArray(src.length);
    for (let p = 0; p < 3; p++) { boxH(a, t, w, h); boxV(t, a, w, h); }
    return a;
  }
  function unsharp(d, w, h, amount, threshold) {
    if (amount <= 0) return;
    const b = blur(d, w, h);
    for (let i = 0; i < d.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const o = d[i + c], diff = o - b[i + c];
        if (diff >= threshold || diff <= -threshold) d[i + c] = o + diff * amount;
      }
    }
  }
  const lum = (r, g, b) => (r * 299 + g * 587 + b * 114) / 1000;

  function tone(d, k) {
    const n = d.length / 4;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) hist[lum(d[i], d[i + 1], d[i + 2]) | 0]++;
    const cut = n * 0.003;
    let lo = 0, hi = 255, acc = 0;
    for (; lo < 255; lo++) { acc += hist[lo]; if (acc > cut) break; }
    acc = 0;
    for (; hi > 0; hi--) { acc += hist[hi]; if (acc > cut) break; }
    const scale = hi > lo ? 255 / (hi - lo) : 1;
    const a = 0.7 * k, gamma = 1 + 0.10 * k;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      const auto = hi > lo ? clamp((v - lo) * scale, 0, 255) : v;
      const v1 = v + (auto - v) * a;                 // niveles conservando el tono
      lut[v] = 255 * Math.pow(v1 / 255, gamma);      // medios tonos mas densos para imprimir
    }
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]];
      sum += lum(d[i], d[i + 1], d[i + 2]);
    }
    const mean = Math.round(sum / n), fc = 1 + 0.06 * k, fs = 1 + 0.12 * k;
    for (let i = 0; i < d.length; i += 4) {
      const r = mean + (d[i] - mean) * fc, g = mean + (d[i + 1] - mean) * fc, b = mean + (d[i + 2] - mean) * fc;
      const gr = lum(r, g, b);
      d[i] = gr + (r - gr) * fs; d[i + 1] = gr + (g - gr) * fs; d[i + 2] = gr + (b - gr) * fs;
    }
  }

  function enhance(src, w, h, level) {
    const k = clamp(level / 100);
    if (k === 0) return resizeHQ(src, w, h);
    let cur = src, cw = src.width, ch = src.height;
    while (cw * 1.6 < w) { // ampliar por etapas con un enfoque suave entre cada una
      cw = Math.round(cw * 1.5); ch = Math.round(ch * 1.5);
      cur = resizeHQ(cur, cw, ch);
      const x = ctxOf(cur), im = x.getImageData(0, 0, cw, ch);
      unsharp(im.data, cw, ch, 0.5 * k, 2);
      x.putImageData(im, 0, 0);
    }
    const out = resizeHQ(cur, w, h);
    const x = ctxOf(out), im = x.getImageData(0, 0, w, h);
    tone(im.data, k);
    unsharp(im.data, w, h, 0.85 * k, 3);
    x.putImageData(im, 0, 0);
    return out;
  }

  // Zona donde la mejora mas se nota: diferencia entre versiones + textura
  function findDetail(a, b) {
    const w = 120, h = Math.max(1, Math.round(120 * a.height / a.width));
    const da = ctxOf(resizeHQ(a, w, h)).getImageData(0, 0, w, h).data;
    const db = ctxOf(resizeHQ(b, w, h)).getImageData(0, 0, w, h).data;
    const gx = 6, gy = Math.max(4, Math.round(6 * h / w));
    const score = new Float64Array(gx * gy);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        const la = lum(da[i], da[i + 1], da[i + 2]), lb = lum(db[i], db[i + 1], db[i + 2]);
        const edge = Math.abs(lb - lum(db[i + 4], db[i + 5], db[i + 6])) + Math.abs(lb - lum(db[i + w * 4], db[i + w * 4 + 1], db[i + w * 4 + 2]));
        const cell = Math.min(gy - 1, (y * gy / h) | 0) * gx + Math.min(gx - 1, (x * gx / w) | 0);
        score[cell] += Math.abs(la - lb) + edge * 0.6;
      }
    }
    let best = 0;
    for (let i = 1; i < score.length; i++) if (score[i] > score[best]) best = i;
    return { x: clamp(((best % gx) + 0.5) / gx, 0.18, 0.82), y: clamp((Math.floor(best / gx) + 0.5) / gy, 0.18, 0.82) };
  }

  function loadImg(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  // Abre la foto a resolucion de trabajo. Solo una queda abierta a la vez.
  async function getSrc(p) {
    if (S.srcCache && S.srcCache.id === p.id && S.srcCache.rot === p.rot) return S.srcCache.canvas;
    S.srcCache = null;
    const url = URL.createObjectURL(p.file);
    try {
      const img = await loadImg(url);
      const k = Math.min(1, MAX_SRC / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
      const turned = p.rot % 180 !== 0;
      const c = makeCanvas(turned ? h : w, turned ? w : h), x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); // fondos transparentes quedan blancos
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.translate(c.width / 2, c.height / 2);
      x.rotate(p.rot * Math.PI / 180);
      x.drawImage(img, -w / 2, -h / 2, w, h);
      S.srcCache = { id: p.id, rot: p.rot, canvas: c };
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function cardSize() {
    const cw = px(S.layout.cardW);
    return { cw, ch: Math.max(1, Math.round(cw / S.ratio)) };
  }
  const cardKey = (p, cw, ch) => `${cw}x${ch}|${S.fit}|${p.rot}|${S.level}|${S.ratio.toFixed(4)}`;

  // Tarjeta de una foto a tamano final: version sin mejora y/o con mejora
  async function renderCard(p, which) {
    const { cw, ch } = cardSize();
    const key = cardKey(p, cw, ch);
    if (p.cache && p.cache.key === key) return p.cache;
    const region = fitToCard(await getSrc(p), S.ratio, S.fit);
    const out = { key };
    if (which !== 'enh') out.plain = resizeHQ(region, cw, ch);
    if (which !== 'plain') out.enh = enhance(region, cw, ch, S.level);
    return out;
  }

  function buildPage(cards, lay, marks) {
    const pw = px(lay.pageW), ph = px(lay.pageH);
    const page = makeCanvas(pw, ph);
    const x = page.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, pw, ph);
    const { cw, ch } = cardSize(), gap = px(GAP);
    const tw = lay.cols * cw + (lay.cols - 1) * gap, th = lay.rows * ch + (lay.rows - 1) * gap;
    const x0 = Math.floor((pw - tw) / 2), y0 = Math.floor((ph - th) / 2);
    const xs = new Set(), ys = new Set();
    let slot = 0;
    for (let r = 0; r < lay.rows; r++) {
      for (let c = 0; c < lay.cols; c++) {
        if (slot >= cards.length) break;
        const cx = x0 + c * (cw + gap), cy = y0 + r * (ch + gap);
        x.drawImage(cards[slot], cx, cy, cw, ch);
        xs.add(cx); xs.add(cx + cw); ys.add(cy); ys.add(cy + ch);
        slot++;
      }
    }
    if (marks) {
      const off = px(0.1), len = px(0.8);
      const bx1 = Math.max(...xs), by1 = Math.max(...ys);
      x.strokeStyle = 'rgb(140,140,140)'; x.lineWidth = 2;
      x.beginPath();
      xs.forEach(v => {
        x.moveTo(v + 0.5, Math.max(0, y0 - len)); x.lineTo(v + 0.5, y0 - off);
        x.moveTo(v + 0.5, by1 + off); x.lineTo(v + 0.5, Math.min(ph, by1 + len));
      });
      ys.forEach(v => {
        x.moveTo(Math.max(0, x0 - len), v + 0.5); x.lineTo(x0 - off, v + 0.5);
        x.moveTo(bx1 + off, v + 0.5); x.lineTo(Math.min(pw, bx1 + len), v + 0.5);
      });
      x.stroke();
    }
    return page;
  }

  // PDF con una pagina por hoja; cada hoja es un JPEG a 300 dpi
  function pagesToPdf(pages) {
    const enc = new TextEncoder();
    const parts = [], offsets = [];
    let len = 0;
    const push = v => { const b = typeof v === 'string' ? enc.encode(v) : v; parts.push(b); len += b.length; };
    const obj = (n, body) => { offsets[n] = len; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
    const n = pages.length, info = 3 + n * 3;
    push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${n} >>`));
    pages.forEach((pg, i) => {
      const po = 3 + i * 3, io = po + 1, co = po + 2;
      const W = (pg.pageW / 2.54 * 72).toFixed(2), H = (pg.pageH / 2.54 * 72).toFixed(2);
      obj(po, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${io} 0 R >> >> /Contents ${co} 0 R >>`));
      obj(io, () => {
        push(`<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`);
        push(pg.jpeg);
        push('\nendstream');
      });
      const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
      obj(co, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    });
    obj(info, () => push('<< /Title (Tarjetas para imprimir) /Producer (Tarjetas PWA) >>'));
    const xref = len;
    let t = `xref\n0 ${info + 1}\n0000000000 65535 f \n`;
    for (let k = 1; k <= info; k++) t += String(offsets[k]).padStart(10, '0') + ' 00000 n \n';
    push(t + `trailer\n<< /Size ${info + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  // ------------------------------------------------------------- animacion
  function revealMask(span, delay = 0) {
    if (!span) return;
    if (reduced.matches) { span.style.transform = ''; return; }
    const a = span.animate(
      [{ transform: 'translateY(108%)' }, { transform: 'translateY(0)' }],
      { duration: 760, delay, easing: EASE_CSS, fill: 'both' });
    a.onfinish = () => { span.style.transform = ''; a.cancel(); };
  }

  function introPage() {
    if (reduced.matches) return;
    const lines = document.querySelectorAll('.masthead .mask > span');
    lines.forEach((s, i) => revealMask(s, 80 + i * 110));       // encadenado: linea tras linea
    document.querySelector('.lede').animate(
      [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
      { duration: 640, delay: 80 + lines.length * 110 + 120, easing: EASE_CSS, fill: 'backwards' });
    const heads = document.querySelectorAll('.reveal-head .mask > span');
    heads.forEach(s => { s.style.transform = 'translateY(108%)'; });
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        revealMask(e.target.querySelector('.mask > span'), 60);
      });
    }, { threshold: 0.35 });
    document.querySelectorAll('.reveal-head').forEach(h => io.observe(h));
  }

  function setLayoutText(text, warn) {
    const p = $('layout-info');
    const span = p.querySelector('.mask > span');
    p.classList.toggle('warn', !!warn);
    if (span.textContent === text) return;
    span.textContent = text;
    revealMask(span);
  }

  // --------------------------------------------------- hoja en miniatura
  const sheetEl = $('sheet');
  const ghosts = [document.querySelector('.g1'), document.querySelector('.g2')];
  let prevOrient = '';

  function renderSheet({ deal = false, slide = 0 } = {}) {
    const lay = S.layout;
    const stage = sheetEl.parentElement;
    const sw = stage.clientWidth - 48, sh = stage.clientHeight - 48;
    const paper = PAPERS[S.paper];
    const pw = lay ? lay.pageW : paper.w, ph = lay ? lay.pageH : paper.h;
    const s = Math.min(sw / pw, sh / ph);
    const W = pw * s, H = ph * s;
    [sheetEl, ...ghosts].forEach(el => { el.style.width = W + 'px'; el.style.height = H + 'px'; });

    const seq = lay ? sequence() : [];
    const pages = lay ? Math.max(1, Math.ceil(seq.length / lay.count)) : 1;
    S.page = clamp(S.page, 0, pages - 1);
    ghosts[0].classList.toggle('on', pages - S.page > 1);
    ghosts[1].classList.toggle('on', pages - S.page > 2);
    $('pager').hidden = pages <= 1;
    $('pager-text').textContent = `Hoja ${S.page + 1} de ${pages}`;
    $('prev').disabled = S.page === 0;
    $('next').disabled = S.page >= pages - 1;

    const orient = pw > ph ? 'h' : 'v';
    if (prevOrient && orient !== prevOrient && !reduced.matches) {
      // La hoja gira sobre si misma al cambiar de orientacion
      sheetEl.animate(
        [{ transform: `rotate(${orient === 'h' ? -90 : 90}deg) scale(0.85)` }, { transform: 'none' }],
        { duration: 760, easing: EASE_CSS });
    } else if (slide && !reduced.matches) {
      // Pasar de hoja: la actual se desliza y entra la siguiente
      sheetEl.animate(
        [{ transform: `translateX(${slide * 40}px) rotate(${slide * 4}deg)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
        { duration: 520, easing: EASE_CSS });
    }
    prevOrient = orient;

    const pos = lay ? slotPositions(lay) : [];
    const items = seq.slice(S.page * (lay ? lay.count : 0), (S.page + 1) * (lay ? lay.count : 0));
    const cards = Array.from(sheetEl.children).filter(el => !el.classList.contains('leaving'));
    cards.slice(items.length).forEach((el, i) => {
      if (reduced.matches) { el.remove(); return; }
      el.classList.add('leaving');
      el.style.transitionDelay = `${i * 20}ms`;
      el.style.opacity = '0';
      el.style.transform += ' scale(0.6)';
      setTimeout(() => el.remove(), 560 + i * 20);
    });
    items.forEach((p, i) => {
      let el = cards[i];
      const isNew = !el;
      if (!el) {
        el = document.createElement('div');
        el.className = 'cardlet';
        sheetEl.appendChild(el);
      }
      el.style.backgroundImage = `url("${p.thumbUrl}")`;
      el.style.backgroundSize = S.fit === 'cover' ? 'cover' : 'contain';
      el.style.backgroundRepeat = 'no-repeat';
      el.style.backgroundColor = '#fff';
      const turned = p.rot % 180 !== 0;
      const cw = lay.cardW * s, ch = lay.cardH * s;
      // Si la miniatura esta girada, el div se gira y se intercambian sus medidas
      const bw = (turned ? ch : cw).toFixed(2) + 'px', bh = (turned ? cw : ch).toFixed(2) + 'px';
      const offset = turned ? `translate(${((cw - ch) / 2).toFixed(2)}px, ${((ch - cw) / 2).toFixed(2)}px) ` : '';
      if ((isNew || deal) && !reduced.matches) {
        // Repartir: cada tarjeta sale del mazo, una tras otra
        el.style.transition = 'none';
        el.style.width = bw; el.style.height = bh;
        el.style.opacity = '0';
        el.style.transform = `translate(${W + 30}px, -40px) rotate(14deg)`;
        void el.offsetWidth;
        el.style.transition = '';
        el.style.transitionDelay = `${(deal ? i : 0) * 45}ms`;
      } else {
        el.style.transitionDelay = `${i * 12}ms`;
      }
      el.style.width = bw; el.style.height = bh;
      el.style.opacity = '1';
      el.style.transform = `translate(${(pos[i].x * s).toFixed(2)}px, ${(pos[i].y * s).toFixed(2)}px) ${offset}rotate(${p.rot}deg)`;
    });
  }

  $('prev').addEventListener('click', () => { S.page--; renderSheet({ slide: -1 }); });
  $('next').addEventListener('click', () => { S.page++; renderSheet({ slide: 1 }); });

  // ------------------------------------------------------ comparador
  const viewer = $('viewer'), cmp = $('cmp'), cctx = cmp.getContext('2d');
  const V = { a: null, b: null, split: 0.5, z: 1, cx: 0.5, cy: 0.5, zoomed: false, drag: null, W: 0, H: 0, detail: { x: 0.5, y: 0.5 } };
  let introToken = 0;

  function sizeViewer() {
    const r = cmp.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    V.W = r.width; V.H = r.height;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (cmp.width !== w || cmp.height !== h) { cmp.width = w; cmp.height = h; }
    cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function geom() {
    const iw = V.a.width, ih = V.a.height, { W, H } = V;
    const fit = Math.min(W / iw, H / ih), sc = fit * V.z;
    const dw = iw * sc, dh = ih * sc;
    let dx = W / 2 - V.cx * dw, dy = H / 2 - V.cy * dh;
    dx = dw > W ? clamp(dx, W - dw, 0) : (W - dw) / 2;
    dy = dh > H ? clamp(dy, H - dh, 0) : (H - dh) / 2;
    const vx0 = Math.max(dx, 0), vx1 = Math.min(dx + dw, W), vy0 = Math.max(dy, 0), vy1 = Math.min(dy + dh, H);
    return { dx, dy, dw, dh, vx0, vx1, vy0, vy1, splitX: vx0 + (vx1 - vx0) * V.split };
  }

  function draw() {
    const { W, H } = V;
    cctx.clearRect(0, 0, W, H);
    if (!V.a || !V.b) return;
    const g = geom();
    if (!V.drag || V.drag.type !== 'pan') { V.cx = (W / 2 - g.dx) / g.dw; V.cy = (H / 2 - g.dy) / g.dh; }
    cctx.imageSmoothingEnabled = true; cctx.imageSmoothingQuality = 'high';
    cctx.save(); cctx.beginPath(); cctx.rect(g.splitX, 0, W - g.splitX, H); cctx.clip();
    cctx.drawImage(V.b, g.dx, g.dy, g.dw, g.dh); cctx.restore();
    cctx.save(); cctx.beginPath(); cctx.rect(0, 0, g.splitX, H); cctx.clip();
    cctx.drawImage(V.a, g.dx, g.dy, g.dw, g.dh); cctx.restore();
    const x = Math.round(g.splitX) + 0.5, cy = (g.vy0 + g.vy1) / 2;
    cctx.strokeStyle = '#fffdf9'; cctx.lineWidth = 2;
    cctx.beginPath(); cctx.moveTo(x, g.vy0); cctx.lineTo(x, g.vy1); cctx.stroke();
    cctx.save();
    cctx.shadowColor = 'rgba(0,0,0,0.35)'; cctx.shadowBlur = 10; cctx.shadowOffsetY = 2;
    cctx.fillStyle = '#fffdf9'; cctx.beginPath(); cctx.arc(x, cy, 18, 0, Math.PI * 2); cctx.fill();
    cctx.restore();
    cctx.strokeStyle = '#26211c'; cctx.lineWidth = 1.75; cctx.lineCap = 'round'; cctx.lineJoin = 'round';
    cctx.beginPath();
    cctx.moveTo(x - 4, cy - 5); cctx.lineTo(x - 9, cy); cctx.lineTo(x - 4, cy + 5);
    cctx.moveTo(x + 4, cy - 5); cctx.lineTo(x + 9, cy); cctx.lineTo(x + 4, cy + 5);
    cctx.stroke();
  }

  function tween(to, duration, ease, token) {
    if (reduced.matches) { Object.assign(V, to); draw(); return Promise.resolve(true); }
    const from = {};
    for (const k in to) from[k] = V[k];
    const t0 = performance.now();
    return new Promise(resolve => {
      const step = now => {
        if (token !== undefined && token !== introToken) { resolve(false); return; }
        const t = clamp((now - t0) / duration), e = ease(t);
        for (const k in to) V[k] = from[k] + (to[k] - from[k]) * e;
        draw();
        if (t < 1) requestAnimationFrame(step); else resolve(true);
      };
      requestAnimationFrame(step);
    });
  }

  function setZoomUI(z) {
    V.zoomed = z;
    viewer.classList.toggle('zoomed', z);
    const btn = $('zoom');
    btn.querySelector('use').setAttribute('href', z ? '#i-unzoom' : '#i-zoom');
    btn.querySelector('span').textContent = z ? 'Ver completa' : 'Ampliar';
  }

  function toggleZoom(at) {
    introToken++;
    if (V.zoomed) {
      setZoomUI(false);
      tween({ z: 1, cx: 0.5, cy: 0.5 }, 620, easeOut);
    } else {
      setZoomUI(true);
      const c = at || V.detail;
      tween({ z: 3, cx: c.x, cy: c.y }, 680, easeOut);
    }
  }

  // La camara viaja a la zona donde mas se nota la mejora, barre y vuelve
  async function intro() {
    const token = ++introToken;
    setZoomUI(false);
    if (reduced.matches) { Object.assign(V, { z: 1, cx: 0.5, cy: 0.5, split: 0.5 }); draw(); return; }
    Object.assign(V, { z: 1, cx: 0.5, cy: 0.5, split: 1 });
    draw();
    await wait(200);
    if (!(await tween({ z: 2.6, cx: V.detail.x, cy: V.detail.y }, 950, easeInOut, token))) return;
    if (!(await tween({ split: 0.5 }, 750, easeOut, token))) return;
    await wait(700);
    if (token !== introToken) return;
    await tween({ z: 1, cx: 0.5, cy: 0.5 }, 850, easeInOut, token);
  }

  function pointerPos(e) {
    const r = cmp.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  cmp.addEventListener('pointerdown', e => {
    if (!V.a) return;
    introToken++;
    setZoomUI(V.z > 1.05);
    const p = pointerPos(e), g = geom();
    if (!V.zoomed || Math.abs(p.x - g.splitX) < 30) {
      V.drag = { type: 'split' };
      V.split = clamp((p.x - g.vx0) / (g.vx1 - g.vx0));
      draw();
    } else {
      V.drag = { type: 'pan', x: p.x, y: p.y, cx: V.cx, cy: V.cy, dw: g.dw, dh: g.dh };
    }
    cmp.setPointerCapture(e.pointerId);
  });
  cmp.addEventListener('pointermove', e => {
    if (!V.drag) return;
    const p = pointerPos(e);
    if (V.drag.type === 'split') {
      const g = geom();
      V.split = clamp((p.x - g.vx0) / (g.vx1 - g.vx0));
    } else {
      V.cx = V.drag.cx - (p.x - V.drag.x) / V.drag.dw;
      V.cy = V.drag.cy - (p.y - V.drag.y) / V.drag.dh;
    }
    draw();
  });
  const endDrag = () => { if (V.drag) { V.drag = null; draw(); } };
  cmp.addEventListener('pointerup', endDrag);
  cmp.addEventListener('pointercancel', endDrag);
  cmp.addEventListener('dblclick', e => {
    if (!V.a) return;
    const p = pointerPos(e), g = geom();
    toggleZoom({ x: (p.x - g.dx) / g.dw, y: (p.y - g.dy) / g.dh });
  });
  $('zoom').addEventListener('click', () => V.a && toggleZoom());
  new ResizeObserver(() => { sizeViewer(); draw(); renderSheet(); }).observe(viewer);

  // -------------------------------------------------------- flujo
  function currentLayout() {
    if (!S.photos.length) return null;
    S.ratio = ratioOf(S.photos[0]); // la forma de la tarjeta la da la primera foto
    const paper = PAPERS[S.paper];
    return S.mode === 'count' ? layoutByCount(paper, S.count, S.ratio) : layoutByWidth(paper, S.width, S.ratio);
  }

  function qualityOf(p) {
    const lay = S.layout;
    const d = dims(p), r = d.w / d.h;
    let q = `${d.w} × ${d.h} px`;
    if (!lay) return q;
    // pixeles de la foto que caen a lo ancho de la tarjeta
    const across = S.fit === 'cover' ? (r >= S.ratio ? d.h * S.ratio : d.w) : (r >= S.ratio ? d.w : d.h * S.ratio);
    const eff = Math.min(across, MAX_SRC) / (lay.cardW / 2.54);
    const word = eff >= 280 ? 'excelente' : eff >= 200 ? 'buena' : eff >= 140 ? 'aceptable' : 'baja, conviene la mejora';
    return `${q} · calidad ${word}`;
  }

  function renderPhotos() {
    const list = $('photo-list');
    list.innerHTML = S.photos.map(p => `
      <li class="photo-item" data-id="${p.id}">
        <img src="${p.thumbUrl}" alt="" style="transform: rotate(${p.rot}deg)">
        <p class="photo-name">${esc(p.name)}</p>
        <button type="button" class="icon-btn remove" data-act="remove" aria-label="Quitar ${esc(p.name)}"><svg class="ico" aria-hidden="true"><use href="#i-x"/></svg></button>
        <p class="photo-q">${qualityOf(p)}</p>
        <div class="photo-tools">
          <span class="copies">
            <button type="button" class="icon-btn" data-act="less" aria-label="Menos copias" ${p.copies <= 0 ? 'disabled' : ''}><svg class="ico" aria-hidden="true"><use href="#i-minus"/></svg></button>
            <output aria-live="polite">${p.copies}</output>
            <button type="button" class="icon-btn" data-act="more" aria-label="Más copias" ${p.copies >= MAX_COPIES ? 'disabled' : ''}><svg class="ico" aria-hidden="true"><use href="#i-plus"/></svg></button>
            <span class="lbl">${p.copies === 1 ? 'copia' : 'copias'}</span>
          </span>
          <button type="button" class="icon-btn" data-act="rot-l" aria-label="Girar a la izquierda"><svg class="ico" aria-hidden="true"><use href="#i-rot-l"/></svg></button>
          <button type="button" class="icon-btn" data-act="rot-r" aria-label="Girar a la derecha"><svg class="ico" aria-hidden="true"><use href="#i-rot-r"/></svg></button>
        </div>
      </li>`).join('');
    $('bulk').hidden = S.photos.length < 2;
    $('photos-wrap').hidden = !S.photos.length;
    $('dropzone').hidden = !!S.photos.length;
    // forma distinta a la de la tarjeta -> mostrar como ajustarla
    $('fit-field').hidden = !S.photos.some(p => Math.abs(ratioOf(p) / S.ratio - 1) > 0.03);
    renderStrip();
  }

  function renderStrip() {
    const strip = $('strip');
    strip.hidden = S.photos.length < 2;
    strip.innerHTML = S.photos.map(p =>
      `<button type="button" role="radio" aria-checked="${p.id === S.selId}" data-id="${p.id}" aria-label="Comparar ${esc(p.name)}" style="background-image:url('${p.thumbUrl}')"></button>`).join('');
  }

  let schedTimer = 0;
  function updateLayout({ deal = false, process = true } = {}) {
    const lay = currentLayout();
    S.layout = lay;
    if (lay) S.photos.forEach(p => { if (p.fullSheet) p.copies = lay.count; });
    renderPhotos();
    renderSheet({ deal });
    updateStepper();
    invalidatePdf();
    if (!S.photos.length) return;
    if (!lay) {
      setLayoutText('Con esa medida no cabe ninguna tarjeta. Prueba un ancho menor.', true);
      $('total-info').textContent = '';
      $('make').disabled = true;
      return;
    }
    const orient = lay.pageW > lay.pageH ? 'horizontal' : 'vertical';
    setLayoutText(`${lay.count} por hoja de ${fmt(lay.cardW)} × ${fmt(lay.cardH)} cm · hoja ${orient}`);
    const total = sequence().length, pages = Math.ceil(total / lay.count);
    $('total-info').textContent = total
      ? `${total} ${total === 1 ? 'tarjeta' : 'tarjetas'} en total · ${pages} ${pages === 1 ? 'hoja' : 'hojas'} en el PDF`
      : 'Ninguna foto tiene copias. Sube las copias de al menos una.';
    $('make').disabled = !total || !V.a;
    if (process) { clearTimeout(schedTimer); schedTimer = setTimeout(() => processSelected(), 220); }
  }

  function setBusy(on) {
    $('busy').hidden = !on;
    if (on) $('make').disabled = true;
  }

  async function processSelected({ withIntro = false } = {}) {
    const p = selected();
    if (!p || !S.layout) return;
    const job = ++S.job;
    setBusy(true);
    await nextFrame();
    if (job !== S.job) return;
    try {
      const card = await renderCard(p, 'both');
      if (job !== S.job) return;
      p.cache = card;
      // liberar las tarjetas en memoria de las otras fotos
      S.photos.forEach(o => { if (o !== p) o.cache = null; });
      V.a = card.plain; V.b = card.enh;
      V.detail = findDetail(card.plain, card.enh);
    } catch (err) {
      setBusy(false);
      showError('pdf-error', 'No se pudo procesar la foto en este teléfono. Prueba con menos tarjetas por hoja o con una foto más pequeña.');
      return;
    }
    setBusy(false);
    $('make').disabled = !sequence().length;
    sizeViewer();
    draw();
    if (withIntro) {
      const r = viewer.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) {
        viewer.scrollIntoView({ behavior: reduced.matches ? 'auto' : 'smooth', block: 'center' });
        await wait(reduced.matches ? 0 : 650);
      }
      intro();
    }
  }

  function showError(id, msg) {
    const el = $(id);
    el.textContent = msg;
    el.hidden = !msg;
  }

  // ------------------------------------------------------------- fotos
  async function makeThumb(img) {
    const k = 240 / Math.max(img.naturalWidth, img.naturalHeight);
    const c = makeCanvas(Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k)));
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    return URL.createObjectURL(blob);
  }

  async function addFiles(files) {
    files = Array.from(files || []).filter(f => !f.type || f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
    if (!files.length) return;
    showError('photo-error', '');
    const first = !S.photos.length;
    const failed = [];
    const batch = files.length;
    for (const file of files) {
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImg(url);
        S.photos.push({
          id: nextId++, file, name: file.name || 'Foto', w: img.naturalWidth, h: img.naturalHeight, rot: 0,
          thumbUrl: await makeThumb(img),
          // Una sola foto llena la hoja; si llegan varias, una copia de cada una
          copies: 1, fullSheet: batch === 1 && first, cache: null,
        });
      } catch {
        failed.push(file.name || 'una foto');
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (failed.length) {
      showError('photo-error', `No se pudo abrir ${failed.join(', ')}. Prueba con fotos JPG o PNG. En iPhone, al elegirlas desde Fotos se convierten solas.`);
    }
    if (!S.photos.length) return;
    if (!S.selId) S.selId = S.photos[0].id;
    ['s-sheet', 's-compare', 's-pdf'].forEach(id => $(id).removeAttribute('inert'));
    if (first) {
      updateLayout({ deal: true, process: false });
      await processSelected({ withIntro: !S.introDone });
      S.introDone = true;
    } else {
      updateLayout();
    }
  }

  function removePhoto(id) {
    const i = S.photos.findIndex(p => p.id === id);
    if (i < 0) return;
    const [p] = S.photos.splice(i, 1);
    URL.revokeObjectURL(p.thumbUrl);
    if (S.srcCache && S.srcCache.id === id) S.srcCache = null;
    if (!S.photos.length) {
      S.selId = null; V.a = V.b = null; draw();
      ['s-sheet', 's-compare', 's-pdf'].forEach(k => $(k).setAttribute('inert', ''));
      setLayoutText('');
      $('total-info').textContent = '';
      updateLayout({ process: false });
      return;
    }
    if (S.selId === id) S.selId = S.photos[0].id;
    updateLayout();
  }

  $('dropzone').addEventListener('click', () => $('file').click());
  $('add').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  const dz = $('dropzone');
  ['dragenter', 'dragover'].forEach(t => dz.addEventListener(t, e => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(t => dz.addEventListener(t, () => dz.classList.remove('drag')));
  dz.addEventListener('drop', e => { e.preventDefault(); addFiles(e.dataTransfer.files); });

  $('photo-list').addEventListener('click', e => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const id = Number(b.closest('.photo-item').dataset.id);
    const p = S.photos.find(o => o.id === id);
    if (!p) return;
    const act = b.dataset.act;
    if (act === 'remove') { removePhoto(id); return; }
    if (act === 'less' || act === 'more') {
      p.copies = clamp(p.copies + (act === 'more' ? 1 : -1), 0, MAX_COPIES);
      p.fullSheet = false;
      updateLayout({ process: false });
      focusAgain(id, act);
      return;
    }
    p.rot = (p.rot + (act === 'rot-r' ? 90 : 270)) % 360;
    p.cache = null;
    S.selId = id;
    updateLayout();
    focusAgain(id, act);
  });
  // Al redibujar la lista, devolver el foco al mismo boton (teclado y lectores de pantalla)
  function focusAgain(id, act) {
    const el = document.querySelector(`.photo-item[data-id="${id}"] [data-act="${act}"]`);
    if (el && !el.disabled) el.focus();
  }

  $('bulk').addEventListener('click', e => {
    const b = e.target.closest('button[data-bulk]');
    if (!b || !S.layout) return;
    const sheet = b.dataset.bulk === 'sheet';
    S.photos.forEach(p => { p.fullSheet = sheet; p.copies = sheet ? S.layout.count : 1; });
    S.page = 0;
    updateLayout({ deal: true, process: false });
  });

  $('strip').addEventListener('click', e => {
    const b = e.target.closest('button[data-id]');
    if (!b) return;
    S.selId = Number(b.dataset.id);
    renderStrip();
    processSelected();
  });

  // --------------------------------------------------------- controles
  function setSeg(group, attr, value) {
    Array.from(group.querySelectorAll('button')).forEach((b, i) => {
      const on = b.dataset[attr] === String(value);
      b.setAttribute('aria-checked', on);
      if (on) group.style.setProperty('--seg-i', i);
    });
  }

  function updateStepper() {
    const count = S.mode === 'count';
    $('step-value').textContent = count ? S.count : fmt(S.width);
    $('step-unit').textContent = count ? (S.count === 1 ? 'tarjeta por hoja' : 'tarjetas por hoja') : 'cm de ancho';
    $('dec').disabled = count ? S.count <= 1 : S.width <= 2;
    $('inc').disabled = count ? S.count >= 60 : S.width >= 30;
  }

  function step(dir) {
    if (S.mode === 'count') S.count = clamp(S.count + dir, 1, 60);
    else S.width = clamp(Math.round((S.width + dir * 0.5) * 2) / 2, 2, 30);
    updateLayout();
  }

  $('paper').addEventListener('change', e => { S.paper = e.target.value; updateLayout(); });
  $('mode').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.dataset.mode === S.mode) return;
    S.mode = b.dataset.mode;
    if (S.mode === 'width' && S.layout) S.width = clamp(Math.round(S.layout.cardW * 2) / 2, 2, 30);
    setSeg($('mode'), 'mode', S.mode);
    updateLayout();
  });
  $('fit').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.dataset.fit === S.fit) return;
    S.fit = b.dataset.fit;
    setSeg($('fit'), 'fit', S.fit);
    updateLayout();
  });
  $('dec').addEventListener('click', () => step(-1));
  $('inc').addEventListener('click', () => step(1));
  $('marks').addEventListener('change', e => { S.marks = e.target.checked; invalidatePdf(); });

  const level = $('level');
  const paintLevel = () => { level.style.setProperty('--fill', `${level.value}%`); $('level-value').textContent = level.value; };
  let levelTimer = 0;
  level.addEventListener('input', () => {
    paintLevel();
    S.level = Number(level.value);
    invalidatePdf();
    clearTimeout(levelTimer);
    levelTimer = setTimeout(() => processSelected(), 260);
  });
  paintLevel();

  $('version').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    S.useEnh = b.dataset.v === '1';
    setSeg($('version'), 'v', b.dataset.v);
    invalidatePdf();
  });

  // ----------------------------------------------------------------- PDF
  function invalidatePdf() {
    $('result').hidden = true;
    showError('pdf-error', '');
  }

  async function makePdf() {
    const lay = S.layout, seq = sequence();
    if (!lay || !seq.length) return;
    const btn = $('make'), label = btn.querySelector('.btn-label');
    btn.disabled = true; btn.classList.add('busy');
    showError('pdf-error', '');
    const which = S.useEnh ? 'enh' : 'plain';
    const pagesCount = Math.ceil(seq.length / lay.count);
    const pages = [];
    let current = null; // tarjeta de la foto en curso; solo una en memoria
    try {
      for (let pg = 0; pg < pagesCount; pg++) {
        label.textContent = pagesCount > 1 ? `Creando hoja ${pg + 1} de ${pagesCount}` : 'Creando PDF';
        await nextFrame();
        const items = seq.slice(pg * lay.count, (pg + 1) * lay.count);
        const cards = [];
        for (const p of items) {
          if (!current || current.id !== p.id) {
            const r = await renderCard(p, which);
            current = { id: p.id, canvas: r[which] };
          }
          cards.push(current.canvas);
        }
        const page = buildPage(cards, lay, S.marks);
        const jpg = await new Promise((res, rej) => page.toBlob(b => (b ? res(b) : rej(new Error('jpeg'))), 'image/jpeg', 0.92));
        pages.push({ jpeg: new Uint8Array(await jpg.arrayBuffer()), w: page.width, h: page.height, pageW: lay.pageW, pageH: lay.pageH });
        page.width = page.height = 0; // liberar memoria
      }
      current = null;
      const pdf = pagesToPdf(pages);
      const paper = PAPERS[S.paper];
      const base = S.photos.length === 1
        ? (S.photos[0].name.replace(/\.[^.]+$/, '').replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]+/g, '').trim().replace(/\s+/g, '_') || 'tarjeta')
        : `tarjetas_${S.photos.length}fotos`;
      const fname = `${base}_${seq.length}x_${fmt(lay.cardW)}x${fmt(lay.cardH)}cm_${paper.name}${S.useEnh ? '_mejorada' : ''}.pdf`;
      if (S.pdfUrl) URL.revokeObjectURL(S.pdfUrl);
      S.pdfUrl = URL.createObjectURL(pdf);
      S.pdfFile = new File([pdf], fname, { type: 'application/pdf' });
      const dl = $('download');
      dl.href = S.pdfUrl; dl.download = fname;
      const canShare = !!(navigator.canShare && navigator.canShare({ files: [S.pdfFile] }));
      $('share').hidden = !canShare;
      dl.className = canShare ? 'secondary-btn' : 'primary-btn';
      $('result-file').textContent = `${fname} · ${pagesCount} ${pagesCount === 1 ? 'hoja' : 'hojas'} · ${(pdf.size / 1048576).toFixed(1).replace('.', ',')} MB`;
      const orient = lay.pageW > lay.pageH ? 'horizontal' : 'vertical';
      $('tips').innerHTML =
        `<li><b>Papel:</b> ${paper.label} (${fmt(paper.w)} × ${fmt(paper.h)} cm), orientación ${orient}.</li>` +
        '<li><b>Escala:</b> tamaño real o 100 %. No uses «Ajustar a la página».</li>' +
        '<li><b>Tipo de papel y calidad:</b> el del papel que uses, por ejemplo fotográfico, y calidad alta.</li>';
      const res = $('result');
      res.hidden = false;
      if (!reduced.matches) {
        Array.from(res.children).forEach((el, i) =>
          el.animate([{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }],
            { duration: 560, delay: i * 90, easing: EASE_CSS, fill: 'backwards' }));
      }
      res.scrollIntoView({ behavior: reduced.matches ? 'auto' : 'smooth', block: 'nearest' });
    } catch (err) {
      showError('pdf-error', 'No se pudo crear el PDF. Si el teléfono tiene poca memoria, cierra otras apps o reparte las fotos en varios PDF e inténtalo de nuevo.');
    } finally {
      btn.classList.remove('busy');
      label.textContent = 'Crear PDF';
      btn.disabled = false;
      // volver a dejar lista la foto que se esta comparando
      const sel = selected();
      if (sel && !sel.cache) processSelected();
    }
  }

  $('make').addEventListener('click', makePdf);
  $('share').addEventListener('click', async () => {
    if (!S.pdfFile) return;
    try {
      await navigator.share({ files: [S.pdfFile], title: 'Tarjetas para imprimir' });
    } catch (err) {
      if (err && err.name !== 'AbortError') $('download').click();
    }
  });

  // ------------------------------------------------------------- inicio
  updateStepper();
  renderSheet();
  sizeViewer();
  introPage();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) $('update').hidden = false;
    });
    $('reload').addEventListener('click', () => location.reload());
  }

  // Ganchos para pruebas automaticas
  window.__tarjetas = { S, V, layoutByCount, layoutByWidth, pagesToPdf, addFiles };
})();
