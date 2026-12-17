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
