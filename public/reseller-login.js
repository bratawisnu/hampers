import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, browserSessionPersistence, setPersistence, signInWithPopup,
  signInWithRedirect, getRedirectResult
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';

const button = document.getElementById('google-sign-in');
const message = document.getElementById('login-error');

try {
  const auth = getAuth(initializeApp(JSON.parse(button.dataset.firebase)));
  await setPersistence(auth, browserSessionPersistence);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  button.disabled = false;

  async function finishLogin(user) {
    const response = await fetch('/login/firebase', {
      method: 'POST',
      body: new URLSearchParams({ csrf: button.dataset.csrf, token: await user.getIdToken() })
    });
    if (!response.ok) throw Object.assign(new Error('Login rejected'), { code: 'server/' + response.status });
    window.location.assign('/reseller');
  }

  try {
    const redirectResult = await getRedirectResult(auth);
    if (redirectResult?.user) await finishLogin(redirectResult.user);
  } catch (error) {
    message.textContent = 'Login Google gagal saat kembali dari Google. Silakan coba lagi.';
  }

  button.addEventListener('click', async () => {
    button.disabled = true;
    message.textContent = '';
    try {
      const { user } = await signInWithPopup(auth, provider);
      await finishLogin(user);
    } catch (error) {
      const guidance = {
        'auth/unauthorized-domain': 'Tambahkan localhost ke Authorized domains di Firebase Authentication.',
        'auth/operation-not-allowed': 'Aktifkan Google di Sign-in method pada Firebase Authentication.',
        'auth/popup-blocked': 'Izinkan jendela pop-up untuk localhost, lalu coba lagi.',
        'auth/popup-closed-by-user': 'Jendela login ditutup. Silakan coba lagi.',
        'server/401': 'Server menolak token Firebase. Silakan masuk ulang.',
        'server/403': 'Sesi halaman login kedaluwarsa. Muat ulang halaman, lalu coba lagi.',
        'server/502': 'Server tidak dapat menghubungi layanan verifikasi Firebase. Silakan coba lagi.',
        'auth/network-request-failed': 'Browser tidak dapat menghubungi Firebase. Periksa koneksi lalu coba lagi.'
      };
      const code = /^[a-z0-9/-]+$/.test(error.code || '') ? error.code : '';
      if (code === 'auth/popup-blocked' || code === 'auth/popup-closed-by-user') {
        message.textContent = 'Popup diblokir. Mengalihkan ke halaman login Google…';
        await signInWithRedirect(auth, provider);
      } else {
        message.textContent = guidance[code] || ('Login Google gagal. Silakan muat ulang dan coba lagi.' + (code ? ' (' + code + ')' : ''));
      }
    } finally {
      button.disabled = false;
    }
  });
} catch {
  message.textContent = 'Firebase Authentication belum dapat dimuat. Periksa konfigurasi Firebase.';
}
