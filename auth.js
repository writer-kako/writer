/**
 * Autenticação: login/cadastro/recuperação de senha + API compartilhada.
 * Usado pelo editor (rodapé/sincronização), por login.html e por conta.html.
 * A interface de login só é ativada quando #auth-card existe na página.
 */
import {
    auth,
    db,
    GoogleAuthProvider,
    signInWithPopup,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    sendEmailVerification,
    sendPasswordResetEmail,
    updateProfile,
    signOut,
    onAuthStateChanged,
    getAdditionalUserInfo,
    doc,
    setDoc
} from './firebase.js';

export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_NAME_LENGTH = 200;
const MAX_DISPLAY_NAME_LENGTH = 100;
const LOGOUT_SYNC_TIMEOUT_MS = 3000;

const GENERIC_LOGIN_ERROR = 'Conta não encontrada ou senha incorreta. Confira os dados ou crie uma conta.';

const googleProvider = new GoogleAuthProvider();
const listeners = new Set();

/* =========================
   MENSAGENS
========================= */

const AUTH_ERRORS = {
    // Mensagem única para não revelar se o e-mail existe (enumeração de contas).
    'auth/invalid-credential': GENERIC_LOGIN_ERROR,
    'auth/user-not-found': GENERIC_LOGIN_ERROR,
    'auth/wrong-password': GENERIC_LOGIN_ERROR,
    'auth/invalid-email': 'Esse endereço de e-mail não parece válido. Confira se digitou certinho.',
    'auth/email-already-in-use': 'Já existe uma conta usando esse e-mail. Tente fazer login.',
    'auth/weak-password': `A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`,
    'auth/missing-password': 'Digite uma senha para continuar.',
    'auth/missing-email': 'Digite seu e-mail para continuar.',
    'auth/too-many-requests': 'Muitas tentativas seguidas. Aguarde alguns instantes e tente de novo.',
    'auth/network-request-failed': 'Sem conexão com a internet no momento. Verifique sua rede e tente novamente.',
    'auth/popup-closed-by-user': 'A janela de login com o Google foi fechada antes de concluir.',
    'auth/cancelled-popup-request': 'O login com o Google foi cancelado.',
    'auth/popup-blocked': 'O navegador bloqueou a janela do Google. Permita pop-ups para este site e tente de novo.',
    'auth/unauthorized-domain': 'Este endereço ainda não está autorizado para login. Tente acessar pelo link oficial do site.',
    'auth/user-disabled': 'Esta conta foi desativada.',
    'auth/requires-recent-login': 'Por segurança, confirme sua identidade novamente para continuar.'
};

export function formatAuthError(err) {
    return AUTH_ERRORS[err?.code] || 'Não foi possível concluir agora. Tente novamente em alguns instantes.';
}

function setStatus(message, isError = false) {
    const el = document.getElementById('auth-status');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', isError);
}

/** Executa `task` desabilitando os botões durante a operação (evita envio duplicado). */
async function withBusy(buttons, task) {
    const targets = buttons.filter(Boolean);
    targets.forEach(btn => (btn.disabled = true));
    try {
        return await task();
    } catch (err) {
        console.warn('[Auth]', err?.code || err);
        setStatus(formatAuthError(err), true);
        return null;
    } finally {
        targets.forEach(btn => (btn.disabled = false));
    }
}

/* =========================
   PERFIL (Firestore)
========================= */

async function saveProfile(user, data) {
    try {
        await setDoc(doc(db, 'users', user.uid), { uid: user.uid, email: user.email || '', ...data }, { merge: true });
    } catch (err) {
        // Não bloqueia o login: o perfil pode ser salvo depois em "Gerenciar conta".
        console.warn('[Auth] Perfil não salvo:', err?.code || err);
    }
}

/* =========================
   OPERAÇÕES
========================= */

export const getCurrentUser = () => auth.currentUser || null;

export function onAuthChange(callback) {
    listeners.add(callback);
    callback(auth.currentUser || null);
    return () => listeners.delete(callback);
}

function redirectToEditorIfOnLogin() {
    if (document.body?.dataset.page === 'login') window.location.href = 'index.html';
}

export async function loginWithGoogle() {
    setStatus('Abrindo login com Google...');
    const cred = await signInWithPopup(auth, googleProvider);
    const user = cred.user;

    // Só cria o perfil na primeira vez; não sobrescreve nome/bio editados depois.
    if (getAdditionalUserInfo(cred)?.isNewUser) {
        await saveProfile(user, {
            nome: user.displayName || '',
            displayName: user.displayName || '',
            provider: 'google',
            createdAt: new Date().toISOString()
        });
    }

    setStatus('Conectado com o Google.');
    redirectToEditorIfOnLogin();
    return user;
}

export async function login(email, password) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !password) {
        setStatus('Preencha e-mail e senha para entrar.', true);
        return null;
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
        setStatus(GENERIC_LOGIN_ERROR, true);
        return null;
    }

    setStatus('Verificando conta...');
    const { user } = await signInWithEmailAndPassword(auth, cleanEmail, password);

    setStatus('Login realizado.');
    redirectToEditorIfOnLogin();
    return user;
}

export async function resetPassword(email) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail) {
        setStatus('Digite seu e-mail no campo acima para redefinir a senha.', true);
        return;
    }

    setStatus('Enviando e-mail de redefinição de senha...');
    await sendPasswordResetEmail(auth, cleanEmail);
    setStatus(`Se existir uma conta para ${cleanEmail}, enviamos um link de redefinição. Confira a caixa de entrada e o spam.`);
}

export async function register({ name, displayName, email, password, passwordConfirm }) {
    const cleanName = String(name || '').trim();
    const cleanDisplayName = String(displayName || '').trim();
    const cleanEmail = String(email || '').trim();

    if (!cleanName || !cleanDisplayName || !cleanEmail || !password || !passwordConfirm) {
        setStatus('Preencha todos os campos para criar a conta.', true);
        return null;
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        setStatus(`A senha precisa ter entre ${MIN_PASSWORD_LENGTH} e ${MAX_PASSWORD_LENGTH} caracteres.`, true);
        return null;
    }
    if (cleanName.length > MAX_NAME_LENGTH || cleanDisplayName.length > MAX_DISPLAY_NAME_LENGTH) {
        setStatus('Nome ou nome de display grande demais.', true);
        return null;
    }
    if (password !== passwordConfirm) {
        setStatus('A senha e a confirmação não coincidem.', true);
        return null;
    }

    setStatus('Criando conta...');
    const { user } = await createUserWithEmailAndPassword(auth, cleanEmail, password);

    await updateProfile(user, { displayName: cleanDisplayName });
    sendEmailVerification(user).catch(err => console.warn('[Auth] Verificação não enviada:', err?.code));

    await saveProfile(user, {
        nome: cleanName,
        displayName: cleanDisplayName,
        provider: 'password',
        createdAt: new Date().toISOString()
    });

    setStatus('Conta criada com sucesso.');
    redirectToEditorIfOnLogin();
    return user;
}

export async function logout() {
    const uid = auth.currentUser?.uid;

    // Tenta enviar o que ainda não subiu antes de limpar o aparelho (sem travar se estiver offline).
    try {
        await Promise.race([
            window.CalishNuvem?.syncNow?.(),
            new Promise(resolve => setTimeout(resolve, LOGOUT_SYNC_TIMEOUT_MS))
        ]);
    } catch {
        /* offline: segue com a saída */
    }

    await signOut(auth);

    // Aparelho compartilhado: os documentos da conta não ficam para a próxima pessoa.
    const Kako = window.Kako;
    if (Kako?.storage.get(Kako.STORAGE_KEYS.syncOwner)) {
        const flow = document.getElementById('doc-flow');
        if (flow) flow.innerHTML = '';
        Kako.clearAccountLocalData(uid);
        if (flow) window.location.reload();
    }
}

/* =========================
   INTERFACE (login.html)
========================= */

function setActiveTab(tabName) {
    const isLogin = tabName === 'login';

    [['tab-login-btn', isLogin], ['tab-register-btn', !isLogin]].forEach(([id, active]) => {
        const tab = document.getElementById(id);
        tab?.classList.toggle('active', active);
        tab?.setAttribute('aria-selected', String(active));
    });
    document.getElementById('login-form')?.classList.toggle('active', isLogin);
    document.getElementById('register-form')?.classList.toggle('active', !isLogin);
    setStatus('');
}

function updateUI(user) {
    window.atualizarRodapeContaDocs?.(user || null);

    const label = document.getElementById('auth-user-email');
    document.getElementById('auth-panels')?.classList.toggle('hidden', Boolean(user));
    document.getElementById('auth-logged-box')?.classList.toggle('visible', Boolean(user));
    if (label) label.textContent = user ? user.displayName || user.email || user.uid : '';
}

function bindLoginUI() {
    const $ = id => document.getElementById(id);
    const value = id => $(id)?.value || '';

    $('tab-login-btn')?.addEventListener('click', () => setActiveTab('login'));
    $('tab-register-btn')?.addEventListener('click', () => setActiveTab('register'));

    $('auth-google-btn')?.addEventListener('click', () =>
        withBusy([$('auth-google-btn')], loginWithGoogle)
    );

    $('auth-forgot-btn')?.addEventListener('click', () =>
        withBusy([$('auth-forgot-btn')], () => resetPassword(value('login-email')))
    );

    $('login-form')?.addEventListener('submit', e => {
        e.preventDefault();
        withBusy([$('auth-login-btn')], () => login(value('login-email'), value('login-password')));
    });

    $('register-form')?.addEventListener('submit', e => {
        e.preventDefault();
        withBusy([$('auth-register-btn')], () =>
            register({
                name: value('register-name'),
                displayName: value('register-display-name'),
                email: value('register-email'),
                password: value('register-password'),
                passwordConfirm: value('register-password-confirm')
            })
        );
    });

    $('auth-logout-btn')?.addEventListener('click', () =>
        withBusy([$('auth-logout-btn')], async () => {
            await logout();
            setStatus('Sessão encerrada.');
        })
    );
}

/* =========================
   INICIALIZAÇÃO
========================= */

onAuthStateChanged(auth, user => {
    const activeUser = user || null;
    updateUI(activeUser);

    listeners.forEach(fn => {
        try {
            fn(activeUser);
        } catch (err) {
            console.error('[Auth] Listener falhou:', err);
        }
    });
});

// Ponte para scripts clássicos (documentos_salvos.js).
// (Não expõe `auth`/`app` do Firebase no escopo global.)
window.CalishAuth = Object.freeze({
    login,
    loginWithGoogle,
    register,
    resetPassword,
    logout,
    getUser: getCurrentUser,
    onAuthChange
});

function initLoginUI() {
    if (document.getElementById('auth-card')) bindLoginUI();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLoginUI);
} else {
    initLoginUI();
}
