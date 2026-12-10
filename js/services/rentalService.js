// 대여 (회사 "대여 리스트" 방식): 장비 한 대 = 품목코드 하나 (예: 대여003-001)
// 장비 목록(대여장비 시트)에 분류·모델·위치·대여비·보증금·배송비를 두고, 대여·반납은 대여 시트에 기록
// 가격·위치·상태 변경과 대여·반납은 대여장비이력 시트에 남김 (예전 "가격 변경 내역"·"품절 변경 내역"을 대신함)
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError, colLetter } from './api.js';
import { columnsOf, rowToObject } from '../core/schema.js';
import { reserveSequence, writeLog } from './dbService.js';
import { loadInspections } from './rmaService.js';
import { nowString, dateString, cleanPersonName } from '../utils/formatter.js';
import { formatSeqId, timeId } from '../utils/idGenerator.js';

const who = () => state.user?.email || '';
export const ITEM_FIELDS = [
  ['brand', '브랜드'], ['midCat', '중분류'], ['subCat', '소분류'], ['mgmtName', '상품명(관리용)'], ['item', '품목'], ['spec', '규격(REMARK)'],
  ['model', '모델명'], ['shopName', '상품명'], ['exists', '실제품 확인'], ['location', '위치'], ['priceDay', '대여비(일)'], ['price3Day', '대여비(3일)'],
  ['priceMonth', '대여비(월)'], ['deposit', '보증금'], ['carrier', '택배사'], ['shipFee', '배송비'], ['shipFeeOut', '배송비(출고)'], ['shipFeeReturn', '배송비(반납)'],
  ['note', '비고'], ['condition', '장비상태'], ['active', '사용여부'],
];
export const CONDITIONS = ['정상', '고장', '수리필요', '폐기'];
const PRICE_FIELDS = ['priceDay', 'price3Day', 'priceMonth', 'deposit', 'shipFee', 'shipFeeOut', 'shipFeeReturn'];
const label = (k) => ITEM_FIELDS.find(([f]) => f === k)?.[1] || { productId: '연결 제품', stockTxnId: '재고 전환 거래', closeAssetId: '전환 자산', active: '사용여부' }[k] || k;

export async function loadRentalItems(force = false) {
  if (!state.rentalItems || force) state.rentalItems = await table.read(SHEET.RENTAL_ITEMS);
  return state.rentalItems;
}
export async function loadRentals(force = false) {
  if (!state.rentals || force) state.rentals = await table.read(SHEET.RENTALS);
  return state.rentals;
}

/** 장비 현황: 장비 + 지금 대여 + 검수 대기 → 상태 */
export async function rentalFleet(force = false) {
  const [items, rentals, insps] = await Promise.all([loadRentalItems(force), loadRentals(force), loadInspections(force)]);
  const today = dateString();
  return items.filter((it) => it.active !== 'N').map((it) => {
    const active = rentals.find((r) => r.itemCode === it.code && r.status === '대여중') || null;
    const inspecting = insps.some((q) => q.sourceType === '대여' && q.assetId === it.code && q.status === '대기');
    const overdue = !!active && active.dueDate < today;
    let status = '대여 가능';
    if (it.condition === '폐기') status = '폐기';
    else if (active) status = overdue ? '반납 지남' : '대여 중';
    else if (inspecting) status = '검수 중';
    else if (['고장', '수리필요'].includes(it.condition)) status = '고장·수리';
    else if (it.exists === 'X') status = '실물 없음';
    return { item: it, active, inspecting, overdue, status, available: status === '대여 가능' };
  });
}

export function logRows(code, event, changes, reason) {
  const at = nowString();
  return changes.map(([field, before, after]) => ({ id: timeId('V'), code, event, field: field ? label(field) : '', before: String(before ?? ''), after: String(after ?? ''), reason: reason || '', by: who(), at }));
}

export async function itemHistory(code) {
  const [logs, rentals] = await Promise.all([table.read(SHEET.RENTAL_ITEM_LOG), loadRentals()]);
  return { logs: logs.filter((l) => l.code === code).reverse(), rentals: rentals.filter((r) => r.itemCode === code).reverse() };
}

const normPrice = (v) => { const t = String(v ?? '').trim(); return /^[₩\s\d,.]+$/.test(t) && /\d/.test(t) ? String(Math.round(Number(t.replace(/[₩,\s]/g, '')))) : t; };

/** 잠금 안에서 장비 값 바꾸기 + 이력 (검수·가져오기에서 사용) */
export async function updateRentalItemInLock(code, patch, event, reason, preloaded = null) {
  const cur = preloaded || await readItemRow(code);
  if (!cur) throw new ApiError('validation', `대여 장비 ${code}을(를) 찾을 수 없습니다.`);
  const changes = Object.keys(patch).filter((k) => String(cur[k] ?? '') !== String(patch[k] ?? '')).map((k) => [k, cur[k], patch[k]]);
  const next = { ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 };
  await table.writeRow(SHEET.RENTAL_ITEMS, cur._row, next);
  await table.append(SHEET.RENTAL_ITEM_LOG, changes.length ? logRows(code, event, changes, reason) : logRows(code, event, [['', '', '']], reason));
  if (state.rentalItems) state.rentalItems = state.rentalItems.map((x) => (x.code === code ? next : x));
  return next;
}

/** 장비 정보 고치기 (가격·위치·상태 등). 바뀐 칸마다 이력 */
export async function updateRentalItem(item, raw, reason) {
  const patch = {};
  ITEM_FIELDS.forEach(([k]) => { if (raw[k] !== undefined) patch[k] = PRICE_FIELDS.includes(k) ? normPrice(raw[k]) : String(raw[k]).trim(); });
  if (patch.condition && !CONDITIONS.includes(patch.condition)) throw new ApiError('validation', '장비 상태가 올바르지 않습니다.');
  const saved = await withLock('대여 장비 수정', async () => {
    const cur = await readItemRow(item.code);
    if (!cur || cur.version !== item.version) throw new ApiError('conflict', '다른 사용자가 먼저 이 장비를 고쳤습니다. 새로고침해 주세요.');
    const changes = Object.keys(patch).filter((k) => String(cur[k] ?? '') !== String(patch[k] ?? ''));
    if (!changes.length) return cur;
    const event = changes.some((k) => PRICE_FIELDS.includes(k)) ? '가격 변경' : changes.some((k) => ['exists', 'condition', 'active'].includes(k)) ? '상태 변경' : '정보 변경';
    return updateRentalItemInLock(item.code, Object.fromEntries(changes.map((k) => [k, patch[k]])), event, reason, cur);
  });
  notifyStateChange();
  await writeLog('대여', '대여장비', item.code, `수정${reason ? `: ${reason}` : ''}`);
  return saved;
}

/**
 * 대여 장비 등록. fromStock = { productId, warehouseId, allowNegative } 이면 일반 재고에서 1개를 꺼내 대여 장비로 (재고 −1, 거래 "대여 장비 전환")
 */
export async function createRentalItem(raw, { fromStock = null } = {}) {
  const code = String(raw.code || '').trim();
  if (fromStock && (!fromStock.productId || !fromStock.warehouseId)) throw new ApiError('validation', '재고에서 꺼낼 제품(모델코드)과 창고를 골라 주세요.');
  if (!code) throw new ApiError('validation', '품목코드를 입력해 주세요 (예: 대여003-007).');
  const saved = await withLock('대여 장비 등록', async () => {
    const items = await table.read(SHEET.RENTAL_ITEMS);
    if (items.some((x) => x.code === code)) throw new ApiError('validation', `${code}은(는) 이미 있는 품목코드입니다.`);
    const now = nowString();
    const row = { code, ...Object.fromEntries(ITEM_FIELDS.map(([k]) => [k, PRICE_FIELDS.includes(k) ? normPrice(raw[k]) : String(raw[k] ?? '').trim()])), createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1 };
    row.condition = CONDITIONS.includes(row.condition) ? row.condition : '정상';
    row.exists = row.exists === 'X' ? 'X' : 'O';
    row.active = row.active === 'N' ? 'N' : 'Y';
    if (fromStock) {
      const { commitInLock } = await import('./transactionService.js');
      const res = await commitInLock([{ type: 'CNV_TO_RENTAL', productId: fromStock.productId, warehouseId: fromStock.warehouseId, qty: -1, taskNo: `RENT:${code}`, memo: `대여 장비 ${code}(으)로 전환` }],
        { memo: `대여 장비 전환 ${code}` }, { allowNegative: !!fromStock.allowNegative });
      row.productId = fromStock.productId; row.stockTxnId = res.txnId;
    }
    const [r] = await table.append(SHEET.RENTAL_ITEMS, [row]);
    await table.append(SHEET.RENTAL_ITEM_LOG, logRows(code, '등록', [['', '', row.stockTxnId ? `일반 재고에서 꺼냄 (${row.stockTxnId})` : '']], ''));
    return r;
  });
  if (state.rentalItems) state.rentalItems = [...state.rentalItems, saved];
  notifyStateChange();
  return saved;
}

/**
 * 대여를 그만둔 장비를 중고·리퍼 자산으로 돌림 (팔거나 전시용으로). 장비는 사용 안 함, 자산은 새로 "보유"
 * 라벨은 처음 붙인 대여 장비 라벨 그대로 씀 (물건 추적에서 같은 물건으로 이어짐)
 */
export async function convertRentalToAsset(item, { productId, warehouseId, status = 'USED', reason = '' }) {
  if (!productId) throw new ApiError('validation', '어떤 제품인지(모델코드) 골라 주세요. 자산은 제품 단위로 관리합니다.');
  if (!warehouseId) throw new ApiError('validation', '자산을 둘 창고를 골라 주세요.');
  const { registerAssetsInLock } = await import('./assetService.js');
  const saved = await withLock('대여 장비 → 자산', async () => {
    const cur = await readItemRow(item.code);
    if (!cur || cur.active === 'N') throw new ApiError('validation', '이미 사용하지 않는 장비입니다.');
    const busy = await busyState(item.code);
    if (busy.rented) throw new ApiError('validation', '대여 중인 장비입니다. 반납 처리 후 돌려 주세요.');
    if (busy.inspecting) throw new ApiError('validation', '검수 대기 중인 장비입니다. 검수를 마친 뒤 돌려 주세요.');
    const [asset] = await registerAssetsInLock({ productId, warehouseId, status, qty: 1, source: 'RENTAL', identifier: `대여 장비 ${item.code}`, reason, sourceRef: item.code });
    await updateRentalItemInLock(item.code, { active: 'N', closeAssetId: asset.id, productId: cur.productId || productId }, '자산 전환', `자산 ${asset.id}(으)로${reason ? ` · ${reason}` : ''}`);
    return asset;
  });
  state.rentalItems = null; state.assets = null;
  notifyStateChange();
  await writeLog('대여', '대여장비', item.code, `자산 ${saved.id}(으)로 전환`);
  return saved;
}

// ---------- 대여 리스트 가져오기 ----------
const nz = (s) => String(s ?? '').replace(/\s/g, '');
const IMPORT_COLS = {
  brand: '브랜드', midCat: '중분류', subCat: '소분류', mgmtName: '상품명(관리용)', item: '품목', spec: 'REMARK', model: '모델명', shopName: '상품명', code: '품목코드',
  exists: '실제품확인', location: '위치', priceDay: '일', price3Day: '3일', priceMonth: '월', deposit: '보증금', carrier: '택배사', shipFee: '배송비',
  note: '비고', shipFeeOut: '배송비(출고)', shipFeeReturn: '배송비(반납)', broken: '◀날짜',
};

/** sheets 중 '품목코드'·'모델명'·'위치' 머리글이 있는 시트(대여)를 읽어 미리보기 */
export function previewRentalItemImport(sheets) {
  const sh = sheets.map((s) => ({ s, hi: s.rows.findIndex((r, i) => i < 6 && r.some((c) => nz(c) === '품목코드') && r.some((c) => nz(c) === '모델명')) }))
    .filter((x) => x.hi >= 0).sort((a, b) => b.s.rows.length - a.s.rows.length)[0];
  if (!sh) throw new ApiError('format', "'품목코드'·'모델명' 머리글이 있는 시트를 찾지 못했습니다. 대여 리스트 파일이 맞는지 확인해 주세요.");
  const head = sh.s.rows[sh.hi].map(nz);
  const ix = Object.fromEntries(Object.entries(IMPORT_COLS).map(([k, h]) => [k, head.indexOf(nz(h))]));
  const cell = (r, k) => (ix[k] >= 0 ? String(r[ix[k]] ?? '').trim() : '');
  const existing = new Map((state.rentalItems || []).map((x) => [x.code, x]));
  const out = { sheet: sh.s.name, add: [], change: [], same: 0, noCode: 0, dupCodes: [] };
  const seen = new Set();
  sh.s.rows.slice(sh.hi + 1).forEach((r) => {
    if (!r.some((c) => String(c).trim())) return;
    const code = cell(r, 'code');
    if (!code) { if (cell(r, 'model') || cell(r, 'item')) out.noCode += 1; return; }
    if (seen.has(code)) { out.dupCodes.push(code); return; }
    seen.add(code);
    const row = {
      code, brand: cell(r, 'brand'), midCat: cell(r, 'midCat'), subCat: cell(r, 'subCat'), mgmtName: cell(r, 'mgmtName'), item: cell(r, 'item'), spec: cell(r, 'spec'),
      model: cell(r, 'model'), shopName: cell(r, 'shopName'), exists: cell(r, 'exists') === 'X' ? 'X' : 'O', location: cell(r, 'location').replace(/\s*\n\s*/g, ' '),
      priceDay: normPrice(cell(r, 'priceDay')), price3Day: normPrice(cell(r, 'price3Day')), priceMonth: normPrice(cell(r, 'priceMonth')), deposit: normPrice(cell(r, 'deposit')),
      carrier: cell(r, 'carrier'), shipFee: normPrice(cell(r, 'shipFee')), shipFeeOut: normPrice(cell(r, 'shipFeeOut')), shipFeeReturn: normPrice(cell(r, 'shipFeeReturn')),
      note: cell(r, 'note'), condition: /고장/.test(cell(r, 'broken')) ? '고장' : '정상', active: 'Y',
    };
    const cur = existing.get(code);
    if (!cur) out.add.push(row);
    else {
      const diff = ITEM_FIELDS.map(([k]) => k).filter((k) => !['condition', 'active'].includes(k) && String(cur[k] ?? '') !== String(row[k] ?? ''));
      if (diff.length) out.change.push({ cur, row, diff }); else out.same += 1;
    }
  });
  return out;
}

export async function applyRentalItemImport(pv) {
  const res = await withLock('대여 리스트 가져오기', async () => {
    const items = await table.read(SHEET.RENTAL_ITEMS);
    const have = new Map(items.map((x) => [x.code, x]));
    const now = nowString();
    const adds = pv.add.filter((r) => !have.has(r.code)).map((r) => ({ ...r, createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1 }));
    for (let i = 0; i < adds.length; i += 400) await table.append(SHEET.RENTAL_ITEMS, adds.slice(i, i + 400));
    const writes = []; const logs = [];
    pv.change.forEach(({ row, diff }) => {
      const cur = have.get(row.code); if (!cur) return;
      const patch = Object.fromEntries(diff.map((k) => [k, row[k]]));
      writes.push({ ...cur, ...patch, updatedAt: now, updatedBy: who(), version: cur.version + 1 });
      logs.push(...logRows(row.code, '가져오기 변경', diff.map((k) => [k, cur[k], row[k]]), `리스트 가져오기 (${pv.sheet})`));
    });
    await table.writeRows(SHEET.RENTAL_ITEMS, writes);
    if (adds.length) logs.push(...adds.map((a) => logRows(a.code, '등록', [['', '', '']], '리스트 가져오기')[0]));
    for (let i = 0; i < logs.length; i += 400) await table.append(SHEET.RENTAL_ITEM_LOG, logs.slice(i, i + 400));
    return { added: adds.length, changed: writes.length };
  });
  state.rentalItems = null;
  await loadRentalItems(true);
  notifyStateChange();
  await writeLog('대여', '대여장비', '', `대여 리스트 가져오기: 새 장비 ${res.added}, 변경 ${res.changed}`);
  return res;
}

/** 회사 대여 리스트와 같은 열 순서로 내보낼 표 */
export function exportRentalSheet(items) {
  return [{
    name: '대여',
    header: ['브랜드', '중분류', '소분류', '상품명(관리용)', '품목', 'REMARK', '모델명', '상품명', '품목코드', '실제품 확인', '위치', '일', '3일', '월', '보증금', '택배사', '배송비', '비고', '배송비(출고)', '배송비(반납)', '장비상태'],
    rows: items.map((x) => [x.brand, x.midCat, x.subCat, x.mgmtName, x.item, x.spec, x.model, x.shopName, x.code, x.exists, x.location, x.priceDay, x.price3Day, x.priceMonth, x.deposit, x.carrier, x.shipFee, x.note, x.shipFeeOut, x.shipFeeReturn, x.condition]),
  }];
}

// ---------- 필요한 열만 읽기 (대여 이력이 쌓여도 대여 등록이 느려지지 않게) ----------
const colOf = (sheet, key) => colLetter(columnsOf(sheet).findIndex((c) => c.key === key) + 1);
async function readItemRow(code) {
  const q = table.quote;
  const [codes] = await table.rawRanges([`${q(SHEET.RENTAL_ITEMS)}!A2:A`]);
  const i = codes.findIndex((r) => r[0] === code);
  return i < 0 ? null : table.readRow(SHEET.RENTAL_ITEMS, i + 2);
}
async function busyState(code) {
  const q = table.quote;
  const R = SHEET.RENTALS; const I = SHEET.INSPECTIONS;
  const [rCode, rStatus, iType, iCode, iStatus] = await table.rawRanges([
    `${q(R)}!${colOf(R, 'itemCode')}2:${colOf(R, 'itemCode')}`, `${q(R)}!${colOf(R, 'status')}2:${colOf(R, 'status')}`,
    `${q(I)}!${colOf(I, 'sourceType')}2:${colOf(I, 'sourceType')}`, `${q(I)}!${colOf(I, 'assetId')}2:${colOf(I, 'assetId')}`, `${q(I)}!${colOf(I, 'status')}2:${colOf(I, 'status')}`,
  ]);
  return {
    rented: rCode.some((r, i) => r[0] === code && rStatus[i]?.[0] === '대여중'),
    inspecting: iCode.some((r, i) => r[0] === code && iType[i]?.[0] === '대여' && iStatus[i]?.[0] === '대기'),
  };
}

/** 장비 삭제: 대여 중·검수 중이면 막음. 행과 이력은 남기고 목록에서 숨김(사용여부 N) → "삭제한 장비"에서 되살릴 수 있음 */
export async function deleteRentalItem(item, reason) {
  const saved = await withLock('대여 장비 삭제', async () => {
    const busy = await busyState(item.code);
    if (busy.rented) throw new ApiError('validation', '대여 중인 장비는 삭제할 수 없습니다. 반납 처리 후 삭제하세요.');
    if (busy.inspecting) throw new ApiError('validation', '검수 대기 중인 장비는 삭제할 수 없습니다. 검수를 마친 뒤 삭제하세요.');
    return updateRentalItemInLock(item.code, { active: 'N' }, '삭제', reason || '');
  });
  notifyStateChange();
  await writeLog('대여', '대여장비', item.code, `삭제${reason ? `: ${reason}` : ''}`);
  return saved;
}
export async function restoreRentalItem(item) {
  const saved = await withLock('대여 장비 되살리기', () => updateRentalItemInLock(item.code, { active: 'Y' }, '되살리기', ''));
  notifyStateChange();
  await writeLog('대여', '대여장비', item.code, '되살리기');
  return saved;
}

// ---------- 대여 · 반납 ----------
export async function startRental(item, { renter, mobile, address, startDate, dueDate, memo, companyCode, channel, orderNo }) {
  if (!String(renter || '').trim()) throw new ApiError('validation', '대여자 이름을 입력해 주세요.');
  if (!startDate || !dueDate) throw new ApiError('validation', '대여일과 반납 예정일을 입력해 주세요.');
  if (dueDate < startDate) throw new ApiError('validation', '반납 예정일이 대여일보다 빠릅니다.');
  const saved = await withLock('대여 등록', async () => {
    const cur = await readItemRow(item.code);
    if (!cur || cur.active === 'N' || cur.condition !== '정상' || cur.exists === 'X') throw new ApiError('validation', '지금 대여할 수 없는 장비입니다 (고장·폐기·실물 없음).');
    const busy = await busyState(item.code);
    if (busy.rented) throw new ApiError('conflict', '이미 대여 중인 장비입니다.');
    if (busy.inspecting) throw new ApiError('validation', '검수 대기 중인 장비입니다.');
    const first = await reserveSequence('마지막대여번호', 1);
    const now = nowString();
    const [row] = await table.append(SHEET.RENTALS, [{
      id: formatSeqId('L', first, 6), itemCode: item.code, renter: cleanPersonName(renter), mobile: mobile || '', address: address || '',
      companyCode: companyCode || '', channel: channel || '', orderNo: orderNo || '', startDate, dueDate, returnedDate: '', status: '대여중', returnCondition: '', inspectionId: '', memo: memo || '',
      createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
    }]);
    await table.append(SHEET.RENTAL_ITEM_LOG, logRows(item.code, '대여', [['', '', row.id]], `${row.renter} · ${startDate} ~ ${dueDate}`));
    return row;
  });
  if (state.rentals) state.rentals = [...state.rentals, saved];
  notifyStateChange();
  await writeLog('대여', '대여', saved.id, `대여: ${item.code} → ${saved.renter} (${saved.startDate}~${saved.dueDate})`);
  return saved;
}

export async function returnRental(rental, { returnedDate, condition, symptom }) {
  if (rental.status !== '대여중') throw new ApiError('validation', '이미 반납된 건입니다.');
  if (!['정상', '이상'].includes(condition)) throw new ApiError('validation', '반납 상태를 선택해 주세요.');
  const saved = await withLock('대여 반납', async () => {
    const cur = await table.readRow(SHEET.RENTALS, rental._row);
    if (!cur || cur.id !== rental.id || cur.version !== rental.version) throw new ApiError('conflict', '다른 사용자가 먼저 처리했습니다. 새로고침해 주세요.');
    let inspectionId = '';
    if (condition === '이상') {
      const first = await reserveSequence('마지막검수번호', 1);
      const now = nowString();
      const [q] = await table.append(SHEET.INSPECTIONS, [{
        id: formatSeqId('Q', first, 6), sourceType: '대여', sourceId: cur.id, productId: '', assetId: cur.itemCode, warehouseId: '',
        symptom: symptom || '반납 시 이상', status: '대기', result: '', resultTxnId: '', resultAssetId: '', inspectedAt: '', inspector: '', memo: '',
        createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
      }]);
      inspectionId = q.id;
      state.inspections = null;
    }
    const next = { ...cur, status: '반납완료', returnedDate: returnedDate || dateString(), returnCondition: condition, inspectionId, updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 };
    await table.writeRow(SHEET.RENTALS, cur._row, next);
    await table.append(SHEET.RENTAL_ITEM_LOG, logRows(cur.itemCode, '반납', [['', cur.id, condition]], condition === '정상' ? '정상 반납' : `이상: ${symptom || ''} (검수 ${inspectionId})`));
    return next;
  });
  if (state.rentals) state.rentals = state.rentals.map((r) => (r.id === saved.id ? saved : r));
  notifyStateChange();
  await writeLog('대여', '대여', saved.id, `반납 (${condition})${saved.inspectionId ? ` → 검수 ${saved.inspectionId}` : ''}`);
  return saved;
}
