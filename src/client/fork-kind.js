/**
 * 分叉种类：主分支 / 普通 fork / 追问 checkout / 多智能体 subagent。
 *
 * 和 host 半的 `src/host/fork-kind.js` 同一口径：子代理的门禁是
 * `origin === 'subagent' || delegationDepth > 0`。checkout 的权威标记是
 * branches.json 的账本（collect 会把它放进会话记录的 `checkout` 字段），
 * 不能只靠 parentId —— 原生 fork 也带 parentId / forkTurn。
 */

/**
 * 是不是多智能体分叉（subagent）。
 * @param session - 会话记录（`/outlines` 的一条，或带 `header` 的原始 header）
 * @returns 命中子代理门禁就是 true
 */
export function isSubagentFork(session) {
	if (session === null || typeof session !== 'object') return false
	const origin = session.origin !== undefined ? session.origin : session.header && session.header.origin
	const depth = session.delegationDepth !== undefined ? session.delegationDepth : session.header && session.header.delegationDepth
	return origin === 'subagent' || (typeof depth === 'number' && depth > 0)
}

/**
 * 节点的分叉种类。
 *
 * 注意：不复用已有的 `kind` 字段 —— 那是视觉角色（empty / normal / compact / unread），
 * 树上的点按它选形状和颜色。这里另起 `branchKind`，两种语义不打架。
 * @param session - 会话记录
 * @returns `'checkout' | 'subagent' | 'fork' | 'main'`
 */
export function branchKindOf(session) {
	if (session === null || typeof session !== 'object') return 'main'
	if (session.checkout !== undefined && session.checkout !== null) return 'checkout'
	if (isSubagentFork(session)) return 'subagent'
	if (session.parentId !== undefined || session.forkTurn !== undefined) return 'fork'
	return 'main'
}


/**
 * 追问（checkout）节点的树徽标。
 *
 * 树上的点很小，徽标只画一个短字（问 / 并 / 丢），完整追问与状态放在 title 里；
 * `dimmed` 给已并回 / 已丢弃的分支做整体灰显，`struck` 给丢弃的分支加删除线。
 * @param node - graph 节点（带 `branchKind` 与 `checkout` 摘要）
 * @returns `{kind,label,title,dimmed,struck,status,question,summary}`；不是 checkout 节点返回 undefined
 */
export function checkoutBadgeOf(node) {
	if (node === null || typeof node !== 'object') return undefined
	if (node.branchKind !== 'checkout') return undefined
	const checkout = node.checkout
	if (checkout === null || typeof checkout !== 'object') return undefined
	const question = typeof checkout.question === 'string' ? checkout.question.replace(/\s+/g, ' ').trim() : ''
	const summary = question.length > 16 ? `${question.slice(0, 16)}…` : question
	const status = checkout.status === 'merged' || checkout.status === 'discarded' ? checkout.status : 'open'
	const mergedCount = Object.values(checkout.nodes || {}).filter((value) => value === 'merged').length
	const state = status === 'merged' ? `已并回 ${mergedCount} 个节点` : status === 'discarded' ? '已丢弃' : ''
	const title = [`追问${summary === '' ? '' : `：${summary}`}`, state].filter(Boolean).join(' · ')
	return {
		kind: 'checkout',
		label: status === 'merged' ? '并' : status === 'discarded' ? '丢' : '问',
		title: question === '' ? title : `${title}\n${question}`,
		dimmed: status !== 'open',
		struck: status === 'discarded',
		status, question, summary,
	}
}

/**
 * 树节点徽标的总入口：checkout 追问徽标优先，其次多智能体只读徽标。
 * @param node - graph 节点
 * @returns 徽标摘要；普通节点返回 undefined
 */
export function branchBadgeOf(node) {
	const badge = checkoutBadgeOf(node)
	if (badge !== undefined) return badge
	if (node !== null && typeof node === 'object' && node.branchKind === 'subagent') {
		return { kind: 'subagent', label: '多', title: '多智能体分叉（只读）', dimmed: false, struck: false }
	}
	return undefined
}


/**
 * 树形结构动作（＋ / 合并 / 分离 / 接回 / 删除）是否对该节点冻结。
 * checkout 只允许并回 / 丢弃 / 重新打开；subagent 只读。两者都不许改树形。
 * @param node - graph 节点
 * @returns 冻结为 true
 */
export function isTreeActionBlocked(node) {
	if (node === null || typeof node !== 'object') return false
	return node.branchKind === 'checkout' || node.branchKind === 'subagent'
}
