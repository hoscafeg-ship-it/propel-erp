// ① 대시보드
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, shortDateTime } from '../utils/formatter.js';
import { lowStockProducts, warehouseTotals, totalStock, negativeStock } from '../services/inventoryService.js';
import { ledgerSummary, ledgerBetween, groupByTxn } from '../services/transactionService.js';
import { openModal, toast } from '../components/modal.js';
import { linkedFile, openDriveBook, readAllSchedules, newSheetNames } from '../services/unloadingService.js';
import { loadFreight, freightSummary, isClaimTarget, claimStatus } from '../services/freightService.js';
import { loadRma } from '../services/rmaService.js';
import { navigate } from '../core/router.js';
import { dateString } from '../utils/formatter.js';
import { openTxnDetail, aggregateDaily, openDayProduct } from './transactions.js';
import { codeName, backupStatus, backupDb, BACKUP_REMIND_DAYS } from '../services/dbService.js';
import { lineChart, barList } from '../components/chart.js';
import { workItems, countByLevel, LEVELS } from '../services/todoService.js';

let refreshTimer = null;
let onVisible = null;
const WORK_SHOW = 15; // 처음 보여 줄 건수 (나머지는 "더 보기")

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
  title: '오늘 할 일',
  async render(el) {
    const activeProducts = state.products.filter((p) => p.active !== 'N');
    const low = lowStockProducts();
    const totalLow = low.filter((x) => x.status.totalLow).length;
    const baseLow = low.filter((x) => x.status.baseLow).length;

    el.innerHTML = `
      <div class="page-head"><div><h2>오늘 할 일</h2><p>${escapeHtml(state.db?.title || '')} · ${state.loadedAt ? `${state.loadedAt.toLocaleTimeString('ko-KR')} 기준` : ''}</p></div></div>
      <div class="quick-actions">
        <a class="qa primary" href="#/transactions?tab=orders"><strong>주문 파일 출고</strong><span>카페24 파일 올리기</span></a>
        <a class="qa" href="#/transactions?tab=out"><strong>직접 출고</strong><span>소매·수리·교환</span></a>
        <a class="qa" href="#/transactions?tab=in"><strong>입고</strong><span>스캔·모델코드</span></a>
        <a class="qa" href="#/transactions?tab=detail"><strong>주문 조회</strong><span>반품·교환 접수</span></a>
        <a class="qa" href="#/units"><strong>물건 추적</strong><span>라벨 찍기 · 반품·수리·대여</span></a>
        <a class="qa" href="#/inventory"><strong>재고 현황</strong><span>창고별 수량</span></a>
      </div>
      <div data-unload></div>
      <div class="card todo-card"><div class="card-head"><h3>처리할 일</h3><span class="td-sub" data-work-sum></span><span class="spacer"></span><span class="td-sub" data-work-at></span><a class="btn sm" href="#/units">물건 추적 보드</a></div>
        <div data-work><div class="loading"><div class="spinner"></div>확인하는 중</div></div>
        <div class="todo-sub-head"><h4>재고 · 사무</h4><span class="td-sub" data-todo-sum></span></div>
        <div data-todo><div class="loading"><div class="spinner"></div>확인하는 중</div></div></div>
      <h3 class="section-title">현황</h3>
      <div class="kpis">
        <div class="card kpi click" data-go="#/inventory" title="재고관리로 이동"><div class="label">총 재고 수량</div><div class="value num">${fmtNumber(totalStock())}</div><div class="sub">일반재고, 전체 창고 합계</div></div>
        <div class="card kpi click" data-go="#/products" title="제품관리로 이동"><div class="label">전체 제품 수</div><div class="value num">${fmtNumber(activeProducts.length)}</div><div class="sub">사용 중 · 중지 ${fmtNumber(state.products.length - activeProducts.length)}</div></div>
        <div class="card kpi click ${low.length ? 'alert' : ''}" data-pop="low" title="부족 품목 보기"><div class="label">안전재고 미달</div><div class="value num">${fmtNumber(low.length)}</div><div class="sub">전체 기준 ${fmtNumber(totalLow)} · 기준창고 ${fmtNumber(baseLow)}</div></div>
        <div class="card kpi click" data-pop="IN" title="오늘 입고 보기"><div class="label">오늘 입고</div><div class="value num" data-k="in">–</div><div class="sub" data-k="insub">개</div></div>
        <div class="card kpi click" data-pop="OUT" title="오늘 출고 보기"><div class="label">오늘 출고</div><div class="value num" data-k="out">–</div><div class="sub" data-k="outsub">개</div></div>
      </div>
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
    // ---------- 처리할 일: 흩어져 있던 알림(백업·수리·배송비·반품·검수·대여·재고)을 한 목록으로 ----------
    // 각 줄: 무엇을, 몇 건, 어디서 처리하는지. 급한 것(빨강)부터
    const todo = [];
    const add = (level, label, count, detail, href, extra = '') => { if (count > 0) todo.push({ level, label, count, detail, href, extra }); };
    const neg = negativeStock();
    add('danger', '마이너스 재고', new Set(neg.map((x) => x.productId)).size, '실물보다 많이 출고됨 · 입고나 재고 실사로 맞추세요', '#/inventory?show=neg');
    add('warn', '안전재고 미달', low.length, `전체 기준 ${fmtNumber(totalLow)} · 기준창고 ${fmtNumber(baseLow)} · 발주 제안에서 한 번에 입고 초안`, '#/inventory?view=order');
    const drawTodo = () => {
      const box = el.querySelector('[data-todo]'); if (!box) return;
      const b = backupStatus();
      const list = todo.filter((t) => t.label !== '백업');
      if (b.due) list.push({ level: 'warn', label: '백업', count: b.last ? b.days : 0, unit: b.last ? '일 지남' : '', detail: b.last ? `마지막 백업 ${escapeHtml(b.last.slice(0, 16))} · ${BACKUP_REMIND_DAYS}일에 한 번 권장` : '아직 백업 사본이 없습니다', href: '', extra: '<button class="btn sm" data-backup-now>지금 백업</button>' });
      const order = { danger: 0, warn: 1, info: 2 };
      list.sort((a, c) => order[a.level] - order[c.level]);
      el.querySelector('[data-todo-sum]').textContent = list.length ? `${list.length}가지` : '';
      box.innerHTML = list.length ? list.map((t) => `<div class="todo-row lv-${t.level}">
          <span class="todo-dot"></span>
          <div class="grow"><div class="td-main">${escapeHtml(t.label)}</div><div class="td-sub">${t.detail}</div></div>
          ${t.count ? `<span class="todo-count num">${fmtNumber(t.count)}<small>${t.unit ?? '건'}</small></span>` : ''}
          ${t.extra || ''}${t.href ? `<a class="btn sm" href="${t.href}">처리하기</a>` : ''}</div>`).join('')
        : '<div class="todo-empty td-sub">재고 부족·배송비·백업 모두 깨끗합니다.</div>';
    };
    drawTodo();
    // ---------- 손댈 물건: 한 건씩, 누르면 물건 카드에서 바로 처리 (1분마다 새로 읽음) ----------
    let showAll = false;
    const drawWork = async (force = false) => {
      const box = el.querySelector('[data-work]'); if (!box) return;
      let items;
      try { items = await workItems({ force }); } catch (err) { box.innerHTML = `<div class="notice error">물건 목록을 읽지 못했습니다: ${escapeHtml(err.message)}</div>`; return; }
      if (!el.isConnected) return;
      const c = countByLevel(items);
      el.querySelector('[data-work-sum]').innerHTML = items.length ? LEVELS.filter(([k]) => c[k]).map(([k, l]) => `<span class="lv-txt lv-${k}">${l} ${fmtNumber(c[k])}</span>`).join(' · ') : '';
      el.querySelector('[data-work-at]').textContent = `${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 기준 · 1분마다 갱신`;
      const shown = showAll ? items : items.slice(0, WORK_SHOW);
      let lastLevel = '';
      box.innerHTML = items.length ? `<div class="work-list">${shown.map((t) => {
        const head = t.level !== lastLevel ? `<div class="work-head lv-${t.level}">${LEVELS.find(([k]) => k === t.level)[1]} ${fmtNumber(c[t.level])}</div>` : '';
        lastLevel = t.level;
        return `${head}<button type="button" class="work-row lv-${t.level}" data-unit="${escapeHtml(t.id)}">
          <span class="todo-dot"></span><span class="wr-label">${escapeHtml(t.label)}</span>
          <span class="wr-main"><strong>${escapeHtml(t.id)}</strong> ${escapeHtml(t.model)}${t.who ? ` <span class="td-sub">· ${escapeHtml(t.who)}</span>` : ''}</span>
          <span class="wr-sub td-sub">${escapeHtml(t.sub)}</span><span class="wr-go">열기 ›</span></button>`;
      }).join('')}</div>${items.length > shown.length ? `<button type="button" class="btn sm work-more" data-work-more>${fmtNumber(items.length - shown.length)}건 더 보기</button>` : ''}`
        : '<div class="empty"><strong>손댈 물건이 없습니다</strong>회수·검수·수리·반납 모두 깨끗합니다.</div>';
    };
    drawWork();
    el.querySelector('[data-work]').addEventListener('click', async (e) => {
      if (e.target.closest('[data-work-more]')) { showAll = true; drawWork(); return; }
      const row = e.target.closest('[data-unit]'); if (!row) return;
      const { openUnit } = await import('../components/unitView.js');
      openUnit(row.dataset.unit, { onChanged: () => drawWork() });
    });
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => { if (document.visibilityState === 'visible' && !document.querySelector('dialog[open]')) drawWork(true); }, 60000);
    onVisible = () => { if (document.visibilityState === 'visible') drawWork(true); };
    document.addEventListener('visibilitychange', onVisible);
    const later = [
      Promise.all([loadRma(), loadFreight()]).then(() => {
        const unclaimed = (state.rma || []).filter((r) => isClaimTarget(r) && claimStatus(r) === '미청구' && freightSummary(r).total > 0);
        const wait = (state.rma || []).filter((r) => claimStatus(r) === '청구함');
        const amt = (list) => list.reduce((a, r) => a + (r.claimAmount || freightSummary(r).total), 0);
        add('warn', '배송비 미청구', unclaimed.length, `${fmtNumber(amt(unclaimed))}원 · 마켓에 청구하지 않은 반품 운임`, '#/returns?tab=freight');
        add('info', '배송비 입금 대기', wait.length, `${fmtNumber(amt(wait))}원`, '#/returns?tab=freight');
      }),
    ];
    later.forEach((pr) => pr.then(drawTodo).catch((e) => console.warn('처리할 일 일부를 불러오지 못했습니다', e)));
    el.querySelector('[data-todo]').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-backup-now]'); if (!btn) return;
      btn.disabled = true; btn.textContent = '백업하는 중…';
      try { const copy = await backupDb(); toast(`백업을 만들었습니다: ${copy.name}`, 'success'); drawTodo(); }
      catch (err) { toast(err.message, 'error'); btn.disabled = false; btn.textContent = '지금 백업'; }
    });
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
          ${sum.recent.map((l) => `<tr><td class="td-sub">${escapeHtml(shortDateTime(l.createdAt))}</td><td style="white-space:nowrap">${escapeHtml(codeName('TXN_TYPE', l.type))}</td><td><span class="td-main">${escapeHtml(state.products.find((p) => p.id === l.productId)?.groupId || l.productId)}</span> <span class="td-sub">${escapeHtml(productName(l.productId).slice(0, 28))}</span></td><td>${escapeHtml(whName(l.warehouseId))}</td><td class="r num">${l.qty > 0 ? '+' : ''}${fmtNumber(l.qty)}</td></tr>`).join('')}
          </tbody></table></div>`
        : '<div class="empty"><strong>아직 거래가 없습니다</strong><a href="#/transactions">입출고관리</a>에서 첫 입고를 등록하세요.</div>';
    } catch (e) {
      const msg = `<div class="notice error">거래기록을 불러오지 못했습니다: ${escapeHtml(e.message)}</div>`;
      el.querySelector('[data-trend]').innerHTML = msg;
      el.querySelector('[data-recent]').innerHTML = `<div class="card-body">${msg}</div>`;
    }
  },
  destroy() {
    clearInterval(refreshTimer); refreshTimer = null;
    if (onVisible) document.removeEventListener('visibilitychange', onVisible);
    onVisible = null;
  },
};
