import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import Stripe from 'stripe';
import { defineSecret, defineString } from 'firebase-functions/params';

admin.initializeApp();

const db = admin.firestore();

const stripeSecretKey = defineSecret('STRIPE_SECRET_KEY');
const stripeWebhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const stripePriceId = defineString('STRIPE_PRICE_ID');
// Optional: until it is set, yearly checkout is refused and monthly is untouched.
const stripeYearlyPriceId = defineString('STRIPE_YEARLY_PRICE_ID', { default: '' });

type Plan = 'monthly' | 'yearly';

// Initialize Stripe
const getStripe = () => {
  const stripeKey = stripeSecretKey.value();
  if (!stripeKey) {
    throw new Error('Stripe secret key not configured');
  }
  return new Stripe(stripeKey, { apiVersion: '2026-01-28.clover' });
};

// User document interface
interface UserDoc {
  email: string;
  createdAt: admin.firestore.Timestamp;
  songsProcessed: number;
  songsImported: number;
  songsReady: number;
  songsExported: number;
  lastActiveAt: admin.firestore.Timestamp;
  subscription: {
    status: 'none' | 'active' | 'canceled' | 'past_due';
    lifetime?: boolean;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    currentPeriodEnd: admin.firestore.Timestamp | null;
    /** Stripe keeps a subscription 'active' until the paid period actually
     *  ends, so status alone cannot tell a renewing plan from one the user
     *  has already cancelled. Without this the UI told cancelled users their
     *  plan "renews" on the very date it was going to stop. */
    cancelAtPeriodEnd?: boolean;
    /** Number of billable subscriptions on the Stripe customer. Anything above
     *  1 means the customer is being charged that many times per cycle. */
    billableCount?: number;
  };
}

// Free tier limit (fallback if Firestore config/app doc is missing)
const DEFAULT_FREE_SONGS_LIMIT = 2;

async function getFreeSongsLimit(): Promise<number> {
  try {
    const configSnap = await db.doc('config/app').get();
    const limit = configSnap.data()?.freeSongsLimit;
    return typeof limit === 'number' ? limit : DEFAULT_FREE_SONGS_LIMIT;
  } catch {
    return DEFAULT_FREE_SONGS_LIMIT;
  }
}

/**
 * Auth trigger: Create user document when a new user signs up
 */
export const createUser = functions.auth.user().onCreate(async (user) => {
  const userDoc: UserDoc = {
    email: user.email || '',
    createdAt: admin.firestore.Timestamp.now(),
    songsProcessed: 0,
    songsImported: 0,
    songsReady: 0,
    songsExported: 0,
    lastActiveAt: admin.firestore.Timestamp.now(),
    subscription: {
      status: 'none',
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false
    }
  };

  await db.collection('users').doc(user.uid).set(userDoc);
  console.log(`Created user document for ${user.uid}`);
});

/**
 * Callable function: Increment usage count after successful export
 */
export const incrementUsage = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const uid = context.auth.uid;
  const userRef = db.collection('users').doc(uid);

  await db.runTransaction(async (transaction) => {
    const userDoc = await transaction.get(userRef);

    if (!userDoc.exists) {
      throw new functions.https.HttpsError('not-found', 'User document not found');
    }

    const userData = userDoc.data() as UserDoc;
    const freeSongsLimit = await getFreeSongsLimit();

    // Check if user can process (has subscription or under free limit)
    const canProcess =
      userData.subscription.lifetime ||
      userData.subscription.status === 'active' ||
      userData.songsProcessed < freeSongsLimit;

    if (!canProcess) {
      throw new functions.https.HttpsError(
        'resource-exhausted',
        'Free tier limit reached. Please subscribe to continue.'
      );
    }

    transaction.update(userRef, {
      songsProcessed: admin.firestore.FieldValue.increment(1),
      songsExported: admin.firestore.FieldValue.increment(1),
      lastActiveAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  return { success: true };
});

/**
 * Callable function: Record a funnel metric (songsImported, songsReady)
 */
export const recordMetric = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const { field, count } = data as { field: string; count: number };

  // Whitelist allowed metric fields
  const allowed = ['songsImported', 'songsReady'];
  if (!allowed.includes(field)) {
    throw new functions.https.HttpsError('invalid-argument', `Invalid metric field: ${field}`);
  }

  if (typeof count !== 'number' || count < 1) {
    throw new functions.https.HttpsError('invalid-argument', 'Count must be a positive number');
  }

  const userRef = db.collection('users').doc(context.auth.uid);
  await userRef.update({
    [field]: admin.firestore.FieldValue.increment(count),
    lastActiveAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { success: true };
});

/**
 * Callable function: Check if user can process a song
 */
export const canProcessSong = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const uid = context.auth.uid;
  const userDoc = await db.collection('users').doc(uid).get();

  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User document not found');
  }

  const userData = userDoc.data() as UserDoc;
  const freeSongsLimit = await getFreeSongsLimit();

  const canProcess =
    userData.subscription.lifetime ||
    userData.subscription.status === 'active' ||
    userData.songsProcessed < freeSongsLimit;

  return {
    canProcess,
    songsProcessed: userData.songsProcessed,
    songsRemaining: (userData.subscription.lifetime || userData.subscription.status === 'active')
      ? -1 // unlimited
      : Math.max(0, freeSongsLimit - userData.songsProcessed),
    isSubscribed: userData.subscription.lifetime || userData.subscription.status === 'active'
  };
});

/**
 * Callable function: Create a Stripe Checkout session
 */
export const createCheckoutSession = functions.runWith({ secrets: [stripeSecretKey] }).https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const stripe = getStripe();
  const uid = context.auth.uid;
  const userDoc = await db.collection('users').doc(uid).get();

  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User document not found');
  }

  const userData = userDoc.data() as UserDoc;

  // Releases from before the yearly plan send no plan and mean monthly.
  const plan: Plan = data?.plan === 'yearly' ? 'yearly' : 'monthly';
  const priceId = plan === 'yearly' ? stripeYearlyPriceId.value() : stripePriceId.value();
  if (!priceId) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      plan === 'yearly' ? 'The yearly plan is not available yet.' : 'Stripe price not configured'
    );
  }

  // Get or create Stripe customer
  let customerId = userData.subscription.stripeCustomerId;

  // How many subscriptions the customer already has. Doubles as the
  // discriminator on the idempotency key below: two racing calls compute the
  // same value, while a genuine resubscribe later computes a different one and
  // is never mistaken for a replay.
  let existingCount = 0;

  if (customerId) {
    // Don't create a duplicate subscription. Re-subscribing while an old
    // subscription is still active or in dunning leaves multiple subscriptions
    // on the customer; the billing portal is the right place to fix payment.
    const existing = await stripe.subscriptions.list({
      customer: customerId,
      status: 'all',
      limit: 100
    });
    existingCount = existing.data.length;
    const blocking = existing.data.find((s) =>
      ['active', 'trialing', 'past_due', 'unpaid'].includes(s.status)
    );
    if (blocking) {
      throw new functions.https.HttpsError(
        'already-exists',
        'You already have a subscription. Use Manage Billing to update your payment method.'
      );
    }

    // The guard above can only fire once a subscription exists, so it cannot
    // stop two checkouts that both begin before either has produced one. That
    // is how one customer came to pay twice a month for three months: two
    // sessions completed two minutes apart, because the cleanse:// success URL
    // resolves to nothing and they reasonably assumed the first attempt failed.
    // Hand back the session already in flight rather than minting a second.
    const recent = await stripe.checkout.sessions.list({
      customer: customerId,
      limit: 10
    });
    const open = recent.data.filter((s) => s.status === 'open' && s.url);
    const sessionPlan = (s: Stripe.Checkout.Session): Plan =>
      s.metadata?.plan === 'yearly' ? 'yearly' : 'monthly';
    const inFlight = open.find((s) => sessionPlan(s) === plan);
    if (inFlight?.url) {
      console.log(`Reusing in-flight checkout session ${inFlight.id} for user ${uid}`);
      return { sessionId: inFlight.id, url: inFlight.url };
    }
    // They opened checkout for one plan and then picked the other. Close the
    // first so the two cannot both be paid, which is the double subscription
    // this whole block exists to prevent.
    for (const stale of open) {
      try {
        await stripe.checkout.sessions.expire(stale.id);
      } catch (err) {
        console.warn(`Could not expire checkout session ${stale.id} for user ${uid}`, err);
      }
    }
  }

  if (!customerId) {
    // Keyed on the uid so two racing calls cannot create two separate customers
    // for one person. That would put a subscription on each and defeat every
    // duplicate check here, since they all scope to a single customer.
    const customer = await stripe.customers.create(
      {
        email: userData.email,
        metadata: { firebaseUid: uid }
      },
      { idempotencyKey: `cleanse:customer:${uid}` }
    );
    customerId = customer.id;

    await db.collection('users').doc(uid).update({
      'subscription.stripeCustomerId': customerId
    });
  }

  // Create checkout session
  const session = await stripe.checkout.sessions.create(
    {
      customer: customerId,
      payment_method_types: ['card'],
      line_items: [
        {
          price: priceId,
          quantity: 1
        }
      ],
      mode: 'subscription',
      success_url: data.successUrl || 'cleanse://subscription-success',
      cancel_url: data.cancelUrl || 'cleanse://subscription-canceled',
      metadata: { firebaseUid: uid, plan }
    },
    // Catches the sub-second double-fire the in-flight lookup above can still
    // miss, since a session created milliseconds earlier may not be listed yet.
    // Stripe replays the original response for 24h against the same key.
    // The plan is part of the key: replaying a key with a different price is an
    // error in Stripe, not a replay. Monthly keeps the key it always had.
    {
      idempotencyKey:
        `cleanse:checkout:${uid}:${existingCount}` + (plan === 'yearly' ? ':yearly' : '')
    }
  );

  return { sessionId: session.id, url: session.url };
});

/**
 * Callable function: Create a Stripe Customer Portal session
 */
export const createPortalSession = functions.runWith({ secrets: [stripeSecretKey] }).https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const stripe = getStripe();
  const uid = context.auth.uid;
  const userDoc = await db.collection('users').doc(uid).get();

  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User document not found');
  }

  const userData = userDoc.data() as UserDoc;
  const customerId = userData.subscription.stripeCustomerId;

  if (!customerId) {
    throw new functions.https.HttpsError('failed-precondition', 'No Stripe customer found');
  }

  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: data.returnUrl || 'cleanse://settings'
  });

  return { url: session.url };
});

/**
 * HTTP endpoint: Stripe webhook handler
 */
export const stripeWebhook = functions.runWith({ secrets: [stripeSecretKey, stripeWebhookSecret] }).https.onRequest(async (req, res) => {
  const stripe = getStripe();
  const webhookSecret = stripeWebhookSecret.value();

  if (!webhookSecret) {
    console.error('Stripe webhook secret not configured');
    res.status(500).send('Webhook secret not configured');
    return;
  }

  const signature = req.headers['stripe-signature'] as string;

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(req.rawBody, signature, webhookSecret);
  } catch (err) {
    console.error('Webhook signature verification failed:', err);
    res.status(400).send(`Webhook Error: ${(err as Error).message}`);
    return;
  }

  // Handle the event
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const subscription = event.data.object as Stripe.Subscription;
      await reconcileSubscriptionStatus(stripe, subscription.customer as string);
      break;
    }

    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      console.log('Checkout completed:', session.id);
      // Subscription will be handled by customer.subscription.created
      break;
    }

    default:
      console.log(`Unhandled event type: ${event.type}`);
  }

  res.status(200).send('OK');
});

// Best-first ordering used to pick which subscription represents the customer
// when several exist (e.g. re-subscribed while an old one was in dunning).
const STATUS_PRIORITY: Stripe.Subscription.Status[] = [
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
  'incomplete',
  'canceled',
  'incomplete_expired'
];

async function reconcileSubscriptionStatus(stripe: Stripe, customerId: string) {
  // Find user by Stripe customer ID
  const usersSnapshot = await db.collection('users')
    .where('subscription.stripeCustomerId', '==', customerId)
    .limit(1)
    .get();

  if (usersSnapshot.empty) {
    console.error(`No user found for Stripe customer ${customerId}`);
    return;
  }

  const userDoc = usersSnapshot.docs[0];

  // Derive status from the customer's best current subscription instead of the
  // event payload — a deleted/past_due event for a stale duplicate subscription
  // must not clobber an active one.
  const subs = await stripe.subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 100
  });

  const best = subs.data
    .slice()
    .sort((a, b) => STATUS_PRIORITY.indexOf(a.status) - STATUS_PRIORITY.indexOf(b.status))[0];

  // Picking a single "best" subscription is right for deciding entitlement, but
  // it silently hides the case that matters most: a customer carrying more than
  // one billable subscription is charged once per subscription every cycle, and
  // Firestore would still look completely normal. The checkout guard added in
  // beaab16 only prevents NEW duplicates -- any created before it shipped are
  // still live and still billing. Shout about them.
  const billable = subs.data.filter((s) =>
    ['active', 'trialing', 'past_due', 'unpaid'].includes(s.status)
  );
  if (billable.length > 1) {
    console.error(
      `DUPLICATE SUBSCRIPTIONS: user ${userDoc.id} (customer ${customerId}) has ` +
      `${billable.length} billable subscriptions and is being charged ` +
      `${billable.length}x per cycle — ` +
      billable.map((s) => `${s.id}:${s.status}`).join(', ')
    );
  }

  const status = best ? mapStripeStatus(best.status) : 'canceled';
  const isCurrent = best && status !== 'canceled' && status !== 'none';

  // Get current_period_end from the first subscription item
  const currentPeriodEnd = best?.items?.data?.[0]?.current_period_end;

  // A subscription set to cancel at period end still reports status 'active'
  // right up until the period closes, so this flag is the only signal that the
  // user has cancelled. Clear it once the plan is no longer current, otherwise a
  // resubscribe would inherit a stale "cancels soon" from the previous plan.
  const cancelAtPeriodEnd = Boolean(isCurrent && best.cancel_at_period_end);

  await userDoc.ref.update({
    'subscription.status': status,
    'subscription.stripeSubscriptionId': isCurrent ? best.id : null,
    'subscription.currentPeriodEnd': isCurrent && currentPeriodEnd
      ? admin.firestore.Timestamp.fromMillis(currentPeriodEnd * 1000)
      : null,
    'subscription.cancelAtPeriodEnd': cancelAtPeriodEnd,
    // Persisted so affected customers can be found by querying Firestore
    // (> 1 means double-billed); logs age out after 30 days.
    'subscription.billableCount': billable.length
  });

  console.log(
    `Reconciled subscription for user ${userDoc.id}: ${status}` +
    `${best ? ` (${best.id})` : ''}${cancelAtPeriodEnd ? ' [cancels at period end]' : ''}`
  );
}

function mapStripeStatus(stripeStatus: Stripe.Subscription.Status): UserDoc['subscription']['status'] {
  switch (stripeStatus) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
      return 'past_due';
    case 'canceled':
    case 'unpaid':
    case 'incomplete':
    case 'incomplete_expired':
    case 'paused':
      return 'canceled';
    default:
      return 'none';
  }
}

/**
 * Callable function: Submit user feedback
 */
export const submitFeedback = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const message = data?.message;
  if (!message || typeof message !== 'string' || message.trim().length === 0) {
    throw new functions.https.HttpsError('invalid-argument', 'Message is required');
  }

  const uid = context.auth.uid;
  const email = context.auth.token.email || '';

  await db.collection('feedback').add({
    uid,
    email,
    message: message.trim(),
    createdAt: admin.firestore.Timestamp.now()
  });

  return { success: true };
});
