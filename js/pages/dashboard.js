// ① 대시보드
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, shortDateTime } from '../utils/formatter.js';
import { lowStockProducts, warehouseTotals, totalStock, negativeStock } from '../services/inventoryService.js';
import { ledgerSummary, ledgerBetween, groupByTxn } from '../services/transactionService.js';
import { openModal, toast } from '../components/modal.js';
import { linkedFile, openDriveBook, readAllSchedules, newSheetNames } from '../services/unloadingService.js';
import { repairSummary } from '../services/repairService.js';
import { loadFreight, freightSummary, isClaimTarget, claimStatus } from '../services/freightService.js';
import { loadRma } from '../services/rmaService.js';
import { navigate } from '../core/router.js';
import { dateString } from '../utils/formatter.js';
import { openTxnDetail, aggregateDaily, openDayProduct } from './transactions.js';
import { rmaCounts, loadInspections } from '../services/rmaService.js';
import { rentalFleet } from '../services/rentalService.js';
import { codeName, backupStatus, backupDb, BACKUP_REMIND_DAYS } from '../services/dbService.js';
import { lineChart, barList } from '../components/chart.js';

function openLowPopup() {
  const low = lowStockProducts();
  const m = openModal({
    title: `안전재고 미달 ${low.length}개`, wide: true,
    body: low.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>모델코드</th><th>브랜드</th><th class="r">전체 / 안전</th><th class="r">기준창고 / 안전</th></tr></thead><tbody>
      ${low.map(({ product: p, status: s }) => `<tr><td class="td-main">${escapeHtml(p.groupId || p.id)}</td><td>${escapeHtml(codeName('BRAND', p.brandCode))}</td>
        <td class="r num ${s.totalLow ? 'diff-neg' : ''}">${fmtNumber(s.total)} / ${fmtNumber(p.safetyStock)}</td><td class="r num ${s.baseLow ? 'diff-neg' : ''}">${fmtNumber(s.base)} / ${fmtNumber(p.baseSafetyStock)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">부족한 제품이 없습니다.</div>',
    actions: [{ label: '닫기' }, { label: '발주 제안 열기', variant: 'primary', onClick: () => { setTimeout(() => navigate('#/inventory?view=order'), 0); } }],
  });
  return m;
}

async function openTodayPopup(kind) {
  const label = kind === 'IN' ? '입고' : '출고';
  const m = openModal({ title: `오늘 ${label}`, wide: true, body: '<div class="loading"><div class="spinner"></div></div>', actions: [{ label: '닫기' }, { label: '거래 내역에서 보기', onClick: () => { setTimeout(() => navigate('#/transactions?tab=history'), 0); } }] });
  const today = dateString();
  const todayLines = await ledgerBetween(today, today);
  const txns = groupByTxn(todayLines).filter((t) => t.kind === kind);
  const sums = aggregateDaily(todayLines.filter((l) => l.kind === kind)).sort((a, b) => (kind === 'OUT' ? b.outQty - a.outQty : b.inQty - a.inQty));
  const qtyOf = (r) => (kind === 'OUT' ? r.outQty : r.inQty);
  const prod = (id) => state.products.find((p) => p.id === id);
  m.body.innerHTML = txns.length ? `<h3 class="section-title" style="margin-top:0">제품별 합계 · ${fmtNumber(sums.reduce((a, r) => a + qtyOf(r), 0))}개</h3>
    <div class="table-wrap"><table class="data"><thead><tr><th>제품</th><th class="r">수량</th>${kind === 'OUT' ? '<th class="r">주문</th><th>상호별</th>' : ''}</tr></thead><tbody>
    ${sums.map((r, i) => `<tr class="clickable" data-sum="${i}"><td><span class="td-main">${escapeHtml(state.products.find((p) => p.id === r.productId)?.groupId || r.productId)}</span></td><td class="r"><strong class="num">${fmtNumber(qtyOf(r))}</strong></td>${kind === 'OUT' ? `<td class="r td-sub">${fmtNumber(r.outLines)}건</td><td>${[...r.byCompany.entries()].map(([k, v]) => `<span class="chip info">${escapeHtml(codeName('COMPANY', k))} ${fmtNumber(v)}</span>`).join('')}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>
    <h3 class="section-title">거래별</h3><div class="table-wrap"><table class="data"><thead><tr><th>거래ID</th><th>시각</th><th>유형</th><th>상호</th><th>품목</th><th class="r">수량</th><th>주문·참조</th></tr></thead><tbody>
    ${txns.map((t) => { const ps = [...new Set(t.lines.map((l) => l.productId))]; const q = Math.abs(t.lines.reduce((a, l) => a + l.qty, 0)); const refs = [...new Set(t.lines.map((l) => l.refNo).filter(Boolean))];
    return `<tr class="${t.cancelled === 'Y' ? 'cancelled' : ''}"><td><a href="#" data-txn="${escapeHtml(t.txnId)}">${escapeHtml(t.txnId)}</a></td><td class="td-sub">${escapeHtml(t.createdAt.slice(11, 16))}</td><td>${escapeHtml(codeName('TXN_TYPE', t.type))}</td>
      <td>${t.companyCode ? `<span class="chip info">${escapeHtml(codeName('COMPANY', t.companyCode))}</span>` : ''}</td><td>${escapeHtml(prod(ps[0])?.groupId || ps[0])}${ps.length > 1 ? ` <span class="td-sub">외 ${ps.length - 1}</span>` : ''}</td>
      <td class="r num">${fmtNumber(q)}</td><td class="td-sub">${escapeHtml(refs[0] || '')}${refs.length > 1 ? ` 외 ${refs.length - 1}` : ''}</td></tr>`; }).join('')}
  </tbody></table></div>` : `<div class="empty">오늘 ${label} 거래가 없습니다.</div>`;
  m.body.addEventListener('click', (e) => {
    const a = e.target.closest('[data-txn]'); if (a) { e.preventDefault(); openTxnDetail(a.dataset.txn); return; }
    const r = e.target.closest('[data-sum]'); if (r) openDayProduct(sums[Number(r.dataset.sum)]);
  });
}

export default {
  title: '대시보드',
  async render(el) {
    const activeProducts = state.products.filter((p) => p.active !== 'N');
    const low = lowStockProducts();
    const totalLow = low.filter((x) => x.status.totalLow).length;
    const baseLow = low.filter((x) => x.status.baseLow).length;

    el.innerHTML = `
      <div class="page-head"><div><h2>대시보드</h2><p>${escapeHtml(state.db?.title || '')} · ${state.loadedAt ? `${state.loadedAt.toLocaleTimeString('ko-KR')} 기준` : ''}</p></div></div>
      <div data-backup></div>
      <div data-unload></div>
      <div data-repair></div>
      <div data-claim></div>
      <div class="kpis">
        <div class="card kpi click" data-go="#/inventory" title="재고관리로 이동"><div class="label">총 재고 수량</div><div class="value num">${fmtNumber(totalStock())}</div><div class="sub">일반재고, 전체 창고 합계</div></div>
        <div class="card kpi click" data-go="#/products" title="제품관리로 이동"><div class="label">전체 제품 수</div><div class="value num">${fmtNumber(activeProducts.length)}</div><div class="sub">사용 중 · 중지 ${fmtNumber(state.products.length - activeProducts.length)}</div></div>
        <div class="card kpi click ${low.length ? 'alert' : ''}" data-pop="low" title="부족 품목 보기"><div class="label">안전재고 미달</div><div class="value num">${fmtNumber(low.length)}</div><div class="sub">전체 기준 ${fmtNumber(totalLow)} · 기준창고 ${fmtNumber(baseLow)}</div></div>
        <div class="card kpi click" data-pop="IN" title="오늘 입고 보기"><div class="label">오늘 입고</div><div class="value num" data-k="in">–</div><div class="sub" data-k="insub">개</div></div>
        <div class="card kpi click" data-pop="OUT" title="오늘 출고 보기"><div class="label">오늘 출고</div><div class="value num" data-k="out">–</div><div class="sub" data-k="outsub">개</div></div>
      </div>
      <div class="kpis" data-kpis2></div>
      <div class="grid-2">
        <div class="card"><div class="card-head"><h3>최근 7일 재고 추이</h3></div><div class="card-body" data-trend><div class="loading"><div class="spinner"></div>거래기록을 읽는 중</div></div></div>
        <div class="card"><div class="card-head"><h3>창고별 재고 현황</h3></div><div class="card-body">${barList(warehouseTotals().filter((w) => w.warehouse.active !== 'N').map((w) => ({ label: w.warehouse.name, value: w.qty, sub: `${w.items}품목` })))}</div></div>
      </div>
      <div class="grid-2">
        <div class="card"><div class="card-head"><h3>최근 거래 내역</h3><span class="spacer"></span><a class="btn sm" href="#/transactions?tab=history">전체 보기</a></div><div data-recent><div class="loading"><div class="spinner"></div></div></div></div>
        <div class="card"><div class="card-head"><h3>재고 부족 알림</h3><span class="spacer"></span><a class="btn sm" href="#/inventory?view=order">발주 제안</a><a class="btn sm" href="#/products?stock=low">전체 보기</a></div>
          <div class="card-body">${low.length ? low.slice(0, 8).map(({ product: p, status: s }) => `
            <div class="list-row"><div class="grow"><div class="td-main">${escapeHtml(p.name)}</div><div class="td-sub">${escapeHtml(p.id)} · ${escapeHtml(codeName('BRAND', p.brandCode))}</div></div>
            ${s.totalLow ? `<span class="chip ${s.soldOut ? 'danger' : 'warn'}">전체 ${fmtNumber(s.total)}/${fmtNumber(p.safetyStock)}</span>` : ''}
            ${s.baseLow ? '<span class="chip warn">기준창고 부족</span>' : ''}</div>`).join('')
    : '<div class="empty"><strong>부족한 제품이 없습니다</strong>안전재고를 설정한 제품만 판정합니다.</div>'}</div></div>
      </div>`;
    // 백업 알림: 마지막 백업 후 일정 기간이 지나면 표시 (바로 백업할 수 있게)
    const drawBackup = () => {
      const b = backupStatus();
      const box = el.querySelector('[data-backup]');
      box.innerHTML = b.due ? `<div class="notice warn" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <span style="flex:1;min-width:240px">${b.last ? `마지막 백업이 <strong>${fmtNumber(b.days)}일 전</strong>(${escapeHtml(b.last.slice(0, 16))})입니다.` : '아직 백업 사본을 만든 적이 없습니다.'} ${BACKUP_REMIND_DAYS}일에 한 번은 백업해 두는 것을 권합니다.</span>
        <button class="btn sm" data-backup-now>지금 백업</button></div>` : '';
    };
    drawBackup();
    // 하역 예정: 연결된 하역일정 파일의 시트 이름(날짜)으로 오늘 이후 일정 (시트 목록만 읽음)
    if (!state.demo && linkedFile()) {
      openDriveBook().then(async (b) => {
        const all = await readAllSchedules();
        const box = el.querySelector('[data-unload]'); if (!box) return;
        const today = dateString();
        const up = all.filter((x) => x.date >= today).sort((x, y) => x.date.localeCompare(y.date));
        const fresh = newSheetNames(b.info.id, b.sheets).length;
        if (!up.length && !fresh) return;
        box.innerHTML = `<div class="notice" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><strong>하역 예정</strong>
          ${up.slice(0, 3).map((x) => `<a href="#/unloading?sheet=${encodeURIComponent(x.sheet)}">${escapeHtml(x.date.slice(5).replace('-', '/'))} ${escapeHtml(x.time || '')} ${escapeHtml(x.warehouse?.name || x.place || '')}</a>`).join(' · ') || '<span class="td-sub">오늘 이후 일정 없음</span>'}
          ${fresh ? `<span class="chip info">새 일정 ${fresh}</span>` : ''}<span class="spacer"></span><a href="#/unloading">하역일정 보기</a></div>`;
      }).catch((e) => console.warn('대시보드 하역 예정 표시 실패 (하역일정 화면에서 확인)', e));
    }
    // 수리 진행: 진행 중인 건이 있을 때만 한 줄 (부품 지연·발주 필요·판매 등록 대기)
    repairSummary().then((x) => {
      const box = el.querySelector('[data-repair]'); if (!box || !x.open) return;
      box.innerHTML = `<div class="notice" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><strong>수리 진행 ${fmtNumber(x.open)}건</strong>
        ${x.needOrder ? `<span class="chip danger">부품 발주 필요 ${fmtNumber(x.needOrder)}</span>` : ''}${x.late ? `<span class="chip danger">부품 지연 ${fmtNumber(x.late)}</span>` : ''}${x.sale ? `<span class="chip info">판매 등록 대기 ${fmtNumber(x.sale)}</span>` : ''}
        <span class="spacer"></span><a href="#/repairs">수리 보기</a></div>`;
    }).catch((e) => console.warn('대시보드 수리 요약 실패 (수리 화면에서 확인)', e));
    // 배송비 청구: 운임을 넣었는데 아직 청구하지 않은 청구 대상 건, 입금 대기
    Promise.all([loadRma(), loadFreight()]).then(() => {
      const box = el.querySelector('[data-claim]'); if (!box) return;
      const todo = (state.rma || []).filter((r) => isClaimTarget(r) && claimStatus(r) === '미청구' && freightSummary(r).total > 0);
      const wait = (state.rma || []).filter((r) => claimStatus(r) === '청구함');
      if (!todo.length && !wait.length) return;
      const amt = (list) => list.reduce((a, r) => a + (r.claimAmount || freightSummary(r).total), 0);
      box.innerHTML = `<div class="notice" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><strong>배송비 청구</strong>
        ${todo.length ? `<span class="chip danger">미청구 ${fmtNumber(todo.length)}건 · ${fmtNumber(amt(todo))}원</span>` : ''}${wait.length ? `<span class="chip info">입금 대기 ${fmtNumber(wait.length)}건 · ${fmtNumber(amt(wait))}원</span>` : ''}
        <span class="spacer"></span><a href="#/returns?tab=freight">청구 목록 보기</a></div>`;
    }).catch((e) => console.warn('대시보드 배송비 청구 요약 실패 (반품/교환 화면에서 확인)', e));
    el.querySelector('[data-backup]').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-backup-now]'); if (!btn) return;
      btn.disabled = true; btn.textContent = '백업하는 중…';
      try { const copy = await backupDb(); toast(`백업을 만들었습니다: ${copy.name}`, 'success'); drawBackup(); }
      catch (err) { toast(err.message, 'error'); btn.disabled = false; btn.textContent = '지금 백업'; }
    });

    Promise.all([rmaCounts(), loadInspections(), rentalFleet()]).then(([rc, insp, fleet]) => {
      const open = { length: rc.open };
      const pre = rc.pre;
      const waitQ = insp.filter((q) => q.status === '대기').length;
      const overdue = fleet.filter((x) => x.overdue).length;
      const neg = negativeStock();
      el.querySelector('[data-kpis2]').innerHTML = `
        <div class="card kpi click ${pre ? 'alert' : ''}" data-go="#/returns" title="반품/교환으로 이동"><div class="label">반품·교환 진행 중</div><div class="value num">${fmtNumber(open.length)}</div><div class="sub">입고대기 ${fmtNumber(rc.waiting)} · 선발송 ${fmtNumber(pre)}</div></div>
        <div class="card kpi click ${waitQ ? 'alert' : ''}" data-go="#/inspections" title="검수로 이동"><div class="label">검수 대기</div><div class="value num">${fmtNumber(waitQ)}</div><div class="sub">불량 반품·대여 반납 이상</div></div>
        <div class="card kpi click" data-go="#/rentals" title="대여로 이동"><div class="label">대여 중</div><div class="value num">${fmtNumber(fleet.filter((x) => x.active).length)}</div><div class="sub">대여 장비 ${fmtNumber(fleet.length)}대</div></div>
        <div class="card kpi click ${overdue ? 'alert' : ''}" data-go="#/rentals" title="대여로 이동"><div class="label">반납 예정일 지남</div><div class="value num">${fmtNumber(overdue)}</div><div class="sub">대여 장비</div></div>
        ${neg.length ? `<div class="card kpi click alert" data-go="#/inventory?show=neg" title="마이너스 재고 보기"><div class="label">마이너스 재고</div><div class="value num">${fmtNumber(new Set(neg.map((x) => x.productId)).size)}</div><div class="sub">품목 · 입고나 재고조정으로 맞춰 주세요</div></div>` : ''}`;
    }).catch((e) => { el.querySelector('[data-kpis2]').innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; });
    el.querySelector('[data-kpis2]').addEventListener('click', (e) => { const k = e.target.closest('[data-go]'); if (k) navigate(k.dataset.go); });
    el.querySelector('.kpis').addEventListener('click', (e) => {
      const k = e.target.closest('.kpi');
      if (!k) return;
      if (k.dataset.go) navigate(k.dataset.go);
      if (k.dataset.pop === 'low') openLowPopup();
      if (k.dataset.pop === 'IN' || k.dataset.pop === 'OUT') openTodayPopup(k.dataset.pop);
    });
    try {
      const sum = await ledgerSummary(7);
      el.querySelector('[data-k="in"]').textContent = `${fmtNumber(sum.todayInQty)}개`;
      el.querySelector('[data-k="insub"]').textContent = `거래 ${fmtNumber(sum.todayIn)}건`;
      el.querySelector('[data-k="out"]').textContent = `${fmtNumber(sum.todayOutQty)}개`;
      el.querySelector('[data-k="outsub"]').textContent = `거래 ${fmtNumber(sum.todayOut)}건 · 주문 ${fmtNumber(sum.todayOutOrders)}건`;
      el.querySelector('[data-trend]').innerHTML = lineChart(sum.trend.map((t) => ({ label: t.date.slice(5).replace('-', '/'), title: `${t.date.slice(5).replace('-', '/')} (${'일월화수목금토'[new Date(`${t.date}T00:00:00`).getDay()]}) 마감`, value: t.qty })), { unit: '총 재고', suffix: '개' });
      const productName = (id) => state.products.find((p) => p.id === id)?.name || id;
      const whName = (id) => state.warehouses.find((w) => w.id === id)?.name || id;
      el.querySelector('[data-recent]').innerHTML = sum.recent.length
        ? `<div class="table-wrap"><table class="data"><thead><tr><th>일시</th><th>유형</th><th>제품</th><th>창고</th><th class="r">수량</th></tr></thead><tbody>
          ${sum.recent.map((l) => `<tr><td class="td-sub">${escapeHtml(shortDateTime(l.createdAt))}</td><td>${escapeHtml(codeName('TXN_TYPE', l.type))}</td><td>${escapeHtml(productName(l.productId))}</td><td>${escapeHtml(whName(l.warehouseId))}</td><td class="r num">${l.qty > 0 ? '+' : ''}${fmtNumber(l.qty)}</td></tr>`).join('')}
          </tbody></table></div>`
        : '<div class="empty"><strong>아직 거래가 없습니다</strong><a href="#/transactions">입출고관리</a>에서 첫 입고를 등록하세요.</div>';
    } catch (e) {
      const msg = `<div class="notice error">거래기록을 불러오지 못했습니다: ${escapeHtml(e.message)}</div>`;
      el.querySelector('[data-trend]').innerHTML = msg;
      el.querySelector('[data-recent]').innerHTML = `<div class="card-body">${msg}</div>`;
    }
  },
};
