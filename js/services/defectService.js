// 발주: 해외 공급사에 요청한 제품·부품을 도착·처리까지 관리. 사유 = 불량(초기불량·반품수리·교환) / 일반 / 기타
// 상태: 발주필요 → 발주함 → 선적 → 도착 → 종결 (취소)
// 수리 화면에서 "새로 발주"로 넣은 부품도 목록에 함께 보여 줌 (처리는 수리 화면에서)
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { reserveSequence, writeLog } from './dbService.js';
import { loadRepairs } from './repairService.js';
import { nowString, dateString } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';

export const REASONS = ['불량', '일반', '기타'];
export const DEFECT_KINDS = ['초기불량', '반품수리', '교환'];
/** 예전 줄(사유 칸이 비어 있음)은 불량 발주로 봄 */
export const reasonOf = (d) => d.reason || '불량';
export const DEFECT_STATUSES = ['발주필요', '발주함', '선적', '도착', '종결', '취소'];
export const OPEN_STATUSES = ['발주필요', '발주함', '선적', '도착'];
export const RESULTS = ['입고', '수리에 사용', '교체 완료', '환불·크레딧', '기타'];
const who = () => state.user?.email || '';
const bump = (cur, patch) => ({ ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: (cur.version || 0) + 1 });

export async function loadDefects(force = false) {
  if (!state.defects || force) state.defects = await table.read(SHEET.DEFECT_ORDERS);
  await loadRepairs(force);
  return state.defects;
}

/** 도착예정일이 지났는데 아직 안 온 줄 */
export const isLate = (d) => ['발주함', '선적'].includes(d.status) && d.eta && d.eta < dateString();
/** 발주 뒤 지난 날 */
export const ageDays = (d) => (d.orderDate ? Math.max(0, Math.round((Date.parse(dateString()) - Date.parse(d.orderDate)) / 864e5)) : 0);

/** 화면용 목록: 불량발주 + 수리 부품 발주(읽기 전용) */
export function allRows() {
  const own = (state.defects || []).map((d) => ({ ...d, reason: reasonOf(d), from: 'own' }));
  const partState = { 발주필요: '발주필요', 발주: '발주함', 도착: '도착', 사용: '종결', 취소: '취소' };
  const parts = (state.repairParts || []).filter((p) => p.procure === '발주' && partState[p.state]).map((p) => {
    const r = (state.repairs || []).find((x) => x.id === p.repairId);
    return {
      id: p.id, reason: '불량', kind: '반품수리', sourceType: '수리', sourceId: p.repairId, productId: p.productId,
      itemCode: r?.itemCode || '', itemName: p.name, qty: p.qty, defect: r ? [r.symptom, r.diagnosis].filter(Boolean).join(' / ') : '',
      supplier: p.supplier, status: partState[p.state], orderDate: p.orderDate, shipInfo: '', eta: p.eta, arrivedDate: p.arrivedDate,
      doneDate: '', result: p.state === '사용' ? '수리에 사용' : '', memo: p.memo, from: 'repair',
    };
  });
  return [...own, ...parts];
}

function clean(raw) {
  const reason = REASONS.includes(raw.reason) ? raw.reason : '불량';
  const v = {
    reason,
    kind: reason === '불량' ? (DEFECT_KINDS.includes(raw.kind) ? raw.kind : '초기불량') : '',
    sourceType: String(raw.sourceType || '').trim(), sourceId: String(raw.sourceId || '').trim(),
    productId: String(raw.productId || '').trim(), itemCode: String(raw.itemCode || '').trim().toUpperCase(),
    itemName: String(raw.itemName || '').trim().slice(0, 100), qty: Math.floor(Number(raw.qty) || 0),
    defect: String(raw.defect || '').trim().slice(0, 300), supplier: String(raw.supplier || '').trim().slice(0, 60),
    shipInfo: String(raw.shipInfo || '').trim().slice(0, 100), eta: String(raw.eta || '').trim(),
    memo: String(raw.memo || '').trim().slice(0, 300),
  };
  if (!v.itemName) throw new ApiError('validation', '품목(제품 또는 부품 이름)을 입력해 주세요.');
  if (v.qty < 1) throw new ApiError('validation', '수량은 1 이상이어야 합니다.');
  return v;
}

/** 새 줄 등록 (여러 줄 한 번에) */
export async function addDefects(raws) {
  const vs = raws.map(clean);
  const rows = await withLock('발주', async () => {
    const n = await reserveSequence('마지막불량발주번호', vs.length);
    const now = nowString();
    return table.append(SHEET.DEFECT_ORDERS, vs.map((v, i) => ({
      id: formatSeqId('D', n + i, 6), ...v, status: '발주필요', orderDate: '', arrivedDate: '', doneDate: '', result: '',
      createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1,
    })));
  });
  state.defects = [...(state.defects || []), ...rows];
  notifyStateChange();
  await writeLog('발주', '등록', rows.map((r) => r.id).join(','), `발주 ${rows.length}줄 등록: ${rows.map((r) => `${r.itemName} ${r.qty}`).join(', ')}`.slice(0, 1000));
  return rows;
}

/** 내용 고치기 */
export async function updateDefect(d, raw) {
  const v = clean({ ...d, reason: reasonOf(d), ...raw });
  return save([d], () => v, '수정');
}

/**
 * 상태 바꾸기 (여러 줄). action: order | ship | arrive | done | cancel | reopen
 * extra: { date, supplier, shipInfo, eta, result }
 */
export async function moveDefects(list, action, extra = {}) {
  const today = extra.date || dateString();
  const patch = {
    order: (d) => ({ status: '발주함', orderDate: today, ...(extra.supplier ? { supplier: extra.supplier } : {}), ...(extra.eta ? { eta: extra.eta } : {}) }),
    ship: (d) => ({ status: '선적', orderDate: d.orderDate || today, ...(extra.shipInfo ? { shipInfo: extra.shipInfo } : {}), ...(extra.eta ? { eta: extra.eta } : {}) }),
    arrive: (d) => ({ status: '도착', arrivedDate: today, orderDate: d.orderDate || today }),
    done: (d) => ({ status: '종결', doneDate: today, result: extra.result || d.result || '' }),
    cancel: (d) => ({ status: '취소', doneDate: today, memo: [d.memo, extra.reason ? `취소: ${extra.reason}` : '취소'].filter(Boolean).join(' / ').slice(0, 300) }),
    reopen: () => ({ status: '발주필요', doneDate: '' }),
  }[action];
  if (!patch) throw new ApiError('validation', '알 수 없는 처리입니다.');
  const label = { order: '발주함', ship: '선적', arrive: '도착', done: '종결', cancel: '취소', reopen: '다시 열기' }[action];
  return save(list, patch, label);
}

async function save(list, patchOf, label) {
  const own = list.filter((d) => d.from !== 'repair' && String(d.id).startsWith('D'));
  if (!own.length) throw new ApiError('validation', '바꿀 줄이 없습니다. 수리 부품은 수리 화면에서 처리해 주세요.');
  const saved = await withLock('발주', async () => {
    const fresh = await table.read(SHEET.DEFECT_ORDERS);
    const out = [];
    for (const d of own) {
      const cur = fresh.find((x) => x.id === d.id);
      if (!cur || cur.version !== d.version) throw new ApiError('conflict', `다른 사용자가 먼저 ${d.id}을(를) 바꿨습니다. 새로고침한 뒤 다시 해 주세요.`);
      const next = bump(cur, patchOf(cur));
      await table.writeRow(SHEET.DEFECT_ORDERS, cur._row, next);
      out.push(next);
    }
    return out;
  });
  const byId = new Map(saved.map((x) => [x.id, x]));
  state.defects = state.defects.map((x) => byId.get(x.id) || x);
  notifyStateChange();
  await writeLog('발주', label, saved.map((x) => x.id).join(','), `발주 ${saved.length}줄 ${label}`.slice(0, 1000));
  return saved;
}

/** 엑셀 시트 */
export function defectWorkbook(rows) {
  const header = ['발주ID', '발주사유', '구분', '연결', '모델코드', '품목', '수량', '불량내용', '공급사', '상태', '발주일', '선적정보', '도착예정일', '도착일', '지연', '종결일', '처리결과', '메모'];
  return [{
    name: '발주', header,
    rows: rows.map((d) => [d.id, reasonOf(d), d.kind, [d.sourceType, d.sourceId].filter(Boolean).join(' '), d.itemCode, d.itemName, d.qty, d.defect, d.supplier, d.status,
      d.orderDate, d.shipInfo, d.eta, d.arrivedDate, isLate(d) ? '지연' : '', d.doneDate, d.result, d.memo]),
  }];
}
