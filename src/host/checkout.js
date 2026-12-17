/**
 * 追问分支（checkout）与并回（merge）的落盘账本：`branches.json`。
 *
 * 原生 fork 不写 `parentSession`，也没地方放"这是追问分支"这个标记，所以这份账本是
 * **checkout 的权威标记**：树上的分支身份、并回记录、pending 占位行都从它来。
 *
 * 规矩照抄 `shape.json`，但有两条它没有的：
 *   · **串行写**：所有写操作排进同一个 promise 链。读-改-写并发会静默丢补丁（`reshape`
 *     的已知 P1），这里不能重演。
 *   · **内存索引**：`collect` / `adopt` / `pre-step` 都在热路径上，只查内存，不碰盘；
 *     每次写成功后再更新内存与索引。
 *
 * `shape.json` 一字不动 —— 树形合并与内容并回是两件事。
 */
import { pluginFile, atomicWrite, readJsonFile } from './paths.js'

/** 落盘版本。对不上就当空、只 warn，不覆写。 */
export const CHECKOUT_VERSION = 1

/** 孤儿分支记录的保留期：超过这个天数且会话已经不在列表里才清掉。 */
export const GC_AFTER_MS = 30 * 24 * 60 * 60 * 1000

/** `branches.json` 的位置（与 `shape.json` 同目录）。 */
export function branchesPath() {
	return pluginFile('branches.json')
}

/** revision 不一致：客户端拿着旧快照来写，让它刷新后再试。 */
export class StaleError extends Error {
	constructor(message) {
		super(message === undefined ? 'branches.json revision 不匹配' : message)
		this.name = 'StaleError'
	}
}

/** 空账本。每次都新建，调用方改了也不会污染别人。 */
function emptyState() {
	return { version: CHECKOUT_VERSION, revision: 0, branches: {}, merges: {} }
}

/** 普通对象（不是 null / 数组）。 */
function isRecord(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 把磁盘上读到的文档规整成内存状态。**认不出来就当空**，不抛、不写盘。
 * @param raw - readJsonFile 的结果
 * @param logger - 只用来 warn
 * @returns 内存状态
 */
export function normalizeState(raw, logger) {
	if (raw === undefined) return emptyState()
	if (!isRecord(raw) || raw.version !== CHECKOUT_VERSION || !isRecord(raw.branches) || !isRecord(raw.merges)) {
		logger?.warn?.('dsh-chat-tree: branches.json 版本或字段对不上，按空账本处理（不覆写）')
		return emptyState()
	}
	const state = emptyState()
	state.revision = Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0
	for (const [id, branch] of Object.entries(raw.branches)) {
		if (!isRecord(branch)) {
			logger?.warn?.(`dsh-chat-tree: branches.json 里 ${id} 的记录认不出来，跳过`)
			continue
		}
		state.branches[id] = branch
	}
	for (const [id, merge] of Object.entries(raw.merges)) {
		if (!isRecord(merge)) {
			logger?.warn?.(`dsh-chat-tree: branches.json 里 merge ${id} 的记录认不出来，跳过`)
			continue
		}
		state.merges[id] = merge
	}
	return state
}

/** 深拷一份给调用方，防止外面改到内存状态。 */
function clone(value) {
	return structuredClone(value)
}

/**
 * 建一个账本句柄。启动（`apply()`）时调一次；之后所有读写都走它。
 * @param options - `{ logger, file }`；`file` 只给测试换路径用
 * @returns 账本接口（契约见 FLASH-TASK §4.2）
 */
export function createCheckout(options) {
	const logger = options !== undefined ? options.logger : undefined
	const file = options !== undefined && options.file !== undefined ? options.file : branchesPath()

	let state = normalizeState(readJsonFile(file), logger)
	/** requestId → childId。写操作后重建，查询 O(1)。 */
	let byRequest = new Map()
	const reindex = () => {
		byRequest = new Map()
		for (const [id, branch] of Object.entries(state.branches)) {
			if (typeof branch.requestId === 'string' && branch.requestId.length > 0) byRequest.set(branch.requestId, id)
		}
	}
	reindex()

	/** 写操作串行链。每个任务都等前一个结束（不论成败）。 */
	let queue = Promise.resolve()
	const serialize = (task) => {
		const run = queue.then(task, task)
		queue = run.then(
			() => undefined,
			() => undefined,
		)
		return run
	}

	/**
	 * 在链里执行一次写：改内存副本 → 原子落盘 → 成功才换内存。
	 * 失败时内存保持原样（markConsumed 另有宽容策略，自己处理）。
	 * @param mutate - `(draft) => {changed}`，改 draft 并返回有没有变化
	 * @returns 落盘后的 revision；没变化返回 undefined
	 */
	const commit = (mutate) =>
		serialize(async () => {
			const draft = clone(state)
			const result = mutate(draft)
			if (result === false) return undefined
			draft.version = CHECKOUT_VERSION
			draft.revision = (Number.isSafeInteger(state.revision) ? state.revision : 0) + 1
			atomicWrite(file, `${JSON.stringify(draft)}\n`)
			state = draft
			reindex()
			return state.revision
		})

	const getBranch = (childId) => {
		const branch = state.branches[childId]
		return branch === undefined ? undefined : Object.assign({ id: childId }, clone(branch))
	}

	const getMerge = (mergeId) => {
		const merge = state.merges[mergeId]
		return merge === undefined ? undefined : Object.assign({ id: mergeId }, clone(merge))
	}

	return {
		/** 内存快照（深拷）。 */
		read() {
			return clone(state)
		},

		/** 某个会话的 checkout 记录（带 id）；不是 checkout 分支返回 undefined。 */
		getBranch(childId) {
			return getBranch(childId)
		},

		/** 某个 sessionId 的父会话（overlay 兜底用）。 */
		parentOf(childId) {
			const branch = state.branches[childId]
			return branch !== undefined && typeof branch.parent === 'string' ? branch.parent : undefined
		},

		/** 这个会话是不是 checkout 分支（权威标记）。 */
		isCheckoutBranch(childId) {
			return state.branches[childId] !== undefined
		},

		/** requestId 幂等索引查到的分支。 */
		branchByRequestId(requestId) {
			const childId = byRequest.get(requestId)
			if (childId === undefined) return undefined
			return getBranch(childId)
		},

		/**
		 * 新增一条分支记录。`branch.id` 是子会话 id（不写进文件，读的时候补回来）。
		 * @param branch - 含 id 的分支对象
		 * @returns `{revision}`
		 */
		async addBranch(branch) {
			if (!isRecord(branch) || typeof branch.id !== 'string' || branch.id.length === 0) {
				throw new Error('addBranch 需要 branch.id')
			}
			const { id, ...record } = branch
			const revision = await commit((draft) => {
				if (draft.branches[id] !== undefined) throw new Error(`分支已存在：${id}`)
				draft.branches[id] = clone(record)
			})
			return { revision }
		},

		/**
		 * 改一条分支（浅合并 patch）。给 `expectedRevision` 就做 CAS，不符抛 StaleError。
		 * @param childId - 子会话 id
		 * @param patch - 要覆盖的字段
		 * @param expectedRevision - 可选，客户端带回来的 revision
		 * @returns `{revision}`
		 */
		async updateBranch(childId, patch, expectedRevision) {
			if (!isRecord(patch)) throw new Error('updateBranch 需要 patch 对象')
			const revision = await commit((draft) => {
				if (draft.branches[childId] === undefined) throw new Error(`分支不存在：${childId}`)
				if (expectedRevision !== undefined && draft.revision !== expectedRevision) {
					throw new StaleError(`revision 不一致：期望 ${expectedRevision}，实际 ${draft.revision}`)
				}
				const next = Object.assign({}, draft.branches[childId], clone(patch))
				delete next.id
				draft.branches[childId] = next
			})
			return { revision }
		},

		/**
		 * 新增一条并回记录。`merge.id` 是 mergeId（不写进文件，读的时候补回来）。
		 * @param merge - 含 id 的 merge 对象
		 * @returns `{revision}`
		 */
		async addMerge(merge) {
			if (!isRecord(merge) || typeof merge.id !== 'string' || merge.id.length === 0) {
				throw new Error('addMerge 需要 merge.id')
			}
			const { id, ...record } = merge
			const revision = await commit((draft) => {
				if (draft.merges[id] !== undefined) throw new Error(`merge 已存在：${id}`)
				const stored = Object.assign({ consumedAt: null, mainSeq: null }, clone(record))
				draft.merges[id] = stored
			})
			return { revision }
		},

		/** 某条目标会话的 pending merge（`consumedAt == null`），带 id。 */
		pendingMergesFor(targetId) {
			const list = []
			for (const [id, merge] of Object.entries(state.merges)) {
				if (merge.consumedAt == null && merge.target === targetId) list.push(Object.assign({ id }, clone(merge)))
			}
			return list
		},

		/** 按 id 取 merge（带 id）。 */
		getMerge(mergeId) {
			return getMerge(mergeId)
		},

		/**
		 * 删掉一条还没被消费的 pending merge（撤销并回）。已消费的不删。
		 * @param mergeId - merge id
		 * @returns `{revision}`；不存在 / 已消费返回 `{revision: undefined}`
		 */
		async removePendingMerge(mergeId) {
			const revision = await commit((draft) => {
				const merge = draft.merges[mergeId]
				if (merge === undefined || merge.consumedAt != null) return false
				delete draft.merges[mergeId]
			})
			return { revision }
		},

		/**
		 * 标记一批 merge 已被 pre-step 注入（也可只回填 `mainSeq`）。
		 *
		 * 已消费但 `mainSeq` 还空着时，下一次带 `mainSeq` 的调用把 seq 补上（日志对账用）。
		 * **落盘失败只 warn 不抛**：注入已经发生了，内存里也要认成已消费，避免同一进程重复注入；
		 * 落盘没跟上的由日志对账（T4）补回来。
		 * @param mergeIds - merge id 列表
		 * @param mainSeq - 可选，注入事件在主会话日志里的 seq
		 * @returns 是否落盘成功
		 */
		async markConsumed(mergeIds, mainSeq) {
			const ids = Array.isArray(mergeIds) ? mergeIds.filter((id) => typeof id === 'string') : []
			if (ids.length === 0) return true
			return serialize(async () => {
				const draft = clone(state)
				const at = new Date().toISOString()
				let changed = false
				for (const id of ids) {
					const merge = draft.merges[id]
					if (merge === undefined) continue
					if (merge.consumedAt == null) {
						merge.consumedAt = at
						changed = true
					}
					if (mainSeq !== undefined && merge.mainSeq == null) {
						merge.mainSeq = mainSeq
						changed = true
					}
				}
				if (!changed) return true
				draft.version = CHECKOUT_VERSION
				draft.revision = (Number.isSafeInteger(state.revision) ? state.revision : 0) + 1
				// 先换内存：就算下面落盘失败，这个进程也不会再注入一次
				state = draft
				reindex()
				try {
					atomicWrite(file, `${JSON.stringify(draft)}\n`)
					return true
				} catch (error) {
					logger?.warn?.(`dsh-chat-tree: 标记 merge 已消费落盘失败（靠日志对账补）：${String(error)}`)
					// 内存维持 draft（已消费）；revision 也按已提交算，避免与磁盘续写打架
					return false
				}
			})
		},

		/**
		 * 清掉孤儿分支：子会话不在 `knownSessionIds` 里，且 createdAt 早于 `now - 30 天`。
		 * 只删账本记录，不动会话；被删分支名下的 merge 一并清掉。
		 * @param knownSessionIds - 现存会话 id 的 Set / 数组
		 * @param now - 毫秒时间戳、Date 或 ISO 字符串，缺省当前时间
		 * @returns 删掉的分支条数
		 */
		async gc(knownSessionIds, now) {
			const known = knownSessionIds instanceof Set ? knownSessionIds : new Set(knownSessionIds || [])
			const at = now === undefined ? Date.now() : now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now)
			const cutoff = (Number.isFinite(at) ? at : Date.now()) - GC_AFTER_MS
			let removed = 0
			await serialize(async () => {
				const draft = clone(state)
				const gone = new Set()
				for (const [id, branch] of Object.entries(draft.branches)) {
					if (known.has(id)) continue
					const created = typeof branch.createdAt === 'string' ? Date.parse(branch.createdAt) : NaN
					if (!Number.isFinite(created) || created < cutoff) {
						delete draft.branches[id]
						gone.add(id)
						removed += 1
					}
				}
				if (removed === 0) return
				for (const [id, merge] of Object.entries(draft.merges)) {
					if (gone.has(merge.branch)) delete draft.merges[id]
				}
				draft.version = CHECKOUT_VERSION
				draft.revision = (Number.isSafeInteger(state.revision) ? state.revision : 0) + 1
				atomicWrite(file, `${JSON.stringify(draft)}\n`)
				state = draft
				reindex()
			})
			return removed
		},
	}
}
