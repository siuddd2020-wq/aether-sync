/**
 * Firebase Firestore Sync Adapter (Firebase Web SDK v10+ Modular CDN)
 *
 * Security & Spark-tier compliance:
 * - Single document path: `arena_rooms/{roomId}` (4-digit room code, e.g. "2308")
 * - Single-doc operations ONLY: `getDoc`, `setDoc`, `onSnapshot`, `deleteDoc` (NEVER `getDocs`)
 * - Compact schema (<= 8 top-level keys, well below the 25-key Firestore rule limit)
 * - Automatic unsubscribe on `destroy()` / `beforeunload` / `pagehide`
 * - Deletes finished room documents (`deleteRoom()`) on match close / rematch
 * - Automatic Offline / Local Demo fallback (BroadcastChannel + localStorage) if config is blank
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
 * Create a single-document room sync client on `arena_rooms/{roomId}`.
 * Works for both Battle Arena (`arenaState`) and WebAR Companion (`pubA` / `pubB`).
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
          if (destroyed || !snap.exists()) return;
          const data = snap.data();
          if (!data) return;

          // Battle Arena full-state payload
          if (data.arenaState) {
            onRemoteUpdate({ arenaState: data.arenaState, senderSeat: data.senderSeat }, opponentSide);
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
            // Fire-and-forget cleanup of finished room doc on window close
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
        async publishPublic(payload) {
          if (destroyed) return;
          // Keep strictly <= 8 top-level keys (security rule cap: 25)
          const docUpdate = {
            roomCode: digits,
            updatedAt: Date.now()
          };
          if (payload && payload.arenaState) {
            docUpdate.arenaState = payload.arenaState;
            docUpdate.senderSeat = payload.senderSeat ?? (side === 'A' ? 0 : 1);
            docUpdate.winner = payload.arenaState.winner ?? null;
            docUpdate.status = payload.arenaState.winner !== null ? 'finished' : 'active';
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

  const handleMessage = (ev) => {
    const msg = ev.data;
    if (msg && msg.type === 'public_update' && msg.side === opponentSide) {
      onRemoteUpdate(msg.payload, opponentSide);
    }
  };

  const handleStorage = (ev) => {
    if (ev.key === storageKeyPub && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue);
        if (parsed.side === opponentSide) onRemoteUpdate(parsed.payload, opponentSide);
      } catch { /* ignore */ }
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
      try {
        const raw = localStorage.getItem(storageKeyPub);
        return raw ? JSON.parse(raw).payload : null;
      } catch {
        return null;
      }
    },
    async publishPublic(payload) {
      try {
        localStorage.setItem(storageKeyPub, JSON.stringify({ side, payload, updatedAt: Date.now() }));
      } catch { /* ignore */ }
      if (channel) channel.postMessage({ type: 'public_update', side, payload });
    },
    async deleteRoom() {
      try { localStorage.removeItem(storageKeyPub); } catch { /* ignore */ }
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
