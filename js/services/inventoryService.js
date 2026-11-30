// 재고 조회와 안전재고 판정. (재고를 바꾸는 처리는 4단계 transactionService 에서 구현)
import { state } from '../core/state.js';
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

/** 마이너스 재고 칸 (제품×창고) */
export const negativeStock = () => state.stock.filter((s) => s.qty < 0);
