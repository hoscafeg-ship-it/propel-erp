// 대여 패널 — 회사 "대여 리스트" (장비 한 대 = 품목코드) 기준
import { state, onStateChange } from '../core/state.js';
import { offerLabel } from '../components/unitLabel.js';
import { escapeHtml, fmtNumber, formatPhone, dateString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast, confirmDialog } from '../components/modal.js';
import { codeOptions, warehouseOptions } from '../components/formParts.js';
import { resolve } from '../services/dictionaryService.js';
import { codeName } from '../services/dbService.js';
import { allowingNegative } from '../components/stockGuard.js';
import {
  rentalFleet, startRental, returnRental, loadRentals, loadRentalItems, updateRentalItem, createRentalItem, itemHistory,
  ITEM_FIELDS, CONDITIONS, previewRentalItemImport, applyRentalItemImport, exportRentalSheet, deleteRentalItem, restoreRentalItem,
} from '../services/rentalService.js';
import { readTableFile, downloadWorkbook } from '../utils/fileReader.js';

const f = { tab: 'list', q: '', midCat: '', subCat: '', location: '', status: '' };
let page = 1; let unsubscribe = null; let fleet = [];
const STATUS_CLASS = { '대여 가능': 'ok', '대여 중': 'info', '반납 지남': 'danger', '검수 중': 'warn', '고장·수리': 'warn', '실물 없음': 'mute', 폐기: 'mute' };
const chip = (s) => `<span class="chip ${STATUS_CLASS[s] || 'mute'}">${escapeHtml(s)}</span>`;
const won = (v) => (/^\d+$/.test(String(v)) ? `${Number(v).toLocaleString('ko-KR')}원` : escapeHtml(v || ''));
const plusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dateString(d); };
const uniq = (k) => [...new Set(fleet.map((x) => x.item[k]).filter(Boolean))].sort();

function filtered() {
  const t = f.q.trim().toLowerCase();
  return fleet.filter((x) => (!f.midCat || x.item.midCat === f.midCat) && (!f.subCat || x.item.subCat === f.subCat) && (!f.location || x.item.location === f.location)
    && (!f.status || x.status === f.status)
    && (!t || [x.item.code, x.item.model, x.item.item, x.item.shopName, x.item.mgmtName, x.item.brand, x.item.location, x.active?.renter].some((v) => String(v || '').toLowerCase().includes(t))))
    .sort((a, b) => a.item.code.localeCompare(b.item.code));
}

function itemFormHtml(it = {}) {
  const field = ([k, l]) => {
    if (k === 'exists') return `<label class="field"><span>${l}</span><select class="input" name="exists"><option value="O">O (실물 있음)</option><option value="X" ${it.exists === 'X' ? 'selected' : ''}>X (실물 없음)</option></select></label>`;
    if (k === 'condition') return `<label class="field"><span>${l}</span><select class="input" name="condition">${CONDITIONS.map((c) => `<option ${c === (it.condition || '정상') ? 'selected' : ''}>${c}</option>`).join('')}</select></label>`;
    if (k === 'active') return `<label class="field"><span>${l}</span><select class="input" name="active"><option value="Y">사용</option><option value="N" ${it.active === 'N' ? 'selected' : ''}>목록에서 숨김</option></select></label>`;
    if (k === 'note') return `<label class="field full"><span>${l}</span><input class="input" name="note" value="${escapeHtml(it.note || '')}"></label>`;
    return `<label class="field"><span>${l}</span><input class="input" name="${k}" value="${escapeHtml(it[k] || '')}"></label>`;
  };
  return `<div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">${ITEM_FIELDS.map(field).join('')}</div>`;
}
const readForm = (root) => Object.fromEntries([...root.querySelectorAll('[name]')].map((el) => [el.name, el.value]));

function openRent(x) {
  const it = x.item;
  openModal({
    title: `대여 · ${it.code} ${it.model}`,
    body: `<p class="td-sub" style="margin-top:0">${escapeHtml(it.item)} ${escapeHtml(it.spec)} · 위치 ${escapeHtml(it.location || '–')}${[['일', it.priceDay], ['3일', it.price3Day], ['월', it.priceMonth]].filter(([, v]) => v).map(([k, v], i) => `${i ? ' / ' : ' · 대여비 '}${k} ${won(v)}`).join('')}${it.deposit ? ` · 보증금 ${won(it.deposit)}` : ''}</p>
      <div class="form-grid">
        <label class="field"><span>대여자 <em>*</em></span><input class="input" name="renter" maxlength="40"></label>
        <label class="field"><span>연락처</span><input class="input" name="mobile" maxlength="30" inputmode="tel"></label>
        <label class="field full"><span>주소</span><input class="input" name="address" maxlength="200"></label>
        <label class="field"><span>상호</span><select class="input" name="companyCode">${codeOptions('COMPANY', '', { allLabel: '(선택 안 함)' })}</select></label>
        <label class="field"><span>주문경로</span><input class="input" name="channel" maxlength="40" placeholder="스마트스토어, 전화 등"></label>
        <label class="field"><span>주문번호</span><input class="input" name="orderNo" maxlength="60"></label>
        <label class="field"><span>대여일</span><input class="input" type="date" name="startDate" value="${dateString()}"></label>
        <label class="field"><span>반납 예정일</span><input class="input" type="date" name="dueDate" value="${plusDays(1)}"></label>
        <label class="field full"><span>메모</span><input class="input" name="memo" maxlength="200"></label>
      </div>`,
    actions: [{ label: '취소' }, {
      label: '대여 등록', variant: 'primary', submit: true,
      async onClick({ body }) { const r = await startRental(it, readForm(body)); toast(`대여 등록했습니다 (${r.id}).`, 'success'); return true; },
    }],
  });
}

function openReturn(x) {
  const r = x.active;
  openModal({
    title: `반납 · ${x.item.code} ${x.item.model}`,
    body: `<p style="margin-top:0">${escapeHtml(r.renter)} · ${escapeHtml(r.startDate)} ~ ${escapeHtml(r.dueDate)}${x.overdue ? ' <span class="chip danger">반납 지남</span>' : ''}</p>
      <div class="form-grid">
        <label class="field"><span>반납일</span><input class="input" type="date" name="date" value="${dateString()}"></label>
        <label class="field"><span>상태</span><select class="input" name="cond"><option value="정상">정상 → 바로 다시 대여 가능</option><option value="이상">이상 → 검수 대기</option></select></label>
        <label class="field full"><span>이상 내용</span><input class="input" name="symptom" maxlength="200"></label>
      </div>`,
    actions: [{ label: '닫기' }, {
      label: '대여 취소 (잘못 등록)', variant: 'danger',
      async onClick() {
        const { askReason } = await import('../components/unitActions.js');
        const why = await askReason(`대여 취소 · ${r.id}`, '장비나 고객을 잘못 골라 등록했을 때 씁니다. 대여 기록은 "취소"로 남고 장비는 다시 대여 가능해집니다. 실제로 돌려받았다면 "반납 처리"를 쓰세요.');
        if (!why) return false;
        const { undoStartRental } = await import('../services/undoService.js');
        await undoStartRental(r, why);
        toast(`${r.id} 대여를 취소했습니다.`, 'success');
        return true;
      },
    }, {
      label: '반납 처리', variant: 'primary', submit: true,
      async onClick({ body }) { const v = readForm(body); const s = await returnRental(r, { returnedDate: v.date, condition: v.cond, symptom: v.symptom.trim() }); toast(s.inspectionId ? `반납 처리하고 검수로 보냈습니다 (${s.inspectionId}).` : '반납 처리했습니다.', 'success'); return true; },
    }],
  });
}

async function openItem(x) {
  const it = x.item;
  const acts = `${x.available ? '<button class="btn sm primary" type="button" data-rent>대여</button>' : x.active ? '<button class="btn sm" type="button" data-return>반납</button>' : ''}${x.active || x.inspecting ? '' : ' <button class="btn sm danger" type="button" data-del>장비 삭제</button>'}`;
  const m = openModal({
    title: `${it.code} · ${it.model || it.item}`, wide: true,
    body: `<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px">${chip(x.status)}${x.active ? `<span class="td-sub">${escapeHtml(x.active.renter)} · ${escapeHtml(x.active.startDate)} ~ ${escapeHtml(x.active.dueDate)}</span>` : ''}<span style="flex:1"></span>${acts}</div>
      ${itemFormHtml(it)}
      <label class="field" style="margin-top:10px"><span>바꾼 이유 (가격·상태 변경 때 이력에 남음)</span><input class="input" data-reason maxlength="200"></label>
      <h3 class="section-title">이력</h3><div data-hist><div class="loading"><div class="spinner"></div></div></div>`,
    actions: [{ label: '닫기' }, ...(it.active !== 'N' ? [{
      label: '중고 자산으로 돌리기',
      async onClick() { setTimeout(() => openToAsset(it), 0); return true; },
    }] : []), {
      label: '물건 카드 (이력·되돌리기)',
      async onClick() { const { openUnit } = await import('../components/unitView.js'); setTimeout(() => openUnit(it.code), 0); return true; },
    }, {
      label: '저장', variant: 'primary',
      async onClick({ body }) { await updateRentalItem(it, readForm(body.querySelector('.form-grid')), body.querySelector('[data-reason]').value.trim()); toast('저장했습니다.', 'success'); return true; },
    }],
  });
  m.body.querySelector('[data-rent]')?.addEventListener('click', () => { m.close(); setTimeout(() => openRent(x), 0); });
  m.body.querySelector('[data-return]')?.addEventListener('click', () => { m.close(); setTimeout(() => openReturn(x), 0); });
  m.body.querySelector('[data-del]')?.addEventListener('click', async () => {
    if (!(await confirmDialog(`${it.code} ${it.model || it.item}을(를) 삭제할까요? 목록에서 빠지고, 대여·변경 이력은 남습니다. "삭제한 장비"에서 되살릴 수 있습니다.`, { confirmLabel: '삭제', danger: true }))) return;
    try { await deleteRentalItem(it, m.body.querySelector('[data-reason]').value.trim()); toast(`${it.code}을(를) 삭제했습니다.`, 'success'); m.close(); } catch (err) { m.setError(err.message); }
  });
  const h = await itemHistory(it.code);
  const box = m.body.querySelector('[data-hist]');
  if (box) {
    box.innerHTML = h.logs.length ? h.logs.slice(0, 60).map((l) => `<div class="list-row"><div class="grow"><strong>${escapeHtml(l.event)}</strong>${l.field ? ` · ${escapeHtml(l.field)} ${escapeHtml(l.before || '(없음)')} → ${escapeHtml(l.after || '(없음)')}` : l.after ? ` ${escapeHtml(l.after)}` : ''}${l.reason ? ` · ${escapeHtml(l.reason)}` : ''}<div class="td-sub">${escapeHtml(l.at)}</div></div></div>`).join('') : '<p class="td-sub">이력이 없습니다.</p>';
  }
}

function openNewItem() {
  const m = openModal({
    title: '대여 장비 등록', wide: true,
    body: `<label class="field" style="max-width:280px;margin-bottom:12px"><span>품목코드 <em>*</em></span><input class="input" name="code" placeholder="예: 대여003-007"></label>
      <div class="card" style="padding:10px 12px;margin-bottom:12px;background:var(--surface-2)">
        <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" data-fromstock> 일반 재고에서 꺼내서 대여용으로 씀 (재고 −1)</label>
        <div class="form-grid" data-stockpart hidden style="margin-top:8px">
          <label class="field"><span>재고 제품 (모델코드·바코드) *</span><input class="input" data-stockmodel autocomplete="off"><span class="hint" data-stockhint></span></label>
          <label class="field"><span>꺼낼 창고 *</span><select class="input" data-stockwh>${warehouseOptions()}</select></label>
        </div>
        <p class="td-sub" style="margin:6px 0 0">새로 사 온 대여 전용 장비면 체크하지 마세요. 재고에 있던 제품을 대여로 돌리면 체크해야 재고 수량이 맞습니다.</p>
      </div>${itemFormHtml({})}`,
    actions: [{ label: '취소' }, {
      label: '등록', variant: 'primary', submit: true,
      async onClick({ body }) {
        let fromStock = null;
        if (body.querySelector('[data-fromstock]').checked) {
          const p = resolve(body.querySelector('[data-stockmodel]').value).product;
          if (!p) throw new Error('재고에서 꺼낼 제품을 찾지 못했습니다. 모델코드를 확인해 주세요.');
          fromStock = { productId: p.id, warehouseId: body.querySelector('[data-stockwh]').value };
        }
        const r = await allowingNegative((neg) => createRentalItem(readForm(body), { fromStock: fromStock && { ...fromStock, allowNegative: neg } }));
        toast(`${r.code}을(를) 등록했습니다.`, 'success'); setTimeout(() => offerLabel(r.code, '대여 장비를 등록했습니다.'), 300); return true; },
    }],
  });
  bindFromStock(m);
}

/** 대여를 그만둔 장비 → 중고·리퍼 자산 (팔거나 전시용). 라벨은 대여 장비 라벨 그대로 */
function openToAsset(it) {
  const p0 = state.products.find((p) => p.id === it.productId);
  const m = openModal({
    title: `중고 자산으로 돌리기 · ${it.code}`,
    body: `<p style="margin-top:0">대여를 그만두고 이 장비를 판매하거나 전시용으로 쓸 때 씁니다. 장비는 "사용 안 함"이 되고 리퍼·중고 자산으로 새로 보유됩니다. 붙어 있는 라벨(${escapeHtml(it.code)})은 그대로 씁니다.</p>
      <div class="form-grid">
        <label class="field"><span>어떤 제품인가요? (모델코드) *</span><input class="input" name="model" value="${escapeHtml(p0?.groupId || it.model || '')}" autocomplete="off"><span class="hint" data-hint></span></label>
        <label class="field"><span>둘 창고 *</span><select class="input" name="wh">${warehouseOptions()}</select></label>
        <label class="field"><span>자산 상태</span><select class="input" name="status">${codeOptions('ASSET_STATUS', 'USED', { only: ['USED', 'REFURB', 'DISPLAY', 'ETC'] })}</select></label>
        <label class="field full"><span>사유</span><input class="input" name="reason" maxlength="200" placeholder="예: 대여 수요 없음, 외관 사용감"></label>
      </div>`,
    actions: [{ label: '취소' }, {
      label: '자산으로 돌리기', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = (n) => body.querySelector(`[name=${n}]`).value.trim();
        const p = resolve(v('model')).product;
        if (!p) throw new Error('제품을 찾지 못했습니다. 모델코드를 확인하거나 "새 제품 등록"을 눌러 주세요.');
        const { convertRentalToAsset } = await import('../services/rentalService.js');
        const a = await convertRentalToAsset(it, { productId: p.id, warehouseId: v('wh'), status: v('status'), reason: v('reason') });
        toast(`${it.code} → 자산 ${a.id} (${codeName('ASSET_STATUS', a.status)}). 라벨은 그대로 쓰세요.`, 'success');
        return true;
      },
    }],
  });
  const inp = m.body.querySelector('[name=model]');
  const show = () => { const p = resolve(inp.value).product; m.body.querySelector('[data-hint]').textContent = p ? p.name.slice(0, 40) : (inp.value ? '제품을 찾지 못했습니다' : ''); };
  inp.addEventListener('input', show); show();
  import('../components/newProduct.js').then(({ newProductLink }) => newProductLink(inp, { note: '대여 장비 자산 전환에서 등록' }));
}

function bindFromStock(m) {
  const box = m.body.querySelector('[data-fromstock]'); if (!box) return;
  box.addEventListener('change', () => { m.body.querySelector('[data-stockpart]').hidden = !box.checked; });
  m.body.querySelector('[data-stockmodel]').addEventListener('input', (e) => {
    const p = resolve(e.target.value).product;
    m.body.querySelector('[data-stockhint]').textContent = p ? `${p.name.slice(0, 30)} · 재고 ${state.stock.filter((x) => x.productId === p.id).reduce((a, x) => a + x.qty, 0)}개` : (e.target.value ? '제품을 찾지 못했습니다' : '');
  });
}

function openImport() {
  const m = openModal({
    title: '대여 리스트 가져오기', wide: true,
    body: `<p style="margin-top:0">지금까지 쓰던 "대여 리스트" 엑셀을 올리세요. '대여' 시트의 품목코드마다 장비 한 대로 등록하고, 이미 있는 장비는 바뀐 칸만 고칩니다(바뀐 내용은 이력에 남음).</p>
      <label class="btn primary" style="cursor:pointer">파일 고르기<input type="file" accept=".xlsx,.xls" data-file hidden></label><div data-pv style="margin-top:12px"></div>`,
    actions: [{ label: '닫기' }],
  });
  m.body.querySelector('[data-file]').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const box = m.body.querySelector('[data-pv]');
    box.innerHTML = '<div class="loading"><div class="spinner"></div>읽는 중</div>';
    try {
      await loadRentalItems();
      const pv = previewRentalItemImport((await readTableFile(file)).sheets);
      box.innerHTML = `<div class="kpis"><div class="card kpi"><div class="label">새 장비</div><div class="value num">${fmtNumber(pv.add.length)}</div></div>
        <div class="card kpi"><div class="label">바뀐 장비</div><div class="value num">${fmtNumber(pv.change.length)}</div></div>
        <div class="card kpi"><div class="label">그대로</div><div class="value num">${fmtNumber(pv.same)}</div></div>
        <div class="card kpi ${pv.dupCodes.length + pv.noCode ? 'alert' : ''}"><div class="label">건너뜀</div><div class="value num">${fmtNumber(pv.dupCodes.length + pv.noCode)}</div><div class="sub">품목코드 없음 ${pv.noCode} · 코드 중복 ${pv.dupCodes.length}</div></div></div>
        ${pv.dupCodes.length ? `<div class="notice warn">리스트에 같은 품목코드가 두 번 이상 있습니다. 처음 줄만 가져왔으니 코드를 확인해 주세요: ${escapeHtml([...new Set(pv.dupCodes)].join(', '))}</div>` : ''}
        ${pv.change.length ? `<p class="td-sub">바뀌는 예: ${pv.change.slice(0, 5).map((c) => `${escapeHtml(c.row.code)} (${c.diff.map((k) => ITEM_FIELDS.find(([f2]) => f2 === k)?.[1]).join(', ')})`).join(' · ')}</p>` : ''}
        ${pv.add.length + pv.change.length ? `<div class="actions-bar"><span class="spacer"></span><button class="btn primary" type="button" data-apply>가져오기</button></div>` : '<div class="notice">바뀐 내용이 없습니다.</div>'}`;
      box.querySelector('[data-apply]')?.addEventListener('click', async (ev) => {
        ev.target.disabled = true;
        try { const r = await applyRentalItemImport(pv); toast(`새 장비 ${r.added}대, 변경 ${r.changed}대를 반영했습니다.`, 'success'); m.close(); } catch (err) { m.setError(err.message); ev.target.disabled = false; }
      });
    } catch (err) { box.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; }
  });
}

export default {
  title: '대여',
  async render(el) {
    el.innerHTML = `
      <div class="page-head"><div><h2>대여</h2><p>대여 장비는 품목코드(예: 대여003-001) 한 대씩 관리합니다. 반납 때 이상이 있으면 검수로 보냅니다.</p></div><span class="spacer"></span>
        <button class="btn" data-import>리스트 가져오기</button><button class="btn" data-export>엑셀 내보내기</button><button class="btn primary" data-add>장비 등록</button></div>
      <div class="kpis" data-kpis></div>
      <div class="card">
        <div class="tabs"><button data-tab="list">장비 목록</button><button data-tab="out">대여 중</button><button data-tab="history">대여 이력</button></div>
        <div class="toolbar" data-filters>
          <input class="input grow" type="search" name="q" placeholder="품목코드, 모델명, 품목, 브랜드, 위치, 대여자" value="${escapeHtml(f.q)}">
          <select class="input" name="midCat"></select><select class="input" name="subCat"></select><select class="input" name="location"></select>
          <select class="input" name="status"><option value="">전체 상태</option>${Object.keys(STATUS_CLASS).map((s) => `<option ${s === f.status ? 'selected' : ''}>${s}</option>`).join('')}<option value="삭제됨" ${f.status === '삭제됨' ? 'selected' : ''}>삭제한 장비</option></select>
        </div>
        <div data-table><div class="loading"><div class="spinner"></div></div></div>
      </div>`;
    const fillSelect = (name, label) => { const sel = el.querySelector(`[name=${name}]`); sel.innerHTML = `<option value="">${label}</option>${uniq(name).map((v) => `<option ${v === f[name] ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}`; };
    const reload = async (force) => { fleet = await rentalFleet(force); fillSelect('midCat', '전체 중분류'); fillSelect('subCat', '전체 소분류'); fillSelect('location', '전체 위치'); draw(); };
    const draw = () => {
      const c = (s) => fleet.filter((x) => x.status === s).length;
      el.querySelector('[data-kpis]').innerHTML = `
        <div class="card kpi"><div class="label">대여 장비</div><div class="value num">${fmtNumber(fleet.length)}</div><div class="sub">실물 없음 ${fmtNumber(c('실물 없음'))}</div></div>
        <div class="card kpi"><div class="label">대여 가능</div><div class="value num">${fmtNumber(c('대여 가능'))}</div></div>
        <div class="card kpi"><div class="label">대여 중</div><div class="value num">${fmtNumber(c('대여 중') + c('반납 지남'))}</div></div>
        <div class="card kpi ${c('반납 지남') ? 'alert' : ''}"><div class="label">반납 지남</div><div class="value num">${fmtNumber(c('반납 지남'))}</div></div>
        <div class="card kpi"><div class="label">고장·수리·검수</div><div class="value num">${fmtNumber(c('고장·수리') + c('검수 중'))}</div></div>`;
      el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === f.tab)));
      el.querySelector('[data-filters]').hidden = f.tab === 'history';
      if (f.tab === 'history') {
        const rows = (state.rentals || []).slice().sort((a, b) => b.id.localeCompare(a.id));
        renderTable(el.querySelector('[data-table]'), {
          rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, empty: '<strong>대여 이력이 없습니다</strong>',
          columns: [
            { label: '대여번호', html: (r) => `<span class="td-main">${escapeHtml(r.id)}</span>` },
            { label: '품목코드', html: (r) => `${escapeHtml(r.itemCode)} <span class="td-sub">${escapeHtml(state.rentalItems?.find((i) => i.code === r.itemCode)?.model || '')}</span>` },
            { label: '대여자', html: (r) => `${escapeHtml(r.renter)}<div class="td-sub">${escapeHtml(formatPhone(r.mobile))}</div>` },
            { label: '기간', html: (r) => `<span class="td-sub">${escapeHtml(r.startDate)} ~ ${escapeHtml(r.returnedDate || r.dueDate)}</span>` },
            { label: '상태', html: (r) => `<span class="chip ${r.status === '대여중' ? 'info' : r.returnCondition === '이상' ? 'warn' : 'ok'}">${escapeHtml(r.status)}${r.returnCondition === '이상' ? ' · 이상' : ''}</span>` },
          ],
        });
        return;
      }
      if (f.status === '삭제됨') {
        const del = (state.rentalItems || []).filter((it) => it.active === 'N').sort((a, b) => a.code.localeCompare(b.code));
        renderTable(el.querySelector('[data-table]'), {
          rows: del, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, empty: '<strong>삭제한 장비가 없습니다</strong>',
          columns: [
            { label: '품목코드', html: (it) => `<span class="td-main">${escapeHtml(it.code)}</span>` },
            { label: '품목 · 모델', html: (it) => `${escapeHtml(it.item)} <strong>${escapeHtml(it.model)}</strong>` },
            { label: '위치', html: (it) => escapeHtml(it.location) },
            { label: '', align: 'r', html: (it) => `<button class="btn sm" data-restore="${escapeHtml(it.code)}">되살리기</button>` },
          ],
        });
        return;
      }
      const rows = filtered().filter((x) => f.tab !== 'out' || x.active);
      renderTable(el.querySelector('[data-table]'), {
        rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: () => 'clickable',
        empty: fleet.length ? '<strong>조건에 맞는 장비가 없습니다</strong>' : '<strong>대여 장비가 없습니다</strong>"리스트 가져오기"로 지금 쓰는 대여 리스트를 옮기거나 "장비 등록"으로 추가하세요.',
        columns: [
          { label: '품목코드', html: (x) => `<span class="td-main">${escapeHtml(x.item.code)}</span><button hidden data-open="${escapeHtml(x.item.code)}"></button>` },
          { label: '품목 · 모델', html: (x) => `${escapeHtml(x.item.item)} <strong>${escapeHtml(x.item.model)}</strong><div class="td-sub">${escapeHtml(x.item.brand)} ${escapeHtml(x.item.spec)}</div>` },
          { label: '분류', html: (x) => `<span class="td-sub">${escapeHtml(x.item.midCat)}<br>${escapeHtml(x.item.subCat)}</span>` },
          { label: '위치', html: (x) => escapeHtml(x.item.location) },
          { label: '대여비 (일 / 3일)', align: 'r', html: (x) => `<span class="num">${won(x.item.priceDay)}</span>${x.item.price3Day ? `<div class="td-sub">${won(x.item.price3Day)}</div>` : ''}` },
          { label: '상태', html: (x) => `${chip(x.status)}${x.active ? `<div class="td-sub">${escapeHtml(x.active.renter)} ~${escapeHtml(x.active.dueDate.slice(5))}</div>` : ''}` },
          { label: '', align: 'r', html: (x) => (x.available ? `<button class="btn sm primary" data-rent="${escapeHtml(x.item.code)}">대여</button>` : x.active ? `<button class="btn sm" data-return="${escapeHtml(x.item.code)}">반납</button>` : '') },
        ],
      });
    };
    await reload(true);
    await loadRentals();
    el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { f.tab = b.dataset.tab; page = 1; draw(); } });
    el.querySelector('[data-filters]').addEventListener('input', (e) => { if (e.target.name in f) { f[e.target.name] = e.target.value; page = 1; draw(); } });
    el.querySelector('[data-add]').addEventListener('click', openNewItem);
    el.querySelector('[data-import]').addEventListener('click', openImport);
    el.querySelector('[data-export]').addEventListener('click', async () => {
      try { await downloadWorkbook(`대여_리스트_${dateString()}.xlsx`, exportRentalSheet(filtered().map((x) => x.item))); } catch (err) { toast(err.message, 'error'); }
    });
    el.querySelector('[data-table]').addEventListener('click', (e) => {
      const find = (code) => fleet.find((x) => x.item.code === code);
      const rs = e.target.closest('[data-restore]');
      if (rs) { const it = state.rentalItems.find((x) => x.code === rs.dataset.restore); restoreRentalItem(it).then(() => toast(`${it.code}을(를) 되살렸습니다.`, 'success')).catch((err) => toast(err.message, 'error')); return; }
      const a = e.target.closest('[data-rent]'); if (a) { openRent(find(a.dataset.rent)); return; }
      const b = e.target.closest('[data-return]'); if (b) { openReturn(find(b.dataset.return)); return; }
      const tr = e.target.closest('tbody tr'); const code = tr?.querySelector('[data-open]')?.dataset.open;
      if (code) openItem(find(code));
    });
    unsubscribe = onStateChange(() => reload(false));
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
