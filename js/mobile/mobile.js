// 휴대폰 전용 화면: 조회 · 입고 · 출고 · 이동 · 대여 (아래 탭). 카메라 스캔, 큰 버튼, 카드 위주.
// 데이터와 규칙(마이너스 재고 확인, 주문번호 중복 차단 등)은 PC 화면과 같은 서비스를 그대로 씁니다.
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber, dateString, formatPhone } from '../utils/formatter.js';
import { openModal, toast } from '../components/modal.js';
import { openScanner } from '../components/scanner.js';
import { allowingNegative } from '../components/stockGuard.js';
import { openRentalAssign } from '../components/rentalAssign.js';
import { stockByProduct, holdingsByProduct, holdingTotal } from '../services/inventoryService.js';
import { postInOut, postTransfer, ledgerBetween } from '../services/transactionService.js';
import { rentalFleet, returnRental, loadRentalItems, loadRentals } from '../services/rentalService.js';
import { resolve } from '../services/dictionaryService.js';
import { codeName, loadAll } from '../services/dbService.js';
import { loadAssets, assetHistory } from '../services/assetService.js';
import { loadRma } from '../services/rmaService.js';
import { loadRepairs, stageOf } from '../services/repairService.js';
import { uuid } from '../utils/idGenerator.js';

let workTimer = null; // 첫 화면 할 일 목록 새로 읽기 타이머
let workVisible = null;

const compact = (t) => String(t || '').toUpperCase().replace(/[\s_-]/g, '');
const whs = () => state.warehouses.filter((w) => w.active !== 'N');
const baseWh = () => (whs().find((w) => w.isBase === 'Y') || whs()[0])?.id || '';
const whName = (id) => state.warehouses.find((w) => w.id === id)?.name || id;
const LAST = 'propel.m.';
const remember = (k, v) => { try { localStorage.setItem(LAST + k, v); } catch { /* 무시 */ } };
const recall = (k, d = '') => { try { return localStorage.getItem(LAST + k) || d; } catch { return d; } };

/** 최근에 담은 제품 (기기마다 기억, 최대 20개) */
const recentIds = () => { try { return JSON.parse(localStorage.getItem(`${LAST}recent`) || '[]'); } catch { return []; } };
const pushRecent = (ids) => { try { const r = [...ids, ...recentIds().filter((x) => !ids.includes(x))].slice(0, 20); localStorage.setItem(`${LAST}recent`, JSON.stringify(r)); } catch { /* 무시 */ } };

/** 바코드·모델코드·상품명으로 제품 찾기 (스캔 결과용) */
function findByCode(code) {
  const c = String(code || '').trim();
  if (!c) return null;
  const k = compact(c);
  const live = (fn) => state.products.find((p) => p.active !== 'N' && fn(p)) || state.products.find(fn); // 사용 중인 제품 먼저
  return live((p) => p.barcode && String(p.barcode).trim() === c)
    || live((p) => p.groupId && compact(p.groupId) === k)
    || resolve(c).product || null;
}
/** 라벨 번호 — 바코드 글자 또는 QR 주소(…#/units?id=R000001, 예전 …#/assets?open=A000001)에서 꺼냄
 *  R 반품·교환 · Q 검수 · S 수리 · A 자산 · L 대여 · 대여 장비 품목코드(QR 주소로 찍었을 때) */
function assetIdOf(text) {
  const t = String(text || '').trim();
  const m = t.match(/#\/(?:units|assets)\?(?:id|open)=([A-Za-z0-9-]+)/) || t.match(/^([AaRrSsQqLl]\d{6})$/);
  return m ? decodeURIComponent(m[1]).toUpperCase() : '';
}
const LABEL_KIND = { A: '자산', R: '반품·교환', S: '수리', Q: '검수', L: '대여' };
/** 글자로 제품 찾기 (모델코드 앞부분 > 포함 > 이름) */
function searchProducts(text, limit = 30) {
  const q = String(text || '').trim().toLowerCase();
  if (!q) return [];
  const score = (p) => {
    const m = String(p.groupId || '').toLowerCase(); const n = String(p.name || '').toLowerCase(); const b = String(p.barcode || '');
    if (m === q || b === q) return 0;
    if (m.startsWith(q)) return 1;
    if (compact(m).includes(compact(q))) return 2;
    if (n.includes(q)) return 3;
    return 9;
  };
  return state.products.filter((p) => p.active !== 'N').map((p) => ({ p, s: score(p) })).filter((x) => x.s < 9)
    .sort((a, b) => a.s - b.s || String(a.p.groupId).localeCompare(String(b.p.groupId))).slice(0, limit).map((x) => x.p);
}

export function renderMobile(root, { onPc, onSignOut }) {
  let tab = recall('tab', 'lookup');
  root.innerHTML = `
    <div class="m-app">
      <header class="m-top">
        <div class="m-brand"><svg class="logo-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="var(--brand)"/><path d="M11 24.5V7.5h6.2a5.2 5.2 0 0 1 0 10.4H11" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg><b>PROPEL</b>${state.demo ? '<span class="chip warn">데모</span>' : ''}</div>
        <button type="button" class="m-menu-btn" data-menu aria-label="메뉴">⋯</button>
      </header>
      <main class="m-main" data-main></main>
      <nav class="m-tabs">
        <button data-tab="lookup"><span>🔍</span>조회</button>
        <button data-tab="in"><span>📥</span>입고</button>
        <button data-tab="out"><span>📤</span>출고</button>
        <button data-tab="move"><span>🔁</span>이동</button>
        <button data-tab="rental"><span>🤝</span>대여</button>
      </nav>
    </div>`;
  const main = root.querySelector('[data-main]');
  const loadCarts = () => { try { const c = JSON.parse(localStorage.getItem(`${LAST}carts`) || 'null'); if (c?.in && c?.out) return c; } catch { /* 무시 */ } return null; };
  const carts = loadCarts() || { in: { items: [], req: uuid() }, out: { items: [], req: uuid() } };
  if (!carts.move) carts.move = { items: [], req: uuid() };
  const saveCarts = () => { try { localStorage.setItem(`${LAST}carts`, JSON.stringify(carts)); } catch { /* 무시 */ } };
  let lookupText = '';

  const show = () => {
    root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    remember('tab', tab);
    if (tab === 'lookup') drawLookup();
    else if (tab === 'in' || tab === 'out' || tab === 'move') drawMove(tab);
    else drawRental();
    main.scrollTop = 0;
  };
  root.querySelector('.m-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab !== tab) { tab = b.dataset.tab; history.pushState({ mTab: tab }, ''); show(); } });
  // 휴대폰 뒤로가기: 탭 이동은 하나씩 되돌아가고, 맨 처음 화면에서는 "한 번 더 누르면 나갑니다" (바로 앱이 닫히지 않게)
  history.replaceState({ mBase: true }, ''); history.pushState({ mTab: tab }, '');
  let exitArmed = 0;
  const onPop = (e) => {
    const st = e.state || {};
    if (st.unitCard) return; // 물건 카드는 카드 쪽에서
    if (location.hash.length > 1) return; // 라벨 주소(#/units?id=…)로 들어온 것 = 뒤로가기가 아님
    if (st.mTab) { exitArmed = 0; if (st.mTab !== tab) { tab = st.mTab; show(); } return; }
    if (document.querySelector('dialog[open]')) { history.pushState({ mTab: tab }, ''); return; }
    if (exitArmed && Date.now() - exitArmed < 2500) { window.removeEventListener('popstate', onPop); history.back(); return; }
    exitArmed = Date.now();
    history.pushState({ mTab: tab }, '');
    toast('뒤로가기를 한 번 더 누르면 앱을 나갑니다.', 'info');
  };
  window.addEventListener('popstate', onPop);
  root.querySelector('[data-menu]').addEventListener('click', () => {
    const m = openModal({
      title: '메뉴',
      body: `<div class="m-list">
        <div class="td-sub" style="margin-bottom:8px">${escapeHtml(state.user?.email || '')}</div>
        <button type="button" class="btn big" data-m="refresh">데이터 새로고침</button>
        <button type="button" class="btn big" data-m="pc">PC 화면으로 보기</button>
        ${state.demo ? '' : '<button type="button" class="btn big danger" data-m="out">로그아웃</button>'}
      </div>`,
      actions: [{ label: '닫기' }],
    });
    m.body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-m]'); if (!b) return;
      if (b.dataset.m === 'pc') { m.close(); onPc(); }
      if (b.dataset.m === 'out') { m.close(); onSignOut(); }
      if (b.dataset.m === 'refresh') { b.disabled = true; try { await loadAll(); toast('최신 데이터로 새로고침했습니다.', 'success'); m.close(); show(); } catch (err) { toast(err.message, 'error'); b.disabled = false; } }
    });
  });

  // ---------- 조회 ----------
  function productCard(p, map) {
    const s = map.get(p.id); const by = s?.byWarehouse || {};
    const total = s?.total || 0;
    return `<button type="button" class="m-card m-prod" data-pid="${escapeHtml(p.id)}">
      <div class="m-row"><b class="m-model">${escapeHtml(p.groupId || p.id)}</b><span class="m-total ${total <= 0 ? 'neg' : ''}">${fmtNumber(total)}<small>개</small></span></div>
      <div class="m-name">${escapeHtml(p.name)}</div>
      <div class="m-chips">${whs().map((w) => `<span class="chip ${(by[w.id] || 0) < 0 ? 'danger' : (by[w.id] || 0) > 0 ? 'info' : 'mute'}">${escapeHtml(w.name)} ${fmtNumber(by[w.id] || 0)}</span>`).join('')}</div>
    </button>`;
  }
  async function openProduct(p) {
    const map = stockByProduct(); const s = map.get(p.id); const by = s?.byWarehouse || {};
    const m = openModal({
      title: p.groupId || p.name,
      body: `<div class="m-name" style="margin-bottom:10px">${escapeHtml(p.name)}</div>
        <div class="m-big">${fmtNumber(s?.total || 0)}<small>개 (새상품 전체)</small></div>
        <div class="m-whlist">${whs().map((w) => `<div class="m-row"><span>${escapeHtml(w.name)}${w.isBase === 'Y' ? ' <span class="chip info">기준</span>' : ''}</span><b class="${(by[w.id] || 0) < 0 ? 'neg' : ''}">${fmtNumber(by[w.id] || 0)}</b></div>`).join('')}</div>
        <div data-hold></div>
        <div class="td-sub" style="margin:8px 0">${escapeHtml(codeName('BRAND', p.brandCode))} · ${escapeHtml(codeName('CATEGORY', p.categoryCode))}${p.barcode ? ` · 바코드 ${escapeHtml(p.barcode)}` : ''}${p.safetyStock ? ` · 안전재고 ${fmtNumber(p.safetyStock)}` : ''}</div>
        <h3 class="section-title">최근 입출고 (30일)</h3><div data-hist class="td-sub">불러오는 중…</div>`,
      actions: [{ label: '닫기' }],
    });
    // 새상품 밖: 자산(리퍼·중고·전시)·대여 장비 — 섞지 않고 아래에 따로
    Promise.all([loadAssets(), loadRentalItems(), loadRentals()]).then(() => {
      const h = holdingsByProduct().get(p.id); const box = m.body.querySelector('[data-hold]');
      if (!box || !h) return;
      box.innerHTML = `<h3 class="section-title">새상품 밖 (따로 관리)</h3><div class="m-whlist">
        ${Object.entries(h.byStatus).map(([st, n]) => `<div class="m-row"><span>${escapeHtml(codeName('ASSET_STATUS', st))} 자산</span><b>${fmtNumber(n)}</b></div>`).join('')}
        ${h.rental ? `<div class="m-row"><span>대여 장비${h.rentalOut ? ` <span class="chip warn">대여 중 ${fmtNumber(h.rentalOut)}</span>` : ''}</span><b>${fmtNumber(h.rental)}</b></div>` : ''}
        <div class="m-row"><span><strong>총 보유</strong> <span class="td-sub">(참고)</span></span><b>${fmtNumber(holdingTotal(s?.total || 0, h))}</b></div></div>`;
    }).catch(() => {});
    try {
      const from = new Date(); from.setDate(from.getDate() - 30);
      const lines = (await ledgerBetween(dateString(from), dateString())).filter((l) => l.productId === p.id && l.cancelled !== 'Y').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 15);
      m.body.querySelector('[data-hist]').innerHTML = lines.length ? lines.map((l) => `<div class="m-row m-hist"><span>${escapeHtml(l.bizDate.slice(5))} · ${escapeHtml(codeName('TXN_TYPE', l.type))}<br><small>${escapeHtml(whName(l.warehouseId))}${l.refNo ? ` · ${escapeHtml(l.refNo)}` : ''}</small></span><b class="${l.qty < 0 ? 'neg' : 'pos'}">${l.qty > 0 ? '+' : ''}${fmtNumber(l.qty)}</b></div>`).join('') : '최근 30일 입출고가 없습니다.';
    } catch (err) { m.body.querySelector('[data-hist]').textContent = err.message; }
  }
  // ---------- 자산 현황 (자산 라벨의 QR·바코드) ----------
  /** 라벨 번호 열기: A=자산, R=반품·교환(검수 라벨), S=수리 */
  // 라벨을 찍으면 물건 카드: 지금 단계 · 이력 · 다음 할 일 (처리는 PC 화면으로 넘어가서)
  async function openLabel(id) {
    const { openUnit } = await import('../components/unitView.js');
    await openUnit(id, { mobile: true, onPc: (href) => { onPc({ remember: false }); location.hash = href; }, onNext: scanLabel, onChanged: () => refreshWork() });
  }
  // 라벨 찍기: 찍으면 물건 카드 → 처리 → "다음 라벨 찍기"로 계속
  function scanLabel() {
    openScanner({ title: '라벨 찍기 (QR·바코드)', onCode: (code) => { setTimeout(() => openLabel(code), 50); return `라벨 ${code.length > 20 ? '' : code}`; } });
  }

  async function openAsset(id) {
    let a = null;
    try { a = (await loadAssets()).find((x) => x.id === id); } catch (err) { toast(err.message, 'error'); return; }
    if (!a) { toast(`자산 ${id}을(를) 찾지 못했습니다.`, 'error'); return; }
    const p = state.products.find((x) => x.id === a.productId);
    const m = openModal({
      title: `자산 ${a.id}`,
      body: `<div class="m-row"><b class="m-model">${escapeHtml(p?.groupId || '')}</b>${a.state === '종료' ? `<span class="chip mute">종료 · ${escapeHtml(a.closeReason || '')}</span>` : '<span class="chip ok">보유 중</span>'}</div>
        <div class="m-name" style="margin:4px 0 10px">${escapeHtml(p?.name || '')}</div>
        <div class="m-whlist">
          <div class="m-row"><span>상태</span><b>${escapeHtml(codeName('ASSET_STATUS', a.status))}</b></div>
          <div class="m-row"><span>창고</span><b>${escapeHtml(whName(a.warehouseId))}</b></div>
          ${a.identifier ? `<div class="m-row"><span>식별정보</span><b>${escapeHtml(a.identifier)}</b></div>` : ''}
          <div class="m-row"><span>들어온 경로</span><b>${escapeHtml(a.source || '')}</b></div>
          <div class="m-row"><span>등록</span><b>${escapeHtml(String(a.createdAt || '').slice(0, 10))}</b></div>
          <div class="m-row"><span>최근 변경</span><b>${escapeHtml(String(a.updatedAt || '').slice(0, 16))}</b></div>
        </div>
        <h3 class="section-title">이력</h3><div data-hist class="td-sub">불러오는 중…</div>`,
      actions: [{ label: '닫기' }],
    });
    try {
      const h = await assetHistory(a.id);
      m.body.querySelector('[data-hist]').innerHTML = h.length ? h.slice(0, 15).map((x) => `<div class="m-row m-hist"><span>${escapeHtml(String(x.at || '').slice(0, 10))} · ${escapeHtml(x.event)}${x.reason ? `<br><small>${escapeHtml(x.reason)}</small>` : ''}</span><small>${x.toWarehouseId ? escapeHtml(whName(x.toWarehouseId)) : ''}</small></div>`).join('') : '이력이 없습니다.';
    } catch (err) { m.body.querySelector('[data-hist]').textContent = err.message; }
  }
  const openAssetFromHash = () => { const id = assetIdOf(location.hash); if (id) { openLabel(id); history.replaceState({ mTab: tab }, '', location.pathname + location.search); } };

  // ---------- 첫 화면 할 일: 회수·검수·수리·반납 물건을 한 건씩 (누르면 물건 카드에서 바로 처리) ----------
  async function drawWorkList(force) {
    const box = main.querySelector('[data-mwork]');
    if (!box) return;
    let items;
    try { const { workItems } = await import('../services/todoService.js'); items = await workItems({ force }); }
    catch (err) { box.innerHTML = `<div class="m-empty">할 일을 읽지 못했습니다: ${escapeHtml(err.message)}</div>`; return; }
    if (!box.isConnected) return;
    const { countByLevel, LEVELS } = await import('../services/todoService.js');
    const c = countByLevel(items);
    box.innerHTML = items.length ? `<h3 class="m-sec">할 일 <small>${LEVELS.filter(([k]) => c[k]).map(([k, l]) => `<span class="lv-txt lv-${k}">${l} ${fmtNumber(c[k])}</span>`).join(' · ')}</small></h3>
      ${items.slice(0, 30).map((t) => `<button type="button" class="m-card m-work lv-${t.level}" data-asset="${escapeHtml(t.id)}">
        <div class="m-row"><b class="mw-label">${escapeHtml(t.label)}</b><span class="m-model">${escapeHtml(t.id)}</span></div>
        <div class="m-name">${escapeHtml(t.model)}${t.who ? ` · ${escapeHtml(t.who)}` : ''}</div>
        <div class="td-sub">${escapeHtml(t.sub)}</div></button>`).join('')}
      ${items.length > 30 ? `<div class="m-empty"><small>${fmtNumber(items.length - 30)}건 더 있음 · PC의 물건 추적 보드에서 전체 보기</small></div>` : ''}`
      : '<div class="m-empty"><b>손댈 물건이 없습니다</b><br><small>회수·검수·수리·반납 모두 깨끗합니다.</small></div>';
  }
  const refreshWork = () => { if (tab === 'lookup' && !lookupText.trim()) drawWorkList(true); };
  // 1분마다·화면으로 돌아올 때 새로 읽음 (휴대폰 화면을 다시 열어도 타이머가 겹치지 않게 하나만)
  clearInterval(workTimer);
  workTimer = setInterval(() => { if (document.visibilityState === 'visible' && !document.querySelector('dialog[open]') && main.isConnected) refreshWork(); }, 60000);
  if (workVisible) document.removeEventListener('visibilitychange', workVisible);
  workVisible = () => { if (document.visibilityState === 'visible' && main.isConnected) refreshWork(); };
  document.addEventListener('visibilitychange', workVisible);

  function drawLookup() {
    main.innerHTML = `<div class="m-pad">
      <button type="button" class="m-labelscan" data-labelscan><span class="m-ls-icon">▦</span><span><b>라벨 찍기</b><small>반품·수리·대여·리퍼 물건 · 찍고 처리하고 다음 라벨</small></span></button>
      <div class="m-search"><input class="input" type="search" data-q placeholder="모델코드·제품명·바코드·라벨번호" value="${escapeHtml(lookupText)}"><button type="button" class="btn primary" data-scan>📷 스캔</button></div>
      <div data-res></div></div>`;
    const res = main.querySelector('[data-res]');
    const draw = () => {
      const map = stockByProduct();
      const list = searchProducts(lookupText);
      const aid = assetIdOf(lookupText);
      res.innerHTML = aid ? `<button type="button" class="m-card" data-asset="${escapeHtml(aid)}"><div class="m-row"><b class="m-model">${LABEL_KIND[aid[0]] || '라벨'} ${escapeHtml(aid)}</b><span class="chip info">현황 보기</span></div></button>`
        : lookupText.trim()
        ? (list.length ? list.map((p) => productCard(p, map)).join('') : '<div class="m-empty">맞는 제품이 없습니다.</div>')
        : `<div data-mwork><div class="m-empty">할 일을 확인하는 중…</div></div>
          <div class="m-empty" style="padding-top:8px"><small>제품을 검색하거나 <b>📷 스캔</b>으로 바코드를 찍으세요 · 창고 ${whs().length}곳 · 제품 ${fmtNumber(state.products.length)}개</small></div>`;
      if (!lookupText.trim()) drawWorkList(false);
    };
    draw();
    let t = null;
    main.querySelector('[data-q]').addEventListener('input', (e) => { lookupText = e.target.value; clearTimeout(t); t = setTimeout(draw, 150); });
    res.addEventListener('click', (e) => { const as = e.target.closest('[data-asset]'); if (as) { openLabel(as.dataset.asset); return; } const c = e.target.closest('[data-pid]'); if (c) openProduct(state.products.find((p) => p.id === c.dataset.pid)); });
    main.querySelector('[data-labelscan]').addEventListener('click', scanLabel);
    main.querySelector('[data-scan]').addEventListener('click', () => openScanner({
      title: '재고 조회 스캔',
      onCode: (code) => {
        const aid = assetIdOf(code);
        if (aid) { setTimeout(() => openLabel(aid), 50); return `${LABEL_KIND[aid[0]] || '라벨'} ${aid}`; }
        const p = findByCode(code);
        if (!p) { setTimeout(() => openLabel(code), 50); return `라벨 찾는 중: ${code}`; }
        lookupText = p.groupId || code; main.querySelector('[data-q]').value = lookupText; draw(); setTimeout(() => openProduct(p), 50);
        return p.groupId;
      },
    }));
  }

  // ---------- 입고 · 출고 ----------
  const TYPES = { in: ['IN_GENERAL', 'IN_PO', 'IN_ETC'], out: ['OUT_ONLINE', 'OUT_RETAIL', 'OUT_ROCKET', 'OUT_ETC'] };
  function drawMove(kind) {
    const cart = carts[kind];
    const isMove = kind === 'move';
    const isOut = kind === 'out' || isMove; // 이동은 보내는 창고에서 빠짐
    const label = isMove ? '이동' : isOut ? '출고' : '입고';
    const wh = recall(`${kind}.wh`, baseWh());
    const to = recall('move.to', whs().find((w) => w.id !== wh)?.id || '');
    main.innerHTML = `<div class="m-pad">
      <div class="m-form">
        <label><span>${isMove ? '보내는 창고' : '창고'}</span><select class="input" data-f="wh">${whs().map((w) => `<option value="${escapeHtml(w.id)}" ${w.id === wh ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('')}</select></label>
        ${isMove ? `<label><span>받는 창고</span><select class="input" data-f="to">${whs().map((w) => `<option value="${escapeHtml(w.id)}" ${w.id === to ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('')}</select></label>
        <label><span>메모 (선택)</span><input class="input" data-f="ref" value="${escapeHtml(cart.ref || '')}" placeholder="예: 매장 진열분"></label>` : `
        <label><span>종류</span><select class="input" data-f="type">${TYPES[kind].map((t) => `<option value="${t}" ${t === recall(`${kind}.type`) ? 'selected' : ''}>${escapeHtml(codeName('TXN_TYPE', t))}</option>`).join('')}</select></label>
        ${isOut ? `<label><span>상호 *</span><select class="input" data-f="company"><option value="">상호 선택</option>${(state.codes.COMPANY || []).filter((c) => c.active !== 'N').map((c) => `<option value="${escapeHtml(c.code)}" ${c.code === recall('out.company') ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}</select></label>` : ''}
        <label><span>${isOut ? '주문번호' : '참조번호'} (선택)</span><input class="input" data-f="ref" value="${escapeHtml(cart.ref || '')}" placeholder="${isOut ? '주문번호' : '발주번호 등'}"></label>`}
      </div>
      <div class="m-pick-row"><button type="button" class="btn big" data-pick>📋 목록에서 고르기</button><button type="button" class="btn primary big" data-scan>📷 연속 스캔</button></div>
      <div class="m-search"><input class="input" type="search" data-q placeholder="또는 모델코드·제품명 검색해서 담기"></div>
      <div data-sugg></div>
      <div data-cart></div>
    </div>
    <div class="m-action"><button type="button" class="btn primary big" data-submit></button></div>`;
    const get = (k) => main.querySelector(`[data-f="${k}"]`);
    ['wh', 'to', 'type', 'company'].forEach((k) => get(k)?.addEventListener('change', (e) => { remember(`${kind}.${k}`, e.target.value); drawCart(); }));
    get('ref').addEventListener('input', (e) => { cart.ref = e.target.value; });
    const add = (p, n = 1) => {
      const it = cart.items.find((x) => x.productId === p.id);
      if (it) it.qty += n; else cart.items.unshift({ productId: p.id, qty: n });
      pushRecent([p.id]);
      drawCart();
      return `${p.groupId} (${cart.items.find((x) => x.productId === p.id).qty}개)`;
    };
    function drawCart() {
      const map = stockByProduct(); const w = get('wh').value;
      const total = cart.items.reduce((a, x) => a + x.qty, 0);
      const toW = isMove ? get('to').value : '';
      main.querySelector('[data-cart]').innerHTML = cart.items.length ? cart.items.map((x, i) => {
        const p = state.products.find((q) => q.id === x.productId); const st = map.get(x.productId)?.byWarehouse?.[w] || 0;
        const parts = x.parts || []; const short = isOut && st < x.qty;
        const calc = !isOut ? `<div class="m-calc">
            ${parts.length ? `<div class="m-parts">${parts.map((n, j) => `<span class="m-part">${j + 1}번 <b>${fmtNumber(n)}</b><button type="button" data-delpart="${i}:${j}" aria-label="${j + 1}번 빼기">✕</button></span>`).join('')}</div>` : ''}
            <form class="m-calc-row" data-partform="${i}"><input class="input" type="number" inputmode="numeric" min="1" placeholder="파레트 수량" data-partin="${i}"><button type="submit" class="btn primary">＋ 더하기</button></form>
            ${parts.length ? `<div class="m-sum">파레트 ${parts.length}개 · 합계 <b>${fmtNumber(x.qty)}</b>개</div>` : '<div class="td-sub">파레트마다 수량을 넣고 더하기 → 합계가 입고 수량이 됩니다</div>'}
          </div>` : '';
        return `<div class="m-card m-item" data-pid="${escapeHtml(x.productId)}"><div class="m-row"><b class="m-model">${escapeHtml(p?.groupId || '')}</b><span class="m-row" style="gap:4px"><b class="m-total">${fmtNumber(x.qty)}<small>개</small></b><button type="button" class="m-x" data-del="${i}" aria-label="빼기">✕</button></span></div>
          <div class="m-name">${escapeHtml(p?.name || '')}</div>
          <div class="m-row"><span class="td-sub ${short ? 'neg' : ''}">${escapeHtml(whName(w))} 재고 ${fmtNumber(st)}${short ? ' · 모자람' : ''}${!isOut ? ` → 입고 후 ${fmtNumber(st + x.qty)}` : ''}${isMove ? ` → ${escapeHtml(whName(toW))} ${fmtNumber((map.get(x.productId)?.byWarehouse?.[toW] || 0) + x.qty)}` : ''}</span>
            ${parts.length ? '' : `<span class="m-qty"><button type="button" data-dec="${i}">−</button><input type="number" inputmode="numeric" min="1" value="${x.qty}" data-qty="${i}"><button type="button" data-inc="${i}">＋</button></span>`}</div>${calc}</div>`;
      }).join('') : `<div class="m-empty">담은 제품이 없습니다.<br>${isOut ? '' : '파레트별로 세려면 제품을 담은 뒤 카드의 <b>파레트 수량 → ＋ 더하기</b>를 쓰세요.<br>'}<b>📋 목록</b>이나 <b>📷 연속 스캔</b>으로 담으세요.</div>`;
      saveCarts();
      const btn = main.querySelector('[data-submit]');
      btn.textContent = cart.items.length ? `${cart.items.length}품목 · ${fmtNumber(total)}개 ${label} 처리` : `${label}할 제품을 담으세요`;
      btn.disabled = !cart.items.length;
    }
    drawCart();
    const sugg = main.querySelector('[data-sugg]');
    let t = null;
    main.querySelector('[data-q]').addEventListener('input', (e) => {
      clearTimeout(t);
      t = setTimeout(() => {
        const list = searchProducts(e.target.value, 8); const map = stockByProduct(); const w = get('wh').value;
        sugg.innerHTML = list.map((p) => `<button type="button" class="m-sugg" data-add="${escapeHtml(p.id)}"><b>${escapeHtml(p.groupId)}</b> <span>${escapeHtml(p.name.slice(0, 30))}</span><em>${fmtNumber(map.get(p.id)?.byWarehouse?.[w] || 0)}</em></button>`).join('');
      }, 150);
    });
    sugg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-add]'); if (!b) return;
      add(state.products.find((p) => p.id === b.dataset.add));
      sugg.innerHTML = ''; main.querySelector('[data-q]').value = '';
    });
    const focusPart = (pid) => setTimeout(() => { const card = main.querySelector(`.m-item[data-pid="${CSS.escape(pid)}"] [data-partin]`); card?.focus(); }, 0);
    main.querySelector('[data-cart]').addEventListener('submit', (e) => {
      const form = e.target.closest('[data-partform]'); if (!form) return;
      e.preventDefault();
      const it = cart.items[Number(form.dataset.partform)];
      const n = Math.floor(Number(form.querySelector('[data-partin]').value) || 0);
      if (n <= 0) { toast('파레트 수량을 넣어 주세요.', 'error'); return; }
      if (!it.parts || !it.parts.length) it.parts = [];
      it.parts.push(n); it.qty = it.parts.reduce((a, b) => a + b, 0);
      drawCart(); focusPart(it.productId);
    });
    main.querySelector('[data-cart]').addEventListener('click', (e) => {
      const dp = e.target.closest('[data-delpart]');
      if (dp) {
        const [ii, jj] = dp.dataset.delpart.split(':').map(Number); const it = cart.items[ii];
        it.parts.splice(jj, 1); it.qty = it.parts.length ? it.parts.reduce((a, b) => a + b, 0) : 1; if (!it.parts.length) delete it.parts;
        drawCart(); return;
      }
      const i = (k) => Number(e.target.closest(`[data-${k}]`)?.dataset[k]);
      if (e.target.closest('[data-del]')) { cart.items.splice(i('del'), 1); drawCart(); }
      if (e.target.closest('[data-inc]')) { cart.items[i('inc')].qty += 1; drawCart(); }
      if (e.target.closest('[data-dec]')) { const it = cart.items[i('dec')]; it.qty = Math.max(1, it.qty - 1); drawCart(); }
    });
    main.querySelector('[data-cart]').addEventListener('change', (e) => { const q = e.target.closest('[data-qty]'); if (q) { cart.items[Number(q.dataset.qty)].qty = Math.max(1, Math.floor(Number(q.value) || 1)); drawCart(); } });
    main.querySelector('[data-scan]').addEventListener('click', () => openScanner({
      title: `${label} 스캔 (찍을 때마다 1개)`, continuous: true,
      onCode: (code) => {
        const p = findByCode(code);
        if (p) return add(p);
        // 입고할 때 처음 보는 바코드 → 그 자리에서 새 제품 등록 (출고·이동은 없는 제품을 내보낼 수 없으니 안내만)
        if (kind === 'in') {
          setTimeout(() => import('../components/newProduct.js').then(({ openNewProductDialog }) => openNewProductDialog(code, (np) => add(np), { note: '휴대폰 입고에서 등록' })), 50);
          return { ok: false, text: `처음 보는 바코드: ${code} → 새 제품 등록` };
        }
        toast(`찾지 못했습니다: ${code}`, 'error'); return { ok: false, text: `못 찾음: ${code}` };
      },
    }));
    main.querySelector('[data-pick]').addEventListener('click', () => openPicker({
      warehouseId: get('wh').value, onlyStock: isOut, label,
      onDone: (picked) => { picked.forEach(({ productId, qty }) => add(state.products.find((p) => p.id === productId), qty)); },
    }));
    main.querySelector('[data-submit]').addEventListener('click', async (e) => {
      if (isMove && get('wh').value === get('to').value) { toast('보내는 창고와 받는 창고가 같습니다.', 'error'); return; }
      if (kind === 'out' && !get('company').value) { toast('상호를 선택해 주세요.', 'error'); return; }
      const btn = e.target; btn.disabled = true;
      try {
        const res = isMove ? await allowingNegative((neg) => postTransfer({
          fromId: get('wh').value, toId: get('to').value, items: cart.items.map((x) => ({ productId: x.productId, qty: x.qty })),
          bizDate: dateString(), memo: [get('ref').value.trim(), '휴대폰 이동'].filter(Boolean).join(' · '), requestId: cart.req, allowNegative: neg,
        })) : await allowingNegative((neg) => postInOut({
          type: get('type').value, warehouseId: get('wh').value, companyCode: isOut ? get('company').value : '', refNo: get('ref').value.trim(),
          memo: `휴대폰 ${label}`, items: cart.items.map((x) => ({ productId: x.productId, qty: x.qty })), requestId: cart.req, allowNegative: neg,
        }));
        toast(`${label} 처리했습니다 (${res.txnId}, ${cart.items.length}품목).`, 'success');
        carts[kind] = { items: [], req: uuid() };
        saveCarts();
        drawMove(kind);
      } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
    });
  }

  // ---------- 목록에서 제품 고르기 (검색·브랜드·분류·재고 있는 것만, 최근 담은 제품 먼저) ----------
  function openPicker({ warehouseId, onlyStock, label, onDone }) {
    const map = stockByProduct();
    const sel = new Map(); // 제품ID → 수량
    const f = { q: '', brand: '', cat: '', stock: onlyStock };
    const used = (k) => [...new Set(state.products.filter((p) => p.active !== 'N').map((p) => p[k]).filter(Boolean))];
    const opts = (group, list, v) => list.map((c) => ({ c, n: codeName(group, c) })).sort((a, b) => a.n.localeCompare(b.n)).map(({ c, n }) => `<option value="${escapeHtml(c)}" ${c === v ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');
    const m = openModal({
      title: `${label}할 제품 고르기`,
      body: `<div class="m-picker">
        <input class="input" type="search" data-pq placeholder="모델코드·제품명">
        <div class="m-form" style="margin:8px 0">
          <label><span>브랜드</span><select class="input" data-pb><option value="">전체</option>${opts('BRAND', used('brandCode'), '')}</select></label>
          <label><span>분류</span><select class="input" data-pc><option value="">전체</option>${opts('CATEGORY', used('categoryCode'), '')}</select></label>
        </div>
        <label class="td-sub" style="display:flex;gap:6px;align-items:center;margin-bottom:8px"><input type="checkbox" data-ps ${onlyStock ? 'checked' : ''}> ${escapeHtml(whName(warehouseId))}에 재고 있는 것만</label>
        <div data-plist></div></div>`,
      actions: [{ label: '취소' }, {
        label: '담기', variant: 'primary',
        onClick: () => { const picked = [...sel.entries()].filter(([, q]) => q > 0).map(([productId, qty]) => ({ productId, qty })); if (!picked.length) throw new Error('제품을 눌러 고르세요.'); onDone(picked); toast(`${picked.length}품목을 담았습니다.`, 'success'); return true; },
      }],
    });
    m.dialog.classList.add('m-picker-dlg');
    const okBtn = [...m.dialog.querySelectorAll('.modal-foot button')].pop();
    let limit = 60;
    const row = (p) => {
      const st = map.get(p.id)?.byWarehouse?.[warehouseId] || 0; const q = sel.get(p.id) || 0;
      return `<div class="m-prow ${q ? 'on' : ''}" data-pp="${escapeHtml(p.id)}"><div class="m-ptxt"><b>${escapeHtml(p.groupId || '')}</b><span>${escapeHtml(p.name)}</span><small class="${st <= 0 ? 'neg' : ''}">재고 ${fmtNumber(st)}</small></div>
        ${q ? `<span class="m-qty sm"><button type="button" data-pdec="${escapeHtml(p.id)}">−</button><b>${q}</b><button type="button" data-pinc="${escapeHtml(p.id)}">＋</button></span>` : '<span class="m-plus">＋</span>'}</div>`;
    };
    const draw = () => {
      const q = f.q.trim().toLowerCase();
      const list = state.products.filter((p) => p.active !== 'N' && (!f.brand || p.brandCode === f.brand) && (!f.cat || p.categoryCode === f.cat)
        && (!f.stock || (map.get(p.id)?.byWarehouse?.[warehouseId] || 0) > 0 || sel.has(p.id))
        && (!q || [p.groupId, p.name, p.barcode].some((v) => String(v || '').toLowerCase().includes(q))))
        .sort((a, b) => String(a.groupId).localeCompare(String(b.groupId)));
      const rec = !q && !f.brand && !f.cat ? recentIds().map((id) => list.find((p) => p.id === id)).filter(Boolean).slice(0, 8) : [];
      const rest = list.filter((p) => !rec.includes(p));
      m.body.querySelector('[data-plist]').innerHTML = `${rec.length ? `<div class="m-psec">최근에 담은 제품</div>${rec.map(row).join('')}<div class="m-psec">전체 (${fmtNumber(rest.length)})</div>` : `<div class="m-psec">${fmtNumber(list.length)}개</div>`}
        ${rest.slice(0, limit).map(row).join('') || '<div class="m-empty">맞는 제품이 없습니다.</div>'}
        ${rest.length > limit ? `<button type="button" class="btn big" data-more style="width:100%;margin-top:8px">더 보기 (${fmtNumber(rest.length - limit)}개 남음)</button>` : ''}`;
      const n = [...sel.values()].filter((x) => x > 0).length; const tot = [...sel.values()].reduce((a, b) => a + b, 0);
      okBtn.textContent = n ? `${n}품목 · ${fmtNumber(tot)}개 담기` : '담기';
    };
    draw();
    let t = null;
    m.body.querySelector('[data-pq]').addEventListener('input', (e) => { f.q = e.target.value; limit = 60; clearTimeout(t); t = setTimeout(draw, 150); });
    m.body.querySelector('[data-pb]').addEventListener('change', (e) => { f.brand = e.target.value; limit = 60; draw(); });
    m.body.querySelector('[data-pc]').addEventListener('change', (e) => { f.cat = e.target.value; limit = 60; draw(); });
    m.body.querySelector('[data-ps]').addEventListener('change', (e) => { f.stock = e.target.checked; limit = 60; draw(); });
    m.body.querySelector('[data-plist]').addEventListener('click', (e) => {
      if (e.target.closest('[data-more]')) { limit += 60; draw(); return; }
      const inc = e.target.closest('[data-pinc]'); const dec = e.target.closest('[data-pdec]');
      if (inc) { sel.set(inc.dataset.pinc, (sel.get(inc.dataset.pinc) || 0) + 1); draw(); return; }
      if (dec) { const v = (sel.get(dec.dataset.pdec) || 0) - 1; if (v > 0) sel.set(dec.dataset.pdec, v); else sel.delete(dec.dataset.pdec); draw(); return; }
      const r = e.target.closest('[data-pp]'); if (r) { sel.set(r.dataset.pp, (sel.get(r.dataset.pp) || 0) + 1); draw(); }
    });
  }

  // ---------- 대여 ----------
  let rentalText = '';
  async function drawRental() {
    main.innerHTML = `<div class="m-pad">
      <div class="m-search"><input class="input" type="search" data-q placeholder="품목코드·모델·대여자" value="${escapeHtml(rentalText)}"><button type="button" class="btn primary" data-new>＋ 대여 등록</button></div>
      <div data-sum class="td-sub" style="margin:4px 2px 10px"></div><div data-list><div class="m-empty">불러오는 중…</div></div></div>`;
    let fleet = [];
    const draw = () => {
      const q = rentalText.trim().toLowerCase();
      const out = fleet.filter((x) => x.active).filter((x) => !q || [x.item.code, x.item.model, x.item.item, x.active.renter].some((v) => String(v || '').toLowerCase().includes(q)))
        .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.active.dueDate.localeCompare(b.active.dueDate));
      main.querySelector('[data-sum]').textContent = `대여 중 ${fleet.filter((x) => x.active).length}대 · 반납 지남 ${fleet.filter((x) => x.overdue).length}대 · 대여 가능 ${fleet.filter((x) => x.available).length}대`;
      main.querySelector('[data-list]').innerHTML = out.length ? out.map((x) => `<div class="m-card ${x.overdue ? 'm-over' : ''}">
          <div class="m-row"><b class="m-model">${escapeHtml(x.item.code)}</b>${x.overdue ? '<span class="chip danger">반납 지남</span>' : '<span class="chip info">대여 중</span>'}</div>
          <div class="m-name">${escapeHtml(`${x.item.model || ''} ${x.item.item || ''}`)}</div>
          <div class="td-sub">${escapeHtml(x.active.renter)}${x.active.mobile ? ` · <a href="tel:${escapeHtml(x.active.mobile)}">${escapeHtml(formatPhone(x.active.mobile))}</a>` : ''}<br>${escapeHtml(x.active.startDate)} ~ <b class="${x.overdue ? 'neg' : ''}">${escapeHtml(x.active.dueDate)}</b></div>
          <button type="button" class="btn big" data-ret="${escapeHtml(x.item.code)}" style="margin-top:8px;width:100%">반납 처리</button></div>`).join('')
        : '<div class="m-empty">대여 중인 장비가 없습니다.</div>';
    };
    const reload = async () => { fleet = await rentalFleet(true); draw(); };
    try { await reload(); } catch (err) { main.querySelector('[data-list]').innerHTML = `<div class="m-empty">${escapeHtml(err.message)}</div>`; }
    main.querySelector('[data-q]').addEventListener('input', (e) => { rentalText = e.target.value; draw(); });
    main.querySelector('[data-new]').addEventListener('click', () => openRentalAssign({ hint: '', onDone: () => reload() }));
    main.querySelector('[data-list]').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ret]'); if (!b) return;
      const x = fleet.find((f) => f.item.code === b.dataset.ret);
      const rm = openModal({
        title: `반납 · ${x.item.code}`,
        body: `<p style="margin-top:0">${escapeHtml(x.active.renter)} · ${escapeHtml(x.active.startDate)} ~ ${escapeHtml(x.active.dueDate)}</p>
          <div class="m-form"><label><span>반납일</span><input class="input" type="date" name="date" value="${dateString()}"></label>
          <div style="grid-column:1 / -1"><span class="td-sub">상태</span><div class="ua-choices"><label class="ua-choice"><input type="radio" name="cond" value="정상"><span>정상 → 다시 대여 가능</span></label><label class="ua-choice danger"><input type="radio" name="cond" value="이상"><span>이상 있음 → 검수 대기</span></label></div></div>
          <label data-sym hidden><span>이상 내용</span><input class="input" name="symptom" maxlength="200" placeholder="예) 호스 찢어짐"></label></div>`,
        actions: [{ label: '취소' }, {
          label: '반납 처리', variant: 'primary', submit: true,
          async onClick({ body }) {
            const v = (k) => (k === 'cond' ? body.querySelector('[name=cond]:checked')?.value || '' : body.querySelector(`[name=${k}]`).value);
            const s = await returnRental(x.active, { returnedDate: v('date'), condition: v('cond'), symptom: v('symptom').trim() });
            toast(s.inspectionId ? `반납 처리하고 검수로 보냈습니다 (${s.inspectionId}).` : '반납 처리했습니다.', 'success');
            reload();
            return true;
          },
        }],
      });
      const okBtn = rm.dialog.querySelector('.modal-foot .btn.primary'); okBtn?.classList.add('is-dim'); // 고르기 전엔 흐리게
      rm.body.addEventListener('change', () => { const c = rm.body.querySelector('[name=cond]:checked')?.value; rm.body.querySelector('[data-sym]').hidden = c !== '이상'; okBtn?.classList.toggle('is-dim', !c); if (okBtn && c) okBtn.textContent = c === '정상' ? '정상 반납' : '검수 대기로 반납'; });
    });
  }

  show();
  openAssetFromHash(); // 자산 라벨 QR로 들어온 경우
  window.addEventListener('hashchange', openAssetFromHash);
  const unsub = onStateChange(() => { if (tab === 'lookup' && lookupText) drawLookup(); });
  return () => { unsub?.(); window.removeEventListener('hashchange', openAssetFromHash); window.removeEventListener('popstate', onPop); };
}
