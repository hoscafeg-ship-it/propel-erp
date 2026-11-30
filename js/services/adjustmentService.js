// 재고조정 (설계안 6장): 실사 재고를 입력하면 장부와의 차이만큼 조정 거래를 만들고 조정기록을 남깁니다.
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { reserveSequence, writeLog, codeName } from './dbService.js';
import { commitInLock } from './transactionService.js';
import { nowString } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';

/**
 * counts: [{ productId, bookQty(화면에서 본 장부재고), countedQty }]
 * 확정 순간의 장부재고가 화면에서 본 값과 다르면(그 사이 입출고 발생) 처리하지 않고 알려 줍니다.
 */
export async function confirmCounts({ warehouseId, counts, reasonCode, reason, countedAt }) {
  if (!warehouseId) throw new ApiError('validation', '창고를 선택해 주세요.');
  if (!reasonCode) throw new ApiError('validation', '조정 사유를 선택해 주세요.');
  const rows = counts.filter((c) => c.countedQty !== '' && c.countedQty != null);
  if (!rows.length) throw new ApiError('validation', '실사 수량을 입력한 품목이 없습니다.');
  rows.forEach((c) => {
    if (!Number.isInteger(c.countedQty) || c.countedQty < 0) throw new ApiError('validation', '실사 수량은 0 이상의 정수여야 합니다.');
  });

  const result = await withLock('재고조정', async () => {
    const stock = await table.read(SHEET.STOCK);
    const book = (pid) => stock.find((s) => s.productId === pid && s.warehouseId === warehouseId)?.qty || 0;
    const changed = rows.filter((c) => book(c.productId) !== c.bookQty);
    if (changed.length) {
      const names = changed.map((c) => `${state.products.find((p) => p.id === c.productId)?.name || c.productId} (장부 ${c.bookQty} → ${book(c.productId)})`);
      const err = new ApiError('conflict', `실사 중에 장부재고가 바뀐 품목이 있습니다. 화면을 새로고침해 차이를 다시 확인한 뒤 확정해 주세요: ${names.join(', ')}`);
      err.changed = changed.map((c) => c.productId);
      throw err;
    }
    const first = await reserveSequence('마지막조정번호', rows.length);
    const now = nowString();
    const who = state.user?.email || '';
    const records = rows.map((c, i) => ({
      id: formatSeqId('J', first + i, 6), countedAt: countedAt || now, productId: c.productId, warehouseId,
      bookQty: c.bookQty, countedQty: c.countedQty, diff: c.countedQty - c.bookQty,
      reasonCode, reason: reason || '', manager: who, confirmedAt: now, txnId: '',
    }));
    const lines = records.filter((r) => r.diff !== 0).map((r) => ({
      type: r.diff > 0 ? 'ADJ_PLUS' : 'ADJ_MINUS', productId: r.productId, warehouseId, qty: r.diff,
      adjustmentId: r.id, memo: `${codeName('ADJ_REASON', reasonCode)}${reason ? `: ${reason}` : ''}`,
    }));
    let txnId = '';
    if (lines.length) {
      const res = await commitInLock(lines, { memo: `재고조정 ${codeName('ADJ_REASON', reasonCode)}` }, { allowInactive: true });
      txnId = res.txnId;
      records.forEach((r) => { if (r.diff !== 0) r.txnId = txnId; });
    }
    await table.append(SHEET.ADJUSTMENTS, records);
    return { records, txnId };
  });
  notifyStateChange();
  const changedCount = result.records.filter((r) => r.diff !== 0).length;
  await writeLog('재고조정', '재고조정기록', result.txnId, `실사 ${result.records.length}품목, 조정 ${changedCount}품목 (${codeName('ADJ_REASON', reasonCode)})`);
  return result;
}

export async function listAdjustments() {
  return (await table.read(SHEET.ADJUSTMENTS)).reverse();
}
