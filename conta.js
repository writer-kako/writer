/** Página "Gerenciar conta": perfil, avatar (local), verificação, senha e exclusão. */
import {
    auth,
    db,
    GoogleAuthProvider,
    EmailAuthProvider,
    reauthenticateWithPopup,
    reauthenticateWithCredential,
    sendEmailVerification,
    sendPasswordResetEmail,
    updateProfile,
    deleteUser,
    doc,
    getDoc,
    setDoc,
    getDocs,
    collection,
    writeBatch
} from './firebase.js';
import { onAuthChange, logout, formatAuthError } from './auth.js';

const { DEFAULT_AVATAR } = Kako;
const AVATAR_MAX_SIZE = 220;
const BATCH_SIZE = 400; // limite do Firestore: 500 operações por lote

const $ = id => document.getElementById(id);

function setStatus(message, isError = false) {
    const el = $('acc-status');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', isError);
}

async function runAction(button, task, fallbackMessage) {
    if (button) button.disabled = true;
    try {
        await task();
    } catch (err) {
        console.warn('[Conta]', err?.code || err);
        setStatus(err?.code ? formatAuthError(err) : fallbackMessage, true);
    } finally {
        if (button) button.disabled = false;
    }
}

function compressImageToDataUrl(file, maxSize = AVATAR_MAX_SIZE) {
    return new Promise((resolve, reject) => {
        if (!file.type.startsWith('image/')) {
            reject(new Error('Arquivo não é uma imagem.'));
            return;
        }
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.8));
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('Imagem ilegível.'));
        };
        img.src = url;
    });
}

const providersOf = user => new Set((user.providerData || []).map(p => p.providerId));

/* =========================
   CARREGAR DADOS
========================= */

async function loadAccountData(user) {
    const providers = providersOf(user);
    const hasPassword = providers.has('password');
    const hasGoogle = providers.has('google.com');

    $('acc-email').textContent = user.email || '—';
    $('acc-verified').textContent = user.emailVerified ? 'Verificado' : 'Não verificado';
    $('acc-provider').textContent = [hasGoogle && 'Google', hasPassword && 'E-mail e senha'].filter(Boolean).join(' + ') || '—';

    $('acc-verify-btn').hidden = user.emailVerified || !hasPassword;
    $('acc-reset-pass-btn').hidden = !hasPassword;
    $('acc-delete-password-field').hidden = !hasPassword;

    let profile = {};
    try {
        const snap = await getDoc(doc(db, 'users', user.uid));
        if (snap.exists()) profile = snap.data();
    } catch (err) {
        console.warn('[Conta] Perfil não carregado:', err?.code || err);
    }

    const avatar = Kako.getAvatar(user.uid);
    $('acc-avatar-preview').src = avatar;
    $('acc-photo-url').value = Kako.isHttpsUrl(avatar) ? avatar : '';
    $('acc-name').value = profile.nome || user.displayName || '';
    $('acc-display-name').value = profile.displayName || user.displayName || '';
    $('acc-bio').value = profile.bio || '';
}

/* =========================
   EXCLUSÃO DE CONTA
========================= */

async function reauthenticate(user) {
    const providers = providersOf(user);

    if (providers.has('password')) {
        const password = $('acc-delete-password').value;
        if (!password) throw new Error('Digite sua senha para confirmar.');
        try {
            await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
        } finally {
            $('acc-delete-password').value = ''; // não deixa a senha parada no campo
        }
    } else if (providers.has('google.com')) {
        await reauthenticateWithPopup(user, new GoogleAuthProvider());
    }
}

async function deleteCloudData(uid) {
    const docsSnap = await getDocs(collection(db, 'users', uid, 'docs'));
    for (let i = 0; i < docsSnap.docs.length; i += BATCH_SIZE) {
        const batch = writeBatch(db);
        docsSnap.docs.slice(i, i + BATCH_SIZE).forEach(d => batch.delete(d.ref));
        await batch.commit();
    }

    const batch = writeBatch(db);
    batch.delete(doc(db, 'users', uid));
    await batch.commit();
}

async function deleteAccount(user) {
    if (!confirm('Tem certeza que deseja excluir sua conta e todos os documentos da nuvem permanentemente?')) return;

    setStatus('Confirmando identidade...');
    try {
        await reauthenticate(user);
    } catch (err) {
        const wrongPassword = err?.code === 'auth/wrong-password' || err?.code === 'auth/invalid-credential';
        setStatus(wrongPassword ? 'Senha incorreta.' : err?.code ? formatAuthError(err) : err.message, true);
        return;
    }

    setStatus('Excluindo dados...');
    await deleteCloudData(user.uid); // antes de deleteUser: depois dele as regras negariam o acesso
    await deleteUser(user);
    Kako.clearAccountLocalData(user.uid); // só depois de a conta sumir de fato
    window.location.href = 'index.html';
}

/* =========================
   EVENTOS
========================= */

function bindAccountEvents() {
    const avatarPreview = $('acc-avatar-preview');
    const photoFile = $('acc-photo-file');
    const photoUrl = $('acc-photo-url');
    let pendingAvatar = null;

    avatarPreview.referrerPolicy = 'no-referrer';
    avatarPreview.addEventListener('error', () => {
        if (avatarPreview.src !== DEFAULT_AVATAR) avatarPreview.src = DEFAULT_AVATAR;
    });

    photoFile.addEventListener('change', async () => {
        const file = photoFile.files?.[0];
        if (!file) return;
        try {
            pendingAvatar = await compressImageToDataUrl(file);
            avatarPreview.src = pendingAvatar;
            photoUrl.value = '';
            setStatus('Foto carregada apenas neste aparelho. Clique em "Salvar alterações".');
        } catch {
            setStatus('Não foi possível ler essa imagem.', true);
        }
    });

    photoUrl.addEventListener('input', () => {
        const url = photoUrl.value.trim();
        pendingAvatar = Kako.isHttpsUrl(url) ? url : null;
        avatarPreview.src = pendingAvatar || DEFAULT_AVATAR;
    });

    $('acc-save-btn').addEventListener('click', e =>
        runAction(e.currentTarget, async () => {
            const user = auth.currentUser;
            if (!user) return;

            const displayName = $('acc-display-name').value.trim().slice(0, 100);
            if (!displayName) {
                setStatus('O nome de display não pode ficar vazio.', true);
                return;
            }

            setStatus('Salvando alterações...');

            const typedUrl = photoUrl.value.trim();
            const avatar = pendingAvatar || (Kako.isHttpsUrl(typedUrl) ? typedUrl : DEFAULT_AVATAR);
            Kako.setAvatar(user.uid, avatar);
            pendingAvatar = null;
            avatarPreview.src = avatar;

            await updateProfile(user, { displayName });
            await setDoc(
                doc(db, 'users', user.uid),
                {
                    uid: user.uid,
                    nome: $('acc-name').value.trim().slice(0, 200),
                    displayName,
                    bio: $('acc-bio').value.trim().slice(0, 180),
                    email: user.email || '',
                    updatedAt: new Date().toISOString()
                },
                { merge: true }
            );

            window.atualizarRodapeContaDocs?.(user);
            setStatus('Perfil atualizado com sucesso.');
        }, 'Não foi possível salvar as alterações agora.')
    );

    $('acc-verify-btn').addEventListener('click', e =>
        runAction(e.currentTarget, async () => {
            await sendEmailVerification(auth.currentUser);
            setStatus('E-mail de verificação reenviado.');
        }, 'Não foi possível reenviar agora. Tente em alguns instantes.')
    );

    $('acc-reset-pass-btn').addEventListener('click', e =>
        runAction(e.currentTarget, async () => {
            const email = auth.currentUser?.email;
            if (!email) return;
            await sendPasswordResetEmail(auth, email);
            setStatus(`Enviamos o link para redefinir sua senha para ${email}.`);
        }, 'Não foi possível enviar o e-mail de redefinição agora.')
    );

    $('acc-logout-btn').addEventListener('click', e =>
        runAction(e.currentTarget, async () => {
            await logout();
            window.location.href = 'login.html';
        }, 'Erro ao sair da conta.')
    );

    $('acc-delete-btn').addEventListener('click', e =>
        runAction(e.currentTarget, async () => {
            const user = auth.currentUser;
            if (user) await deleteAccount(user);
        }, 'Não foi possível excluir a conta agora.')
    );
}

/* =========================
   INICIALIZAÇÃO
========================= */

let initialized = false;

function start() {
    bindAccountEvents();

    onAuthChange(user => {
        if (initialized) return;
        if (!user) {
            // O primeiro callback pode vir antes da sessão ser restaurada; confirma antes de redirecionar.
            auth.authStateReady?.().then(() => {
                if (!auth.currentUser) window.location.href = 'login.html';
            });
            if (!auth.authStateReady) window.location.href = 'login.html';
            return;
        }
        initialized = true;
        loadAccountData(user);
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
} else {
    start();
}
