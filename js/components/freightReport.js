// 반품·교환 배송비 정리표 인쇄 → 인쇄 창에서 "PDF로 저장"
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { codeName } from '../services/dbService.js';
import { freightSummary, claimStatus, receiptPreviewUrl } from '../services/freightService.js';

const won = (n) => (n ? fmtNumber(n) : '–');

/** list: 반품·교환 건 (화면에 보이는 것 또는 고른 것), opts.title: 부제 (필터 설명) */
export async function printFreightReport(list, opts = {}) {
  const rows = list.map((r) => ({ r, s: freightSummary(r) }));
  const sum = (f) => rows.reduce((a, x) => a + (Number(f(x)) || 0), 0);
  const total = sum((x) => x.s.total);
  const claim = sum((x) => (x.r.claimTo || x.r.claimAmount ? (x.r.claimAmount || x.s.total) : 0));
  const settled = sum((x) => x.r.settledAmount);
  const unclaimed = rows.filter((x) => claimStatus(x.r) === '미청구').length;
  const noReceipt = sum((x) => x.s.noReceipt.length);

  const summaryRows = rows.map(({ r, s }) => `<tr>
      <td>${escapeHtml(r.id)}</td><td>${escapeHtml(r.acceptDate || '')}</td><td>${escapeHtml(codeName('COMPANY', r.companyCode))}</td>
      <td>${escapeHtml(r.type)}</td><td>${escapeHtml(r.receiver || '')}</td><td class="wrap">${escapeHtml((r.productName || '').slice(0, 40))}</td>
      <td class="n">${won(s.byKind.출고)}</td><td class="n">${won(s.byKind.회수)}</td><td class="n">${won(s.byKind.재출고)}</td><td class="n">${won(s.byKind.기타)}</td>
      <td class="n b">${won(s.total)}</td><td class="c">${s.withAmount ? `${s.receipts}/${s.withAmount}` : '–'}</td>
      <td>${escapeHtml(r.claimTo || '')}</td><td>${escapeHtml(claimStatus(r))}</td><td class="n">${won(r.settledAmount)}</td></tr>`).join('');

  const detail = rows.filter((x) => x.s.lines.length).map(({ r, s }) => `<tr class="grp"><td colspan="7">${escapeHtml(r.id)} · ${escapeHtml(r.type)} · ${escapeHtml(r.receiver || '')} · ${escapeHtml((r.productName || '').slice(0, 40))} · ${escapeHtml(codeName('RETURN_REASON', r.reasonCode))}</td></tr>
    ${s.lines.map((l) => `<tr><td>${escapeHtml(l.kind)}</td><td class="n">${won(l.amount)}</td><td>${escapeHtml(l.date || '')}</td><td>${escapeHtml(l.carrier || '')}</td><td>${escapeHtml(l.trackingNo || '')}</td>
      <td>${l.fileLink ? `<a href="${escapeHtml(l.fileLink)}">${escapeHtml(l.fileName || '영수증')}</a>` : (l.amount ? '<span class="warn">영수증 없음</span>' : '')}</td><td class="wrap">${escapeHtml(l.memo || '')}</td></tr>`).join('')}`).join('');

  // 한 건 청구 자료: 청구 정보 + 영수증 사진을 같이 넣음
  const one = list.length === 1 ? list[0] : null;
  const claimInfo = one ? `<table class="kv"><tr><th>접수번호</th><td>${escapeHtml(one.id)}</td><th>구분</th><td>${escapeHtml(one.type)}</td><th>접수일</th><td>${escapeHtml(one.acceptDate || '')}</td></tr>
    <tr><th>상호</th><td>${escapeHtml(codeName('COMPANY', one.companyCode))}</td><th>주문번호</th><td>${escapeHtml(one.orderNo || '')}</td><th>수령인</th><td>${escapeHtml(one.receiver || '')}</td></tr>
    <tr><th>시리얼(S/N)</th><td colspan="5">${escapeHtml(one.serialNo || '')}</td></tr>
    <tr><th>제품</th><td colspan="3" class="wrap">${escapeHtml(one.productName || '')}</td><th>사유</th><td class="wrap">${escapeHtml([codeName('RETURN_REASON', one.reasonCode), one.reason].filter(Boolean).join(' · '))}</td></tr>
    <tr><th>청구처</th><td>${escapeHtml(one.claimTo || '')}</td><th>청구 금액</th><td>${one.claimAmount || one.claimTo ? `${fmtNumber(one.claimAmount || freightSummary(one).total)}원` : '– (청구처 미입력)'}</td><th>청구 상태</th><td>${escapeHtml(claimStatus(one))}${one.claimDate ? ` (${escapeHtml(one.claimDate)})` : ''}</td></tr></table>` : '';
  let pics = '';
  if (opts.images) {
    const withFile = rows.flatMap(({ r, s }) => s.lines.filter((l) => l.fileId).map((l) => ({ r, l })));
    const imgs = await Promise.all(withFile.map(async ({ r, l }) => {
      const cap = `${escapeHtml(r.id)} · ${escapeHtml(l.kind)} 배송비 ${fmtNumber(l.amount)}원 · ${escapeHtml(l.date || '')}`;
      if (l.fileType === 'application/pdf') return `<figure><div class="pdfnote">PDF 영수증 — <a href="${escapeHtml(l.fileLink)}">${escapeHtml(l.fileName)}</a></div><figcaption>${cap}</figcaption></figure>`;
      const url = await receiptPreviewUrl(l);
      return url ? `<figure><img src="${url}" alt=""><figcaption>${cap}</figcaption></figure>` : `<figure><div class="pdfnote"><a href="${escapeHtml(l.fileLink)}">${escapeHtml(l.fileName)}</a> (사진을 불러오지 못함)</div><figcaption>${cap}</figcaption></figure>`;
    }));
    if (imgs.length) pics = `<div class="pics"><h2>영수증</h2><div class="grid">${imgs.join('')}</div></div>`;
  }
  const style = document.createElement('style');
  style.textContent = `
    #print-area { display: none; }
    @media print {
      @page { size: A4 landscape; margin: 10mm; }
      body > *:not(#print-area) { display: none !important; }
      #print-area { display: block; color: #000; font: 9pt "Noto Sans KR", Pretendard, "Malgun Gothic", sans-serif; }
    }
    #print-area h1 { font-size: 15pt; margin: 0 0 1mm; }
    #print-area .sub { color: #444; margin-bottom: 4mm; }
    #print-area .tot { display: flex; gap: 6mm; margin-bottom: 5mm; flex-wrap: wrap; }
    #print-area .tot div { border: 1px solid #999; padding: 2mm 4mm; }
    #print-area .tot b { display: block; font-size: 12pt; }
    #print-area h2 { font-size: 11pt; margin: 6mm 0 2mm; }
    #print-area table { width: 100%; border-collapse: collapse; }
    #print-area th, #print-area td { border: 1px solid #bbb; padding: 1mm 1.5mm; text-align: left; white-space: nowrap; }
    #print-area th { background: #eee; }
    #print-area td.wrap { white-space: normal; }
    #print-area .n { text-align: right; font-variant-numeric: tabular-nums; }
    #print-area .c { text-align: center; }
    #print-area .b { font-weight: 700; }
    #print-area tr { break-inside: avoid; }
    #print-area tfoot td { font-weight: 700; background: #f4f4f4; }
    #print-area tr.grp td { background: #f4f4f4; font-weight: 600; }
    #print-area a { color: #000; }
    #print-area .warn { color: #b00; }
    #print-area .detail { break-before: ${one ? 'auto' : 'page'}; }
    #print-area table.kv { margin-bottom: 5mm; }
    #print-area table.kv th { width: 12%; }
    #print-area .pics { break-before: page; }
    #print-area .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; }
    #print-area figure { margin: 0; break-inside: avoid; border: 1px solid #bbb; padding: 2mm; }
    #print-area figure img { width: 100%; max-height: 120mm; object-fit: contain; display: block; }
    #print-area figcaption { margin-top: 1.5mm; font-weight: 600; }
    #print-area .pdfnote { padding: 6mm 2mm; }`;
  const area = document.createElement('div');
  area.id = 'print-area';
  area.innerHTML = `
    <h1>${one ? '반품·교환 배송비 청구 자료' : '반품·교환 배송비 정리'}</h1>
    <div class="sub">${escapeHtml(opts.title || '')} · ${fmtNumber(rows.length)}건 · 작성일 ${dateString()}</div>
    <div class="tot">
      <div>운임 합계<b>${fmtNumber(total)}원</b></div><div>청구 금액<b>${fmtNumber(claim)}원</b></div>
      <div>입금 금액<b>${fmtNumber(settled)}원</b></div><div>미청구<b>${fmtNumber(unclaimed)}건</b></div><div>영수증 빠짐<b>${fmtNumber(noReceipt)}장</b></div>
    </div>
    ${claimInfo}
    <h2>건별 요약</h2>
    <table><thead><tr><th>접수번호</th><th>접수일</th><th>상호</th><th>구분</th><th>수령인</th><th>제품</th><th>출고</th><th>회수</th><th>재출고</th><th>기타</th><th>운임 합계</th><th>영수증</th><th>청구처</th><th>청구 상태</th><th>입금</th></tr></thead>
      <tbody>${summaryRows}</tbody>
      <tfoot><tr><td colspan="6">합계</td><td class="n">${won(sum((x) => x.s.byKind.출고))}</td><td class="n">${won(sum((x) => x.s.byKind.회수))}</td><td class="n">${won(sum((x) => x.s.byKind.재출고))}</td><td class="n">${won(sum((x) => x.s.byKind.기타))}</td><td class="n">${won(total)}</td><td></td><td></td><td></td><td class="n">${won(settled)}</td></tr></tfoot></table>
    ${detail ? `<div class="detail"><h2>운임 내역 (영수증 링크 포함)</h2>
    <table><thead><tr><th>운임</th><th>금액</th><th>일자</th><th>택배사</th><th>송장번호</th><th>영수증</th><th>메모</th></tr></thead><tbody>${detail}</tbody></table></div>` : ''}${pics}`;
  document.head.append(style);
  document.body.append(area);
  // 사진이 다 뜬 뒤 인쇄
  await Promise.all([...area.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((ok) => { img.onload = ok; img.onerror = ok; }))));
  const cleanup = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
  return area;
}
