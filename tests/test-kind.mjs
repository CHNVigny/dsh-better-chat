/**
 * dsh-chat-tree —— 分叉种类与子代理可见性。
 *
 * 覆盖三件事：
 *   · fork-kind.js 的 branchKindOf / isSubagentFork：checkout > subagent > fork > main
 *   · tree.js 的 reachesVisibleAncestor：父链能到可见会话才画子代理支线，带防环
 *   · graph.js buildGraph：节点带 branchKind，视觉角色 kind 不被分叉种类污染
 *
 * 跑法：node tests/test-kind.mjs
 *
 * @module test-kind
 */

import { check, loadClientPure, report } from './test-kit.mjs'

const pure = await loadClientPure()
const { branchKindOf, isSubagentFork, checkoutBadgeOf, branchBadgeOf, isTreeActionBlocked, branchAction, reachesVisibleAncestor, buildGraph, visibleTree, conversationOf } = pure

console.log('用例 1：branchKindOf 优先级 —— checkout > subagent > fork > main')
{
	check(branchKindOf(null) === 'main' && branchKindOf(undefined) === 'main' && branchKindOf('x') === 'main', '非对象一律 main')
	check(branchKindOf({}) === 'main', '什么都没有就是 main')
	check(branchKindOf({ parentId: 'p' }) === 'fork', '带 parentId 是普通 fork')
	check(branchKindOf({ forkTurn: 2 }) === 'fork', '带 forkTurn 是普通 fork')
	check(branchKindOf({ origin: 'subagent' }) === 'subagent', 'origin subagent 是子代理分叉')
	check(branchKindOf({ delegationDepth: 1 }) === 'subagent', 'delegationDepth > 0 是子代理分叉')
	check(branchKindOf({ header: { origin: 'subagent' } }) === 'subagent', '带 header 包装的也认得')
	check(branchKindOf({ delegationDepth: 0 }) === 'main', 'delegationDepth 0 不是子代理分叉')
	check(branchKindOf({ checkout: { status: 'open' }, origin: 'subagent' }) === 'checkout', 'checkout 压过 subagent')
	check(branchKindOf({ checkout: { status: 'merged' }, parentId: 'p' }) === 'checkout', '关闭的 checkout 还是 checkout')
	check(branchKindOf({ checkout: null, parentId: 'p' }) === 'fork', 'checkout 为 null 不算 checkout')
}

console.log('用例 2：isSubagentFork 只认子代理门禁')
{
	check(isSubagentFork(null) === false && isSubagentFork(undefined) === false && isSubagentFork('x') === false, '非对象 false')
	check(isSubagentFork({}) === false, '空对象 false')
	check(isSubagentFork({ origin: 'subagent' }) === true, 'origin 命中')
	check(isSubagentFork({ header: { origin: 'subagent' } }) === true, 'header.origin 命中')
	check(isSubagentFork({ delegationDepth: 2 }) === true, 'depth 命中')
	check(isSubagentFork({ header: { delegationDepth: 1 } }) === true, 'header.depth 命中')
	check(isSubagentFork({ origin: 'user', delegationDepth: 0 }) === false, 'depth 0 不算')
	check(isSubagentFork({ parentId: 'p' }) === false, '普通 fork 不是子代理')
}

console.log('用例 3：reachesVisibleAncestor 沿父链找可见祖先，带防环')
{
	const sessions = [
		{ id: 'root', parentId: undefined },
		{ id: 'fork', parentId: 'root' },
		{ id: 'sub', parentId: 'fork', origin: 'subagent' },
		{ id: 'cycleA', parentId: 'cycleB' },
		{ id: 'cycleB', parentId: 'cycleA' },
		{ id: 'orphan', parentId: 'missing' },
	]
	const byId = new Map(sessions.map((session) => [session.id, session]))
	const visible = new Set(['root'])
	check(reachesVisibleAncestor(sessions[1], visible, byId) === true, '父可见 → true')
	check(reachesVisibleAncestor(sessions[2], visible, byId) === true, '祖先可见 → true')
	check(reachesVisibleAncestor(sessions[3], visible, byId) === false, '环不会挂死');
	check(reachesVisibleAncestor(sessions[5], visible, byId) === false, '父不存在 → false')
	check(reachesVisibleAncestor(sessions[0], new Set(['root']), byId) === true, '自己可见 → true')
	check(reachesVisibleAncestor(null, visible, byId) === false, 'null → false')
	check(reachesVisibleAncestor(sessions[0], null, byId) === false, 'visible 不是 Set → false')
	check(reachesVisibleAncestor(sessions[2], new Set(['sub']), byId) === true, '自己就在可见集里 → true')
}

console.log('用例 4：buildGraph 节点带 branchKind，kind 仍是视觉角色')
{
	const turns = [{ turn: 1, seq: 10, endSeq: 12, prompt: '问', compact: false, inherited: false, done: true }]
	const main = { id: 'main', cwd: '/x', createdAt: 1, turns, title: '主' }
	const checkoutSession = Object.assign({}, main, { id: 'co', parentId: 'main', forkTurn: 1, turns: [Object.assign({}, turns[0], { turn: 2, seq: 20, endSeq: 22, prompt: '追问' })], checkout: { status: 'merged', cutTurn: 1, question: '追问', nodes: { 2: 'merged' } } })
	const sub = Object.assign({}, main, { id: 'sub', parentId: 'main', origin: 'subagent', delegationDepth: 1 })
	const plain = Object.assign({}, main, { id: 'plain', parentId: 'main', forkTurn: 1 })
	const sessions = [main, checkoutSession, sub, plain]
	const tree = visibleTree(sessions, new Set(sessions.map((session) => session.id)))
	const graph = buildGraph(tree, conversationOf(tree, 'main'), 'main', tree)
	check(graph.nodes[0].branchKind === 'main', '根节点 branchKind 是 main')
	check(graph.nodes[0].kind === 'empty', '根节点视觉角色 kind 仍是 empty')
	const nodeOf = (id) => graph.nodes.find((node) => node.session.id === id)
	check(nodeOf('co').branchKind === 'checkout', 'checkout 分支节点 branchKind=checkout')
	check(nodeOf('co').checkout !== undefined && nodeOf('co').checkout.status === 'merged', '节点带 checkout 摘要')
	check(nodeOf('co').kind === 'normal', 'checkout 不污染视觉角色 kind')
	check(nodeOf('sub').branchKind === 'subagent', '子代理节点 branchKind=subagent')
	check(nodeOf('plain').branchKind === 'fork', '普通 fork 节点 branchKind=fork')
	check(nodeOf('main').branchKind === 'main', '主分支节点 branchKind=main')
}

console.log('用例 5：checkout 徽标摘要 —— 问 / 并 / 丢、灰显与删除线')
{
	check(checkoutBadgeOf(null) === undefined && checkoutBadgeOf({ branchKind: 'fork' }) === undefined, '非 checkout 节点没有徽标')
	check(checkoutBadgeOf({ branchKind: 'checkout', checkout: null }) === undefined, '缺 checkout 摘要没有徽标')
	const open = checkoutBadgeOf({ branchKind: 'checkout', checkout: { status: 'open', question: '  为什么  会这样？\n继续  ', nodes: {} } })
	check(open !== undefined && open.label === '问' && open.dimmed === false && open.struck === false, 'open：问、不灰显、不划掉')
	check(open.summary === '为什么 会这样？ 继续' && open.title.includes('追问：为什么 会这样？ 继续'), '连续空白压成一个，title 带追问摘要')
	check(open.title.includes('\n为什么 会这样？ 继续'), 'title 带完整追问')
	const long = checkoutBadgeOf({ branchKind: 'checkout', checkout: { status: 'open', question: '一二三四五六七八九十十一十二十三十四十五' } })
	check(long.summary === '一二三四五六七八九十十一十二十三十四十五…' ? false : long.summary.length === 17 && long.summary.endsWith('…'), `长追问截成 16 字加省略号，实际 ${long.summary}`)
	const merged = checkoutBadgeOf({ branchKind: 'checkout', checkout: { status: 'merged', question: '追问', nodes: { 2: 'merged', 3: 'merged', 4: 'discarded' } } })
	check(merged.label === '并' && merged.dimmed === true && merged.struck === false, 'merged：并、灰显、不划掉')
	check(merged.title.includes('已并回 2 个节点'), 'merged：title 带已并回节点数')
	const dropped = checkoutBadgeOf({ branchKind: 'checkout', checkout: { status: 'discarded', question: '追问', nodes: {} } })
	check(dropped.label === '丢' && dropped.dimmed === true && dropped.struck === true && dropped.title.includes('已丢弃'), 'discarded：丢、灰显、删除线')
	const empty = checkoutBadgeOf({ branchKind: 'checkout', checkout: { status: 'open' } })
	check(empty !== undefined && empty.summary === '' && empty.title.startsWith('追问'), '没有追问文字时仍有徽标')
	const sub = branchBadgeOf({ branchKind: 'subagent' })
	check(sub !== undefined && sub.kind === 'subagent' && sub.label === '多' && sub.title.includes('只读') && sub.dimmed === false, 'subagent：多、只读、不灰显')
	const co = branchBadgeOf({ branchKind: 'checkout', checkout: { status: 'open', question: '问' }, origin: 'subagent' })
	check(co.kind === 'checkout', 'checkout 徽标压过 subagent')
	check(branchBadgeOf({ branchKind: 'fork' }) === undefined && branchBadgeOf(null) === undefined, '普通节点没有徽标')
}

console.log('用例 6：checkout / subagent 的树形动作冻结')
{
	check(isTreeActionBlocked({ branchKind: 'main' }) === false && isTreeActionBlocked({ branchKind: 'fork' }) === false, '主分支 / 普通 fork 可改树形')
	check(isTreeActionBlocked({ branchKind: 'checkout' }) === true && isTreeActionBlocked({ branchKind: 'subagent' }) === true, 'checkout / subagent 冻结')
	check(isTreeActionBlocked(null) === false && isTreeActionBlocked({}) === false, '空对象不冻结')
	const node = { branchKind: 'checkout', entry: { turn: 1 }, children: [{ key: 'x' }], rewound: false }
	check(branchAction(node) === 'none', 'checkout 节点即使有孩子也不给 ＋')
	check(branchAction({ branchKind: 'subagent', entry: { turn: 1 }, children: [{ key: 'x' }] }) === 'none', 'subagent 节点不给 ＋')
	check(branchAction({ branchKind: 'fork', entry: { turn: 1 }, children: [{ key: 'x' }] }) === 'fork', '普通 fork 仍照旧可开分支')
}

report()
