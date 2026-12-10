// ④ 입출고관리: 입고, 출고, 주문 일괄출고(제품사전 매칭), 거래 내역·상세·취소
import { state } from '../core/state.js';
import { allowingNegative } from '../components/stockGuard.js';
import { openRentalAssign, looksRental } from '../components/rentalAssign.js';
import { escapeHtml, fmtNumber, dateString, shortDateTime } from '../utils/formatter.js';
import { openModal, toast, confirmDialog } from '../components/modal.js';
import { renderTable } from '../components/table.js';
import { createLineEditor } from '../components/lineEditor.js';
import { warehouseOptions, codeOptions, qtyHtml, productLabel, warehouseLabel, periodRange, PERIOD_OPTIONS } from '../components/formParts.js';
import { postInOut, cancelTxn, ledgerBetween, groupByTxn, findTxn, shippedOrderKeys, IN_TYPES, OUT_TYPES, ROW_OUT_TYPES, shippedMatch, linkedTaskOf } from '../services/transactionService.js';
import { readTableFile, findHeaderRow } from '../utils/fileReader.js';
import { parseItemLine } from '../utils/lineParser.js';
import { formatPhone } from '../utils/formatter.js';
import { postOutWithOrders, recordOrdersOnly, ordersOfTxn, searchOrders } from '../services/orderService.js';
import { renderOrderSearch } from './orderSearch.js';
import { resolve, resolveOrder, rememberChoices, refreshCatalog, relinkNames } from '../services/dictionaryService.js';
import { quickCreateProducts, updateProduct } from '../services/productService.js';
import { inferProduct } from '../utils/productInference.js';
import { codeName } from '../services/dbService.js';
import { uuid } from '../utils/idGenerator.js';
import { setActiveMenu } from '../components/sidebar.js';
import { setHeaderTitle } from '../components/header.js';
import { toCsv, downloadText } from '../utils/exporter.js';

// 자주 쓰는 순서: 매일 하는 주문 파일 출고가 맨 앞
const TAB_INFO = {
  orders: ['주문 파일 출고', '카페24 주문 파일을 올리면 제품을 찾고, 이미 출고된 주문은 걸러서 한 번에 출고합니다.'],
  out: ['직접 출고', '바코드 스캔이나 모델코드로 품목을 넣고 출고합니다. 소매·수리·교환 등 주문 파일 없는 출고용입니다.'],
  in: ['직접 입고', '바코드 스캔이나 모델코드로 품목을 넣고 입고합니다.'],
  bulkin: ['파일 입고', '입고 명세(엑셀·CSV)나 "모델코드 수량" 목록을 붙여 넣어 한 번에 입고합니다.'],
  detail: ['주문 조회 · 반품 접수', '받는 사람 이름·연락처·주소·주문번호로 출고한 주문을 찾고, 반품·교환을 접수합니다.'],
  history: ['입출고 내역', '날짜·제품별로 무엇이 들어오고 나갔는지 보고, 잘못 처리한 거래를 취소합니다.'],
};
let current = 'orders';

// ---------- 거래 상세 · 취소 (다른 화면에서도 사용) ----------
/** 창고 이동: 품목마다 한 줄 — 출발 창고(이동 후 재고) → 도착 창고(이동 후 재고) */
function transferTable(lines) {
  const outs = lines.filter((l) => l.type === 'TRF_OUT');
  const inOf = (o) => lines.find((l) => l.type === 'TRF_IN' && l.productId === o.productId && l.warehouseId === o.counterWarehouseId && l.line > o.line);
  return `<div class="table-wrap"><table class="data"><thead><tr><th>제품</th><th class="r">이동 수량</th><th>출발 창고 → 이동 후 재고</th><th>도착 창고 → 이동 후 재고</th></tr></thead><tbody>
    ${outs.map((o) => { const i = inOf(o); const p = state.products.find((x) => x.id === o.productId); const off = o.cancelled === 'Y';
    return `<tr class="${off ? 'cancelled' : ''}"><td><span class="td-main">${escapeHtml(p?.groupId || o.productId)}</span><div class="td-sub">${escapeHtml((p?.name || '').slice(0, 30))}${off ? ' · 취소됨' : ''}</div></td>
      <td class="r"><strong class="num">${fmtNumber(-o.qty)}</strong></td>
      <td>${escapeHtml(warehouseLabel(o.warehouseId))} <span class="td-sub">→</span> <span class="num ${o.after < 0 ? 'diff-neg' : ''}">${fmtNumber(o.after)}</span> <span class="td-sub">(${fmtNumber(o.after - o.qty)}에서 ${fmtNumber(o.qty)})</span></td>
      <td>${escapeHtml(warehouseLabel(o.counterWarehouseId))} <span class="td-sub">→</span> <span class="num">${i ? fmtNumber(i.after) : '–'}</span>${i ? ` <span class="td-sub">(${fmtNumber(i.after - i.qty)}에서 +${fmtNumber(i.qty)})</span>` : ''}</td></tr>`; }).join('')}
  </tbody></table></div>`;
}

export async function openTxnDetail(txnId, onChanged, { preselectLine = null } = {}) {
  const lines = await findTxn(txnId);
  if (!lines.length) { toast('거래를 찾을 수 없습니다.', 'error'); return; }
  const h = lines[0];
  const orders = h.kind === 'OUT' ? await ordersOfTxn(txnId).catch(() => []) : [];
  const orderOf = (l) => orders.find((o) => o.line === l.line);
  const refCount = new Set(lines.map((l) => l.refNo).filter(Boolean)).size;
  const active = lines.filter((l) => l.cancelled !== 'Y');
  const cancelledN = lines.length - active.length;
  const assetReturn = active.length > 0 && lines.every((l) => l.type === 'CNV_FROM_ASSET' && l.assetId); // 자산 복귀 → 자산 다시 보유로
  const assetConvert = active.length > 0 && lines.every((l) => l.type === 'CNV_TO_ASSET' && l.assetId); // 자산 전환 → 자산 등록 취소
  const linkedTask = linkedTaskOf(active);
  const cancellable = !linkedTask && h.kind !== 'CXL' && active.length > 0 && (assetReturn || assetConvert || !lines.some((l) => l.assetId || l.adjustmentId));
  const byLine = h.kind !== 'TRF' && lines.length > 1; // 줄 골라 취소 (창고 이동은 통째로만)
  const cancelIds = [...new Set(lines.map((l) => l.cancelTxnId).filter(Boolean))];
  const m = openModal({
    title: `거래 ${txnId}`,
    wide: true,
    body: `
      ${cancelledN ? `<div class="notice warn">${cancelledN === lines.length ? '취소된 거래입니다.' : `${lines.length}줄 중 ${cancelledN}줄이 취소됐습니다.`} 취소 거래: ${cancelIds.map((c) => `<a href="#" data-txn="${escapeHtml(c)}">${escapeHtml(c)}</a>`).join(', ')}</div>` : ''}
      ${h.originTxnId ? `<div class="notice">${escapeHtml(h.originTxnId)} 거래를 취소한 역거래입니다.</div>` : ''}
      ${linkedTask ? `<div class="notice warn">이 거래는 ${escapeHtml(linkedTask.label)} <b>${escapeHtml(linkedTask.id)}</b>과(와) 연결돼 있습니다. 잘못 처리했다면 여기서 취소하지 말고, 물건 카드의 <b>되돌리기</b>로 취소하세요 (재고와 ${escapeHtml(linkedTask.label)} 기록이 함께 되돌아갑니다). <a href="#/units?id=${escapeHtml(linkedTask.id)}" data-unitlink>${escapeHtml(linkedTask.id)} 물건 카드 열기</a></div>` : ''}
      <dl class="dl">
        <dt>유형</dt><dd>${escapeHtml(codeName('TXN_TYPE', h.type))}</dd>
        <dt>상호</dt><dd>${escapeHtml(h.companyCode ? codeName('COMPANY', h.companyCode) : '–')}</dd>
        <dt>업무번호</dt><dd>${escapeHtml([...new Set(lines.map((l) => l.taskNo).filter(Boolean))].join(', ') || '–')}</dd>
        <dt>업무일자</dt><dd>${escapeHtml(h.bizDate)}</dd>
        <dt>등록</dt><dd>${escapeHtml(h.createdAt)} · ${escapeHtml(h.createdBy)}</dd>
        <dt>참조번호</dt><dd>${escapeHtml(h.refNo || '–')}</dd>
        <dt>거래처</dt><dd>${escapeHtml(h.partner || '–')}</dd>
        <dt>메모</dt><dd>${escapeHtml(h.memo || '–')}</dd>
      </dl>
      <h3 class="section-title">품목 ${lines.length}줄${refCount > 1 ? ` · 주문 ${refCount}건` : ''}${orders.length ? ` · 받는 사람 ${new Set(orders.map((o) => `${o.receiver}|${o.address}`)).size}명` : ''}</h3>
      ${cancellable && byLine ? '<div class="toolbar" style="padding:0 0 8px;border:0"><input class="input" data-find placeholder="받는 사람·주문번호·모델로 줄 찾기" style="max-width:280px"><button class="btn sm" type="button" data-pickall title="보이는 줄(찾기 조건) 모두">모두 선택</button><button class="btn sm" type="button" data-picknone>모두 해제</button><span class="td-sub" data-picked>취소할 줄을 고르세요 (고르지 않으면 남은 줄 전체)</span></div>' : ''}
      ${h.kind === 'TRF' ? transferTable(lines) : ''}
      <div class="table-wrap" ${h.kind === 'TRF' ? 'hidden' : ''}><table class="data"><thead><tr>${cancellable && byLine ? '<th></th>' : ''}<th>#</th><th>제품</th><th>창고</th><th class="r">수량</th><th class="r">처리 후 재고</th><th>주문번호 · 경로</th>${orders.length ? '<th>받는 사람</th>' : ''}</tr></thead><tbody>
        ${lines.map((l) => { const o = orderOf(l); const p = state.products.find((x) => x.id === l.productId); const off = l.cancelled === 'Y'; return `<tr class="${off ? 'cancelled' : ''}" data-line="${l.line}" data-text="${escapeHtml([p?.groupId, l.refNo, o?.receiver, o?.mobile].join(' ').toLowerCase())}">${cancellable && byLine ? `<td>${off ? '' : `<input type="checkbox" data-pick="${l.line}" ${preselectLine === l.line ? 'checked' : ''} aria-label="${l.line}번 줄 고르기">`}</td>` : ''}<td>${l.line}</td><td><span class="td-main">${escapeHtml(p?.groupId || l.productId)}</span><div class="td-sub">${escapeHtml(codeName('TXN_TYPE', l.type))}${off ? ' · 취소됨' : ''}</div></td><td>${escapeHtml(warehouseLabel(l.warehouseId))}</td><td class="r">${qtyHtml(l.qty)}</td><td class="r num">${fmtNumber(l.after)}</td><td class="td-sub">${escapeHtml(l.refNo || '')}${l.partner ? `<div>${escapeHtml(l.partner)}</div>` : ''}</td>${orders.length ? `<td>${o ? `${escapeHtml(o.receiver)}<div class="td-sub">${escapeHtml(formatPhone(o.mobile || o.phone))}</div>${off ? '' : `<button type="button" class="btn xs" data-rentorder="${l.line}" title="이 주문을 대여로 등록">대여로</button>`}` : ''}</td>` : ''}</tr>`; }).join('')}
      </tbody></table></div>
      ${cancellable ? `<h3 class="section-title">취소</h3><p class="td-sub">원거래는 그대로 두고, 수량을 되돌리는 취소 거래를 새로 만듭니다.${assetReturn ? ' 자산은 원래 상태(중고·리퍼 등)로 다시 "보유"가 됩니다.' : ''}${assetConvert ? ' 자산 등록도 함께 취소됩니다 (보유 중이고 전환한 창고에 있는 자산만).' : ''}${byLine ? ' 손님 한 명의 주문만 취소하려면 그 줄만 고르세요.' : ''}</p>
        <label class="field" data-field="reason"><span>취소 사유</span><input class="input" name="reason" maxlength="200" placeholder="예: 고객 주문 취소, 수량 오입력"></label>` : ''}`,
    actions: cancellable ? [
      { label: '닫기' },
      {
        label: byLine ? '취소하기' : '거래 취소', variant: 'danger', submit: true,
        async onClick({ body }) {
          const reason = body.querySelector('[name=reason]').value.trim();
          if (assetReturn) {
            const A = await import('../services/assetService.js');
            await A.loadAssets(true);
            const ids = [...new Set(active.map((l) => l.assetId))];
            for (const id of ids) {
              const a = state.assets.find((x) => x.id === id);
              if (!a) throw new Error(`자산 ${id}을(를) 찾지 못했습니다.`);
              await allowingNegative((neg) => A.undoReturn(a, reason, { allowNegative: neg }));
            }
            toast(`복귀를 취소했습니다. 자산 ${ids.join(', ')}은(는) 다시 보유 중입니다.`, 'success');
            onChanged?.();
            return true;
          }
          const picked = [...body.querySelectorAll('[data-pick]:checked')].map((c) => Number(c.dataset.pick));
          if (assetConvert) {
            const A = await import('../services/assetService.js');
            await A.loadAssets(true);
            const ids = [...new Set(active.filter((l) => !picked.length || picked.includes(l.line)).map((l) => l.assetId))];
            if (ids.length > 1 && !(await confirmDialog(`자산 ${ids.length}개의 등록을 모두 취소할까요?`, { confirmLabel: '전체 취소', danger: true }))) return false;
            for (const id of ids) {
              const a = state.assets.find((x) => x.id === id);
              if (!a) throw new Error(`자산 ${id}을(를) 찾지 못했습니다.`);
              await A.cancelRegistration(a, reason);
            }
            toast(`자산 ${ids.join(', ')} 등록을 취소하고 일반재고에 다시 더했습니다.`, 'success');
            onChanged?.();
            return true;
          }
          const only = byLine && picked.length ? picked : null;
          if (!only && active.length > 1 && !(await confirmDialog(`남은 ${active.length}줄을 모두 취소할까요? 한 손님 주문만 취소하려면 그 줄을 고르세요.`, { confirmLabel: '전체 취소', danger: true }))) return false;
          const res = await allowingNegative((neg) => cancelTxn(txnId, reason, { allowNegative: neg, lines: only }));
          toast(`${only ? `${only.length}줄을 ` : ''}취소했습니다. 취소 거래 ${res.txnId}`, 'success');
          onChanged?.();
          return true;
        },
      },
    ] : [{ label: '닫기' }],
  });
  const upd = () => { const n = m.body.querySelectorAll('[data-pick]:checked').length; const el = m.body.querySelector('[data-picked]'); if (el) el.textContent = n ? `${n}줄 골랐습니다` : '취소할 줄을 고르세요 (고르지 않으면 남은 줄 전체)'; };
  m.body.addEventListener('change', (e) => { if (e.target.matches('[data-pick]')) upd(); });
  m.body.addEventListener('click', (e) => {
    if (e.target.closest('[data-unitlink]')) m.close();
    const all = e.target.closest('[data-pickall]'); const none = e.target.closest('[data-picknone]');
    if (all || none) {
      m.body.querySelectorAll('tbody tr[data-line]').forEach((tr) => { const c = tr.querySelector('[data-pick]'); if (c && !c.disabled && (none || !tr.hidden)) c.checked = !!all; });
      upd();
    }
  });
  m.body.querySelector('[data-find]')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    m.body.querySelectorAll('tbody tr[data-line]').forEach((tr) => { tr.hidden = !!q && !tr.dataset.text.includes(q); });
  });
  m.body.addEventListener('click', (e) => {
    const a = e.target.closest('[data-txn]'); if (a) { e.preventDefault(); openTxnDetail(a.dataset.txn); return; }
    const ro = e.target.closest('[data-rentorder]');
    if (ro) { const o = orderOf({ line: Number(ro.dataset.rentorder) }); if (o) { m.close(); setTimeout(() => import('./orderSearch.js').then((mod) => mod.rentFromOrder(o, onChanged)), 0); } }
  });
  upd();
  if (preselectLine) m.body.querySelector(`tr[data-line="${preselectLine}"]`)?.scrollIntoView?.({ block: 'center' });
  return m;
}

// ---------- 거래 내역 (이동 화면에서도 사용) ----------
const KIND_FILTER = [['', '전체 구분'], ['IN', '입고'], ['OUT', '출고'], ['TRF', '창고 이동'], ['ADJ', '재고조정'], ['CNV', '자산 전환·복귀'], ['CXL', '취소 거래']];

// ---------- 일자·제품별 합계 ----------
let historyView = 'daily'; // 거래 내역 기본 보기 (같은 날 같은 제품을 한 줄로)
const effective = (l) => l.cancelled !== 'Y' && l.kind !== 'CXL';
/** 출고 경로: 주문경로가 없으면 출고 유형 이름 (소매·수리·대여 등) */
const OUT_TYPE_SHORT = Object.fromEntries(ROW_OUT_TYPES);
const channelOf = (l) => l.partner || (l.type && l.type !== 'OUT_ONLINE' && OUT_TYPE_SHORT[l.type]) || '(경로 없음)';

/** 원장 줄 → 날짜·제품별 합계 줄 (취소된 거래와 취소 거래는 뺌) */
export function aggregateDaily(lines) {
  const map = new Map();
  lines.filter(effective).forEach((l) => {
    const k = `${l.bizDate}|${l.productId}`;
    if (!map.has(k)) map.set(k, { date: l.bizDate, productId: l.productId, outQty: 0, outLines: 0, inQty: 0, otherNet: 0, moves: new Map(), byCompany: new Map(), byChannel: new Map(), lines: [] });
    const r = map.get(k);
    r.lines.push(l);
    if (l.kind === 'OUT') {
      r.outQty -= l.qty; r.outLines += 1;
      r.byCompany.set(l.companyCode || '', (r.byCompany.get(l.companyCode || '') || 0) - l.qty);
      r.byChannel.set(channelOf(l), (r.byChannel.get(channelOf(l)) || 0) - l.qty);
    } else if (l.kind === 'IN') r.inQty += l.qty;
    else if (l.kind === 'TRF') {
      // 창고 이동은 출발 줄만 세서 "출발 → 도착 수량"으로 (출발 −, 도착 + 를 더하면 0이 되어 헷갈리므로)
      if (l.type === 'TRF_OUT') { const route = `${warehouseLabel(l.warehouseId)} → ${warehouseLabel(l.counterWarehouseId)}`; r.moves.set(route, (r.moves.get(route) || 0) - l.qty); }
    } else r.otherNet += l.qty;
  });
  const rows = [...map.values()].sort((a, b) => b.date.localeCompare(a.date) || b.outQty - a.outQty || b.inQty - a.inQty);
  const dayOut = new Map(); rows.forEach((r) => dayOut.set(r.date, (dayOut.get(r.date) || 0) + r.outQty));
  rows.forEach((r, i) => { r.firstOfDay = i === 0 || rows[i - 1].date !== r.date; r.dayOut = dayOut.get(r.date); });
  return rows;
}
const movesHtml = (m) => [...m.entries()].map(([route, q]) => `<span class="move-chip">${escapeHtml(route)} <strong>${fmtNumber(q)}</strong></span>`).join('');
const mapText = (m, nameOf = (k) => k) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${nameOf(k)} ${fmtNumber(v)}`).join(' · ');

/** 그날 그 제품이 누구에게 몇 개씩 나갔는지 */
export async function openDayProduct(row) {
  const p = state.products.find((x) => x.id === row.productId);
  const m = openModal({ title: `${row.date} · ${p?.groupId || row.productId}`, wide: true, body: '<div class="loading"><div class="spinner"></div></div>', actions: [{ label: '닫기' }] });
  const orders = (await searchOrders({ from: row.date, to: row.date }).catch(() => [])).filter((o) => o.productId === row.productId);
  const orderOf = (l) => orders.find((o) => o.txnId === l.txnId && o.line === l.line);
  const lines = row.lines.filter((l) => l.type !== 'TRF_IN').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.line - b.line);
  m.body.innerHTML = `<div class="kpis">
      <div class="card kpi"><div class="label">출고</div><div class="value num">${fmtNumber(row.outQty)}</div><div class="sub">주문 ${fmtNumber(row.outLines)}건</div></div>
      ${row.inQty ? `<div class="card kpi"><div class="label">입고</div><div class="value num">${fmtNumber(row.inQty)}</div></div>` : ''}
      ${row.moves.size ? `<div class="card kpi"><div class="label">창고 이동</div><div class="value num">${fmtNumber([...row.moves.values()].reduce((a, b) => a + b, 0))}</div><div class="sub">${escapeHtml([...row.moves.entries()].map(([k, v]) => `${k} ${v}`).join(' · '))}</div></div>` : ''}
      ${row.otherNet ? `<div class="card kpi"><div class="label">조정·자산 등</div><div class="value num">${row.otherNet > 0 ? '+' : ''}${fmtNumber(row.otherNet)}</div></div>` : ''}
    </div>
    ${row.outQty ? `<p class="td-sub" style="margin-top:0">상호별: ${escapeHtml(mapText(row.byCompany, (k) => (k ? codeName('COMPANY', k) : '상호 없음')))} &nbsp;|&nbsp; 주문경로별: ${escapeHtml(mapText(row.byChannel))}</p>` : ''}
    <div class="table-wrap"><table class="data"><thead><tr><th>시각</th><th>유형</th><th>상호 · 경로</th><th>주문번호</th><th class="r">수량</th><th>받는 사람</th><th>거래</th></tr></thead><tbody>
    ${lines.map((l) => { const o = orderOf(l); return `<tr><td class="td-sub">${escapeHtml(l.createdAt.slice(11, 16))}</td><td>${l.type === 'TRF_OUT' ? `창고 이동<div class="td-sub">${escapeHtml(warehouseLabel(l.warehouseId))} → ${escapeHtml(warehouseLabel(l.counterWarehouseId))}</div>` : escapeHtml(codeName('TXN_TYPE', l.type))}</td>
      <td>${l.companyCode ? `<span class="chip info">${escapeHtml(codeName('COMPANY', l.companyCode))}</span>` : ''}<div class="td-sub">${escapeHtml(l.kind === 'OUT' ? channelOf(l) : (l.partner || ''))}</div></td>
      <td class="td-sub">${escapeHtml(l.refNo || '')}</td><td class="r">${l.type === 'TRF_OUT' ? `<span class="num">${fmtNumber(-l.qty)}</span>` : qtyHtml(l.qty)}</td>
      <td>${o ? `${escapeHtml(o.receiver)}<div class="td-sub">${escapeHtml(formatPhone(o.mobile || o.phone))}</div>` : ''}</td>
      <td><a href="#" data-txn="${escapeHtml(l.txnId)}" class="td-sub">${escapeHtml(l.txnId)}</a></td></tr>`; }).join('')}
    </tbody></table></div>`;
  m.body.addEventListener('click', (e) => { const a = e.target.closest('[data-txn]'); if (a) { e.preventDefault(); openTxnDetail(a.dataset.txn); } });
}

export function renderTxnHistory(box, { kinds = null, title = '거래 내역' } = {}) {
  const f = { period: '7', from: '', to: '', kind: kinds ? kinds[0] : '', wh: '', q: '', company: '', otype: '' };
  let view = kinds ? 'txn' : historyView;
  [f.from, f.to] = periodRange(f.period);
  let page = 1;
  box.innerHTML = `
    <div class="card">
      <div class="card-head"><h3>${escapeHtml(title)}</h3>${kinds ? '' : `<div class="tabs" style="border:0;padding:0;margin-left:12px"><button data-view="daily">일자·제품별 합계</button><button data-view="txn">거래별</button></div>`}<span class="spacer"></span><span class="td-sub" data-sum></span><button class="btn sm" data-csv>엑셀 다운로드</button></div>
      <div class="toolbar">
        <select class="input" name="period">${PERIOD_OPTIONS.map(([k, l]) => `<option value="${k}" ${k === f.period ? 'selected' : ''}>${l}</option>`).join('')}<option value="custom">직접 지정</option></select>
        <input class="input" type="date" name="from" value="${f.from}" aria-label="시작일" style="width:auto">
        <input class="input" type="date" name="to" value="${f.to}" aria-label="종료일" style="width:auto">
        ${kinds ? '' : `<select class="input" name="kind">${KIND_FILTER.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>`}
        <select class="input" name="wh">${warehouseOptions('', { all: true, includeInactive: true })}</select>
        ${kinds ? '' : `<select class="input" name="company">${codeOptions('COMPANY', '', { allLabel: '전체 상호' })}</select>`}
        ${kinds ? '' : `<select class="input" name="otype" aria-label="출고 유형" style="width:auto"><option value="">전체 출고 유형</option>${ROW_OUT_TYPES.map(([c, l]) => `<option value="${c}">${l}</option>`).join('')}</select>`}
        <input class="input grow" type="search" name="q" placeholder="거래ID, 모델코드, 주문번호, 주문경로, 업무번호">
      </div>
      <div data-list><div class="loading"><div class="spinner"></div>거래기록을 읽는 중</div></div>
    </div>`;
  const list = box.querySelector('[data-list]');
  let txns = [];
  let allLines = [];

  async function load() {
    list.innerHTML = '<div class="loading"><div class="spinner"></div>거래기록을 읽는 중</div>';
    try {
      const lines = await ledgerBetween(f.from, f.to);
      allLines = lines;
      txns = groupByTxn(lines);
      draw();
    } catch (e) { list.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
  }
  function filtered() {
    const q = f.q.trim().toLowerCase();
    return txns.filter((t) => (!f.kind ? (!kinds || kinds.includes(t.kind)) : t.kind === f.kind)
      && (!f.wh || t.lines.some((l) => l.warehouseId === f.wh))
      && (!f.company || t.lines.some((l) => l.companyCode === f.company))
      && (!f.otype || t.lines.some((l) => l.type === f.otype))
      && (!q || t.txnId.toLowerCase().includes(q) || String(t.refNo).toLowerCase().includes(q)
        || t.lines.some((l) => { const p = state.products.find((x) => x.id === l.productId); return String(l.refNo).toLowerCase().includes(q) || String(l.taskNo || '').toLowerCase().includes(q) || channelOf(l).toLowerCase().includes(q) || (p && [p.name, p.groupId, p.barcode].some((v) => String(v).toLowerCase().includes(q))); })));
  }
  function dailyRows() {
    const q = f.q.trim().toLowerCase();
    const lines = allLines.filter((l) => (!f.kind || l.kind === f.kind) && (!f.wh || l.warehouseId === f.wh) && (!f.company || l.companyCode === f.company) && (!f.otype || l.type === f.otype)
      && (!q || (() => { const p = state.products.find((x) => x.id === l.productId); return [p?.name, p?.groupId, p?.barcode, channelOf(l), l.refNo].some((v) => String(v || '').toLowerCase().includes(q)); })()));
    return aggregateDaily(lines);
  }
  function drawDaily() {
    const rows = dailyRows();
    const totalOut = rows.reduce((a, r) => a + r.outQty, 0);
    box.querySelector('[data-sum]').textContent = `기간 출고 ${fmtNumber(totalOut)}개 · 제품 ${fmtNumber(new Set(rows.filter((r) => r.outQty).map((r) => r.productId)).size)}종`;
    renderTable(list, {
      rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: (r) => `clickable${r.firstOfDay ? ' day-first' : ''}`,
      empty: '<strong>이 기간에 거래가 없습니다</strong>기간이나 조건을 바꿔 보세요.',
      columns: [
        { label: '날짜', html: (r) => (r.firstOfDay ? `<strong>${escapeHtml(r.date.slice(5).replace('-', '/'))}</strong><div class="td-sub">그날 출고 ${fmtNumber(r.dayOut)}</div>` : '') },
        { label: '제품', html: (r) => { const p = state.products.find((x) => x.id === r.productId); return `<span class="td-main">${escapeHtml(p?.groupId || r.productId)}</span><div class="td-sub">${escapeHtml((p?.name || '').slice(0, 26))}</div>`; } },
        { label: '출고', align: 'r', html: (r) => (r.outQty ? `<strong class="num" style="font-size:16px">${fmtNumber(r.outQty)}</strong><div class="td-sub">주문 ${fmtNumber(r.outLines)}건</div>` : '<span class="td-sub">–</span>') },
        { label: '상호별', html: (r) => [...r.byCompany.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="chip info">${escapeHtml(k ? codeName('COMPANY', k) : '상호 없음')} ${fmtNumber(v)}</span>`).join('') },
        { label: '경로·유형별', html: (r) => `<span class="td-sub" style="white-space:normal">${escapeHtml(mapText(r.byChannel))}</span>` },
        { label: '입고', align: 'r', html: (r) => (r.inQty ? `<span class="num qty-plus">+${fmtNumber(r.inQty)}</span>` : '') },
        { label: '창고 이동', html: (r) => movesHtml(r.moves) },
        { label: '조정 등', align: 'r', html: (r) => (r.otherNet ? qtyHtml(r.otherNet) : '') },
      ],
    });
  }
  function draw() {
    box.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
    if (view === 'daily') { drawDaily(); return; }
    box.querySelector('[data-sum]').textContent = '';
    renderTable(list, {
      rows: filtered(), page, pageSize: 50, onPage: (n) => { page = n; draw(); },
      rowClass: (t) => (t.cancelled === 'Y' ? 'cancelled' : ''),
      empty: '<strong>이 기간에 거래가 없습니다</strong>기간이나 조건을 바꿔 보세요.',
      columns: [
        { label: '거래ID', html: (t) => `<span class="num">${escapeHtml(t.txnId)}</span>` },
        { label: '업무일자', html: (t) => escapeHtml(t.bizDate) },
        { label: '유형', html: (t) => escapeHtml(t.kind === 'TRF' ? '창고 이동' : codeName('TXN_TYPE', t.type)) },
        { label: '상호', html: (t) => (t.companyCode ? `<span class="chip info">${escapeHtml(codeName('COMPANY', t.companyCode))}</span>` : '') },
        { label: '품목', html: (t) => { const ps = [...new Set(t.lines.map((l) => l.productId))]; const p = state.products.find((x) => x.id === ps[0]); return `${escapeHtml(p?.groupId || productLabel(ps[0]))}${ps.length > 1 ? ` <span class="td-sub">외 ${ps.length - 1}</span>` : ''}`; } },
        { label: '경로·업무', html: (t) => { const ps = [...new Set(t.lines.map((l) => l.partner).filter(Boolean))]; const tn = [...new Set(t.lines.map((l) => l.taskNo).filter(Boolean))]; return `<span class="td-sub">${escapeHtml(ps.slice(0, 2).join(', '))}${ps.length > 2 ? ' 외' : ''}${tn.length ? ` ${escapeHtml(tn[0])}` : ''}</span>`; } },
        { label: '창고', html: (t) => escapeHtml(t.kind === 'TRF' ? `${warehouseLabel(t.lines.find((l) => l.qty < 0)?.warehouseId)} → ${warehouseLabel(t.lines.find((l) => l.qty > 0)?.warehouseId)}` : [...new Set(t.lines.map((l) => warehouseLabel(l.warehouseId)))].join(', ')) },
        { label: '수량', align: 'r', html: (t) => { if (t.kind === 'TRF') return `<span class="num">${fmtNumber(t.lines.filter((l) => l.qty > 0).reduce((a, l) => a + l.qty, 0))}</span>`; const n = new Set(t.lines.map((l) => l.refNo).filter(Boolean)).size; return `${qtyHtml(t.lines.reduce((a, l) => a + l.qty, 0))}${n > 1 ? `<div class="td-sub">주문 ${fmtNumber(n)}건</div>` : n === 1 && t.lines.length === 1 ? '<div class="td-sub">주문 1건</div>' : ''}`; } },
        { label: '참조·주문번호', html: (t) => { const refs = [...new Set(t.lines.map((l) => l.refNo).filter(Boolean))]; return `<span class="td-sub">${escapeHtml(refs[0] || '')}${refs.length > 1 ? ` 외 ${refs.length - 1}` : ''}</span>`; } },
        { label: '상태', html: (t) => (t.cancelled === 'Y' ? '<span class="chip mute">취소됨</span>' : t.cancelled === 'P' ? `<span class="chip warn">일부 취소 ${t.lines.filter((l) => l.cancelled === 'Y').length}줄</span>` : t.kind === 'CXL' ? '<span class="chip warn">취소 거래</span>' : '<span class="chip ok">정상</span>') },
        { label: '', align: 'r', html: (t) => `<button class="btn sm" data-txn="${escapeHtml(t.txnId)}">상세</button>` },
      ],
    });
  }
  box.querySelector('.toolbar').addEventListener('change', (e) => {
    const { name, value } = e.target;
    if (name === 'period' && value !== 'custom') {
      f.period = value; [f.from, f.to] = periodRange(value);
      box.querySelector('[name=from]').value = f.from; box.querySelector('[name=to]').value = f.to;
      page = 1; load();
    } else if (name === 'from' || name === 'to') {
      f[name] = value; box.querySelector('[name=period]').value = 'custom'; page = 1; if (f.from && f.to) load();
    } else if (name in f) { f[name] = value; page = 1; draw(); }
  });
  box.querySelector('[name=q]').addEventListener('input', (e) => { f.q = e.target.value; page = 1; draw(); });
  box.addEventListener('click', (e) => {
    const vb = e.target.closest('[data-view]');
    if (vb) { view = vb.dataset.view; historyView = view; page = 1; draw(); return; }
    if (view === 'daily' && !e.target.closest('[data-csv]')) {
      const tr = e.target.closest('tbody tr');
      if (tr && tr.closest('[data-list]')) { const idx = [...tr.parentNode.children].indexOf(tr) + (page - 1) * 50; const row = dailyRows()[idx]; if (row) openDayProduct(row); }
      return;
    }
    const b = e.target.closest('[data-txn]');
    if (b) openTxnDetail(b.dataset.txn, load);
    if (e.target.closest('[data-csv]') && view === 'daily') {
      downloadText(`일자별_제품별_입출고_${f.from}_${f.to}.csv`, toCsv([
        { label: '날짜', value: (r) => r.date }, { label: '모델코드', value: (r) => state.products.find((p) => p.id === r.productId)?.groupId || '' },
        { label: '제품명', value: (r) => productLabel(r.productId) }, { label: '출고수량', value: (r) => r.outQty }, { label: '출고주문건수', value: (r) => r.outLines },
        { label: '상호별출고', value: (r) => mapText(r.byCompany, (k) => (k ? codeName('COMPANY', k) : '상호 없음')) }, { label: '주문경로별출고', value: (r) => mapText(r.byChannel) },
        { label: '입고수량', value: (r) => r.inQty }, { label: '창고이동', value: (r) => [...r.moves.entries()].map(([k, v]) => `${k} ${v}`).join(' / ') }, { label: '조정등', value: (r) => r.otherNet },
      ], dailyRows()));
      return;
    }
    if (e.target.closest('[data-csv]')) {
      const rows = filtered().flatMap((t) => t.lines);
      downloadText(`거래내역_${f.from}_${f.to}.csv`, toCsv([
        { label: '거래ID', value: (l) => l.txnId }, { label: '라인', value: (l) => l.line }, { label: '업무일자', value: (l) => l.bizDate },
        { label: '등록일시', value: (l) => l.createdAt }, { label: '유형', value: (l) => codeName('TXN_TYPE', l.type) },
        { label: '제품ID', value: (l) => l.productId }, { label: '모델코드', value: (l) => state.products.find((p) => p.id === l.productId)?.groupId || '' },
        { label: '제품명', value: (l) => productLabel(l.productId) }, { label: '창고', value: (l) => warehouseLabel(l.warehouseId) },
        { label: '수량', value: (l) => l.qty }, { label: '처리후재고', value: (l) => l.after }, { label: '참조번호', value: (l) => l.refNo },
        { label: '상호', value: (l) => (l.companyCode ? codeName('COMPANY', l.companyCode) : '') }, { label: '업무번호', value: (l) => l.taskNo || '' },
        { label: '거래처', value: (l) => l.partner }, { label: '메모', value: (l) => l.memo }, { label: '취소여부', value: (l) => l.cancelled }, { label: '등록자', value: (l) => l.createdBy },
      ], rows));
    }
  });
  load();
  return { reload: load };
}

// ---------- 입고 / 출고 ----------
function renderEntry(box, isIn) {
  const types = isIn ? IN_TYPES : OUT_TYPES;
  box.innerHTML = `
    <div class="card">
      <div class="card-body">
        <div class="form-row">
          <label class="field"><span>${isIn ? '입고' : '출고'} 유형</span><select class="input" name="type">${codeOptions('TXN_TYPE', types[0], { only: types })}</select></label>
          <label class="field"><span>창고</span><select class="input" name="wh">${warehouseOptions()}</select></label>
          <label class="field"><span>상호${isIn ? ' (선택)' : ' <em>*</em>'}</span><select class="input" name="company">${codeOptions('COMPANY', state.lastCompany || '', { allLabel: isIn ? '(선택 안 함)' : '상호 선택' })}</select></label>
          <label class="field"><span>업무일자</span><input class="input" type="date" name="bizDate" value="${dateString()}"></label>
          <label class="field"><span>참조번호</span><input class="input" name="refNo" maxlength="60" placeholder="${isIn ? '발주번호' : '주문번호'}"></label>
          <label class="field"><span>거래처</span><input class="input" name="partner" maxlength="60" placeholder="${isIn ? '공급처' : '쿠팡, 스마트스토어 등'}"></label>
          <label class="field"><span>메모</span><input class="input" name="memo" maxlength="200"></label>
        </div>
        <div data-lines></div>
      </div>
      <div class="actions-bar"><span class="td-sub">한 번에 여러 품목을 한 거래로 처리합니다. 재고가 모자라면 확인을 받은 뒤 마이너스 재고로 처리합니다.</span><span class="spacer"></span>
        <button class="btn" data-clear>비우기</button><button class="btn primary" data-post>${isIn ? '입고 처리' : '출고 처리'}</button></div>
    </div>`;
  const get = (n) => box.querySelector(`[name=${n}]`);
  const editor = createLineEditor({ getWarehouseId: () => get('wh').value, stockLabel: '창고 재고' });
  if (!isIn) {
    const more = document.createElement('details');
    more.className = 'receiver-box';
    more.innerHTML = `<summary>받는 사람 정보 (선택) · 입력하면 주문 상세에 저장되어 나중에 반품·교환 검색이 됩니다</summary>
      <div class="form-row" style="margin-top:10px">
        <label class="field"><span>주문경로</span><input class="input" name="channel" maxlength="40" placeholder="스마트스토어, 쿠팡, 매장 등"></label>
        <label class="field"><span>수령인</span><input class="input" name="receiver" maxlength="40"></label>
        <label class="field"><span>연락처</span><input class="input" name="mobile" maxlength="30" inputmode="tel"></label>
        <label class="field" style="grid-column:span 2"><span>주소</span><input class="input" name="address" maxlength="200"></label>
      </div>`;
    box.querySelector('.form-row').after(more);
  }
  box.querySelector('[data-lines]').append(editor.el);
  get('wh').addEventListener('change', () => editor.refresh());
  // 발주 제안·하역일정에서 넘어온 초안
  const draft = state.draft;
  if (draft && draft.tab === (isIn ? 'in' : 'out')) {
    state.draft = null;
    if (draft.type) get('type').value = draft.type;
    get('memo').value = draft.memo || '';
    if (draft.refNo && get('refNo')) get('refNo').value = draft.refNo;
    if (draft.warehouseId && [...get('wh').options].some((o) => o.value === draft.warehouseId)) { get('wh').value = draft.warehouseId; }
    draft.items.forEach((i) => editor.add(i.productId, i.qty));
    const n = document.createElement('div');
    n.className = 'notice warn';
    n.textContent = isIn
      ? `${draft.from || '발주 제안'}에서 ${draft.items.length}품목을 가져왔습니다. 실제로 물건이 들어왔을 때 수량을 확인하고 "입고 처리"를 누르세요.`
      : `${draft.from || '다른 화면'}에서 ${draft.items.length}품목을 가져왔습니다. 출고 유형·수량을 확인하고 "출고 처리"를 누르세요.`;
    box.querySelector('.card-body').prepend(n);
  }
  let requestId = uuid();
  box.querySelector('[data-clear]').addEventListener('click', () => editor.clear());
  box.querySelector('[data-post]').addEventListener('click', async (e) => {
    const btn = e.target;
    btn.disabled = true;
    try {
      const base = {
        type: get('type').value, warehouseId: get('wh').value, items: editor.getItems(), bizDate: get('bizDate').value,
        refNo: get('refNo').value.trim(), partner: get('partner').value.trim(), memo: get('memo').value.trim(), requestId,
        companyCode: get('company').value,
      };
      const rcv = isIn ? null : { channel: get('channel').value.trim() || base.partner, receiver: get('receiver').value.trim(), mobile: get('mobile').value.trim(), address: get('address').value.trim() };
      // 출고는 받는 사람 정보가 비어 있어도 주문 상세에 남김 (주문 상세·반품 접수에서 찾을 수 있게)
      const res = rcv
        ? await allowingNegative((neg) => postOutWithOrders({ ...base, allowNegative: neg, items: base.items.map((i) => ({ ...i, refNo: base.refNo, order: { ...rcv, orderNo: base.refNo, productName: state.products.find((p) => p.id === i.productId)?.name || '' } })) }))
        : await allowingNegative((neg) => postInOut({ ...base, allowNegative: neg }));
      state.lastCompany = get('company').value || state.lastCompany;
      toast(`${isIn ? '입고' : '출고'} 처리했습니다. 거래 ${res.txnId} · ${res.lines.length}줄`, 'success');
      editor.clear(); get('refNo').value = ''; get('memo').value = '';
      if (!isIn) ['channel', 'receiver', 'mobile', 'address'].forEach((n) => { get(n).value = ''; });
      requestId = uuid();
    } catch (err) { toast(err.message, 'error'); }
    finally { btn.disabled = false; editor.focus(); }
  });
  editor.focus();
}

// ---------- 주문 일괄출고 (제품사전) ----------
const METHOD_CLASS = { '확인됨': 'm-dict', '확인됨 (다른 제품)': 'm-dict', '기존 제품 연결': 'm-dict', '사전 일치': 'm-dict', 바코드: 'm-dict', 제품ID: 'm-dict', 모델코드: 'm-dict', 자체코드: 'm-dict', '새로 등록': 'm-dict', '옵션 추정': 'm-guess', '모델코드 추정': 'm-guess', '앞부분 일치': 'm-guess', 수동선택: 'm-guess' };
const COL_GUESS = {
  name: ['상품명', '노출상품명', '등록상품명', '상품이름', '품목명', '제품명'],
  option: ['옵션정보', '옵션명', '옵션', '선택사항'],
  qty: ['수량', '구매수량', '주문수량'],
  order: ['상품주문번호', '주문번호', '주문 번호', '주문ID'],
};

function sampleOrders() {
  const dict = state.dictionary.filter((d) => d.modelCode);
  const pick = () => dict[Math.floor(Math.random() * dict.length)];
  const base = Date.now() % 1e6;
  const lines = Array.from({ length: Math.min(7, dict.length) }, (_, i) => `${pick().rawName}\t${1 + Math.floor(Math.random() * 2)}\t2026${String(base + i).padStart(8, '0')}`);
  const withCode = state.products.find((p) => p.groupId && /^P[A-Z]+\d/.test(p.groupId));
  if (withCode) lines.push(`[특가] ${withCode.groupId} 신상품 프로모션 리스팅\t1\t2026${String(base + 90).padStart(8, '0')}`);
  lines.push(`정체를 알 수 없는 신규 리스팅 상품\t1\t2026${String(base + 91).padStart(8, '0')}`);
  return lines.join('\n');
}

/** 붙여넣기: "상품명 또는 모델 수량" [탭 주문번호] — 예) rh-0810 10개, 상품명	2	2026… */
function parsePasted(text) {
  return text.split(/\r?\n/).map((l) => parseItemLine(l)).filter(Boolean)
    .map((x) => ({ raw: x.text, qty: x.qty, orderNo: x.extra[0] || '' }));
}

const CHECK_METHODS = ['옵션 추정', '모델코드 추정', '앞부분 일치', '확인 필요', '상품명과 다름'];

const PEOPLE_GUESS = {
  person: ['수령인', '수취인명', '수취인', '받는분', '받는사람', '주문자'],
  phone: ['수령인휴대전화', '수령인 휴대전화', '수취인연락처1', '수령인전화번호', '수령인 전화번호', '휴대전화', '연락처'],
  address: ['수령인주소', '수령인 주소', '배송지', '수취인주소', '주소'],
};

// ---------- 카페24 주문 파일 ----------
const CAFE24 = {
  name: '주문상품명(옵션포함)', mgmt: '상품명(관리용)', qty: '수량', itemCode: '자체품목코드', code: '자체 상품코드',
  itemOrder: '품목별 주문번호', order: '주문번호', person: '수령인', mobile: '수령인 휴대전화', tel: '수령인 전화번호',
  address: '수령인 주소(전체)', route: '주문경로', memo: '배송메시지', brand: '브랜드', buyer: '주문자명',
};
const sq = (x) => String(x ?? '').replace(/\s/g, '');
const isCafe24Header = (head) => head.some((h) => sq(h) === sq(CAFE24.name)) && head.some((h) => sq(h) === sq(CAFE24.qty));
const ADMIN_KEY = 'propel.cafe24Admins'; // 시트 이름 앞부분(카페24 관리자 아이디) → 상호코드 기억

/** 파일 이름(예: 1120_류테크.xlsx)이나 기억해 둔 관리자 아이디(시트 이름 앞부분)로 상호 찾기 */
function detectCompany(fileName, sheetName) {
  const list = (state.codes.COMPANY || []).slice().sort((a, b) => b.name.length - a.name.length);
  const byName = list.find((c) => fileName.includes(c.name));
  if (byName) return { code: byName.code, how: `파일 이름의 "${byName.name}"` };
  const admin = (sheetName.match(/^([A-Za-z0-9]+)_\d{8}_/) || [])[1];
  try {
    const saved = JSON.parse(localStorage.getItem(ADMIN_KEY) || '{}');
    if (admin && saved[admin]) return { code: saved[admin], how: `관리자 아이디 ${admin}` };
  } catch { /* 무시 */ }
  return { code: '', how: '' };
}
function rememberAdmin(sheetName, code) {
  const admin = (sheetName.match(/^([A-Za-z0-9]+)_\d{8}_/) || [])[1];
  if (!admin || !code) return;
  try { const saved = JSON.parse(localStorage.getItem(ADMIN_KEY) || '{}'); saved[admin] = code; localStorage.setItem(ADMIN_KEY, JSON.stringify(saved)); } catch { /* 무시 */ }
}

/** 카페24 시트 → 주문 줄 */
function cafe24Rows(rows, file) {
  const hi = findHeaderRow(rows, [CAFE24.name, CAFE24.qty, CAFE24.itemOrder, CAFE24.person]);
  const head = rows[hi];
  const ix = (k) => head.findIndex((h) => sq(h) === sq(CAFE24[k]));
  const cell = (r, k) => { const i = ix(k); return i >= 0 ? String(r[i] ?? '').trim() : ''; };
  const iMarket = head.findIndex((h) => sq(h).startsWith('주문경로주문번호'));
  // 머리글이 빈 열(직접 적어 둔 메모: 출고 사유·택배 등, 예 Q열 "소매 경동 석적")
  const blankCols = head.map((h, i) => (sq(h) ? -1 : i)).filter((i) => i >= 0);
  const noteOf = (r) => blankCols.map((i) => String(r[i] ?? '').trim()).filter(Boolean).join(' ');
  return rows.slice(hi + 1).map((r) => ({
    raw: cell(r, 'name') || cell(r, 'mgmt'), codes: [cell(r, 'itemCode'), cell(r, 'code')],
    qty: Math.max(1, Math.floor(Number(cell(r, 'qty').replace(/,/g, '')) || 1)),
    orderNo: cell(r, 'itemOrder') || cell(r, 'order'),
    person: cell(r, 'person'), phone: cell(r, 'mobile') || cell(r, 'tel'), tel: cell(r, 'tel'), address: cell(r, 'address'),
    buyer: cell(r, 'buyer'), orderGroupNo: cell(r, 'order'), marketOrderNo: iMarket >= 0 ? String(r[iMarket] ?? '').trim() : '',
    partner: cell(r, 'route'), memo: cell(r, 'memo'), brandText: cell(r, 'brand'), mgmtName: cell(r, 'mgmt'), note: noteOf(r),
    company: file.company, file: file.name,
  })).filter((o) => o.raw);
}

/** 주문 파일 메모 → 줄의 출고 유형·창고 (예: "소매 경동 석적" → 소매, 석적 창고) */
function fromNote(note) {
  const out = {};
  const t = sq(note);
  const ty = [['소매', 'OUT_RETAIL'], ['수리', 'OUT_REPAIR'], ['대여', 'OUT_RENTAL'], ['교환', 'OUT_EXCHANGE'], ['로켓', 'OUT_ROCKET'], ['기타', 'OUT_ETC'], ['온라인', 'OUT_ONLINE']].find(([w]) => t.includes(w));
  if (ty) out.otype = ty[1];
  // 가장 긴 이름부터 (메모에 "남도2창고"가 있으면 "남도"가 아니라 "남도2창고")
  const key = (w) => sq(w.name).replace(/창고$/, '');
  const whs = state.warehouses.filter((w) => w.active !== 'N' && w.name && key(w) && t.includes(key(w))).sort((a, b) => key(b).length - key(a).length);
  const best = whs.filter((w) => !whs.some((o) => o !== w && key(o).length > key(w).length && key(o).includes(key(w))));
  if (best.length === 1) { out.wh = best[0].id; out.whManual = true; }
  return out;
}

/** 일괄 출고(isIn=false) / 일괄 입고(isIn=true) */
function renderBulk(box, isIn) {
  const types = isIn ? IN_TYPES : OUT_TYPES;
  box.innerHTML = `
    <div class="card">
      <div class="card-body">
        <p style="margin-top:0">${isIn
    ? '입고할 품목을 <strong>파일로 올리거나</strong> 한 줄에 하나씩 붙여 넣으세요. <code>rh-0810 10개</code>처럼 모델코드와 수량만 써도 됩니다.'
    : '<strong>카페24 주문 파일(류테크·다보·교성)을 한 번에 여러 개</strong> 올리세요. 파일마다 가장 큰 시트(그날 출고분)를 읽고, 파일 이름으로 상호를 찾습니다. 다른 형식의 파일이나 붙여넣기도 됩니다.'}</p>
        <div class="form-row">
          <label class="field"><span>${isIn ? '입고' : '출고'} 유형</span><select class="input" name="type">${codeOptions('TXN_TYPE', isIn ? 'IN_GENERAL' : 'OUT_ONLINE', { only: types })}</select></label>
          <label class="field"><span>${isIn ? '입고' : '출고'} 창고</span><select class="input" name="wh">${warehouseOptions()}</select></label>
          <label class="field"><span>상호${isIn ? ' (선택)' : ' (붙여넣기·다른 형식 파일용)'}</span><select class="input" name="company">${codeOptions('COMPANY', '', { allLabel: isIn ? '(선택 안 함)' : '상호 선택' })}</select></label>
          <label class="field"><span>업무일자</span><input class="input" type="date" name="bizDate" value="${dateString()}"></label>
          <label class="field"><span>${isIn ? '공급처' : '거래처 (주문경로가 없을 때)'}</span><input class="input" name="partner" maxlength="60" placeholder="${isIn ? '본사, 공급업체 등' : '카페24'}"></label>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <label class="btn primary" style="cursor:pointer">${isIn ? '입고 파일' : '주문 파일'} 올리기 (엑셀·CSV${isIn ? '' : ', 여러 개 가능'})<input type="file" accept=".xlsx,.xls,.csv,.txt" data-file ${isIn ? '' : 'multiple'} hidden></label>
          <span class="td-sub" style="align-self:center">또는 파일을 이 상자 위로 끌어다 놓으세요</span>
          ${state.demo ? '<button class="btn" data-sample>예시 넣기</button>' : ''}
        </div>
        <div data-mapping></div>
        <textarea class="input orders" name="orders" placeholder="${isIn ? '예)&#10;rh-0810 10개&#10;RPS-390P	5&#10;PHWG190 3' : '예)&#10;프로펠 엔진 고압세척기 자흡식 PHWG190 190bar 고압력	2	2026112012345678&#10;다보 파괴함마드릴 해머드릴 히다찌타입 (함마드릴 선택=RH-0810)	1'}"></textarea>
        <div style="margin-top:10px"><button class="btn" data-match>붙여 넣은 내용으로 제품 찾기</button></div>
      </div>
      <datalist id="bulk-products">${state.products.filter((p) => p.active !== 'N').map((p) => `<option value="${escapeHtml(p.groupId || p.id)}">${escapeHtml(p.name.slice(0, 50))}</option>`).join('')}</datalist>
      <div data-result></div>
    </div>`;
  const get = (n) => box.querySelector(`[name=${n}]`);
  const result = box.querySelector('[data-result]');
  const mapping = box.querySelector('[data-mapping]');
  let rows = [];
  const createdIds = new Set(); // 이 화면에서 새로 만든 제품 (정보 고치기·등록 취소 가능)
  let files = [];          // 카페24 파일들 { name, sheets, sheet, company, how }
  let requestIds = new Map(); // 상호별 요청ID (같은 처리를 두 번 눌러도 한 번만)
  const stockAt = (pid) => state.stock.find((s) => s.productId === pid && s.warehouseId === get('wh').value)?.qty || 0;
  const companyOf = (r) => r.company || get('company').value;
  const multiCo = () => !isIn && rows.some((r) => r.company);

  // 큰 파일(수백 줄)도 멈추지 않게: 한 화면에 100줄씩, 바뀐 줄만 다시 그림
  const PAGE_SIZE = 100;
  let pageNo = 1; let onlyCheck = false;
  const needsCheck = (r) => !r.productId || !!r.dup || CHECK_METHODS.some((x) => String(r.method).includes(x));
  const visibleIdx = () => rows.map((r, i) => i).filter((i) => !onlyCheck || needsCheck(rows[i]));
  let cache = null; // { prod: Map, stock: Map, need: Map }
  const buildCache = () => {
    const prod = new Map(state.products.map((p) => [p.id, p]));
    // 재고·필요 수량은 줄마다 고른 창고 기준 (제품|창고)
    const stock = new Map(state.stock.map((x) => [`${x.productId}|${x.warehouseId}`, x.qty]));
    const need = new Map();
    rows.forEach((r) => { if (r.include && r.productId) { const k = `${r.productId}|${r.wh}`; need.set(k, (need.get(k) || 0) + r.qty); } });
    cache = { prod, stock, need };
  };

  function summaryHtml() {
    const { need, stock } = cache;
    const inc = rows.filter((r) => r.include);
    const unmatched = inc.filter((r) => !r.productId).length;
    const dups = rows.filter((r) => r.dup).length;
    const short = isIn ? 0 : [...need.entries()].filter(([k, q]) => (stock.get(k) || 0) < q).length;
    const rentalN = isIn ? 0 : rows.filter((r) => !r.rental && looksRental(r.raw)).length;
    const rentedN = rows.filter((r) => r.rental).length;
    const people = rows.filter((r) => r.person).length;
    const checkN = rows.filter(needsCheck).length;
    const byCo = new Map(); inc.forEach((r) => { const c = companyOf(r) || '?'; byCo.set(c, (byCo.get(c) || 0) + 1); });
    return `<strong>${rows.length}줄</strong> · ${isIn ? '입고' : '출고'} 대상 ${inc.length}줄
        <span class="chip ok">찾음 ${inc.length - unmatched}</span>${unmatched ? `<span class="chip danger">못 찾음 ${unmatched}</span>` : ''}${dups ? `<span class="chip mute">중복 제외 ${dups}</span>` : ''}${short ? `<span class="chip warn">재고 부족 ${short}품목</span>` : ''}${people ? `<span class="chip info">받는 사람 정보 ${people}줄</span>` : ''}${rentalN ? `<span class="chip warn" title="상품명에 대여·렌탈이 들어간 줄: 줄의 '대여' 버튼으로 대여 등록">대여로 보이는 줄 ${rentalN}</span>` : ''}${rentedN ? `<span class="chip ok">대여 등록 ${rentedN}</span>` : ''}
        ${!isIn ? [...byCo.entries()].map(([c, n]) => `<span class="chip ${c === '?' ? 'danger' : 'info'}">${c === '?' ? '상호 없음' : escapeHtml(codeName('COMPANY', c))} ${n}</span>`).join('') : ''}
        <span class="spacer"></span>
        <label class="td-sub" style="display:flex;gap:4px;align-items:center"><input type="checkbox" data-onlycheck ${onlyCheck ? 'checked' : ''}> 확인 필요한 줄만 (${checkN})</label>
        ${(() => { const g = rows.filter((r) => r.include && isGuess(r)).length; return g ? `<button class="btn sm" data-checkguess>추정 줄 ${g}개 확인</button>` : ''; })()}
        ${unmatched ? `<button class="btn sm primary" data-create>못 찾은 줄 ${unmatched}개 제품 등록</button><button class="btn sm" data-dropbad>못 찾은 줄 빼기</button>` : ''}`;
  }

  function rowHtml(r, i) {
    const { prod, stock, need } = cache;
    const p = prod.get(r.productId);
    const key = `${r.productId}|${r.wh}`;
    const st = r.productId ? (stock.get(key) || 0) : 0;
    const lacking = !isIn && r.include && r.productId && st < need.get(key);
    return `<tr data-i="${i}" class="${r.include ? '' : 'inactive'}">
        <td data-label="포함" class="m-inc"><input type="checkbox" data-f="include" ${r.include ? 'checked' : ''} ${r.dupKind ? 'disabled title="이미 출고·대여됐거나 파일 안에서 겹치는 주문번호입니다. 그래도 내보내야 하면 예외 출고를 누르세요"' : ''} aria-label="포함"></td>
        ${multiCo() ? `<td data-label="상호" class="m-co">${r.company ? `<span class="chip info">${escapeHtml(codeName('COMPANY', r.company))}</span>` : '<span class="chip danger">없음</span>'}</td>` : ''}
        <td class="raw-name m-raw" ${r.orderNo ? `title="주문번호 ${escapeHtml(r.orderNo)}"` : ''}>${escapeHtml(r.raw)}${r.codes && r.codes.some(Boolean) ? `<div class="td-sub">자체코드 ${escapeHtml(r.codes.filter(Boolean).join(' / '))}</div>` : ''}${r.dup ? `<div class="dup-line"><span class="chip ${r.dupKind ? 'danger' : 'mute'}">${escapeHtml(r.dup)}</span>${r.dupTxn ? `<a href="#" data-txn="${escapeHtml(r.dupTxn)}" title="이미 출고한 거래 보기 (상호·날짜·제품 확인)">${escapeHtml(r.dupTxn)} 보기</a>` : ''}${!isIn && (r.dupKind === 'shipped' || r.dupKind === 'file') ? `<button type="button" class="btn xs" data-override="${i}" title="재발송·분할 출고처럼 정말 한 번 더 내보내야 할 때: 사유를 남기고 출고">예외 출고</button>` : ''}</div>` : ''}${r.override ? `<div><span class="chip warn" title="중복이지만 사유를 남기고 출고">예외 출고: ${escapeHtml(r.override)}</span></div>` : ''}</td>
        <td data-label="찾은 방법" class="m-how">${r.rental ? `<span class="chip ok">대여 ${escapeHtml(r.rental.code)}</span><div class="td-sub">${escapeHtml(r.rental.id)} · 출고 안 함</div>` : `<span class="match ${r.productId ? (METHOD_CLASS[r.method] || 'm-guess') : 'm-none'}">${escapeHtml(r.method)}</span>`}${!r.rental && !isIn && looksRental(r.raw) ? '<div><span class="chip warn">대여?</span></div>' : ''}${r.candidates ? `<div class="td-sub">후보: ${escapeHtml(r.candidates.join(', '))}</div>` : ''}${!r.productId && r.suggestModel ? `<div class="td-sub">새 모델 후보 ${escapeHtml(r.suggestModel)}</div>` : ''}</td>
        <td class="prod-cell m-prod" data-label="제품"><input class="input" list="bulk-products" data-f="product" value="${escapeHtml(p ? (p.groupId || p.id) : '')}" placeholder="모델코드 입력"><div class="td-sub">${escapeHtml(p ? p.name.slice(0, 40) : '')}</div><div class="row-btns">${!r.productId ? `<button type="button" class="btn xs" data-newp="${i}" title="새 제품으로 등록하거나 기존 제품에 연결">＋ 등록</button>` : ''}${r.productId ? `<button type="button" class="btn xs" data-fix="${i}" title="연결 바꾸기·제품 정보 고치기·등록 취소">✎ 수정</button>` : ''}${!isIn && !r.rental && (!r.productId || looksRental(r.raw)) ? `<button type="button" class="btn xs" data-rentrow="${i}" title="대여 주문이면 대여 장비를 골라 대여로 등록 (재고 출고 안 함)">대여</button>` : ''}</div></td>
        <td data-label="창고" class="m-wh"><select class="input wh-sel" data-f="wh" aria-label="창고">${state.warehouses.filter((w) => w.active !== 'N').map((w) => `<option value="${escapeHtml(w.id)}" ${w.id === r.wh ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('')}</select>${isIn ? '' : `<select class="input wh-sel" data-f="otype" aria-label="출고 유형" title="이 줄의 출고 유형" style="margin-top:4px">${ROW_OUT_TYPES.map(([c, l]) => `<option value="${c}" ${c === (r.otype || get('type').value) ? 'selected' : ''}>${l}</option>`).join('')}</select>${!r.productId && (r.otype || get('type').value) === 'OUT_REPAIR' ? '<div class="td-sub" style="margin-top:2px">제품 없이 기록<br>(재고 변동 없음)</div>' : ''}`}</td>
        <td data-label="재고" class="r num m-st ${lacking ? 'diff-neg' : ''}">${r.productId ? fmtNumber(st) : '–'}</td>
        <td data-label="수량" class="r m-qty"><input class="input qty" type="number" min="1" value="${r.qty}" data-f="qty"></td>
        ${isIn ? '' : `<td data-label="받는 사람" class="td-sub m-who">${r.person ? `${escapeHtml(r.person)}<div>${escapeHtml(formatPhone(r.phone))}</div>` : ''}${r.partner ? `<div>${escapeHtml(r.partner)}</div>` : ''}${r.note ? `<div class="chip warn" style="margin-top:3px;white-space:normal" title="주문 파일 메모 (머리글 없는 열)">${escapeHtml(r.note)}</div>` : ''}</td>`}
        <td data-label="사전 기억" class="m-learn"><input type="checkbox" data-f="learn" ${r.learn ? 'checked' : ''} ${r.canLearn ? '' : 'disabled'} title="${r.canLearn ? '다음부터 이 상품명을 자동으로 찾습니다' : '이미 사전에 있습니다'}"></td></tr>`;
  }

  function draw() {
    buildCache();
    const idx = visibleIdx();
    const pages = Math.max(1, Math.ceil(idx.length / PAGE_SIZE));
    pageNo = Math.min(pageNo, pages);
    const shown = idx.slice((pageNo - 1) * PAGE_SIZE, pageNo * PAGE_SIZE);
    const inc = rows.filter((r) => r.include).length;
    const pager = pages > 1 ? `<div class="pager" style="justify-content:center;gap:4px;padding:8px 0"><button class="btn sm" data-pg="${pageNo - 1}" ${pageNo === 1 ? 'disabled' : ''}>이전</button><span class="td-sub">${pageNo} / ${pages} 쪽 (${fmtNumber(idx.length)}줄)</span><button class="btn sm" data-pg="${pageNo + 1}" ${pageNo === pages ? 'disabled' : ''}>다음</button></div>` : '';
    result.innerHTML = `
      <div class="toolbar" data-summary>${summaryHtml()}</div>${pager}
      <div class="table-wrap"><table class="data bulk-table ${isIn ? 'is-in' : ''} ${multiCo() ? 'multi' : ''}"><thead><tr><th class="c-inc"><input type="checkbox" data-allinc ${rows.filter((r, i) => idx.includes(i)).every((r) => r.include) ? 'checked' : ''} title="보이는 줄 전체 포함·빼기" aria-label="전체 포함"> 포함</th>${multiCo() ? '<th class="c-co">상호</th>' : ''}<th class="c-raw">입력한 내용</th><th class="c-how">찾은 방법</th><th class="c-prod">제품 (모델코드)</th><th class="c-wh">${isIn ? '창고' : '창고 · 출고유형'}</th><th class="r c-st">재고</th><th class="r c-qty">수량</th>${isIn ? '' : '<th class="c-who">받는 사람 · 경로</th>'}<th class="c-learn"><input type="checkbox" data-alllearn title="보이는 줄 전체 사전 기억 켜기·끄기" aria-label="전체 사전 기억"> 사전</th></tr></thead><tbody>
      ${shown.map((i) => rowHtml(rows[i], i)).join('') || '<tr><td colspan="10" class="td-sub">확인할 줄이 없습니다.</td></tr>'}
      </tbody></table></div>${pager}
      <div class="actions-bar"><span class="td-sub">${isIn ? '같은 거래로 한 번에 입고합니다.' : '상호별로 거래를 따로 기록하고, 줄마다 받는 사람·주소·연락처·주문경로를 주문 상세에 저장합니다 (반품·교환 검색용).'} "추정"으로 찾은 줄은 꼭 확인하세요.</span><span class="spacer"></span><button class="btn" data-learnonly title="재고·거래는 그대로 두고, 연결한 상품명만 제품사전에 저장">${isIn ? '입고' : '출고'} 없이 사전에만 저장</button><button class="btn primary" data-post ${inc ? '' : 'disabled'}>${inc}줄 ${isIn ? '입고' : '출고'} 처리</button></div>`;
  }

  /** 처리 결과: 거래별 링크 + 처리하지 않은 줄(중복·제외) 목록. 다음 파일을 올리기 전까지 남아 있음 */
  function doneHtml({ doneTxns, repairN, orderCount, learned, skipped }) {
    const label = isIn ? '입고' : '출고';
    const totalQty = doneTxns.reduce((a, t) => a + t.qty, 0);
    const why = (r) => (r.dupKind ? r.dup : !r.productId ? '제품 못 찾음' : '포함 해제');
    return `<div class="done-card">
      <div class="done-head"><strong>${label} 완료</strong> <span>${fmtNumber(doneTxns.reduce((a, t) => a + t.n, 0) + repairN)}줄 · ${fmtNumber(totalQty)}개${orderCount ? ` · 주문 상세 ${fmtNumber(orderCount)}건 저장` : ''}${learned ? ` · 사전에 ${fmtNumber(learned)}건 기억` : ''}</span></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>거래</th><th>상호</th><th>창고</th><th>유형</th><th class="r">줄</th><th class="r">수량</th></tr></thead><tbody>
        ${doneTxns.map((t) => `<tr><td><a href="#" data-txn="${escapeHtml(t.txnId)}">${escapeHtml(t.txnId)}</a></td><td>${t.co ? escapeHtml(codeName('COMPANY', t.co)) : '–'}</td><td>${escapeHtml(warehouseLabel(t.wh))}</td><td>${escapeHtml(codeName('TXN_TYPE', t.ty))}</td><td class="r num">${fmtNumber(t.n)}</td><td class="r num">${fmtNumber(t.qty)}</td></tr>`).join('')}
        ${repairN ? `<tr><td colspan="4">수리 출고 (재고 변동 없음, 주문 상세에만 기록)</td><td class="r num">${fmtNumber(repairN)}</td><td></td></tr>` : ''}
      </tbody></table></div>
      ${skipped.length ? `<details class="done-skip"><summary>${label}하지 않은 줄 ${fmtNumber(skipped.length)}개 (중복 ${fmtNumber(skipped.filter((r) => r.dupKind).length)} · 그 밖 ${fmtNumber(skipped.filter((r) => !r.dupKind).length)})</summary>
        <div class="table-wrap"><table class="data"><thead><tr><th>입력한 내용</th><th>주문번호</th><th>이유</th></tr></thead><tbody>
        ${skipped.slice(0, 300).map((r) => `<tr><td>${escapeHtml(r.raw.slice(0, 60))}</td><td class="td-sub">${escapeHtml(r.orderNo || '')}</td><td>${escapeHtml(why(r))}${r.dupTxn ? ` <a href="#" data-txn="${escapeHtml(r.dupTxn)}">${escapeHtml(r.dupTxn)}</a>` : ''}</td></tr>`).join('')}
        </tbody></table></div></details>` : ''}
      <div class="actions-bar">${isIn ? '' : '<a class="btn" href="#/transactions?tab=detail">주문 조회에서 보기</a>'}<a class="btn" href="#/transactions?tab=history">입출고 내역</a><span class="spacer"></span><button class="btn primary" data-newbatch>다음 파일 올리기</button></div>
    </div>`;
  }

  /** 중복으로 막힌 줄을 사유와 함께 출고 대상에 넣음 (사유는 거래 메모에 남음) */
  function openOverride(i) {
    const r = rows[i];
    openModal({
      title: '예외 출고',
      body: `<p style="margin-top:0">주문번호 <strong>${escapeHtml(r.orderNo)}</strong>은(는) ${r.dupKind === 'file' ? '이번 파일 안에 한 번 더 나옵니다' : `이미 출고된 기록이 있습니다${r.dupTxn ? ` (${escapeHtml(r.dupTxn)})` : ''}`}.</p>
        <p class="td-sub">재발송·분할 출고처럼 정말 한 번 더 내보내야 할 때만 쓰세요. 불량 교환 재발송은 반품/교환의 "교환품 발송"이 더 정확합니다.</p>
        <label class="field"><span>사유 *</span><input class="input" name="reason" maxlength="80" placeholder="예) 분할 배송 2차분, 누락분 재발송" autofocus></label>`,
      actions: [{ label: '취소' }, {
        label: '사유 남기고 포함', variant: 'primary', submit: true,
        onClick: ({ body, setError }) => {
          const reason = body.querySelector('[name=reason]').value.trim();
          if (!reason) { setError('사유를 적어 주세요.'); return false; }
          Object.assign(r, { override: reason, dup: '', dupKind: '', include: true });
          draw();
          return true;
        },
      }],
    });
  }

  /** 줄 몇 개만 바뀌었을 때: 그 줄들(같은 제품 줄 포함)과 요약만 다시 그림 */
  function refresh(productIds) {
    buildCache();
    result.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
      const i = Number(tr.dataset.i); const r = rows[i];
      if (!(productIds.has(r.productId) || productIds.has(`#${i}`))) return;
      // 입력 중인 칸이 이 줄 안에 있으면 먼저 빠져나옴 (지우는 순간 blur→다시 그리기가 겹쳐 오류 나지 않게)
      if (tr.contains(document.activeElement)) document.activeElement.blur();
      if (!tr.isConnected || !tr.parentNode) return; // 그 사이 이미 다시 그려진 줄
      tr.outerHTML = rowHtml(r, i);
    });
    const sum = result.querySelector('[data-summary]'); if (sum) sum.innerHTML = summaryHtml();
    const inc = rows.filter((r) => r.include).length;
    const post = result.querySelector('[data-post]'); if (post) { post.disabled = !inc; post.textContent = `${inc}줄 ${isIn ? '입고' : '출고'} 처리`; }
  }

  function resolveRow(o) {
    const r = o.codes ? resolveOrder({ name: o.raw, codes: o.codes }) : resolve(o.raw);
    // 찾은 모델의 제품이 사용 중지뿐이면 처리할 때 통째로 막히므로, 미리 "다른 제품 고르기"로 표시
    if (r.product && r.product.active === 'N') {
      return { productId: '', method: `사용 중지 제품 ${r.product.groupId || r.product.id} (다른 제품 고르기)`, candidates: null, suggestModel: '', canLearn: true, learn: false };
    }
    const exactName = r.method === '사전 일치';
    return {
      productId: r.product?.id || '', method: r.product ? r.method : (r.modelCode ? `모델 ${r.modelCode} 제품 없음` : r.method),
      candidates: r.candidates, suggestModel: r.product ? '' : (r.suggestModel || ''),
      canLearn: !exactName, learn: !exactName && !!r.product && !/^[A-Za-z0-9\- ]{3,20}$/.test(o.raw),
    };
  }

  async function match(list) {
    if (!list.length) { toast('내용이 없습니다.', 'error'); return; }
    result.innerHTML = '<div class="loading"><div class="spinner"></div>제품을 찾는 중</div>';
    // 다른 사람이 그사이 사전에 넣거나 고친 연결까지 반영 (1분 안에 읽었으면 건너뜀)
    try { await refreshCatalog(); } catch (e) { toast(`최신 제품사전을 읽지 못해 이 컴퓨터에 있는 사전으로 찾습니다: ${e.message}`, 'error'); }
    let shipped = new Map();
    if (!isIn) { try { shipped = await shippedOrderKeys(120); } catch (e) { toast(`출고 이력을 확인하지 못했습니다: ${e.message}`, 'error'); } }
    // 대여로 등록한 주문은 재고 출고 기록이 없으므로 대여 기록으로 따로 확인 (주문번호 기준)
    let rented = new Map();
    if (!isIn) { try { const { loadRentals } = await import('../services/rentalService.js'); rented = new Map((await loadRentals(true)).filter((r) => r.orderNo).map((r) => [String(r.orderNo), { id: r.id, co: r.companyCode || '' }])); } catch { /* 대여 기록을 못 읽어도 출고 확인은 계속 */ } }
    const seen = new Set();
    const out = [];
    // 같은 주문번호라도 상호(다보·류테크·교성)가 다르면 다른 주문: 상호가 같거나 어느 한쪽이 비어 있을 때만 겹친 것으로 봄
    // 100줄마다 잠깐 쉬어 화면이 멈추지 않게 (진행 상황 표시)
    for (let k = 0; k < list.length; k += 1) {
      if (k && k % 100 === 0) { result.innerHTML = `<div class="loading"><div class="spinner"></div>제품을 찾는 중 ${k} / ${list.length}</div>`; await new Promise((r) => setTimeout(r, 0)); }
      const o = list[k];
      const row = { ...o, qty: Math.max(1, o.qty || 1), orderNo: o.orderNo || '', person: o.person || '', phone: o.phone || '', address: o.address || '', include: true, dup: '', wh: get('wh').value, whManual: false, ...resolveRow(o) };
      if (!isIn && row.note) Object.assign(row, fromNote(row.note));
      const rentedHit = !isIn && row.orderNo ? rented.get(String(row.orderNo)) : null;
      let shipHit = null;
      if (rentedHit && (!companyOf(row) || !rentedHit.co || rentedHit.co === companyOf(row))) { row.dup = `이미 대여 등록 ${rentedHit.id}`; row.dupKind = 'rented'; row.include = false; }
      else if (!isIn && (shipHit = shippedMatch(shipped, { orderNo: row.orderNo, companyCode: companyOf(row), productId: row.productId }))?.kind === 'other') {
        // 같은 상호의 같은 주문번호가 다른 제품으로 이미 출고됨 (그 사이 연결을 바꾼 경우 등): 카페24 품목별 주문번호는 줄마다 고유하므로 중복으로 봄
        row.dup = '이미 출고 (다른 제품으로)'; row.dupTxn = shipHit.txnId; row.dupKind = 'shipped'; row.include = false;
      } else if (shipHit?.kind === 'same') {
        row.dup = '이미 출고'; row.dupTxn = shipHit.txnId; row.dupKind = 'shipped'; row.include = false;
      }
      // 이번에 올린 파일 안에서 같은 주문번호가 또 나오면 (제품이 달라도) 두 번째부터 중복
      if (!isIn && row.orderNo && !row.dup) {
        const seenKey = `${companyOf(row)}|${row.orderNo}`;
        if (seen.has(seenKey)) { row.dup = '파일 안 중복 (같은 주문번호)'; row.dupKind = 'file'; row.include = false; }
        seen.add(seenKey);
      }
      out.push(row);
    }
    rows = out; pageNo = 1; onlyCheck = false;
    requestIds = new Map();
    draw();
  }

  // ---------- 카페24 파일 여러 개 ----------
  function drawFiles() {
    mapping.innerHTML = `<div class="notice">카페24 주문 파일 ${files.length}개. 시트와 상호를 확인하고 "제품 찾기"를 누르세요.</div>
      <div class="table-wrap"><table class="data"><thead><tr><th>파일</th><th>읽을 시트</th><th>상호 *</th><th class="r">주문 줄</th></tr></thead><tbody>
      ${files.map((f, i) => `<tr data-fi="${i}"><td>${escapeHtml(f.name)}</td>
        <td><select class="input" data-ff="sheet">${f.sheets.map((sh, j) => `<option value="${j}" ${j === f.sheet ? 'selected' : ''}>${escapeHtml(sh.name)} (${Math.max(0, sh.rows.length - 1)}줄)</option>`).join('')}</select></td>
        <td><select class="input" data-ff="company">${codeOptions('COMPANY', f.company, { allLabel: '상호 선택' })}</select><div class="td-sub">${f.how ? `${escapeHtml(f.how)}에서 찾음` : '<span class="diff-neg">파일 이름에서 상호를 못 찾았어요. 직접 고르세요.</span>'}</div></td>
        <td class="r num">${fmtNumber(Math.max(0, f.sheets[f.sheet].rows.length - 1))}</td></tr>`).join('')}
      </tbody></table></div>
      <div style="margin:10px 0 12px"><button class="btn primary" data-filesmatch>제품 찾기</button> <button class="btn" data-cancelfile>취소</button></div>`;
  }
  mapping.addEventListener('change', (e) => {
    const tr = e.target.closest('tr[data-fi]');
    if (!tr) return;
    const f = files[Number(tr.dataset.fi)];
    if (e.target.dataset.ff === 'sheet') f.sheet = Number(e.target.value);
    if (e.target.dataset.ff === 'company') { f.company = e.target.value; f.how = f.company ? '직접 선택' : ''; }
    drawFiles();
  });
  mapping.addEventListener('click', (e) => {
    if (e.target.closest('[data-cancelfile]')) { mapping.innerHTML = ''; files = []; }
    if (e.target.closest('[data-filesmatch]')) {
      const missing = files.filter((f) => !f.company);
      if (missing.length) { toast(`상호를 고르지 않은 파일이 있습니다: ${missing.map((f) => f.name).join(', ')}`, 'error'); return; }
      const list = files.flatMap((f) => cafe24Rows(f.sheets[f.sheet].rows, f));
      match(list);
    }
  });

  function showMapping(fileRows, fileName) {
    const hi = findHeaderRow(fileRows, [...COL_GUESS.name, ...COL_GUESS.qty, ...COL_GUESS.order, '모델코드']);
    const head = fileRows[hi];
    const guess = (keys) => { for (const k of keys) { const i = head.findIndex((h) => sq(h) === sq(k)); if (i >= 0) return i; } for (const k of keys) { const i = head.findIndex((h) => sq(h).includes(sq(k))); if (i >= 0) return i; } return -1; };
    const sel = (name, idx, optional) => `<label class="field"><span>${name}</span><select class="input" data-col>${optional ? '<option value="-1">(없음)</option>' : ''}${head.map((h, i) => `<option value="${i}" ${i === idx ? 'selected' : ''}>${escapeHtml(h || `${i + 1}번째 열`)}</option>`).join('')}</select></label>`;
    mapping.innerHTML = `<div class="notice">${escapeHtml(fileName)} · ${fmtNumber(fileRows.length - hi - 1)}줄. 열을 확인하고 "제품 찾기"를 누르세요.</div>
      <div class="form-row" data-cols>${sel('상품명·모델 열 *', guess(['모델코드', ...COL_GUESS.name]), false)}${sel('옵션 열', guess(COL_GUESS.option), true)}${sel('수량 열', guess(COL_GUESS.qty), true)}${sel(isIn ? '참조번호 열' : '주문번호 열', guess(COL_GUESS.order), true)}
      ${isIn ? '' : `${sel('수령인 열', guess(PEOPLE_GUESS.person), true)}${sel('연락처 열', guess(PEOPLE_GUESS.phone), true)}${sel('주소 열', guess(PEOPLE_GUESS.address), true)}`}</div>
      <div style="margin-bottom:12px"><button class="btn primary" data-filematch>제품 찾기</button> <button class="btn" data-cancelfile>취소</button></div>`;
    mapping.querySelector('[data-filematch]').addEventListener('click', () => {
      const [cName, cOpt, cQty, cOrder, cPerson = -1, cPhone = -1, cAddr = -1] = [...mapping.querySelectorAll('[data-col]')].map((x) => Number(x.value));
      const cell = (r, c) => (c >= 0 ? String(r[c] ?? '').trim() : '');
      match(fileRows.slice(hi + 1).map((r) => {
        const name = cell(r, cName); const opt = cell(r, cOpt);
        return {
          raw: opt && !name.includes(opt) ? `${name}(${opt})` : name, qty: cQty >= 0 ? Math.floor(Number(cell(r, cQty).replace(/,/g, '')) || 1) : 1,
          orderNo: cell(r, cOrder), person: cell(r, cPerson), phone: cell(r, cPhone), address: cell(r, cAddr),
        };
      }).filter((o) => o.raw));
    });
  }

  // ---------- 못 찾은 모델 → 제품 등록 ----------
  // ---------- 못 찾은 줄·추정·추가구성 → 제품 등록 ----------
  const optionValues = (raw) => { const m = String(raw).match(/\(([^()]*=[^()]*)\)\s*$/); return m ? m[1].split(',').map((x) => x.split('=').slice(1).join('=').trim()).filter(Boolean) : []; };
  const baseOf = (raw) => String(raw).replace(/\([^()]*=[^()]*\)\s*$/, '').replace(/\s+/g, ' ').trim();
  const codeIn = (text) => (String(text).match(/\b([A-Za-z]{1,6}[-_]?\d{2,}[A-Za-z0-9-]*)\b/) || [])[1]?.toUpperCase() || '';
  const compact = (t) => String(t).toUpperCase().replace(/[\s_-]/g, '');
  /** 제품명: 주문상품명(옵션포함) 값을 그대로 사용 */
  const draftName = (raw) => String(raw).replace(/\s+/g, ' ').trim().slice(0, 100);

  /** 잘못 연결·등록한 줄 고치기: 연결 바꾸기 / (이 화면에서 만든 제품) 정보 고치기·등록 취소 */
  function openFix(i) {
    const r = rows[i];
    const p = state.products.find((x) => x.id === r.productId);
    if (!p) return;
    const mine = createdIds.has(p.id);
    const sameRaw = rows.map((x, k) => k).filter((k) => rows[k].raw === r.raw && rows[k].productId === p.id);
    const sameProd = rows.map((x, k) => k).filter((k) => rows[k].productId === p.id);
    const saved = state.dictionary.filter((d) => d.modelCode === p.groupId && rows.some((x) => x.productId === p.id && x.raw === d.rawName));
    const m = openModal({
      title: `수정 · ${p.groupId}`, wide: true,
      body: `<p class="td-sub" style="margin-top:0">주문: ${escapeHtml(r.raw.slice(0, 100))}</p>
        <datalist id="fix-models">${state.products.filter((x) => x.groupId && x.active !== 'N').map((x) => `<option value="${escapeHtml(x.groupId)}">${escapeHtml(`${codeName('BRAND', x.brandCode)} · ${x.name.slice(0, 50)}`)}</option>`).join('')}</datalist>
        <h3 class="section-title" style="margin-top:0">1. 다른 제품으로 연결 바꾸기</h3>
        <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">
          <label class="field" style="min-width:220px"><span>연결할 모델코드 (검색)</span><input class="input" data-relink list="fix-models" placeholder="코드·이름으로 검색"><span class="hint" data-relinkhint></span></label>
          <label class="td-sub" style="display:flex;gap:4px;align-items:center;padding-bottom:10px"><input type="checkbox" data-relinkall ${sameRaw.length > 1 ? 'checked' : ''}> 같은 상품명 ${sameRaw.length}줄 모두</label>
          <button class="btn" type="button" data-dorelink>연결 바꾸기</button>
          <button class="btn" type="button" data-newcode>＋ 새 코드로 등록</button>
        </div>
        <div data-newbox hidden style="margin-top:8px;padding:10px;border:1px dashed var(--line,#ccc);border-radius:8px">
          <p class="td-sub" style="margin:0 0 6px" data-newmsg>위 "연결할 모델코드" 칸에 <strong>새 모델코드</strong>를 입력하고 아래 정보를 확인한 뒤 <strong>새 제품 등록 후 연결</strong>을 누르세요.</p>
          <div class="form-grid">
            <label class="field full"><span>제품명</span><input class="input" data-nf="name" value="${escapeHtml(draftName(r.raw))}"></label>
            <label class="field"><span>브랜드</span><select class="input" data-nf="brandCode">${codeOptions('BRAND', p.brandCode)}</select></label>
            <label class="field"><span>분류</span><select class="input" data-nf="categoryCode">${codeOptions('CATEGORY', p.categoryCode)}</select></label>
          </div>
        </div>
        ${saved.length ? `<p class="td-sub">이 상품명은 이미 제품사전에 ${p.groupId}로 저장돼 있습니다. 연결을 바꾸면 사전도 함께 고칩니다.</p>` : ''}
        ${mine ? `<h3 class="section-title">2. 이 화면에서 만든 제품 정보 고치기</h3>
        <div class="form-grid">
          <label class="field"><span>모델코드</span><input class="input" data-pf="groupId" value="${escapeHtml(p.groupId)}"></label>
          <label class="field full"><span>제품명</span><input class="input" data-pf="name" value="${escapeHtml(p.name)}"></label>
          <label class="field"><span>브랜드</span><select class="input" data-pf="brandCode">${codeOptions('BRAND', p.brandCode)}</select></label>
          <label class="field"><span>분류</span><select class="input" data-pf="categoryCode">${codeOptions('CATEGORY', p.categoryCode)}</select></label>
        </div>
        <div style="margin-top:8px"><button class="btn primary" type="button" data-saveprod>제품 정보 저장</button></div>
        <h3 class="section-title">3. 등록 취소</h3>
        <p class="td-sub">잘못 만든 제품이면 사용 중지로 돌리고(제품은 지우지 않고 숨김), 이 제품에 연결된 ${sameProd.length}줄을 다시 "미매칭"으로 돌립니다. ${state.stock.some((x) => x.productId === p.id && x.qty !== 0) ? '<span class="diff-neg">이미 재고 기록이 있어 등록 취소는 할 수 없습니다.</span>' : ''}</p>
        <button class="btn danger" type="button" data-undoprod ${state.stock.some((x) => x.productId === p.id && x.qty !== 0) ? 'disabled' : ''}>이 제품 등록 취소</button>`
    : `<p class="td-sub">이 제품(${escapeHtml(p.groupId)})은 이 화면에서 만든 제품이 아니라 여기서는 연결만 바꿀 수 있습니다. 제품 정보는 제품관리에서 고쳐 주세요.</p>`}`,
      actions: [{ label: '닫기' }],
    });
    const hint = () => {
      const code = m.body.querySelector('[data-relink]').value.trim();
      const t = existingOf(code);
      const isNew = !t && !!code;
      m.body.querySelector('[data-relinkhint]').textContent = t ? `${t.name.slice(0, 30)}` : (isNew ? '없는 코드 → 새 제품으로 등록' : '');
      m.body.querySelector('[data-newbox]').hidden = !isNew;
      m.body.querySelector('[data-dorelink]').textContent = isNew ? '새 제품 등록 후 연결' : '연결 바꾸기';
    };
    m.body.querySelector('[data-newcode]').addEventListener('click', () => {
      const rel = m.body.querySelector('[data-relink]');
      const guess = String(r.raw || '').trim().toUpperCase();
      if (!rel.value.trim() || existingOf(rel.value)) rel.value = /^[A-Z0-9][A-Z0-9\-_.]{1,29}$/.test(guess) && !existingOf(guess) ? guess : '';
      hint();
      m.body.querySelector('[data-newbox]').hidden = false;
      m.body.querySelector('[data-dorelink]').textContent = '새 제품 등록 후 연결';
      rel.focus(); rel.select();
    });
    m.body.querySelector('[data-relink]').addEventListener('input', hint);
    m.body.querySelector('[data-relink]').addEventListener('change', hint);
    /** 사전에 이미 저장된 상품명이면 새 모델로 바꿔 저장 */
    // 띄어쓰기·대소문자가 조금 달라도 찾을 때와 같은 기준으로 같은 이름이면 고침
    const fixDictionary = (raws, newCode) => relinkNames(raws, newCode, '일괄 화면에서 연결 수정');
    m.body.querySelector('[data-dorelink]').addEventListener('click', async (e) => {
      const code = m.body.querySelector('[data-relink]').value.trim();
      let t = existingOf(code);
      if (!code) { m.setError('연결할 모델코드를 고르거나, 새로 만들 모델코드를 입력해 주세요.'); return; }
      e.target.disabled = true;
      try {
        if (!t) {
          // 없는 코드 → 새 제품으로 등록
          const nv = (k) => m.body.querySelector(`[data-nf=${k}]`).value.trim();
          const item = { groupId: code.toUpperCase(), name: nv('name'), brandCode: nv('brandCode'), categoryCode: nv('categoryCode') };
          item.kind = item.categoryCode === 'CT98' ? '악세사리' : '본제품';
          if (!item.name) throw new Error('제품명을 입력해 주세요.');
          if (state.products.some((x) => x.active !== 'N' && x.name === item.name)) throw new Error(`같은 제품명이 이미 있습니다: "${item.name.slice(0, 40)}". 구별되게 고쳐 주세요.`);
          const res = await quickCreateProducts([item]);
          if (res.errors.length || !res.created.length) throw new Error(`새 제품을 등록하지 못했습니다. ${res.errors.map((x) => x.msg || x.message || x).join(' ')}`.trim());
          t = res.created[0];
          createdIds.add(t.id);
        }
        const targets = m.body.querySelector('[data-relinkall]').checked ? sameRaw : [i];
        targets.forEach((k) => Object.assign(rows[k], { productId: t.id, method: '수동선택', candidates: null, canLearn: true, learn: true }));
        const n = await fixDictionary([...new Set(targets.map((k) => rows[k].raw))], t.groupId);
        draw(); m.close();
        toast(`${targets.length}줄을 ${t.groupId}로 연결했습니다.${n ? ` 제품사전 ${n}건도 고쳤습니다.` : ''}`, 'success');
      } catch (err) { m.setError(err.message); e.target.disabled = false; }
    });
    m.body.querySelector('[data-saveprod]')?.addEventListener('click', async (e) => {
      const v = (k) => m.body.querySelector(`[data-pf=${k}]`).value.trim();
      e.target.disabled = true;
      try {
        const oldCode = p.groupId;
        const saved2 = await updateProduct(p, { ...p, groupId: v('groupId'), name: v('name'), brandCode: v('brandCode'), categoryCode: v('categoryCode') });
        let n = 0;
        if (saved2.groupId !== oldCode) n = await fixDictionary(state.dictionary.filter((d) => d.modelCode === oldCode).map((d) => d.rawName), saved2.groupId);
        draw(); m.close();
        toast(`제품 정보를 고쳤습니다 (${saved2.groupId}).${n ? ` 제품사전 ${n}건의 모델코드도 바꿨습니다.` : ''}`, 'success');
      } catch (err) { if (err.fields) m.setError(Object.values(err.fields).join(' ')); else m.setError(err.message); e.target.disabled = false; }
    });
    m.body.querySelector('[data-undoprod]')?.addEventListener('click', async (e) => {
      if (!(await confirmDialog(`${p.groupId} 제품 등록을 취소할까요? 제품은 사용 중지로 숨기고, 연결된 ${sameProd.length}줄은 미매칭으로 돌립니다.`, { confirmLabel: '등록 취소', danger: true }))) return;
      e.target.disabled = true;
      try {
        const cur = state.products.find((x) => x.id === p.id) || p;
        await fixDictionary(state.dictionary.filter((d) => d.modelCode === cur.groupId).map((d) => d.rawName), '');
        // 모델코드를 비워 두어 같은 코드로 다시 바르게 등록할 수 있게 (제품 행은 사용 중지로 남김)
        await updateProduct(cur, { ...cur, groupId: `${cur.groupId}-취소${cur.id.slice(-4)}`.slice(0, 60), active: 'N', note: `일괄 화면에서 등록 취소 (원래 모델코드 ${cur.groupId})` });
        createdIds.delete(p.id);
        sameProd.forEach((k) => Object.assign(rows[k], { productId: '', method: '미매칭', suggestModel: p.groupId, canLearn: true, learn: false }));
        draw(); m.close();
        toast(`${p.groupId} 등록을 취소했습니다. ${sameProd.length}줄이 미매칭으로 돌아갔습니다.`, 'success');
      } catch (err) { m.setError(err.message); e.target.disabled = false; }
    });
  }

  /** 이미 있는 제품인지 (모델코드 대소문자·하이픈 무시) */
  const existingOf = (code) => {
    const c = String(code || '').trim(); if (!c) return null;
    const k = compact(c);
    return state.products.find((p) => p.groupId && p.active !== 'N' && (p.groupId === c || compact(p.groupId) === k)) || null;
  };

  const isGuess = (r) => !!r.productId && CHECK_METHODS.some((x) => String(r.method).includes(x));
  /** 추정 줄 확인: 같은 상품명·같은 추정 제품끼리 한 줄로, 모델코드 칸에 추정 제품을 미리 넣음 */
  function openCheck() {
    const list = rows.filter((r) => r.include && isGuess(r));
    const groups = new Map();
    list.forEach((r) => { const k = `${r.raw}|${r.productId}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
    const drafts = [...groups.values()].map((rs) => {
      const p = state.products.find((x) => x.id === rs[0].productId);
      return { model: p?.groupId || '', currentId: p?.id || '', method: rs[0].method, name: draftName(rs[0].raw), raw: rs[0].raw, brandCode: p?.brandCode || 'BR99', categoryCode: p?.categoryCode || 'CT99', rows: rs };
    });
    return openCreate(null, { check: true, drafts });
  }

  function openCreate(target, { check = false, drafts: given = null } = {}) {
    const list = target || rows.filter((r) => r.include && !r.productId);
    // 같은 새 모델(자체코드·옵션 속 코드)끼리 묶고, 모델을 모르는 줄은 상품명마다 한 줄
    const groups = new Map();
    list.forEach((r) => {
      const model = r.suggestModel || optionValues(r.raw).map(codeIn).find(Boolean) || '';
      const key = model ? `M:${model}` : `N:${baseOf(r.raw)}|${optionValues(r.raw).join(',')}`;
      if (!groups.has(key)) groups.set(key, { model, rows: [] });
      groups.get(key).rows.push(r);
    });
    const drafts = given || [...groups.values()].map(({ model, rows: rs }) => {
      const r0 = rs[0];
      const inf = inferProduct(model || codeIn(r0.raw), [r0.raw, r0.mgmtName || ''].filter(Boolean));
      const brand = (state.codes.BRAND || []).find((b) => b.name === r0.brandText)?.code || inf.brandCode;
      const acc = /추가구성/.test(r0.method) || /ACC|악세|액세|부품|소모|필터|노즐|호스|봉투|브러시|팁|세제/i.test(`${r0.mgmtName || ''} ${r0.raw}`) || inf.categoryCode === 'CT98';
      return { model, name: draftName(r0.raw), raw: r0.raw, brandCode: brand, categoryCode: acc ? 'CT98' : inf.categoryCode, kind: acc ? '악세사리' : '본제품', rows: rs };
    });
    // 줄이 수백 개여도 멈추지 않게: 값은 drafts 에 두고 화면에는 50줄씩만 그림
    drafts.forEach((d) => { d.use = true; });
    const MP = 50; let mpage = 1;
    const exIndex = new Map();
    state.products.forEach((p) => { if (p.groupId && p.active !== 'N') { exIndex.set(p.groupId, p); exIndex.set(compact(p.groupId), p); } });
    const exOf = (code) => { const c = String(code || '').trim(); return c ? (exIndex.get(c) || exIndex.get(compact(c)) || null) : null; };
    const brandOpts = (sel) => codeOptions('BRAND', sel);
    const catOpts = (sel) => codeOptions('CATEGORY', sel);
    const hintHtml = (d) => {
      const ex = exOf(d.model);
      if (check && ex && ex.id === d.currentId) return `<span class="chip ok">추정 맞음</span> ${escapeHtml(ex.name.slice(0, 24))}`;
      if (ex) return `<span class="chip ${check ? 'warn' : 'ok'}">${check ? '다른 제품으로' : '기존 제품에 연결'}</span> ${escapeHtml(ex.name.slice(0, 24))}`;
      return String(d.model).trim() ? '<span class="chip info">새 제품으로 등록</span>' : '';
    };
    const rowHtml2 = (d, i) => {
      const ex = exOf(d.model); const dis = ex ? 'disabled' : '';
      return `<tr data-di="${i}" class="${ex ? 'exist-link' : ''}"><td><input type="checkbox" data-d="use" ${d.use ? 'checked' : ''}></td>
        <td><input class="input" data-d="model" list="exist-models" value="${escapeHtml(d.model)}" placeholder="코드 입력·검색" style="width:160px"><div class="td-sub" data-mhint>${hintHtml(d)}</div></td>
        <td><input class="input" data-d="name" value="${escapeHtml(d.name)}" style="min-width:240px" ${dis}><div class="td-sub" style="white-space:normal;max-width:360px">주문: ${escapeHtml(d.raw.slice(0, 90))}${check ? ` · <span class="match m-guess">${escapeHtml(d.method)}</span>` : ''}</div></td>
        <td><select class="input" data-d="brandCode" ${dis}>${brandOpts(d.brandCode)}</select></td>
        <td><select class="input" data-d="categoryCode" ${dis}>${catOpts(d.categoryCode)}</select></td>
        <td class="r num">${d.rows.length}</td></tr>`;
    };
    const m = openModal({
      title: check ? `추정 줄 확인 · ${drafts.length}개` : `제품 등록 · ${drafts.length}개`, wide: true,
      body: `${check ? '<p style="margin-top:0">모델코드 칸에 <strong>추정한 제품이 들어 있습니다.</strong> 맞으면 그대로 두고, 틀리면 다른 기존 제품을 검색해 고르거나 없는 코드를 써서 새 제품으로 등록하세요. 적용하면 "확인됨"으로 바뀌고 상품명을 사전에 기억합니다.</p>' : ''}<p style="margin-top:0" ${check ? 'hidden' : ''}>모델코드 칸에 <strong>이미 있는 제품의 모델코드를 고르면(검색·드롭다운) 그 제품에 연결만</strong> 하고, 없는 코드를 쓰면 새 제품으로 등록합니다. 어느 쪽이든 주문 상품명은 사전에 기억해 다음부터 자동으로 찾습니다.</p>
        <datalist id="exist-models">${state.products.filter((p) => p.groupId && p.active !== 'N').map((p) => `<option value="${escapeHtml(p.groupId)}">${escapeHtml(`${codeName('BRAND', p.brandCode)} · ${p.name.slice(0, 50)}`)}</option>`).join('')}</datalist>
        <div class="toolbar" style="padding:0 0 8px;border:0"><span data-msum class="td-sub"></span><span class="spacer"></span><span data-mskip></span></div>
        <div data-mtable></div>
        <p class="td-sub" data-dupwarn></p><div data-progress class="td-sub"></div>`,
      actions: [{ label: '취소' }, {
        label: check ? '선택한 줄 적용' : '등록하고 연결', variant: 'primary',
        async onClick({ body }) {
          const picks = drafts.filter((d) => d.use).map((d) => {
            const existing = exOf(d.model);
            return { d, existing, item: { groupId: existing ? existing.groupId : String(d.model).trim().toUpperCase(), name: String(d.name).trim(), brandCode: d.brandCode, categoryCode: d.categoryCode, kind: d.categoryCode === 'CT98' ? '악세사리' : '본제품' } };
          });
          if (!picks.length) throw new Error('등록할 줄을 고르세요.');
          const noModel = picks.filter((x) => !x.item.groupId);
          if (noModel.length) throw new Error(`모델코드가 빈 줄이 ${noModel.length}개 있습니다. 채우거나 "모델코드 빈 줄 빼기"를 눌러 주세요. (예: ${noModel.slice(0, 3).map((x) => x.item.name.slice(0, 20)).join(', ')})`);
          const creates = picks.filter((x) => !x.existing);
          const seenN = new Set(); const dupName = creates.map((x) => x.item.name).find((n) => (seenN.has(n) ? true : (seenN.add(n), false)));
          if (dupName) throw new Error(`새로 만들 제품 중 제품명이 같은 줄이 있습니다: "${dupName.slice(0, 40)}". 구별되게 고쳐 주세요.`);
          // 100개씩 나눠 등록 (진행 상황 표시, 화면이 멈추지 않게)
          const prog = body.querySelector('[data-progress]');
          const res = { created: [], errors: [] };
          for (let k = 0; k < creates.length; k += 100) {
            prog.textContent = `등록하는 중 ${k} / ${creates.length}`;
            await new Promise((r) => setTimeout(r, 0));
            const part = await quickCreateProducts(creates.slice(k, k + 100).map((x) => x.item));
            res.created.push(...part.created); res.errors.push(...part.errors);
          }
          prog.textContent = '';
          res.created.forEach((p) => createdIds.add(p.id));
          const byCode = new Map(state.products.map((p) => [p.groupId, p]));
          picks.forEach(({ d, item, existing }) => {
            const p = existing || byCode.get(item.groupId);
            if (p) d.rows.forEach((r) => Object.assign(r, { productId: p.id, method: check ? (existing && existing.id === d.currentId ? '확인됨' : existing ? '확인됨 (다른 제품)' : '새로 등록') : (existing ? '기존 제품 연결' : '새로 등록'), suggestModel: '', candidates: null, canLearn: true, learn: true }));
          });
          draw();
          const linked = picks.filter((x) => x.existing).length;
          if (check) {
            const same = picks.filter((x) => x.existing && x.existing.id === x.d.currentId).length;
            toast(`추정 확인 완료: 맞음 ${same}개${linked - same ? ` · 다른 제품으로 ${linked - same}개` : ''}${res.created.length ? ` · 새 제품 등록 ${res.created.length}개` : ''}${res.errors.length ? ` (등록하지 못한 ${res.errors.length}개)` : ''}`, res.errors.length ? 'error' : 'success');
            return true;
          }
          toast(`${res.created.length ? `새 제품 ${res.created.length}개 등록` : ''}${res.created.length && linked ? ', ' : ''}${linked ? `기존 제품 ${linked}개에 연결` : ''}했습니다.${res.errors.length ? ` 등록하지 못한 ${res.errors.length}개: ${res.errors.slice(0, 5).map((x) => `${x.groupId}(${x.msg})`).join(', ')}${res.errors.length > 5 ? ' …' : ''}` : ''}`, res.errors.length ? 'error' : 'success');
          return true;
        },
      }],
    });
    const warn = () => {
      const seen = new Map(); let dup = '';
      drafts.forEach((d) => { if (!d.use || exOf(d.model)) return; const n = String(d.name).trim(); if (n && seen.has(n)) dup = n; seen.set(n, 1); });
      m.body.querySelector('[data-dupwarn]').innerHTML = dup ? `<span class="diff-neg">새로 만들 제품 중 제품명이 같은 줄이 있습니다: ${escapeHtml(dup.slice(0, 40))}</span>` : '';
    };
    const summary = () => {
      const use = drafts.filter((d) => d.use); const blank = use.filter((d) => !String(d.model).trim()).length;
      const ex = use.filter((d) => exOf(d.model)).length;
      const same = check ? use.filter((d) => exOf(d.model)?.id === d.currentId).length : 0;
      m.body.querySelector('[data-msum]').textContent = check
        ? `선택 ${use.length} / ${drafts.length}개 · 추정 맞음 ${same} · 다른 제품으로 ${ex - same} · 새 제품 ${use.length - ex - blank}${blank ? ` · 모델코드 빈 줄 ${blank}` : ''}`
        : `선택 ${use.length} / ${drafts.length}개 · 기존 제품 연결 ${ex} · 새 제품 ${use.length - ex - blank}${blank ? ` · 모델코드 빈 줄 ${blank}` : ''}`;
      m.body.querySelector('[data-mskip]').innerHTML = blank ? '<button type="button" class="btn xs" data-skipblank>모델코드 빈 줄 빼기</button>' : '';
    };
    const paint = () => {
      const pages = Math.max(1, Math.ceil(drafts.length / MP));
      mpage = Math.min(mpage, pages);
      const from = (mpage - 1) * MP;
      const pager = pages > 1 ? `<div class="pager" style="justify-content:center;gap:4px;padding:6px 0"><button class="btn sm" type="button" data-mpg="${mpage - 1}" ${mpage === 1 ? 'disabled' : ''}>이전</button><span class="td-sub">${mpage} / ${pages} 쪽</span><button class="btn sm" type="button" data-mpg="${mpage + 1}" ${mpage === pages ? 'disabled' : ''}>다음</button></div>` : '';
      m.body.querySelector('[data-mtable]').innerHTML = `${pager}<div class="table-wrap"><table class="data"><thead><tr><th><input type="checkbox" data-allpick ${drafts.every((d) => d.use) ? 'checked' : ''} title="모든 쪽 전체 선택·해제" aria-label="전체 선택"></th><th>모델코드 * <span class="td-sub">(기존 제품 검색)</span></th><th>제품명</th><th>브랜드</th><th>분류</th><th class="r">줄</th></tr></thead><tbody>
        ${drafts.slice(from, from + MP).map((d, k) => rowHtml2(d, from + k)).join('')}</tbody></table></div>${pager}`;
      summary(); warn();
    };
    paint();
    const onEdit = (e) => {
      const el = e.target.closest('[data-d]'); const tr = e.target.closest('tr[data-di]');
      if (!el || !tr) return;
      const d = drafts[Number(tr.dataset.di)]; const k = el.dataset.d;
      d[k] = k === 'use' ? el.checked : el.value;
      if (k === 'model') {
        const ex = exOf(d.model);
        tr.classList.toggle('exist-link', !!ex);
        tr.querySelector('[data-mhint]').innerHTML = hintHtml(d);
        ['name', 'brandCode', 'categoryCode'].forEach((f) => { tr.querySelector(`[data-d=${f}]`).disabled = !!ex; });
      }
      summary(); if (k !== 'brandCode' && k !== 'categoryCode') warn();
    };
    m.body.addEventListener('input', onEdit);
    m.body.addEventListener('change', (e) => {
      if (e.target.matches('[data-allpick]')) { drafts.forEach((d) => { d.use = e.target.checked; }); paint(); return; }
      onEdit(e);
    });
    m.body.addEventListener('click', (e) => {
      const pg = e.target.closest('[data-mpg]'); if (pg) { mpage = Number(pg.dataset.mpg); paint(); return; }
      if (e.target.closest('[data-skipblank]')) {
        let n = 0; drafts.forEach((d) => { if (d.use && !String(d.model).trim()) { d.use = false; n += 1; } });
        paint(); toast(`모델코드가 빈 ${n}줄은 등록에서 뺐습니다. 나머지만 등록됩니다.`, 'success');
      }
    });
    return m;
  }

  function sample() {
    if (isIn) {
      const ps = state.products.filter((p) => p.groupId).slice(0, 40);
      const pick = () => ps[Math.floor(Math.random() * ps.length)].groupId;
      return [`${pick().toLowerCase()} 10개`, `${pick()}\t5`, `${pick()} 3`, 'rps-390 4개', '없는모델 2개'].join('\n');
    }
    return sampleOrders();
  }

  box.querySelector('[data-match]').addEventListener('click', () => { files = []; mapping.innerHTML = ''; match(parsePasted(get('orders').value)); });
  box.querySelector('[data-sample]')?.addEventListener('click', () => { get('orders').value = sample(); match(parsePasted(get('orders').value)); });
  box.querySelector('[data-file]').addEventListener('change', async (e) => {
    const picked = [...e.target.files];
    e.target.value = '';
    loadFiles(picked);
  });
  // 파일을 화면 위로 끌어다 놓아도 올라감
  const dropZone = box.querySelector('.card');
  dropZone.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); dropZone.classList.add('dropping'); } });
  dropZone.addEventListener('dragleave', (e) => { if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove('dropping'); });
  dropZone.addEventListener('drop', (e) => {
    dropZone.classList.remove('dropping');
    const picked = [...(e.dataTransfer?.files || [])];
    if (!picked.length) return;
    e.preventDefault();
    loadFiles(isIn ? picked.slice(0, 1) : picked);
  });
  async function loadFiles(picked) {
    if (!picked.length) return;
    result.innerHTML = '';
    try {
      const read = [];
      for (const file of picked) read.push({ file, ...(await readTableFile(file)) });
      const cafe = read.filter((x) => { const s = x.sheets.find((sh) => sh.name === x.sheetName); return isCafe24Header(s.rows[findHeaderRow(s.rows, [CAFE24.name, CAFE24.qty])] || []); });
      if (!isIn && cafe.length === read.length) {
        files = cafe.map((x) => {
          const sheet = x.sheets.findIndex((sh) => sh.name === x.sheetName);
          const det = detectCompany(x.file.name, x.sheetName);
          return { name: x.file.name, sheets: x.sheets, sheet, company: det.code, how: det.how };
        });
        drawFiles();
        return;
      }
      if (read.length > 1) throw new Error('여러 파일을 한 번에 올리는 것은 카페24 주문 파일만 됩니다. 다른 형식은 하나씩 올려 주세요.');
      if (read[0].rows.length < 2) throw new Error('파일에 내용이 없습니다.');
      files = [];
      showMapping(read[0].rows, read[0].file.name);
    } catch (err) { toast(err.message, 'error'); }
  }
  // 위쪽 창고는 기본값: 줄에서 따로 바꾸지 않은 줄만 따라감
  get('wh').addEventListener('change', () => { rows.forEach((r) => { if (!r.whManual) r.wh = get('wh').value; }); if (rows.length) draw(); });
  get('type').addEventListener('change', () => { if (rows.length) draw(); }); // 줄마다 따로 고르지 않은 줄은 위 출고 유형을 따름
  get('company').addEventListener('change', () => rows.length && draw());
  result.addEventListener('change', (e) => {
    const tr = e.target.closest('tr[data-i]');
    if (!tr) return;
    const i = Number(tr.dataset.i); const r = rows[i];
    const f = e.target.dataset.f;
    const touched = new Set([r.productId, `#${i}`]);
    if (f === 'product') {
      const found = resolve(e.target.value);
      r.productId = found.product?.id || '';
      r.method = r.productId ? '수동선택' : '미매칭';
      r.candidates = null; r.canLearn = true; r.learn = !!r.productId;
    }
    if (f === 'qty') r.qty = Math.max(1, Math.floor(Number(e.target.value) || 1));
    if (f === 'wh') { r.wh = e.target.value; r.whManual = true; }
    if (f === 'otype') { r.otype = e.target.value; refresh(new Set([`#${rows.indexOf(r)}`])); return; }
    if (f === 'learn') { r.learn = e.target.checked; return; }
    if (f === 'include') r.include = e.target.checked;
    touched.add(r.productId); touched.delete('');
    refresh(touched);
  });
  result.addEventListener('click', async (e) => {
    const tx = e.target.closest('[data-txn]');
    if (tx) { e.preventDefault(); openTxnDetail(tx.dataset.txn); return; }
    const ov = e.target.closest('[data-override]');
    if (ov) { openOverride(Number(ov.dataset.override)); return; }
    if (e.target.closest('[data-newbatch]')) { result.innerHTML = ''; box.scrollIntoView?.({ block: 'start' }); return; }
    if (e.target.closest('[data-learnonly]')) {
      const learn = rows.filter((r) => r.learn && r.productId).map((r) => ({ rawName: r.raw, modelCode: state.products.find((p) => p.id === r.productId)?.groupId })).filter((x) => x.modelCode);
      if (!learn.length) { toast('사전에 저장할 줄이 없습니다. "사전 기억"이 체크된, 제품이 연결된 줄만 저장됩니다.', 'error'); return; }
      const btn2 = e.target.closest('[data-learnonly]'); btn2.disabled = true;
      try {
        const n = await rememberChoices(learn, isIn ? '일괄 입고 화면에서 사전만 저장' : '일괄 출고 화면에서 사전만 저장');
        rows.forEach((r) => { if (r.learn && r.productId) { r.learn = false; r.canLearn = false; r.method = '사전 일치'; } });
        draw();
        toast(`제품사전에 ${n}건을 저장했습니다 (${isIn ? '입고' : '출고'}·재고는 그대로). 제품사전 → "product_map.js 내보내기"로 받을 수 있습니다.`, 'success');
      } catch (err) { toast(err.message, 'error'); btn2.disabled = false; }
      return;
    }
    if (e.target.closest('[data-dropbad]')) { rows.forEach((r) => { if (!r.productId) r.include = false; }); draw(); return; }
    const pg = e.target.closest('[data-pg]'); if (pg) { pageNo = Number(pg.dataset.pg); draw(); result.scrollIntoView?.({ block: 'start' }); return; }
    const allInc = e.target.closest('[data-allinc]');
    if (allInc) { const on = allInc.checked; visibleIdx().forEach((i) => { if (!rows[i].dupKind) rows[i].include = on; }); draw(); return; }
    const allLearn = e.target.closest('[data-alllearn]');
    if (allLearn) { const on = allLearn.checked; visibleIdx().forEach((i) => { if (rows[i].canLearn && rows[i].productId) rows[i].learn = on; }); draw(); return; }
    if (e.target.closest('[data-onlycheck]')) { onlyCheck = e.target.closest('[data-onlycheck]').checked; pageNo = 1; draw(); return; }
    if (e.target.closest('[data-create]')) { openCreate(); return; }
    if (e.target.closest('[data-checkguess]')) { openCheck(); return; }
    const rr = e.target.closest('[data-rentrow]');
    if (rr) {
      const r = rows[Number(rr.dataset.rentrow)];
      openRentalAssign({ hint: r.raw, renter: r.person, mobile: r.phone, address: r.address, companyCode: companyOf(r), channel: r.partner || get('partner').value.trim(), orderNo: r.orderNo,
        onDone: (rental) => { Object.assign(r, { rental: { id: rental.id, code: rental.itemCode }, include: false, learn: false }); draw(); } });
      return;
    }
    const fx = e.target.closest('[data-fix]');
    if (fx) { openFix(Number(fx.dataset.fix)); return; }
    const np = e.target.closest('[data-newp]');
    if (np) { openCreate([rows[Number(np.dataset.newp)]]); return; }
    if (!e.target.closest('[data-post]')) return;
    const all = rows.filter((r) => r.include);
    // 수리 출고는 제품(모델코드) 없이도 처리: 재고는 그대로, 주문 상세에만 "수리 출고"로 기록
    const isRepairOnly = (r) => !isIn && !r.productId && (r.otype || get('type').value) === 'OUT_REPAIR';
    const repairOnly = all.filter(isRepairOnly);
    const inc = all.filter((r) => !isRepairOnly(r));
    const unmatched = inc.filter((r) => !r.productId).length;
    if (unmatched) { toast(`제품을 찾지 못한 줄이 ${unmatched}개 있습니다. 제품을 등록하거나 모델코드를 입력하거나 "포함"을 해제해 주세요.`, 'error'); return; }
    if (!isIn && all.some((r) => !companyOf(r))) { toast('출고 상호(카페24 관리자)를 선택해 주세요.', 'error'); get('company').focus(); return; }
    // 재고 부족은 처리 전에 한 번에 확인 (상호·창고·유형별로 나뉘어 확인 창이 여러 번 뜨지 않게)
    let negOk = false;
    if (!isIn) {
      const need = new Map();
      inc.forEach((r) => { const k = `${r.productId}|${r.wh}`; need.set(k, (need.get(k) || 0) + r.qty); });
      const short = [...need].map(([k, q]) => {
        const [pid, wh] = k.split('|');
        const have = state.stock.find((x) => x.productId === pid && x.warehouseId === wh)?.qty || 0;
        if (have >= q) return null;
        const p = state.products.find((x) => x.id === pid);
        return `${p?.name || pid} · ${state.warehouses.find((w) => w.id === wh)?.name || wh}: 현재 ${fmtNumber(have)}, 요청 ${fmtNumber(q)}`;
      }).filter(Boolean);
      if (short.length) {
        const list = short.slice(0, 15).join('\n') + (short.length > 15 ? `\n외 ${short.length - 15}건` : '');
        const ok = await confirmDialog(`재고가 모자라 처리하면 마이너스 재고가 됩니다 (${short.length}개 품목).\n\n${list}\n\n그래도 처리할까요? 나중에 입고나 재고조정으로 맞춰 주세요.`, { title: '재고 부족 확인', confirmLabel: '마이너스로 처리' });
        if (!ok) return;
        negOk = true;
      }
    }
    const btn = e.target; btn.disabled = true;
    const done = [];
    const doneTxns = [];
    const skipped = rows.filter((r) => !r.include);
    try {
      let orderCount = 0;
      // 상호별로 거래를 나눠 기록 (입고는 상호 하나 또는 없음)
      // 상호·창고별로 거래를 나눠 기록 (입고는 상호 하나 또는 없음)
      const groups = new Map();
      // 출고는 줄마다 고른 출고 유형별로도 나눔
      inc.forEach((r) => { const c = isIn ? get('company').value : companyOf(r); const ty = isIn ? get('type').value : (r.otype || get('type').value); const k = `${c}|${r.wh}|${ty}`; if (!groups.has(k)) groups.set(k, { co: c, wh: r.wh, ty, list: [] }); groups.get(k).list.push(r); });
      for (const [gk, { co, wh, ty, list }] of groups) {
        if (!requestIds.has(gk)) requestIds.set(gk, uuid());
        const params = {
          type: ty, warehouseId: wh, bizDate: get('bizDate').value, partner: get('partner').value.trim(),
          companyCode: co, memo: `${isIn ? '일괄 입고' : '일괄 출고'} ${list.length}줄${list[0].file ? ` (${list[0].file})` : ''}`, requestId: requestIds.get(gk),
          allowDupOrderNos: list.filter((r) => r.override && r.orderNo).map((r) => r.orderNo),
          items: list.map((r) => ({
            productId: r.productId, qty: r.qty, refNo: r.orderNo, partner: r.partner || '', memo: [r.override ? `중복 예외 출고: ${r.override}` : '', r.note, r.memo].filter(Boolean).join(' / '),
            order: isIn ? null : {
              channel: r.partner || get('partner').value.trim(), orderNo: r.orderNo, orderGroupNo: r.orderGroupNo || '', marketOrderNo: r.marketOrderNo || '',
              productName: r.raw, receiver: r.person, buyer: r.buyer || '', mobile: r.phone, phone: r.tel && r.tel !== r.phone ? r.tel : '', address: r.address, deliveryMemo: r.memo || '',
            },
          })),
        };
        const res = negOk
          ? await postOutWithOrders({ ...params, allowNegative: true })
          : await allowingNegative((neg) => (isIn ? postInOut({ ...params, allowNegative: neg }) : postOutWithOrders({ ...params, allowNegative: neg })));
        orderCount += res.orders?.length || 0;
        done.push(`${co ? codeName('COMPANY', co) : '상호 없음'}·${state.warehouses.find((w) => w.id === wh)?.name || wh} ${res.txnId}(${res.lines.length}줄)`);
        doneTxns.push({ txnId: res.txnId, co, wh, ty, n: res.lines.length, qty: list.reduce((a, r) => a + r.qty, 0) });
        list.forEach((r) => { r.include = false; r.dup = `처리됨 ${res.txnId}`; });
      }
      // 제품 없는 수리 출고: 상호별로 주문 상세에만 기록
      const repGroups = new Map();
      repairOnly.forEach((r) => { const c = companyOf(r); if (!repGroups.has(c)) repGroups.set(c, []); repGroups.get(c).push(r); });
      for (const [co, list] of repGroups) {
        const gk = `repair|${co}`;
        if (!requestIds.has(gk)) requestIds.set(gk, uuid());
        const saved = await recordOrdersOnly({
          companyCode: co, bizDate: get('bizDate').value, requestId: requestIds.get(gk),
          items: list.map((r) => ({
            qty: r.qty, refNo: r.orderNo, partner: r.partner || '', memo: r.note || '',
            order: { channel: r.partner || get('partner').value.trim(), orderNo: r.orderNo, orderGroupNo: r.orderGroupNo || '', marketOrderNo: r.marketOrderNo || '',
              productName: r.raw, receiver: r.person, buyer: r.buyer || '', mobile: r.phone, phone: r.tel && r.tel !== r.phone ? r.tel : '', address: r.address, deliveryMemo: r.memo || '' },
          })),
        });
        orderCount += saved.length;
        done.push(`${co ? codeName('COMPANY', co) : '상호 없음'} 수리 출고 ${saved.length}줄(재고 변동 없음)`);
        list.forEach((r) => { r.include = false; r.dup = '처리됨 수리 출고'; });
      }
      files.forEach((f) => rememberAdmin(f.sheets[f.sheet].name, f.company));
      const learn = inc.filter((r) => r.learn).map((r) => ({ rawName: r.raw, modelCode: state.products.find((p) => p.id === r.productId)?.groupId })).filter((x) => x.modelCode);
      // 출고는 이미 끝났으므로 사전 기억이 실패해도 결과는 그대로 보여 주고 알림만
      let learned = 0;
      if (learn.length) { try { learned = await rememberChoices(learn, isIn ? '일괄 입고 확인' : '주문 출고 확인'); } catch (e) { toast(`처리는 끝났지만 제품사전 기억은 못 했습니다: ${e.message}`, 'error'); } }
      toast(`${isIn ? '입고' : '출고'}했습니다: ${done.join(', ')}${orderCount ? ` · 주문 상세 ${orderCount}건 저장` : ''}${learned ? ` · 사전에 ${learned}건 기억` : ''}`, 'success');
      rows = []; files = []; get('orders').value = ''; mapping.innerHTML = ''; requestIds = new Map();
      result.innerHTML = doneHtml({ doneTxns, repairN: repairOnly.length, orderCount, learned, skipped });
      result.scrollIntoView?.({ block: 'start' });
    } catch (err) {
      toast(`${done.length ? `${done.join(', ')} 처리 후 ` : ''}중단: ${err.message}`, 'error');
      if (done.length) draw();
      btn.disabled = false;
    }
  });
}

export default {
  title: '입출고관리',
  render(el, params) {
    // 다른 화면(발주·하역·발주 제안)에서 품목을 넘겨 왔으면 그 탭을 먼저 엶
    current = state.draft?.tab && TAB_INFO[state.draft.tab] ? state.draft.tab : (TAB_INFO[params.get('tab')] ? params.get('tab') : current);
    let searchQ = current === 'detail' ? params.get('q') : null; // 맨 위 검색창 "주문 조회에서 더 찾기"로 들어온 검색어 (한 번만)
    el.innerHTML = `
      <div class="page-head"><div><h2 data-tabtitle></h2><p data-tabdesc></p></div></div>
      <div data-body></div>`;
    // 탭은 맨 위 묶음 탭(출고·입고·재고)이 맡음 — 같은 주소(#/transactions?tab=…)라 예전 링크도 그대로 열림
    const holder = el.querySelector('[data-body]');
    const show = () => {
      // 제목·설명·주소·왼쪽 메뉴를 지금 탭에 맞춤 (새로고침해도 같은 탭, 메뉴 표시도 따라감)
      const [title, desc] = TAB_INFO[current];
      el.querySelector('[data-tabtitle]').textContent = title;
      el.querySelector('[data-tabdesc]').textContent = desc;
      const want = `#/transactions?tab=${current}`;
      if (location.hash !== want) history.replaceState(null, '', want);
      const side = document.getElementById('sidebar'); if (side) setActiveMenu(side, '/transactions', current);
      const top = document.getElementById('topbar'); if (top) setHeaderTitle(top, title);
      // 탭마다 새 상자: 이전 탭의 클릭 처리가 남아 팝업이 겹쳐 뜨지 않게
      const body = document.createElement('div');
      holder.replaceChildren(body);
      if (current === 'in') renderEntry(body, true);
      else if (current === 'out') renderEntry(body, false);
      else if (current === 'orders') renderBulk(body, false);
      else if (current === 'bulkin') renderBulk(body, true);
      else if (current === 'detail') { renderOrderSearch(body, searchQ != null ? { q: searchQ, period: '365' } : {}); searchQ = null; }
      else renderTxnHistory(body);
    };
    show();
  },
};
