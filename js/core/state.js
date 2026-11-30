// 앱 전체가 공유하는 메모리 상태. 시트에서 읽은 데이터를 보관합니다.
export const state = {
  demo: false,         // 데모 모드 (저장되지 않음)
  user: null,          // { email, name, picture }
  db: null,            // { id, url, title }
  sheetTitles: [],
  products: [],
  warehouses: [],
  codes: {},           // { BRAND: [...], CATEGORY: [...], ... }
  stock: [],
  settings: [],
  dictionary: [],      // 제품사전 행
  ledger: new Map(),   // 원장 캐시: 시트명 → 행 배열
  assets: null,        // 자산 캐시 (자산관리 화면에서 불러옴)
  rma: null,           // 반품·교환 (화면에서 불러옴)
  inspections: null,   // 검수
  rentals: null,       // 대여
  rentalItems: null,   // 대여 장비
  orderCache: null,    // 주문상세 보관본 { start, rows, full }
  draft: null,         // 다른 화면에서 넘겨주는 입고·출고 초안 (발주 제안 → 입고)
  loadedAt: null,
};

const listeners = new Set();
export function onStateChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function notifyStateChange() { listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }
