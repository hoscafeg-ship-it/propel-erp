// 입출고관리 → 주문 상세: 송장의 이름·연락처·주소·주문번호로 출고 주문을 찾고, 반품·교환을 접수합니다.
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, formatPhone } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast } from '../components/modal.js';
import { codeOptions, periodRange } from '../components/formParts.js';
import { searchOrders, orderChannels } from '../services/orderService.js';
import { createRma, loadRma, defaultHandler } from '../services/rmaService.js';
import { dateString } from '../utils/formatter.js';
import { resolve } from '../services/dictionaryService.js';
import { codeName } from '../services/dbService.js';
import { navigate } from '../core/router.js';
import { openTxnDetail } from './transactions.js';
import { ROW_OUT_TYPES, isLineCancelled, cancelTxn, ledgerBetween } from '../services/transactionService.js';
import { openRentalAssign } from '../components/rentalAssign.js';
import { allowingNegative } from '../components/stockGuard.js';

const f = { q: '', period: '30', company: '', channel: '', from: '', to: '' }; // 반품·교환은 대부분 한 달 안이라 기본 30일 (늘려서 찾을 수 있음)
const model = (pid) => state.products.find((p) => p.id === pid)?.groupId || pid;
const statusChip = (o) => {
  if (o._archived) return `<span class="chip mute" title="연도별 보관 파일에 있는 기록 (보기만 가능)">보관 ${o._archived}</span>`;
  if (o.status === '수리 출고' && !o.returnedQty) return '<span class="chip acc">수리 출고</span>';
  if (!o.returnedQty) return '<span class="chip ok">출고</span>';
  return `<span class="chip warn">${escapeHtml(o.status || '반품·교환')}</span>`;
};

/** 반품·교환 접수 창 */
export function openRmaForm(order, type, onSaved) {
  const left = order.qty - (order.returnedQty || 0);
  const m = openModal({
    title: `${type} 접수`,
    body: `<p style="margin-top:0"><strong>${escapeHtml(model(order.productId))}</strong> · ${escapeHtml(order.receiver)} · ${escapeHtml(codeName('COMPANY', order.companyCode))} ${escapeHtml(order.channel)}</p>
      <div class="form-grid">
        <label class="field"><span>${type} 수량 (최대 ${left})</span><input class="input" type="number" name="qty" min="1" max="${left}" value="${left}"></label>
        <label class="field"><span>사유 <em>*</em></span><select class="input" name="reasonCode">${codeOptions('RETURN_REASON', '', { allLabel: '사유 선택' })}</select></label>
        <label class="field full"><span>상세사유</span><textarea class="input" name="reason" maxlength="300" placeholder="예: 박스 파손, 작동 안 됨, 다른 모델 수령"></textarea></label>
        <label class="field"><span>회수접수일</span><input class="input" type="date" name="pickupDate"></label>
        <label class="field"><span>처리자</span><input class="input" name="handler" value="${escapeHtml(defaultHandler())}"></label>
        <label class="field full"><span>처리진행</span><input class="input" name="progress" maxlength="300" placeholder="예: 회수요청 완료"></label>
        ${type === '교환' ? `<label class="field"><span>보낼 제품 (모델코드)</span><input class="input" name="exModel" list="rma-products" value="${escapeHtml(model(order.productId))}"><datalist id="rma-products">${state.products.filter((p) => p.active !== 'N').map((p) => `<option value="${escapeHtml(p.groupId || p.id)}">`).join('')}</datalist><span class="hint" data-exhint></span></label>
        <label class="field"><span>보낼 수량</span><input class="input" type="number" name="exQty" min="1" value="${left}"></label>` : ''}
      </div>
      <p class="td-sub">접수만 하면 재고는 바뀌지 않습니다(처리 상태: 입고대기). 물건이 돌아오면 반품/교환 패널에서 "입고 처리"를 누르세요.${type === '교환' ? ' 교환품은 회수 전에 먼저 보낼 수도 있습니다.' : ''}</p>`,
    actions: [{ label: '취소' }, {
      label: `${type} 접수 저장`, variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = (n) => body.querySelector(`[name=${n}]`)?.value ?? '';
        let exchangeProductId = '';
        if (type === '교환') {
          const r = resolve(v('exModel'));
          if (!r.product) throw new Error('보낼 제품을 찾을 수 없습니다. 모델코드를 확인해 주세요.');
          exchangeProductId = r.product.id;
        }
        const saved = await createRma({
          orderId: order.id, type, qty: Math.floor(Number(v('qty'))), reasonCode: v('reasonCode'), reason: v('reason').trim(), acceptDate: dateString(),
          pickupDate: v('pickupDate'), handler: v('handler').trim(), progress: v('progress').trim(),
          exchangeProductId, exchangeQty: type === '교환' ? Math.floor(Number(v('exQty'))) : 0,
        });
        toast(`${type} 접수했습니다 (${saved.id}). 반품/교환 패널에서 진행 상황을 관리합니다.`, 'success');
        onSaved?.(saved);
        return true;
      },
    }],
  });
  m.body.querySelector('[name=exModel]')?.addEventListener('input', (e) => {
    const r = resolve(e.target.value);
    m.body.querySelector('[data-exhint]').textContent = r.product ? r.product.name.slice(0, 40) : '제품을 찾지 못했습니다';
  });
  if (m.body.querySelector('[name=exModel]')) import('../components/newProduct.js').then(({ newProductLink }) => newProductLink(m.body.querySelector('[name=exModel]'), { note: '교환 접수에서 등록' }));
}

/** 주문 상세 팝업 + 반품·교환 버튼 */
/** 출고로 처리된 주문을 대여로 바꾸기: 대여 등록 + (선택) 그 주문 출고 취소로 재고 되돌리기 */
export function rentFromOrder(order, onChanged) {
  return openRentalAssign({
    hint: order.productName, renter: order.receiver, mobile: order.mobile || order.phone, address: order.address,
    companyCode: order.companyCode, channel: order.channel, orderNo: order.orderNo,
    extraHtml: `<label class="td-sub" style="display:flex;gap:6px;align-items:center;margin-top:12px"><input type="checkbox" data-undo checked> 이 주문의 재고 출고를 취소해 재고를 되돌림 (대여 장비는 일반 재고에서 나가지 않으므로)</label>`,
    onDone: async (rental, body) => {
      if (body.querySelector('[data-undo]')?.checked) {
        await allowingNegative((neg) => cancelTxn(order.txnId, `대여로 바꿈 (${rental.id})`, { allowNegative: neg, lines: [order.line] }));
        toast('주문의 출고를 취소해 재고를 되돌렸습니다.', 'success');
      }
      onChanged?.();
    },
  });
}

export async function openOrderDetail(order, onChanged) {
  const rmas = (await loadRma()).filter((r) => r.orderId === order.id);
  const cancelled = order.status === '주문취소' || await isLineCancelled(order.txnId, order.line);
  const left = cancelled || order._archived ? 0 : order.qty - (order.returnedQty || 0); // 보관된 주문은 보기만
  const p = state.products.find((x) => x.id === order.productId);
  const m = openModal({
    title: `주문 ${order.orderNo || order.id}`, wide: true,
    body: `${order._archived ? `<div class="notice">${order._archived}년 보관 파일에 옮겨 둔 주문입니다. 내용 확인만 할 수 있습니다.</div>` : ''}<dl class="dl">
        <dt>출고일 · 상호</dt><dd>${escapeHtml(order.bizDate)} · <span class="chip info">${escapeHtml(codeName('COMPANY', order.companyCode))}</span> ${escapeHtml(order.channel)}</dd>
        <dt>제품</dt><dd><strong>${escapeHtml(p?.groupId || order.productId)}</strong> × ${fmtNumber(order.qty)}<div class="td-sub">${escapeHtml(order.productName || p?.name || '')}</div></dd>
        <dt>수령인</dt><dd>${escapeHtml(order.receiver)}${order.buyer && order.buyer !== order.receiver ? ` <span class="td-sub">(주문자 ${escapeHtml(order.buyer)})</span>` : ''}</dd>
        <dt>연락처</dt><dd>${escapeHtml(formatPhone(order.mobile))}${order.phone ? ` · ${escapeHtml(formatPhone(order.phone))}` : ''}</dd>
        <dt>주소</dt><dd>${escapeHtml(order.address)}</dd>
        <dt>배송메시지</dt><dd>${escapeHtml(order.deliveryMemo || '–')}</dd>
        <dt>주문번호</dt><dd>${escapeHtml(order.orderNo)}${order.marketOrderNo ? ` <span class="td-sub">마켓 ${escapeHtml(order.marketOrderNo)}</span>` : ''}</dd>
        <dt>출고 거래</dt><dd><a href="#" data-txn="${escapeHtml(order.txnId)}">${escapeHtml(order.txnId)}</a>${cancelled ? ' <span class="chip mute">출고 취소됨 · 반품·교환 불가</span>' : ''}</dd>
        <dt>반품·교환</dt><dd>${order.returnedQty ? `${fmtNumber(order.returnedQty)}개 접수됨` : '없음'} · 남은 수량 ${fmtNumber(left)}</dd>
      </dl>
      ${rmas.length ? `<h3 class="section-title">이 주문의 반품·교환</h3><div class="table-wrap"><table class="data"><tbody>${rmas.map((r) => `<tr><td class="td-main">${escapeHtml(r.id)}</td><td>${escapeHtml(r.type)}</td><td>${fmtNumber(r.qty)}개</td><td>${escapeHtml(codeName('RETURN_REASON', r.reasonCode))}</td><td><span class="chip ${r.status === '처리완료' ? 'ok' : r.status === '취소' ? 'mute' : 'warn'}">${escapeHtml(r.status)}</span></td></tr>`).join('')}</tbody></table></div>` : ''}`,
    actions: left > 0 ? [
      { label: '닫기' },
      ...(!cancelled && !rmas.length ? [{ label: '이 주문 출고 취소', variant: 'danger', onClick: () => { setTimeout(() => openTxnDetail(order.txnId, onChanged, { preselectLine: order.line }), 0); } }] : []),
      ...(!cancelled && !rmas.length ? [{ label: '대여로 등록', onClick: () => { setTimeout(() => rentFromOrder(order, onChanged), 0); } }] : []),
      { label: '교환 접수', onClick: () => { setTimeout(() => openRmaForm(order, '교환', onChanged), 0); } },
      { label: '반품 접수', variant: 'primary', onClick: () => { setTimeout(() => openRmaForm(order, '반품', onChanged), 0); } },
    ] : [{ label: '닫기' }, ...(rmas.length ? [{ label: '반품/교환 패널로', onClick: () => { setTimeout(() => navigate('#/returns'), 0); } }] : [])],
  });
  m.body.addEventListener('click', (e) => { const a = e.target.closest('[data-txn]'); if (a) { e.preventDefault(); openTxnDetail(a.dataset.txn); } });
}

export function renderOrderSearch(box, { q = null, period = null } = {}) {
  if (q != null) { f.q = q; if (period) f.period = period; }
  box.innerHTML = `
    <div class="card">
      <div class="card-body">
        <input class="input big-search" type="search" name="q" value="${escapeHtml(f.q)}" placeholder="송장의 이름, 연락처(뒷자리 4개도 됨), 주소 일부, 주문번호, 모델코드">
        <div class="toolbar" style="padding:12px 0 0;border:0">
          <select class="input" name="period"><option value="30">최근 30일</option><option value="90">최근 90일</option><option value="180">최근 6개월</option><option value="365">최근 1년</option><option value="custom">직접 지정 (1년 넘은 기록)</option></select>
          <span data-custom style="display:none;gap:6px;align-items:center"><input class="input" type="date" name="from" value="${escapeHtml(f.from || '')}" aria-label="시작일"> ~ <input class="input" type="date" name="to" value="${escapeHtml(f.to || '')}" aria-label="끝일"></span>
          <select class="input" name="company">${codeOptions('COMPANY', f.company, { allLabel: '전체 상호' })}</select>
          <select class="input" name="channel"><option value="">전체 경로·유형</option></select>
          <label class="td-sub" style="display:flex;gap:4px;align-items:center"><input type="checkbox" data-onlydup> 중복 출고 의심만</label>
          <span class="td-sub" data-ocount></span>
        </div>
      </div>
      <div data-list><div class="loading"><div class="spinner"></div>주문 상세를 읽는 중</div></div>
    </div>`;
  box.querySelector('[name=period]').value = f.period;
  box.querySelector('[data-custom]').style.display = f.period === 'custom' ? 'inline-flex' : 'none';
  const list = box.querySelector('[data-list]');
  let rows = []; let page = 1;
  let dupOf = new Map(); let onlyDup = false; // 주문번호 → 취소 안 된 출고 횟수

  async function load() {
    list.innerHTML = '<div class="loading"><div class="spinner"></div>주문 상세를 읽는 중</div>';
    try {
      let from; let to = dateString();
      if (f.period === 'custom') {
        if (!f.from) { list.innerHTML = '<div class="empty"><strong>시작일을 골라 주세요</strong>1년이 넘은 기록은 시작일·끝일을 직접 지정해서 찾습니다. 연도별 보관 파일로 옮긴 기록도 함께 읽습니다.</div>'; return; }
        from = f.from; to = f.to || dateString();
        if (from > to) [from, to] = [to, from];
      } else {
        const d = new Date(); d.setDate(d.getDate() - (Number(f.period) - 1));
        from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      // 같은 주문번호가 두 번 이상 출고됐는지 (출고를 취소한 줄은 빼고 셈)
      const [all, lines] = await Promise.all([searchOrders({ from, to }), ledgerBetween(from, to).catch(() => [])]);
      // 주문경로가 빈 예전 주문은 출고 유형(소매·수리·대여 등)을 경로로 보여 줌
      const typeOf = new Map(lines.map((l) => [`${l.txnId}-${l.line}`, l.type]));
      const short = Object.fromEntries(ROW_OUT_TYPES);
      const fill = (o) => { if (!o.channel) { const t = typeOf.get(`${o.txnId}-${o.line}`); if (t && t !== 'OUT_ONLINE' && short[t]) o.channel = short[t]; } return o; };
      all.forEach(fill);
      rows = (await searchOrders({ from, to, q: f.q, company: f.company })).map(fill).filter((o) => !f.channel || o.channel === f.channel);
      const cancelled = new Set(lines.filter((l) => l.cancelled === 'Y').map((l) => `${l.txnId}-${l.line}`));
      dupOf = new Map();
      all.forEach((o) => { if (!o.orderNo || o.status === '주문취소' || cancelled.has(`${o.txnId}-${o.line}`)) return; const k = `${o.companyCode || ''}|${o.orderNo}`; dupOf.set(k, (dupOf.get(k) || 0) + 1); });
      const sel = box.querySelector('[name=channel]');
      const cur = sel.value;
      const typeNames = ROW_OUT_TYPES.filter(([c]) => c !== 'OUT_ONLINE').map(([, l]) => l);
      const chans = [...new Set([...orderChannels(), ...all.map((o) => o.channel).filter(Boolean)])].filter((c) => !typeNames.includes(c)).sort();
      sel.innerHTML = `<option value="">전체 경로·유형</option><optgroup label="온라인 주문경로">${chans.map((c) => `<option ${c === cur ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}</optgroup><optgroup label="출고 유형">${typeNames.map((c) => `<option ${c === cur ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}</optgroup>`;
      page = 1; draw();
    } catch (e) { list.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
  }
  // 같은 주문번호라도 상호가 다르면 다른 주문 (카페24 주문번호는 쇼핑몰마다 따로 매겨짐)
  const dupN = (o) => (o.orderNo ? dupOf.get(`${o.companyCode || ''}|${o.orderNo}`) || 0 : 0);
  function draw() {
    const dupRows = rows.filter((o) => dupN(o) > 1);
    const shown = onlyDup ? dupRows : rows;
    box.querySelector('[data-ocount]').innerHTML = `${fmtNumber(shown.length)}건${dupRows.length ? ` · <span class="diff-neg">중복 출고 의심 ${fmtNumber(dupRows.length)}줄</span>` : ''}`;
    renderTable(list, {
      rows: shown, page, pageSize: 50, onPage: (n) => { page = n; draw(); },
      rowClass: () => 'clickable',
      empty: f.q ? '<strong>찾는 주문이 없습니다</strong>기간을 늘리거나 이름 일부, 연락처 뒷자리로 찾아보세요.' : '<strong>출고된 주문 상세가 없습니다</strong>일괄 출고(카페24 파일)나 받는 사람 정보를 넣은 출고가 여기에 쌓입니다.',
      columns: [
        { label: '출고일', html: (o) => `<span class="td-sub">${escapeHtml(o.bizDate)}</span>` },
        { label: '상호 · 경로', html: (o) => `<span class="chip info">${escapeHtml(codeName('COMPANY', o.companyCode))}</span><div class="td-sub">${escapeHtml(o.channel)}</div>` },
        { label: '수령인', html: (o) => `<span class="td-main">${escapeHtml(o.receiver)}</span>` },
        { label: '연락처', html: (o) => `<span class="num">${escapeHtml(formatPhone(o.mobile || o.phone))}</span>` },
        { label: '주소', cls: 'col-addr', html: (o) => `<span class="addr-cell" title="${escapeHtml(o.address)}">${escapeHtml(o.address)}</span>` },
        { label: '주문번호', html: (o) => `<span class="td-sub">${escapeHtml(o.orderNo || '–')}</span>${dupN(o) > 1 ? `<div><span class="chip danger" title="같은 주문번호가 ${dupN(o)}번 출고됨 (취소한 출고 제외). 하나를 열어 '이 주문 출고 취소'로 정리하세요.">중복 출고? ${dupN(o)}번</span></div>` : ''}` },
        { label: '제품', html: (o) => `<span class="td-main">${escapeHtml(o.productId ? model(o.productId) : (o.productName || '').slice(0, 24))}</span> <span class="td-sub">× ${fmtNumber(o.qty)}</span>` },
        { label: '상태', html: (o) => statusChip(o) },
        { label: '', align: 'r', html: (o) => `<button class="btn sm" data-open="${escapeHtml(o.id)}">열기</button>` },
      ],
    });
  }
  let timer = null;
  box.querySelector('[name=q]').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => { f.q = e.target.value; load(); }, 250); });
  box.querySelector('.toolbar').addEventListener('change', (e) => {
    if (e.target.matches('[data-onlydup]')) { onlyDup = e.target.checked; page = 1; draw(); return; }
    if (e.target.name in f) {
      f[e.target.name] = e.target.value;
      if (e.target.name === 'period') box.querySelector('[data-custom]').style.display = f.period === 'custom' ? 'inline-flex' : 'none';
      load();
    }
  });
  list.addEventListener('click', (e) => {
    const tr = e.target.closest('tr');
    if (!tr || !tr.closest('tbody')) return;
    const id = tr.querySelector('[data-open]')?.dataset.open;
    const o = rows.find((x) => x.id === id);
    if (o) openOrderDetail(o, () => load());
  });
  box.querySelector('[name=q]').focus();
  load();
}
