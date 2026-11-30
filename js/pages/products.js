// ② 제품관리: 검색·필터, 등록, 수정, 상세, 사용 중지, 변경 이력, 엑셀 다운로드, 인쇄
import { state, onStateChange } from '../core/state.js';
import { UI } from '../core/config.js';
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, confirmDialog, toast, showFieldErrors } from '../components/modal.js';
import { createProduct, updateProduct, setProductActive, BULK_COLUMNS, bulkTemplateRows, bulkPreview, bulkApply, kindOf, ACC_CATEGORY } from '../services/productService.js';
import { readTableFile, downloadXlsx } from '../utils/fileReader.js';
import { stockByProduct, safetyStatus, baseWarehouse } from '../services/inventoryService.js';
import { codeName, readLogsFor } from '../services/dbService.js';
import { toCsv, downloadText } from '../utils/exporter.js';

let filters = { q: '', brand: '', category: '', active: 'Y', stock: '', kind: '' };
let showNames = false;
let productView = 'list'; // list | acc (악세사리 브랜드·제품별) // 제품명은 마켓 상품명에서 온 것이라 길어서 기본은 숨김
let page = 1;
let unsubscribe = null;

const options = (group, selected, allLabel) => `${allLabel ? `<option value="">${allLabel}</option>` : ''}${(state.codes[group] || [])
  .map((c) => `<option value="${escapeHtml(c.code)}" ${c.code === selected ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}`;

function statusChips(p, s) {
  if (p.active === 'N') return '<span class="chip mute">사용 중지</span>';
  const chips = [];
  if (s.soldOut) chips.push('<span class="chip danger">품절</span>');
  else if (s.totalLow) chips.push('<span class="chip warn">전체 부족</span>');
  if (s.baseLow) chips.push('<span class="chip warn">기준창고 부족</span>');
  return chips.join('') || '<span class="chip ok">정상</span>';
}

function filtered() {
  const map = stockByProduct();
  const q = filters.q.trim().toLowerCase();
  return state.products
    .map((p) => ({ p, s: safetyStatus(p, map) }))
    .filter(({ p, s }) => (!filters.active || p.active === filters.active)
      && (!filters.brand || p.brandCode === filters.brand)
      && (!filters.category || p.categoryCode === filters.category)
      && (!filters.kind || kindOf(p) === filters.kind)
      && (!filters.stock || (filters.stock === 'low' && (s.totalLow || s.baseLow)) || (filters.stock === 'total' && s.totalLow)
        || (filters.stock === 'base' && s.baseLow) || (filters.stock === 'zero' && s.soldOut))
      && (!q || [p.id, p.groupId, p.barcode, p.name, p.note].some((v) => String(v).toLowerCase().includes(q))))
    .sort((a, b) => (a.p.groupId || a.p.id).localeCompare(b.p.groupId || b.p.id));
}

function productForm(p = {}) {
  const base = baseWarehouse();
  return `<div class="form-grid">
    <label class="field full" data-field="name"><span>제품명 <em>*</em></span><input class="input" name="name" maxlength="100" value="${escapeHtml(p.name || '')}" required></label>
    <label class="field" data-field="groupId"><span>모델코드 (품번)</span><input class="input" name="groupId" maxlength="60" value="${escapeHtml(p.groupId || '')}" placeholder="예: PHWG190"><span class="hint">제품사전과 바코드 스캔이 이 값으로 제품을 찾습니다.</span></label>
    <label class="field" data-field="barcode"><span>바코드</span><input class="input" name="barcode" maxlength="50" value="${escapeHtml(p.barcode || '')}" inputmode="numeric"><span class="hint">사용 중인 제품끼리 중복될 수 없습니다.</span></label>
    <label class="field" data-field="active"><span>사용여부</span><select class="input" name="active"><option value="Y" ${p.active !== 'N' ? 'selected' : ''}>사용</option><option value="N" ${p.active === 'N' ? 'selected' : ''}>사용 중지</option></select></label>
    <label class="field" data-field="brandCode"><span>브랜드 <em>*</em></span><select class="input" name="brandCode"><option value="">선택</option>${options('BRAND', p.brandCode)}</select></label>
    <label class="field" data-field="categoryCode"><span>분류 <em>*</em></span><select class="input" name="categoryCode"><option value="">선택</option>${options('CATEGORY', p.categoryCode)}</select></label>
    <div class="field full acc-box" data-field="parentModel" data-acc ${p.categoryCode === ACC_CATEGORY ? '' : 'hidden'}>
      <span>어느 제품의 악세사리인가요?</span>
      <select class="input" name="parentModel" data-parent>${parentOptions(p.brandCode, p.parentModel, p.id)}</select>
      <span class="hint">브랜드를 고르면 그 브랜드 제품이 먼저 나옵니다. 여러 제품에 두루 쓰는 것은 "브랜드 공용"을 고르세요.</span>
    </div>
    <label class="field" data-field="safetyStock"><span>안전재고 (전체 창고 합계)</span><input class="input" name="safetyStock" inputmode="numeric" value="${p.safetyStock ?? ''}" placeholder="0"><span class="hint">0이면 판정하지 않습니다.</span></label>
    <label class="field" data-field="baseSafetyStock"><span>안전재고 (${escapeHtml(base?.name || '기준창고')})</span><input class="input" name="baseSafetyStock" inputmode="numeric" value="${p.baseSafetyStock ?? ''}" placeholder="0"></label>
    <label class="field full" data-field="note"><span>비고</span><textarea class="input" name="note" maxlength="300">${escapeHtml(p.note || '')}</textarea></label>
  </div>`;
}

/** 본제품 고르기: 고른 브랜드 제품을 분류별로 먼저, 그 밖의 브랜드는 아래에 */
function parentOptions(brandCode, selected, selfId) {
  const mains = state.products.filter((x) => x.groupId && x.id !== selfId && x.active !== 'N' && kindOf(x) === '본제품');
  const group = (list) => {
    const byCat = new Map();
    list.forEach((x) => { const c = codeName('CATEGORY', x.categoryCode); if (!byCat.has(c)) byCat.set(c, []); byCat.get(c).push(x); });
    return [...byCat.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([c, xs]) => `<optgroup label="${escapeHtml(c)}">${xs.sort((a, b) => a.groupId.localeCompare(b.groupId)).map((x) => `<option value="${escapeHtml(x.groupId)}" ${x.groupId === selected ? 'selected' : ''}>${escapeHtml(x.groupId)} · ${escapeHtml(x.name.slice(0, 30))}</option>`).join('')}</optgroup>`).join('');
  };
  const mine = brandCode ? mains.filter((x) => x.brandCode === brandCode) : [];
  const others = mains.filter((x) => !brandCode || x.brandCode !== brandCode);
  return `<option value="">${brandCode ? `${escapeHtml(codeName('BRAND', brandCode))} 공용 (특정 제품 없음)` : '브랜드 공용 (특정 제품 없음)'}</option>${group(mine)}${others.length ? `<optgroup label="── 다른 브랜드 제품 ──"></optgroup>${brandCode ? others.filter((x) => x.groupId === selected).map((x) => `<option value="${escapeHtml(x.groupId)}" selected>${escapeHtml(x.groupId)} · ${escapeHtml(codeName('BRAND', x.brandCode))}</option>`).join('') : group(others)}` : ''}`;
}

/** 분류·브랜드를 바꾸면 악세사리 칸 보이기/본제품 목록 다시 채우기 */
function bindAccessoryFields(body, selfId) {
  const cat = body.querySelector('[name=categoryCode]');
  const brand = body.querySelector('[name=brandCode]');
  const box = body.querySelector('[data-acc]');
  const sel = body.querySelector('[data-parent]');
  const sync = () => {
    box.hidden = cat.value !== ACC_CATEGORY;
    const cur = sel.value;
    sel.innerHTML = parentOptions(brand.value, cur, selfId);
  };
  cat.addEventListener('change', sync);
  brand.addEventListener('change', sync);
}

const readForm = (body) => Object.fromEntries(new FormData(body.closest('form')).entries());

function openProductForm(original, preset = {}) {
  const isAcc = (original?.categoryCode || preset.categoryCode) === ACC_CATEGORY;
  const m = openModal({
    title: original ? `제품 수정 · ${original.id}` : isAcc ? '악세사리 등록' : '제품 등록',
    body: productForm(original || { active: 'Y', ...preset }),
    actions: [
      { label: '취소' },
      {
        label: original ? '저장' : '등록',
        variant: 'primary',
        submit: true,
        async onClick({ body }) {
          showFieldErrors(body, {});
          try {
            const input = readForm(body);
            const saved = original ? await updateProduct(original, input) : await createProduct(input);
            toast(original ? `${saved.id} 제품을 저장했습니다.` : `${saved.id} 제품을 등록했습니다.`, 'success');
            return true;
          } catch (e) {
            if (e.fields) showFieldErrors(body, e.fields);
            throw e;
          }
        },
      },
    ],
  });
  bindAccessoryFields(m.body, original?.id);
}

async function openDetail(p) {
  const map = stockByProduct();
  const s = safetyStatus(p, map);
  const entry = map.get(p.id) || { byWarehouse: {} };
  const m = openModal({
    title: `${p.name}`,
    wide: true,
    body: `
      <dl class="dl">
        <dt>제품ID</dt><dd>${escapeHtml(p.id)}</dd>
        <dt>모델코드</dt><dd>${escapeHtml(p.groupId || '–')} · 사전 상품명 ${state.dictionary.filter((d) => d.modelCode && d.modelCode === p.groupId).length}개</dd>
        <dt>구분</dt><dd>${kindOf(p) === '악세사리' ? `<span class="chip acc">악세사리</span> ${p.parentModel ? `본제품 ${escapeHtml(p.parentModel)}` : ''}` : '본제품'}${kindOf(p) === '본제품' ? (() => { const acc = state.products.filter((x) => x.parentModel && x.parentModel === p.groupId); return acc.length ? ` · 딸린 악세사리: ${acc.map((x) => escapeHtml(x.groupId)).join(', ')}` : ''; })() : ''}</dd>
        <dt>바코드</dt><dd>${escapeHtml(p.barcode || '–')}</dd>
        <dt>브랜드 / 분류</dt><dd>${escapeHtml(codeName('BRAND', p.brandCode))} / ${escapeHtml(codeName('CATEGORY', p.categoryCode))}</dd>
        <dt>상태</dt><dd>${statusChips(p, s)}</dd>
        <dt>안전재고</dt><dd>전체 ${fmtNumber(p.safetyStock)} · 기준창고 ${fmtNumber(p.baseSafetyStock)}</dd>
        <dt>비고</dt><dd>${escapeHtml(p.note || '–')}</dd>
        <dt>등록</dt><dd>${escapeHtml(p.createdAt)} · ${escapeHtml(p.createdBy)}</dd>
        <dt>최종 수정</dt><dd>${escapeHtml(p.updatedAt)} · ${escapeHtml(p.updatedBy)} (버전 ${p.version})</dd>
      </dl>
      <h3 class="section-title">창고별 재고 (합계 ${fmtNumber(s.total)})</h3>
      <div class="table-wrap"><table class="data"><thead><tr><th>창고</th><th class="r">수량</th></tr></thead><tbody>
        ${state.warehouses.map((w) => `<tr><td>${escapeHtml(w.name)}${w.isBase === 'Y' ? ' <span class="chip info">기준</span>' : ''}</td><td class="r num">${fmtNumber(entry.byWarehouse[w.id] || 0)}</td></tr>`).join('')}
      </tbody></table></div>
      <h3 class="section-title">변경 이력</h3>
      <div data-history><div class="loading"><div class="spinner"></div></div></div>`,
    actions: [
      { label: '닫기' },
      ...(kindOf(p) === '본제품' && p.groupId ? [{ label: '이 제품 악세사리 추가', onClick: () => { setTimeout(() => openProductForm(null, { categoryCode: ACC_CATEGORY, brandCode: p.brandCode, parentModel: p.groupId }), 0); } }] : []),
      { label: '수정', variant: 'primary', onClick: () => { setTimeout(() => openProductForm(p), 0); } },
    ],
  });
  try {
    const logs = await readLogsFor(p.id);
    const box = m.body.querySelector('[data-history]');
    if (box) {
      box.innerHTML = logs.length
        ? logs.map((l) => `<div class="list-row"><div class="grow">${escapeHtml(l.detail)}<div class="td-sub">${escapeHtml(l.at)} · ${escapeHtml(l.user)}</div></div></div>`).join('')
        : '<p class="td-sub">기록된 변경 이력이 없습니다.</p>';
    }
  } catch (e) {
    const box = m.body.querySelector('[data-history]');
    if (box) box.innerHTML = `<div class="notice error">이력을 불러오지 못했습니다: ${escapeHtml(e.message)}</div>`;
  }
}

// ---------- 엑셀 일괄 수정 ----------
async function downloadTemplate() {
  const header = BULK_COLUMNS.map((c) => c.header);
  const rows = bulkTemplateRows();
  try {
    await downloadXlsx(`제품_일괄수정_양식_${dateString()}.xlsx`, header, rows, { textCols: [0, 1, 2], sheetName: '제품', widths: [10, 18, 16, 40, 10, 14, 9, 14, 8, 20] });
  } catch (e) {
    // 엑셀 도구를 못 불러오면 CSV로 (바코드는 ="…" 로 감싸 엑셀이 숫자로 바꾸지 않게)
    const textify = (v) => (v ? `="${v}"` : '');
    downloadText(`제품_일괄수정_양식_${dateString()}.csv`, toCsv(header.map((h, i) => ({ label: h, value: (r) => (i <= 2 ? textify(r[i]) : r[i]) })), rows));
    toast('엑셀 도구를 불러오지 못해 CSV 양식으로 받았습니다.', '');
  }
}

function openBulk() {
  const m = openModal({
    title: '제품 엑셀 일괄 수정',
    wide: true,
    body: `
      <ol style="margin-top:0;padding-left:20px">
        <li><button class="btn sm" type="button" data-template>양식 받기</button> 지금 제품 목록이 들어 있는 엑셀 파일을 받습니다.</li>
        <li>엑셀에서 바코드, 안전재고, 제품명 등을 고칩니다. 새 제품은 맨 아래에 <strong>제품ID를 비우고</strong> 추가하세요. 제품ID와 열 이름은 바꾸지 마세요.</li>
        <li><label class="btn sm" style="cursor:pointer">고친 파일 올리기<input type="file" accept=".xlsx,.xls,.csv,.txt" data-file hidden></label> 바뀐 내용을 먼저 보여 드리고, 확인하면 반영합니다.</li>
      </ol>
      <p class="td-sub">브랜드와 분류는 코드표의 이름 그대로(예: 프로펠, 고압세척기), 사용여부는 Y 또는 N. 비워 둔 열은 바꾸지 않습니다.</p>
      <div data-preview></div>`,
    actions: [{ label: '닫기' }],
  });
  const box = m.body.querySelector('[data-preview]');
  m.body.querySelector('[data-template]').addEventListener('click', downloadTemplate);
  m.body.querySelector('[data-file]').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    box.innerHTML = '<div class="loading"><div class="spinner"></div>파일을 읽는 중</div>';
    try {
      const { rows } = await readTableFile(file);
      const pv = bulkPreview(rows);
      const diffText = (c) => c.diffs.map((d) => `<div><span class="td-sub">${escapeHtml(d.label)}</span> ${escapeHtml(String(d.from ?? '') || '(없음)')} → <strong>${escapeHtml(String(d.to ?? '') || '(없음)')}</strong></div>`).join('');
      box.innerHTML = `
        <div class="kpis">
          <div class="card kpi"><div class="label">수정</div><div class="value num">${fmtNumber(pv.changes.length)}</div></div>
          <div class="card kpi"><div class="label">새 제품</div><div class="value num">${fmtNumber(pv.creates.length)}</div></div>
          <div class="card kpi"><div class="label">변경 없음</div><div class="value num">${fmtNumber(pv.unchanged)}</div></div>
          <div class="card kpi ${pv.errors.length ? 'alert' : ''}"><div class="label">오류 (반영 안 함)</div><div class="value num">${fmtNumber(pv.errors.length)}</div></div>
        </div>
        ${pv.errors.length ? `<div class="notice error">오류가 있는 행은 건너뜁니다. 고친 뒤 다시 올리면 됩니다.</div>
          <div class="table-wrap"><table class="data"><thead><tr><th>행</th><th>제품ID</th><th>문제</th></tr></thead><tbody>
          ${pv.errors.slice(0, 50).map((x) => `<tr><td>${x.rowNo}</td><td>${escapeHtml(x.id || '(새 제품)')}</td><td style="white-space:normal">${escapeHtml(x.msg)}</td></tr>`).join('')}</tbody></table></div>` : ''}
        ${pv.changes.length || pv.creates.length ? `<h3 class="section-title">반영할 내용</h3><div class="table-wrap"><table class="data"><thead><tr><th>제품</th><th>바뀌는 것</th></tr></thead><tbody>
          ${pv.changes.slice(0, 100).map((c) => `<tr><td><div class="td-main">${escapeHtml(c.product.id)}</div><div class="td-sub">${escapeHtml(c.product.groupId || '')}</div></td><td style="white-space:normal">${diffText(c)}</td></tr>`).join('')}
          ${pv.creates.slice(0, 50).map((c) => `<tr><td><span class="chip info">새 제품</span></td><td style="white-space:normal">${escapeHtml(c.next.groupId || '')} ${escapeHtml(c.next.name)}</td></tr>`).join('')}
          </tbody></table></div>${pv.changes.length > 100 ? `<p class="td-sub">외 ${pv.changes.length - 100}건</p>` : ''}
          <div class="actions-bar"><span class="spacer"></span><button class="btn primary" type="button" data-apply>${fmtNumber(pv.changes.length + pv.creates.length)}건 반영</button></div>`
    : '<div class="notice">반영할 변경이 없습니다.</div>'}`;
      box.querySelector('[data-apply]')?.addEventListener('click', async (ev) => {
        ev.target.disabled = true;
        try {
          const r = await bulkApply(pv);
          toast(`수정 ${r.updated}건, 새 제품 ${r.created}건을 반영했습니다.${r.conflicts.length ? ` 다른 사람이 먼저 고친 ${r.conflicts.length}건은 건너뛰었습니다.` : ''}`, 'success');
          m.close();
        } catch (err) { m.setError(err.message); ev.target.disabled = false; }
      });
    } catch (err) { box.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; }
  });
}

function exportCsv() {
  const base = baseWarehouse();
  const rows = filtered();
  const csv = toCsv([
    { label: '제품ID', value: (r) => r.p.id }, { label: '모델코드', value: (r) => r.p.groupId }, { label: '바코드', value: (r) => r.p.barcode },
    { label: '제품명', value: (r) => r.p.name }, { label: '브랜드', value: (r) => codeName('BRAND', r.p.brandCode) },
    { label: '분류', value: (r) => codeName('CATEGORY', r.p.categoryCode) }, { label: '전체재고', value: (r) => r.s.total },
    { label: `${base?.name || '기준창고'}재고`, value: (r) => r.s.base }, { label: '안전재고', value: (r) => r.p.safetyStock },
    { label: '기준창고안전재고', value: (r) => r.p.baseSafetyStock },
    { label: '상태', value: (r) => (r.p.active === 'N' ? '사용중지' : [r.s.soldOut && '품절', r.s.totalLow && !r.s.soldOut && '전체부족', r.s.baseLow && '기준창고부족'].filter(Boolean).join(' ') || '정상') },
    { label: '사용여부', value: (r) => r.p.active }, { label: '비고', value: (r) => r.p.note },
  ], rows);
  downloadText(`제품목록_${dateString()}.csv`, csv);
}

export default {
  title: '제품관리',
  render(el, params) {
    if (params.has('q')) { filters = { ...filters, q: params.get('q'), active: '' }; page = 1; }
    if (params.has('stock')) { filters = { ...filters, stock: params.get('stock'), active: 'Y' }; page = 1; }
    const base = baseWarehouse();
    el.innerHTML = `
      <div class="page-head"><div><h2>제품관리</h2><p>제품 기본정보와 안전재고를 관리합니다. 제품은 삭제하지 않고 사용 중지합니다.</p></div>
        <span class="spacer"></span>
        <button class="btn" data-act="bulk">엑셀 일괄 수정</button>
        <button class="btn" data-act="csv">엑셀 다운로드</button>
        <button class="btn" data-act="print">인쇄</button>
        <button class="btn" data-act="newacc">악세사리 등록</button>
        <button class="btn primary" data-act="new">제품 등록</button></div>
      <div class="card">
        <div class="tabs"><button data-view="list">제품 목록</button><button data-view="acc">악세사리 (브랜드·제품별)</button></div>
        <div class="toolbar">
          <input class="input grow" type="search" name="q" placeholder="제품명, 모델코드, 바코드, 제품ID" value="${escapeHtml(filters.q)}" aria-label="제품 검색">
          <select class="input" name="brand" aria-label="브랜드">${options('BRAND', filters.brand, '전체 브랜드')}</select>
          <select class="input" name="category" aria-label="분류">${options('CATEGORY', filters.category, '전체 분류')}</select>
          <select class="input" name="kind" aria-label="구분"><option value="">본제품+악세사리</option><option value="본제품" ${filters.kind === '본제품' ? 'selected' : ''}>본제품만</option><option value="악세사리" ${filters.kind === '악세사리' ? 'selected' : ''}>악세사리만</option></select>
          <select class="input" name="stock" aria-label="재고 상태">
            <option value="">전체 재고 상태</option>
            <option value="low" ${filters.stock === 'low' ? 'selected' : ''}>안전재고 미달 (전체)</option>
            <option value="total" ${filters.stock === 'total' ? 'selected' : ''}>전체 합계 부족</option>
            <option value="base" ${filters.stock === 'base' ? 'selected' : ''}>${escapeHtml(base?.name || '기준창고')} 부족</option>
            <option value="zero" ${filters.stock === 'zero' ? 'selected' : ''}>품절</option>
          </select>
          <select class="input" name="active" aria-label="사용여부">
            <option value="Y" ${filters.active === 'Y' ? 'selected' : ''}>사용 중</option>
            <option value="N" ${filters.active === 'N' ? 'selected' : ''}>사용 중지</option>
            <option value="" ${filters.active === '' ? 'selected' : ''}>전체</option>
          </select>
          <label class="td-sub" style="display:flex;gap:4px;align-items:center"><input type="checkbox" data-names ${showNames ? 'checked' : ''}> 제품명 보기</label>
        </div>
        <div data-table></div>
      </div>`;

    const tableEl = el.querySelector('[data-table]');
    const drawAccessories = () => {
      const map = stockByProduct();
      const q = filters.q.trim().toLowerCase();
      const accs = state.products.filter((x) => kindOf(x) === '악세사리' && (!filters.active || x.active === filters.active) && (!filters.brand || x.brandCode === filters.brand)
        && (!q || [x.groupId, x.name, x.barcode, x.parentModel].some((v) => String(v || '').toLowerCase().includes(q))));
      const mainOf = (m) => state.products.find((x) => x.groupId === m);
      const brands = new Map();
      accs.forEach((a) => {
        const parent = a.parentModel ? mainOf(a.parentModel) : null;
        const b = a.brandCode;
        if (!brands.has(b)) brands.set(b, new Map());
        const key = parent ? parent.groupId : '';
        if (!brands.get(b).has(key)) brands.get(b).set(key, []);
        brands.get(b).get(key).push(a);
      });
      const rowsHtml = (list) => list.sort((a, b) => a.groupId.localeCompare(b.groupId)).map((a) => {
        const st = map.get(a.id)?.total || 0;
        return `<tr class="${a.active === 'N' ? 'inactive' : ''}"><td><span class="td-main">${escapeHtml(a.groupId || a.id)}</span><div class="td-sub">${escapeHtml(a.barcode || a.id)}</div></td><td style="white-space:normal">${escapeHtml(a.name.slice(0, 60))}</td>
          <td class="r num ${st < 0 ? 'diff-neg' : ''}">${fmtNumber(st)}</td><td class="r td-sub">${fmtNumber(a.safetyStock)}</td><td class="r"><button class="btn sm" data-edit="${escapeHtml(a.id)}">수정</button></td></tr>`;
      }).join('');
      tableEl.innerHTML = accs.length ? [...brands.entries()].sort((a, b) => codeName('BRAND', a[0]).localeCompare(codeName('BRAND', b[0]))).map(([b, groups]) => `
        <div class="acc-brand"><h3>${escapeHtml(codeName('BRAND', b))} <span class="td-sub">악세사리 ${fmtNumber([...groups.values()].reduce((n, l) => n + l.length, 0))}개</span></h3>
        ${[...groups.entries()].sort((x, y) => (x[0] === '' ? 1 : y[0] === '' ? -1 : x[0].localeCompare(y[0]))).map(([pm, list]) => {
    const parent = pm ? mainOf(pm) : null;
    return `<div class="acc-group"><div class="acc-head">${parent ? `<strong>${escapeHtml(parent.groupId)}</strong> <span class="td-sub">${escapeHtml(parent.name.slice(0, 40))}</span>` : `<strong>${escapeHtml(codeName('BRAND', b))} 공용</strong> <span class="td-sub">특정 제품에 묶이지 않은 악세사리</span>`}
            <span class="spacer"></span><button class="btn sm" data-addacc="${escapeHtml(`${b}|${pm}`)}">＋ 악세사리 추가</button></div>
            <div class="table-wrap"><table class="data"><thead><tr><th>모델코드</th><th>제품명</th><th class="r">재고</th><th class="r">안전</th><th></th></tr></thead><tbody>${rowsHtml(list)}</tbody></table></div></div>`;
  }).join('')}</div>`).join('')
        : '<div class="empty"><strong>등록된 악세사리가 없습니다</strong>"악세사리 등록"을 누르고 브랜드와 본제품을 골라 등록하세요.</div>';
    };
    const draw = () => {
      el.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === productView)));
      if (productView === 'acc') { drawAccessories(); return; }
      const rows = filtered();
      renderTable(tableEl, {
        rows,
        page,
        pageSize: UI.pageSize,
        onPage: (n) => { page = n; draw(); },
        rowClass: (r) => (r.p.active === 'N' ? 'inactive' : ''),
        empty: state.products.length
          ? '<strong>조건에 맞는 제품이 없습니다</strong>검색어나 필터를 바꿔 보세요.'
          : '<strong>등록된 제품이 없습니다</strong>오른쪽 위 "제품 등록"으로 첫 제품을 추가하세요.',
        columns: [
          { label: '모델코드', html: (r) => `<span class="td-main" title="${escapeHtml(r.p.name)}">${escapeHtml(r.p.groupId || '–')}</span>${kindOf(r.p) === '악세사리' ? ' <span class="chip acc">악세사리</span>' : ''}<div class="td-sub">${escapeHtml(r.p.id)}${r.p.barcode ? ` · ${escapeHtml(r.p.barcode)}` : ''}</div>` },
          ...(showNames ? [{ label: '제품명', html: (r) => `<span style="white-space:normal;display:inline-block;max-width:340px">${escapeHtml(r.p.name)}</span>` }] : []),
          { label: '브랜드', html: (r) => escapeHtml(codeName('BRAND', r.p.brandCode)) },
          { label: '분류', html: (r) => escapeHtml(codeName('CATEGORY', r.p.categoryCode)) },
          { label: '전체재고', align: 'r', html: (r) => `<span class="num">${fmtNumber(r.s.total)}</span><div class="td-sub">안전 ${fmtNumber(r.p.safetyStock)}</div>` },
          { label: `${base?.name || '기준창고'}재고`, align: 'r', html: (r) => `<span class="num">${fmtNumber(r.s.base)}</span><div class="td-sub">안전 ${fmtNumber(r.p.baseSafetyStock)}</div>` },
          { label: '상태', html: (r) => statusChips(r.p, r.s) },
          { label: '', align: 'r', html: (r) => `<button class="btn sm" data-detail="${escapeHtml(r.p.id)}">상세</button> <button class="btn sm" data-edit="${escapeHtml(r.p.id)}">수정</button> <button class="btn sm ${r.p.active === 'N' ? '' : 'danger'}" data-toggle="${escapeHtml(r.p.id)}">${r.p.active === 'N' ? '재사용' : '중지'}</button>` },
        ],
      });
    };
    draw();

    let timer = null;
    el.querySelector('[data-names]').addEventListener('change', (e) => { showNames = e.target.checked; draw(); });
    el.querySelector('.toolbar').addEventListener('input', (e) => {
      const { name, value } = e.target;
      if (!(name in filters)) return;
      clearTimeout(timer);
      timer = setTimeout(() => { filters[name] = value; page = 1; draw(); }, name === 'q' ? 200 : 0);
    });
    el.addEventListener('click', async (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const find = (id) => state.products.find((p) => p.id === id);
      if (btn.dataset.view) { productView = btn.dataset.view; page = 1; draw(); return; }
      if (btn.dataset.addacc) { const [b, pm] = btn.dataset.addacc.split('|'); openProductForm(null, { categoryCode: ACC_CATEGORY, brandCode: b, parentModel: pm }); return; }
      if (btn.dataset.act === 'newacc') openProductForm(null, { categoryCode: ACC_CATEGORY, brandCode: filters.brand || '' });
      else if (btn.dataset.act === 'new') openProductForm(null);
      else if (btn.dataset.act === 'csv') exportCsv();
      else if (btn.dataset.act === 'bulk') openBulk();
      else if (btn.dataset.act === 'print') window.print();
      else if (btn.dataset.detail) openDetail(find(btn.dataset.detail));
      else if (btn.dataset.edit) openProductForm(find(btn.dataset.edit));
      else if (btn.dataset.toggle) {
        const p = find(btn.dataset.toggle);
        const stop = p.active !== 'N';
        const ok = await confirmDialog(stop
          ? `${p.name} 제품을 사용 중지할까요? 재고와 이력은 그대로 남고, 새 거래에서만 선택할 수 없게 됩니다.`
          : `${p.name} 제품을 다시 사용할까요?`, { confirmLabel: stop ? '사용 중지' : '재사용', danger: stop });
        if (!ok) return;
        btn.disabled = true;
        try { await setProductActive(p, stop ? 'N' : 'Y'); toast(stop ? '사용 중지했습니다.' : '다시 사용합니다.', 'success'); }
        catch (err) { toast(err.message, 'error'); btn.disabled = false; }
      }
    });
    unsubscribe = onStateChange(draw);
    // 상단 검색 미리보기에서 고른 제품은 바로 상세를 엶
    if (params.has('open')) { const p0 = state.products.find((x) => x.id === params.get('open')); if (p0) openDetail(p0); }
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
