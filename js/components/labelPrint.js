// 검수 라벨 인쇄: 반품·교환 1건 = 1장. 접수번호 바코드(Code128)를 넣어 나중에 스캔으로 바로 찾음.
// 용지: A4 또는 100×150mm 라벨. 바코드 도구(JsBarcode)는 필요할 때 cdnjs에서 불러오고, 실패하면 글자로만 인쇄.
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, formatPhone } from '../utils/formatter.js';
import { codeName } from '../services/dbService.js';

const BARCODE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jsbarcode/3.11.5/JsBarcode.all.min.js';
let loading = null;
export function loadBarcode() {
  if (window.JsBarcode) return Promise.resolve(window.JsBarcode);
  if (!loading) {
    loading = new Promise((resolve) => {
      const s = document.createElement('script');
      const done = () => resolve(window.JsBarcode || null);
      const timer = setTimeout(done, 6000);
      s.src = BARCODE_URL; s.onload = () => { clearTimeout(timer); done(); }; s.onerror = () => { clearTimeout(timer); loading = null; resolve(null); };
      document.head.append(s);
    });
  }
  return loading;
}

const SIZES = { a4: { page: 'A4', w: '190mm', h: '270mm', font: '13pt' }, label: { page: '100mm 150mm', w: '92mm', h: '142mm', font: '10pt' } };

function labelHtml(r) {
  const p = state.products.find((x) => x.id === r.productId);
  const row = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
  return `<section class="qc-label">
    <header><div><div class="qc-title">검수 · INSPECTION</div><div class="qc-no">${escapeHtml(r.id)}</div></div><svg class="qc-bar" data-code="${escapeHtml(r.id)}"></svg></header>
    <table>
      ${row('구분', `<strong>${escapeHtml(r.type)}</strong> · ${escapeHtml(codeName('COMPANY', r.companyCode))} ${escapeHtml(r.channel || '')}`)}
      ${row('접수일', escapeHtml(r.acceptDate))}
      ${row('제품', `<strong>${escapeHtml(p?.groupId || '')}</strong> ${escapeHtml(r.productName || p?.name || '')}`)}
      ${row('수량', fmtNumber(r.qty))}
      <tr><th>시리얼(S/N)</th><td>${r.serialNo ? `<strong>${escapeHtml(r.serialNo)}</strong>` : '<span style="display:inline-block;width:60%;border-bottom:1px solid #000">&nbsp;</span>'}</td></tr>
      ${row('주문번호', escapeHtml(r.orderNo || ''))}
      ${row('고객', `${escapeHtml(r.receiver || '')} · ${escapeHtml(formatPhone(r.mobile || ''))}`)}
      ${row('주소', escapeHtml(r.address || ''))}
      ${row('사유', `<strong>${escapeHtml(codeName('RETURN_REASON', r.reasonCode) || '')}</strong>`)}
    </table>
    <div class="qc-reason"><div class="qc-k">상세사유</div><div>${escapeHtml(r.reason || '–')}</div></div>
    <div class="qc-reason en"><div class="qc-k">Reason (EN)</div><div>${escapeHtml(r.reasonEn || '–')}</div></div>
    <div class="qc-memo"><div class="qc-k">검수 메모</div><div class="qc-lines"></div></div>
  </section>`;
}

/** list = 반품교환 행들, size = 'a4' | 'label' */
export async function printRmaLabels(list, size = 'a4') {
  const sz = SIZES[size] || SIZES.a4;
  document.getElementById('print-area')?.remove();
  document.getElementById('print-style')?.remove();
  const style = document.createElement('style');
  style.id = 'print-style';
  style.textContent = `@page { size: ${sz.page}; margin: 5mm; }
    #print-area { display: none; }
    @media print { body > *:not(#print-area) { display: none !important; } #print-area { display: block; } }
    #print-area .qc-label { width: ${sz.w}; height: ${sz.h}; box-sizing: border-box; border: 1.5px solid #000; padding: 4mm; font-size: ${sz.font}; color: #000; font-family: "Noto Sans KR", Pretendard, sans-serif; page-break-after: always; break-after: page; display: flex; flex-direction: column; gap: 2.5mm; overflow: hidden; }
    #print-area header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1.5px solid #000; padding-bottom: 2mm; }
    #print-area .qc-title { font-size: .8em; letter-spacing: .05em; }
    #print-area .qc-no { font-size: 1.8em; font-weight: 800; }
    #print-area .qc-bar { height: 16mm; max-width: 55%; }
    #print-area table { width: 100%; border-collapse: collapse; }
    #print-area th { text-align: left; width: 22%; font-weight: 600; vertical-align: top; padding: .6mm 0; }
    #print-area td { padding: .6mm 0; word-break: break-all; }
    #print-area .qc-reason { border: 1px solid #000; padding: 2mm; min-height: 12mm; white-space: pre-wrap; }
    #print-area .qc-reason.en { font-style: italic; }
    #print-area .qc-k { font-size: .75em; font-weight: 700; margin-bottom: 1mm; }
    #print-area .qc-memo { flex: 1; border: 1px dashed #000; padding: 2mm; }
    #print-area .qc-lines { height: 100%; background: repeating-linear-gradient(transparent 0 7mm, #999 7mm calc(7mm + .3px)); }`;
  const area = document.createElement('div');
  area.id = 'print-area';
  area.innerHTML = list.map(labelHtml).join('');
  document.head.append(style);
  document.body.append(area);
  const JsBarcode = await loadBarcode();
  area.querySelectorAll('.qc-bar').forEach((svg) => {
    if (JsBarcode) { try { JsBarcode(svg, svg.dataset.code, { format: 'CODE128', displayValue: false, margin: 0, height: 50, width: 2 }); return; } catch { /* 글자로 */ } }
    svg.outerHTML = `<div style="font:700 1.2em monospace">${escapeHtml(svg.dataset.code)}</div>`;
  });
  const cleanup = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
  return area;
}
