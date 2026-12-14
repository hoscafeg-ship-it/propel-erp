// 수리: 반품 불량·파손·기타(검수에서 "수리 진행" 판정)와 대여 장비 고장을 고쳐서 다시 파는 과정.
//   진단(부품 필요/필요 없음) → [수리 대기: 부품 발주 → 부품 도착] → 수리 진행 → 수리 완료 → 판매 등록(새상품·리퍼·중고·전시)
//   언제든 "수리 불가"로 부품용·폐기·택배사 인계
//   파손 건은 택배사 보상을 신청(또는 보상 안 함)한 뒤에만 수리 완료·수리 불가 처리 (compensationService)
// 단계는 상태 열(진행·수리완료·완료·수리불가)과 부품 줄 상태로 정합니다(stageOf).
// 재고: 수리 중인 물건은 재고에 없습니다(불량 입고는 재고에 넣지 않음). 판매 등록 때 정상 → 일반재고 입고,
//   리퍼 → 자산(리퍼), 폐기·부품용 → 자산 기록. 부품 중 "재고 사용" 줄은 수리 완료 때 그 부품 제품을 재고에서 출고.
//   "발주" 부품은 이 수리 전용이라 재고에 넣지 않고 기록만 합니다.
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { reserveSequence, writeLog } from './dbService.js';
import { commitInLock } from './transactionService.js';
import { registerAssetsInLock, updateAssetInLock } from './assetService.js';
import { nowString, dateString } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';
import { compHold, assertNotHeld } from './compensationService.js';

const who = () => state.user?.email || '';
export const OPEN = ['진행', '수리완료'];
export const STAGES = ['진단', '부품 발주', '부품 도착', '수리 완료', '판매 등록'];
export const PART_STATES = { NEED: '발주필요', ORDERED: '발주', ARRIVED: '도착', STOCK: '재고', USED: '사용', CANCELLED: '취소' };
/** 판매 등록(수리 완료 뒤) */
export const SALE_RESULTS = [['정상', '새상품으로 판매 (일반재고 입고)'], ['REFURB', '리퍼로 판매 (자산 · 리퍼)'], ['USED', '중고로 판매 (자산 · 중고)'], ['DISPLAY', '전시로 판매 (자산 · 전시)']];
export const RENTAL_SALE_RESULTS = [['대여가능', '다시 대여 (장비 상태 정상)']];
/** 수리 불가 (어느 단계에서나) */
export const GIVEUP_RESULTS = [['부품용', '부품용으로 보관 (자산관리 기타)'], ['폐기', '폐기'], ['택배사인계', '택배사에 넘김 (전액 보상 · 재고에 안 잡힘)']];
export const resultLabel = (r) => ({ 정상: '새상품 재고', REFURB: '리퍼', USED: '중고', DISPLAY: '전시', 대여가능: '대여 복귀', 부품용: '부품용', 폐기: '폐기', 택배사인계: '택배사 인계' }[r] || r || '');
/** 파손 반품에서 온 수리인데 아직 택배사 보상을 신청하지 않음 → 수리 완료·폐기 보류 */
export const repairHold = (r) => r?.sourceType === '반품교환' && compHold((state.rma || []).find((x) => x.id === r.sourceId));

export async function loadRepairs(force = false) {
  if (!state.repairs || !state.repairParts || force) {
    const [repairs, parts] = await table.readMany([SHEET.REPAIRS, SHEET.REPAIR_PARTS]);
    state.repairs = repairs; state.repairParts = parts;
  }
  return state.repairs;
}
export const partsOf = (repairId) => (state.repairParts || []).filter((p) => p.repairId === repairId && p.state !== PART_STATES.CANCELLED);
const isLate = (p) => p.state === PART_STATES.ORDERED && p.eta && p.eta < dateString();

/**
 * 지금 단계: { key: 0~4(STAGES 위치) | 'done' | 'giveup', label, late: 늦은 부품 수, wait: 수리 대기(부품·진단)인지, arrived: 도착한 부품 수 }
 *   0 진단(부품 필요한지) · 1 수리 대기 · 부품 발주 필요 · 2 수리 대기 · 부품 도착 대기 · 3 수리 진행 · 4 판매 등록 대기
 */
export function stageOf(r, parts = partsOf(r.id)) {
  if (r.status === '완료') return { key: 'done', label: `완료 · ${resultLabel(r.result)}`, late: 0 };
  if (r.status === '수리불가') return { key: 'giveup', label: `수리 불가 · ${resultLabel(r.result)}`, late: 0 };
  if (r.status === '수리완료') return { key: 4, label: '판매 등록 대기', late: 0 };
  const late = parts.filter(isLate).length;
  const arrived = parts.filter((p) => p.state === PART_STATES.ARRIVED).length;
  if (!r.diagnosis && !parts.length && !r.partsNeed) return { key: 0, label: '진단 · 부품이 필요한지 정하기', late, wait: true };
  if (r.partsNeed === 'Y' && !parts.length) return { key: 1, label: '수리 대기 · 필요한 부품 적기', late, wait: true };
  if (parts.some((p) => p.state === PART_STATES.NEED)) return { key: 1, label: '수리 대기 · 부품 발주 필요', late, wait: true };
  const ordered = parts.filter((p) => p.state === PART_STATES.ORDERED);
  if (ordered.length) {
    const eta = ordered.map((p) => p.eta).filter(Boolean).sort().pop();
    return { key: 2, label: late ? `수리 대기 · 부품 도착 지연 ${late}` : `수리 대기 · 부품 도착 기다림${eta ? ` (예정 ${eta.slice(5).replace('-', '/')})` : ''}`, late, wait: true };
  }
  return { key: 3, label: arrived ? '수리 진행 · 부품 도착' : '수리 진행', late, arrived };
}
export const repairDays = (r) => Math.max(0, Math.floor((Date.now() - new Date(`${r.acceptDate || r.createdAt.slice(0, 10)}T00:00:00`).getTime()) / 864e5));

/** 대시보드용 요약 */
export async function repairSummary() {
  await loadRepairs();
  const open = state.repairs.filter((r) => OPEN.includes(r.status));
  const stages = open.map((r) => stageOf(r));
  return { open: open.length, late: stages.filter((s) => s.late).length, sale: stages.filter((s) => s.key === 4).length, needOrder: stages.filter((s) => s.key === 1).length };
}

/** 엑셀 내보내기: 시트 1 수리 목록, 시트 2 부품 내역 */
export function repairWorkbook(list) {
  const pname = (pid) => state.products.find((p) => p.id === pid);
  const wh = (id) => state.warehouses.find((w) => w.id === id)?.name || id || '';
  const rows = list.map((r) => {
    const ps = partsOf(r.id);
    return [r.id, r.acceptDate, r.sourceType, r.sourceId, r.sourceType === '대여' ? r.itemCode : pname(r.productId)?.groupId || '', r.sourceType === '대여' ? '' : pname(r.productId)?.name || '',
      wh(r.warehouseId), r.symptom, r.diagnosis, stageOf(r, ps).label, ps.map((p) => `${p.name}×${p.qty}(${p.state})`).join(', '),
      ps.reduce((a, p) => a + (p.unitCost || 0) * (p.qty || 0), 0), r.repairer, r.content, r.repairedDate, resultLabel(r.result), r.doneDate, repairDays(r),
      (state.rma || []).find((x) => x.id === r.sourceId)?.serialNo || ''];
  });
  const parts = list.flatMap((r) => (state.repairParts || []).filter((p) => p.repairId === r.id).map((p) => [r.id, p.name, pname(p.productId)?.groupId || '', p.qty, p.procure === '재고' ? '재고 사용' : '발주', p.state, p.orderDate, p.supplier, p.eta, p.arrivedDate, p.unitCost, (p.unitCost || 0) * (p.qty || 0), p.memo]));
  return [
    { name: '수리 목록', header: ['수리ID', '접수일', '원천', '원천번호', '모델·장비', '제품명', '창고', '증상', '진단', '단계', '부품', '부품비', '수리자', '수리 내용', '수리 완료일', '판매처리', '완료일', '경과일', '시리얼번호'], rows },
    { name: '부품 내역', header: ['수리ID', '부품', '모델코드', '수량', '조달', '상태', '발주일', '발주처', '도착 예정일', '도착일', '단가', '금액', '메모'], rows: parts },
  ];
}

async function freshRow(sheet, row, label) {
  const cur = await table.readRow(sheet, row._row);
  if (!cur || cur.id !== row.id || cur.version !== row.version) throw new ApiError('conflict', `다른 사용자가 먼저 이 ${label}을(를) 바꿨습니다. 새로고침한 뒤 다시 확인해 주세요.`);
  return cur;
}
const bump = (cur, patch) => ({ ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: (cur.version || 0) + 1 });

/** 반품교환 행의 "제품처리" 칸에 수리 진행을 적음 (반품/교환 리스트에서 보이게). 잠금 안에서 호출 */
async function noteRmaInLock(rmaId, text) {
  if (!rmaId) return;
  const rows = await table.read(SHEET.RMA);
  const cur = rows.find((x) => x.id === rmaId);
  if (!cur) return;
  await table.writeRow(SHEET.RMA, cur._row, bump(cur, { disposition: text }));
  state.rma = null; // 다음에 다시 읽음
}

/**
 * 검수 판정 "수리 진행"에서 부름 (검수 잠금 안). insp = 검수 행. 반환: 수리 행
 */
/** 기준 창고 (대여 장비 수리처럼 창고가 없는 건의 재고 부품을 여기서 꺼냄) */
const baseWh = () => state.warehouses.find((w) => w.isBase === 'Y' && w.active !== 'N')?.id || state.warehouses.find((w) => w.active !== 'N')?.id || '';
/**
 * 네트워크가 끊겨 다시 눌렀을 때 같은 일을 두 번 하지 않게: 이 행의 지금 버전으로 정해지는 요청 번호
 * (거래는 같은 요청 번호면 한 번만 기록됨), 그리고 지난번에 만들다 만 자산 찾기
 */
export const retryId = (kind, row) => `${kind}:${row.id}:v${row.version}`;
export async function leftoverAssets(sourceRef, since) {
  return (await table.read(SHEET.ASSETS)).filter((a) => a.sourceTxnId === sourceRef && String(a.createdAt) >= String(since || '') && !/취소/.test(a.closeReason || ''));
}

export async function createRepairInLock(insp, memo = '') {
  // 다시 누른 경우: 이 검수에서 방금 만들다 만 수리 건이 있으면 그대로 씀
  const left = (await table.read(SHEET.REPAIRS)).find((s) => s.inspectionId === insp.id && s.status !== '취소' && String(s.createdAt) >= String(insp.updatedAt || ''));
  if (left) return left;
  const [n] = [await reserveSequence('마지막수리번호', 1)];
  const now = nowString();
  const rental = insp.sourceType === '대여';
  const [row] = await table.append(SHEET.REPAIRS, [{
    id: formatSeqId('S', n, 6), sourceType: insp.sourceType, sourceId: insp.sourceId, inspectionId: insp.id,
    productId: insp.productId || '', itemCode: rental ? insp.assetId : '', warehouseId: insp.warehouseId || baseWh(),
    symptom: insp.symptom || '', diagnosis: '', status: '진행', acceptDate: dateString(),
    repairer: '', content: '', repairedDate: '', partsCost: 0, result: '', resultTxnId: '', resultAssetId: '', doneDate: '',
    memo, createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
  }]);
  if (!rental) await noteRmaInLock(insp.sourceId, `불량 → 수리 ${row.id} 진행 중`);
  state.repairs = null;
  return row;
}

async function saveRepair(r, label, fn) {
  const saved = await withLock(label, async () => {
    const cur = await freshRow(SHEET.REPAIRS, r, '수리 건');
    if (!OPEN.includes(cur.status)) throw new ApiError('validation', `이미 ${cur.status === '완료' ? '끝난' : '수리 불가로 처리한'} 수리 건입니다.`);
    const patch = await fn(cur);
    const next = bump(cur, patch);
    await table.writeRow(SHEET.REPAIRS, cur._row, next);
    return next;
  });
  state.repairs = (state.repairs || []).map((x) => (x.id === saved.id ? saved : x));
  notifyStateChange();
  await writeLog('수리', '수리', saved.id, label);
  return saved;
}

/** 진단(원인·확인 내용) 저장. partsNeed: 'Y' 부품 필요 → 수리 대기 / 'N' 필요 없음 → 바로 수리 진행 / undefined 그대로 */
export function saveDiagnosis(r, diagnosis, { partsNeed } = {}) {
  return saveRepair(r, '진단 저장', async (cur) => {
    if (partsNeed !== undefined && !['Y', 'N', ''].includes(partsNeed)) throw new ApiError('validation', '부품이 필요한지 골라 주세요.');
    const text = String(diagnosis ?? cur.diagnosis ?? '').trim().slice(0, 500);
    if (partsNeed === 'N' && !text) throw new ApiError('validation', '부품 없이 고칠 수 있으면 원인(진단)을 한 줄 적어 주세요.');
    return { diagnosis: text, ...(partsNeed !== undefined ? { partsNeed } : {}) };
  });
}

/** 부품 추가. procure '발주'면 발주필요 상태로, '재고'면 수리 완료 때 그 부품 제품을 재고에서 출고 */
export async function addPart(r, { name, productId = '', qty = 1, procure = '발주', unitCost = 0, memo = '' }) {
  if (!OPEN.includes(r.status) || r.status === '수리완료') throw new ApiError('validation', '수리를 마친 건에는 부품을 더할 수 없습니다.');
  const nm = String(name || '').trim() || state.products.find((p) => p.id === productId)?.name || '';
  if (!nm) throw new ApiError('validation', '부품 이름이나 모델코드를 입력해 주세요.');
  const q = Math.floor(Number(qty));
  if (!(q > 0)) throw new ApiError('validation', '부품 수량은 1 이상이어야 합니다.');
  if (!['발주', '재고'].includes(procure)) throw new ApiError('validation', '조달 방법을 선택해 주세요.');
  if (procure === '재고' && !productId) throw new ApiError('validation', '재고에서 쓸 부품은 제품마스터의 모델코드로 골라 주세요.');
  const cost = Math.max(0, Math.floor(Number(String(unitCost).replace(/,/g, '')) || 0));
  const saved = await withLock('수리 부품 추가', async () => {
    const cur = await freshRow(SHEET.REPAIRS, r, '수리 건');
    if (cur.status !== '진행') throw new ApiError('validation', '수리를 마친 건에는 부품을 더할 수 없습니다.');
    const n = await reserveSequence('마지막수리부품번호', 1);
    const now = nowString();
    const [row] = await table.append(SHEET.REPAIR_PARTS, [{
      id: formatSeqId('SP', n, 6), repairId: cur.id, name: nm.slice(0, 100), productId, qty: q, procure,
      state: procure === '재고' ? PART_STATES.STOCK : PART_STATES.NEED, orderDate: '', supplier: '', eta: '', arrivedDate: '',
      unitCost: cost, useTxnId: '', memo: String(memo || '').slice(0, 200), createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
    }]);
    return row;
  });
  state.repairParts = [...(state.repairParts || []), saved];
  notifyStateChange();
  await writeLog('수리', '수리부품', saved.id, `${r.id} 부품 추가 ${saved.name} ×${saved.qty} (${procure})`);
  return saved;
}

/**
 * 부품 줄 바꾸기. action: 'order' { orderDate, supplier, eta } / 'arrive' { arrivedDate } / 'cancel'
 * 여러 줄을 한 번에(같은 발주처로 함께 주문 등): parts 배열
 */
export async function updateParts(r, parts, action, data = {}) {
  if (!parts.length) throw new ApiError('validation', '부품 줄을 골라 주세요.');
  const today = dateString();
  const saved = await withLock('수리 부품', async () => {
    const rep = await freshRow(SHEET.REPAIRS, r, '수리 건');
    if (rep.status !== '진행') throw new ApiError('validation', '수리를 마친 건의 부품은 바꿀 수 없습니다.');
    const out = [];
    for (const p of parts) {
      const cur = await freshRow(SHEET.REPAIR_PARTS, p, '부품 줄');
      let patch;
      if (action === 'order') {
        if (cur.state !== PART_STATES.NEED) throw new ApiError('validation', `${cur.name}: 발주가 필요한 줄이 아닙니다.`);
        patch = { state: PART_STATES.ORDERED, orderDate: data.orderDate || today, supplier: String(data.supplier || '').trim().slice(0, 100), eta: data.eta || '' };
      } else if (action === 'arrive') {
        if (cur.state !== PART_STATES.ORDERED) throw new ApiError('validation', `${cur.name}: 발주한 줄만 도착 처리할 수 있습니다.`);
        patch = { state: PART_STATES.ARRIVED, arrivedDate: data.arrivedDate || today };
      } else if (action === 'cancel') {
        if (![PART_STATES.NEED, PART_STATES.ORDERED, PART_STATES.STOCK].includes(cur.state)) throw new ApiError('validation', `${cur.name}: 도착했거나 사용한 부품은 뺄 수 없습니다.`);
        patch = { state: PART_STATES.CANCELLED, memo: [cur.memo, data.reason ? `취소: ${data.reason}` : '취소'].filter(Boolean).join(' / ').slice(0, 200) };
      } else if (action === 'cost') { // 단가 넣기·고치기 (보상 청구 금액에 쓰임)
        if (cur.state === PART_STATES.CANCELLED) throw new ApiError('validation', `${cur.name}: 뺀 줄입니다.`);
        const c = Number(String(data.unitCost ?? '').replace(/[,\s원]/g, ''));
        if (!Number.isFinite(c) || c < 0) throw new ApiError('validation', '단가를 숫자로 넣어 주세요.');
        patch = { unitCost: Math.round(c) };
      } else throw new ApiError('validation', '알 수 없는 부품 처리입니다.');
      const next = bump(cur, patch);
      await table.writeRow(SHEET.REPAIR_PARTS, cur._row, next);
      out.push(next);
    }
    return out;
  });
  const byId = new Map(saved.map((x) => [x.id, x]));
  state.repairParts = state.repairParts.map((x) => byId.get(x.id) || x);
  notifyStateChange();
  await writeLog('수리', '수리부품', r.id, `부품 ${action === 'order' ? '발주' : action === 'arrive' ? '도착' : '취소'}: ${saved.map((x) => x.name).join(', ')}`.slice(0, 1000));
  return saved;
}

/**
 * 수리 완료: 발주한 부품이 모두 도착해야 함. "재고 사용" 부품은 이때 재고에서 출고(OUT_ETC, 업무번호 = 수리ID)
 */
export async function completeRepair(r, { repairer, content, repairedDate, laborCost = 0, allowNegative = false }) {
  if (!String(content || '').trim()) throw new ApiError('validation', '수리 내용을 적어 주세요 (무엇을 고쳤는지).');
  const labor = Math.max(0, Math.floor(Number(String(laborCost ?? '').replace(/[,\s원]/g, '')) || 0));
  const saved = await withLock('수리 완료', async () => {
    const cur = await freshRow(SHEET.REPAIRS, r, '수리 건');
    if (cur.status !== '진행') throw new ApiError('validation', '이미 수리를 마친 건입니다.');
    if (cur.sourceType === '반품교환') { const rma = (await table.read(SHEET.RMA)).find((x) => x.id === cur.sourceId); if (rma) assertNotHeld(rma, '수리 완료'); }
    const all = (await table.read(SHEET.REPAIR_PARTS)).filter((p) => p.repairId === cur.id && p.state !== PART_STATES.CANCELLED);
    const waiting = all.filter((p) => [PART_STATES.NEED, PART_STATES.ORDERED].includes(p.state));
    if (waiting.length) throw new ApiError('validation', `아직 도착하지 않은 부품이 있습니다: ${waiting.map((p) => `${p.name}(${p.state})`).join(', ')}. 도착 처리하거나, 쓰지 않으면 줄을 빼 주세요.`);
    const stock = all.filter((p) => p.state === PART_STATES.STOCK);
    let txnId = '';
    if (stock.length) {
      const wh = cur.warehouseId || baseWh(); // 예전에 창고 없이 만든 대여 장비 수리 건
      const res = await commitInLock(stock.map((p) => ({
        type: 'OUT_ETC', productId: p.productId, warehouseId: wh, qty: -p.qty, taskNo: cur.id, memo: `수리 부품 사용 ${cur.id}`,
      })), { memo: `수리 부품 사용 ${cur.id}`, requestId: retryId('repair-done', cur) }, { allowNegative, allowInactive: true });
      txnId = res.txnId;
      for (const p of stock) await table.writeRow(SHEET.REPAIR_PARTS, p._row, bump(p, { state: PART_STATES.USED, useTxnId: txnId }));
    }
    const cost = all.reduce((a, p) => a + (p.unitCost || 0) * (p.qty || 0), 0);
    const next = bump(cur, { status: '수리완료', repairer: String(repairer || '').trim() || who(), content: String(content).trim().slice(0, 500), repairedDate: repairedDate || dateString(), partsCost: cost, laborCost: labor });
    await table.writeRow(SHEET.REPAIRS, cur._row, next);
    return { next, txnId };
  });
  state.repairs = (state.repairs || []).map((x) => (x.id === saved.next.id ? saved.next : x));
  state.repairParts = null; await loadRepairs();
  notifyStateChange();
  await writeLog('수리', '수리', saved.next.id, `수리 완료${saved.txnId ? ` (부품 재고 사용 ${saved.txnId})` : ''}`);
  return saved.next;
}

/**
 * 판매 등록(수리 완료 뒤) 또는 수리 불가(어느 단계에서나).
 * result: 정상 → 일반재고 입고 / REFURB → 자산 리퍼 / 대여가능 → 대여 장비 상태 정상 / 부품용 → 자산 기타 / 폐기 → 자산 기록 후 종료(대여는 장비 폐기)
 */
export async function finishRepair(r, { result, warehouseId, memo = '' }) {
  const rental = r.sourceType === '대여';
  const sale = (rental ? RENTAL_SALE_RESULTS : SALE_RESULTS).map(([k]) => k);
  const giveup = GIVEUP_RESULTS.map(([k]) => k);
  if (![...sale, ...giveup].includes(result)) throw new ApiError('validation', '처리 방법을 선택해 주세요.');
  if (rental && ['부품용', '택배사인계'].includes(result)) throw new ApiError('validation', '대여 장비는 폐기로 처리해 주세요.');
  const saved = await withLock(giveup.includes(result) ? '수리 불가' : '판매 등록', async () => {
    const cur = await freshRow(SHEET.REPAIRS, r, '수리 건');
    if (!OPEN.includes(cur.status)) throw new ApiError('validation', '이미 끝난 수리 건입니다.');
    if (sale.includes(result) && cur.status !== '수리완료') throw new ApiError('validation', '수리 완료를 먼저 기록해 주세요.');
    let rmaRow = null;
    if (!rental && cur.sourceType === '반품교환') rmaRow = (await table.read(SHEET.RMA)).find((x) => x.id === cur.sourceId) || null;
    if (rmaRow && giveup.includes(result)) assertNotHeld(rmaRow, resultLabel(result));
    const wh = warehouseId || cur.warehouseId;
    const patch = { status: sale.includes(result) ? '완료' : '수리불가', result, doneDate: dateString(), memo: [cur.memo, memo].filter(Boolean).join(' / ').slice(0, 300) };
    let note = '';
    if (rental) {
      const { updateRentalItemInLock } = await import('./rentalService.js');
      await updateRentalItemInLock(cur.itemCode, { condition: result === '대여가능' ? '정상' : '폐기' }, '수리', `수리 ${cur.id}: ${resultLabel(result)}${memo ? ` · ${memo}` : ''}`);
      patch.resultAssetId = cur.itemCode;
    } else if (result === '정상') {
      const rma = rmaRow;
      const res = await commitInLock([{
        type: rma?.type === '교환' ? 'IN_EXCHANGE' : 'IN_RETURN', productId: cur.productId, warehouseId: wh, qty: 1,
        companyCode: rma?.companyCode || '', taskNo: cur.id, refNo: rma?.orderNo || '', memo: `수리 완료 입고 ${cur.id}`,
      }], { memo: `수리 완료 입고 ${cur.id}`, requestId: retryId('repair-sale', cur) }, { allowInactive: true });
      patch.resultTxnId = res.txnId; patch.warehouseId = wh;
      note = `수리 ${cur.id} 완료 → 새상품 재고(${state.warehouses.find((w) => w.id === wh)?.name || wh})`;
    } else {
      const status = ['REFURB', 'USED', 'DISPLAY'].includes(result) ? result : result === '폐기' ? 'DISPOSED' : 'ETC';
      const left = await leftoverAssets(cur.id, cur.updatedAt); // 다시 누른 경우: 방금 만든 자산을 그대로
      const [asset] = left.length ? left : await registerAssetsInLock({
        productId: cur.productId, warehouseId: wh, status, qty: 1, source: 'REPAIR', sourceRef: cur.id,
        identifier: `${cur.sourceId} 수리 ${cur.id}${result === '부품용' ? ' 부품용' : result === '택배사인계' ? ' 택배사 인계' : ''}`, reason: memo || cur.content || cur.symptom,
      });
      if (result === '폐기' && asset.state !== '종료') await updateAssetInLock(asset.id, { state: '종료', closedAt: nowString(), closeReason: '폐기' }, '폐기 종료', memo);
      if (result === '택배사인계' && asset.state !== '종료') await updateAssetInLock(asset.id, { state: '종료', closedAt: nowString(), closeReason: '택배사 인계' }, '택배사 인계', memo);
      patch.resultAssetId = asset.id; patch.warehouseId = wh;
      note = `수리 ${cur.id} → ${resultLabel(result)} (자산 ${asset.id})`;
    }
    if (!rental) await noteRmaInLock(cur.sourceId, note);
    // 수리 불가면 아직 쓰지 않은 부품 줄(발주 전·재고 사용 예정)은 취소
    if (giveup.includes(result)) {
      const open = (await table.read(SHEET.REPAIR_PARTS)).filter((p) => p.repairId === cur.id && [PART_STATES.NEED, PART_STATES.STOCK].includes(p.state));
      for (const p of open) await table.writeRow(SHEET.REPAIR_PARTS, p._row, bump(p, { state: PART_STATES.CANCELLED, memo: [p.memo, `수리 불가로 취소 (원래: ${p.state})`].filter(Boolean).join(' / ') }));
    }
    const next = bump(cur, patch);
    await table.writeRow(SHEET.REPAIRS, cur._row, next);
    return next;
  });
  state.repairs = (state.repairs || []).map((x) => (x.id === saved.id ? saved : x));
  state.repairParts = null; await loadRepairs();
  if (rental) state.rentalItems = null;
  notifyStateChange();
  await writeLog('수리', '수리', saved.id, `${saved.status === '완료' ? '판매 등록' : '수리 불가'}: ${resultLabel(result)}`);
  return saved;
}
