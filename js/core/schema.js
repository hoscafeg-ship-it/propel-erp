// 시트 구조 정의. 설계안(1단계)의 데이터 구조를 그대로 옮긴 것입니다.
// 열 순서를 바꾸거나 열을 삭제하지 마세요. 새 열은 반드시 맨 뒤에 추가합니다.

const c = (key, header, type = 'string') => ({ key, header, type });

export const SHEET = {
  PRODUCTS: '제품마스터',
  WAREHOUSES: '창고마스터',
  CODES: '코드마스터',
  STOCK: '현재재고',
  ADJUSTMENTS: '재고조정기록',
  ASSETS: '자산관리',
  ASSET_HISTORY: '자산상태이력',
  USERS: '사용자',
  LOGS: '시스템로그',
  SETTINGS: 'SYS_설정',
  DICTIONARY: '제품사전',
  ORDERS: '주문상세',
  RMA: '반품교환',
  INSPECTIONS: '검수',
  RMA_FREIGHT: '반품배송비',
  DEFECT_ORDERS: '불량발주',
  REPAIRS: '수리',
  REPAIR_PARTS: '수리부품',
  RENTALS: '대여',
  RENTAL_ITEMS: '대여장비',
  RENTAL_ITEM_LOG: '대여장비이력',
  CARRY: '이월재고',
  TRANSLATE: 'SYS_번역',
};

export const LEDGER_PREFIX = '입출고기록_';
export const ledgerSheet = (year = new Date().getFullYear()) => `${LEDGER_PREFIX}${year}`;
export const isLedgerSheet = (name) => name.startsWith(LEDGER_PREFIX);

const AUDIT = [
  c('createdAt', '등록일시'), c('createdBy', '등록자'),
  c('updatedAt', '수정일시'), c('updatedBy', '수정자'),
  c('version', '버전', 'int'),
];

export const COLUMNS = {
  [SHEET.PRODUCTS]: [
    c('id', '제품ID'), c('barcode', '바코드'), c('name', '제품명'),
    c('standardName', '표준제품명'), c('groupId', '품번그룹ID'),
    c('brandCode', '브랜드코드'), c('categoryCode', '분류코드'),
    c('safetyStock', '안전재고', 'int'), c('baseSafetyStock', '기준창고안전재고', 'int'),
    c('active', '사용여부'), c('note', '비고'), ...AUDIT,
    // 2차 추가 (맨 뒤에만 추가): 본제품/악세사리 구분(모델 단위), 악세사리면 딸린 본제품 모델코드
    c('kind', '구분'), c('parentModel', '본제품모델'),
  ],
  [SHEET.WAREHOUSES]: [
    c('id', '창고ID'), c('name', '창고명'), c('type', '창고유형'), c('isBase', '기준창고여부'),
    c('address', '주소'), c('manager', '담당자'), c('phone', '연락처'),
    c('sortOrder', '정렬순서', 'int'), c('active', '사용여부'), ...AUDIT,
  ],
  [SHEET.CODES]: [
    c('group', '코드그룹'), c('code', '코드'), c('name', '이름'),
    c('sortOrder', '정렬순서', 'int'), c('active', '사용여부'),
  ],
  LEDGER: [
    c('txnId', '거래ID'), c('line', '라인번호', 'int'), c('bizDate', '업무일자'), c('createdAt', '등록일시'),
    c('kind', '거래구분'), c('type', '거래유형'), c('productId', '제품ID'), c('warehouseId', '창고ID'),
    c('qty', '수량', 'int'), c('after', '처리후재고', 'int'), c('counterWarehouseId', '상대창고ID'),
    c('refNo', '참조번호'), c('partner', '거래처'), c('memo', '사유메모'), c('originTxnId', '원거래ID'),
    c('cancelled', '취소여부'), c('cancelTxnId', '취소거래ID'), c('assetId', '자산ID'),
    c('adjustmentId', '조정ID'), c('requestId', '요청ID'), c('createdBy', '등록자'),
    // 2차 추가 (맨 뒤에만 추가)
    c('companyCode', '상호'), c('taskNo', '업무번호'),
  ],
  [SHEET.STOCK]: [
    c('productId', '제품ID'), c('warehouseId', '창고ID'), c('qty', '수량', 'int'),
    c('lastTxnId', '최종거래ID'), c('lastLine', '최종라인번호', 'int'), c('updatedAt', '갱신일시'),
  ],
  [SHEET.ADJUSTMENTS]: [
    c('id', '조정ID'), c('countedAt', '실사일시'), c('productId', '제품ID'), c('warehouseId', '창고ID'),
    c('bookQty', '실사시점장부재고', 'int'), c('countedQty', '실사재고', 'int'), c('diff', '차이', 'int'),
    c('reasonCode', '조정사유코드'), c('reason', '상세사유'), c('manager', '조정담당자'),
    c('confirmedAt', '확정일시'), c('txnId', '거래ID'),
  ],
  [SHEET.ASSETS]: [
    c('id', '자산ID'), c('productId', '제품ID'), c('status', '현재상태'), c('warehouseId', '현재창고ID'),
    c('identifier', '식별정보'), c('source', '원천'), c('sourceTxnId', '원천거래ID'), c('state', '진행상태'),
    c('closedAt', '종료일시'), c('closeReason', '종료사유'), c('closeTxnId', '종료거래ID'), ...AUDIT,
  ],
  [SHEET.ASSET_HISTORY]: [
    c('id', '이력ID'), c('assetId', '자산ID'), c('event', '이벤트유형'),
    c('fromStatus', '이전상태'), c('toStatus', '이후상태'),
    c('fromWarehouseId', '이전창고'), c('toWarehouseId', '이후창고'),
    c('reason', '사유'), c('by', '처리자'), c('at', '일시'),
  ],
  [SHEET.USERS]: [
    c('id', '사용자ID'), c('email', '이메일'), c('name', '이름'), c('role', '역할'),
    c('active', '사용여부'), c('createdAt', '등록일시'),
  ],
  [SHEET.LOGS]: [
    c('id', '로그ID'), c('at', '일시'), c('user', '사용자'), c('category', '구분'),
    c('target', '대상'), c('targetId', '대상ID'), c('detail', '내용'),
  ],
  [SHEET.SETTINGS]: [c('key', '설정키'), c('value', '값'), c('description', '설명')],
  // 마켓 주문상품명 → 모델코드. 제품마스터의 품번그룹ID 열에 모델코드를 저장해 연결합니다.
  [SHEET.DICTIONARY]: [
    c('rawName', '원본상품명'), c('modelCode', '모델코드'), c('source', '출처'),
    c('createdAt', '등록일시'), c('createdBy', '등록자'),
  ],
  // 출고된 주문 한 줄의 상세 (누가·어느 사이트·어디로). 반품·교환 접수의 출발점
  [SHEET.ORDERS]: [
    c('id', '주문상세ID'), c('bizDate', '업무일자'), c('companyCode', '상호'), c('channel', '주문경로'),
    c('orderNo', '품목별주문번호'), c('orderGroupNo', '주문번호'), c('marketOrderNo', '마켓주문번호'),
    c('productId', '제품ID'), c('productName', '주문상품명'), c('qty', '수량', 'int'),
    c('receiver', '수령인'), c('buyer', '주문자'), c('mobile', '휴대전화'), c('phone', '전화번호'), c('address', '주소'),
    c('deliveryMemo', '배송메시지'), c('txnId', '출고거래ID'), c('line', '출고라인번호', 'int'),
    c('returnedQty', '반품교환수량', 'int'), c('status', '상태'), c('createdAt', '등록일시'), c('createdBy', '등록자'),
  ],
  // 반품·교환: 회사에서 쓰던 "반품/교환 리스트" 열 순서를 그대로 앞에 두고, 시스템 연결 열을 뒤에 둠
  [SHEET.RMA]: [
    c('id', '접수번호'), c('companyCode', '상호'), c('acceptDate', '접수일'), c('type', '반품/교환'), c('channel', '주문마켓명'),
    c('productName', '제품명'), c('orderNo', '주문번호'), c('receiver', '수령인'), c('mobile', '연락처'), c('qty', '수량', 'int'),
    c('reasonCode', '사유'), c('reason', '상세사유'), c('arrivedDate', '입고일'), c('pickupDate', '회수접수일'),
    c('progress', '처리진행'), c('disposition', '제품처리'), c('handler', '처리자'), c('doneDate', '처리날짜'),
    c('status', '처리상태'), c('asTeam', 'AS팀'),
    c('productId', '제품ID'), c('orderId', '주문상세ID'), c('address', '주소'),
    c('exchangeProductId', '교환제품ID'), c('exchangeQty', '교환수량', 'int'), c('shippedAt', '교환발송일시'), c('shipTxnId', '교환발송거래ID'),
    c('receivedWarehouseId', '입고창고'), c('condition', '입고상태'), c('receiveTxnId', '입고거래ID'), c('inspectionId', '검수ID'),
    c('source', '등록경로'), c('legacyKey', '원본키'), ...AUDIT,
    c('reasonEn', '상세사유(영문)'),
    // 배송비 청구 (불량·파손 등으로 왕복 운임을 제조사·택배사 등에 청구). 운임 줄은 반품배송비 시트
    c('claimTo', '청구처'), c('claimAmount', '청구금액', 'int'), c('claimStatus', '청구상태'), c('claimDate', '청구일'),
    c('settledAmount', '입금금액', 'int'), c('settledDate', '입금일'), c('claimMemo', '청구메모'),
    c('serialNo', '시리얼번호'),
    // 택배사 파손 보상 (물건 처리와 따로 진행: 신청 → 서류 제출 → 결과). 출고일은 보상 신고 기한(고객 수령 후 14일) 계산용
    c('outDate', '출고일'), c('compStatus', '보상상태'), c('compCarrier', '보상택배사'), c('compTrackingNo', '보상송장번호'),
    c('compAccidentNo', '사고접수번호'), c('compReceivedDate', '고객수령일'), c('compAppliedDate', '보상신청일'), c('compDocsDate', '서류제출일'),
    c('compAmount', '보상신청금액', 'int'), c('compResultDate', '보상결과일'), c('compApproved', '보상승인금액', 'int'), c('compMemo', '보상메모'),
    c('compPhotos', '파손사진'),
  ],
  // 반품·교환 한 건의 운임 한 줄 (출고·회수·재출고·기타)과 영수증 파일(구글 드라이브)
  [SHEET.RMA_FREIGHT]: [
    c('id', '운임ID'), c('rmaId', '접수번호'), c('kind', '구분'), c('amount', '금액', 'int'), c('carrier', '택배사'),
    c('trackingNo', '송장번호'), c('date', '일자'), c('fileId', '영수증파일ID'), c('fileName', '영수증이름'),
    c('fileType', '영수증종류'), c('fileLink', '영수증링크'), c('memo', '메모'), c('active', '사용여부'), ...AUDIT,
  ],
  // 불량 발주: 해외 공급사에 초기 불량·반품 수리용으로 요청하는 제품·부품 한 줄
  [SHEET.DEFECT_ORDERS]: [
    c('id', '발주ID'), c('kind', '구분'), c('sourceType', '연결구분'), c('sourceId', '연결번호'), c('productId', '제품ID'),
    c('itemCode', '모델코드'), c('itemName', '품목'), c('qty', '수량', 'int'), c('defect', '불량내용'), c('supplier', '공급사'),
    c('status', '상태'), c('orderDate', '발주일'), c('shipInfo', '선적정보'), c('eta', '도착예정일'), c('arrivedDate', '도착일'),
    c('doneDate', '종결일'), c('result', '처리결과'), c('memo', '메모'), ...AUDIT,
    // 추가 (맨 뒤에만)
    c('reason', '발주사유'), c('photos', '사진'),
  ],
  [SHEET.INSPECTIONS]: [
    c('id', '검수ID'), c('sourceType', '원천'), c('sourceId', '원천번호'), c('productId', '제품ID'), c('assetId', '대여장비코드'),
    c('warehouseId', '창고ID'), c('symptom', '증상'), c('status', '상태'), c('result', '판정'), c('resultTxnId', '재고복귀거래ID'),
    c('resultAssetId', '등록자산ID'), c('inspectedAt', '검수일시'), c('inspector', '검수자'), c('memo', '메모'),
    ...AUDIT,
    c('repairId', '수리ID'),
  ],
  // 수리: 검수에서 "수리 진행"으로 판정한 물건 한 개 = 한 행. 진단 → 부품 발주 → 부품 도착 → 수리 완료 → 판매 등록
  [SHEET.REPAIRS]: [
    c('id', '수리ID'), c('sourceType', '원천'), c('sourceId', '원천번호'), c('inspectionId', '검수ID'),
    c('productId', '제품ID'), c('itemCode', '대여장비코드'), c('warehouseId', '창고ID'),
    c('symptom', '증상'), c('diagnosis', '진단'), c('status', '상태'), c('acceptDate', '접수일'),
    c('repairer', '수리자'), c('content', '수리내용'), c('repairedDate', '수리완료일'), c('partsCost', '부품비', 'int'),
    c('result', '판매처리'), c('resultTxnId', '결과거래ID'), c('resultAssetId', '결과자산ID'), c('doneDate', '완료일'),
    c('memo', '메모'), ...AUDIT,
    // 추가 (맨 뒤에만): 진단 때 부품이 필요한지(Y/N), 수리 공임(보상 청구액 계산용)
    c('partsNeed', '부품필요'), c('laborCost', '공임', 'int'),
  ],
  // 수리에 드는 부품 한 줄. 조달: 발주(새로 주문) / 재고(이미 있는 부품 제품을 꺼내 씀 → 수리 완료 때 재고에서 출고)
  [SHEET.REPAIR_PARTS]: [
    c('id', '부품줄ID'), c('repairId', '수리ID'), c('name', '부품명'), c('productId', '제품ID'), c('qty', '수량', 'int'),
    c('procure', '조달'), c('state', '상태'), c('orderDate', '발주일'), c('supplier', '발주처'), c('eta', '도착예정일'),
    c('arrivedDate', '도착일'), c('unitCost', '단가', 'int'), c('useTxnId', '사용거래ID'), c('memo', '메모'), ...AUDIT,
  ],
  // 대여: 장비 한 대(품목코드) 단위
  [SHEET.RENTALS]: [
    c('id', '대여번호'), c('itemCode', '품목코드'), c('renter', '대여자'), c('mobile', '연락처'), c('address', '주소'),
    c('companyCode', '상호'), c('channel', '주문경로'), c('orderNo', '주문번호'),
    c('startDate', '대여일'), c('dueDate', '반납예정일'), c('returnedDate', '반납일'), c('status', '상태'),
    c('returnCondition', '반납상태'), c('inspectionId', '검수ID'), c('memo', '메모'), ...AUDIT,
  ],
  // 대여 장비 목록: 회사에서 쓰던 "대여 리스트" 열 그대로 + 상태
  [SHEET.RENTAL_ITEMS]: [
    c('code', '품목코드'), c('brand', '브랜드'), c('midCat', '중분류'), c('subCat', '소분류'), c('mgmtName', '상품명(관리용)'),
    c('item', '품목'), c('spec', 'REMARK'), c('model', '모델명'), c('shopName', '상품명'), c('exists', '실제품확인'),
    c('location', '위치'), c('priceDay', '대여비(일)'), c('price3Day', '대여비(3일)'), c('priceMonth', '대여비(월)'), c('deposit', '보증금'),
    c('carrier', '택배사'), c('shipFee', '배송비'), c('shipFeeOut', '배송비(출고)'), c('shipFeeReturn', '배송비(반납)'), c('note', '비고'),
    c('condition', '장비상태'), c('active', '사용여부'), ...AUDIT,
    // 추가 (맨 뒤에만): 일반 재고에서 꺼내 대여 장비로 만든 경우 그 제품·거래, 중고 자산으로 돌린 경우 그 자산
    c('productId', '연결제품ID'), c('stockTxnId', '재고전환거래ID'), c('closeAssetId', '전환자산ID'),
  ],
  // 연도별 보관 때 남기는 연말 재고 (그해까지 누적). 재고 재계산 = 가장 최근 이월재고 + 그 뒤 원장
  [SHEET.CARRY]: [
    c('year', '기준연도', 'int'), c('productId', '제품ID'), c('warehouseId', '창고ID'), c('qty', '수량', 'int'),
    c('createdAt', '등록일시'), c('createdBy', '등록자'),
  ],
  // 구글 시트 GOOGLETRANSLATE 함수로 번역할 때 잠깐 쓰는 칸 (결과는 값으로 옮기고 바로 지움)
  [SHEET.TRANSLATE]: [c('text', '번역')],
  // 대여 장비 변경 이력 (가격·위치·상태 변경, 대여·반납) — 예전 "가격 변경 내역", "품절 변경 내역" 시트를 대신함
  [SHEET.RENTAL_ITEM_LOG]: [
    c('id', '이력ID'), c('code', '품목코드'), c('event', '구분'), c('field', '항목'), c('before', '변경 전'), c('after', '변경 후'),
    c('reason', '사유'), c('by', '담당자'), c('at', '일시'),
  ],
};

export const columnsOf = (sheet) => (isLedgerSheet(sheet) ? COLUMNS.LEDGER : COLUMNS[sheet]);

/** 시트 한 행(배열) → 객체. _row 는 시트의 실제 행 번호(1부터, 머리글이 1행). */
export function rowToObject(sheet, row, rowNumber) {
  const obj = { _row: rowNumber };
  columnsOf(sheet).forEach((col, i) => {
    const v = row[i];
    if (col.type === 'int') obj[col.key] = v === '' || v == null ? 0 : Number(v);
    else obj[col.key] = v == null ? '' : String(v);
  });
  return obj;
}

/** 객체 → 시트 한 행(배열). 문자열은 그대로 저장(RAW)하여 바코드 앞자리 0이 보존됩니다. */
export function objectToRow(sheet, obj) {
  return columnsOf(sheet).map((col) => {
    const v = obj[col.key];
    if (col.type === 'int') return Number(v) || 0;
    return v == null ? '' : String(v);
  });
}

/** 데이터베이스를 처음 만들 때 필요한 시트 목록 (올해 원장 포함) */
export const requiredSheets = () => [...Object.values(SHEET), ledgerSheet()];

// ---------- 초기 데이터 ----------
export const SEED = {
  codes: [
    ['BRAND', 'BR01', '레인트', 1], ['BRAND', 'BR02', '카처', 2], ['BRAND', 'BR03', '프로펠', 3],
    ['BRAND', 'BR04', '다보', 4], ['BRAND', 'BR05', '레칸', 5], ['BRAND', 'BR06', '셰파흐', 6], ['BRAND', 'BR99', '기타', 99],
    ['CATEGORY', 'CT01', '고압세척기', 1], ['CATEGORY', 'CT02', '브로워', 2], ['CATEGORY', 'CT03', '양수기', 3],
    ['CATEGORY', 'CT04', '청소기', 4], ['CATEGORY', 'CT05', '발전기', 5], ['CATEGORY', 'CT06', '콤프레샤', 6],
    ['CATEGORY', 'CT07', '도장기·방수기', 7], ['CATEGORY', 'CT08', '예초기·잔디깎이', 8], ['CATEGORY', 'CT09', '관리기', 9],
    ['CATEGORY', 'CT10', '제설기', 10], ['CATEGORY', 'CT11', '나무파쇄기', 11], ['CATEGORY', 'CT12', '운반장비', 12],
    ['CATEGORY', 'CT13', '윈치', 13], ['CATEGORY', 'CT14', '열풍기', 14], ['CATEGORY', 'CT15', '건설장비', 15],
    ['CATEGORY', 'CT16', '살포기·분무기', 16], ['CATEGORY', 'CT17', '톱·전지가위', 17], ['CATEGORY', 'CT98', '악세사리', 98],
    ['CATEGORY', 'CT99', '기타', 99],
    ['COMPANY', 'CO01', '류테크', 1], ['COMPANY', 'CO02', '교성', 2], ['COMPANY', 'CO03', '다보', 3],
    ['WAREHOUSE_TYPE', 'OWN', '자사창고', 1], ['WAREHOUSE_TYPE', 'EXTERNAL', '외부위탁', 2],
    ['TXN_TYPE', 'IN_GENERAL', '일반 입고', 1], ['TXN_TYPE', 'IN_PO', '발주 입고', 2],
    ['TXN_TYPE', 'IN_RETURN', '반품 입고', 3], ['TXN_TYPE', 'IN_EXCHANGE', '교환 입고', 4],
    ['TXN_TYPE', 'IN_ETC', '기타 입고', 5], ['TXN_TYPE', 'OUT_ONLINE', '온라인 판매 출고', 11],
    ['TXN_TYPE', 'OUT_ROCKET', '로켓그로스 출고', 12], ['TXN_TYPE', 'OUT_RETAIL', '소매 판매 출고', 13],
    ['TXN_TYPE', 'OUT_EXCHANGE', '교환 출고', 14], ['TXN_TYPE', 'OUT_ETC', '기타 출고', 15],
    ['TXN_TYPE', 'OUT_REPAIR', '수리 출고', 16], ['TXN_TYPE', 'OUT_RENTAL', '대여 출고', 17],
    ['TXN_TYPE', 'TRF_OUT', '창고 이동 출발', 21], ['TXN_TYPE', 'TRF_IN', '창고 이동 도착', 22],
    ['TXN_TYPE', 'ADJ_PLUS', '재고조정 증가', 31], ['TXN_TYPE', 'ADJ_MINUS', '재고조정 감소', 32],
    ['TXN_TYPE', 'CNV_TO_ASSET', '자산 전환', 41], ['TXN_TYPE', 'CNV_FROM_ASSET', '자산에서 복귀', 42], ['TXN_TYPE', 'CNV_TO_RENTAL', '대여 장비 전환', 43],
    ['TXN_TYPE', 'CXL', '취소 역거래', 51],
    ['ADJ_REASON', 'AR01', '실사 차이', 1], ['ADJ_REASON', 'AR02', '파손', 2], ['ADJ_REASON', 'AR03', '분실', 3],
    ['ADJ_REASON', 'AR04', '오입력 정정', 4], ['ADJ_REASON', 'AR05', '기초재고', 5], ['ADJ_REASON', 'AR99', '기타', 99],
    ['ASSET_STATUS', 'NEW', '새제품', 1], ['ASSET_STATUS', 'REFURB', '리퍼', 2], ['ASSET_STATUS', 'USED', '중고', 3],
    ['ASSET_STATUS', 'DISPLAY', '전시', 4], ['ASSET_STATUS', 'DISPOSED', '폐기', 5], ['ASSET_STATUS', 'SAMPLE', '샘플', 6],
    ['ASSET_STATUS', 'MISSING_PART', '부품 빠짐', 7], ['ASSET_STATUS', 'ETC', '기타', 99],
    ['RETURN_REASON', 'RR01', '단순변심', 1], ['RETURN_REASON', 'RR02', '불량', 2], ['RETURN_REASON', 'RR03', '오주문', 3],
    ['RETURN_REASON', 'RR04', '오배송', 4], ['RETURN_REASON', 'RR05', '파손', 5], ['RETURN_REASON', 'RR06', '제품상이', 6],
    ['RETURN_REASON', 'RR07', '배송지연', 7], ['RETURN_REASON', 'RR08', '구성품 누락', 8], ['RETURN_REASON', 'RR09', '부속품 누락', 9],
    ['RETURN_REASON', 'RR10', '미배송', 10], ['RETURN_REASON', 'RR11', '품절', 11], ['RETURN_REASON', 'RR99', '기타', 99],
  ],
  warehouses: [
    { id: 'W001', name: '남도', type: 'OWN', isBase: 'Y', sortOrder: 1 },
    { id: 'W002', name: '교성', type: 'OWN', isBase: 'N', sortOrder: 2 },
    { id: 'W003', name: '석적', type: 'OWN', isBase: 'N', sortOrder: 3 },
    { id: 'W004', name: '대천', type: 'OWN', isBase: 'N', sortOrder: 4 },
  ],
  settings: [
    ['스키마버전', '1', '데이터 구조 버전'],
    ['마지막제품번호', '0', '제품ID 발급용 (수정 금지)'],
    ['마지막자산번호', '0', '자산ID 발급용 (수정 금지)'],
    ['마지막조정번호', '0', '조정ID 발급용 (수정 금지)'],
    ['마지막주문상세번호', '0', '주문상세ID 발급용 (수정 금지)'],
    ['Gemini API 키', '', 'AI 번역(반품 불량 사유 영문)에 쓰는 Google AI Studio 키'],
    ['Gemini 모델', 'gemini-2.5-flash', 'AI 번역 모델 이름 (안 되면 다른 모델로 자동 시도)'],
    ['마지막반품교환번호', '0', '반품·교환 접수번호 발급용 (수정 금지)'],
    ['마지막검수번호', '0', '검수ID 발급용 (수정 금지)'],
    ['마지막수리번호', '0', '수리ID 발급용 (수정 금지)'],
    ['마지막운임번호', '0', '반품 배송비 운임ID 발급용 (수정 금지)'],
    ['마지막불량발주번호', '0', '불량 발주ID 발급용 (수정 금지)'],
    ['마지막수리부품번호', '0', '수리 부품줄ID 발급용 (수정 금지)'],
    ['마지막대여번호', '0', '대여번호 발급용 (수정 금지)'],
    ['주문상세마지막행', '', '주문상세 시트 마지막 행, 빠른 검색용 (수정 금지)'],
    ['마지막거래번호', '', '거래ID 발급용, 날짜:번호 (수정 금지)'],
    ['원장마지막행', '', '마지막 원장 시트와 행 번호, 빠른 조회용 (수정 금지)'],
    ['발주리드타임', '14', '발주 후 입고까지 걸리는 일수 (발주 제안 계산용)'],
    ['발주커버일', '30', '한 번 발주로 버틸 일수 (발주 제안 계산용)'],
    ['LOCK', '', '동시 작업 잠금 (수정 금지)'],
    ['마지막백업일시', '', '백업 사본을 마지막으로 만든 시각 (대시보드 백업 알림용)'],
    ['하역일정파일', '', '하역일정 엑셀 파일 (드라이브 파일ID|이름). 하역일정 화면에서 연결'],
    ['Google API 키 (파일 선택용)', '', '드라이브 파일 고르기 창(Google Picker)에 쓰는 API 키'],
    ['파손사진폴더', '', '택배사 보상 파손 사진 공용 폴더 (드라이브 폴더ID|이름). 시스템 설정에서 연결'],
  ],
};
