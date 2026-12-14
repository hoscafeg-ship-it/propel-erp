// 반품·교환 (회사 "반품/교환 리스트" 방식)
//   처리상태: 입고대기 → 입고완료 → 처리완료 / 보상신청 → 보상완료·보상반려·보상부분승인 / 취소
//   입고 처리: 정상이면 일반재고 +, 불량이면 재고에 넣지 않고 검수 대기
//   교환품 발송은 입고 전에도 가능(선발송)
// 검수: 정상 → 일반재고, 수리 진행 → 수리 건(repairService), 리퍼·부품 빠짐·기타 → 자산, 폐기 → 자산 기록 후 종료. 대여 장비는 장비 상태만 바꿈
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError, colLetter } from './api.js';
import { columnsOf } from '../core/schema.js';
import { reserveSequence, writeLog, codeName } from './dbService.js';
import { commitInLock, isLineCancelled } from './transactionService.js';
import { readOrderInLock, writeOrderInLock } from './orderService.js';
import { registerAssetsInLock, updateAssetInLock } from './assetService.js';
import { nowString, dateString, cleanPersonName } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';
import { resolve } from './dictionaryService.js';
import { translateKoToEn } from './translateService.js';
import { assertNotHeld, compHold } from './compensationService.js';

/** 사유가 '불량'이고 상세사유가 있으면 영어로 */
export const DEFECT_REASON = 'RR02';

const who = () => state.user?.email || '';
export const RMA_TYPES = ['반품', '교환', 'AS', '배송', '기타'];
export const RMA_STATUSES = ['입고대기', '입고완료', '처리완료', '보상신청', '보상완료', '보상반려', '보상부분승인', '취소'];
export const OPEN_STATUSES = ['입고대기', '입고완료', '보상신청'];
const HANDLER_KEY = 'propel.handler';
export const defaultHandler = () => { try { return localStorage.getItem(HANDLER_KEY) || ''; } catch { return ''; } };
const rememberHandler = (h) => { try { if (h) localStorage.setItem(HANDLER_KEY, h); } catch { /* 무시 */ } };

export async function loadRma(force = false) {
  if (!state.rma || force) state.rma = await table.read(SHEET.RMA);
  return state.rma;
}
/** 대시보드용 건수만 (반품교환 시트에서 4개 열만 읽음: 예전 리스트를 수천 건 가져와도 가볍게) */
export async function rmaCounts() {
  if (state.rma) {
    const r = state.rma;
    return { open: r.filter((x) => OPEN_STATUSES.includes(x.status)).length, waiting: r.filter((x) => x.status === '입고대기').length, pre: r.filter(isPreShipped).length };
  }
  const col = (k) => colLetter(columnsOf(SHEET.RMA).findIndex((c) => c.key === k) + 1);
  const q = table.quote;
  const [type, status, shipped, arrived] = await table.rawRanges(['type', 'status', 'shippedAt', 'arrivedDate'].map((k) => `${q(SHEET.RMA)}!${col(k)}2:${col(k)}`));
  const out = { open: 0, waiting: 0, pre: 0 };
  status.forEach((st, i) => {
    const s0 = st?.[0] || '';
    if (OPEN_STATUSES.includes(s0)) out.open += 1;
    if (s0 === '입고대기') out.waiting += 1;
    if (type[i]?.[0] === '교환' && shipped[i]?.[0] && !arrived[i]?.[0] && !['처리완료', '취소'].includes(s0)) out.pre += 1;
  });
  return out;
}

export async function loadInspections(force = false) {
  if (!state.inspections || force) state.inspections = await table.read(SHEET.INSPECTIONS);
  return state.inspections;
}

async function freshRow(sheet, row, label) {
  const cur = await table.readRow(sheet, row._row);
  if (!cur || cur.id !== row.id || cur.version !== row.version) throw new ApiError('conflict', `다른 사용자가 먼저 이 ${label}을(를) 바꿨습니다. 새로고침한 뒤 다시 확인해 주세요.`);
  return cur;
}

export const isPreShipped = (r) => r.type === '교환' && !!r.shippedAt && !r.arrivedDate && !['처리완료', '취소'].includes(r.status);
export const rmaDays = (r) => Math.max(0, Math.floor((Date.now() - new Date(`${r.acceptDate || r.createdAt.slice(0, 10)}T00:00:00`).getTime()) / 864e5));

/**
 * 접수. orderId 가 있으면 주문 상세에서 받는 사람·제품을 가져오고, 없으면 직접 입력값 사용(전화 주문·공구ON 등)
 */
export async function createRma(input) {
  const type = input.type || '반품';
  if (!RMA_TYPES.includes(type)) throw new ApiError('validation', '구분을 선택해 주세요.');
  const qty = Math.floor(Number(input.qty) || 0);
  if (qty < 1) throw new ApiError('validation', '수량은 1 이상이어야 합니다.');
  if (type === '교환' && input.exchangeProductId === undefined) input.exchangeProductId = '';
  const reasonEn = String(input.reasonEn || '').trim() || (input.reasonCode === DEFECT_REASON && String(input.reason || '').trim() ? await translateKoToEn(input.reason) : '');
  const saved = await withLock('반품·교환 접수', async () => {
    let base = {};
    if (input.orderId) {
      const order = await readOrderInLock(input.orderId);
      if (order.status === '주문취소' || await isLineCancelled(order.txnId, order.line)) throw new ApiError('validation', '출고가 취소된 주문이라 반품·교환을 접수할 수 없습니다.');
      const left = order.qty - (order.returnedQty || 0);
      if (qty > left) throw new ApiError('validation', `반품·교환할 수 있는 수량은 ${left}개입니다 (주문 ${order.qty}개 중 ${order.returnedQty}개 접수됨).`);
      const returned = (order.returnedQty || 0) + qty;
      await writeOrderInLock({ ...order, returnedQty: returned, status: `${type}접수${returned < order.qty ? ' (일부)' : ''}` });
      const p = state.products.find((x) => x.id === order.productId);
      base = {
        companyCode: order.companyCode, channel: order.channel, productId: order.productId, productName: p?.groupId ? `${p.groupId} ${order.productName || p.name}`.slice(0, 200) : order.productName,
        orderNo: order.orderNo, receiver: order.receiver, mobile: order.mobile || order.phone, address: order.address, orderId: order.id, source: '주문상세',
        outDate: order.bizDate || '', // 택배사 보상 신고 기한(고객 수령 후 14일) 계산용
      };
    } else {
      if (!input.companyCode) throw new ApiError('validation', '상호를 선택해 주세요.');
      if (!String(input.productName || '').trim() && !input.productId) throw new ApiError('validation', '제품명을 입력해 주세요.');
      const p = input.productId ? state.products.find((x) => x.id === input.productId) : resolve(input.productName).product;
      base = {
        companyCode: input.companyCode, channel: (input.channel || '').trim(), productId: p?.id || '', productName: (input.productName || p?.groupId || '').trim(),
        orderNo: (input.orderNo || '').trim(), receiver: cleanPersonName(input.receiver), mobile: (input.mobile || '').trim(), address: (input.address || '').trim(), orderId: '', source: '직접 입력',
      };
    }
    const first = await reserveSequence('마지막반품교환번호', 1);
    const now = nowString();
    const row = {
      id: formatSeqId('R', first, 6), acceptDate: input.acceptDate || dateString(), type, qty, reasonCode: input.reasonCode || '', reason: (input.reason || '').trim(),
      arrivedDate: '', pickupDate: input.pickupDate || '', progress: (input.progress || '').trim(), disposition: '', handler: (input.handler || '').trim(), doneDate: '',
      status: '입고대기', asTeam: '', exchangeProductId: type === '교환' ? (input.exchangeProductId || base.productId || '') : '', exchangeQty: type === '교환' ? (Math.floor(Number(input.exchangeQty)) || qty) : 0,
      shippedAt: '', shipTxnId: '', receivedWarehouseId: '', condition: '', receiveTxnId: '', inspectionId: '', legacyKey: '', reasonEn, serialNo: String(input.serialNo || '').trim().slice(0, 100),
      ...base, createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
    };
    return (await table.append(SHEET.RMA, [row]))[0];
  });
  rememberHandler(saved.handler);
  if (state.rma) state.rma = [...state.rma, saved];
  notifyStateChange();
  await writeLog('반품교환', '반품교환', saved.id, `${saved.type} 접수 (${saved.source}): ${saved.productName} · ${codeName('RETURN_REASON', saved.reasonCode)}`);
  return saved;
}

async function saveRma(rma, labelOf, change) {
  const saved = await withLock(typeof labelOf === 'function' ? '내용 수정' : labelOf, async () => {
    const cur = await freshRow(SHEET.RMA, rma, '반품·교환 건');
    const patch = await change(cur);
    const next = { ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 };
    await table.writeRow(SHEET.RMA, cur._row, next);
    return next;
  });
  rememberHandler(saved.handler);
  if (state.rma) state.rma = state.rma.map((x) => (x.id === saved.id ? saved : x));
  if (saved.inspectionId) state.inspections = null;
  notifyStateChange();
  const label = typeof labelOf === 'function' ? labelOf() : labelOf;
  await writeLog('반품교환', '반품교환', saved.id, `${label} → ${saved.status}`);
  return saved;
}

const EDITABLE = ['acceptDate', 'type', 'channel', 'productName', 'orderNo', 'receiver', 'mobile', 'address', 'qty', 'reasonCode', 'reason', 'reasonEn', 'pickupDate', 'progress', 'disposition', 'handler', 'asTeam', 'serialNo'];
/** 리스트 칸 고치기 (처리진행·제품처리·처리자·회수접수일·AS팀 등). 재고는 바꾸지 않음 */
export async function updateRmaInfo(rma, raw) {
  // 불량 사유의 상세사유가 바뀌었고 영어 칸을 직접 고치지 않았으면 다시 번역 (잠금 밖에서)
  const code = raw.reasonCode ?? rma.reasonCode; const reason = String(raw.reason ?? rma.reason).trim();
  const enTouched = raw.reasonEn !== undefined && String(raw.reasonEn).trim() !== String(rma.reasonEn || '').trim();
  if (code === DEFECT_REASON && reason && !enTouched && (reason !== String(rma.reason).trim() || !rma.reasonEn)) raw = { ...raw, reasonEn: await translateKoToEn(reason) };
  let label = '내용 수정';
  return saveRma(rma, () => label, async (cur) => {
    const patch = {};
    EDITABLE.forEach((k) => { if (raw[k] !== undefined) patch[k] = k === 'qty' ? Math.max(1, Math.floor(Number(raw[k]) || 1)) : String(raw[k]).trim(); });
    if (patch.type && !RMA_TYPES.includes(patch.type)) throw new ApiError('validation', '구분이 올바르지 않습니다.');
    if (patch.qty && patch.qty !== cur.qty && (cur.receiveTxnId || cur.inspectionId)) throw new ApiError('validation', '이미 입고 처리한 건은 수량을 바꿀 수 없습니다.');
    if (patch.productName && patch.productName !== cur.productName && !cur.productId) patch.productId = resolve(patch.productName).product?.id || '';
    // 파손 사유를 다른 사유로 바꾸면 택배사 보상 보류가 풀림 → 확인을 받은 경우만, 이력에 남김
    if (patch.reasonCode && patch.reasonCode !== cur.reasonCode && compHold(cur)) {
      if (!raw.releaseHold) throw new ApiError('validation', '파손 사유를 바꾸면 택배사 보상 신청 전 보류(수리·폐기 금지)가 풀립니다. 정말 바꾸려면 확인 창에서 "사유 바꾸기"를 눌러 주세요.');
      label = `내용 수정 · 파손 사유 → ${codeName('RETURN_REASON', patch.reasonCode)} (보상 보류 풀림)`;
      patch.compMemo = [cur.compMemo, `${dateString()} 파손 사유를 바꿔 보류 풀림 (${who()})`].filter(Boolean).join(' / ').slice(0, 500);
    }
    return patch;
  });
}

/** 입고 처리: 정상이면 일반재고 +, 불량이면 검수 대기(재고 변화 없음). productId 가 없던 직접 입력 건은 여기서 제품을 정함 */
export function receiveRma(rma, { warehouseId, condition, symptom, arrivedDate, productId }) {
  if (!['입고대기', '보상신청'].includes(rma.status)) throw new ApiError('validation', '이미 입고 처리했거나 끝난 건입니다.');
  if (!warehouseId) throw new ApiError('validation', '입고할 창고를 선택해 주세요.');
  if (!['정상', '불량'].includes(condition)) throw new ApiError('validation', '정상 또는 불량을 선택해 주세요.');
  return saveRma(rma, '입고 처리', async (cur) => {
    const pid = productId || cur.productId;
    if (!pid) throw new ApiError('validation', '어떤 제품인지 모델코드를 정해 주세요.');
    const base = { arrivedDate: arrivedDate || dateString(), receivedWarehouseId: warehouseId, condition, productId: pid, status: cur.status === '보상신청' ? cur.status : '입고완료' };
    if (condition === '정상') {
      assertNotHeld(cur, '정상 입고'); // 파손 건: 택배사가 확인하기 전에 팔 수 있는 재고가 되지 않게 (불량 → 검수 대기는 됨)
      const res = await commitInLock([{
        type: cur.type === '교환' ? 'IN_EXCHANGE' : 'IN_RETURN', productId: pid, warehouseId, qty: cur.qty,
        companyCode: cur.companyCode, taskNo: cur.id, refNo: cur.orderNo, partner: cur.channel, memo: `${cur.type} 입고 (${codeName('RETURN_REASON', cur.reasonCode)})`,
      }], { memo: `${cur.type} 입고 ${cur.id}`, requestId: `rma-in:${cur.id}:v${cur.version}` }, { allowInactive: true });
      return { ...base, receiveTxnId: res.txnId, disposition: cur.disposition || `${state.warehouses.find((w) => w.id === warehouseId)?.name || ''} 재고로 입고` };
    }
    // 다시 누른 경우: 방금 만들다 만 검수 대기 건이 있으면 그대로 씀 (같은 물건이 검수 대기에 두 번 생기지 않게)
    const left = (await table.read(SHEET.INSPECTIONS)).filter((q) => q.sourceType === '반품교환' && q.sourceId === cur.id && q.status === '대기' && String(q.createdAt) >= String(cur.updatedAt || ''));
    if (left.length >= cur.qty) return { ...base, inspectionId: left.slice(0, cur.qty).map((x) => x.id).join(','), disposition: cur.disposition || '불량 → 검수 대기' };
    const first = await reserveSequence('마지막검수번호', cur.qty);
    const now = nowString();
    const rows = Array.from({ length: cur.qty }, (_, i) => ({
      id: formatSeqId('Q', first + i, 6), sourceType: '반품교환', sourceId: cur.id, productId: pid, assetId: '', warehouseId,
      symptom: symptom || codeName('RETURN_REASON', cur.reasonCode), status: '대기', result: '', resultTxnId: '', resultAssetId: '',
      inspectedAt: '', inspector: '', memo: '', createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
    }));
    const saved = await table.append(SHEET.INSPECTIONS, rows);
    return { ...base, inspectionId: saved.map((x) => x.id).join(','), disposition: cur.disposition || '불량 → 검수 대기' };
  });
}

/** 교환품 발송 (입고 전 선발송 가능) */
export function shipExchange(rma, { warehouseId, productId, qty, allowNegative = false }) {
  if (rma.type !== '교환') throw new ApiError('validation', '교환 건만 발송할 수 있습니다.');
  if (rma.shippedAt) throw new ApiError('validation', '이미 교환품을 보냈습니다.');
  if (['처리완료', '취소'].includes(rma.status)) throw new ApiError('validation', `${rma.status}된 건입니다.`);
  return saveRma(rma, '교환품 발송', async (cur) => {
    const pid = productId || cur.exchangeProductId || cur.productId;
    if (!pid) throw new ApiError('validation', '보낼 제품을 정해 주세요.');
    const n = Math.floor(Number(qty)) || cur.exchangeQty || cur.qty;
    const res = await commitInLock([{
      type: 'OUT_EXCHANGE', productId: pid, warehouseId, qty: -n, companyCode: cur.companyCode, taskNo: cur.id, refNo: cur.orderNo, partner: cur.channel, memo: `교환품 발송 ${cur.id}`,
    }], { memo: `교환품 발송 ${cur.id}` }, { allowNegative });
    const note = `${dateString().slice(5).replace('-', '/')} 교환출고${cur.arrivedDate ? '' : '(선발송)'}`;
    return { shippedAt: nowString(), shipTxnId: res.txnId, exchangeProductId: pid, exchangeQty: n, progress: cur.progress ? `${cur.progress} / ${note}` : note };
  });
}

/** 처리완료 */
export function completeRma(rma, { handler, doneDate, disposition }) {
  if (['처리완료', '취소'].includes(rma.status)) throw new ApiError('validation', `이미 ${rma.status}된 건입니다.`);
  return saveRma(rma, '처리완료', async (cur) => ({
    status: '처리완료', doneDate: doneDate || dateString(), handler: (handler || cur.handler || '').trim(), disposition: (disposition ?? cur.disposition) || '',
  }));
}

/** 보상: 신청 → 완료·반려·부분승인 */
export function setCompensation(rma, status, note) {
  if (!['보상신청', '보상완료', '보상반려', '보상부분승인'].includes(status)) throw new ApiError('validation', '보상 상태가 올바르지 않습니다.');
  return saveRma(rma, status, async (cur) => ({
    status, doneDate: status === '보상신청' ? cur.doneDate : dateString(),
    progress: note ? (cur.progress ? `${cur.progress} / ${note}` : note) : cur.progress,
  }));
}

/** 접수 취소 (물건이 오가기 전만) */
export function cancelRma(rma, reason) {
  if (rma.receiveTxnId || rma.inspectionId || rma.shipTxnId) throw new ApiError('validation', '입고나 발송을 한 건은 취소할 수 없습니다.');
  if (['처리완료', '취소'].includes(rma.status)) throw new ApiError('validation', `이미 ${rma.status}된 건입니다.`);
  return saveRma(rma, '접수 취소', async (cur) => {
    if (cur.orderId) {
      const order = await readOrderInLock(cur.orderId);
      const returned = Math.max(0, (order.returnedQty || 0) - cur.qty);
      await writeOrderInLock({ ...order, returnedQty: returned, status: returned ? order.status : '출고' });
    }
    return { status: '취소', doneDate: dateString(), progress: reason ? (cur.progress ? `${cur.progress} / 취소: ${reason}` : `취소: ${reason}`) : cur.progress };
  });
}

// ---------- 예전 리스트 가져오기 · 같은 양식으로 내보내기 ----------
const nz = (s) => String(s ?? '').replace(/\s/g, '');
const LIST_COLS = {
  no: '순번', y: '연', m: '월', d: '일', type: '반품/교환', channel: '주문마켓명', productName: '제품명', receiver: '수령인', mobile: '연락처', qty: '수량',
  reason: '사유', detail: '상세사유', arrived: '입고일', pickup: '회수접수일', progress: '처리진행', disposition: '제품처리', handler: '처리자', done: '처리날짜', status: '처리상태', asTeam: 'AS팀',
};
const hash = (s) => { let h = 5381; for (const ch of s) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0; return h.toString(36); };

/** 날짜 칸: '2024-11-19', '11/18입고', '8/28' → { date, note } (연도는 접수일 기준, 접수보다 크게 앞서면 다음 해) */
export function parseListDate(text, year, month) {
  const t = String(text ?? '').trim();
  if (!t) return { date: '', note: '' };
  let m = t.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (m) return { date: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, note: t.slice(m[0].length).replace(/^\s*\d{1,2}:\d{2}(:\d{2})?/, '').trim() };
  m = t.match(/^(\d{1,2})[/.](\d{1,2})/);
  if (m && year) {
    const mm = Number(m[1]); const dd = Number(m[2]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const y = month && mm < month - 6 ? year + 1 : year;
      const rest = t.slice(m[0].length).trim();
      return { date: `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`, note: rest ? t : '' };
    }
  }
  return { date: '', note: t };
}
const cleanOrderNo = (s) => String(s ?? '').trim().replace(/^[:\s]+/, '').replace(/^(\d+)\.0$/, '$1').trim();
const cleanMobile = (s) => { const t = String(s ?? '').trim().replace(/\.0$/, ''); return /^\d{9,10}$/.test(t) ? `0${t}` : t; };
const STATUS_ALIASES = { 처리완료: '처리완료', 완료: '처리완료', 입고완료: '입고완료', 입고대기: '입고대기', 보상완료: '보상완료', 보상신청: '보상신청', 보상반려: '보상반려', 보상부분승인: '보상부분승인', 취소: '취소' };

/** sheets = readTableFile 결과의 sheets. 상호는 시트 이름(류테크·다보인터내셔널·교성이엔티)에서 찾음 */
export function previewRmaImport(sheets) {
  const companies = (state.codes.COMPANY || []).slice().sort((a, b) => b.name.length - a.name.length);
  const reasons = state.codes.RETURN_REASON || [];
  const existing = new Set((state.rma || []).map((r) => r.legacyKey).filter(Boolean));
  const out = { rows: [], perSheet: [], skippedSheets: [], dupInFile: 0, already: 0 };
  const seen = new Set();
  sheets.forEach((sh) => {
    const hi = sh.rows.findIndex((r, i) => i < 6 && r.some((c) => nz(c) === '순번') && r.some((c) => nz(c) === '제품명'));
    if (hi < 0) { out.skippedSheets.push(sh.name); return; }
    const co = companies.find((c) => sh.name.includes(c.name));
    const head = sh.rows[hi].map(nz);
    const ix = Object.fromEntries(Object.entries(LIST_COLS).map(([k, h]) => [k, head.indexOf(nz(h))]));
    ix.orderNo = head.findIndex((h) => h.includes('주문번호'));
    const cell = (r, k) => (ix[k] >= 0 ? String(r[ix[k]] ?? '').trim() : '');
    const info = { name: sh.name, company: co?.code || '', total: 0, matched: 0, notes: 0 };
    sh.rows.slice(hi + 1).forEach((r) => {
      if (!cell(r, 'productName') && !cell(r, 'receiver') && !cell(r, 'type')) return;
      const year = Number(cell(r, 'y').replace(/\.0$/, '')) || 0; const month = Number(cell(r, 'm').replace(/\.0$/, '')) || 0; const day = Number(cell(r, 'd').replace(/\.0$/, '')) || 0;
      let acceptDate = year && month && day ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : '';
      const notes = [];
      const dateOf = (k, label) => { const v = parseListDate(cell(r, k), year, month); if (v.note) notes.push(`${label}: ${v.note}`); return v.date; };
      const arrivedDate = dateOf('arrived', '입고일'); const pickupDate = dateOf('pickup', '회수접수일'); const doneDate = dateOf('done', '처리날짜');
      // 연·월·일 중 일이 빠진 줄: 그 달 1일로, 연·월도 없으면 다른 날짜 칸으로 (원래 값은 메모에)
      if (!acceptDate) {
        if (year && month) { acceptDate = `${year}-${String(month).padStart(2, '0')}-01`; notes.push('접수일: 일자 없음 (1일로 넣음)'); }
        else if (pickupDate || arrivedDate || doneDate) { acceptDate = pickupDate || arrivedDate || doneDate; notes.push('접수일: 연월일 없음 (다른 날짜로 넣음)'); }
      }
      const qtyText = cell(r, 'qty'); const qty = Math.max(1, parseInt(qtyText, 10) || 1);
      if (qtyText && !/^\d+(\.0)?$/.test(qtyText)) notes.push(`수량: ${qtyText}`);
      const reasonText = cell(r, 'reason');
      const rc = reasons.find((x) => nz(x.name) === nz(reasonText));
      const typeText = cell(r, 'type');
      const type = RMA_TYPES.find((t) => t === typeText) || (typeText ? '기타' : '반품');
      if (typeText && type === '기타' && typeText !== '기타') notes.push(`구분: ${typeText}`);
      const statusText = nz(cell(r, 'status'));
      const status = STATUS_ALIASES[statusText] || (doneDate ? '처리완료' : '입고대기');
      const productName = cell(r, 'productName');
      const product = productName ? resolve(productName).product : null;
      const orderNo = cleanOrderNo(cell(r, 'orderNo'));
      const legacyKey = `L${hash([co?.code, cell(r, 'no'), acceptDate, orderNo, productName, cell(r, 'receiver'), typeText].join('|'))}`;
      info.total += 1; if (product) info.matched += 1; if (notes.length) info.notes += 1;
      if (seen.has(legacyKey)) { out.dupInFile += 1; return; }
      seen.add(legacyKey);
      if (existing.has(legacyKey)) { out.already += 1; return; }
      out.rows.push({
        companyCode: co?.code || '', acceptDate, type, channel: cell(r, 'channel'), productName, orderNo, receiver: cleanPersonName(cell(r, 'receiver')), mobile: cleanMobile(cell(r, 'mobile')),
        qty, reasonCode: rc ? rc.code : (reasonText ? 'RR99' : ''), reason: [rc || !reasonText ? '' : `[${reasonText}]`, cell(r, 'detail')].filter(Boolean).join(' '),
        arrivedDate, pickupDate, progress: [cell(r, 'progress'), ...notes].filter(Boolean).join(' / '), disposition: cell(r, 'disposition'),
        handler: cell(r, 'handler'), doneDate, status, asTeam: cell(r, 'asTeam'), productId: product?.id || '', orderId: '', address: '',
        exchangeProductId: '', exchangeQty: 0, shippedAt: '', shipTxnId: '', receivedWarehouseId: '', condition: '', receiveTxnId: '', inspectionId: '',
        source: `가져오기 (${sh.name})`, legacyKey,
      });
    });
    out.perSheet.push(info);
  });
  return out;
}

/** 가져오기 반영 (재고는 바꾸지 않음: 지난 기록) */
export async function applyRmaImport(preview) {
  const missing = preview.rows.filter((r) => !r.companyCode).length;
  if (missing) throw new ApiError('validation', `상호를 알 수 없는 줄이 ${missing}개 있습니다. 시트 이름에 상호명(류테크·다보·교성)이 들어 있어야 합니다.`);
  const count = await withLock('반품·교환 리스트 가져오기', async () => {
    const existing = new Set(await table.readColumn(SHEET.RMA, 'legacyKey'));
    const rows = preview.rows.filter((r) => !existing.has(r.legacyKey));
    if (!rows.length) return 0;
    const first = await reserveSequence('마지막반품교환번호', rows.length);
    const now = nowString();
    const full = rows.map((r, i) => ({ ...r, id: formatSeqId('R', first + i, 6), createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1 }));
    for (let i = 0; i < full.length; i += 400) await table.append(SHEET.RMA, full.slice(i, i + 400));
    return full.length;
  });
  state.rma = null;
  await loadRma(true);
  notifyStateChange();
  await writeLog('반품교환', '반품교환', '', `예전 리스트 가져오기 ${count}건`);
  return count;
}

/** 회사 리스트와 같은 양식(상호별 시트, 같은 열)으로 내보낼 표 */
export function exportRmaSheets(list) {
  const header = (co) => ['순번', '연', '월', '일', '반품/교환', '주문마켓명', '제품명', co === 'CO02' ? '공구ON 주문번호' : '카페24 주문번호', '수령인', '연락처', '수량', '사유', '상세사유', '입고일', '회수접수일', '처리진행', '제품처리', '처리자', '처리 날짜', '처리 상태', 'AS팀', '시리얼번호'];
  const groups = new Map();
  list.forEach((r) => { if (!groups.has(r.companyCode)) groups.set(r.companyCode, []); groups.get(r.companyCode).push(r); });
  return [...groups.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).map(([co, rows]) => ({
    name: codeName('COMPANY', co) || '상호 없음',
    header: header(co),
    rows: rows.slice().sort((a, b) => (a.acceptDate + a.id).localeCompare(b.acceptDate + b.id)).map((r, i) => {
      const [y, m, d] = (r.acceptDate || '').split('-');
      return [i + 1, y ? Number(y) : '', m ? Number(m) : '', d ? Number(d) : '', r.type, r.channel, r.productName, r.orderNo, r.receiver, r.mobile, r.qty,
        codeName('RETURN_REASON', r.reasonCode), r.reason, r.arrivedDate, r.pickupDate, r.progress, r.disposition, r.handler, r.doneDate, r.status, r.asTeam, r.serialNo || ''];
    }),
  }));
}

// ---------- 검수 ----------
export const INSPECTION_RESULTS = [
  ['정상', '정상 (일반재고로)'], ['REPAIR', '수리로 보내기 (진단·부품·수리 → 판매 등록)'], ['REFURB', '리퍼 → 자산'], ['MISSING_PART', '부품 빠짐 → 자산'], ['ETC', '기타 → 자산'], ['DISPOSED', '폐기'],
  ['택배사인계', '택배사에 넘김 (전액 보상 · 재고에 안 잡힘)'],
];
export const RENTAL_INSPECTION_RESULTS = [['정상', '정상 (다시 대여 가능)'], ['REPAIR', '수리로 보내기 (부품·수리 → 다시 대여)'], ['수리필요', '대여만 멈춤 (수리 기록 없이, 나중에 정함)'], ['폐기', '폐기']];

export async function resolveInspection(insp, { result, warehouseId, memo }) {
  if (insp.status !== '대기') throw new ApiError('validation', '이미 검수를 마친 건입니다.');
  const rental = insp.sourceType === '대여';
  const allowed = (rental ? RENTAL_INSPECTION_RESULTS : INSPECTION_RESULTS).map(([k]) => k);
  if (!allowed.includes(result)) throw new ApiError('validation', '판정을 선택해 주세요.');
  const saved = await withLock('검수', async () => {
    const cur = await freshRow(SHEET.INSPECTIONS, insp, '검수');
    const wh = warehouseId || cur.warehouseId;
    // 파손 건은 택배사 보상을 신청(또는 보상 안 함)한 뒤에만 "수리 진행" 말고 다른 판정 (정상 재고·리퍼 자산·폐기·인계)
    if (!rental && result !== 'REPAIR') {
      const rma = (await table.read(SHEET.RMA)).find((r) => r.id === cur.sourceId);
      const what = { 정상: '정상 판정 (재고 입고)', DISPOSED: '폐기', 택배사인계: '택배사에 인계' }[result] || `${INSPECTION_RESULTS.find(([k]) => k === result)?.[1] || result} 판정`;
      if (rma) assertNotHeld(rma, what);
    }
    const patch = { status: '완료', result, inspectedAt: nowString(), inspector: who(), memo: memo || '' };
    if (result === 'REPAIR') {
      // 수리 건을 만들고 연결. 대여 장비는 수리 동안 대여 중지(수리필요)
      const { createRepairInLock } = await import('./repairService.js');
      const rep = await createRepairInLock({ ...cur, warehouseId: wh }, memo);
      patch.repairId = rep.id;
      if (rental) {
        const { updateRentalItemInLock } = await import('./rentalService.js');
        await updateRentalItemInLock(cur.assetId, { condition: '수리필요' }, '검수', `검수 ${cur.id}: 수리 진행 ${rep.id}${memo ? ` · ${memo}` : ''}`);
        patch.resultAssetId = cur.assetId;
      }
    } else if (rental) {
      const { updateRentalItemInLock } = await import('./rentalService.js');
      await updateRentalItemInLock(cur.assetId, { condition: result === '정상' ? '정상' : result }, '검수', `검수 ${cur.id}: ${result}${memo ? ` · ${memo}` : ''}`);
      patch.resultAssetId = cur.assetId;
    } else if (result === '정상') {
      const rma = (await table.read(SHEET.RMA)).find((r) => r.id === cur.sourceId);
      const res = await commitInLock([{
        type: rma?.type === '교환' ? 'IN_EXCHANGE' : 'IN_RETURN', productId: cur.productId, warehouseId: wh, qty: 1,
        companyCode: rma?.companyCode || '', taskNo: cur.id, refNo: rma?.orderNo || '', memo: `검수 정상 ${cur.id}`,
      }], { memo: `검수 정상 ${cur.id}`, requestId: `insp:${cur.id}:v${cur.version}` }, { allowInactive: true });
      patch.resultTxnId = res.txnId;
    } else {
      const handover = result === '택배사인계';
      const { leftoverAssets } = await import('./repairService.js');
      const left = await leftoverAssets(cur.id, cur.updatedAt); // 다시 누른 경우: 방금 만든 자산을 그대로
      const [asset] = left.length ? left : await registerAssetsInLock({
        productId: cur.productId, warehouseId: wh, status: handover ? 'ETC' : result, qty: 1, source: 'INSPECTION', sourceRef: cur.id, identifier: `${cur.sourceId} 검수${handover ? ' 택배사 인계' : ''}`, reason: memo || cur.symptom,
      });
      if (result === 'DISPOSED' && asset.state !== '종료') await updateAssetInLock(asset.id, { state: '종료', closedAt: nowString(), closeReason: '폐기' }, '폐기 종료', memo);
      if (handover && asset.state !== '종료') await updateAssetInLock(asset.id, { state: '종료', closedAt: nowString(), closeReason: '택배사 인계' }, '택배사 인계', memo);
      patch.resultAssetId = asset.id;
    }
    const next = { ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 };
    await table.writeRow(SHEET.INSPECTIONS, cur._row, next);
    return next;
  });
  if (state.inspections) state.inspections = state.inspections.map((x) => (x.id === saved.id ? saved : x));
  state.rentalItems = rental ? null : state.rentalItems;
  if (saved.repairId) { state.repairs = null; state.repairParts = null; }
  notifyStateChange();
  await writeLog('검수', '검수', saved.id, `판정 ${saved.result}`);
  return saved;
}
