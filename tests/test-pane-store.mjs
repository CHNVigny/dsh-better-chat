/**
 * 右侧面板的选中状态机（src/client/pane-store.js）：select / dismiss / reset / subscribe。
 *
 * 跑法：node tests/test-pane-store.mjs
 *
 * @module test-pane-store
 */
import { check, report } from './test-kit.mjs'
import { paneStore } from '../src/client/pane-store.js'

console.log('用例 1：初始状态与 select 置 hidden=false')
{
	check(paneStore.getState().sessionId === null && paneStore.getState().turn === null && paneStore.getState().hidden === false, '初始 {null, null, false}')
	paneStore.select('s1', 2)
	const state = paneStore.getState()
	check(state.sessionId === 's1' && state.turn === 2 && state.hidden === false, 'select 写入 sessionId/turn 并清掉 hidden')
}

console.log('用例 2：只有真实变化才通知订阅者（浅比较三项）')
{
	const seen = []
	const off = paneStore.subscribe((state) => seen.push(state))
	check(typeof off === 'function', 'subscribe 返回退订函数')
	// 完全同值：不通知
	paneStore.select('s1', 2)
	check(seen.length === 0, '同值 select 不通知')
	// 只换 turn
	paneStore.select('s1', 5)
	check(seen.length === 1 && seen[0].turn === 5, 'turn 变化通知一次')
	// 只换 sessionId（turn 变 null）
	paneStore.select('s2', null)
	check(seen.length === 2 && seen[1].sessionId === 's2' && seen[1].turn === null, 'sessionId 变化通知一次')
	// select 后再同值 select 仍不通知
	paneStore.select('s2', null)
	check(seen.length === 2, '换会话后同值不再通知')
	// 回调拿到的就是当前 state
	check(seen[1] === paneStore.getState() || (seen[1].sessionId === paneStore.getState().sessionId && seen[1].turn === paneStore.getState().turn), '回调参数是当前状态')
	off()
	paneStore.select('s3', 1)
	check(seen.length === 2, '退订后不再收到通知')
}

console.log('用例 3：dismiss 保留 sessionId 且只通知一次')
{
	paneStore.select('s4', 3)
	const seen = []
	const off = paneStore.subscribe((state) => seen.push(state))
	paneStore.dismiss()
	check(paneStore.getState().sessionId === 's4' && paneStore.getState().turn === 3 && paneStore.getState().hidden === true, 'dismiss 置 hidden=true，保留 sessionId/turn')
	check(seen.length === 1, 'dismiss 通知一次')
	paneStore.dismiss()
	check(seen.length === 1, '已 hidden 时 dismiss 不重复通知')
	// 重新 select 同会话同轮：hidden 变回 false，算变化
	paneStore.select('s4', 3)
	check(paneStore.getState().hidden === false && seen.length === 2, 'select 可把 hidden 从 true 拉回 false 并通知')
	off()
}

console.log('用例 4：reset 回到初始并清空隐藏意愿')
{
	paneStore.select('s5', 1)
	paneStore.dismiss()
	const seen = []
	const off = paneStore.subscribe((state) => seen.push(state))
	paneStore.reset()
	const state = paneStore.getState()
	check(state.sessionId === null && state.turn === null && state.hidden === false, 'reset 回到 {null, null, false}')
	check(seen.length === 1, 'reset 通知一次')
	paneStore.reset()
	check(seen.length === 1, '已在初始态时 reset 不重复通知')
	off()
}

console.log('用例 5：多个订阅者互相独立，一个抛错不挡别人')
{
	paneStore.reset()
	const seenA = []
	const seenB = []
	const offA = paneStore.subscribe(() => { throw new Error('boom') })
	const offB = paneStore.subscribe((state) => seenB.push(state))
	const offC = paneStore.subscribe((state) => seenA.push(state))
	paneStore.select('s6', null)
	check(seenA.length === 1 && seenB.length === 1, '前一个订阅者抛错不影响后面的订阅者')
	offA()
	offB()
	offC()
	check(typeof paneStore.subscribe('not a function') === 'function', '非函数订阅返回无害退订函数')
}

report()
