import { createApp } from "vue";
import { createPinia } from "pinia";
import Spotlight from "./Spotlight.vue";
import "../style.css";

/** 全域搜尋小視窗（spotlight.html）：只掛搜尋元件，不跑主程式的同步、更新檢查與路由 */
createApp(Spotlight).use(createPinia()).mount("#app");
