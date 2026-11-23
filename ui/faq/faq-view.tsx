import type { ReactNode, Ref } from 'react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../primitives/accordion'
import { cn } from '../utils/cn'

/** One question and its answer. `id` is stable: it is the accordion value and the anchor. */
export interface FaqItem {
	id: string
	question: string
	answer: ReactNode
}

/** A titled group of questions. */
export interface FaqSection {
	id: string
	title: string
	items: FaqItem[]
}

export interface FaqContentInput {
	/** Instance display name; the host resolves the config fallback chain. */
	displayName: string
	/** Support address from the instance config (`supportContact || contactEmail`). */
	supportContact?: string
	/** The instance's Nostr profile link, if it publishes one. */
	nostrUrl?: string
	/** The instance's source/issue tracker link, if it publishes one. */
	githubUrl?: string
}

export interface FaqViewProps extends FaqContentInput {
	/** Item ids that start expanded (deep links, tests). Defaults to none. */
	defaultOpen?: string[]
	className?: string
	ref?: Ref<HTMLDivElement>
}

const linkClass = 'underline underline-offset-4'

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
	return (
		<a className={linkClass} href={href} target="_blank" rel="noopener noreferrer">
			{children}
		</a>
	)
}

/**
 * The FAQ copy, as data. Every answer describes what this build does today:
 * Lightning checkout (QR, WebLN, NWC or the built-in Cashu wallet), Cashu-backed
 * auction bids, the optional seller V4V split, the encrypted delivery details and
 * the plain-text chat. Change the copy here when the behaviour changes.
 */
export function buildFaqSections({ displayName, supportContact, nostrUrl, githubUrl }: FaqContentInput): FaqSection[] {
	const isFlagship = ['plebeian market', 'plebeian.market'].includes(displayName.trim().toLowerCase())
	const intro = isFlagship
		? `${displayName} is a marketplace built on Nostr where people buy and sell things for Bitcoin.`
		: `${displayName} is a marketplace powered by Plebeian.Market, open-source marketplace software built on Nostr. People buy and sell things here for Bitcoin.`

	const p = 'mb-3 last:mb-0'

	return [
		{
			id: 'basics',
			title: 'The basics',
			items: [
				{
					id: 'what-is-this',
					question: `What is ${displayName}?`,
					answer: (
						<>
							<p className={p}>{intro}</p>
							<p className={p}>
								Listings, shops and orders are published as Nostr events to relays instead of being stored in a company database. Sellers
								own their listings and their customer relationships, and when you buy something you pay the seller directly over the Bitcoin
								Lightning Network — the marketplace never holds your payment.
							</p>
						</>
					),
				},
				{
					id: 'account',
					question: 'Do I need an account?',
					answer: (
						<>
							<p className={p}>
								No sign-up is needed to browse. To buy, sell, bid or send messages you sign in with a Nostr identity — there is no email
								address or password.
							</p>
							<p className={p}>You can sign in in three ways:</p>
							<ul className="mb-3 list-disc space-y-1 pl-5 last:mb-0">
								<li>
									<strong>Extension</strong> — a Nostr signer extension in your browser (NIP-07).
								</li>
								<li>
									<strong>N-Connect</strong> — a remote signer app, by scanning a QR code or pasting a bunker URL (NIP-46).
								</li>
								<li>
									<strong>Private key</strong> — paste an existing key, or generate a new one in the app.
								</li>
							</ul>
							<p className={p}>
								If you generate a new key, save it somewhere safe. It is your account, and nobody — including us — can recover it for you.
							</p>
						</>
					),
				},
				{
					id: 'key-safety',
					question: 'Can the site see my private key?',
					answer: (
						<>
							<p className={p}>
								Not if you sign in with an extension or N-Connect. Your signer keeps the key and only signs what you approve, so the key
								never reaches {displayName}.
							</p>
							<p className={p}>
								If you paste or generate a key in the <strong>Private key</strong> tab, it is kept in this browser so the app can sign for
								you. That is fine for a quick try, but keep a key you care about in a signer.
							</p>
						</>
					),
				},
			],
		},
		{
			id: 'buying',
			title: 'Buying',
			items: [
				{
					id: 'paying',
					question: 'How do I pay?',
					answer: (
						<>
							<p className={p}>
								Purchases are paid in Bitcoin over the Lightning Network. Prices are shown in sats; when a seller prices an item in a fiat
								currency, it is converted to sats for you.
							</p>
							<p className={p}>At checkout you get a Lightning invoice for each seller, which you can pay by:</p>
							<ul className="mb-3 list-disc space-y-1 pl-5 last:mb-0">
								<li>scanning the QR code with any Lightning wallet,</li>
								<li>a WebLN wallet in your browser,</li>
								<li>a connected Nostr Wallet Connect (NWC) wallet, or</li>
								<li>the built-in Cashu ecash wallet.</li>
							</ul>
							<p className={p}>Only Bitcoin is accepted — there are no card payments or bank transfers.</p>
						</>
					),
				},
				{
					id: 'currency',
					question: 'Can I see prices in my own currency?',
					answer: (
						<p className={p}>
							Yes. Prices are always in sats, with an approximate amount in another currency underneath. Once signed in, pick the currency
							you want under <strong>Currency</strong> in your account menu. You still pay in sats; the other amount is a guide only.
						</p>
					),
				},
				{
					id: 'cashu-wallet',
					question: 'What is the built-in Cashu wallet?',
					answer: (
						<>
							<p className={p}>
								Once signed in, open <strong>Wallet</strong> from your account menu. It holds Cashu ecash — Bitcoin-backed tokens issued by
								a Cashu mint. You can top it up from Lightning, withdraw back to Lightning, and send or receive ecash tokens.
							</p>
							<p className={p}>
								Ecash is held by the mint that issued it, so you are trusting that mint with your balance. Keep only amounts you are
								comfortable with.
							</p>
						</>
					),
				},
				{
					id: 'shipping',
					question: 'How do shipping and delivery work?',
					answer: (
						<>
							<p className={p}>
								Each seller sets their own shipping options and rates. You pick one at checkout and enter your delivery details. Those
								details are encrypted so that only the seller can read them.
							</p>
							<p className={p}>
								After you pay, the seller handles the order and shipping. You can follow your orders under{' '}
								<strong>Dashboard → Your Purchases</strong>.
							</p>
						</>
					),
				},
				{
					id: 'contact-seller',
					question: 'How do I contact a seller?',
					answer: (
						<>
							<p className={p}>
								Sign in and use <strong>Dashboard → Messages</strong> to chat with a seller about an order.
							</p>
							<p className={p}>
								Chat messages are published to Nostr relays and are not end-to-end encrypted, so do not put your address or other private
								details in them — enter those in the checkout form instead.
							</p>
						</>
					),
				},
				{
					id: 'auctions',
					question: 'How do auctions work?',
					answer: (
						<>
							<p className={p}>
								Sellers can run timed auctions where the highest bid wins. Every bid is backed by real money: when you bid, that amount of
								Cashu ecash from your built-in wallet is locked for the auction, so you need a funded wallet before you bid.
							</p>
							<p className={p}>
								If you do not win, your locked ecash comes back to you through a refund that is set up when you place the bid. That refund
								unlocks once the lock period ends.
							</p>
						</>
					),
				},
			],
		},
		{
			id: 'selling',
			title: 'Selling',
			items: [
				{
					id: 'become-seller',
					question: 'How do I start selling?',
					answer: (
						<>
							<p className={p}>Anyone with a Nostr identity can sell. After signing in, open the Dashboard and:</p>
							<ol className="mb-3 list-decimal space-y-1 pl-5 last:mb-0">
								<li>
									add a Lightning address under <strong>Receiving Payments</strong> so buyers can pay you,
								</li>
								<li>
									set up your rates under <strong>Shipping Options</strong>,
								</li>
								<li>create your first product.</li>
							</ol>
							<p className={p}>Your shop is your Nostr profile: your products appear on your profile page for buyers to browse.</p>
						</>
					),
				},
				{
					id: 'fees',
					question: 'Are there any fees?',
					answer: (
						<>
							<p className={p}>
								{displayName} does not add a fee to your purchase: buyers pay the listed price plus shipping. Your Lightning wallet may
								charge a small network fee.
							</p>
							<p className={p}>
								Sellers can choose to share a percentage of their sales — “Value for Value” (V4V) — to support the marketplace and other
								people they pick. The seller sets the amount under <strong>Dashboard → Circular Economy</strong>, and it is paid out of the
								seller’s share, not added to the buyer’s total.
							</p>
						</>
					),
				},
				{
					id: 'v4v',
					question: 'What is V4V?',
					answer: (
						<>
							<p className={p}>
								Value for Value. It lets sellers give a share of each sale to the people and projects that keep the marketplace going, such
								as the platform and anyone else they pick.
							</p>
							<p className={p}>
								You choose the total share and who receives it under <strong>Dashboard → Circular Economy</strong>, and you set it up before
								your first product goes live. It can be anything from 0% upwards, and you can change it at any time. The share comes out of
								the seller’s side of the sale, so the buyer pays the same price.
							</p>
						</>
					),
				},
			],
		},
		{
			id: 'privacy-support',
			title: 'Privacy and support',
			items: [
				{
					id: 'privacy',
					question: 'What about privacy?',
					answer: (
						<>
							<p className={p}>
								Listings, profiles and auction bids are public Nostr events that anyone can read. Your delivery details are encrypted to the
								seller. Payments go from your wallet straight to the seller’s.
							</p>
							<p className={p}>
								There is no email sign-up and no card details are collected. The operator of this marketplace may switch on basic page-view
								statistics, which record only the page address — never who you are, what you search for or what you buy.
							</p>
						</>
					),
				},
				{
					id: 'self-hosting',
					question: 'Can I run my own marketplace?',
					answer: (
						<p className={p}>
							Yes. Plebeian.Market is free and open-source software (GPL-3.0). Anyone can run their own instance with its own name, look and
							relays
							{githubUrl ? (
								<>
									{' '}
									— the source code and setup guide are on <ExternalLink href={githubUrl}>GitHub</ExternalLink>.
								</>
							) : (
								'.'
							)}
						</p>
					),
				},
				{
					id: 'support',
					question: 'Where can I get help?',
					answer: (
						<>
							{supportContact ? (
								<p className={p}>
									Email{' '}
									<a className={linkClass} href={`mailto:${supportContact}`}>
										{supportContact}
									</a>{' '}
									— the same address as the Support link in the footer.
								</p>
							) : (
								<p className={p}>Reach out to the people who run {displayName} through the links at the bottom of the page.</p>
							)}
							{(nostrUrl || githubUrl) && (
								<p className={p}>
									You can also find us {nostrUrl && <ExternalLink href={nostrUrl}>on Nostr</ExternalLink>}
									{nostrUrl && githubUrl && ' and '}
									{githubUrl && <ExternalLink href={githubUrl}>on GitHub</ExternalLink>}.
								</p>
							)}
							<p className={p}>For a problem with an order, message the seller first — they are the one who can fix it.</p>
						</>
					),
				},
			],
		},
	]
}

/**
 * The `/faqs` page body: a title block and one accordion per topic.
 *
 * Feature view, props-only: the host resolves the instance identity and the
 * support links from config; the copy is built by {@link buildFaqSections}.
 */
export function FaqView({ displayName, supportContact, nostrUrl, githubUrl, defaultOpen, className, ref }: FaqViewProps) {
	const sections = buildFaqSections({ displayName, supportContact, nostrUrl, githubUrl })

	return (
		<div ref={ref} data-slot="faq-view" data-testid="faq-page" className={cn('w-full px-4 py-8 lg:py-12', className)}>
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-10">
				<header className="flex flex-col gap-3">
					<h1 className="font-header text-[2rem] leading-tight sm:text-[2.6rem]">Frequently asked questions</h1>
					<p className="text-text-mid">
						New to {displayName}? Here are quick answers about signing in, paying with Bitcoin and selling your own goods.
					</p>
				</header>

				{sections.map((section) => (
					<section key={section.id} aria-labelledby={`faq-${section.id}`} className="flex flex-col gap-3">
						<h2 id={`faq-${section.id}`} className="font-header text-2xl">
							{section.title}
						</h2>
						<Accordion type="multiple" defaultValue={defaultOpen} className="rounded-lg border bg-card px-4 shadow-xs">
							{section.items.map((item) => (
								<AccordionItem key={item.id} value={item.id} id={item.id} data-testid={`faq-item-${item.id}`}>
									<AccordionTrigger className="text-base">{item.question}</AccordionTrigger>
									<AccordionContent className="text-sm leading-relaxed text-text-mid">{item.answer}</AccordionContent>
								</AccordionItem>
							))}
						</Accordion>
					</section>
				))}
			</div>
		</div>
	)
}
