/**
 * The admin route table's binding shapes — the data the server's routes file
 * stores (`platform/server/routes/routeFile.ts`) and the browser's
 * route-authoring screens read and write (`platform/web/routes-authoring`).
 *
 * Types only: they live in the SDK so the browser bundle can name them
 * without importing a server module (`platform/boundary.test.ts`).
 */

/** The binding's page address: the coordinate the page store is keyed by. */
export interface PageTarget {
	type: 'page'
	author: string
	d: string
}

/** A released surface whose own data lookup is the surface's concern (§3.3 rung 2). */
export interface RenderTarget {
	type: 'render'
	render: string
	param: string
}

/**
 * A series binding (R3): the path answers the **newest** page in `series`, from
 * the series owner's local index. It is not a renderer (it has no id in the
 * URL) and not a page (it names no single coordinate), so it is its own arm.
 */
export interface SeriesTarget {
	type: 'series'
	/** The `t` value pages declare membership with. */
	series: string
	/** The series owner — 64-hex, part of the binding, never inferred (`ARCHITECTURE.md` §5.3). */
	author: string
}

export type RouteTarget = PageTarget | RenderTarget | SeriesTarget

/** The optional nav pin an operator attaches to a permanent binding (§7). */
export interface BindingNav {
	/** The label the AppBar shows. Non-empty, ≤ 24 chars. */
	label: string
	/** Ascending sort key; the AppBar orders pinned entries by it. */
	order: number
}

export interface Binding {
	kind: 'admin'
	path: string
	meaning?: 'lease'
	holder?: string
	leaseId?: string
	expiresAt?: number
	/** Present when the operator pinned the page into the AppBar nav. */
	nav?: BindingNav
	target: RouteTarget
	updatedAt: number
	updatedBy: string
}

export interface RouteWarning {
	code: 'compiled-in-path'
	path: string
	message: string
}
