// 주문을 "대여"로 등록하는 창 (일괄 출고 줄, 주문 상세, 거래 상세에서 사용)
// 대여 장비(품목코드)를 고르고, 받는 사람 정보는 주문에서 미리 채움. 대여 장비는 일반 재고가 아니므로 출고하지 않음.
import { state } from '../core/state.js';
import { escapeHtml, dateString } from '../utils/formatter.js';
import { openModal, toast } from './modal.js';
import { rentalFleet, startRental } from '../services/rentalService.js';

const compact = (t) => String(t || '').toUpperCase().replace(/[\s_\-()]/g, '');
const plusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dateString(d); };

/** 상품명에 "대여·렌탈·임대"가 들어 있으면 대여 주문으로 봄 */
export const looksRental = (name) => /대여|렌탈|렌트|임대|rental/i.test(String(name || ''));

/** 주문 상품명과 가장 잘 맞는 "대여 가능" 장비 (모델명이 상품명에 들어 있으면 우선) */
function suggest(fleet, hint) {
  const h = compact(hint);
  const ok = fleet.filter((x) => x.available);
  return ok.find((x) => x.item.model && h.includes(compact(x.item.model)))
    || ok.find((x) => x.item.item && String(hint).includes(x.item.item))
    || null;
}

/**
 * opts: { hint(주문 상품명), renter, mobile, address, companyCode, channel, orderNo,
 *         extraHtml(창 아래에 넣을 칸), onDone(rental, body) }
 */
export async function openRentalAssign(opts) {
  const fleet = await rentalFleet(false);
  const avail = fleet.filter((x) => x.available);
  const pick = suggest(fleet, opts.hint);
  const m = openModal({
    title: '대여로 등록',
    body: `<p class="td-sub" style="margin-top:0">주문: ${escapeHtml(opts.hint || '')}</p>
      <p class="td-sub">대여 장비는 일반 재고와 따로 관리하므로 재고를 출고하지 않고, 대여 화면에 "대여 중"으로 기록합니다.</p>
      <datalist id="rent-units">${avail.map((x) => `<option value="${escapeHtml(x.item.code)}">${escapeHtml(`${x.item.model || ''} ${x.item.item || ''} · ${x.item.location || ''}`)}</option>`).join('')}</datalist>
      <div class="form-grid">
        <label class="field full"><span>대여 장비 (품목코드 검색) <em>*</em></span><input class="input" name="code" list="rent-units" value="${escapeHtml(pick?.item.code || '')}" placeholder="모델명·품목코드로 검색 (대여 가능 ${avail.length}대)"><span class="hint" data-uhint></span></label>
        <label class="field"><span>대여자 <em>*</em></span><input class="input" name="renter" value="${escapeHtml(opts.renter || '')}"></label>
        <label class="field"><span>연락처</span><input class="input" name="mobile" value="${escapeHtml(opts.mobile || '')}"></label>
        <label class="field full"><span>주소</span><input class="input" name="address" value="${escapeHtml(opts.address || '')}"></label>
        <label class="field"><span>대여일</span><input class="input" type="date" name="startDate" value="${dateString()}"></label>
        <label class="field"><span>반납 예정일</span><input class="input" type="date" name="dueDate" value="${plusDays(3)}"></label>
        <label class="field full"><span>메모</span><input class="input" name="memo" maxlength="200" value="${escapeHtml(opts.orderNo ? `주문 ${opts.orderNo}` : '')}"></label>
      </div>${opts.extraHtml || ''}`,
    actions: [{ label: '취소' }, {
      label: '대여 등록', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = (k) => body.querySelector(`[name=${k}]`)?.value.trim() || '';
        const unit = fleet.find((x) => x.item.code === v('code'));
        if (!unit) throw new Error('대여 장비를 목록에서 골라 주세요.');
        if (!unit.available) throw new Error(`${unit.item.code}은(는) 지금 ${unit.status} 상태라 대여할 수 없습니다.`);
        const rental = await startRental(unit.item, {
          renter: v('renter'), mobile: v('mobile'), address: v('address'), startDate: v('startDate'), dueDate: v('dueDate'), memo: v('memo'),
          companyCode: opts.companyCode || '', channel: opts.channel || '', orderNo: opts.orderNo || '',
        });
        await opts.onDone?.(rental, body);
        toast(`${unit.item.code} 대여를 등록했습니다 (${rental.id}).`, 'success');
        return true;
      },
    }],
  });
  const hint = () => {
    const u = fleet.find((x) => x.item.code === m.body.querySelector('[name=code]').value.trim());
    m.body.querySelector('[data-uhint]').textContent = u ? `${u.item.model} ${u.item.item} ${u.item.spec || ''} · ${u.item.location || ''} · ${u.status}` : (avail.length ? '' : '지금 대여 가능한 장비가 없습니다. 대여 화면에서 장비를 등록하거나 반납 처리하세요.');
  };
  m.body.querySelector('[name=code]').addEventListener('input', hint);
  hint();
  return m;
}

export { state };
