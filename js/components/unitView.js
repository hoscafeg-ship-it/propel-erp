// 물건 카드: 라벨을 찍거나 번호를 누르면 뜨는 창 (PC·휴대폰 공통)
// 지금 단계 · 다음 할 일 · 처음부터 지금까지의 이력 · 관련 번호 · 라벨 인쇄
import { escapeHtml } from '../utils/formatter.js';
import { openModal, toast } from './modal.js';
import { codeName } from '../services/dbService.js';
import { findUnit, detailEvents, productOf, phaseLabel, PHASES, daysSince } from '../services/unitService.js';

/** 단계 막대: 지나온 단계는 채우고 지금 단계는 강조 */
function phaseBar(u) {
  const flow = u.kind === '대여' ? ['inspect', 'repair', 'ready', 'rented'] : ['pickup', 'inspect', 'repair', 'ready', 'done'];
  const cur = flow.indexOf(u.phase);
  return `<ol class="phase-bar">${flow.map((k, i) => `<li class="${i < cur ? 'past' : ''} ${i === cur ? 'now' : ''}">${escapeHtml(phaseLabel(k))}</li>`).join('')}</ol>`;
}

/**
 * input = 라벨 번호·QR 주소·물건 객체. opts.mobile = 휴대폰 화면 (다음 할 일은 PC 화면으로 넘어가서 처리)
 */
export async function openUnit(input, { mobile = false, onPc = null } = {}) {
  let u = typeof input === 'object' ? input : null;
  if (!u) {
    try { u = await findUnit(input, { force: true }); } catch (e) { toast(e.message, 'error'); return null; }
    if (!u) { toast(`"${String(input).slice(0, 40)}" 라벨에 해당하는 물건을 찾지 못했습니다.`, 'error'); return null; }
  }
  const p = productOf(u);
  const r = u.rma;
  const row = (k, v) => (v ? `<div class="uv-row"><span>${k}</span><b>${escapeHtml(String(v))}</b></div>` : '');
  const ids = [r?.id, ...u.insps.map((q) => q.id), ...u.repairs.map((s) => s.id), ...u.assets.map((a) => a.id), ...u.rentals.map((x) => x.id)].filter(Boolean);
  const m = openModal({
    title: `${u.kind} ${u.id}`,
    wide: !mobile,
    body: `<div class="uv">
      <div class="uv-head">
        <div><div class="uv-model">${escapeHtml(p?.groupId || u.item?.model || '')}</div><div class="uv-name">${escapeHtml(p?.name || u.title || '')}</div></div>
        <span class="uv-phase ph-${u.phase}${u.late ? ' late' : ''}">${escapeHtml(phaseLabel(u.phase))}</span>
      </div>
      ${phaseBar(u)}
      <div class="uv-status"><strong>지금:</strong> ${escapeHtml(u.status)}${u.last ? ` <span class="td-sub">· 마지막 변화 ${escapeHtml(u.last.slice(0, 10))} (${daysSince(u.last)}일 전)</span>` : ''}</div>
      ${u.next.length ? `<div class="uv-next">${u.next.map((n) => `<a class="btn primary" href="${escapeHtml(n.href)}" data-go>${escapeHtml(n.label)}</a>`).join('')}${mobile ? '<span class="td-sub">PC 화면으로 넘어가 처리합니다</span>' : ''}</div>` : ''}
      <div class="uv-grid">
        <div>
          <h3 class="section-title">진행 이력</h3>
          <ol class="uv-timeline" data-tl>${timeline(u.events)}</ol>
        </div>
        <div>
          <h3 class="section-title">정보</h3>
          <div class="uv-info">
            ${r ? `${row('접수', `${r.acceptDate} · ${codeName('COMPANY', r.companyCode)} ${r.channel || ''}`)}${row('고객', r.receiver)}${row('주문번호', r.orderNo)}${row('사유', [codeName('RETURN_REASON', r.reasonCode), r.reason].filter(Boolean).join(' · '))}${row('시리얼', r.serialNo)}${row('수량', r.qty > 1 ? `${r.qty}개` : '')}` : ''}
            ${u.item ? `${row('장비', [u.item.brand, u.item.item, u.item.model].filter(Boolean).join(' '))}${row('위치', u.item.location)}${row('장비 상태', u.item.condition)}${row('대여비(일)', u.item.priceDay)}` : ''}
            ${u.assets.map((a) => row(`자산 ${a.id}`, `${codeName('ASSET_STATUS', a.status)}${a.identifier ? ` · ${a.identifier}` : ''}${a.state === '종료' ? ` · 종료(${a.closeReason || ''})` : ''}`)).join('')}
            ${row('관련 번호', ids.join(', '))}
          </div>
        </div>
      </div>
    </div>`,
    actions: [{ label: '닫기' }, {
      label: '라벨 인쇄 (A4)', onClick: async () => { const { printUnitLabels } = await import('./unitLabel.js'); await printUnitLabels([u]); return false; },
    }],
  });
  m.body.addEventListener('click', (e) => {
    const a = e.target.closest('[data-go]'); if (!a) return;
    m.close();
    if (mobile && onPc) { e.preventDefault(); onPc(a.getAttribute('href')); }
  });
  detailEvents(u).then((ev) => { const tl = m.body.querySelector('[data-tl]'); if (tl) tl.innerHTML = timeline(ev); }).catch(() => { /* 기본 이력 유지 */ });
  return m;
}

function timeline(ev) {
  if (!ev.length) return '<li class="td-sub">기록된 이력이 없습니다.</li>';
  return ev.slice().reverse().map((e, i) => `<li class="${i === 0 ? 'latest' : ''}"><div class="uv-when">${escapeHtml(e.at.slice(0, 10))}${e.at.length > 10 ? ` <small>${escapeHtml(e.at.slice(11, 16))}</small>` : ''}</div>
    <div><b>${escapeHtml(e.what)}</b>${e.detail ? `<div class="td-sub">${escapeHtml(e.detail)}</div>` : ''}${e.ref ? `<div class="td-sub">${escapeHtml(e.ref)}</div>` : ''}</div></li>`).join('');
}

export { PHASES };
