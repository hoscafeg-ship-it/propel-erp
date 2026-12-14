// 물건 카드: 라벨을 찍거나 번호를 누르면 뜨는 창 (PC·휴대폰 공통)
// 지금 단계 · 다음 할 일 · 처음부터 지금까지의 이력 · 관련 번호 · 라벨 인쇄
import { escapeHtml, formatPhone, dateString } from '../utils/formatter.js';
import { contactOf, lastContact, logContact, extendRental } from '../services/contactService.js';
import { openModal, toast } from './modal.js';
import { codeName } from '../services/dbService.js';
import { findUnit, detailEvents, productOf, phaseLabel, PHASES, daysSince } from '../services/unitService.js';
import { actionFor, runAction, runGiveup, syncConditional, askReason } from './unitActions.js';
import { lastUndo } from '../services/undoService.js';
import { allowingNegative } from './stockGuard.js';
import { compBlockHtml, bindCompBlock } from './compForm.js';

/** 단계 막대: 지나온 단계는 채우고 지금 단계는 강조 */
/** 고객 연락 칸: 대여 중 · 회수·입고 대기 물건 (반납 지남·교환품 회수 대기처럼 고객이 보내야 끝나는 일) */
function contactBox(u) {
  if (!['rented', 'pickup'].includes(u.phase)) return '';
  const c = contactOf(u); if (!c) return '';
  const last = lastContact(c.text);
  const tel = String(c.phone || '').replace(/[^\d+]/g, '');
  return `<div class="uv-contact">
    <div><b>${escapeHtml(c.name || '고객')}</b> ${tel ? `<a class="btn sm" href="tel:${escapeHtml(tel)}">☎ ${escapeHtml(formatPhone(c.phone))}</a>` : '<span class="td-sub">연락처 없음</span>'}
      <div class="td-sub">${last ? `마지막 연락 ${escapeHtml(last)}` : '아직 연락 기록 없음'}${c.kind === 'rental' ? ` · 반납 예정 ${escapeHtml(c.ref.dueDate || '-')}` : ''}</div></div>
    <div class="uv-contact-acts"><button type="button" class="btn sm" data-contact>연락함 기록</button>${c.kind === 'rental' ? '<button type="button" class="btn sm" data-extend>반납일 연장</button>' : ''}</div>
  </div>`;
}

function phaseBar(u) {
  // 대여 장비는 대여 가능 → 대여 중 → (반납 이상이면) 검수 → 수리 순서 (거치지 않은 단계가 지난 것처럼 칠해지지 않게)
  const flow = u.kind === '대여' ? ['ready', 'rented', 'inspect', 'repairwait', 'repair'] : ['pickup', 'inspect', 'repairwait', 'repair', 'ready', 'done'];
  const cur = flow.indexOf(u.phase);
  // 실제로 거친 단계만 칠함 (정상 입고처럼 검수·수리를 건너뛴 건은 그 칸을 비워 둠)
  const been = {
    pickup: !!u.rma, inspect: u.insps.length > 0, repairwait: u.repairs.some((s) => s.status !== '취소'), repair: u.repairs.some((s) => s.status !== '취소' && (s.partsNeed === 'N' || s.repairedDate || ['완료', '수리완료'].includes(s.status))),
    ready: u.assets.length > 0 || !!u.item, rented: u.rentals.length > 0, done: u.phase === 'done',
  };
  const steps = flow.map((k, i) => ({ k, cls: i === cur ? 'now' : i < cur ? (been[k] ? 'past' : 'skip') : '' }));
  const passed = steps.filter((x) => x.cls === 'past').length;
  return `<ol class="phase-bar">${steps.map((x) => `<li class="${x.cls}">${escapeHtml(phaseLabel(x.k))}</li>`).join('')}</ol>
    <div class="phase-mini td-sub">${passed ? `${escapeHtml(steps.filter((x) => x.cls === 'past').map((x) => phaseLabel(x.k)).join(' → '))} → ` : ''}<b>${escapeHtml(u.late && u.phase === 'rented' ? '반납 지남' : phaseLabel(u.phase))}</b></div>`;
}

/**
 * input = 라벨 번호·QR 주소·물건 객체. opts.mobile = 휴대폰 화면 (다음 할 일은 PC 화면으로 넘어가서 처리)
 */
/**
 * opts.onNext = "다음 라벨 찍기" (연달아 처리: 카드를 닫고 바로 다음 라벨 스캔)
 * opts.labelNow = 방금 개별 관리로 들어온 물건 → 맨 위에 "라벨을 붙일 차례" 안내
 */
// 열린 물건 카드는 하나만 (QR을 연달아 찍어도 겹겹이 쌓이지 않게). 휴대폰 뒤로가기 = 카드 닫기
let current = null; let byBack = false; let pendingBack = null;
if (typeof window !== 'undefined' && !window.__unitCardNav) {
  window.__unitCardNav = true;
  window.addEventListener('popstate', () => { if (current) { byBack = true; current.close(); byBack = false; } });
  window.addEventListener('hashchange', () => { if (current) current.close(); }); // 다른 화면으로 가면 카드도 닫힘
}

export async function openUnit(input, { mobile = false, onPc = null, onChanged = null, onNext = null, labelNow = false } = {}) {
  let u = typeof input === 'object' ? input : null;
  if (!u) {
    try { u = await findUnit(input, { force: true }); } catch (e) { toast(e.message, 'error'); return null; }
    if (!u) { toast(`"${String(input).slice(0, 40)}" 라벨에 해당하는 물건을 찾지 못했습니다.`, 'error'); return null; }
  }
  if (pendingBack) await pendingBack; // 방금 닫은 카드의 뒤로가기 기록 정리가 끝난 뒤에 새 카드
  const p = productOf(u);
  const r = u.rma;
  const row = (k, v) => (v ? `<div class="uv-row"><span>${k}</span><b>${escapeHtml(String(v))}</b></div>` : '');
  const act = actionFor(u);
  const undo = lastUndo(u);
  const ids = [r?.id, ...u.insps.map((q) => q.id), ...u.repairs.map((s) => s.id), ...u.assets.map((a) => a.id), ...u.rentals.map((x) => x.id)].filter(Boolean);
  const m = openModal({
    title: `${u.kind} ${u.id}`,
    wide: !mobile,
    body: `<div class="uv">
      <div class="uv-head">
        <div><div class="uv-model">${escapeHtml(p?.groupId || u.item?.model || '')}</div><div class="uv-name">${escapeHtml(p?.name || u.title || '')}</div></div>
        <span class="uv-phase ph-${u.phase}${u.late ? ' late' : ''}">${escapeHtml(u.late && u.phase === 'rented' ? '반납 지남' : phaseLabel(u.phase))}</span>
      </div>
      ${phaseBar(u)}
      ${labelNow ? '<div class="uv-labelnow"><div><b>라벨을 붙일 차례입니다</b><div class="td-sub">이 라벨 하나로 검수·수리·판매까지 끝까지 씁니다.</div></div><button type="button" class="btn primary" data-labelnow>라벨 인쇄 (A4)</button></div>' : ''}
      <div class="uv-status"><strong>지금:</strong> ${escapeHtml(u.status)}${u.last ? ` <span class="td-sub">· 마지막 변화 ${escapeHtml(u.last.slice(0, 10))} (${daysSince(u.last)}일 전)</span>` : ''}</div>
      ${contactBox(u)}
      ${r ? compBlockHtml(r, { offer: true }) : ''}
      ${act ? `<div class="uv-act" data-act><h3>여기서 바로: ${escapeHtml(act.title)}</h3>${act.html}
        ${act.key !== 'none' ? '<div class="uv-act-foot"><span class="form-error" data-err></span><button type="button" class="btn primary" data-run>처리하기</button></div>' : ''}${act.after || ''}</div>` : ''}
      ${u.next.length ? `<div class="uv-next">${u.next.map((n) => `<a class="btn ${act && act.key !== 'none' ? '' : mobile && onNext ? '' : 'primary'}" href="${escapeHtml(n.href)}" data-go>${act && act.key !== 'none' && mobile ? 'PC 화면에서 자세히' : escapeHtml(n.label)}</a>`).join('')}${mobile ? '<span class="td-sub">PC 화면으로 넘어갑니다</span>' : ''}</div>` : ''}
      <div class="uv-grid">
        <div>
          <h3 class="section-title">진행 이력</h3>
          <ol class="uv-timeline" data-tl>${timeline(u.events)}</ol>
        </div>
        <div>
          ${undo ? `<div class="uv-undo"><span class="td-sub">잘못 처리했나요?</span> <button type="button" class="btn sm" data-undo>↶ ${escapeHtml(undo.label)}</button></div>` : ''}
          <h3 class="section-title">정보</h3>
          <div class="uv-info">
            ${r ? `${row('접수', `${r.acceptDate} · ${codeName('COMPANY', r.companyCode)} ${r.channel || ''}`)}${row('고객', r.receiver)}${row('주문번호', r.orderNo)}${row('사유', [codeName('RETURN_REASON', r.reasonCode), r.reason].filter(Boolean).join(' · '))}${row('시리얼', r.serialNo)}${row('수량', r.qty > 1 ? `${r.qty}개` : '')}` : ''}
            ${u.item ? `${row('장비', [u.item.brand, u.item.item, u.item.model].filter(Boolean).join(' '))}${row('위치', u.item.location)}${row('장비 상태', u.item.condition)}${row('대여비(하루)', u.item.priceDay ? `${Number(u.item.priceDay).toLocaleString('ko-KR')}원` : '')}` : ''}
            ${u.assets.map((a) => row(`자산 ${a.id}`, `${codeName('ASSET_STATUS', a.status)}${a.identifier ? ` · ${a.identifier}` : ''}${a.state === '종료' ? ` · 종료(${a.closeReason || ''})` : ''}`)).join('')}
            ${row('관련 번호', ids.join(', '))}
          </div>
        </div>
      </div>
    </div>`,
    // 아래 고정줄: 처리할 일이 있으면 "처리하기"가 주 버튼(초록), 없으면 "다음 라벨 찍기". 휴대폰은 오른쪽 위 ×가 닫기
    actions: [
      ...(mobile ? [] : [{ label: '닫기' }]),
      { label: '라벨 인쇄 (A4)', onClick: async () => { const { printUnitLabels } = await import('./unitLabel.js'); await printUnitLabels([u]); return false; } },
      ...(onNext ? [{ label: '다음 라벨 찍기', variant: mobile && !(act && act.key !== 'none') ? 'primary' : '', onClick: () => { setTimeout(onNext, 50); return true; } }] : []),
      ...(act && act.key !== 'none' ? [{ label: '처리하기', variant: 'primary', onClick: () => {
        const f = m.body.querySelector('[data-act]');
        if (runBtn?.classList.contains('is-dim')) { // 아직 안 고름 → 고르는 칸으로 데려가 흔들어 줌
          f?.scrollIntoView({ block: 'center', behavior: 'smooth' }); f?.classList.remove('shake'); void f?.offsetWidth; f?.classList.add('shake');
          return false;
        }
        m.body.querySelector('[data-run]')?.click(); return false;
      } }] : []),
    ],
  });
  // 카드 하나만: 앞 카드를 닫고, 뒤로가기로 닫히게 기록 한 칸
  if (current && current !== m) { const prev = current; current = null; prev.close(); }
  current = m;
  const openHash = location.hash;
  if (!(history.state && history.state.unitCard)) history.pushState({ unitCard: u.id }, ''); else history.replaceState({ unitCard: u.id }, '');
  m.dialog.addEventListener('close', () => {
    if (current === m) current = null;
    if (byBack) return;
    // 버튼으로 닫음 → 뒤로가기 기록을 되돌림 (다른 화면으로 넘어간 경우와 새 카드가 바로 열린 경우는 그대로)
    setTimeout(() => {
      if (current || location.hash !== openHash || !(history.state && history.state.unitCard)) return;
      pendingBack = new Promise((res) => {
        const done = () => { window.removeEventListener('popstate', done); pendingBack = null; res(); };
        window.addEventListener('popstate', done); history.back(); setTimeout(done, 600);
      });
    }, 0);
  });
  m.body.addEventListener('click', (e) => {
    const a = e.target.closest('[data-go]'); if (!a) return;
    m.close();
    if (mobile && onPc) { e.preventDefault(); onPc(a.getAttribute('href')); }
  });
  m.body.querySelector('[data-undo]')?.addEventListener('click', async () => {
    const why = await askReason(`되돌리기 · ${u.id}`, `<b>${escapeHtml(undo.label)}</b><br>재고·반품·검수·수리·자산 기록이 함께 되돌아갑니다. 원래 기록은 지우지 않고 "되돌림"으로 남습니다.`);
    if (!why) return;
    try {
      await allowingNegative((neg) => undo.run(why, { allowNegative: neg }));
      toast(`${u.id}: 되돌렸습니다`, 'success');
      m.close(); onChanged?.();
      openUnit(u.id, { mobile, onPc, onChanged, onNext });
    } catch (ex) { if (ex.code !== 'cancelled') toast(ex.message, 'error'); }
  });
  // 택배사 보상 칸: 저장하면 카드를 새 상태로 다시 엶 (보상 신청으로 수리 보류가 풀리는 등)
  if (r) bindCompBlock(m.body, { onChanged: () => { m.close(); onChanged?.(); openUnit(u.id, { mobile, onPc, onChanged, onNext }); } });
  // 연락함 기록 · 반납일 연장 → 저장하면 카드를 새 상태로
  const reopen = () => { m.close(); onChanged?.(); openUnit(u.id, { mobile, onPc, onChanged, onNext }); };
  m.body.querySelector('[data-contact]')?.addEventListener('click', () => {
    openModal({
      title: `연락함 기록 · ${u.id}`,
      body: '<label class="field"><span>무슨 얘기를 했나요 *</span><input class="input" name="note" maxlength="120" placeholder="예) 통화 · 금요일까지 보내기로 / 문자 남김, 답 없음" autofocus></label>',
      actions: [{ label: '그만두기' }, { label: '기록', variant: 'primary', submit: true, async onClick({ body }) { await logContact(u, body.querySelector('[name=note]').value); toast(`${u.id}: 연락을 기록했습니다`, 'success'); setTimeout(reopen, 0); return true; } }],
    });
  });
  m.body.querySelector('[data-extend]')?.addEventListener('click', () => {
    const rent = u.rentals.find((x) => x.status === '대여중');
    const d = new Date(); d.setDate(d.getDate() + 3);
    openModal({
      title: `반납일 연장 · ${u.id}`,
      body: `<p class="td-sub" style="margin-top:0">지금 반납 예정 ${escapeHtml(rent?.dueDate || '-')}</p><div class="form-grid"><label class="field"><span>새 반납 예정일 *</span><input class="input" type="date" name="due" min="${dateString()}" value="${dateString(d)}"></label><label class="field"><span>이유</span><input class="input" name="why" maxlength="80" placeholder="예) 고객 요청, 현장 일정 연장"></label></div>`,
      actions: [{ label: '그만두기' }, { label: '연장', variant: 'primary', submit: true, async onClick({ body }) { await extendRental(rent, body.querySelector('[name=due]').value, body.querySelector('[name=why]').value); toast(`${u.id}: 반납일을 바꿨습니다`, 'success'); setTimeout(reopen, 0); return true; } }],
    });
  });
  m.body.querySelector('[data-labelnow]')?.addEventListener('click', async () => { const { printUnitLabels } = await import('./unitLabel.js'); await printUnitLabels([u]); });
  const form = m.body.querySelector('[data-act]');
  // 아래 "처리하기" 버튼: 고르기 전에는 흐리게, 고르면 고른 동작 이름으로 ("수리로 보내기", "정상 반납" …)
  const runBtn = [...m.dialog.querySelectorAll('.modal-foot button')].find((b) => b.textContent.trim() === '처리하기');
  const paintRun = () => {
    if (!runBtn || !form) return;
    const radios = [...form.querySelectorAll('input[type=radio]')].filter((x) => !x.closest('.ua-giveup'));
    const named = { arrive: '부품 도착 처리', repaired: '수리 완료 기록' }[act?.key];
    if (!radios.length) { runBtn.textContent = named || '처리하기'; runBtn.classList.remove('is-dim'); return; }
    const picked = radios.find((x) => x.checked);
    const label = picked ? picked.closest('label')?.querySelector('span')?.textContent || '' : '';
    const RUN_NAME = {
      receive: { 정상: '정상 입고 (재고로)', 불량: '검수 대기로 입고' },
      inspect: { 정상: '정상 판정', REPAIR: '수리로 보내기', REFURB: '리퍼로 등록', MISSING_PART: '부품 빠짐으로 등록', ETC: '기타로 등록', DISPOSED: '폐기', 폐기: '폐기', 택배사인계: '택배사에 넘김', 수리필요: '대여만 멈춤' },
      diag: { N: '수리 진행으로', Y: '수리 대기로' },
      finish: { 정상: '새상품으로 등록', REFURB: '리퍼로 등록', USED: '중고로 등록', DISPLAY: '전시로 등록', 대여가능: '다시 대여로' },
      return: { 정상: '정상 반납', 이상: '이상 → 검수 대기' },
    }[act?.key] || {};
    runBtn.textContent = picked ? RUN_NAME[picked.value] || label.replace(/\s*\(.*$/, '').trim().slice(0, 16) || '처리하기' : '위에서 고르세요';
    runBtn.classList.toggle('is-dim', !picked); runBtn.title = picked ? '' : '위의 선택지 중 하나를 고르세요';
  };
  form?.addEventListener('change', paintRun);
  paintRun();
  // 위에 "라벨 붙일 차례" 초록 버튼이 있으면 아래 라벨 인쇄는 숨김 (같은 버튼 두 개)
  if (m.body.querySelector('[data-labelnow]')) [...m.dialog.querySelectorAll('.modal-foot button')].forEach((b) => { if (b.textContent.trim() === '라벨 인쇄 (A4)') b.hidden = true; });
  form?.querySelector('[data-giveup]')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const btn = e.currentTarget; const err = form.querySelector('[data-gerr]'); err.textContent = '';
    const rep = u.repairs.find((s) => s.id === btn.dataset.giveup);
    btn.disabled = true;
    try {
      const msg = await runGiveup(rep, btn.closest('details'));
      toast(`${u.id}: ${msg}`, 'success');
      m.close(); onChanged?.();
      openUnit(u.id, { mobile, onPc, onChanged, onNext });
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
  if (form && act) {
    form.querySelectorAll('[data-newprod-target]').forEach((inp) => import('./newProduct.js').then(({ newProductLink }) => newProductLink(inp, { note: '반품 입고에서 등록' })));
    syncConditional(form);
    form.addEventListener('change', () => syncConditional(form));
    form.querySelector('[data-run]')?.addEventListener('click', async (e) => {
      e.preventDefault();
      const btn = e.currentTarget; const err = form.querySelector('[data-err]');
      btn.disabled = true; btn.textContent = '처리하는 중…'; err.textContent = '';
      try {
        const msg = await runAction(act, form);
        toast(`${u.id}: ${msg}`, 'success');
        m.close();
        onChanged?.();
        // 바뀐 상태로 다시 열어 다음 단계를 이어서. 불량 입고면 라벨부터
        openUnit(u.id, { mobile, onPc, onChanged, onNext, labelNow: act.key === 'receive' && /검수/.test(msg) });
      } catch (ex) { err.textContent = ex.message; err.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); btn.disabled = false; btn.textContent = '처리하기'; }
    });
  }
  detailEvents(u).then((ev) => { const tl = m.body.querySelector('[data-tl]'); if (tl) tl.innerHTML = timeline(ev); }).catch(() => { /* 기본 이력 유지 */ });
  return m;
}

function timeline(ev) {
  if (!ev.length) return '<li class="td-sub">기록된 이력이 없습니다.</li>';
  return ev.slice().reverse().map((e, i) => `<li class="${i === 0 ? 'latest' : ''}"><div class="uv-when">${escapeHtml(e.at.slice(0, 10))}${e.at.length > 10 ? ` <small>${escapeHtml(e.at.slice(11, 16))}</small>` : ''}</div>
    <div><b>${escapeHtml(e.what)}</b>${e.detail ? `<div class="td-sub">${escapeHtml(e.detail)}</div>` : ''}${e.ref ? `<div class="td-sub">${escapeHtml(e.ref)}</div>` : ''}</div></li>`).join('');
}

export { PHASES };
