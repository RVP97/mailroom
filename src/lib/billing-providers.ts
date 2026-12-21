export const BILLING_PROVIDERS = ["stripe", "polar", "lemonsqueezy"] as const;
export type BillingProvider = (typeof BILLING_PROVIDERS)[number];

export const BILLING_PROVIDER_LABELS: Record<BillingProvider, string> = {
	stripe: "Stripe",
	polar: "Polar",
	lemonsqueezy: "Lemon Squeezy",
};

/** The events to turn on for the webhook, in the provider's own names. */
export const BILLING_PROVIDER_EVENTS: Record<BillingProvider, string[]> = {
	stripe: [
		"checkout.session.completed",
		"customer.created",
		"customer.updated",
		"customer.subscription.created",
		"customer.subscription.updated",
		"customer.subscription.deleted",
		"customer.subscription.trial_will_end",
		"invoice.payment_succeeded",
		"invoice.payment_failed",
	],
	polar: [
		"order.paid",
		"subscription.active",
		"subscription.updated",
		"subscription.canceled",
		"subscription.revoked",
	],
	lemonsqueezy: [
		"order_created",
		"subscription_created",
		"subscription_updated",
		"subscription_cancelled",
		"subscription_expired",
		"subscription_payment_success",
		"subscription_payment_failed",
	],
};
