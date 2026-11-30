// 창고마스터 업무 규칙: 등록, 수정, 사용 중지. 창고는 삭제하지 않습니다.
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { writeLog, codeName } from './dbService.js';
import { nowString } from '../utils/formatter.js';
import { formatSeqId, parseSeq } from '../utils/idGenerator.js';
import { required, maxLength, nonNegativeInt, collectErrors, clean } from '../utils/validator.js';

const FIELDS = ['name', 'type', 'isBase', 'address', 'manager', 'phone', 'sortOrder', 'active'];
const LABEL = { name: '창고명', type: '창고유형', isBase: '기준창고', address: '주소', manager: '담당자', phone: '연락처', sortOrder: '정렬순서', active: '사용여부' };

function normalize(raw) {
  return {
    name: clean(raw.name), type: clean(raw.type) || 'OWN', isBase: raw.isBase === 'Y' ? 'Y' : 'N',
    address: clean(raw.address), manager: clean(raw.manager), phone: clean(raw.phone),
    sortOrder: Number(clean(raw.sortOrder)) || 0, active: raw.active === 'N' ? 'N' : 'Y',
  };
}

export function warehouseStockQty(id) {
  return state.stock.filter((s) => s.warehouseId === id).reduce((a, s) => a + s.qty, 0);
}

export function validateWarehouse(raw, { warehouses = state.warehouses, selfId = null } = {}) {
  const errors = collectErrors({
    name: [required(raw.name, '창고명'), maxLength(raw.name, 40, '창고명')],
    sortOrder: [nonNegativeInt(raw.sortOrder, '정렬순서')],
    address: [maxLength(raw.address, 200, '주소')],
  });
  const n = normalize(raw);
  const others = warehouses.filter((w) => w.id !== selfId && w.active !== 'N');
  if (!errors.name && n.active === 'Y' && others.some((w) => w.name === n.name)) errors.name = '같은 이름의 사용 중인 창고가 있습니다.';
  if (n.isBase === 'Y') {
    if (n.active === 'N') errors.isBase = '사용 중지한 창고는 기준창고가 될 수 없습니다.';
    const base = others.find((w) => w.isBase === 'Y');
    if (base) errors.isBase = `기준창고는 하나만 지정할 수 있습니다. 먼저 ${base.name}의 기준창고 지정을 해제하세요.`;
  }
  if (selfId && n.active === 'N') {
    const qty = warehouseStockQty(selfId);
    if (qty !== 0) errors.active = `재고가 ${qty}개 남아 있어 사용 중지할 수 없습니다. 다른 창고로 이동한 뒤 중지하세요.`;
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

export async function createWarehouse(raw) {
  assertValid(validateWarehouse(raw));
  return withLock('창고 등록', async () => {
    const fresh = await table.read(SHEET.WAREHOUSES);
    assertValid(validateWarehouse(raw, { warehouses: fresh }));
    const maxSeq = fresh.reduce((m, w) => Math.max(m, parseSeq(w.id, 'W')), 0);
    const now = nowString();
    const who = state.user?.email || '';
    const obj = { ...normalize(raw), id: formatSeqId('W', maxSeq + 1, 3), createdAt: now, createdBy: who, updatedAt: now, updatedBy: who, version: 1 };
    if (!obj.sortOrder) obj.sortOrder = maxSeq + 1;
    const [saved] = await table.append(SHEET.WAREHOUSES, [obj]);
    state.warehouses = [...fresh, saved].sort((a, b) => a.sortOrder - b.sortOrder);
    notifyStateChange();
    await writeLog('창고', '창고마스터', saved.id, `등록: ${saved.name}`);
    return saved;
  });
}

export async function updateWarehouse(original, raw) {
  assertValid(validateWarehouse(raw, { selfId: original.id }));
  return withLock('창고 수정', async () => {
    const fresh = await table.read(SHEET.WAREHOUSES);
    assertValid(validateWarehouse(raw, { warehouses: fresh, selfId: original.id }));
    const next = { ...original, ...normalize(raw), updatedAt: nowString(), updatedBy: state.user?.email || '' };
    const changes = FIELDS.filter((k) => String(original[k]) !== String(next[k]))
      .map((k) => `${LABEL[k]}: ${k === 'type' ? codeName('WAREHOUSE_TYPE', original[k]) : original[k] || '(없음)'} → ${k === 'type' ? codeName('WAREHOUSE_TYPE', next[k]) : next[k] || '(없음)'}`);
    if (!changes.length) return original;
    const saved = await table.updateChecked(SHEET.WAREHOUSES, original, next);
    state.warehouses = fresh.map((w) => (w.id === saved.id ? saved : w)).sort((a, b) => a.sortOrder - b.sortOrder);
    notifyStateChange();
    await writeLog('창고', '창고마스터', saved.id, `수정: ${changes.join(' / ')}`);
    return saved;
  });
}
