/**
 * Ponto único de inicialização do Firebase.
 * Todos os módulos (auth, conta, nuvem) importam daqui, então a versão do SDK
 * e a configuração ficam em um só lugar.
 *
 * Observação: a apiKey do Firebase Web não é segredo; a proteção dos dados vem
 * das regras do Firestore (veja firestore.rules) e da lista de domínios
 * autorizados no console do Firebase.
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

export const firebaseConfig = Object.freeze({
    apiKey: 'AIzaSyA3ymqYhh-2e4AwdehBi70oZ_-7TJeBU8k',
    authDomain: 'autenticacao-f787f.firebaseapp.com',
    projectId: 'autenticacao-f787f',
    storageBucket: 'autenticacao-f787f.firebasestorage.app',
    messagingSenderId: '505467588693',
    appId: '1:505467588693:web:e70e7a4bad0a77d76c44dc',
    measurementId: 'G-47478KRQQH'
});

export const app = initializeApp({ ...firebaseConfig });
export const auth = getAuth(app);
export const db = getFirestore(app);

export {
    GoogleAuthProvider,
    EmailAuthProvider,
    signInWithPopup,
    reauthenticateWithPopup,
    reauthenticateWithCredential,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    sendEmailVerification,
    sendPasswordResetEmail,
    updateProfile,
    deleteUser,
    signOut,
    onAuthStateChanged,
    getAdditionalUserInfo
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';

export {
    collection,
    doc,
    getDoc,
    setDoc,
    getDocs,
    deleteDoc,
    writeBatch,
    query,
    orderBy,
    limit
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
