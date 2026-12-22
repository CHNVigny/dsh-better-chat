/**
 * better-sidebar（可选插件）的「子对话」页签。
 *
 * 把当前会话所在那棵树里的**子对话**（追问分支 / 普通分支 / 多智能体子代理）列成一张
 * 可点的清单，点一条直接跳到那条分支自己的第一轮；没有 better-sidebar 时这个文件
 * 只是躺在 bundle 里，注册口在 apply.js 里等 `betterSidebar` 服务出现才挂。
 *
 * 数据跟导轨（rail.js）同一套：会话列表 + /outlines → 扣归档 → 留当前树 → buildGraph。
 * 不同的是导轨画的是整棵树，这里只取「非当前会话」的节点、按会话去重，所以两边的
 * 归类口径必须一致（追问 / 子对话 / 分支）。
 */
import { react, h } from './runtime.js'
import { warn } from './net.js'
import { checkoutStore, branchesList } from './checkout-store.js'
import { isSubagentFork } from './fork-kind.js'
import { buildGraph } from './graph.js'
import { conversationOf, cutSet, currentOf, indexOf, reachesVisibleAncestor, treeOfSession, visibleTree, withStatus } from './tree.js'
import { useObservable, useOutlines } from './hooks.js'

/**
 * 从大纲与会话列表里切出当前会话所在那棵树，并摊成图。
 *
 * 和 rail.js 的那段逐行同口径（扣归档、补子代理可见性、标 completed/running），
 * 但**不碰上一棵树回显**：这个页签不是常驻的，拿不到数据就明说，顶着旧树更容易骗人。
 * @param outlines - `/outlines` 的一份（可能还没到）
 * @param listState - 会话列表快照（已 withStatus）
 * @param workspaceState - `ctx.workspaces.list` 的快照
 * @param current - 当前会话 id
 * @param workdir - 当前会话的工作目录
 * @returns `{fresh, picked, graph}`；`fresh` = 手里这份大纲确实是这个目录的
 */
export function subViewOf(outlines, listState, workspaceState, current, workdir) {
	const archived = new Set((workspaceState && workspaceState.archivedSessionIds) || [])
	const visible = new Set(((listState && listState.ids) || []).filter((id) => !archived.has(id)))
	if (typeof current === 'string' && current !== '') visible.add(current)
	const shape = (outlines && outlines.shape) || {}
	const cwd = workdir !== undefined ? workdir : current && listState && listState.byId && listState.byId[current] ? listState.byId[current].cwd : undefined
	const fresh = outlines !== undefined && cwd !== undefined && outlines.cwd === cwd
	// 子代理分叉不在侧栏可见集里：父链上能到一个可见会话时也要算进来（只读），同 rail.js。
	if (fresh && Array.isArray(outlines.sessions)) {
		const sessionById = indexOf(outlines.sessions)
		for (const session of outlines.sessions) {
			if (session === null || typeof session !== 'object' || visible.has(session.id)) continue
			if (isSubagentFork(session) && reachesVisibleAncestor(session, visible, sessionById)) visible.add(session.id)
		}
	}
	const picked = fresh && typeof current === 'string' && current !== ''
		? conversationOf(visibleTree(outlines.sessions || [], visible), current, shape.groupOf)
		: []
	// 「跑完未读」和「在跑」宿主大纲里不一定有：建图前把会话列表/状态表里的并进去，同 rail.js。
	const marked = picked.map((item) => Object.assign({}, item, {
		completed: ((listState && listState.byId && listState.byId[item.id]) || {}).completed === true,
		running: item.running === true || ((listState && listState.byId && listState.byId[item.id]) || {}).running === true,
	}))
	let graph
	if (picked.length > 0) {
		try {
			graph = buildGraph(marked, current, cutSet(shape.detached, picked), shape.adopted, treeOfSession(picked, shape.groupOf, current))
		} catch (error) {
			warn('建图失败：子对话页拿不到树', error)
		}
	}
	return { fresh, picked, graph }
}

/**
 * 图里的「子对话」清单：同一会话只认第一次（保持图序），当前会话不算。
 * @param graph - `buildGraph` 的结果
 * @param outlines - `/outlines` 的一份（取追问账本用）
 * @param listState - 会话列表快照（补 running/completed）
 * @param current - 当前会话 id
 * @returns 条目数组 `{id, title, badge, kind, question, status, entry, active, forkTurn, running, completed}`
 */
export function subConversationsOf(graph, outlines, listState, current) {
	if (!graph || !Array.isArray(graph.nodes)) return []
	const records = new Map(branchesList(outlines).map((record) => [record.id, record]))
	const byId = (listState && listState.byId) || {}
	const out = []
	const seen = new Set()
	for (const node of graph.nodes) {
		const session = node.session
		if (session === null || typeof session !== 'object' || typeof session.id !== 'string') continue
		if (session.id === current || seen.has(session.id)) continue
		seen.add(session.id)
		const record = records.get(session.id)
		const subagent = record === undefined && isSubagentFork(session)
		const listed = byId[session.id] || {}
		const status = record === undefined
			? undefined
			: record.status === 'merged' ? 'merged' : record.status === 'discarded' ? 'discarded' : 'open'
		const title = typeof session.title === 'string' && session.title.trim() !== '' ? session.title.trim() : '未命名对话'
		out.push({
			id: session.id,
			title,
			badge: record !== undefined ? '追问' : subagent ? '子对话' : '分支',
			kind: record !== undefined ? 'checkout' : subagent ? 'subagent' : 'branch',
			question: record !== undefined && typeof record.question === 'string' ? record.question.trim() : '',
			status,
			entry: node.entry,
			active: node.active === true,
			forkTurn: session.forkTurn,
			running: session.running === true || listed.running === true,
			completed: listed.completed === true,
		})
	}
	return out
}

/**
 * 点一条子对话该跳去哪：跟导轨点节点同一个口径（`jumpTarget`）—— 节点在当前路径上就留在
 * 当前会话里滚过去，否则切到它自己的会话；还没有任何轮次的会话只打开、不滚。
 * @param item - `subConversationsOf` 的一条
 * @param current - 当前会话 id
 * @returns `{id, turn?, seq?}`；条目不合法就是 undefined
 */
export function openTargetOf(item, current) {
	if (item === null || typeof item !== 'object' || typeof item.id !== 'string') return undefined
	if (item.entry !== undefined && item.entry !== null) {
		return { id: item.active === true ? current : item.id, turn: item.entry.turn, seq: item.entry.seq }
	}
	return { id: item.id }
}

/** 徽标底色：只染底色不染字，明暗两套主题都看得清。 */
function bsBadgeTone(kind) {
	if (kind === 'checkout') return 'rgba(234, 138, 52, 0.20)'
	if (kind === 'subagent') return 'rgba(92, 124, 240, 0.20)'
	return 'rgba(128, 128, 128, 0.18)'
}

/** 摘要文案截断。 */
function bsShorten(text, max) {
	const flat = String(text).replace(/\s+/g, ' ').trim()
	return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * 「子对话」页签组件。
 *
 * `props.api` 由 apply.js 闭包塞进来（宿主 API 的转调层）；`props.scope` 是 better-sidebar
 * 给的会话作用域（`sessionId` / `cwd`）。它不依赖导轨是否在场：自己拿当前目录的大纲。
 * @param props - `{api, scope, ...}`
 */
export function BranchesTab(props) {
	const p = props || {}
	const api = p.api || {}
	const scope = p.scope || {}
	const rawList = useObservable(api.list)
	const statuses = useObservable(api.status)
	const listState = react.useMemo(() => withStatus(rawList, statuses), [rawList, statuses])
	const workspaceState = useObservable(api.workspaces)
	const shared = useObservable(checkoutStore)
	const scopeId = typeof scope.sessionId === 'string' && scope.sessionId !== '' ? scope.sessionId : undefined
	const current = scopeId || currentOf(listState)
	const listItem = current && listState && listState.byId && listState.byId[current] ? listState.byId[current] : undefined
	const cwd = listItem && typeof listItem.cwd === 'string' && listItem.cwd !== ''
		? listItem.cwd
		: typeof scope.cwd === 'string' && scope.cwd !== '' ? scope.cwd : undefined
	// 自己拉一次当前目录的大纲：导轨不在场（比如只开了右侧栏）也能把树画出来。
	// 有导轨时它在共享 store 里已经放了一份，先拿那份顶着，不闪空。
	const fetched = useOutlines(cwd, listState, 0)
	const sharedHit = shared && shared.outlines !== undefined && cwd !== undefined && shared.cwd === cwd
	const outlines = sharedHit ? shared.outlines : fetched
	const view = react.useMemo(
		() => subViewOf(outlines, listState, workspaceState, current, cwd),
		[outlines, listState, workspaceState, current, cwd],
	)
	const items = react.useMemo(
		() => subConversationsOf(view.graph, outlines, listState, current),
		[view.graph, outlines, listState, current],
	)
	const failed = outlines !== undefined && typeof outlines.error === 'string' && outlines.error !== ''

	const go = (item) => {
		const target = openTargetOf(item, current)
		if (target === undefined) return
		if (target.turn === undefined || typeof api.jump !== 'function') {
			if (typeof api.open === 'function') api.open(target.id)
		} else {
			api.jump(target.id, target.turn, target.seq)
		}
	}

	const hint = (text) => h('div', {
		style: {
			padding: '18px 12px', borderRadius: '10px', border: '1px dashed rgba(128, 128, 128, 0.35)',
			opacity: 0.72, fontSize: '12px', lineHeight: 1.6, textAlign: 'center',
		},
	}, text)

	const renderRow = (item) => {
		const metaParts = []
		if (Number.isInteger(item.forkTurn)) metaParts.push(`第 ${item.forkTurn} 轮后分出`)
		if (item.running) metaParts.push('正在运行')
		else if (item.status === 'merged') metaParts.push('已并回')
		else if (item.status === 'discarded') metaParts.push('已丢弃')
		else if (item.completed) metaParts.push('有新回答')
		else if (item.status === 'open') metaParts.push('进行中')
		const note = item.question === '' ? '' : `「${bsShorten(item.question, 36)}」`
		const meta = note === '' ? metaParts.join(' · ') : metaParts.length > 0 ? `${note} · ${metaParts.join(' · ')}` : note
		const dimmed = item.status === 'discarded'
		return h('button', {
			key: item.id,
			type: 'button',
			'data-branch-id': item.id,
			title: item.question === '' ? `打开：${item.title}` : `${item.title}\n${item.question}`,
			onClick: () => go(item),
			style: {
				display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%', boxSizing: 'border-box',
				padding: '9px 11px', borderRadius: '10px', border: '1px solid rgba(128, 128, 128, 0.24)',
				background: 'rgba(128, 128, 128, 0.06)', color: 'inherit', fontFamily: 'inherit', fontSize: '13px',
				lineHeight: 1.45, textAlign: 'left', cursor: 'pointer', opacity: dimmed ? 0.6 : 1,
			},
		},
			h('span', {
				style: {
					flex: 'none', padding: '1px 7px', borderRadius: '999px', fontSize: '11px', fontWeight: 600,
					background: bsBadgeTone(item.kind), whiteSpace: 'nowrap',
				},
			}, item.badge),
			h('span', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' } },
				h('span', {
					style: {
						overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500,
						textDecoration: dimmed ? 'line-through' : 'none',
					},
				}, item.title),
				meta === '' ? null : h('span', {
					style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.62, fontSize: '12px' },
				}, meta),
			),
			h('span', { style: { flex: 'none', alignSelf: 'center', opacity: 0.5, fontSize: '12px', whiteSpace: 'nowrap' } }, '打开 ›'),
		)
	}

	let content
	if (current === undefined) content = hint('还没有打开会话。回到主对话打开一条，这里会列出它的子对话。')
	else if (cwd === undefined) content = hint('正在等待当前会话的信息…')
	else if (outlines === undefined) content = hint('正在读取这条对话的子树…')
	else if (failed && items.length === 0) content = hint(`读不到这条对话的子树：${outlines.error}`)
	else if (!view.fresh) content = hint('正在读取这条对话的子树…')
	else if (items.length === 0) content = hint('这条对话还没有子对话。在导轨上点 ＋ 开分支，或派子智能体后，会出现在这里。')
	else content = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, items.map(renderRow))

	return h('div', {
		style: {
			display: 'flex', flexDirection: 'column', gap: '10px', height: '100%', padding: '14px 14px 18px',
			boxSizing: 'border-box', overflowY: 'auto', color: 'inherit', fontSize: '13px', lineHeight: 1.5,
		},
	},
		h('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', padding: '0 2px' } },
			h('span', { style: { fontSize: '14px', fontWeight: 600, lineHeight: 1.4 } }, '子对话'),
			h('span', { style: { opacity: 0.6, fontSize: '12px' } }, items.length > 0 ? `共 ${items.length} 个` : ''),
		),
		h('div', { style: { opacity: 0.62, fontSize: '12px', padding: '0 2px' } }, '当前会话里的追问分支、普通分支和多智能体子对话都列在这里，点一条直接跳过去。'),
		failed && items.length > 0
			? h('div', { style: { padding: '6px 10px', borderRadius: '8px', background: 'rgba(220, 80, 60, 0.12)', fontSize: '12px' } }, `大纲刷新失败：${outlines.error}`)
			: null,
		content,
	)
}
