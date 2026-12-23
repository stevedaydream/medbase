/**
 * 排班系統 GAS Web App — scheduler.gs
 * 部署方式：Google Sheet → 擴充功能 → Apps Script → 貼上全部內容 → 部署為 Web App
 * 執行身分：我，存取：任何人
 */

// ─────────────────────────────────────────────────────────────────────
// doGet：重導向至 Netlify 手機端 App
// 手機端已改為獨立 Vue PWA，部署於 Netlify。
// 在 Config 分頁設定 key=mobile_url 即可讓此頁自動跳轉。
// ─────────────────────────────────────────────────────────────────────
function doGet() {
  const ss  = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName('Config');
  let mobileUrl = '';
  if (cfg) {
    const row = cfg.getDataRange().getValues().find(r => r[0] === 'mobile_url');
    if (row) mobileUrl = String(row[1]);
  }
  if (mobileUrl) {
    return HtmlService.createHtmlOutput(
      '<script>location.replace(' + JSON.stringify(mobileUrl) + ')<\/script>'
    );
  }
  return HtmlService.createHtmlOutput(
    '<p style="font-family:sans-serif;padding:2rem">手機端 App 尚未設定。<br>' +
    '請在 Config 分頁新增 <code>mobile_url</code> 指向 Netlify 部署網址。</p>'
  );
}

// ─────────────────────────────────────────────────────────────────────
// doPost：API 端點
// ─────────────────────────────────────────────────────────────────────
/** 根據 payload 中選擇性的 spreadsheetId 決定目標試算表 */
function getTargetSS(p) {
  return p.spreadsheetId
    ? SpreadsheetApp.openById(p.spreadsheetId)
    : SpreadsheetApp.getActiveSpreadsheet();
}

/** 在 Config sheet 寫入 {tableName}_last_updated = ISO 時間，供多裝置版本偵測使用 */
function _setLastUpdated(tableName) {
  const ss  = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName('Config') || ss.insertSheet('Config');
  const vals = cfg.getDataRange().getValues();
  const key  = tableName + '_last_updated';
  const iso  = new Date().toISOString();
  const rowIdx = vals.findIndex(function(r) { return r[0] === key; });
  if (rowIdx >= 0) {
    cfg.getRange(rowIdx + 1, 2).setValue(iso);
  } else {
    cfg.appendRow([key, iso]);
  }
}

/** 取得所有 *_last_updated 版本時間戳，供客戶端輪詢比對 */
function getVersions() {
  const ss  = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName('Config');
  if (!cfg) return json({ ok: true, data: {} });
  const versions = {};
  cfg.getDataRange().getValues().forEach(function(r) {
    if (r[0] && String(r[0]).endsWith('_last_updated')) {
      const v = r[1];
      versions[String(r[0])] = (v instanceof Date) ? v.toISOString() : String(v);
    }
  });
  return json({ ok: true, data: versions });
}

// ─────────────────────────────────────────────────────────────────────
// 通用逐筆同步（syncTable）
// 每張表：資料 Sheet（最後一欄 updated_at）＋ 共用的 Tombstones Sheet（table, key, deleted_at）。
// 同一 key 以 updated_at 較新者為準；刪除與修改比時間，較晚者勝。
// 新增資料表只需在 SYNC_TABLES 加一筆設定。
// ─────────────────────────────────────────────────────────────────────
const SYNC_TABLES = {
  physicians: {
    sheet: 'Physicians',
    key: 'name',
    fields:  ['name', 'department', 'title', 'ext', 'his_account', 'his_password', 'phs_account', 'phs_password', 'notes', 'mobile_admin'],
    headers: ['姓名', '科別', '職稱', '分機', 'HIS帳號', 'HIS密碼', 'PHS帳號', 'PHS密碼', '備註', '手機管理者'],
  },
  // ADR-011：以下各表改為逐筆同步，寫入新的 Sync_* 工作表，舊工作表保留不動
  prescriptions: { sheet: 'Sync_Prescriptions', key: 'uid', fields: ['uid', 'name', 'category', 'indication', 'orders', 'notes'] },
  surgery:       { sheet: 'Sync_Surgery',       key: 'uid', fields: ['uid', 'name', 'category', 'indication', 'pre_op_orders', 'post_op_orders', 'notes'] },
  examination:   { sheet: 'Sync_Examination',   key: 'uid', fields: ['uid', 'name', 'his_code', 'category', 'indication', 'orders', 'notes'] },
  disease:       { sheet: 'Sync_Disease',       key: 'uid', fields: ['uid', 'name', 'icd10', 'category', 'workup', 'treatment_orders', 'consult_flow', 'notes'] },
  shiftMemos:    { sheet: 'Sync_ShiftMemos',    key: 'uid', fields: ['uid', 'category', 'title', 'content', 'sort_order'] },
  contacts:      { sheet: 'Sync_Contacts',      key: 'uid', fields: ['uid', 'label', 'ext', 'category', 'notes'] },
  items:         { sheet: 'Sync_Items',         key: 'hospital_code', fields: ['hospital_code', 'name_en', 'name_zh', 'purpose', 'unit', 'price', 'supplier', 'notes', 'depts'] },
  sets:          { sheet: 'Sync_Sets',          key: 'uid', fields: ['uid', 'name', 'surgery_type', 'physician_name', 'notes', 'items'] },
  surgeryTypes:  { sheet: 'Sync_SurgeryTypes',  key: 'uid', fields: ['uid', 'name', 'dept', 'notes', 'items'] },
  ahk:           { sheet: 'Sync_AhkScripts',    key: 'uid', fields: ['uid', 'name', 'description', 'filename', 'content'] },
  emergency:     { sheet: 'Sync_Emergency',     key: 'uid', fields: ['uid', 'name', 'spec'] },   // ADR-017 危急處置卡
  handbook:      { sheet: 'Sync_Handbook',      key: 'uid', fields: ['uid', 'name', 'spec'] },   // ADR-018 隨身工作手冊
  // ADR-021 SDM 範本：新表沒有舊資料要保護，第一次同步自動建立同步基準
  sdm:           { sheet: 'Sync_SDM',           key: 'uid', fields: ['uid', 'name', 'spec'], autoBaseline: true },
};

// 舊版整份上傳／下載的 action。該表建立同步基準後一律拒絕，
// 否則還沒更新的電腦會把雲端整份蓋掉，或拿舊工作表的過期資料蓋掉本地。
const LEGACY_SYNC_ACTIONS = {
  savePrescriptions: 'prescriptions', getPrescriptions: 'prescriptions',
  saveSurgery: 'surgery',             getSurgery: 'surgery',
  saveExamination: 'examination',     getExamination: 'examination',
  saveDisease: 'disease',             getDisease: 'disease',
  saveShiftMemos: 'shiftMemos',       getShiftMemos: 'shiftMemos',
  saveContacts: 'contacts',           getContacts: 'contacts',
  saveItems: 'items',                 getItems: 'items',
  saveSets: 'sets',                   getSets: 'sets',
  saveSurgeryTypes: 'surgeryTypes',   getSurgeryTypes: 'surgeryTypes',
  saveAhkScripts: 'ahk',              getAhkScripts: 'ahk',
};

function _cellStr(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm:ss');
  return v == null ? '' : String(v);
}

/** prev：雲端原本的列；上傳的資料完全沒有某欄（舊版不認得新欄位）時保留原值 */
function _syncRow(cfg, r, updatedAt, prev) {
  const row = {};
  cfg.fields.forEach(f => { row[f] = r[f] === undefined && prev ? prev[f] : r[f] == null ? '' : String(r[f]); });
  row.updated_at = updatedAt == null ? '' : String(updatedAt);
  return row;
}

/**
 * 欄位位置：工作表與目前欄位一致時照位置讀；新增欄位後（updated_at 不在最後）改依標題列對應，
 * 新欄位在舊工作表找不到時為空白（ADR-026）。
 */
function _syncColumns(cfg, head) {
  const n = cfg.fields.length;
  const h = head.map(x => String(x).trim());
  if (h[n] === 'updated_at' || h.indexOf('updated_at') < 0) {
    return { fields: cfg.fields.map((f, i) => i), updated: n };
  }
  const names = cfg.headers || cfg.fields;
  return {
    fields: cfg.fields.map((f, i) => { const j = h.indexOf(names[i]); return j >= 0 ? j : h.indexOf(f); }),
    updated: h.indexOf('updated_at'),
  };
}

/** 讀出 { rows: {key: row}, tombs: {key: deleted_at} } */
function _readSyncTable(ss, table, skipTombs) {
  const cfg = SYNC_TABLES[table];
  const tz = ss.getSpreadsheetTimeZone();
  const width = cfg.fields.length + 1;
  const rows = {}, tombs = {};

  const sh = ss.getSheetByName(cfg.sheet);
  if (sh && sh.getLastRow() >= 2) {
    const vals = sh.getRange(1, 1, sh.getLastRow(), Math.max(sh.getLastColumn(), width)).getValues();
    const pos = _syncColumns(cfg, vals[0]);
    vals.slice(1).forEach(r => {
      const row = {};
      cfg.fields.forEach((f, i) => { row[f] = pos.fields[i] < 0 ? '' : _cellStr(r[pos.fields[i]], tz); });
      row.updated_at = _cellStr(r[pos.updated], tz);
      if (row[cfg.key]) rows[row[cfg.key]] = row;
    });
  }

  const shT = skipTombs ? null : ss.getSheetByName('Tombstones');
  if (shT && shT.getLastRow() >= 2) {
    shT.getRange(2, 1, shT.getLastRow() - 1, 3).getValues().forEach(r => {
      if (String(r[0]) === table && r[1] !== '') tombs[_cellStr(r[1], tz)] = _cellStr(r[2], tz);
    });
  }
  return { rows, tombs };
}

function _writeSyncTable(ss, table, rows, tombs) {
  const cfg = SYNC_TABLES[table];
  const hd = (cfg.headers || cfg.fields).concat(['updated_at']);

  const sh = ss.getSheetByName(cfg.sheet) || ss.insertSheet(cfg.sheet);
  const rw = Object.keys(rows).map(k => cfg.fields.map(f => rows[k][f]).concat([rows[k].updated_at]));
  sh.clearContents();
  sh.getRange(1, 1, 1, hd.length).setValues([hd]);
  if (rw.length) {
    // 全部設純文字：防止前導零被吃掉、日期字串被轉型、= 開頭被當公式
    const range = sh.getRange(2, 1, rw.length, hd.length);
    range.setNumberFormat('@');
    range.setValues(rw);
  }

  // Tombstones 為各表共用：保留其他表的列，只替換本表
  const shT = ss.getSheetByName('Tombstones') || ss.insertSheet('Tombstones');
  const tz = ss.getSpreadsheetTimeZone();
  const others = shT.getLastRow() >= 2
    ? shT.getRange(2, 1, shT.getLastRow() - 1, 3).getValues()
        .filter(r => String(r[0]) !== table && r[0] !== '')
        .map(r => [String(r[0]), _cellStr(r[1], tz), _cellStr(r[2], tz)])
    : [];
  const rwT = others.concat(Object.keys(tombs).map(k => [table, k, tombs[k]]));
  shT.clearContents();
  shT.getRange(1, 1, 1, 3).setValues([['table', 'key', 'deleted_at']]);
  if (rwT.length) {
    const rangeT = shT.getRange(2, 1, rwT.length, 3);
    rangeT.setNumberFormat('@');
    rangeT.setValues(rwT);
  }
}

/**
 * 合併本地送來的資料並寫回。呼叫方須持有 LockService 鎖。
 * force = 「覆蓋」：本地全部以 now 為準，雲端有、本地沒有的寫入刪除紀錄。
 */
function _mergeSyncTable(ss, table, p) {
  const cfg = SYNC_TABLES[table];
  const cur = _readSyncTable(ss, table);
  const before = JSON.stringify(cur);
  const rows = cur.rows, tombs = cur.tombs;
  const now = String(p.now || '');
  const incoming = (p.rows || []).filter(r => r && r[cfg.key] != null && String(r[cfg.key]) !== '');

  if (p.force) {
    const keep = {};
    incoming.forEach(r => { keep[String(r[cfg.key])] = true; });
    Object.keys(rows).forEach(k => { if (!keep[k]) tombs[k] = now; });
    incoming.forEach(r => {
      const k = String(r[cfg.key]);
      rows[k] = _syncRow(cfg, r, now, rows[k]);
      delete tombs[k];
    });
  } else {
    (p.tombstones || []).forEach(t => {
      if (!t || t.key == null || t.key === '') return;
      const k = String(t.key), ts = String(t.deleted_at || '');
      if (!tombs[k] || ts > tombs[k]) tombs[k] = ts;
    });
    incoming.forEach(r => {
      const k = String(r[cfg.key]);
      const c = rows[k];
      const ts = r.updated_at == null ? '' : String(r.updated_at);
      if (!c || ts > c.updated_at) rows[k] = _syncRow(cfg, r, ts, c);
    });
  }

  // 刪除 vs 修改：時間較晚者勝
  Object.keys(tombs).forEach(k => {
    const r = rows[k];
    if (!r) return;
    if (r.updated_at && r.updated_at > tombs[k]) delete tombs[k];
    else delete rows[k];
  });

  if (JSON.stringify({ rows, tombs }) !== before) {
    _writeSyncTable(ss, table, rows, tombs);
    _setLastUpdated(table);
  }
  return { rows, tombs };
}

// ── 資料垃圾桶（ADR-028）：逐筆同步表刪除前的整筆資料，所有電腦共用，保留 30 天 ──
// Trash 工作表：id / table / key / label / deleted_at / machine / chunk / data（data 為整筆 JSON，過長分段）
const TRASH_KEEP_DAYS = 30;
const TRASH_CHUNK = 45000;

function _trashSheet(ss) {
  let sh = ss.getSheetByName('Trash');
  if (!sh) {
    sh = ss.insertSheet('Trash');
    sh.getRange(1, 1, 1, 8).setValues([['id', 'table', 'key', 'label', 'deleted_at', 'machine', 'chunk', 'data']]);
  }
  return sh;
}

/** 讀出 { id: item }（data 為字串） */
function _trashRead(sh) {
  const out = {};
  const last = sh.getLastRow();
  if (last < 2) return out;
  const rows = sh.getRange(2, 1, last - 1, 8).getValues().map(r => r.map(v => String(v))).filter(r => r[0]);
  rows.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : Number(a[6]) - Number(b[6]));
  rows.forEach(r => {
    if (!out[r[0]]) out[r[0]] = { id: r[0], table: r[1], key: r[2], label: r[3], deleted_at: r[4], machine: r[5], data: '' };
    out[r[0]].data += r[7];
  });
  return out;
}

function _trashWrite(sh, items) {
  const rows = [];
  Object.keys(items).sort().forEach(id => {
    const it = items[id], d = it.data || '';
    for (let i = 0, c = 0; i < d.length || c === 0; i += TRASH_CHUNK, c++) {
      rows.push([id, it.table, it.key, it.label, it.deleted_at, it.machine, String(c), d.slice(i, i + TRASH_CHUNK)]);
    }
  });
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 8).clearContent();
  if (rows.length) {
    const range = sh.getRange(2, 1, rows.length, 8);
    range.setNumberFormat('@');
    range.setValues(rows);
  }
}

/** 移除超過保留天數的項目；回傳是否有變動 */
function _trashPurge(items, nowIso) {
  const limit = new Date(new Date(nowIso).getTime() - TRASH_KEEP_DAYS * 86400000).toISOString();
  let changed = false;
  Object.keys(items).forEach(id => { if (String(items[id].deleted_at) < limit) { delete items[id]; changed = true; } });
  return changed;
}

/** 放入垃圾桶（同 id 只留一份）；只收逐筆同步表 */
function _trashAdd(items, incoming) {
  (incoming || []).forEach(it => {
    if (!it || !it.id || !SYNC_TABLES[it.table] || typeof it.data !== 'string') return;
    items[String(it.id)] = {
      id: String(it.id).slice(0, 64), table: String(it.table), key: String(it.key || '').slice(0, 200),
      label: String(it.label || '').slice(0, 200), deleted_at: String(it.deleted_at || ''),
      machine: String(it.machine || '').slice(0, 100), data: it.data,
    };
  });
}

// ── Excel 排班範本：Excel 上傳整份活頁簿，其他電腦從 MedBase 下載可操作的副本 ──
// Templates 工作表：id / name / saved_at / by / size / chunk / data（data 為 base64，過長分段）
// 每個名稱只留最近 TPL_KEEP 份；列表只讀前 6 欄，不讀內容
const TPL_KEEP = 5;
const TPL_CHUNK = 45000;
const TPL_MAX_B64 = 28000000;   // 約 20MB 的檔案

function _tplSheet(ss) {
  let sh = ss.getSheetByName('Templates');
  if (!sh) {
    sh = ss.insertSheet('Templates');
    sh.getRange(1, 1, 1, 7).setValues([['id', 'name', 'saved_at', 'by', 'size', 'chunk', 'data']]);
  }
  return sh;
}

/** 讀出 { id: { id, name, saved_at, by, size, data? } }；withData=false 時不讀內容 */
function _tplRead(sh, withData) {
  const out = {};
  const last = sh.getLastRow();
  if (last < 2) return out;
  const rows = sh.getRange(2, 1, last - 1, withData ? 7 : 6).getValues().map(r => r.map(v => String(v))).filter(r => r[0]);
  rows.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : Number(a[5]) - Number(b[5]));
  rows.forEach(r => {
    if (!out[r[0]]) out[r[0]] = { id: r[0], name: r[1], saved_at: r[2], by: r[3], size: Number(r[4]) || 0 };
    if (withData) out[r[0]].data = (out[r[0]].data || '') + r[6];
  });
  return out;
}

function _tplWrite(sh, items) {
  const rows = [];
  Object.keys(items).sort().forEach(id => {
    const it = items[id], d = it.data || '';
    for (let i = 0, c = 0; i < d.length || c === 0; i += TPL_CHUNK, c++) {
      rows.push([id, it.name, it.saved_at, it.by, String(it.size), String(c), d.slice(i, i + TPL_CHUNK)]);
    }
  });
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 7).clearContent();
  if (rows.length) {
    const range = sh.getRange(2, 1, rows.length, 7);
    range.setNumberFormat('@');
    range.setValues(rows);
  }
}

/** 新增一份範本並只留每個名稱最近 TPL_KEEP 份；回傳新 id，格式錯誤時回傳錯誤訊息物件 */
function _tplAdd(items, p, nowIso) {
  const name = String(p.name || '').trim();
  const data = typeof p.data === 'string' ? p.data : '';
  if (!name || name.length > 100) return { error: '範本名稱需為 1～100 字' };
  if (!data || data.length > TPL_MAX_B64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: '範本內容格式錯誤或太大' };
  const id = name + '@' + nowIso;
  items[id] = { id: id, name: name, saved_at: nowIso, by: String(p.by || '').slice(0, 100), size: Math.floor(data.length * 3 / 4), data: data };
  const same = Object.keys(items).filter(k => items[k].name === name).sort((a, b) => items[b].saved_at < items[a].saved_at ? -1 : 1);
  same.slice(TPL_KEEP).forEach(k => { delete items[k]; });
  return { id: id };
}

/** 列表（新的在前，不含內容） */
function _tplList(items) {
  return Object.keys(items).map(k => items[k])
    .sort((a, b) => a.saved_at < b.saved_at ? 1 : a.saved_at > b.saved_at ? -1 : 0)
    .map(it => ({ id: it.id, name: it.name, saved_at: it.saved_at, by: it.by, size: it.size }));
}

// ── 同步基準：某台電腦「覆蓋」後才允許一般同步 ──
// 升級前的雲端資料沒有 updated_at，無法判斷新舊；在基準建立前放行一般同步，
// 不是本地修改被舊資料改回去，就是舊資料蓋掉雲端。
function _getConfigValue(key) {
  const cfg = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Config');
  if (!cfg) return '';
  const row = cfg.getDataRange().getValues().find(r => r[0] === key);
  return row ? String(row[1] || '') : '';
}

function _setConfigValue(key, value) {
  const ss  = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = ss.getSheetByName('Config') || ss.insertSheet('Config');
  const vals = cfg.getDataRange().getValues();
  const idx  = vals.findIndex(r => r[0] === key);
  if (idx >= 0) cfg.getRange(idx + 1, 2).setValue(value);
  else cfg.appendRow([key, value]);
}

function _withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// ── GAS 金鑰與手機登入（ADR-013）────────────────────────────────────
// 金鑰與開關存 Script Properties，不存 Config（開關打開前 getConfig 任何人都讀得到）。
// 首次設定：在 Apps Script 編輯器選 setupApiKey 執行，從「執行記錄」複製金鑰。
const MOBILE_FAIL_TTL = 900;          // 15 分鐘
const MOBILE_MAX_ACCOUNT_FAILS = 5;
const MOBILE_MAX_IP_FAILS = 20;
// 手機（經 Vercel）專用的 action：不論開關，一律要帶金鑰
const KEY_ALWAYS_REQUIRED = { mobileLogin: true, setRequireApiKey: true, botItems: true, scheduleCalendarSettings: true, scheduleCalendarRead: true };

function setupApiKey() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('API_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('API_KEY', key);
  }
  Logger.log('GAS 金鑰：' + key);
  return key;
}

function _apiKey() { return PropertiesService.getScriptProperties().getProperty('API_KEY') || ''; }
function _requireApiKey() { return PropertiesService.getScriptProperties().getProperty('REQUIRE_API_KEY') === 'true'; }

/** 手機憑證指紋：HIS 密碼一改就不同，舊憑證隨之失效 */
function _mobileFp(his, password) {
  return _researchHash(_apiKey(), 'mobile:' + his + ':' + password).slice(0, 32);
}

// ── 手機依身分區分功能（ADR-026）：規則與 src/shared/mobileAccess.ts 相同，修改時兩邊一起改 ──
const MOBILE_FEATURES = {
  sets: ['prescriptions', 'surgery', 'examination', 'disease', 'sets', 'surgeryTypes'],
  contacts: ['physicians', 'contacts'],
  contactSecrets: [],
  items: ['items'],
  memos: ['shiftMemos'],
  care: ['emergency', 'handbook'],
  npDuty: [],
  aiDocs: [],
  research: [],
};
const MOBILE_FEATURE_KEYS = Object.keys(MOBILE_FEATURES);
const MOBILE_DEFAULT_ACCESS = {
  doctor: MOBILE_FEATURE_KEYS.slice(),
  np: MOBILE_FEATURE_KEYS.slice(),
  nurse: ['contacts', 'memos', 'care', 'npDuty'],
};
/** 需要權限的手機 action（readTable 另依資料表判斷） */
const MOBILE_ACTION_FEATURE = {
  getNpDutyVersions: 'npDuty', getNpDutyMonths: 'npDuty',
  researchLogin: 'research', researchListBackups: 'research', researchGetBackup: 'research',
};

function _mobileIdentity(title) {
  const t = String(title || '');
  if (t.indexOf('專科護理') >= 0) return 'np';
  if (t.indexOf('醫師') >= 0) return 'doctor';
  if (t.indexOf('護理') >= 0) return 'nurse';
  return 'other';
}

function _mobileNormalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  ['doctor', 'np', 'nurse'].forEach(id => {
    const v = src[id];
    out[id] = Array.isArray(v) ? MOBILE_FEATURE_KEYS.filter(k => v.indexOf(k) >= 0) : MOBILE_DEFAULT_ACCESS[id].slice();
  });
  return out;
}

function _mobileMatrix() {
  try { return _mobileNormalize(JSON.parse(_getConfigValue('mobile_access') || 'null')); }
  catch (e) { return _mobileNormalize(null); }
}

const _isTrue = v => v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true';

/** 登入者的手機權限：{ identity, admin, features } */
function _mobileAccess(person, matrix) {
  const identity = _mobileIdentity(person && person.title);
  const admin = !!person && _isTrue(person.mobile_admin);
  const m = matrix || _mobileMatrix();
  const features = admin ? MOBILE_FEATURE_KEYS.slice() : m[identity === 'other' ? 'nurse' : identity].slice();
  return { identity: identity, admin: admin, features: features };
}

/** 手機讀資料表：沒有權限回傳 null；通訊錄去掉管理者欄，沒有「通訊錄密碼」時去掉密碼 */
function _mobileTableRows(access, table, rows) {
  const feature = MOBILE_FEATURE_KEYS.find(k => MOBILE_FEATURES[k].indexOf(table) >= 0);
  if (!feature || access.features.indexOf(feature) < 0) return null;
  if (table !== 'physicians') return rows;
  const secrets = access.features.indexOf('contactSecrets') >= 0;
  return rows.map(r => {
    const o = Object.assign({}, r);
    delete o.mobile_admin;
    if (!secrets) { delete o.his_password; delete o.phs_password; }
    return o;
  });
}

function _findPhysicianByHis(ss, his) {
  const rows = _readSyncTable(ss, 'physicians', true).rows;
  const key = String(his || '').trim();
  if (!key) return null;
  for (const k in rows) {
    if (String(rows[k].his_account || '').trim() === key) return rows[k];
  }
  return null;
}



// ── 論文專案：個人雲端備份（ADR-012）──────────────────────────────────
// ResearchUsers：his / salt / pin_hash / failed / locked_until / created_at
// ResearchBackups：his / day / updated_at / chunk / data（依日期保留最近 3 天，每格上限 5 萬字故分段）
// 憑證存 CacheService（最長 6 小時），過期需重新輸入 PIN
const RESEARCH_MAX_FAILED = 5;
const RESEARCH_LOCK_MINUTES = 15;
const RESEARCH_KEEP_DAYS = 3;
const RESEARCH_CHUNK = 45000;
const RESEARCH_TOKEN_TTL = 21600;

function _researchHash(salt, pin) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pin, Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function _researchUsersSheet(ss) {
  let sh = ss.getSheetByName('ResearchUsers');
  if (!sh) {
    sh = ss.insertSheet('ResearchUsers');
    sh.getRange('A:F').setNumberFormat('@');
    sh.getRange(1, 1, 1, 6).setValues([['his', 'salt', 'pin_hash', 'failed', 'locked_until', 'created_at']]);
  }
  return sh;
}

function _researchFindUser(sh, his) {
  const last = sh.getLastRow();
  if (last < 2) return null;
  const vals = sh.getRange(2, 1, last - 1, 6).getValues();
  for (let i = 0; i < vals.length; i++) {
    if (String(vals[i][0]) === his) {
      return { row: i + 2, salt: String(vals[i][1]), hash: String(vals[i][2]), failed: Number(vals[i][3] || 0), lockedUntil: String(vals[i][4] || '') };
    }
  }
  return null;
}

function _researchIssueToken(his) {
  const token = Utilities.getUuid();
  CacheService.getScriptCache().put('research_token_' + token, his, RESEARCH_TOKEN_TTL);
  return token;
}

function _researchCheckToken(his, token) {
  if (!token) return false;
  return CacheService.getScriptCache().get('research_token_' + token) === String(his);
}

function _researchBackupsSheet(ss) {
  let sh = ss.getSheetByName('ResearchBackups');
  if (!sh) {
    sh = ss.insertSheet('ResearchBackups');
    sh.getRange('A:E').setNumberFormat('@');
    sh.getRange(1, 1, 1, 5).setValues([['his', 'day', 'updated_at', 'chunk', 'data']]);
  }
  return sh;
}

/** 讀出全部備份列：[{ his, day, updated_at, chunk, data }] */
function _researchReadBackups(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 5).getValues().map(r => ({
    his: String(r[0]), day: String(r[1]), updated_at: String(r[2]), chunk: Number(r[3]), data: String(r[4]),
  }));
}

function _researchWriteBackups(sh, rows) {
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 5).clearContent();
  if (!rows.length) return;
  const range = sh.getRange(2, 1, rows.length, 5);
  range.setNumberFormat('@');
  range.setValues(rows.map(r => [r.his, r.day, r.updated_at, String(r.chunk), r.data]));
}

/** 某人各日期的最新備份（新到舊） */
function _researchDays(rows, his) {
  const days = {};
  rows.forEach(r => { if (r.his === his) days[r.day] = r.updated_at; });
  return Object.keys(days).sort().reverse().map(d => ({ day: d, updated_at: days[d] }));
}


// ── 排班 v3 文件庫（ADR-014）──────────────────────────────────────────
// SchDocs：key | version | chunk | data（整份 JSON 分段存，每段 ≤ 45000 字）
// 寫入以版本比對（compare-and-swap）：帶來的 base 與雲端版本不同時
//   prebook:* 逐格合併（同格以較晚 at 為準）、log:* 與 notices 聯集，其餘回傳衝突與雲端版本。
const SCH_CHUNK = 45000;

function _schSheet(ss) {
  let sh = ss.getSheetByName('SchDocs');
  if (!sh) {
    sh = ss.insertSheet('SchDocs');
    sh.getRange('A:D').setNumberFormat('@');
    sh.getRange(1, 1, 1, 4).setValues([['key', 'version', 'chunk', 'data']]);
  }
  return sh;
}

/** 讀出全部文件：{ key: { version, json } } */
function _schReadAll(sh) {
  const last = sh.getLastRow();
  const out = {};
  if (last < 2) return out;
  const rows = sh.getRange(2, 1, last - 1, 4).getValues()
    .map(r => ({ key: String(r[0]), version: String(r[1]), chunk: Number(r[2]), data: String(r[3]) }))
    .filter(r => r.key);
  rows.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.chunk - b.chunk);
  rows.forEach(r => {
    if (!out[r.key]) out[r.key] = { version: r.version, json: '' };
    out[r.key].json += r.data;
  });
  return out;
}

function _schWriteAll(sh, docs) {
  const rows = [];
  Object.keys(docs).sort().forEach(k => {
    const s = docs[k].json;
    for (let i = 0, c = 0; i < s.length || c === 0; i += SCH_CHUNK, c++) {
      rows.push([k, docs[k].version, String(c), s.slice(i, i + SCH_CHUNK)]);
    }
  });
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 4).clearContent();
  if (rows.length) {
    const range = sh.getRange(2, 1, rows.length, 4);
    range.setNumberFormat('@');
    range.setValues(rows);
  }
}

/** 多台電腦同時修改時的合併；回傳 null 表示不可合併（衝突） */
function _schMerge(key, curJson, incJson) {
  const cur = JSON.parse(curJson), inc = JSON.parse(incJson);
  if (key.indexOf('prebook:') === 0) {
    const cells = Object.assign({}, cur.cells);
    Object.keys(inc.cells || {}).forEach(k => {
      const a = cells[k], b = inc.cells[k];
      if (!a || String(b.at) > String(a.at)) cells[k] = b;
    });
    return JSON.stringify({ ym: cur.ym, cells: cells });
  }
  if (key.indexOf('log:') === 0) {
    const seen = {};
    const all = [];
    (cur.entries || []).concat(inc.entries || []).forEach(e => {
      const id = e.at + '|' + e.actor + '|' + e.action + '|' + e.detail;
      if (!seen[id]) { seen[id] = true; all.push(e); }
    });
    all.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
    return JSON.stringify({ key: cur.key, entries: all.slice(-2000) });
  }
  if (key === 'notices') {
    const byId = {};
    cur.concat(inc).forEach(n => {
      const o = byId[n.id];
      byId[n.id] = o ? Object.assign({}, o, { read: o.read || n.read, sent: o.sent || n.sent }) : n;
    });
    return JSON.stringify(Object.keys(byId).map(k => byId[k]).sort((a, b) => a.at < b.at ? -1 : 1));
  }
  return null;
}

/** 新版本號：伺服器時間，同一毫秒遞增避免重複 */
function _schVersion(prev) {
  let v = new Date().toISOString();
  if (prev && v <= prev) v = prev.slice(0, -1) + '1Z';
  return v;
}

/**
 * 寫入多份文件。items: [{ key, json, base }]；base 為用戶端最後看到的雲端版本（新文件為 null）。
 * 回傳每份：{ key, ok, version, json? }；json 只在合併或衝突時回傳（用戶端以此為準）。
 */
function _schPut(docs, items) {
  return items.map(it => {
    const cur = docs[it.key];
    if (!cur || cur.version === (it.base || '')) {
      const v = _schVersion(cur && cur.version);
      docs[it.key] = { version: v, json: it.json };
      return { key: it.key, ok: true, version: v };
    }
    const merged = _schMerge(it.key, cur.json, it.json);
    if (merged === null) return { key: it.key, ok: false, conflict: true, version: cur.version, json: cur.json };
    const v = _schVersion(cur.version);
    docs[it.key] = { version: v, json: merged };
    return { key: it.key, ok: true, merged: true, version: v, json: merged };
  });
}

// ── 班表分頁（Schedule_YYYYMM）───────────────────────────────────────
// Sheets 會把「8-4」這類班別自動轉成日期，寫入前一律設純文字；
// 已被轉成日期的舊格子，讀出時還原成「月-日」（班別代碼不會是真正的日期）。
function _writeScheduleSheet(sh, rows) {
  _scheduleVersionSet(sh.getName());
  const hd = ['姓名'];
  for (let d = 1; d <= 31; d++) hd.push(d + '日');
  sh.clearContents();
  sh.getRange(1, 1, 1, hd.length).setValues([hd]);
  if (rows.length) {
    const range = sh.getRange(2, 1, rows.length, hd.length);
    range.setNumberFormat('@');
    range.setValues(rows.map(r => r.map(v => (v == null ? '' : String(v)))));
  }
}

// 班表分頁版本（ADR-022）：每次寫入記時間戳，schList 一併回傳，手機版本相同就不重新下載
const SCH_VER_PREFIX = 'schver:';

function _scheduleVersionSet(name) {
  const v = new Date().toISOString();
  PropertiesService.getScriptProperties().setProperty(SCH_VER_PREFIX + name, v);
  return v;
}

/** 單一分頁的版本；舊分頁還沒有版本時補一個 */
function _scheduleVersion(name) {
  return PropertiesService.getScriptProperties().getProperty(SCH_VER_PREFIX + name) || _scheduleVersionSet(name);
}

/**
 * 所有班表分頁的版本 { Schedule_YYYYMM: 時間戳 }。
 * 第一次呼叫時替既有的班表分頁補上版本，之後只讀 Script Properties（不開試算表）。
 */
function _scheduleVersions(ss) {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('schver_init')) {
    const sid = _getConfigValue('schedule_spreadsheet_id');
    const tss = sid ? SpreadsheetApp.openById(sid) : ss;
    tss.getSheets().map(s => s.getName()).filter(n => /^Schedule_(?:[A-Za-z0-9]+_)?\d{6}$/.test(n)).forEach(_scheduleVersion);
    props.setProperty('schver_init', '1');
  }
  const all = props.getProperties(), out = {};
  Object.keys(all).forEach(k => { if (k.indexOf(SCH_VER_PREFIX) === 0) out[k.slice(SCH_VER_PREFIX.length)] = all[k]; });
  return out;
}

function _readScheduleValues(sh, tz) {
  return sh.getDataRange().getValues().map(r => r.map(v =>
    v instanceof Date ? Utilities.formatDate(v, tz, 'M-d') : v));
}

// ── 手機存取排班 v3（ADR-015）─────────────────────────────────────────
// 角色一律由 GAS 依 HIS 帳號查 people 決定，並只看自己群組的文件（ADR-025；super 可指定群組）：
// scheduler／super 可讀寫該群組全部文件與 notices（人員、群組、假日、8-4、春節只有 super 能寫），
// 員工只能讀 prebook:*、est:*、shifts、holidays、同群組的精簡 people 與自己的通知，寫入只能透過 mobileSetPrebook。
// 不在名單或未分組的人看不到任何排班文件。
const SCH_MARKS = ['勿休', '勿值'];
const SCH_DEFAULT_CODES = ['D', 'NrsD', 'N', 'S1', 'H3', 'OFF', '公假'];
const SCH_DEFAULT_OFF_CODES = ['OFF', '公假'];

// ── 排班群組（ADR-025）：規則與 src/shared/sched/groups.ts 相同，修改時兩邊一起改 ──
// 預設群組沿用舊 key；其他群組的文件加前綴「群組/」；共用文件全院一份。
const SCH_DEFAULT_GROUP = '9A9B';
const SCH_SHARED = ['people', 'groups', 'holidays', 'duty84', 'cny', 'notices', 'leaveRules', 'leaveOpen'];
const SCH_SUPER_ONLY = ['people', 'groups', 'holidays', 'duty84', 'cny', 'leaveRules', 'leaveOpen'];
/** 個人薪資設定（時薪、值班費，ADR-027）：不進任何同步清單，只能經 mobileGetPay／mobileSetPay 讀寫本人的 */
const SCH_HIDDEN = ['pay', 'prefs', 'tips'];
const SCH_CLIENT_SCHEMA = 2;
const SCH_GROUP_ID = /^[A-Za-z0-9]{1,12}$/;

function _schFullKey(group, base) {
  return SCH_SHARED.indexOf(base) >= 0 || group === SCH_DEFAULT_GROUP ? base : group + '/' + base;
}

function _schSplitKey(key) {
  const i = key.indexOf('/');
  if (i > 0) return { group: key.slice(0, i), base: key.slice(i + 1) };
  return { group: SCH_SHARED.indexOf(key) >= 0 ? null : SCH_DEFAULT_GROUP, base: key };
}

function _schSheetName(group, ym) {
  return group === SCH_DEFAULT_GROUP ? 'Schedule_' + ym : 'Schedule_' + group + '_' + ym;
}

/** 人員所屬群組：尚未設定群組欄位的舊資料，9A／9B 視為預設群組，其他為未分組 */
function _schPersonGroup(p) {
  if (p.group !== undefined && p.group !== null) return String(p.group);
  return /^9[AB]$/i.test(String(p.unit || '').trim()) ? SCH_DEFAULT_GROUP : '';
}

function _schGroups(docs) {
  const list = _schParse(docs, 'groups', []).slice();
  if (!list.some(g => g.id === SCH_DEFAULT_GROUP)) list.unshift({ id: SCH_DEFAULT_GROUP, name: '9A／9B', order: 0 });
  return list.sort((a, b) => a.order - b.order);
}

/** 手機可看的群組：不在名單或未分組 → null；super 可指定其他群組，其他人固定自己的群組 */
function _schViewGroup(docs, person, want) {
  if (!person) return null;
  if (person.role === 'super') {
    if (want && _schGroups(docs).some(g => g.id === want)) return String(want);
    return person.group || SCH_DEFAULT_GROUP;
  }
  return person.group || null;
}

/** 群組視角：只含該群組與共用文件，key 去掉群組前綴 */
function _schView(docs, group) {
  const v = {};
  Object.keys(docs).forEach(k => {
    if (SCH_HIDDEN.indexOf(k) >= 0) return;
    const s = _schSplitKey(k);
    if (s.group === null || s.group === group) v[s.base] = docs[k];
  });
  return v;
}

/** 桌機的原始清單也不含個人薪資設定 */
function _schNoHidden(docs) {
  const out = {};
  Object.keys(docs).forEach(k => { if (SCH_HIDDEN.indexOf(k) < 0) out[k] = docs[k]; });
  return out;
}

/** 視角內的文件寫回 */
function _schUnview(docs, view, group) {
  Object.keys(view).forEach(b => { docs[_schFullKey(group, b)] = view[b]; });
}

/** 已發布班表分頁版本 → 該群組的（名稱去掉群組，手機一律看 Schedule_YYYYMM） */
function _schGroupSheets(versions, group) {
  const out = {};
  Object.keys(versions).forEach(n => {
    const m = /^Schedule_(?:([A-Za-z0-9]+)_)?(\d{6})$/.exec(n);
    if (m && (m[1] || SCH_DEFAULT_GROUP) === group) out['Schedule_' + m[2]] = versions[n];
  });
  return out;
}

/**
 * 解析請求的群組視角：手機依身分（白名單：不在名單／未分組 → denied）；
 * 伺服器端（Vercel 換班）帶 group 時用該群組；桌機不帶 group 為原始全部文件（group＝null）。
 */
function _schRequestView(docs, p) {
  if (p._mobile) {
    const person = _schPerson(docs, p._mobile.his);
    const group = _schViewGroup(docs, person, p.group ? String(p.group) : '');
    return { mobile: true, person: person, group: group, denied: !group };
  }
  if (p.group) {
    const g = String(p.group);
    return { mobile: false, person: null, group: g, denied: !SCH_GROUP_ID.test(g) };
  }
  return { mobile: false, person: null, group: null, denied: false };
}

function _schParse(docs, key, fallback) {
  try { return docs[key] ? JSON.parse(docs[key].json) : fallback; } catch (e) { return fallback; }
}

/** HIS 帳號 → 排班人員（people 文件，需啟用）；找不到回 null */
function _schPerson(docs, his) {
  const key = String(his || '').trim();
  if (!key) return null;
  const p = _schParse(docs, 'people', []).find(x => String(x.his || '').trim() === key && x.active);
  return p ? { id: p.id, name: p.name, role: p.role || 'employee', unit: p.unit || '', group: _schPersonGroup(p) } : null;
}

// Apple 行事曆不會附上 MedBase 登入憑證。訂閱僅能讀到建立者本人的已發布班別。
const SCH_CALENDAR_HEX = /^[a-f0-9]{64}$/;
const SCH_CALENDAR_PREFIX = 'scheduleCalendar:';

function _schCalendarSettings(ss, p) {
  if (!p._mobile || !SCH_CALENDAR_HEX.test(String(p.selector || ''))) {
    return { ok: false, code: 'FORBIDDEN', error: '請先登入 MedBase' };
  }
  const props = PropertiesService.getScriptProperties();
  const key = SCH_CALENDAR_PREFIX + p.selector;
  if (p.operation === 'revoke') {
    _withLock(() => props.deleteProperty(key));
    return { ok: true, active: false };
  }
  const person = _schPerson(_schReadAll(_schSheet(ss)), p._mobile.his);
  if (!person || !SCH_GROUP_ID.test(person.group)) {
    return { ok: false, code: 'FORBIDDEN', error: '你尚未分配排班群組' };
  }
  if (p.operation === 'status') {
    const sub = JSON.parse(props.getProperty(key) || 'null');
    return { ok: true, active: !!sub && sub.his === p._mobile.his && sub.personId === person.id && sub.fp === p._mobile.fp };
  }
  if (p.operation !== 'create' || !SCH_CALENDAR_HEX.test(String(p.digest || ''))) {
    return { ok: false, code: 'INVALID', error: '行事曆訂閱設定無效' };
  }
  _withLock(() => props.setProperty(key, JSON.stringify({
    his: p._mobile.his, personId: person.id, fp: p._mobile.fp, digest: p.digest,
  })));
  return { ok: true, active: true };
}

function _schCalendarRead(ss, p) {
  const denied = { ok: false, code: 'NOT_FOUND' };
  if (!SCH_CALENDAR_HEX.test(String(p.selector || '')) || !SCH_CALENDAR_HEX.test(String(p.digest || ''))) return denied;
  return _withLock(() => {
    const sub = JSON.parse(PropertiesService.getScriptProperties().getProperty(SCH_CALENDAR_PREFIX + p.selector) || 'null');
    if (!sub || sub.digest !== p.digest) return denied;
    const account = _findPhysicianByHis(ss, sub.his);
    if (!account || !account.his_password || _mobileFp(sub.his, account.his_password) !== sub.fp) return denied;
    const docs = _schReadAll(_schSheet(ss));
    const person = _schPerson(docs, sub.his);
    if (!person || person.id !== sub.personId || !SCH_GROUP_ID.test(person.group)) return denied;

    // 舊班表以姓名為列鍵，遇到同群組同名時不可猜測是哪一人的班。
    const personName = String(person.name || '').trim();
    const plainName = value => String(value || '').replace(/^[A-Z]/, '').trim();
    const names = _schParse(docs, 'people', []).filter(other =>
      _schPersonGroup(other) === person.group && plainName(other.name) === plainName(personName));
    if (names.length !== 1 || !personName) return { ok: false, code: 'AMBIGUOUS' };

    const sid = _getConfigValue('schedule_spreadsheet_id');
    const tss = sid ? SpreadsheetApp.openById(sid) : ss;
    const tz = tss.getSpreadsheetTimeZone();
    const current = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMM');
    const year = Number(current.slice(0, 4)), month = Number(current.slice(4));
    const holidays = _schParse(docs, 'holidays', {});
    const shiftsKey = _schFullKey(person.group, 'shifts');
    const labels = new Map([['OFF', '休假'], ['S1', '正常班'], ['H3', '週六半天']]);
    for (const shift of _schParse(docs, shiftsKey, [])) {
      if (shift.name) labels.set(shift.code, shift.name);
    }
    const months = [];
    for (const offset of [-1, 0, 1, 2]) {
      const ym = new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7).replace('-', '');
      const name = _schSheetName(person.group, ym);
      const sheet = tss.getSheetByName(name);
      if (!sheet) continue;
      const rows = _readScheduleValues(sheet, tz).slice(1).filter(row =>
        String(row[0] || '').trim() === personName || plainName(row[0]) === personName);
      if (rows.length > 1) return { ok: false, code: 'AMBIGUOUS' };
      if (!rows.length) continue;
      const version = [_scheduleVersion(name), docs.holidays && docs.holidays.version, docs[shiftsKey] && docs[shiftsKey].version]
        .filter(value => value && !isNaN(Date.parse(value))).sort().pop();
      months.push({ ym, version, days: _schCalendarDays(ym, rows[0], holidays, labels) });
    }
    return { ok: true, months };
  });
}

function _schCalendarDays(ym, row, holidays, labels) {
  const year = Number(ym.slice(0, 4)), month = Number(ym.slice(4));
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 1, i + 1));
    const day = date.toISOString().slice(0, 10);
    let code = String(row[i + 1] == null ? '' : row[i + 1]).trim();
    if (!code && !(holidays.days && day in holidays.days && !(holidays.cnyNormal || []).includes(day))) {
      const dow = (holidays.workdays || []).includes(day) ? 1 : date.getUTCDay();
      code = dow === 0 ? '' : dow === 6 ? 'H3' : 'S1';
    }
    if (!code) return '';
    const label = labels.get(code);
    return label && label !== code ? label + ' ' + code : code;
  });
}

function _schIsStaff(person) {
  return !!person && (person.role === 'scheduler' || person.role === 'super');
}

/** 員工可讀的文件 */
function _schEmployeeKey(key) {
  return key.indexOf('prebook:') === 0 || key.indexOf('est:') === 0
    || key === 'people' || key === 'shifts' || key === 'holidays' || key === 'notices' || key === 'cny'
    // 假勤（ADR-027）：已發布月份只有自己那列、自己的加班與期初餘額
    || key.indexOf('month:') === 0 || key.indexOf('overtime:') === 0 || key === 'leaveRules' || key === 'leaveOpen';
}

/**
 * 依角色過濾讀取：員工的 people 只留同群組的姓名單位、notices 只留自己的；
 * cny（全外科春節輪值）附上輪序與輪值表上所有人的姓名單位（員工的 people 看不到其他群組），
 * 輪序沒設定獨立順序時依人員主檔順序（與 src/shared/sched/engine/rotation.ts cnyOrderIds 相同）
 */
function _schMobileView(person, key, doc, src) {
  if (_schIsStaff(person)) return doc;
  if (key === 'cny') {
    const c = JSON.parse(doc.json);
    const all = src && src.people ? JSON.parse(src.people.json) : [];
    const has = {};
    all.forEach(p => { has[p.id] = p; });
    const order = c.order ? c.order.filter(id => has[id])
      : all.slice().sort((a, b) => a.order - b.order).map(p => p.id);
    const ids = {};
    order.forEach(id => { ids[id] = 1; });
    (c.log || []).forEach(e => { if (e.D) ids[e.D] = 1; if (e.N) ids[e.N] = 1; });
    // 換班紀錄（只給日期、班別、誰換給誰、備註）
    const swaps = (c.swaps || []).map(s => ({ id: s.id, group: s.group, date: s.date, code: s.code, from: s.from, to: s.to, at: s.at, note: s.note || '' }));
    swaps.forEach(s => { ids[s.from] = 1; ids[s.to] = 1; });
    const names = {};
    Object.keys(ids).forEach(id => {
      const p = has[id];
      if (p) names[id] = { name: p.name, unit: p.unit || '', active: !!p.active, exemptCny: !!p.exemptCny };
    });
    return { version: doc.version, json: JSON.stringify({ order: order, join: c.join || {}, log: c.log || [], lastD: c.lastD || {}, names: names, swaps: swaps }) };
  }
  if (key === 'people') {
    const list = JSON.parse(doc.json).filter(p => person && _schPersonGroup(p) === person.group)
      // 本人另附到職日（計算特休，ADR-027）
      .map(p => Object.assign({ id: p.id, name: p.name, unit: p.unit, active: p.active, order: p.order }, p.id === person.id ? { hireDate: p.hireDate || '' } : {}));
    return { version: doc.version, json: JSON.stringify(list) };
  }
  if (key === 'notices') {
    const list = JSON.parse(doc.json).filter(n => person && n.personId === person.id);
    return { version: doc.version, json: JSON.stringify(list) };
  }
  const me = person ? person.id : '';
  if (key.indexOf('month:') === 0) {
    const m = JSON.parse(doc.json);
    const out = { ym: m.ym, status: m.status };
    if (m.status === 'published') {
      out.roster = (m.roster || []).filter(r => r.personId === me);
      out.schedule = m.schedule && m.schedule[me] ? { [me]: m.schedule[me] } : {};
    }
    return { version: doc.version, json: JSON.stringify(out) };
  }
  if (key.indexOf('overtime:') === 0) {
    const o = JSON.parse(doc.json);
    return { version: doc.version, json: JSON.stringify({ ym: o.ym, items: (o.items || []).filter(i => i.personId === me) }) };
  }
  if (key === 'leaveOpen') {
    const all = JSON.parse(doc.json);
    return { version: doc.version, json: JSON.stringify(all[me] ? { [me]: all[me] } : {}) };
  }
  return doc;
}

const _num = (v, min, max) => { const n = Number(v); return isFinite(n) ? Math.min(max, Math.max(min, n)) : 0; };

/** 員工登記／刪除自己的加班（op: add | delete）；直接改 view，回傳 { ok, error? } */
function _schSetOvertime(view, person, p, nowIso) {
  if (!person) return { ok: false, error: '你不在排班名單中' };
  const ym = String(p.ym || '');
  if (!/^\d{6}$/.test(ym)) return { ok: false, error: '月份格式錯誤' };
  const key = 'overtime:' + ym;
  const doc = _schParse(view, key, { ym: ym, items: [] });
  if (p.op === 'delete') {
    const before = doc.items.length;
    doc.items = doc.items.filter(i => !(i.id === p.id && i.personId === person.id));
    if (doc.items.length === before) return { ok: false, error: '找不到這筆加班' };
  } else {
    const day = Number(p.day), hours = Number(p.hours);
    if (!(day >= 1 && day <= _schDaysIn(ym))) return { ok: false, error: '日期錯誤' };
    if (!(hours > 0 && hours <= 24)) return { ok: false, error: '時數須在 0～24 小時之間' };
    doc.items.push({ id: Utilities.getUuid(), personId: person.id, day: day, hours: hours, note: String(p.note || '').slice(0, 100), at: nowIso });
  }
  view[key] = { version: _schVersion(view[key] && view[key].version), json: JSON.stringify(doc) };
  return { ok: true };
}

/**
 * 假勤資料的對象：省略 targetId＝本人；指定別人時呼叫者須為 super，且對方在人員名單中。
 * 回傳 { id } 或 { error }
 */
function _schLeaveTarget(docs, person, targetId) {
  if (!person) return { error: '你不在排班名單中' };
  const id = targetId ? String(targetId) : person.id;
  if (id === person.id) return { id: id };
  if (person.role !== 'super') return { error: '只有 super 可以修改別人的假勤資料' };
  if (!_schParse(docs, 'people', []).some(x => x.id === id)) return { error: '找不到這位人員' };
  return { id: id };
}

/** 設定期初餘額（本人，或 super 指定 targetId） */
function _schSetLeaveOpen(docs, person, o, targetId) {
  const t = _schLeaveTarget(docs, person, targetId);
  if (t.error) return { ok: false, error: t.error };
  if (!o || !/^\d{6}$/.test(String(o.from || ''))) return { ok: false, error: '起算月份格式錯誤' };
  const until = String(o.carryUntil || '');
  if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) return { ok: false, error: '展延到期日格式錯誤' };
  const all = _schParse(docs, 'leaveOpen', {});
  all[t.id] = {
    from: String(o.from), annual: _num(o.annual, -9999, 9999), carry: _num(o.carry, 0, 9999), carryUntil: until,
    comp: _num(o.comp, -9999, 9999), swap: _num(o.swap, -9999, 9999),
  };
  docs.leaveOpen = { version: _schVersion(docs.leaveOpen && docs.leaveOpen.version), json: JSON.stringify(all) };
  return { ok: true };
}

/** 個人偏好（手機班表自選顏色）：只寫本人的；colors 為 代號 → { bg, text }（#rrggbb） */
function _schSetPrefs(docs, person, prefs) {
  if (!person) return { ok: false, error: '你不在排班名單中' };
  const hex = v => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  const src = prefs && prefs.colors && typeof prefs.colors === 'object' ? prefs.colors : {};
  const colors = {};
  Object.keys(src).slice(0, 40).forEach(k => { const c = src[k]; if (c && hex(c.bg) && hex(c.text)) colors[String(k).slice(0, 10)] = { bg: c.bg, text: c.text }; });
  const all = _schParse(docs, 'prefs', {});
  all[person.id] = { colors: colors };
  docs.prefs = { version: _schVersion(docs.prefs && docs.prefs.version), json: JSON.stringify(all) };
  return { ok: true };
}

/** 新手提示紀錄（跟著 HIS 帳號，桌機用）：{ off: 是否關閉, seen: 已看過的提示 id } */
function _schGetTips(docs, his) {
  const key = String(his || '').trim();
  return key ? (_schParse(docs, 'tips', {})[key] || null) : null;
}

function _schSetTips(docs, his, tips) {
  const key = String(his || '').trim();
  if (!key || key.length > 40) return { ok: false, error: '缺少 HIS 帳號' };
  const src = tips && typeof tips === 'object' ? tips : {};
  const seen = (Array.isArray(src.seen) ? src.seen : []).filter(x => typeof x === 'string' && x.length <= 40).slice(0, 200);
  const all = _schParse(docs, 'tips', {});
  all[key] = { off: !!src.off, seen: seen };
  docs.tips = { version: _schVersion(docs.tips && docs.tips.version), json: JSON.stringify(all) };
  return { ok: true };
}

/** 值班費：單一金額，或依日別（平日／週六／週日／國定／春節）分價；空白＝null */
function _schDutyPay(v) {
  if (v === '' || v == null) return null;
  if (typeof v !== 'object') return _num(v, 0, 1000000);
  const out = {};
  ['weekday', 'saturday', 'sunday', 'holiday', 'cny'].forEach(k => {
    if (v[k] !== '' && v[k] != null) out[k] = _num(v[k], 0, 1000000);
  });
  return Object.keys(out).length ? out : null;
}

/** 設定時薪與各班別值班費（本人，或 super 指定 targetId） */
function _schSetPay(docs, person, pay, targetId) {
  const t = _schLeaveTarget(docs, person, targetId);
  if (t.error) return { ok: false, error: t.error };
  const dutyPay = {};
  const src = pay && pay.dutyPay && typeof pay.dutyPay === 'object' ? pay.dutyPay : {};
  Object.keys(src).slice(0, 40).forEach(k => {
    const v = _schDutyPay(src[k]);
    if (v !== null) dutyPay[String(k).slice(0, 10)] = v;
  });
  const all = _schParse(docs, 'pay', {});
  all[t.id] = { hourly: _num(pay && pay.hourly, 0, 100000), dutyPay: dutyPay };
  // 薪資條結構（本薪、專業加給、自訂項目），時薪由此換算
  const sal = pay && pay.salary && typeof pay.salary === 'object' ? pay.salary : null;
  if (sal) {
    all[t.id].salary = {
      base: _num(sal.base, 0, 10000000), professional: _num(sal.professional, 0, 10000000),
      custom: (Array.isArray(sal.custom) ? sal.custom : []).slice(0, 20).map(c => ({
        name: String((c && c.name) || '').slice(0, 30), amount: _num(c && c.amount, -10000000, 10000000), counted: !!(c && c.counted),
      })),
    };
  }
  docs.pay = { version: _schVersion(docs.pay && docs.pay.version), json: JSON.stringify(all) };
  return { ok: true };
}

function _schDaysIn(ym) {
  return new Date(Number(ym.slice(0, 4)), Number(ym.slice(4, 6)), 0).getDate();
}

/**
 * 員工登記自己的預班。cells: [{ day, v }]（v 為 null＝清空）。
 * 驗證：月份為開放預班、本人在名單且在職、不可改系統預填、值限班別（不含離開單位類；遠期月份只限休假類）或勿休／勿值。
 * 直接改 docs（呼叫端負責寫回）；回傳 { ok, applied, rejected[] }。
 */
function _schSetPrebook(docs, person, ym, cells, nowIso) {
  if (!person) return { ok: false, error: '你不在排班名單中，無法登記預班' };
  if (!/^\d{6}$/.test(String(ym))) return { ok: false, error: '月份格式錯誤' };
  const month = _schParse(docs, 'month:' + ym, null);
  if (!month || month.status !== 'open') return { ok: false, error: '這個月份目前不開放預班' };
  const me = (month.roster || []).find(r => r.personId === person.id);
  if (!me || !me.flags || !me.flags.active) return { ok: false, error: '你不在這個月份的排班名單中' };
  const shifts = _schParse(docs, 'shifts', null);
  // 遠期月份（prefilled === false）只能登記休假類與限制註記（ADR-020）
  const far = month.prefilled === false;
  const codes = (shifts
    ? shifts.filter(x => far ? x.takesOff : !x.reducesOff).map(x => x.code)
    : (far ? SCH_DEFAULT_OFF_CODES : SCH_DEFAULT_CODES)).concat(SCH_MARKS);
  const nd = _schDaysIn(ym);
  const pb = _schParse(docs, 'prebook:' + ym, { ym: ym, cells: {} });
  const rejected = [], applied = [];
  (cells || []).slice(0, 31).forEach(c => {
    const day = Number(c && c.day), v = c && c.v ? String(c.v) : null;
    const k = person.id + '|' + day;
    const cur = pb.cells[k];
    if (!(day >= 1 && day <= nd)) return rejected.push({ day: day, reason: '日期錯誤' });
    if (cur && cur.src === 'sys' && cur.v && cur.auto && v !== '公假') return rejected.push({ day: day, reason: '週日／國定假日自動補休，只能改成公假' });
    if (cur && cur.src === 'sys' && cur.v && !cur.auto) return rejected.push({ day: day, reason: '系統預填不可修改' });
    if (v !== null && codes.indexOf(v) < 0) return rejected.push({ day: day, reason: far ? '遠期月份只能登記休假' : '不允許的班別' });
    const before = cur && cur.v ? cur.v : '';
    if (before === (v || '')) return;
    pb.cells[k] = { v: v, src: 'emp', by: person.id, at: nowIso };
    applied.push({ day: day, from: before, to: v || '' });
  });
  if (applied.length) {
    docs['prebook:' + ym] = { version: _schVersion(docs['prebook:' + ym] && docs['prebook:' + ym].version), json: JSON.stringify(pb) };
    const lk = 'log:' + ym;
    const log = _schParse(docs, lk, { key: ym, entries: [] });
    const m = Number(ym.slice(4));
    log.entries.push({
      at: nowIso, actor: person.name + '（手機）', action: '預班改格',
      detail: applied.map(a => person.name + ' ' + m + '/' + a.day + ' ' + (a.from || '空白') + '→' + (a.to || '空白')).join('、'),
    });
    if (log.entries.length > 2000) log.entries = log.entries.slice(-2000);
    docs[lk] = { version: _schVersion(docs[lk] && docs[lk].version), json: JSON.stringify(log) };
  }
  return { ok: true, applied: applied, rejected: rejected };
}

/** 已發布月份 → 手機班表列（姓名＋1–31 日），與 saveSchedule 格式相同 */
function _schPublishRows(docs, ym) {
  const month = _schParse(docs, 'month:' + ym, null);
  if (!month || month.status !== 'published') return null;
  const people = _schParse(docs, 'people', []);
  return (month.roster || []).filter(r => r.flags && r.flags.active).map(r => {
    const p = people.find(x => x.id === r.personId);
    const days = (month.schedule && month.schedule[r.personId]) || [];
    const row = [p ? p.name : '?'];
    for (let i = 0; i < 31; i++) row.push(days[i] || '');
    return row;
  });
}

/** 員工標記自己的通知已讀 */
function _schMarkRead(docs, person, ids) {
  if (!person || !docs.notices) return 0;
  const list = JSON.parse(docs.notices.json);
  let n = 0;
  list.forEach(x => { if (x.personId === person.id && !x.read && (!ids || ids.indexOf(x.id) >= 0)) { x.read = true; n++; } });
  if (n) docs.notices = { version: _schVersion(docs.notices.version), json: JSON.stringify(list) };
  return n;
}

// ── NP 值班表（NpDuty 資料 + NpDutyMonths 每月版本）──────────────────
const NP_FIELDS = ['duty_date', 'ward', 'np_name', 'staff_code', 'extension', 'shift', 'notes', 'source_file'];

function _npDutyRow(month, r) {
  const row = { month };
  NP_FIELDS.forEach(f => { row[f] = r[f] == null ? '' : String(r[f]); });
  return row;
}

function _readNpDutyRows(ss) {
  const sh = ss.getSheetByName('NpDuty');
  if (!sh || sh.getLastRow() < 2) return [];
  const tz = ss.getSpreadsheetTimeZone();
  return sh.getRange(2, 1, sh.getLastRow() - 1, NP_FIELDS.length + 1).getValues()
    .filter(r => r[0] !== '')
    .map(r => {
      const row = { month: _cellStr(r[0], tz) };
      NP_FIELDS.forEach((f, i) => { row[f] = _cellStr(r[i + 1], tz); });
      return row;
    });
}

function _writeNpDutyRows(ss, rows) {
  const sh = ss.getSheetByName('NpDuty') || ss.insertSheet('NpDuty');
  const hd = ['month'].concat(NP_FIELDS);
  sh.clearContents();
  sh.getRange(1, 1, 1, hd.length).setValues([hd]);
  if (rows.length) {
    // 純文字：日期不被轉型、分機前導零保留
    const range = sh.getRange(2, 1, rows.length, hd.length);
    range.setNumberFormat('@');
    range.setValues(rows.map(r => hd.map(f => r[f])));
  }
}

function _readNpDutyVersions(ss) {
  const sh = ss.getSheetByName('NpDutyMonths');
  const out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  const tz = ss.getSpreadsheetTimeZone();
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(r => {
    const m = _cellStr(r[0], tz);
    if (m) out[m] = _cellStr(r[1], tz);
  });
  return out;
}

function _writeNpDutyVersions(ss, versions) {
  const sh = ss.getSheetByName('NpDutyMonths') || ss.insertSheet('NpDutyMonths');
  const rw = Object.keys(versions).sort().map(m => [m, versions[m]]);
  sh.clearContents();
  sh.getRange(1, 1, 1, 2).setValues([['month', 'version']]);
  if (rw.length) {
    const range = sh.getRange(2, 1, rw.length, 2);
    range.setNumberFormat('@');
    range.setValues(rw);
  }
}

/** LINE bot 的自費唯讀查詢；his 由持有服務金鑰的 bot 從已兌換綁定取得。 */
function _botItems(ss, p) {
  const person = _findPhysicianByHis(ss, String(p.his || '').trim());
  if (!person || _mobileAccess(person).features.indexOf('items') < 0) {
    return { ok: false, code: 'FORBIDDEN', error: '你的 MedBase 帳號沒有自費品項查詢權限' };
  }
  const q = String(p.query || '').trim();
  const offset = Number(p.offset || 0);
  if (!q || q.length > 100 || !Number.isInteger(offset) || offset < 0 || offset > 10000) {
    return { ok: false, code: 'INVALID', error: '請提供 1～100 字的關鍵字與有效頁碼' };
  }
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = _readSyncTable(ss, 'items', true).rows;
  const matched = Object.keys(rows).map(k => rows[k]).filter(r => {
    if (!String(r.hospital_code || '').trim()) return false;
    const haystack = [r.hospital_code, r.name_zh, r.name_en, r.depts, r.purpose, r.supplier, r.unit, r.notes].join(' ').toLowerCase();
    return terms.every(t => haystack.indexOf(t) >= 0);
  });
  const rank = r => String(r.hospital_code).toLowerCase() === q.toLowerCase() ? 0 : 1;
  matched.sort((a, b) => rank(a) - rank(b) || String(a.name_zh || a.name_en || a.hospital_code).localeCompare(String(b.name_zh || b.name_en || b.hospital_code), 'zh-TW') || String(a.hospital_code).localeCompare(String(b.hospital_code)));
  return { ok: true, total: matched.length, offset: offset, items: matched.slice(offset, offset + 5).map(r => ({
    hospital_code: String(r.hospital_code), name_zh: String(r.name_zh || ''), name_en: String(r.name_en || ''),
    price: r.price !== '' && r.price != null && Number.isFinite(Number(r.price)) && Number(r.price) >= 0 ? Number(r.price) : null,
    unit: String(r.unit || ''), depts: String(r.depts || '').split(',').map(d => d.trim()).filter(Boolean)
  })) };
}

function doPost(e) {
  const p  = JSON.parse(e.postData.contents);
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  try {
    // ── 金鑰檢查（ADR-013）──────────────────────────────────────────
    const apiKey = _apiKey();
    const keyOk = !!apiKey && p.api_key === apiKey;
    if (p.action === 'apiKeyStatus') {
      return json({ ok: true, configured: !!apiKey, required: _requireApiKey(), valid: keyOk });
    }
    if ((_requireApiKey() || KEY_ALWAYS_REQUIRED[p.action] || p._mobile) && !keyOk) {
      return json({ ok: false, code: 'UNAUTHORIZED', error: '缺少或錯誤的 GAS 金鑰' });
    }
    // 手機請求（Vercel 代為附上 _mobile）：每次都比對目前通訊錄的 HIS 密碼
    if (p._mobile) {
      const person = _findPhysicianByHis(ss, p._mobile.his);
      if (!person || !person.his_password || _mobileFp(String(p._mobile.his), person.his_password) !== p._mobile.fp) {
        return json({ ok: false, code: 'MOBILE_AUTH', error: '登入已失效，請重新登入' });
      }
      // 依身分區分功能（ADR-026）
      p._me = person;
      p._access = _mobileAccess(person);
      const need = MOBILE_ACTION_FEATURE[p.action];
      if (need && p._access.features.indexOf(need) < 0) {
        return json({ ok: false, code: 'FORBIDDEN', error: '你的身分沒有使用這個功能的權限' });
      }
    }

    const legacyTable = LEGACY_SYNC_ACTIONS[p.action];
    if (legacyTable && _getConfigValue(legacyTable + '_sync_baseline')) {
      return json({ ok: false, code: 'OUTDATED', error: '此資料已改為逐筆同步，請更新 MedBase 至最新版本' });
    }

    switch (p.action) {

      case 'scheduleCalendarSettings': return json(_schCalendarSettings(ss, p));
      case 'scheduleCalendarRead': return json(_schCalendarRead(ss, p));

      // ── 取得已發布班表（手機端查看） ──────────────────────────────
      case 'getSchedule': {
        // 優先用 p.spreadsheetId；若無則查 Config 的 schedule_spreadsheet_id
        let tss;
        if (p.spreadsheetId) {
          tss = SpreadsheetApp.openById(p.spreadsheetId);
        } else {
          const cfg = ss.getSheetByName('Config');
          let sid = '';
          if (cfg) {
            const row = cfg.getDataRange().getValues().find(r => r[0] === 'schedule_spreadsheet_id');
            if (row) sid = String(row[1] || '');
          }
          tss = sid ? SpreadsheetApp.openById(sid) : ss;
        }
        // 手機只看自己群組的班表（ADR-025）：Schedule_YYYYMM 對應到該群組的分頁
        let name = String(p.sheetName || '');
        if (p._mobile || p.group) {
          const v = _schRequestView(_schReadAll(_schSheet(ss)), p);
          const m = /^Schedule_(\d{6})$/.exec(name);
          if (v.denied || !m) return json({ ok: false, code: 'FORBIDDEN', error: '你不在排班名單中，無法查看班表' });
          name = _schSheetName(v.group, m[1]);
        }
        const sh = tss.getSheetByName(name);
        if (!sh) return json({ ok: false, error: '班表分頁不存在' });
        return json({ ok: true, data: _readScheduleValues(sh, tss.getSpreadsheetTimeZone()), version: _scheduleVersion(name) });
      }

      // ── 取得 Config 值 ─────────────────────────────────────────
      case 'getConfig': {
        const cfg = ss.getSheetByName('Config');
        if (!cfg) return json({ ok: true, data: {} });
        const vals = cfg.getDataRange().getValues();
        const result = {};
        vals.forEach(r => {
          if (r[0]) {
            const v = r[1];
            result[String(r[0])] = (v instanceof Date) ? v.toISOString() : String(v);
          }
        });
        return json({ ok: true, data: result });
      }

      // ── 儲存/更新 Config ──────────────────────────────────────────
      case 'saveConfig': {
        let cfg = ss.getSheetByName('Config') || ss.insertSheet('Config');
        const vals = cfg.getDataRange().getValues();
        const rowIdx = vals.findIndex(r => r[0] === p.key);
        if (rowIdx >= 0) {
          cfg.getRange(rowIdx + 1, 2).setValue(p.value);
        } else {
          cfg.appendRow([p.key, p.value]);
        }
        return json({ ok: true });
      }

      // ── 儲存員工名單（含 role/pw_hash/employee_id） ──────────────
      case 'saveStaff': {
        let sh = ss.getSheetByName('Staff') || ss.insertSheet('Staff');
        const hd = ['代號', '姓名', '角色', 'pw_hash', '啟用', '員工編號'];
        const rw = p.data.map(r => [r.code, r.name, r.role || 'employee', r.pw_hash || '', 1, r.employee_id || '']);
        sh.clearContents();
        sh.getRange(1, 1, 1, hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2, 1, rw.length, hd.length).setValues(rw);
        return json({ ok: true });
      }

      // ── 儲存班表（batchSaveShifts / saveSchedule） ───────────────
      // 支援 spreadsheetId 參數，可寫入獨立班表試算表
      case 'batchSaveShifts':
      case 'saveSchedule': {
        // 以 Config 的班表試算表為準（手機 getSchedule 讀這份）；各台桌機的設定不同時才不會寫到別份
        const sid = _getConfigValue('schedule_spreadsheet_id') || p.spreadsheetId;
        const tss = sid ? SpreadsheetApp.openById(sid) : ss;
        let sh = tss.getSheetByName(p.sheetName) || tss.insertSheet(p.sheetName);
        const rw = p.data.map(r => [r.name].concat(r.days.map(d => d || '')));
        _writeScheduleSheet(sh, rw);
        return json({ ok: true });
      }

      // ── 儲存輪序池狀態 ─────────────────────────────────────────
      case 'saveRotation': {
        let sh = ss.getSheetByName('Rotation') || ss.insertSheet('Rotation');
        const hd = ['poolName', 'label', 'shiftCode', 'quota', 'order', 'lastIndex'];
        const rw = (p.pools || []).map(pool => [
          pool.poolName, pool.label, pool.shiftCode, pool.quota,
          JSON.stringify(pool.order), pool.lastIndex
        ]);
        sh.clearContents();
        sh.getRange(1, 1, 1, hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2, 1, rw.length, hd.length).setValues(rw);
        return json({ ok: true });
      }



      // ── 儲存常用分機（桌機端推送）────────────────────────────────
      case 'saveContacts': {
        let sh = ss.getSheetByName('Contacts') || ss.insertSheet('Contacts');
        const hd = ['label','ext','category','notes'];
        const rw = (p.data || []).map(r => [r.label||'', r.ext||'', r.category||'', r.notes||'']);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        _setLastUpdated('contacts');
        return json({ ok: true });
      }

      // ── 拉取常用分機（桌機端拉取）────────────────────────────────
      case 'getContacts': {
        const sh = ss.getSheetByName('Contacts');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.map(r => ({
          label:    String(r[0]||''), ext:      String(r[1]||''),
          category: String(r[2]||'常用分機'), notes: String(r[3]||'')
        })).filter(r => r.label && r.ext);
        return json({ ok: true, data });
      }

      // ── 通用逐筆同步（桌機端，新版） ──────────────────────────────
      // p: { table, rows, tombstones, now, force }，回傳合併後的完整結果
      case 'syncTable': {
        const cfg = SYNC_TABLES[p.table];
        if (!cfg) return json({ ok: false, error: `Unknown sync table: ${p.table}` });
        const baselineKey = p.table + '_sync_baseline';
        const merged = _withLock(() => {
          const hasBaseline = !!_getConfigValue(baselineKey);
          if (!p.force && !hasBaseline && !cfg.autoBaseline) return null;
          const m = _mergeSyncTable(ss, p.table, p);
          if (p.force || !hasBaseline) _setConfigValue(baselineKey, String(p.now || ''));
          return m;
        });
        if (!merged) {
          return json({ ok: false, code: 'NO_BASELINE', error: '尚未建立同步基準：請先在資料最完整的電腦按「覆蓋」' });
        }
        return json({
          ok: true,
          rows: Object.keys(merged.rows).map(k => merged.rows[k]),
          tombstones: Object.keys(merged.tombs).map(k => ({ key: k, deleted_at: merged.tombs[k] })),
        });
      }

      // ── 儲存醫師通訊錄（舊版桌機端） ──────────────────────────────
      // 舊版會送整份本地資料全量覆寫；多台電腦並用時會互相蓋掉，且舊版送不出
      // 刪除與時間戳。升級過渡期間改為「只新增雲端沒有、也未被刪除的人」。
      case 'savePhysicians': {
        const added = _withLock(() => {
          const cur = _readSyncTable(ss, 'physicians');
          let n = 0;
          (p.data || []).forEach(r => {
            if (!r || !r.name || cur.rows[r.name] || cur.tombs[r.name]) return;
            cur.rows[r.name] = _syncRow(SYNC_TABLES.physicians, r, '');
            n++;
          });
          if (n) {
            _writeSyncTable(ss, 'physicians', cur.rows, cur.tombs);
            _setLastUpdated('physicians');
          }
          return n;
        });
        return json({ ok: true, added });
      }

      // ── 拉取醫師通訊錄（舊版桌機端） ──────────────────────────────
      case 'getPhysicians': {
        const rows = _readSyncTable(ss, 'physicians').rows;
        return json({ ok: true, data: Object.keys(rows).map(k => rows[k]) });
      }

      // ── NP 值班表：以「月」為單位同步 ──────────────────────────────
      // 班表是每月一份、重新匯入即整月取代，逐筆合併反而會把改掉的人留下來。
      // NpDutyMonths 記每月版本；上傳時版本較新才取代整月。
      case 'getNpDutyVersions': {
        return json({ ok: true, data: _readNpDutyVersions(ss) });
      }

      case 'getNpDutyMonths': {
        const want = {};
        (p.months || []).forEach(m => { want[String(m)] = true; });
        const versions = _readNpDutyVersions(ss);
        const data = {};
        Object.keys(want).forEach(m => { data[m] = { version: versions[m] || '', rows: [] }; });
        _readNpDutyRows(ss).forEach(r => { if (want[r.month]) data[r.month].rows.push(r); });
        return json({ ok: true, data });
      }

      case 'saveNpDutyMonth': {
        const month = String(p.month || ''), version = String(p.version || '');
        if (!/^\d{4}-\d{2}$/.test(month) || !version) return json({ ok: false, error: 'month / version 格式錯誤' });
        const result = _withLock(() => {
          const versions = _readNpDutyVersions(ss);
          if (versions[month] && versions[month] >= version) return { stale: versions[month] };
          const kept = _readNpDutyRows(ss).filter(r => r.month !== month);
          const added = (p.rows || []).map(r => _npDutyRow(month, r));
          _writeNpDutyRows(ss, kept.concat(added));
          versions[month] = version;
          _writeNpDutyVersions(ss, versions);
          _setLastUpdated('npDuty');
          return { count: added.length };
        });
        if (result.stale) return json({ ok: false, code: 'STALE', version: result.stale, error: '雲端已有較新的版本' });
        return json({ ok: true, count: result.count });
      }

      // ── 儲存自費品項（桌機端推送） ────────────────────────────────
      case 'saveItems': {
        let sh = ss.getSheetByName('Items') || ss.insertSheet('Items');
        const hd = ['hospital_code','name_zh','name_en','purpose','unit','price','supplier','notes','depts'];
        const rw = (p.data || []).map(r => [
          r.hospital_code, r.name_zh||'', r.name_en||'', r.purpose||'',
          r.unit||'', r.price ?? '', r.supplier||'', r.notes||'',
          (r.depts||[]).join(',')
        ]);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        _setLastUpdated('items');
        return json({ ok: true });
      }

      // ── 拉取自費品項（桌機端拉取） ────────────────────────────────
      case 'getItems': {
        const sh = ss.getSheetByName('Items');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[0]).map(r => ({
          hospital_code: String(r[0]||''), name_zh: String(r[1]||''), name_en: String(r[2]||''),
          purpose: String(r[3]||''), unit: String(r[4]||''), price: r[5] !== '' ? Number(r[5]) : null,
          supplier: String(r[6]||''), notes: String(r[7]||''),
          depts: r[8] ? String(r[8]).split(',').map(d=>d.trim()).filter(Boolean) : []
        }));
        return json({ ok: true, data });
      }

      // ── 儲存套組（桌機端推送） ────────────────────────────────────
      case 'saveSets': {
        // Sets sheet
        let sh1 = ss.getSheetByName('Sets') || ss.insertSheet('Sets');
        const hd1 = ['id','name','surgery_type','physician_id','phys_name','notes'];
        const rw1 = (p.sets||[]).map(r => [r.id, r.name||'', r.surgery_type||'', r.physician_id??'', r.phys_name||'', r.notes||'']);
        sh1.clearContents();
        sh1.getRange(1,1,1,hd1.length).setValues([hd1]);
        if (rw1.length) sh1.getRange(2,1,rw1.length,hd1.length).setValues(rw1);
        // SetItems sheet
        let sh2 = ss.getSheetByName('SetItems') || ss.insertSheet('SetItems');
        const hd2 = ['id','set_id','hospital_code','quantity','is_optional','sort_order','notes'];
        const rw2 = (p.setItems||[]).map(r => [r.id, r.set_id, r.hospital_code||'', r.quantity, r.is_optional, r.sort_order, r.notes||'']);
        sh2.clearContents();
        sh2.getRange(1,1,1,hd2.length).setValues([hd2]);
        if (rw2.length) sh2.getRange(2,1,rw2.length,hd2.length).setValues(rw2);
        // SetPhysicians sheet — referenced physicians with full info
        if (p.physicians && p.physicians.length) {
          let shP = ss.getSheetByName('SetPhysicians') || ss.insertSheet('SetPhysicians');
          const hdP = ['id','name','department','title'];
          const rwP = p.physicians.map(r => [r.id, r.name||'', r.department||'', r.title||'']);
          shP.clearContents();
          shP.getRange(1,1,1,hdP.length).setValues([hdP]);
          shP.getRange(2,1,rwP.length,hdP.length).setValues(rwP);
        }
        _setLastUpdated('sets');
        return json({ ok: true });
      }

      // ── 拉取套組（桌機端拉取） ────────────────────────────────────
      case 'getSets': {
        const sh1 = ss.getSheetByName('Sets');
        const sh2 = ss.getSheetByName('SetItems');
        const shP = ss.getSheetByName('SetPhysicians');
        const sets = sh1 && sh1.getLastRow() >= 2
          ? sh1.getDataRange().getValues().slice(1).filter(r=>r[0]).map(r=>({
              id: Number(r[0]), name: String(r[1]||''), surgery_type: String(r[2]||''),
              physician_id: r[3]!=='' ? Number(r[3]) : null, phys_name: String(r[4]||''), notes: String(r[5]||'')
            })) : [];
        const setItems = sh2 && sh2.getLastRow() >= 2
          ? sh2.getDataRange().getValues().slice(1).filter(r=>r[0]).map(r=>({
              id: Number(r[0]), set_id: Number(r[1]), hospital_code: String(r[2]||''),
              quantity: Number(r[3]||1), is_optional: Number(r[4]||0),
              sort_order: Number(r[5]||0), notes: String(r[6]||'')
            })) : [];
        const physicians = shP && shP.getLastRow() >= 2
          ? shP.getDataRange().getValues().slice(1).filter(r=>r[0]).map(r=>({
              id: Number(r[0]), name: String(r[1]||''), department: String(r[2]||''), title: String(r[3]||'')
            })) : [];
        return json({ ok: true, sets, setItems, physicians });
      }

      // ── 備份藥物字典（桌機端推送） ────────────────────────────────
      case 'saveMedications': {
        let sh = ss.getSheetByName('Medications') || ss.insertSheet('Medications');
        const hd = ['id','name','generic_name','synonyms','category','route','dose','iv_rate','warnings','notes'];
        const rw = (p.data || []).map(r => [
          r.id, r.name||'', r.generic_name||'', r.synonyms||'',
          r.category||'', r.route||'', r.dose||'', r.iv_rate||'',
          r.warnings||'', r.notes||''
        ]);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        return json({ ok: true, count: rw.length });
      }

      // ── 還原藥物字典（桌機端拉取） ────────────────────────────────
      case 'getMedications': {
        const sh = ss.getSheetByName('Medications');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[1]).map(r => ({
          id: Number(r[0]||0), name: String(r[1]||''), generic_name: String(r[2]||''),
          synonyms: String(r[3]||''), category: String(r[4]||''), route: String(r[5]||''),
          dose: String(r[6]||''), iv_rate: String(r[7]||''),
          warnings: String(r[8]||''), notes: String(r[9]||'')
        }));
        return json({ ok: true, data });
      }

      // ── 備份 AHK 腳本（桌機端推送） ──────────────────────────────
      case 'saveAhkScripts': {
        let sh = ss.getSheetByName('AhkScripts') || ss.insertSheet('AhkScripts');
        const hd = ['id','name','file_path','description','content','updated_at'];
        const rw = (p.scripts||[]).map(r => [
          r.id, r.name||'', r.file_path||'', r.description||'', r.content||'', r.updated_at||''
        ]);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) {
          // 設為純文字：否則 updated_at 會被轉成日期、以 = 開頭的內容會被當公式
          sh.getRange(2, 1, rw.length, hd.length).setNumberFormat('@');
          sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        }
        _setLastUpdated('ahk');
        return json({ ok: true });
      }

      // ── 還原 AHK 腳本（桌機端拉取） ──────────────────────────────
      case 'getAhkScripts': {
        const sh = ss.getSheetByName('AhkScripts');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, scripts: [] });
        const scripts = sh.getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({
          id: Number(r[0]), name: String(r[1]||''), file_path: String(r[2]||''),
          description: String(r[3]||''), content: String(r[4]||''),
          updated_at: r[5] instanceof Date
            ? Utilities.formatDate(r[5], ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm:ss')
            : String(r[5]||'')
        }));
        return json({ ok: true, scripts });
      }

      // ── 取得班別代號列表（手機端） ───────────────────────────────
      case 'getShifts': {
        const sh = ss.getSheetByName('Shifts');
        if (!sh) return json({ ok: true, data: ['D','N','AM','Off'] });
        const vals = sh.getDataRange().getValues().slice(1);
        const codes = vals.map(r => String(r[0])).filter(c => c);
        return json({ ok: true, data: codes.length ? codes : ['D','N','AM','Off'] });
      }

      // ── 儲存班別代號列表（桌機端推送） ──────────────────────────
      case 'saveShifts': {
        let sh = ss.getSheetByName('Shifts') || ss.insertSheet('Shifts');
        sh.clearContents();
        sh.getRange(1, 1).setValue('代號');
        const codes = (p.codes || []).filter(c => c);
        if (codes.length) sh.getRange(2, 1, codes.length, 1).setValues(codes.map(c => [c]));
        return json({ ok: true });
      }

      // ── 儲存處方配製參考（桌機端推送）───────────────────────────
      case 'savePrescriptions': {
        let sh = ss.getSheetByName('Prescriptions') || ss.insertSheet('Prescriptions');
        const hd = ['id','name','category','indication','orders','notes'];
        const rw = (p.data || []).map(r => [r.id, r.name||'', r.category||'', r.indication||'', r.orders||'[]', r.notes||'']);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        _setLastUpdated('prescriptions');
        return json({ ok: true, count: rw.length });
      }

      // ── 拉取處方配製參考（桌機端拉取）───────────────────────────
      case 'getPrescriptions': {
        const sh = ss.getSheetByName('Prescriptions');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[0]).map(r => ({
          id: Number(r[0]), name: String(r[1]||''), category: String(r[2]||''),
          indication: String(r[3]||''), orders: String(r[4]||'[]'), notes: String(r[5]||'')
        }));
        return json({ ok: true, data });
      }

      // ── 儲存手術術前後常規（桌機端推送）─────────────────────────
      case 'saveSurgery': {
        let sh = ss.getSheetByName('Surgery') || ss.insertSheet('Surgery');
        const hd = ['id','name','category','indication','pre_op_orders','post_op_orders','notes'];
        const rw = (p.data || []).map(r => [r.id, r.name||'', r.category||'', r.indication||'', r.pre_op_orders||'[]', r.post_op_orders||'[]', r.notes||'']);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        _setLastUpdated('surgery');
        return json({ ok: true, count: rw.length });
      }

      // ── 拉取手術術前後常規（桌機端拉取）─────────────────────────
      case 'getSurgery': {
        const sh = ss.getSheetByName('Surgery');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[0]).map(r => ({
          id: Number(r[0]), name: String(r[1]||''), category: String(r[2]||''),
          indication: String(r[3]||''), pre_op_orders: String(r[4]||'[]'),
          post_op_orders: String(r[5]||'[]'), notes: String(r[6]||'')
        }));
        return json({ ok: true, data });
      }

      // ── 儲存檢查處置備忘（桌機端推送）───────────────────────────
      case 'saveExamination': {
        let sh = ss.getSheetByName('Examination') || ss.insertSheet('Examination');
        const hd = ['id','name','his_code','category','indication','orders','notes'];
        const rw = (p.data || []).map(r => [r.id, r.name||'', r.his_code||'', r.category||'', r.indication||'', r.orders||'[]', r.notes||'']);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        _setLastUpdated('examination');
        return json({ ok: true, count: rw.length });
      }

      // ── 拉取檢查處置備忘（桌機端拉取）───────────────────────────
      case 'getExamination': {
        const sh = ss.getSheetByName('Examination');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[0]).map(r => ({
          id: Number(r[0]), name: String(r[1]||''), his_code: String(r[2]||''),
          category: String(r[3]||''), indication: String(r[4]||''),
          orders: String(r[5]||'[]'), notes: String(r[6]||'')
        }));
        return json({ ok: true, data });
      }

      // ── 儲存疾病常規（桌機端推送）────────────────────────────────
      case 'saveDisease': {
        let sh = ss.getSheetByName('Disease') || ss.insertSheet('Disease');
        const hd = ['id','name','icd10','category','workup','treatment_orders','consult_flow','notes'];
        const rw = (p.data || []).map(r => [r.id, r.name||'', r.icd10||'', r.category||'', r.workup||'[]', r.treatment_orders||'[]', r.consult_flow||'', r.notes||'']);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        _setLastUpdated('disease');
        return json({ ok: true, count: rw.length });
      }

      // ── 拉取疾病常規（桌機端拉取）────────────────────────────────
      case 'getDisease': {
        const sh = ss.getSheetByName('Disease');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[0]).map(r => ({
          id: Number(r[0]), name: String(r[1]||''), icd10: String(r[2]||''),
          category: String(r[3]||''), workup: String(r[4]||'[]'),
          treatment_orders: String(r[5]||'[]'), consult_flow: String(r[6]||''), notes: String(r[7]||'')
        }));
        return json({ ok: true, data });
      }

      // ── 儲存 ICD 代碼（桌機端推送）──────────────────────────────
      case 'saveIcdCodes': {
        let sh = ss.getSheetByName('IcdCodes') || ss.insertSheet('IcdCodes');
        const hd = ['code','version','description_zh','description_en','category'];
        const rw = (p.data || []).map(r => [r.code||'', r.version||'ICD10', r.description_zh||'', r.description_en||'', r.category||'']);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        return json({ ok: true, count: rw.length });
      }

      // ── 拉取 ICD 代碼（桌機端拉取）──────────────────────────────
      case 'getIcdCodes': {
        const sh = ss.getSheetByName('IcdCodes');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[0]).map(r => ({
          code: String(r[0]||''), version: String(r[1]||'ICD10'),
          description_zh: String(r[2]||''), description_en: String(r[3]||''),
          category: String(r[4]||'')
        }));
        return json({ ok: true, data });
      }

      // ── 儲存規則備忘錄（桌機端推送）─────────────────────────────
      case 'saveShiftMemos': {
        let sh = ss.getSheetByName('ShiftMemos') || ss.insertSheet('ShiftMemos');
        const hd = ['id','category','title','content','sort_order','updated_at'];
        const rw = (p.data || []).map(r => [r.id, r.category||'', r.title||'', r.content||'', r.sort_order||0, r.updated_at||'']);
        sh.clearContents();
        sh.getRange(1,1,1,hd.length).setValues([hd]);
        if (rw.length) sh.getRange(2,1,rw.length,hd.length).setValues(rw);
        _setLastUpdated('shiftMemos');
        return json({ ok: true, count: rw.length });
      }

      // ── 拉取規則備忘錄（桌機端拉取）─────────────────────────────
      case 'getShiftMemos': {
        const sh = ss.getSheetByName('ShiftMemos');
        if (!sh || sh.getLastRow() < 2) return json({ ok: true, data: [] });
        const rows = sh.getDataRange().getValues().slice(1);
        const data = rows.filter(r => r[0]).map(r => ({
          id: Number(r[0]), category: String(r[1]||''), title: String(r[2]||''),
          content: String(r[3]||''), sort_order: Number(r[4]||0), updated_at: String(r[5]||'')
        }));
        return json({ ok: true, data });
      }

      // ── 儲存手術術式（桌機端推送）─────────────────────────────────
      case 'saveSurgeryTypes': {
        // SurgeryTypes sheet
        let sh1 = ss.getSheetByName('SurgeryTypes') || ss.insertSheet('SurgeryTypes');
        const hd1 = ['id','name','dept','notes'];
        const rw1 = (p.surgeryTypes||[]).map(r => [r.id, r.name||'', r.dept||'', r.notes||'']);
        sh1.clearContents();
        sh1.getRange(1,1,1,hd1.length).setValues([hd1]);
        if (rw1.length) sh1.getRange(2,1,rw1.length,hd1.length).setValues(rw1);
        // SurgeryTypeItems sheet
        let sh2 = ss.getSheetByName('SurgeryTypeItems') || ss.insertSheet('SurgeryTypeItems');
        const hd2 = ['surgery_type_id','hospital_code'];
        const rw2 = (p.surgeryTypeItems||[]).map(r => [r.surgery_type_id, r.hospital_code||'']);
        sh2.clearContents();
        sh2.getRange(1,1,1,hd2.length).setValues([hd2]);
        if (rw2.length) sh2.getRange(2,1,rw2.length,hd2.length).setValues(rw2);
        return json({ ok: true, count: rw1.length });
      }

      // ── 拉取手術術式（桌機端拉取）─────────────────────────────────
      case 'getSurgeryTypes': {
        const sh1 = ss.getSheetByName('SurgeryTypes');
        const sh2 = ss.getSheetByName('SurgeryTypeItems');
        const surgeryTypes = sh1 && sh1.getLastRow() >= 2
          ? sh1.getDataRange().getValues().slice(1).filter(r=>r[0]).map(r=>({
              id: Number(r[0]), name: String(r[1]||''), dept: String(r[2]||''), notes: String(r[3]||'')
            })) : [];
        const surgeryTypeItems = sh2 && sh2.getLastRow() >= 2
          ? sh2.getDataRange().getValues().slice(1).filter(r=>r[0]).map(r=>({
              surgery_type_id: Number(r[0]), hospital_code: String(r[1]||'')
            })) : [];
        return json({ ok: true, surgeryTypes, surgeryTypeItems });
      }

      // ── GAS 金鑰開關與手機登入（ADR-013）──────────────────────────
      case 'setRequireApiKey': {
        PropertiesService.getScriptProperties().setProperty('REQUIRE_API_KEY', p.enabled ? 'true' : 'false');
        return json({ ok: true, required: !!p.enabled });
      }

      // 以通訊錄 HIS 帳密登入；同帳號連錯 5 次、同 IP 失敗 20 次皆暫停 15 分鐘
      case 'mobileLogin': {
        const his = String(p.his || '').trim(), password = String(p.password || ''), ip = String(p.ip || 'unknown');
        const cache = CacheService.getScriptCache();
        const ipKey = 'mlogin_ip_' + ip, accKey = 'mlogin_acc_' + his;
        const ipFails = Number(cache.get(ipKey) || 0), accFails = Number(cache.get(accKey) || 0);
        if (ipFails >= MOBILE_MAX_IP_FAILS || accFails >= MOBILE_MAX_ACCOUNT_FAILS) {
          return json({ ok: false, code: 'LOCKED', error: '嘗試次數過多，請 15 分鐘後再試' });
        }
        const person = _findPhysicianByHis(ss, his);
        if (!person || !person.his_password || person.his_password !== password) {
          cache.put(ipKey, String(ipFails + 1), MOBILE_FAIL_TTL);
          cache.put(accKey, String(accFails + 1), MOBILE_FAIL_TTL);
          return json({ ok: false, code: 'BAD_LOGIN', error: '帳號或密碼錯誤' });
        }
        cache.remove(accKey);
        const sp = _schPerson(_schReadAll(_schSheet(ss)), his);
        return json({
          ok: true,
          user: { his: his, name: person.name, personId: sp ? sp.id : '', role: sp ? sp.role : '' },
          access: _mobileAccess(person),
          fp: _mobileFp(his, password),
        });
      }

      // ── 手機權限（ADR-026）────────────────────────────────────────
      case 'mobileMe': {
        if (!p._mobile) return json({ ok: false, error: '只限手機' });
        return json(Object.assign({ ok: true }, p._access, p._access.admin ? { matrix: _mobileMatrix() } : {}));
      }
      case 'setMobileAccess': {
        if (!p._mobile || !p._access.admin) return json({ ok: false, code: 'FORBIDDEN', error: '只有管理者可以調整功能權限' });
        const matrix = _mobileNormalize(p.matrix);
        _withLock(() => _setConfigValue('mobile_access', JSON.stringify(matrix)));
        return json({ ok: true, matrix: matrix });
      }

      // 讀取逐筆同步表的目前內容（手機唯讀快取用；不含刪除紀錄）
      // ── 資料垃圾桶（ADR-028，桌機專用）───────────────────────────
      case 'trashPut':
      case 'trashList':
      case 'trashRemove': {
        if (p._mobile) return json({ ok: false, code: 'FORBIDDEN', error: '只限桌機' });
        return _withLock(() => {
          const sh = _trashSheet(ss);
          const items = _trashRead(sh);
          let changed = _trashPurge(items, new Date().toISOString());
          if (p.action === 'trashPut') { _trashAdd(items, p.items); changed = true; }
          if (p.action === 'trashRemove') {
            if (p.all) Object.keys(items).forEach(id => delete items[id]);
            else (p.ids || []).forEach(id => delete items[String(id)]);
            changed = true;
          }
          if (changed) _trashWrite(sh, items);
          return json({ ok: true, items: p.action === 'trashList' ? Object.keys(items).map(id => items[id]) : undefined });
        });
      }

      // ── Excel 排班範本（只給桌機與 Excel；手機不能用）────────────
      case 'tplPut':
      case 'tplList':
      case 'tplGet': {
        if (p._mobile) return json({ ok: false, code: 'FORBIDDEN', error: '手機不能使用 Excel 範本' });
        const sh = _tplSheet(ss);
        if (p.action === 'tplList') return json({ ok: true, templates: _tplList(_tplRead(sh, false)) });
        if (p.action === 'tplGet') {
          const items = _tplRead(sh, true);
          let id = String(p.id || '');
          if (!id && p.name) id = (_tplList(items).find(t => t.name === String(p.name)) || {}).id || '';
          const it = items[id];
          if (!it) return json({ ok: false, error: '找不到這份範本' });
          return json({ ok: true, id: it.id, name: it.name, saved_at: it.saved_at, by: it.by, size: it.size, data: it.data });
        }
        const r = _withLock(() => {
          const items = _tplRead(sh, true);
          const res = _tplAdd(items, p, new Date().toISOString());
          if (res.id) _tplWrite(sh, items);
          return res;
        });
        if (r.error) return json({ ok: false, error: r.error });
        return json({ ok: true, id: r.id });
      }

      case 'botItems': {
        return json(_botItems(ss, p));
      }

      case 'readTable': {
        if (!SYNC_TABLES[p.table]) return json({ ok: false, error: `Unknown sync table: ${p.table}` });
        const rows = _readSyncTable(ss, p.table, true).rows;
        const list = Object.keys(rows).map(k => rows[k]);
        if (!p._mobile) return json({ ok: true, rows: list });
        const out = _mobileTableRows(p._access, p.table, list);
        if (!out) return json({ ok: false, code: 'FORBIDDEN', error: '你的身分沒有讀取這項資料的權限' });
        return json({ ok: true, rows: out });
      }

      // ── 論文專案：個人雲端備份（ADR-012）────────────────────────────
      // 驗證 PIN；連錯 5 次鎖 15 分鐘。成功回傳憑證與最新一份備份的日期
      case 'researchLogin': {
        const his = String(p.his || '').trim(), pin = String(p.pin || '');
        const result = _withLock(() => {
          const sh = _researchUsersSheet(ss);
          const u = _researchFindUser(sh, his);
          if (!u) return { ok: false, code: 'NOT_FOUND', error: '雲端沒有此帳號' };
          const now = new Date();
          if (u.lockedUntil && new Date(u.lockedUntil) > now) return { ok: false, code: 'LOCKED', locked_until: u.lockedUntil };
          if (_researchHash(u.salt, pin) !== u.hash) {
            const failed = u.failed + 1;
            if (failed >= RESEARCH_MAX_FAILED) {
              const until = new Date(now.getTime() + RESEARCH_LOCK_MINUTES * 60000).toISOString();
              sh.getRange(u.row, 4, 1, 2).setValues([['0', until]]);
              return { ok: false, code: 'LOCKED', locked_until: until };
            }
            sh.getRange(u.row, 4, 1, 2).setValues([[String(failed), '']]);
            return { ok: false, code: 'BAD_PIN', remaining: RESEARCH_MAX_FAILED - failed };
          }
          if (u.failed || u.lockedUntil) sh.getRange(u.row, 4, 1, 2).setValues([['0', '']]);
          const days = _researchDays(_researchReadBackups(_researchBackupsSheet(ss)), his);
          return { ok: true, token: _researchIssueToken(his), latest: days[0] || null };
        });
        return json(result);
      }

      case 'researchRegister': {
        const his = String(p.his || '').trim(), pin = String(p.pin || '');
        if (!his || !/^\d{4,6}$/.test(pin)) return json({ ok: false, error: 'HIS 帳號或 PIN 格式錯誤' });
        const result = _withLock(() => {
          const sh = _researchUsersSheet(ss);
          if (_researchFindUser(sh, his)) return { ok: false, code: 'EXISTS', error: '此帳號已設定過 PIN' };
          const salt = Utilities.getUuid();
          sh.appendRow([his, salt, _researchHash(salt, pin), '0', '', new Date().toISOString()]);
          return { ok: true, token: _researchIssueToken(his) };
        });
        return json(result);
      }

      // 上傳：同一天覆蓋當天那份，只保留最近 3 天
      case 'researchBackup': {
        const his = String(p.his || '');
        if (!_researchCheckToken(his, p.token)) return json({ ok: false, code: 'AUTH', error: '登入憑證無效或已過期' });
        const day = String(p.day || ''), data = String(p.data || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !data) return json({ ok: false, error: '備份內容格式錯誤' });
        const updatedAt = _withLock(() => {
          const sh = _researchBackupsSheet(ss);
          const now = new Date().toISOString();
          let rows = _researchReadBackups(sh).filter(r => !(r.his === his && r.day === day));
          for (let i = 0, n = 0; i < data.length; i += RESEARCH_CHUNK, n++) {
            rows.push({ his: his, day: day, updated_at: now, chunk: n, data: data.slice(i, i + RESEARCH_CHUNK) });
          }
          const keep = _researchDays(rows, his).slice(0, RESEARCH_KEEP_DAYS).map(d => d.day);
          rows = rows.filter(r => r.his !== his || keep.indexOf(r.day) >= 0);
          _researchWriteBackups(sh, rows);
          return now;
        });
        return json({ ok: true, updated_at: updatedAt });
      }

      case 'researchListBackups': {
        const his = String(p.his || '');
        if (!_researchCheckToken(his, p.token)) return json({ ok: false, code: 'AUTH', error: '登入憑證無效或已過期' });
        return json({ ok: true, backups: _researchDays(_researchReadBackups(_researchBackupsSheet(ss)), his) });
      }

      case 'researchGetBackup': {
        const his = String(p.his || ''), day = String(p.day || '');
        if (!_researchCheckToken(his, p.token)) return json({ ok: false, code: 'AUTH', error: '登入憑證無效或已過期' });
        const parts = _researchReadBackups(_researchBackupsSheet(ss))
          .filter(r => r.his === his && r.day === day)
          .sort((a, b) => a.chunk - b.chunk);
        if (!parts.length) return json({ ok: false, error: '找不到這一天的備份' });
        return json({ ok: true, updated_at: parts[0].updated_at, data: parts.map(r => r.data).join('') });
      }

      // ── 取得版本時間戳（多裝置同步輪詢用）────────────────────────
      case 'getVersions': return getVersions();

      // ── 排班 v3 文件庫（ADR-014，桌機專用）────────────────────────
      case 'schMe': {
        const docs = _schReadAll(_schSheet(ss));
        const person = p._mobile ? _schPerson(docs, p._mobile.his) : null;
        // super 可切換群組：一併回傳群組清單
        return json({ ok: true, person: person, groups: person && person.role === 'super' ? _schGroups(docs) : [] });
      }
      case 'schList': {
        const docs = _schReadAll(_schSheet(ss));
        const v = _schRequestView(docs, p);
        if (v.denied) return json({ ok: true, docs: [], sheets: {} });
        const src = v.group ? _schView(docs, v.group) : _schNoHidden(docs);
        const keys = Object.keys(src).filter(k => !v.mobile || _schIsStaff(v.person) || _schEmployeeKey(k));
        const sheets = _scheduleVersions(ss);
        return json({ ok: true, docs: keys.map(k => ({ key: k, version: src[k].version })), sheets: v.group ? _schGroupSheets(sheets, v.group) : sheets });
      }
      case 'schGet': {
        const docs = _schReadAll(_schSheet(ss));
        const v = _schRequestView(docs, p);
        if (v.denied) return json({ ok: true, docs: [] });
        const src = v.group ? _schView(docs, v.group) : _schNoHidden(docs);
        const keys = (p.keys || []).filter(k => src[k] && (!v.mobile || _schIsStaff(v.person) || _schEmployeeKey(k)));
        return json({ ok: true, docs: keys.map(k => {
          const d = v.mobile ? _schMobileView(v.person, k, src[k], src) : src[k];
          return { key: k, version: d.version, json: d.json };
        }) });
      }
      case 'mobileSetPrebook': {
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const person = _schPerson(docs, p._mobile && p._mobile.his);
          const group = _schViewGroup(docs, person, '');
          if (!group) return json({ ok: false, error: '你不在排班名單中，無法登記預班' });
          const view = _schView(docs, group);
          const ym = String(p.ym || '');
          const r = _schSetPrebook(view, person, ym, p.cells, new Date().toISOString());
          if (r.ok && r.applied.length) {
            _schUnview(docs, view, group);
            _schWriteAll(sh, docs);
          }
          // 回傳最新的預班文件，手機直接更新快取，不必再整份同步（省兩次往返）
          const key = 'prebook:' + ym;
          if (r.ok && view[key]) r.doc = { key: key, version: view[key].version, json: view[key].json };
          return json(r);
        });
      }
      // ── 假勤（ADR-027）：員工只能寫自己的 ───────────────────────────
      case 'mobileSetOvertime': {
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const person = _schPerson(docs, p._mobile && p._mobile.his);
          const group = _schViewGroup(docs, person, '');
          if (!group) return json({ ok: false, error: '你不在排班名單中' });
          const view = _schView(docs, group);
          const r = _schSetOvertime(view, person, p, new Date().toISOString());
          if (r.ok) { _schUnview(docs, view, group); _schWriteAll(sh, docs); }
          return json(r);
        });
      }
      case 'mobileSetLeaveOpen': {
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const r = _schSetLeaveOpen(docs, _schPerson(docs, p._mobile && p._mobile.his), p.open, p.personId);
          if (r.ok) _schWriteAll(sh, docs);
          return json(r);
        });
      }
      case 'mobileGetPay': {
        const docs = _schReadAll(_schSheet(ss));
        const t = _schLeaveTarget(docs, _schPerson(docs, p._mobile && p._mobile.his), p.personId);
        if (t.error) return json({ ok: false, code: 'FORBIDDEN', error: t.error });
        const all = _schParse(docs, 'pay', {});
        return json({ ok: true, pay: all[t.id] || null });
      }
      case 'mobileSetPay': {
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const r = _schSetPay(docs, _schPerson(docs, p._mobile && p._mobile.his), p.pay, p.personId);
          if (r.ok) _schWriteAll(sh, docs);
          return json(r);
        });
      }
      // 新手提示（桌機，跟著設定頁綁定的 HIS 帳號）
      case 'tipsGet': {
        return json({ ok: true, tips: _schGetTips(_schReadAll(_schSheet(ss)), p.his) });
      }
      case 'tipsSet': {
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const r = _schSetTips(docs, p.his, p.tips);
          if (r.ok) _schWriteAll(sh, docs);
          return json(r);
        });
      }
      case 'mobileGetPrefs': {
        const docs = _schReadAll(_schSheet(ss));
        const person = _schPerson(docs, p._mobile && p._mobile.his);
        const all = _schParse(docs, 'prefs', {});
        return json({ ok: true, prefs: person && all[person.id] ? all[person.id] : null });
      }
      case 'mobileSetPrefs': {
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const r = _schSetPrefs(docs, _schPerson(docs, p._mobile && p._mobile.his), p.prefs);
          if (r.ok) _schWriteAll(sh, docs);
          return json(r);
        });
      }
      case 'mobileMarkRead': {
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const n = _schMarkRead(docs, _schPerson(docs, p._mobile && p._mobile.his), p.ids || null);
          if (n) _schWriteAll(sh, docs);
          return json({ ok: true, marked: n });
        });
      }
      case 'schPublish': {
        const docs = _schReadAll(_schSheet(ss));
        const v = _schRequestView(docs, p);
        if (v.mobile && !_schIsStaff(v.person)) return json({ ok: false, code: 'FORBIDDEN', error: '只有排班者可以發布班表' });
        if (v.denied) return json({ ok: false, code: 'FORBIDDEN', error: '沒有這個群組的權限' });
        const group = v.group || SCH_DEFAULT_GROUP;
        const ym = String(p.ym || '');
        const rows = _schPublishRows(_schView(docs, group), ym);
        if (!rows) return json({ ok: false, error: '此月份尚未發布' });
        const sid = _getConfigValue('schedule_spreadsheet_id');
        const tss = sid ? SpreadsheetApp.openById(sid) : ss;
        const name = _schSheetName(group, ym);
        const sh = tss.getSheetByName(name) || tss.insertSheet(name);
        _writeScheduleSheet(sh, rows);
        return json({ ok: true, rows: rows.length });
      }
      case 'saveRequest':
      case 'getRequests':
        return json({ ok: false, code: 'OUTDATED', error: '預約功能已更新，請重新整理頁面' });
      case 'schPut': {
        // 舊版桌機不認得群組（ADR-025）：拒絕寫入，避免寫壞共用的 8-4／春節與人員
        if (!p._mobile && !p.group && Number(p.clientSchema || 0) < SCH_CLIENT_SCHEMA) {
          return json({ ok: false, code: 'OUTDATED', error: '排班已改為分群組，請更新 MedBase 至 v1.3.0 以上才能上傳' });
        }
        return _withLock(() => {
          const sh = _schSheet(ss);
          const docs = _schReadAll(sh);
          const v = _schRequestView(docs, p);
          if (v.mobile && !_schIsStaff(v.person)) return json({ ok: false, code: 'FORBIDDEN', error: '只有排班者可以修改班表' });
          if (v.denied) return json({ ok: false, code: 'FORBIDDEN', error: '沒有這個群組的權限' });
          const work = v.group ? _schView(docs, v.group) : (p.atomic ? Object.assign({}, docs) : docs);
          // 共用的人員／群組／假日／8-4／春節只有 super 能寫：拒絕的文件回傳雲端內容讓手機改回
          const isSuper = !!v.person && v.person.role === 'super';
          const allowed = [], denied = [];
          (p.items || []).forEach(it => (SCH_HIDDEN.indexOf(it.key) >= 0 || (v.mobile && !isSuper && SCH_SUPER_ONLY.indexOf(it.key) >= 0) ? denied : allowed).push(it));
          const results = _schPut(work, allowed).concat(denied.map(it => {
            const cur = SCH_HIDDEN.indexOf(it.key) >= 0 ? null : work[it.key];
            return cur ? { key: it.key, ok: false, conflict: true, version: cur.version, json: cur.json } : { key: it.key, ok: false, version: '' };
          }));
          // atomic：任一份衝突就全部不寫（伺服器端換班用）
          if (p.atomic && results.some(r => !r.ok)) {
            return json({ ok: true, aborted: true, results: results.map(r => r.ok ? { key: r.key, ok: false, aborted: true } : r) });
          }
          if (results.some(r => r.ok)) {
            if (v.group) _schUnview(docs, work, v.group);
            _schWriteAll(sh, v.group ? docs : work);
          }
          return json({ ok: true, results: results });
        });
      }

      default:
        return json({ ok: false, error: `Unknown action: ${p.action}` });
    }
  } catch (err) {
    return json({ ok: false, error: err.message });
  }
}

function json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ─────────────────────────────────────────────────────────────────────
// handleApi：供 google.script.run 呼叫（繞過 CORS）
// ─────────────────────────────────────────────────────────────────────
function handleApi(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  // 與 doPost 相同的金鑰檢查（ADR-013）
  if (_requireApiKey() && p.api_key !== _apiKey()) return { ok: false, code: 'UNAUTHORIZED', error: '缺少或錯誤的 GAS 金鑰' };
  try {
    switch (p.action) {
      case 'getSchedule': {
        let tss = ss;
        const cfg = ss.getSheetByName('Config');
        if (cfg) {
          const row = cfg.getDataRange().getValues().find(r => r[0] === 'schedule_spreadsheet_id');
          if (row && row[1]) tss = SpreadsheetApp.openById(String(row[1]));
        }
        const sh = tss.getSheetByName(p.sheetName);
        if (!sh) return { ok: false, error: '班表分頁不存在' };
        return { ok: true, data: _readScheduleValues(sh, tss.getSpreadsheetTimeZone()), version: _scheduleVersion(p.sheetName) };
      }
      case 'getConfig': {
        const cfg = ss.getSheetByName('Config');
        if (!cfg) return { ok: true, data: {} };
        const result = {};
        cfg.getDataRange().getValues().forEach(r => { if (r[0]) result[String(r[0])] = String(r[1]); });
        return { ok: true, data: result };
      }
      case 'getShifts': {
        const sh = ss.getSheetByName('Shifts');
        if (!sh) return { ok: true, data: ['D','N','AM','Off'] };
        const vals = sh.getDataRange().getValues().slice(1);
        const codes = vals.map(r => String(r[0])).filter(c => c);
        return { ok: true, data: codes.length ? codes : ['D','N','AM','Off'] };
      }
      default:
        return { ok: false, error: 'Unknown action: ' + p.action };
    }
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
