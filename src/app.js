// UI: form → live preview → PDF download. Everything runs in the browser;
// nobody's details leave their machine.

import * as hb from '../vendor/harfbuzzjs/index.mjs';
import bidiFactory from '../vendor/bidi-js/bidi.min.mjs';
import * as PDFLib from '../vendor/pdf-lib/pdf-lib.esm.min.js';
import { createEngine } from './engine.js';
import { LANGUAGES, FIELDS, CARD_SIZES } from './card.js';
import { FORMATS } from './formats.js';
import { buildPdf, fileName } from './pdf.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'ocha-business-card:v1';

const engine = await createEngine({
  hb, bidiFactory,
  loadBytes: async (file) => {
    const res = await fetch(new URL(`../fonts/${file}`, import.meta.url));
    if (!res.ok) throw new Error(`Could not load font ${file} (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  },
});

// ---- Tabs -------------------------------------------------------------------
const tabs = [...document.querySelectorAll('.mode-tab')];
tabs.forEach((tab) => tab.addEventListener('click', () => selectTab(tab)));
tabs.forEach((tab, i) => tab.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  selectTab(next); next.focus();
}));
function selectTab(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.classList.toggle('is-active', on);
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  }
}

// ---- Form -------------------------------------------------------------------
const langSelect = $('f-lang');
for (const [id, L] of Object.entries(LANGUAGES)) {
  langSelect.add(new Option(L.label, id));
}

// Format choice in two steps: how it is printed (Avery sheet or print shop),
// then the size (US or international). FORMATS holds one entry per pair.
const methodList = $('method-list');
const sizeList = $('size-list');
const METHODS = {
  sheet: { label: 'Print it yourself', hint: '10 cards on an Avery sheet' },
  pro:   { label: 'Send to a print shop', hint: 'One card with bleed and crop marks' },
};
const SIZE_LABELS = {
  sheet: {
    us:   { label: FORMATS['avery-8371'].label, hint: '10 cards on US Letter' },
    intl: { label: FORMATS['avery-c32011'].label, hint: '10 cards on A4' },
  },
  pro: {
    us:   { label: CARD_SIZES.us.label },
    intl: { label: CARD_SIZES.intl.label },
  },
};
const formatId = (method, size) =>
  Object.keys(FORMATS).find((id) => FORMATS[id].kind === method && FORMATS[id].card === size);

const radio = (name, value, { label, hint }) => {
  const el = document.createElement('label');
  el.innerHTML = `<input type="radio" name="${name}" value="${value}">
    <span><span>${label}</span>${hint ? `<span class="app-hint">${hint}</span>` : ''}</span>`;
  return el;
};
for (const [id, m] of Object.entries(METHODS)) methodList.append(radio('method', id, m));

// Size labels depend on the method (sheet names vs card sizes); the chosen size is kept.
function renderSizes(method, size) {
  sizeList.replaceChildren(...['us', 'intl'].map((id) => radio('size', id, SIZE_LABELS[method][id])));
  sizeList.querySelector(`input[value="${size}"]`).checked = true;
}

const state = loadState();
langSelect.value = state.lang;
for (const f of FIELDS) $(`f-${f.id}`).value = state.data[f.id] || '';
methodList.querySelector(`input[value="${FORMATS[state.format].kind}"]`).checked = true;
renderSizes(FORMATS[state.format].kind, FORMATS[state.format].card);

$('card-form').addEventListener('input', onChange);
methodList.addEventListener('change', () => {
  renderSizes(methodList.querySelector('input:checked').value, sizeList.querySelector('input:checked').value);
  onChange();
});
sizeList.addEventListener('change', onChange);
langSelect.addEventListener('change', onChange);

function readForm() {
  const data = {};
  for (const f of FIELDS) data[f.id] = $(`f-${f.id}`).value;
  return {
    lang: langSelect.value,
    format: formatId(methodList.querySelector('input:checked').value, sizeList.querySelector('input:checked').value),
    data,
  };
}

// ---- Preview ----------------------------------------------------------------
let current = null;   // last good layout
let seq = 0;
let timer = null;

function onChange() {
  clearTimeout(timer);
  timer = setTimeout(render, 120);
}

async function render() {
  const mine = ++seq;
  const s = readForm();
  saveState(s);
  const fmt = FORMATS[s.format];
  $('howto-sheet').hidden = fmt.kind !== 'sheet';
  $('howto-pro').hidden = fmt.kind !== 'pro';
  $('howto-avery').textContent = s.format === 'avery-8371' ? 'Avery 8371' : 'Avery C32011';
  $('f-units').dir = $('f-address').dir = $('f-firstName').dir = $('f-lastName').dir = $('f-title').dir =
    LANGUAGES[s.lang].dir;

  // No Chinese card (removed 15 Dec 2026), but Chinese characters typed on any
  // card still print, with the Noto Sans SC fallback font.
  if (/[⺀-鿿]/.test(Object.values(s.data).join(''))) {
    showFit('status', 'Loading Chinese font…');
  }
  let card;
  try {
    card = await engine.layout(s.data, fmt.card, s.lang);
  } catch (err) {
    console.error(err);
    showFit('error', 'Something went wrong preparing the card. Reload the page and try again.');
    return;
  }
  if (mine !== seq) return; // a newer edit is already rendering
  current = { card, ...s };
  $('preview').innerHTML = cardSvg(card);
  $('preview-caption').textContent = `Preview · ${card.size.label}`;
  reportFit(card, s.data);
}

function cardSvg(card) {
  const { w, h } = card.size;
  const l = card.logo;
  const overSet = new Set(card.over);
  const paths = (list, fill) => list.map((d) => `<path fill="${fill}" d="${d}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false">
    <g transform="translate(${l.x} ${l.y}) scale(${l.scale})">${paths(l.paths, '#009EDB')}</g>
    ${paths(card.brand, '#009EDB')}${paths(card.fits ? card.ink : card.ink.filter((d) => !overSet.has(d)), '#000')}${card.fits ? '' : limitMarks(card)}
  </svg>`;
}

// A refused card: the lines that don't fit turn red, so people can see what
// to shorten. A line that is too wide also gets the right limit as a dashed
// line. (No line for the bottom limit: it is measured to the baseline, so it
// would cross the red text like a strikethrough.)
function limitMarks(card) {
  const { x } = card.limits;
  const { h } = card.size;
  // The App Kit's error colour (inline SVG, so the CSS variable applies).
  const red = 'var(--err)';
  const dash = 'stroke-width="0.6" stroke-dasharray="2 1.5" fill="none"';
  const wide = card.problems.some((p) => p.kind === 'width');
  return `<g style="stroke:${red}" ${dash}>
    ${wide ? `<line x1="${x}" y1="0" x2="${x}" y2="${h}"/>` : ''}
  </g>${card.over.map((d) => `<path style="fill:${red}" d="${d}"/>`).join('')}`;
}

const FIELD_NAMES = {
  name: 'name', title: 'job title', units: 'unit lines', office: 'office phone',
  mobile: 'mobile phone', email: 'email', address: 'address lines',
};

function reportFit(card, data) {
  const download = $('download');
  const empty = !FIELDS.some((f) => (data[f.id] || '').trim());
  const missing = card.problems.find((p) => p.kind === 'glyph');
  if (empty) {
    download.disabled = true;
    showFit('status', 'Fill in your details to see your card.');
    return;
  }
  if (!card.fits) {
    download.disabled = true;
    const wide = card.problems.find((p) => p.kind === 'width');
    showFit('error', wide
      ? `Your ${FIELD_NAMES[wide.field]} is too long for the card, even with smaller text. Please shorten it. In the preview, the line in red goes past the dashed line.`
      : 'There is too much text for the card, even with smaller text. Please shorten the job title, unit or address lines. In the preview, the lines in red don’t fit.');
    return;
  }
  download.disabled = false;
  if (missing) {
    showFit('warning', `Some characters in the ${FIELD_NAMES[missing.field]} can’t be printed with the OCHA fonts. Check the preview.`);
  } else if (card.scale < 1) {
    const pct = Math.round(card.scale * 100);
    const fix = { width: 'shortening a line', height: 'removing a line', both: 'shortening the text' }[card.shrinkCause];
    showFit('warning', `The text was reduced to ${pct}% to fit. It is still readable, but ${fix} will print it at full size.`);
  } else {
    showFit('status', 'Your card fits. Ready to download.');
  }
}

function showFit(kind, msg) {
  const box = $('fit');
  box.className = `cd-alert cd-alert--${kind}`;
  box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  $('fit-msg').textContent = msg;
  box.hidden = false;
}

// ---- Download ---------------------------------------------------------------
// Inside the brand.unocha.org embed, downloads are blocked: Frontify's iframe
// sandbox has no `allow-downloads`, so a download link silently does nothing.
// It does allow popups that escape the sandbox, so when embedded we open the
// PDF in a new tab instead, where people print or save it. Don't remove this
// unless the embed's sandbox gains `allow-downloads`.
// .is-framed is set by the head script in index.html (inside an iframe only, not ?embed=1).
const EMBEDDED = document.documentElement.classList.contains('is-framed');

$('download').addEventListener('click', async () => {
  if (!current || !current.card.fits) return;
  const btn = $('download');
  btn.disabled = true;
  // Open the tab now, while the click still counts as a user action; popup
  // blockers refuse window.open after the PDF has been built asynchronously.
  const tab = EMBEDDED ? window.open('', '_blank') : null;
  if (EMBEDDED && !tab) {
    btn.disabled = false;
    showFit('error', 'Your browser blocked the new tab with your PDF. Allow pop-ups for this page and try again.');
    return;
  }
  try {
    const bytes = await buildPdf(PDFLib, current.card, current.format, {
      title: `OCHA business card — ${current.data.firstName} ${current.data.lastName}`.trim(),
    });
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    if (tab) {
      tab.location.href = url;
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName(current.data, current.format, current.lang);
      document.body.append(a);
      a.click();
      a.remove();
    }
    // Long enough for a slow tab to finish loading the PDF.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    console.error(err);
    tab?.close();
    showFit('error', 'The PDF could not be created. Reload the page and try again.');
  } finally {
    btn.disabled = false;
  }
});

// ---- Remember the last card on this device (convenience only) ---------------
function loadState() {
  const fallback = { lang: 'en', format: 'avery-8371', data: {} };
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    // A language that was removed (Chinese, Dec 2026) falls back to English
    // without losing what the person typed.
    if (s && FORMATS[s.format]) return { ...s, data: s.data || {}, lang: LANGUAGES[s.lang] ? s.lang : 'en' };
  } catch { /* storage blocked or empty */ }
  return fallback;
}
function saveState(s) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* storage blocked */ }
}

render();
