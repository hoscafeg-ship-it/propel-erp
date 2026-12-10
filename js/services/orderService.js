// 주문 상세: 출고된 주문 한 줄마다 누가·어느 사이트·어디로 보냈는지 저장하고 검색합니다.
// 거래기록처럼 계속 쌓이므로 시트 끝에서부터 필요한 기간만큼만 읽습니다.
import { SHEET, columnsOf, rowToObject } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError, sheetsApi, colLetter } from './api.js';
import { reserveSequence, writeLog, codeName } from './dbService.js';
import { buildInOutLines, commitInLock, findShippedOrderNos, duplicateOrderError, archivedYears, ROW_OUT_TYPES } from './transactionService.js';
/** 주문경로가 비어 있으면 출고 유형 이름 (소매·수리·대여 등)을 경로로 */
const typeChannel = (type) => (type && type !== 'OUT_ONLINE' ? (ROW_OUT_TYPES.find(([c]) => c === type)?.[1] || '') : '');
import { nowString, dateString, phoneKey, cleanPersonName } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';

const LAST_ROW_KEY = '주문상세마지막행';
const CHUNK = 1500;
const dayOf = (s) => String(s).slice(0, 10);

function knownLastRow() {
  const v = Number(state.settings.find((x) => x.key === LAST_ROW_KEY)?.value || 0);
  return v > 1 ? v : null;
}

/** state.orderCache = { start, rows, full } */
async function readSince(cutoff) {
  let c = state.orderCache;
  if (!c) {
    const last = knownLastRow();
    if (!last) { const rows = await table.read(SHEET.ORDERS); c = { start: 2, rows, full: true }; }
    else { const start = Math.max(2, last - CHUNK + 1); c = { start, rows: await table.readRange(SHEET.ORDERS, start), full: start === 2 }; }
    state.orderCache = c;
  }
  while (!c.full && (!c.rows.length || dayOf(c.rows[0].createdAt) >= cutoff)) {
    const start = Math.max(2, c.start - CHUNK);
    c.rows = [...(await table.readRange(SHEET.ORDERS, start, c.start - 1)), ...c.rows];
    c.start = start; c.full = start === 2;
  }
  return c.rows;
}

/** 주문 상세 줄 추가 + 마지막 행 기억 (잠금 안에서) */
async function appendOrdersInLock(rows) {
  const saved = await table.append(SHEET.ORDERS, rows);
  const settings = await table.read(SHEET.SETTINGS);
  const lr = settings.find((x) => x.key === LAST_ROW_KEY);
  const lastRow = saved[saved.length - 1]._row;
  if (lr && lastRow) {
    await table.writeRow(SHEET.SETTINGS, lr._row, { ...lr, value: String(lastRow) });
    state.settings = state.settings.map((x) => (x.key === LAST_ROW_KEY ? { ...x, value: String(lastRow) } : x));
  }
  const c = state.orderCache;
  if (c) { if (saved[0]._row === c.start + c.rows.length) c.rows = [...c.rows, ...saved]; else state.orderCache = null; }
  return saved;
}

/**
 * 재고와 상관없는 출고(예: 고객 수리품을 고쳐 돌려보냄)를 주문 상세에만 기록. 제품·재고는 바꾸지 않음.
 * items = [{ qty, refNo, partner, memo, order: {...} }]
 */
export async function recordOrdersOnly({ companyCode, bizDate, items, status = '수리 출고', requestId = '' }) {
  const saved = await withLock('출고', async () => {
    const dups = await findShippedOrderNos(items.map((it) => it.order?.orderNo || it.refNo), { exceptRequestId: requestId, companyCode });
    if (dups.length) throw duplicateOrderError(dups);
    const first = await reserveSequence('마지막주문상세번호', items.length);
    const now = nowString(); const who = state.user?.email || '';
    return appendOrdersInLock(items.map((it, k) => {
      const o = it.order || {};
      return {
        id: formatSeqId('O', first + k, 7), bizDate: bizDate || dateString(), companyCode, channel: o.channel || it.partner || '수리',
        orderNo: o.orderNo || it.refNo || '', orderGroupNo: o.orderGroupNo || '', marketOrderNo: o.marketOrderNo || '',
        productId: '', productName: o.productName || '', qty: it.qty,
        receiver: cleanPersonName(o.receiver), buyer: cleanPersonName(o.buyer), mobile: o.mobile || '', phone: o.phone || '', address: o.address || '',
        deliveryMemo: [o.deliveryMemo, it.memo].filter(Boolean).join(' / '), txnId: '', line: '', returnedQty: 0, status, createdAt: now, createdBy: who,
      };
    }));
  });
  notifyStateChange();
  await writeLog('거래', '주문상세기록', saved.map((x) => x.id).join(',').slice(0, 200), `${status} ${saved.length}건 (${codeName('COMPANY', companyCode)}) — 재고 변동 없음`);
  return saved;
}

/**
 * 출고 + 주문 상세를 같은 잠금 안에서 기록.
 * items = [{ productId, qty, refNo, partner, memo, order: { channel, orderNo, orderGroupNo, marketOrderNo, productName, receiver, buyer, mobile, phone, address, deliveryMemo } }]
 * order 가 없는 줄은 주문 상세를 만들지 않음
 */
export async function postOutWithOrders({ type, warehouseId, companyCode, bizDate, partner, memo, requestId, items, allowNegative = false, allowDupOrderNos = [] }) {
  const lines = buildInOutLines({ type, warehouseId, items, companyCode });
  const result = await withLock('출고', async () => {
    // 이미 출고된 주문번호면 기록하지 않음 (잠금 안에서 확인: 두 사람이 같은 파일을 동시에 처리해도 막힘)
    // allowDupOrderNos: 화면에서 사유를 적고 "예외 출고"한 주문번호 (사유는 줄 메모에 남음)
    const allowed = new Set(allowDupOrderNos.map((n) => String(n).trim()));
    const dups = (await findShippedOrderNos(items.map((it) => it.order?.orderNo || it.refNo), { exceptRequestId: requestId, companyCode })).filter((d) => !allowed.has(d.orderNo));
    if (dups.length) throw duplicateOrderError(dups);
    const res = await commitInLock(lines, { bizDate, partner, memo, requestId, companyCode }, { allowNegative });
    if (res.duplicate) return { ...res, orders: [] };
    const withOrder = items.map((it, i) => ({ it, line: res.lines[i] })).filter((x) => x.it.order);
    if (!withOrder.length) return { ...res, orders: [] };
    const first = await reserveSequence('마지막주문상세번호', withOrder.length);
    const now = nowString(); const who = state.user?.email || '';
    const rows = withOrder.map(({ it, line }, k) => {
      const o = it.order;
      return {
        id: formatSeqId('O', first + k, 7), bizDate: line.bizDate, companyCode, channel: o.channel || it.partner || typeChannel(line.type),
        orderNo: o.orderNo || it.refNo || '', orderGroupNo: o.orderGroupNo || '', marketOrderNo: o.marketOrderNo || '',
        productId: it.productId, productName: o.productName || '', qty: it.qty,
        receiver: cleanPersonName(o.receiver), buyer: cleanPersonName(o.buyer), mobile: o.mobile || '', phone: o.phone || '', address: o.address || '',
        deliveryMemo: o.deliveryMemo || '', txnId: line.txnId, line: line.line, returnedQty: 0, status: '출고', createdAt: now, createdBy: who,
      };
    });
    const saved = await appendOrdersInLock(rows);
    return { ...res, orders: saved };
  });
  notifyStateChange();
  if (!result.duplicate) await writeLog('거래', '입출고기록', result.txnId, `출고 ${result.lines.length}줄 (${codeName('COMPANY', companyCode)}), 주문 상세 ${result.orders.length}건`);
  return result;
}

/** 주문 상세 검색. q: 이름·연락처(뒷자리)·주소·주문번호·모델코드·상품명 */
/** 연도별 보관 파일로 옮긴 그해 주문 상세 (읽기 전용, _archived = 연도) */
export async function readArchivedOrders(year) {
  const a = archivedYears().get(year);
  if (!a) return [];
  state.orderArchiveCache ||= new Map();
  if (state.orderArchiveCache.has(year)) return state.orderArchiveCache.get(year);
  const name = `주문상세_${year}`;
  const [values] = await sheetsApi.batchGetFrom(a.id, [`${table.quote(name)}!A2:${colLetter(columnsOf(SHEET.ORDERS).length)}`]);
  const rows = values.map((r, i) => rowToObject(SHEET.ORDERS, r, i + 2)).filter((o) => o.id && String(o.bizDate).startsWith(String(year))).map((o) => ({ ...o, _archived: year }));
  state.orderArchiveCache.set(year, rows);
  return rows;
}

export async function searchOrders({ from, to = dateString(), q = '', company = '', channel = '' }) {
  const main = await readSince(from);
  // 보관 파일로 옮긴 연도가 기간에 걸치면 그 연도 주문 상세도 함께 읽음
  const old = [];
  for (const y of [...archivedYears().keys()].sort()) {
    if (`${y}-12-31` < from || `${y}-01-01` > to) continue;
    old.push(...(await readArchivedOrders(y)));
  }
  const rows = old.length ? [...old, ...main] : main;
  const text = String(q).trim().toLowerCase();
  const digits = phoneKey(text);
  const useDigits = digits.length >= 4 && digits.length === text.replace(/[\s-]/g, '').length;
  return rows.filter((o) => {
    if (o.bizDate < from || o.bizDate > to) return false;
    if (company && o.companyCode !== company) return false;
    if (channel && o.channel !== channel) return false;
    if (!text) return true;
    if (useDigits && (phoneKey(o.mobile).includes(digits) || phoneKey(o.phone).includes(digits) || o.orderNo.replace(/\D/g, '').includes(digits) || o.marketOrderNo.includes(digits))) return true;
    const p = state.products.find((x) => x.id === o.productId);
    return [o.receiver, o.buyer, o.address, o.orderNo, o.orderGroupNo, o.productName, p?.groupId, p?.name].some((v) => String(v || '').toLowerCase().includes(text));
  }).reverse();
}

/**
 * 주문번호로 출고 기록(주문 상세) 찾기: 직접 접수하려는 반품이 사실 시스템에서 출고한 주문인지 확인용
 * 같은 상호(또는 상호가 비어 있는 기록), 최근 400일, 주문취소·출고 취소된 줄은 뺌
 */
export async function findShippedOrdersByNo(orderNo, companyCode = '') {
  const no = String(orderNo || '').trim();
  if (no.length < 4) return [];
  const from = dateString(new Date(Date.now() - 400 * 864e5));
  const rows = (await searchOrders({ from, q: no })).filter((o) => String(o.orderNo || '').trim() === no
    && (!companyCode || !o.companyCode || o.companyCode === companyCode) && o.status !== '주문취소' && !o._archived);
  const { isLineCancelled } = await import('./transactionService.js');
  const out = [];
  for (const o of rows) { if (!o.txnId || !(await isLineCancelled(o.txnId, o.line))) out.push(o); }
  return out;
}

export function orderChannels() {
  return [...new Set((state.orderCache?.rows || []).map((o) => o.channel).filter(Boolean))].sort();
}

/** 잠금 안에서 주문 상세 한 줄을 최신으로 읽음 */
export async function readOrderInLock(orderId) {
  const cached = state.orderCache?.rows.find((o) => o.id === orderId);
  let row = cached ? await table.readRow(SHEET.ORDERS, cached._row) : null;
  if (!row || row.id !== orderId) row = (await table.read(SHEET.ORDERS)).find((o) => o.id === orderId);
  if (!row) throw new ApiError('validation', `주문 상세 ${orderId}을(를) 찾을 수 없습니다.`);
  return row;
}

export async function writeOrderInLock(order) {
  await table.writeRow(SHEET.ORDERS, order._row, order);
  const c = state.orderCache;
  if (c) c.rows = c.rows.map((o) => (o.id === order.id ? order : o));
}

/** 한 출고 거래에 딸린 주문 상세 (거래ID의 날짜까지만 거슬러 읽음) */
export async function ordersOfTxn(txnId) {
  const d = String(txnId).slice(1, 9);
  if (!/^\d{8}$/.test(d)) return [];
  const day = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T00:00:00`);
  day.setDate(day.getDate() - 1);
  const rows = await readSince(dateString(day));
  return rows.filter((o) => o.txnId === txnId);
}
