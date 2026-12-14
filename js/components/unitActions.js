// 물건 카드에서 바로 처리: 라벨을 찍은 그 자리(휴대폰·PC)에서 다음 단계로 넘김
// 기존 처리 함수를 그대로 부르므로 재고·검수·수리·대여 기록, 처리자, 잠금 규칙이 PC 화면과 똑같이 적용됩니다.
//   회수·입고 대기 → 입고 처리 (정상이면 재고로, 불량이면 검수 대기)
//   검수 대기     → 판정 (정상 / 수리 진행 / 리퍼·부품 빠짐·기타 → 자산 / 폐기). 파손 건은 보상 신청 전엔 수리 진행만
//   수리 대기     → 진단(부품 필요/필요 없음) · 발주한 부품 도착 처리 (파손 건은 택배사 보상 신청 먼저)
//   수리 진행     → 수리 완료 기록 → 판매 등록 (새상품 재고 / 리퍼 / 중고 / 전시 / 대여 복귀)
//   언제든        → 수리 불가 (부품용 · 폐기 · 택배사 인계) — 접어 둔 칸
//   대여 중       → 반납 처리 (정상 / 이상 → 검수 대기)
// 진단 입력·부품 발주처럼 칸이 많은 일은 PC 화면 버튼으로 넘어갑니다.
import { escapeHtml, dateString } from '../utils/formatter.js';
import { state } from '../core/state.js';
import { baseWarehouse } from '../services/inventoryService.js';
import { receiveRma, resolveInspection, INSPECTION_RESULTS, RENTAL_INSPECTION_RESULTS } from '../services/rmaService.js';
import { completeRepair, finishRepair, saveDiagnosis, updateParts, stageOf, repairHold, SALE_RESULTS, RENTAL_SALE_RESULTS, GIVEUP_RESULTS, partsOf, PART_STATES, resultLabel } from '../services/repairService.js';
import { returnRental } from '../services/rentalService.js';
import { resolve } from '../services/dictionaryService.js';
import { openModal, confirmDialog } from './modal.js';

const HOLD_NOTE = '<p class="td-sub ua-hold" style="margin:0 0 8px">보상 신청 전이라 <b>수리로 보내기</b>만 고를 수 있습니다 (위 택배사 보상 칸 참고).</p>';
/** 수리 불가 (접어 둔 칸, 자기 버튼). 진단·부품 기다리는 중에도 휴대폰에서 바로 */
const giveupBox = (rep) => {
  const rental = rep.sourceType === '대여';
  const list = GIVEUP_RESULTS.filter(([k]) => !(rental && ['부품용', '택배사인계'].includes(k)));
  return `<details class="ua-giveup"><summary>수리 불가 (못 고침) <span class="td-sub">부품용 · 폐기${rental ? '' : ' · 택배사에 넘김'}</span></summary>
    ${choices('gresult', list, ['폐기', '택배사인계'])}
    ${rental ? '' : whField(defaultWh(rep.warehouseId), '보관 창고 (부품용)').replace('name="wh"', 'name="gwh"')}
    <label class="field"><span>사유 *</span><input class="input" name="gmemo" maxlength="120" placeholder="예) 단종으로 부품 없음, 수리비가 더 듦"></label>
    <div class="uv-act-foot"><span class="form-error" data-gerr></span><button type="button" class="btn danger" data-giveup="${escapeHtml(rep.id)}">수리 불가 처리</button></div>
  </details>`;
};

const whOptions = (sel) => state.warehouses.filter((w) => w.active !== 'N')
  .map((w) => `<option value="${escapeHtml(w.id)}" ${w.id === sel ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
const defaultWh = (...ids) => ids.find((id) => id && state.warehouses.some((w) => w.id === id && w.active !== 'N')) || baseWarehouse()?.id || state.warehouses.find((w) => w.active !== 'N')?.id || '';
// 고르는 칸: 한 줄에 하나씩. 되돌리기 어려운 것(폐기·택배사에 넘김)은 맨 아래 따로 묶음. 고를 것이 하나뿐이면 미리 골라 둠
const choices = (name, list, danger = []) => {
  const one = ([k, label]) => `<label class="ua-choice ${danger.includes(k) ? 'danger' : ''}"><input type="radio" name="${name}" value="${escapeHtml(k)}" ${list.length === 1 ? 'checked' : ''}><span>${escapeHtml(label)}</span></label>`;
  const safe = list.filter(([k]) => !danger.includes(k)); const risky = list.filter(([k]) => danger.includes(k));
  return `<div class="ua-choices">${safe.map(one).join('')}${risky.length && safe.length ? '<div class="ua-sep">되돌리기 어려운 처리</div>' : ''}${risky.map(one).join('')}</div>`;
};
const whField = (sel, label = '창고') => `<label class="field"><span>${label}</span><select class="input" name="wh">${whOptions(sel)}</select></label>`;

/** 지금 단계에서 할 수 있는 처리 하나 → { key, title, html } (없으면 null) */
export function actionFor(u) {
  const waitInsp = u.insps.find((q) => q.status === '대기');
  const openRepair = u.repairs.find((s) => ['진행', '수리완료'].includes(s.status));
  const active = u.rentals.find((x) => x.status === '대여중');
  if (u.phase === 'rented' && active) {
    return { key: 'return', ref: active, title: '반납 처리', html: `${choices('cond', [['정상', '정상 반납'], ['이상', '이상 있음 → 검수 대기']], ['이상'])}
      <label class="field ua-if" data-if="cond=이상"><span>이상 내용</span><input class="input" name="memo" maxlength="120" placeholder="예) 호스 찢어짐, 작동 안 됨"></label>` };
  }
  if (u.phase === 'inspect' && waitInsp) {
    const hold = waitInsp.sourceType !== '대여' && !!u.comp?.hold;
    const list = (waitInsp.sourceType === '대여' ? RENTAL_INSPECTION_RESULTS : INSPECTION_RESULTS).filter(([k]) => !hold || k === 'REPAIR');
    return { key: 'inspect', ref: waitInsp, title: `검수 판정 (${waitInsp.id})`, html: `${hold ? HOLD_NOTE : ''}${choices('result', list, ['DISPOSED', '폐기', '택배사인계'])}
      ${waitInsp.sourceType === '대여' ? '' : whField(defaultWh(waitInsp.warehouseId), '넣을 창고 (정상 재고·자산)').replace('<label class="field">', '<label class="field" data-ifnot="result=REPAIR,DISPOSED,택배사인계">')}
      <label class="field"><span>메모 (판정 이유)</span><input class="input" name="memo" maxlength="120" placeholder="예) 작동 정상, 외관 스크래치"></label>` };
  }
  if (['repairwait', 'repair'].includes(u.phase) && openRepair) {
    const rental = openRepair.sourceType === '대여';
    const hold = repairHold(openRepair);
    if (openRepair.status === '진행') {
      const parts = partsOf(openRepair.id) || [];
      const st = stageOf(openRepair, parts);
      const gb = hold ? '' : giveupBox(openRepair);
      if (st.key === 0) {
        return { key: 'diag', ref: openRepair, giveup: !!gb, title: `진단 (${openRepair.id})`, html: `${choices('need', [['N', '부품 필요 없음 → 바로 수리 진행'], ['Y', '부품 필요 → 수리 대기 (부품은 수리 화면에서 적기)']])}
          <label class="field"><span>원인·확인 내용 (필요한 부품도 여기에)</span><input class="input" name="diag" maxlength="200" value="${escapeHtml(openRepair.diagnosis || '')}" placeholder="예) 손잡이 깨짐 → 손잡이 ASSY 1개, 모터는 정상"></label>`, after: gb };
      }
      const need = parts.filter((p) => p.state === PART_STATES.NEED);
      const ordered = parts.filter((p) => p.state === PART_STATES.ORDERED);
      if (st.key === 1 || need.length) return { key: 'none', title: st.label, html: `<p class="td-sub" style="margin:0">${need.length ? `발주할 부품: ${escapeHtml(need.map((p) => `${p.name} ×${p.qty}`).join(', '))}. ` : ''}부품 적기·발주는 수리 화면(PC)에서 합니다. 부품 단가가 보상 청구 금액에 들어가기 때문입니다.${openRepair.diagnosis ? `<br>진단: ${escapeHtml(openRepair.diagnosis)}` : ''}</p>`, after: gb };
      if (ordered.length) {
        return { key: 'arrive', ref: openRepair, parts: ordered, after: gb, title: `부품 도착 처리 (${openRepair.id})`, html: `<div class="ua-choices">${ordered.map((p) => `<label class="ua-choice"><input type="checkbox" name="part" value="${escapeHtml(p.id)}" checked><span>${escapeHtml(p.name)} ×${p.qty}${p.eta ? ` <small class="td-sub">예정 ${escapeHtml(p.eta)}</small>` : ''}</span></label>`).join('')}</div>
          <p class="td-sub" style="margin:6px 0 0">도착한 부품만 체크하세요. 모두 도착하면 <b>수리 진행</b>으로 바뀝니다.</p>` };
      }
      if (hold) return { key: 'none', title: '수리 보류 · 택배사 보상 신청 먼저', html: '<p class="td-sub" style="margin:0">파손 건이라 택배사 보상을 신청(또는 "보상 안 함")해야 수리 완료를 기록할 수 있습니다. 위 <b>택배사 보상</b> 칸에서 신청하세요.</p>' };
      return { key: 'repaired', ref: openRepair, after: gb, title: `수리 완료 기록 (${openRepair.id})`, html: `<label class="field"><span>무엇을 고쳤나요 *</span><input class="input" name="content" maxlength="200" placeholder="예) 스위치 교체, 카본 브러시 교체"></label>
        ${rental ? '' : `<label class="field"><span>공임 (원, 보상 청구에 씀 · 선택)</span><input class="input" name="labor" inputmode="numeric" placeholder="예) 20000" value="${openRepair.laborCost || ''}"></label>`}` };
    }
    return { key: 'finish', ref: openRepair, after: hold ? '' : giveupBox(openRepair), title: `수리 후 처리 · 판매 등록 (${openRepair.id})`, html: `${choices('result', rental ? RENTAL_SALE_RESULTS : SALE_RESULTS)}
      ${rental ? '' : whField(defaultWh(openRepair.warehouseId), '넣을 창고')}
      <label class="field"><span>메모</span><input class="input" name="memo" maxlength="120"></label>` };
  }
  if (u.phase === 'pickup' && u.rma && !u.rma.arrivedDate) {
    // 어떤 제품인지 안 정해진 접수(직접 접수 등)는 여기서 모델을 정함. 목록에 없으면 그 자리에서 새 제품 등록
    const pick = u.rma.productId ? '' : `<label class="field"><span>어떤 제품인가요? (모델코드·바코드) *</span><input class="input" name="model" data-newprod-target placeholder="${escapeHtml(u.rma.productName || '')}"></label>`;
    const hold = !!u.comp?.hold;
    return { key: 'receive', ref: u.rma, title: '입고 처리 (물건 도착)', html: `${pick}${hold ? HOLD_NOTE.replace('수리로 보내기</b>만 고를', '불량 → 검수 대기</b>로만 입고할') : ''}${choices('cond', [...(hold ? [] : [['정상', '정상 → 바로 재고로']]), ['불량', '불량·확인 필요 → 검수 대기']], ['불량'])}
      ${whField(defaultWh(), '입고 창고')}
      <label class="field ua-if" data-if="cond=불량"><span>증상</span><input class="input" name="memo" maxlength="120" placeholder="예) 외관 파손, 작동 확인 필요"></label>` };
  }
  return null;
}

/** 폼 → 처리 실행. 성공하면 결과 문구를 돌려줌 */
export async function runAction(act, form) {
  // 라디오(고르는 칸)는 고른 것만 — 안 골랐으면 '' (첫 번째 선택지로 몰래 처리되지 않게). 글자·선택 칸은 그 값
  const v = (n) => {
    const els = [...form.querySelectorAll(`[name="${n}"]`)];
    if (els.some((x) => x.type === 'radio' || x.type === 'checkbox')) return els.find((x) => x.checked)?.value ?? '';
    return els[0]?.value ?? '';
  };
  const memo = String(v('memo')).trim();
  switch (act.key) {
    case 'receive': {
      const condition = v('cond'); if (!condition) throw new Error('정상인지 불량인지 골라 주세요.');
      const productId = act.ref.productId || resolve(v('model')).product?.id;
      if (!productId) throw new Error('어떤 제품인지 모델코드를 입력해 주세요. 목록에 없으면 "새 제품 등록"을 누르세요.');
      await receiveRma(act.ref, { warehouseId: v('wh'), condition, symptom: memo, arrivedDate: dateString(), productId });
      return condition === '정상' ? '입고했습니다 (재고 반영)' : '입고했습니다 → 검수 대기';
    }
    case 'inspect': {
      const result = v('result'); if (!result) throw new Error('판정을 골라 주세요.');
      if (result === '택배사인계' && !(await confirmSale(result))) throw new Error('그만뒀습니다.');
      await resolveInspection(act.ref, { result, warehouseId: v('wh') || act.ref.warehouseId, memo });
      return { 정상: act.ref.sourceType === '대여' ? '정상 → 다시 대여 가능' : '정상 → 일반재고에 넣었습니다', REPAIR: '수리로 보냈습니다 → 수리 대기 (진단)', DISPOSED: '폐기했습니다', 폐기: '폐기했습니다', 택배사인계: '택배사에 넘겼습니다', 수리필요: '대여만 멈췄습니다' }[result] || '자산으로 등록했습니다';
    }
    case 'diag': {
      const need = v('need'); if (!need) throw new Error('부품이 필요한지 골라 주세요.');
      await saveDiagnosis(act.ref, v('diag'), { partsNeed: need });
      if (need === 'N') return repairHold(act.ref) ? '진단 저장 → 택배사 보상을 신청하면 바로 수리 진행' : '진단 저장 → 수리 진행';
      return '진단 저장 → 수리 대기 (수리 화면에서 부품을 적어 주세요)';
    }
    case 'arrive': {
      const ids = [...form.querySelectorAll('[name="part"]:checked')].map((x) => x.value);
      const list = act.parts.filter((p) => ids.includes(p.id));
      if (!list.length) throw new Error('도착한 부품을 체크해 주세요.');
      await updateParts(act.ref, list, 'arrive', { arrivedDate: dateString() });
      return list.length === act.parts.length ? '부품 도착 → 수리 진행' : `부품 ${list.length}개 도착 처리 (남은 부품 기다림)`;
    }
    case 'repaired': {
      await completeRepair(act.ref, { content: v('content'), repairedDate: dateString(), laborCost: v('labor') });
      return '수리 완료를 기록했습니다 → 판매 등록 대기';
    }
    case 'finish': {
      const result = v('result'); if (!result) throw new Error('처리 방법을 골라 주세요.');
      if (!(await confirmSale(result))) throw new Error('그만뒀습니다.');
      await finishRepair(act.ref, { result, warehouseId: v('wh') || act.ref.warehouseId, memo });
      return result === '정상' ? '새상품 재고로 넣었습니다' : result === '대여가능' ? '다시 대여할 수 있습니다' : `${resultLabel(result)}(으)로 등록했습니다 (자산 재고)`;
    }
    case 'return': {
      const condition = v('cond'); if (!condition) throw new Error('반납 상태를 골라 주세요.');
      await returnRental(act.ref, { returnedDate: dateString(), condition, symptom: memo });
      return condition === '정상' ? '반납 처리했습니다 (대여 가능)' : '반납 처리 → 검수 대기';
    }
    default: return '';
  }
}

/** 수리 불가 처리 (카드의 접어 둔 칸). 성공하면 결과 문구 */
export async function runGiveup(rep, form) {
  const result = form.querySelector('[name="gresult"]:checked')?.value;
  if (!result) throw new Error('수리 불가 처리 방법을 골라 주세요.');
  const memo = String(form.querySelector('[name="gmemo"]')?.value || '').trim();
  if (!memo) throw new Error('수리 불가 사유를 적어 주세요.');
  if (result === '택배사인계') { if (!(await confirmSale(result))) throw new Error('그만뒀습니다.'); }
  else if (!(await confirmDialog(`수리 불가 → ${resultLabel(result)}(으)로 끝냅니다. 아직 발주하지 않은 부품 줄은 함께 뺍니다. 진행할까요?`, { title: '수리 불가', confirmLabel: '수리 불가 처리', danger: result === '폐기' }))) throw new Error('그만뒀습니다.');
  await finishRepair(rep, { result, warehouseId: form.querySelector('[name="gwh"]')?.value || rep.warehouseId, memo });
  return `수리 불가 → ${resultLabel(result)}`;
}

/** 고친 제품을 새상품으로 넣을 때·택배사에 넘길 때 한 번 더 확인 (true = 계속) */
export function confirmSale(result) {
  if (result === '정상') return confirmDialog('고친 제품을 새상품으로 일반재고에 넣습니다.\n수리한 제품을 새상품으로 팔면 나중에 고객이 알게 됐을 때 분쟁이 생길 수 있습니다. 새상품으로 넣을까요?', { title: '새상품으로 등록', confirmLabel: '새상품으로 넣기' });
  if (result === '택배사인계') return confirmDialog('택배사가 물건을 가져가는 경우(전액 보상 등)입니다. 재고·자산에 남지 않고 끝납니다. 진행할까요?', { title: '택배사에 넘김', confirmLabel: '택배사에 넘김', danger: true });
  return Promise.resolve(true);
}

/** 고른 값에 따라 보이는 칸 (예: 불량일 때만 증상 칸) */
export function syncConditional(form) {
  form.querySelectorAll('[data-if]').forEach((el) => {
    const [n, val] = el.dataset.if.split('=');
    el.hidden = form.querySelector(`[name="${n}"]:checked`)?.value !== val;
  });
  // data-ifnot="result=REPAIR,DISPOSED" → 그 값을 고르면 숨김 (고른 것에 필요 없는 칸)
  form.querySelectorAll('[data-ifnot]').forEach((el) => {
    const [n, vals] = el.dataset.ifnot.split('=');
    el.hidden = vals.split(',').includes(form.querySelector(`[name="${n}"]:checked`)?.value);
  });
}

/** 되돌리기 사유 묻기 → 사유 글자 (취소하면 '') */
export function askReason(title, explain) {
  return new Promise((resolve) => {
    let answered = false;
    const m = openModal({
      title,
      body: `<p style="margin-top:0">${explain}</p><label class="field"><span>되돌리는 이유 *</span><input class="input" name="why" maxlength="80" placeholder="예) 상태를 잘못 골랐음, 다른 물건을 처리함" autofocus></label>`,
      actions: [{ label: '그만두기' }, {
        label: '되돌리기', variant: 'danger', submit: true,
        onClick: ({ body, setError }) => {
          const v = body.querySelector('[name=why]').value.trim();
          if (!v) { setError('이유를 적어 주세요.'); return false; }
          answered = true; resolve(v); return true;
        },
      }],
    });
    m.dialog.addEventListener('close', () => { if (!answered) resolve(''); });
  });
}
