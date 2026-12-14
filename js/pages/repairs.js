// 수리: 검수에서 "수리로 보내기"로 넘어온 반품 불량·파손·기타와 대여 장비를 고쳐서 다시 판매(또는 대여)하기까지
//   진단(부품 필요/필요 없음) → 수리 대기(부품 발주·도착) → 수리 진행 → 수리 완료 → 판매 등록(새상품·리퍼·중고·전시)
//   언제든 수리 불가 → 부품용·폐기·택배사 인계. 파손 건은 택배사 보상을 신청해야 수리 완료·폐기 가능
import { state, onStateChange } from '../core/state.js';
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast, confirmDialog } from '../components/modal.js';
import { warehouseOptions, kindChip } from '../components/formParts.js';
import { allowingNegative } from '../components/stockGuard.js';
import { downloadWorkbook } from '../utils/fileReader.js';
import {
  loadRepairs, partsOf, stageOf, repairWorkbook, repairDays, STAGES, PART_STATES, SALE_RESULTS, RENTAL_SALE_RESULTS, GIVEUP_RESULTS, resultLabel,
  saveDiagnosis, addPart, updateParts, completeRepair, finishRepair, OPEN, repairHold,
} from '../services/repairService.js';
import { loadRma } from '../services/rmaService.js';
import { compBlockHtml, bindCompBlock } from '../components/compForm.js';
import { compInfo } from '../services/compensationService.js';
import { confirmSale } from '../components/unitActions.js';
import { printLabelsFor } from '../components/unitLabel.js';

const REPAIRER_KEY = 'propel.repairer';
const lastRepairer = () => { try { return localStorage.getItem(REPAIRER_KEY) || ''; } catch { return ''; } };
const rememberRepairer = (v) => { try { if (v) localStorage.setItem(REPAIRER_KEY, v); } catch { /* 기억은 편의 기능 */ } };
const prod = (pid) => state.products.find((p) => p.id === pid);
const whName = (id) => state.warehouses.find((w) => w.id === id)?.name || id || '';
const what = (r) => (r.sourceType === '대여' ? r.itemCode : prod(r.productId)?.groupId || r.productId);
const stockOf = (pid, wid) => state.stock.find((s) => s.productId === pid && s.warehouseId === wid)?.qty || 0;
const compact = (v) => String(v || '').toUpperCase().replace(/[-_\s]/g, '');
const byCode = (code) => { const c = compact(code); if (!c) return null; const hits = state.products.filter((p) => compact(p.groupId) === c); return hits.find((p) => p.active !== 'N') || hits[0] || null; };
const won = (n) => `${fmtNumber(n || 0)}원`;
const STATE_CHIP = { 발주필요: 'danger', 발주: 'warn', 도착: 'ok', 재고: 'info', 사용: 'mute', 취소: 'mute' };
const picked = new Set(); // 라벨 인쇄할 수리 건
/** 라벨 인쇄: 처음 붙인 물건 라벨(반품 R·대여 품목코드)과 같은 라벨. 같은 물건은 한 장만 */
async function printFor(ids) { try { await printLabelsFor(ids); } catch (e) { toast(e.message, 'error'); } }
const STATE_LABEL = { 발주필요: '발주 필요', 발주: '발주함', 도착: '도착', 재고: '재고 사용 예정', 사용: '재고에서 사용', 취소: '뺌' };

function stageChip(s, hold = false) {
  const cls = s.key === 'done' ? 'ok' : s.key === 'giveup' ? 'mute' : s.late ? 'danger' : s.key === 1 ? 'danger' : s.key === 4 ? 'info' : s.key === 3 ? 'acc' : 'warn';
  return `<span class="chip ${cls}">${escapeHtml(s.label)}</span>${hold ? ' <span class="chip danger">보상 신청 전 · 보류</span>' : ''}`;
}
const rmaOf = (r) => (r.sourceType === '반품교환' ? (state.rma || []).find((x) => x.id === r.sourceId) : null);

/** 수리 상세: 단계 표시 + 지금 할 일 */
function openRepair(id) {
  const sel = new Set(); // 고른 부품 줄
  // 아래 고정줄의 초록 버튼 = 지금 단계의 일 (수리 완료 / 판매 등록) — 수리 내용을 적은 뒤 스크롤하지 않아도 되게
  const m = openModal({ title: `수리 ${id}`, wide: true, body: '', actions: [{ label: '닫기' }, { label: '라벨 인쇄 (A4)', onClick: async () => { await printFor([id]); return false; } },
    { label: '지금 할 일', variant: 'primary', onClick: () => { const a = footBtn?.dataset.go; const b = a && body.querySelector(`[data-act="${a}"]`); if (b) { b.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); b.click(); } return false; } }] });
  const body = m.body;
  const footBtn = [...m.dialog.querySelectorAll('.modal-foot button')].pop();
  const paintFoot = (r, st, hold) => {
    const go = r.status === '진행' && st.key === 3 && !hold ? 'complete' : r.status === '수리완료' ? 'sale' : '';
    footBtn.hidden = !go; footBtn.dataset.go = go;
    footBtn.textContent = go === 'complete' ? '수리 완료' : go === 'sale' ? '판매 등록' : '';
    footBtn.disabled = go === 'sale' && r.sourceType !== '대여' && !body.querySelector('[data-f="sale"]')?.value; // 판매 방법을 고르기 전엔 흐리게
  };
  const cur = () => state.repairs.find((x) => x.id === id);

  function draw() {
    const r = cur(); if (!r) { body.innerHTML = '<div class="empty">수리 건을 찾을 수 없습니다.</div>'; return; }
    const parts = partsOf(r.id);
    const allParts = (state.repairParts || []).filter((p) => p.repairId === r.id);
    const st = stageOf(r, parts);
    const open = r.status === '진행';
    const rental = r.sourceType === '대여';
    const p = prod(r.productId);
    const cost = parts.reduce((a, x) => a + (x.unitCost || 0) * (x.qty || 0), 0);
    [...sel].forEach((k) => { if (!parts.some((x) => x.id === k)) sel.delete(k); });
    const stepIdx = st.key === 'done' ? 5 : st.key === 'giveup' ? -1 : st.key;
    if (r.sourceType === '반품교환' && !state.rma) { loadRma().then(() => draw()).catch(() => { /* 보상 칸 없이 */ }); }
    const hold = repairHold(r);
    const rma = rmaOf(r);
    body.innerHTML = `
      <dl class="dl" style="grid-template-columns:110px 1fr 110px 1fr">
        <dt>들어온 곳</dt><dd>${escapeHtml(r.sourceType)} <strong>${escapeHtml(r.sourceId)}</strong> · 검수 ${escapeHtml(r.inspectionId)}</dd>
        <dt>${rental ? '대여 장비' : '제품'}</dt><dd><strong>${escapeHtml(what(r))}</strong> <span class="td-sub">${escapeHtml(rental ? '' : (p?.name || '').slice(0, 40))}</span></dd>
        <dt>접수</dt><dd>${escapeHtml(r.acceptDate)} · ${fmtNumber(repairDays(r))}일째</dd>
        <dt>창고</dt><dd>${escapeHtml(whName(r.warehouseId))}</dd>
        ${(state.rma || []).find((x) => x.id === r.sourceId)?.serialNo ? `<dt>시리얼(S/N)</dt><dd>${escapeHtml(state.rma.find((x) => x.id === r.sourceId).serialNo)}</dd>` : ''}
        <dt>증상</dt><dd style="grid-column:span 3">${escapeHtml(r.symptom || '–')}</dd>
      </dl>
      <ol class="rsteps" aria-label="수리 단계">${STAGES.map((s, i) => `<li class="${stepIdx > i ? 'done' : stepIdx === i ? 'now' : ''}"><span>${stepIdx > i ? '✓' : i + 1}</span>${escapeHtml(s)}</li>`).join('')}</ol>
      <p style="margin:4px 0 14px">지금: ${stageChip(st, hold)}${st.key === 'giveup' || st.key === 'done' ? '' : ` <span class="td-sub">${escapeHtml(nextHint(st, parts))}</span>`}</p>
      ${open && hold ? '<p class="notice warn" style="margin:0 0 10px">파손 건: 진단·부품 발주는 지금 해도 되지만, <b>수리 완료·수리 불가</b>는 아래 택배사 보상을 신청(또는 "보상 안 함")한 뒤에 됩니다.</p>' : ''}
      ${rma ? compBlockHtml(rma) : ''}

      <section class="rsec"><h4>1. 진단</h4>
        ${open ? `<textarea class="input" data-diag rows="2" maxlength="500" placeholder="원인과 확인한 내용 (예: 모터 소손, 스위치 파손)">${escapeHtml(r.diagnosis)}</textarea>
          <div class="rsec-foot"><span class="td-sub">${r.partsNeed === 'Y' ? '부품 필요로 정함 → 아래에서 부품을 적으세요.' : r.partsNeed === 'N' ? '부품 필요 없음으로 정함 → 바로 수리 진행.' : '부품이 필요한지 정하면 수리 대기 / 수리 진행으로 나뉩니다.'}</span>
            <button type="button" class="btn sm" data-act="diag">진단만 저장</button><button type="button" class="btn sm ${st.key === 0 ? 'primary' : ''}" data-act="diagY">${r.partsNeed === 'Y' ? '✓ ' : ''}부품 필요 → 수리 대기</button><button type="button" class="btn sm ${st.key === 0 ? 'primary' : ''}" data-act="diagN">${r.partsNeed === 'N' ? '✓ ' : ''}부품 필요 없음 → 수리 진행</button></div>`
    : `<p class="pre">${escapeHtml(r.diagnosis || '–')}</p>`}
      </section>

      <section class="rsec"><h4>2·3. 부품 발주 · 도착 <span class="td-sub">${parts.length ? `${fmtNumber(parts.length)}줄 · 부품비 ${won(cost)}` : ''}</span></h4>
        ${allParts.length ? `<div class="table-wrap"><table class="data"><thead><tr>${open ? '<th style="width:36px"></th>' : ''}<th>부품</th><th class="r">수량</th><th>조달</th><th>상태</th><th>발주</th><th>도착 예정</th><th>도착</th><th class="r">금액</th></tr></thead><tbody>
          ${allParts.map((x) => { const pp = prod(x.productId); const late = x.state === '발주' && x.eta && x.eta < dateString();
    return `<tr style="${x.state === '취소' ? 'opacity:.5' : ''}">
            ${open ? `<td>${['발주필요', '발주', '재고'].includes(x.state) ? `<input type="checkbox" data-sel="${escapeHtml(x.id)}" ${sel.has(x.id) ? 'checked' : ''} aria-label="${escapeHtml(x.name)} 고르기">` : ''}</td>` : ''}
            <td><span class="td-main">${escapeHtml(x.name)}</span>${pp ? `<div class="td-sub">${escapeHtml(pp.groupId)}${x.procure === '재고' ? ` · ${escapeHtml(whName(r.warehouseId))} 재고 ${fmtNumber(stockOf(pp.id, r.warehouseId))}` : ''}</div>` : ''}${x.memo ? `<div class="td-sub">${escapeHtml(x.memo)}</div>` : ''}</td>
            <td class="r num">${fmtNumber(x.qty)}</td><td>${escapeHtml(x.procure === '재고' ? '재고 사용' : '발주')}</td>
            <td><span class="chip ${STATE_CHIP[x.state] || 'mute'}">${escapeHtml(STATE_LABEL[x.state] || x.state)}</span>${late ? ' <span class="chip danger">지연</span>' : ''}</td>
            <td class="td-sub">${escapeHtml([x.orderDate, x.supplier].filter(Boolean).join(' · ') || '–')}</td>
            <td class="td-sub">${escapeHtml(x.eta || '–')}</td><td class="td-sub">${escapeHtml(x.arrivedDate || '–')}</td>
            <td class="r num">${x.unitCost ? won(x.unitCost * x.qty) : '–'}</td></tr>`; }).join('')}
          </tbody></table></div>` : `<p class="td-sub">${open ? '필요한 부품을 아래에서 추가하세요. 같은 곳에 함께 주문하는 부품은 여러 줄을 골라 한 번에 발주·도착 처리할 수 있습니다.' : '사용한 부품이 없습니다.'}</p>`}
        ${open && parts.some((x) => ['발주필요', '발주', '재고'].includes(x.state)) ? `
          <div class="rbatch-head td-sub">줄을 고르지 않으면 해당하는 줄 모두를 처리합니다 · 고른 줄 <strong data-selcount>${sel.size}</strong>개 <button type="button" class="btn sm" data-act="selall" style="margin-left:8px">모두 선택</button><button type="button" class="btn sm" data-act="selnone">모두 해제</button><button type="button" class="btn sm" data-act="cost" title="고른 줄(안 고르면 단가가 빈 줄 모두)의 단가 — 보상 청구 금액에 쓰임">단가 넣기</button><button type="button" class="btn sm" data-act="cancelpart" style="margin-left:8px">고른 줄 빼기</button></div>
          ${parts.some((x) => x.state === '발주필요') ? `<div class="rbatch">
            <strong class="rbatch-label">발주</strong>
            <label class="field"><span>발주일</span><input class="input" type="date" data-f="orderDate" value="${dateString()}"></label>
            <label class="field" style="flex:1;min-width:160px"><span>발주처</span><input class="input" data-f="supplier" maxlength="100" placeholder="예: 본사 AS팀, 제조사"></label>
            <label class="field"><span>도착 예정일</span><input class="input" type="date" data-f="eta"></label>
            <button type="button" class="btn sm primary" data-act="order">고른 줄 발주 등록</button>
          </div>` : ''}
          ${parts.some((x) => x.state === '발주') ? `<div class="rbatch">
            <strong class="rbatch-label">도착</strong>
            <label class="field"><span>도착일</span><input class="input" type="date" data-f="arrivedDate" value="${dateString()}"></label>
            <button type="button" class="btn sm primary" data-act="arrive">고른 줄 도착 처리</button>
          </div>` : ''}` : ''}
        ${open ? `<div class="radd">
            <label class="field" style="flex:2;min-width:180px"><span>부품 이름</span><input class="input" data-f="pname" maxlength="100" placeholder="예: 스위치 ASSY"></label>
            <label class="field" style="flex:1;min-width:140px"><span>모델코드 (재고 부품이면)</span><input class="input" data-f="pcode" list="repair-products" placeholder="선택"><button type="button" class="link-btn newprod-link" data-act="newpart">목록에 없으면 ＋ 새 부품 등록</button></label>
            <label class="field" style="width:80px"><span>수량</span><input class="input" type="number" min="1" data-f="pqty" value="1"></label>
            <label class="field" style="width:140px"><span>조달</span><select class="input" data-f="procure"><option value="발주">새로 발주</option><option value="재고">재고에서 사용</option></select></label>
            <label class="field" style="width:110px"><span>단가 (원)</span><input class="input" data-f="pcost" inputmode="numeric" placeholder="선택"></label>
            <button type="button" class="btn sm" data-act="addpart">부품 추가</button>
          </div>
          <datalist id="repair-products">${state.products.filter((x) => x.active !== 'N' && x.groupId).map((x) => `<option value="${escapeHtml(x.groupId)}">${escapeHtml(x.name.slice(0, 50))}</option>`).join('')}</datalist>` : ''}
      </section>

      <section class="rsec"><h4>4. 수리 완료</h4>
        ${r.status === '진행' ? (st.key === 3 && hold ? '<p class="notice error" style="margin:0">파손 건이라 택배사 보상을 신청(또는 "보상 안 함")해야 수리 완료를 기록할 수 있습니다. <button type="button" class="btn sm primary" data-compjump="apply">택배사 보상 신청</button> <button type="button" class="btn sm" data-compjump="decline">보상 안 함</button></p>' : st.key === 3 ? `<div class="form-grid">
            <label class="field"><span>수리자</span><input class="input" data-f="repairer" maxlength="50" value="${escapeHtml(lastRepairer())}"></label>
            <label class="field"><span>수리 완료일</span><input class="input" type="date" data-f="repairedDate" value="${dateString()}"></label>
            ${rental ? '' : `<label class="field"><span>공임 (원, 선택)</span><input class="input" data-f="labor" inputmode="numeric" placeholder="택배사 보상 청구액에 더해짐" value="${r.laborCost || ''}"></label>`}
            <label class="field full"><span>수리 내용</span><textarea class="input" data-f="content" rows="2" maxlength="500" placeholder="무엇을 고쳤는지, 시운전 결과"></textarea></label>
          </div>
          <div class="rsec-foot"><span class="td-sub">${parts.some((x) => x.state === '재고') ? `"재고 사용" 부품은 이때 ${escapeHtml(whName(r.warehouseId))} 재고에서 빠집니다.` : ''}</span><button type="button" class="btn primary sm" data-act="complete">수리 완료</button></div>`
    : `<p class="td-sub">${st.key === 0 ? '먼저 부품이 필요한지 정하세요.' : st.key === 1 ? '필요한 부품을 적고 발주하세요.' : '발주한 부품이 모두 도착하면 수리 진행으로 바뀌고 수리 완료를 기록할 수 있습니다.'}</p>`)
    : r.repairedDate ? `<p>${escapeHtml(r.repairedDate)} · ${escapeHtml(r.repairer)} · 부품비 ${won(r.partsCost)}${r.laborCost ? ` · 공임 ${won(r.laborCost)}` : ''}</p><p class="pre">${escapeHtml(r.content)}</p>` : '<p class="td-sub">–</p>'}
      </section>

      <section class="rsec"><h4>5. 판매 등록</h4>
        ${r.status === '수리완료' ? `<div class="form-grid">
            <label class="field"><span>처리</span><select class="input" data-f="sale">${rental ? '' : '<option value="" selected disabled>골라 주세요 (리퍼·중고·전시·새상품)</option>'}${(rental ? RENTAL_SALE_RESULTS : SALE_RESULTS).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join('')}</select></label>
            ${rental ? '' : `<label class="field"><span>입고 창고</span><select class="input" data-f="saleWh">${warehouseOptions(r.warehouseId)}</select></label>`}
            <label class="field full"><span>메모</span><input class="input" data-f="saleMemo" maxlength="200" placeholder="예: 리퍼 상품으로 등록, 박스 교체"></label>
          </div>
          <div class="rsec-foot"><span class="td-sub">${rental ? '장비 상태가 정상이 되어 다시 대여할 수 있습니다.' : '새상품은 일반재고로 들어가고(고른 뒤 한 번 더 확인), 리퍼·중고·전시는 자산 재고에 그 등급으로 잡힙니다.'}</span><button type="button" class="btn primary sm" data-act="sale">판매 등록</button></div>`
    : r.status === '완료' || r.status === '수리불가' ? `<p>${stageChip(st)} ${escapeHtml(r.doneDate)}${r.resultTxnId ? ` · 입고 거래 ${escapeHtml(r.resultTxnId)}` : ''}${r.resultAssetId && !rental ? ` · <a href="#/assets">자산 ${escapeHtml(r.resultAssetId)}</a>` : ''}</p>${r.memo ? `<p class="td-sub">${escapeHtml(r.memo)}</p>` : ''}`
    : '<p class="td-sub">수리 완료를 기록하면 판매 등록을 할 수 있습니다.</p>'}
      </section>

      ${OPEN.includes(r.status) ? `<details class="rsec"><summary><strong>수리 불가</strong> <span class="td-sub">부품을 구할 수 없거나 수리비가 더 들 때</span></summary>
        <div class="form-grid" style="margin-top:10px">
          <label class="field"><span>처리</span><select class="input" data-f="giveup">${GIVEUP_RESULTS.filter(([k]) => !rental || k === '폐기').map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join('')}</select></label>
          ${hold ? '<p class="notice error full" style="margin:0">파손 건이라 택배사 보상을 신청(또는 "보상 안 함")해야 수리 불가 처리를 할 수 있습니다.</p>' : ''}
          ${rental ? '' : `<label class="field"><span>보관 창고</span><select class="input" data-f="giveupWh">${warehouseOptions(r.warehouseId)}</select></label>`}
          <label class="field full"><span>사유</span><input class="input" data-f="giveupMemo" maxlength="200" placeholder="예: 단종으로 부품 없음"></label>
        </div>
        <div class="rsec-foot"><span class="td-sub">아직 발주하지 않은 부품 줄과 재고 사용 예정 줄은 함께 뺍니다. 이미 도착한 부품은 따로 정리해 주세요.</span><button type="button" class="btn danger sm" data-act="giveup">수리 불가 처리</button></div>
      </details>` : ''}`;
    paintFoot(r, st, hold);
  }

  function nextHint(st, parts) {
    if (st.key === 0) return '원인을 적고 부품이 필요한지 정하세요.';
    if (st.key === 1) return parts.length ? `발주할 부품 ${parts.filter((x) => x.state === '발주필요').length}줄을 골라 발주 등록하세요.` : '필요한 부품을 아래에서 적으세요.';
    if (st.key === 2) return '부품이 오면 도착 처리하세요 (라벨을 찍어 휴대폰에서도 가능).';
    if (st.key === 3) return '수리를 마치면 수리 내용을 적고 수리 완료를 누르세요.';
    if (st.key === 4) return '새상품·리퍼·중고·전시 중에서 골라 등록하세요.';
    return '';
  }

  const f = (k) => body.querySelector(`[data-f="${k}"]`)?.value ?? '';
  body.addEventListener('change', (e) => {
    const c = e.target.closest('[data-sel]');
    if (c) { if (c.checked) sel.add(c.dataset.sel); else sel.delete(c.dataset.sel); const n = body.querySelector('[data-selcount]'); if (n) n.textContent = sel.size; }
    if (e.target.closest('[data-f="sale"]') && footBtn.dataset.go === 'sale') footBtn.disabled = !e.target.value;
  });
  body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.preventDefault(); }); // 창 안 Enter 로 닫히지 않게
  body.addEventListener('click', async (e) => {
    const jump = e.target.closest('[data-compjump]');
    if (jump) { body.querySelector(`[data-compbox] [data-comp="${jump.dataset.compjump}"]`)?.click(); return; }
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const act = btn.dataset.act; const r = cur();
    if (act === 'selall' || act === 'selnone') {
      body.querySelectorAll('[data-sel]').forEach((c) => { c.checked = act === 'selall'; if (c.checked) sel.add(c.dataset.sel); else sel.delete(c.dataset.sel); });
      const n = body.querySelector('[data-selcount]'); if (n) n.textContent = sel.size;
      return;
    }
    if (act === 'newpart') {
      const { openNewProductDialog } = await import('../components/newProduct.js');
      openNewProductDialog(f('pcode').trim() || f('pname').trim(), (p) => {
        const c = body.querySelector('[data-f=pcode]'); if (c) c.value = p.groupId;
        const n = body.querySelector('[data-f=pname]'); if (n && !n.value.trim()) n.value = p.name;
      }, { note: '수리 부품에서 등록' });
      return;
    }
    const picked = () => partsOf(r.id).filter((x) => sel.has(x.id));
    m.setError(''); btn.disabled = true;
    try {
      if (act === 'diag') { await saveDiagnosis(r, body.querySelector('[data-diag]').value); toast('진단을 저장했습니다.', 'success'); }
      else if (act === 'diagY' || act === 'diagN') {
        await saveDiagnosis(r, body.querySelector('[data-diag]').value, { partsNeed: act === 'diagY' ? 'Y' : 'N' });
        toast(act === 'diagY' ? '부품 필요 → 수리 대기. 아래에서 부품을 적으세요.' : '부품 필요 없음 → 수리 진행', 'success');
      }
      else if (act === 'addpart') {
        const code = f('pcode').trim(); const pp = code ? byCode(code) : null;
        if (code && !pp) throw new Error(`"${code}" 모델코드를 제품마스터에서 찾을 수 없습니다. 재고에 없는 부품이면 모델코드를 비우고 이름만 적으세요.`);
        await addPart(r, { name: f('pname'), productId: pp?.id || '', qty: f('pqty'), procure: f('procure'), unitCost: f('pcost') });
        toast('부품을 추가했습니다.', 'success');
      } else if (act === 'cost') {
        const list = picked().length ? picked() : partsOf(r.id).filter((x) => !x.unitCost && x.state !== '취소');
        if (!list.length) throw new Error('단가를 넣을 줄을 왼쪽 칸에서 골라 주세요.');
        const v = await new Promise((res) => {
          let done = false;
          const pm = openModal({ title: '부품 단가 (1개 값)', body: `<p class="td-sub" style="margin-top:0">${escapeHtml(list.map((x) => `${x.name} ×${x.qty}`).join(', '))}</p><label class="field"><span>단가 (원)</span><input class="input" name="c" inputmode="numeric" placeholder="예) 12000" autofocus></label>`,
            actions: [{ label: '그만두기' }, { label: '넣기', variant: 'primary', submit: true, onClick: ({ body: b }) => { done = true; res(b.querySelector('[name=c]').value); return true; } }] });
          pm.dialog.addEventListener('close', () => { if (!done) res(null); });
        });
        if (v === null) return;
        await updateParts(r, list, 'cost', { unitCost: v });
        sel.clear();
        toast(`${list.length}줄에 단가를 넣었습니다.`, 'success');
      } else if (act === 'order' || act === 'arrive' || act === 'cancelpart') {
        const want = { order: '발주필요', arrive: '발주' }[act];
        // 줄을 안 골랐으면: 발주는 "발주 필요" 줄 모두, 도착은 "발주함" 줄 모두 (한 줄뿐일 때 체크하지 않아도 되게)
        const list = picked().length ? picked() : want ? partsOf(r.id).filter((x) => x.state === want) : [];
        if (!list.length) throw new Error(act === 'cancelpart' ? '뺄 줄을 왼쪽 칸에서 골라 주세요.' : '처리할 부품 줄이 없습니다.');
        if (want && list.some((x) => x.state !== want)) throw new Error(act === 'order' ? '발주가 필요한 줄만 골라 주세요.' : '발주한 줄만 골라 주세요.');
        if (act === 'cancelpart' && !(await confirmDialog(`${list.map((x) => x.name).join(', ')} 줄을 뺄까요?`, { confirmLabel: '빼기' }))) return;
        await updateParts(r, list, act === 'cancelpart' ? 'cancel' : act, { orderDate: f('orderDate'), supplier: f('supplier'), eta: f('eta'), arrivedDate: f('arrivedDate') });
        sel.clear();
        toast(act === 'order' ? '발주를 기록했습니다.' : act === 'arrive' ? '도착을 기록했습니다.' : '줄을 뺐습니다.', 'success');
      } else if (act === 'complete') {
        const repairer = f('repairer').trim(); rememberRepairer(repairer);
        // 보상 청구하는 건인데 부품 단가가 빈 줄 → 청구 금액이 적게 잡히니 한 번 확인
        const rmaC = rmaOf(r); const noCost = partsOf(r.id).filter((x) => ['재고', '도착', '사용'].includes(x.state) && !x.unitCost);
        if (rmaC && compInfo(rmaC).target && compInfo(rmaC).status !== '안함' && noCost.length
          && !(await confirmDialog(`단가가 비어 있는 부품 ${noCost.length}줄 (${noCost.map((x) => x.name).join(', ')})이 있습니다.\n이대로면 택배사 보상 청구 금액에 부품비가 0원으로 들어갑니다. "취소"를 누르고 부품 표의 [단가 넣기]로 넣은 뒤 완료하는 것을 권합니다.`, { title: '부품 단가 확인', confirmLabel: '0원으로 그대로 완료' }))) { body.querySelector('[data-act="cost"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
        await allowingNegative((neg) => completeRepair(r, { repairer, content: f('content'), repairedDate: f('repairedDate'), laborCost: f('labor'), allowNegative: neg }));
        toast('수리 완료를 기록했습니다. 이제 판매 등록을 하세요.', 'success');
      } else if (act === 'sale') {
        if (!(await confirmSale(f('sale')))) return;
        const saved = await finishRepair(r, { result: f('sale'), warehouseId: f('saleWh'), memo: f('saleMemo').trim() });
        toast(saved.resultTxnId ? `새상품으로 일반재고에 입고했습니다 (${saved.resultTxnId}).` : saved.sourceType === '대여' ? '장비를 다시 대여할 수 있습니다.' : `자산 ${saved.resultAssetId}(${resultLabel(saved.result)})로 등록했습니다.`, 'success');
      } else if (act === 'giveup') {
        const result = f('giveup');
        if (result === '택배사인계') { if (!(await confirmSale(result))) return; }
        else if (!(await confirmDialog(`${r.id}을(를) 수리 불가(${resultLabel(result)})로 처리할까요?`, { confirmLabel: '수리 불가 처리', danger: true }))) return;
        await finishRepair(r, { result, warehouseId: f('giveupWh'), memo: f('giveupMemo').trim() });
        toast('수리 불가로 처리했습니다.', 'success');
      }
      draw();
    } catch (err) {
      // 오류는 누른 버튼 바로 옆 한 곳에만 (아래쪽에 같은 말이 두 번 뜨지 않게)
      let shown = false;
      if (err.code !== 'cancelled' && err.code !== 'conflict') {
        const host = btn.closest('.rsec-foot, .rbatch, .radd, .rbatch-head');
        if (host) { host.querySelector('.inline-err')?.remove(); host.insertAdjacentHTML('beforeend', `<span class="form-error inline-err">${escapeHtml(err.message)}</span>`); host.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); shown = true; }
      }
      if (shown) { /* 버튼 옆에 보여 줌 */ } else if (err.code === 'conflict') { // 그사이 다른 사람이 바꿈 → 최신으로 다시 그림 (새로고침 없이)
        try { await loadRepairs(true); } catch { /* 그대로 */ }
        draw(); m.setError('그사이 다른 사람이 이 수리 건을 바꿨습니다. 최신 내용으로 다시 보여 드렸으니 확인하고 다시 눌러 주세요.');
      } else if (err.code !== 'cancelled') m.setError(err.message);
    } finally { btn.disabled = false; }
  });
  bindCompBlock(body, { onChanged: () => draw() });
  draw();
}

let unsubscribe = null;
export default {
  title: '수리',
  async render(el, params) {
    let tab = '진행'; let page = 1; let stage = ''; let q = ''; let shown = [];
    el.innerHTML = `
      <div class="page-head"><div><h2>수리</h2><p>검수에서 "수리로 보내기"로 넘어온 불량·파손 제품과 대여 장비를 고쳐 다시 판매(대여)하기까지 관리합니다. 진단 → 수리 대기(부품 발주·도착) → 수리 진행 → 판매 등록(새상품·리퍼·중고·전시)</p></div><span class="spacer"></span><div class="head-actions"><button class="btn" data-export>엑셀 내보내기</button><button class="btn" data-print title="목록 왼쪽 칸에서 고른 건의 물건 라벨(A4 한 장 = 한 개)">라벨 인쇄</button></div></div>
      <div class="kpis" data-kpis></div>
      <div class="card">
        <div class="tabs"><button data-tab="진행">진행 중</button><button data-tab="끝남">끝난 건</button><button data-tab="전체">전체</button>
          <span class="spacer"></span><input class="input" type="search" data-q placeholder="수리ID·반품번호·모델·부품 검색" style="max-width:260px;margin:6px 12px"></div>
        <div data-table><div class="loading"><div class="spinner"></div></div></div>
      </div>`;
    await Promise.all([loadRepairs(true), loadRma()]);
    const draw = () => {
      const all = state.repairs || [];
      const openList = all.filter((r) => OPEN.includes(r.status)).map((r) => ({ r, s: stageOf(r) }));
      const count = (k) => openList.filter((x) => x.s.key === k).length;
      const late = openList.filter((x) => x.s.late).length;
      const month = dateString().slice(0, 7);
      const kpi = (key, label, n, sub = '') => `<button type="button" class="card kpi click" data-stage="${key}" style="text-align:left;${stage === String(key) ? 'outline:2px solid var(--brand)' : ''}"><div class="label">${label}</div><div class="value num">${fmtNumber(n)}</div><div class="sub">${sub}</div></button>`;
      const holdN = openList.filter((x) => x.s.key === 3 && repairHold(x.r)).length; // 고칠 수 있는데 보상 신청 전이라 막힌 건
      el.querySelector('[data-kpis]').innerHTML = kpi(0, '진단', count(0)) + kpi(1, '수리 대기 · 부품 발주', count(1)) + kpi(2, '수리 대기 · 부품 도착', count(2), late ? `<span class="diff-neg">지연 ${late}</span>` : '')
        + kpi(3, '수리 진행', count(3), holdN ? `<span class="diff-neg">보상 신청 전 보류 ${holdN}</span>` : '') + kpi(4, '판매 등록 대기', count(4)) + kpi('done', '이번 달 완료', all.filter((r) => r.status === '완료' && String(r.doneDate).startsWith(month)).length);
      el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      let rows = all.map((r) => ({ r, s: stageOf(r) }));
      if (tab === '진행') rows = rows.filter((x) => OPEN.includes(x.r.status)); else if (tab === '끝남') rows = rows.filter((x) => !OPEN.includes(x.r.status));
      if (stage === 'done') rows = rows.filter((x) => x.r.status === '완료' && String(x.r.doneDate).startsWith(month));
      else if (stage !== '') rows = rows.filter((x) => String(x.s.key) === stage);
      if (q) {
        const k = q.toUpperCase();
        rows = rows.filter(({ r }) => [r.id, r.sourceId, r.itemCode, what(r), prod(r.productId)?.name, r.symptom, ...(state.repairParts || []).filter((p) => p.repairId === r.id).map((p) => p.name)].join(' ').toUpperCase().includes(k));
      }
      rows.sort((a, b) => b.r.id.localeCompare(a.r.id));
      shown = rows.map((x) => x.r.id);
      renderTable(el.querySelector('[data-table]'), {
        rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: () => 'clickable',
        empty: tab === '진행' ? '<strong>진행 중인 수리가 없습니다</strong>검수에서 "수리로 보내기"를 고르면 여기에 생깁니다.' : '<strong>수리 기록이 없습니다</strong>',
        columns: [
          { label: '', headHtml: `<input type="checkbox" data-pickhead ${rows.length && rows.every((x) => picked.has(x.r.id)) ? 'checked' : ''} aria-label="지금 목록 모두 고르기 (라벨 인쇄용)" title="지금 목록 모두 고르기">`, html: ({ r }) => `<input type="checkbox" data-pick="${escapeHtml(r.id)}" ${picked.has(r.id) ? 'checked' : ''} aria-label="라벨 인쇄할 건 고르기">` },
          // 첫 칸은 손에 든 라벨 번호 (반품 R… · 대여 품목코드), 수리 번호 S…는 작게
          { label: '라벨', html: ({ r }) => `<span class="td-main">${escapeHtml(r.sourceType === '대여' ? r.itemCode || r.sourceId : r.sourceId)}</span><div class="td-sub">수리 ${escapeHtml(r.id)} · ${escapeHtml(r.acceptDate)}</div><button hidden data-open="${escapeHtml(r.id)}"></button>` },
          { label: '종류', html: ({ r }) => `${kindChip(r.sourceType === '대여' ? '대여' : rmaOf(r)?.type || '반품')}` },
          { label: '제품', html: ({ r }) => `<span class="td-main">${escapeHtml(what(r))}</span><div class="td-sub">${escapeHtml(r.symptom.slice(0, 40))}</div>` },
          { label: '단계', html: ({ r, s }) => stageChip(s, OPEN.includes(r.status) && repairHold(r)) },
          { label: '부품', html: ({ r }) => { const ps = partsOf(r.id); const done = ps.filter((p) => ['도착', '사용', '재고'].includes(p.state)).length; return ps.length ? `<span class="num">${done}/${ps.length}</span> <span class="td-sub">${escapeHtml(ps.map((p) => p.name).join(', ').slice(0, 30))}</span>` : '<span class="td-sub">–</span>'; } },
          { label: '경과', align: 'r', html: ({ r }) => (OPEN.includes(r.status) ? `<span class="num">${fmtNumber(repairDays(r))}일</span>` : `<span class="td-sub">${escapeHtml(r.doneDate)}</span>`) },
        ],
      });
    };
    draw();
    el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; page = 1; stage = ''; draw(); } });
    el.querySelector('[data-kpis]').addEventListener('click', (e) => { const b = e.target.closest('[data-stage]'); if (!b) return; const k = b.dataset.stage; stage = stage === k ? '' : k; tab = k === 'done' ? '끝남' : '진행'; page = 1; draw(); });
    el.querySelector('[data-export]').addEventListener('click', async () => {
      // 지금 보이는 목록(탭·지표·검색 조건) 그대로
      let list = (state.repairs || []).map((r) => ({ r, s: stageOf(r) }));
      if (tab === '진행') list = list.filter((x) => OPEN.includes(x.r.status)); else if (tab === '끝남') list = list.filter((x) => !OPEN.includes(x.r.status));
      if (stage === 'done') list = list.filter((x) => x.r.status === '완료' && String(x.r.doneDate).startsWith(dateString().slice(0, 7)));
      else if (stage !== '') list = list.filter((x) => String(x.s.key) === stage);
      if (q) { const k = q.toUpperCase(); list = list.filter(({ r }) => [r.id, r.sourceId, r.itemCode, what(r), prod(r.productId)?.name, r.symptom, ...(state.repairParts || []).filter((p) => p.repairId === r.id).map((p) => p.name)].join(' ').toUpperCase().includes(k)); }
      if (!list.length) { toast('내보낼 수리 건이 없습니다.', 'error'); return; }
      try { await downloadWorkbook(`수리_${dateString()}.xlsx`, repairWorkbook(list.map((x) => x.r).sort((a, b) => a.id.localeCompare(b.id)))); toast(`${fmtNumber(list.length)}건을 수리 목록·부품 내역 시트로 내보냈습니다.`, 'success'); }
      catch (err) { toast(err.message, 'error'); }
    });
    el.querySelector('[data-q]').addEventListener('input', (e) => { q = e.target.value.trim(); page = 1; draw(); });
    const printBtn = el.querySelector('[data-print]');
    const paintPick = () => { [...picked].forEach((k) => { if (!(state.repairs || []).some((r) => r.id === k)) picked.delete(k); }); printBtn.textContent = picked.size ? `라벨 인쇄 (${picked.size})` : '라벨 인쇄'; };
    paintPick();
    el.querySelector('[data-table]').addEventListener('change', (e) => { if (!e.target.closest('[data-pickhead]')) return; if (e.target.checked) shown.forEach((k) => picked.add(k)); else shown.forEach((k) => picked.delete(k)); paintPick(); draw(); });
    printBtn.addEventListener('click', () => {
      if (!picked.size) { toast('라벨을 인쇄할 수리 건을 목록 왼쪽 칸에서 고르세요. 한 건이면 그 건을 열어 "라벨 인쇄"를 눌러도 됩니다.', 'error'); return; }
      printFor([...picked]);
    });
    el.querySelector('[data-table]').addEventListener('click', (e) => {
      if (e.target.closest('[data-pickhead]')) return;
      const cb = e.target.closest('[data-pick]');
      if (cb) { if (cb.checked) picked.add(cb.dataset.pick); else picked.delete(cb.dataset.pick); paintPick(); return; }
      const tr = e.target.closest('tbody tr'); const id = tr?.querySelector('[data-open]')?.dataset.open; if (id) openRepair(id);
    });
    unsubscribe = onStateChange(() => { if (!state.repairs || !state.repairParts) loadRepairs().then(draw); else draw(); });
    const openId = params?.get('open');
    if (openId && state.repairs.some((r) => r.id === openId)) openRepair(openId);
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
