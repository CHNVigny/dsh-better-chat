/**
 * branches.json 账本（T1）：容错读不覆写、串行写不丢补丁、revision CAS、requestId 索引、
 * pending 选取、markConsumed 失败只 warn、GC 规则。
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, report } from './test-kit.mjs'
import { createCheckout, branchesPath, StaleError } from '../src/host/checkout.js'

const lab = mkdtempSync(join(tmpdir(), 'dsh-chat-tree-checkout-'))
process.env.DSH_HOME = lab

const file = branchesPath()
const warnings = []
const logger = { warn: (message) => warnings.push(String(message)) }
const branchOf = (id, extra) =>
	Object.assign(
		{
			id,
			parent: 'parent-1',
			cutSeq: 10,
			cutTurn: 2,
			question: `问题 ${id}`,
			requestId: `req-${id}`,
			questionSent: true,
			status: 'open',
			createdAt: '2026-12-17T00:00:00.000Z',
			nodes: {},
			history: [],
		},
		extra,
	)
const mergeOf = (id, extra) =>
	Object.assign(
		{
			id,
			branch: 'child-a',
			target: 'parent-1',
			nodes: [2],
			text: '注入文本',
			createdAt: '2026-12-17T00:00:00.000Z',
			consumedAt: null,
			mainSeq: null,
		},
		extra,
	)

try {
	// 1. 没有文件 → 空账本
	const fresh = createCheckout({ logger })
	check(fresh.read().revision === 0, '没有 branches.json 时 revision 为 0')
	check(Object.keys(fresh.read().branches).length === 0, '没有 branches.json 时 branches 为空')
	check(Object.keys(fresh.read().merges).length === 0, '没有 branches.json 时 merges 为空')

	// 2. 版本不对 → 当空 + warn，且不覆写磁盘
	mkdirSync(join(lab, 'plugins', 'dsh-chat-tree'), { recursive: true })
	writeFileSync(file, JSON.stringify({ version: 2, branches: { x: {} }, merges: {} }))
	warnings.length = 0
	const tolerant = createCheckout({ logger })
	check(Object.keys(tolerant.read().branches).length === 0, '版本不符按空账本处理')
	check(warnings.some((text) => text.includes('branches.json')), '版本不符会 logger.warn')
	check(JSON.parse(readFileSync(file, 'utf8')).version === 2, '容错读不覆写磁盘')
	// 字段缺失也当空
	writeFileSync(file, JSON.stringify({ version: 1, branches: [] }))
	warnings.length = 0
	check(Object.keys(createCheckout({ logger }).read().branches).length === 0, '字段类型不对按空账本处理')
	check(warnings.length > 0, '字段类型不对会 warn')
	// 坏 JSON 也当空
	writeFileSync(file, '{not json')
	check(Object.keys(createCheckout({ logger }).read().branches).length === 0, '坏 JSON 按空账本处理')

	// 3. 增分支 + 索引 + 落盘
	rmSync(file, { force: true })
	const book = createCheckout({ logger })
	const added = await book.addBranch(branchOf('child-a'))
	check(added.revision === 1, 'addBranch 后 revision 递增')
	check(book.getBranch('child-a').id === 'child-a', 'getBranch 补回 id')
	check(book.getBranch('child-a').cutTurn === 2, 'getBranch 读到字段')
	check(book.isCheckoutBranch('child-a') === true, 'isCheckoutBranch 为真')
	check(book.isCheckoutBranch('nope') === false, '未登记的会话不是 checkout 分支')
	check(book.parentOf('child-a') === 'parent-1', 'parentOf 取父会话')
	check(book.parentOf('nope') === undefined, 'parentOf 对未登记会话返回 undefined')
	check(book.branchByRequestId('req-child-a').id === 'child-a', 'requestId 索引命中')
	check(book.branchByRequestId('req-unknown') === undefined, 'requestId 未命中返回 undefined')
	const onDisk = JSON.parse(readFileSync(file, 'utf8'))
	check(onDisk.branches['child-a'] !== undefined && onDisk.branches['child-a'].id === undefined, '磁盘上分支键是 childId 且不冗余存 id')
	check(onDisk.revision === 1, '磁盘 revision 同步为 1')
	// 磁盘重开能读回
	const reopened = createCheckout({ logger })
	check(reopened.branchByRequestId('req-child-a').id === 'child-a', '重开账本后 requestId 索引仍能命中')
	// 外部改快照不污染内存
	const snapshot = book.read()
	snapshot.branches['child-a'].status = 'hacked'
	check(book.getBranch('child-a').status === 'open', 'read() 返回深拷快照')

	// 4. 并发写不丢补丁
	const parallel = createCheckout({ logger })
	const ids = Array.from({ length: 12 }, (_, index) => `c${index}`)
	await Promise.all(ids.map((id, index) => parallel.addBranch(branchOf(id, { requestId: `req-${id}`, nodes: { [index]: 'merged' } }))))
	const persisted = JSON.parse(readFileSync(file, 'utf8'))
	check(ids.every((id) => persisted.branches[id] !== undefined), '并发 addBranch 全部落盘')
	check(persisted.revision === 13, '并发写 revision 严格递增（12 次写后 13）')
	check(ids.every((id) => parallel.branchByRequestId(`req-${id}`).id === id), '并发写后 requestId 索引完整')
	await Promise.all(ids.map((id) => parallel.updateBranch(id, { status: 'merged' })))
	check(JSON.parse(readFileSync(file, 'utf8')).revision === 25, '并发 updateBranch 逐个递增')

	// 5. revision CAS
	rmSync(file, { force: true })
	const cas = createCheckout({ logger })
	await cas.addBranch(branchOf('cas-1'))
	let staleThrown = false
	try {
		await cas.updateBranch('cas-1', { status: 'merged' }, 0)
	} catch (error) {
		staleThrown = error instanceof StaleError
	}
	check(staleThrown, '旧 revision 更新抛 StaleError')
	check(cas.getBranch('cas-1').status === 'open', 'StaleError 不改内存')
	const updated = await cas.updateBranch('cas-1', { status: 'merged', nodes: { 2: 'merged' } }, 1)
	check(updated.revision === 2, 'revision 匹配时更新成功')
	check(cas.getBranch('cas-1').status === 'merged' && cas.getBranch('cas-1').nodes['2'] === 'merged', 'patch 写入内存')
	// 不带 revision 时不校验
	await cas.updateBranch('cas-1', { questionSent: false })
	check(cas.getBranch('cas-1').questionSent === false, '不带 expectedRevision 直接更新')

	// 6. merge：pending 选取、消费、移除
	const subject = createCheckout({ logger })
	await subject.addBranch(branchOf('m-child'))
	await subject.addMerge(mergeOf('m1', { branch: 'm-child', target: 'parent-1' }))
	await subject.addMerge(mergeOf('m2', { branch: 'm-child', target: 'parent-2' }))
	check(subject.pendingMergesFor('parent-1').length === 1, 'pendingMergesFor 只取目标会话')
	check(subject.pendingMergesFor('parent-1')[0].id === 'm1', 'pending 记录带 id')
	check(subject.pendingMergesFor('parent-2').length === 1, '另一目标的 pending 互不干扰')
	const consumed = await subject.markConsumed(['m1'], 77)
	check(consumed === true, 'markConsumed 落盘成功返回 true')
	check(subject.pendingMergesFor('parent-1').length === 0, '消费后不再算 pending')
	check(subject.getMerge('m1').consumedAt !== null, '消费后写入 consumedAt')
	check(subject.getMerge('m1').mainSeq === 77, '消费后写入 mainSeq')
	check(JSON.parse(readFileSync(file, 'utf8')).merges.m1.consumedAt !== null, '消费标记落盘')
	// 移除 pending；已消费的删不掉
	await subject.removePendingMerge('m2')
	check(subject.pendingMergesFor('parent-2').length === 0 && subject.getMerge('m2') === undefined, 'removePendingMerge 删掉未消费记录')
	await subject.removePendingMerge('m1')
	check(subject.getMerge('m1') !== undefined, 'removePendingMerge 不动已消费记录')
	// 已消费但 mainSeq 还空着：对账时回填，consumedAt 不变
	await subject.addMerge(mergeOf('m3', { branch: 'm-child', target: 'parent-1' }))
	await subject.markConsumed(['m3'])
	const firstAt = subject.getMerge('m3').consumedAt
	check(firstAt !== null && subject.getMerge('m3').mainSeq === null, '不带 mainSeq 消费时 mainSeq 仍为 null')
	await subject.markConsumed(['m3'], 88)
	check(subject.getMerge('m3').mainSeq === 88, '再次 markConsumed 回填 mainSeq')
	check(subject.getMerge('m3').consumedAt === firstAt, '回填 mainSeq 不改 consumedAt')

	// 7. markConsumed 落盘失败只 warn 不抛，内存仍认已消费
	// 用正常账本 + 把文件换成目录来制造落盘失败
	const failFile = join(lab, 'plugins', 'dsh-chat-tree', 'branches-fail.json')
	const failing = createCheckout({ logger, file: failFile })
	await failing.addMerge(mergeOf('f1', { target: 'parent-8' }))
	rmSync(failFile)
	mkdirSync(failFile, { recursive: true })
	warnings.length = 0
	let failResult = true
	let failThrew = false
	try {
		failResult = await failing.markConsumed(['f1'], 5)
	} catch {
		failThrew = true
	}
	check(failThrew === false, 'markConsumed 落盘失败不抛')
	check(failResult === false, 'markConsumed 落盘失败返回 false')
	check(warnings.some((text) => text.includes('落盘失败')), 'markConsumed 落盘失败会 warn')
	check(failing.pendingMergesFor('parent-8').length === 0, '落盘失败后内存仍认已消费（防重复注入）')

	// 8. GC 规则
	rmSync(file, { force: true })
	const gc = createCheckout({ logger })
	const now = Date.parse('2026-12-18T00:00:00.000Z')
	const old = '2026-10-01T00:00:00.000Z' // 超过 30 天
	const recent = '2026-12-10T00:00:00.000Z' // 不到 30 天
	await gc.addBranch(branchOf('old-orphan', { createdAt: old }))
	await gc.addBranch(branchOf('recent-orphan', { createdAt: recent }))
	await gc.addBranch(branchOf('known-old', { createdAt: old }))
	await gc.addMerge(mergeOf('merge-old', { branch: 'old-orphan', target: 'known-old' }))
	await gc.addMerge(mergeOf('merge-known', { branch: 'known-old', target: 'old-orphan' }))
	const removed = await gc.gc(new Set(['known-old']), now)
	check(removed === 1, 'GC 只删「不在列表且超过 30 天」的孤儿分支')
	check(gc.getBranch('old-orphan') === undefined, '老孤儿分支被删')
	check(gc.getBranch('recent-orphan') !== undefined, '未满 30 天的孤儿保留')
	check(gc.getBranch('known-old') !== undefined, '仍在列表里的老分支保留')
	check(gc.getMerge('merge-old') === undefined, '被删分支名下的 merge 一并清掉')
	check(gc.getMerge('merge-known') !== undefined, '其他分支的 merge 保留')
	const afterGc = JSON.parse(readFileSync(file, 'utf8'))
	check(afterGc.branches['old-orphan'] === undefined && afterGc.branches['recent-orphan'] !== undefined, 'GC 结果落盘')
} finally {
	rmSync(lab, { recursive: true, force: true })
}

report()
