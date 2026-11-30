// ⑥ 재고조정: 실사표 입력 → 장부와 비교 → 차이만 조정 / 조정 이력
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, nowString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { toast } from '../components/modal.js';
import { warehouseOptions, codeOptions, productLabel, warehouseLabel } from '../components/formParts.js';
import { confirmCounts, listAdjustments } from '../services/adjustmentService.js';
import { loadAll, codeName } from '../services/dbService.js';
import { toCsv, downloadText } from '../utils/exporter.js';

let tab = 'count';

function renderCount(box) {
  const counted = new Map(); // productId → countedQty (화면 입력)
  const f = { wh: '', q: '', brand: '', show: 'stocked' };
  let page = 1;
  let changedIds = new Set();
  box.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <select class="input" name="wh" aria-label="창고">${warehouseOptions()}</select>
        <input class="input grow" type="search" name="q" placeholder="제품명, 모델코드, 바코드">
        <select class="input" name="brand">${codeOptions('BRAND', '', { allLabel: '전체 브랜드' })}</select>
        <select class="input" name="show"><option value="stocked">장부재고 있는 제품</option><option value="all">전체 제품</option><option value="entered">입력한 제품만</option></select>
      </div>
      <div data-table></div>
      <div class="actions-bar">
        <label class="field" style="min-width:160px"><span>조정 사유</span><select class="input" name="reasonCode">${codeOptions('ADJ_REASON', 'AR01')}</select></label>
        <label class="field" style="flex:1;min-width:200px"><span>상세 사유</span><input class="input" name="reason" maxlength="200" placeholder="예: 11월 정기 실사"></label>
        <span class="spacer"></span><span class="td-sub" data-summary></span><button class="btn primary" data-confirm>조정 확정</button>
      </div>
    </div>`;
  f.wh = box.querySelector('[name=wh]').value;
  const book = (pid) => state.stock.find((s) => s.productId === pid && s.warehouseId === f.wh)?.qty || 0;

  function list() {
    const q = f.q.trim().toLowerCase();
    return state.products.filter((p) => (!f.brand || p.brandCode === f.brand)
      && (f.show === 'all' ? p.active !== 'N' || book(p.id) : f.show === 'entered' ? counted.has(p.id) : book(p.id) !== 0 || counted.has(p.id))
      && (!q || [p.name, p.groupId, p.barcode, p.id].some((v) => String(v).toLowerCase().includes(q))))
      .sort((a, b) => (a.groupId || a.id).localeCompare(b.groupId || b.id));
  }
  function summary() {
    const diffs = [...counted.entries()].filter(([pid, c]) => c !== book(pid)).length;
    box.querySelector('[data-summary]').textContent = `실사 입력 ${counted.size}품목 · 차이 ${diffs}품목`;
  }
  function draw() {
    renderTable(box.querySelector('[data-table]'), {
      rows: list(), page, pageSize: 50, onPage: (n) => { page = n; draw(); },
      rowClass: (p) => (changedIds.has(p.id) ? 'inactive' : ''),
      empty: '<strong>표시할 제품이 없습니다</strong>',
      columns: [
        { label: '모델코드', html: (p) => `<span class="td-main">${escapeHtml(p.groupId || p.id)}</span>` },
        { label: '제품', html: (p) => escapeHtml(p.name.length > 40 ? `${p.name.slice(0, 40)}…` : p.name) },
        { label: '장부재고', align: 'r', html: (p) => `<span class="num">${fmtNumber(book(p.id))}</span>${changedIds.has(p.id) ? ' <span class="chip warn">바뀜</span>' : ''}` },
        { label: '실사재고', align: 'r', html: (p) => `<input class="input qty" type="number" min="0" step="1" data-pid="${escapeHtml(p.id)}" value="${counted.has(p.id) ? counted.get(p.id) : ''}" style="width:90px;text-align:right" aria-label="실사재고">` },
        { label: '차이', align: 'r', html: (p) => { if (!counted.has(p.id)) return ''; const d = counted.get(p.id) - book(p.id); return `<span class="num ${d > 0 ? 'diff-pos' : d < 0 ? 'diff-neg' : ''}" data-diff="${escapeHtml(p.id)}">${d > 0 ? '+' : ''}${fmtNumber(d)}</span>`; } },
      ],
    });
    summary();
  }
  draw();
  box.querySelector('.toolbar').addEventListener('input', (e) => {
    const { name, value } = e.target;
    if (name === 'wh' && counted.size && !window.confirm('창고를 바꾸면 입력한 실사 수량이 지워집니다. 계속할까요?')) { e.target.value = f.wh; return; }
    if (name === 'wh') { counted.clear(); changedIds = new Set(); }
    if (name in f) { f[name] = value; page = 1; draw(); }
  });
  box.querySelector('[data-table]').addEventListener('input', (e) => {
    const pid = e.target.dataset.pid;
    if (!pid) return;
    const v = e.target.value.trim();
    if (v === '') counted.delete(pid); else counted.set(pid, Math.max(0, Math.floor(Number(v) || 0)));
    const cell = e.target.closest('tr').lastElementChild;
    if (!counted.has(pid)) cell.innerHTML = '';
    else { const d = counted.get(pid) - book(pid); cell.innerHTML = `<span class="num ${d > 0 ? 'diff-pos' : d < 0 ? 'diff-neg' : ''}">${d > 0 ? '+' : ''}${fmtNumber(d)}</span>`; }
    summary();
  });
  box.querySelector('[data-confirm]').addEventListener('click', async (e) => {
    if (!counted.size) { toast('실사 수량을 입력한 제품이 없습니다.', 'error'); return; }
    e.target.disabled = true;
    try {
      const res = await confirmCounts({
        warehouseId: f.wh, reasonCode: box.querySelector('[name=reasonCode]').value, reason: box.querySelector('[name=reason]').value.trim(),
        countedAt: nowString(), counts: [...counted.entries()].map(([productId, countedQty]) => ({ productId, countedQty, bookQty: book(productId) })),
      });
      const n = res.records.filter((r) => r.diff !== 0).length;
      toast(`실사 ${res.records.length}품목을 확정했습니다. ${n ? `${n}품목 조정 (거래 ${res.txnId})` : '차이 없음'}`, 'success');
      counted.clear(); changedIds = new Set(); draw();
    } catch (err) {
      toast(err.message, 'error');
      if (err.changed) { await loadAll(); changedIds = new Set(err.changed); draw(); }
    } finally { e.target.disabled = false; }
  });
}

async function renderHistory(box) {
  box.innerHTML = '<div class="card"><div class="card-head"><h3>조정 이력</h3><span class="spacer"></span><button class="btn sm" data-csv>엑셀 다운로드</button></div><div data-table><div class="loading"><div class="spinner"></div></div></div></div>';
  try {
    const rows = await listAdjustments();
    let page = 1;
    const draw = () => renderTable(box.querySelector('[data-table]'), {
      rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, empty: '<strong>조정 이력이 없습니다</strong>',
      columns: [
        { label: '조정ID', html: (r) => escapeHtml(r.id) }, { label: '확정일시', html: (r) => escapeHtml(r.confirmedAt) },
        { label: '제품', html: (r) => escapeHtml(productLabel(r.productId)) }, { label: '창고', html: (r) => escapeHtml(warehouseLabel(r.warehouseId)) },
        { label: '장부', align: 'r', html: (r) => fmtNumber(r.bookQty) }, { label: '실사', align: 'r', html: (r) => fmtNumber(r.countedQty) },
        { label: '차이', align: 'r', html: (r) => `<span class="${r.diff > 0 ? 'diff-pos' : r.diff < 0 ? 'diff-neg' : ''}">${r.diff > 0 ? '+' : ''}${fmtNumber(r.diff)}</span>` },
        { label: '사유', html: (r) => `${escapeHtml(codeName('ADJ_REASON', r.reasonCode))}<div class="td-sub">${escapeHtml(r.reason)}</div>` },
        { label: '담당자', html: (r) => `<span class="td-sub">${escapeHtml(r.manager)}</span>` }, { label: '거래ID', html: (r) => `<span class="td-sub">${escapeHtml(r.txnId || '–')}</span>` },
      ],
    });
    draw();
    box.querySelector('[data-csv]').addEventListener('click', () => downloadText('재고조정이력.csv', toCsv([
      { label: '조정ID', value: (r) => r.id }, { label: '실사일시', value: (r) => r.countedAt }, { label: '확정일시', value: (r) => r.confirmedAt },
      { label: '제품', value: (r) => productLabel(r.productId) }, { label: '창고', value: (r) => warehouseLabel(r.warehouseId) },
      { label: '장부재고', value: (r) => r.bookQty }, { label: '실사재고', value: (r) => r.countedQty }, { label: '차이', value: (r) => r.diff },
      { label: '사유', value: (r) => codeName('ADJ_REASON', r.reasonCode) }, { label: '상세사유', value: (r) => r.reason }, { label: '담당자', value: (r) => r.manager }, { label: '거래ID', value: (r) => r.txnId },
    ], rows)));
  } catch (e) { box.querySelector('[data-table]').innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
}

export default {
  title: '재고조정',
  render(el) {
    el.innerHTML = `
      <div class="page-head"><div><h2>재고조정</h2><p>실제로 센 수량을 입력하면 장부와 차이 나는 품목만 조정 거래로 기록합니다.</p></div></div>
      <div class="card" style="margin-bottom:12px"><div class="tabs"><button data-tab="count">실사 입력</button><button data-tab="history">조정 이력</button></div></div>
      <div data-body></div>`;
    const body = el.querySelector('[data-body]');
    const show = () => {
      el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      if (tab === 'count') renderCount(body); else renderHistory(body);
    };
    el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; show(); } });
    show();
  },
};
