// 제품사전: 모델별 보기(분류·브랜드·본제품/악세사리로 거르기) → 모델을 누르면 저장된 상품명 전체
// 상품명별 보기, 일괄 등록, product_map.js 가져오기, 매칭 시험
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast, confirmDialog } from '../components/modal.js';
import { codeOptions } from '../components/formParts.js';
import { resolve, addMappings, removeMapping, parseDictionaryFile, previewImport, applyImport, bulkMappingPreview, namesOfModel, exportProductMapJs, parsePastedPairs, refreshCatalog, rememberChoices } from '../services/dictionaryService.js';
import { codeName } from '../services/dbService.js';
import { kindOf } from '../services/productService.js';
import { readTableFile } from '../utils/fileReader.js';
import { toCsv, downloadText } from '../utils/exporter.js';

const f = { view: 'model', q: '', category: '', brand: '', kind: '', link: '' };
let page = 1;
let unsubscribe = null;

/** 모델 목록: 사전에 있는 모델 + 제품마스터 모델 */
function models() {
  const map = new Map();
  state.dictionary.forEach((d) => { if (d.modelCode) { const m = map.get(d.modelCode) || { code: d.modelCode, names: 0 }; m.names += 1; map.set(d.modelCode, m); } });
  state.products.forEach((p) => { if (p.groupId && !map.has(p.groupId)) map.set(p.groupId, { code: p.groupId, names: 0 }); });
  return [...map.values()].map((m) => ({ ...m, product: state.products.find((p) => p.groupId === m.code) }));
}

function openModel(code) {
  const product = state.products.find((p) => p.groupId === code);
  const accessories = state.products.filter((p) => p.parentModel === code);
  const draw = (m) => {
    const names = namesOfModel(code);
    m.body.innerHTML = `
      <dl class="dl">
        <dt>제품</dt><dd>${product ? `${escapeHtml(product.id)} · ${escapeHtml(codeName('BRAND', product.brandCode))} · ${escapeHtml(codeName('CATEGORY', product.categoryCode))}` : '<span class="chip danger">제품마스터에 없음</span>'}</dd>
        <dt>구분</dt><dd>${product ? (kindOf(product) === '악세사리' ? `<span class="chip acc">악세사리</span>${product.parentModel ? ` · 본제품 <button class="model-link" data-model="${escapeHtml(product.parentModel)}">${escapeHtml(product.parentModel)}</button>` : ''}` : '본제품') : '–'}</dd>
        ${accessories.length ? `<dt>딸린 악세사리</dt><dd>${accessories.map((a) => `<button class="model-link" data-model="${escapeHtml(a.groupId)}">${escapeHtml(a.groupId)}</button>`).join(' · ')}</dd>` : ''}
      </dl>
      <h3 class="section-title">저장된 상품명 ${names.length}개</h3>
      ${names.length ? `<div class="table-wrap"><table class="data"><tbody>${names.map((d) => `<tr><td class="raw-name">${escapeHtml(d.rawName)}</td><td class="td-sub">${escapeHtml(d.source)}</td><td class="r"><button class="btn sm danger" type="button" data-unlink="${d._row}">해제</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="td-sub">저장된 상품명이 없습니다.</p>'}
      <h3 class="section-title">상품명 추가</h3>
      <div style="display:flex;gap:6px"><input class="input" data-newname placeholder="주문서에 찍히는 상품명 그대로"><button class="btn" type="button" data-addname>추가</button></div>
      <p class="td-sub">제품의 구분(본제품/악세사리)과 본제품 연결은 제품관리에서 바꿉니다.</p>`;
  };
  const m = openModal({ title: `모델 ${code}`, wide: true, body: '', actions: [{ label: '닫기' }] });
  draw(m);
  m.body.addEventListener('click', async (e) => {
    const link = e.target.closest('[data-model]');
    if (link) { m.close(); setTimeout(() => openModel(link.dataset.model), 0); return; }
    const u = e.target.closest('[data-unlink]');
    if (u) {
      const entry = state.dictionary.find((d) => String(d._row) === u.dataset.unlink);
      try { await removeMapping(entry); toast('해제했습니다.', 'success'); draw(m); } catch (err) { m.setError(err.message); }
    }
    if (e.target.closest('[data-addname]')) {
      const v = m.body.querySelector('[data-newname]').value.trim();
      if (!v) return;
      try { const n = await addMappings([{ rawName: v, modelCode: code }]); if (!n) throw new Error('이미 사전에 있는 상품명입니다.'); toast('추가했습니다.', 'success'); draw(m); } catch (err) { m.setError(err.message); }
    }
  });
}

function openBulk() {
  const m = openModal({
    title: '사전 일괄 등록', wide: true,
    body: `<p style="margin-top:0">한 줄에 <strong>상품명</strong>과 <strong>모델코드</strong>를 탭(엑셀에서 두 칸 복사)이나 쉼표로 나눠 붙여 넣거나, "상품명·모델코드" 열이 있는 엑셀·CSV를 올리세요. 모델코드는 대소문자와 하이픈을 가리지 않습니다.</p>
      <textarea class="input orders" data-text placeholder="프로펠 고압세척기 신상 리스팅	PHWG190&#10;다보 함마드릴 특가	RH-0810"></textarea>
      <div style="display:flex;gap:8px;margin-top:8px"><button class="btn" type="button" data-check>확인하기</button><label class="btn" style="cursor:pointer">파일 올리기<input type="file" accept=".xlsx,.xls,.csv,.txt" data-file hidden></label></div>
      <div data-preview></div>`,
    actions: [{ label: '닫기' }],
  });
  const box = m.body.querySelector('[data-preview]');
  const show = (rows) => {
    const pv = bulkMappingPreview(rows);
    const list = (arr, fn) => arr.slice(0, 30).map(fn).join('');
    box.innerHTML = `<div class="kpis">
        <div class="card kpi"><div class="label">추가</div><div class="value num">${pv.add.length}</div></div>
        <div class="card kpi"><div class="label">이미 있음</div><div class="value num">${pv.exists.length}</div></div>
        <div class="card kpi ${pv.conflict.length ? 'alert' : ''}"><div class="label">다른 모델로 등록됨</div><div class="value num">${pv.conflict.length}</div></div>
        <div class="card kpi ${pv.unknown.length + pv.invalid.length ? 'alert' : ''}"><div class="label">모르는 모델·오류</div><div class="value num">${pv.unknown.length + pv.invalid.length}</div></div></div>
      ${pv.conflict.length ? `<div class="notice warn"><label style="display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" data-overwrite> 이미 다른 모델로 연결된 ${pv.conflict.length}건도 이 목록에 적힌 모델로 바꾸기</label><div class="td-sub" style="margin-top:4px">체크하지 않으면 그대로 둡니다. 바꾸면 예전 모델은 출처 칸에 "(이전 …)"으로 남습니다.</div></div><div class="table-wrap"><table class="data"><tbody>${list(pv.conflict, (x) => `<tr><td class="raw-name">${escapeHtml(x.rawName)}</td><td>지금 ${escapeHtml(x.current)} · 요청 ${escapeHtml(x.modelCode)}</td></tr>`)}</tbody></table></div>` : ''}
      ${pv.unknown.length ? `<div class="notice error">제품마스터에 없는 모델코드입니다. 제품을 먼저 등록하세요.</div><div class="table-wrap"><table class="data"><tbody>${list(pv.unknown, (x) => `<tr><td>${x.rowNo}행</td><td class="raw-name">${escapeHtml(x.rawName)}</td><td>${escapeHtml(x.codeText)}</td></tr>`)}</tbody></table></div>` : ''}
      ${pv.invalid.length ? `<div class="table-wrap"><table class="data"><tbody>${list(pv.invalid, (x) => `<tr><td>${x.rowNo}행</td><td class="raw-name">${escapeHtml(x.rawName || x.codeText)}</td><td>${escapeHtml(x.msg)}</td></tr>`)}</tbody></table></div>` : ''}
      ${pv.add.length || pv.conflict.length ? `<div class="actions-bar"><span class="spacer"></span><button class="btn primary" type="button" data-apply ${pv.add.length ? '' : 'disabled'}>${pv.add.length}건 등록</button></div>` : ''}`;
    const ow = box.querySelector('[data-overwrite]');
    const apply = box.querySelector('[data-apply]');
    ow?.addEventListener('change', () => {
      apply.textContent = `${pv.add.length}건 등록${ow.checked ? ` + ${pv.conflict.length}건 바꾸기` : ''}`;
      apply.disabled = !pv.add.length && !ow.checked;
    });
    apply?.addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      try {
        const n = ow?.checked
          ? await rememberChoices([...pv.add, ...pv.conflict.map((x) => ({ rawName: x.rawName, modelCode: x.modelCode }))], '일괄 등록')
          : await addMappings(pv.add, '일괄 등록');
        toast(`사전에 ${n}건 ${ow?.checked ? '등록·변경' : '등록'}했습니다.`, 'success'); m.close();
      } catch (err) { m.setError(err.message); ev.target.disabled = false; }
    });
  };
  m.body.querySelector('[data-check]').addEventListener('click', () => {
    const text = m.body.querySelector('[data-text]').value;
    // 줄마다 따로: 엑셀 줄(탭)과 "상품명, 모델코드" 줄을 섞어도 되고, 상품명 안 쉼표는 그대로 (맨 뒤가 모델코드)
    show(parsePastedPairs(text));
  });
  m.body.querySelector('[data-file]').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try { show((await readTableFile(file)).rows); } catch (err) { m.setError(err.message); }
  });
}

function openImportPreview(preview) {
  const sample = preview.newProducts.slice(0, 30);
  openModal({
    title: '제품사전 가져오기 확인', wide: true,
    body: `<div class="kpis">
        <div class="card kpi"><div class="label">사전 항목</div><div class="value num">${fmtNumber(preview.newEntries)}</div><div class="sub">새로 추가 · 이미 있음 ${fmtNumber(preview.existingEntries)}</div></div>
        <div class="card kpi ${preview.changed.length ? 'alert' : ''}"><div class="label">바뀐 연결</div><div class="value num">${fmtNumber(preview.changed.length)}</div><div class="sub">사전과 다른 모델로 적힘</div></div>
        <div class="card kpi"><div class="label">모델</div><div class="value num">${fmtNumber(preview.models)}</div></div>
        <div class="card kpi"><div class="label">새로 만들 제품</div><div class="value num">${fmtNumber(preview.newProducts.length)}</div></div></div>
      ${preview.changed.length ? `<div class="notice warn"><label style="display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" data-overwrite> 바뀐 연결 ${fmtNumber(preview.changed.length)}건도 파일대로 바꾸기</label>
        <div class="td-sub" style="margin-top:4px">편집기에서 고친 파일이면 체크하세요. 예전에 내보낸 옛 파일이면 체크하지 마세요 (이 화면에서 고친 연결이 옛날로 돌아갑니다).</div>
        <div class="table-wrap" style="margin-top:8px"><table class="data"><thead><tr><th>상품명</th><th>지금 사전</th><th>파일</th></tr></thead><tbody>${preview.changed.slice(0, 20).map((x) => `<tr><td class="raw-name">${escapeHtml(x.rawName)}</td><td>${escapeHtml(x.from)}</td><td><strong>${escapeHtml(x.to)}</strong></td></tr>`).join('')}</tbody></table></div>${preview.changed.length > 20 ? `<div class="td-sub">외 ${fmtNumber(preview.changed.length - 20)}건</div>` : ''}</div>` : ''}
      ${preview.newBrands?.length ? `<div class="notice">코드표에 없는 브랜드 ${preview.newBrands.length}개를 새로 추가합니다: ${escapeHtml(preview.newBrands.join(', '))}</div>` : ''}
      ${preview.newProducts.length ? `<p>브랜드와 악세사리 여부는 사전의 모델 정보(PRODUCT_CODE_INFO)를 쓰고, 없으면 상품명에서 추정합니다. 분류·이름은 추정값이니 가져온 뒤 제품관리에서 고쳐 주세요.</p>
      <div class="table-wrap"><table class="data"><thead><tr><th>모델코드</th><th>브랜드</th><th>분류</th><th>추정 제품명</th></tr></thead><tbody>
      ${sample.map((p) => `<tr><td class="td-main">${escapeHtml(p.modelCode)}</td><td>${escapeHtml(String(p.brandCode).startsWith('NEW:') ? `${p.brandCode.slice(4)} (새 브랜드)` : codeName('BRAND', p.brandCode))}</td><td>${escapeHtml(codeName('CATEGORY', p.categoryCode))}</td><td>${escapeHtml(p.name.slice(0, 50))}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="notice">새로 만들 제품은 없습니다. 사전 항목만 추가합니다.</div>'}`,
    actions: [{ label: '취소' }, {
      label: '가져오기', variant: 'primary', submit: true,
      async onClick({ body }) {
        const overwrite = !!body.querySelector('[data-overwrite]')?.checked;
        const r = await applyImport(preview, { overwrite });
        toast(`제품 ${r.createdProducts}개, 사전 ${r.addedEntries}건을 추가했습니다.${r.changedEntries ? ` 연결 ${r.changedEntries}건을 파일대로 바꿨습니다.` : ''}`, 'success'); return true;
      },
    }],
  });
}

export default {
  title: '제품사전',
  render(el) {
    el.innerHTML = `
      <div class="page-head"><div><h2>제품사전</h2><p>마켓마다 다른 주문 상품명을 모델코드 하나로 연결합니다. 모델을 누르면 저장된 상품명이 모두 보입니다.</p></div><span class="spacer"></span>
        <label class="btn" style="cursor:pointer">product_map.js 가져오기<input type="file" accept=".js,.json,.txt" data-import hidden></label>
        <button class="btn" data-csv>엑셀 다운로드</button><button class="btn" data-mapjs title="상품명 사전 편집기에서 다시 쓸 수 있는 형식">product_map.js 내보내기</button><button class="btn primary" data-bulk>일괄 등록</button></div>
      <div class="kpis" data-kpis></div>
      <div class="card"><div class="card-head"><h3>매칭 시험</h3></div><div class="card-body">
        <input class="input" data-test placeholder="주문서 상품명이나 모델코드를 넣으면 어떤 제품으로 찾는지 바로 보여 줍니다">
        <div data-test-result class="td-sub" style="margin-top:8px"></div></div></div>
      <div class="card">
        <div class="tabs"><button data-view="model">모델별</button><button data-view="name">상품명별</button></div>
        <div class="toolbar">
          <input class="input grow" type="search" name="q" placeholder="모델코드 또는 상품명">
          <select class="input" name="category">${codeOptions('CATEGORY', '', { allLabel: '전체 분류' })}</select>
          <select class="input" name="brand">${codeOptions('BRAND', '', { allLabel: '전체 브랜드' })}</select>
          <select class="input" name="kind"><option value="">본제품+악세사리</option><option value="본제품">본제품</option><option value="악세사리">악세사리</option></select>
          <select class="input" name="link"><option value="">전체</option><option value="unlinked">제품마스터에 없는 모델</option></select>
        </div>
        <div data-table></div>
      </div>`;
    const match = (p) => (!f.category || p?.categoryCode === f.category) && (!f.brand || p?.brandCode === f.brand) && (!f.kind || (p && kindOf(p) === f.kind)) && (f.link !== 'unlinked' || !p);
    const draw = () => {
      el.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === f.view)));
      const all = models();
      const active = state.dictionary.filter((d) => d.modelCode);
      const unlinked = all.filter((m) => !m.product && m.names);
      const acc = state.products.filter((p) => kindOf(p) === '악세사리').length;
      el.querySelector('[data-kpis]').innerHTML = `
        <div class="card kpi"><div class="label">사전 상품명</div><div class="value num">${fmtNumber(active.length)}</div></div>
        <div class="card kpi"><div class="label">모델</div><div class="value num">${fmtNumber(all.length)}</div><div class="sub">본제품 ${fmtNumber(all.length - acc)} · 악세사리 ${fmtNumber(acc)}</div></div>
        <div class="card kpi ${unlinked.length ? 'alert' : ''}"><div class="label">제품마스터에 없는 모델</div><div class="value num">${fmtNumber(unlinked.length)}</div><div class="sub">${unlinked.length ? '<a href="#" data-make>제품 만들기</a>' : '모두 연결됨'}</div></div>`;
      const q = f.q.trim().toLowerCase();
      if (f.view === 'model') {
        const rows = all.filter((m) => match(m.product) && (!q || m.code.toLowerCase().includes(q) || namesOfModel(m.code).some((d) => d.rawName.toLowerCase().includes(q))))
          .sort((a, b) => a.code.localeCompare(b.code));
        renderTable(el.querySelector('[data-table]'), {
          rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, empty: '<strong>조건에 맞는 모델이 없습니다</strong>',
          columns: [
            { label: '모델코드', html: (m) => `<button class="model-link" data-model="${escapeHtml(m.code)}">${escapeHtml(m.code)}</button>` },
            { label: '구분', html: (m) => (m.product ? (kindOf(m.product) === '악세사리' ? `<span class="chip acc">악세사리</span>${m.product.parentModel ? ` <span class="td-sub">→ ${escapeHtml(m.product.parentModel)}</span>` : ''}` : '<span class="chip ok">본제품</span>') : '<span class="chip danger">제품 없음</span>') },
            { label: '분류', html: (m) => escapeHtml(m.product ? codeName('CATEGORY', m.product.categoryCode) : '') },
            { label: '브랜드', html: (m) => escapeHtml(m.product ? codeName('BRAND', m.product.brandCode) : '') },
            { label: '상품명 수', align: 'r', html: (m) => `<span class="num">${fmtNumber(m.names)}</span>` },
          ],
        });
      } else {
        const rows = active.filter((d) => match(state.products.find((p) => p.groupId === d.modelCode)) && (!q || d.rawName.toLowerCase().includes(q) || d.modelCode.toLowerCase().includes(q))).slice().reverse();
        renderTable(el.querySelector('[data-table]'), {
          rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, empty: '<strong>조건에 맞는 상품명이 없습니다</strong>',
          columns: [
            { label: '마켓 상품명', html: (d) => `<div class="raw-name">${escapeHtml(d.rawName)}</div>` },
            { label: '모델코드', html: (d) => `<button class="model-link" data-model="${escapeHtml(d.modelCode)}">${escapeHtml(d.modelCode)}</button>` },
            { label: '출처', html: (d) => `<span class="td-sub">${escapeHtml(d.source)}</span>` },
          ],
        });
      }
    };
    draw();
    // 다른 사람이 그사이 바꾼 연결도 보이도록 들어올 때 한 번 다시 읽음
    refreshCatalog({ maxAgeMs: 15000 }).then((changed) => { if (changed && el.isConnected) draw(); }).catch(() => {});
    el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) { f.view = b.dataset.view; page = 1; draw(); } });
    el.querySelector('.toolbar').addEventListener('input', (e) => { if (e.target.name in f) { f[e.target.name] = e.target.value; page = 1; draw(); } });
    el.querySelector('[data-test-result]').addEventListener('click', async (e) => {
      if (!e.target.closest('[data-newfromtest]')) return;
      const input = el.querySelector('[data-test]');
      const { openNewProductDialog } = await import('../components/newProduct.js');
      openNewProductDialog(input.value, () => { input.dispatchEvent(new Event('input', { bubbles: true })); draw(); }, { note: '제품사전에서 등록' });
    });
    el.querySelector('[data-test]').addEventListener('input', (e) => {
      const r = resolve(e.target.value);
      el.querySelector('[data-test-result]').innerHTML = !e.target.value.trim() ? '' : r.product
        ? `<span class="match ${r.method === '사전 일치' ? 'm-dict' : 'm-guess'}">${escapeHtml(r.method)}</span> → <button class="model-link" data-model="${escapeHtml(r.modelCode)}">${escapeHtml(r.modelCode)}</button> · ${escapeHtml(r.product.name)}`
        : `<button type="button" class="btn xs" data-newfromtest>＋ 새 제품으로 등록</button> <span class="match m-none">${r.candidates ? `후보 여러 개: ${escapeHtml(r.candidates.join(', '))}` : r.modelCode ? `모델 ${escapeHtml(r.modelCode)}은 제품마스터에 없음` : '찾지 못함'}</span>`;
    });
    el.querySelector('[data-import]').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      try {
        const parsed = parseDictionaryFile(await file.text());
        await refreshCatalog({ force: true }); // 지금 사전과 비교하므로 최신으로
        openImportPreview(previewImport(parsed));
      } catch (err) { toast(err.message, 'error'); }
    });
    el.addEventListener('click', async (e) => {
      const ml = e.target.closest('[data-model]');
      if (ml && !e.target.closest('dialog')) openModel(ml.dataset.model);
      if (e.target.closest('[data-bulk]')) openBulk();
      if (e.target.closest('[data-make]')) {
        e.preventDefault();
        const map = Object.fromEntries(state.dictionary.filter((d) => d.modelCode).map((d) => [d.rawName, d.modelCode]));
        openImportPreview(previewImport({ map, known: [] }));
      }
      if (e.target.closest('[data-mapjs]')) {
        const d = new Date(); const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        downloadText(`product_map_${stamp}.js`, exportProductMapJs({ codeName }), 'text/javascript;charset=utf-8');
        toast(`제품사전 ${fmtNumber(state.dictionary.filter((x) => x.modelCode).length)}건을 product_map.js 형식으로 받았습니다.`, 'success');
      }
      if (e.target.closest('[data-csv]')) downloadText('제품사전.csv', toCsv([{ label: '원본상품명', value: (d) => d.rawName }, { label: '모델코드', value: (d) => d.modelCode }, { label: '구분', value: (d) => { const p = state.products.find((x) => x.groupId === d.modelCode); return p ? kindOf(p) : ''; } }, { label: '출처', value: (d) => d.source }, { label: '등록일시', value: (d) => d.createdAt }], state.dictionary.filter((d) => d.modelCode)));
    });
    unsubscribe = onStateChange(draw);
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
