# MedBase Android

以 Android Studio 開啟這個資料夾。使用 Android SDK 36、JDK 17 或 21，以及 Gradle 8.13 以上。

正式版使用 Gradle 的 assembleRelease 產生未簽章 APK，再用 Android SDK Build Tools 的 apksigner 以 MedBase Android 專用金鑰簽章及驗證。簽章金鑰與密碼保存在 Git 專案外。

更新時遞增 versionCode，沿用相同的 applicationId 與正式簽章，再將簽好的 APK 放進 mobile/public/downloads。檔名使用版本號，並同步更新 mobile/src/lib/androidRelease.ts 的 ANDROID_VERSION 與 public/downloads/android.json 的版本和更新說明（mobile/tests/androidRelease.test.mjs 會檢查是否一致）。

App 開啟或回到前景時讀取 android.json（最多每小時一次），有新版就提示下載；設定頁也可手動檢查。App 以 User-Agent 的 MedBaseAndroid/版本號 回報目前版本，1.0.2 以前沒有這項資訊，一律視為舊版並改從 GitHub 下載。APK 必須和網頁一起推送，否則提示會指向不存在的檔案。

安裝後開啟 MedBase，登入並載入已發布的當月班表，再從主畫面加入「MedBase 我的班表」。App 在開啟班表時同步小工具內容，點小工具可開啟完整班表。

小工具最上方的左右箭頭可切換月份，範圍是前 3 個月到後 2 個月中已發布的班表；沒有班表可看的方向會變淡。跨月後自動回到當月。其他月份在 App 開啟班表時一併同步。

小工具右上角可選擇跟隨系統、淺色或深色，並可在同一部手機上為不同小工具個別設定。日期標記沿用排班設定。農曆、節氣與節日提醒由手機網頁版計算，當天有內容才會顯示提醒。節氣當天的日期格以節氣取代農曆日期。看當月時，下方卡片另外顯示今日宜忌，最多各 8 項；小工具高度不足時省略宜忌，優先保留班表大小。
