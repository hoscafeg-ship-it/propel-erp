// 통합 검색: 맨 위 검색창 하나로 주문(손님 이름·전화 뒷자리·주문번호), 물건(라벨 번호·고객·증상), 제품(모델·바코드)을 찾음
// 화면은 바꾸지 않고, 찾은 것의 카드(주문 카드·물건 카드·제품 카드)를 그 자리에서 엶
import { state } from '../core/state.js';
import { dateString, phoneKey } from '../utils/formatter.js';
import { codeName } from './dbService.js';
import { searchOrders } from './orderService.js';
import { loadUnits, unitsLoadedAt, productOf, labelIdOf } from './unitService.js';

export const ORDER_DAYS = 90; // 맨 위 검색창은 최근 석 달 주문만 (더 오래된 건 주문 조회에서 기간을 늘려 찾음)
const STALE_MS = 3 * 60 * 1000; // 다른 사람이 처리한 것도 보이도록 3분 지난 읽기는 새로 읽음

/** 제품 점수: 0 = 모델코드·바코드가 똑같음 … 9 = 안 맞음 */
export function productScore(p, q) {
  const m = String(p.groupId || '').toLowerCase(); const n = String(p.name || '').toLowerCase(); const b = String(p.barcode || '').toLowerCase();
  if (m === q || b === q) return 0;
  if (m.startsWith(q)) return 1;
  if (m.replace(/-/g, '').includes(q.replace(/-/g, ''))) return 2;
  if (n.includes(q)) return 3;
  if (b.includes(q) || codeName('BRAND', p.brandCode).toLowerCase().includes(q)) return 4;
  return 9;
}

export function searchProducts(text, limit = 30) {
  const q = String(text || '').trim().toLowerCase();
  if (!q) return { list: [], total: 0 };
  const all = state.products.map((p) => ({ p, s: productScore(p, q) })).filter((x) => x.s < 9)
    .sort((a, b) => a.s - b.s || Number(a.p.active === 'N') - Number(b.p.active === 'N') || String(a.p.groupId).localeCompare(String(b.p.groupId)));
  return { list: all.slice(0, limit).map((x) => x.p), total: all.length, exact: all[0]?.s === 0 ? all[0].p : null };
}

/** 같은 주문으로 묶는 열쇠: 상호 + 주문번호(묶음) — 품목별 주문번호가 달라도 한 주문이면 한 카드 */
export const orderKeyOf = (o) => `${o.companyCode || ''}|${o.orderGroupNo || o.orderNo || o.id}`;

function groupOrders(lines) {
  const map = new Map();
  lines.forEach((o) => {
    const k = orderKeyOf(o);
    if (!map.has(k)) map.set(k, { key: k, lines: [] });
    map.get(k).lines.push(o);
  });
  return [...map.values()].map((g) => {
    const first = g.lines[0];
    const models = [...new Set(g.lines.map((o) => state.products.find((p) => p.id === o.productId)?.groupId || o.productName || ''))].filter(Boolean);
    return {
      ...g, companyCode: first.companyCode, channel: first.channel, orderNo: first.orderGroupNo || first.orderNo || first.id,
      bizDate: g.lines.reduce((m, o) => (o.bizDate > m ? o.bizDate : m), ''), receiver: first.receiver, mobile: first.mobile || first.phone,
      models, qty: g.lines.reduce((a, o) => a + (o.qty || 0), 0), returned: g.lines.some((o) => o.returnedQty > 0),
    };
  }).sort((a, b) => b.bizDate.localeCompare(a.bizDate));
}

const fromDate = (days) => { const d = new Date(); d.setDate(d.getDate() - (days - 1)); return dateString(d); };

/** 주문 찾기 (최근 days일). 글자 2개 이상, 숫자만이면 4개 이상(전화 뒷자리·주문번호) */
export async function searchOrderGroups(text, { days = ORDER_DAYS } = {}) {
  const q = String(text || '').trim();
  const digitsOnly = /^[\d\s-]+$/.test(q);
  if (q.length < 2 || (digitsOnly && q.replace(/\D/g, '').length < 4)) return [];
  if (!state.orderCacheAt || Date.now() - state.orderCacheAt > STALE_MS) { state.orderCache = null; state.orderCacheAt = Date.now(); }
  const hits = await searchOrders({ from: fromDate(days), q });
  return groupOrders(hits);
}

/** 한 주문의 모든 줄 (주문 상세에서 같은 상호·같은 주문번호) */
export async function orderLinesOf(line) {
  // 한 주문의 품목은 거의 같은 날 나가므로 그 주문 출고일 일주일 전부터만 읽음
  const d = new Date(`${String(line.bizDate || dateString()).slice(0, 10)}T00:00:00`); d.setDate(d.getDate() - 7);
  const rows = await searchOrders({ from: dateString(d), q: '' }).catch(() => []);
  const k = orderKeyOf(line);
  const same = rows.filter((o) => orderKeyOf(o) === k);
  return same.length ? same.reverse() : [line];
}

/** 같은 손님(휴대전화가 같음)의 다른 주문 (최근 석 달 — 검색에서 이미 읽은 범위라 추가로 읽지 않음) */
export async function otherOrdersOf(line, { days = ORDER_DAYS, limit = 8 } = {}) {
  const phone = phoneKey(line.mobile || line.phone);
  if (phone.length < 8) return [];
  const rows = await searchOrders({ from: fromDate(days), q: '' }).catch(() => []);
  const k = orderKeyOf(line);
  return groupOrders(rows.filter((o) => orderKeyOf(o) !== k && (phoneKey(o.mobile) === phone || phoneKey(o.phone) === phone))).slice(0, limit);
}

/** 물건 찾기: 라벨 번호, 모델, 고객 이름·전화, 주문번호, 증상 */
export async function searchUnits(text, { limit = 20 } = {}) {
  const q = String(text || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const at = unitsLoadedAt();
  const { units, index } = await loadUnits(!at || Date.now() - at.getTime() > STALE_MS);
  const exact = index.get(labelIdOf(q));
  const digits = phoneKey(q);
  const useDigits = /^[\d\s-]+$/.test(q) && digits.length >= 4;
  const hit = (u) => {
    if (exact && exact === u) return true;
    if (useDigits && phoneKey(u.rma?.mobile).includes(digits)) return true;
    const p = productOf(u);
    return [u.id, u.title, p?.groupId, p?.name, u.rma?.receiver, u.rma?.orderNo, u.rma?.reason, u.item?.model, u.item?.item, ...u.rentals.map((r) => r.renter), ...u.insps.map((x) => x.symptom)]
      .some((v) => String(v || '').toLowerCase().includes(q));
  };
  const rank = (u) => (exact === u ? 0 : u.phase === 'done' ? 2 : 1);
  return units.filter(hit).sort((a, b) => rank(a) - rank(b) || String(b.last).localeCompare(String(a.last))).slice(0, limit);
}

/** 한 번에: { products, orders, units } — 주문·물건은 시트를 읽으므로 비동기 */
export async function searchAll(text) {
  const products = searchProducts(text, 8);
  const [orders, units] = await Promise.all([searchOrderGroups(text).catch(() => []), searchUnits(text, { limit: 8 }).catch(() => [])]);
  return { products, orders, units };
}
