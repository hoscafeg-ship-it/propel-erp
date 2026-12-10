// 발주: 해외 공급사에 요청한 제품·부품을 도착·처리까지 관리 (사유: 불량 / 일반 / 기타)
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast } from '../components/modal.js';
import { downloadWorkbook } from '../utils/fileReader.js';
import { loadRma } from '../services/rmaService.js';
import { receiptPreviewUrl } from '../services/freightService.js';
import { openNewProductDialog } from '../components/newProduct.js';
import {
  loadDefects, allRows, addDefects, updateDefect, moveDefects, defectWorkbook, isLate, ageDays, photosOf, attachDefectPhotos, removeDefectPhoto,
  DEFECT_KINDS, REASONS, reasonOf, OPEN_STATUSES, RESULTS,
} from '../services/defectService.js';

const CHIP = { 발주필요: 'warn', 발주함: 'acc', 선적: 'acc', 도착: 'ok', 종결: 'mute', 취소: 'mute' };
const chip = (d) => `<span class="chip ${CHIP[d.status] || ''}">${escapeHtml(d.status)}</span>${isLate(d) ? ' <span class="chip danger">지연</span>' : ''}`;
const suppliers = () => [...new Set(allRows().map((d) => d.supplier).filter(Boolean))].sort();

/** 등록·수정 창 */
function openForm(d = null, preset = {}, onDone = () => {}) {
  const v = { reason: '일반', kind: '초기불량', qty: 1, ...preset, ...(d || {}) };
  if (d) v.reason = reasonOf(d);
  const products = state.products.filter((p) => p.active !== 'N');
  const rmaIds = (state.rma || []).slice(-300).map((r) => r.id).reverse();
  const m = openModal({
    title: d ? `발주 ${d.id}` : '발주 등록',
    wide: true,
    body: `<div class="form-grid">
      <label class="field"><span>발주 사유</span><select class="input" name="reason">${REASONS.map((k) => `<option ${k === v.reason ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      <label class="field" data-kindbox ${v.reason === '불량' ? '' : 'hidden'}><span>불량 구분</span><select class="input" name="kind">${DEFECT_KINDS.map((k) => `<option ${k === v.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      <label class="field"><span>연결 번호 (반품·수리·하역, 선택)</span><input class="input" name="sourceId" list="df-src" value="${escapeHtml(v.sourceId || '')}" placeholder="예: R000123"><datalist id="df-src">${rmaIds.map((x) => `<option value="${escapeHtml(x)}">`).join('')}</datalist></label>
      <label class="field"><span>모델코드 (제품이면)</span><input class="input" name="itemCode" list="df-prod" value="${escapeHtml(v.itemCode || '')}" placeholder="고르면 품목이 채워짐"><button type="button" class="btn sm" data-newprod style="margin-top:4px;align-self:flex-start">＋ 새 모델코드 등록</button><datalist id="df-prod">${products.slice(0, 3000).map((p) => `<option value="${escapeHtml(p.groupId)}">${escapeHtml(p.name)}</option>`).join('')}</datalist></label>
      <label class="field"><span>수량 *</span><input class="input" name="qty" inputmode="numeric" value="${escapeHtml(String(v.qty || ''))}"></label>
      <label class="field full"><span>품목 * (제품명 또는 부품 이름)</span><input class="input" name="itemName" value="${escapeHtml(v.itemName || '')}" placeholder="예: 감속기어 세트 / [프로펠] 충전 예초기 DWC100L"></label>
      <label class="field full"><span data-deflabel>${v.reason === '불량' ? '불량 내용' : '발주 내용·메모'}</span><input class="input" name="defect" value="${escapeHtml(v.defect || '')}" placeholder="예: 입고 검수 때 시동 불량 3대 / 배송 중 파손"></label>
      <label class="field"><span>공급사</span><input class="input" name="supplier" list="df-sup" value="${escapeHtml(v.supplier || '')}"><datalist id="df-sup">${suppliers().map((x) => `<option value="${escapeHtml(x)}">`).join('')}</datalist></label>
      <label class="field"><span>도착 예정일</span><input class="input" type="date" name="eta" value="${escapeHtml(v.eta || '')}"></label>
      <label class="field"><span>선적 정보 (컨테이너·B/L)</span><input class="input" name="shipInfo" value="${escapeHtml(v.shipInfo || '')}" placeholder="예: 12월 2차 컨테이너"></label>
      <label class="field"><span>메모</span><input class="input" name="memo" value="${escapeHtml(v.memo || '')}"></label>
      <div class="field full"><span>사진 (불량 부위·포장 상태 등, 여러 장 가능)</span>
        <div data-photos style="display:flex;gap:8px;flex-wrap:wrap;margin:4px 0"></div>
        <label class="btn sm" style="align-self:flex-start">📷 사진 추가<input type="file" accept="image/*,application/pdf" multiple data-photo-input hidden></label>
        <span class="td-sub">사진은 작게 줄여 구글 드라이브 "PROPEL ERP 발주 사진" 폴더에 저장됩니다.</span></div>
    </div>
    ${d ? `<p class="td-sub" style="margin:8px 0 0">상태 <strong>${escapeHtml(d.status)}</strong> · 등록 ${escapeHtml(String(d.createdAt || '').slice(0, 10))}${d.orderDate ? ` · 발주 ${escapeHtml(d.orderDate)}` : ''}${d.arrivedDate ? ` · 도착 ${escapeHtml(d.arrivedDate)}` : ''}${d.result ? ` · 결과 ${escapeHtml(d.result)}` : ''}</p>` : ''}`,
    actions: [
      { label: '닫기' },
      ...(d ? [{ label: 'PDF로 저장', onClick: async () => { await printOrderSheet(cur || d); toast('인쇄 창에서 대상을 "PDF로 저장"으로 고르세요.', 'info'); return false; } }] : []),
      ...(d && d.status === '도착' && d.productId ? [{ label: '입고 화면으로', onClick: () => { state.draft = { tab: 'in', type: 'IN_PO', items: [{ productId: d.productId, qty: d.qty }], from: `발주 ${d.id}`, memo: `발주 ${d.id} 도착분` }; location.hash = '#/transactions?tab=in'; } }] : []),
      ...(d ? [] : [{ label: '저장하고 계속 입력', onClick: async ({ body }) => { await submit(body, false); body.querySelector('[name=itemName]').value = ''; body.querySelector('[name=itemCode]').value = ''; body.querySelector('[name=qty]').value = '1'; body.querySelector('[name=defect]').value = ''; toast('등록했습니다. 다음 줄을 입력하세요.', 'success'); return false; } }]),
      { label: d ? '저장' : '등록', variant: 'primary', submit: true, onClick: ({ body }) => submit(body, true) },
    ],
  });
  const body = m.body;
  // ---------- 사진: 등록 전에는 고른 파일을 들고 있다가 등록 직후 올림, 기존 건은 바로 올림 ----------
  let cur = d; let pending = [];
  const photoBox = body.querySelector('[data-photos]');
  const thumb = (src, label, key) => `<div style="position:relative;width:84px"><div style="width:84px;height:84px;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--surface-2);display:flex;align-items:center;justify-content:center">${src ? `<img src="${escapeHtml(src)}" alt="" style="width:100%;height:100%;object-fit:cover">` : '<span class="td-sub">PDF</span>'}</div><div class="td-sub" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(label)}</div><button type="button" class="btn sm" data-delphoto="${escapeHtml(key)}" style="position:absolute;top:2px;right:2px;padding:0 6px" aria-label="사진 빼기">✕</button></div>`;
  const drawPhotos = async () => {
    const saved = photosOf(cur);
    const urls = await Promise.all(saved.map((x) => (x.type === 'application/pdf' ? '' : receiptPreviewUrl({ fileId: x.id }).catch(() => ''))));
    photoBox.innerHTML = saved.map((x, i) => `<a href="${escapeHtml(x.link)}" target="_blank" rel="noopener" style="text-decoration:none">${thumb(urls[i], x.name, `s:${x.id}`)}</a>`).join('')
      + pending.map((f, i) => thumb(/^image\//.test(f.type) ? URL.createObjectURL(f) : '', `${f.name} (등록 때 올림)`, `p:${i}`)).join('')
      || '<span class="td-sub">첨부한 사진이 없습니다.</span>';
  };
  drawPhotos();
  body.querySelector('[data-photo-input]').addEventListener('change', async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    if (!cur) { pending.push(...files); drawPhotos(); return; }
    try { toast(`사진 ${files.length}장 올리는 중…`, 'info'); cur = await attachDefectPhotos(cur, files); drawPhotos(); onDone(); toast('사진을 올렸습니다.', 'success'); } catch (err) { toast(err.message, 'error'); }
  });
  photoBox.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-delphoto]'); if (!b) return;
    e.preventDefault();
    const [t, k] = b.dataset.delphoto.split(/:(.*)/s);
    if (t === 'p') { pending.splice(Number(k), 1); drawPhotos(); return; }
    try { cur = await removeDefectPhoto(cur, k); drawPhotos(); onDone(); toast('사진을 뺐습니다 (드라이브 파일은 남아 있음).', 'success'); } catch (err) { toast(err.message, 'error'); }
  });
  body.querySelector('[data-newprod]').addEventListener('click', () => openNewProductDialog(body.querySelector('[name=itemCode]').value || body.querySelector('[name=itemName]').value, (p) => {
    body.querySelector('[name=itemCode]').value = p.groupId;
    body.querySelector('[name=itemName]').value = p.name;
    body.querySelector('#df-prod')?.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(p.groupId)}">${escapeHtml(p.name)}</option>`);
    products.push(p);
  }, { note: '발주 화면에서 등록' }));
  const code = body.querySelector('[name=itemCode]');
  code.addEventListener('change', () => {
    const p = products.find((x) => x.groupId === code.value.trim().toUpperCase());
    if (p && !body.querySelector('[name=itemName]').value) body.querySelector('[name=itemName]').value = p.name;
  });
  body.querySelector('[name=reason]').addEventListener('change', (e) => { const bad = e.target.value === '불량'; body.querySelector('[data-kindbox]').hidden = !bad; body.querySelector('[data-deflabel]').textContent = bad ? '불량 내용' : '발주 내용·메모'; });
  const src = body.querySelector('[name=sourceId]');
  src.addEventListener('change', () => fillFromRma(body, src.value.trim()));
  async function submit(b, close) {
    const val = (k) => b.querySelector(`[name=${k}]`).value.trim();
    const p = products.find((x) => x.groupId === val('itemCode').toUpperCase());
    const raw = {
      reason: val('reason'), kind: val('kind'), sourceId: val('sourceId'), sourceType: /^R\d/.test(val('sourceId')) ? '반품' : /^S\d/.test(val('sourceId')) ? '수리' : (val('sourceId') ? '기타' : ''),
      itemCode: val('itemCode'), productId: p?.id || '', itemName: val('itemName'), qty: val('qty'), defect: val('defect'),
      supplier: val('supplier'), eta: val('eta'), shipInfo: val('shipInfo'), memo: val('memo'),
    };
    if (cur) { const [saved] = await updateDefect(cur, raw); cur = saved || cur; } else {
      const [row] = await addDefects([raw]);
      if (pending.length) {
        try { await attachDefectPhotos(row, pending); } catch (err) { toast(`발주는 등록했지만 사진을 올리지 못했습니다: ${err.message}`, 'error'); }
        pending = [];
      }
      if (!close) drawPhotos();
    }
    onDone();
    if (close) toast(d ? '저장했습니다.' : '등록했습니다.', 'success');
    return close ? true : false;
  }
  return m;
}

function fillFromRma(body, id) {
  const r = (state.rma || []).find((x) => x.id === id);
  if (!r) return;
  const p = state.products.find((x) => x.id === r.productId);
  const set = (k, val) => { const i = body.querySelector(`[name=${k}]`); if (i && !i.value && val) i.value = val; };
  body.querySelector('[name=reason]').value = '불량'; body.querySelector('[data-kindbox]').hidden = false; body.querySelector('[data-deflabel]').textContent = '불량 내용';
  if (r.type === '교환') body.querySelector('[name=kind]').value = '교환';
  else if (body.querySelector('[name=kind]').value === '초기불량') body.querySelector('[name=kind]').value = '반품수리';
  set('itemCode', p?.groupId); set('itemName', p?.name || r.productName); set('defect', [r.reason, r.symptom].filter(Boolean).join(' / '));
}

/** 발주 한 건 PDF (내용 + 사진) */
async function printOrderSheet(d) {
  const p = state.products.find((x) => x.id === d.productId);
  const photos = photosOf(d);
  const urls = await Promise.all(photos.map((x) => (x.type === 'application/pdf' ? '' : receiptPreviewUrl({ fileId: x.id }).catch(() => ''))));
  const row = (k, val) => `<tr><th>${k}</th><td>${escapeHtml(String(val ?? ''))}</td></tr>`;
  const style = document.createElement('style');
  style.textContent = `#print-area{display:none}
    @media print{@page{size:A4;margin:12mm}body>*:not(#print-area){display:none!important}#print-area{display:block;color:#000;font:10pt "Noto Sans KR",Pretendard,"Malgun Gothic",sans-serif;width:184mm;max-width:100%}}
    #print-area,#print-area *{box-sizing:border-box}
    #print-area h1{font-size:16pt;margin:0 0 1mm}#print-area .sub{color:#444;margin-bottom:5mm}
    #print-area table{width:100%;border-collapse:collapse;margin-bottom:6mm}#print-area th,#print-area td{border:1px solid #bbb;padding:1.5mm 2mm;text-align:left;vertical-align:top}
    #print-area th{background:#eee;width:28mm;white-space:nowrap}#print-area h2{font-size:12pt;margin:0 0 3mm}
    #print-area .grid{display:grid;grid-template-columns:1fr 1fr;gap:4mm}#print-area figure{margin:0;border:1px solid #bbb;padding:2mm;break-inside:avoid}
    #print-area figure img{width:100%;max-height:105mm;object-fit:contain;display:block}#print-area figcaption{font-size:8pt;margin-top:1mm;word-break:break-all}`;
  const area = document.createElement('div');
  area.id = 'print-area';
  area.innerHTML = `<h1>발주 ${escapeHtml(d.id)}</h1><div class="sub">${escapeHtml([reasonOf(d), d.kind].filter(Boolean).join(' · '))} · 상태 ${escapeHtml(d.status)} · 출력 ${dateString()}</div>
    <table>${row('모델코드', d.itemCode || p?.groupId)}${row('품목', d.itemName)}${row('수량', fmtNumber(d.qty))}${row(reasonOf(d) === '불량' ? '불량 내용' : '내용', d.defect)}
    ${row('연결', [d.sourceType, d.sourceId].filter(Boolean).join(' '))}${row('공급사', d.supplier)}${row('발주일', d.orderDate)}${row('선적 정보', d.shipInfo)}${row('도착 예정일', d.eta)}${row('도착일', d.arrivedDate)}${row('처리 결과', d.result)}${row('메모', d.memo)}
    ${row('등록', `${String(d.createdAt || '').slice(0, 10)} ${d.createdBy || ''}`)}</table>
    ${photos.length ? `<h2>사진 (${photos.length}장)</h2><div class="grid">${photos.map((x, i) => `<figure>${urls[i] ? `<img src="${escapeHtml(urls[i])}" alt="">` : `<div style="padding:8mm 2mm">PDF 파일</div>`}<figcaption>${escapeHtml(x.name)}<br>${escapeHtml(x.link)}</figcaption></figure>`).join('')}</div>` : ''}`;
  document.head.append(style); document.body.append(area);
  await Promise.all([...area.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((ok) => { img.onload = ok; img.onerror = ok; }))));
  const cleanup = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

/** 진행 현황표 인쇄 → PDF로 저장 */
function printStatus(rows, desc) {
  const groups = OPEN_STATUSES.concat(['종결', '취소']).map((s) => [s, rows.filter((d) => d.status === s)]).filter(([, l]) => l.length);
  const late = rows.filter(isLate).length;
  const style = document.createElement('style');
  style.textContent = `#print-area{display:none}
    @media print{@page{size:A4 landscape;margin:10mm}body>*:not(#print-area){display:none!important}#print-area{display:block;color:#000;font:9pt "Noto Sans KR",Pretendard,"Malgun Gothic",sans-serif}}
    #print-area h1{font-size:15pt;margin:0 0 1mm}#print-area .sub{color:#444;margin-bottom:4mm}
    #print-area .tot{display:flex;gap:5mm;margin-bottom:5mm;flex-wrap:wrap}#print-area .tot div{border:1px solid #999;padding:2mm 4mm}#print-area .tot b{display:block;font-size:12pt}
    #print-area h2{font-size:11pt;margin:5mm 0 2mm}#print-area table{width:100%;border-collapse:collapse}
    #print-area th,#print-area td{border:1px solid #bbb;padding:1mm 1.5mm;text-align:left;vertical-align:top}#print-area th{background:#eee;white-space:nowrap}
    #print-area .n{text-align:right;font-variant-numeric:tabular-nums}#print-area tr{break-inside:avoid}#print-area .late{color:#b00;font-weight:700}`;
  const area = document.createElement('div');
  area.id = 'print-area';
  area.innerHTML = `<h1>발주 진행 현황</h1><div class="sub">${escapeHtml(desc)} · ${fmtNumber(rows.length)}줄 · 작성일 ${dateString()}</div>
    <div class="tot">${OPEN_STATUSES.map((s) => `<div>${s}<b>${fmtNumber(rows.filter((d) => d.status === s).length)}</b></div>`).join('')}<div>지연<b>${fmtNumber(late)}</b></div></div>
    ${groups.map(([s, l]) => `<h2>${escapeHtml(s)} (${l.length})</h2><table><thead><tr><th>발주ID</th><th>사유</th><th>연결</th><th>모델코드</th><th>품목</th><th>수량</th><th>불량 내용</th><th>공급사</th><th>발주일</th><th>선적</th><th>도착예정</th><th>도착일</th><th>경과</th><th>결과·메모</th></tr></thead><tbody>
      ${l.map((d) => `<tr><td>${escapeHtml(d.id)}</td><td>${escapeHtml([reasonOf(d), d.kind].filter(Boolean).join(' · '))}</td><td>${escapeHtml([d.sourceType, d.sourceId].filter(Boolean).join(' '))}</td><td>${escapeHtml(d.itemCode)}</td><td>${escapeHtml(d.itemName)}</td><td class="n">${fmtNumber(d.qty)}</td><td>${escapeHtml(d.defect)}</td><td>${escapeHtml(d.supplier)}</td><td>${escapeHtml(d.orderDate)}</td><td>${escapeHtml(d.shipInfo)}</td><td class="${isLate(d) ? 'late' : ''}">${escapeHtml(d.eta)}${isLate(d) ? ' 지연' : ''}</td><td>${escapeHtml(d.arrivedDate)}</td><td class="n">${OPEN_STATUSES.includes(d.status) && d.orderDate ? `${ageDays(d)}일` : ''}</td><td>${escapeHtml([d.result, d.memo].filter(Boolean).join(' / '))}</td></tr>`).join('')}
    </tbody></table>`).join('')}`;
  document.head.append(style); document.body.append(area);
  const cleanup = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

let unsubscribe = null;
export default {
  title: '해외 발주',
  async render(el, params) {
    let tab = '진행'; let page = 1; let st = ''; let kind = ''; let sup = ''; let q = '';
    const picked = new Set();
    el.innerHTML = `
      <div class="page-head"><div><h2>해외 발주</h2><p>해외 공급사에 요청한 제품·부품을 도착·처리까지 관리합니다. 발주 사유는 불량(초기불량·반품수리·교환) / 일반 / 기타로 나눕니다. 발주필요 → 발주함 → 선적 → 도착 → 종결. 수리 화면에서 "새로 발주"한 부품도 함께 보입니다.</p></div>
        <span class="spacer"></span><button class="btn primary" data-new>＋ 발주 등록</button><button class="btn" data-xls>엑셀</button><button class="btn" data-pdf title="인쇄 창에서 'PDF로 저장'을 고르세요">현황표 PDF</button></div>
      <div class="kpis" data-kpis></div>
      <div class="card">
        <div class="tabs"><button data-tab="진행">진행 중</button><button data-tab="끝남">끝난 건</button><button data-tab="전체">전체</button><span class="spacer"></span><button class="btn sm" type="button" data-pickall title="지금 목록(탭·검색 조건)에서 고를 수 있는 줄 모두">모두 선택</button><button class="btn sm" type="button" data-picknone>모두 해제</button>
          <span class="spacer"></span>
          <select class="input" data-kind style="max-width:120px;margin:6px 4px"><option value="">모든 사유</option>${REASONS.map((k) => `<option>${k}</option>`).join('')}${DEFECT_KINDS.map((k) => `<option value="${k}">불량 · ${k}</option>`).join('')}</select>
          <select class="input" data-sup style="max-width:150px;margin:6px 4px"></select>
          <input class="input" type="search" data-q placeholder="품목·모델·연결번호·내용" style="max-width:220px;margin:6px 12px 6px 4px"></div>
        <div data-bulk style="padding:6px 12px;display:flex;gap:6px;flex-wrap:wrap;align-items:center" hidden></div>
        <div data-table><div class="loading"><div class="spinner"></div></div></div>
      </div>`;
    await Promise.all([loadDefects(true), state.rma ? null : loadRma().catch(() => null)]);

    const filtered = () => {
      const t = q.trim().toLowerCase();
      return allRows().filter((d) => (tab === '진행' ? OPEN_STATUSES.includes(d.status) : tab === '끝남' ? !OPEN_STATUSES.includes(d.status) : true)
        && (!st || (st === '지연' ? isLate(d) : d.status === st)) && (!kind || reasonOf(d) === kind || d.kind === kind) && (!sup || d.supplier === sup)
        && (!t || [d.id, d.itemName, d.itemCode, d.sourceId, d.defect, d.supplier, d.memo].join(' ').toLowerCase().includes(t)))
        .sort((a, b) => (isLate(b) - isLate(a)) || OPEN_STATUSES.indexOf(a.status) - OPEN_STATUSES.indexOf(b.status) || String(b.id).localeCompare(String(a.id)));
    };
    const draw = () => {
      const all = allRows();
      const month = dateString().slice(0, 7);
      const kpi = (key, label, n, cls = '') => `<button type="button" class="card kpi click" data-st="${key}" style="text-align:left;${st === key ? 'outline:2px solid var(--brand)' : ''}"><div class="label">${label}</div><div class="value num ${cls}">${fmtNumber(n)}</div></button>`;
      el.querySelector('[data-kpis]').innerHTML = OPEN_STATUSES.map((s) => kpi(s, s === '도착' ? '도착 · 처리 대기' : s, all.filter((d) => d.status === s).length)).join('')
        + kpi('지연', '도착 예정 지남', all.filter(isLate).length, all.some(isLate) ? 'diff-neg' : '')
        + `<div class="card kpi"><div class="label">이번 달 종결</div><div class="value num">${fmtNumber(all.filter((d) => d.status === '종결' && String(d.doneDate).startsWith(month)).length)}</div></div>`;
      el.querySelectorAll('.tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      const supSel = el.querySelector('[data-sup]');
      supSel.innerHTML = `<option value="">모든 공급사</option>${suppliers().map((x) => `<option ${x === sup ? 'selected' : ''}>${escapeHtml(x)}</option>`).join('')}`;
      const rows = filtered();
      [...picked].forEach((id) => { if (!rows.some((d) => d.id === id && d.from === 'own')) picked.delete(id); });
      const bulk = el.querySelector('[data-bulk]');
      bulk.hidden = !picked.size;
      bulk.innerHTML = `<strong>${picked.size}줄 선택</strong>
        <button class="btn sm" data-act="order">발주함</button><button class="btn sm" data-act="ship">선적</button><button class="btn sm" data-act="arrive">도착</button>
        <button class="btn sm" data-act="done">종결</button><button class="btn sm" data-act="cancel">취소</button><button class="btn sm" data-act="clear">모두 해제</button>`;
      renderTable(el.querySelector('[data-table]'), {
        rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: () => 'clickable',
        empty: tab === '진행' ? '<strong>진행 중인 발주가 없습니다</strong>"＋ 발주 등록"으로 추가하세요.' : '<strong>해당하는 줄이 없습니다</strong>',
        columns: [
          { label: '', html: (d) => (d.from === 'own' ? `<input type="checkbox" data-pick="${escapeHtml(d.id)}" ${picked.has(d.id) ? 'checked' : ''} aria-label="선택">` : '') },
          { label: '발주ID', html: (d) => `<span class="td-main">${escapeHtml(d.id)}</span><div class="td-sub">${d.from === 'repair' ? '수리 부품' : escapeHtml(String(d.createdAt || '').slice(0, 10))}</div><button hidden data-open="${escapeHtml(d.id)}"></button>` },
          { label: '사유', html: (d) => `<span class="chip ${reasonOf(d) === '불량' ? 'warn' : reasonOf(d) === '일반' ? 'acc' : 'mute'}">${escapeHtml(reasonOf(d))}</span>${d.kind ? `<div class="td-sub">${escapeHtml(d.kind)}</div>` : ''}${d.sourceId ? `<div class="td-sub">${escapeHtml([d.sourceType, d.sourceId].filter(Boolean).join(' '))}</div>` : ''}` },
          { label: '품목', html: (d) => `<span class="td-main">${escapeHtml(d.itemName.slice(0, 40))}</span><div class="td-sub">${escapeHtml([d.itemCode, d.defect.slice(0, 40)].filter(Boolean).join(' · '))}</div>` },
          { label: '수량', align: 'r', html: (d) => `<span class="num">${fmtNumber(d.qty)}</span>` },
          { label: '공급사', html: (d) => escapeHtml(d.supplier || '–') },
          { label: '상태', html: chip },
          { label: '일정', html: (d) => `<div class="td-sub">${[d.orderDate && `발주 ${d.orderDate}`, d.shipInfo && `선적 ${d.shipInfo}`, d.eta && `예정 ${d.eta}`, d.arrivedDate && `도착 ${d.arrivedDate}`].filter(Boolean).map(escapeHtml).join('<br>') || '–'}</div>` },
          { label: '경과', align: 'r', html: (d) => (OPEN_STATUSES.includes(d.status) && d.orderDate ? `<span class="num">${fmtNumber(ageDays(d))}일</span>` : '<span class="td-sub">–</span>') },
        ],
      });
    };
    const refresh = () => draw();
    unsubscribe = onStateChange(() => { if (el.isConnected) draw(); });

    async function bulkAct(act) {
      const list = allRows().filter((d) => picked.has(d.id) && d.from === 'own');
      if (act === 'clear') { picked.clear(); draw(); return; }
      const fields = {
        order: `<label class="field"><span>발주일</span><input class="input" type="date" name="date" value="${dateString()}"></label><label class="field"><span>공급사 (바꿀 때만)</span><input class="input" name="supplier" list="df-sup2"><datalist id="df-sup2">${suppliers().map((x) => `<option value="${escapeHtml(x)}">`).join('')}</datalist></label><label class="field"><span>도착 예정일</span><input class="input" type="date" name="eta"></label>`,
        ship: `<label class="field"><span>선적 정보 (컨테이너·B/L)</span><input class="input" name="shipInfo"></label><label class="field"><span>도착 예정일</span><input class="input" type="date" name="eta"></label>`,
        arrive: `<label class="field"><span>도착일</span><input class="input" type="date" name="date" value="${dateString()}"></label>`,
        done: `<label class="field"><span>처리 결과</span><select class="input" name="result">${RESULTS.map((r) => `<option>${r}</option>`).join('')}</select></label><label class="field"><span>종결일</span><input class="input" type="date" name="date" value="${dateString()}"></label>`,
        cancel: '<label class="field full"><span>취소 사유</span><input class="input" name="reason"></label>',
      }[act];
      const title = { order: '발주함으로', ship: '선적으로', arrive: '도착으로', done: '종결', cancel: '취소' }[act];
      openModal({
        title: `${list.length}줄 ${title}`,
        body: `<div class="form-grid">${fields}</div>${act === 'done' && list.some((d) => d.productId) ? '<p class="td-sub">재고로 받을 제품은 종결 전에 줄을 열어 "입고 화면으로"로 입고 처리하세요.</p>' : ''}`,
        actions: [{ label: '닫기' }, {
          label: '적용', variant: 'primary', submit: true,
          onClick: async ({ body }) => {
            const extra = {}; body.querySelectorAll('[name]').forEach((i) => { if (i.value.trim()) extra[i.name] = i.value.trim(); });
            await moveDefects(list, act, extra);
            picked.clear(); draw(); toast(`${list.length}줄을 바꿨습니다.`, 'success');
            return true;
          },
        }],
      });
    }

    el.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('[data-new]')) { openForm(null, {}, refresh); return; }
      if (t.closest('[data-xls]')) { downloadWorkbook(`발주_${dateString()}.xlsx`, defectWorkbook(filtered())).catch((err) => toast(err.message, 'error')); return; }
      if (t.closest('[data-pdf]')) { const rows = filtered(); if (!rows.length) { toast('출력할 줄이 없습니다.', 'error'); return; } printStatus(rows, [tab === '진행' ? '진행 중' : tab === '끝남' ? '끝난 건' : '전체', st, kind, sup, q && `검색 "${q}"`].filter(Boolean).join(' · ')); toast('인쇄 창에서 대상을 "PDF로 저장"으로 고르세요.', 'info'); return; }
      const tb = t.closest('.tabs [data-tab]'); if (tb) { tab = tb.dataset.tab; st = ''; page = 1; draw(); return; }
      const k = t.closest('[data-st]'); if (k) { st = st === k.dataset.st ? '' : k.dataset.st; tab = '진행'; page = 1; draw(); return; }
      const a = t.closest('[data-bulk] [data-act]'); if (a) { bulkAct(a.dataset.act); return; }
      if (t.closest('[data-pickall]')) { filtered().filter((d) => d.from === 'own').forEach((d) => picked.add(d.id)); draw(); return; }
      if (t.closest('[data-picknone]')) { picked.clear(); draw(); return; }
      if (t.matches('[data-pick]')) { if (t.checked) picked.add(t.dataset.pick); else picked.delete(t.dataset.pick); draw(); return; }
      const tr = t.closest('tr.clickable');
      if (tr && !t.closest('input,button,a')) {
        const id = tr.querySelector('[data-open]')?.dataset.open;
        const d = allRows().find((x) => x.id === id);
        if (!d) return;
        if (d.from === 'repair') { location.hash = `#/repairs?open=${encodeURIComponent(d.sourceId)}`; return; }
        openForm(state.defects.find((x) => x.id === id), {}, refresh);
      }
    });
    el.querySelector('[data-kind]').addEventListener('change', (e) => { kind = e.target.value; page = 1; draw(); });
    el.querySelector('[data-sup]').addEventListener('change', (e) => { sup = e.target.value; page = 1; draw(); });
    el.querySelector('[data-q]').addEventListener('input', (e) => { q = e.target.value; page = 1; draw(); });
    draw();
    const rma = params?.get('rma');
    if (rma) { const m = openForm(null, { sourceId: rma }, refresh); fillFromRma(m.body, rma); }
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
