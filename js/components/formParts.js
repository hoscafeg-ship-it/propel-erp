// 여러 화면에서 쓰는 선택 상자와 표시 조각
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { baseWarehouse } from '../services/inventoryService.js';

export function warehouseOptions(selected, { all = false, allLabel = '전체 창고', includeInactive = false } = {}) {
  const list = state.warehouses.filter((w) => includeInactive || w.active !== 'N');
  const sel = selected ?? (all ? '' : baseWarehouse()?.id || list[0]?.id);
  return `${all ? `<option value="">${allLabel}</option>` : ''}${list.map((w) => `<option value="${escapeHtml(w.id)}" ${w.id === sel ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('')}`;
}

export function codeOptions(group, selected, { only = null, allLabel = '' } = {}) {
  const list = (state.codes[group] || []).filter((c) => !only || only.includes(c.code));
  return `${allLabel ? `<option value="">${allLabel}</option>` : ''}${list.map((c) => `<option value="${escapeHtml(c.code)}" ${c.code === selected ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}`;
}

export function qtyHtml(q) {
  return `<span class="num ${q > 0 ? 'qty-plus' : q < 0 ? 'qty-minus' : ''}">${q > 0 ? '+' : ''}${fmtNumber(q)}</span>`;
}

export const productLabel = (id) => {
  const p = state.products.find((x) => x.id === id);
  return p ? `${p.name}` : id;
};
export const warehouseLabel = (id) => state.warehouses.find((w) => w.id === id)?.name || id || '';

/** 기간 빠른 선택: 'YYYY-MM-DD' 범위 */
export function periodRange(key) {
  const d = new Date();
  const fmt = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const ago = (n) => { const x = new Date(d); x.setDate(x.getDate() - n); return fmt(x); };
  if (key === 'today') return [fmt(d), fmt(d)];
  if (key === '7') return [ago(6), fmt(d)];
  if (key === '30') return [ago(29), fmt(d)];
  if (key === '90') return [ago(89), fmt(d)];
  if (key === 'month') return [fmt(new Date(d.getFullYear(), d.getMonth(), 1)), fmt(d)];
  if (key === 'lastMonth') return [fmt(new Date(d.getFullYear(), d.getMonth() - 1, 1)), fmt(new Date(d.getFullYear(), d.getMonth(), 0))];
  if (key === 'year') return [fmt(new Date(d.getFullYear(), 0, 1)), fmt(d)];
  return [ago(29), fmt(d)];
}

export const PERIOD_OPTIONS = [['today', '오늘'], ['7', '최근 7일'], ['30', '최근 30일'], ['90', '최근 90일'], ['month', '이번 달'], ['lastMonth', '지난 달'], ['year', '올해']];
