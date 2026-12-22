/**
 * 左侧工作区列表：只把 **checkout 追问分支的会话行藏起来**，别的什么都不做。
 *
 * 左栏只列用户主动建的会话；追问分支只在右侧面板里看。分支行不是按名字猜的：branches.json
 * 账本里出现过的会话 id（不论 open / merged / discarded）都是分支，从 `/outlines` 的顶层
 * `branches` 经 `checkoutStore` 拿到。账本还没到就一条都不藏，到了以后再补。
 *
 * 不折叠、不排 `order`、不插箭头、不写数字角标 —— 宿主工作区行保持原样，只给分支行的
 * **座位**（`unitOf`：HoverCard 包的那层 span）贴 `data-dsht-hidden="1"`。旧版本可能留过
 * 折叠记号，升级后宿主不一定重画，所以每次贴之前顺手清掉。
 */
import { react } from './runtime.js'
import { warn } from './net.js'
import { branchesList, checkoutStore } from './checkout-store.js'

/** 旧的容器记号（只用于清除，不再写入）。 */
export const FOLD_ATTR = 'data-dsht-fold'

/** 旧的箭头按钮类名（只用于清除，不再插入）。 */
export const FOLD_BUTTON = 'dsht-fold'

/** 旧版本贴过的全部记号。清的时候按这张表扫，别漏。 */
const LEGACY_ATTRS = [
	'data-dsht-role', 'data-dsht-open', 'data-dsht-count', 'data-dsht-slot',
	'data-dsht-dot', 'data-dsht-holds', 'data-dsht-busy', 'data-dsht-hidden', 'data-dsht-last',
]

/** 只留隐藏分支行要用的这条规则。 */
const STYLE = '[data-dsht-hidden="1"]{display:none!important}'

/**
 * 一行在容器里占的那个"座位"元素（HoverCard 包的 span；宿主不包时就是行本身）。
 * @param row - `[role="treeitem"]` 那个元素
 * @returns 座位元素
 */
export function unitOf(row) {
	let unit = row
	for (let hop = 0; hop < 6; hop += 1) {
		const parent = unit.parentElement
		if (parent === null || parent === undefined) return unit
		if (parent.getAttribute('role') === 'tree') return unit
		let seats = 0
		for (const child of parent.children) {
			if (child.getAttribute('role') === 'treeitem' || child.querySelector('[role="treeitem"]') !== null) seats += 1
			if (seats >= 2) return unit
		}
		unit = parent
	}
	return unit
}

/** 行 → 会话 id 的缓存。同一个 DOM 元素一辈子对应同一条会话（宿主按 id 当 key）。 */
const idCache = new WeakMap()

/**
 * 这一行是哪条会话：从 `__reactFiber$…` 往上找到带 `node.id` 和 `currentId` 的 props。
 * @param el - `[role="treeitem"]` 那个元素
 * @returns 会话 id；认不出来就 undefined
 */
export function sessionIdOf(el) {
	// 宿主行自带 `data-row-key="session:<id>"`：不依赖 React 内部结构，优先用它。
	const domKey = typeof el.getAttribute === 'function' ? el.getAttribute('data-row-key') : null
	if (typeof domKey === 'string' && domKey.startsWith('session:')) return domKey.slice('session:'.length)
	if (idCache.has(el)) return idCache.get(el)
	let found
	try {
		const key = Object.keys(el).find((name) => name.startsWith('__reactFiber$'))
		let fiber = key === undefined ? undefined : el[key]
		for (let hop = 0; fiber && hop < 16; hop += 1, fiber = fiber.return) {
			const props = fiber.memoizedProps
			if (props && props.node && typeof props.node.id === 'string' && 'currentId' in props) {
				found = props.node.id
				break
			}
			// 搜索结果行：SearchResultItem 的 props 是 { result, currentId }，没有 node。
			if (props && props.result && typeof props.result.id === 'string') {
				found = props.result.id
				break
			}
		}
	} catch {
		found = undefined
	}
	// 只缓存认出来的；认不出的元素（宿主可能换 props / 稍后才挂 fiber）留待下次重试。
	if (found !== undefined) idCache.set(el, found)
	return found
}

/**
 * 从 `/outlines` 快照里取 checkout 分支的会话 id 集合。
 * @param outlines - `/outlines` 结果；undefined / null 表示还没拿到
 * @returns 分支 id 的 Set；账本字段还没到返回 null（此时不该藏任何行）
 */
export function branchIdsOf(outlines) {
	if (outlines === undefined || outlines === null || typeof outlines !== 'object' || (!('branches' in outlines) && !('branchIds' in outlines))) return null
	const ids = new Set()
	for (const branch of branchesList(outlines)) {
		if (branch !== null && typeof branch.id === 'string') ids.add(branch.id)
	}
	// `branchIds` 是账本里全部分支 id（不限已加载的工作区），用来把别的 workspace 的分支行也藏掉。
	if (Array.isArray(outlines.branchIds)) {
		for (const id of outlines.branchIds) if (typeof id === 'string') ids.add(id)
	}
	return ids
}

/** 设 / 删一个属性，值没变就不碰。 */
function put(el, name, value) {
	if (value === null || value === undefined) {
		if (el.hasAttribute(name)) el.removeAttribute(name)
	} else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

/**
 * 摘掉旧版本留下的折叠记号。`keepHidden` 为 true 时保留分支行的 hidden（贴之前清，别把
 * 上一帧刚贴好的隐藏先摘了）。
 */
function stripLegacy(keepHidden, removeStyle) {
	const names = LEGACY_ATTRS.filter((name) => !(keepHidden && name === 'data-dsht-hidden'))
	const containers = new Set()
	for (const el of document.querySelectorAll(`[${FOLD_ATTR}]`)) {
		containers.add(el)
		el.removeAttribute(FOLD_ATTR)
	}
	for (const el of document.querySelectorAll('[role="tree"]')) containers.add(el)
	if (names.length > 0) {
		for (const el of document.querySelectorAll(names.map((name) => `[${name}]`).join(','))) {
			for (const name of names) el.removeAttribute(name)
			if (el.style && el.style.order !== '') el.style.order = ''
		}
	}
	// 旧版把 order 写在座位上（有时那个元素没有任何 data-dsht-* 记号）；按行 / 容器子项扫一遍清干净。
	for (const row of document.querySelectorAll('[role="treeitem"]')) {
		const unit = unitOf(row)
		if (unit.style && unit.style.order !== '') unit.style.order = ''
		if (row.style && row.style.order !== '') row.style.order = ''
		const parent = unit.parentElement
		if (parent !== null && parent !== undefined) containers.add(parent)
	}
	for (const container of containers) {
		if (container.style && container.style.order !== '') container.style.order = ''
		for (const child of container.children || []) {
			if (child.style && child.style.order !== '') child.style.order = ''
		}
	}
	for (const el of document.querySelectorAll(`.${FOLD_BUTTON}`)) el.remove()
	if (removeStyle) {
		const tags = []
		if (typeof document.querySelectorAll === 'function') tags.push(...document.querySelectorAll('style[data-dsh-tree="sidebar-fold"]'))
		if (document.head && typeof document.head.querySelectorAll === 'function') tags.push(...document.head.querySelectorAll('style[data-dsh-tree="sidebar-fold"]'))
		for (const el of new Set(tags)) el.remove()
	}
}

/**
 * 把旧版本贴在宿主行 / 容器上的记号全摘掉。没装过旧版就是一个空操作。
 */
export function clearFold() {
	if (typeof document === 'undefined') return
	stripLegacy(false, true)
}

/** 最近一次贴完的账。`__dshTree()` 里看。 */
let lastFold = { rows: 0, known: 0, hidden: 0, ledger: false }

/**
 * 把样式表塞进页面。整页只要一份。
 * @returns 卸载函数
 */
export function installSidebarStyle() {
	try {
		const existing = document.querySelector('style[data-dsh-tree="sidebar-fold"]') || (document.head && document.head.querySelector('style[data-dsh-tree="sidebar-fold"]'))
		if (existing !== null && existing !== undefined) return () => {}
		const tag = document.createElement('style')
		tag.setAttribute('data-dsh-tree', 'sidebar-fold')
		tag.textContent = STYLE
		const host = document.head || document.body
		if (host === null || host === undefined) return () => {}
		host.appendChild(tag)
		return () => tag.remove()
	} catch {
		return () => {}
	}
}

/**
 * 贴一遍：只藏 checkout 分支行的座位，主会话行 / 标题行 / "Show more" 行一律不动。
 * @param input - 可选：分支 id 的 Set / 数组，或 `/outlines` 快照；缺省读 `checkoutStore`
 * @returns 藏了几行
 */
export function applyFold(input) {
	if (typeof document === 'undefined') return 0
	stripLegacy(true, false)
	let ids = null
	if (input instanceof Set) ids = input
	else if (Array.isArray(input)) {
		ids = new Set()
		for (const one of input) {
			const id = typeof one === 'string' ? one : one && one.id
			if (typeof id === 'string') ids.add(id)
		}
	} else {
		const source = input === undefined ? checkoutStore.getSnapshot().outlines : input
		ids = branchIdsOf(source)
	}
	let rows = 0
	let known = 0
	const keep = new Set()
	for (const row of document.querySelectorAll('[role="treeitem"]')) {
		rows += 1
		const id = sessionIdOf(row)
		if (id === undefined) continue
		known += 1
		if (ids === null || !ids.has(id)) continue
		const unit = unitOf(row)
		put(unit, 'data-dsht-hidden', '1')
		keep.add(unit)
	}
	// 不属于当前分支行的 hidden 全摘掉（旧版折叠残留、已并回/丢弃后又不在账本里的行等）。
	for (const el of document.querySelectorAll('[data-dsht-hidden]')) {
		if (!keep.has(el)) put(el, 'data-dsht-hidden', null)
	}
	lastFold = { rows, known, hidden: keep.size, ledger: ids !== null }
	return keep.size
}

/**
 * 最近一次贴完的账，一句人话。
 * @returns 描述
 */
export function foldReport() {
	const { rows, known, hidden, ledger } = lastFold
	if (!ledger) return `分支账本还没到：会话行 ${rows} 行，认出 ${known} 行，暂不隐藏`
	return `已隐藏 ${hidden} 条 checkout 分支行（会话行 ${rows} 行，认出 ${known} 行）`
}

/**
 * 挂在 Rail 上的钩子：盯着宿主侧栏，分支账本到没到 / 宿主重画都会重新贴一遍。
 * Rail 是常驻组件（shell.overlay），不在会话界面时左边的列表照样在。
 */
export function useSidebarHide() {
	react.useEffect(() => {
		if (typeof document === 'undefined') return undefined
		clearFold()
		const offStyle = installSidebarStyle()
		const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16)
		const caf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : (id) => clearTimeout(id)
		let frame = 0
		let observer
		const repaint = () => {
			try {
				applyFold()
			} catch (error) {
				warn('隐藏左栏 checkout 分支行失败', error)
			}
			if (observer !== undefined) observer.takeRecords()
		}
		const schedule = () => {
			if (frame !== 0) return
			frame = raf(() => {
				frame = 0
				repaint()
			})
		}
		if (typeof MutationObserver !== 'undefined' && document.body) {
			observer = new MutationObserver(schedule)
			observer.observe(document.body, { childList: true, subtree: true })
		}
		const unsubscribe = checkoutStore.subscribe(schedule)
		repaint()
		return () => {
			unsubscribe()
			if (frame !== 0) caf(frame)
			if (observer !== undefined) observer.disconnect()
			offStyle()
			clearFold()
		}
	}, [])
}
