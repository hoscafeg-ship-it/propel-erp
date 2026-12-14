// 반품/교환 패널 — 회사 "반품/교환 리스트"와 같은 칸·처리 상태
import { state, onStateChange } from '../core/state.js';
import { allowingNegative } from '../components/stockGuard.js';
import { findShippedOrdersByNo } from '../services/orderService.js';
import { newProductLink } from '../components/newProduct.js';
import { escapeHtml, fmtNumber, formatPhone, dateString } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast, confirmDialog } from '../components/modal.js';
import { warehouseOptions, codeOptions, kindChip } from '../components/formParts.js';
import {
  loadRma, createRma, updateRmaInfo, receiveRma, shipExchange, completeRma, cancelRma, rmaDays, isPreShipped,
  RMA_TYPES, OPEN_STATUSES, defaultHandler, previewRmaImport, applyRmaImport, exportRmaSheets,
} from '../services/rmaService.js';
import { resolve } from '../services/dictionaryService.js';
import { codeName } from '../services/dbService.js';
import { readTableFile, downloadWorkbook } from '../utils/fileReader.js';
import { navigate } from '../core/router.js';
import { openTxnDetail } from './transactions.js';
import { printLabelsFor, offerLabel } from '../components/unitLabel.js';
import { askReason } from '../components/unitActions.js';
import { mountFreightBox, claimChip } from '../components/rmaFreight.js';
import { printFreightReport } from '../components/freightReport.js';
import { loadFreight, freightOf, freightSummary, isClaimTarget, claimStatus, markClaimed, claimWorkbook, CLAIM_STATUSES } from '../services/freightService.js';
import { compInfo, compStatusOf, compPhotosOf, compLoss, compStats, compWorkbook, isCompRow, compHold, compSearchText } from '../services/compensationService.js';

/** 내용 저장. 파손 건의 사유를 바꿔 보상 보류가 풀리면 한 번 확인 */
async function saveInfo(rma, edited) {
  if (edited.reasonCode && edited.reasonCode !== rma.reasonCode && compHold(rma)) {
    const ok = await confirmDialog(`이 건은 파손이라 택배사 보상을 신청하기 전에는 수리·폐기·정상 입고를 막아 두었습니다.\n사유를 "${codeName('RETURN_REASON', edited.reasonCode)}"(으)로 바꾸면 이 보류가 풀리고 택배사 보상 목록에서도 빠집니다. 바꾼 기록은 이력에 남습니다.\n\n고객 사유를 잘못 적은 경우에만 바꾸세요. 보상을 받지 않을 거면 사유는 두고 "보상 안 함"을 고르세요.`, { title: '파손 사유 바꾸기', confirmLabel: '사유 바꾸기', danger: true });
    if (!ok) { const e = new Error('그만뒀습니다.'); e.code = 'cancelled'; throw e; }
    edited = { ...edited, releaseHold: true };
  }
  return updateRmaInfo(rma, edited);
}
import { compBlockHtml, bindCompBlock } from '../components/compForm.js';
import { loadUnits, phaseLabel } from '../services/unitService.js';
import { loadRepairs } from '../services/repairService.js';
import { loadInspections } from '../services/rmaService.js';

const TABS = [['open', '진행 중'], ['입고대기', '회수·입고 대기'], ['pre', '선발송·입고 대기'], ['입고완료', '입고 완료'], ['처리완료', '처리 완료'], ['취소', '접수 취소'], ['all', '전체'], ['comp', '택배사 보상'], ['freight', '배송비 청구']];
const f = { tab: 'open', company: '', type: '', reason: '', q: '', from: '', to: '', claim: '', dateBy: 'acceptDate' };
// 택배사 보상 탭의 기간 기준 (월 보고: "이번 달에 결과 받은 건" 등)
const DATE_BY = [['acceptDate', '접수일'], ['compAppliedDate', '보상 신청일'], ['compResultDate', '보상 결과 받은 날']];
const won = (n) => `${fmtNumber(n || 0)}원`;
let page = 1; let unsubscribe = null;
const picked = new Set(); // 라벨 인쇄할 건
const allPicked = () => { const l = filtered(); return l.length > 0 && l.every((r) => picked.has(r.id)); };

/** 용지 고르고 라벨 인쇄 */
// 라벨은 물건 라벨(A4 한 장 = 한 건, QR·바코드) 하나로 통일. 찍으면 물건 추적 화면에서 전체 흐름이 열림
async function openPrint(list) {
  if (list.some((r) => r.reasonCode === 'RR02' && !r.reasonEn)) toast('영문 사유가 비어 있는 불량 건이 있습니다. 건을 열어 저장하면 번역됩니다.', 'info');
  try { await printLabelsFor(list.map((r) => r.id)); } catch (e) { toast(e.message, 'error'); }
}
const model = (pid) => state.products.find((p) => p.id === pid)?.groupId || '';
// 색은 화면에 보이는 상태 이름으로만 (같은 "회수·입고 대기"는 늘 노랑). 파손·보상 강조는 보상 칩이 맡음
const STATUS_CLASS = { 입고대기: 'warn', 입고완료: 'info', 처리완료: 'ok', 보상신청: 'warn', 보상완료: 'info', 보상반려: 'info', 보상부분승인: 'info', 취소: 'mute' };
const compChip = (r) => { const c = compInfo(r); return c.target && c.label && r.status !== '취소' ? `<div><span class="chip ${c.level}" title="택배사 보상">${escapeHtml(c.label)}</span></div>` : ''; };
// 화면에 보이는 상태 이름은 물건 추적 보드와 같게 (시트 안 값 "입고대기·보상신청"은 그대로 두고 이름만)
const STATUS_NAME = { 입고대기: '회수·입고 대기', 보상신청: '회수·입고 대기', 입고완료: '입고 완료', 처리완료: '처리 완료', 취소: '접수 취소', 보상완료: '입고 완료', 보상반려: '입고 완료', 보상부분승인: '입고 완료' };
let unitIndex = null; // 물건 추적의 지금 단계 (입고 완료 뒤 검수 대기·수리 대기 등을 같이 보여 줌)
const phaseOf = (r) => { const u = unitIndex?.get(r.id); return u && r.status === '입고완료' && !['done'].includes(u.phase) ? phaseLabel(u.phase) : ''; };
// 한 건에 상태 칩 하나: 입고 뒤에는 물건 추적의 지금 단계(검수 대기·수리 대기 …)를, 그 전·끝난 뒤에는 반품 상태를
const PHASE_CLASS = { inspect: 'warn', repairwait: 'warn', repair: 'info', ready: 'ok' };
const statusChip = (r) => { const ph = phaseOf(r); const k = unitIndex?.get(r.id)?.phase; return `${ph ? `<span class="chip ${PHASE_CLASS[k] || 'info'}">${escapeHtml(ph)}</span>` : `<span class="chip ${STATUS_CLASS[r.status] || 'mute'}">${escapeHtml(STATUS_NAME[r.status] || r.status)}</span>`}${isPreShipped(r) ? ' <span class="chip danger">선발송</span>' : ''}`; };
const handlers = () => [...new Set((state.rma || []).map((r) => r.handler).filter(Boolean))].sort();
const channels = () => [...new Set(['쿠팡', '스마트스토어', '네이버페이', '지마켓', '옥션', '11번가', '인터파크', '롯데온', '자사몰', ...(state.rma || []).map((r) => r.channel).filter(Boolean)])];

function filtered() {
  const t = f.q.trim().toLowerCase(); const digits = t.replace(/\D/g, '');
  return (state.rma || []).filter((r) => {
    if (f.tab === 'open' && !OPEN_STATUSES.includes(r.status)) return false;
    if (f.tab === 'pre' && !isPreShipped(r)) return false;
    if ((f.tab === '보상' || f.tab === 'comp') && !isCompRow(r)) return false;
    if (['입고대기', '입고완료', '처리완료', '취소'].includes(f.tab) && r.status !== f.tab) return false;
    // 배송비 청구: 운임을 입력했거나 청구 대상 사유(불량·파손·기타)인 건
    if (f.tab === 'freight' && !(freightOf(r.id).length || (isClaimTarget(r) && r.status !== '취소'))) return false;
    if (f.tab === 'freight' && f.claim && claimStatus(r) !== f.claim) return false;
    if (f.company && r.companyCode !== f.company) return false;
    if (f.type && r.type !== f.type) return false;
    if (f.reason && r.reasonCode !== f.reason) return false;
    const when = f.tab === 'comp' ? (r[f.dateBy] || '') : r.acceptDate;
    if (f.from && (!when || when < f.from)) return false;
    if (f.to && (!when || when > f.to)) return false;
    if (!t) return true;
    return [r.id, r.receiver, r.orderNo, r.productName, model(r.productId), r.handler, r.reason, r.progress, r.channel, compSearchText(r)].some((v) => String(v || '').toLowerCase().includes(t))
      || (digits.length >= 4 && String(r.mobile).replace(/\D/g, '').includes(digits))
      || (digits.length >= 6 && String(r.compTrackingNo || '').replace(/\D/g, '').includes(digits)); // 송장번호 (하이픈·띄어쓰기 무시)
  }).sort((a, b) => (b.acceptDate + b.id).localeCompare(a.acceptDate + a.id));
}

// ---------- 직접 접수 ----------
function rmaFormHtml(r = {}, { withCompany = true } = {}) {
  return `<div class="form-grid">
    ${withCompany ? `<label class="field"><span>상호 <em>*</em></span><select class="input" name="companyCode">${codeOptions('COMPANY', r.companyCode || '', { allLabel: '상호 선택' })}</select></label>` : ''}
    <label class="field"><span>접수일</span><input class="input" type="date" name="acceptDate" value="${escapeHtml(r.acceptDate || dateString())}"></label>
    <label class="field"><span>반품/교환</span><select class="input" name="type">${RMA_TYPES.map((t) => `<option ${t === (r.type || '반품') ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label class="field"><span>주문마켓명</span><input class="input" name="channel" list="rma-channels" value="${escapeHtml(r.channel || '')}"><datalist id="rma-channels">${channels().map((c) => `<option value="${escapeHtml(c)}">`).join('')}</datalist></label>
    <label class="field full"><span>제품명 (모델코드를 넣으면 재고와 연결됩니다)</span><input class="input" name="productName" value="${escapeHtml(r.productName || '')}" placeholder="예: RH-65 또는 함마드릴 RH-65"><span class="hint" data-phint>${r.productId ? `연결: ${escapeHtml(model(r.productId))}` : ''}</span></label>
    <label class="field"><span>주문번호</span><input class="input" name="orderNo" value="${escapeHtml(r.orderNo || '')}"></label>
    <label class="field"><span>수량</span><input class="input" type="number" min="1" name="qty" value="${r.qty || 1}"></label>
    <label class="field"><span>시리얼번호 (S/N)</span><input class="input" name="serialNo" value="${escapeHtml(r.serialNo || '')}" placeholder="제품 라벨의 S/N · 여러 개면 쉼표로" autocomplete="off"></label>
    <label class="field"><span>수령인</span><input class="input" name="receiver" value="${escapeHtml(r.receiver || '')}"></label>
    <label class="field"><span>연락처</span><input class="input" name="mobile" value="${escapeHtml(r.mobile || '')}" inputmode="tel"></label>
    <label class="field"><span>사유</span><select class="input" name="reasonCode">${codeOptions('RETURN_REASON', r.reasonCode || '', { allLabel: '사유 선택' })}</select></label>
    <label class="field"><span>회수접수일</span><input class="input" type="date" name="pickupDate" value="${escapeHtml(r.pickupDate || '')}"></label>
    <label class="field full"><span>상세사유</span><input class="input" name="reason" maxlength="300" value="${escapeHtml(r.reason || '')}"></label>
    <label class="field full" data-en ${r.reasonCode === 'RR02' || r.reasonEn ? '' : 'hidden'}><span>상세사유 (영문 · 검수 라벨용, 불량이면 저장할 때 자동 번역)</span><textarea class="input" name="reasonEn" maxlength="600" rows="2" placeholder="저장하면 자동으로 채워집니다">${escapeHtml(r.reasonEn || '')}</textarea></label>
    <label class="field full"><span>처리진행</span><textarea class="input" name="progress" maxlength="1000" placeholder="예: 11/24 회수요청 완료 / 쿠팡에 배송비 요청">${escapeHtml(r.progress || '')}</textarea></label>
    <label class="field"><span>제품처리</span><input class="input" name="disposition" value="${escapeHtml(r.disposition || '')}" placeholder="예: 기술팀 인계, 남도 재고로 입고"></label>
    <label class="field"><span>처리자</span><input class="input" name="handler" list="rma-handlers" value="${escapeHtml(r.handler ?? defaultHandler())}"><datalist id="rma-handlers">${handlers().map((h) => `<option value="${escapeHtml(h)}">`).join('')}</datalist></label>
    <label class="field"><span>AS팀</span><input class="input" name="asTeam" value="${escapeHtml(r.asTeam || '')}" placeholder="V, 확인완료, 수리완료"></label>
  </div>`;
}
const readForm = (root) => Object.fromEntries([...root.querySelectorAll('[name]')].map((el) => [el.name, el.value]));
/** 사유를 '불량'으로 바꾸면 영문 칸 보이기 */
const bindReasonEn = (root) => root.querySelector('[name=reasonCode]')?.addEventListener('change', (e) => { const f = root.querySelector('[data-en]'); if (f) f.hidden = e.target.value !== 'RR02' && !root.querySelector('[name=reasonEn]').value; });
const bindProductHint = (root) => root.querySelector('[name=productName]')?.addEventListener('input', (e) => {
  const p = resolve(e.target.value).product; root.querySelector('[data-phint]').textContent = p ? `연결: ${p.groupId} · ${p.name.slice(0, 30)}` : '재고 연결 없음 (입고 때 모델을 정할 수 있어요)';
});

function openNew() {
  const m = openModal({
    title: '반품·교환 직접 접수', wide: true,
    body: `<p class="td-sub" style="margin-top:0">주문 상세에 없는 주문(전화 주문, 공구ON 등)을 접수합니다. 출고 기록이 있는 주문은 <a href="#/transactions?tab=detail">주문 상세</a>에서 찾아 접수하면 받는 사람 정보가 자동으로 들어갑니다.</p>${rmaFormHtml()}`,
    actions: [{ label: '취소' }, {
      label: '접수', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = readForm(body);
        // 시스템에서 출고한 주문이면 "주문 찾아 접수"로: 반품 가능 수량 확인·주문 상태 연결 (같은 주문 두 번 반품 방지)
        if (v.orderNo.trim() && !body.dataset.direct) {
          const hits = await findShippedOrdersByNo(v.orderNo, v.companyCode);
          if (hits.length) { setTimeout(() => chooseOrderOrDirect(m, hits, v), 0); return false; }
        }
        const saved = await createRma({ ...v, productId: resolve(v.productName).product?.id || '', progress: [v.progress, body.dataset.direct].filter(Boolean).join(' / ') });
        toast(`${saved.type} 접수했습니다 (${saved.id}).`, 'success');
        return true;
      },
    }],
  });
  bindProductHint(m.body); bindReasonEn(m.body);
}

/** 직접 접수하려는 주문번호가 출고 기록에 있을 때: 그 주문으로 접수할지, 정말 별건이라 직접 접수할지 */
function chooseOrderOrDirect(form, hits, v) {
  const model = (pid) => state.products.find((p) => p.id === pid)?.groupId || '';
  const c = openModal({
    title: '이 주문은 출고 기록이 있습니다', wide: true,
    body: `<p style="margin-top:0">주문번호 <b>${escapeHtml(v.orderNo)}</b>은(는) 시스템에서 출고한 주문입니다. 아래 줄을 골라 <b>주문으로 접수</b>하면 반품 가능 수량이 확인되고 주문 상태도 함께 바뀝니다 (같은 주문을 두 번 반품하는 실수 방지).</p>
      <div class="table-wrap"><table class="data"><thead><tr><th>출고일</th><th>상호</th><th>제품</th><th>받는 사람</th><th class="r">수량</th><th class="r">반품 접수</th><th></th></tr></thead><tbody>
      ${hits.map((o, i) => `<tr><td style="white-space:nowrap">${escapeHtml(o.bizDate)}</td><td style="white-space:nowrap">${escapeHtml(codeName('COMPANY', o.companyCode))}</td><td><b style="white-space:nowrap">${escapeHtml(model(o.productId))}</b><div class="td-sub">${escapeHtml(String(o.productName || '').slice(0, 30))}</div></td><td>${escapeHtml(o.receiver || '')}</td><td class="r">${fmtNumber(o.qty)}</td><td class="r">${fmtNumber(o.returnedQty || 0)}</td>
        <td>${(o.qty - (o.returnedQty || 0)) > 0 ? `<button type="button" class="btn sm primary" data-useorder="${i}">이 주문으로 접수</button>` : '<span class="chip mute">이미 모두 접수</span>'}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="td-sub">정말 다른 건(같은 번호의 다른 주문 등)이면 "그래도 직접 접수"를 누르세요. 이유가 처리진행에 남습니다.</p>`,
    actions: [{ label: '돌아가기' }, {
      label: '그래도 직접 접수',
      async onClick() {
        const { askReason } = await import('../components/unitActions.js');
        const why = await askReason('직접 접수 이유', '출고 기록이 있는 주문번호인데 직접 접수하는 이유를 적어 주세요.');
        if (!why) return false;
        form.body.dataset.direct = `출고 기록 있는 주문번호지만 직접 접수: ${why}`;
        form.dialog.querySelector('form').requestSubmit();
        return true;
      },
    }],
  });
  c.body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-useorder]'); if (!b) return;
    const o = hits[Number(b.dataset.useorder)];
    c.close(); form.close();
    const { openRmaForm } = await import('./orderSearch.js');
    openRmaForm(o, v.type, () => loadRma(true));
  });
}

const latest = (r) => (state.rma || []).find((x) => x.id === r.id) || r;

// ---------- 상세 ----------
function openDetail(r) {
  const acts = [];
  if (['입고대기', '보상신청'].includes(r.status)) acts.push(['receive', '입고 처리', 'primary']);
  if (r.type === '교환' && !r.shippedAt && !['처리완료', '취소'].includes(r.status)) acts.push(['ship', r.arrivedDate ? '교환품 발송' : '교환품 먼저 발송', '']);
  // 택배사 보상은 아래 "택배사 보상" 칸에서 (물건 처리 상태와 따로). 파손이 아닌 건도 필요하면 신청 가능
  if (!compInfo(r).target && r.status !== '취소') acts.push(['compapply', '택배사 보상 신청', '']);
  if (!['처리완료', '취소', '보상완료', '보상반려', '보상부분승인'].includes(r.status)) acts.push(['done', '처리완료', '']);
  if (!r.receiveTxnId && !r.inspectionId && !r.shipTxnId && !['처리완료', '취소'].includes(r.status)) acts.push(['cancel', '접수 취소', 'danger']);
  // 잘못 눌렀을 때 되돌리기 (재고와 반품 기록이 함께 되돌아감)
  if (r.shipTxnId && !['처리완료', '취소'].includes(r.status)) acts.push(['undoShip', '교환품 발송 되돌리기', '']);
  if (r.arrivedDate && !['처리완료', '취소'].includes(r.status)) acts.push(['undoReceive', '입고 되돌리기', '']);
  if (r.status === '처리완료') acts.push(['undoDone', '처리완료 되돌리기', '']);
  acts.push(['label', '라벨 인쇄', '']);
  const m = openModal({
    title: `${r.type} ${r.id} · ${codeName('COMPANY', r.companyCode)}`, wide: true,
    body: `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:12px">${statusChip(r)} <span class="td-sub">접수 ${escapeHtml(r.acceptDate)}${OPEN_STATUSES.includes(r.status) ? ` · ${rmaDays(r)}일째` : ''}${r.arrivedDate ? ` · 입고 ${escapeHtml(r.arrivedDate)}` : ''}${r.doneDate ? ` · 처리 ${escapeHtml(r.doneDate)}` : ''}</span>
        <span class="spacer" style="flex:1"></span>${acts.map(([k, l, v]) => `<button type="button" class="btn sm ${v}" data-act="${k}">${l}</button>`).join('')}</div>
      ${compBlockHtml(r)}
      ${rmaFormHtml(r, { withCompany: false })}
      <dl class="dl" style="margin-top:14px">
        ${r.address ? `<dt>주소</dt><dd>${escapeHtml(r.address)}</dd>` : ''}
        ${r.type === '교환' ? `<dt>교환품</dt><dd>${escapeHtml(model(r.exchangeProductId) || '–')} × ${fmtNumber(r.exchangeQty || r.qty)}${r.shippedAt ? ` · 발송 ${escapeHtml(r.shippedAt.slice(0, 10))}` : ' · 아직 안 보냄'}</dd>` : ''}
        ${r.receiveTxnId || r.shipTxnId ? `<dt>재고 거래</dt><dd>${[r.receiveTxnId, r.shipTxnId].filter(Boolean).map((t) => `<a href="#" data-txn="${escapeHtml(t)}">${escapeHtml(t)}</a>`).join(' · ')}</dd>` : ''}
        ${r.inspectionId ? `<dt>검수</dt><dd><a href="#/inspections">${escapeHtml(r.inspectionId)}</a></dd>` : ''}
        <dt>등록 경로</dt><dd class="td-sub">${escapeHtml(r.source || '')}</dd>
      </dl>
      <div data-freight style="margin-top:16px"></div>`,
    actions: [{ label: '닫기' }, { label: '불량 발주 추가', onClick: () => { location.hash = `#/defects?rma=${encodeURIComponent(r.id)}`; } }, {
      label: '내용 저장', variant: 'primary', submit: true,
      // 배송비 칸에서 저장하면 버전이 바뀌므로 항상 최신 건으로
      async onClick({ body }) { try { await saveInfo(latest(r), readForm(body.querySelector('.form-grid'))); } catch (e) { if (e.code === 'cancelled') return false; if (e.code === 'conflict') { await reopenFresh(m, r); return false; } throw e; } toast('저장했습니다.', 'success'); return true; },
    }],
  });
  bindProductHint(m.body); bindReasonEn(m.body);
  mountFreightBox(m.body.querySelector('[data-freight]'), r.id);
  // 보상 칸에서 저장하면 상세를 새 상태로 다시 엶
  let busy = false;
  bindCompBlock(m.body, { onChanged: (saved) => { m.close(); setTimeout(() => openDetail(saved || latest(r)), 0); } });
  m.body.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-txn]'); if (a) { e.preventDefault(); openTxnDetail(a.dataset.txn); return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act;
    if (busy) return; // 두 번 누름 막기 (두 번째가 "다른 사용자가 먼저 바꿨습니다"로 나오지 않게)
    busy = true; m.body.querySelectorAll('[data-act]').forEach((x) => { x.disabled = true; });
    try {
      // 처리 전에 고친 칸이 있으면 먼저 저장
      const edited = readForm(m.body.querySelector('.form-grid'));
      const changed = Object.keys(edited).some((k) => String(edited[k]) !== String(r[k] ?? (k === 'handler' ? defaultHandler() : '')));
      let cur = changed ? await saveInfo(latest(r), edited) : latest(r);
      if (act === 'label') { setTimeout(() => openPrint([state.rma.find((x) => x.id === cur.id) || cur]), 0); return; }
      if (act === 'undoDone') {
        const why = await askReason(`처리완료 되돌리기 · ${cur.id}`, '다시 진행 중 목록으로 돌아갑니다 (입고했으면 입고완료, 아니면 입고대기).');
        if (!why) return;
        const U = await import('../services/undoService.js');
        cur = await U.undoCompleteRma(cur, why);
        await loadRma(true);
        toast(`${cur.id}: 다시 ${cur.status}`, 'success');
        m.close();
        return;
      }
      if (act === 'undoReceive' || act === 'undoShip') {
        const what = act === 'undoReceive' ? '입고' : '교환품 발송';
        const why = await askReason(`${what} 되돌리기 · ${cur.id}`, act === 'undoReceive' ? '정상 입고였다면 재고에서 다시 빠지고, 불량이었다면 검수 대기 건이 지워집니다. 회수·입고 대기 상태로 돌아갑니다.' : '보낸 교환품이 재고로 다시 들어오고 발송 전 상태로 돌아갑니다.');
        if (!why) return;
        const U = await import('../services/undoService.js');
        cur = await allowingNegative((neg) => (act === 'undoReceive' ? U.undoReceive(cur, why, { allowNegative: neg }) : U.undoShipExchange(cur, why, { allowNegative: neg })));
        await loadRma(true);
        toast(`${cur.id}: ${what}을(를) 되돌렸습니다`, 'success');
        m.close();
        return;
      }
      if (act === 'receive') { m.close(); setTimeout(() => openReceive(cur), 0); return; }
      if (act === 'ship') { m.close(); setTimeout(() => openShip(cur), 0); return; }
      if (act === 'compapply') {
        const { openCompForm } = await import('../components/compForm.js');
        m.close(); openCompForm(cur, 'apply', { onSaved: (saved) => setTimeout(() => openDetail(saved), 0) });
        return;
      }
      if (act === 'done') {
        if (['반품', '교환'].includes(cur.type) && !cur.arrivedDate && !(await confirmDialog('아직 입고하지 않은 건입니다. 입고 없이 처리완료할까요? (예: 실반품 없음, 환불만)', { confirmLabel: '처리완료' }))) return;
        cur = await completeRma(cur, { handler: edited.handler });
      }
      if (act === 'cancel') { if (!(await confirmDialog('이 접수를 취소할까요?', { confirmLabel: '접수 취소', danger: true }))) return; cur = await cancelRma(cur, ''); }
      toast(`${cur.id}: ${cur.status}`, 'success');
      m.close();
    } catch (err) {
      if (err.code === 'conflict') { await reopenFresh(m, r); return; }
      m.setError(err.message);
    } finally { busy = false; m.body.querySelectorAll('[data-act]').forEach((x) => { x.disabled = false; }); }
  });
}
/** 다른 사람이 먼저 바꿔서 막혔을 때: 최신 내용을 읽어 상세를 다시 엶 (새로고침하지 않아도 되게) */
async function reopenFresh(m, r) {
  try { await loadRma(true); } catch { /* 그래도 다시 엶 */ }
  m.close();
  toast(`${r.id}: 그사이 다른 사람이 이 건을 바꿨습니다. 최신 내용으로 다시 열었으니 확인하고 다시 눌러 주세요.`, 'info');
  setTimeout(() => openDetail(latest(r)), 0);
}

function openReceive(r) {
  const m = openModal({
    title: `입고 처리 · ${r.id}`,
    body: `<p style="margin-top:0">${escapeHtml(r.productName)} × ${fmtNumber(r.qty)} · ${escapeHtml(r.receiver)}</p>
      <div class="form-grid">
        <label class="field"><span>제품 (모델코드)</span><input class="input" name="model" value="${escapeHtml(model(r.productId))}" placeholder="재고에 연결할 모델"><span class="hint" data-hint></span></label>
        <label class="field"><span>입고일</span><input class="input" type="date" name="date" value="${dateString()}"></label>
        <label class="field"><span>창고</span><select class="input" name="wh">${warehouseOptions()}</select></label>
        <label class="field"><span>물건 상태</span><select class="input" name="condition">${compHold(r) ? '' : '<option value="정상">정상 → 바로 일반재고로</option>'}<option value="불량">불량 → 검수 대기로 (재고에 안 넣음)</option></select></label>
        ${compHold(r) ? '<p class="notice warn full" style="margin:0">파손 건이라 택배사 보상을 신청(또는 "보상 안 함")하기 전에는 불량(검수 대기)으로만 입고합니다.</p>' : ''}
        <label class="field full"><span>증상 (불량일 때)</span><input class="input" name="symptom" maxlength="200"></label>
      </div>`,
    actions: [{ label: '취소' }, {
      label: '입고 처리', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = readForm(body);
        const p = resolve(v.model).product;
        if (!p) throw new Error('재고에 연결할 모델을 찾을 수 없습니다. 모델코드를 확인해 주세요.');
        const saved = await receiveRma(r, { warehouseId: v.wh, condition: v.condition, symptom: v.symptom.trim(), arrivedDate: v.date, productId: p.id });
        toast(v.condition === '정상' ? `입고했습니다. 일반재고 +${r.qty} (${saved.receiveTxnId})` : `검수 대기로 보냈습니다 (${saved.inspectionId}).`, 'success');
        if (v.condition !== '정상') setTimeout(() => offerLabel(saved.id, '불량으로 입고해서 검수 대기가 됐습니다.'), 300);
        return true;
      },
    }],
  });
  const show = () => { const p = resolve(m.body.querySelector('[name=model]').value).product; m.body.querySelector('[data-hint]').textContent = p ? p.name.slice(0, 40) : '모델을 찾지 못함'; };
  m.body.querySelector('[name=model]').addEventListener('input', show); show();
  newProductLink(m.body.querySelector('[name=model]'), { note: '반품/교환에서 등록' });
}

function openShip(r) {
  const m = openModal({
    title: `교환품 발송 · ${r.id}`,
    body: `${r.arrivedDate ? '' : '<div class="notice warn">아직 반품이 입고되지 않았습니다. 먼저 보내면 "선발송·입고 대기"에 남습니다.</div>'}
      <div class="form-grid">
        <label class="field"><span>출고 창고</span><select class="input" name="wh">${warehouseOptions()}</select></label>
        <label class="field"><span>보낼 제품 (모델코드)</span><input class="input" name="model" value="${escapeHtml(model(r.exchangeProductId || r.productId))}"><span class="hint" data-hint></span></label>
        <label class="field"><span>수량</span><input class="input" type="number" min="1" name="qty" value="${r.exchangeQty || r.qty}"></label>
      </div>
      <p class="td-sub">원래 주문의 상호(${escapeHtml(codeName('COMPANY', r.companyCode))})로 교환 출고가 기록되고, 처리진행에 날짜가 남습니다.</p>`,
    actions: [{ label: '취소' }, {
      label: '발송 (재고 차감)', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = readForm(body);
        const p = resolve(v.model).product;
        if (!p) throw new Error('보낼 제품을 찾을 수 없습니다.');
        const saved = await allowingNegative((neg) => shipExchange(r, { warehouseId: v.wh, productId: p.id, qty: Math.floor(Number(v.qty)), allowNegative: neg }));
        toast(`교환품을 보냈습니다 (${saved.shipTxnId}).`, 'success');
        return true;
      },
    }],
  });
  const show = () => { const p = resolve(m.body.querySelector('[name=model]').value).product; m.body.querySelector('[data-hint]').textContent = p ? p.name.slice(0, 40) : '찾지 못함'; };
  m.body.querySelector('[name=model]').addEventListener('input', show); show();
  newProductLink(m.body.querySelector('[name=model]'), { note: '반품/교환에서 등록' });
}

// ---------- 가져오기 · 내보내기 ----------
function openImport() {
  const m = openModal({
    title: '반품/교환 리스트 가져오기', wide: true,
    body: `<p style="margin-top:0">지금까지 쓰던 "반품/교환 리스트" 엑셀(상호별 시트)을 그대로 올리세요. 시트 이름의 상호(류테크·다보·교성)로 나누고, 같은 줄은 두 번 들어가지 않습니다. <strong>지난 기록이라 재고는 바꾸지 않습니다.</strong></p>
      <label class="btn primary" style="cursor:pointer">파일 고르기<input type="file" accept=".xlsx,.xls" data-file hidden></label>
      <div data-pv style="margin-top:12px"></div>`,
    actions: [{ label: '닫기' }],
  });
  m.body.querySelector('[data-file]').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const box = m.body.querySelector('[data-pv]');
    box.innerHTML = '<div class="loading"><div class="spinner"></div>읽는 중</div>';
    try {
      await loadRma();
      const pv = previewRmaImport((await readTableFile(file)).sheets);
      const st = {}; pv.rows.forEach((r) => { st[r.status] = (st[r.status] || 0) + 1; });
      box.innerHTML = `<div class="table-wrap"><table class="data"><thead><tr><th>시트</th><th>상호</th><th class="r">줄</th><th class="r">제품 연결</th><th class="r">메모로 옮긴 칸이 있는 줄</th></tr></thead><tbody>
        ${pv.perSheet.map((s) => `<tr><td>${escapeHtml(s.name)}</td><td>${s.company ? `<span class="chip info">${escapeHtml(codeName('COMPANY', s.company))}</span>` : '<span class="chip danger">상호 못 찾음</span>'}</td><td class="r num">${fmtNumber(s.total)}</td><td class="r num">${fmtNumber(s.matched)}</td><td class="r num">${fmtNumber(s.notes)}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="td-sub">처리 상태: ${Object.entries(st).map(([k, v]) => `${escapeHtml(k)} ${fmtNumber(v)}`).join(' · ')}${pv.already ? ` · 이미 가져온 줄 ${fmtNumber(pv.already)}` : ''}${pv.dupInFile ? ` · 파일 안 같은 줄 ${fmtNumber(pv.dupInFile)}` : ''}${pv.skippedSheets.length ? ` · 건너뛴 시트: ${escapeHtml(pv.skippedSheets.join(', '))}` : ''}</p>
        <p class="td-sub">날짜 칸에 "11/18입고"처럼 글이 섞여 있으면 날짜만 뽑고 글은 처리진행에 붙여 둡니다. 연락처의 앞자리 0이 빠진 것은 되살립니다.</p>
        ${pv.rows.length ? `<div class="actions-bar"><span class="spacer"></span><button class="btn primary" type="button" data-apply>${fmtNumber(pv.rows.length)}건 가져오기</button></div>` : '<div class="notice">새로 가져올 줄이 없습니다.</div>'}`;
      box.querySelector('[data-apply]')?.addEventListener('click', async (ev) => {
        ev.target.disabled = true;
        try { const n = await applyRmaImport(pv); toast(`${fmtNumber(n)}건을 가져왔습니다.`, 'success'); m.close(); } catch (err) { m.setError(err.message); ev.target.disabled = false; }
      });
    } catch (err) { box.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; }
  });
}

export default {
  title: '반품/교환',
  async render(el, params) {
    if (params?.get('tab') && TABS.some(([k]) => k === params.get('tab'))) { f.tab = params.get('tab'); page = 1; }
    el.innerHTML = `
      <div class="page-head"><div><h2>반품/교환</h2><p>상호별 반품·교환·AS 건을 회사 리스트와 같은 칸으로 관리합니다.</p></div><span class="spacer"></span>
        <div class="head-actions"><button class="btn" data-import>리스트 가져오기</button><button class="btn" data-export>엑셀 내보내기</button><button class="btn" type="button" data-print title="목록 왼쪽 칸에서 고른 건의 물건 라벨(A4 한 장 = 한 개)">라벨 인쇄</button>
        <button class="btn" data-new>직접 접수</button><button class="btn primary" data-find>주문 찾아 접수</button></div></div>
      <div class="kpis" data-kpis></div>
      <div class="card">
        <div class="tabs">${TABS.map(([k, l]) => `<button data-tab="${k}">${l}</button>`).join('')}</div>
        <div class="toolbar">
          <input class="input grow" type="search" name="q" placeholder="수령인, 연락처 뒷자리, 주문번호, 제품명, 처리자, 메모" value="${escapeHtml(f.q)}">
          <select class="input" name="company">${codeOptions('COMPANY', f.company, { allLabel: '전체 상호' })}</select>
          <select class="input" name="type"><option value="">전체 구분</option>${RMA_TYPES.map((t) => `<option ${t === f.type ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <select class="input" name="reason">${codeOptions('RETURN_REASON', f.reason, { allLabel: '전체 사유' })}</select>
          <select class="input" name="claim" data-freight-only hidden><option value="">전체 청구 상태</option>${CLAIM_STATUSES.map((x) => `<option ${x === f.claim ? 'selected' : ''}>${x}</option>`).join('')}</select>
          <button class="btn" type="button" data-claimmark data-freight-only hidden>고른 건 청구함으로</button>
          <button class="btn" type="button" data-pdf data-freight-only hidden title="인쇄 창에서 'PDF로 저장'을 고르세요">PDF로 저장</button>
          <select class="input" name="dateBy" data-comp-only hidden style="width:auto" aria-label="기간 기준">${DATE_BY.map(([k, l]) => `<option value="${k}" ${k === f.dateBy ? 'selected' : ''}>${l} 기준</option>`).join('')}</select>
          <input class="input" type="date" name="from" value="${f.from}" style="width:auto" aria-label="접수일 부터"><input class="input" type="date" name="to" value="${f.to}" style="width:auto" aria-label="접수일 까지">
        </div>
        <div data-table><div class="loading"><div class="spinner"></div></div></div>
      </div>`;
    await Promise.all([loadRma(true), loadFreight(true)]);
    const draw = () => {
      const all = state.rma || [];
      const cnt = (fn) => all.filter(fn).length;
      const month = dateString().slice(0, 7);
      el.querySelector('[data-kpis]').innerHTML = `
        <div class="card kpi"><div class="label">회수·입고 대기</div><div class="value num">${fmtNumber(cnt((r) => r.status === '입고대기'))}</div><div class="sub">회수접수 ${fmtNumber(cnt((r) => r.status === '입고대기' && r.pickupDate))}건</div></div>
        <div class="card kpi ${cnt(isPreShipped) ? 'alert' : ''}"><div class="label">선발송 · 입고 대기</div><div class="value num">${fmtNumber(cnt(isPreShipped))}</div></div>
        <div class="card kpi"><div class="label">입고 완료 (처리 전)</div><div class="value num">${fmtNumber(cnt((r) => r.status === '입고완료'))}</div></div>
        <div class="card kpi"><div class="label">이번 달 접수</div><div class="value num">${fmtNumber(cnt((r) => r.acceptDate.startsWith(month)))}</div></div>`;
      el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === f.tab)));
      el.querySelectorAll('[data-freight-only]').forEach((x) => { x.hidden = f.tab !== 'freight'; });
      el.querySelectorAll('[data-comp-only]').forEach((x) => { x.hidden = f.tab !== 'comp'; });
      el.querySelector('[data-export]').textContent = f.tab === 'freight' ? '청구 목록 엑셀' : f.tab === 'comp' ? '보상 목록 엑셀' : '엑셀 내보내기';
      if (f.tab === 'freight') { drawFreight(); return; }
      if (f.tab === 'comp') { drawComp(); return; }
      renderTable(el.querySelector('[data-table]'), {
        rows: filtered(), page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: () => 'clickable',
        empty: f.tab === 'open' ? '<strong>진행 중인 건이 없습니다</strong>"주문 찾아 접수" 또는 "직접 접수"로 시작하세요. 예전 리스트는 "리스트 가져오기"로 옮길 수 있습니다.' : '<strong>해당하는 건이 없습니다</strong>',
        columns: [
          { label: '', headHtml: `<input type="checkbox" data-pickhead ${allPicked() ? 'checked' : ''} aria-label="지금 목록 모두 고르기" title="지금 목록 모두 고르기">`, html: (r) => `<input type="checkbox" data-pick="${escapeHtml(r.id)}" ${picked.has(r.id) ? 'checked' : ''} aria-label="라벨 인쇄할 건 고르기">` },
          // 첫 칸은 라벨 번호 (손에 든 라벨로 줄을 찾게), 접수일은 아래 작게
          { label: '라벨 · 접수일', html: (r) => `<span class="td-main" style="white-space:nowrap">${escapeHtml(r.id)}</span><div class="td-sub" style="white-space:nowrap">${escapeHtml(r.acceptDate)}${OPEN_STATUSES.includes(r.status) ? ` · ${rmaDays(r)}일째` : ''}</div><button hidden data-open="${escapeHtml(r.id)}"></button>` },
          { label: '상호', html: (r) => `<span class="chip info">${escapeHtml(codeName('COMPANY', r.companyCode))}</span>` },
          { label: '구분', html: (r) => kindChip(r.type) },
          { label: '마켓', html: (r) => `<span class="td-sub">${escapeHtml(r.channel)}</span>` },
          { label: '제품명', html: (r) => `<span style="white-space:normal;display:inline-block;max-width:220px">${escapeHtml(r.productName)}</span>` },
          { label: '수령인 · 연락처', html: (r) => `${escapeHtml(r.receiver)}<div class="td-sub">${escapeHtml(formatPhone(r.mobile))}</div>` },
          { label: '수량', align: 'r', html: (r) => fmtNumber(r.qty) },
          { label: '사유', html: (r) => `${escapeHtml(codeName('RETURN_REASON', r.reasonCode))}<div class="td-sub" style="white-space:normal;max-width:200px">${escapeHtml(r.reason.slice(0, 40))}</div>` },
          { label: '처리 상태', html: (r) => `${statusChip(r)}${compChip(r)}` },
          { label: '처리자 · 날짜', html: (r) => `${escapeHtml(r.handler)}<div class="td-sub">${escapeHtml(r.doneDate)}</div>` },
        ],
      });
    };
    // 택배사 보상 탭: 신청 전(기한) → 신청 → 서류 → 결과, 택배사별 합계와 손실(수리비+운임−승인)
    let compReady = false;
    const drawComp = () => {
      const box = el.querySelector('[data-table]');
      if (!compReady) {
        box.innerHTML = '<div class="loading"><div class="spinner"></div>수리비를 읽는 중</div>';
        Promise.all([loadRepairs(), loadInspections()]).then(() => { compReady = true; if (f.tab === 'comp') draw(); }).catch((err) => { box.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; });
        return;
      }
      const rank = (r) => { const c = compInfo(r); return !c.status ? 0 : ['신청', '서류제출'].includes(c.status) ? 1 : 2; };
      const rows = filtered().sort((a, b) => rank(a) - rank(b) || (compInfo(a).due?.due || a.acceptDate).localeCompare(compInfo(b).due?.due || b.acceptDate));
      const st = (r) => compStatusOf(r);
      const before = rows.filter((r) => !st(r) && r.status !== '취소');
      const urgent = before.filter((r) => (compInfo(r).due?.left ?? 99) <= 3).length;
      const going = rows.filter((r) => ['신청', '서류제출'].includes(st(r)));
      const got = rows.filter((r) => ['승인', '부분승인'].includes(st(r)));
      const sumOf = (list, fn) => list.reduce((a, r) => a + fn(r), 0);
      const loss = sumOf(rows, (r) => compLoss(r).loss); // 아래 택배사별 표와 같은 기준 (보상 안 함·신청 전 건 포함)
      el.querySelector('[data-kpis]').innerHTML = `
        <div class="card kpi ${urgent ? 'alert' : ''}"><div class="label">신청 전 (파손)</div><div class="value num">${fmtNumber(before.length)}건</div><div class="sub">${urgent ? `<span class="diff-neg">기한 3일 이내·지남 ${fmtNumber(urgent)}</span>` : '고객 수령 후 14일 안에 신고'}</div></div>
        <div class="card kpi"><div class="label">진행 중 (신청·서류)</div><div class="value num">${fmtNumber(going.length)}건</div><div class="sub">청구 ${won(sumOf(going, (r) => r.compAmount || 0))}</div></div>
        <div class="card kpi"><div class="label">승인 받음</div><div class="value num">${won(sumOf(got, (r) => r.compApproved || 0))}</div><div class="sub">승인 ${fmtNumber(got.length)} · 반려 ${fmtNumber(rows.filter((r) => st(r) === '반려').length)} · 보상 안 함 ${fmtNumber(rows.filter((r) => st(r) === '안함').length)}</div></div>
        <div class="card kpi"><div class="label">파손 손실 (수리비+운임−승인)</div><div class="value num ${loss > 0 ? 'diff-neg' : ''}">${won(loss)}</div><div class="sub">지금 목록 전체 (보상 안 함·신청 전 포함)</div></div>`;
      box.innerHTML = '<div data-comp-list></div><div data-comp-stats style="margin-top:14px"></div>';
      renderTable(box.querySelector('[data-comp-list]'), {
        rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: () => 'clickable',
        empty: '<strong>택배사 보상 건이 없습니다</strong>사유가 "파손"인 접수와 보상을 신청한 건이 여기에 모입니다.',
        columns: [
          { label: '', headHtml: `<input type="checkbox" data-pickhead ${allPicked() ? 'checked' : ''} aria-label="지금 목록 모두 고르기" title="지금 목록 모두 고르기">`, html: (r) => `<input type="checkbox" data-pick="${escapeHtml(r.id)}" ${picked.has(r.id) ? 'checked' : ''} aria-label="고르기">` },
          { label: '접수', html: (r) => `<span class="td-main">${escapeHtml(r.id)}</span><div class="td-sub">${escapeHtml(r.acceptDate)} · ${escapeHtml(r.type)}</div><button hidden data-open="${escapeHtml(r.id)}"></button>` },
          { label: '제품 · 고객', html: (r) => `<span style="white-space:normal;display:inline-block;max-width:200px">${escapeHtml(model(r.productId) || r.productName)}</span><div class="td-sub">${escapeHtml(r.receiver)} · ${escapeHtml(r.status)}</div>` },
          { label: '택배사 · 사고번호', html: (r) => (r.compCarrier ? `${escapeHtml(r.compCarrier)}<div class="td-sub">${escapeHtml([r.compAccidentNo && `사고 ${r.compAccidentNo}`, r.compTrackingNo && `송장 ${r.compTrackingNo}`].filter(Boolean).join(' · '))}</div>` : '<span class="td-sub">–</span>') },
          { label: '보상', html: (r) => { const c = compInfo(r); return `<span class="chip ${c.level}">${escapeHtml(c.label || '–')}</span>${c.due && !c.status ? `<div class="td-sub">기한 ${escapeHtml(c.due.due)} (${escapeHtml(c.due.basis)})</div>` : r.compAppliedDate ? `<div class="td-sub">신청 ${escapeHtml(r.compAppliedDate)}</div>` : ''}`; } },
          { label: '사진', align: 'r', html: (r) => { const n = compPhotosOf(r).length; return n ? `<span class="chip ok">${n}</span>` : '<span class="chip warn">0</span>'; } },
          { label: '청구', align: 'r', html: (r) => (r.compAmount ? `<span class="num">${fmtNumber(r.compAmount)}</span>` : '<span class="td-sub">–</span>') },
          { label: '승인', align: 'r', html: (r) => (r.compApproved ? `<strong class="num">${fmtNumber(r.compApproved)}</strong>` : '<span class="td-sub">–</span>') },
          { label: '손실', align: 'r', html: (r) => { const l = compLoss(r); return l.cost || l.approved ? `<span class="num ${l.loss > 0 ? 'diff-neg' : ''}">${fmtNumber(l.loss)}</span><div class="td-sub">수리 ${fmtNumber(l.parts + l.labor)} · 운임 ${fmtNumber(l.freight)}</div>` : '<span class="td-sub">–</span>'; } },
        ],
      });
      const stats = compStats(rows);
      box.querySelector('[data-comp-stats]').innerHTML = stats.length ? `<h3 class="section-title" style="margin:0 0 6px">택배사별</h3><div class="table-wrap"><table class="data"><thead><tr><th>택배사</th><th class="r">건수</th><th class="r">진행 중</th><th class="r">승인</th><th class="r">반려</th><th class="r">보상 안 함</th><th class="r">청구 금액</th><th class="r">승인 금액</th><th class="r">손실</th></tr></thead><tbody>
        ${stats.map((x) => `<tr><td>${escapeHtml(x.carrier)}</td><td class="r num">${fmtNumber(x.count)}</td><td class="r num">${fmtNumber(x.pending)}</td><td class="r num">${fmtNumber(x.approvedN)}</td><td class="r num">${fmtNumber(x.rejected)}</td><td class="r num">${fmtNumber(x.declined)}</td><td class="r num">${fmtNumber(x.applied)}</td><td class="r num">${fmtNumber(x.approved)}</td><td class="r num ${x.loss > 0 ? 'diff-neg' : ''}">${fmtNumber(x.loss)}</td></tr>`).join('')}
        </tbody></table></div><p class="td-sub">택배사별 파손 건수가 많으면 포장 보강이나 택배사 협상 근거로 쓰세요. "엑셀 내보내기"에 제품별 파손 시트도 함께 나옵니다.</p>` : '';
    };
    // 배송비 청구 탭: 건별 운임·영수증·청구 상태와 금액 합계
    const drawFreight = () => {
      const rows = filtered();
      const sum = (fn) => rows.reduce((a, r) => a + fn(r), 0);
      const by = (st) => rows.filter((r) => claimStatus(r) === st);
      const tot = (list) => list.reduce((a, r) => a + (r.claimAmount || freightSummary(r).total), 0);
      const noRcpt = rows.filter((r) => freightSummary(r).noReceipt.length).length;
      el.querySelector('[data-kpis]').innerHTML = `
        <div class="card kpi alert"><div class="label">미청구 (청구 대상)</div><div class="value num">${fmtNumber(by('미청구').filter(isClaimTarget).length)}건</div><div class="sub">${won(tot(by('미청구').filter(isClaimTarget)))}</div></div>
        <div class="card kpi"><div class="label">청구함 · 입금 대기</div><div class="value num">${fmtNumber(by('청구함').length)}건</div><div class="sub">${won(tot(by('청구함')))}</div></div>
        <div class="card kpi"><div class="label">입금 받음</div><div class="value num">${won(sum((r) => r.settledAmount || 0))}</div><div class="sub">완료 ${fmtNumber(by('입금완료').length)} · 일부 ${fmtNumber(by('일부입금').length)} · 반려 ${fmtNumber(by('반려').length)}</div></div>
        <div class="card kpi ${noRcpt ? 'alert' : ''}"><div class="label">영수증 빠진 건</div><div class="value num">${fmtNumber(noRcpt)}</div><div class="sub">목록 운임 합계 ${won(sum((r) => freightSummary(r).total))}</div></div>`;
      renderTable(el.querySelector('[data-table]'), {
        rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: () => 'clickable',
        empty: '<strong>배송비 청구할 건이 없습니다</strong>사유가 불량·파손·기타인 건과 운임을 입력한 건이 여기에 모입니다. 건을 열어 "배송비 · 청구"에서 운임과 영수증을 넣으세요.',
        columns: [
          { label: '', headHtml: `<input type="checkbox" data-pickhead ${allPicked() ? 'checked' : ''} aria-label="지금 목록 모두 고르기" title="지금 목록 모두 고르기">`, html: (r) => `<input type="checkbox" data-pick="${escapeHtml(r.id)}" ${picked.has(r.id) ? 'checked' : ''} aria-label="고르기">` },
          { label: '접수', html: (r) => `<span class="td-main">${escapeHtml(r.id)}</span><div class="td-sub">${escapeHtml(r.acceptDate)}</div><button hidden data-open="${escapeHtml(r.id)}"></button>` },
          { label: '상호 · 구분', html: (r) => `<span class="chip info">${escapeHtml(codeName('COMPANY', r.companyCode))}</span> ${kindChip(r.type)}` },
          { label: '제품 · 사유', html: (r) => `<span style="white-space:normal;display:inline-block;max-width:200px">${escapeHtml(r.productName)}</span><div class="td-sub">${escapeHtml(codeName('RETURN_REASON', r.reasonCode))}</div>` },
          { label: '운임', html: (r) => { const s = freightSummary(r); return `${s.lines.map((l) => `${escapeHtml(l.kind)} ${fmtNumber(l.amount)}`).join(' · ') || '<span class="td-sub">미입력</span>'}${s.missingKinds.length ? `<div class="td-sub diff-neg">${escapeHtml(s.missingKinds.join('·'))} 미입력</div>` : ''}`; } },
          { label: '합계', align: 'r', html: (r) => `<strong class="num">${fmtNumber(freightSummary(r).total)}</strong>` },
          { label: '영수증', html: (r) => { const s = freightSummary(r); return s.withAmount ? `<span class="chip ${s.receipts === s.withAmount ? 'ok' : 'warn'}">${s.receipts}/${s.withAmount}</span>` : '<span class="td-sub">–</span>'; } },
          { label: '청구처 · 금액', html: (r) => (r.claimTo || r.claimAmount ? `${escapeHtml(r.claimTo)}<div class="td-sub num">${won(r.claimAmount)}${r.settledAmount ? ` · 입금 ${won(r.settledAmount)}` : ''}</div>` : '<span class="td-sub">–</span>') },
          { label: '청구', html: (r) => `${claimChip(r)}${r.claimDate ? `<div class="td-sub">${escapeHtml(r.claimDate)}</div>` : ''}` },
        ],
      });
    };
    draw();
    loadUnits().then((c) => { unitIndex = c.index; if (el.isConnected) draw(); }).catch(() => { /* 단계 표시 없이 */ });
    el.querySelector('[data-claimmark]').addEventListener('click', async (e) => {
      const list = state.rma.filter((r) => picked.has(r.id));
      if (!list.length) { toast('청구할 건을 목록에서 체크해 주세요.', 'error'); return; }
      const total = list.reduce((a, r) => a + (r.claimAmount || freightSummary(r).total), 0);
      // 택배사 보상도 신청한 건: 보상 청구에 운임을 넣었으면 같은 운임을 두 번 청구하게 됨
      const both = list.filter((r) => ['신청', '서류제출', '승인', '부분승인'].includes(compStatusOf(r)));
      if (both.length && !(await confirmDialog(`${both.map((r) => r.id).join(', ')}은(는) 택배사 보상도 신청한 건입니다.\n보상 청구 금액에 운임을 넣었다면 배송비를 따로 청구하지 마세요 (같은 운임 두 번 청구). 그래도 청구함으로 바꿀까요?`, { title: '운임 두 번 청구 확인', confirmLabel: '그래도 청구함' }))) return;
      if (!(await confirmDialog(`${list.length}건 (${won(total)})을 오늘 날짜로 "청구함"으로 바꿀까요?\n청구처가 빈 건은 사유에 따라 제조사(불량)·택배사(파손)로 채웁니다.`, { confirmLabel: '청구함으로' }))) return;
      e.target.disabled = true;
      const res = await markClaimed(list.map((r) => ({ ...r, claimTo: r.claimTo || (r.reasonCode === 'RR05' ? '택배사' : r.reasonCode === 'RR02' ? '제조사' : '') })));
      e.target.disabled = false;
      picked.clear(); paintPick(); draw();
      toast(`${res.done.length}건을 청구함으로 바꿨습니다.${res.errors.length ? ` 못 바꾼 건: ${res.errors.join(' / ')}` : ''}`, res.errors.length ? 'error' : 'success');
    });
    el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { f.tab = b.dataset.tab; page = 1; draw(); } });
    el.querySelector('.toolbar').addEventListener('input', (e) => { if (e.target.name in f) { f[e.target.name] = e.target.value; page = 1; draw(); } });
    el.querySelector('[data-new]').addEventListener('click', openNew);
    el.querySelector('[data-find]').addEventListener('click', () => navigate('#/transactions?tab=detail'));
    el.querySelector('[data-import]').addEventListener('click', openImport);
    el.querySelector('[data-export]').addEventListener('click', async () => {
      const list = filtered();
      if (!list.length) { toast('내보낼 건이 없습니다.', 'error'); return; }
      if (f.tab === 'comp') {
        try { await downloadWorkbook(`택배사_보상_${dateString()}.xlsx`, compWorkbook(list)); toast(`${fmtNumber(list.length)}건을 보상 목록·택배사별·제품별 시트로 내보냈습니다.`, 'success'); } catch (err) { toast(err.message, 'error'); }
        return;
      }
      if (f.tab === 'freight') {
        const chosen = list.filter((r) => picked.has(r.id));
        const out = chosen.length ? chosen : list;
        try { await downloadWorkbook(`배송비_청구_${dateString()}.xlsx`, claimWorkbook(out)); toast(`${fmtNumber(out.length)}건을 청구 목록·운임 내역 시트로 내보냈습니다${chosen.length ? ' (고른 건만)' : ''}.`, 'success'); } catch (err) { toast(err.message, 'error'); }
        return;
      }
      try { await downloadWorkbook(`반품_교환_리스트_${dateString()}.xlsx`, exportRmaSheets(list)); toast(`${fmtNumber(list.length)}건을 상호별 시트로 내보냈습니다.`, 'success'); } catch (err) { toast(err.message, 'error'); }
    });
    el.querySelector('[data-pdf]').addEventListener('click', () => {
      const list = filtered();
      if (!list.length) { toast('정리할 건이 없습니다.', 'error'); return; }
      const chosen = list.filter((r) => picked.has(r.id));
      const out = chosen.length ? chosen : list;
      const desc = [f.claim || '전체 청구 상태', chosen.length ? '고른 건만' : '', f.q ? `검색 "${f.q}"` : ''].filter(Boolean).join(' · ');
      printFreightReport(out, { title: desc });
      toast('인쇄 창에서 대상을 "PDF로 저장"으로 고르세요.', 'info');
    });
    const printBtn = el.querySelector('[data-print]');
    const paintPick = () => { printBtn.textContent = picked.size ? `라벨 인쇄 (${picked.size})` : '라벨 인쇄'; };
    el.querySelector('[data-table]').addEventListener('change', (e) => { if (!e.target.closest('[data-pickhead]')) return; filtered().forEach((r) => (e.target.checked ? picked.add(r.id) : picked.delete(r.id))); paintPick(); draw(); });
    printBtn.addEventListener('click', () => {
      const list = state.rma.filter((r) => picked.has(r.id));
      if (!list.length) { toast('인쇄할 건을 목록에서 체크해 주세요.', 'error'); return; }
      openPrint(list);
    });
    // 접수번호 바코드를 스캔(입력 + Enter)하면 그 건을 바로 엶
    el.querySelector('[name=q]').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const r = state.rma.find((x) => x.id.toLowerCase() === e.target.value.trim().toLowerCase());
      if (r) { e.preventDefault(); openDetail(r); }
    });
    el.querySelector('[data-table]').addEventListener('click', (e) => {
      if (e.target.closest('[data-pickhead]')) return;
      const cb = e.target.closest('[data-pick]');
      if (cb) { if (cb.checked) picked.add(cb.dataset.pick); else picked.delete(cb.dataset.pick); paintPick(); return; }
      const tr = e.target.closest('tbody tr'); if (!tr) return;
      const r = state.rma.find((x) => x.id === tr.querySelector('[data-open]')?.dataset.open); if (r) openDetail(r);
    });
    unsubscribe = onStateChange(() => { if (state.rma && state.rmaFreight) draw(); });
    // 위쪽 통합 검색창에서 접수번호 바코드를 스캔해 들어온 경우
    const openId = params?.get('open');
    if (openId) { const r = state.rma.find((x) => x.id.toLowerCase() === openId.toLowerCase()); if (r) openDetail(r); else toast(`접수번호 ${openId}을(를) 찾지 못했습니다.`, 'error'); }
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
