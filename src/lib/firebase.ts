import { initializeApp } from "firebase/app";
import { doc, getDocFromServer, initializeFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyB8ZwX5dS257jFvgWw5Xmg4o0NqAQhc8Hc",
  authDomain: "charismatic-tempest-jn50x.firebaseapp.com",
  projectId: "charismatic-tempest-jn50x",
  storageBucket: "charismatic-tempest-jn50x.firebasestorage.app",
  messagingSenderId: "168604708107",
  appId: "1:168604708107:web:1bbcb0e5cfc7a57fd0c60e",
};

export const FIRESTORE_DATABASE_ID =
  "ai-studio-groupmonny-d4903458-7068-46d5-b42d-842f16808e01";

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  { experimentalAutoDetectLongPolling: true },
  FIRESTORE_DATABASE_ID
);

async function testConnection() {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("the client is offline")
    ) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

if (typeof window !== "undefined") {
  void testConnection();
}
