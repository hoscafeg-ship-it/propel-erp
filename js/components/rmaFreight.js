// 반품·교환 상세 창 안의 "배송비 · 청구" 칸: 운임 줄(출고·회수·재출고), 영수증 첨부·보기, 청구 상태
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { openModal, toast, confirmDialog } from './modal.js';
import { codeName } from '../services/dbService.js';
import {
  freightSummary, expectedKinds, saveFreight, removeFreight, attachReceipt, receiptPreviewUrl, saveClaim,
  claimStatus, isClaimTarget, isLocked, FREIGHT_KINDS, CLAIM_STATUSES, CLAIM_TO,
} from '../services/freightService.js';

import { printFreightReport } from './freightReport.js';

const CARRIERS = ['CJ대한통운', '한진택배', '롯데택배', '우체국택배', '로젠택배', '경동택배', '대신택배', '일양로지스', '화물'];
const won = (n) => `${fmtNumber(n || 0)}원`;
export const CLAIM_CHIP = { 미청구: 'warn', 청구함: 'info', 입금완료: 'ok', 일부입금: 'acc', 반려: 'danger', 청구안함: 'mute' };
export const claimChip = (r) => `<span class="chip ${CLAIM_CHIP[claimStatus(r)] || 'mute'}">${escapeHtml(claimStatus(r))}</span>`;

/** 영수증 크게 보기 */
export async function openReceipt(line) {
  const m = openModal({ title: `영수증 · ${line.kind} ${won(line.amount)}`, wide: true, body: '<div class="loading"><div class="spinner"></div>불러오는 중</div>', actions: [{ label: '닫기' }] });
  const url = await receiptPreviewUrl(line);
  const pdf = line.fileType === 'application/pdf';
  m.body.innerHTML = `${url ? (pdf && url.startsWith('blob:') ? `<iframe src="${escapeHtml(url)}" title="영수증 PDF" style="width:100%;height:70vh;border:1px solid var(--line);border-radius:8px"></iframe>`
    : `<img src="${escapeHtml(url)}" alt="${escapeHtml(line.fileName)}" style="max-width:100%;max-height:70vh;display:block;margin:0 auto;border-radius:8px">`)
    : '<div class="empty">이 화면에서 미리 볼 수 없습니다. 아래 링크로 열어 주세요.</div>'}
    <p class="td-sub" style="margin-bottom:0">${escapeHtml(line.fileName)} · 올린 사람 ${escapeHtml(line.updatedBy)} · ${escapeHtml(line.updatedAt)}${line.fileLink && !line.fileLink.startsWith('#') ? ` · <a href="${escapeHtml(line.fileLink)}" target="_blank" rel="noopener">구글 드라이브에서 열기</a>` : ''}</p>`;
}

/**
 * container 안에 그림. rmaId 로 매번 최신 건을 찾음(다른 칸을 저장해 버전이 바뀌어도 맞게)
 */
export function mountFreightBox(container, rmaId) {
  let editing = null; // 고치는 줄 id, 또는 'new:구분'
  const rma = () => state.rma.find((x) => x.id === rmaId);

  function draw() {
    const r = rma(); if (!r) return;
    const s = freightSummary(r);
    const locked = isLocked(r);
    const st = claimStatus(r);
    const slots = [...s.lines, ...s.missingKinds.map((k) => ({ slot: k }))];
    const order = (x) => FREIGHT_KINDS.indexOf(x.kind || x.slot);
    slots.sort((a, b) => order(a) - order(b));
    const form = (l, kind) => `<tr class="rf-edit"><td colspan="6"><div class="rf-form">
        <label class="field"><span>구분</span><select class="input" data-f="kind">${FREIGHT_KINDS.map((k) => `<option ${k === (l?.kind || kind) ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
        <label class="field"><span>금액 (원)</span><input class="input" data-f="amount" inputmode="numeric" value="${l ? l.amount : ''}" placeholder="예: 3,500" style="width:110px"></label>
        <label class="field"><span>일자</span><input class="input" type="date" data-f="date" value="${escapeHtml(l?.date || dateString())}"></label>
        <label class="field"><span>택배사</span><input class="input" data-f="carrier" list="rf-carriers" value="${escapeHtml(l?.carrier || '')}" style="width:120px"></label>
        <label class="field"><span>송장번호</span><input class="input" data-f="trackingNo" value="${escapeHtml(l?.trackingNo || '')}" style="width:150px"></label>
        <label class="field" style="flex:1;min-width:140px"><span>메모</span><input class="input" data-f="memo" value="${escapeHtml(l?.memo || '')}" maxlength="200"></label>
        ${l ? '' : '<label class="field"><span>영수증 (선택)</span><input class="input" type="file" accept="image/*,application/pdf" data-f="file"></label>'}
        <button type="button" class="btn sm primary" data-rf="save">저장</button><button type="button" class="btn sm" data-rf="close">취소</button>
      </div></td></tr>`;
    container.innerHTML = `<section class="rf">
      <div class="rf-head"><h4>배송비 · 청구</h4>
        ${isClaimTarget(r) ? `<span class="chip danger">청구 대상 · ${escapeHtml(codeName('RETURN_REASON', r.reasonCode))}</span>` : ''}
        <span class="spacer"></span>
        <span>운임 합계 <strong class="num">${won(s.total)}</strong></span>
        <span class="chip ${s.withAmount && s.receipts === s.withAmount ? 'ok' : s.withAmount ? 'warn' : 'mute'}">영수증 ${s.receipts}/${s.withAmount}</span>
        ${claimChip(r)}
      </div>
      ${locked ? `<div class="notice" style="margin:8px 0">"${escapeHtml(st)}" 상태라 운임과 영수증을 바꿀 수 없습니다. 고쳐야 하면 아래 청구 상태를 미청구로 되돌리세요.</div>` : ''}
      <div class="table-wrap"><table class="data"><thead><tr><th>운임</th><th class="r">금액</th><th>일자</th><th>택배사 · 송장</th><th>영수증</th><th></th></tr></thead><tbody>
        ${slots.map((l) => (l.slot
    ? (editing === `new:${l.slot}` ? form(null, l.slot) : `<tr class="rf-missing"><td><strong>${escapeHtml(l.slot)} 배송비</strong></td><td class="r td-sub">미입력</td><td></td><td></td><td></td><td class="r">${locked ? '' : `<button type="button" class="btn sm" data-rf="new" data-kind="${escapeHtml(l.slot)}">입력</button>`}</td></tr>`)
    : editing === l.id ? form(l) : `<tr>
            <td><strong>${escapeHtml(l.kind)} 배송비</strong>${l.memo ? `<div class="td-sub">${escapeHtml(l.memo)}</div>` : ''}</td>
            <td class="r num"><strong>${won(l.amount)}</strong></td><td class="td-sub">${escapeHtml(l.date)}</td>
            <td class="td-sub">${escapeHtml([l.carrier, l.trackingNo].filter(Boolean).join(' · ') || '–')}</td>
            <td style="white-space:nowrap">${l.fileId ? `<button type="button" class="rf-thumb" data-rf="view" data-id="${escapeHtml(l.id)}" title="${escapeHtml(l.fileName)}"><img alt="" data-thumb="${escapeHtml(l.id)}"><span>${l.fileType === 'application/pdf' ? 'PDF' : '사진'} 보기</span></button>`
    : l.amount > 0 ? '<span class="chip warn">영수증 없음</span>' : '<span class="td-sub">–</span>'}
              ${locked ? '' : `<label class="btn sm" style="cursor:pointer;margin-left:4px">${l.fileId ? '바꾸기' : '📎 첨부'}<input type="file" accept="image/*,application/pdf" data-up="${escapeHtml(l.id)}" hidden></label>`}</td>
            <td class="r" style="white-space:nowrap">${locked ? '' : `<button type="button" class="btn sm" data-rf="edit" data-id="${escapeHtml(l.id)}">수정</button> <button type="button" class="btn sm" data-rf="del" data-id="${escapeHtml(l.id)}">삭제</button>`}</td></tr>`)).join('')}
        ${editing === 'new:기타' ? form(null, '기타') : ''}
      </tbody></table></div>
      <div style="margin-top:6px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">${locked ? '' : '<button type="button" class="btn sm" data-rf="new" data-kind="기타">+ 운임 추가</button>'}<button type="button" class="btn sm" data-rf="pdf" title="인쇄 창에서 'PDF로 저장'을 고르세요">PDF로 저장</button>${locked ? '' : ' <span class="td-sub">영수증은 사진을 찍어 올리면 자동으로 작게 줄여 구글 드라이브에 보관합니다.</span>'}</div>
      <datalist id="rf-carriers">${CARRIERS.map((c) => `<option value="${c}">`).join('')}</datalist>

      <div class="rf-claim">
        <label class="field"><span>청구처</span><input class="input" data-c="claimTo" list="rf-claimto" value="${escapeHtml(r.claimTo || (r.reasonCode === 'RR05' ? '택배사' : r.reasonCode === 'RR02' ? '제조사' : ''))}" placeholder="제조사·택배사"><datalist id="rf-claimto">${CLAIM_TO.map((c) => `<option value="${c}">`).join('')}</datalist></label>
        <label class="field"><span>청구 금액</span><input class="input" data-c="claimAmount" inputmode="numeric" value="${r.claimAmount || ''}" placeholder="${fmtNumber(s.total)} (운임 합계)"></label>
        <label class="field"><span>청구 상태</span><select class="input" data-c="claimStatus">${CLAIM_STATUSES.map((x) => `<option ${x === st ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label class="field"><span>청구일</span><input class="input" type="date" data-c="claimDate" value="${escapeHtml(r.claimDate || '')}"></label>
        <label class="field"><span>입금 금액</span><input class="input" data-c="settledAmount" inputmode="numeric" value="${r.settledAmount || ''}"></label>
        <label class="field"><span>입금일</span><input class="input" type="date" data-c="settledDate" value="${escapeHtml(r.settledDate || '')}"></label>
        <label class="field" style="flex:1;min-width:180px"><span>청구 메모</span><input class="input" data-c="claimMemo" value="${escapeHtml(r.claimMemo || '')}" maxlength="300" placeholder="예: 다보 본사 AS팀 메일 청구"></label>
        <button type="button" class="btn sm primary" data-rf="claim">청구 저장</button>
      </div>
      ${s.missingKinds.length || s.noReceipt.length ? `<p class="td-sub" style="margin:6px 0 0">${s.missingKinds.length ? `입력하지 않은 운임: ${escapeHtml(s.missingKinds.join(', '))}. ` : ''}${s.noReceipt.length ? `영수증이 없는 운임 ${s.noReceipt.length}건 — 청구 전에 첨부하면 확인이 쉽습니다.` : ''}</p>` : ''}
    </section>`;
    // 사진 영수증은 작게 미리 보기
    container.querySelectorAll('[data-thumb]').forEach(async (img) => {
      const l = s.lines.find((x) => x.id === img.dataset.thumb);
      if (l.fileType === 'application/pdf') { img.remove(); return; }
      const url = await receiptPreviewUrl(l);
      if (url) img.src = url; else img.remove();
    });
  }

  const val = (k) => container.querySelector(`[data-f="${k}"]`);
  async function run(btn, fn) {
    btn.disabled = true;
    try { await fn(); draw(); } catch (e) { toast(e.message, 'error'); } finally { btn.disabled = false; }
  }
  container.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.preventDefault(); }); // 상세 창 "내용 저장"이 눌리지 않게
  container.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rf]'); if (!b) return;
    const r = rma(); const act = b.dataset.rf;
    const line = state.rmaFreight.find((x) => x.id === b.dataset.id);
    if (act === 'new') { editing = `new:${b.dataset.kind}`; draw(); container.querySelector('[data-f="amount"]')?.focus(); return; }
    if (act === 'edit') { editing = line.id; draw(); return; }
    if (act === 'close') { editing = null; draw(); return; }
    if (act === 'view') { openReceipt(line); return; }
    if (act === 'pdf') { run(b, async () => { await printFreightReport([r], { title: `${r.id} 배송비 청구 자료`, images: true }); toast('인쇄 창에서 대상을 "PDF로 저장"으로 고르세요.', 'info'); }); return; }
    if (act === 'save') {
      run(b, async () => {
        const old = editing.startsWith('new:') ? null : state.rmaFreight.find((x) => x.id === editing);
        const file = val('file')?.files?.[0];
        const saved = await saveFreight(r, { kind: val('kind').value, amount: val('amount').value, date: val('date').value, carrier: val('carrier').value, trackingNo: val('trackingNo').value, memo: val('memo').value }, old);
        editing = null;
        if (file) { await attachReceipt(rma(), saved, file); toast('운임과 영수증을 저장했습니다.', 'success'); } else toast('운임을 저장했습니다.', 'success');
      });
      return;
    }
    if (act === 'del') {
      confirmDialog(`${line.kind} 배송비 ${won(line.amount)}을(를) 삭제할까요? (기록은 남고 목록에서만 빠집니다)`, { confirmLabel: '삭제', danger: true })
        .then((ok) => ok && run(b, async () => { await removeFreight(r, line); toast('삭제했습니다.', 'success'); }));
      return;
    }
    if (act === 'claim') {
      const c = (k) => container.querySelector(`[data-c="${k}"]`).value;
      run(b, async () => {
        const saved = await saveClaim(r, { claimTo: c('claimTo'), claimAmount: c('claimAmount'), claimStatus: c('claimStatus'), claimDate: c('claimDate'), settledAmount: c('settledAmount'), settledDate: c('settledDate'), claimMemo: c('claimMemo') });
        toast(`청구 상태: ${claimStatus(saved)}`, 'success');
      });
    }
  });
  container.addEventListener('change', (e) => {
    const inp = e.target.closest('[data-up]'); if (!inp) return;
    const file = inp.files[0]; if (!file) return;
    const line = state.rmaFreight.find((x) => x.id === inp.dataset.up);
    const lab = inp.closest('label'); lab.textContent = '올리는 중…';
    attachReceipt(rma(), line, file).then(() => { toast('영수증을 첨부했습니다.', 'success'); draw(); }).catch((err) => { toast(err.message, 'error'); draw(); });
  });
  draw();
  return { redraw: draw };
}
