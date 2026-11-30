// Google 로그인 (Google Identity Services, 토큰 방식)
// 액세스 토큰은 약 1시간 유효하며 sessionStorage 에만 보관합니다(브라우저를 닫으면 삭제).
import { GOOGLE, STORAGE } from '../core/config.js';

let tokenClient = null;
let accessToken = null;
let expiresAt = 0;
let pending = null;       // 진행 중인 토큰 요청 { resolve, reject, promise }

function waitForGoogleScript(timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    (function poll() {
      if (window.google?.accounts?.oauth2) return resolve();
      if (Date.now() - started > timeoutMs) {
        return reject(new Error('Google 로그인 스크립트를 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 새로고침해 주세요.'));
      }
      setTimeout(poll, 100);
    })();
  });
}

export async function initAuth(clientId) {
  await waitForGoogleScript();
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: GOOGLE.scopes,
    callback: (resp) => {
      const p = pending; pending = null;
      if (!p) return;
      if (resp.error) { p.reject(new Error(authErrorMessage(resp.error))); return; }
      saveToken(resp.access_token, Number(resp.expires_in) || 3600);
      p.resolve(accessToken);
    },
    error_callback: (err) => {
      const p = pending; pending = null;
      p?.reject(new Error(authErrorMessage(err?.type)));
    },
  });
  restoreToken();
}

function authErrorMessage(code) {
  if (code === 'popup_closed') return '로그인 창이 닫혔습니다. 다시 시도해 주세요.';
  if (code === 'popup_failed_to_open') return '로그인 창이 차단되었습니다. 브라우저의 팝업 차단을 해제해 주세요.';
  if (code === 'access_denied') return '권한 요청이 거부되었습니다. Google Drive 접근을 허용해야 사용할 수 있습니다.';
  return `Google 로그인에 실패했습니다 (${code || '알 수 없는 오류'}).`;
}

function saveToken(token, expiresInSec) {
  accessToken = token;
  expiresAt = Date.now() + (expiresInSec - 60) * 1000;
  try { sessionStorage.setItem(STORAGE.token, JSON.stringify({ token, expiresAt })); } catch { /* 저장 실패는 무시 */ }
}

function restoreToken() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE.token) || 'null');
    if (saved && saved.expiresAt > Date.now()) { accessToken = saved.token; expiresAt = saved.expiresAt; }
  } catch { /* 무시 */ }
}

/** 데모 모드: 로그인 없이 가짜 토큰을 씁니다 (Google에 보내지 않음) */
export function enableDemoAuth() {
  accessToken = 'demo-token';
  expiresAt = Date.now() + 365 * 24 * 3600 * 1000;
}

export const hasValidToken = () => !!accessToken && Date.now() < expiresAt;

function requestToken(prompt) {
  if (!tokenClient) return Promise.reject(new Error('로그인이 초기화되지 않았습니다.'));
  if (pending) return pending.promise;
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  pending = { resolve, reject, promise };
  tokenClient.requestAccessToken({ prompt });
  return promise;
}

/** 로그인 버튼에서 호출 (사용자 클릭 안에서 실행되어야 팝업이 열립니다) */
export function signIn() { return requestToken(''); }

/** API 호출 직전에 사용. 만료되었으면 조용히 재발급을 시도합니다. */
export async function getToken() {
  if (hasValidToken()) return accessToken;
  return requestToken('');
}

export function invalidateToken() {
  accessToken = null; expiresAt = 0;
  try { sessionStorage.removeItem(STORAGE.token); } catch { /* 무시 */ }
}

export function signOut() {
  const t = accessToken === 'demo-token' ? null : accessToken;
  invalidateToken();
  if (t && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(t, () => {});
}

export async function fetchProfile() {
  const token = await getToken();
  const res = await fetch(GOOGLE.userInfo, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('Google 계정 정보를 가져오지 못했습니다.');
  const p = await res.json();
  return { email: p.email || '', name: p.name || p.email || '', picture: p.picture || '' };
}
