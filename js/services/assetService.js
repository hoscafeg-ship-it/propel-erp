// 자산관리 (설계안 6장): 리퍼·중고·전시·샘플 등 한 개씩 상태를 따로 관리하는 물건.
// 일반재고에서 넘어올 때는 전환 출고(CNV_TO_ASSET)로 일반재고를 1개 줄이고, 되돌릴 때는 복귀 입고(CNV_FROM_ASSET).
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { reserveSequence, writeLog, codeName } from './dbService.js';
import { commitInLock, cancelTxn, ledgerBetween, findTxn as findTxnLines } from './transactionService.js';
import { nowString, dateString } from '../utils/formatter.js';
import { recordOrdersOnly } from './orderService.js';
import { formatSeqId, timeId } from '../utils/idGenerator.js';

const who = () => state.user?.email || '';
const whName = (id) => state.warehouses.find((w) => w.id === id)?.name || id;

export async function loadAssets(force = false) {
  if (!state.assets || force) state.assets = await table.read(SHEET.ASSETS);
  return state.assets;
}

export async function assetHistory(assetId) {
  return (await table.read(SHEET.ASSET_HISTORY)).filter((h) => h.assetId === assetId).reverse();
}

export function historyRow(asset, event, from, to, reason) {
  return {
    id: timeId('H'), assetId: asset.id, event,
    fromStatus: from.status || '', toStatus: to.status || '', fromWarehouseId: from.warehouseId || '', toWarehouseId: to.warehouseId || '',
    reason: reason || '', by: who(), at: nowString(),
  };
}

/**
 * 자산 등록 (잠금 안에서 호출). source: 'CONVERT'(일반재고에서 전환) | 'PURCHASE'(외부 입고) | 'INSPECTION'(반품 검수에서 넘어옴)
 * qty 개수만큼 자산 행을 만듭니다 (1개 = 1행). CONVERT 만 일반재고를 줄입니다.
 */
export async function registerAssetsInLock({ productId, warehouseId, status, qty = 1, source, identifier, reason, sourceRef = '', allowNegative = false }) {
  if (!productId || !warehouseId) throw new ApiError('validation', '제품과 창고를 선택해 주세요.');
  if (!status) throw new ApiError('validation', '자산 상태를 선택해 주세요.');
  if (!Number.isInteger(qty) || qty < 1 || qty > 50) throw new ApiError('validation', '수량은 1~50 사이로 입력해 주세요.');
  const first = await reserveSequence('마지막자산번호', qty);
  const ids = Array.from({ length: qty }, (_, i) => formatSeqId('A', first + i, 6));
  let txnId = '';
  if (source === 'CONVERT') {
    const lines = ids.map((assetId) => ({ type: 'CNV_TO_ASSET', productId, warehouseId, qty: -1, assetId, memo: `자산 전환: ${codeName('ASSET_STATUS', status)}` }));
    txnId = (await commitInLock(lines, { memo: reason || '자산 전환' }, { allowNegative })).txnId;
  }
  const now = nowString();
  const sourceLabel = { CONVERT: '일반재고 전환', INSPECTION: '반품 검수', REPAIR: '수리', PURCHASE: '외부 입고', RENTAL: '대여 장비 전환' }[source] || '외부 입고';
  const rows = ids.map((id) => ({
    id, productId, status, warehouseId, identifier: identifier || '', source: sourceLabel,
    sourceTxnId: txnId || sourceRef, state: '보유', closedAt: '', closeReason: '', closeTxnId: '',
    createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
  }));
  const saved = await table.append(SHEET.ASSETS, rows);
  await table.append(SHEET.ASSET_HISTORY, saved.map((a) => historyRow(a, '등록', {}, a, reason)));
  if (state.assets) state.assets = [...state.assets, ...saved];
  return saved;
}

export async function registerAssets(opts) {
  const created = await withLock('자산 등록', () => registerAssetsInLock(opts));
  notifyStateChange();
  await writeLog('자산', '자산관리', created[0].id, `등록 ${created.length}개: ${state.products.find((p) => p.id === opts.productId)?.name} (${codeName('ASSET_STATUS', opts.status)})`);
  return created;
}

/** 자산 행을 최신으로 다시 읽어 바꾸고 이력을 남김 (잠금 안에서 호출, 버전 확인 없이 최신 값 기준) */
export async function updateAssetInLock(assetId, patch, event, reason) {
  const all = await table.read(SHEET.ASSETS);
  const cur = all.find((a) => a.id === assetId);
  if (!cur) throw new ApiError('validation', `자산 ${assetId}을(를) 찾을 수 없습니다.`);
  if (cur.state === '종료') throw new ApiError('validation', `자산 ${assetId}은(는) 이미 종료되었습니다.`);
  const next = { ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 };
  await table.writeRow(SHEET.ASSETS, cur._row, next);
  await table.append(SHEET.ASSET_HISTORY, [historyRow(cur, event, cur, next, reason)]);
  if (state.assets) state.assets = state.assets.map((a) => (a.id === next.id ? next : a));
  return next;
}

/** 이력만 남김 (대여·반납처럼 자산 값은 그대로일 때) */
export async function addAssetHistoryInLock(asset, event, reason) {
  await table.append(SHEET.ASSET_HISTORY, [historyRow(asset, event, asset, asset, reason)]);
}

/** 버전을 먼저 확인한 뒤(다른 사람이 먼저 바꿨으면 중단) 재고 거래 → 자산 행 → 이력 순으로 기록 */
async function updateAsset(asset, patch, event, reason, beforeWrite = null) {
  if (asset.state === '종료') throw new ApiError('validation', '종료된 자산은 변경할 수 없습니다.');
  const saved = await withLock('자산 변경', async () => {
    const cur = await table.readRow(SHEET.ASSETS, asset._row);
    if (!cur || cur.id !== asset.id || cur.version !== asset.version) {
      throw new ApiError('conflict', '다른 사용자가 먼저 이 자산을 변경했습니다. 새로고침한 뒤 다시 시도해 주세요.');
    }
    const extra = beforeWrite ? await beforeWrite() : {};
    const next = { ...asset, ...patch, ...extra, updatedAt: nowString(), updatedBy: who(), version: asset.version + 1, _row: asset._row };
    await table.writeRow(SHEET.ASSETS, asset._row, next);
    await table.append(SHEET.ASSET_HISTORY, [historyRow(asset, event, asset, next, reason)]);
    return next;
  });
  state.assets = (state.assets || []).map((a) => (a.id === saved.id ? saved : a));
  notifyStateChange();
  await writeLog('자산', '자산관리', asset.id, `${event}${reason ? `: ${reason}` : ''}`);
  return saved;
}

export function changeStatus(asset, status, reason) {
  if (status === asset.status) throw new ApiError('validation', '지금과 같은 상태입니다.');
  return updateAsset(asset, { status }, `상태변경 ${codeName('ASSET_STATUS', asset.status)} → ${codeName('ASSET_STATUS', status)}`, reason);
}

export function moveAsset(asset, warehouseId, reason) {
  if (warehouseId === asset.warehouseId) throw new ApiError('validation', '지금과 같은 창고입니다.');
  return updateAsset(asset, { warehouseId }, `이동 ${whName(asset.warehouseId)} → ${whName(warehouseId)}`, reason);
}

/** 판매·폐기 등으로 종료 (일반재고에는 영향 없음) */
export function closeAsset(asset, closeReason, reason) {
  if (!closeReason) throw new ApiError('validation', '종료 구분을 선택해 주세요.');
  const patch = { state: '종료', closedAt: nowString(), closeReason };
  if (closeReason === '폐기') patch.status = 'DISPOSED';
  return updateAsset(asset, patch, `종료(${closeReason})`, reason);
}

/**
 * 자산 판매 출고: 중고·전시·리퍼 등은 일반재고를 거치지 않고 자산에서 바로 판매 (새제품 재고와 섞이지 않게)
 * 자산은 "종료(판매)", 주문 상세에는 "[중고] 제품명 (A000001)"처럼 재고와 상관없는 줄로 기록 → 주문 상세에서 찾고 반품 접수 가능
 */
export async function sellAsset(asset, { companyCode = '', channel = '', orderNo = '', receiver = '', mobile = '', address = '', price = '', bizDate = dateString(), reason = '' } = {}) {
  if (asset.state !== '보유') throw new ApiError('validation', '이미 종료된 자산입니다.');
  if (!companyCode) throw new ApiError('validation', '판매한 상호를 골라 주세요.');
  const label = codeName('ASSET_STATUS', asset.status);
  const p = state.products.find((x) => x.id === asset.productId);
  const memo = [price ? `판매가 ${price}` : '', reason].filter(Boolean).join(' · ');
  const orders = await recordOrdersOnly({
    companyCode, bizDate, status: `${label} 판매`,
    items: [{ qty: 1, refNo: orderNo, partner: channel || `${label} 판매`, memo: [memo, `자산 ${asset.id}`].filter(Boolean).join(' · '),
      order: { channel: channel || `${label} 판매`, orderNo, productName: `[${label}] ${p?.name || asset.productId} (${asset.id})`, receiver, mobile, address } }],
  });
  await updateAsset(asset, { state: '종료', closedAt: nowString(), closeReason: '판매' }, `판매 출고 (${label})`,
    [orderNo && `주문 ${orderNo}`, receiver, memo, `주문상세 ${orders[0]?.id || ''}`].filter(Boolean).join(' · '));
  return orders[0];
}

/** 새제품으로 판정된 자산만 일반재고로 복귀 입고하고 자산 종료 (중고·전시·리퍼 등은 새제품 재고와 섞이지 않게 막음) */
export function returnToStock(asset, reason) {
  if (asset.status !== 'NEW') {
    throw new ApiError('validation', `"${codeName('ASSET_STATUS', asset.status)}" 상태는 일반재고(새제품)로 복귀할 수 없습니다. 점검해서 새제품으로 판정했다면 먼저 상태를 "새제품"으로 바꾸고, 그대로 팔 때는 "판매 출고"를 쓰세요.`);
  }
  return updateAsset(asset, { state: '종료', closedAt: nowString(), closeReason: '일반재고 복귀' }, '일반재고 복귀', reason, async () => {
    const res = await commitInLock([{
      type: 'CNV_FROM_ASSET', productId: asset.productId, warehouseId: asset.warehouseId, qty: 1, assetId: asset.id, memo: reason || '자산에서 복귀',
    }], { memo: '자산 복귀' }, { allowInactive: true });
    return { closeTxnId: res.txnId };
  });
}

/** 복귀를 되돌릴 원장 거래 찾기: 자산 행의 closeTxnId, 없으면 원장에서 이 자산의 복귀 줄 */
async function returnTxnOf(asset) {
  if (asset.closeTxnId) return asset.closeTxnId;
  const from = (asset.closedAt || asset.updatedAt || '').slice(0, 10) || dateString();
  const lines = await ledgerBetween(from, dateString());
  const l = lines.filter((x) => x.assetId === asset.id && x.type === 'CNV_FROM_ASSET' && x.cancelled !== 'Y').pop();
  return l?.txnId || '';
}

/**
 * 일반재고 복귀 취소: 복귀 입고를 취소 거래로 되돌려 일반재고에서 1개 빼고, 자산은 원래 상태(중고·리퍼 등)로 다시 "보유"
 * (예전에 중고를 일반재고로 잘못 복귀시킨 것 바로잡기)
 */
export async function undoReturn(asset, reason, { allowNegative = false } = {}) {
  if (asset.state !== '종료' || asset.closeReason !== '일반재고 복귀') throw new ApiError('validation', '일반재고로 복귀한 자산만 복귀 취소할 수 있습니다.');
  if (!String(reason || '').trim()) throw new ApiError('validation', '취소 사유를 입력해 주세요.');
  const txnId = await returnTxnOf(asset);
  if (!txnId) throw new ApiError('validation', '이 자산의 복귀 거래를 찾지 못했습니다. 거래 내역에서 확인해 주세요.');
  let saved = null;
  const res = await cancelTxn(txnId, `복귀 취소(${asset.id}): ${reason}`, {
    allowNegative, assetReturn: true,
    afterInLock: async (r, target) => {
      if (!target.some((l) => l.assetId === asset.id)) throw new ApiError('validation', '복귀 거래와 자산이 맞지 않습니다.');
      const all = await table.read(SHEET.ASSETS);
      const cur = all.find((a) => a.id === asset.id);
      if (!cur || cur.state !== '종료' || cur.closeReason !== '일반재고 복귀') throw new ApiError('conflict', '다른 사용자가 먼저 이 자산을 변경했습니다. 새로고침한 뒤 다시 시도해 주세요.');
      saved = { ...cur, state: '보유', closedAt: '', closeReason: '', closeTxnId: '', updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 };
      await table.writeRow(SHEET.ASSETS, cur._row, saved);
      await table.append(SHEET.ASSET_HISTORY, [historyRow(cur, `일반재고 복귀 취소 (취소 거래 ${r.txnId})`, cur, saved, reason)]);
    },
  });
  if (saved) state.assets = (state.assets || []).map((a) => (a.id === saved.id ? saved : a));
  notifyStateChange();
  await writeLog('자산', '자산관리', asset.id, `일반재고 복귀 취소 → ${res.txnId}: ${reason}`);
  return { ...res, asset: saved };
}

/**
 * 자산 등록 취소 (보유 중인 자산만): 잘못 등록한 자산을 없던 일로.
 * 일반재고에서 전환해 온 자산이면 전환 출고 줄을 취소 거래로 되돌려 일반재고에 1개 다시 더함.
 * 외부 입고·반품 검수·수리로 들어온 자산은 재고 거래 없이 자산만 "종료(등록 취소)".
 */
export async function cancelRegistration(asset, reason) {
  if (asset.state !== '보유') throw new ApiError('validation', '보유 중인 자산만 등록 취소할 수 있습니다.');
  if (!String(reason || '').trim()) throw new ApiError('validation', '취소 사유를 입력해 주세요.');
  const converted = asset.source === '일반재고 전환' && asset.sourceTxnId;
  const reopen = async (cxlTxnId = '') => {
    const all = await table.read(SHEET.ASSETS);
    const cur = all.find((a) => a.id === asset.id);
    if (!cur || cur.state !== '보유' || cur.version !== asset.version) throw new ApiError('conflict', '다른 사용자가 먼저 이 자산을 변경했습니다. 새로고침한 뒤 다시 시도해 주세요.');
    const next = { ...cur, state: '종료', closedAt: nowString(), closeReason: '등록 취소', closeTxnId: cxlTxnId, updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 };
    await table.writeRow(SHEET.ASSETS, cur._row, next);
    await table.append(SHEET.ASSET_HISTORY, [historyRow(cur, `등록 취소${cxlTxnId ? ` (일반재고로 되돌림, 취소 거래 ${cxlTxnId})` : ''}`, cur, next, reason)]);
    return next;
  };
  let saved = null; let txnId = '';
  if (converted) {
    const lines = await findTxnLines(asset.sourceTxnId);
    const line = lines.find((l) => l.assetId === asset.id && l.type === 'CNV_TO_ASSET');
    if (!line) throw new ApiError('validation', `전환 거래 ${asset.sourceTxnId}에서 이 자산 줄을 찾지 못했습니다.`);
    if (line.cancelled === 'Y') throw new ApiError('validation', '전환 거래가 이미 취소돼 있습니다.');
    if (line.warehouseId !== asset.warehouseId) throw new ApiError('validation', `전환할 때 창고(${whName(line.warehouseId)})와 지금 창고(${whName(asset.warehouseId)})가 다릅니다. 먼저 자산을 ${whName(line.warehouseId)}(으)로 이동한 뒤 등록 취소해 주세요.`);
    const res = await cancelTxn(asset.sourceTxnId, `자산 등록 취소(${asset.id}): ${reason}`, {
      lines: [line.line], assetConvert: true,
      afterInLock: async (r) => { saved = await reopen(r.txnId); },
    });
    txnId = res.txnId;
  } else {
    saved = await withLock('자산 등록 취소', () => reopen(''));
  }
  state.assets = (state.assets || []).map((a) => (a.id === saved.id ? saved : a));
  notifyStateChange();
  await writeLog('자산', '자산관리', asset.id, `등록 취소${txnId ? ` → ${txnId}` : ''}: ${reason}`);
  return { asset: saved, txnId };
}
