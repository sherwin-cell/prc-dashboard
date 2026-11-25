// src/firebase/config.js
import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";

import { EMULATOR } from "./emulator";

const firebaseConfig = EMULATOR
  ? EMULATOR.firebaseConfig
  : {
      apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
      authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
      storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
      messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
      appId: import.meta.env.VITE_FIREBASE_APP_ID,
    };

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);

// Local emulators only (see ./emulator.js). Connected before any other use.
if (EMULATOR) {
  connectAuthEmulator(auth, `http://${EMULATOR.auth.host}:${EMULATOR.auth.port}`, {
    disableWarnings: true,
  });
  connectFirestoreEmulator(db, EMULATOR.firestore.host, EMULATOR.firestore.port);
}
