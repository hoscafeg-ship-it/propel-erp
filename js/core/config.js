// 전역 설정. 값을 바꿀 때는 이 파일만 수정합니다.
export const APP = {
  name: 'PROPEL',
  dbTitle: 'PROPEL ERP DB',      // Google Drive에 만들어지는 스프레드시트 이름
  schemaVersion: 1,               // 데이터 구조 버전 (구조 변경 시 1씩 올림)
  // Google Cloud 콘솔에서 발급한 OAuth 클라이언트 ID.
  // 비워 두면 첫 화면에서 입력받아 이 브라우저에 저장합니다.
  clientId: '',
};

export const GOOGLE = {
  // drive.file    : 이 앱이 만든 파일만 드라이브에서 찾고 복사 (다른 드라이브 파일은 보지 않음)
  // spreadsheets  : 공유받은 데이터베이스 시트를 읽고 쓰기 위해 필요
  scopes: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets openid email profile',
  sheetsBase: 'https://sheets.googleapis.com/v4/spreadsheets',
  driveBase: 'https://www.googleapis.com/drive/v3/files',
  userInfo: 'https://www.googleapis.com/oauth2/v3/userinfo',
};

export const STORAGE = {
  clientId: 'propel.clientId',
  spreadsheetId: 'propel.spreadsheetId',
  token: 'propel.token',            // sessionStorage (브라우저를 닫으면 삭제)
};

// 동시 작업 잠금 (SYS_설정 시트의 LOCK 행 사용)
export const LOCK = { ttlMs: 20000, settleMs: 600, maxWaitMs: 15000 };

export const UI = { pageSize: 50 };
