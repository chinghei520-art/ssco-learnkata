/* Public Firebase web config for ssco-vocab (shared with ssco-vocab-type).
   The web apiKey is not a secret; Firestore rules enforce per-user + email access.
   MTR study packs are NEVER committed to this repo (data/ is in .gitignore).
*/
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyBzTwPbSdmSu5A7J1cb9YgIp058TFnIXXU",
  authDomain: "ssco-vocab.firebaseapp.com",
  projectId: "ssco-vocab",
  storageBucket: "ssco-vocab.firebasestorage.app",
  messagingSenderId: "824416630235",
  appId: "1:824416630235:web:dcb6ea98d5262a10daa3fe"
};
window.SSCO_FIREBASE_CONFIG = window.FIREBASE_CONFIG;
