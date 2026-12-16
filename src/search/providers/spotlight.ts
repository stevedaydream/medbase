import type { SearchProvider } from "../types";

/** 全域搜尋小視窗：熱鍵與系統匣設定（設定頁） */
export default {
  key: "spotlight",
  tables: [],
  async load() {
    return [{
      type: "功能", label: "全域搜尋快捷鍵", sub: "程式縮小或在系統匣時，用熱鍵叫出搜尋小視窗",
      keywords: "spotlight 全域 搜尋 快捷鍵 熱鍵 hotkey 系統匣 tray 縮小 背景 Ctrl+Alt+K",
      route: "/settings",
    }];
  },
} satisfies SearchProvider;
