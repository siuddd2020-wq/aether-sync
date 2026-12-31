/**
 * Firebase Firestore Sync Adapter (Firebase Web SDK v10+ Modular CDN)
 *
 * Security & Spark-tier compliance:
 * - Single document path: `arena_rooms/{roomId}` (4-digit room code, e.g. "2308")
 * - Single-doc operations ONLY: `getDoc`, `setDoc`, `onSnapshot`, `deleteDoc` (NEVER `getDocs`)
 * - Compact schema (<= 10 top-level keys, well below the 25-key Firestore rule limit)
 * - Supports Online Lobby flow (`status: "lobby"` -> `"playing"` -> `"finished"`)
 *   with independent deck selection and host-resolved coin flip (`firstPlayer: "A" | "B"`).
 * - Automatic unsubscribe on `destroy()` / `beforeunload` / `pagehide`
 * - Deletes finished room documents (`deleteRoom()`) on match close / rematch
 */

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBJaIP2cVUerl8daK0ATTXj9RP0EtgL3IY',
  authDomain: 'aether-sync-atsy26.firebaseapp.com',
  projectId: 'aether-sync-atsy26',
  storageBucket: 'aether-sync-atsy26.firebasestorage.app',
  messagingSenderId: '529243451557',
  appId: '1:529243451557:web:ccee30f47da9d3b89a1d4c'
};

export function isFirebaseConfigured() {
  return Boolean(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId);
}

let _cachedApp = null;
let _cachedDb = null;
let _cachedFs = null;

async function getFirestoreSdk() {
  if (_cachedDb && _cachedFs) {
    return { db: _cachedDb, fs: _cachedFs };
  }
  const [{ initializeApp, getApps }, fs] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js')
  ]);
  const existing = getApps();
  _cachedApp = existing.length ? existing[0] : initializeApp(FIREBASE_CONFIG);
  _cachedDb = fs.getFirestore(_cachedApp);
  _cachedFs = fs;
  return { db: _cachedDb, fs: _cachedFs };
}

/**
 * Single-document existence/status check on `arena_rooms/{roomId}` using `getDoc` ONLY.
 * Never calls `getDocs` (`allow list: if false` compliant).
 */
export async function checkRoomDocOnce(roomCode) {
  const digits = String(roomCode || '').replace(/\D/g, '').padStart(4, '0').slice(0, 4);
  if (!digits) return null;

  if (isFirebaseConfigured()) {
    try {
      const { db, fs } = await getFirestoreSdk();
      const snap = await fs.getDoc(fs.doc(db, 'arena_rooms', digits));
      return snap.exists() ? snap.data() : null;
    } catch (err) {
      console.warn('[Firestore checkRoomDocOnce]', err?.code || err?.message || err);
    }
  }

  try {
    const raw = localStorage.getItem(`aether_sync_arena_rooms_${digits}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Create a single-document room sync client on `arena_rooms/{roomId}`.
 * Works for both Battle Arena (lobby + playing + finished) and WebAR Companion (`pubA` / `pubB`).
 */
export async function createRoomSyncClient(roomCode, playerSide, onRemoteUpdate, options = {}) {
  const digits = String(roomCode || '2308').replace(/\D/g, '').padStart(4, '0').slice(0, 4);
  const side = playerSide === 'B' ? 'B' : 'A';
  const opponentSide = side === 'A' ? 'B' : 'A';
  const isFinishedFn = typeof options.isFinished === 'function' ? options.isFinished : () => false;

  // Owner-only local private peek storage (never uploaded to shared room doc)
  const storageKeyPriv = `aether_sync_${digits}_private_${side}`;

  if (isFirebaseConfigured()) {
    try {
      const { db, fs } = await getFirestoreSdk();
      const roomDocRef = fs.doc(db, 'arena_rooms', digits);

      let destroyed = false;
      const unsub = fs.onSnapshot(
        roomDocRef,
        (snap) => {
          if (destroyed) return;
          if (!snap.exists()) {
            if (typeof options.onRoomDeleted === 'function') options.onRoomDeleted();
            return;
          }
          const data = snap.data();
          if (!data) return;

          // Battle Arena room doc (lobby or playing/finished)
          if (data.lobby || data.arenaState || data.status === 'lobby' || data.status === 'playing') {
            onRemoteUpdate(data, opponentSide);
            return;
          }
          // WebAR Companion per-side public payload
          const oppField = opponentSide === 'A' ? 'pubA' : 'pubB';
          if (data[oppField]) {
            onRemoteUpdate(data[oppField], opponentSide);
          }
        },
        (err) => {
          console.warn('[Firestore onSnapshot]', err?.code || err?.message || err);
        }
      );

      const deleteRoom = async () => {
        try {
          await fs.deleteDoc(roomDocRef);
        } catch (err) {
          console.warn('[Firestore deleteRoom]', err?.code || err?.message || err);
        }
      };

      const onUnload = () => {
        if (!destroyed) {
          destroyed = true;
          try { unsub(); } catch { /* ignore */ }
          if (isFinishedFn()) {
            fs.deleteDoc(roomDocRef).catch(() => {});
          }
        }
      };
      window.addEventListener('beforeunload', onUnload);
      window.addEventListener('pagehide', onUnload);

      return {
        mode: 'firestore',
        collection: 'arena_rooms',
        roomCode: digits,
        side,
        async fetchRoom() {
          const snap = await fs.getDoc(roomDocRef);
          return snap.exists() ? snap.data() : null;
        },
        async createLobby(deckA, turnOrderMode = 'random') {
          if (destroyed) return;
          // Clean overwrite to start a fresh lobby (<= 5 top-level keys)
          await fs.setDoc(roomDocRef, {
            roomCode: digits,
            status: 'lobby',
            updatedAt: Date.now(),
            stateVersion: 0,
            lobby: {
              hostReady: true,
              guestReady: false,
              deckA,
              deckB: null,
              turnOrderMode
            }
          });
        },
        async joinLobbyAsGuest(deckB) {
          if (destroyed) return;
          // Merge ONLY guestReady + deckB inside lobby without touching host's deckA or turnOrderMode
          await fs.setDoc(
            roomDocRef,
            {
              updatedAt: Date.now(),
              lobby: {
                guestReady: true,
                deckB
              }
            },
            { merge: true }
          );
        },
        async publishPublic(payload) {
          if (destroyed) return;
          // Keep strictly <= 10 top-level keys (security rule cap: 25)
          const docUpdate = {
            roomCode: digits,
            updatedAt: Date.now()
          };
          if (payload && payload.arenaState) {
            docUpdate.arenaState = payload.arenaState;
            docUpdate.senderSeat = payload.senderSeat ?? (side === 'A' ? 0 : 1);
            docUpdate.stateVersion = payload.stateVersion ?? 1;
            docUpdate.firstPlayer = payload.firstPlayer ?? (payload.arenaState.firstPlayerIdx === 1 ? 'B' : 'A');
            if (payload.turnOrderMode) docUpdate.turnOrderMode = payload.turnOrderMode;
            docUpdate.winner = payload.arenaState.winner ?? null;
            docUpdate.status = payload.arenaState.winner !== null ? 'finished' : 'playing';
          } else {
            docUpdate[side === 'A' ? 'pubA' : 'pubB'] = payload;
            docUpdate.status = 'active';
          }
          await fs.setDoc(roomDocRef, docUpdate, { merge: true });
        },
        async deleteRoom() {
          await deleteRoom();
        },
        async savePrivatePeek(privateMap) {
          try {
            localStorage.setItem(storageKeyPriv, JSON.stringify({ peeks: privateMap, updatedAt: Date.now() }));
          } catch { /* ignore */ }
        },
        async loadPrivatePeek() {
          try {
            const raw = localStorage.getItem(storageKeyPriv);
            return raw ? (JSON.parse(raw).peeks || {}) : {};
          } catch {
            return {};
          }
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          window.removeEventListener('beforeunload', onUnload);
          window.removeEventListener('pagehide', onUnload);
          try { unsub(); } catch { /* ignore */ }
        }
      };
    } catch (err) {
      console.warn('[Sync] Firestore init failed; falling back to Offline/Local Demo mode:', err);
    }
  }

  // Zero-config Offline / Local Demo fallback (BroadcastChannel + localStorage)
  const channelName = `aether-sync-room-${digits}`;
  const storageKeyPub = `aether_sync_arena_rooms_${digits}`;
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : null;

  const readLocal = () => {
    try {
      const raw = localStorage.getItem(storageKeyPub);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const writeLocal = (merged) => {
    try { localStorage.setItem(storageKeyPub, JSON.stringify(merged)); } catch { /* ignore */ }
    if (channel) channel.postMessage({ type: 'room_doc', data: merged });
  };

  const handleMessage = (ev) => {
    if (ev.data?.type === 'room_doc' && ev.data.data) {
      onRemoteUpdate(ev.data.data, opponentSide);
    } else if (ev.data?.type === 'room_deleted' && typeof options.onRoomDeleted === 'function') {
      options.onRoomDeleted();
    }
  };

  const handleStorage = (ev) => {
    if (ev.key === storageKeyPub && ev.newValue) {
      try { onRemoteUpdate(JSON.parse(ev.newValue), opponentSide); } catch { /* ignore */ }
    }
  };

  if (channel) channel.addEventListener('message', handleMessage);
  window.addEventListener('storage', handleStorage);

  return {
    mode: 'local-demo',
    collection: 'local',
    roomCode: digits,
    side,
    async fetchRoom() {
      return readLocal();
    },
    async createLobby(deckA, turnOrderMode = 'random') {
      writeLocal({
        roomCode: digits,
        status: 'lobby',
        updatedAt: Date.now(),
        stateVersion: 0,
        lobby: { hostReady: true, guestReady: false, deckA, deckB: null, turnOrderMode }
      });
    },
    async joinLobbyAsGuest(deckB) {
      const cur = readLocal() || { roomCode: digits, status: 'lobby', lobby: {} };
      writeLocal({
        ...cur,
        updatedAt: Date.now(),
        lobby: { ...(cur.lobby || {}), guestReady: true, deckB }
      });
    },
    async publishPublic(payload) {
      const cur = readLocal() || { roomCode: digits };
      const next = { ...cur, updatedAt: Date.now() };
      if (payload?.arenaState) {
        next.arenaState = payload.arenaState;
        next.senderSeat = payload.senderSeat ?? (side === 'A' ? 0 : 1);
        next.stateVersion = payload.stateVersion ?? 1;
        next.firstPlayer = payload.firstPlayer ?? (payload.arenaState.firstPlayerIdx === 1 ? 'B' : 'A');
        if (payload.turnOrderMode) next.turnOrderMode = payload.turnOrderMode;
        next.winner = payload.arenaState.winner ?? null;
        next.status = payload.arenaState.winner !== null ? 'finished' : 'playing';
      } else {
        next[side === 'A' ? 'pubA' : 'pubB'] = payload;
        next.status = 'active';
      }
      writeLocal(next);
    },
    async deleteRoom() {
      try { localStorage.removeItem(storageKeyPub); } catch { /* ignore */ }
      if (channel) channel.postMessage({ type: 'room_deleted' });
    },
    async savePrivatePeek(privateMap) {
      try {
        localStorage.setItem(storageKeyPriv, JSON.stringify({ peeks: privateMap, updatedAt: Date.now() }));
      } catch { /* ignore */ }
    },
    async loadPrivatePeek() {
      try {
        const raw = localStorage.getItem(storageKeyPriv);
        return raw ? (JSON.parse(raw).peeks || {}) : {};
      } catch {
        return {};
      }
    },
    destroy() {
      if (channel) {
        channel.removeEventListener('message', handleMessage);
        channel.close();
      }
      window.removeEventListener('storage', handleStorage);
    }
  };
}
