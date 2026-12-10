// 물건 카드에서 바로 처리: 라벨을 찍은 그 자리(휴대폰·PC)에서 다음 단계로 넘김
// 기존 처리 함수를 그대로 부르므로 재고·검수·수리·대여 기록, 처리자, 잠금 규칙이 PC 화면과 똑같이 적용됩니다.
//   회수·입고 대기 → 입고 처리 (정상이면 재고로, 불량이면 검수 대기)
//   검수 대기     → 판정 (정상 / 수리 진행 / 리퍼·부품 빠짐·기타 → 자산 / 폐기)
//   수리 중       → 수리 완료 기록 → 판매 처리 (정상 재고 / 리퍼 / 대여 복귀) 또는 수리 불가
//   대여 중       → 반납 확인 (정상 / 이상 → 검수 대기)
// 진단 입력·부품 발주처럼 칸이 많은 일은 PC 화면 버튼으로 넘어갑니다.
import { escapeHtml, dateString } from '../utils/formatter.js';
import { state } from '../core/state.js';
import { baseWarehouse } from '../services/inventoryService.js';
import { receiveRma, resolveInspection, INSPECTION_RESULTS, RENTAL_INSPECTION_RESULTS } from '../services/rmaService.js';
import { completeRepair, finishRepair, SALE_RESULTS, RENTAL_SALE_RESULTS, GIVEUP_RESULTS, partsOf, PART_STATES } from '../services/repairService.js';
import { returnRental } from '../services/rentalService.js';
import { resolve } from '../services/dictionaryService.js';
import { openModal } from './modal.js';

const whOptions = (sel) => state.warehouses.filter((w) => w.active !== 'N')
  .map((w) => `<option value="${escapeHtml(w.id)}" ${w.id === sel ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
const defaultWh = (...ids) => ids.find((id) => id && state.warehouses.some((w) => w.id === id && w.active !== 'N')) || baseWarehouse()?.id || state.warehouses.find((w) => w.active !== 'N')?.id || '';
const choices = (name, list, danger = []) => `<div class="ua-choices">${list.map(([k, label]) => `<label class="ua-choice ${danger.includes(k) ? 'danger' : ''}"><input type="radio" name="${name}" value="${escapeHtml(k)}"><span>${escapeHtml(label)}</span></label>`).join('')}</div>`;
const whField = (sel, label = '창고') => `<label class="field"><span>${label}</span><select class="input" name="wh">${whOptions(sel)}</select></label>`;

/** 지금 단계에서 할 수 있는 처리 하나 → { key, title, html } (없으면 null) */
export function actionFor(u) {
  const waitInsp = u.insps.find((q) => q.status === '대기');
  const openRepair = u.repairs.find((s) => ['진행', '수리완료'].includes(s.status));
  const active = u.rentals.find((x) => x.status === '대여중');
  if (u.phase === 'rented' && active) {
    return { key: 'return', ref: active, title: '반납 확인', html: `${choices('cond', [['정상', '정상 반납'], ['이상', '이상 있음 → 검수 대기']], ['이상'])}
      <label class="field ua-if" data-if="cond=이상"><span>이상 내용</span><input class="input" name="memo" maxlength="120" placeholder="예) 호스 찢어짐, 작동 안 됨"></label>` };
  }
  if (u.phase === 'inspect' && waitInsp) {
    const list = waitInsp.sourceType === '대여' ? RENTAL_INSPECTION_RESULTS : INSPECTION_RESULTS;
    return { key: 'inspect', ref: waitInsp, title: `검수 판정 (${waitInsp.id})`, html: `${choices('result', list, ['DISPOSED', '폐기'])}
      ${waitInsp.sourceType === '대여' ? '' : whField(defaultWh(waitInsp.warehouseId), '넣을 창고 (정상 재고·자산)')}
      <label class="field"><span>메모 (판정 이유)</span><input class="input" name="memo" maxlength="120" placeholder="예) 작동 정상, 외관 스크래치"></label>` };
  }
  if (u.phase === 'repair' && openRepair) {
    const rental = openRepair.sourceType === '대여';
    if (openRepair.status === '진행') {
      const waiting = (partsOf(openRepair.id) || []).filter((p) => [PART_STATES.NEED, PART_STATES.ORDERED].includes(p.state));
      if (waiting.length) return { key: 'none', title: '수리 중', html: `<p class="td-sub" style="margin:0">아직 도착하지 않은 부품이 있습니다: ${escapeHtml(waiting.map((p) => `${p.name}(${p.state})`).join(', '))}. 부품 도착은 수리 화면에서 처리합니다.</p>` };
      return { key: 'repaired', ref: openRepair, title: `수리 완료 기록 (${openRepair.id})`, html: `<label class="field"><span>무엇을 고쳤나요 *</span><input class="input" name="content" maxlength="200" placeholder="예) 스위치 교체, 카본 브러시 교체"></label>` };
    }
    return { key: 'finish', ref: openRepair, title: `판매 처리 (${openRepair.id})`, html: `${choices('result', [...(rental ? RENTAL_SALE_RESULTS : SALE_RESULTS), ...GIVEUP_RESULTS.filter(([k]) => !(rental && k === '부품용'))], ['폐기'])}
      ${rental ? '' : whField(defaultWh(openRepair.warehouseId), '넣을 창고')}
      <label class="field"><span>메모</span><input class="input" name="memo" maxlength="120"></label>` };
  }
  if (u.phase === 'pickup' && u.rma && !u.rma.arrivedDate) {
    // 어떤 제품인지 안 정해진 접수(직접 접수 등)는 여기서 모델을 정함. 목록에 없으면 그 자리에서 새 제품 등록
    const pick = u.rma.productId ? '' : `<label class="field"><span>어떤 제품인가요? (모델코드·바코드) *</span><input class="input" name="model" data-newprod-target placeholder="${escapeHtml(u.rma.productName || '')}"></label>`;
    return { key: 'receive', ref: u.rma, title: '입고 처리 (물건 도착)', html: `${pick}${choices('cond', [['정상', '정상 → 바로 재고로'], ['불량', '불량·확인 필요 → 검수 대기']], ['불량'])}
      ${whField(defaultWh(), '입고 창고')}
      <label class="field ua-if" data-if="cond=불량"><span>증상</span><input class="input" name="memo" maxlength="120" placeholder="예) 외관 파손, 작동 확인 필요"></label>` };
  }
  return null;
}

/** 폼 → 처리 실행. 성공하면 결과 문구를 돌려줌 */
export async function runAction(act, form) {
  const v = (n) => form.querySelector(`[name="${n}"]:checked`)?.value ?? form.querySelector(`[name="${n}"]`)?.value ?? '';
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
      await resolveInspection(act.ref, { result, warehouseId: v('wh') || act.ref.warehouseId, memo });
      return '검수 판정을 저장했습니다';
    }
    case 'repaired': {
      await completeRepair(act.ref, { content: v('content'), repairedDate: dateString() });
      return '수리 완료를 기록했습니다 → 판매 처리 대기';
    }
    case 'finish': {
      const result = v('result'); if (!result) throw new Error('처리 방법을 골라 주세요.');
      await finishRepair(act.ref, { result, warehouseId: v('wh') || act.ref.warehouseId, memo });
      return '판매 처리했습니다';
    }
    case 'return': {
      const condition = v('cond'); if (!condition) throw new Error('반납 상태를 골라 주세요.');
      await returnRental(act.ref, { returnedDate: dateString(), condition, symptom: memo });
      return condition === '정상' ? '반납 확인했습니다 (대여 가능)' : '반납 확인 → 검수 대기';
    }
    default: return '';
  }
}

/** 고른 값에 따라 보이는 칸 (예: 불량일 때만 증상 칸) */
export function syncConditional(form) {
  form.querySelectorAll('[data-if]').forEach((el) => {
    const [n, val] = el.dataset.if.split('=');
    el.hidden = form.querySelector(`[name="${n}"]:checked`)?.value !== val;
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
