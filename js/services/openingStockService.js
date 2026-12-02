// 기초재고 일괄 입력: 엑셀 양식(제품 × 창고, 지금 재고가 미리 채워짐)을 내려받아 실제 수량으로 고쳐 올리면
// 지금 재고와 다른 칸만 재고조정(ADJ)으로 맞춥니다. 저장은 재고조정의 confirmCounts 를 그대로 씁니다
// (장부 변경 감지, 조정ID 발급, 조정기록·원장 기록이 실사 입력과 똑같이 적용됨).
import { state } from '../core/state.js';
import { ApiError } from './api.js';
import { codeName } from './dbService.js';
import { confirmCounts } from './adjustmentService.js';
import { findHeaderRow } from '../utils/fileReader.js';

export const OPENING_REASON = 'AR05'; // 코드마스터 ADJ_REASON '기초재고'
const CHUNK = 500; // 한 번의 잠금에서 처리할 품목 수 (잠금 자동 만료 20초 안에 끝나도록)
const FIXED = ['모델코드', '제품ID', '제품명', '브랜드', '분류'];

const activeWarehouses = () => state.warehouses.filter((w) => w.active !== 'N');
const bookOf = (pid, wid) => state.stock.find((s) => s.productId === pid && s.warehouseId === wid)?.qty || 0;
const compact = (v) => String(v || '').toUpperCase().replace(/[-_\s]/g, '');

/** 양식: 사용 중인 제품 + 사용 중지지만 재고가 남은 제품, 창고별 지금 재고를 미리 채움 */
export function openingTemplate() {
  const whs = activeWarehouses();
  const products = state.products
    .filter((p) => p.active !== 'N' || whs.some((w) => bookOf(p.id, w.id) !== 0))
    .sort((a, b) => (a.groupId || a.id).localeCompare(b.groupId || b.id));
  const header = [...FIXED, ...whs.map((w) => w.name)];
  const rows = products.map((p) => [p.groupId || '', p.id, p.name, codeName('BRAND', p.brandCode), codeName('CATEGORY', p.categoryCode), ...whs.map((w) => bookOf(p.id, w.id))]);
  return { header, rows, textCols: [0, 1], widths: [16, 10, 40, 10, 14, ...whs.map(() => 9)] };
}

/** 창고 이름 칸 찾기 (예: '남도', '남도창고', '남도 재고') */
function warehouseOfHeader(h) {
  const t = String(h || '').replace(/\s|창고|재고|수량/g, '');
  if (!t) return null;
  return activeWarehouses().find((w) => w.name === t) || null;
}

/**
 * 올린 파일의 행(2차원 배열) → 미리보기
 * 반환: { changes: [{ productId, warehouseId, bookQty, countedQty, diff, row }], errors: [], unchanged, blank, whCols }
 */
export function previewOpening(rows) {
  if (!rows?.length) throw new ApiError('validation', '파일에 내용이 없습니다.');
  const hi = findHeaderRow(rows, ['모델코드', '제품ID', '제품명']);
  const head = rows[hi].map((h) => String(h || '').trim());
  const col = (name) => head.findIndex((h) => h.replace(/\s/g, '') === name);
  const iModel = col('모델코드'); const iId = col('제품ID');
  if (iModel < 0 && iId < 0) throw new ApiError('validation', '머리글에 "모델코드" 또는 "제품ID" 칸이 없습니다. 이 화면에서 내려받은 양식을 써 주세요.');
  const whCols = head.map((h, i) => ({ i, w: FIXED.includes(h.replace(/\s/g, '')) ? null : warehouseOfHeader(h) })).filter((x) => x.w);
  if (!whCols.length) throw new ApiError('validation', `창고 이름 칸을 찾지 못했습니다. 머리글에 창고 이름(${activeWarehouses().map((w) => w.name).join(', ')})을 그대로 써 주세요.`);
  const dupWh = whCols.filter((x, k) => whCols.findIndex((y) => y.w.id === x.w.id) !== k);
  if (dupWh.length) throw new ApiError('validation', `같은 창고 칸이 두 번 있습니다: ${dupWh.map((x) => x.w.name).join(', ')}`);

  const changes = []; const errors = []; const seen = new Map();
  let unchanged = 0; let blank = 0;
  rows.slice(hi + 1).forEach((r, k) => {
    const rowNo = hi + 2 + k; // 엑셀 행 번호
    const id = iId >= 0 ? String(r[iId] || '').trim().toUpperCase() : '';
    const model = iModel >= 0 ? String(r[iModel] || '').trim() : '';
    if (!id && !model) return;
    const byId = id ? state.products.find((p) => p.id === id) : null;
    const byModel = !byId && model ? state.products.filter((p) => compact(p.groupId) === compact(model)) : [];
    const p = byId || byModel.find((x) => x.active !== 'N') || byModel[0];
    if (!p) { errors.push(`${rowNo}행: 제품을 찾을 수 없습니다 (${id || model}). 제품관리에서 먼저 등록해 주세요.`); return; }
    if (byId && model && compact(p.groupId) !== compact(model)) { errors.push(`${rowNo}행: 제품ID ${id}의 모델코드는 ${p.groupId}인데 ${model}로 적혀 있습니다. 둘 중 맞는 것만 남겨 주세요.`); return; }
    if (seen.has(p.id)) { errors.push(`${rowNo}행: ${p.groupId || p.id}가 ${seen.get(p.id)}행에도 있습니다. 한 줄만 남겨 주세요.`); return; }
    seen.set(p.id, rowNo);
    whCols.forEach(({ i, w }) => {
      const raw = String(r[i] ?? '').replace(/,/g, '').trim();
      if (raw === '') { blank += 1; return; } // 빈칸은 바꾸지 않음
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) { errors.push(`${rowNo}행 ${w.name}: "${raw}"는 0 이상의 정수가 아닙니다.`); return; }
      const book = bookOf(p.id, w.id);
      if (n === book) { unchanged += 1; return; }
      changes.push({ productId: p.id, warehouseId: w.id, bookQty: book, countedQty: n, diff: n - book, row: rowNo });
    });
  });
  return { changes, errors, unchanged, blank, whCols: whCols.map((x) => x.w), products: seen.size };
}

/**
 * 반영: 창고별로 500품목씩 재고조정 확정. 중간에 멈추면 그때까지 반영한 것을 돌려줌.
 * onStep(문구)으로 진행 상황 알림
 */
export async function applyOpening(preview, { reason = '기초재고 입력', countedAt } = {}, onStep = () => {}) {
  if (preview.errors.length) throw new ApiError('validation', `파일에 고칠 곳이 ${preview.errors.length}개 있어 반영하지 않았습니다. 고친 뒤 다시 올려 주세요.`);
  if (!preview.changes.length) throw new ApiError('validation', '지금 재고와 다른 칸이 없습니다.');
  if (!state.codes.ADJ_REASON?.some((c) => c.code === OPENING_REASON)) throw new ApiError('schema', "조정 사유 '기초재고'(AR05)가 없습니다. 시스템 설정 → 구조 점검을 실행해 주세요.");
  const done = []; // { warehouseId, count, txnId }
  const byWh = new Map();
  preview.changes.forEach((c) => { if (!byWh.has(c.warehouseId)) byWh.set(c.warehouseId, []); byWh.get(c.warehouseId).push(c); });
  try {
    for (const [wid, list] of byWh) {
      for (let i = 0; i < list.length; i += CHUNK) {
        const part = list.slice(i, i + CHUNK);
        onStep(`${codeNameWh(wid)} ${i + 1}~${i + part.length} / ${list.length}품목`);
        const res = await confirmCounts({
          warehouseId: wid, reasonCode: OPENING_REASON, reason, countedAt,
          counts: part.map((c) => ({ productId: c.productId, bookQty: c.bookQty, countedQty: c.countedQty })),
        });
        done.push({ warehouseId: wid, count: part.length, txnId: res.txnId });
      }
    }
  } catch (e) {
    e.done = done; // 화면에서 "어디까지 반영됐는지" 알려 주기 위해
    throw e;
  }
  return { done, total: preview.changes.length };
}

const codeNameWh = (wid) => state.warehouses.find((w) => w.id === wid)?.name || wid;
