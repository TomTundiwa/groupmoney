import fs from "fs";
import path from "path";
import { getApp, getApps, initializeApp, FirebaseApp } from "firebase/app";
import { getFirestore, setLogLevel } from "firebase/firestore/lite";

interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
}

const FALLBACK_CONFIG: FirebaseAppletConfig = {
  apiKey: "AIzaSyB8ZwX5dS257jFvgWw5Xmg4o0NqAQhc8Hc",
  authDomain: "charismatic-tempest-jn50x.firebaseapp.com",
  projectId: "charismatic-tempest-jn50x",
  storageBucket: "charismatic-tempest-jn50x.firebasestorage.app",
  messagingSenderId: "168604708107",
  appId: "1:168604708107:web:1bbcb0e5cfc7a57fd0c60e",
  firestoreDatabaseId: "ai-studio-groupmonny-d4903458-7068-46d5-b42d-842f16808e01",
};

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  try {
    const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      return {
        ...FALLBACK_CONFIG,
        ...parsed,
      };
    }
  } catch {
    // Use fallback config if config file cannot be parsed
  }
  return FALLBACK_CONFIG;
}

const SERVER_APP_NAME = "server-firestore-lite";
const config = loadFirebaseAppletConfig();

const serverApp: FirebaseApp = getApps().some((a) => a.name === SERVER_APP_NAME)
  ? getApp(SERVER_APP_NAME)
  : initializeApp(
      {
        apiKey: config.apiKey,
        authDomain: config.authDomain,
        projectId: config.projectId,
        storageBucket: config.storageBucket,
        messagingSenderId: config.messagingSenderId,
        appId: config.appId,
      },
      SERVER_APP_NAME
    );

setLogLevel("silent");

/**
 * Stateless REST Firestore client for Node.js server tasks.
 * Avoids opening gRPC Listen streams that time out when idle.
 */
export const db = getFirestore(serverApp, config.firestoreDatabaseId);
