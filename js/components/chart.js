// 간단한 SVG 차트 (외부 라이브러리 없이)
import { escapeHtml, fmtNumber } from '../utils/formatter.js';

/** 꺾은선: points = [{ label, value }] */
export function lineChart(points, { height = 200, unit = '', suffix = '' } = {}) {
  if (!points.length) return '';
  const W = 640, H = height, pl = 48, pr = 16, pt = 16, pb = 28;
  const vals = points.map((p) => p.value);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (min === max) { min -= 1; max += 1; }
  const x = (i) => pl + (points.length === 1 ? 0 : (i * (W - pl - pr)) / (points.length - 1));
  const y = (v) => pt + (H - pt - pb) * (1 - (v - min) / (max - min));
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const ticks = [min, (min + max) / 2, max];
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="재고 추이">
    ${ticks.map((t) => `<line x1="${pl}" x2="${W - pr}" y1="${y(t)}" y2="${y(t)}" stroke="#E2E7EE"/><text x="${pl - 8}" y="${y(t) + 4}" text-anchor="end">${fmtNumber(Math.round(t))}</text>`).join('')}
    <path d="${path} L${x(points.length - 1)} ${H - pb} L${pl} ${H - pb} Z" fill="#1E9E5A" fill-opacity=".08"/>
    <path d="${path}" fill="none" stroke="#1E9E5A" stroke-width="2.5" stroke-linejoin="round"/>
    ${points.map((p, i) => `<circle class="pt" data-i="${i}" cx="${x(i)}" cy="${y(p.value)}" r="3.5" fill="#fff" stroke="#1E9E5A" stroke-width="2"/><text x="${x(i)}" y="${H - 8}" text-anchor="middle">${escapeHtml(p.label)}</text>`).join('')}
    ${points.map((p, i) => {
    // 점 둘레 넓은 투명 영역: 마우스를 정확히 점에 맞추지 않아도 값이 보이게
    const half = points.length === 1 ? 40 : (W - pl - pr) / (points.length - 1) / 2;
    const diff = i ? p.value - points[i - 1].value : null;
    const tip = [p.title || p.label, `${unit ? `${unit} ` : ''}${fmtNumber(p.value)}${suffix}`, diff == null ? '' : `전날보다 ${diff > 0 ? '+' : ''}${fmtNumber(diff)}`].filter(Boolean).join('\n');
    return `<rect class="hit" data-tip="${escapeHtml(tip)}" data-i="${i}" x="${x(i) - half}" y="${pt}" width="${half * 2}" height="${H - pt - pb}" fill="transparent"/>`;
  }).join('')}
  </svg></div>`;
}

// ---------- 값 풍선: [data-tip] 위에 마우스를 올리거나 눌렀을 때 ----------
let tipEl = null;
function showTip(target, ev) {
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'chart-tip'; document.body.append(tipEl); }
  const lines = target.getAttribute('data-tip').split('\n');
  tipEl.innerHTML = `<strong>${escapeHtml(lines[0])}</strong>${lines.slice(1).map((l) => `<div>${escapeHtml(l)}</div>`).join('')}`;
  tipEl.hidden = false;
  const svg = target.ownerSVGElement;
  svg?.querySelectorAll('.pt.hot').forEach((c) => c.classList.remove('hot'));
  svg?.querySelector(`.pt[data-i="${target.dataset.i}"]`)?.classList.add('hot');
  const r = target.getBoundingClientRect();
  const px = ev?.clientX ?? r.left + r.width / 2; const py = ev?.clientY ?? r.top;
  const w = tipEl.offsetWidth || 140;
  tipEl.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, px - w / 2))}px`;
  tipEl.style.top = `${Math.max(8, py - (tipEl.offsetHeight || 60) - 14)}px`;
}
function hideTip(target) {
  if (tipEl) tipEl.hidden = true;
  target?.ownerSVGElement?.querySelectorAll('.pt.hot').forEach((c) => c.classList.remove('hot'));
}
if (typeof document !== 'undefined') {
  document.addEventListener('mouseover', (e) => { const t = e.target.closest?.('[data-tip]'); if (t) showTip(t, e); });
  document.addEventListener('mousemove', (e) => { const t = e.target.closest?.('[data-tip]'); if (t) showTip(t, e); });
  document.addEventListener('mouseout', (e) => { const t = e.target.closest?.('[data-tip]'); if (t && !t.contains(e.relatedTarget)) hideTip(t); });
  // 휴대폰: 누르면 보이고, 다른 곳을 누르면 사라짐
  document.addEventListener('click', (e) => { const t = e.target.closest?.('[data-tip]'); if (t) showTip(t, e); else if (tipEl && !tipEl.hidden) hideTip(); });
}

/** 가로 막대 목록: items = [{ label, value, sub }] */
export function barList(items) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return items.map((i) => `<div class="bar-row"><span>${escapeHtml(i.label)}</span><span class="bar-track"><b style="width:${Math.max(0, (i.value / max) * 100)}%"></b></span><span class="num" style="text-align:right">${fmtNumber(i.value)}${i.sub ? ` <span class="td-sub">${escapeHtml(i.sub)}</span>` : ''}</span></div>`).join('');
}

/** 일별 입고·출고 막대 (두 계열 나란히): rows = [{ label, a, b }] */
export function dualBarChart(rows, { aLabel = '입고', bLabel = '출고', height = 220 } = {}) {
  if (!rows.length) return '';
  const W = 760, H = height, pl = 44, pr = 12, pt = 14, pb = 30;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.a, r.b)));
  const cw = (W - pl - pr) / rows.length;
  const bw = Math.max(1.5, Math.min(14, cw * 0.38));
  const y = (v) => pt + (H - pt - pb) * (1 - v / max);
  const step = Math.ceil(rows.length / 12);
  return `<div class="chart"><div class="legend" style="display:flex;gap:14px;font-size:12.5px;color:var(--ink-2);margin-bottom:6px"><span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#1E9E5A;margin-right:5px"></i>${escapeHtml(aLabel)}</span><span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#D98E04;margin-right:5px"></i>${escapeHtml(bLabel)}</span></div>
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(aLabel)}·${escapeHtml(bLabel)} 수량">
    ${[0, 0.5, 1].map((f) => { const v = Math.round(max * f); return `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" stroke="#E2E7EE"/><text x="${pl - 6}" y="${y(v) + 4}" text-anchor="end">${fmtNumber(v)}</text>`; }).join('')}
    ${rows.map((r, i) => { const x = pl + i * cw + cw / 2; return `${r.a ? `<rect x="${x - bw}" y="${y(r.a)}" width="${bw}" height="${H - pb - y(r.a)}" fill="#1E9E5A" rx="1"/>` : ''}${r.b ? `<rect x="${x}" y="${y(r.b)}" width="${bw}" height="${H - pb - y(r.b)}" fill="#D98E04" rx="1"/>` : ''}${(rows.length - 1 - i) % step === 0 ? `<text x="${x}" y="${H - 10}" text-anchor="middle">${escapeHtml(r.label)}</text>` : ''}<rect class="hit" data-tip="${escapeHtml(`${r.title || r.label}\n${aLabel} ${fmtNumber(r.a)}\n${bLabel} ${fmtNumber(r.b)}`)}" x="${pl + i * cw}" y="${pt}" width="${cw}" height="${H - pt - pb}" fill="transparent"/>`; }).join('')}
  </svg></div>`;
}
