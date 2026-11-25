import { uiStore, uiActions, type ListEditorDialogRequest } from '@platform/web/app/uiStore'
import { useStore } from '@tanstack/react-store'
import { lazy, Suspense, useEffect, useMemo } from 'react'
import { authStore } from '@platform/web/auth/authStore'

// Each dialog is its own chunk, fetched the first time it opens (ADR-0037).
const loadLoginDialog = () => import('@platform/web/auth/LoginDialog')
const LoginDialog = lazy(() => loadLoginDialog().then((m) => ({ default: m.LoginDialog })))
const QRScannerDialog = lazy(() => import('@platform/web/wallet/QRScannerDialog').then((m) => ({ default: m.QRScannerDialog })))
const V4VSetupDialog = lazy(() => import('@platform/web/dialogs/V4VSetupDialog').then((m) => ({ default: m.V4VSetupDialog })))
const TermsConditionsDialog = lazy(() =>
	import('@platform/web/dialogs/TermsConditionsDialog').then((m) => ({ default: m.TermsConditionsDialog })),
)
const NSFWConfirmationDialog = lazy(() =>
	import('@platform/web/dialogs/NSFWConfirmationDialog').then((m) => ({ default: m.NSFWConfirmationDialog })),
)
const ListEditorDialogContent = lazy(() =>
	import('@platform/web/lists/ListEditorDialogContent').then((m) => ({ default: m.ListEditorDialogContent })),
)

/** Fetch the login dialog once the first screen is idle, so "Sign in" opens without a wait. */
function usePreloadLoginDialog() {
	useEffect(() => {
		const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
		const run = () => void loadLoginDialog().catch(() => {})
		if (idle) {
			idle(run, { timeout: 8000 })
			return
		}
		const timer = setTimeout(run, 4000)
		return () => clearTimeout(timer)
	}, [])
}

export function DialogRegistry() {
	usePreloadLoginDialog()
	const { dialogs, dialogCallbacks } = useStore(uiStore)
	const authState = useStore(authStore)
	const userPubkey = authState.user?.pubkey || ''

	const activeDialog = useMemo(() => {
		if (dialogs.login) return 'login'
		if (dialogs['scan-qr']) return 'scan-qr'
		if (dialogs['v4v-setup']) return 'v4v-setup'
		if (dialogs.terms) return 'terms'
		if (dialogs['nsfw-confirmation']) return 'nsfw-confirmation'
		if (dialogs['list-editor']) return 'list-editor'
		return null
	}, [dialogs])

	if (!activeDialog) return null

	const dialogConfig = {
		login: {
			content: (
				<LoginDialog
					open={true}
					onOpenChange={(open) => {
						if (!open) {
							uiStore.setState((state) => ({
								...state,
								dialogs: {
									...state.dialogs,
									login: false,
								},
							}))
						}
					}}
				/>
			),
		},
		'scan-qr': {
			content: (
				<QRScannerDialog
					open={true}
					onOpenChange={(open) => {
						if (!open) {
							uiStore.setState((state) => ({
								...state,
								dialogs: {
									...state.dialogs,
									'scan-qr': false,
								},
							}))
						}
					}}
					onScan={(data: string) => {
						const callback = dialogCallbacks?.['scan-qr']
						if (callback && typeof callback === 'function') {
							callback(data)
						}
					}}
				/>
			),
		},
		'v4v-setup': {
			content: (
				<V4VSetupDialog
					open={true}
					onOpenChange={(open) => {
						if (!open) {
							uiStore.setState((state) => ({
								...state,
								dialogs: {
									...state.dialogs,
									'v4v-setup': false,
								},
							}))
						}
					}}
					userPubkey={userPubkey}
					onConfirm={() => {
						const callback = dialogCallbacks?.['v4v-setup']
						if (callback && typeof callback === 'function') {
							callback()
						}
					}}
				/>
			),
		},
		terms: {
			content: (
				<TermsConditionsDialog
					open={true}
					onOpenChange={(open) => {
						if (!open) {
							uiStore.setState((state) => ({
								...state,
								dialogs: {
									...state.dialogs,
									terms: false,
								},
							}))
						}
					}}
					onAccept={() => {
						const callback = dialogCallbacks?.terms
						if (callback && typeof callback === 'function') {
							callback()
						}
					}}
				/>
			),
		},
		'nsfw-confirmation': {
			content: <NSFWConfirmationDialog />,
		},
		'list-editor': {
			// The target and `onSaved` ride the dialog callback channel, exactly like `v4v-setup`.
			content: (
				<ListEditorDialogContent
					request={dialogCallbacks?.['list-editor'] as ListEditorDialogRequest | undefined}
					onClose={() => uiActions.closeDialog('list-editor')}
				/>
			),
		},
	}

	const config = dialogConfig[activeDialog]

	return <Suspense fallback={null}>{config.content}</Suspense>
}
