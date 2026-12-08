// 자산 라벨 인쇄: 자산 1개 = 라벨 1장. 바코드(Code128, 스캐너용) + QR(휴대폰 카메라로 찍으면 자산 현황 화면이 열림)
// 용지: 100×60mm 라벨지 또는 A4 한 장에 8칸
import { state } from '../core/state.js';
import { escapeHtml, dateString } from '../utils/formatter.js';
import { codeName } from '../services/dbService.js';
import { loadBarcode } from './labelPrint.js';
import qrcode from '../vendor/qrcode.js';

/** 휴대폰으로 QR을 찍으면 열리는 주소 (이 프로그램 주소 + 자산 번호) */
export const assetUrl = (id) => `${location.origin}${location.pathname}#/assets?open=${encodeURIComponent(id)}`;

function qrSvg(text) {
  try {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 2, margin: 0, scalable: true });
  } catch { return ''; }
}

function labelHtml(a) {
  const p = state.products.find((x) => x.id === a.productId);
  const wh = state.warehouses.find((w) => w.id === a.warehouseId)?.name || '';
  return `<section class="as-label">
    <div class="as-left">
      <div class="as-title">PROPEL 자산</div>
      <div class="as-id">${escapeHtml(a.id)}</div>
      <svg class="as-bar" data-code="${escapeHtml(a.id)}"></svg>
      <div class="as-model">${escapeHtml(p?.groupId || '')}</div>
      <div class="as-name">${escapeHtml((p?.name || '').slice(0, 60))}</div>
      <div class="as-meta">${escapeHtml(codeName('ASSET_STATUS', a.status))}${wh ? ` · ${escapeHtml(wh)}` : ''}${a.identifier ? ` · ${escapeHtml(a.identifier)}` : ''}</div>
      <div class="as-meta">등록 ${escapeHtml(String(a.createdAt || '').slice(0, 10))} · 출력 ${dateString()}</div>
    </div>
    <div class="as-right"><div class="as-qr">${qrSvg(assetUrl(a.id))}</div><div class="as-hint">휴대폰으로 찍으면<br>현황 보기</div></div>
  </section>`;
}

/** list = 자산 행들, size = 'label'(100×60mm) | 'a4'(8칸) */
export async function printAssetLabels(list, size = 'label') {
  document.getElementById('print-area')?.remove();
  document.getElementById('print-style')?.remove();
  const a4 = size === 'a4';
  const style = document.createElement('style');
  style.id = 'print-style';
  style.textContent = `@page { size: ${a4 ? 'A4' : '100mm 60mm'}; margin: ${a4 ? '10mm' : '0'}; }
    #print-area { display: none; }
    @media print { body > *:not(#print-area) { display: none !important; } #print-area { display: ${a4 ? 'grid' : 'block'}; } }
    #print-area { grid-template-columns: repeat(2, 95mm); grid-auto-rows: 66mm; gap: 2mm 0; }
    #print-area .as-label { width: ${a4 ? '93mm' : '100mm'}; height: ${a4 ? '64mm' : '60mm'}; box-sizing: border-box; padding: 3mm; display: flex; gap: 3mm; color: #000;
      font: 8.5pt "Noto Sans KR", Pretendard, "Malgun Gothic", sans-serif; overflow: hidden; ${a4 ? 'border: 1px dashed #888;' : 'page-break-after: always; break-after: page;'} break-inside: avoid; }
    #print-area .as-left { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: .8mm; }
    #print-area .as-title { font-size: 7pt; letter-spacing: .05em; }
    #print-area .as-id { font-size: 16pt; font-weight: 800; line-height: 1.1; }
    #print-area .as-bar { height: 11mm; width: 100%; }
    #print-area .as-model { font-weight: 800; font-size: 10.5pt; }
    #print-area .as-name { font-size: 8pt; line-height: 1.25; max-height: 2.6em; overflow: hidden; }
    #print-area .as-meta { font-size: 7.5pt; }
    #print-area .as-right { width: 30mm; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1mm; }
    #print-area .as-qr svg { width: 28mm; height: 28mm; display: block; }
    #print-area .as-hint { font-size: 6.5pt; text-align: center; line-height: 1.2; }`;
  const area = document.createElement('div');
  area.id = 'print-area';
  area.innerHTML = list.map(labelHtml).join('');
  document.head.append(style);
  document.body.append(area);
  const JsBarcode = await loadBarcode();
  area.querySelectorAll('.as-bar').forEach((svg) => {
    if (JsBarcode) { try { JsBarcode(svg, svg.dataset.code, { format: 'CODE128', displayValue: false, margin: 0, height: 40, width: 1.6 }); return; } catch { /* 글자로 */ } }
    svg.outerHTML = `<div style="font:700 11pt monospace">${escapeHtml(svg.dataset.code)}</div>`;
  });
  const cleanup = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
  return area;
}
