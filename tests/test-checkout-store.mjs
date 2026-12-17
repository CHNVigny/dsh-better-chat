/**
 * dsh-chat-tree —— 追问分支的共享刷新 store 与 /outlines 形状归一。
 *
 * store 是树（rail.js）和尾部条目（tail-ask.js）之间的唯一刷新信号：
 * 写操作成功 / erase / 宿主跑完都要 bump，两边才会重拉同一份 /outlines。
 *
 * 跑法：node tests/test-checkout-store.mjs
 *
 * @module test-checkout-store
 */

import { check, loadClientPure, report } from './test-kit.mjs'

const pure = await loadClientPure()
const { checkoutStore, branchesList, mergesList } = pure

console.log('用例 1：branchesList / mergesList 认数组、对象和坏数据')
{
	check(branchesList(undefined).length === 0 && branchesList(null).length === 0 && branchesList({}).length === 0, '缺省 → 空')
	check(branchesList({ branches: [{ id: 'b1' }, null, 'x', { id: 'b2' }] }).length === 2, '数组过滤非对象')
	const fromObject = branchesList({ branches: { b1: { parent: 'p' }, b2: { id: 'keep', parent: 'q' } } })
	check(fromObject.length === 2 && fromObject[0].id === 'b1' && fromObject[1].id === 'keep', '对象形式补上 key 作为 id')
	const merges = mergesList({ merges: { m1: { target: 'main' } } })
	check(merges.length === 1 && merges[0].id === 'm1' && merges[0].target === 'main', 'merges 对象形式同样归一')
	check(mergesList({ merges: [{ id: 'm' }, 3] }).length === 1, 'merges 数组过滤非对象')
}

console.log('用例 2：bump 通知订阅者，退订后不再收')
{
	checkoutStore.reset()
	let hits = 0
	const off = checkoutStore.subscribe(() => { hits += 1 })
	const before = checkoutStore.getNonce()
	checkoutStore.bump()
	check(hits === 1 && checkoutStore.getNonce() === before + 1, 'bump 后订阅者收到且 nonce +1')
	off()
	checkoutStore.bump()
	check(hits === 1, '退订后不再通知')
	const off2 = checkoutStore.subscribe(null)
	off2()
	checkoutStore.bump()
	check(hits === 1, '非函数订阅者直接忽略')
}

console.log('用例 3：publish / setError / reset 的快照')
{
	checkoutStore.reset()
	const outlines = { sessions: [], branches: [], merges: [], revision: 3 }
	let hits = 0
	const off = checkoutStore.subscribe(() => { hits += 1 })
	checkoutStore.publish(outlines, '/x')
	const snap = checkoutStore.getSnapshot()
	check(snap.outlines === outlines && snap.cwd === '/x' && snap.error === undefined, 'publish 写入大纲与 cwd')
	check(hits === 1, 'publish 通知订阅者')
	const fresh = checkoutStore.getSnapshot()
	check(fresh !== snap, '每次 getSnapshot 返回新对象（React 靠它重画）')
	checkoutStore.setError('boom')
	const failed = checkoutStore.getSnapshot()
	check(failed.error === 'boom' && failed.outlines === outlines, 'setError 保留上一次大纲')
	check(hits === 2, 'setError 也通知')
	checkoutStore.publish({}, '/y')
	check(checkoutStore.getSnapshot().error === undefined, '下一次 publish 清掉错误')
	checkoutStore.reset()
	check(checkoutStore.getNonce() === 0 && checkoutStore.getSnapshot().outlines === undefined && checkoutStore.getSnapshot().cwd === undefined, 'reset 清空')
	off()
}

console.log('用例 4：单个订阅者抛错不拦后面的')
{
	checkoutStore.reset()
	let second = 0
	const off1 = checkoutStore.subscribe(() => { throw new Error('坏订阅者') })
	const off2 = checkoutStore.subscribe(() => { second += 1 })
	checkoutStore.bump()
	check(second === 1, '前一个订阅者抛错，后一个照样收到')
	off1()
	off2()
}

report()
