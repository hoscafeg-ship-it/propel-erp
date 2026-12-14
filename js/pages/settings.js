// ⑩ 시스템 설정: 연결 정보, 데이터 새로고침, 구조 점검, 백업, 연결 해제
import { state } from '../core/state.js';
import { APP, STORAGE } from '../core/config.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { toast, confirmDialog } from '../components/modal.js';
import { loadAll, ensureStructure, backupDb, ledgerSheetsAvailable, addCode, updateCode, getSetting, setSetting } from '../services/dbService.js';
import { translateDetailed } from '../services/translateService.js';
import { sharedPhotoFolder, SHARED_FOLDER_SETTING } from '../services/compensationService.js';
import { sheetsApi } from '../services/api.js';
import { openModal } from '../components/modal.js';
import { archiveStatus, previewArchive, archiveYear, archiveUrl, CELL_LIMIT } from '../services/archiveService.js';
import { previewReset, resetRecords, CONFIRM_WORD } from '../services/resetService.js';
import { listBackups, previewRestore, restoreBackup, RESTORE_WORD } from '../services/restoreService.js';

export default {
  title: '시스템 설정',
  render(el, _params, ctx = {}) {
    const clientId = APP.clientId || localStorage.getItem(STORAGE.clientId) || '';
    el.innerHTML = `
      <div class="page-head"><div><h2>시스템 설정</h2><p>Google Drive 연결과 데이터 관리</p></div></div>
      <div class="card"><div class="card-head"><h3>연결 정보</h3></div><div class="card-body">
        <dl class="dl">
          <dt>로그인 계정</dt><dd>${escapeHtml(state.user?.email || '')}</dd>
          <dt>데이터베이스</dt><dd><a href="${escapeHtml(state.db?.url || '#')}" target="_blank" rel="noopener">${escapeHtml(state.db?.title || '')}</a></dd>
          <dt>스프레드시트 ID</dt><dd class="num">${escapeHtml(state.db?.id || '')}</dd>
          <dt>시트 수</dt><dd>${fmtNumber(state.sheetTitles.length)}개 (원장: ${escapeHtml(ledgerSheetsAvailable().join(', ') || '없음')})</dd>
          <dt>데이터 구조 버전</dt><dd>${APP.schemaVersion}</dd>
          <dt>OAuth 클라이언트 ID</dt><dd class="num">${escapeHtml(clientId.replace(/^(.{12}).*(.{24})$/, '$1…$2'))}</dd>
          <dt>마지막 불러오기</dt><dd>${state.loadedAt ? state.loadedAt.toLocaleString('ko-KR') : '–'}</dd>
        </dl>
      </div></div>
      <div class="card"><div class="card-head"><h3>상호 (카페24 관리자)</h3></div><div class="card-body">
        <p class="td-sub" style="margin-top:0">출고할 때 어느 상호에서 나간 주문인지 고르는 목록입니다. 이름을 바꿔도 지난 거래 기록은 그대로 연결됩니다.</p>
        <div data-companies></div>
        <div style="display:flex;gap:6px;margin-top:10px;max-width:420px"><input class="input" data-newco placeholder="새 상호 이름"><button class="btn" data-act="addco">추가</button></div>
      </div></div>
      <div class="card"><div class="card-head"><h3>AI 번역 (Gemini)</h3></div><div class="card-body" data-ai>
        <p class="td-sub" style="margin-top:0">반품/교환에서 사유를 "불량"으로 고르고 상세사유를 저장하면 영어로 번역해 검수 라벨에 넣습니다. Google AI Studio(<a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>)에서 구글 계정으로 무료 API 키를 받아 붙여 넣으세요. 키가 없거나 무료 한도를 넘으면 구글 시트 번역으로 대신합니다. 번역에는 상세사유 글만 보냅니다.</p>
        <div class="form-row" style="max-width:760px">
          <label class="field" style="grid-column:span 2"><span>Gemini API 키</span><input class="input" type="password" name="geminiKey" autocomplete="off" value="${escapeHtml(getSetting('Gemini API 키'))}" placeholder="AIza…"></label>
          <label class="field"><span>모델</span><input class="input" name="geminiModel" value="${escapeHtml(getSetting('Gemini 모델') || 'gemini-2.5-flash')}"></label>
          <label class="field"><span>&nbsp;</span><button class="btn" type="button" data-ai-save>저장</button></label>
        </div>
        <div style="display:flex;gap:8px;align-items:flex-start;max-width:760px"><input class="input" data-ai-sample value="전원이 안 들어오고 모터에서 탄 냄새가 남, 호스 연결부 누수"><button class="btn primary" type="button" data-ai-test>번역 시험</button></div>
        <div data-ai-result class="td-sub" style="margin-top:8px"></div>
      </div></div>
      <div class="card"><div class="card-head"><h3>파손 사진 공용 폴더</h3></div><div class="card-body" data-photofolder></div></div>
      <div class="card"><div class="card-head"><h3>연도별 보관</h3></div><div class="card-body" data-archive>
        <div class="loading"><div class="spinner"></div>파일 크기를 확인하는 중</div>
      </div></div>
      <div class="card"><div class="card-head"><h3>데이터 관리</h3></div><div class="card-body">
        <div class="list-row"><div class="grow"><div class="td-main">데이터 새로고침</div><div class="td-sub">다른 사용자가 바꾼 내용을 다시 불러옵니다.</div></div><button class="btn" data-act="reload">새로고침</button></div>
        <div class="list-row"><div class="grow"><div class="td-main">구조 점검</div><div class="td-sub">빠진 시트를 추가하고 머리글이 설계와 같은지 확인합니다. 기존 데이터는 바꾸지 않습니다.</div></div><button class="btn" data-act="check">점검 실행</button></div>
        <div class="list-row"><div class="grow"><div class="td-main">백업</div><div class="td-sub">현재 데이터베이스의 사본을 내 드라이브에 만듭니다.</div></div><button class="btn" data-act="backup">사본 만들기</button></div>
        <div class="list-row"><div class="grow"><div class="td-main">백업 불러오기</div><div class="td-sub">예전에 만든 백업 사본의 내용으로 장부를 되돌립니다. 되돌리기 전에 지금 상태를 사본으로 먼저 저장합니다.</div></div><button class="btn" data-act="restore">백업 불러오기…</button></div>
        <div class="list-row"><div class="grow"><div class="td-main">기록 초기화</div><div class="td-sub">시험으로 쌓인 거래·재고·주문·반품·검수·대여·자산 기록을 지우고 새로 시작합니다. 제품·제품사전·창고·상호·설정은 그대로 둡니다. 먼저 백업 사본을 만듭니다.</div></div><button class="btn danger" data-act="reset">기록 초기화…</button></div>
        <div class="list-row"><div class="grow"><div class="td-main">연결 해제</div><div class="td-sub">이 브라우저에서 데이터베이스 연결과 로그인을 해제합니다. 드라이브의 데이터는 그대로 남습니다.</div></div><button class="btn danger" data-act="disconnect">연결 해제</button></div>
        <div class="list-row"><div class="grow"><div class="td-main">OAuth 클라이언트 ID 다시 입력</div><div class="td-sub">Google Cloud 설정을 바꿨을 때 사용합니다.</div></div><button class="btn" data-act="client">다시 입력</button></div>
      </div></div>
      <div class="notice warn">시트를 직접 열어 행을 지우거나 열 순서를 바꾸면 데이터가 어긋납니다. 수정은 이 프로그램에서만 해 주세요.</div>
      <div data-report></div>`;

    const drawCompanies = () => {
      const list = (state.allCodes || []).filter((c) => c.group === 'COMPANY').sort((a, b) => a.sortOrder - b.sortOrder);
      el.querySelector('[data-companies]').innerHTML = list.map((c) => `<div class="list-row"><span class="td-sub" style="width:48px">${escapeHtml(c.code)}</span><input class="input" style="max-width:220px" data-coname="${escapeHtml(c.code)}" value="${escapeHtml(c.name)}">
        <span class="chip ${c.active === 'N' ? 'mute' : 'ok'}">${c.active === 'N' ? '사용 중지' : '사용'}</span><span class="grow"></span>
        <button class="btn sm" data-act="renameco" data-code="${escapeHtml(c.code)}">이름 저장</button><button class="btn sm" data-act="toggleco" data-code="${escapeHtml(c.code)}">${c.active === 'N' ? '다시 사용' : '사용 중지'}</button></div>`).join('');
    };
    drawCompanies();
    // ---------- 파손 사진 공용 폴더 ----------
    const pf = el.querySelector('[data-photofolder]');
    const PICKED = (id) => `propel.photoFolderPicked.${state.user?.email || ''}.${id}`;
    const drawPhotoFolder = () => {
      const f = sharedPhotoFolder();
      let picked = false; try { picked = !!(f && localStorage.getItem(PICKED(f.id))); } catch { /* 모름 */ }
      const key = getSetting('Google API 키 (파일 선택용)');
      pf.innerHTML = `<p class="td-sub" style="margin-top:0">택배사 보상용 파손 사진(외박스·송장·파손 부위)을 모아 둘 폴더입니다. 비워 두면 사진은 <b>올린 직원의 드라이브</b>에 따로 쌓여, 그 직원 계정이 없어지면 증거 사진도 사라집니다.<br>
        ① 사장님 구글 드라이브에 폴더를 하나 만들고(예: "PROPEL 파손 사진") 직원 계정을 <b>편집자</b>로 공유 → ② 직원마다 <b>자기 계정으로</b> 이 화면에서 "폴더 고르기"를 한 번 누릅니다 (구글 보안 때문에 계정마다 한 번).</p>
        <dl class="dl"><dt>지금 폴더</dt><dd>${f ? `<b>${escapeHtml(f.name || f.id)}</b> ${picked ? '<span class="chip ok">이 계정 연결됨</span>' : '<span class="chip warn">이 계정은 아직 안 고름</span>'}` : '<span class="td-sub">정하지 않음 (각자 드라이브)</span>'}</dd></dl>
        ${key ? '' : `<label class="field" style="max-width:420px"><span>Google API 키 (파일 선택용, 하역일정과 같은 키)</span><input class="input" data-pf-key placeholder="AIza…" autocomplete="off"></label>`}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="btn primary" type="button" data-pf-pick>${f ? '폴더 고르기 (이 계정)' : '폴더 고르기'}</button>${f ? '<button class="btn" type="button" data-pf-clear>공용 폴더 쓰지 않기</button>' : ''}</div>`;
    };
    drawPhotoFolder();
    pf.addEventListener('click', async (e) => {
      const pick = e.target.closest('[data-pf-pick]'); const clear = e.target.closest('[data-pf-clear]');
      if (!pick && !clear) return;
      try {
        if (clear) {
          if (!(await confirmDialog('공용 폴더를 쓰지 않고, 앞으로 올리는 사진은 각자 드라이브에 올립니다. 이미 올린 사진은 그대로입니다.', { title: '공용 폴더 쓰지 않기', confirmLabel: '쓰지 않기' }))) return;
          await setSetting(SHARED_FOLDER_SETTING, ''); drawPhotoFolder(); toast('공용 폴더를 쓰지 않습니다.', 'success'); return;
        }
        const keyInput = pf.querySelector('[data-pf-key]');
        if (keyInput?.value.trim()) await setSetting('Google API 키 (파일 선택용)', keyInput.value.trim());
        const { pickDriveFile } = await import('../components/drivePicker.js');
        const f = await pickDriveFile({ apiKey: getSetting('Google API 키 (파일 선택용)'), title: '파손 사진 공용 폴더 고르기', folders: true });
        if (!f) return;
        const cur = sharedPhotoFolder();
        if (cur && cur.id !== f.id && !(await confirmDialog(`공용 폴더를 "${cur.name || cur.id}"에서 "${f.name}"(으)로 바꿉니다. 다른 직원들도 새 폴더를 한 번씩 골라야 합니다.`, { title: '공용 폴더 바꾸기', confirmLabel: '바꾸기' }))) return;
        if (!cur || cur.id !== f.id) await setSetting(SHARED_FOLDER_SETTING, `${f.id}|${f.name}`);
        try { localStorage.setItem(PICKED(f.id), '1'); } catch { /* 표시만 못 함 */ }
        drawPhotoFolder(); toast(`"${f.name}" 폴더를 이 계정에 연결했습니다. 이제 파손 사진은 이 폴더에 올라갑니다.`, 'success');
      } catch (err) { toast(err.message, 'error'); }
    });
    // ---------- AI 번역 ----------
    const ai = el.querySelector('[data-ai]');
    ai.querySelector('[data-ai-save]').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        await setSetting('Gemini API 키', ai.querySelector('[name=geminiKey]').value.trim());
        await setSetting('Gemini 모델', ai.querySelector('[name=geminiModel]').value.trim() || 'gemini-2.5-flash');
        toast('AI 번역 설정을 저장했습니다.', 'success');
      } catch (err) { toast(err.message, 'error'); } finally { e.target.disabled = false; }
    });
    ai.querySelector('[data-ai-test]').addEventListener('click', async (e) => {
      const out = ai.querySelector('[data-ai-result]');
      e.target.disabled = true; out.textContent = '번역하는 중…';
      const r = await translateDetailed(ai.querySelector('[data-ai-sample]').value);
      out.innerHTML = r.text ? `<strong>${escapeHtml(r.engine)}</strong>: ${escapeHtml(r.text)}${r.error ? `<div class="diff-neg">Gemini 오류: ${escapeHtml(r.error)} → 대신 번역했습니다</div>` : ''}` : `<span class="diff-neg">번역 실패: ${escapeHtml(r.error)}</span>`;
      e.target.disabled = false;
    });

    // ---------- 연도별 보관 ----------
    const archBox = el.querySelector('[data-archive]');
    const drawArchive = async () => {
      try {
        const st = await archiveStatus();
        const pct = Math.min(100, (st.usedCells / CELL_LIMIT) * 100);
        archBox.innerHTML = `
          <p class="td-sub" style="margin-top:0">구글 시트는 파일 하나에 ${fmtNumber(CELL_LIMIT)}칸까지 쓸 수 있습니다. 지난 연도의 거래기록·주문 상세·로그를 보관 파일로 옮기면 본 파일이 가벼워지고, 보관한 연도도 거래 내역·통계에서 그대로 조회됩니다. 그해가 끝나고 3개월(4월 1일)이 지나야 보관할 수 있습니다.</p>
          <div style="display:flex;align-items:center;gap:12px;margin:10px 0 16px"><span class="bar-track" style="flex:1;height:12px"><b style="width:${pct.toFixed(1)}%;${pct > 70 ? 'background:var(--danger)' : pct > 50 ? 'background:var(--warn)' : ''}"></b></span>
            <strong class="num">${pct.toFixed(1)}%</strong><span class="td-sub">${fmtNumber(st.usedCells)} / ${fmtNumber(CELL_LIMIT)}칸${st.monthsLeft != null ? ` · 지금 속도면 약 ${fmtNumber(st.monthsLeft)}개월 뒤 가득` : ''}</span></div>
          <div class="table-wrap"><table class="data"><thead><tr><th>연도</th><th class="r">거래기록</th><th class="r">주문 상세</th><th class="r">로그</th><th>상태</th></tr></thead><tbody>
          ${st.years.map((y) => `<tr><td class="td-main">${y.year}</td><td class="r num">${y.archived ? '–' : `${fmtNumber(y.ledgerCells)}칸`}</td><td class="r num">${y.archived ? '–' : `${fmtNumber(y.orderRows)}줄`}</td><td class="r num">${y.archived ? '–' : `${fmtNumber(y.logRows)}줄`}</td>
            <td>${y.archived ? `<span class="chip ok">보관됨</span> <a href="${escapeHtml(archiveUrl(y.archived))}" target="_blank" rel="noopener">보관 파일 열기</a>` : y.current ? '<span class="chip info">올해</span>' : y.eligible ? `<button class="btn sm primary" data-archive-year="${y.year}">${y.year}년 보관하기</button>` : `<span class="td-sub">${escapeHtml(y.eligibleFrom)}부터 가능</span>`}</td></tr>`).join('')}
          </tbody></table></div>`;
      } catch (err) { archBox.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; }
    };
    drawArchive();
    archBox.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-archive-year]'); if (!b) return;
      const year = Number(b.dataset.archiveYear);
      let pv;
      try { pv = await previewArchive(year); } catch (err) { toast(err.message, 'error'); return; }
      const m = openModal({
        title: `${year}년 보관`,
        body: `<p style="margin-top:0">${year}년 자료를 새 파일 <strong>"${escapeHtml(APP.dbTitle)} 보관 ${year}"</strong>로 옮깁니다.</p>
          <div class="kpis"><div class="card kpi"><div class="label">거래기록</div><div class="value num">${fmtNumber(pv.ledgerRows)}</div><div class="sub">줄</div></div>
            <div class="card kpi"><div class="label">주문 상세</div><div class="value num">${fmtNumber(pv.orderRows)}</div><div class="sub">줄</div></div>
            <div class="card kpi"><div class="label">시스템 로그</div><div class="value num">${fmtNumber(pv.logRows)}</div><div class="sub">줄</div></div>
            <div class="card kpi"><div class="label">줄어드는 크기</div><div class="value num">${fmtNumber(pv.freedCells)}</div><div class="sub">칸 (대략)</div></div></div>
          <ol class="td-sub" style="line-height:1.8"><li>본 파일 전체를 백업 사본으로 먼저 저장합니다.</li><li>보관 파일을 만들어 그대로 복사하고, 줄 수·수량 합계가 원본과 같은지 확인합니다. 다르면 본 파일은 건드리지 않고 멈춥니다.</li>
            <li>${year}년 말 재고를 "이월재고"로 남겨 재고 재계산이 계속 맞게 합니다.</li><li>본 파일에서 ${year}년 거래기록 시트와 그해 주문 상세·로그 줄을 지웁니다.</li></ol>
          <p class="td-sub">보관 뒤에도 ${year}년 거래 내역·통계·제품 이력은 보관 파일에서 읽어 와 볼 수 있습니다. 보관한 거래는 취소할 수 없고, ${year}년 주문은 주문 상세 검색(반품·교환 접수)에 나오지 않습니다. 몇 분 걸릴 수 있으니 다른 직원이 쓰지 않을 때 하세요.</p>
          <div data-steps></div>`,
        actions: [{ label: '취소' }, {
          label: `${year}년 보관 시작`, variant: 'primary',
          async onClick({ body }) {
            const steps = body.querySelector('[data-steps]');
            const res = await archiveYear(year, (msg) => { steps.innerHTML += `<div class="td-sub">✓ ${escapeHtml(msg)}</div>`; });
            toast(`${year}년을 보관했습니다: 거래기록 ${fmtNumber(res.ledgerRows)}줄, 주문 상세 ${fmtNumber(res.orderRows)}줄 → ${res.title}`, 'success');
            drawArchive();
            return true;
          },
        }],
      });
      return m;
    });

    el.addEventListener('click', async (e) => {
      const co = e.target.closest('[data-act$="co"]');
      if (co) {
        co.disabled = true;
        try {
          if (co.dataset.act === 'addco') { await addCode('COMPANY', el.querySelector('[data-newco]').value, 'CO'); el.querySelector('[data-newco]').value = ''; toast('상호를 추가했습니다.', 'success'); }
          if (co.dataset.act === 'renameco') { await updateCode('COMPANY', co.dataset.code, { name: el.querySelector(`[data-coname="${co.dataset.code}"]`).value.trim() }); toast('이름을 바꿨습니다.', 'success'); }
          if (co.dataset.act === 'toggleco') { const c = state.allCodes.find((x) => x.group === 'COMPANY' && x.code === co.dataset.code); await updateCode('COMPANY', co.dataset.code, { active: c.active === 'N' ? 'Y' : 'N' }); }
          drawCompanies();
        } catch (err) { toast(err.message, 'error'); co.disabled = false; }
        return;
      }
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      btn.disabled = true;
      try {
        if (act === 'reload') { await loadAll(); toast('최신 데이터를 불러왔습니다.', 'success'); }
        if (act === 'check') {
          const meta = await sheetsApi.meta();
          state.sheetTitles = meta.sheets.map((s) => s.properties.title);
          const r = await ensureStructure();
          el.querySelector('[data-report]').innerHTML = `<div class="notice ${r.headerMismatch.length ? 'error' : ''}">
            구조 점검 완료. 추가한 시트: ${escapeHtml(r.added.join(', ') || '없음')}.
            ${r.headerMismatch.length ? `머리글이 설계와 다른 시트: ${escapeHtml(r.headerMismatch.join(', '))}. 시트를 직접 수정했는지 확인해 주세요.` : '모든 시트의 머리글이 설계와 같습니다.'}</div>`;
        }
        if (act === 'backup') {
          const copy = await backupDb();
          el.querySelector('[data-report]').innerHTML = `<div class="notice">백업을 만들었습니다: <a href="${escapeHtml(copy.webViewLink || '#')}" target="_blank" rel="noopener">${escapeHtml(copy.name)}</a></div>`;
        }
        if (act === 'reset') await openResetDialog();
        if (act === 'restore') await openRestoreDialog();
        if (act === 'disconnect') {
          if (await confirmDialog('이 브라우저에서 연결을 해제할까요?', { confirmLabel: '연결 해제', danger: true })) ctx.onDisconnect?.();
        }
        if (act === 'client') {
          if (await confirmDialog('저장된 클라이언트 ID를 지우고 처음 화면으로 돌아갈까요?', { confirmLabel: '다시 입력' })) ctx.onResetClient?.();
        }
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  },
};

/** 기록 초기화 창: 지울 것·남길 것을 보여 주고, 확인 글자를 입력해야 실행 */
async function openRestoreDialog() {
  const list = await listBackups();
  if (!list.length) { toast('불러올 백업 사본이 없습니다. 먼저 "사본 만들기"로 백업을 만들어 주세요.', 'error'); return null; }
  const when = (f) => String(f.createdTime || f.modifiedTime || '').replace('T', ' ').slice(0, 16);
  let chosen = null;
  const m = openModal({
    title: '백업 불러오기',
    wide: true,
    body: `<div class="notice warn" style="margin-top:0">고른 백업 시점 <strong>이후에 입력한 거래·주문·반품 등은 모두 사라지고</strong> 장부가 그때 상태로 돌아갑니다. 시작하면 지금 상태를 <strong>"복원 전" 사본</strong>으로 먼저 저장하므로, 잘못 되돌렸을 때는 그 사본을 다시 불러오면 됩니다.</div>
      <label class="field"><span>불러올 백업 (내가 만든 사본, 최근 것부터)</span><select class="input" data-pick><option value="">— 백업을 고르세요 —</option>${list.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)} · ${escapeHtml(when(f))}</option>`).join('')}</select></label>
      <div data-pv style="margin-top:8px"></div>
      <ul class="td-sub" style="line-height:1.8;padding-left:18px">
        <li>장부 파일은 그대로이고 내용만 바뀌므로, 다른 직원은 연결을 바꿀 필요 없이 <strong>새로고침</strong>만 하면 됩니다.</li>
        <li>시스템로그는 지우지 않습니다. 거래·주문 번호는 겹치지 않게 이어서 발급됩니다.</li>
        <li>다른 직원이 입출고하지 않을 때 하세요. 기록이 많으면 1~2분 걸릴 수 있습니다.</li>
      </ul>
      <label class="field" style="max-width:360px"><span>계속하려면 <strong>${escapeHtml(RESTORE_WORD)}</strong>를 입력하세요</span><input class="input" data-word autocomplete="off" placeholder="${escapeHtml(RESTORE_WORD)}"></label>
      <div data-steps style="margin-top:10px"></div>`,
    actions: [{ label: '취소' }, {
      label: '복원 전 사본 만들고 불러오기', variant: 'danger',
      async onClick({ body }) {
        if (!chosen) throw new Error('불러올 백업을 골라 주세요.');
        const word = body.querySelector('[data-word]').value;
        if (word.trim() !== RESTORE_WORD) throw new Error(`확인 칸에 "${RESTORE_WORD}"를 정확히 입력해 주세요.`);
        const steps = body.querySelector('[data-steps]');
        const res = await restoreBackup(chosen, word, (msg) => { steps.innerHTML += `<div class="td-sub">✓ ${escapeHtml(msg)}</div>`; });
        toast(`"${res.title}" 시점으로 되돌렸습니다. 복원 전 사본: ${res.safety?.name || ''}. 다른 직원은 새로고침해 주세요.`, 'success');
        return true;
      },
    }],
  });
  m.body.querySelector('[data-pick]').addEventListener('change', async (e) => {
    chosen = null;
    const pvEl = m.body.querySelector('[data-pv]');
    if (!e.target.value) { pvEl.innerHTML = ''; return; }
    pvEl.innerHTML = '<div class="td-sub">백업 내용 확인 중…</div>';
    try {
      const pv = await previewRestore(e.target.value);
      chosen = e.target.value;
      const changed = pv.sheets.filter((x) => x.now !== x.after);
      pvEl.innerHTML = `<div class="table-wrap" style="max-height:260px"><table class="data"><thead><tr><th>시트</th><th class="r">지금</th><th class="r">복원 후</th></tr></thead><tbody>
        ${pv.sheets.map((x) => `<tr><td>${escapeHtml(x.sheet)}${x.inBackup ? '' : ' <span class="chip mute">백업에 없음 → 비움</span>'}</td><td class="r num">${fmtNumber(x.now)}</td><td class="r num ${x.now !== x.after ? 'qty-minus' : ''}">${fmtNumber(x.after)}</td></tr>`).join('')}
      </tbody></table></div><p class="td-sub" style="margin:4px 0 0">줄 수가 바뀌는 시트 ${changed.length}개${changed.length ? '' : ' — 지금과 같아 보입니다'}.</p>`;
    } catch (err) { pvEl.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; }
  });
  return m;
}

async function openResetDialog() {
  const pv = await previewReset();
  const row = (label, n, keep) => `<tr><td>${escapeHtml(label)}</td><td class="r num">${fmtNumber(n)}줄</td><td>${keep ? '<span class="chip ok">남김</span>' : (n ? '<span class="chip danger">지움</span>' : '<span class="chip mute">비어 있음</span>')}</td></tr>`;
  const m = openModal({
    title: '기록 초기화',
    wide: true,
    body: `<div class="notice warn" style="margin-top:0">지운 기록은 이 프로그램에서 되돌릴 수 없습니다. 시작하면 먼저 본 파일 전체를 <strong>백업 사본</strong>으로 드라이브에 저장하므로, 잘못 지웠을 때는 그 사본에서 찾을 수 있습니다.</div>
      <div class="table-wrap"><table class="data"><thead><tr><th>항목</th><th class="r">지금</th><th>처리</th></tr></thead><tbody>
        ${pv.ledgers.length ? pv.ledgers.map((l) => row(`거래기록 (${l.sheet.slice(-4)}년)`, l.rows)).join('') : row('거래기록', 0)}
        ${pv.clear.map((c) => row(c.label, c.rows)).join('')}
        ${pv.keep.map((c) => row(c.label, c.rows, true)).join('')}
      </tbody></table></div>
      <ul class="td-sub" style="line-height:1.8;padding-left:18px">
        <li>모든 제품의 재고가 0이 됩니다. 실제 사용을 시작하려면 <strong>기초재고를 입고</strong>(또는 재고조정)해 주세요. 넣지 않으면 출고 때 마이너스 재고 확인 창이 뜹니다.</li>
        <li>예전 엑셀에서 가져온 반품/교환 리스트도 함께 지워집니다. 필요하면 초기화 뒤 반품/교환 화면에서 다시 가져오세요.</li>
        <li>대여 장비 목록과 장비 상태(고장·수리필요 등)는 그대로이고, 대여 중이던 장비는 모두 "대여 가능"으로 보입니다.</li>
        <li>거래·주문·반품 번호는 0부터 다시 시작하지 않고 이어서 발급됩니다 (이미 붙인 라벨·백업과 겹치지 않게).</li>
        ${pv.archives.length ? `<li>연도별 보관 파일(${pv.archives.map((a) => `${a.year}년`).join(', ')})은 드라이브에 그대로 두고 연결만 끊습니다. 초기화 뒤에는 그 연도 거래가 거래 내역·통계에 나오지 않습니다.</li>` : ''}
        <li>몇십 초 걸릴 수 있습니다. 다른 직원이 입출고하지 않을 때 하고, 끝나면 다른 직원은 화면을 새로고침해 주세요.</li>
      </ul>
      <label class="field" style="max-width:360px"><span>계속하려면 <strong>${escapeHtml(CONFIRM_WORD)}</strong>를 입력하세요</span><input class="input" data-reset-word autocomplete="off" placeholder="${escapeHtml(CONFIRM_WORD)}"></label>
      <div data-steps style="margin-top:10px"></div>`,
    actions: [{ label: '취소' }, {
      label: '백업하고 기록 지우기', variant: 'danger',
      async onClick({ body }) {
        const word = body.querySelector('[data-reset-word]').value;
        if (word.trim() !== CONFIRM_WORD) throw new Error(`확인 칸에 "${CONFIRM_WORD}"를 정확히 입력해 주세요.`);
        const steps = body.querySelector('[data-steps]');
        const res = await resetRecords(word, (msg) => { steps.innerHTML += `<div class="td-sub">✓ ${escapeHtml(msg)}</div>`; });
        toast(`기록을 초기화했습니다 (거래기록 ${fmtNumber(res.before.ledgerRows)}줄 등). 백업: ${res.backup?.name || ''}`, 'success');
        return true;
      },
    }],
  });
  return m;
}
