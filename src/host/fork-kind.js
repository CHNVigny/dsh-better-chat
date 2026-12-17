/**
 * 分叉的种类：子代理 fork、追问分支（checkout）、Dev 会话分叉、普通用户分叉。
 *
 * **只有这一处定义"怎么认子代理 fork"**：`adopt` 要靠它跳过子代理（没有血缘、不删待办、
 * 不嫁接上下文），`collect` 要把种类报给前端只读展示。别在两处各写一遍判据。
 */

/**
 * 这条 header 是不是子代理 fork。
 * 判据是宿主的显式标记（origin / delegationDepth），认不出来就不是 —— 漏认只是给
 * 子代理多跑一遍接管、或让前端给个可点的入口；误认会把真分支当成只读。
 * @param header - 会话 header
 * @returns 是否子代理 fork
 */
export function isSubagentFork(header) {
	if (header === null || typeof header !== 'object') return false
	if (header.origin === 'subagent') return true
	return typeof header.delegationDepth === 'number' && header.delegationDepth > 0
}
