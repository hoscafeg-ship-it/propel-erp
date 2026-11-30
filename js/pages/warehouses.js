// ⑧ 창고관리: 등록, 수정, 사용 중지, 창고별 재고 요약
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast, showFieldErrors } from '../components/modal.js';
import { createWarehouse, updateWarehouse } from '../services/warehouseService.js';
import { warehouseTotals } from '../services/inventoryService.js';
import { codeName } from '../services/dbService.js';

let unsubscribe = null;

function form(w = {}) {
  const types = (state.codes.WAREHOUSE_TYPE || []).map((c) => `<option value="${escapeHtml(c.code)}" ${c.code === (w.type || 'OWN') ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
  return `<div class="form-grid">
    <label class="field" data-field="name"><span>창고명 <em>*</em></span><input class="input" name="name" maxlength="40" value="${escapeHtml(w.name || '')}" required></label>
    <label class="field" data-field="type"><span>창고유형</span><select class="input" name="type">${types}</select></label>
    <label class="field" data-field="isBase"><span>기준창고 (별도 안전재고 비교)</span><select class="input" name="isBase"><option value="N">아니오</option><option value="Y" ${w.isBase === 'Y' ? 'selected' : ''}>예</option></select></label>
    <label class="field" data-field="sortOrder"><span>정렬순서</span><input class="input" name="sortOrder" inputmode="numeric" value="${w.sortOrder ?? ''}" placeholder="자동"></label>
    <label class="field full" data-field="address"><span>주소</span><input class="input" name="address" maxlength="200" value="${escapeHtml(w.address || '')}"></label>
    <label class="field" data-field="manager"><span>담당자</span><input class="input" name="manager" maxlength="40" value="${escapeHtml(w.manager || '')}"></label>
    <label class="field" data-field="phone"><span>연락처</span><input class="input" name="phone" maxlength="40" value="${escapeHtml(w.phone || '')}"></label>
    <label class="field" data-field="active"><span>사용여부</span><select class="input" name="active"><option value="Y">사용</option><option value="N" ${w.active === 'N' ? 'selected' : ''}>사용 중지</option></select><span class="hint">재고가 0인 창고만 중지할 수 있습니다.</span></label>
  </div>`;
}

function openForm(original) {
  openModal({
    title: original ? `창고 수정 · ${original.id}` : '창고 등록',
    body: form(original || {}),
    actions: [
      { label: '취소' },
      {
        label: original ? '저장' : '등록', variant: 'primary', submit: true,
        async onClick({ body }) {
          showFieldErrors(body, {});
          const input = Object.fromEntries(new FormData(body.closest('form')).entries());
          try {
            const saved = original ? await updateWarehouse(original, input) : await createWarehouse(input);
            toast(`${saved.name} 창고를 저장했습니다.`, 'success');
            return true;
          } catch (e) { if (e.fields) showFieldErrors(body, e.fields); throw e; }
        },
      },
    ],
  });
}

export default {
  title: '창고관리',
  render(el) {
    el.innerHTML = `
      <div class="page-head"><div><h2>창고관리</h2><p>창고는 행으로 관리하므로 개수 제한 없이 추가할 수 있습니다.</p></div><span class="spacer"></span>
        <button class="btn primary" data-new>창고 등록</button></div>
      <div class="card" data-table></div>`;
    const draw = () => {
      const totals = new Map(warehouseTotals().map((t) => [t.warehouse.id, t]));
      renderTable(el.querySelector('[data-table]'), {
        rows: state.warehouses,
        pageSize: 100,
        rowClass: (w) => (w.active === 'N' ? 'inactive' : ''),
        empty: '<strong>등록된 창고가 없습니다</strong>',
        columns: [
          { label: '창고ID', html: (w) => `<span class="num">${escapeHtml(w.id)}</span>` },
          { label: '창고명', html: (w) => `<span class="td-main">${escapeHtml(w.name)}</span> ${w.isBase === 'Y' ? '<span class="chip info">기준창고</span>' : ''}` },
          { label: '유형', html: (w) => escapeHtml(codeName('WAREHOUSE_TYPE', w.type)) },
          { label: '담당자', html: (w) => `${escapeHtml(w.manager || '–')}<div class="td-sub">${escapeHtml(w.phone || '')}</div>` },
          { label: '재고 수량', align: 'r', html: (w) => `<span class="num">${fmtNumber(totals.get(w.id)?.qty)}</span>` },
          { label: '보유 품목', align: 'r', html: (w) => `<span class="num">${fmtNumber(totals.get(w.id)?.items)}</span>` },
          { label: '상태', html: (w) => (w.active === 'N' ? '<span class="chip mute">사용 중지</span>' : '<span class="chip ok">사용</span>') },
          { label: '', align: 'r', html: (w) => `<button class="btn sm" data-edit="${escapeHtml(w.id)}">수정</button>` },
        ],
      });
    };
    draw();
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-new]')) openForm(null);
      const edit = e.target.closest('[data-edit]');
      if (edit) openForm(state.warehouses.find((w) => w.id === edit.dataset.edit));
    });
    unsubscribe = onStateChange(draw);
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
