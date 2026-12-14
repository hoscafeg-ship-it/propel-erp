// 재고 엔진: 모든 재고 변화는 여기서만 일어납니다 (설계안 4·5장).
// 처리 순서(잠금 안): 중복 요청 확인 → 검증 → 음수 재고 확인 → 거래ID 발급 → 원장 추가 → 현재재고 갱신
import { SHEET, ledgerSheet, isLedgerSheet, columnsOf, rowToObject } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError, colLetter, parseEndRow, sheetsApi } from './api.js';
import { writeLog, ensureLedgerSheet, codeName } from './dbService.js';
import { nowString, dateString, fmtNumber } from '../utils/formatter.js';
import { uuid } from '../utils/idGenerator.js';
import { totalStock } from './inventoryService.js';

export const KIND_OF = (type) => (type === 'CXL' ? 'CXL' : type.split('_')[0]);
export const IN_TYPES = ['IN_GENERAL', 'IN_PO', 'IN_RETURN', 'IN_EXCHANGE', 'IN_ETC'];
export const OUT_TYPES = ['OUT_ONLINE', 'OUT_ROCKET', 'OUT_RETAIL', 'OUT_REPAIR', 'OUT_RENTAL', 'OUT_EXCHANGE', 'OUT_ETC'];
/** 일괄 출고 줄마다 고르는 출고 유형 (짧은 이름) */
export const ROW_OUT_TYPES = [['OUT_ONLINE', '온라인'], ['OUT_RETAIL', '소매'], ['OUT_REPAIR', '수리'], ['OUT_RENTAL', '대여'], ['OUT_ETC', '기타'], ['OUT_ROCKET', '로켓그로스'], ['OUT_EXCHANGE', '교환']];

const productName = (id) => state.products.find((p) => p.id === id)?.name || id;
const whName = (id) => state.warehouses.find((w) => w.id === id)?.name || id;
const ledgerYearOf = (txnId) => Number(String(txnId).slice(1, 5));

// ---------- 원장 읽기: 끝에서부터 필요한 만큼만 ----------
// 원장은 등록 순서대로 쌓이므로, 최근 기간은 시트의 끝부분만 읽으면 됩니다.
// state.ledger: Map<시트명, { start, rows, full }>  rows = start 행부터 끝까지 (시간순)
const CHUNK = 1500;
const LAST_ROW_KEY = '원장마지막행';
const DAY = 864e5;

// ---------- 보관된 연도 (연도별 보관 후 보관 파일에서 읽기 전용) ----------
/** SYS_설정의 '보관파일_YYYY' → Map(연도 → { id, url, title }) */
export function archivedYears() {
  const out = new Map();
  state.settings.filter((x) => /^보관파일_\d{4}$/.test(x.key) && x.value).forEach((x) => {
    const [id, url, title] = String(x.value).split('|');
    out.set(Number(x.key.slice(-4)), { id, url, title });
  });
  return out;
}
/** 보관 파일의 원장 전체 (한 번 읽으면 보관본에 둠: 보관된 원장은 바뀌지 않음) */
export async function readArchivedLedger(year) {
  const a = archivedYears().get(year);
  if (!a) return [];
  state.archiveCache ||= new Map();
  if (state.archiveCache.has(year)) return state.archiveCache.get(year);
  const sheet = ledgerSheet(year);
  const [values] = await sheetsApi.batchGetFrom(a.id, [`${table.quote(sheet)}!A2:${colLetter(columnsOf(sheet).length)}`]);
  const rows = values.map((r, i) => rowToObject(sheet, r, i + 2)).filter((l) => l.txnId);
  state.archiveCache.set(year, rows);
  return rows;
}

export function ledgerSheetNames() {
  return state.sheetTitles.filter(isLedgerSheet).sort();
}

/** SYS_설정에 기록된 '시트:마지막행' (모르면 null) */
function knownLastRow(sheet, settings = state.settings) {
  const v = settings.find((x) => x.key === LAST_ROW_KEY)?.value || '';
  const [name, row] = v.split(':');
  return name === sheet && Number(row) > 1 ? Number(row) : null;
}

const dayOf = (createdAt) => String(createdAt).slice(0, 10);
const daysBefore = (dateStr, n) => dateString(new Date(new Date(`${dateStr}T00:00:00`).getTime() - n * DAY));

/** 시트를 처음부터 끝까지 읽어 캐시 (과거 연도 시트, 재계산용) */
async function readFull(sheet) {
  const rows = await table.read(sheet);
  state.ledger.set(sheet, { start: 2, rows, full: true });
  return rows;
}

/** 시트의 끝에서부터 cutoff(YYYY-MM-DD) 이전 날짜가 나올 때까지만 읽음 */
async function readSince(sheet, cutoff) {
  let entry = state.ledger.get(sheet);
  if (!entry) {
    const last = knownLastRow(sheet);
    if (!last) return readFull(sheet);
    const start = Math.max(2, last - CHUNK + 1);
    const rows = await table.readRange(sheet, start); // 끝은 열어 둠: 다른 직원이 추가한 행까지
    entry = { start, rows, full: start === 2 };
    state.ledger.set(sheet, entry);
  }
  while (!entry.full && (!entry.rows.length || dayOf(entry.rows[0].createdAt) >= cutoff)) {
    const start = Math.max(2, entry.start - CHUNK);
    const older = await table.readRange(sheet, start, entry.start - 1);
    entry.rows = [...older, ...entry.rows];
    entry.start = start;
    entry.full = start === 2;
  }
  return entry.rows;
}

/** 원장 전체 (재고 재계산 등). force 면 캐시 무시 */
export async function getLedger({ years = null, force = false } = {}) {
  const names = ledgerSheetNames().filter((n) => !years || years.includes(Number(n.slice(-4))));
  const out = [];
  for (const n of names) {
    const e = state.ledger.get(n);
    out.push(...(!force && e?.full ? e.rows : await readFull(n)));
  }
  return out;
}

export function invalidateLedger() { state.ledger.clear(); }

/** 기간 안의 원장 (업무일자 기준). from/to 는 'YYYY-MM-DD' */
export async function ledgerBetween(from, to) {
  const y2 = Number(to.slice(0, 4));
  const current = ledgerSheet();
  const out = [];
  const cut = daysBefore(from, 7); // 업무일자를 며칠 앞당겨 입력하는 경우를 감안한 여유
  for (const n of ledgerSheetNames()) {
    const y = Number(n.slice(-4));
    // 그해 시트는 그해에 등록한 줄만 담으므로, 조회 기간과 겹치는 해만 읽음
    // (지난해 시트는 연말 일주일 여유를 두고, 올해 시트는 조회가 올해에 걸칠 때만)
    if (y < Number(cut.slice(0, 4)) || y > y2) continue;
    if (n !== current && `${y}-12-31` < cut) continue;
    const rows = n === current ? await readSince(n, daysBefore(from, 7)) : (state.ledger.get(n)?.full ? state.ledger.get(n).rows : await readFull(n));
    out.push(...rows.filter((l) => l.bizDate >= from && l.bizDate <= to));
  }
  for (const y of archivedYears().keys()) {
    if (y < Number(cut.slice(0, 4)) || y > y2 || `${y}-12-31` < cut) continue;
    if (ledgerSheetNames().includes(ledgerSheet(y))) continue; // 원본이 아직 있으면 위에서 읽음
    out.push(...(await readArchivedLedger(y)).filter((l) => l.bizDate >= from && l.bizDate <= to));
  }
  return out;
}

/** 거래 하나의 모든 줄 (거래ID의 날짜까지만 거슬러 읽음) */
export async function findTxn(txnId, { fresh = false } = {}) {
  const sheet = ledgerSheet(ledgerYearOf(txnId));
  if (!state.sheetTitles.includes(sheet)) {
    const y = ledgerYearOf(txnId);
    return archivedYears().has(y) ? (await readArchivedLedger(y)).filter((l) => l.txnId === txnId) : [];
  }
  if (fresh) state.ledger.delete(sheet);
  const d = String(txnId).slice(1, 9);
  const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  const rows = sheet === ledgerSheet() ? await readSince(sheet, daysBefore(date, 1)) : await readFull(sheet);
  return rows.filter((l) => l.txnId === txnId);
}

/** 최근 원장 n줄 (대시보드) */
export async function recentLines(n = 10) {
  const rows = await readSince(ledgerSheet(), dateString());
  return rows.slice(-n).reverse();
}

/** 원장에 새로 추가한 줄을 캐시에도 이어 붙임 (끊겨 있으면 캐시를 버려 다음에 다시 읽음) */
function cacheAppend(sheet, lines) {
  const e = state.ledger.get(sheet);
  if (!e || !lines.length) return;
  const lastCached = e.start + e.rows.length - 1;
  if (lines[0]._row === lastCached + 1) e.rows = [...e.rows, ...lines];
  else state.ledger.delete(sheet);
}

// ---------- 거래ID: T + 날짜 8자리 + 4자리 ----------
function nextTxnId(settings, now) {
  const row = settings.find((x) => x.key === '마지막거래번호');
  if (!row) throw new ApiError('schema', "SYS_설정 시트에 '마지막거래번호' 행이 없습니다. 설정에서 구조 점검을 실행해 주세요.");
  const today = dateString(now).replace(/-/g, '');
  const [day, n] = String(row.value || '').split(':');
  const next = day === today ? Number(n || 0) + 1 : 1;
  if (next > 9999) throw new ApiError('limit', '오늘 발급할 수 있는 거래번호(9,999건)를 모두 사용했습니다.');
  return { txnId: `T${today}${String(next).padStart(4, '0')}`, write: table.cellWrite(SHEET.SETTINGS, `B${row._row}`, `${today}:${next}`) };
}

// ---------- 핵심: 잠금 안에서 실행 ----------
/**
 * lines: [{ type, productId, warehouseId, qty(부호 포함), counterWarehouseId?, assetId?, adjustmentId?, originTxnId?, memo? }]
 * header: { bizDate, refNo, partner, memo, requestId }
 * opts: { allowInactive } — 취소·조정·자산은 사용 중지 제품도 허용
 * 반드시 withLock 안에서 호출하세요. (자산·조정이 같은 잠금 안에서 함께 쓰기 위해 분리)
 */
export async function commitInLock(lines, header = {}, opts = {}) {
  if (!lines.length) throw new ApiError('validation', '처리할 품목이 없습니다. 수량을 1 이상 입력해 주세요.');
  const requestId = header.requestId || uuid();
  const now = new Date();
  const sheet = await ensureLedgerSheet(now.getFullYear());
  const reqCol = colLetter(columnsOf(sheet).findIndex((c) => c.key === 'requestId') + 1);
  const known = knownLastRow(sheet);

  // 1. 필요한 것만 한 번에 읽기: 설정, 창고, 제품(ID·이름·사용여부), 현재재고(3열), 최근 요청ID
  const q = table.quote;
  const [settingsRaw, whRaw, pIds, pActive, stockRaw, reqRaw] = await table.rawRanges([
    table.rangeOf(SHEET.SETTINGS, 2), table.rangeOf(SHEET.WAREHOUSES, 2),
    `${q(SHEET.PRODUCTS)}!A2:C`, `${q(SHEET.PRODUCTS)}!J2:J`,
    `${q(SHEET.STOCK)}!A2:C`, `${q(sheet)}!${reqCol}${known ? Math.max(2, known - 300) : 2}:${reqCol}`,
  ]);
  const settings = settingsRaw.map((r, i) => rowToObject(SHEET.SETTINGS, r, i + 2)).filter((x) => x.key);
  const warehouses = whRaw.map((r, i) => rowToObject(SHEET.WAREHOUSES, r, i + 2)).filter((w) => w.id);

  // 2. 중복 요청 확인 (네트워크 재시도로 같은 요청이 두 번 와도 한 번만 처리)
  if (reqRaw.some((r) => r[0] === requestId)) {
    const prev = (await readSince(sheet, dateString(now))).filter((l) => l.requestId === requestId);
    if (prev.length) return { txnId: prev[0].txnId, lines: prev, duplicate: true };
  }

  // 3. 검증
  const pMap = new Map(pIds.map((r, i) => [String(r[0] ?? ''), { id: String(r[0] ?? ''), name: String(r[2] ?? ''), active: String(pActive[i]?.[0] ?? 'Y') }]));
  const wMap = new Map(warehouses.map((w) => [w.id, w]));
  lines.forEach((l) => {
    const p = pMap.get(l.productId);
    const w = wMap.get(l.warehouseId);
    if (!p) throw new ApiError('validation', `제품 ${l.productId}을(를) 찾을 수 없습니다.`);
    if (!w) throw new ApiError('validation', `창고 ${l.warehouseId}을(를) 찾을 수 없습니다.`);
    if (!opts.allowInactive && p.active === 'N') throw new ApiError('validation', `${p.name}은(는) 사용 중지된 제품입니다.`);
    if (!opts.allowInactive && w.active === 'N') throw new ApiError('validation', `${w.name} 창고는 사용 중지 상태입니다.`);
    if (!Number.isInteger(l.qty) || l.qty === 0) throw new ApiError('validation', `${p.name}의 수량이 올바르지 않습니다.`);
  });

  // 4. 음수 재고 확인 (한 줄이라도 음수면 전체 거절, 일부만 처리되는 일 없음)
  const key = (p, w) => `${p}|${w}`;
  const sMap = new Map();
  stockRaw.forEach((r, i) => { if (r[0]) sMap.set(key(String(r[0]), String(r[1])), { productId: String(r[0]), warehouseId: String(r[1]), qty: Number(r[2]) || 0, _row: i + 2 }); });
  const after = new Map();
  const problems = [];
  lines.forEach((l) => {
    const k = key(l.productId, l.warehouseId);
    const cur = after.has(k) ? after.get(k) : (sMap.get(k)?.qty || 0);
    const next = cur + l.qty;
    // 재고를 줄이는 줄만 검사 (이미 마이너스인 제품에 입고하는 것은 막지 않음)
    if (l.qty < 0 && next < 0) problems.push(`${pMap.get(l.productId).name} · ${wMap.get(l.warehouseId).name}: 현재 ${fmtNumber(cur)}, 요청 ${fmtNumber(-l.qty)}`);
    after.set(k, next);
    l.after = next;
  });
  // 재고가 모자라면 기본은 거절. 화면에서 직원이 확인하면 allowNegative 로 다시 보내 마이너스 재고를 허용
  if (problems.length && !opts.allowNegative) {
    const err = new ApiError('stock', `재고가 부족합니다. ${problems.join(' / ')}`);
    err.problems = problems;
    throw err;
  }

  // 5. 거래ID → 원장 추가
  const { txnId, write: txnWrite } = nextTxnId(settings, now);
  const createdAt = nowString(now);
  const who = state.user?.email || '';
  const rows = lines.map((l, i) => ({
    txnId, line: i + 1, bizDate: header.bizDate || dateString(now), createdAt,
    kind: KIND_OF(l.type), type: l.type, productId: l.productId, warehouseId: l.warehouseId,
    qty: l.qty, after: l.after, counterWarehouseId: l.counterWarehouseId || '',
    refNo: l.refNo || header.refNo || '', partner: l.partner || header.partner || '', memo: l.memo || header.memo || '',
    originTxnId: l.originTxnId || '', cancelled: 'N', cancelTxnId: '',
    assetId: l.assetId || '', adjustmentId: l.adjustmentId || '', requestId, createdBy: who,
    companyCode: l.companyCode ?? header.companyCode ?? '', taskNo: l.taskNo ?? header.taskNo ?? '',
  }));
  const savedLines = await table.append(sheet, rows);
  const lastRow = savedLines[savedLines.length - 1]._row;

  // 6. 현재재고·거래번호·원장 마지막 행을 한 번에 쓰기 (새 재고 행만 따로 추가)
  const writes = [txnWrite];
  const lastRowSetting = settings.find((x) => x.key === LAST_ROW_KEY);
  if (lastRowSetting && lastRow) writes.push(table.cellWrite(SHEET.SETTINGS, `B${lastRowSetting._row}`, `${sheet}:${lastRow}`));
  const updates = []; const inserts = [];
  const lastLine = new Map();
  savedLines.forEach((r) => lastLine.set(key(r.productId, r.warehouseId), r.line));
  after.forEach((qty, k) => {
    const [productId, warehouseId] = k.split('|');
    const base = { productId, warehouseId, qty, lastTxnId: txnId, lastLine: lastLine.get(k), updatedAt: createdAt };
    const existing = sMap.get(k);
    if (existing) { const row = { ...base, _row: existing._row }; updates.push(row); writes.push(table.rowWrite(SHEET.STOCK, row)); } else inserts.push(base);
  });
  await table.batchWrite(writes);
  const inserted = await table.append(SHEET.STOCK, inserts);

  // 메모리 상태 반영
  const merged = new Map(state.stock.map((x) => [key(x.productId, x.warehouseId), x]));
  [...updates, ...inserted].forEach((x) => merged.set(key(x.productId, x.warehouseId), x));
  state.stock = [...merged.values()];
  state.warehouses = warehouses.sort((a, b) => a.sortOrder - b.sortOrder);
  state.settings = settings.map((x) => {
    if (x.key === '마지막거래번호') return { ...x, value: txnWrite.values[0][0] };
    if (x.key === LAST_ROW_KEY && lastRow) return { ...x, value: `${sheet}:${lastRow}` };
    return x;
  });
  cacheAppend(sheet, savedLines);
  return { txnId, lines: savedLines, duplicate: false };
}

async function commit(label, lines, header, opts = {}) {
  const { before, ...rest } = opts;
  const result = await withLock(label, async () => { if (before) await before(); return commitInLock(lines, header, rest); });
  notifyStateChange();
  if (!result.duplicate) {
    const summary = result.lines.map((l) => `${productName(l.productId)} ${l.qty > 0 ? '+' : ''}${l.qty} (${whName(l.warehouseId)})`).join(', ');
    await writeLog('거래', '입출고기록', result.txnId, `${label}: ${summary}`.slice(0, 1000));
  }
  return result;
}

// ---------- 업무별 처리 ----------
/** 입고·출고: items = [{ productId, qty(양수), memo? }] */
/**
 * 입고·출고 줄 만들기 (재고는 바꾸지 않음). items = [{ productId, qty(양수), memo?, refNo?, partner?, taskNo? }]
 * companyCode = 상호(카페24 관리자). 출고는 필수, 입고는 선택.
 */
export function buildInOutLines({ type, warehouseId, items, companyCode = '', taskNo = '' }) {
  const isIn = IN_TYPES.includes(type);
  if (!isIn && !OUT_TYPES.includes(type)) throw new ApiError('validation', '거래유형을 선택해 주세요.');
  if (!warehouseId) throw new ApiError('validation', '창고를 선택해 주세요.');
  if (!isIn && !companyCode) throw new ApiError('validation', '출고 상호(류테크·다보·교성 등)를 선택해 주세요.');
  return items.filter((i) => i.qty > 0).map((i) => ({
    type, productId: i.productId, warehouseId, qty: isIn ? i.qty : -i.qty, memo: i.memo, refNo: i.refNo, partner: i.partner,
    companyCode, taskNo: i.taskNo || taskNo || '',
  }));
}

/**
 * 이미 출고된 주문번호 찾기 (최근 120일, 취소한 출고 제외). 같은 요청을 다시 보낸 경우(exceptRequestId)는 빼고 셈
 */
export async function findShippedOrderNos(nos, { exceptRequestId = '', days = 120, companyCode = '' } = {}) {
  const want = new Set(nos.map((n) => String(n || '').trim()).filter(Boolean));
  if (!want.size) return [];
  const to = dateString();
  const lines = await ledgerBetween(daysBefore(to, days), to);
  const hit = new Map();
  lines.forEach((l) => {
    if (l.kind !== 'OUT' || l.cancelled === 'Y' || !l.refNo) return;
    // 카페24 주문번호는 쇼핑몰(상호)마다 따로 매겨지므로, 상호가 다르면 같은 번호여도 다른 주문
    if (companyCode && l.companyCode && l.companyCode !== companyCode) return;
    if (!want.has(String(l.refNo).trim())) return;
    if (exceptRequestId && l.requestId === exceptRequestId) return;
    if (!hit.has(String(l.refNo).trim())) hit.set(String(l.refNo).trim(), l.txnId);
  });
  return [...hit.entries()].map(([orderNo, txnId]) => ({ orderNo, txnId }));
}
export const duplicateOrderError = (dups) => new ApiError('duplicate', `이미 출고된 주문번호라 출고하지 않았습니다: ${dups.slice(0, 5).map((d) => `${d.orderNo} (${d.txnId})`).join(', ')}${dups.length > 5 ? ` 외 ${dups.length - 5}건` : ''}. 출고를 취소한 주문만 다시 출고할 수 있고, 재발송은 반품/교환의 교환품 발송으로 처리하세요.`);
/** 주문번호처럼 보이는 참조번호 (숫자 6자리 이상 포함). "카페24" 같은 일반 메모는 검사하지 않음 */
const looksOrderNo = (v) => /\d{6,}/.test(String(v || '').replace(/\D+/g, (m) => (m === '-' ? '' : m)));

export async function postInOut(params) {
  const { type, bizDate, refNo, partner, memo, requestId, companyCode = '', allowNegative = false } = params;
  // 주문번호로 출고하는 경우: 이미 출고된 번호면 막음 (단건 출고).
  // 잠금 안에서 확인 → 휴대폰과 PC가 같은 주문번호를 동시에 출고해도 한 번만 나감
  const check = String(type).startsWith('OUT') && looksOrderNo(refNo)
    ? async () => {
      const dups = await findShippedOrderNos([refNo, ...(params.items || []).map((i) => i.refNo)], { exceptRequestId: requestId, companyCode });
      if (dups.length) throw duplicateOrderError(dups);
    } : null;
  return commit(codeName('TXN_TYPE', type), buildInOutLines(params), { bizDate, refNo, partner, memo, requestId, companyCode }, { allowNegative, before: check });
}

/** 창고 이동: 출발 창고 −, 도착 창고 + 를 한 거래로 */
export function postTransfer({ fromId, toId, items, bizDate, memo, requestId, allowNegative = false }) {
  if (!fromId || !toId) throw new ApiError('validation', '출발 창고와 도착 창고를 선택해 주세요.');
  if (fromId === toId) throw new ApiError('validation', '출발 창고와 도착 창고가 같습니다.');
  const lines = [];
  items.filter((i) => i.qty > 0).forEach((i) => {
    lines.push({ type: 'TRF_OUT', productId: i.productId, warehouseId: fromId, qty: -i.qty, counterWarehouseId: toId });
    lines.push({ type: 'TRF_IN', productId: i.productId, warehouseId: toId, qty: i.qty, counterWarehouseId: fromId });
  });
  return commit(`창고 이동 ${whName(fromId)} → ${whName(toId)}`, lines, { bizDate, memo, requestId }, { allowNegative });
}

/**
 * 거래 취소: 원거래 줄을 부호만 뒤집어 새 거래(CXL)로 기록하고, 원거래 줄에는 취소 표시만 남김.
 * lines = [줄번호…] 를 주면 그 줄만 취소(일괄 출고 중 손님 한 명의 주문 등). 없으면 아직 취소 안 된 줄 전부.
 * 창고 이동은 나가고 들어오는 줄이 짝이라 통째로만 취소. 재고가 마이너스가 되면 allowNegative 필요
 */
export async function cancelTxn(txnId, reason, { allowNegative = false, lines: only = null, assetReturn = false, assetConvert = false, afterInLock = null, beforeInLock = null, linked = false } = {}) {
  if (!String(reason || '').trim()) throw new ApiError('validation', '취소 사유를 입력해 주세요.');
  if (archivedYears().has(ledgerYearOf(txnId)) && !state.sheetTitles.includes(ledgerSheet(ledgerYearOf(txnId)))) {
    throw new ApiError('validation', `${ledgerYearOf(txnId)}년 거래는 보관 파일로 옮겨져 취소할 수 없습니다. 필요하면 올해 날짜로 반대 거래(입고·출고)를 등록해 주세요.`);
  }
  const result = await withLock('거래 취소', async () => {
    // 연결된 기록(반품·검수·수리)이 그사이 바뀌었는지 취소 거래를 쓰기 "전에" 확인 → 재고만 되돌아가고 기록은 그대로인 반쪽 상태를 막음
    if (beforeInLock) await beforeInLock();
    const sheet = ledgerSheet(ledgerYearOf(txnId));
    const original = await findTxn(txnId, { fresh: true });
    if (!original.length) throw new ApiError('validation', `${txnId} 거래를 찾을 수 없습니다.`);
    if (original[0].kind === 'CXL') throw new ApiError('validation', '취소 거래는 다시 취소할 수 없습니다.');
    const active = original.filter((l) => l.cancelled !== 'Y');
    if (!active.length) throw new ApiError('validation', `이미 취소된 거래입니다 (${original[0].cancelTxnId}).`);
    const target = only ? active.filter((l) => only.includes(l.line)) : active;
    if (only && target.length !== only.length) throw new ApiError('validation', '고른 줄 중에 이미 취소됐거나 없는 줄이 있습니다. 새로고침한 뒤 다시 골라 주세요.');
    if (!target.length) throw new ApiError('validation', '취소할 줄을 골라 주세요.');
    if (original[0].kind === 'TRF' && target.length !== active.length) throw new ApiError('validation', '창고 이동은 줄을 나눠 취소할 수 없습니다. 전체를 취소해 주세요.');
    // 자산 복귀(CNV_FROM_ASSET)는 자산을 다시 '보유'로 되돌리는 것과 함께만 취소 (assetService.undoReturn 에서 호출)
    // 자산 전환(CNV_TO_ASSET)은 자산 등록 취소와 함께만 (assetService.cancelRegistration)
    const onlyReturn = target.every((l) => l.type === 'CNV_FROM_ASSET');
    const onlyConvert = target.every((l) => l.type === 'CNV_TO_ASSET');
    if (original.some((l) => l.assetId) && !(assetReturn && onlyReturn) && !(assetConvert && onlyConvert)) throw new ApiError('validation', '자산 전환·복귀 거래는 자산관리 화면에서 처리해 주세요.');
    if (original.some((l) => l.adjustmentId)) throw new ApiError('validation', '재고조정은 취소하지 않고, 실사를 다시 해서 조정해 주세요.');
    // 반품(R)·검수(Q)·수리(S)가 만든 거래는 그 기록과 함께 되돌려야 어긋나지 않음 → 물건 카드의 "되돌리기"로 (undoService)
    const task = !linked && linkedTaskOf(target);
    if (task) throw new ApiError('validation', `이 거래는 ${task.label} ${task.id}과(와) 연결돼 있어 여기서 따로 취소하면 기록이 어긋납니다. 물건 추적(라벨)에서 ${task.id}을(를) 열어 "되돌리기"로 취소해 주세요.`);
    const lines = target.map((l) => ({
      type: 'CXL', productId: l.productId, warehouseId: l.warehouseId, qty: -l.qty,
      counterWarehouseId: l.counterWarehouseId, originTxnId: txnId, memo: `취소: ${reason}`, refNo: l.refNo,
      companyCode: l.companyCode, taskNo: l.taskNo,
    }));
    const res = await commitInLock(lines, { memo: `취소: ${reason}${only ? ` (${txnId} ${target.map((l) => l.line).join(',')}번 줄)` : ''}` }, { allowInactive: true, allowNegative });
    const marked = target.map((l) => ({ ...l, cancelled: 'Y', cancelTxnId: res.txnId }));
    await table.writeRows(sheet, marked);
    const e = state.ledger.get(sheet);
    if (e) {
      const rows = new Map(marked.map((m) => [m._row, m]));
      e.rows = e.rows.map((l) => rows.get(l._row) || l);
    }
    if (afterInLock) await afterInLock(res, target);
    return res;
  });
  notifyStateChange();
  await writeLog('거래', '입출고기록', txnId, `${only ? `${only.length}줄 ` : ''}취소 → ${result.txnId}: ${reason}`);
  return result;
}

/** 반품·검수·수리 기록과 연결된 거래면 { id, label } */
export function linkedTaskOf(lines) {
  const t = lines.map((l) => String(l.taskNo || '')).find((x) => /^[RQS]\d{6}$/.test(x) || /^RENT:/.test(x));
  if (!t) return null;
  if (t.startsWith('RENT:')) return { id: t.slice(5), label: '대여 장비' };
  return { id: t, label: { R: '반품·교환', Q: '검수', S: '수리' }[t[0]] };
}

/** 원장 라인을 거래 단위로 묶음 (최신순) */
export function groupByTxn(lines) {
  const map = new Map();
  lines.forEach((l) => {
    if (!map.has(l.txnId)) {
      map.set(l.txnId, {
        txnId: l.txnId, bizDate: l.bizDate, createdAt: l.createdAt, kind: l.kind, type: l.type, refNo: l.refNo,
        partner: l.partner, memo: l.memo, cancelled: l.cancelled, cancelTxnId: l.cancelTxnId, originTxnId: l.originTxnId,
        createdBy: l.createdBy, companyCode: l.companyCode, taskNo: l.taskNo, lines: [],
      });
    }
    map.get(l.txnId).lines.push(l);
  });
  const groups = [...map.values()];
  // 취소 상태: 모든 줄 취소 'Y', 일부만 'P'(일부 취소), 없음 'N'
  groups.forEach((t) => {
    const n = t.lines.filter((l) => l.cancelled === 'Y').length;
    t.cancelled = n === 0 ? 'N' : n === t.lines.length ? 'Y' : 'P';
    t.cancelTxnId = t.lines.find((l) => l.cancelTxnId)?.cancelTxnId || '';
  });
  return groups.sort((a, b) => b.txnId.localeCompare(a.txnId));
}

/**
 * 원장 한 줄이 취소됐는지만 빠르게 확인 (거래ID·줄·취소여부 3개 열만 끝에서부터 읽음).
 * 반품·교환 접수 때 "출고가 취소된 주문"을 막는 데 씀
 */
export async function isLineCancelled(txnId, line) {
  const sheet = ledgerSheet(ledgerYearOf(txnId));
  if (!state.sheetTitles.includes(sheet)) {
    const l = (await findTxn(txnId)).find((x) => x.line === Number(line));
    return l?.cancelled === 'Y';
  }
  const cols = columnsOf(sheet);
  const col = (k) => colLetter(cols.findIndex((c) => c.key === k) + 1);
  const q = table.quote;
  const known = knownLastRow(sheet);
  let end = known ? known + 500 : null; // 다른 직원이 그 뒤에 쌓은 줄도 포함하도록 여유
  const CH = 3000;
  for (let guard = 0; guard < 200; guard += 1) {
    const start = end ? Math.max(2, end - CH + 1) : 2;
    const to = end || '';
    const [ids, flags] = await table.rawRanges([`${q(sheet)}!A${start}:B${to}`, `${q(sheet)}!${col('cancelled')}${start}:${col('cancelled')}${to}`]);
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      if (ids[i]?.[0] === txnId && Number(ids[i][1]) === Number(line)) return (flags[i]?.[0] || '') === 'Y';
    }
    if (!end || start === 2 || (ids.length && String(ids[0]?.[0] || '') !== '' && String(ids[0][0]) < txnId)) return false;
    end = start - 1;
  }
  return false;
}

// ---------- 재고 재계산 (설계안 5장) ----------
/** 원장 전체를 합산해 현재재고와 비교. 원장은 읽기만 함 */
export async function recalcPreview() {
  // 연도별 보관을 했다면: 가장 최근 이월재고(그해 말 재고) + 그 뒤 연도 원장
  const carry = state.sheetTitles.includes(SHEET.CARRY) ? await table.read(SHEET.CARRY) : [];
  const carryYear = carry.reduce((m, c) => Math.max(m, c.year), 0);
  const lines = (await getLedger({ force: true })).filter((l) => !carryYear || ledgerYearOf(l.txnId) > carryYear);
  const stock = await table.read(SHEET.STOCK);
  const sum = new Map();
  carry.filter((c) => c.year === carryYear).forEach((c) => { const k = `${c.productId}|${c.warehouseId}`; sum.set(k, (sum.get(k) || 0) + c.qty); });
  lines.forEach((l) => { const k = `${l.productId}|${l.warehouseId}`; sum.set(k, (sum.get(k) || 0) + l.qty); });
  const current = new Map(stock.map((s) => [`${s.productId}|${s.warehouseId}`, s]));
  const diffs = [];
  new Set([...sum.keys(), ...current.keys()]).forEach((k) => {
    const ledgerQty = sum.get(k) || 0;
    const stockQty = current.get(k)?.qty || 0;
    if (ledgerQty !== stockQty) { const [productId, warehouseId] = k.split('|'); diffs.push({ productId, warehouseId, ledgerQty, stockQty }); }
  });
  return { diffs, lineCount: lines.length };
}

/** 차이가 있는 현재재고 행만 원장 기준으로 덮어씀 */
export async function recalcApply() {
  const res = await withLock('재고 재계산', async () => {
    const { diffs } = await recalcPreview();
    const stock = await table.read(SHEET.STOCK);
    const current = new Map(stock.map((s) => [`${s.productId}|${s.warehouseId}`, s]));
    const now = nowString();
    const updates = []; const inserts = [];
    diffs.forEach((d) => {
      const existing = current.get(`${d.productId}|${d.warehouseId}`);
      const row = { productId: d.productId, warehouseId: d.warehouseId, qty: d.ledgerQty, lastTxnId: existing?.lastTxnId || '', lastLine: existing?.lastLine || 0, updatedAt: now };
      if (existing) updates.push({ ...row, _row: existing._row }); else inserts.push(row);
    });
    await table.writeRows(SHEET.STOCK, updates);
    await table.append(SHEET.STOCK, inserts);
    state.stock = await table.read(SHEET.STOCK);
    return diffs;
  });
  notifyStateChange();
  await writeLog('시스템', '현재재고', '', `재고 재계산: ${res.length}건 보정`);
  return res;
}

// ---------- 대시보드 요약 ----------
export async function ledgerSummary(days = 7) {
  const today = new Date();
  const from = new Date(today); from.setDate(from.getDate() - (days - 1));
  const lines = await ledgerBetween(dateString(from), dateString(today));
  const todayStr = dateString(today);
  // 오늘 입고·출고: 수량(개)과 거래 건수, 출고는 주문 건수도
  const todayIn = new Set(); const todayOut = new Set(); const outOrders = new Set();
  let inQty = 0; let outQty = 0;
  lines.forEach((l) => {
    if (l.bizDate !== todayStr || l.cancelled === 'Y') return;
    if (l.kind === 'IN') { todayIn.add(l.txnId); inQty += l.qty; }
    if (l.kind === 'OUT') { todayOut.add(l.txnId); outQty -= l.qty; outOrders.add(l.refNo || `${l.txnId}-${l.line}`); }
  });
  const dayKeys = [];
  for (let i = days - 1; i >= 0; i -= 1) { const d = new Date(today); d.setDate(d.getDate() - i); dayKeys.push(dateString(d)); }
  const net = Object.fromEntries(dayKeys.map((k) => [k, 0]));
  lines.forEach((l) => { if (l.bizDate in net) net[l.bizDate] += l.qty; });
  const trend = [];
  let level = totalStock();
  for (let i = dayKeys.length - 1; i >= 0; i -= 1) {
    trend.unshift({ date: dayKeys[i], qty: level });
    level -= net[dayKeys[i]];
  }
  const recent = await recentLines(10);
  return { todayIn: todayIn.size, todayOut: todayOut.size, todayInQty: inQty, todayOutQty: outQty, todayOutOrders: outOrders.size, trend, recent };
}

/**
 * 이 줄이 이미 출고된 주문인지 판정 (주문 파일 출고 화면에서 씀, 자가 점검으로 검사함)
 * shipped = shippedOrderKeys() 결과. 같은 주문번호라도 상호가 다르면 다른 주문 (상호가 비어 있으면 겹친 것으로 봄)
 * → null(처음) | { kind: 'same', txnId }(같은 제품으로 이미 출고) | { kind: 'other', txnId }(다른 제품으로 이미 출고)
 */
export function shippedMatch(shipped, { orderNo, companyCode = '', productId = '' }) {
  if (!orderNo) return null;
  const hits = (shipped.get(String(orderNo).trim()) || []).filter((h) => !companyCode || !h.co || h.co === companyCode);
  if (!hits.length) return null;
  const same = productId ? hits.find((h) => h.pid === productId) : null;
  if (same) return { kind: 'same', txnId: same.txnId };
  return { kind: 'other', txnId: hits[0].txnId }; // 제품을 아직 못 정한 줄도 같은 주문이면 막음
}

/** 최근 출고된 주문 → { 주문번호 → [{ co(상호), pid(제품), txnId }] } (같은 주문을 두 번 출고하지 않도록) */
export async function shippedOrderKeys(days = 120) {
  const to = dateString();
  const lines = await ledgerBetween(daysBefore(to, days), to);
  const map = new Map();
  // 같은 주문번호라도 상호가 다르면 다른 주문이므로 상호(co)를 함께 기록
  lines.forEach((l) => {
    if (l.kind !== 'OUT' || l.cancelled === 'Y' || !l.refNo) return;
    const k = String(l.refNo).trim();
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ co: l.companyCode || '', pid: l.productId, txnId: l.txnId });
  });
  return map;
}
