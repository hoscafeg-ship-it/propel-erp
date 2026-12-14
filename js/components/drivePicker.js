// 구글 드라이브 파일 고르기 창 (Google Picker).
// 이 앱은 보안을 위해 "내가 고른 파일만" 열 수 있는 권한(drive.file)을 쓰므로, 하역일정 파일은
// 계정마다 이 창에서 한 번 골라야 읽을 수 있습니다. API 키는 Google Cloud 콘솔에서 만듭니다.
import { APP, STORAGE } from '../core/config.js';
import { getToken } from '../services/auth.js';

const PICKER_JS = 'https://apis.google.com/js/api.js';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.gapi) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('구글 파일 선택 창을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.'));
    document.head.append(s);
  });
}

/** 클라이언트 ID 앞의 숫자 = Google Cloud 프로젝트 번호 (Picker 가 이 앱에 파일 권한을 주는 데 필요) */
function projectNumber() {
  const id = APP.clientId || localStorage.getItem(STORAGE.clientId) || '';
  const m = id.match(/^(\d+)-/);
  return m ? m[1] : '';
}

/**
 * 파일 고르기. 고르면 { id, name }, 닫으면 null.
 * apiKey: Google Cloud 의 API 키 (Picker API 사용 설정 필요)
 */
export async function pickDriveFile({ apiKey, title = '파일 고르기', mimeTypes = '', folders = false } = {}) {
  if (!apiKey) throw new Error('구글 API 키가 없습니다. 아래 "API 키" 칸에 먼저 넣어 주세요.');
  const appId = projectNumber();
  if (!appId) throw new Error('클라이언트 ID에서 프로젝트 번호를 찾지 못했습니다. 로그인 화면의 클라이언트 ID가 "숫자-….apps.googleusercontent.com" 형식인지 확인해 주세요.');
  const token = await getToken();
  await loadScript(PICKER_JS);
  await new Promise((resolve, reject) => window.gapi.load('picker', { callback: resolve, onerror: () => reject(new Error('파일 선택 창을 준비하지 못했습니다.')) }));
  const g = window.google.picker;
  return new Promise((resolve) => {
    // folders = 폴더 고르기 (공용 사진 폴더 등). 고른 폴더에는 이 앱이 파일을 올릴 수 있게 됨
    const view = folders
      ? new g.DocsView(g.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes('application/vnd.google-apps.folder')
      : new g.DocsView(g.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false);
    if (mimeTypes && !folders) view.setMimeTypes(mimeTypes);
    const picker = new g.PickerBuilder()
      .addView(view)
      .setOAuthToken(token)
      .setDeveloperKey(apiKey)
      .setAppId(appId)
      .setTitle(title)
      .setLocale('ko')
      .setCallback((data) => {
        if (data.action === g.Action.PICKED) { const d = data.docs[0]; resolve({ id: d.id, name: d.name }); }
        else if (data.action === g.Action.CANCEL) resolve(null);
      })
      .build();
    picker.setVisible(true);
  });
}
