import * as Sentry from '@sentry/react'
import { createContext, useContext, useEffect, useState, useCallback, useRef, ReactNode } from 'react'
import {
  User,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut as firebaseSignOut,
  sendPasswordResetEmail
} from 'firebase/auth'
import { doc, onSnapshot } from 'firebase/firestore'
import { auth, db, incrementUsage, canProcessSong, createCheckoutSession, createPortalSession, recordMetric } from '../lib/firebase'
import {
  logLogin,
  logSignUp,
  logSignOut,
  track,
  setAnalyticsUser,
  setAnalyticsUserProperties,
  type PortalReason
} from '../lib/analytics'
import type { UserData, UsageInfo, UserSubscription } from '../types'
import { FREE_SONGS_LIMIT, PRO_PRICE_LABEL, PRO_YEARLY_PRICE_LABEL } from '../types'
import type { ProPlan } from '../types'

interface AuthContextType {
  // Auth state
  user: User | null
  userData: UserData | null
  isLoading: boolean
  error: string | null

  // Auth methods
  signIn: (email: string, password: string) => Promise<void>
  signUp: (email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
  resetPassword: (email: string) => Promise<void>
  clearError: () => void

  // Usage/subscription methods
  checkCanProcess: () => Promise<UsageInfo>
  recordUsage: () => Promise<void>
  recordSongsImported: (count: number) => Promise<void>
  recordSongsReady: () => Promise<void>
  openCheckout: (plan?: ProPlan) => Promise<void>
  openCustomerPortal: (reason?: PortalReason) => Promise<void>

  // Computed values
  isAuthenticated: boolean
  isSubscribed: boolean
  songsRemaining: number
  freeSongsLimit: number
  proPriceLabel: string
  proYearlyPriceLabel: string
}

const AuthContext = createContext<AuthContextType | null>(null)

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}

/** The `auth/xxx` code from a Firebase error, or 'unknown'. Low-cardinality,
 *  safe as an analytics dimension. */
function authErrorCode(err: unknown): string {
  const message = err instanceof Error ? err.message : ''
  return message.match(/auth\/([a-z-]+)/)?.[1] ?? 'unknown'
}

/** The plan label sent to analytics as a user property. */
function planOf(sub: UserSubscription): string {
  if (sub.lifetime) return 'lifetime'
  if (sub.status === 'active') return sub.cancelAtPeriodEnd ? 'pro_canceling' : 'pro'
  if (sub.status === 'past_due') return 'past_due'
  if (sub.status === 'canceled') return 'canceled'
  return 'free'
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Fire GA4's `purchase` exactly once per subscription, when Firestore first
 *  reports it active. The webhook is the source of truth, so this is the only
 *  place the app learns that checkout actually succeeded. */
function trackPurchaseOnce(sub: UserSubscription): void {
  const subId = sub.stripeSubscriptionId
  if (!subId) return
  const key = `ga_purchase_${subId}`
  try {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, '1')
  } catch {
    /* if storage is unavailable, better one duplicate than none */
  }
  // No interval field yet; a period ending more than 200 days out is yearly.
  const yearly = !!sub.currentPeriodEnd && sub.currentPeriodEnd - Date.now() > 200 * DAY_MS
  const price = yearly ? 99 : 9.99
  track('purchase', {
    value: price,
    currency: 'USD',
    transaction_id: subId,
    items: [{ item_name: 'Cleanse Pro', item_variant: yearly ? 'yearly' : 'monthly', price, quantity: 1 }]
  })
}

function friendlyAuthError(err: unknown): string {
  const message = err instanceof Error ? err.message : ''
  const match = message.match(/auth\/([a-z-]+)/)
  const code = match?.[1]
  switch (code) {
    case 'invalid-credential':
    case 'wrong-password':
    case 'user-not-found':
      return 'Invalid email or password'
    case 'invalid-email':
      return 'Please enter a valid email address'
    case 'email-already-in-use':
      return 'An account with this email already exists'
    case 'weak-password':
      return 'Password must be at least 6 characters'
    case 'too-many-requests':
      return 'Too many attempts. Please try again later'
    case 'network-request-failed':
      return 'Network error. Please check your connection'
    case 'user-disabled':
      return 'This account has been disabled'
    default:
      return message || 'Something went wrong. Please try again'
  }
}

interface AuthProviderProps {
  children: ReactNode
}

export function AuthProvider({ children }: AuthProviderProps): React.JSX.Element {
  const [user, setUser] = useState<User | null>(null)
  const [userData, setUserData] = useState<UserData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [freeSongsLimit, setFreeSongsLimit] = useState(FREE_SONGS_LIMIT)
  const [proPriceLabel, setProPriceLabel] = useState(PRO_PRICE_LABEL)
  const [proYearlyPriceLabel, setProYearlyPriceLabel] = useState(PRO_YEARLY_PRICE_LABEL)
  // Subscription status from the previous Firestore snapshot for this user,
  // so a flip to 'active' can be told apart from simply loading an active user.
  const prevSubStatusRef = useRef<string | null>(null)

  // Listen to auth state changes
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser)
      prevSubStatusRef.current = null
      if (firebaseUser) {
        const sentryUser = { id: firebaseUser.uid, email: firebaseUser.email ?? undefined }
        Sentry.setUser(sentryUser)
        window.electronAPI.setSentryUser(sentryUser)
        setAnalyticsUser(firebaseUser.uid)
      } else {
        Sentry.setUser(null)
        window.electronAPI.setSentryUser(null)
        setAnalyticsUser(null)
        setAnalyticsUserProperties({ plan: null, songs_processed: null })
        setUserData(null)
        setIsLoading(false)
      }
    })

    return unsubscribe
  }, [])

  // Listen to app config for remote-controlled settings
  useEffect(() => {
    const configRef = doc(db, 'config', 'app')
    const unsubscribe = onSnapshot(
      configRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data()
          if (typeof data.freeSongsLimit === 'number') {
            setFreeSongsLimit(data.freeSongsLimit)
          }
          if (typeof data.proPriceLabel === 'string' && data.proPriceLabel) {
            setProPriceLabel(data.proPriceLabel)
          }
          if (typeof data.proYearlyPriceLabel === 'string' && data.proYearlyPriceLabel) {
            setProYearlyPriceLabel(data.proYearlyPriceLabel)
          }
        }
      },
      (err) => {
        console.error('Error fetching app config:', err)
      }
    )
    return unsubscribe
  }, [])

  // Listen to user document changes when authenticated
  useEffect(() => {
    if (!user) return

    const userDocRef = doc(db, 'users', user.uid)
    const unsubscribe = onSnapshot(
      userDocRef,
      (docSnapshot) => {
        if (docSnapshot.exists()) {
          const data = docSnapshot.data()
          const subscription: UserSubscription = {
            status: data.subscription?.status || 'none',
            lifetime: data.subscription?.lifetime || false,
            stripeCustomerId: data.subscription?.stripeCustomerId || null,
            stripeSubscriptionId: data.subscription?.stripeSubscriptionId || null,
            currentPeriodEnd: data.subscription?.currentPeriodEnd?.toMillis?.() || null,
            cancelAtPeriodEnd: data.subscription?.cancelAtPeriodEnd || false
          }
          setUserData({
            email: data.email,
            createdAt: data.createdAt?.toMillis?.() || Date.now(),
            songsProcessed: data.songsProcessed || 0,
            subscription
          })
          setAnalyticsUserProperties({
            plan: planOf(subscription),
            songs_processed: data.songsProcessed || 0
          })
          const prev = prevSubStatusRef.current
          if (prev !== null && prev !== 'active' && subscription.status === 'active') {
            trackPurchaseOnce(subscription)
          }
          prevSubStatusRef.current = subscription.status
        }
        setIsLoading(false)
      },
      (err) => {
        console.error('Error fetching user data:', err)
        setIsLoading(false)
      }
    )

    return unsubscribe
  }, [user])

  // Sign in with email/password
  const signIn = useCallback(async (email: string, password: string) => {
    setError(null)
    setIsLoading(true)
    try {
      await signInWithEmailAndPassword(auth, email, password)
      logLogin()
    } catch (err) {
      track('auth_failed', { action: 'login', code: authErrorCode(err) })
      setError(friendlyAuthError(err))
      throw err
    } finally {
      setIsLoading(false)
    }
  }, [])

  // Sign up with email/password
  const signUp = useCallback(async (email: string, password: string) => {
    setError(null)
    setIsLoading(true)
    try {
      await createUserWithEmailAndPassword(auth, email, password)
      logSignUp()
      // User document will be created by Cloud Function trigger
    } catch (err) {
      track('auth_failed', { action: 'sign_up', code: authErrorCode(err) })
      setError(friendlyAuthError(err))
      throw err
    } finally {
      setIsLoading(false)
    }
  }, [])

  // Sign out
  const signOut = useCallback(async () => {
    setError(null)
    try {
      await firebaseSignOut(auth)
      logSignOut()
      setUserData(null)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign out failed'
      setError(message)
      throw err
    }
  }, [])

  // Reset password
  const resetPassword = useCallback(async (email: string) => {
    setError(null)
    try {
      await sendPasswordResetEmail(auth, email)
      track('password_reset_requested')
    } catch (err) {
      track('auth_failed', { action: 'reset_password', code: authErrorCode(err) })
      setError(friendlyAuthError(err))
      throw err
    }
  }, [])

  // Clear error
  const clearError = useCallback(() => {
    setError(null)
  }, [])

  // Check if user can process a song
  const checkCanProcess = useCallback(async (): Promise<UsageInfo> => {
    if (!user) {
      return { canProcess: false, songsProcessed: 0, songsRemaining: 0, isSubscribed: false }
    }

    try {
      const result = await canProcessSong()
      return result.data
    } catch (err) {
      console.error('Error checking usage:', err)
      // Fallback to local data
      if (userData) {
        const isSubscribed = userData.subscription.lifetime || userData.subscription.status === 'active'
        const canProcess = isSubscribed || userData.songsProcessed < freeSongsLimit
        return {
          canProcess,
          songsProcessed: userData.songsProcessed,
          songsRemaining: isSubscribed ? -1 : Math.max(0, freeSongsLimit - userData.songsProcessed),
          isSubscribed
        }
      }
      return { canProcess: false, songsProcessed: 0, songsRemaining: 0, isSubscribed: false }
    }
  }, [user, userData, freeSongsLimit])

  // Record usage after successful export
  const recordUsage = useCallback(async () => {
    if (!user) return

    try {
      await incrementUsage()
    } catch (err) {
      console.error('Error recording usage:', err)
      // Don't throw - the export succeeded, we just failed to record it
    }
  }, [user])

  // Record songs imported to queue
  const recordSongsImported = useCallback(async (count: number) => {
    if (!user) return
    try {
      await recordMetric({ field: 'songsImported', count })
    } catch (err) {
      console.error('Error recording songsImported:', err)
    }
  }, [user])

  // Record song reaching ready state
  const recordSongsReady = useCallback(async () => {
    if (!user) return
    try {
      await recordMetric({ field: 'songsReady', count: 1 })
    } catch (err) {
      console.error('Error recording songsReady:', err)
    }
  }, [user])

  // Open Stripe Checkout
  const openCheckout = useCallback(async (plan: ProPlan = 'monthly') => {
    if (!user) return

    try {
      const result = await createCheckoutSession({ plan })
      const subscribed = userData?.subscription.lifetime || userData?.subscription.status === 'active'
      track('checkout_initiated', {
        plan,
        songs_remaining: subscribed ? -1 : Math.max(0, freeSongsLimit - (userData?.songsProcessed || 0))
      })
      if (result.data.url) {
        // Open in system browser
        window.electronAPI?.openExternal?.(result.data.url) ||
          window.open(result.data.url, '_blank')
      }
    } catch (err) {
      Sentry.captureException(err)
      const message = err instanceof Error ? err.message : 'Failed to open checkout'
      setError(message)
      throw err
    }
  }, [user, userData, freeSongsLimit])

  // Open Stripe Customer Portal
  const openCustomerPortal = useCallback(async (reason: PortalReason = 'manage') => {
    if (!user) return

    try {
      const result = await createPortalSession({})
      track('portal_opened', { reason })
      if (result.data.url) {
        window.electronAPI?.openExternal?.(result.data.url) ||
          window.open(result.data.url, '_blank')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to open portal'
      setError(message)
      throw err
    }
  }, [user])

  // Computed values
  const isAuthenticated = !!user
  const isSubscribed = userData?.subscription.lifetime || userData?.subscription.status === 'active'
  const songsRemaining = isSubscribed ? -1 : Math.max(0, freeSongsLimit - (userData?.songsProcessed || 0))

  const value: AuthContextType = {
    user,
    userData,
    isLoading,
    error,
    signIn,
    signUp,
    signOut,
    resetPassword,
    clearError,
    checkCanProcess,
    recordUsage,
    recordSongsImported,
    recordSongsReady,
    openCheckout,
    openCustomerPortal,
    isAuthenticated,
    isSubscribed,
    songsRemaining,
    freeSongsLimit,
    proPriceLabel,
    proYearlyPriceLabel
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
