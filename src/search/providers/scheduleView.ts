import type { SearchProvider } from "../types";

export default {
  key: "scheduleView",
  tables: [],
  async load() {
    return [{
      type: "功能",
      label: "排班表",
      sub: "查看當月班表、釘選或自動隱藏兩側面板",
      keywords: "今天 值班 日期 側欄 問題 配額 換班 異動 紀錄 收合 姓名欄 欄寬 寬度 單日人力 每日人力 本月設定 人員與人力 假日與輪值 月份與輪值",
      route: "/schedule",
    }];
  },
} satisfies SearchProvider;
