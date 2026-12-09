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

// 메뉴는 "하루 일하는 순서"대로: 출고 → 입고 → 재고 → 사후 처리(반품·검수·수리·대여) → 기준정보 → 관리
// 자주 쓰는 입출고 탭은 메뉴에서 바로 들어가도록 링크를 나눔 (#/transactions?tab=…)
export const MENU = [
  { path: '/dashboard', label: '오늘 할 일', icon: 'dashboard' },
  { group: '출고' },
  { path: '/transactions', tab: 'orders', label: '주문 파일 출고', icon: 'transactions' },
  { path: '/transactions', tab: 'out', label: '직접 출고', icon: 'transactions' },
  { path: '/transactions', tab: 'detail', label: '주문 조회 · 반품 접수', icon: 'inspections' },
  { group: '입고' },
  { path: '/transactions', tab: 'in', label: '직접 입고', icon: 'unloading' },
  { path: '/transactions', tab: 'bulkin', label: '파일 입고', icon: 'unloading' },
  { path: '/unloading', label: '하역일정', icon: 'unloading' },
  { path: '/defects', label: '해외 발주', icon: 'defects' },
  { group: '재고' },
  { path: '/inventory', label: '재고 현황', icon: 'inventory' },
  { path: '/transactions', tab: 'history', label: '입출고 내역', icon: 'reports' },
  { path: '/transfers', label: '창고 이동', icon: 'transfers' },
  { path: '/adjustments', label: '재고 실사·조정', icon: 'adjustments' },
  { group: '사후 처리' },
  { path: '/units', label: '물건 추적 (라벨)', icon: 'units' },
  { path: '/returns', label: '반품/교환', icon: 'returns' },
  { path: '/inspections', label: '검수', icon: 'inspections' },
  { path: '/repairs', label: '수리', icon: 'repairs' },
  { path: '/rentals', label: '대여', icon: 'rentals' },
  { path: '/assets', label: '리퍼·중고 자산', icon: 'assets' },
  { group: '기준정보' },
  { path: '/products', label: '제품', icon: 'products' },
  { path: '/dictionary', label: '제품사전 (상품명 연결)', icon: 'dictionary' },
  { path: '/warehouses', label: '창고', icon: 'warehouses' },
  { group: '관리' },
  { path: '/reports', label: '통계 및 리포트', icon: 'reports' },
  { path: '/settings', label: '시스템 설정', icon: 'settings' },
];

export function renderSidebar(el) {
  el.innerHTML = `
    <div class="sidebar-brand"><svg class="logo-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="var(--brand)"/><path d="M11 24.5V7.5h6.2a5.2 5.2 0 0 1 0 10.4H11" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M19.5 21l4 3.2-4 3.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/></svg><span class="wordmark">${APP.name}<small>재고관리 ERP</small></span></div>
    <nav aria-label="주 메뉴">
      ${MENU.map((m) => (m.group
    ? `<div class="nav-group">${m.group}</div>`
    : `<a class="nav-item" href="#${m.path}${m.tab ? `?tab=${m.tab}` : ''}" data-path="${m.path}" data-tab="${m.tab || ''}">${ICONS[m.icon]}<span>${m.label}</span>${m.soon ? `<span class="soon">${m.soon}</span>` : ''}</a>`)).join('')}
    </nav>`;
  el.addEventListener('click', (e) => { if (e.target.closest('.nav-item')) document.body.classList.remove('nav-open'); });
}

/** 지금 화면(경로 + 탭)에 맞는 메뉴를 표시. 탭이 주소에 없으면 그 화면의 첫 메뉴 */
export function setActiveMenu(el, path, tab = new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || '') {
  const items = [...el.querySelectorAll('.nav-item')];
  const hit = items.find((a) => a.dataset.path === path && a.dataset.tab === tab) || items.find((a) => a.dataset.path === path);
  items.forEach((a) => a.classList.toggle('active', a === hit));
}
