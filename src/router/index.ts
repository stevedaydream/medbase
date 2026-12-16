import { createRouter, createWebHistory } from "vue-router";
import { onRouteChange as onResearchRouteChange } from "@/composables/useResearchSession";

declare module "vue-router" {
  interface RouteMeta { title?: string; fullHeight?: boolean }
}

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/sets" },
    // 處方套組／手術處置／疾病常規／檢查處置已併入套組管理的分頁，保留舊網址轉址
    { path: "/prescriptions", redirect: { path: "/sets", query: { tab: "prescriptions" } } },
    { path: "/surgery",       redirect: { path: "/sets", query: { tab: "surgery" } } },
    { path: "/disease",       redirect: { path: "/sets", query: { tab: "disease" } } },
    { path: "/examination",   redirect: { path: "/sets", query: { tab: "examination" } } },
    { path: "/care", component: () => import("@/views/CareView.vue"), meta: { title: "處置及臨床工具", fullHeight: true } },
    // 危急處置、工作手冊、臨床工具已併入「處置及臨床工具」，保留舊網址轉址
    { path: "/emergency", redirect: to => ({ path: "/care", query: { tab: "value", ...to.query } }) },
    { path: "/handbook",  redirect: { path: "/care", query: { tab: "symptom" } } },
    { path: "/items", component: () => import("@/views/ItemsView.vue"), meta: { title: "自費品項" } },
    { path: "/physicians", component: () => import("@/views/PhysiciansView.vue"), meta: { title: "通訊錄" } },
    // 常用分機已併入通訊錄，保留舊網址轉址
    { path: "/contacts",   redirect: "/physicians" },
    { path: "/sets",  component: () => import("@/views/SetsHubView.vue"),   meta: { title: "套組管理" } },
    { path: "/data",  component: () => import("@/views/DataManageView.vue"), meta: { title: "資料管理" } },
    { path: "/acp",   component: () => import("@/views/AcpView.vue"),        meta: { title: "ACP 評估" } },
    { path: "/acp/settings", component: () => import("@/views/AcpSettingsView.vue"), meta: { title: "ACP 設定", fullHeight: true } },
    { path: "/ahk",      component: () => import("@/views/AhkView.vue"),       meta: { title: "AHK 管理",  fullHeight: true } },
    { path: "/schedule", component: () => import("@/views/SchedView.vue"),     meta: { title: "排班表",    fullHeight: true } },
    { path: "/sched",    redirect: "/schedule" },
    { path: "/tools",        redirect: { path: "/care", query: { tab: "tools" } } },
    { path: "/shift-memos",  component: () => import("@/views/ShiftMemosView.vue"),  meta: { title: "規則備忘錄", fullHeight: true } },
    { path: "/docs",         component: () => import("@/views/DocsView.vue"),        meta: { title: "Markdown 文件", fullHeight: true } },
    { path: "/learning", component: () => import("@/views/LearningView.vue"), meta: { title: "學習資源", fullHeight: true } },
    { path: "/settings",     component: () => import("@/views/SettingView.vue"),     meta: { title: "設定" } },
    { path: "/note-polish",  component: () => import("@/views/NotePolishView.vue"),  meta: { title: "AI 行政助手", fullHeight: true } },
    // 論文專案需先以 HIS 帳號＋PIN 登入（ADR-012）：外層 ResearchGateView 未登入時不掛載子頁面
    {
      path: "/research",
      component: () => import("@/views/ResearchGateView.vue"),
      meta: { title: "論文專案", fullHeight: true },
      children: [
        { path: "",    component: () => import("@/views/ResearchView.vue") },
        { path: ":id", component: () => import("@/views/ResearchProjectView.vue") },
      ],
    },
  ],
});

// 舊版品項套組連結保留搜尋定位參數。
router.beforeEach(to => {
  if (to.path === "/sets" && (to.query.tab === "sets" || String(to.query.focus).startsWith("sets:"))) {
    return { path: "/items", query: { ...to.query, tab: "sets" }, hash: to.hash, replace: true };
  }
});

// 離開論文專案超過 30 分鐘，回來需重新輸入 PIN
router.afterEach((to, from) => onResearchRouteChange(to.path, from.path));

export default router;
