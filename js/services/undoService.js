// 되돌리기: 반품 입고 · 교환품 발송 · 검수 판정 · 수리 완료 · 판매 처리를 잘못 눌렀을 때 "없던 일로"
// 재고 거래(원장)는 지우지 않고 취소 거래를 새로 만들고, 반품·검수·수리·자산 기록도 같은 잠금 안에서 함께 되돌립니다.
// (입출고 내역에서 이런 거래만 따로 취소하면 기록이 어긋나므로 그쪽은 막아 두고 여기로 안내합니다)
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { writeLog } from './dbService.js';
import { cancelTxn } from './transactionService.js';
import { updateAssetInLock, historyRow } from './assetService.js';
import { logRows, updateRentalItemInLock } from './rentalService.js';
import { codeName } from './dbService.js';
import { nowString } from '../utils/formatter.js';

const who = () => state.user?.email || '';
const need = (reason) => { if (!String(reason || '').trim()) throw new ApiError('validation', '되돌리는 이유를 적어 주세요.'); };
const note = (old, add) => (old ? `${old} / ${add}` : add).slice(0, 300);
const bump = (cur, patch) => ({ ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: cur.version + 1 });

async function fresh(sheet, id, label) {
  const cur = (await table.read(sheet)).find((x) => x.id === id);
  if (!cur) throw new ApiError('validation', `${label} ${id}을(를) 찾을 수 없습니다.`);
  return cur;
}
/**
 * 재고 거래가 있으면 그 취소와 함께(같은 잠금 안에서), 없으면 잠금만 걸고 기록을 고침.
 * check = 잠금을 잡은 뒤, 재고를 건드리기 전에 부르는 확인 (다른 사람이 그사이 바꿨는지) — 실패하면 아무것도 안 바뀜
 */
async function withTxn(txnId, label, reason, allowNegative, fn, check = null) {
  if (txnId) {
    let out = null;
    await cancelTxn(txnId, `${label}: ${reason}`, { linked: true, allowNegative, beforeInLock: check, afterInLock: async (res) => { out = await fn(res.txnId); } });
    return out;
  }
  return withLock(label, async () => { if (check) await check(); return fn(''); });
}
const changed = (what) => new ApiError('conflict', `다른 사용자가 먼저 이 ${what}을(를) 바꿨습니다. 아무것도 바꾸지 않았습니다. 새로고침한 뒤 다시 해 주세요.`);
const done = async (kind, sheet, id, msg) => {
  state.rma = null; state.inspections = null; state.repairs = null; state.repairParts = null; state.assets = null;
  notifyStateChange();
  await writeLog(kind, sheet, id, msg);
};
/** 판정·판매로 생긴 자산을 닫음 (팔렸거나 옮겨졌으면 되돌릴 수 없음) */
async function closeResultAssets(ids, reason, label) {
  const assets = await table.read(SHEET.ASSETS);
  for (const id of ids) {
    const a = assets.find((x) => x.id === id);
    if (!a) continue;
    if (a.state === '종료' && ['폐기', '택배사 인계'].includes(a.closeReason)) { // 이미 종료된 폐기·인계 자산 → "취소"로 표시 (유령 자산이 남지 않게)
      const next = { ...a, closeReason: `${label} (${a.closeReason}였음)`, updatedAt: nowString(), updatedBy: who(), version: (a.version || 0) + 1 };
      await table.writeRow(SHEET.ASSETS, a._row, next);
      await table.append(SHEET.ASSET_HISTORY, [historyRow(a, label, a, next, reason)]);
      if (state.assets) state.assets = state.assets.map((x) => (x.id === next.id ? next : x));
      continue;
    }
    if (a.state !== '보유') throw new ApiError('validation', `자산 ${id}이(가) 이미 ${a.closeReason || '처리'}되어 되돌릴 수 없습니다. 자산 화면에서 먼저 되돌려 주세요.`);
    await updateAssetInLock(id, { state: '종료', closedAt: nowString(), closeReason: label }, label, reason);
  }
}

/** 반품·교환 입고 되돌리기 → 다시 입고 대기 (정상 입고면 재고도 빠짐, 불량이면 검수 대기 건을 지움) */
export async function undoReceive(rma, reason, { allowNegative = false } = {}) {
  need(reason);
  const cur0 = await fresh(SHEET.RMA, rma.id, '반품·교환 건');
  if (!cur0.arrivedDate) throw new ApiError('validation', '아직 입고하지 않은 건입니다.');
  if (['처리완료', '취소'].includes(cur0.status)) throw new ApiError('validation', `${cur0.status}된 건은 되돌릴 수 없습니다.`);
  const qIds = String(cur0.inspectionId || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (qIds.length) {
    const qs = (await table.read(SHEET.INSPECTIONS)).filter((q) => qIds.includes(q.id));
    const judged = qs.filter((q) => q.status === '완료');
    if (judged.length) throw new ApiError('validation', `검수 판정(${judged.map((q) => q.id).join(', ')})을 먼저 되돌려 주세요.`);
  }
  const saved = await withTxn(cur0.receiveTxnId, `입고 되돌리기 ${rma.id}`, reason, allowNegative, async () => {
    const cur = await fresh(SHEET.RMA, rma.id, '반품·교환 건');
    if (qIds.length) {
      const qs = (await table.read(SHEET.INSPECTIONS)).filter((q) => qIds.includes(q.id));
      for (const q of qs) await table.writeRow(SHEET.INSPECTIONS, q._row, bump(q, { status: '취소', memo: note(q.memo, `입고 되돌림: ${reason}`) }));
    }
    const next = bump(cur, {
      status: cur.status === '보상신청' ? '보상신청' : '입고대기', arrivedDate: '', receivedWarehouseId: '', condition: '', receiveTxnId: '', inspectionId: '',
      disposition: '', progress: note(cur.progress, `입고 되돌림: ${reason}`),
    });
    await table.writeRow(SHEET.RMA, cur._row, next);
    return next;
  }, async () => {
    const cur = await fresh(SHEET.RMA, rma.id, '반품·교환 건');
    if (cur.version !== cur0.version) throw changed('반품·교환 건');
    // 그사이 다른 사람이 검수 판정을 했으면 멈춤 (판정 재고·자산이 남은 채 입고만 되돌아가지 않게)
    if (qIds.length && (await table.read(SHEET.INSPECTIONS)).some((q) => qIds.includes(q.id) && q.status === '완료')) throw new ApiError('conflict', '그사이 다른 사용자가 검수 판정을 했습니다. 판정을 먼저 되돌려 주세요. 아무것도 바꾸지 않았습니다.');
  });
  await done('반품교환', '반품교환', rma.id, `입고 되돌리기: ${reason}`);
  return saved;
}

/** 교환품 발송 되돌리기 → 보낸 재고가 다시 들어오고 발송 전으로 */
export async function undoShipExchange(rma, reason, { allowNegative = false } = {}) {
  need(reason);
  const cur0 = await fresh(SHEET.RMA, rma.id, '반품·교환 건');
  if (!cur0.shipTxnId) throw new ApiError('validation', '교환품을 보내지 않은 건입니다.');
  if (['처리완료', '취소'].includes(cur0.status)) throw new ApiError('validation', `${cur0.status}된 건은 되돌릴 수 없습니다.`);
  const saved = await withTxn(cur0.shipTxnId, `교환품 발송 되돌리기 ${rma.id}`, reason, allowNegative, async () => {
    const cur = await fresh(SHEET.RMA, rma.id, '반품·교환 건');
    const next = bump(cur, { shippedAt: '', shipTxnId: '', progress: note(cur.progress, `교환품 발송 되돌림: ${reason}`) });
    await table.writeRow(SHEET.RMA, cur._row, next);
    return next;
  });
  await done('반품교환', '반품교환', rma.id, `교환품 발송 되돌리기: ${reason}`);
  return saved;
}

/** 검수 판정 되돌리기 → 다시 검수 대기 (정상: 재고 빠짐 / 수리: 손대지 않은 수리 건 취소 / 리퍼 등: 자산 닫음) */
export async function undoInspection(insp, reason, { allowNegative = false } = {}) {
  need(reason);
  const q0 = await fresh(SHEET.INSPECTIONS, insp.id, '검수');
  if (q0.status !== '완료') throw new ApiError('validation', '판정을 마친 검수만 되돌릴 수 있습니다.');
  if (q0.sourceType === '대여') throw new ApiError('validation', '대여 장비 검수는 대여 화면에서 장비 상태를 바로 바꿔 주세요.');
  let repair = null;
  if (q0.result === 'REPAIR') {
    repair = await fresh(SHEET.REPAIRS, q0.repairId, '수리 건');
    const parts = (await table.read(SHEET.REPAIR_PARTS)).filter((p) => p.repairId === repair.id && p.state !== '취소');
    if (repair.status !== '진행' || parts.length) throw new ApiError('validation', `수리 ${repair.id}가 이미 진행됐습니다 (부품·수리 완료). 수리 화면에서 먼저 정리해 주세요.`);
  }
  const saved = await withTxn(q0.result === '정상' ? q0.resultTxnId : '', `검수 판정 되돌리기 ${insp.id}`, reason, allowNegative, async () => {
    const q = await fresh(SHEET.INSPECTIONS, insp.id, '검수');
    if (repair) { const r = await fresh(SHEET.REPAIRS, repair.id, '수리 건'); await table.writeRow(SHEET.REPAIRS, r._row, bump(r, { status: '취소', memo: note(r.memo, `검수 판정 되돌림: ${reason}`) })); }
    if (q.resultAssetId && q.result !== '정상') await closeResultAssets(String(q.resultAssetId).split(','), reason, '판정 취소');
    const next = bump(q, { status: '대기', result: '', resultTxnId: '', resultAssetId: '', repairId: '', inspectedAt: '', inspector: '', memo: note(q.memo, `판정(${q0.result}) 되돌림: ${reason}`) });
    await table.writeRow(SHEET.INSPECTIONS, q._row, next);
    return next;
  }, async () => {
    const q = await fresh(SHEET.INSPECTIONS, insp.id, '검수');
    if (q.version !== q0.version) throw changed('검수');
    if (repair) { // 그사이 수리대에서 진행(부품·수리 완료)했으면 멈춤
      const r = await fresh(SHEET.REPAIRS, repair.id, '수리 건');
      const parts = (await table.read(SHEET.REPAIR_PARTS)).filter((p) => p.repairId === r.id && p.state !== '취소');
      if (r.status !== '진행' || r.version !== repair.version || parts.length) throw new ApiError('conflict', `그사이 수리 ${r.id}가 진행됐습니다 (진단·부품·수리 완료). 아무것도 바꾸지 않았습니다. 수리 화면에서 먼저 정리해 주세요.`);
    }
  });
  await done('검수', '검수', insp.id, `판정 ${q0.result} 되돌리기: ${reason}`);
  return saved;
}

/** 수리 완료 되돌리기 → 다시 수리 진행 (재고에서 쓴 부품은 재고로 돌아감) */
export async function undoRepairComplete(repair, reason, { allowNegative = false } = {}) {
  need(reason);
  const r0 = await fresh(SHEET.REPAIRS, repair.id, '수리 건');
  if (r0.status !== '수리완료') throw new ApiError('validation', '수리 완료 상태(판매 등록 대기)인 건만 되돌릴 수 있습니다.');
  const parts0 = (await table.read(SHEET.REPAIR_PARTS)).filter((p) => p.repairId === r0.id && p.state === '사용' && p.useTxnId);
  const useTxn = parts0[0]?.useTxnId || '';
  const saved = await withTxn(useTxn, `수리 완료 되돌리기 ${repair.id}`, reason, allowNegative, async () => {
    const r = await fresh(SHEET.REPAIRS, repair.id, '수리 건');
    const parts = (await table.read(SHEET.REPAIR_PARTS)).filter((p) => p.repairId === r.id && p.state === '사용' && p.useTxnId === useTxn && useTxn);
    for (const p of parts) await table.writeRow(SHEET.REPAIR_PARTS, p._row, bump(p, { state: '재고', useTxnId: '' }));
    // 공임은 남겨 둠 (다시 수리 완료할 때 그대로 채워짐 → 보상 청구·손실 계산에서 빠지지 않게)
    const next = bump(r, { status: '진행', repairedDate: '', partsCost: 0, memo: note(r.memo, `수리 완료 되돌림: ${reason}`) });
    await table.writeRow(SHEET.REPAIRS, r._row, next);
    return next;
  }, async () => { const r = await fresh(SHEET.REPAIRS, repair.id, '수리 건'); if (r.version !== r0.version) throw changed('수리 건'); });
  await done('수리', '수리', repair.id, `수리 완료 되돌리기: ${reason}`);
  return saved;
}

/** 판매 처리(또는 수리 불가) 되돌리기 → 판매 등록 대기(또는 수리 진행)로. 정상 재고는 빠지고 리퍼 등 자산은 닫힘 */
export async function undoRepairFinish(repair, reason, { allowNegative = false } = {}) {
  need(reason);
  const r0 = await fresh(SHEET.REPAIRS, repair.id, '수리 건');
  if (!['완료', '수리불가'].includes(r0.status)) throw new ApiError('validation', '판매 처리나 수리 불가로 끝난 건만 되돌릴 수 있습니다.');
  if (r0.sourceType === '대여') throw new ApiError('validation', '대여 장비 수리 결과는 대여 화면에서 장비 상태를 바로 바꿔 주세요.');
  const saved = await withTxn(r0.result === '정상' ? r0.resultTxnId : '', `판매 처리 되돌리기 ${repair.id}`, reason, allowNegative, async () => {
    const r = await fresh(SHEET.REPAIRS, repair.id, '수리 건');
    if (r.resultAssetId && r.result !== '정상') await closeResultAssets(String(r.resultAssetId).split(','), reason, r.status === '수리불가' ? '수리 불가 취소' : '판매 등록 취소');
    // 수리 불가 때 함께 뺀 부품 줄(발주 전·재고 사용 예정)을 원래 상태로
    if (r.status === '수리불가') {
      const gone = (await table.read(SHEET.REPAIR_PARTS)).filter((p) => p.repairId === r.id && p.state === '취소' && /수리 불가로 취소/.test(p.memo || ''));
      for (const p of gone) {
        const was = (String(p.memo).match(/수리 불가로 취소 \(원래: ([^)]+)\)/) || [])[1] || '발주필요';
        await table.writeRow(SHEET.REPAIR_PARTS, p._row, bump(p, { state: was, memo: note(String(p.memo).replace(/\s*\/?\s*수리 불가로 취소( \(원래: [^)]+\))?/, ''), '수리 불가 되돌림으로 다시 살림') }));
      }
    }
    const next = bump(r, { status: r.repairedDate ? '수리완료' : '진행', result: '', doneDate: '', resultTxnId: '', resultAssetId: '', memo: note(r.memo, `${r0.status === '수리불가' ? '수리 불가' : '판매 등록'}(${r0.result}) 되돌림: ${reason}`) });
    await table.writeRow(SHEET.REPAIRS, r._row, next);
    return next;
  }, async () => { const r = await fresh(SHEET.REPAIRS, repair.id, '수리 건'); if (r.version !== r0.version) throw changed('수리 건'); });
  await done('수리', '수리', repair.id, `판매 처리 되돌리기: ${reason}`);
  return saved;
}

// ---------- 대여 · 판매 · 처리완료 ----------

/** 대여 시작 취소 (장비·고객을 잘못 골라 등록했을 때) → 장비는 다시 대여 가능 */
export async function undoStartRental(rental, reason) {
  need(reason);
  const saved = await withLock('대여 취소', async () => {
    const cur = await fresh(SHEET.RENTALS, rental.id, '대여 건');
    if (cur.status !== '대여중') throw new ApiError('validation', '대여 중인 건만 취소할 수 있습니다. 이미 반납했다면 "반납 되돌리기"를 쓰세요.');
    const next = bump(cur, { status: '취소', memo: note(cur.memo, `대여 취소: ${reason}`) });
    await table.writeRow(SHEET.RENTALS, cur._row, next);
    await table.append(SHEET.RENTAL_ITEM_LOG, logRows(cur.itemCode, '대여 취소', [['', cur.id, '취소']], reason));
    return next;
  });
  state.rentals = null; state.rentalItems = null;
  await done('대여', '대여', rental.id, `대여 취소: ${reason}`);
  return saved;
}

/** 반납 확인 되돌리기 → 다시 대여 중 (이상 반납으로 생긴 검수 대기 건은 지움) */
export async function undoReturnRental(rental, reason) {
  need(reason);
  const saved = await withLock('반납 되돌리기', async () => {
    const cur = await fresh(SHEET.RENTALS, rental.id, '대여 건');
    if (cur.status !== '반납완료') throw new ApiError('validation', '반납 처리한 건만 되돌릴 수 있습니다.');
    const item = (await table.read(SHEET.RENTAL_ITEMS)).find((x) => x.code === cur.itemCode);
    if (item && (item.active === 'N' || item.closeAssetId)) throw new ApiError('validation', `장비 ${cur.itemCode}은(는) 이미 자산으로 돌렸거나 사용하지 않습니다. 그쪽을 먼저 되돌려 주세요.`);
    const later = (await table.read(SHEET.RENTALS)).find((x) => x.itemCode === cur.itemCode && x.id !== cur.id && x.status === '대여중');
    if (later) throw new ApiError('validation', `이 장비는 그 뒤 다시 대여됐습니다 (${later.id}). 그 대여부터 정리해 주세요.`);
    if (cur.inspectionId) {
      const q = await fresh(SHEET.INSPECTIONS, cur.inspectionId, '검수');
      if (q.status === '완료') throw new ApiError('validation', `반납 검수(${q.id})를 이미 판정했습니다. 대여 화면에서 장비 상태를 먼저 맞춰 주세요.`);
      if (q.status === '대기') await table.writeRow(SHEET.INSPECTIONS, q._row, bump(q, { status: '취소', memo: note(q.memo, `반납 되돌림: ${reason}`) }));
    }
    const next = bump(cur, { status: '대여중', returnedDate: '', returnCondition: '', inspectionId: '', memo: note(cur.memo, `반납 되돌림: ${reason}`) });
    await table.writeRow(SHEET.RENTALS, cur._row, next);
    await table.append(SHEET.RENTAL_ITEM_LOG, logRows(cur.itemCode, '반납 되돌림', [['', '반납완료', '대여중']], reason));
    return next;
  });
  state.rentals = null; state.rentalItems = null;
  await done('대여', '대여', rental.id, `반납 되돌리기: ${reason}`);
  return saved;
}

/** 리퍼·중고·전시 판매 취소 (잘못 판매 처리, 발송 전 주문 취소) → 자산 다시 보유, 판매 주문 상세는 "판매 취소" */
export async function undoAssetSale(asset, reason) {
  need(reason);
  const saved = await withLock('판매 취소', async () => {
    const cur = await fresh(SHEET.ASSETS, asset.id, '자산');
    if (cur.state !== '종료' || cur.closeReason !== '판매') throw new ApiError('validation', '판매로 끝난 자산만 판매 취소할 수 있습니다.');
    const hist = (await table.read(SHEET.ASSET_HISTORY)).filter((h) => h.assetId === cur.id && /판매 출고/.test(h.event)).pop();
    const orderId = String(hist?.reason || '').match(/주문상세 (O\d+)/)?.[1];
    if (orderId) {
      const o = (await table.read(SHEET.ORDERS)).find((x) => x.id === orderId);
      if (o && (o.returnedQty || 0) > 0) throw new ApiError('validation', `이 판매(${orderId})에 반품·교환이 접수돼 있습니다. 반품으로 처리해 주세요.`);
      if (o) await table.writeRow(SHEET.ORDERS, o._row, { ...o, status: `${String(o.status || '').replace(/ 취소$/, '')} 취소`, updatedAt: nowString(), updatedBy: who(), version: (o.version || 0) + 1 });
    }
    const next = bump(cur, { state: '보유', closedAt: '', closeReason: '', closeTxnId: '' });
    await table.writeRow(SHEET.ASSETS, cur._row, next);
    await table.append(SHEET.ASSET_HISTORY, [historyRow(cur, `판매 취소${orderId ? ` (주문상세 ${orderId})` : ''}`, cur, next, reason)]);
    return next;
  });
  await done('자산', '자산관리', asset.id, `판매 취소: ${reason}`);
  return saved;
}

/** 반품·교환 "처리완료" 되돌리기 → 다시 진행 중 (입고했으면 입고완료, 아니면 입고대기) */
export async function undoCompleteRma(rma, reason) {
  need(reason);
  const saved = await withLock('처리 완료 되돌리기', async () => {
    const cur = await fresh(SHEET.RMA, rma.id, '반품·교환 건');
    if (cur.status !== '처리완료') throw new ApiError('validation', '처리완료된 건만 되돌릴 수 있습니다.');
    const next = bump(cur, { status: cur.arrivedDate ? '입고완료' : '입고대기', doneDate: '', progress: note(cur.progress, `처리완료 되돌림: ${reason}`) });
    await table.writeRow(SHEET.RMA, cur._row, next);
    return next;
  });
  await done('반품교환', '반품교환', rma.id, `처리 완료 되돌리기: ${reason}`);
  return saved;
}

/** 일반 재고에서 꺼내 만든 대여 장비 되돌리기 → 재고 +1, 장비는 사용 안 함 (한 번도 대여하지 않았을 때만) */
export async function undoRentalFromStock(item, reason, { allowNegative = false } = {}) {
  need(reason);
  const cur0 = (await table.read(SHEET.RENTAL_ITEMS)).find((x) => x.code === item.code);
  if (!cur0?.stockTxnId) throw new ApiError('validation', '일반 재고에서 꺼내 만든 장비가 아닙니다.');
  if (cur0.active === 'N') throw new ApiError('validation', '이미 사용하지 않는 장비입니다.');
  const used = (await table.read(SHEET.RENTALS)).some((x) => x.itemCode === item.code && x.status !== '취소');
  if (used) throw new ApiError('validation', '이미 대여한 적이 있는 장비입니다. 재고로 되돌리지 말고 "중고 자산으로 돌리기"를 쓰세요.');
  const saved = await withTxn(cur0.stockTxnId, `대여 장비 전환 되돌리기 ${item.code}`, reason, allowNegative, async () =>
    updateRentalItemInLock(item.code, { active: 'N', stockTxnId: '' }, '재고로 되돌림', `일반 재고로 되돌림 (${cur0.stockTxnId}): ${reason}`));
  state.rentalItems = null;
  await done('대여', '대여장비', item.code, `일반 재고로 되돌리기: ${reason}`);
  return saved;
}

/** 대여 장비 → 자산 전환 되돌리기 → 자산 닫고 장비 다시 사용 (자산이 그대로 보유 중일 때만) */
export async function undoRentalToAsset(item, reason) {
  need(reason);
  const saved = await withLock('자산 전환 되돌리기', async () => {
    const cur = (await table.read(SHEET.RENTAL_ITEMS)).find((x) => x.code === item.code);
    if (!cur?.closeAssetId) throw new ApiError('validation', '자산으로 돌린 장비가 아닙니다.');
    await closeResultAssets([cur.closeAssetId], reason, '전환 취소');
    return updateRentalItemInLock(item.code, { active: 'Y', closeAssetId: '' }, '자산 전환 되돌림', `자산 ${cur.closeAssetId} 닫음: ${reason}`);
  });
  state.rentalItems = null;
  await done('대여', '대여장비', item.code, `자산 전환 되돌리기: ${reason}`);
  return saved;
}

/**
 * 물건 하나의 "마지막 처리"를 되돌리는 방법 (물건 카드용). 없으면 null
 * 되돌릴 수 있는 후보 중 가장 최근에 바뀐 기록(수정 시각)을 고름
 */
export function lastUndo(u) {
  const c = [];
  const add = (at, label, run) => c.push({ at: String(at || ''), label, run });
  if (u.kind === '대여') {
    const rs = [...u.rentals].filter((x) => x.status !== '취소').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const last = rs[rs.length - 1];
    const retired = u.item?.closeAssetId || u.item?.active === 'N'; // 자산으로 돌렸거나 사용 안 하는 장비는 대여 쪽 되돌리기 없음
    if (retired) { /* 아래 자산 쪽만 */ } else if (last?.status === '대여중') add(last.updatedAt, `대여 취소 (${last.id} · 잘못 등록했을 때)`, (why) => undoStartRental(last, why));
    if (!retired && last?.status === '반납완료') {
      const q = last.inspectionId && u.insps.find((x) => x.id === last.inspectionId);
      if (!q || q.status === '대기') add(last.updatedAt, `반납 되돌리기 (${last.id} → 대여 중)`, (why) => undoReturnRental(last, why));
    }
    const it = u.item;
    const asset = it?.closeAssetId && u.assets.find((a) => a.id === it.closeAssetId);
    if (asset?.state === '종료' && asset.closeReason === '판매') add(asset.updatedAt, `판매 취소 (${asset.id} → 다시 보유)`, (why) => undoAssetSale(asset, why));
    else if (asset?.state === '보유') add(it.updatedAt, `자산 전환 되돌리기 (${asset.id} 닫고 다시 대여 장비로)`, (why) => undoRentalToAsset(it, why));
    if (it?.stockTxnId && it.active !== 'N' && !u.rentals.some((x) => x.status !== '취소')) add(it.updatedAt, '일반 재고로 되돌리기 (잘못 꺼냈을 때)', (why, o) => undoRentalFromStock(it, why, o));
    return c.map((x, i) => ({ ...x, i })).sort((a, b) => b.at.localeCompare(a.at) || b.i - a.i)[0] || null; // 같은 시각이면 나중에 넣은(뒤 단계) 것
  }
  u.assets.filter((a) => a.state === '종료' && a.closeReason === '판매').forEach((a) => add(a.updatedAt, `판매 취소 (${a.id} → 다시 보유)`, (why) => undoAssetSale(a, why)));
  const r = u.rma;
  if (r && r.status === '처리완료') add(r.updatedAt, '처리 완료 되돌리기 (→ 다시 진행 중)', (why) => undoCompleteRma(r, why));
  const repair = [...u.repairs].reverse().find((s) => s.status !== '취소');
  const repairLocked = repair && repair.status === '진행' && (state.repairParts || []).some((p) => p.repairId === repair.id && p.state !== '취소');
  if (repair && ['완료', '수리불가'].includes(repair.status)) add(repair.updatedAt, `${repair.status === '수리불가' ? '수리 불가' : '판매 등록'} 되돌리기 (${repair.id} → ${repair.repairedDate ? '판매 등록 대기' : '수리 진행'})`, (why, o) => undoRepairFinish(repair, why, o));
  else if (repair && repair.status === '수리완료') add(repair.updatedAt, `수리 완료 되돌리기 (${repair.id} → 수리 진행)`, (why, o) => undoRepairComplete(repair, why, o));
  else if (!repairLocked) {
    const judged = [...u.insps].reverse().find((q) => q.status === '완료');
    if (judged) add(judged.updatedAt, `검수 판정 되돌리기 (${judged.id} → 검수 대기)`, (why, o) => undoInspection(judged, why, o));
  }
  if (r && !['처리완료', '취소'].includes(r.status)) {
    if (r.arrivedDate && !u.insps.some((q) => q.status === '완료')) add(r.updatedAt, '입고 되돌리기 (→ 회수·입고 대기)', (why, o) => undoReceive(r, why, o));
    else if (r.shipTxnId && !r.arrivedDate) add(r.updatedAt, '교환품 발송 되돌리기', (why, o) => undoShipExchange(r, why, o));
  }
  // 판매·처리완료처럼 나중 단계가 있으면 그게 먼저 (같은 시각이면 넣은 순서: 판매 > 처리완료 > 수리 > 검수 > 입고)
  return c.map((x, i) => ({ ...x, i })).sort((a, b) => b.at.localeCompare(a.at) || a.i - b.i)[0] || null;
}
