// 택배사 보상 칸: 물건 카드(라벨을 찍었을 때)와 반품/교환 상세에서 같은 모습으로
//   신청 → 서류 제출 → 결과(승인·부분 승인·반려) / 보상 안 함, 파손 사진, 신고 기한(고객 수령 후 14일)
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { state } from '../core/state.js';
import { openModal, toast, confirmDialog } from './modal.js';
import { askReason } from './unitActions.js';
import {
  compInfo, compDue, compStatusLabel, compPhotosOf, photoCounts, suggestAmount, applyComp, submitDocs, recordResult, declineComp,
  editCompDetails, stepBackComp, attachCompPhotos, removeCompPhoto, CARRIERS, PHOTO_KINDS, COMP_RESULTS, isDamage,
} from '../services/compensationService.js';
import { loadFreight, freightOf } from '../services/freightService.js';
import { loadRepairs } from '../services/repairService.js';
import { loadInspections, loadRma } from '../services/rmaService.js';

const e = (v) => escapeHtml(String(v ?? ''));
const won = (n) => `${fmtNumber(n || 0)}원`;
const latest = (id) => (state.rma || []).find((x) => x.id === id);
/** 반품 목록을 다른 처리(수리 판매 등록 등)가 비워 뒀으면 다시 읽고 최신 행을 줌 */
async function rmaNow(id) { if (!state.rma) await loadRma(); return latest(id); }
const STEPS = ['보상 신청', '서류 제출', '결과'];
// 신고 기한(14일)의 기준일. 시트 열 이름은 "고객수령일" 그대로
const RECEIVED_LABEL = '신고 기한 기준일 (보통 비워 둠)';
/** 아직 없는 사진 종류부터 (외박스 → 송장 → 파손 부위) */
const nextKind = (cnt) => PHOTO_KINDS.slice(0, 3).find((k) => !cnt[k]) || '파손 부위';

/** 보상 칸 HTML. offer = 파손 사유가 아닌 건에도 "택배사 보상 신청" 버튼 (반품 오는 길에 깨진 경우, 물건 카드) */
export function compBlockHtml(r, { offer = false } = {}) {
  const i = compInfo(r);
  if (!i.target) {
    if (!offer || !r || ['취소', '처리완료'].includes(r.status)) return '';
    return `<div class="comp-offer" data-compbox="${e(r.id)}"><span class="td-sub">반품 오는 길에 상자·제품이 깨졌나요?</span><button type="button" class="btn sm" data-comp="apply">택배사 보상 신청</button></div>`;
  }
  const cnt = photoCounts(r);
  const photos = compPhotosOf(r);
  const due = compDue(r);
  const btn = (act, label, v = '') => `<button type="button" class="btn sm ${v}" data-comp="${act}">${label}</button>`;
  // 지금 할 일 하나만 초록, 하나는 옆에, 나머지(고치기·되돌리기)는 "더보기"에 접음
  const main = []; const more = [];
  if (r.status !== '취소' || i.status) {
    if (!i.status) { main.push(btn('apply', '택배사 보상 신청', 'primary'), btn('decline', '보상 안 함')); more.push(btn('edit', '기준일 고치기')); }
    if (i.status === '안함') main.push(btn('apply', '다시 보상 신청'));
    // 수리 중이면 서류 제출은 아직 (수리비가 정해진 뒤) → 초록 버튼은 수리가 끝난 뒤에만
    const repairing = (state.repairs || []).some((s) => s.sourceType === '반품교환' && s.sourceId === r.id && s.status === '진행');
    if (i.status === '신청') { main.push(btn('docs', '서류 제출', repairing ? '' : 'primary'), btn('result', '결과 기록')); more.push(btn('decline', '보상 안 함')); }
    if (i.status === '서류제출') main.push(btn('result', '결과 기록', 'primary'));
    if (COMP_RESULTS.includes(i.status)) more.push(btn('result', '결과 고치기'));
    if (i.status && i.status !== '안함') more.push(btn('edit', '정보 고치기'));
    if (i.status) more.push(btn('back', '한 단계 되돌리기'));
  }
  // 더보기: 하나뿐이면 작은 글자 버튼으로 바로, 여럿이면 펼치는 메뉴(버튼 줄이 깨지지 않게 위에 겹쳐 뜸)
  const moreHtml = more.length === 1 ? more[0].replace('class="btn sm ', 'class="btn sm link ') : more.length ? `<details class="comp-more"><summary><span class="when-closed">더보기 ▾</span><span class="when-open">접기 ▴</span></summary><div class="comp-more-body">${more.join('')}</div></details>` : '';
  const acts = main.length || more.length ? [...main, ...(moreHtml ? [moreHtml] : [])] : [];
  const stepIdx = i.status === '안함' ? -1 : i.step; // 0 신청 전, 1 신청, 2 서류, 3 결과
  const info = [
    ['택배사', r.compCarrier || (i.status && i.status !== '안함' ? '미기록' : '')], ['송장번호', r.compTrackingNo], ['사고접수번호', r.compAccidentNo], ['주문번호', i.status ? r.orderNo : ''],
    ['기한 기준일', i.status && r.compReceivedDate ? `${r.compReceivedDate} (직접 넣음)` : ''],
    ['신청일', r.compAppliedDate || (i.status && i.status !== '안함' ? '미기록 (더보기 → 정보 고치기)' : '')], ['서류 제출일', r.compDocsDate], ['청구 금액', r.compAmount ? won(r.compAmount) : ''],
    ['결과', COMP_RESULTS.includes(i.status) ? `${compStatusLabel(i.status)}${r.compResultDate ? ` (${r.compResultDate})` : ''}` : ''], ['승인 금액', r.compApproved ? won(r.compApproved) : ''],
  ].filter(([, v]) => v);
  return `<div class="comp-box lv-${i.level}" data-compbox="${e(r.id)}">
    <div class="comp-head"><b>택배사 보상</b><span class="chip ${i.level}">${e(i.label)}</span></div>
    ${stepIdx >= 0 ? `<ol class="comp-steps">${STEPS.map((s, k) => `<li class="${stepIdx > k ? 'past' : ''} ${stepIdx === k ? 'now' : ''}">${s}</li>`).join('')}</ol>` : ''}
    ${i.hold ? `<p class="comp-hold"><b>보상 신청 전 보류:</b> 정상 입고·리퍼 판정·수리 완료·폐기는 신청한 뒤에 (수리로 보내기·진단·부품 발주는 지금 됨). 제품이 멀쩡하면 "보상 안 함: 제품 정상".${due ? ` 신고 기한 <b>${e(due.due)}</b> (${e(due.basis)} ${e(due.base)} + 14일)` : ''}${due && due.left < 0 ? ' · 반품 오는 길에 깨졌으면 더보기 → "기준일 고치기"' : ''}</p>` : ''}
    ${i.status === '신청' ? `<p class="td-sub comp-next">${(state.repairs || []).some((s) => s.sourceType === '반품교환' && s.sourceId === r.id && s.status === '진행') ? '다음: 수리를 마쳐 수리비가 정해지면 택배사에 사진·수리 내역을 보내고 <b>서류 제출</b>.' : '다음: 택배사에 사진·수리 내역을 보내고 <b>서류 제출</b>을 누르세요.'} 결과가 먼저 오면 바로 <b>결과 기록</b>.</p>` : ''}
    ${info.length ? `<div class="comp-info">${info.map(([k, v]) => `<span>${k}</span><b>${e(v)}</b>`).join('')}</div>` : ''}
    ${r.compMemo ? `<div class="td-sub comp-memo">${e(String(r.compMemo).split(' / ').slice(-2).join(' / '))}</div>` : ''}
    <div class="comp-photos">
      <span class="td-sub">사진 ${PHOTO_KINDS.slice(0, 3).map((k) => `${k} ${cnt[k] || 0}`).join(' · ')}${cnt['기타'] ? ` · 기타 ${cnt['기타']}` : ''}</span>
      ${photos.map((x) => `<span class="comp-ph"><a href="${e(x.link)}" target="_blank" rel="noopener">${e(x.kind || '사진')}</a><button type="button" class="comp-delph" data-delph="${e(x.id)}" aria-label="${e(x.kind || '사진')} 사진 빼기" title="사진 빼기">✕</button></span>`).join('')}
      <span class="comp-addph"><select class="input" data-phkind aria-label="올릴 사진 종류">${PHOTO_KINDS.map((k) => `<option ${k === nextKind(cnt) ? 'selected' : ''}>${k}</option>`).join('')}</select><label class="btn sm">사진 추가<input type="file" accept="image/*,application/pdf" multiple data-phfile hidden></label></span>
    </div>
    ${acts.length ? `<div class="comp-acts">${acts.join('')}</div>` : ''}
  </div>`;
}

/** 보상 칸 버튼 연결. onChanged(새 반품 행) */
// 보상 칸 "더보기" 메뉴: 바깥을 누르거나 Esc → 닫힘 (아래 선택지를 가린 채 남지 않게)
if (typeof document !== 'undefined' && !window.__compMoreClose) {
  window.__compMoreClose = true;
  document.addEventListener('click', (ev) => { document.querySelectorAll('.comp-more[open]').forEach((d) => { if (!d.contains(ev.target)) d.open = false; }); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') document.querySelectorAll('.comp-more[open]').forEach((d) => { d.open = false; }); }, true);
}
export function bindCompBlock(root, { onChanged } = {}) {
  root.addEventListener('click', async (ev) => {
    const box = ev.target.closest('[data-compbox]'); if (!box) return;
    const id = box.dataset.compbox;
    const del = ev.target.closest('[data-delph]');
    if (del) {
      const ph = compPhotosOf(latest(id)).find((x) => x.id === del.dataset.delph);
      if (!(await confirmDialog(`"${ph?.kind || '사진'}" 사진을 이 건의 보상 기록에서 뺄까요?\n보상 서류 증거로 쓰는 사진입니다. 드라이브 파일은 지워지지 않고 남습니다.`, { title: '사진 빼기', confirmLabel: '사진 빼기', danger: true }))) return;
      try { const saved = await removeCompPhoto(await rmaNow(id), del.dataset.delph); toast('사진을 뺐습니다 (드라이브 파일은 남아 있음).', 'success'); onChanged?.(saved); } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const b = ev.target.closest('[data-comp]'); if (!b) return;
    const r = await rmaNow(id); if (!r) { toast('반품·교환 건을 찾지 못했습니다. 새로고침해 주세요.', 'error'); return; }
    if (b.dataset.comp === 'back') {
      const why = await askReason(`택배사 보상 단계 되돌리기 · ${r.id}`, `지금 단계(<b>${e(compStatusLabel(compInfo(r).status))}</b>)를 한 단계 앞으로 되돌립니다. 택배사·번호·청구 금액은 남고, ${['승인', '부분승인', '반려'].includes(compInfo(r).status) ? '<b>승인 금액과 결과일은 지워집니다</b>.' : '그 단계의 날짜만 지워집니다.'}`);
      if (!why) return;
      try { const saved = await stepBackComp(r, why); toast(`${r.id}: ${compInfo(saved).label}`, 'success'); onChanged?.(saved); } catch (err) { toast(err.message, 'error'); }
      return;
    }
    openCompForm(r, b.dataset.comp, { onSaved: onChanged });
  });
  root.addEventListener('change', async (ev) => {
    const inp = ev.target.closest('[data-phfile]'); if (!inp) return;
    const box = inp.closest('[data-compbox]');
    const files = [...inp.files]; inp.value = '';
    if (!files.length) return;
    const kind = box.querySelector('[data-phkind]')?.value || '파손 부위';
    try {
      toast(`사진 ${files.length}장 올리는 중…`, 'info');
      const saved = await attachCompPhotos(await rmaNow(box.dataset.compbox), files, kind);
      toast(`${kind} 사진 ${files.length}장을 올렸습니다.`, 'success');
      if (saved?._warn) toast(saved._warn, 'info');
      onChanged?.(saved);
    } catch (err) { toast(err.message, 'error'); if (/올려 기록했고/.test(err.message)) { const r = await rmaNow(box.dataset.compbox).catch(() => null); onChanged?.(r); } }
  });
}

/** 신청·서류·결과·안함·정보 고치기 창 */
export async function openCompForm(r0, action, { onSaved } = {}) {
  try { await Promise.all([loadFreight(), loadRepairs(), loadInspections()]); } catch { /* 제안 금액 없이 */ }
  const r = (await rmaNow(r0.id)) || r0;
  const due = compDue(r);
  const sug = suggestAmount(r);
  const outLine = freightOf(r.id).find((x) => x.kind === '출고' && x.trackingNo) || freightOf(r.id).find((x) => x.trackingNo);
  const field = (label, html, full = false) => `<label class="field${full ? ' full' : ''}"><span>${label}</span>${html}</label>`;
  const carrierField = field('택배사 *', `<input class="input" name="carrier" list="comp-carriers" value="${e(r.compCarrier || outLine?.carrier || '')}" placeholder="예: CJ대한통운"><datalist id="comp-carriers">${CARRIERS.map((c) => `<option value="${e(c)}">`).join('')}</datalist>`);
  const sugText = (sug.total
    ? `제안 ${won(sug.total)} = 부품비 ${won(sug.parts)} + 공임 ${won(sug.labor)} + 운임 ${won(sug.freight)}${sug.repaired ? '' : ' (아직 수리 전이라 수리비가 덜 잡혔을 수 있음)'}`
    : '수리비·운임 기록이 아직 없습니다. 고칠 수 있으면 실제 수리비, 못 고치면 제품 값으로 청구합니다.')
    + (sug.freightClaimed ? ` · 운임 ${won(sug.freightAll)}은 "배송비 청구"로 따로 청구해서 뺐습니다.` : sug.freightAll ? ' · 운임을 여기 넣으면 배송비 청구 탭에서는 그 운임을 "청구안함"으로 두세요 (두 번 청구 방지).' : '');
  const photoN = compPhotosOf(r).length;
  let title = ''; let body = ''; let run = null; let okLabel = '저장';
  if (action === 'apply') {
    title = `택배사 보상 신청 · ${r.id}`; okLabel = '보상 신청';
    body = `${due ? `<div class="notice ${due.left <= 3 ? 'error' : ''}" style="margin-top:0">신고 기한 <b>${e(due.due)}</b> · ${due.left < 0 ? `${-due.left}일 지남` : `D-${due.left}`} <span class="td-sub">(${e(due.basis)} ${e(due.base)} + 14일. 택배 표준약관: 받은 날부터 14일 안에 알려야 함)</span></div>` : ''}
      <div class="form-grid">
        ${carrierField}
        ${field('송장번호', `<input class="input" name="trackingNo" value="${e(r.compTrackingNo || outLine?.trackingNo || '')}" inputmode="numeric">`)}
        ${field('사고접수번호 (받았으면)', `<input class="input" name="accidentNo" value="${e(r.compAccidentNo)}">`)}
        ${field(RECEIVED_LABEL, `<input class="input" type="date" name="receivedDate" value="${e(r.compReceivedDate || (!isDamage(r) && r.arrivedDate ? r.arrivedDate : ''))}"><small class="td-sub">${due && !r.compReceivedDate ? `비워 두면 ${e(due.basis)} ${e(due.base)}로 셉니다. ` : ''}고객이 받은 날을 알면 그 날로.${r.arrivedDate ? ` <button type="button" class="link-btn" data-setdate="${e(r.arrivedDate)}">반품 오다 깨졌으면 → 우리가 받은 날(${e(r.arrivedDate)})</button>` : ''}</small>`)}
        ${field('신청일', `<input class="input" type="date" name="appliedDate" value="${dateString()}">`)}
        ${field('청구 예정 금액 (나중에 정해도 됨)', `<input class="input" name="amount" inputmode="numeric" value="${r.compAmount || ''}" placeholder="${sug.total ? fmtNumber(sug.total) : ''}">`)}
        ${field('메모', '<input class="input" name="memo" maxlength="200" placeholder="예) 고객센터 전화 접수, 담당자 이름">', true)}
      </div>
      ${photoN ? '' : '<p class="notice warn" style="margin:10px 0 0">아직 <b>파손 사진이 0장</b>입니다. 택배사는 외박스·송장·파손 부위 사진을 거의 꼭 요구합니다. 신청 뒤에도 물건 카드의 "사진 추가"로 올릴 수 있습니다.</p>'}
      <p class="td-sub">${isDamage(r) ? '신청하면 이 물건의 수리 완료·폐기 보류가 풀립니다. ' : ''}${photoN ? `파손 사진 ${photoN}장이 올라가 있습니다.` : ''}</p>`;
    run = (v) => applyComp(r, v);
  } else if (action === 'docs') {
    title = `보상 서류 제출 · ${r.id}`; okLabel = '서류 제출 기록';
    body = `<div class="form-grid">
        ${field('제출일', `<input class="input" type="date" name="docsDate" value="${dateString()}">`)}
        ${field('청구 금액 *', `<input class="input" name="amount" inputmode="numeric" value="${r.compAmount || sug.total || ''}">`)}
        ${field('사고접수번호', `<input class="input" name="accidentNo" value="${e(r.compAccidentNo)}">`)}
        ${field('메모 (낸 서류)', '<input class="input" name="memo" maxlength="200" placeholder="예) 사진 3장, 부품 영수증, 수리 내역서">', true)}
      </div>
      <p class="td-sub">${e(sugText)}</p>
      ${photoN ? `<p class="td-sub">사진 ${photoN}장 · 링크는 반품/교환 → 택배사 보상 엑셀에 함께 나옵니다.</p>` : '<p class="notice error">올린 파손 사진이 없습니다. 보상 서류에는 사진이 거의 꼭 필요합니다.</p>'}`;
    run = (v) => submitDocs(r, v);
  } else if (action === 'result') {
    const cur = compInfo(r).status;
    title = `보상 결과 · ${r.id}`; okLabel = '결과 저장';
    body = `<div class="ua-choices">${COMP_RESULTS.map((k) => `<label class="ua-choice ${k === '반려' ? 'danger' : ''}"><input type="radio" name="result" value="${k}" ${cur === k ? 'checked' : ''}><span>${compStatusLabel(k)}</span></label>`).join('')}</div>
      <div class="form-grid" style="margin-top:10px">
        ${r.compCarrier ? '' : field('택배사 (아직 안 적힘)', `<input class="input" name="carrier" list="comp-carriers" placeholder="예) CJ대한통운"><datalist id="comp-carriers">${CARRIERS.map((c) => `<option value="${e(c)}">`).join('')}</datalist>`)}
        ${field('받은 금액 (택배사가 승인한 보상액 · 반려면 비움)', `<span class="money-wrap"><input class="input" name="approved" inputmode="numeric" data-money value="${r.compApproved ? fmtNumber(r.compApproved) : ''}" placeholder="${r.compAmount ? fmtNumber(r.compAmount) : ''}"><span>원</span></span>`)}
        ${field('결과 받은 날', `<input class="input" type="date" name="resultDate" value="${e(r.compResultDate || dateString())}">`)}
        ${field('메모 (반려면 이유 *)', '<input class="input" name="memo" maxlength="200" placeholder="예) 포장 불량으로 반려, 감가 30% 적용">', true)}
      </div>
      <p class="td-sub">청구 금액 ${r.compAmount ? won(r.compAmount) : '<b>미입력</b> (서류 제출 때 넣는 금액)'} · 입금 확인은 하지 않습니다 (결과까지만 기록).${cur === '신청' ? ' 서류 제출 기록 없이 바로 결과를 적습니다.' : ''}</p>`;
    run = async (v) => { if (v.carrier) await editCompDetails(r, { carrier: v.carrier }); return recordResult(await rmaNow(r.id), v); };
  } else if (action === 'decline') {
    title = `보상 안 함 · ${r.id}`; okLabel = '보상 안 함';
    body = `<p style="margin-top:0">택배사 보상을 받지 않습니다. ${isDamage(r) ? '파손 건의 수리 완료·폐기 보류가 풀립니다.' : ''}</p>
      ${field('이유 *', '<input class="input" name="memo" maxlength="200" placeholder="예) 금액이 작음, 마켓(쿠팡)에서 처리, 고객 과실" autofocus>', true)}`;
    run = (v) => declineComp(r, v.memo);
  } else if (action === 'edit') {
    title = compInfo(r).status ? `택배사 보상 정보 고치기 · ${r.id}` : `신고 기한 기준일 · ${r.id}`;
    if (!compInfo(r).status && due) body = `<p class="td-sub" style="margin-top:0">지금 기한 ${e(due.due)} (${e(due.basis)} ${e(due.base)} + 14일). 실제로 받은 날을 넣으면 그 날로 다시 셉니다.</p>`;
    body += `<div class="form-grid">
        ${carrierField}
        ${field('송장번호', `<input class="input" name="trackingNo" value="${e(r.compTrackingNo)}">`)}
        ${field('사고접수번호', `<input class="input" name="accidentNo" value="${e(r.compAccidentNo)}">`)}
        ${field(RECEIVED_LABEL, `<input class="input" type="date" name="receivedDate" value="${e(r.compReceivedDate)}">`)}
        ${field('청구 금액', `<input class="input" name="amount" inputmode="numeric" value="${r.compAmount || ''}">`)}
        ${r.compAppliedDate || compInfo(r).status ? field('신청일', `<input class="input" type="date" name="appliedDate" value="${e(r.compAppliedDate)}">`) : ''}
        ${r.compDocsDate ? field('서류 제출일', `<input class="input" type="date" name="docsDate" value="${e(r.compDocsDate)}">`) : ''}
        ${field('메모 (고친 이유)', '<input class="input" name="memo" maxlength="200">', true)}
      </div><p class="td-sub">${e(sugText)}</p>`;
    run = (v) => editCompDetails(r, v);
  } else return null;
  const readAll = (b) => { const v = {}; b.querySelectorAll('[name]').forEach((x) => { if (x.type === 'radio') { if (x.checked) v[x.name] = x.value; } else v[x.name] = x.value; }); return v; };
  let init = {};
  const m = openModal({
    title, body,
    actions: [{ label: '취소' }, {
      label: okLabel, variant: action === 'decline' ? 'danger' : 'primary', submit: true,
      async onClick({ body: b }) {
        const v = readAll(b);
        if (action === 'result') {
          const ap = Number(String(v.approved || '').replace(/[,\s원]/g, '')) || 0;
          if (v.result !== '반려' && r.compAmount && ap > r.compAmount) {
            if (!(await confirmDialog(`승인 금액 ${won(ap)}이 청구 금액 ${won(r.compAmount)}보다 큽니다. 맞나요?`, { title: '승인 금액 확인', confirmLabel: '맞음, 저장' }))) return false;
            v.overOk = true;
          }
        }
        // 정보 고치기: 이 창에서 바꾼 칸만 보냄 (창을 연 사이 다른 사람이 바꾼 칸을 옛 값으로 덮지 않게)
        if (action === 'edit') Object.keys(v).forEach((k) => { if (k !== 'memo' && v[k] === init[k]) delete v[k]; });
        const saved = await run(v);
        toast(`${r.id}: ${compInfo(saved).label}`, 'success');
        onSaved?.(saved);
        return true;
      },
    }],
  });
  init = readAll(m.body);
  // 금액 칸: 치는 대로 30,000처럼 쉼표 (저장할 때는 숫자만)
  m.body.querySelectorAll('[name=amount], [name=approved]').forEach((x) => {
    x.setAttribute('data-money', '');
    x.addEventListener('input', () => { const d = x.value.replace(/[^\d]/g, ''); x.value = d ? Number(d).toLocaleString('ko-KR') : ''; });
    if (/^\d+$/.test(x.value)) x.value = Number(x.value).toLocaleString('ko-KR');
  });
  m.body.addEventListener('click', (ev) => { const sd = ev.target.closest('[data-setdate]'); if (sd) { ev.preventDefault(); const d = m.body.querySelector('[name=receivedDate]'); if (d) d.value = sd.dataset.setdate; } });
  // 결과: "승인"을 고르면 승인 금액 칸에 청구 금액을 채워 둠 (부분 승인이면 고쳐 쓰기)
  if (action === 'result') {
    m.body.addEventListener('change', (ev) => {
      const rb = ev.target.closest('[name=result]'); if (!rb) return;
      const ap = m.body.querySelector('[name=approved]');
      if (rb.value === '승인' && !ap.value && r.compAmount) ap.value = r.compAmount;
      if (rb.value === '반려') ap.value = '';
    });
  }
  return m;
}

/** 반품 목록을 새로 읽어야 할 때 (다른 화면에서 열었을 때) */
export const ensureRma = () => loadRma();
