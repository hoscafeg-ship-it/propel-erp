// ③ 재고관리: 제품×창고 현재고, 안전재고 비교, 제품별 변동 이력, 재고 재계산
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast } from '../components/modal.js';
import { codeOptions, qtyHtml, warehouseLabel, productLabel } from '../components/formParts.js';
import { stockByProduct, safetyStatus, baseWarehouse, holdingsByProduct, holdingTotal } from '../services/inventoryService.js';
import { loadAssets } from '../services/assetService.js';
import { loadRentalItems, loadRentals } from '../services/rentalService.js';
import { ledgerBetween, recalcPreview, recalcApply } from '../services/transactionService.js';
import { buildForecast, daysLeftLabel } from '../services/forecastService.js';
import { getSetting, setSetting } from '../services/dbService.js';
import { navigate } from '../core/router.js';
import { codeName } from '../services/dbService.js';
import { toCsv, downloadText } from '../utils/exporter.js';
import { openTxnDetail } from './transactions.js';

let f = { q: '', brand: '', category: '', show: 'stocked' };
let page = 1;
let view = 'product'; // product(제품별) | wh(창고별)
let selWh = '';
let unsubscribe = null;
let forecast = null; // 소진 예상 계산 결과 (화면을 열 때마다 새로 계산)
let holdReady = false; // 자산·대여 장비를 불러왔는지 (불러오기 전에는 "…")
/** 지금 목록 제품 중 검수 대기·수리 중인 반품 물건 수 (재고·자산에 아직 안 잡힘) */
function workingCount(list) {
  if (!state.inspections || !state.repairs) return 0;
  const ids = new Set(list.map((r) => r.p?.id).filter(Boolean));
  const q = state.inspections.filter((x) => x.status === '대기' && x.sourceType !== '대여' && ids.has(x.productId)).length;
  const s = state.repairs.filter((x) => ['진행', '수리완료'].includes(x.status) && x.sourceType !== '대여' && ids.has(x.productId)).length;
  return q + s;
}
let hold = null; // 제품ID → 자산·대여 장비 수 (새상품 재고와 따로)

const holdOf = (pid) => hold?.get(pid) || null;
const hasOther = (h) => !!h && (h.assets > 0 || h.rental > 0);
const ASSET_ORDER = ['REFURB', 'USED', 'DISPLAY', 'SAMPLE', 'NEW', 'MISSING_PART', 'ETC'];
const statusEntries = (byStatus) => Object.entries(byStatus || {})
  .sort((a, b) => ((ASSET_ORDER.indexOf(a[0]) + 1) || 99) - ((ASSET_ORDER.indexOf(b[0]) + 1) || 99));
/** 자산·대여 장비 칸: 상태별 숫자 (누르면 그 제품 자산 목록으로) */
function otherChips(p, h) {
  if (!holdReady) return '<span class="td-sub">…</span>';
  if (!hasOther(h)) return '<span class="td-sub">–</span>';
  return `<div class="hold-chips">${statusEntries(h.byStatus).map(([st, n]) => `<a class="chip info" href="#/assets?pid=${encodeURIComponent(p.id)}&status=${encodeURIComponent(st)}" title="이 제품 ${escapeHtml(codeName('ASSET_STATUS', st))} 자산 보기">${escapeHtml(codeName('ASSET_STATUS', st))} ${fmtNumber(n)}</a>`).join('')}${h.rental ? `<a class="chip mute" href="#/rentals" title="새상품 재고에서 빠진 대여용 장비">대여 장비 ${fmtNumber(h.rental)}${h.rentalOut ? ` <small>(대여 중 ${fmtNumber(h.rentalOut)})</small>` : ''}</a>` : ''}</div>`;
}
const assetText = (h) => statusEntries(h?.byStatus).map(([st, n]) => `${codeName('ASSET_STATUS', st)} ${n}`).join(', ');

function rows() {
  const q = f.q.trim().toLowerCase();
  return rows.all()
    .filter(({ p, s, by, h }) => (!f.brand || p.brandCode === f.brand) && (!f.category || p.categoryCode === f.category)
      && (f.show === 'all' || (f.show === 'stocked' && (s.total !== 0 || hasOther(h))) || (f.show === 'asset' && hasOther(h)) || (f.show === 'low' && (s.totalLow || s.baseLow)) || (f.show === 'zero' && s.total === 0) || (f.show === 'neg' && (s.total < 0 || Object.values(by).some((q) => q < 0))))
      && (!q || [p.id, p.name, p.groupId, p.barcode].some((v) => String(v).toLowerCase().includes(q))))
    .sort((a, b) => (a.p.groupId || a.p.id).localeCompare(b.p.groupId || b.p.id));
}
/** 거르지 않은 전체 (창고별 보기에서 창고 기준으로 다시 거름). h = 자산·대여 장비, all = 총 보유 (새상품 + 자산 + 대여 장비) */
rows.all = () => {
  const map = stockByProduct();
  hold = holdReady ? holdingsByProduct() : null;
  return state.products.filter((p) => p.active !== 'N' || (map.get(p.id)?.total || 0) !== 0 || hasOther(holdOf(p.id)))
    .map((p) => { const s = safetyStatus(p, map); const h = holdOf(p.id); return { p, s, by: map.get(p.id)?.byWarehouse || {}, h, all: holdingTotal(s.total, h) }; });
};

async function openHistory(p) {
  const m = openModal({ title: `${p.name} · 재고 변동 이력`, wide: true, body: '<div class="loading"><div class="spinner"></div></div>', actions: [{ label: '닫기' }] });
  const from = new Date(); from.setFullYear(from.getFullYear() - 1);
  const lines = (await ledgerBetween(dateString(from), dateString())).filter((l) => l.productId === p.id).sort((a, b) => (b.createdAt + b.txnId).localeCompare(a.createdAt + a.txnId));
  const by = stockByProduct().get(p.id)?.byWarehouse || {};
  m.body.innerHTML = `
    <div class="kpis">${state.warehouses.filter((w) => w.active !== 'N' || by[w.id]).map((w) => `<div class="card kpi"><div class="label">${escapeHtml(w.name)}</div><div class="value num">${fmtNumber(by[w.id] || 0)}</div></div>`).join('')}</div>
    <p class="td-sub">최근 1년 거래</p>${lines.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>업무일자</th><th>거래ID</th><th>유형</th><th>창고</th><th class="r">수량</th><th class="r">처리 후</th><th>메모</th></tr></thead><tbody>
      ${lines.slice(0, 300).map((l) => `<tr class="${l.cancelled === 'Y' ? 'cancelled' : ''}"><td>${escapeHtml(l.bizDate)}</td><td><a href="#" data-txn="${escapeHtml(l.txnId)}">${escapeHtml(l.txnId)}</a></td><td>${escapeHtml(codeName('TXN_TYPE', l.type))}</td><td>${escapeHtml(warehouseLabel(l.warehouseId))}</td><td class="r">${qtyHtml(l.qty)}</td><td class="r num">${fmtNumber(l.after)}</td><td class="td-sub">${escapeHtml(l.memo || l.refNo || '')}</td></tr>`).join('')}
    </tbody></table></div>${lines.length > 300 ? '<p class="td-sub">최근 300건만 표시합니다.</p>' : ''}` : '<div class="empty">거래 기록이 없습니다.</div>'}`;
  m.body.addEventListener('click', (e) => { const a = e.target.closest('[data-txn]'); if (a) { e.preventDefault(); openTxnDetail(a.dataset.txn); } });
}

async function openRecalc() {
  const m = openModal({ title: '재고 재계산', wide: true, body: '<div class="loading"><div class="spinner"></div>원장 전체를 합산하는 중</div>', actions: [{ label: '닫기' }] });
  try {
    const { diffs, lineCount } = await recalcPreview();
    m.body.innerHTML = `<p style="margin-top:0">거래기록 ${fmtNumber(lineCount)}줄을 제품×창고별로 더해 현재재고와 비교했습니다. 거래기록은 바꾸지 않고, 다른 값만 현재재고에 반영합니다.</p>
      ${diffs.length ? `<div class="notice warn">차이 ${diffs.length}건이 있습니다.</div><div class="table-wrap"><table class="data"><thead><tr><th>제품</th><th>창고</th><th class="r">현재재고</th><th class="r">거래기록 합계</th></tr></thead><tbody>
        ${diffs.map((d) => `<tr><td>${escapeHtml(productLabel(d.productId))}</td><td>${escapeHtml(warehouseLabel(d.warehouseId))}</td><td class="r num">${fmtNumber(d.stockQty)}</td><td class="r num">${fmtNumber(d.ledgerQty)}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="notice">현재재고가 거래기록과 모두 일치합니다.</div>'}`;
    if (diffs.length) {
      const foot = m.dialog.querySelector('.modal-foot');
      const b = document.createElement('button');
      b.className = 'btn primary'; b.type = 'button'; b.textContent = `${diffs.length}건 보정`;
      b.addEventListener('click', async () => {
        b.disabled = true;
        try { const fixed = await recalcApply(); toast(`${fixed.length}건을 거래기록 기준으로 보정했습니다.`, 'success'); m.close(); }
        catch (e) { m.setError(e.message); b.disabled = false; }
      });
      foot.append(b);
    }
  } catch (e) { m.body.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
}

async function openOrderSuggest() {
  const m = openModal({ title: '발주 제안', wide: true, body: '<div class="loading"><div class="spinner"></div>최근 30일 출고를 계산하는 중</div>', actions: [{ label: '닫기' }] });
  const draw = async () => {
    forecast = await buildForecast(30);
    const list = state.products.map((p) => ({ p, f: forecast.byProduct.get(p.id) })).filter((x) => x.f?.need)
      .sort((a, b) => a.f.daysLeft - b.f.daysLeft || b.f.avg - a.f.avg);
    m.body.innerHTML = `
      <p style="margin-top:0">안전재고 이하이거나 <strong>${forecast.lead}일</strong>(발주 후 입고까지) 안에 소진될 제품입니다. 제안 수량은 안전재고에 더해 <strong>${forecast.lead + forecast.cover}일</strong>치(리드타임 ${forecast.lead}일 + 커버 ${forecast.cover}일) 판매량을 채우는 양이며, 고쳐서 쓰면 됩니다.</p>
      <div class="form-row" style="max-width:520px">
        <label class="field"><span>리드타임 (발주 → 입고, 일)</span><input class="input" type="number" min="1" name="lead" value="${forecast.lead}"></label>
        <label class="field"><span>커버일 (한 번 발주로 버틸 일수)</span><input class="input" type="number" min="1" name="cover" value="${forecast.cover}"></label>
        <label class="field"><span>&nbsp;</span><button class="btn" type="button" data-save>기준 저장 후 다시 계산</button></label>
      </div>
      ${list.length ? `<div class="table-wrap"><table class="data"><thead><tr><th><input type="checkbox" data-all checked aria-label="전체 선택"></th><th>모델코드</th><th>제품</th><th class="r">현재</th><th class="r">안전</th><th class="r">일평균 출고</th><th class="r">소진 예상</th><th class="r">제안 수량</th></tr></thead><tbody>
        ${list.map(({ p, f }) => `<tr data-pid="${escapeHtml(p.id)}"><td><input type="checkbox" data-pick checked></td><td class="td-main">${escapeHtml(p.groupId || p.id)}</td><td>${escapeHtml(p.name.slice(0, 30))}</td>
          <td class="r num ${f.total <= p.safetyStock ? 'diff-neg' : ''}">${fmtNumber(f.total)}</td><td class="r num">${fmtNumber(p.safetyStock)}</td><td class="r num">${f.avg.toFixed(1)}</td>
          <td class="r num ${f.daysLeft <= forecast.lead ? 'diff-neg' : ''}">${daysLeftLabel(f)}</td><td class="r"><input class="input qty" type="number" min="1" value="${f.suggest}" data-qty style="width:80px;text-align:right"></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="notice">지금은 발주가 필요한 제품이 없습니다.</div>'}`;
    const foot = m.dialog.querySelector('.modal-foot');
    foot.querySelectorAll('[data-extra]').forEach((b) => b.remove());
    if (list.length) {
      const picked = () => [...m.body.querySelectorAll('tr[data-pid]')].filter((tr) => tr.querySelector('[data-pick]').checked)
        .map((tr) => ({ productId: tr.dataset.pid, qty: Math.max(1, Math.floor(Number(tr.querySelector('[data-qty]').value) || 1)) }));
      const csvBtn = Object.assign(document.createElement('button'), { className: 'btn', type: 'button', textContent: '발주서 엑셀' });
      csvBtn.dataset.extra = '1';
      csvBtn.addEventListener('click', () => downloadText(`발주제안_${dateString()}.csv`, toCsv([
        { label: '모델코드', value: (x) => state.products.find((p) => p.id === x.productId)?.groupId || '' },
        { label: '제품명', value: (x) => state.products.find((p) => p.id === x.productId)?.name || '' },
        { label: '브랜드', value: (x) => codeName('BRAND', state.products.find((p) => p.id === x.productId)?.brandCode) },
        { label: '현재재고', value: (x) => forecast.byProduct.get(x.productId).total }, { label: '발주수량', value: (x) => x.qty },
      ], picked())));
      const goBtn = Object.assign(document.createElement('button'), { className: 'btn primary', type: 'button', textContent: '선택 품목으로 발주 입고 준비' });
      goBtn.dataset.extra = '1';
      goBtn.addEventListener('click', () => {
        const items = picked();
        if (!items.length) { m.setError('선택한 품목이 없습니다.'); return; }
        state.draft = { tab: 'in', type: 'IN_PO', items, memo: `발주 제안 ${dateString()}` };
        m.close();
        navigate('#/transactions?tab=in');
      });
      foot.append(csvBtn, goBtn);
    }
    m.body.querySelector('[data-all]')?.addEventListener('change', (e) => m.body.querySelectorAll('[data-pick]').forEach((c) => { c.checked = e.target.checked; }));
    m.body.querySelector('[data-save]').addEventListener('click', async (e) => {
      const lead = Math.max(1, Math.floor(Number(m.body.querySelector('[name=lead]').value) || 14));
      const cover = Math.max(1, Math.floor(Number(m.body.querySelector('[name=cover]').value) || 30));
      e.target.disabled = true;
      try {
        if (String(lead) !== getSetting('발주리드타임')) await setSetting('발주리드타임', lead);
        if (String(cover) !== getSetting('발주커버일')) await setSetting('발주커버일', cover);
        await draw();
      } catch (err) { m.setError(err.message); e.target.disabled = false; }
    });
  };
  try { await draw(); } catch (e) { m.body.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
}

export default {
  title: '재고 현황',
  render(el, params) {
    if (params?.get('show')) f.show = params.get('show');
    const whs = () => state.warehouses.filter((w) => w.active !== 'N');
    forecast = null;
    holdReady = false;
    const base = baseWarehouse();
    el.innerHTML = `
      <div class="page-head"><div><h2>재고 현황</h2><p>제품별·창고별 현재고와 안전재고를 비교합니다. 새상품 재고는 거래로만 바뀌고, 자산(리퍼·중고·전시)과 대여 장비는 섞지 않고 옆 칸에 따로 보여 줍니다.</p></div><span class="spacer"></span>
        <button class="btn primary" data-order>발주 제안</button><button class="btn" data-recalc>재고 재계산</button><button class="btn" data-csv>엑셀 내보내기</button><button class="btn" data-print>인쇄</button></div>
      <div class="card">
        <div class="tabs"><button data-view="product">제품별 보기</button><button data-view="wh">창고별 보기</button></div>
        <div data-whcards></div>
        <div data-holdsum></div>
        <div class="toolbar">
          <input class="input grow" type="search" name="q" placeholder="제품명, 모델코드, 바코드" value="${escapeHtml(f.q)}">
          <select class="input" name="brand">${codeOptions('BRAND', f.brand, { allLabel: '전체 브랜드' })}</select>
          <select class="input" name="category">${codeOptions('CATEGORY', f.category, { allLabel: '전체 분류' })}</select>
          <select class="input" name="show"><option value="stocked">재고 있는 제품 (자산 포함)</option><option value="asset">자산·대여 장비 있는 제품</option><option value="all">전체 제품</option><option value="low">안전재고 미달</option><option value="zero">새상품 0</option><option value="neg">마이너스 재고</option></select>
        </div>
        <div data-table></div>
      </div>`;
    el.querySelector('[name=show]').value = f.show;
    // ---------- 창고별 보기: 창고 카드 → 그 창고에 있는 제품과 수량 ----------
    const whRows = () => {
      const q = f.q.trim().toLowerCase();
      return rows.all().filter(({ p, by }) => {
        const qty = by[selWh] || 0;
        const aq = holdOf(p.id)?.assetWh?.[selWh] || 0;
        if (f.show === 'stocked' && qty === 0 && !aq) return false;
        if (f.show === 'asset' && !aq) return false;
        if (f.show === 'zero' && qty !== 0) return false;
        if (f.show === 'neg' && qty >= 0) return false;
        if (f.show === 'low' && !(p.safetyStock && qty < (selWh === base?.id ? (p.baseSafetyStock || p.safetyStock) : 0))) return false;
        return (!f.brand || p.brandCode === f.brand) && (!f.category || p.categoryCode === f.category)
          && (!q || [p.name, p.groupId, p.barcode].some((v) => String(v || '').toLowerCase().includes(q)));
      }).sort((a, b) => (b.by[selWh] || 0) - (a.by[selWh] || 0) || String(a.p.groupId).localeCompare(String(b.p.groupId)));
    };
    const drawWh = () => {
      if (!selWh || !whs().some((w) => w.id === selWh)) selWh = base?.id || whs()[0]?.id || '';
      const all = rows.all();
      el.querySelector('[data-whcards]').innerHTML = `<div class="kpis wh-cards">${whs().map((w) => {
        const qs = all.map((r) => r.by[w.id] || 0);
        const total = qs.reduce((a, b) => a + b, 0); const items = qs.filter((q) => q > 0).length; const neg = qs.filter((q) => q < 0).length;
        const assetsHere = all.reduce((a, r) => a + (r.h?.assetWh?.[w.id] || 0), 0);
        return `<div class="card kpi click ${w.id === selWh ? 'sel' : ''}" data-wh="${escapeHtml(w.id)}"><div class="label">${escapeHtml(w.name)}${w.isBase === 'Y' ? ' <span class="chip info">기준</span>' : ''}</div><div class="value num">${fmtNumber(total)}<span style="font-size:14px;font-weight:500"> 개</span></div><div class="sub">새상품 ${fmtNumber(items)}품목${assetsHere ? ` · 자산 ${fmtNumber(assetsHere)}개` : ''}${neg ? ` · <span class="diff-neg">마이너스 ${fmtNumber(neg)}</span>` : ''}</div></div>`;
      }).join('')}</div>`;
      const wname = warehouseLabel(selWh);
      renderTable(el.querySelector('[data-table]'), {
        rows: whRows(), page, pageSize: 50, onPage: (n) => { page = n; draw(); },
        empty: `<strong>${escapeHtml(wname)}에 조건에 맞는 제품이 없습니다</strong>`,
        columns: [
          { label: '모델코드', html: ({ p }) => `<span class="td-main">${escapeHtml(p.groupId || p.id)}</span><div class="td-sub">${escapeHtml(codeName('BRAND', p.brandCode))} · ${escapeHtml(codeName('CATEGORY', p.categoryCode))}</div>` },
          { label: '제품명', html: ({ p }) => `<span style="white-space:normal">${escapeHtml(p.name.slice(0, 60))}</span>` },
          { label: `${wname} 새상품`, align: 'r', html: ({ by }) => `<strong class="num ${(by[selWh] || 0) < 0 ? 'diff-neg' : ''}" style="font-size:16px">${fmtNumber(by[selWh] || 0)}</strong>` },
          { label: `${wname} 자산`, align: 'r', html: ({ p, h }) => { if (!holdReady) return '<span class="td-sub">…</span>'; const n = h?.assetWh?.[selWh] || 0; return n ? `<a class="num" href="#/assets?pid=${encodeURIComponent(p.id)}&wh=${encodeURIComponent(selWh)}" title="이 창고의 이 제품 자산 보기">${fmtNumber(n)}</a>` : '<span class="td-sub">–</span>'; } },
          { label: '다른 창고', html: ({ by }) => whs().filter((w) => w.id !== selWh && by[w.id]).map((w) => `<span class="chip mute">${escapeHtml(w.name)} ${fmtNumber(by[w.id])}</span>`).join(' ') || '<span class="td-sub">–</span>' },
          { label: '새상품 전체', align: 'r', html: ({ s: st }) => `<span class="num">${fmtNumber(st.total)}</span>` },
        ],
      });
    };
    // 제품별 보기 위 요약: 새상품 | 자산 | 대여 장비 | 총 보유 (지금 목록 기준)
    const drawSum = (list) => {
      const box = el.querySelector('[data-holdsum]');
      const fresh = list.reduce((a, r) => a + r.s.total, 0);
      if (!holdReady) { box.innerHTML = `<div class="kpis hold-kpis"><div class="card kpi"><div class="label">새상품</div><div class="value num">${fmtNumber(fresh)}</div><div class="sub">판매·출고 기준</div></div><div class="card kpi"><div class="label">자산 · 대여 장비</div><div class="value">…</div><div class="sub">불러오는 중</div></div></div>`; return; }
      const byStatus = {}; let assets = 0; let rental = 0; let out = 0;
      list.forEach(({ h }) => { if (!h) return; assets += h.assets; rental += h.rental; out += h.rentalOut; Object.entries(h.byStatus).forEach(([k, n]) => { byStatus[k] = (byStatus[k] || 0) + n; }); });
      box.innerHTML = `<div class="kpis hold-kpis">
        <div class="card kpi"><div class="label">새상품</div><div class="value num">${fmtNumber(fresh)}</div><div class="sub">판매·출고·발주 기준</div></div>
        <div class="card kpi"><div class="label">자산 (리퍼·중고·전시 등)</div><div class="value num">${fmtNumber(assets)}</div><div class="sub">${escapeHtml(statusEntries(byStatus).map(([k, n]) => `${codeName('ASSET_STATUS', k)} ${fmtNumber(n)}`).join(' · ') || '없음')}</div></div>
        <div class="card kpi"><div class="label">대여 장비</div><div class="value num">${fmtNumber(rental)}</div><div class="sub">${out ? `대여 중 ${fmtNumber(out)}` : '모두 회사에 있음'}</div></div>
        <div class="card kpi hold-all"><div class="label">총 보유 (참고)</div><div class="value num">${fmtNumber(fresh + assets + rental)}</div><div class="sub">새상품 + 자산 + 대여 장비${(() => { const n = workingCount(list); return n ? ` · <a href="#/units">검수·수리 중 ${fmtNumber(n)}개는 따로</a>` : ''; })()}</div></div>
      </div>`;
    };
    const draw = () => {
      el.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
      el.querySelector('[data-whcards]').hidden = view !== 'wh';
      el.querySelector('[data-holdsum]').hidden = view === 'wh';
      if (view === 'wh') { drawWh(); return; }
      const list = rows();
      drawSum(list);
      renderTable(el.querySelector('[data-table]'), {
        rows: list, page, pageSize: 50, onPage: (n) => { page = n; draw(); },
        empty: '<strong>조건에 맞는 제품이 없습니다</strong>',
        columns: [
          { label: '모델코드', html: (r) => `<span class="td-main">${escapeHtml(r.p.groupId || r.p.id)}</span>` },
          { label: '제품', html: (r) => `<div>${escapeHtml(r.p.name.length > 34 ? `${r.p.name.slice(0, 34)}…` : r.p.name)}</div><div class="td-sub">${escapeHtml(codeName('BRAND', r.p.brandCode))} · ${escapeHtml(codeName('CATEGORY', r.p.categoryCode))}</div>` },
          ...whs().map((w) => ({ label: w.name, align: 'r', html: (r) => `<span class="num ${(r.by[w.id] || 0) < 0 || (w.id === base?.id && r.s.baseLow) ? 'diff-neg' : ''}">${fmtNumber(r.by[w.id] || 0)}</span>` })),
          { label: '새상품 합계', align: 'r', html: (r) => `<strong class="num ${r.s.totalLow ? 'diff-neg' : ''}">${fmtNumber(r.s.total)}</strong>` },
          { label: '자산 · 대여 장비', html: (r) => otherChips(r.p, r.h) },
          { label: '총 보유', align: 'r', html: (r) => (holdReady ? `<span class="num hold-total" title="새상품 ${fmtNumber(r.s.total)} + 자산 ${fmtNumber(r.h?.assets || 0)} + 대여 장비 ${fmtNumber(r.h?.rental || 0)} (참고용 — 판매·발주는 새상품 기준)">${fmtNumber(r.all)}</span>` : '<span class="td-sub">…</span>') },
          { label: '안전재고', align: 'r', html: (r) => `<span class="td-sub num">${fmtNumber(r.p.safetyStock)} / ${fmtNumber(r.p.baseSafetyStock)}</span>` },
          { label: '30일 출고', align: 'r', html: (r) => (forecast ? `<span class="num">${fmtNumber(forecast.byProduct.get(r.p.id)?.out || 0)}</span>` : '<span class="td-sub">…</span>') },
          { label: '소진 예상', align: 'r', html: (r) => { if (!forecast) return '<span class="td-sub">…</span>'; const f = forecast.byProduct.get(r.p.id); const urgent = f && f.daysLeft <= forecast.lead; return `<span class="num ${urgent ? 'diff-neg' : ''}">${daysLeftLabel(f)}</span>`; } },
          { label: '상태', html: (r) => (r.s.soldOut ? '<span class="chip danger">품절</span>' : '') + (r.s.totalLow && !r.s.soldOut ? '<span class="chip warn">전체 부족</span>' : '') + (r.s.baseLow ? `<span class="chip warn">${escapeHtml(base?.name || '기준')} 부족</span>` : '') + (!r.s.totalLow && !r.s.baseLow && !r.s.soldOut ? '<span class="chip ok">정상</span>' : '') },
          { label: '', align: 'r', html: (r) => `<button class="btn sm" data-hist="${escapeHtml(r.p.id)}">이력</button>` },
        ],
      });
    };
    draw();
    el.querySelector('.toolbar').addEventListener('input', (e) => { if (e.target.name in f) { f[e.target.name] = e.target.value; page = 1; draw(); } });
    el.addEventListener('click', (e) => {
      const h = e.target.closest('[data-hist]');
      if (h) openHistory(state.products.find((p) => p.id === h.dataset.hist));
      if (e.target.closest('[data-recalc]')) openRecalc();
      const vb = e.target.closest('[data-view]'); if (vb) { view = vb.dataset.view; page = 1; draw(); return; }
      const wc = e.target.closest('[data-wh]'); if (wc) { selWh = wc.dataset.wh; page = 1; draw(); return; }
      if (e.target.closest('[data-csv]') && view === 'wh') {
        downloadText(`창고재고_${warehouseLabel(selWh)}_${dateString()}.csv`, toCsv([
          { label: '창고', value: () => warehouseLabel(selWh) }, { label: '모델코드', value: (r) => r.p.groupId }, { label: '제품명', value: (r) => r.p.name },
          { label: '브랜드', value: (r) => codeName('BRAND', r.p.brandCode) }, { label: '새상품', value: (r) => r.by[selWh] || 0 }, { label: '자산', value: (r) => r.h?.assetWh?.[selWh] || 0 }, { label: '새상품전체', value: (r) => r.s.total },
        ], whRows()));
        return;
      }
      if (e.target.closest('[data-order]')) openOrderSuggest();
      if (e.target.closest('[data-print]')) window.print();
      if (e.target.closest('[data-csv]')) {
        downloadText(`재고현황_${dateString()}.csv`, toCsv([
          { label: '제품ID', value: (r) => r.p.id }, { label: '모델코드', value: (r) => r.p.groupId }, { label: '제품명', value: (r) => r.p.name },
          { label: '브랜드', value: (r) => codeName('BRAND', r.p.brandCode) }, { label: '분류', value: (r) => codeName('CATEGORY', r.p.categoryCode) },
          ...whs().map((w) => ({ label: w.name, value: (r) => r.by[w.id] || 0 })),
          { label: '새상품합계', value: (r) => r.s.total }, { label: '자산', value: (r) => r.h?.assets || 0 }, { label: '자산내역', value: (r) => assetText(r.h) },
          { label: '대여장비', value: (r) => r.h?.rental || 0 }, { label: '총보유', value: (r) => r.all },
          { label: '안전재고', value: (r) => r.p.safetyStock }, { label: '기준창고안전재고', value: (r) => r.p.baseSafetyStock },
          { label: '30일출고', value: (r) => forecast?.byProduct.get(r.p.id)?.out ?? '' }, { label: '소진예상일', value: (r) => { const f = forecast?.byProduct.get(r.p.id); return f && f.daysLeft !== Infinity ? Math.floor(f.daysLeft) : ''; } },
          { label: '전체부족', value: (r) => (r.s.totalLow ? 'Y' : '') }, { label: '기준창고부족', value: (r) => (r.s.baseLow ? 'Y' : '') },
        ], rows()));
      }
    });
    unsubscribe = onStateChange(draw);
    // 창고에 있지만 아직 재고·자산이 아닌 물건 (반품 검수 대기·수리 중) — 총 보유 옆에 참고로
    import('../services/rmaService.js').then((R) => Promise.all([R.loadInspections(), import('../services/repairService.js').then((S) => S.loadRepairs())])).then(() => { if (el.isConnected) draw(); }).catch(() => { /* 참고 숫자라 없어도 됨 */ });
    Promise.all([loadAssets(), loadRentalItems(), loadRentals()])
      .then(() => { holdReady = true; if (el.isConnected) draw(); })
      .catch((err) => toast(`자산·대여 장비 수량을 불러오지 못했습니다: ${err.message}`, 'error'));
    buildForecast(30).then((f) => { forecast = f; draw(); if (params?.get('view') === 'order') openOrderSuggest(); })
      .catch((err) => toast(`소진 예상을 계산하지 못했습니다: ${err.message}`, 'error'));
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
