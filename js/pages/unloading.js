// 하역일정: 구글 드라이브의 하역일정 엑셀(시트 = 일정 하나)을 읽어 달력·목록으로 보여 주고,
// 바뀌면 다시 읽어 새 일정·바뀐 줄을 표시합니다. 재고는 바꾸지 않습니다("입고 초안"은 입고 화면에 품목만 넘김).
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { toast } from '../components/modal.js';
import { warehouseOptions } from '../components/formParts.js';
import { navigate } from '../core/router.js';
import { pickDriveFile } from '../components/drivePicker.js';
import {
  linkedFile, pickerApiKey, saveLinkedFile, savePickerApiKey, openDriveBook, openLocalBook, currentBook, readAllSchedules,
  hasChanged, newSheetNames, markSheetsSeen, diffAndRemember, toReceivingDraft, WATCH_MS,
} from '../services/unloadingService.js';

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (d) => { if (!d) return ''; const t = new Date(`${d}T00:00:00`); return Number.isNaN(t.getTime()) ? d : `${d.slice(5).replace('-', '/')} (${WEEK[t.getDay()]})`; };
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const VIEW_KEY = 'propel.unloading.view';
const compact = (v) => String(v || '').toUpperCase().replace(/[-_\s]/g, '');
const productByCode = (code) => { const c = compact(code); if (!c) return null; const hits = state.products.filter((p) => compact(p.groupId) === c); return hits.find((p) => p.active !== 'N') || hits[0] || null; };
/** 일정 한 줄 요약 (달력 칸·목록) */
const shortTime = (t) => String(t || '').replace(/\s*시$/, '시').replace('오전 ', '오전').replace('오후 ', '오후');
const brief = (sc) => { const ms = [...new Set(sc.items.map((i) => i.model).filter(Boolean))]; return ms.length ? `${ms[0]}${ms.length > 1 ? ` 외 ${ms.length - 1}` : ''}` : sc.sheet; };

let timer = null; let onVisible = null;
function stopWatch() { clearInterval(timer); timer = null; if (onVisible) document.removeEventListener('visibilitychange', onVisible); onVisible = null; }

export default {
  title: '하역일정',
  destroy: stopWatch,
  async render(el, params) {
    stopWatch();
    const today = dateString();
    let view = (() => { try { return localStorage.getItem(VIEW_KEY) || 'cal'; } catch { return 'cal'; } })();
    let sel = params?.get('sheet') || '';
    let month = today.slice(0, 7);
    let fresh = []; let q = ''; let onlyUpcoming = true;
    let schedules = [];
    const picks = new Map(); // `${파일 버전}|${시트}` → Map(행 → { productId, include })
    const diffs = new Map();

    el.innerHTML = `
      <div class="page-head"><div><h2>하역일정</h2><p>하역일정 엑셀을 읽어 달력과 목록으로 보여 줍니다. 사진은 받지 않고 표만 읽으며, 재고는 바뀌지 않습니다.</p></div></div>
      <div data-conn></div>
      <div data-main></div>`;
    const conn = el.querySelector('[data-conn]');
    const main = el.querySelector('[data-main]');

    // ---------- 연결 상태 ----------
    function drawConn(errMsg = '') {
      const f = linkedFile(); const b = currentBook();
      const localBtn = '<label class="btn" style="cursor:pointer">내 PC 파일 열기<input type="file" accept=".xlsx" data-local hidden></label>';
      if (state.demo) {
        conn.innerHTML = `<div class="card"><div class="card-body" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <span class="td-sub" style="flex:1;min-width:240px">데모 모드에서는 구글 드라이브에 연결할 수 없습니다. 내 PC의 하역일정 엑셀로 화면을 확인해 보세요.${b ? ` · 열린 파일: <strong>${escapeHtml(b.info.name)}</strong>` : ''}</span>${localBtn}</div></div>`;
        return;
      }
      if (f && !errMsg) {
        conn.innerHTML = `<div class="card"><div class="card-body" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <span style="flex:1;min-width:260px">연결된 파일: <strong>${escapeHtml(f.name)}</strong>
            <span class="td-sub">${b?.source === 'drive' ? ` · 마지막 수정 ${escapeHtml(String(b.info.modifiedTime).replace('T', ' ').slice(0, 16))} · ${Math.round(WATCH_MS / 60000)}분마다 바뀌었는지 확인` : b?.source === 'local' ? ` · 지금은 내 PC 파일(${escapeHtml(b.info.name)})을 보는 중` : ''}</span></span>
          <button class="btn" data-reload>다시 불러오기</button><button class="btn" data-pick>다른 파일 연결</button>${localBtn}</div></div>`;
        return;
      }
      conn.innerHTML = `<div class="card"><div class="card-head"><h3>하역일정 파일 연결</h3></div><div class="card-body">
        ${errMsg ? `<div class="notice error" style="margin-top:0">${escapeHtml(errMsg)}</div>` : ''}
        <ol class="td-sub" style="margin-top:0;line-height:1.9;padding-left:18px">
          <li>처음 한 번: Google Cloud 콘솔에서 <strong>Google Picker API</strong>를 사용 설정하고 <strong>API 키</strong>를 만들어 아래에 넣습니다.</li>
          <li><strong>드라이브에서 파일 고르기</strong>로 하역일정 엑셀을 고릅니다. 보안상 직원 계정마다 한 번씩 골라야 열립니다.</li>
          <li>그다음부터는 이 화면을 열면 자동으로 읽고, 파일이 바뀌면 다시 읽습니다.</li>
        </ol>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
          <label class="field" style="flex:1;min-width:260px;margin:0"><span>API 키 (파일 선택용)</span><input class="input" data-apikey value="${escapeHtml(pickerApiKey())}" placeholder="AIza…" autocomplete="off"></label>
          <button class="btn primary" data-pick>드라이브에서 파일 고르기</button>${localBtn}
        </div></div></div>`;
    }

    // ---------- 큰 틀 ----------
    const sorted = () => [...schedules].sort((x, y) => (y.date || '').localeCompare(x.date || '') || x.order - y.order);
    function drawMain() {
      if (!currentBook()) { main.innerHTML = ''; return; }
      const upcoming = schedules.filter((x) => x.date >= today).sort((x, y) => x.date.localeCompare(y.date));
      if (!sel) sel = (upcoming[0] || sorted()[0])?.sheet || '';
      main.innerHTML = `<div class="card" style="margin-bottom:12px"><div class="tabs" role="tablist">
          <button role="tab" data-view="cal" aria-selected="${view === 'cal'}">달력</button><button role="tab" data-view="list" aria-selected="${view === 'list'}">목록</button>
          <span class="spacer"></span><span class="td-sub" style="align-self:center;padding-right:14px">일정 ${fmtNumber(schedules.length)}개 · 다가오는 일정 ${fmtNumber(upcoming.length)}개${fresh.length ? ` · <span class="chip info">새 일정 ${fresh.length}</span>` : ''}</span></div></div>
        ${view === 'cal'
    ? '<div class="card" data-cal></div><div data-detail style="margin-top:12px"></div>'
    : `<div class="split" style="grid-template-columns:minmax(220px,300px) minmax(0,1fr);align-items:start"><div class="card" data-listcard></div><div data-detail></div></div>`}`;
      if (view === 'cal') drawCal(); else drawList();
      drawDetail();
    }

    // ---------- 달력 ----------
    function drawCal() {
      const box = main.querySelector('[data-cal]'); if (!box) return;
      const [y, m] = month.split('-').map(Number);
      const first = new Date(y, m - 1, 1); const days = new Date(y, m, 0).getDate();
      const byDay = new Map();
      schedules.forEach((sc) => { if (sc.date?.startsWith(month)) { const k = sc.date; (byDay.get(k) || byDay.set(k, []).get(k)).push(sc); } });
      const cells = [];
      for (let i = 0; i < first.getDay(); i += 1) cells.push('<div class="ucal-cell empty"></div>');
      for (let d = 1; d <= days; d += 1) {
        const key = `${month}-${String(d).padStart(2, '0')}`; const dow = (first.getDay() + d - 1) % 7;
        const list = (byDay.get(key) || []).sort((a, b) => a.order - b.order);
        cells.push(`<div class="ucal-cell${key === today ? ' today' : ''}${key < today ? ' past' : ''}">
          <div class="ucal-day" style="${dow === 0 ? 'color:var(--danger)' : dow === 6 ? 'color:#1769C2' : ''}">${d}</div>
          ${list.map((sc) => `<a href="#/unloading?sheet=${encodeURIComponent(sc.sheet)}" data-sheet="${escapeHtml(sc.sheet)}" class="ucal-ev${sc.sheet === sel ? ' sel' : ''}" title="${escapeHtml(`${sc.title}\n${sc.container}\n${sc.items.map((i) => `${i.model || i.name} ${i.qtyRaw}`).join(', ')}`)}">
            <strong>${escapeHtml(shortTime(sc.time) || '')} ${escapeHtml(sc.warehouse?.name || String(sc.place || '').split(' ')[0])}</strong>${fresh.includes(sc.sheet) ? ' <span class="chip info">새</span>' : ''}
            <span>${escapeHtml(brief(sc))}</span></a>`).join('')}</div>`);
      }
      const inMonth = schedules.filter((sc) => sc.date?.startsWith(month)).length;
      const noDate = schedules.filter((sc) => !sc.date).length;
      box.innerHTML = `<div class="card-head" style="gap:8px;flex-wrap:wrap">
          <button class="btn sm" data-month="-1" aria-label="이전 달">◀</button><h3 style="margin:0;min-width:110px;text-align:center">${y}년 ${m}월</h3><button class="btn sm" data-month="1" aria-label="다음 달">▶</button>
          <button class="btn sm" data-month="0">오늘</button><span class="spacer"></span><span class="td-sub">이번 달 하역 ${fmtNumber(inMonth)}건${noDate ? ` · 날짜를 못 읽은 시트 ${noDate}개는 목록에서` : ''}</span></div>
        <div class="ucal">${WEEK.map((w, i) => `<div class="ucal-head" style="${i === 0 ? 'color:var(--danger)' : i === 6 ? 'color:#1769C2' : ''}">${w}</div>`).join('')}${cells.join('')}</div>`;
    }

    // ---------- 목록 ----------
    function drawList(keepFocus = false) {
      const card = main.querySelector('[data-listcard]'); if (!card) return;
      const all = sorted();
      const upcoming = all.filter((s) => s.date && s.date >= today);
      let shown = onlyUpcoming && upcoming.length ? upcoming : all;
      if (q) { const k = q.toLowerCase(); shown = all.filter((s) => [s.sheet, s.title, s.container, ...s.items.map((i) => `${i.model} ${i.name}`)].join(' ').toLowerCase().includes(k)); }
      card.innerHTML = `<div class="card-body" style="padding-bottom:6px;display:flex;flex-direction:column;gap:8px">
          <input class="input" type="search" data-q value="${escapeHtml(q)}" placeholder="모델번호·제품명·시트 이름 검색">
          <label class="td-sub"><input type="checkbox" data-upcoming ${onlyUpcoming ? 'checked' : ''}> 오늘 이후 일정만 (${fmtNumber(upcoming.length)}개)</label>
        </div>
        <div style="max-height:640px;overflow:auto">${shown.map((s) => `<a href="#/unloading?sheet=${encodeURIComponent(s.sheet)}" data-sheet="${escapeHtml(s.sheet)}" class="list-row" style="display:flex;gap:8px;align-items:center;padding:9px 16px;text-decoration:none;color:inherit;${s.sheet === sel ? 'background:#E7F6EE;' : ''}">
            <div style="flex:1;min-width:0"><div class="td-main">${escapeHtml(dayLabel(s.date) || '날짜 없음')} ${escapeHtml(s.time || '')}${s.warehouse ? ` · ${escapeHtml(s.warehouse.name)}` : ''}</div>
            <div class="td-sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(brief(s))} · ${escapeHtml(s.sheet)}</div></div>
            ${fresh.includes(s.sheet) ? '<span class="chip info">새 일정</span>' : ''}${s.date === today ? '<span class="chip ok">오늘</span>' : s.date > today ? '<span class="chip warn">예정</span>' : ''}</a>`).join('') || '<div class="td-sub" style="padding:12px 16px">맞는 일정이 없습니다.</div>'}</div>`;
      if (keepFocus) { const i = card.querySelector('[data-q]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    }

    // ---------- 일정 상세 ----------
    function pickState(sc) {
      const b = currentBook(); const k = `${b.key}|${sc.sheet}`;
      if (!picks.has(k)) picks.set(k, new Map(sc.items.map((i) => [i.row, { productId: i.product?.id || '', include: i.exact && i.qty > 0 }])));
      return picks.get(k);
    }
    function drawDetail() {
      const box = main.querySelector('[data-detail]'); if (!box) return;
      const sc = schedules.find((x) => x.sheet === sel);
      if (!sc) { box.innerHTML = view === 'cal' ? '<div class="card"><div class="card-body td-sub">달력에서 일정을 누르면 품목이 여기에 나옵니다.</div></div>' : ''; return; }
      const b = currentBook();
      const fileId = b.source === 'drive' ? b.info.id : `local:${b.info.name}`;
      const dk = `${b.key}|${sel}`;
      if (!diffs.has(dk)) { const d = diffAndRemember(fileId, sc); diffs.set(dk, { ...d, marks: Object.fromEntries(sc.items.map((i) => [i.row, i.change])) }); }
      const diff = diffs.get(dk);
      const ps = pickState(sc);
      const changed = sc.items.filter((i) => diff.marks[i.row]).length;
      const total = sc.items.reduce((a, i) => a + (i.qty || 0), 0);
      const included = sc.items.filter((i) => ps.get(i.row).include && ps.get(i.row).productId && i.qty > 0);
      const chip = (i) => {
        const pk = ps.get(i.row); const p = state.products.find((x) => x.id === pk.productId);
        if (p && pk.productId !== i.product?.id) return '<span class="match m-guess">직접 지정</span>';
        if (i.exact) return `<span class="match m-dict">${escapeHtml(i.method)}</span>`;
        if (i.product) return `<span class="match m-guess" title="모델번호 칸의 글이 제품 모델코드와 똑같지 않아 추정했습니다. 맞으면 '포함'을 체크하세요.">추정 · 확인</span>`;
        if (i.candidates) return `<span class="match m-none" title="${escapeHtml(i.candidates.join(', '))}">후보 ${i.candidates.length}개</span>`;
        return '<span class="match m-none" title="부품·소모품처럼 제품마스터에 없는 품목입니다. 입고하려면 모델코드를 입력하세요.">제품 없음</span>';
      };
      box.innerHTML = `<div class="card"><div class="card-head" style="flex-wrap:wrap;gap:8px"><h3 style="margin:0">${escapeHtml(dayLabel(sc.date) || '날짜 없음')}${sc.time ? ` · ${escapeHtml(sc.time)}` : ''} · ${escapeHtml(sc.place || sc.warehouse?.name || '')}</h3>
          <span class="spacer"></span><span class="td-sub">시트 ${escapeHtml(sc.sheet)}</span></div>
        <div class="card-body">
          <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:10px">
            ${sc.container ? `<div><div class="td-sub">차량·구성</div><strong>${escapeHtml(sc.container)}</strong></div>` : ''}
            <div><div class="td-sub">품목 · 수량</div><strong class="num">${fmtNumber(sc.items.length)}품목 · ${fmtNumber(total)}개</strong></div>
            ${sc.people.length ? `<div><div class="td-sub">하역 인원</div>${sc.people.map((p) => `<span class="chip mute" style="margin:2px 4px 0 0">${escapeHtml(p)}</span>`).join('')}</div>` : ''}
          </div>
          ${changed || diff.removed.length ? `<div class="notice warn">지난번 본 뒤 바뀐 줄 ${changed}개${diff.removed.length ? ` · 빠진 줄: ${escapeHtml(diff.removed.join(', '))}` : ''} (노란 줄)</div>` : ''}
          ${sc.warnings.map((w) => `<div class="notice warn">${escapeHtml(w)}</div>`).join('')}
          ${sc.sections.map((s) => `${s.name ? `<h4 style="margin:14px 0 6px">${escapeHtml(s.name)}</h4>` : ''}
            <div class="table-wrap"><table class="data"><thead><tr><th style="width:44px">포함</th><th>제품명</th><th>모델번호</th><th>입고할 제품</th><th class="r">수량</th><th class="r">카톤/팔레트</th><th>비고</th></tr></thead><tbody>
            ${s.items.map((i) => { const pk = ps.get(i.row); const p = state.products.find((x) => x.id === pk.productId); const mk = diff.marks[i.row];
    return `<tr style="${mk ? 'background:#FFF6DD' : ''}">
              <td><input type="checkbox" data-inc="${i.row}" ${pk.include ? 'checked' : ''} ${p && i.qty > 0 ? '' : 'disabled'} aria-label="입고 초안에 포함"></td>
              <td>${escapeHtml(i.name)}${mk === 'new' ? ' <span class="chip warn">추가</span>' : mk === 'changed' ? ' <span class="chip warn">변경</span>' : ''}</td>
              <td class="td-main">${escapeHtml(i.model)}</td>
              <td style="min-width:200px">${chip(i)}<div style="margin-top:4px"><input class="input" style="max-width:180px;padding:4px 8px" list="unload-products" data-prod="${i.row}" value="${escapeHtml(p ? p.groupId : '')}" placeholder="모델코드 입력" aria-label="입고할 제품 모델코드"></div></td>
              <td class="r num"><strong>${i.qty != null ? fmtNumber(i.qty) : escapeHtml(i.qtyRaw)}</strong></td><td class="r num">${escapeHtml(i.cartons)}</td><td class="td-sub" style="white-space:normal;min-width:120px">${escapeHtml(i.note)}</td></tr>`; }).join('')}
            </tbody></table></div>`).join('') || '<div class="empty">이 시트에서 품목을 찾지 못했습니다.</div>'}
          <datalist id="unload-products">${state.products.filter((p) => p.active !== 'N' && p.groupId).map((p) => `<option value="${escapeHtml(p.groupId)}">${escapeHtml(p.name.slice(0, 50))}</option>`).join('')}</datalist>
          <div class="actions-bar" style="margin-top:12px">
            <span class="td-sub">입고 초안에 넣을 줄 ${fmtNumber(included.length)} / ${fmtNumber(sc.items.length)} · 모델번호와 똑같은 제품만 자동으로 체크했습니다. 추정·부품 줄은 확인 후 체크하세요.</span><span class="spacer"></span>
            <label class="field" style="min-width:140px;margin:0"><span>입고 창고</span><select class="input" data-wh>${warehouseOptions(sc.warehouse?.id)}</select></label>
            <button class="btn primary" data-draft ${included.length ? '' : 'disabled'}>입고 초안 만들기</button>
          </div>
          <p class="td-sub" style="margin-bottom:0">입고 초안은 입고 화면에 품목을 채워 넣기만 합니다. 실제로 내린 수량을 확인하고 "입고 처리"를 눌러야 재고가 바뀝니다.</p>
        </div></div>`;
      box.querySelector('[data-draft]')?.addEventListener('click', () => {
        const items = sc.items.filter((i) => ps.get(i.row).include && ps.get(i.row).productId && i.qty > 0).map((i) => ({ productId: ps.get(i.row).productId, qty: i.qty }));
        toReceivingDraft(sc, box.querySelector('[data-wh]').value, items);
        navigate('#/transactions?tab=in');
      });
      curPicks = ps;
    }
    let curPicks = null; // 지금 보이는 일정의 줄별 선택 (아래 change 처리에서 씀)

    // ---------- 열기 · 갱신 ----------
    async function afterOpen(b, id) {
      schedules = await readAllSchedules();
      fresh = newSheetNames(id, b.sheets); markSheetsSeen(id, b.sheets);
      const s = schedules.find((x) => x.sheet === sel);
      if (sel && !s) sel = '';
      if (s?.date) month = s.date.slice(0, 7);
      drawConn(); drawMain();
    }
    async function load({ force = false, quiet = false } = {}) {
      if (!quiet) main.innerHTML = '<div class="loading"><div class="spinner"></div>하역일정 파일을 읽는 중 (사진은 받지 않습니다)</div>';
      try {
        const b = await openDriveBook({ force });
        await afterOpen(b, b.info.id);
        startWatch();
      } catch (e) {
        main.innerHTML = '';
        if (e.code === 'pick' || e.status === 404) drawConn(e.message);
        else { drawConn(); main.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
      }
    }
    function startWatch() {
      if (timer) return;
      const check = async () => {
        try {
          if (await hasChanged()) { await load({ force: true, quiet: true }); toast(`하역일정 파일이 바뀌어 다시 읽었습니다${fresh.length ? ` (새 일정 ${fresh.length}개)` : ''}.`, 'success'); }
        } catch (e) { console.warn('하역일정 변경 확인 실패 (다음 확인 때 다시 시도)', e); }
      };
      timer = setInterval(check, WATCH_MS);
      onVisible = () => { if (document.visibilityState === 'visible') check(); };
      document.addEventListener('visibilitychange', onVisible);
    }

    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-reload]')) { load({ force: true }); return; }
      const v = e.target.closest('[data-view]');
      if (v) { view = v.dataset.view; try { localStorage.setItem(VIEW_KEY, view); } catch { /* 보기 기억은 편의 기능 */ } drawMain(); return; }
      const mo = e.target.closest('[data-month]');
      if (mo) {
        const d = Number(mo.dataset.month);
        if (!d) month = today.slice(0, 7);
        else { const [y, m] = month.split('-').map(Number); const t = new Date(y, m - 1 + d, 1); month = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`; }
        drawCal(); return;
      }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        pick.disabled = true;
        try {
          const keyInput = el.querySelector('[data-apikey]');
          if (keyInput && keyInput.value.trim() !== pickerApiKey()) await savePickerApiKey(keyInput.value);
          const f = await pickDriveFile({ apiKey: pickerApiKey(), title: '하역일정 엑셀 파일 고르기', mimeTypes: XLSX_MIME });
          if (f) { await saveLinkedFile(f); toast(`${f.name}을(를) 연결했습니다.`, 'success'); sel = ''; await load({ force: true }); }
        } catch (err) { toast(err.message, 'error'); }
        pick.disabled = false;
        return;
      }
      const a = e.target.closest('[data-sheet]');
      if (a) {
        e.preventDefault(); sel = a.dataset.sheet;
        history.replaceState(null, '', `#/unloading?sheet=${encodeURIComponent(sel)}`);
        if (view === 'cal') drawCal(); else drawList();
        drawDetail();
        if (view === 'cal') main.querySelector('[data-detail]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    el.addEventListener('change', async (e) => {
      if (e.target.matches('[data-local]')) {
        const file = e.target.files[0]; e.target.value = '';
        if (!file) return;
        stopWatch();
        main.innerHTML = '<div class="loading"><div class="spinner"></div>파일을 읽는 중 (사진은 건너뜁니다)</div>';
        try { const b = await openLocalBook(file); sel = ''; await afterOpen(b, `local:${b.info.name}`); }
        catch (err) { main.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; }
      }
      if (e.target.matches('[data-upcoming]')) { onlyUpcoming = e.target.checked; drawList(); }
      // 상세 표: 포함 체크, 입고할 제품 바꾸기 (상세는 다시 그려지므로 처리는 화면 전체에 한 번만 연결)
      const inc = e.target.closest('[data-inc]');
      if (inc && curPicks) { curPicks.get(Number(inc.dataset.inc)).include = inc.checked; drawDetail(); return; }
      const pr = e.target.closest('[data-prod]');
      if (pr && curPicks) {
        const pk = curPicks.get(Number(pr.dataset.prod)); const v = pr.value.trim();
        const p = v ? productByCode(v) : null;
        if (v && !p) toast(`"${v}" 모델코드를 찾을 수 없습니다. 목록에서 골라 주세요.`, 'error');
        else if (p && p.active === 'N') toast(`${p.groupId}는 사용 중지된 제품입니다.`, 'error');
        else { pk.productId = p?.id || ''; pk.include = !!p; }
        drawDetail();
      }
    });
    el.addEventListener('input', (e) => { if (e.target.matches('[data-q]')) { q = e.target.value.trim(); drawList(true); } });

    drawConn();
    if (!state.demo && linkedFile()) await load();
    else if (currentBook()) { const b = currentBook(); await afterOpen(b, b.source === 'drive' ? b.info.id : `local:${b.info.name}`); }
  },
};
