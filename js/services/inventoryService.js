// 재고 조회와 안전재고 판정. (재고를 바꾸는 처리는 4단계 transactionService 에서 구현)
import { state } from '../core/state.js';
import { modelKey } from './productService.js';
/** 기준창고(남도): 창고마스터의 기준창고여부 = Y 인 사용 중 창고 */
export function baseWarehouse() {
  return state.warehouses.find((w) => w.isBase === 'Y' && w.active !== 'N') || null;
}

/** 제품별 재고 합계: Map<제품ID, { total, byWarehouse: {창고ID: 수량} }> */
export function stockByProduct() {
  const map = new Map();
  state.stock.forEach((s) => {
    const e = map.get(s.productId) || { total: 0, byWarehouse: {} };
    e.total += s.qty;
    e.byWarehouse[s.warehouseId] = (e.byWarehouse[s.warehouseId] || 0) + s.qty;
    map.set(s.productId, e);
  });
  return map;
}

/** 안전재고 판정 (설계안 5장): 같으면 부족(≤), 기준값 0이면 판정하지 않음 */
export function safetyStatus(product, stockMap = stockByProduct()) {
  const entry = stockMap.get(product.id) || { total: 0, byWarehouse: {} };
  const base = baseWarehouse();
  const baseQty = base ? entry.byWarehouse[base.id] || 0 : 0;
  const active = product.active !== 'N';
  return {
    total: entry.total,
    base: baseQty,
    totalLow: active && product.safetyStock > 0 && entry.total <= product.safetyStock,
    baseLow: active && !!base && product.baseSafetyStock > 0 && baseQty <= product.baseSafetyStock,
    soldOut: active && entry.total <= 0,
  };
}

export function lowStockProducts() {
  const map = stockByProduct();
  return state.products
    .filter((p) => p.active !== 'N')
    .map((p) => ({ product: p, status: safetyStatus(p, map) }))
    .filter((x) => x.status.totalLow || x.status.baseLow);
}

export function warehouseTotals() {
  return state.warehouses.map((w) => {
    const rows = state.stock.filter((s) => s.warehouseId === w.id);
    return { warehouse: w, qty: rows.reduce((a, s) => a + s.qty, 0), items: rows.filter((s) => s.qty !== 0).length };
  });
}

export const totalStock = () => state.stock.reduce((a, s) => a + s.qty, 0);

/**
 * 새상품 재고 밖에 있는 같은 제품: 자산(리퍼·중고·전시 등, 보유 중)과 대여 장비.
 * 새상품 재고와 섞지 않고 따로 셉니다 (판매 가능 수량·안전재고·발주는 새상품만 봄).
 * 대여 장비는 연결 제품이 있으면 그 제품, 없으면 모델명이 모델코드와 정확히 같은 제품 하나에 붙입니다.
 * 자산으로 돌린 장비(사용 안 함)는 자산 쪽에서만 세므로 두 번 세지 않습니다.
 * Map<제품ID, { assets, byStatus: {상태: 개수}, assetWh: {창고ID: 개수}, rental, rentalOut }>
 */
export function holdingsByProduct(assets = state.assets || [], items = state.rentalItems || [], rentals = state.rentals || []) {
  const map = new Map();
  const get = (pid) => {
    if (!map.has(pid)) map.set(pid, { assets: 0, byStatus: {}, assetWh: {}, rental: 0, rentalOut: 0 });
    return map.get(pid);
  };
  assets.forEach((a) => {
    if (a.state !== '보유' || !a.productId) return;
    const e = get(a.productId);
    e.assets += 1;
    e.byStatus[a.status] = (e.byStatus[a.status] || 0) + 1;
    e.assetWh[a.warehouseId] = (e.assetWh[a.warehouseId] || 0) + 1;
  });
  const byModel = new Map(); // 모델코드 → 제품ID (같은 모델코드 제품이 둘 이상이면 어느 쪽인지 모르므로 붙이지 않음)
  state.products.filter((p) => p.active !== 'N' && p.groupId).forEach((p) => {
    const k = modelKey(p.groupId);
    byModel.set(k, byModel.has(k) && byModel.get(k) !== p.id ? null : p.id);
  });
  const out = new Set(rentals.filter((r) => r.status === '대여중').map((r) => r.itemCode));
  items.forEach((it) => {
    if (it.active === 'N' || it.closeAssetId || it.condition === '폐기' || it.exists === 'X') return;
    const pid = it.productId || (it.model ? byModel.get(modelKey(it.model)) : null);
    if (!pid) return;
    const e = get(pid);
    e.rental += 1;
    if (out.has(it.code)) e.rentalOut += 1;
  });
  return map;
}

/** 새상품 + 자산 + 대여 장비 = 회사가 가진 그 제품 전체 (참고용 합계) */
export const holdingTotal = (newQty, h) => (newQty || 0) + (h?.assets || 0) + (h?.rental || 0);

/** 마이너스 재고 칸 (제품×창고) */
export const negativeStock = () => state.stock.filter((s) => s.qty < 0);
