// 複製此檔改名為 firebase-config.js 並填入你嘅 Firebase 設定，即可切換成「私有 Google 登入鎖死模式」。
// 注意：公開部署（例如 GitHub Pages / Firebase Hosting）時，切勿將 data/pack-mvp.json 放上公開 Repo！
// 題庫應存放於 Firestore users/{uid}/learnkata_packs/mvp，並套用 firestore.rules 鎖死只准你本人存取。

window.FIREBASE_CONFIG = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "ssco-vocab",
  storageBucket: "YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID"
};
