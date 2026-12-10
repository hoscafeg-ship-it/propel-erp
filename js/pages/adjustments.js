// ⑥ 재고조정: 실사표 입력 → 장부와 비교 → 차이만 조정 / 조정 이력
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, nowString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { toast, confirmDialog } from '../components/modal.js';
import { warehouseOptions, codeOptions, productLabel, warehouseLabel } from '../components/formParts.js';
import { confirmCounts, listAdjustments } from '../services/adjustmentService.js';
import { loadAll, codeName } from '../services/dbService.js';
import { toCsv, downloadText } from '../utils/exporter.js';
import { readTableFile, downloadXlsx } from '../utils/fileReader.js';
import { openingTemplate, previewOpening, applyOpening } from '../services/openingStockService.js';
import { dateString } from '../utils/formatter.js';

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
        <button class="btn" type="button" data-newprod title="창고에서 처음 보는 물건(제품마스터에 없음)을 세었을 때">＋ 목록에 없는 물건</button>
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
  // 창고에서 처음 보는 물건을 셌을 때: 그 자리에서 제품 등록 → 목록에 바로 나타나 수량 입력
  box.querySelector('[data-newprod]').addEventListener('click', async () => {
    const { openNewProductDialog } = await import('../components/newProduct.js');
    openNewProductDialog(f.q, (p) => {
      f.q = p.groupId; f.show = 'all'; page = 1;
      box.querySelector('[name=q]').value = p.groupId; box.querySelector('[name=show]').value = 'all';
      draw();
    }, { note: '재고 실사에서 등록' });
  });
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

// ---------- 기초재고 엑셀: 양식 내려받기 → 실제 수량으로 고쳐 올리기 → 미리보기 → 다른 칸만 조정 ----------
function renderOpening(box) {
  let pv = null; let page = 1;
  box.innerHTML = `
    <div class="card"><div class="card-head"><h3>기초재고 일괄 입력</h3></div><div class="card-body">
      <ol class="td-sub" style="margin-top:0;line-height:1.9;padding-left:18px">
        <li><strong>양식 내려받기</strong>: 제품마다 창고별 지금 재고가 채워진 엑셀이 내려받아집니다.</li>
        <li>창고별 칸을 <strong>실제 수량</strong>으로 고칩니다. 빈칸으로 두면 그 칸은 바꾸지 않고, 0을 적으면 0으로 맞춥니다. 줄을 지워도 됩니다.</li>
        <li><strong>파일 올리기</strong> → 지금 재고와 다른 칸만 미리 보여 드립니다 → 확인하면 "기초재고" 사유의 재고조정으로 기록합니다.</li>
      </ol>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <button class="btn" data-template>양식 내려받기</button>
        <label class="btn primary" style="cursor:pointer">파일 올리기<input type="file" accept=".xlsx,.xls,.csv" data-file hidden></label>
        <span class="td-sub" data-fname></span>
      </div>
    </div></div>
    <div data-preview></div>`;
  const pvBox = box.querySelector('[data-preview]');
  const whName = (wid) => state.warehouses.find((w) => w.id === wid)?.name || wid;
  const draw = () => {
    if (!pv) { pvBox.innerHTML = ''; return; }
    const byWh = new Map();
    pv.changes.forEach((c) => { const x = byWh.get(c.warehouseId) || { n: 0, plus: 0, minus: 0 }; x.n += 1; if (c.diff > 0) x.plus += c.diff; else x.minus -= c.diff; byWh.set(c.warehouseId, x); });
    pvBox.innerHTML = `<div class="card"><div class="card-head"><h3>미리보기</h3></div><div class="card-body">
      ${pv.errors.length ? `<div class="notice error"><strong>고칠 곳 ${fmtNumber(pv.errors.length)}개</strong> — 고친 뒤 다시 올려 주세요.<ul style="margin:6px 0 0;padding-left:18px">${pv.errors.slice(0, 30).map((x) => `<li>${escapeHtml(x)}</li>`).join('')}${pv.errors.length > 30 ? `<li>외 ${fmtNumber(pv.errors.length - 30)}개</li>` : ''}</ul></div>` : ''}
      <div class="kpis">
        <div class="card kpi"><div class="label">읽은 제품</div><div class="value num">${fmtNumber(pv.products)}</div><div class="sub">창고 칸: ${escapeHtml(pv.whCols.map((w) => w.name).join(', '))}</div></div>
        <div class="card kpi"><div class="label">바뀌는 칸</div><div class="value num">${fmtNumber(pv.changes.length)}</div><div class="sub">그대로 ${fmtNumber(pv.unchanged)} · 빈칸 ${fmtNumber(pv.blank)}</div></div>
        ${[...byWh.entries()].map(([wid, x]) => `<div class="card kpi"><div class="label">${escapeHtml(whName(wid))}</div><div class="value num">${fmtNumber(x.n)}</div><div class="sub"><span class="diff-pos">+${fmtNumber(x.plus)}</span> · <span class="diff-neg">−${fmtNumber(x.minus)}</span></div></div>`).join('')}
      </div>
      <div data-table></div>
      <div class="actions-bar">
        <label class="field" style="flex:1;min-width:200px"><span>상세 사유</span><input class="input" name="reason" maxlength="200" value="기초재고 입력 ${escapeHtml(dateString())}"></label>
        <span class="spacer"></span><span class="td-sub" data-steps></span>
        <button class="btn primary" data-apply ${pv.errors.length || !pv.changes.length ? 'disabled' : ''}>${fmtNumber(pv.changes.length)}칸 재고조정 확정</button>
      </div></div></div>`;
    const tbl = () => renderTable(pvBox.querySelector('[data-table]'), {
      rows: pv.changes, page, pageSize: 50, onPage: (n) => { page = n; tbl(); },
      empty: '<strong>지금 재고와 다른 칸이 없습니다</strong>바꿀 것이 없거나 모두 이미 반영됐습니다.',
      columns: [
        { label: '엑셀 행', html: (c) => `<span class="td-sub">${c.row}</span>` },
        { label: '모델코드', html: (c) => `<span class="td-main">${escapeHtml(state.products.find((p) => p.id === c.productId)?.groupId || c.productId)}</span>` },
        { label: '창고', html: (c) => escapeHtml(whName(c.warehouseId)) },
        { label: '지금', align: 'r', html: (c) => `<span class="num">${fmtNumber(c.bookQty)}</span>` },
        { label: '바꿀 수량', align: 'r', html: (c) => `<strong class="num">${fmtNumber(c.countedQty)}</strong>` },
        { label: '차이', align: 'r', html: (c) => `<span class="num ${c.diff > 0 ? 'diff-pos' : 'diff-neg'}">${c.diff > 0 ? '+' : ''}${fmtNumber(c.diff)}</span>` },
      ],
    });
    tbl();
  };
  box.querySelector('[data-template]').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { const t = openingTemplate(); await downloadXlsx(`기초재고_양식_${dateString()}.xlsx`, t.header, t.rows, { textCols: t.textCols, widths: t.widths, sheetName: '기초재고' }); }
    catch (err) { toast(`양식을 만들지 못했습니다: ${err.message}`, 'error'); }
    finally { e.target.disabled = false; }
  });
  box.querySelector('[data-file]').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    box.querySelector('[data-fname]').textContent = `${file.name} 읽는 중…`;
    try {
      const { rows, sheetName } = await readTableFile(file);
      pv = previewOpening(rows); page = 1;
      box.querySelector('[data-fname]').textContent = `${file.name} · ${sheetName}`;
    } catch (err) { pv = null; box.querySelector('[data-fname]').textContent = ''; toast(err.message, 'error'); }
    draw();
  });
  pvBox.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-apply]'); if (!btn) return;
    const n = pv.changes.length;
    if (!(await confirmDialog(`${fmtNumber(n)}칸을 엑셀 수량으로 맞춥니다.\n재고조정(사유: 기초재고)으로 기록되고, 조정 이력에서 볼 수 있습니다.`, { confirmLabel: '재고조정 확정' }))) return;
    btn.disabled = true;
    const steps = pvBox.querySelector('[data-steps]');
    try {
      const res = await applyOpening(pv, { reason: pvBox.querySelector('[name=reason]').value.trim(), countedAt: nowString() }, (m) => { steps.textContent = m; });
      toast(`기초재고 ${fmtNumber(res.total)}칸을 반영했습니다 (거래 ${res.done.map((d) => d.txnId).filter(Boolean).join(', ')}).`, 'success');
      pv = null; draw();
    } catch (err) {
      const doneN = (err.done || []).reduce((a, d) => a + d.count, 0);
      toast(`${doneN ? `${fmtNumber(doneN)}칸은 반영했고 나머지는 멈췄습니다` : '반영하지 않았습니다'}: ${err.message} 같은 파일을 다시 올리면 남은 칸만 보입니다.`, 'error');
      await loadAll(); pv = null; draw(); steps.textContent = '';
    }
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
  title: '재고 실사·조정',
  render(el) {
    el.innerHTML = `
      <div class="page-head"><div><h2>재고 실사·조정</h2><p>실제로 센 수량을 입력하면 장부와 차이 나는 품목만 조정 거래로 기록합니다.</p></div></div>
      <div class="card" style="margin-bottom:12px"><div class="tabs"><button data-tab="count">실사 입력</button><button data-tab="opening">기초재고 엑셀</button><button data-tab="history">조정 이력</button></div></div>
      <div data-body></div>`;
    const body = el.querySelector('[data-body]');
    const show = () => {
      el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      if (tab === 'count') renderCount(body); else if (tab === 'opening') renderOpening(body); else renderHistory(body);
    };
    el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; show(); } });
    show();
  },
};
