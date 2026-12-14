// 상단 바: 메뉴 열기(모바일), 화면 제목, 통합 검색, 재고 부족 알림, 사용자 메뉴
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber, initials, formatPhone } from '../utils/formatter.js';
import { lowStockProducts, stockByProduct } from '../services/inventoryService.js';
import { codeName } from '../services/dbService.js';
import { navigate } from '../core/router.js';
import { productOf, phaseLabel } from '../services/unitService.js';

const SEARCH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
const BELL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>';

export function renderHeader(el, { onSignOut, onMobile }) {
  el.innerHTML = `
    <button class="icon-btn menu-toggle" data-menu aria-label="메뉴 열기">☰</button>
    <h1 data-title></h1>
    ${state.demo ? '<span class="chip warn" title="새로고침하면 데이터가 사라집니다">데모 모드 · 저장되지 않음</span>' : ''}
    <form class="global-search" role="search">
      ${SEARCH_ICON}
      <input type="search" name="q" placeholder="손님 이름·전화 뒷자리·주문번호·라벨번호·모델·바코드" aria-label="통합 검색" autocomplete="off" aria-controls="search-preview">
      <div class="dropdown search-drop" data-drop="search" id="search-preview" hidden></div>
    </form>
    <div class="topbar-actions">
      <button class="icon-btn" data-bell aria-label="재고 부족 알림">${BELL_ICON}<span class="dot" data-count hidden></span></button>
      <button class="user-chip" data-user aria-label="사용자 메뉴"><span class="avatar" data-avatar></span><span class="name" data-name></span></button>
    </div>
    <div class="dropdown" data-drop="bell" hidden></div>
    <div class="dropdown" data-drop="user" hidden></div>`;

  const bellDrop = el.querySelector('[data-drop="bell"]');
  const userDrop = el.querySelector('[data-drop="user"]');
  const searchDrop = el.querySelector('[data-drop="search"]');
  const closeAll = () => { bellDrop.hidden = true; userDrop.hidden = true; searchDrop.hidden = true; };

  // ---------- 통합 검색: 주문(손님 이름·전화 뒷자리·주문번호) · 물건(라벨 번호·고객) · 제품(모델·바코드) ----------
  // 고르면 화면을 옮기지 않고 그 자리에서 카드(주문 카드·물건 카드·제품 카드)를 엶
  const input = el.querySelector('input[name=q]');
  let hits = []; let sel = -1; let timer = null; let seq = 0; let hitsFor = ''; // hitsFor = 다 찾은 검색어 (찾는 중이면 '')
  const mark = (text, q) => {
    const t = String(text || ''); const i = q ? t.toLowerCase().indexOf(q) : -1;
    return i < 0 ? escapeHtml(t) : `${escapeHtml(t.slice(0, i))}<mark>${escapeHtml(t.slice(i, i + q.length))}</mark>${escapeHtml(t.slice(i + q.length))}`;
  };
  const isLabel = (raw) => /^[RQSAL]\d{6}$/i.test(raw) || /[?&](?:open|id)=/.test(raw);
  const openHit = async (h) => {
    searchDrop.hidden = true;
    if (!h) return;
    if (h.type === 'order') { const { openOrderCard } = await import('./cards.js'); openOrderCard(h.g.lines[0]); }
    else if (h.type === 'unit') { const { openUnit } = await import('./unitView.js'); openUnit(h.u.id); }
    else if (h.type === 'product') { const { openProductCard } = await import('./cards.js'); openProductCard(h.p.id); }
  };
  const draw = (raw, { products, orders, units }) => {
    const q = raw.toLowerCase();
    const stock = stockByProduct();
    const sec = {
      order: orders == null ? { title: '주문', html: '<div class="item meta">찾는 중…</div>', list: [] }
        : { title: `주문 ${orders.length ? fmtNumber(orders.length) : ''}`, list: orders.slice(0, 6).map((g) => ({ type: 'order', g })),
          more: orders.length || raw.length >= 2 ? `<a class="item sh-all" href="#/transactions?tab=detail&q=${encodeURIComponent(raw)}">주문 조회에서 더 오래된 주문까지 찾기 ›</a>` : '' },
      unit: units == null ? { title: '물건', html: '<div class="item meta">찾는 중…</div>', list: [] }
        : { title: `물건 (반품·수리·대여·자산) ${units.length ? fmtNumber(units.length) : ''}`, list: units.slice(0, 6).map((u) => ({ type: 'unit', u })) },
      product: { title: `제품 ${products.total ? fmtNumber(products.total) : ''}`, list: products.list.map((p) => ({ type: 'product', p })),
        more: products.total > products.list.length ? `<a class="item sh-all" href="#/products?q=${encodeURIComponent(raw)}">제품관리에서 ${fmtNumber(products.total)}개 모두 보기 ›</a>` : '' },
    };
    // 딱 맞는 것(라벨 번호·모델코드·바코드)이 있으면 그 칸을 맨 위로
    const exactUnit = units?.[0] && String(units[0].id).toLowerCase() === q;
    const order = exactUnit ? ['unit', 'product', 'order'] : products.exact ? ['product', 'order', 'unit'] : ['order', 'unit', 'product'];
    hits = []; sel = -1;
    const row = (h) => {
      const i = hits.push(h) - 1;
      if (h.type === 'order') {
        const g = h.g;
        return `<a class="item search-hit" href="#" data-i="${i}"><span class="sh-main"><strong>${mark(g.receiver || '이름 없음', q)}</strong> <span class="td-sub">${escapeHtml(formatPhone(g.mobile))} · ${escapeHtml(codeName('COMPANY', g.companyCode))} ${escapeHtml(g.bizDate)}</span>
          <div class="meta">${mark(g.models.slice(0, 3).join(', '), q)}${g.models.length > 3 ? ' 외' : ''} × ${fmtNumber(g.qty)} · ${mark(g.orderNo, q)}</div></span>${g.returned ? '<span class="chip warn">반품·교환</span>' : ''}</a>`;
      }
      if (h.type === 'unit') {
        const u = h.u;
        const who = u.rma?.receiver || u.rentals.find((r) => r.status === '대여중')?.renter || '';
        return `<a class="item search-hit" href="#" data-i="${i}"><span class="sh-main"><strong>${mark(u.id, q)}</strong> <span class="td-sub">${escapeHtml(u.kind)}${who ? ` · ${mark(who, q)}` : ''}</span>
          <div class="meta">${mark(productOf(u)?.groupId || u.title || '', q)} · ${escapeHtml(String(u.status || '').slice(0, 40))}</div></span><span class="chip ph-${escapeHtml(u.phase)}">${escapeHtml(phaseLabel(u.phase))}</span></a>`;
      }
      const p = h.p; const t = stock.get(p.id)?.total || 0;
      return `<a class="item search-hit" href="#" data-i="${i}"><span class="sh-main"><strong>${mark(p.groupId || p.id, q)}</strong> <span class="td-sub">${escapeHtml(codeName('BRAND', p.brandCode))}${p.active === 'N' ? ' · 사용 중지' : ''}</span><div class="meta">${mark(p.name.slice(0, 48), q)}</div></span>
        <span class="num sh-stock ${t <= 0 ? 'diff-neg' : ''}" title="새상품 재고">${fmtNumber(t)}</span></a>`;
    };
    const html = order.map((k) => {
      const x = sec[k];
      if (x.html) return `<h3>${x.title}</h3>${x.html}`;
      if (!x.list.length) return '';
      return `<h3>${x.title}</h3>${x.list.map(row).join('')}${x.more || ''}`;
    }).join('');
    const waiting = orders == null || units == null;
    hitsFor = waiting ? '' : raw;
    searchDrop.innerHTML = html || (waiting ? '' : `<div class="item meta">"${escapeHtml(raw)}"에 맞는 주문·물건·제품이 없습니다.</div><a class="item sh-all" href="#/transactions?tab=detail&q=${encodeURIComponent(raw)}">주문 조회에서 기간을 늘려 찾기 ›</a>`);
    bellDrop.hidden = true; userDrop.hidden = true; searchDrop.hidden = false;
  };
  const preview = async () => {
    const raw = input.value.trim();
    const my = ++seq;
    if (!raw) { searchDrop.hidden = true; hits = []; return; }
    const { searchProducts, searchOrderGroups, searchUnits } = await import('../services/searchService.js');
    const products = searchProducts(raw, 8);
    const deep = raw.length >= 2;
    draw(raw, { products, orders: deep ? null : [], units: deep ? null : [] });
    if (!deep) return;
    const [orders, units] = await Promise.all([searchOrderGroups(raw).catch(() => []), searchUnits(raw, { limit: 8 }).catch(() => [])]);
    if (my !== seq) return; // 그새 글자를 더 쳤으면 버림
    draw(raw, { products, orders, units });
    return true;
  };
  const highlight = () => searchDrop.querySelectorAll('.search-hit').forEach((a) => a.classList.toggle('active', Number(a.dataset.i) === sel));
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(preview, 250); });
  input.addEventListener('focus', () => { if (input.value.trim()) preview(); });
  input.addEventListener('keydown', (e) => {
    if (searchDrop.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(hits.length - 1, sel + 1); highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(-1, sel - 1); highlight(); }
    else if (e.key === 'Escape') { searchDrop.hidden = true; }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); openHit(hits[sel]); }
  });
  searchDrop.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    if (a.dataset.i != null) { e.preventDefault(); openHit(hits[Number(a.dataset.i)]); return; }
    searchDrop.hidden = true;
  });

  el.querySelector('[data-menu]').addEventListener('click', () => document.body.classList.toggle('nav-open'));
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = e.target.elements.q.value.trim();
    if (!raw) return;
    clearTimeout(timer);
    // 라벨 바코드·QR을 스캐너로 찍으면 그 물건 카드를 바로 엶: R=반품·교환, Q=검수, S=수리, A=자산, L=대여
    if (isLabel(raw)) {
      const { findUnit } = await import('../services/unitService.js');
      const u = await findUnit(raw).catch(() => null);
      e.target.elements.q.value = ''; searchDrop.hidden = true;
      if (u) { const { openUnit } = await import('./unitView.js'); openUnit(u.id); } else navigate(`#/units?id=${encodeURIComponent(raw.toUpperCase())}`);
      return;
    }
    const { searchProducts } = await import('../services/searchService.js');
    const exact = searchProducts(raw, 1).exact;
    if (exact) { searchDrop.hidden = true; openHit({ type: 'product', p: exact }); return; } // 제품 바코드를 찍은 경우
    if (hits.length && hitsFor === raw) { openHit(hits[0]); return; }
    if (await preview() && hits.length) openHit(hits[0]);
  });
  el.querySelector('[data-bell]').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = bellDrop.hidden; closeAll(); bellDrop.hidden = !open;
  });
  el.querySelector('[data-user]').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = userDrop.hidden; closeAll(); userDrop.hidden = !open;
  });
  document.addEventListener('click', (e) => { if (!el.contains(e.target)) closeAll(); });
  userDrop.addEventListener('click', (e) => {
    if (e.target.closest('[data-signout]')) { closeAll(); onSignOut?.(); }
    if (e.target.closest('[data-mobile]')) { closeAll(); onMobile?.(); }
  });
  bellDrop.addEventListener('click', (e) => { if (e.target.closest('a')) closeAll(); });

  const paint = () => {
    const u = state.user || {};
    el.querySelector('[data-avatar]').innerHTML = u.picture ? `<img src="${escapeHtml(u.picture)}" alt="" referrerpolicy="no-referrer">` : escapeHtml(initials(u.name || u.email));
    el.querySelector('[data-name]').textContent = u.name || u.email || '';
    userDrop.innerHTML = `
      <h3>${escapeHtml(u.email || '')}</h3>
      ${state.db ? `<a class="item" href="${escapeHtml(state.db.url)}" target="_blank" rel="noopener">구글 스프레드시트 열기<div class="meta">${escapeHtml(state.db.title)}</div></a>` : ''}
      <a class="item" href="#/settings">시스템 설정</a>
      <button class="item" data-mobile>휴대폰 화면으로 보기</button>
      <button class="item" data-signout>로그아웃</button>`;
    const low = lowStockProducts();
    const dot = el.querySelector('[data-count]');
    dot.hidden = !low.length;
    dot.textContent = low.length > 99 ? '99+' : String(low.length);
    bellDrop.innerHTML = `<h3>재고 부족 ${fmtNumber(low.length)}건</h3>${low.length
      ? low.slice(0, 20).map(({ product: p, status: s }) => `<a class="item" href="#/products?q=${encodeURIComponent(p.id)}">${escapeHtml(p.name)}
          <div class="meta">${s.totalLow ? `전체 ${fmtNumber(s.total)} / 안전 ${fmtNumber(p.safetyStock)}` : ''}${s.totalLow && s.baseLow ? ' · ' : ''}${s.baseLow ? `기준창고 ${fmtNumber(s.base)} / 안전 ${fmtNumber(p.baseSafetyStock)}` : ''}</div></a>`).join('')
        + (low.length > 20 ? `<a class="item" href="#/products?stock=low">전체 ${fmtNumber(low.length)}건 보기</a>` : '')
      : '<div class="item meta">안전재고 미달 제품이 없습니다.</div>'}`;
  };
  paint();
  onStateChange(paint);
}

/** 맨 위 제목: 묶음 화면이면 묶음 이름(출고·재고 …), 아래 탭이 그 안의 화면. 브라우저 탭 제목은 화면 이름 */
export function setHeaderTitle(el, title) {
  const h = el.querySelector('[data-title]');
  const group = document.body.dataset.navGroup;
  if (h) h.textContent = group && group !== title && !String(title).startsWith(group) ? `${group} · ${title}` : group || title; // 예) 물건 추적 · 수리
  document.title = `${title} · PROPEL ERP`;
}
