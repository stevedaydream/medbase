# MedBase Android

以 Android Studio 開啟這個資料夾。使用 Android SDK 36、JDK 17 或 21，以及 Gradle 8.13 以上。

正式版使用 Gradle 的 assembleRelease 產生未簽章 APK，再用 Android SDK Build Tools 的 apksigner 以 MedBase Android 專用金鑰簽章及驗證。簽章金鑰與密碼保存在 Git 專案外。

更新時遞增 versionCode，沿用相同的 applicationId 與正式簽章，再將簽好的 APK 放進 mobile/public/downloads。檔名使用版本號，並同步更新手機版安裝頁與 Vercel 的下載標頭。

安裝後開啟 MedBase，登入並載入已發布的當月班表，再從主畫面加入「MedBase 我的班表」。App 在開啟班表時同步小工具內容，點小工具可開啟完整班表。

小工具右上角可選擇跟隨系統、淺色或深色，並可在同一部手機上為不同小工具個別設定。日期標記沿用排班設定。農曆、節氣與節日提醒由手機網頁版計算，當天有內容才會顯示提醒區塊。
