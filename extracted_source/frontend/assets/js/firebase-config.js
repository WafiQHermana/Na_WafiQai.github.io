// =====================================================================
//  Konfigurasi Firebase untuk FRONTEND - hanya dipakai untuk Auth (login Google).
//  Semua data (Realtime Database) sekarang diakses lewat REST API di backend.
//
//  Catatan: nilai di bawah ini bersifat publik (memang dikirim ke browser),
//  jadi AMAN di-commit agar Cloudflare Pages bisa membangun situs.
//  Yang wajib dirahasiakan hanya backend/firebase-admin.json.
//  Tetap batasi API key di Google Cloud Console (HTTP referrer = domain Anda).
// =====================================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyBBm--wO7eoQYcATHbvSyS1cZQ9nSw4Tow",
  authDomain: "panic-button-1796d-2ffb2.firebaseapp.com",
  projectId: "panic-button-1796d-2ffb2",
  appId: "1:476091834199:web:ae7fc143afd7e07348a812",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

export { onAuthStateChanged };

export function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(auth, provider);
}

export function signOutUser() {
  return signOut(auth);
}
