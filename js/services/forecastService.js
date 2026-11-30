// 소진 예상일과 발주 제안
// 일평균 출고 = 최근 N일(기본 30일) 출고 수량 ÷ N (취소된 출고 제외)
// 소진 예상일 = 전체 재고 ÷ 일평균 출고
// 목표 재고 = max(안전재고 × 2, 안전재고 + 일평균 출고 × (리드타임 + 커버일))
// 발주 제안 = 목표 재고 − 현재 재고 (안전재고 이하이거나, 리드타임 안에 소진될 제품만)
import { state } from '../core/state.js';
import { ledgerBetween } from './transactionService.js';
import { stockByProduct } from './inventoryService.js';
import { getSetting } from './dbService.js';
import { dateString } from '../utils/formatter.js';

export async function buildForecast(days = 30) {
  const today = new Date();
  const from = new Date(today); from.setDate(from.getDate() - (days - 1));
  const lines = await ledgerBetween(dateString(from), dateString(today));
  const sold = new Map();
  lines.forEach((l) => { if (l.kind === 'OUT' && l.cancelled !== 'Y') sold.set(l.productId, (sold.get(l.productId) || 0) - l.qty); });
  const lead = Number(getSetting('발주리드타임')) || 14;
  const cover = Number(getSetting('발주커버일')) || 30;
  const stock = stockByProduct();
  const byProduct = new Map();
  state.products.forEach((p) => {
    const total = stock.get(p.id)?.total || 0;
    const out = sold.get(p.id) || 0;
    const avg = out / days;
    const daysLeft = avg > 0 ? total / avg : Infinity;
    const active = p.active !== 'N';
    const need = active && ((p.safetyStock > 0 && total <= p.safetyStock) || (avg > 0 && daysLeft <= lead));
    const target = Math.max(p.safetyStock * 2, p.safetyStock + avg * (lead + cover));
    const suggest = need ? Math.max(1, Math.ceil(target - total)) : 0;
    byProduct.set(p.id, { total, out, avg, daysLeft, need, suggest });
  });
  return { days, lead, cover, byProduct };
}

/** '12일', '90일+', '–' */
export function daysLeftLabel(f) {
  if (!f || f.daysLeft === Infinity) return '–';
  if (f.daysLeft > 365) return '1년+';
  return `${Math.floor(f.daysLeft)}일`;
}
