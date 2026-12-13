// HTML building: escaping, page layout, inline-SVG charts. No client script.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for HTML element content and quoted attribute values. */
export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

/** Tagged template: interpolations are escaped unless wrapped with raw(). */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new Raw(out);
}

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

export const raw = (s) => new Raw(String(s));

function render(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
}

export const ACCENTS = { tabele: '#047857', tekst: '#4f46e5', prezentacije: '#a23677', skripta: '#a4461a', xmlviewer: '#0369a1' };

export function page({ lang = 'en', title, body, nav = '', bodyClass = '' }) {
  return `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/static/style.css">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
</head>
<body${bodyClass ? ` class="${esc(bodyClass)}"` : ''}>
<header class="top"><a class="brand" href="/${lang === 'bs' ? '?lang=bs' : ''}">Dokumenti</a>${render(nav)}</header>
<main>
${render(body)}
</main>
</body>
</html>`;
}

// ---------- charts ----------

const fmtShort = (d) => d.slice(5); // MM-DD

/**
 * Multi-series line chart over days. series: [{ name, color, values: Map(day -> n) }].
 * Every point carries an SVG <title> as a hover tooltip (works without script).
 */
export function lineChart(days, series, { width = 1100, height = 240, label = '' } = {}) {
  const padL = 36, padR = 8, padT = 10, padB = 22;
  const W = width - padL - padR, H = height - padT - padB;
  let max = 1;
  for (const s of series) for (const d of days) max = Math.max(max, s.values.get(d) || 0);
  const nice = niceMax(max);
  const x = (i) => padL + (days.length <= 1 ? W / 2 : (i * W) / (days.length - 1));
  const y = (v) => padT + H - (v / nice) * H;
  const parts = [];
  for (const t of [0, nice / 2, nice]) {
    parts.push(`<line x1="${padL}" x2="${padL + W}" y1="${y(t)}" y2="${y(t)}" stroke="#e3e8f0" stroke-width="1"/>`);
    parts.push(`<text x="${padL - 6}" y="${y(t) + 4}" text-anchor="end" class="ax">${esc(fmtNum(t))}</text>`);
  }
  const step = Math.max(1, Math.ceil(days.length / 8));
  days.forEach((d, i) => {
    const last = i === days.length - 1;
    if ((i % step === 0 && days.length - 1 - i >= step / 2) || last) {
      const anchor = i === 0 ? 'start' : last ? 'end' : 'middle';
      parts.push(`<text x="${x(i)}" y="${height - 6}" text-anchor="${anchor}" class="ax">${esc(fmtShort(d))}</text>`);
    }
  });
  for (const s of series) {
    const pts = days.map((d, i) => `${x(i).toFixed(1)},${y(s.values.get(d) || 0).toFixed(1)}`).join(' ');
    parts.push(`<polyline points="${pts}" fill="none" stroke="${esc(s.color)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
    days.forEach((d, i) => {
      const v = s.values.get(d) || 0;
      parts.push(`<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="6" fill="transparent"><title>${esc(`${s.name} ${d}: ${v}`)}</title></circle>`);
    });
  }
  return raw(`<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${parts.join('')}</svg>`);
}

/** A small horizontal bar for use inside a table cell. */
export function bar(value, max, color = '#4a566b', width = 120) {
  const w = max > 0 ? Math.max(value > 0 ? 2 : 0, Math.round((value / max) * width)) : 0;
  return raw(`<svg class="bar" width="${width}" height="10" viewBox="0 0 ${width} 10" aria-hidden="true"><rect x="0" y="1" width="${width}" height="8" rx="4" fill="#eef1f6"/><rect x="0" y="1" width="${w}" height="8" rx="4" fill="${esc(color)}"/></svg>`);
}

function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return v;
}

export const fmtNum = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
