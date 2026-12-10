// 카드: 무엇을 찾든 그 자리에서 열리는 요약 창 (화면을 옮기지 않음)
// · 주문 카드: 한 주문의 모든 품목 · 손님 · 반품/교환 이력 · 같은 손님의 다른 주문 → 품목마다 반품·교환 접수
// · 제품 카드: 새상품 창고별 · 자산·대여 장비 · 진행 중인 물건 · 최근 입출고 → 입고·출고·제품 정보
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, formatPhone, dateString } from '../utils/formatter.js';
import { openModal } from './modal.js';
import { codeName } from '../services/dbService.js';
import { warehouseLabel } from './formParts.js';
import { navigate } from '../core/router.js';
import { isLineCancelled, ledgerBetween } from '../services/transactionService.js';
import { loadRma } from '../services/rmaService.js';
import { orderLinesOf, otherOrdersOf } from '../services/searchService.js';
import { loadUnits, productOf, phaseLabel } from '../services/unitService.js';
import { stockByProduct, holdingsByProduct, holdingTotal } from '../services/inventoryService.js';
import { loadAssets } from '../services/assetService.js';
import { loadRentalItems, loadRentals } from '../services/rentalService.js';

const e = escapeHtml;
const modelOf = (pid) => state.products.find((p) => p.id === pid)?.groupId || '';
const loading = (t = '불러오는 중') => `<div class="loading"><div class="spinner"></div>${e(t)}</div>`;
const rmaChip = (r) => `<span class="chip ${r.status === '처리완료' ? 'ok' : r.status === '취소' ? 'mute' : 'warn'}">${e(r.status)}</span>`;
const phaseChip = (u) => `<span class="chip ph-${e(u.phase)}">${e(phaseLabel(u.phase))}</span>`;

/** 물건 카드 (반품·수리·대여·자산) — unitView 를 늦게 불러 순환 참조를 피함 */
async function openUnitCard(id, onChanged) {
  const { openUnit } = await import('./unitView.js');
  openUnit(id, { onChanged });
}

// ---------------------------------------------------------------- 주문 카드
/**
 * 주문 카드. line = 주문 상세 한 줄 (검색 결과의 아무 줄이나) — 같은 상호·같은 주문번호 줄을 모두 모아 보여 줌
 */
export async function openOrderCard(line, { onChanged } = {}) {
  const m = openModal({ title: `주문 ${line.orderGroupNo || line.orderNo || line.id}`, wide: true, body: loading('주문을 읽는 중'), actions: [{ label: '닫기' }] });
  m.dialog.classList.add('card-modal');
  let current = line;

  const paint = async () => {
    const lines = await orderLinesOf(current);
    const ids = new Set(lines.map((o) => o.id));
    const rmas = (await loadRma(true)).filter((r) => ids.has(r.orderId));
    const info = await Promise.all(lines.map(async (o) => {
      const cancelled = o.status === '주문취소' || (o.txnId ? await isLineCancelled(o.txnId, o.line).catch(() => false) : false);
      const left = cancelled || o._archived ? 0 : o.qty - (o.returnedQty || 0);
      return { o, cancelled, left };
    }));
    const head = lines[0];
    const dates = [...new Set(lines.map((o) => o.bizDate))].sort();
    m.dialog.querySelector('.modal-head h2').textContent = `주문 ${head.orderGroupNo || head.orderNo || head.id}`;
    m.body.innerHTML = `
      <div class="oc-top"><span class="chip info">${e(codeName('COMPANY', head.companyCode) || '상호 없음')}</span> <span>${e(head.channel || '')}</span>
        <span class="td-sub">출고 ${e(dates.join(', '))}</span>${head._archived ? ` <span class="chip mute">${e(head._archived)}년 보관 · 보기만</span>` : ''}</div>
      <div class="oc-grid">
        <section class="oc-who">
          <h3 class="section-title">손님</h3>
          <div class="oc-name">${e(head.receiver || '–')}${head.buyer && head.buyer !== head.receiver ? ` <span class="td-sub">(주문자 ${e(head.buyer)})</span>` : ''}</div>
          <div class="num">${e(formatPhone(head.mobile))}${head.phone && head.phone !== head.mobile ? ` · ${e(formatPhone(head.phone))}` : ''}</div>
          <div class="td-sub">${e(head.address || '')}</div>
          ${head.deliveryMemo ? `<div class="td-sub">배송메시지: ${e(head.deliveryMemo)}</div>` : ''}
        </section>
        <section class="oc-items">
          <h3 class="section-title">품목 ${lines.length}개</h3>
          ${info.map(({ o, cancelled, left }) => `<div class="oc-line">
            <div class="grow"><strong>${e(modelOf(o.productId) || (o.productName || '').slice(0, 30))}</strong> × ${fmtNumber(o.qty)}
              ${cancelled ? '<span class="chip mute">출고 취소</span>' : o.returnedQty ? `<span class="chip warn">${e(o.status || '반품·교환')} ${fmtNumber(o.returnedQty)}개</span>` : '<span class="chip ok">출고</span>'}
              <div class="td-sub">${e((o.productName || '').slice(0, 60))}${o.orderNo && o.orderNo !== (head.orderGroupNo || '') ? ` · ${e(o.orderNo)}` : ''} · <a href="#" data-txn="${e(o.txnId)}">${e(o.txnId)}</a></div></div>
            <div class="oc-acts">${left > 0 ? `<button type="button" class="btn sm" data-rma="반품" data-oid="${e(o.id)}">반품 접수</button><button type="button" class="btn sm" data-rma="교환" data-oid="${e(o.id)}">교환 접수</button>` : ''}
              <button type="button" class="btn sm ghost" data-more="${e(o.id)}" title="출고 취소 · 대여로 등록 · 자세히">⋯</button></div>
          </div>`).join('')}
        </section>
      </div>
      ${rmas.length ? `<h3 class="section-title">이 주문의 반품·교환·AS</h3><div class="oc-list">${rmas.map((r) => `<button type="button" class="oc-row" data-unit="${e(r.id)}">
        <strong>${e(r.id)}</strong> <span>${e(r.type)} ${fmtNumber(r.qty)}개</span> <span class="td-sub">${e(codeName('RETURN_REASON', r.reasonCode) || '')} · 접수 ${e(r.acceptDate || '')}</span> <span class="spacer"></span>${rmaChip(r)} <span class="td-sub">물건 카드 ›</span></button>`).join('')}</div>` : ''}
      <h3 class="section-title">이 손님의 다른 주문 <span class="td-sub">(최근 석 달, 같은 휴대전화)</span></h3><div data-others class="td-sub">찾는 중…</div>`;
    // 같은 손님의 다른 주문은 뒤이어 채움 (카드는 먼저 보여 줌)
    otherOrdersOf(head).then((groups) => {
      const box = m.body.querySelector('[data-others]');
      if (!box) return;
      box.className = groups.length ? 'oc-list' : 'td-sub';
      box.innerHTML = groups.length ? groups.map((g) => `<button type="button" class="oc-row" data-order="${e(g.key)}">
        <span class="td-sub">${e(g.bizDate)}</span> <span class="chip info">${e(codeName('COMPANY', g.companyCode))}</span> <strong>${e(g.models.slice(0, 3).join(', '))}${g.models.length > 3 ? ' 외' : ''}</strong>
        <span class="td-sub">× ${fmtNumber(g.qty)}</span>${g.returned ? ' <span class="chip warn">반품·교환</span>' : ''}<span class="spacer"></span><span class="td-sub">열기 ›</span></button>`).join('') : '없음';
      box.__groups = groups;
    }).catch(() => { const box = m.body.querySelector('[data-others]'); if (box) box.textContent = '찾지 못했습니다.'; });
    m.body.__lines = lines;
  };

  const refresh = async () => { m.body.innerHTML = loading('다시 읽는 중'); await paint(); onChanged?.(); };
  m.body.addEventListener('click', async (ev) => {
    const lines = m.body.__lines || [];
    const txn = ev.target.closest('[data-txn]');
    if (txn) { ev.preventDefault(); const { openTxnDetail } = await import('../pages/transactions.js'); openTxnDetail(txn.dataset.txn, refresh); return; }
    const r = ev.target.closest('[data-rma]');
    if (r) { const o = lines.find((x) => x.id === r.dataset.oid); const { openRmaForm } = await import('../pages/orderSearch.js'); if (o) openRmaForm(o, r.dataset.rma, refresh); return; }
    const more = ev.target.closest('[data-more]');
    if (more) { const o = lines.find((x) => x.id === more.dataset.more); const { openOrderDetail } = await import('../pages/orderSearch.js'); if (o) openOrderDetail(o, refresh); return; }
    const u = ev.target.closest('[data-unit]');
    if (u) { openUnitCard(u.dataset.unit, refresh); return; }
    const og = ev.target.closest('[data-order]');
    if (og) {
      const g = (m.body.querySelector('[data-others]')?.__groups || []).find((x) => x.key === og.dataset.order);
      if (g) { current = g.lines[0]; m.body.innerHTML = loading('주문을 읽는 중'); m.body.scrollTop = 0; await paint(); }
    }
  });
  try { await paint(); } catch (err) { m.body.innerHTML = `<div class="notice error">${e(err.message)}</div>`; }
  return m;
}

// ---------------------------------------------------------------- 제품 카드
export async function openProductCard(productId) {
  const p = state.products.find((x) => x.id === productId);
  if (!p) return null;
  const m = openModal({
    title: `${p.groupId || p.id}`, wide: true, body: loading('제품 현황을 읽는 중'),
    actions: [
      { label: '닫기' },
      { label: '제품 정보', onClick: () => { setTimeout(() => navigate(`#/products?open=${encodeURIComponent(p.id)}`), 0); } },
      { label: '출고하기', onClick: () => { state.draft = { tab: 'out', items: [{ productId: p.id, qty: 1 }], from: '제품 카드' }; setTimeout(() => navigate('#/transactions?tab=out'), 0); } },
      { label: '입고하기', variant: 'primary', onClick: () => { state.draft = { tab: 'in', type: 'IN_GENERAL', items: [{ productId: p.id, qty: 1 }], from: '제품 카드' }; setTimeout(() => navigate('#/transactions?tab=in'), 0); } },
    ],
  });
  m.dialog.classList.add('card-modal');
  const whs = state.warehouses.filter((w) => w.active !== 'N');
  const s = stockByProduct().get(p.id) || { total: 0, byWarehouse: {} };
  const paintTop = (h) => `
    <div class="td-sub" style="margin-bottom:10px">${e(p.name)}<br>${e(codeName('BRAND', p.brandCode))} · ${e(codeName('CATEGORY', p.categoryCode))}${p.barcode ? ` · 바코드 ${e(p.barcode)}` : ''}${p.safetyStock ? ` · 안전재고 ${fmtNumber(p.safetyStock)}` : ''}${p.active === 'N' ? ' · <span class="chip mute">사용 중지</span>' : ''}</div>
    <div class="pc-nums">
      <div class="pc-num"><div class="label">새상품</div><div class="value num ${s.total <= 0 ? 'diff-neg' : ''}">${fmtNumber(s.total)}</div>
        <div class="pc-chips">${whs.map((w) => `<span class="chip ${(s.byWarehouse[w.id] || 0) < 0 ? 'danger' : (s.byWarehouse[w.id] || 0) > 0 ? 'info' : 'mute'}">${e(w.name)} ${fmtNumber(s.byWarehouse[w.id] || 0)}</span>`).join('')}</div></div>
      <div class="pc-num"><div class="label">자산 · 대여 장비</div><div class="value num">${h ? fmtNumber((h.assets || 0) + (h.rental || 0)) : '…'}</div>
        <div class="pc-chips">${h ? Object.entries(h.byStatus).map(([st, n]) => `<a class="chip info" href="#/assets?pid=${encodeURIComponent(p.id)}&status=${encodeURIComponent(st)}" data-close-card>${e(codeName('ASSET_STATUS', st))} ${fmtNumber(n)}</a>`).join('') + (h.rental ? `<span class="chip mute">대여 장비 ${fmtNumber(h.rental)}${h.rentalOut ? ` (대여 중 ${fmtNumber(h.rentalOut)})` : ''}</span>` : '') || '<span class="td-sub">없음</span>' : ''}</div></div>
      <div class="pc-num pc-all"><div class="label">총 보유 (참고)</div><div class="value num">${h !== undefined ? fmtNumber(holdingTotal(s.total, h)) : '…'}</div><div class="td-sub">새상품 + 자산 + 대여 장비</div></div>
    </div>`;
  m.body.innerHTML = `${paintTop(undefined)}<div data-rest>${loading()}</div>`;
  try {
    await Promise.all([loadAssets(), loadRentalItems(), loadRentals()]);
    const h = holdingsByProduct().get(p.id) || { assets: 0, byStatus: {}, assetWh: {}, rental: 0, rentalOut: 0 };
    const from = new Date(); from.setDate(from.getDate() - 29);
    const [{ units }, lines] = await Promise.all([loadUnits(), ledgerBetween(dateString(from), dateString())]);
    const open = units.filter((u) => u.phase !== 'done' && productOf(u)?.id === p.id);
    const moves = lines.filter((l) => l.productId === p.id).sort((a, b) => (b.createdAt + b.txnId).localeCompare(a.createdAt + a.txnId)).slice(0, 10);
    m.body.innerHTML = `${paintTop(h)}
      <h3 class="section-title">진행 중인 물건 <span class="td-sub">(반품·검수·수리·대여·리퍼)</span></h3>
      ${open.length ? `<div class="oc-list">${open.slice(0, 12).map((u) => `<button type="button" class="oc-row" data-unit="${e(u.id)}"><strong>${e(u.id)}</strong> <span class="chip mute">${e(u.kind)}</span> ${phaseChip(u)} <span class="td-sub">${e(String(u.status || '').slice(0, 50))}</span><span class="spacer"></span><span class="td-sub">물건 카드 ›</span></button>`).join('')}</div>` : '<p class="td-sub">없음</p>'}
      <h3 class="section-title">최근 입출고 <span class="td-sub">(30일)</span></h3>
      ${moves.length ? `<div class="oc-list">${moves.map((l) => `<button type="button" class="oc-row ${l.cancelled === 'Y' ? 'cancelled' : ''}" data-txn="${e(l.txnId)}"><span class="td-sub">${e(l.bizDate)}</span> <span>${e(codeName('TXN_TYPE', l.type))}</span> <span class="td-sub">${e(warehouseLabel(l.warehouseId))}${l.memo ? ` · ${e(String(l.memo).slice(0, 30))}` : ''}</span><span class="spacer"></span><strong class="num ${l.qty < 0 ? 'diff-neg' : ''}">${l.qty > 0 ? '+' : ''}${fmtNumber(l.qty)}</strong></button>`).join('')}</div>` : '<p class="td-sub">없음</p>'}`;
  } catch (err) { m.body.querySelector('[data-rest]')?.replaceChildren(Object.assign(document.createElement('div'), { className: 'notice error', textContent: err.message })); }
  m.body.addEventListener('click', async (ev) => {
    if (ev.target.closest('[data-close-card]')) { m.close(); return; }
    const u = ev.target.closest('[data-unit]');
    if (u) { openUnitCard(u.dataset.unit); return; }
    const t = ev.target.closest('[data-txn]');
    if (t) { const { openTxnDetail } = await import('../pages/transactions.js'); openTxnDetail(t.dataset.txn); }
  });
  return m;
}

