// 상단 바: 메뉴 열기(모바일), 화면 제목, 통합 검색, 재고 부족 알림, 사용자 메뉴
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber, initials } from '../utils/formatter.js';
import { lowStockProducts, stockByProduct } from '../services/inventoryService.js';
import { codeName } from '../services/dbService.js';
import { navigate } from '../core/router.js';

const SEARCH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
const BELL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>';

export function renderHeader(el, { onSignOut, onMobile }) {
  el.innerHTML = `
    <button class="icon-btn menu-toggle" data-menu aria-label="메뉴 열기">☰</button>
    <h1 data-title></h1>
    ${state.demo ? '<span class="chip warn" title="새로고침하면 데이터가 사라집니다">데모 모드 · 저장되지 않음</span>' : ''}
    <form class="global-search" role="search">
      ${SEARCH_ICON}
      <input type="search" name="q" placeholder="제품명, 모델코드, 바코드 검색" aria-label="통합 검색" autocomplete="off" aria-controls="search-preview">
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

  // ---------- 검색 미리보기: 글자를 칠 때마다 맞는 제품을 바로 보여 줌 ----------
  const input = el.querySelector('input[name=q]');
  let hits = []; let sel = -1; let timer = null;
  const mark = (text, q) => {
    const t = String(text || ''); const i = t.toLowerCase().indexOf(q);
    return i < 0 ? escapeHtml(t) : `${escapeHtml(t.slice(0, i))}<mark>${escapeHtml(t.slice(i, i + q.length))}</mark>${escapeHtml(t.slice(i + q.length))}`;
  };
  const preview = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { searchDrop.hidden = true; hits = []; return; }
    const stock = stockByProduct();
    const score = (p) => {
      const m = String(p.groupId || '').toLowerCase(); const n = String(p.name || '').toLowerCase(); const b = String(p.barcode || '').toLowerCase();
      if (m === q || b === q) return 0;
      if (m.startsWith(q)) return 1;
      if (m.replace(/-/g, '').includes(q.replace(/-/g, ''))) return 2;
      if (n.includes(q)) return 3;
      if (b.includes(q) || codeName('BRAND', p.brandCode).toLowerCase().includes(q)) return 4;
      return 9;
    };
    const all = state.products.map((p) => ({ p, s: score(p) })).filter((x) => x.s < 9)
      .sort((a, b) => a.s - b.s || Number(a.p.active === 'N') - Number(b.p.active === 'N') || String(a.p.groupId).localeCompare(String(b.p.groupId)));
    hits = all.slice(0, 30).map((x) => x.p); sel = -1;
    searchDrop.innerHTML = `<h3>제품 ${fmtNumber(all.length)}개${all.length > hits.length ? ` · 앞 ${hits.length}개` : ''}</h3>${hits.length ? hits.map((p, i) => {
      const t = stock.get(p.id)?.total || 0;
      return `<a class="item search-hit" href="#/products?open=${encodeURIComponent(p.id)}" data-i="${i}">
        <span class="sh-main"><strong>${mark(p.groupId || p.id, q)}</strong> <span class="td-sub">${escapeHtml(codeName('BRAND', p.brandCode))}${p.kind === '악세사리' || p.categoryCode === 'CT98' ? ' · 악세사리' : ''}${p.active === 'N' ? ' · 사용 중지' : ''}</span><div class="meta">${mark(p.name.slice(0, 48), q)}</div></span>
        <span class="num sh-stock ${t <= 0 ? 'diff-neg' : ''}">${fmtNumber(t)}</span></a>`;
    }).join('') : '<div class="item meta">맞는 제품이 없습니다.</div>'}${all.length ? `<a class="item sh-all" href="#/products?q=${encodeURIComponent(input.value.trim())}">제품관리에서 ${fmtNumber(all.length)}개 모두 보기 ›</a>` : ''}`;
    bellDrop.hidden = true; userDrop.hidden = true; searchDrop.hidden = false;
  };
  const highlight = () => searchDrop.querySelectorAll('.search-hit').forEach((a) => a.classList.toggle('active', Number(a.dataset.i) === sel));
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(preview, 120); });
  input.addEventListener('focus', () => { if (input.value.trim()) preview(); });
  input.addEventListener('keydown', (e) => {
    if (searchDrop.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(hits.length - 1, sel + 1); highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(-1, sel - 1); highlight(); }
    else if (e.key === 'Escape') { searchDrop.hidden = true; }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); searchDrop.hidden = true; navigate(`#/products?open=${encodeURIComponent(hits[sel].id)}`); }
  });
  searchDrop.addEventListener('click', (e) => { if (e.target.closest('a')) { searchDrop.hidden = true; } });

  el.querySelector('[data-menu]').addEventListener('click', () => document.body.classList.toggle('nav-open'));
  el.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = e.target.elements.q.value.trim();
    searchDrop.hidden = true;
    // 라벨 바코드·QR을 스캐너로 찍으면 그 건을 바로 엶: R=반품·교환(검수 라벨), A=자산, S=수리
    const code = (q.match(/[?&]open=([A-Za-z]\d{3,})/)?.[1] || q).toUpperCase();
    const page = { R: 'returns', A: 'assets', S: 'repairs' }[code[0]];
    if (page && /^[RAS]\d{6}$/.test(code)) { e.target.elements.q.value = ''; navigate(`#/${page}?open=${encodeURIComponent(code)}`); return; }
    navigate(`#/products${q ? `?q=${encodeURIComponent(q)}` : ''}`);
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

export function setHeaderTitle(el, title) {
  const h = el.querySelector('[data-title]');
  if (h) h.textContent = title;
  document.title = `${title} · PROPEL ERP`;
}
