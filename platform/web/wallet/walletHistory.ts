/**
 * platform/web/wallet/walletHistory.ts — the wallet's transaction history, read from the coco engine
 * and kept live.
 *
 * The engine (`@cashu/coco-core`'s `Manager`) is the one party that sees every operation family —
 * mint (deposit), melt (lightning payment), send and receive — and it already keeps a durable,
 * per-device history in its IndexedDB repositories, exposed through `manager.history`. This module
 * reads THAT, rather than keeping a parallel ledger: a second record of the same money is the drift
 * this file exists to avoid.
 *
 * Tracking is the engine's own `history:updated` event: every committed history write emits it, so
 * the hook re-reads on each one and a running operation's row moves through its states live. The
 * states are surfaced verbatim — a history row never collapses the operation lifecycle to a boolean.
 *
 * This is local device history (the engine's IndexedDB), not a relay-backed ledger. NIP-60 kind 7376
 * exists for relay-published history but is explicitly not adopted (ADR-0010 §8).
 */
import { useEffect, useState } from 'react'
import { useStore } from '@tanstack/react-store'
import type { HistoryEntry } from '@cashu/coco-core'
import type { WalletTransactionRow } from '@ui/wallet/transaction-history-view'
import { cashuStore } from '@platform/web/wallet/cashuStore'

/**
 * The engine's `Amount` is a value object (`toNumber()`), but an entry that crossed a structured
 * clone or an older repository row may carry a plain number or string instead. Read whichever
 * arrived; an unreadable amount is 0, never a throw that would take the whole list down.
 */
const amountToNumber = (value: unknown): number => {
	if (typeof value === 'number') return Number.isFinite(value) ? value : 0
	if (typeof value === 'bigint') return Number(value)
	if (typeof value === 'string') {
		const parsed = Number(value)
		return Number.isFinite(parsed) ? parsed : 0
	}
	if (value && typeof (value as { toNumber?: unknown }).toNumber === 'function') {
		try {
			return (value as { toNumber: () => number }).toNumber()
		} catch {
			return 0
		}
	}
	return 0
}

/**
 * Project one engine history entry into the view's row: mint and receive move money in, melt and
 * send move it out. Pure, so the mapping is testable without an engine.
 */
export function projectWalletHistoryEntry(entry: HistoryEntry): WalletTransactionRow {
	return {
		id: entry.id,
		type: entry.type,
		direction: entry.type === 'mint' || entry.type === 'receive' ? 'in' : 'out',
		amount: amountToNumber((entry as { amount?: unknown }).amount),
		unit: entry.unit,
		mintUrl: entry.mintUrl,
		state: String((entry as { state?: unknown }).state ?? 'unknown'),
		createdAt: entry.createdAt,
		error: entry.error,
	}
}

export interface WalletHistoryRead {
	rows: readonly WalletTransactionRow[]
	/** True until the wallet is ready AND the first page has been read. */
	isLoading: boolean
	/** The wallet's own lifecycle, so a surface can tell "empty" from "no wallet yet". */
	walletStatus: 'idle' | 'initializing' | 'ready' | 'error'
}

/**
 * The wallet's transaction history, newest-first, re-read on every engine `history:updated` event.
 *
 * The hook does not initialize the wallet: every surface that shows history co-mounts
 * `CocoWalletPanelHost`, which already owns the bring-up. Before the manager is ready the read
 * reports loading (or the error status), never an invented empty list.
 */
export function useWalletHistory(limit = 100): WalletHistoryRead {
	const { manager, status } = useStore(cashuStore)
	const [rows, setRows] = useState<readonly WalletTransactionRow[] | null>(null)

	useEffect(() => {
		if (!manager || status !== 'ready') {
			setRows(null)
			return
		}
		let cancelled = false
		const read = async () => {
			try {
				const entries = await manager.history.getPaginatedHistory(0, limit)
				if (cancelled) return
				setRows(entries.map(projectWalletHistoryEntry).sort((a, b) => b.createdAt - a.createdAt))
			} catch (err) {
				console.error('[wallet] Failed to read transaction history:', err)
				if (!cancelled) setRows([])
			}
		}
		void read()
		// The engine emits `history:updated` for every committed history write; `on` returns the
		// unsubscribe, so a torn-down wallet stops feeding a dead component.
		const off = manager.on('history:updated', () => {
			void read()
		})
		return () => {
			cancelled = true
			off()
		}
	}, [manager, status, limit])

	return {
		rows: rows ?? [],
		isLoading: status === 'idle' || status === 'initializing' || (status === 'ready' && rows === null),
		walletStatus: status,
	}
}
