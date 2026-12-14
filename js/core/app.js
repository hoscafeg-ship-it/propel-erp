// 앱 시작점: 설정 확인 → Google 로그인 → 드라이브에서 DB 찾기/만들기 → 화면 표시
import { APP, STORAGE, LOCK } from './config.js';
import { state } from './state.js';
import { defineRoute, startRouter, stopRouter } from './router.js';
import { renderMobile } from '../mobile/mobile.js';
import { initAuth, signIn, signOut, hasValidToken, fetchProfile, enableDemoAuth } from '../services/auth.js';
import { installDemoBackend, seedDemoData, seedDemoScenario } from '../services/demo.js';
import { findExistingDb, createDb, connectDb, disconnectDb } from '../services/dbService.js';
import { renderSidebar, setActiveMenu } from '../components/sidebar.js';
import { renderHeader, setHeaderTitle } from '../components/header.js';
import { escapeHtml } from '../utils/formatter.js';
import { sheetsApi } from '../services/api.js';  // 공유 DB 연결 확인용
import { SHEET } from './schema.js';
import dashboard from '../pages/dashboard.js';
import products from '../pages/products.js';
import warehouses from '../pages/warehouses.js';
import settings from '../pages/settings.js';
import inventory from '../pages/inventory.js';
import transactions from '../pages/transactions.js';
import transfers from '../pages/transfers.js';
import adjustments from '../pages/adjustments.js';
import assets from '../pages/assets.js';
import reports from '../pages/reports.js';
import dictionary from '../pages/dictionary.js';
import returns from '../pages/returns.js';
import inspections from '../pages/inspections.js';
import repairs from '../pages/repairs.js';
import defects from '../pages/defects.js';
import rentals from '../pages/rentals.js';
import unloading from '../pages/unloading.js';
import units from '../pages/units.js';

const root = document.getElementById('app');

// ---------- 화면(라우트) 등록 ----------
defineRoute('/dashboard', dashboard);
defineRoute('/products', products);
defineRoute('/warehouses', warehouses);
defineRoute('/inventory', inventory);
defineRoute('/transactions', transactions);
defineRoute('/transfers', transfers);
defineRoute('/adjustments', adjustments);
defineRoute('/assets', assets);
defineRoute('/reports', reports);
defineRoute('/dictionary', dictionary);
defineRoute('/returns', returns);
defineRoute('/inspections', inspections);
defineRoute('/repairs', repairs);
defineRoute('/defects', defects);
defineRoute('/rentals', rentals);
defineRoute('/unloading', unloading);
defineRoute('/units', units);
defineRoute('/settings', {
  title: settings.title,
  render: (el, params) => settings.render(el, params, {
    onDisconnect: () => { disconnectDb(); logout(); },
    onResetClient: () => { localStorage.removeItem(STORAGE.clientId); disconnectDb(); logout(); },
  }),
});

// ---------- 공통 화면 ----------
function gate(inner) {
  stopRouter();
  root.innerHTML = `<div class="gate"><div class="gate-card"><div class="brand"><svg class="logo-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="var(--brand)"/><path d="M11 24.5V7.5h6.2a5.2 5.2 0 0 1 0 10.4H11" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M19.5 21l4 3.2-4 3.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/></svg><span class="wordmark">${APP.name} <em>ERP</em></span></div>${inner}</div></div>`;
  return root.querySelector('.gate-card');
}

function loading(message) {
  gate(`<div class="loading"><div class="spinner"></div>${escapeHtml(message)}</div>`);
}

function errorGate(message, retry) {
  const card = gate(`<h1>문제가 발생했습니다</h1><div class="notice error">${escapeHtml(message)}</div>
    <div class="actions"><button class="btn primary" data-retry>다시 시도</button><button class="btn" data-logout>로그아웃</button></div>`);
  card.querySelector('[data-retry]').addEventListener('click', retry);
  card.querySelector('[data-logout]').addEventListener('click', logout);
}

// ---------- 1. 클라이언트 ID 입력 ----------
function renderSetup() {
  const isFile = location.protocol === 'file:';
  const card = gate(`
    <h1>처음 설정</h1>
    <p>Google Drive에 데이터를 저장하려면 Google Cloud에서 만든 OAuth 클라이언트 ID가 필요합니다. 만드는 방법은 함께 드린 README.md에 있습니다.</p>
    ${isFile ? '<div class="notice error">index.html을 직접 열면 Google 로그인이 되지 않습니다. 같은 폴더의 <strong>start-propel.bat</strong>을 더블클릭해서 여세요 (http://localhost:8000 으로 열립니다).</div>' : ''}
    <ol>
      <li>승인된 JavaScript 원본에 다음 주소를 등록하세요: <code>${escapeHtml(location.origin)}</code></li>
      <li>발급받은 클라이언트 ID를 아래에 붙여 넣으세요.</li>
    </ol>
    <form data-form>
      <label class="field"><span>OAuth 클라이언트 ID</span><input class="input" name="clientId" placeholder="1234567890-xxxx.apps.googleusercontent.com" required></label>
      <div class="actions"><button class="btn primary big" type="submit">저장하고 계속</button></div>
    </form>
    <h3 class="section-title">설정 전에 먼저 둘러보기</h3>
    <p>로그인과 Google Drive 없이 예시 데이터로 실행합니다. 입력한 내용은 저장되지 않고 새로고침하면 사라집니다.</p>
    ${window.PROPEL_NO_DEMO ? '' : '<div class="actions"><button class="btn big" type="button" data-demo>데모로 실행</button></div>'}`);
  card.querySelector('[data-demo]')?.addEventListener('click', startDemo);
  card.querySelector('[data-form]').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = e.target.elements.clientId.value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(id)) {
      alert('클라이언트 ID는 ".apps.googleusercontent.com" 으로 끝나야 합니다.');
      return;
    }
    localStorage.setItem(STORAGE.clientId, id);
    boot();
  });
}

// ---------- 2. 로그인 ----------
function renderLogin(message = '') {
  const card = gate(`
    <h1>로그인</h1>
    <p>회사 데이터가 저장된 Google 계정으로 로그인하세요. 이 프로그램은 자신이 만든 스프레드시트에만 접근합니다.</p>
    ${message ? `<div class="notice error">${escapeHtml(message)}</div>` : ''}
    <div class="actions"><button class="btn primary big" data-login>Google 계정으로 로그인</button>${window.PROPEL_NO_DEMO ? '' : '<button class="btn big" data-demo>데모로 실행</button>'}</div>`);
  // 지운 클라이언트·주소 불일치(deleted_client, invalid_client, origin_mismatch)로 막혔을 때 ID를 다시 넣을 수 있게
  const fromConfig = !!APP.clientId;
  card.insertAdjacentHTML('beforeend', `<p class="td-sub" style="margin-top:16px">로그인 창에 <code>deleted_client</code>, <code>invalid_client</code>, <code>origin_mismatch</code> 같은 오류가 나오나요? ${fromConfig
    ? '클라이언트 ID가 프로그램 설정(config.js)에 들어 있습니다. 관리자에게 그 값을 확인해 달라고 하세요.'
    : '<button type="button" class="btn sm" data-resetclient>클라이언트 ID 다시 입력</button>'}</p>`);
  card.querySelector('[data-resetclient]')?.addEventListener('click', () => { localStorage.removeItem(STORAGE.clientId); renderSetup(); });
  card.querySelector('[data-demo]')?.addEventListener('click', startDemo);
  card.querySelector('[data-login]').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await signIn(); await afterLogin(); }
    catch (err) { renderLogin(err.message); }
  });
}

// ---------- 3. DB 찾기 / 만들기 ----------
async function afterLogin() {
  try {
    loading('계정 정보를 확인하는 중');
    state.user = await fetchProfile();
    loading('Google Drive에서 데이터베이스를 찾는 중');
    const meta = await findExistingDb();
    if (meta) await start(meta);
    else renderCreateDb();
  } catch (err) {
    errorGate(err.message, afterLogin);
  }
}

function parseSpreadsheetId(text) {
  const s = String(text || '').trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (m) return m[1];
  return /^[a-zA-Z0-9-_]{30,}$/.test(s) ? s : '';
}

function renderCreateDb() {
  const card = gate(`
    <h1>데이터베이스 연결</h1>
    <p><strong>${escapeHtml(state.user?.email || '')}</strong> 계정에서 연결할 데이터베이스를 찾지 못했습니다.</p>
    <h3 class="section-title">동료가 이미 만든 데이터베이스가 있다면</h3>
    <p>스프레드시트를 내 계정과 "편집자"로 공유받은 뒤, 주소를 붙여 넣으세요.</p>
    <form data-link>
      <label class="field"><span>스프레드시트 주소 또는 ID</span><input class="input" name="url" placeholder="https://docs.google.com/spreadsheets/d/..." required></label>
      <div class="actions"><button class="btn primary" type="submit">연결하기</button></div>
    </form>
    <h3 class="section-title">처음 사용한다면</h3>
    <p>"${escapeHtml(APP.dbTitle)}" 스프레드시트를 내 드라이브에 만들고, 설계안의 시트 11개와 초기 데이터(브랜드, 분류, 창고 4곳, 거래유형)를 넣습니다.</p>
    <div class="actions"><button class="btn big" data-create>새 데이터베이스 만들기</button><button class="btn" data-logout>다른 계정으로 로그인</button></div>`);
  card.querySelector('[data-link]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = parseSpreadsheetId(e.target.elements.url.value);
    if (!id) { alert('스프레드시트 주소 또는 ID 형식이 아닙니다.'); return; }
    try {
      loading('스프레드시트를 확인하는 중');
      const meta = await sheetsApi.meta(id);
      const titles = (meta.sheets || []).map((s) => s.properties.title);
      if (!titles.includes(SHEET.PRODUCTS) || !titles.includes(SHEET.SETTINGS)) {
        throw new Error('이 스프레드시트는 PROPEL ERP 데이터베이스가 아닙니다 (제품마스터, SYS_설정 시트가 없습니다).');
      }
      await start(meta);
    } catch (err) {
      errorGate(err.message, renderCreateDb);
    }
  });
  card.querySelector('[data-create]').addEventListener('click', async () => {
    try {
      loading('스프레드시트와 시트를 만드는 중');
      const meta = await createDb();
      await start(meta);
    } catch (err) {
      errorGate(err.message, renderCreateDb);
    }
  });
  card.querySelector('[data-logout]').addEventListener('click', logout);
}

// ---------- 4. 메인 화면 ----------
// ---------- 화면 고르기: 휴대폰은 모바일 화면, PC는 기존 화면 (메뉴에서 바꿀 수 있고, 고른 것은 기억) ----------
const VIEW_KEY = 'propel.view';
const wantMobile = () => {
  const v = localStorage.getItem(VIEW_KEY);
  if (v === 'mobile') return true;
  if (v === 'pc') return false;
  return window.matchMedia?.('(max-width: 760px)').matches || false;
};
let unmountMobile = null;
function mountMobile() {
  stopRouter();
  document.body.classList.add('mobile-mode');
  unmountMobile = renderMobile(root, {
    // remember:false = 물건 카드에서 "PC 화면에서 자세히"로 잠깐 넘어갈 때 (다음에 열면 다시 휴대폰 화면)
    onPc: ({ remember = true } = {}) => { if (remember) localStorage.setItem(VIEW_KEY, 'pc'); mountPc(); },
    onSignOut: logout,
  });
}

async function start(meta) {
  loading('데이터를 불러오는 중');
  await connectDb(meta);
  if (wantMobile()) mountMobile(); else mountPc();
}

function mountPc() {
  unmountMobile?.(); unmountMobile = null;
  document.body.classList.remove('mobile-mode');
  root.innerHTML = `
    <div class="shell">
      <aside class="sidebar" id="sidebar"></aside>
      <div class="main"><header class="topbar" id="topbar"></header><nav class="subnav" id="subnav" aria-label="이 묶음의 화면" hidden></nav><main class="page" id="page"></main></div>
      <div class="scrim" id="scrim"></div>
    </div>`;
  const sidebar = document.getElementById('sidebar');
  const topbar = document.getElementById('topbar');
  renderSidebar(sidebar);
  renderHeader(topbar, { onSignOut: logout, onMobile: () => { localStorage.setItem(VIEW_KEY, 'mobile'); mountMobile(); } });
  document.getElementById('scrim').addEventListener('click', () => document.body.classList.remove('nav-open'));
  startRouter(document.getElementById('page'), {
    defaultPath: '/dashboard',
    onRouteChange: (path, page) => { setActiveMenu(sidebar, path); setHeaderTitle(topbar, page.title); },
  });
}

// ---------- 데모 모드 ----------
async function startDemo() {
  try {
    state.demo = true;
    LOCK.settleMs = 30; // 데모 저장소는 한 사람만 쓰므로 잠금 확인 대기를 줄임
    loading('제품사전으로 데모 데이터를 만드는 중 (제품 197개, 90일 거래)');
    installDemoBackend();
    enableDemoAuth();
    state.user = await fetchProfile();
    const meta = await createDb();
    await seedDemoData();
    // 가짜 거래가 지난해까지 걸치면 연도별 원장 시트가 새로 생기므로, 만든 뒤의 시트 목록으로 연결
    await connectDb(await sheetsApi.meta(meta.spreadsheetId));
    await seedDemoScenario();
    await start(meta);
  } catch (err) {
    errorGate(`데모를 시작하지 못했습니다: ${err.message}`, () => location.reload());
  }
}

function logout() {
  if (state.demo) { location.replace(location.pathname); return; }
  signOut();
  state.user = null;
  location.hash = '';
  boot();
}

// ---------- 시작 ----------
async function boot() {
  // 웹 배포판(PROPEL_NO_DEMO)은 회사 데이터가 빠져 있으므로 데모를 열지 않음
  if (!window.PROPEL_NO_DEMO && (window.PROPEL_DEMO || new URLSearchParams(location.search).has('demo'))) { startDemo(); return; }
  const clientId = APP.clientId || localStorage.getItem(STORAGE.clientId);
  if (!clientId) { renderSetup(); return; }
  try {
    loading('Google 로그인 준비 중');
    await initAuth(clientId);
  } catch (err) {
    errorGate(err.message, boot);
    return;
  }
  if (hasValidToken()) await afterLogin();
  else renderLogin();
}

boot();

// 브라우저 자동완성(예전에 입력한 값 목록)이 화면을 열 때마다 검색칸 밑에 뜨지 않도록 모든 입력칸에서 끔
// (제품 목록 같은 프로그램의 드롭다운(datalist)은 그대로 동작)
const noAuto = (root) => root.querySelectorAll?.('input:not([autocomplete]), textarea:not([autocomplete])').forEach((el) => el.setAttribute('autocomplete', 'off'));
if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
  noAuto(document);
  new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType === 1) { if (n.matches?.('input:not([autocomplete]), textarea:not([autocomplete])')) n.setAttribute('autocomplete', 'off'); noAuto(n); } }))).observe(document.documentElement, { childList: true, subtree: true });
}
