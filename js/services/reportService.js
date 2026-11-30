// 통계 계산 (화면과 엑셀 다운로드가 같은 숫자를 쓰도록 한곳에서 계산)
// 취소된 거래와 그 취소 거래는 "없었던 일"로 보고 통계에서 뺍니다.
import { state } from '../core/state.js';
import { ledgerBetween } from './transactionService.js';
import { totalStock, stockByProduct, lowStockProducts } from './inventoryService.js';
import { codeName } from './dbService.js';
import { dateString } from '../utils/formatter.js';

const effective = (l) => l.cancelled !== 'Y' && l.kind !== 'CXL';

export async function buildReport(from, to) {
  const raw = await ledgerBetween(from, to);
  const lines = raw.filter(effective);
  const product = (id) => state.products.find((p) => p.id === id);

  // 일별
  const days = [];
  for (let d = new Date(`${from}T00:00:00`); dateString(d) <= to; d.setDate(d.getDate() + 1)) days.push(dateString(d));
  const daily = new Map(days.map((d) => [d, { date: d, inQty: 0, outQty: 0, inTx: new Set(), outTx: new Set() }]));
  // 제품별
  const byProduct = new Map();
  const byType = new Map();
  const byCompany = new Map();
  const byMonth = new Map();
  lines.forEach((l) => {
    const day = daily.get(l.bizDate);
    const month = l.bizDate.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, { month, inQty: 0, outQty: 0, net: 0 });
    const m = byMonth.get(month);
    m.net += l.qty;
    const p = byProduct.get(l.productId) || { productId: l.productId, inQty: 0, outQty: 0, outTx: 0 };
    if (l.kind === 'IN') { p.inQty += l.qty; m.inQty += l.qty; if (day) { day.inQty += l.qty; day.inTx.add(l.txnId); } }
    if (l.kind === 'OUT') {
      p.outQty -= l.qty; p.outTx += 1; m.outQty -= l.qty;
      if (day) { day.outQty -= l.qty; day.outTx.add(l.txnId); }
      byType.set(l.type, (byType.get(l.type) || 0) - l.qty);
      const c = byCompany.get(l.companyCode || '') || { code: l.companyCode || '', qty: 0, tx: new Set() };
      c.qty -= l.qty; c.tx.add(l.txnId);
      byCompany.set(l.companyCode || '', c);
    }
    byProduct.set(l.productId, p);
  });

  // 월말 재고: 현재 재고에서 이후 변동을 거꾸로 빼서 계산 (전체 기간 원장 필요 → 기간 이후분만 추가로 읽음)
  const after = (await ledgerBetween(dateString(new Date(new Date(`${to}T00:00:00`).getTime() + 864e5)), '9999-12-31'));
  let level = totalStock() - after.reduce((a, l) => a + l.qty, 0);
  const months = [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
  months.forEach((m) => { m.endStock = level; level -= raw.filter((l) => l.bizDate.startsWith(m.month)).reduce((a, l) => a + l.qty, 0); });

  const stockMap = stockByProduct();
  const brandStock = new Map();
  const categoryStock = new Map();
  state.products.forEach((p) => {
    const qty = stockMap.get(p.id)?.total || 0;
    const b = brandStock.get(p.brandCode) || { code: p.brandCode, name: codeName('BRAND', p.brandCode), qty: 0, items: 0 };
    b.qty += qty; if (qty) b.items += 1; brandStock.set(p.brandCode, b);
    const c = categoryStock.get(p.categoryCode) || { code: p.categoryCode, name: codeName('CATEGORY', p.categoryCode), qty: 0, items: 0 };
    c.qty += qty; if (qty) c.items += 1; categoryStock.set(p.categoryCode, c);
  });

  const productRows = [...byProduct.values()].map((r) => ({ ...r, product: product(r.productId) })).filter((r) => r.product);
  return {
    from, to,
    totals: {
      inQty: lines.filter((l) => l.kind === 'IN').reduce((a, l) => a + l.qty, 0),
      outQty: -lines.filter((l) => l.kind === 'OUT').reduce((a, l) => a + l.qty, 0),
      inTx: new Set(lines.filter((l) => l.kind === 'IN').map((l) => l.txnId)).size,
      outTx: new Set(lines.filter((l) => l.kind === 'OUT').map((l) => l.txnId)).size,
      cancelled: new Set(raw.filter((l) => l.kind === 'CXL').map((l) => l.txnId)).size,
    },
    daily: [...daily.values()].map((d) => ({ date: d.date, inQty: d.inQty, outQty: d.outQty, inTx: d.inTx.size, outTx: d.outTx.size })),
    monthly: months.reverse(),
    productRows: productRows.sort((a, b) => b.outQty - a.outQty),
    byCompany: [...byCompany.values()].map((c) => ({ code: c.code, name: c.code ? codeName('COMPANY', c.code) : '(상호 없음)', qty: c.qty, tx: c.tx.size })).sort((a, b) => b.qty - a.qty),
    byType: [...byType.entries()].map(([type, qty]) => ({ type, name: codeName('TXN_TYPE', type), qty })).sort((a, b) => b.qty - a.qty),
    brandStock: [...brandStock.values()].sort((a, b) => b.qty - a.qty),
    categoryStock: [...categoryStock.values()].sort((a, b) => b.qty - a.qty),
    low: lowStockProducts(),
  };
}
