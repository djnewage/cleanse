import { initializeApp } from 'firebase/app'
import { getAuth, connectAuthEmulator } from 'firebase/auth'
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore'
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions'

// Firebase configuration comes from VITE_FIREBASE_* at build time. The demo
// fallbacks exist only so `npm run dev` can boot against the emulators; a
// production build without real config would ship an app that cannot sign in
// (this is exactly what a CI build without the env vars would produce), so
// refuse to start rather than fail quietly at the login screen.
if (!import.meta.env.DEV && !import.meta.env.VITE_FIREBASE_API_KEY) {
  throw new Error(
    'Firebase config missing from this build (VITE_FIREBASE_API_KEY is unset). ' +
      'Set the VITE_FIREBASE_* variables in the build environment.'
  )
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'demo-api-key',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'demo-project.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'demo-project',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'demo-project.appspot.com',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '000000000000',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:000000000000:web:0000000000000000000000',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || undefined
}

// Initialize Firebase
const app = initializeApp(firebaseConfig)

// Initialize services
export const auth = getAuth(app)
export const db = getFirestore(app)
export const functions = getFunctions(app)

// Connect to emulators in development
if (import.meta.env.DEV && import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true') {
  connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true })
  connectFirestoreEmulator(db, 'localhost', 8080)
  connectFunctionsEmulator(functions, 'localhost', 5001)
}

// Cloud Function wrappers
export const incrementUsage = httpsCallable<void, { success: boolean }>(functions, 'incrementUsage')

export const canProcessSong = httpsCallable<void, {
  canProcess: boolean
  songsProcessed: number
  songsRemaining: number
  isSubscribed: boolean
}>(functions, 'canProcessSong')

export const createCheckoutSession = httpsCallable<
  { successUrl?: string; cancelUrl?: string; plan?: 'monthly' | 'yearly' },
  { sessionId: string; url: string }
>(functions, 'createCheckoutSession')

export const createPortalSession = httpsCallable<
  { returnUrl?: string },
  { url: string }
>(functions, 'createPortalSession')

export const submitFeedback = httpsCallable<{ message: string }, { success: boolean }>(functions, 'submitFeedback')

export const recordMetric = httpsCallable<{ field: string; count: number }, { success: boolean }>(functions, 'recordMetric')

export default app
