// 제품마스터 업무 규칙: 등록, 수정, 사용 중지. 제품은 삭제하지 않습니다.
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { nextSequence, reserveSequence, writeLog, codeName } from './dbService.js';
import { formatSeqId } from '../utils/idGenerator.js';
import { nowString } from '../utils/formatter.js';
import { required, maxLength, nonNegativeInt, oneOf, collectErrors, clean } from '../utils/validator.js';

/** 모델코드 비교 기준: 대소문자·하이픈·밑줄·띄어쓰기 무시 (제품 찾기와 같은 기준이어야 중복이 안 생김) */
export const modelKey = (s) => String(s ?? '').normalize('NFKC').toUpperCase().replace(/[\s_\-]/g, '');

const EDITABLE = ['groupId', 'barcode', 'name', 'brandCode', 'categoryCode', 'kind', 'parentModel', 'safetyStock', 'baseSafetyStock', 'active', 'note'];
const LABEL = {
  groupId: '모델코드', barcode: '바코드', name: '제품명', brandCode: '브랜드', categoryCode: '분류',
  safetyStock: '안전재고', baseSafetyStock: '기준창고 안전재고', active: '사용여부', note: '비고', kind: '구분', parentModel: '본제품모델',
};

export function normalize(input) {
  return {
    groupId: clean(input.groupId),
    barcode: clean(input.barcode),
    name: clean(input.name),
    brandCode: clean(input.brandCode),
    categoryCode: clean(input.categoryCode),
    safetyStock: clean(input.safetyStock) === '' ? 0 : Number(clean(input.safetyStock)),
    baseSafetyStock: clean(input.baseSafetyStock) === '' ? 0 : Number(clean(input.baseSafetyStock)),
    active: input.active === 'N' ? 'N' : 'Y',
    note: clean(input.note),
    kind: kindValue(input),
    parentModel: kindValue(input) === '악세사리' ? clean(input.parentModel) : '',
  };
}

// 구분을 지정하지 않았으면 분류(부품·소모품)로 정함
// 악세사리 여부는 분류로 정함: 분류가 '악세사리'(CT98)면 악세사리
export const ACC_CATEGORY = 'CT98';
const kindValue = (input) => (clean(input.categoryCode) === ACC_CATEGORY ? '악세사리' : '본제품');

/** 구분이 비어 있는 예전 제품: 부품·소모품 분류면 악세사리로 봄 */
export const kindOf = (p) => (p.categoryCode === ACC_CATEGORY || p.kind === '악세사리' ? '악세사리' : '본제품');

/** 입력 검증. products 를 넘기면 바코드 중복도 검사합니다. */
export function validateProduct(raw, { products = state.products, selfId = null } = {}) {
  const brands = (state.codes.BRAND || []).map((c) => c.code);
  const cats = (state.codes.CATEGORY || []).map((c) => c.code);
  const errors = collectErrors({
    name: [required(raw.name, '제품명'), maxLength(raw.name, 100, '제품명')],
    barcode: [maxLength(raw.barcode, 50, '바코드')],
    groupId: [maxLength(raw.groupId, 60, '모델코드')],
    brandCode: [raw.brandCode ? oneOf(raw.brandCode, brands, '브랜드') : '브랜드를 선택하세요.'],
    categoryCode: [raw.categoryCode ? oneOf(raw.categoryCode, cats, '분류') : '분류를 선택하세요.'],
    safetyStock: [nonNegativeInt(raw.safetyStock, '안전재고')],
    baseSafetyStock: [nonNegativeInt(raw.baseSafetyStock, '기준창고 안전재고')],
    note: [maxLength(raw.note, 300, '비고')],
  });
  const barcode = clean(raw.barcode);
  if (!errors.barcode && barcode && raw.active !== 'N') {
    const dup = products.find((p) => p.id !== selfId && p.active !== 'N' && p.barcode === barcode);
    if (dup) errors.barcode = `이미 ${dup.id} (${dup.name})에서 사용 중인 바코드입니다.`;
  }
  if (kindValue(raw) === '악세사리' && clean(raw.parentModel)) {
    const parent = clean(raw.parentModel);
    const parentProduct = products.find((p) => p.groupId === parent && p.id !== selfId);
    if (parent === clean(raw.groupId)) errors.parentModel = '자기 자신을 본제품으로 고를 수 없습니다.';
    else if (!parentProduct) errors.parentModel = `본제품 모델 ${parent}을(를) 제품마스터에서 찾을 수 없습니다.`;
    else if (kindOf(parentProduct) === '악세사리') errors.parentModel = `${parent}은(는) 악세사리라서 본제품으로 고를 수 없습니다.`;
  }
  const model = clean(raw.groupId);
  // 이미 쓰던 모델코드를 그대로 두고 다른 칸만 고칠 때는 검사하지 않음 (예전부터 있던 비슷한 코드 때문에 수정이 막히지 않게)
  const before = selfId ? state.products.find((p) => p.id === selfId) : null;
  const unchanged = before && before.active !== 'N' && before.groupId === model;
  if (!errors.groupId && model && raw.active !== 'N' && !unchanged) {
    const dup = products.find((p) => p.id !== selfId && p.active !== 'N' && modelKey(p.groupId) === modelKey(model));
    if (dup) errors.groupId = dup.groupId === model ? `이미 ${dup.id} (${dup.name})의 모델코드입니다.` : `${dup.groupId} (${dup.id} ${dup.name})와 사실상 같은 모델코드입니다 (대소문자·하이픈만 다름).`;
  }
  return errors;
}

function assertValid(errors) {
  if (Object.keys(errors).length) {
    const err = new ApiError('validation', '입력값을 확인해 주세요.');
    err.fields = errors;
    throw err;
  }
}

export async function createProduct(raw) {
  assertValid(validateProduct(raw));
  return withLock('제품 등록', async () => {
    const fresh = await table.read(SHEET.PRODUCTS);
    assertValid(validateProduct(raw, { products: fresh }));
    const now = nowString();
    const who = state.user?.email || '';
    const obj = {
      ...normalize(raw),
      id: await nextSequence('마지막제품번호', 'P', 6),
      standardName: '',
      createdAt: now, createdBy: who, updatedAt: now, updatedBy: who, version: 1,
    };
    const [saved] = await table.append(SHEET.PRODUCTS, [obj]);
    state.products = [...fresh, saved];
    notifyStateChange();
    await writeLog('제품', '제품마스터', saved.id, `등록: ${saved.name}`);
    return saved;
  });
}

function describeChanges(before, after) {
  before = { ...before, kind: kindOf(before) };
  return EDITABLE
    .filter((k) => String(before[k] ?? '') !== String(after[k] ?? ''))
    .map((k) => {
      const show = (v) => (k === 'brandCode' ? codeName('BRAND', v) : k === 'categoryCode' ? codeName('CATEGORY', v) : v === '' ? '(없음)' : v);
      return `${LABEL[k]}: ${show(before[k])} → ${show(after[k])}`;
    });
}

export async function updateProduct(original, raw) {
  assertValid(validateProduct(raw, { selfId: original.id }));
  return withLock('제품 수정', async () => {
    const fresh = await table.read(SHEET.PRODUCTS);
    assertValid(validateProduct(raw, { products: fresh, selfId: original.id }));
    const next = { ...original, ...normalize(raw), updatedAt: nowString(), updatedBy: state.user?.email || '' };
    const changes = describeChanges(original, next);
    if (!changes.length) return original;
    if (original.active !== 'N' && next.active === 'N') await assertNoStock(original);
    const saved = await table.updateChecked(SHEET.PRODUCTS, original, next);
    const moved = original.groupId && next.groupId !== original.groupId ? await moveDictionary(original.groupId, next.groupId) : 0;
    if (moved) changes.push(`제품사전 ${moved}건도 새 모델코드로`);
    state.products = fresh.map((p) => (p.id === saved.id ? saved : p));
    notifyStateChange();
    await writeLog('제품', '제품마스터', saved.id, `수정: ${changes.join(' / ')}`);
    return saved;
  });
}

/** 재고가 남은(또는 마이너스인) 제품은 사용 중지하면 재고가 안 보이게 사라지므로 막음 */
async function assertNoStock(product) {
  const left = (await table.read(SHEET.STOCK)).filter((s) => s.productId === product.id && Number(s.qty) !== 0);
  if (!left.length) return;
  const where = left.map((s) => `${state.warehouses.find((w) => w.id === s.warehouseId)?.name || s.warehouseId} ${s.qty}개`).join(', ');
  throw new ApiError('validation', `재고가 남아 있어 사용 중지할 수 없습니다 (${where}). 출고·창고 이동·재고 실사로 0을 맞춘 뒤 사용 중지하세요.`);
}

/** 모델코드를 바꾸면 그 코드로 연결된 제품사전(마켓 상품명) 줄도 새 코드로 (잠금 안에서 호출) */
async function moveDictionary(from, to) {
  const rows = (await table.read(SHEET.DICTIONARY)).filter((d) => d.modelCode === from);
  if (!rows.length) return 0;
  await table.writeRows(SHEET.DICTIONARY, rows.map((d) => ({ ...d, modelCode: to })));
  const byRow = new Map(rows.map((d) => [d._row, { ...d, modelCode: to }]));
  if (state.dictionary) state.dictionary = state.dictionary.map((d) => byRow.get(d._row) || d);
  const { invalidateIndex } = await import('./dictionaryService.js');
  invalidateIndex();
  return rows.length;
}

export function setProductActive(product, active) {
  return updateProduct(product, { ...product, active });
}

export function findProduct(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  return state.products.filter((p) => [p.id, p.barcode, p.name, p.groupId].some((v) => String(v).toLowerCase().includes(q)));
}

// ---------- 엑셀 일괄 수정 ----------
export const BULK_COLUMNS = [
  { key: 'id', header: '제품ID' }, { key: 'groupId', header: '모델코드' }, { key: 'barcode', header: '바코드' },
  { key: 'name', header: '제품명' }, { key: 'brandCode', header: '브랜드' }, { key: 'categoryCode', header: '분류' },
  { key: 'safetyStock', header: '안전재고' }, { key: 'baseSafetyStock', header: '기준창고안전재고' },
  { key: 'active', header: '사용여부' }, { key: 'note', header: '비고' },
  { key: 'kind', header: '구분' }, { key: 'parentModel', header: '본제품모델' },
];

/** 양식에 넣을 행: 브랜드·분류는 이름으로 */
export function bulkTemplateRows(products = state.products) {
  return products.slice().sort((a, b) => a.id.localeCompare(b.id)).map((p) => [
    p.id, p.groupId, p.barcode, p.name, codeName('BRAND', p.brandCode), codeName('CATEGORY', p.categoryCode),
    p.safetyStock, p.baseSafetyStock, p.active === 'N' ? 'N' : 'Y', p.note, kindOf(p), p.parentModel || '',
  ]);
}

function codeFrom(group, text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const list = state.codes[group] || [];
  return (list.find((c) => c.name === t) || list.find((c) => c.code === t.toUpperCase()))?.code ?? null;
}

const yn = (v) => {
  const t = String(v ?? '').trim().toUpperCase();
  if (['N', '중지', '사용중지', '사용 중지', 'NO', '0'].includes(t)) return 'N';
  return 'Y';
};

/**
 * 올린 표(머리글 포함 2차원 배열) → 미리보기
 * 반환: { changes:[{product, next, diffs:[{label,from,to}]}], creates:[{next, rowNo}], errors:[{rowNo, id, msg}], unchanged }
 */
export function bulkPreview(rows) {
  if (!rows.length) throw new ApiError('validation', '파일에 내용이 없습니다.');
  const headerIdx = rows.findIndex((r) => r.includes('제품ID') || r.includes('제품명'));
  if (headerIdx < 0) throw new ApiError('validation', '머리글(제품ID, 제품명 …)을 찾을 수 없습니다. "양식 받기"로 받은 파일을 고쳐서 올려 주세요.');
  const head = rows[headerIdx];
  const col = Object.fromEntries(BULK_COLUMNS.map((c) => [c.key, head.indexOf(c.header)]));
  const has = (k) => col[k] >= 0;
  const byId = new Map(state.products.map((p) => [p.id, p]));
  const changes = []; const creates = []; const errors = []; let unchanged = 0;
  const seen = new Set();
  // 1차: 행 해석
  const parsed = [];
  rows.slice(headerIdx + 1).forEach((r, i) => {
    const rowNo = headerIdx + i + 2;
    const get = (k) => (has(k) ? String(r[col[k]] ?? '').trim() : undefined);
    const id = (get('id') || '').toUpperCase();
    if (!id && !get('name')) return;
    if (id && seen.has(id)) { errors.push({ rowNo, id, msg: '같은 제품ID가 파일에 두 번 있습니다.' }); return; }
    if (id) seen.add(id);
    const base = id ? byId.get(id) : null;
    if (id && !base) { errors.push({ rowNo, id, msg: '없는 제품ID입니다. 새 제품이면 제품ID 칸을 비워 두세요.' }); return; }
    const pick = (k, fallback) => (get(k) === undefined ? fallback : get(k));
    const brand = has('brandCode') ? codeFrom('BRAND', get('brandCode')) : base?.brandCode;
    const cat = has('categoryCode') ? codeFrom('CATEGORY', get('categoryCode')) : base?.categoryCode;
    if (brand === null) { errors.push({ rowNo, id, msg: `브랜드 "${get('brandCode')}"을(를) 코드표에서 찾을 수 없습니다.` }); return; }
    if (cat === null) { errors.push({ rowNo, id, msg: `분류 "${get('categoryCode')}"을(를) 코드표에서 찾을 수 없습니다.` }); return; }
    // 구분 칸에 악세사리라고 적었으면 분류도 악세사리로
    const accText = has('kind') && /악세|액세|부품|소모/.test(get('kind') || '');
    const raw = {
      groupId: pick('groupId', base?.groupId ?? ''), barcode: pick('barcode', base?.barcode ?? ''), name: pick('name', base?.name ?? ''),
      brandCode: brand ?? '', categoryCode: accText ? ACC_CATEGORY : (cat ?? ''),
      safetyStock: pick('safetyStock', String(base?.safetyStock ?? 0)), baseSafetyStock: pick('baseSafetyStock', String(base?.baseSafetyStock ?? 0)),
      active: has('active') ? yn(get('active')) : (base?.active ?? 'Y'), note: pick('note', base?.note ?? ''),
      kind: has('kind') && get('kind') ? (/악세|액세|부품|소모/.test(get('kind')) ? '악세사리' : '본제품') : (base ? kindOf(base) : '본제품'),
      parentModel: pick('parentModel', base?.parentModel ?? ''),
    };
    parsed.push({ rowNo, id, base, raw });
  });
  // 2차: 파일 전체를 반영한 목록으로 중복 검사 (파일 안에서 바코드를 서로 바꾸는 경우도 허용)
  const finalList = new Map(state.products.map((p) => [p.id, p]));
  parsed.forEach((x, i) => finalList.set(x.id || `NEW${i}`, { ...(x.base || {}), ...normalize(x.raw), id: x.id || `NEW${i}` }));
  const list = [...finalList.values()];
  parsed.forEach((x, i) => {
    const errs = validateProduct(x.raw, { products: list, selfId: x.id || `NEW${i}` });
    if (Object.keys(errs).length) { errors.push({ rowNo: x.rowNo, id: x.id, msg: Object.values(errs).join(' ') }); return; }
    const next = normalize(x.raw);
    if (!x.base) { creates.push({ rowNo: x.rowNo, next }); return; }
    if (x.base.active !== 'N' && next.active === 'N' && (state.stock || []).some((s) => s.productId === x.base.id && Number(s.qty) !== 0)) {
      errors.push({ rowNo: x.rowNo, id: x.id, msg: '재고가 남아 있어 사용 중지할 수 없습니다. 재고를 0으로 맞춘 뒤 사용 중지하세요.' }); return;
    }
    const baseView = { ...x.base, kind: kindOf(x.base) };
    const diffs = EDITABLE.filter((k) => String(baseView[k] ?? '') !== String(next[k] ?? '')).map((k) => ({
      key: k, label: LABEL[k],
      from: k === 'brandCode' ? codeName('BRAND', x.base[k]) : k === 'categoryCode' ? codeName('CATEGORY', x.base[k]) : baseView[k],
      to: k === 'brandCode' ? codeName('BRAND', next[k]) : k === 'categoryCode' ? codeName('CATEGORY', next[k]) : next[k],
    }));
    if (diffs.length) changes.push({ product: x.base, next, diffs }); else unchanged += 1;
  });
  return { changes, creates, errors, unchanged };
}

/** 미리보기대로 반영. 그 사이 다른 사람이 고친 제품은 건너뜀 */
export async function bulkApply({ changes, creates }) {
  const result = await withLock('제품 일괄 수정', async () => {
    const fresh = await table.read(SHEET.PRODUCTS);
    const byId = new Map(fresh.map((p) => [p.id, p]));
    const now = nowString();
    const who = state.user?.email || '';
    const conflicts = []; const writes = [];
    changes.forEach(({ product, next }) => {
      const cur = byId.get(product.id);
      if (!cur || cur.version !== product.version) { conflicts.push(product.id); return; }
      const saved = { ...cur, ...next, updatedAt: now, updatedBy: who, version: cur.version + 1 };
      writes.push(saved); byId.set(saved.id, saved);
    });
    await table.writeRows(SHEET.PRODUCTS, writes);
    let created = [];
    if (creates.length) {
      const first = await reserveSequence('마지막제품번호', creates.length);
      created = await table.append(SHEET.PRODUCTS, creates.map(({ next }, i) => ({
        ...next, id: formatSeqId('P', first + i, 6), standardName: '', createdAt: now, createdBy: who, updatedAt: now, updatedBy: who, version: 1,
      })));
      created.forEach((p) => byId.set(p.id, p));
    }
    state.products = [...byId.values()];
    return { updated: writes.length, created: created.length, conflicts };
  });
  notifyStateChange();
  await writeLog('제품', '제품마스터', '', `엑셀 일괄 수정: 수정 ${result.updated}, 신규 ${result.created}${result.conflicts.length ? `, 충돌로 건너뜀 ${result.conflicts.join(',')}` : ''}`);
  return result;
}

/**
 * 주문 파일에서 못 찾은 모델을 한 번에 제품으로 등록.
 * items = [{ groupId, name, brandCode, categoryCode, kind }] → 등록된 제품 배열
 * 이미 있는 모델코드나 잘못된 값은 건너뛰고 errors 로 돌려줌
 */
export async function quickCreateProducts(items, { note = '주문 파일에서 등록' } = {}) {
  const result = await withLock('제품 빠른 등록', async () => {
    const fresh = await table.read(SHEET.PRODUCTS);
    const list = [...fresh];
    const ok = []; const errors = [];
    items.forEach((it) => {
      const raw = { barcode: '', safetyStock: '0', baseSafetyStock: '0', ...it, active: 'Y', note };
      const errs = validateProduct(raw, { products: list });
      if (Object.keys(errs).length) { errors.push({ groupId: it.groupId, msg: Object.values(errs).join(' ') }); return; }
      const next = normalize(raw);
      ok.push(next); list.push({ ...next, id: `NEW${ok.length}` });
    });
    if (!ok.length) return { created: [], errors };
    const first = await reserveSequence('마지막제품번호', ok.length);
    const now = nowString(); const who = state.user?.email || '';
    const created = await table.append(SHEET.PRODUCTS, ok.map((n, i) => ({
      ...n, id: formatSeqId('P', first + i, 6), standardName: '', createdAt: now, createdBy: who, updatedAt: now, updatedBy: who, version: 1,
    })));
    state.products = [...fresh, ...created];
    return { created, errors };
  });
  notifyStateChange();
  if (result.created.length) await writeLog('제품', '제품마스터', '', `${note.replace(/에서 등록$/, '')}에서 제품 ${result.created.length}개 등록: ${result.created.map((p) => p.groupId).join(', ')}`.slice(0, 1000));
  return result;
}
