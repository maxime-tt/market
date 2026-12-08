import { Button } from '@ui/wrappers/button'
import { CopyButton } from '@ui/shared/copy-button'
import { Checkbox } from '@ui/primitives/checkbox'
import { Input } from '@ui/primitives/input'
import { Label } from '@ui/primitives/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/primitives/select'
import { Textarea } from '@ui/primitives/textarea'
import { CURRENCIES } from '@sdk/config/constants'
import { submitAppSettings } from '@platform/web/app-settings/appSettingsSubmit'
import { AppSettingsSchema } from '@sdk/config/schemas/app'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { useEffect, useState } from 'react'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { getArenaParamsHeldVersion } from '@sdk/config/app-config'
import { fetchMintKeysets } from '@sdk/commerce/auctions/validation'
import type { ChainMintResolution } from '@sdk/commerce/payments/chainMint'
import { resolveChainMintFrom } from '@sdk/commerce/payments/chainMint'
import { getReadContext } from '@platform/web/readContext'
import { webArenaRelays } from '@platform/web/auctions/relay/arenaRelays'
import { createWebArenaParamsReadings } from '@platform/web/auctions/relay/arenaParamsRead'
import { pageOrigin } from '@platform/web/chainMint'
import { createHandlerInfoEventData } from '@platform/web/nip89'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { useForm, useStore } from '@tanstack/react-form'
import { createFileRoute } from '@tanstack/react-router'
import { nip19 } from 'nostr-tools'
import { toast } from 'sonner'
import { UserCardHost } from '@platform/web/profiles/userCardHosts'
import { AppearanceSettings } from '@ui/admin-theme/appearance-control'
import { useAdminAppearance } from '@platform/web/admin-theme/useAdminAppearance'

export const Route = createFileRoute('/_admin-layout/admin/app-miscelleneous')({
	component: AppMiscelleneousComponent,
})

function parseList(value: string): string[] | undefined {
	const items = value
		.split(/[\n,]/)
		.map((item) => item.trim())
		.filter(Boolean)

	return items.length > 0 ? items : undefined
}

function createSocialLinks(value: { twitterUrl: string; newsletterUrl: string; telegramUrl: string; githubUrl: string; nostrUrl: string }) {
	const socialLinks = {
		twitter: value.twitterUrl || undefined,
		newsletter: value.newsletterUrl || undefined,
		telegram: value.telegramUrl || undefined,
		github: value.githubUrl || undefined,
		nostr: value.nostrUrl || undefined,
	}

	return Object.values(socialLinks).some(Boolean) ? socialLinks : undefined
}

/** Surfaces a failed clipboard write from the shared copy control. */
function handleCopyError(error: unknown) {
	console.error('Failed to copy to clipboard:', error)
	toast.error('Failed to copy to clipboard')
}

function AppMiscelleneousComponent() {
	useDashboardTitle('App Settings')
	const { data: config } = useConfigQuery()
	const { amIOwner, isLoading: isRoleLoading } = useUserRole(config?.appPublicKey)

	const queryClient = useQueryClient()
	const canManageSettings = amIOwner

	const appSettings = config?.appSettings

	const form = useForm({
		defaultValues: {
			name: appSettings?.name ?? '',
			displayName: appSettings?.displayName ?? '',
			picture: appSettings?.picture ?? '',
			banner: appSettings?.banner ?? '',
			handlerId: config?.handlerId ?? '',
			siteUrl: appSettings?.siteUrl ?? config?.siteUrl ?? '',
			publicRelays: (appSettings?.publicRelays ?? config?.publicRelays ?? []).join('\n'),
			trustedMints: (appSettings?.trustedMints ?? config?.trustedMints ?? []).join('\n'),
			bugRelay: appSettings?.bugRelay ?? config?.bugRelay ?? '',
			termsUrl: appSettings?.termsUrl ?? config?.termsUrl ?? '',
			twitterUrl: appSettings?.socialLinks?.twitter ?? config?.socialLinks?.twitter ?? '',
			newsletterUrl: appSettings?.socialLinks?.newsletter ?? config?.socialLinks?.newsletter ?? '',
			telegramUrl: appSettings?.socialLinks?.telegram ?? config?.socialLinks?.telegram ?? '',
			githubUrl: appSettings?.socialLinks?.github ?? config?.socialLinks?.github ?? '',
			nostrUrl: appSettings?.socialLinks?.nostr ?? config?.socialLinks?.nostr ?? '',
			supportContact: appSettings?.supportContact ?? config?.supportContact ?? '',
			contactEmail: appSettings?.contactEmail ?? '',
			defaultCurrency: appSettings?.defaultCurrency ?? CURRENCIES[0],
			allowRegister: appSettings?.allowRegister ?? true,
			blossom_server: appSettings?.blossom_server ?? '',
			nip96_server: appSettings?.nip96_server ?? '',
			showNostrLink: appSettings?.showNostrLink ?? false,
		},
		validators: {
			onSubmit: ({ value }) => {
				const toValidate = {
					...value,
					ownerPk: appSettings?.ownerPk ?? '',
					publicRelays: parseList(value.publicRelays),
					trustedMints: parseList(value.trustedMints),
					socialLinks: createSocialLinks(value),
					// Strip empty optional URL fields so Zod doesn't fail on ""
					picture: value.picture || undefined,
					banner: value.banner || undefined,
					siteUrl: value.siteUrl || undefined,
					bugRelay: value.bugRelay || undefined,
					termsUrl: value.termsUrl || undefined,
					blossom_server: value.blossom_server || undefined,
					nip96_server: value.nip96_server || undefined,
					contactEmail: value.contactEmail || undefined,
					supportContact: value.supportContact || undefined,
				}
				const result = AppSettingsSchema.safeParse(toValidate)
				if (!result.success) {
					return result.error.issues.reduce<Record<string, string>>((acc, curr) => {
						const path = curr.path.join('.')
						acc[path] = curr.message
						return acc
					}, {})
				}
				return undefined
			},
		},
		onSubmit: async ({ value }) => {
			if (!config?.appSettings || !config?.appRelay || !config?.appPublicKey) {
				toast.error('Configuration not loaded')
				return
			}

			try {
				const { twitterUrl, newsletterUrl, telegramUrl, githubUrl, nostrUrl, publicRelays, trustedMints, ...settingsValue } = value
				const updatedSettings = {
					...settingsValue,
					// The kind-31990 d tag must stay the one boot discovery can
					// derive from the environment — publishing under a d tag that
					// `resolveHandlerIdChain` cannot produce would drop the event
					// out of the `#d` query chain (settings revert to the legacy
					// event, or `needsSetup` flips back to true).
					handlerId: config.handlerId,
					ownerPk: config.appSettings.ownerPk,
					// Set on the Relays page (ADR-0035); this form must not drop it.
					relaySelection: config.appSettings.relaySelection,
					// Added in the Workshop (ADR-0060); this form must not drop them either.
					plugins: config.appSettings.plugins,
					// Set on Pages (ADR-0061): which built-in pages are in the top menu.
					menuBuiltIns: config.appSettings.menuBuiltIns,
					publicRelays: parseList(publicRelays),
					trustedMints: parseList(trustedMints),
					socialLinks: createSocialLinks({ twitterUrl, newsletterUrl, telegramUrl, githubUrl, nostrUrl }),
					// Strip empty strings to undefined for optional URL fields
					siteUrl: value.siteUrl || undefined,
					bugRelay: value.bugRelay || undefined,
					termsUrl: value.termsUrl || undefined,
					blossom_server: value.blossom_server || undefined,
					nip96_server: value.nip96_server || undefined,
					contactEmail: value.contactEmail || undefined,
					supportContact: value.supportContact || undefined,
				}

				const handlerId = config.handlerId
				let handlerEvent = createHandlerInfoEventData(
					config.appSettings.ownerPk,
					updatedSettings,
					config.appRelay,
					handlerId,
					value.siteUrl,
				)
				await submitAppSettings(await signNostrEvent(handlerEvent))

				// Wait a bit for the event to be processed
				await new Promise((resolve) => setTimeout(resolve, 1000))

				await queryClient.invalidateQueries({ queryKey: configKeys.all })
				await queryClient.refetchQueries({ queryKey: configKeys.all })

				toast.success('Settings updated successfully!')
			} catch (error) {
				console.error('Failed to update settings:', error)
				if (error instanceof Error) {
					toast.error(error.message)
				} else {
					toast.error('Failed to update settings')
				}
			}
		},
	})

	const formErrorMap = useStore(form.store, (state) => state.errorMap)

	if (isRoleLoading) {
		return (
			<div className="p-4 lg:p-6">
				<div className="animate-pulse">Loading...</div>
			</div>
		)
	}

	if (!canManageSettings) {
		return (
			<div className="p-4 lg:p-6">
				<div className="text-muted-foreground">You don't have permission to manage these settings.</div>
			</div>
		)
	}

	return (
		<div>
			<div className="hidden top-0 z-10 sticky lg:flex justify-between items-center bg-white px-4 lg:px-6 py-4 border-b">
				<h1 className="font-bold text-2xl">App Settings</h1>
				<form.Subscribe
					selector={(state) => [state.canSubmit, state.isSubmitting]}
					children={([canSubmit, isSubmitting]) => (
						<Button type="button" disabled={isSubmitting || !canSubmit} onClick={() => form.handleSubmit()}>
							{isSubmitting ? 'Saving...' : 'Save Settings'}
						</Button>
					)}
				/>
			</div>

			<form
				onSubmit={(e) => {
					e.preventDefault()
					e.stopPropagation()
					form.handleSubmit()
				}}
				className="space-y-6 p-4 lg:p-6"
			>
				{/* Identity Section */}
				<div className="space-y-4 p-4 border rounded-lg">
					<h3 className="font-semibold text-lg">Identity</h3>

					<OwnerField ownerPk={appSettings?.ownerPk} />

					<form.Field
						name="name"
						validators={{
							onChange: (field) => {
								if (!field.value) return 'Instance name is required'
								return undefined
							},
						}}
					>
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									<span className="after:ml-0.5 after:text-red-500 after:content-['*']">Instance name</span>
								</Label>
								<Input
									id={field.name}
									required
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="Instance name"
								/>
								{field.state.meta.errors?.length > 0 && field.state.meta.isTouched && (
									<div className="mt-1 text-red-500 text-sm">{field.state.meta.errors.join(', ')}</div>
								)}
							</div>
						)}
					</form.Field>

					<form.Field
						name="displayName"
						validators={{
							onChange: (field) => {
								if (!field.value) return 'Display name is required'
								return undefined
							},
						}}
					>
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									<span className="after:ml-0.5 after:text-red-500 after:content-['*']">Display name</span>
								</Label>
								<Input
									id={field.name}
									required
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="Display name"
								/>
								{field.state.meta.errors?.length > 0 && field.state.meta.isTouched && (
									<div className="mt-1 text-red-500 text-sm">{field.state.meta.errors.join(', ')}</div>
								)}
							</div>
						)}
					</form.Field>

					<form.Field
						name="contactEmail"
						validators={{
							onChange: (field) => {
								if (field.value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(field.value)) {
									return 'Please enter a valid email address'
								}
								return undefined
							},
						}}
					>
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Contact email
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="Contact email"
									type="email"
								/>
								{field.state.meta.errors?.length > 0 && field.state.meta.isTouched && (
									<div className="mt-1 text-red-500 text-sm">{field.state.meta.errors.join(', ')}</div>
								)}
							</div>
						)}
					</form.Field>
				</div>

				{/* Branding Section */}
				<div className="space-y-4 p-4 border rounded-lg">
					<h3 className="font-semibold text-lg">Branding</h3>

					<form.Field
						name="picture"
						validators={{
							onChange: (field) => {
								if (!field.value) return 'Logo URL is required'
								try {
									new URL(field.value)
								} catch {
									return 'Please enter a valid URL'
								}
								return undefined
							},
						}}
					>
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									<span className="after:ml-0.5 after:text-red-500 after:content-['*']">Logo URL</span>
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="https://example.com/logo.png"
								/>
								{field.state.meta.errors?.length > 0 && field.state.meta.isTouched && (
									<div className="mt-1 text-red-500 text-sm">{field.state.meta.errors.join(', ')}</div>
								)}
								{field.state.value && !field.state.meta.errors?.length && (
									<div className="flex justify-center mt-2">
										<img
											className="max-w-28 max-h-28 object-contain"
											src={field.state.value}
											alt="Logo preview"
											onError={(e) => {
												if (e.target instanceof HTMLImageElement) {
													e.target.style.display = 'none'
												}
											}}
											onLoad={(e) => {
												if (e.target instanceof HTMLImageElement) {
													e.target.style.display = ''
												}
											}}
										/>
									</div>
								)}
							</div>
						)}
					</form.Field>

					<form.Field
						name="banner"
						validators={{
							onChange: (field) => {
								if (!field.value) return 'Banner URL is required'
								try {
									new URL(field.value)
								} catch {
									return 'Please enter a valid URL'
								}
								return undefined
							},
						}}
					>
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									<span className="after:ml-0.5 after:text-red-500 after:content-['*']">Banner URL</span>
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="https://example.com/banner.png"
								/>
								{field.state.meta.errors?.length > 0 && field.state.meta.isTouched && (
									<div className="mt-1 text-red-500 text-sm">{field.state.meta.errors.join(', ')}</div>
								)}
								{field.state.value && !field.state.meta.errors?.length && (
									<div className="mt-2">
										<img
											className="rounded w-full max-h-32 object-cover"
											src={field.state.value}
											alt="Banner preview"
											onError={(e) => {
												if (e.target instanceof HTMLImageElement) {
													e.target.style.display = 'none'
												}
											}}
											onLoad={(e) => {
												if (e.target instanceof HTMLImageElement) {
													e.target.style.display = ''
												}
											}}
										/>
									</div>
								)}
							</div>
						)}
					</form.Field>
				</div>

				{/* Instance Configuration Section */}
				<div className="space-y-4 p-4 border rounded-lg">
					<h3 className="font-semibold text-lg">Instance configuration</h3>
					<p className="text-muted-foreground text-sm">
						These values are published in the kind 31990 app-settings event and override the shipped Plebeian defaults.
					</p>

					<form.Field name="handlerId">
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Handler ID
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									readOnly
									onBlur={field.handleBlur}
									placeholder="my-market-handler"
								/>
								<p className="mt-1 text-muted-foreground text-xs">
									The NIP-89 d-tag used to discover this instance. It is resolved at boot from <code>INSTANCE_HANDLER_ID</code> (or the
									shipped default) and used both here and for discovery, so it is read-only: publishing under a d-tag boot discovery cannot
									derive would make these settings revert after a restart. To change it, set <code>INSTANCE_HANDLER_ID</code> and restart
									the instance.
								</p>
							</div>
						)}
					</form.Field>

					<form.Field name="siteUrl">
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Site URL
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="https://market.example.com"
									type="url"
								/>
							</div>
						)}
					</form.Field>

					<form.Field name="publicRelays">
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Public relays
								</Label>
								<Textarea
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="wss://relay.example.com"
									rows={3}
								/>
								<p className="mt-1 text-muted-foreground text-xs">Enter one ws:// or wss:// relay per line.</p>
							</div>
						)}
					</form.Field>

					<form.Field name="trustedMints">
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Trusted Cashu mints
								</Label>
								<Textarea
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="https://mint.example.com"
									rows={3}
								/>
								<p className="mt-1 text-muted-foreground text-xs">Enter one HTTPS mint URL per line.</p>
								<ChainGenerationMintStatus
									pinnedVersion={appSettings?.arenaParamsVersion ?? null}
									configuredMints={appSettings?.trustedMints ?? []}
								/>
							</div>
						)}
					</form.Field>

					<div className="gap-4 grid md:grid-cols-2">
						<form.Field name="bugRelay">
							{(field) => (
								<div>
									<Label className="font-medium" htmlFor={field.name}>
										Bug report relay
									</Label>
									<Input
										id={field.name}
										className="mt-1 border-2"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										onBlur={field.handleBlur}
										placeholder="wss://bugs.example.com"
										type="url"
									/>
								</div>
							)}
						</form.Field>

						<form.Field name="termsUrl">
							{(field) => (
								<div>
									<Label className="font-medium" htmlFor={field.name}>
										Terms URL
									</Label>
									<Input
										id={field.name}
										className="mt-1 border-2"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										onBlur={field.handleBlur}
										placeholder="https://market.example.com/terms"
										type="url"
									/>
								</div>
							)}
						</form.Field>
					</div>

					<form.Field name="supportContact">
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Support contact
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="support@market.example.com"
									type="email"
								/>
							</div>
						)}
					</form.Field>

					<div className="gap-4 grid md:grid-cols-2">
						{[
							['twitterUrl', 'Twitter URL', 'https://twitter.com/example'],
							['newsletterUrl', 'Newsletter URL', 'https://example.substack.com/'],
							['telegramUrl', 'Telegram URL', 'https://t.me/example'],
							['githubUrl', 'GitHub URL', 'https://github.com/example/market'],
							['nostrUrl', 'Nostr profile URL', 'https://njump.me/npub1...'],
						].map(([name, label, placeholder]) => (
							<form.Field key={name} name={name as 'twitterUrl' | 'newsletterUrl' | 'telegramUrl' | 'githubUrl' | 'nostrUrl'}>
								{(field) => (
									<div>
										<Label className="font-medium" htmlFor={field.name}>
											{label}
										</Label>
										<Input
											id={field.name}
											className="mt-1 border-2"
											value={field.state.value}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
											placeholder={placeholder}
											type="url"
										/>
									</div>
								)}
							</form.Field>
						))}
					</div>
				</div>

				{/* General Settings Section */}
				<div className="space-y-4 p-4 border rounded-lg">
					<h3 className="font-semibold text-lg">General</h3>

					<form.Field name="defaultCurrency">
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Default currency
								</Label>
								<Select onValueChange={(value) => field.handleChange(value)} value={field.state.value}>
									<SelectTrigger className="mt-1 border-2">
										<SelectValue placeholder="Currency" />
									</SelectTrigger>
									<SelectContent>
										{CURRENCIES.map((currency) => (
											<SelectItem key={currency} value={currency}>
												{currency}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
						)}
					</form.Field>

					<form.Field name="allowRegister">
						{(field) => (
							<div className="flex items-center space-x-3">
								<Checkbox
									id={field.name}
									checked={field.state.value}
									onCheckedChange={(checked) => field.handleChange(checked as boolean)}
								/>
								<div className="space-y-1">
									<Label htmlFor={field.name} className="font-medium cursor-pointer">
										Allow registration
									</Label>
									<p className="text-muted-foreground text-sm">When enabled, new users can register on this instance.</p>
								</div>
							</div>
						)}
					</form.Field>

					<form.Field name="showNostrLink">
						{(field) => (
							<div className="flex items-center space-x-3">
								<Checkbox
									id={field.name}
									checked={field.state.value}
									onCheckedChange={(checked) => field.handleChange(checked as boolean)}
								/>
								<div className="space-y-1">
									<Label htmlFor={field.name} className="font-medium cursor-pointer">
										Show Nostr link in navigation
									</Label>
									<p className="text-muted-foreground text-sm">When enabled, a "Nostr" link will appear in the main navigation menu.</p>
								</div>
							</div>
						)}
					</form.Field>
				</div>

				{/* Servers Section */}
				<div className="space-y-4 p-4 border rounded-lg">
					<h3 className="font-semibold text-lg">Servers</h3>
					<p className="text-muted-foreground text-sm">Configure file storage servers. Leave empty to use defaults.</p>

					<form.Field
						name="blossom_server"
						validators={{
							onChange: (field) => {
								if (field.value) {
									try {
										new URL(field.value)
									} catch {
										return 'Please enter a valid URL'
									}
								}
								return undefined
							},
						}}
					>
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									Blossom server
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="https://blossom.example.com"
								/>
								{field.state.meta.errors?.length > 0 && field.state.meta.isTouched && (
									<div className="mt-1 text-red-500 text-sm">{field.state.meta.errors.join(', ')}</div>
								)}
							</div>
						)}
					</form.Field>

					<form.Field
						name="nip96_server"
						validators={{
							onChange: (field) => {
								if (field.value) {
									try {
										new URL(field.value)
									} catch {
										return 'Please enter a valid URL'
									}
								}
								return undefined
							},
						}}
					>
						{(field) => (
							<div>
								<Label className="font-medium" htmlFor={field.name}>
									NIP-96 server
								</Label>
								<Input
									id={field.name}
									className="mt-1 border-2"
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									placeholder="https://nip96.example.com"
								/>
								{field.state.meta.errors?.length > 0 && field.state.meta.isTouched && (
									<div className="mt-1 text-red-500 text-sm">{field.state.meta.errors.join(', ')}</div>
								)}
							</div>
						)}
					</form.Field>
				</div>

				{/* Admin Theme Settings: this admin's own console theme (ADR-0059) */}
				<AdminThemeSettings />

				{/* Form errors and submit button */}
				{formErrorMap.onSubmit ? (
					<div className="text-red-500 text-sm">
						<em>There was an error: {Object.values(formErrorMap.onSubmit).join(', ')}</em>
					</div>
				) : null}

				<form.Subscribe
					selector={(state) => [state.canSubmit, state.isSubmitting]}
					children={([canSubmit, isSubmitting]) => (
						<Button type="submit" className="lg:hidden w-full" disabled={isSubmitting || !canSubmit}>
							{isSubmitting ? 'Saving...' : 'Save Settings'}
						</Button>
					)}
				/>
			</form>
		</div>
	)
}

/**
 * Admin Theme Settings (ADR-0059): the console's style, colour and mode, moved
 * here from the top bar's Appearance button. It is drawn inside the settings
 * form but is not one of its fields: the theme is this admin's own, saved in
 * this browser, and applies as soon as it is picked. Save Settings does not
 * publish it, and its buttons are `type="button"` so they never submit.
 */
function AdminThemeSettings() {
	const { appearance, resolvedMode, setAppearance } = useAdminAppearance()
	return (
		<section className="space-y-4 p-4 border rounded-lg" data-testid="admin-theme-settings" aria-labelledby="admin-theme-settings-title">
			<h3 id="admin-theme-settings-title" className="font-semibold text-lg">
				Admin Theme Settings
			</h3>
			<p className="text-muted-foreground text-sm">Only changes how the dashboard looks for you. Your public site keeps its own theme.</p>
			<AppearanceSettings value={appearance} resolvedMode={resolvedMode} onChange={setAppearance} />
		</section>
	)
}

function OwnerField({ ownerPk }: { ownerPk?: string }) {
	const ownerNpub = ownerPk
		? (() => {
				try {
					return nip19.npubEncode(ownerPk)
				} catch {
					return ownerPk
				}
			})()
		: ''

	return (
		<div>
			<Label className="font-medium">Owner</Label>
			<div className="mt-1 mb-1">
				{ownerPk ? <UserCardHost pubkey={ownerPk} size="md" onPress="none" /> : <span className="text-muted-foreground">Unknown</span>}
			</div>
			<div className="flex items-center gap-2">
				<Input value={ownerNpub} disabled className="bg-gray-50 border-2 text-muted-foreground" />
				<CopyButton
					value={ownerNpub}
					ariaLabel="Copy owner public key"
					variant="outline"
					size="icon"
					className="shrink-0"
					onError={handleCopyError}
				/>
			</div>
			<p className="mt-1 text-muted-foreground text-xs">Owner public key cannot be changed.</p>
		</div>
	)
}

/** The query key both admin pages read the chain generations through — one cache entry, two surfaces. */
const GENERATIONS_QUERY_KEY = ['arena', 'params-generations'] as const

/**
 * The selected chain generation's mint, read-only, under the trusted-mints field.
 *
 * The chain commits its escrow mint in the anchored kind-1448 terms, and a
 * genesis-bound `mint_url` (`http://127.0.0.1:3338`) is unreachable from a
 * public-origin page — which is why the chain advertises a dial-able
 * `mint_origin` beside it and the instance configures browser-reachable
 * substitutes. This line shows the terms the chain committed for the generation
 * the operator pinned, and whether `resolveChainMintFrom` can reach a
 * keyset-verified mint for it, so the field above can be read against the chain's
 * own answer instead of guessed. Shares the `['arena','params-generations']` cache
 * entry with `/admin/chain`, so opening either page fills the other's read.
 */
function ChainGenerationMintStatus({
	pinnedVersion,
	configuredMints,
}: {
	pinnedVersion: string | null
	configuredMints: readonly string[]
}) {
	const generationQuery = useQuery({
		queryKey: GENERATIONS_QUERY_KEY,
		staleTime: 30_000,
		queryFn: () =>
			createWebArenaParamsReadings({
				relays: webArenaRelays(),
				store: getReadContext().store as unknown as EventStorePort<Event>,
				heldVersion: getArenaParamsHeldVersion(),
			})(),
	})
	const terms = generationQuery.data?.readings.find((reading) => reading.paramsVersion === pinnedVersion)?.terms ?? null
	const [verdict, setVerdict] = useState<ChainMintResolution | 'checking' | null>(null)
	const configuredKey = configuredMints.join('\n')
	useEffect(() => {
		if (!terms) {
			setVerdict(null)
			return
		}
		let cancelled = false
		setVerdict('checking')
		void resolveChainMintFrom({
			terms: { mintUrl: terms.mint_url, keysetId: terms.keyset_id, advertisedOrigin: terms.mint_origin },
			configuredMints,
			pageOrigin: pageOrigin(),
			readKeysetIds: async (mintUrl) => (await fetchMintKeysets(mintUrl)).map((keyset) => keyset.id),
		}).then((resolution) => {
			if (!cancelled) setVerdict(resolution)
		})
		return () => {
			cancelled = true
		}
	}, [terms?.mint_url, terms?.keyset_id, terms?.mint_origin, configuredKey])

	const resolution =
		verdict === null
			? null
			: verdict === 'checking'
				? 'resolution checking…'
				: verdict.ok
					? `resolved: ${verdict.mintUrl}`
					: `resolution refused: ${verdict.refusal}`

	return (
		<p className="mt-1 text-muted-foreground text-xs">
			{pinnedVersion === null
				? 'No chain generation is pinned, so no committed mint is selected'
				: terms
					? `Selected generation mints at ${terms.mint_url ?? '—'} (dial ${terms.mint_origin ?? '—'})${resolution ? ` · ${resolution}` : ''}`
					: 'The pinned chain generation is not readable from the relay'}
		</p>
	)
}
