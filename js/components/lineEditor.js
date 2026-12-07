// 품목 입력 영역: 바코드 스캔·모델코드·제품명·마켓 상품명 어느 것으로 입력해도 제품을 찾아 줄을 추가합니다.
// 입고, 출고, 창고 이동에서 함께 사용합니다.
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { resolve } from '../services/dictionaryService.js';
import { toast } from './modal.js';
import { openNewProductDialog } from './newProduct.js';

let datalistSeq = 0;

/**
 * createLineEditor({ getWarehouseId, showStock }) → { el, getItems, clear, add(productId, qty) }
 * getWarehouseId: 현재 선택된 창고 (재고 표시용)
 */
export function createLineEditor({ getWarehouseId = () => '', stockLabel = '현재고' } = {}) {
  const listId = `products-${++datalistSeq}`;
  const el = document.createElement('div');
  el.className = 'line-editor';
  el.innerHTML = `
    <div class="scan-row">
      <input class="input scan" list="${listId}" placeholder="바코드 스캔, 모델코드, 제품명 또는 마켓 상품명 입력 후 Enter" aria-label="품목 추가">
      <button class="btn" type="button" data-add>추가</button>
      <button class="btn" type="button" data-newprod title="제품관리에 가지 않고 여기서 바로 새 제품을 등록합니다">＋ 새 제품</button>
    </div>
    <datalist id="${listId}"></datalist>
    <p class="hint" data-hint></p>
    <div class="table-wrap"><table class="data"><thead><tr><th>제품</th><th>모델코드</th><th class="r">${escapeHtml(stockLabel)}</th><th class="r">수량</th><th></th></tr></thead><tbody data-lines></tbody></table></div>
    <div class="empty sm" data-empty>추가한 품목이 없습니다.</div>`;

  const input = el.querySelector('.scan');
  const hint = el.querySelector('[data-hint]');
  const tbody = el.querySelector('[data-lines]');
  const emptyEl = el.querySelector('[data-empty]');
  const items = new Map(); // productId → qty

  const fillList = () => {
    el.querySelector('datalist').innerHTML = state.products.filter((p) => p.active !== 'N').slice(0, 3000)
      .map((p) => `<option value="${escapeHtml(p.groupId || p.id)}">${escapeHtml(p.name)}${p.barcode ? ` · ${escapeHtml(p.barcode)}` : ''}</option>`).join('');
  };
  fillList();

  const stockOf = (pid) => {
    const wh = getWarehouseId();
    return state.stock.filter((s) => s.productId === pid && (!wh || s.warehouseId === wh)).reduce((a, s) => a + s.qty, 0);
  };

  function draw() {
    emptyEl.hidden = items.size > 0;
    tbody.innerHTML = [...items.entries()].map(([pid, qty]) => {
      const p = state.products.find((x) => x.id === pid);
      const stock = stockOf(pid);
      return `<tr data-pid="${escapeHtml(pid)}"><td><div class="td-main">${escapeHtml(p?.name || pid)}</div><div class="td-sub">${escapeHtml(pid)}${p?.barcode ? ` · ${escapeHtml(p.barcode)}` : ''}</div></td>
        <td>${escapeHtml(p?.groupId || '–')}</td><td class="r num">${fmtNumber(stock)}</td>
        <td class="r"><input class="input qty" type="number" min="1" step="1" value="${qty}" aria-label="수량"></td>
        <td class="r"><button class="btn sm" type="button" data-remove>삭제</button></td></tr>`;
    }).join('');
  }

  function add(productId, qty = 1) {
    items.set(productId, (items.get(productId) || 0) + qty);
    draw();
  }

  function submitInput() {
    const text = input.value.trim();
    if (!text) return;
    const r = resolve(text);
    if (!r.product) {
      hint.className = 'hint bad';
      hint.innerHTML = `${escapeHtml(r.modelCode ? `모델 ${r.modelCode}은(는) 제품마스터에 없습니다.` : `"${text}"에 해당하는 제품을 찾지 못했습니다.`)} <button class="btn sm primary" type="button" data-newfromhint>＋ 새 제품으로 등록</button>`;
      return;
    }
    if (r.product.active === 'N') { hint.className = 'hint bad'; hint.textContent = `${r.product.name}은(는) 사용 중지된 제품입니다.`; return; }
    add(r.product.id, 1);
    hint.className = 'hint';
    hint.textContent = `${r.method}: ${r.product.name} 추가 (현재 ${items.get(r.product.id)}개)`;
    input.value = '';
    input.focus();
  }

  const openNewProduct = (text) => openNewProductDialog(text, (p) => {
    fillList();
    add(p.id, 1);
    hint.className = 'hint';
    hint.textContent = `새 제품 ${p.groupId} 등록 후 추가했습니다.`;
    input.value = '';
  });
  el.querySelector('[data-newprod]').addEventListener('click', () => openNewProduct(input.value));
  hint.addEventListener('click', (e) => { if (e.target.closest('[data-newfromhint]')) openNewProduct(input.value); });

  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitInput(); } });
  el.querySelector('[data-add]').addEventListener('click', submitInput);
  tbody.addEventListener('input', (e) => {
    if (!e.target.classList.contains('qty')) return;
    const pid = e.target.closest('tr').dataset.pid;
    const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
    items.set(pid, v);
  });
  tbody.addEventListener('click', (e) => {
    if (!e.target.closest('[data-remove]')) return;
    items.delete(e.target.closest('tr').dataset.pid);
    draw();
  });
  draw();

  return {
    el,
    add,
    refresh: () => { fillList(); draw(); },
    getItems: () => [...items.entries()].map(([productId, qty]) => ({ productId, qty })).filter((i) => i.qty > 0),
    clear: () => { items.clear(); hint.textContent = ''; draw(); },
    focus: () => input.focus(),
  };
}
