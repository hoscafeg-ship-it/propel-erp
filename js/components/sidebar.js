// 좌측 메뉴
import { APP } from '../core/config.js';

const I = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  dashboard: I('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
  products: I('<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>'),
  inventory: I('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  transactions: I('<path d="M7 7h13l-3-3M17 17H4l3 3"/>'),
  transfers: I('<rect x="2" y="7" width="7" height="10" rx="1.5"/><rect x="15" y="7" width="7" height="10" rx="1.5"/><path d="M9 12h6M13 10l2 2-2 2"/>'),
  adjustments: I('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  assets: I('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h4M7 13h10M7 17h6"/><circle cx="17" cy="9" r="1.5"/>'),
  warehouses: I('<path d="M3 21V9l9-6 9 6v12"/><path d="M7 21v-8h10v8M7 17h10"/>'),
  dictionary: I('<path d="M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3z"/><path d="M4 17a3 3 0 0 1 3-3h11"/><path d="M8 8h6"/>'),
  unloading: I('<path d="M3 17h13V6H3z"/><path d="M16 10h3l2 3v4h-5"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>'),
  returns: I('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'),
  defects: I('<path d="M3 7l9-4 9 4-9 4-9-4z"/><path d="M3 7v10l9 4 9-4V7"/><path d="M12 11v10"/>'),
  repairs: I('<path d="M14.5 5.5a4 4 0 0 0-5.2 5.2L4 16l4 4 5.3-5.3a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.6-.6-.6-2.6z"/>'),
  inspections: I('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5M8.5 11l2 2 3.5-3.5"/>'),
  rentals: I('<rect x="3" y="7" width="18" height="12" rx="2"/><path d="M8 7V5h8v2M3 12h18M12 12v3"/>'),
  reports: I('<path d="M4 4v16h16"/><path d="M8 15l3-4 3 2 5-6"/>'),
  settings: I('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  units: I('<path d="M4 5v14M7 5v14M10 5v14M14 5v14M16 5v14M20 5v14"/>'),
};

// 왼쪽 메뉴는 7개 묶음 (하루 일하는 순서: 출고 → 입고 → 물건 추적·대여 → 재고 → 기준정보)
// 묶음 안의 화면은 맨 위 탭(subnav)으로 오감. 화면·주소(#/returns 등)는 예전 그대로라 즐겨찾기·라벨 QR도 그대로 열림
export const NAV = [
  { key: 'today', label: '오늘 할 일', icon: 'dashboard', pages: [{ path: '/dashboard', label: '오늘 할 일' }] },
  { key: 'out', label: '출고', icon: 'transactions', hint: '주문 파일 · 직접 출고 · 주문 조회', pages: [
    { path: '/transactions', tab: 'orders', label: '주문 파일 출고' },
    { path: '/transactions', tab: 'out', label: '직접 출고' },
    { path: '/transactions', tab: 'detail', label: '주문 조회 · 반품 접수' },
  ] },
  { key: 'in', label: '입고', icon: 'unloading', hint: '직접 · 파일 · 하역일정 · 해외 발주', pages: [
    { path: '/transactions', tab: 'in', label: '직접 입고' },
    { path: '/transactions', tab: 'bulkin', label: '파일 입고' },
    { path: '/unloading', label: '하역일정' },
    { path: '/defects', label: '해외 발주' },
  ] },
  { key: 'units', label: '물건 추적', icon: 'units', hint: '반품 · 검수 · 수리 · 리퍼·중고', pages: [
    { path: '/units', label: '보드 (라벨)' },
    { path: '/returns', label: '반품/교환' },
    { path: '/inspections', label: '검수' },
    { path: '/repairs', label: '수리' },
    { path: '/assets', label: '리퍼·중고 자산' },
  ] },
  { key: 'rentals', label: '대여', icon: 'rentals', hint: '장비 · 대여 · 반납', pages: [{ path: '/rentals', label: '대여' }] },
  { key: 'stock', label: '재고', icon: 'inventory', hint: '현황 · 내역 · 이동 · 실사 · 통계', pages: [
    { path: '/inventory', label: '재고 현황' },
    { path: '/transactions', tab: 'history', label: '입출고 내역' },
    { path: '/transfers', label: '창고 이동' },
    { path: '/adjustments', label: '실사·조정' },
    { path: '/reports', label: '통계' },
  ] },
  { key: 'admin', label: '기준정보 · 설정', icon: 'settings', hint: '제품 · 제품사전 · 창고 · 설정', pages: [
    { path: '/products', label: '제품' },
    { path: '/dictionary', label: '제품사전 (상품명 연결)' },
    { path: '/warehouses', label: '창고' },
    { path: '/settings', label: '시스템 설정' },
  ] },
];

const hrefOf = (p) => `#${p.path}${p.tab ? `?tab=${p.tab}` : ''}`;
const LAST = 'propel.nav.';
const recall = (k) => { try { return localStorage.getItem(LAST + k) || ''; } catch { return ''; } };
const remember = (k, v) => { try { localStorage.setItem(LAST + k, v); } catch { /* 무시 */ } };

/** 경로(+탭) → { g: 묶음, p: 화면 } */
export function findPage(path, tab = '') {
  for (const g of NAV) { const p = g.pages.find((x) => x.path === path && (x.tab || '') === (tab || '')); if (p) return { g, p }; }
  for (const g of NAV) { const p = g.pages.find((x) => x.path === path); if (p) return { g, p }; }
  return null;
}

export function renderSidebar(el) {
  // 묶음을 누르면 그 묶음에서 마지막으로 보던 화면으로 (처음엔 첫 화면)
  const start = (g) => { const h = recall(g.key); return g.pages.some((p) => hrefOf(p) === h) ? h : hrefOf(g.pages[0]); };
  el.innerHTML = `
    <div class="sidebar-brand"><svg class="logo-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="var(--brand)"/><path d="M11 24.5V7.5h6.2a5.2 5.2 0 0 1 0 10.4H11" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M19.5 21l4 3.2-4 3.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/></svg><span class="wordmark">${APP.name}<small>재고관리 ERP</small></span></div>
    <nav aria-label="주 메뉴">
      ${NAV.map((g) => `<a class="nav-item${g.hint ? ' has-hint' : ''}" href="${start(g)}" data-group="${g.key}">${ICONS[g.icon]}<span class="nav-text"><span>${g.label}</span>${g.hint ? `<small>${g.hint}</small>` : ''}</span></a>`).join('')}
    </nav>`;
  el.addEventListener('click', (e) => { if (e.target.closest('.nav-item')) document.body.classList.remove('nav-open'); });
}

/** 위쪽 탭: 지금 묶음의 화면들 (화면이 하나뿐인 묶음은 숨김) */
function renderSubnav(hit) {
  const nav = document.getElementById('subnav');
  const many = !!hit && hit.g.pages.length > 1;
  document.body.classList.toggle('has-subnav', many);
  document.body.dataset.navGroup = many ? hit.g.label : '';
  if (!nav) return;
  nav.hidden = !many;
  nav.innerHTML = many ? hit.g.pages.map((p) => `<a class="subnav-item${p === hit.p ? ' active' : ''}" href="${hrefOf(p)}"${p === hit.p ? ' aria-current="page"' : ''}>${p.label}</a>`).join('') : '';
}

/** 지금 화면(경로 + 탭)에 맞게 왼쪽 묶음 표시 + 위쪽 탭 + 묶음 링크를 "마지막으로 본 화면"으로 */
export function setActiveMenu(el, path, tab = new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || '') {
  const hit = findPage(path, tab);
  el.querySelectorAll('.nav-item').forEach((a) => {
    const on = !!hit && a.dataset.group === hit.g.key;
    a.classList.toggle('active', on);
    if (on) { remember(hit.g.key, hrefOf(hit.p)); a.setAttribute('href', hrefOf(hit.p)); }
  });
  renderSubnav(hit);
  return hit;
}
