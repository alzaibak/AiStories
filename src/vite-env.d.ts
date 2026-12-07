/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Publishable Stripe key for the on-site donation form; never the secret key. */
  readonly VITE_STRIPE_PUBLISHABLE_KEY?: string;
}
