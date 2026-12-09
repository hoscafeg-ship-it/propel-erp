// 물건 라벨 (반품·수리·대여·리퍼 공통): A4 한 장에 8칸 (2열 × 4줄, 칸마다 약 95 × 66mm)
// 큰 번호 + 바코드(스캐너용) + QR(휴대폰 카메라로 찍으면 그 물건의 흐름 화면이 열림)
// 라벨 번호는 처음 붙인 그대로 끝까지 씁니다 (반품 R → 검수·수리·리퍼로 넘어가도 같은 라벨)
import { escapeHtml, dateString } from '../utils/formatter.js';
import { codeName } from '../services/dbService.js';
import { loadBarcode } from './labelPrint.js';
import { productOf, unitUrl } from '../services/unitService.js';
import qrcode from '../vendor/qrcode.js';

function qrSvg(text) {
  try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 2, margin: 0, scalable: true }); } catch { return ''; }
}

function labelHtml(u) {
  const p = productOf(u);
  const model = p?.groupId || u.item?.model || '';
  const name = p?.name || u.title || '';
  const r = u.rma;
  const meta = r
    ? [r.acceptDate, codeName('COMPANY', r.companyCode), r.receiver ? `${r.receiver.slice(0, 1)}○○` : '', codeName('RETURN_REASON', r.reasonCode)].filter(Boolean).join(' · ')
    : u.item ? [u.item.brand, u.item.location].filter(Boolean).join(' · ') : '';
  return `<section class="ul-label">
    <div class="ul-left">
      <div class="ul-kind">PROPEL · ${escapeHtml(u.kind)}</div>
      <div class="ul-id">${escapeHtml(u.id)}</div>
      <svg class="ul-bar" data-code="${escapeHtml(u.id)}"></svg>
      <div class="ul-model">${escapeHtml(model)}</div>
      <div class="ul-name">${escapeHtml(name.slice(0, 60))}</div>
      <div class="ul-meta">${escapeHtml(meta)}</div>
      <div class="ul-meta">출력 ${dateString()}</div>
    </div>
    <div class="ul-right"><div class="ul-qr">${qrSvg(unitUrl(u.id))}</div><div class="ul-hint">휴대폰으로 찍으면<br>진행 상황 보기</div></div>
  </section>`;
}

/** units = 물건 목록, skip = A4 앞쪽에서 이미 쓴 칸 수 (남은 라벨지 재사용) */
export async function printUnitLabels(units, { skip = 0 } = {}) {
  document.getElementById('print-area')?.remove();
  document.getElementById('print-style')?.remove();
  const style = document.createElement('style');
  style.id = 'print-style';
  style.textContent = `@page { size: A4; margin: 10mm; }
    #print-area { display: none; }
    @media print { body > *:not(#print-area) { display: none !important; } #print-area { display: grid !important; } }
    #print-area { grid-template-columns: repeat(2, 95mm); grid-auto-rows: 68mm; gap: 1mm 0; }
    #print-area .ul-label, #print-area .ul-empty { width: 94mm; height: 67mm; box-sizing: border-box; }
    #print-area .ul-label { padding: 4mm; display: flex; gap: 3mm; color: #000; border: 1px dashed #999; break-inside: avoid;
      font: 8.5pt "Noto Sans KR", Pretendard, "Malgun Gothic", sans-serif; overflow: hidden; }
    #print-area .ul-left { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1mm; }
    #print-area .ul-kind { font-size: 7.5pt; font-weight: 700; letter-spacing: .04em; }
    #print-area .ul-id { font-size: 20pt; font-weight: 800; line-height: 1.05; }
    #print-area .ul-bar { height: 11mm; width: 100%; }
    #print-area .ul-model { font-weight: 800; font-size: 11pt; }
    #print-area .ul-name { font-size: 8pt; line-height: 1.25; max-height: 2.6em; overflow: hidden; }
    #print-area .ul-meta { font-size: 7.5pt; }
    #print-area .ul-right { width: 32mm; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1.5mm; }
    #print-area .ul-qr svg { width: 30mm; height: 30mm; display: block; }
    #print-area .ul-hint { font-size: 6.5pt; text-align: center; line-height: 1.25; }`;
  const area = document.createElement('div');
  area.id = 'print-area';
  area.innerHTML = '<div class="ul-empty"></div>'.repeat(Math.max(0, Math.min(7, skip))) + units.map(labelHtml).join('');
  document.head.append(style);
  document.body.append(area);
  const JsBarcode = await loadBarcode();
  area.querySelectorAll('.ul-bar').forEach((svg) => {
    if (JsBarcode) { try { JsBarcode(svg, svg.dataset.code, { format: 'CODE128', displayValue: false, margin: 0, height: 40, width: 1.6 }); return; } catch { /* 글자로 */ } }
    svg.outerHTML = `<div style="font:700 12pt monospace">${escapeHtml(svg.dataset.code)}</div>`;
  });
  const cleanup = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
  return area;
}
