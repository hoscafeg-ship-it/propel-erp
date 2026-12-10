// 물건 라벨 (반품·교환·AS·수리·대여·리퍼·중고·전시 공통): A4 한 장 = 물건 하나 (자를 필요 없음)
// 멀리서도 보이게: 종류·번호·모델코드를 크게, 바코드(스캐너용)와 QR(휴대폰 카메라로 찍으면 진행 상황 화면)
// 아래쪽은 손으로 적는 검수·수리 메모 칸. 라벨 번호는 처음 붙인 그대로 끝까지 씁니다.
import { escapeHtml, dateString, fmtNumber, formatPhone } from '../utils/formatter.js';
import { codeName } from '../services/dbService.js';
import { state } from '../core/state.js';
import { loadBarcode } from './labelPrint.js';
import { productOf, unitUrl, phaseLabel, loadUnits } from '../services/unitService.js';
import { compInfo, compDue, isDamage } from '../services/compensationService.js';
import { openModal, toast } from './modal.js';
import qrcode from '../vendor/qrcode.js';

function qrSvg(text) {
  try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); } catch { return ''; }
}
const e = (v) => escapeHtml(String(v ?? ''));
const row = (k, v, big = false) => (v ? `<div class="ul-k">${k}</div><div class="ul-v${big ? ' big' : ''}">${v}</div>` : '');
const blank = '<span class="ul-blank">&nbsp;</span>';

function infoRows(u, p) {
  const r = u.rma;
  if (r) {
    return [
      row('구분', `<b>${e(r.type)}</b> · ${e(codeName('COMPANY', r.companyCode))} ${e(r.channel || '')}`),
      row('접수일', e(r.acceptDate)),
      row('수량', r.qty > 1 ? `<b>${fmtNumber(r.qty)}개</b>` : '1개'),
      row('시리얼(S/N)', r.serialNo ? `<b>${e(r.serialNo)}</b>` : blank),
      row('주문번호', e(r.orderNo)),
      row('고객', `${e(r.receiver)}${r.mobile ? ` · ${e(formatPhone(r.mobile))}` : ''}`),
      row('주소', e(r.address)),
      row('사유', `<b>${e(codeName('RETURN_REASON', r.reasonCode))}</b>`, true),
      ...u.assets.filter((a) => a.state !== '종료').map((a) => row(`자산 ${e(a.id)}`, `<b>${e(codeName('ASSET_STATUS', a.status))}</b> · ${e(state.warehouses.find((w) => w.id === a.warehouseId)?.name || '')}`)),
    ].join('');
  }
  if (u.item) {
    const it = u.item;
    return [
      row('장비', `<b>${e([it.brand, it.item].filter(Boolean).join(' '))}</b>`),
      row('관리명', e(it.mgmtName)),
      row('보관 위치', e(it.location)),
      row('대여비', [it.priceDay && `1일 ${fmtNumber(it.priceDay)}원`, it.price3Day && `3일 ${fmtNumber(it.price3Day)}원`, it.priceMonth && `월 ${fmtNumber(it.priceMonth)}원`].filter(Boolean).join(' · ')),
      row('보증금', it.deposit ? `${fmtNumber(it.deposit)}원` : ''),
      row('택배', e(it.carrier)),
    ].join('');
  }
  const a = u.assets[0];
  return a ? [
    row('상태', `<b>${e(codeName('ASSET_STATUS', a.status))}</b>`, true),
    row('식별', e(a.identifier)),
    row('창고', e(state.warehouses.find((w) => w.id === a.warehouseId)?.name || a.warehouseId)),
    row('등록일', e(String(a.createdAt || '').slice(0, 10))),
    row('사유', e(a.reason)),
  ].join('') : '';
}

/** 파손 건: 택배사 보상 안내 (신청 전이면 "수리·폐기 금지"를 크게) */
function damageBox(r) {
  const c = compInfo(r);
  const due = compDue(r);
  if (c.hold) {
    return `<div class="ul-dmg hold"><div class="ul-dmg-t">파손 · 택배사 보상 신청 전 — 수리·폐기 금지 (보관)</div>
      <div>신고 기한 <b>${e(due?.due || '')}</b>${due ? ` (${e(due.basis)} + 14일)` : ''} · 택배사 ${blank} 사고번호 ${blank}</div></div>`;
  }
  return `<div class="ul-dmg"><div class="ul-dmg-t">파손 · 택배사 보상: ${e(c.label)}</div>
    <div>택배사 <b>${e(r.compCarrier || '')}</b>${r.compAccidentNo ? ` · 사고번호 <b>${e(r.compAccidentNo)}</b>` : ''}${r.compAppliedDate ? ` · 신청 ${e(r.compAppliedDate)}` : ''}</div></div>`;
}

function labelHtml(u) {
  const p = productOf(u);
  const model = p?.groupId || u.item?.model || '';
  const name = p?.name || u.rma?.productName || u.title || '';
  const r = u.rma;
  // 반품이 리퍼·중고 자산이 됐으면 지금 모습(리퍼)을 앞에: "리퍼 · 반품에서"
  const live = (u.rma || u.item) && u.assets.find((x) => x.state !== '종료');
  const kind = live ? `${codeName('ASSET_STATUS', live.status)} · ${u.kind}에서` : u.kind;
  return `<section class="ul-page">
    <header class="ul-head">
      <div class="ul-idbox">
        <div class="ul-kind">${e(kind)}</div>
        <div class="ul-id">${e(u.id)}</div>
        <div class="ul-model">${e(model)}</div>
        <div class="ul-name">${e(name.slice(0, 80))}</div>
      </div>
      <div class="ul-qrbox"><div class="ul-qr">${qrSvg(unitUrl(u.id))}</div><div class="ul-hint">휴대폰 카메라로 찍으면<br><b>진행 상황</b>이 열립니다</div></div>
    </header>
    <svg class="ul-bar" data-code="${e(u.id)}"></svg>
    <div class="ul-now">출력할 때 단계: <b>${e(phaseLabel(u.phase))}</b>${u.status && u.status !== phaseLabel(u.phase) ? ` · ${e(u.status.replace(new RegExp(`^${phaseLabel(u.phase)}\\s*·?\\s*`), ''))}` : ''}<span>출력 ${dateString()}</span></div>
    <div class="ul-info">${infoRows(u, p)}</div>
    ${r ? `<div class="ul-box"><div class="ul-k">상세사유</div><div class="ul-reason">${e(r.reason || '–')}</div>${r.reasonEn ? `<div class="ul-en">${e(r.reasonEn)}</div>` : ''}</div>` : ''}
    ${r && isDamage(r) ? damageBox(r) : ''}
    <div class="ul-memo"><div class="ul-k">${u.kind === '대여' ? '점검·반납 메모' : '검수·수리 메모'} (손으로 적는 칸)</div><div class="ul-lines"></div></div>
  </section>`;
}

/** units = 물건 목록. 한 물건 = A4 한 장 */
export async function printUnitLabels(units) {
  document.getElementById('print-area')?.remove();
  document.getElementById('print-style')?.remove();
  const style = document.createElement('style');
  style.id = 'print-style';
  style.textContent = `@page { size: A4; margin: 8mm; }
    #print-area { display: none; }
    @media print { body > *:not(#print-area) { display: none !important; } #print-area { display: block !important; } }
    #print-area .ul-page { width: 194mm; height: 279mm; box-sizing: border-box; border: 2px solid #000; padding: 7mm; color: #000;
      font: 14pt/1.35 "Noto Sans KR", Pretendard, "Malgun Gothic", sans-serif; display: flex; flex-direction: column; gap: 4mm;
      page-break-after: always; break-after: page; overflow: hidden; }
    #print-area .ul-page:last-child { page-break-after: auto; break-after: auto; }
    #print-area .ul-head { display: flex; gap: 6mm; align-items: flex-start; }
    #print-area .ul-idbox { flex: 1; min-width: 0; }
    #print-area .ul-kind { display: inline-block; background: #000; color: #fff; font-weight: 800; font-size: 18pt; padding: 1mm 4mm; border-radius: 2mm; }
    #print-area .ul-id { font-size: 46pt; font-weight: 900; line-height: 1.05; letter-spacing: .02em; margin-top: 2mm; }
    #print-area .ul-model { font-size: 34pt; font-weight: 900; line-height: 1.1; margin-top: 2mm; word-break: break-all; }
    #print-area .ul-name { font-size: 14pt; margin-top: 1mm; }
    #print-area .ul-qrbox { width: 52mm; text-align: center; }
    #print-area .ul-qr svg { width: 50mm; height: 50mm; display: block; margin: 0 auto; }
    #print-area .ul-hint { font-size: 10pt; line-height: 1.3; margin-top: 1.5mm; }
    #print-area .ul-bar { width: 100%; height: 20mm; }
    #print-area .ul-now { border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 2mm 0; font-size: 14pt; display: flex; gap: 4mm; }
    #print-area .ul-now span { margin-left: auto; font-size: 11pt; align-self: center; }
    #print-area .ul-info { display: grid; grid-template-columns: 34mm 1fr; column-gap: 4mm; row-gap: 1.6mm; font-size: 15pt; }
    #print-area .ul-k { font-size: 12pt; font-weight: 700; color: #000; }
    #print-area .ul-info .ul-k { padding-top: .8mm; }
    #print-area .ul-v { word-break: break-all; }
    #print-area .ul-v.big { font-size: 19pt; }
    #print-area .ul-blank { display: inline-block; width: 80%; border-bottom: 1.5px solid #000; }
    #print-area .ul-box { border: 1.5px solid #000; padding: 3mm; }
    #print-area .ul-reason { font-size: 16pt; font-weight: 600; white-space: pre-wrap; margin-top: 1mm; }
    #print-area .ul-en { font-size: 12pt; font-style: italic; margin-top: 1.5mm; }
    #print-area .ul-dmg { border: 2px solid #000; padding: 2.5mm 3mm; font-size: 13pt; }
    #print-area .ul-dmg.hold { border-width: 3.5px; }
    #print-area .ul-dmg-t { font-size: 17pt; font-weight: 900; margin-bottom: 1mm; }
    #print-area .ul-dmg .ul-blank { width: 34mm; }
    #print-area .ul-memo { flex: 1; min-height: 30mm; border: 1.5px dashed #000; padding: 3mm; display: flex; flex-direction: column; }
    #print-area .ul-lines { flex: 1; margin-top: 2mm; background: repeating-linear-gradient(transparent 0 9.6mm, #777 9.6mm 10mm); -webkit-print-color-adjust: exact; print-color-adjust: exact; }`;
  const area = document.createElement('div');
  area.id = 'print-area';
  area.innerHTML = units.map(labelHtml).join('');
  document.head.append(style);
  document.body.append(area);
  const JsBarcode = await loadBarcode();
  area.querySelectorAll('.ul-bar').forEach((svg) => {
    if (JsBarcode) { try { JsBarcode(svg, svg.dataset.code, { format: 'CODE128', displayValue: false, margin: 0, height: 70, width: 3 }); return; } catch { /* 글자로 */ } }
    svg.outerHTML = `<div style="font:800 24pt monospace;letter-spacing:.2em">${escapeHtml(svg.dataset.code)}</div>`;
  });
  const cleanup = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
  return area;
}

/** 번호(반품 R·자산 A·대여 품목코드 등)로 라벨 인쇄. 같은 물건은 한 장만 (반품에서 나온 리퍼는 처음 반품 라벨로) */
export async function printLabelsFor(ids) {
  let c = await loadUnits();
  if (ids.some((id) => !c.index.has(String(id).toUpperCase()))) c = await loadUnits(true); // 방금 만든 건
  const units = [...new Set(ids.map((id) => c.index.get(String(id).toUpperCase())).filter(Boolean))];
  if (!units.length) { toast('라벨을 만들 물건을 찾지 못했습니다.', 'error'); return; }
  if (units.length < ids.length) toast(`같은 물건이 겹쳐 ${units.length}장만 인쇄합니다 (반품에서 나온 리퍼는 처음 라벨 그대로).`, 'info');
  await printUnitLabels(units);
}

/** 라벨을 붙일 차례 (불량 입고, 대여 장비 등록, 자산 직접 등록 직후): 그 자리에서 바로 인쇄 */
export function offerLabel(ids, why = '') {
  const list = [].concat(ids).filter(Boolean);
  if (!list.length) return;
  openModal({
    title: '라벨을 붙일 차례입니다',
    body: `<p style="margin-top:0;font-size:15px">${why ? `${escapeHtml(why)}<br>` : ''}<b>${escapeHtml(list.slice(0, 6).join(', '))}${list.length > 6 ? ` 외 ${list.length - 6}개` : ''}</b> 라벨(A4 ${list.length}장)을 인쇄해서 물건에 붙여 두세요.</p>
      <p class="td-sub">이 라벨 하나로 검수·수리·판매·대여까지 끝까지 씁니다. 나중에 인쇄하려면 물건 추적 화면에서 고르면 됩니다.</p>`,
    actions: [{ label: '나중에' }, { label: `라벨 인쇄 (A4 ${list.length}장)`, variant: 'primary', submit: true, onClick: async () => { await printLabelsFor(list); return true; } }],
  });
}
