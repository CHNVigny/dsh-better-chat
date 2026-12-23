/**
 * dsh-chat-tree 浏览器半：贴着聊天区右缘的对话树。
 *
 * ⚠️ 这个文件是 `node build.mjs` 从 `src/client/*.js` 拼出来的，**别手改**：
 *    下一次构建就会把你的改动冲掉。要改去改 src/client/ 里对应的那个 part。
 *
 * 数据流：host 的 /outlines 给「每个分支的自有轮次」→ 扣掉归档 → 只留当前那棵树
 * → buildGraph 摊成节点算出 (column, depth) → 绝对定位画点和折线。
 *
 * 三条规矩（改之前先看 DESIGN.md §5）：
 *   · y = 树深度，不是行号 —— 同一岔路分出去的两条支线，第一个节点同高度。
 *   · x = 列，**与"当前在哪条分支"无关** —— 切分支只换颜色，图的形状不动。
 *   · 太远的节点省略掉（elide），最外两圈**鱼眼淡出**（越远越小越淡），不画「⋯」这类记号；
 *     半径设为 0 就退回"永远画全"。
 *
 * 高亮两条判据，别混：
 *   边框蓝 ⟺ 节点在当前会话的对话里；填充蓝 ⟺ 边框已蓝 且 轮次 == 现在滑到的那一轮。
 */

window.__ModuleLoader__.load({
	id: 'dsh-chat-tree',
	factory: (require) => {
		var module = { exports: {} }
		var exports = module.exports
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

		// ===== const.js ================================================

		/**
		 * 全局常量：设置命名空间、滑杆档位、基准尺寸、配色。
		 *
		 * 这些东西**不属于任何一个功能**，谁都要用，所以单独一份。
		 * 改 `Z` 之前先看它自己的注释（那张表是 1.2 倍老基准取整出来的）。
		 */

		/** 设置命名空间。host 半用同名 namespace 注册 schema，两边必须一致。 */
		const SETTINGS_NS = 'dsh-chat-tree'

		/**
		 * 「按步数」那一档的半径。0 = 不省略；滑杆位置就是 [10..60, 0]。
		 *
		 * ⚠️ RADIUS / DEPTH 的 min / max / fallback 和 host 的 schema（src/host/settings.js）必须一致，
		 *    test-contract.mjs 逐项核对。改这里就得改那边。
		 */
		const RADIUS = { min: 10, max: 60, fallback: 30, off: 0 }

		/**
		 * 「按层数」那一档的层高差。0 = 不省略；滑杆位置就是 [1..30, 0]。
		 *
		 * 为什么要有第二种量法：步数是树上的**无向**距离，兄弟分支要"上去再下来"。
		 * 于是同一层的两个节点可能差 20 步，看着明明并排却一个在一个不在 —— 观感很怪。
		 * 按层数量的话，一横排要么整排都在，要么整排都不在，眼睛好受得多。
		 * 默认不省略（0）：长对话直接画全、超出视口就滚动，不用靠点边缘节点挪省略窗口。
		 */
		const DEPTH = { min: 1, max: 30, fallback: 0, off: 0 }

		/**
		 * 给树留的带子（聊天区右侧垫出来的那一条）宽度，像素。0 = 不垫，树只用宿主本来留的空当。
		 * 和 host schema 的 railBand 一致（test-contract.mjs 核对）。
		 * `share` 是运行时真正的上限：带子最多占聊天区宽度的 80%（2026-12-18 用户要求：
		 * 分隔线能往左拉得更多，最大占整个对话区域的 80%）。`max` 只是设置档位与 schema 的硬上限，
		 * 保证拖出来的任意像素值存得下。
		 */
		const BAND = { min: 0, max: 4000, step: 20, fallback: 240, share: 0.8 }

		/** 节点缩放，百分比。 */
		const SCALE = { min: 50, max: 250, step: 10, fallback: 100 }

		// hit = 命中区宽度，同时也是导轨右侧留给第 0 列的**下限**（圆心在这条宽度的一半处）。
		// 以前 18 和 9 是散在渲染里的魔数，收进来才能跟着缩放一起动。
		//
		// laneGap = 相邻两列的图形之间**至少**要留多少空白。
		// ⚠️ `lane` 只是列距的下限，不是列距本身。列距真正由「这棵树上画得最宽的那个形状」
		//    说了算（见 geometry.js 的 railLayout）：收藏的五角星是 1.67 倍，11px 的点画出来
		//    18.4px，塞进 17px 的列里左右两个点就贴上了 —— John 报的就是这条。
		/**
		 * 基准尺寸。滑杆上的 100% 指的就是这张表。
		 *
		 * 前七项（`scaleZ` 会缩的那些，rowMin 除外）是**老基准的 1.2 倍再取整** —— 原来要调到 120%
		 * 才顺眼，那就把 120% 挪成默认的 100%。取整是为了 1px 描边落在整像素上不发虚，
		 * 代价是各项相对老基准差 ±2% 以内。
		 * 老基准：row 20 / rowMin 7 / dot 9 / dotMin 6 / dotPad 5 / lane 14 / hit 18
		 * rowMin 2026-12-23 从 8 提到 20：约 43 轮以上就撑出滚动条，默认不省略时不会全压成小点。
		 */
		const Z = { row: 24, rowMin: 20, dot: 11, dotMin: 7, dotPad: 6, lane: 17, hit: 22, laneGap: 5, pad: 16, card: 270, cardOpen: 340, gap: 20, restMs: 140, graceMs: 600, rewindMs: 2000, settleMs: 1500 }

		/**
		 * 按百分比缩放尺寸。**只缩几何量** —— `restMs` 是时间、`card` 是文字卡片宽度，
		 * 跟着点一起放大只会挡住聊天区，所以都不动。
		 *
		 * 小例子（percent=150）：dot 11→16.5、lane 17→25.5、hit 22→33，
		 * 于是点变大、列变宽、命中区同比变宽，图整体等比例放大。
		 *
		 * @param percent - 百分比，100 = 原样
		 * @returns 新的尺寸表；`scaleZ(100)` 必须与 Z 逐字段相等
		 */
		function scaleZ(percent) {
			const k = Number.isFinite(percent) && percent > 0 ? percent / 100 : 1
			const out = Object.assign({}, Z)
			for (const key of ['row', 'rowMin', 'dot', 'dotMin', 'dotPad', 'lane', 'hit', 'laneGap']) out[key] = Z[key] * k
			return out
		}

		// ===== 中性色：一律用宿主的主题变量，别写死 =====
		//
		// ⚠️ 这里曾经全是写死的深色（`bg: '#161b22'` 之类）。暗色模式下正好和页面同色，
		//    普通节点看着就是个"空心圈"；**换到亮色模式就露馅了** —— 同一个深色填充糊在
		//    白底上，成了一个深色实心点，而那圈灰描边反倒看不见了（John 报的就是这条）。
		//
		// 宿主用 `body[data-ds-dark-theme]` 切换一整套 `--dsw-alias-*` 变量（见
		// dsh-client-ui-theme）。直接引用这些变量，**明暗切换不需要我们写一行 JS**，
		// 用户改宿主主题的那一刻就跟着变了。
		//
		// 只有"角色色"（普通/当前/压缩/空节点）还是真实色值 —— 它们要参与 `rgba()` 运算
		// （垫色、外发光），而 CSS 变量算不了。那几个在 shapes.js 的 PALETTE 里，分明暗两版。
		const C = {
			/** 连线、卡片描边 */
			line: 'var(--dsw-alias-border-l3)',
			/** 次要文字：轮次号、⏳、清单里的「N 轮」 */
			muted: 'var(--dsw-alias-label-tertiary)',
			/** 正文 */
			text: 'var(--dsw-alias-label-primary)',
			/** 卡片底色 */
			card: 'var(--dsw-alias-bg-layer-2)',
			/** 输入框底色 */
			input: 'var(--dsw-alias-bg-base)',
			/** 清单里一行被鼠标压住时的底色 */
			hover: 'var(--dsw-alias-interactive-bg-hover)',
			/** 强调色（改名输入框的边框） */
			accent: 'var(--dsw-alias-link)',
			/**
			 * 节点"不垫色"时的填充 —— 就是页面底色。
			 * 不能用 `transparent`：那样连线会从半透明的点中间穿过去。
			 */
			bg: 'var(--dsw-alias-bg-layer-1)',
		}

		// ===== runtime.js ==============================================

		/**
		 * 浏览器运行时：宿主注入的 react。
		 *
		 * bundle 里 `require` 是 `__ModuleLoader__` 交给 factory 的那个参数（见 build.mjs）；
		 * 在 node 里跑离线测试时它根本不存在，于是这里全是 undefined。
		 *
		 * 所以约定是：**纯函数模块一律不 import 这个文件**，只有画界面的模块才碰 `h`。
		 * 哪天某个 `*.js` 突然要用 react 了，先想想它是不是该拆成"算"和"画"两半。
		 */

		// `typeof` 不会因为 require 不存在而抛 ReferenceError —— 整个文件能同时在浏览器和
		// node 里被加载，靠的就是这一行。
		const loaded = typeof require === 'function'

		const react = loaded ? require('react') : undefined

		const reactDom = loaded ? require('react-dom') : undefined

		const h = loaded ? react.createElement : undefined

		const portal = loaded ? reactDom.createPortal : undefined

		/**
		 * 宿主前端共享的 Markdown 基础件（与主聊天同一个实现）。拿不到时退回纯文本：
		 * 缩略面板是旁观者，不能因为宿主没暴露这个模块就整块白屏。
		 */
		const primitives = loaded
			? (() => {
				try {
					return require('@deepseek-ai/dsh-client-ui-primitives')
				} catch (error) {
					return undefined
				}
			})()
			: undefined

		// ===== net.js ==================================================

		/**
		 * 和 host 半说话的唯一出口：三个路由的地址、两个 fetch、一个 warn。
		 *
		 * 【为什么单独一份】以前三处各写一遍 `fetch(...).then(r => r.ok ? r.json() : reject)`，
		 * 三处的出错处理各不相同（一处吞掉、一处抛、一处 console.warn），加第四个路由时
		 * 还得挑一份抄。现在的约定只有一条：
		 *
		 *   **失败一律 throw**，要不要吞由调用方决定（画树的吞，上传图片的不吞）。
		 *
		 * host 那边的对应物是 `src/host/http.js`，两边的错误体格式都是 `{error: string}`。
		 */

		/** host 半三个路由的公共前缀。改路由只改这一行（host 的 `src/host/http.js` 里有同一个常量）。 */
		const API = '/plugins/dsh-chat-tree'

		/**
		 * 统一的告警。前缀固定成 `[dsh-chat-tree]`，好在一屏控制台里一眼捞出来是谁在叫。
		 * @param what - 人话，说清楚是哪件事没成
		 * @param error - 原始错误
		 */
		function warn(what, error) {
			console.warn(`[dsh-chat-tree] ${what}`, error)
		}

		/**
		 * 把答复解出来；HTTP 不是 2xx 就抛。
		 *
		 * 错误信息优先取 body 里的 `error` 字段 —— host 半出错时回的就是 `{error: '…'}`，
		 * 直接把那句话摆给用户看，比 "400" 有用得多。
		 * @param response - fetch 的答复
		 * @returns 解析好的 body
		 */
		async function unwrap(response) {
			const body = await response.json().catch(() => undefined)
			if (!response.ok) throw new Error((body && body.error) || `HTTP ${response.status}`)
			return body
		}

		/**
		 * 走不走 `remote-web-ui` 的 `/remote` 通道。
		 *
		 * 【为什么需要这个】host 半的三条路由现在问宿主的 `connection` 要判决，
		 * 那道闸是 **loopback-only** 的：Host 不是 127.0.0.1 / localhost 就直接 403。
		 * 手机在局域网里开的页面，Host 是局域网 IP —— 直连必然被拒。
		 *
		 * 宿主给这种情况留的路是 `remote-web-ui` 的 `/remote` 前缀：它做完配对校验，
		 * 再以 127.0.0.1 把请求重发进来，于是围栏自然过。那是个**通用前缀转发**
		 * （`/remote/<任意路径>`），不限于它自己那几条路由，我们直接借用即可 ——
		 * 不碰它任何内部 API。
		 *
		 * ⚠️ 不能改成"一上来就走 /remote"：桌面端（127.0.0.1）压根没装 remote-web-ui 时
		 *    那个前缀是 404。所以是**先直连，被拒了才换路，换成了就记住**。
		 */
		const REMOTE_PREFIX = '/remote'

		/** 已经确认要走 /remote 了吗。一旦为真就不再试直连。 */
		let viaRemote = false

		/**
		 * 现在该用哪个前缀。
		 *
		 * 给**不走 fetch 的东西**用 —— CSS `url(...)` 里的节点图片就是（`shapes.js` 的 `iconUrl`）。
		 * 那类请求没有重试的机会，只能沿用 `send()` 已经试出来的结论。
		 * 时序上够用：图片是在 `/outlines` 回来之后才画的，那时 `viaRemote` 已经定了。
		 * @returns '' 或 '/remote'
		 */
		function apiPrefix() {
			return viaRemote ? REMOTE_PREFIX : ''
		}

		/**
		 * `remote-web-ui` 的免 cookie 设备凭据。
		 *
		 * 它自己的 fetch 补丁只给**被它改写过**的请求加这个头，而 `/plugins/...` 不在它的
		 * 改写名单里 —— 我们自己拼的 `/remote/...` 因此拿不到。cookie 那条路通常够用
		 * （同源请求自带），这里是补上无痕模式/跨标签页那种只有 sessionStorage 的情形。
		 * 取不到就算了，配对校验自会说话。
		 * @returns 设备 id，没有就是 undefined
		 */
		function deviceId() {
			try {
				return globalThis.sessionStorage?.getItem('dsh-remote-device') || undefined
			} catch {
				return undefined
			}
		}

		/**
		 * 发一次请求；直连被围栏拒掉就改走 `/remote` 再试一次。
		 *
		 * 只对 401 / 403 重试 —— 那两个码才是"围栏说不行"。404 / 500 是别的毛病，
		 * 换条路也一样。重试只发生一次，成了就把 `viaRemote` 钉住，之后不再多跑一个来回。
		 * @param path - `API` 之后那一段
		 * @param init - fetch 的第二个参数
		 * @returns fetch 的答复
		 */
		async function send(path, init) {
			const device = deviceId()
			const go = (prefix) =>
				fetch(`${prefix}${API}${path}`, {
					...init,
					credentials: 'same-origin',
					headers: {
						...(init && init.headers),
						...(prefix !== '' && device !== undefined ? { 'x-dsh-remote-device': device } : {}),
					},
				})
			if (viaRemote) return go(REMOTE_PREFIX)
			const direct = await go('')
			if (direct.status !== 401 && direct.status !== 403) return direct
			const relayed = await go(REMOTE_PREFIX)
			if (relayed.ok) viaRemote = true
			// 换路也不行：把**直连**那份答复还回去。它的错误信息说的是真正的原因
			// （"没有登录凭据"），而 /remote 的 404 只会让人以为是路由写错了。
			return relayed.ok ? relayed : direct
		}

		/**
		 * GET 一个 JSON。
		 * @param path - `API` 之后那一段，比如 `/outlines`
		 * @param params - 查询串，值会自己 encode
		 * @returns 解析好的 body
		 */
		async function getJson(path, params) {
			const query = new URLSearchParams(params || {}).toString()
			return unwrap(await send(`${path}${query === '' ? '' : `?${query}`}`))
		}

		/**
		 * POST 一个 JSON。
		 * @param path - `API` 之后那一段，比如 `/shape`
		 * @param body - 会被 JSON.stringify 的东西
		 * @returns 解析好的 body
		 */
		async function postJson(path, body) {
			return unwrap(
				await send(path, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body),
				}),
			)
		}

		// ===== theme.js ================================================

		/**
		 * 现在是亮色还是暗色。
		 *
		 * 宿主（dsh-client-ui-theme）把暗色标在 **`body[data-ds-dark-theme]`** 上，
		 * 一整套 `--dsw-alias-*` 变量跟着换。中性色我们直接引用那些变量，所以**不需要**
		 * 知道明暗；但**角色色**（普通/当前/压缩/空节点）要参与 `rgba()` 运算，
		 * CSS 变量算不了，只能自己按明暗挑一套真实色值 —— 这个文件就为这件事存在。
		 *
		 * ⚠️ 别改成 `matchMedia('(prefers-color-scheme: dark)')`：宿主的主题是**可以手动
		 *    指定**的（设置里选浅色/深色/跟随系统），跟系统偏好不一定一致。以 body 上那个
		 *    属性为准才是宿主说了算。
		 */

		/** 宿主标记暗色的那个属性。 */
		const DARK_ATTRIBUTE = 'data-ds-dark-theme'

		/**
		 * 此刻是不是暗色。
		 * @returns 是否暗色；在 node 里（离线测试）恒为 true，走默认那套
		 */
		function isDark() {
			if (typeof document === 'undefined' || document.body === null || document.body === undefined) return true
			if (typeof document.body.hasAttribute !== 'function') return true
			return document.body.hasAttribute(DARK_ATTRIBUTE)
		}

		/**
		 * 跟着宿主主题走。用户在设置里切明暗时**立刻**重画，不用刷新页面。
		 * @returns 是否暗色
		 */
		function useColorScheme() {
			const [dark, setDark] = react.useState(isDark)
			react.useEffect(() => {
				if (typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.body) return undefined
				const check = () => setDark((was) => (was === isDark() ? was : isDark()))
				const observer = new MutationObserver(check)
				observer.observe(document.body, { attributes: true, attributeFilter: [DARK_ATTRIBUTE] })
				check()
				return () => observer.disconnect()
			}, [])
			return dark
		}

		// ===== pointer.js ==============================================

		/**
		 * 这台设备**怎么指**：有没有悬停、点一下算什么、以及 WebKit 上那几条必须补的样式。
		 *
		 * 【为什么要有这个文件】整条导轨的交互原本只建立在 `mousemove` 上 ——
		 * 鼠标滑到点上出卡片，卡片上再按 ＋ / ☆ / ⇥。这套在 Windows + Chrome 和
		 * macOS + 触控板上都成立（触控板照样发 mousemove），但在 **iPad / iPhone
		 * 以及带触摸屏的 Windows 本**上完全不成立：手指没有"滑过"这个状态，
		 * 于是点一下节点＝直接跳走，卡片永远开不出来 —— 分支、收藏、改名、合并、
		 * 分离这五件事一件也够不着，插件退化成一张只能点的静态图。
		 *
		 * 【思路】不去猜"是不是 iOS"（UA 嗅探在 iPad 上本来就分不清），
		 * 而是问浏览器**这块屏能不能悬停**：`(hover: hover)`。
		 * 能悬停 → 原样走 hover intent，一个字节的行为都不变；
		 * 不能悬停 → 换成"点一下开卡片，再点一下才跳"（就是 iOS 自己对 :hover 的那套语义）。
		 *
		 * ⚠️ 别改成 `'ontouchstart' in window`：现在的 Chrome 桌面版也有这个属性，
		 *    而 Surface 这类设备是**两种指针都有**，需要跟着用户当下用哪只手实时切换 ——
		 *    matchMedia 会在切换时发 change 事件，这正是我们要的。
		 */

		/** 判据：这块屏的主指针能不能悬停。 */
		const HOVER_QUERY = '(hover: hover)'

		/**
		 * 此刻能不能悬停。
		 *
		 * 查不出来（老浏览器、node 里跑测试）一律当**能** —— 宁可退回原来那套鼠标交互，
		 * 也不要在桌面上误判成触摸，把"滑过出卡片"改成"要点两下"。
		 * @returns 能悬停返回 true
		 */
		function hasHover() {
			if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
			try {
				return window.matchMedia(HOVER_QUERY).matches
			} catch {
				return true
			}
		}

		/**
		 * 跟着设备走的"能不能悬停"。二合一本子上插拔键盘、iPad 接妙控板都会实时切换。
		 * @returns 能悬停返回 true
		 */
		function useHover() {
			const [able, setAble] = react.useState(hasHover)
			react.useEffect(() => {
				if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
				let media
				try {
					media = window.matchMedia(HOVER_QUERY)
				} catch {
					return undefined
				}
				const check = () => setAble((was) => (was === media.matches ? was : media.matches))
				check()
				// ⚠️ Safari 13 及更早只有 addListener，没有 addEventListener。
				//    直接调 addEventListener 会抛，整个 Rail 跟着白屏。
				if (typeof media.addEventListener === 'function') {
					media.addEventListener('change', check)
					return () => media.removeEventListener('change', check)
				}
				if (typeof media.addListener === 'function') {
					media.addListener(check)
					return () => media.removeListener(check)
				}
				return undefined
			}, [])
			return able
		}

		/**
		 * 触摸设备上，点一下某个节点该干嘛。
		 *
		 * 这是 `hoverNext` 的触摸版孪生：那边回答"鼠标压着谁的时候换不换卡片"，
		 * 这边回答"手指戳下去是开卡片还是真跳过去"。
		 *
		 * ⚠️ 必须是**两下**。一下就跳的话卡片没有任何机会出现（原来的毛病）；
		 *    而一下只开卡片、永远不跳，又会让"点节点＝滚到那一轮"这个最常用的动作
		 *    平白多一步。所以：第一下把卡片开在这个点上（顺便把 ＋ ☆ 送到手边），
		 *    第二下**戳同一个点**才跳 —— 和 iOS 自己处理 :hover 菜单的规矩一致，
		 *    不用教。
		 * @param hovered - 卡片现在停在哪个点；null = 卡片没开
		 * @param node - 手指戳的那个点
		 * @returns 'go' 真的跳过去 / 'open' 先把卡片开出来
		 */
		function tapNext(hovered, node) {
			return hovered === node && hovered !== null && hovered !== undefined ? 'go' : 'open'
		}

		/**
		 * 任何能点的东西都该带上这两条 —— **连带文字一起的面板也能用**。
		 *
		 * · `touchAction: 'manipulation'` —— 关掉双击缩放。**重点不是缩放**：
		 *   Safari 为了等"你是不是还要点第二下"，会把 click 压后约 300ms 才派发，
		 *   于是每个按钮手感都发黏。顺带它让卡片上的"双击展开"真的能用 ——
		 *   否则那两下被浏览器当成缩放手势吃掉，`dblclick` 根本不发。
		 * · `WebkitTapHighlightColor` —— iOS 默认给可点元素盖一层灰方块，
		 *   盖在 11px 的小圆点上就是糊的一坨。
		 */
		const NO_ZOOM = {
			touchAction: 'manipulation',
			WebkitTapHighlightColor: 'transparent',
		}

		/**
		 * 纯按钮／纯图形用这一套：`NO_ZOOM` 再加上"别让手指选中它"。
		 *
		 * ⚠️ **别往含 `<input>` 的容器上招呼**。iOS 上祖先的 `-webkit-user-select: none`
		 *    会连输入框里的文字一起变得选不中，改名框就没法放光标、没法全选重打了。
		 *    所以卡片外壳只用 `NO_ZOOM`，这一套只给按钮和节点本身。
		 *
		 * · `WebkitTouchCallout` —— 长按不再弹"拷贝 / 共享"那张系统菜单。
		 *   导轨上手指难免多停一会儿，弹一次就把卡片挤没了。
		 * · `WebkitUserSelect` —— Safari 16.4 之前不认不带前缀的 `userSelect`，
		 *   而 **React 的内联样式不会自动补前缀**。不补的话，手指在导轨上一划
		 *   就选中一片文字，还会弹出两个选择手柄。
		 */
		const TAPPABLE = Object.assign({
			WebkitTouchCallout: 'none',
			WebkitUserSelect: 'none',
			userSelect: 'none',
		}, NO_ZOOM)

		/**
		 * 鼠标此刻到底在不在导轨（含浮在旁边的详情卡）上面。
		 *
		 * 【为什么不能只信 mouseleave】卡片里点一下会改版式 —— 收藏图标那排消失、导轨变宽变窄、
		 * 卡片竖直居中所以变矮就等于内容在鼠标底下挪走。鼠标一动没动，浏览器照样派一个
		 * `mouseleave` 过来。只信它的话，点一下"取消收藏"卡片就自己收了（John 报的）。
		 *
		 * 判法是**回到现场问一句**：这个坐标上最上面的那个元素，还是不是导轨的子孙。
		 * 用 DOM 包含关系而不是矩形：卡片浮在导轨框的左边、几何上在框外，但它是导轨的子孙。
		 *
		 * ⚠️ 还没收到过 mousemove（`at` 是 null）时返回 `false` —— 也就是"该关就关"。
		 *    反过来会让卡片在鼠标从没进过页面时永远关不掉。
		 * @param shell - 导轨最外层元素
		 * @param at - 最近一次鼠标位置 `{x, y}`，没有就是 null
		 * @param probe - `(x, y) => 那个位置最上面的元素`，缺省用 document.elementFromPoint
		 * @returns 鼠标还在导轨上吗
		 */
		function overRail(shell, at, probe) {
			if (shell === null || shell === undefined) return false
			if (at === null || at === undefined) return false
			const pick = typeof probe === 'function'
				? probe
				: typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
					? (x, y) => document.elementFromPoint(x, y)
					: undefined
			if (pick === undefined) return false
			const hit = pick(at.x, at.y)
			if (hit === null || hit === undefined) return false
			return typeof shell.contains === 'function' && shell.contains(hit)
		}

		// ===== labels.js ===============================================

		/**
		 * 节点上的用户标注：**改名**、**收藏**、收藏图标、收藏颜色。
		 *
		 * 落盘在宿主那边（`$DSH_HOME/plugins/dsh-chat-tree/labels.json`，见 src/host/labels.js），
		 * 换浏览器、上手机都还在。这里的 localStorage 只是**缓存**：每次拉到 `/outlines`
		 * 就用宿主那份盖一遍（adoptLabels），写的时候本地先改、再把补丁 POST 给宿主。
		 * 宿主是空的而本地有货（老版本留下的）→ 把本地整份送上去一次（seedFromLocal）。
		 *
		 * 两者的键都是**节点 key**（`<sessionId>:<turn>`，树根是 `root:<树根会话 id>`，见 tree.js），
		 * 所以改名和收藏天然对齐到同一个点上。
		 */


		/**
		 * 老版本的树根 key：所有树共用一个裸 `root`，给一棵树的空节点起的名字会出现在每棵树上。
		 * 读的时候直接扔掉，**不迁移** —— 那条当初是给哪棵树起的已经无从得知；宿主 labels.json 里留着无害。
		 * @param key - 节点 key
		 * @returns 是不是该扔掉的老条目
		 */
		const isLegacyRoot = (key) => key === ROOT_KEY

		const LS_KEY = 'dsh-chat-tree.labels'

		/** 把补丁送给宿主。失败只记一笔：本地缓存已经改了，界面照常。 */
		function push(patch) {
			postJson('/labels', patch).catch((error) => warn('标注没存到宿主，只留在了本浏览器', error))
		}

		const setItem = (key, value) => {
			try {
				localStorage.setItem(key, JSON.stringify(value))
			} catch {
				/* 存不下就算了 */
			}
		}

		/**
		 * 用宿主那份盖掉本地缓存。宿主没给（老版本 host）就什么都不做。
		 * @param doc - `/outlines` 里带来的 `labels`
		 */
		function adoptLabels(doc) {
			if (doc === null || typeof doc !== 'object' || doc.version !== 1) return
			if (seedFromLocal(doc)) return // 本地的更全，送上去，别用空的把它盖掉
			setItem(LS_KEY, doc.labels || {})
			setItem(FAVORITES_KEY, Array.isArray(doc.favorites) ? doc.favorites : [])
			setItem(FAVICONS_KEY, doc.favIcons || {})
			setItem(FAVCOLORS_KEY, doc.favColors || {})
		}

		/**
		 * 宿主空、本地有 → 把本地整份送上去。只在这一种情况下做，做过一次就不再做。
		 * @param doc - 宿主那份
		 * @returns 是否送了
		 */
		function seedFromLocal(doc) {
			const hostEmpty = Object.keys(doc.labels || {}).length === 0 && (doc.favorites || []).length === 0
				&& Object.keys(doc.favIcons || {}).length === 0 && Object.keys(doc.favColors || {}).length === 0
			if (!hostEmpty) return false
			const labels = readLabels()
			const favorites = readFavorites()
			const favIcons = readFavIcons()
			const favColors = readFavColors()
			if (Object.keys(labels).length === 0 && favorites.size === 0 && Object.keys(favIcons).length === 0 && Object.keys(favColors).length === 0) return false
			const patch = { labels, favorites: {}, favIcons, favColors }
			for (const key of favorites) patch.favorites[key] = true
			push(patch)
			return true
		}

		/** 收藏清单存哪。和改名分开存：改名是一张字典，收藏是一个集合，混在一起迟早要判类型。 */
		const FAVORITES_KEY = 'dsh-chat-tree.favorites'

		/** @returns {Record<string,string>} */
		function readLabels() {
			try {
				const raw = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}
				if (typeof raw !== 'object' || Array.isArray(raw)) return {}
				const out = {}
				for (const [key, value] of Object.entries(raw)) if (!isLegacyRoot(key)) out[key] = value
				return out
			} catch {
				return {}
			}
		}

		/**
		 * @param key - `<sessionId>:<turn>` 或 `root:<树根会话 id>`
		 * @param value - 名字；空串 = 删除，回到默认
		 */
		function writeLabel(key, value) {
			const all = readLabels()
			if (value) all[key] = value
			else delete all[key]
			setItem(LS_KEY, all)
			push({ labels: { [key]: value || '' } })
		}

		// ===== 收藏 =====
		//
		// 存盘格式是个**字符串数组**（不是 `{key: true}`）：它本来就是个集合，
		// 存成字典的话早晚有人写出 `favorites[key] === false` 这种"取消收藏"的假动作，
		// 于是清单里躺满了取消过的键。数组里没有就是没有。

		/**
		 * 收藏清单。
		 * @returns 节点 key 的集合
		 */
		function readFavorites() {
			try {
				const raw = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]')
				return new Set(Array.isArray(raw) ? raw.filter((item) => typeof item === 'string' && item.length > 0 && !isLegacyRoot(item)) : [])
			} catch {
				return new Set()
			}
		}

		/**
		 * 加一个 / 去一个之后的清单。**纯函数**，不碰 localStorage ——
		 * 存盘那一下没法在 node 里测，集合算术可以。
		 * @param current - 现在的集合
		 * @param key - 节点 key
		 * @param on - true 收藏、false 取消
		 * @returns 新集合（不改原来那个）
		 */
		function nextFavorites(current, key, on) {
			const next = new Set(current || [])
			if (typeof key !== 'string' || key.length === 0) return next
			if (on) next.add(key)
			else next.delete(key)
			return next
		}

		/**
		 * 收藏 / 取消收藏并存盘。
		 * @param key - 节点 key
		 * @param on - true 收藏、false 取消
		 * @returns 新集合
		 */
		function writeFavorite(key, on) {
			const next = nextFavorites(readFavorites(), key, on)
			setItem(FAVORITES_KEY, [...next])
			push({ favorites: { [key]: on === true } })
			return next
		}

		// ===== 收藏用哪个图标 =====
		//
		// 和收藏清单**分开存**，理由和当初把收藏从 labels 里拆出来一样：
		// 清单是个集合，图标是张字典，混在一起迟早要判类型。
		// 而且取消收藏时**故意不删图标** —— 取消再收藏回来，还是上次那个图标，
		// 不用重挑一遍。一个字符串的代价，换掉一次"我刚才选的呢"。

		/** 收藏图标存哪。值是形状值：预设 id / `char:<字>` / `img:<id>`。 */
		const FAVICONS_KEY = 'dsh-chat-tree.favicons'

		/**
		 * 每个收藏点自己挑的图标。
		 * @returns {Record<string,string>} 节点 key → 形状值；没挑过的不在里面
		 */
		function readFavIcons() {
			try {
				const raw = JSON.parse(localStorage.getItem(FAVICONS_KEY) || '{}')
				if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
				const out = {}
				for (const [key, value] of Object.entries(raw)) {
					if (typeof value === 'string' && value.length > 0 && !isLegacyRoot(key)) out[key] = value
				}
				return out
			} catch {
				return {}
			}
		}

		/**
		 * 挑一个 / 恢复默认之后的字典。**纯函数**，不碰 localStorage。
		 * @param current - 现在的字典
		 * @param key - 节点 key
		 * @param value - 形状值；空串 / `star` = 恢复默认，直接把这一条删掉
		 * @returns 新字典（不改原来那个）
		 */
		function nextFavIcons(current, key, value) {
			const next = Object.assign({}, current || {})
			if (typeof key !== 'string' || key.length === 0) return next
			const want = typeof value === 'string' ? value.trim() : ''
			// ⚠️ 恢复默认是**删掉这一条**，不是存一个 'star'。存进去的话，哪天默认记号
			//    换了样子，所有"没改过"的点会被这条陈年记录钉在旧样子上。
			if (want === '' || want === 'star') delete next[key]
			else next[key] = want
			return next
		}

		/**
		 * 挑图标并存盘。
		 * @param key - 节点 key
		 * @param value - 形状值；空串 = 恢复默认
		 * @returns 新字典
		 */
		function writeFavIcon(key, value) {
			const next = nextFavIcons(readFavIcons(), key, value)
			setItem(FAVICONS_KEY, next)
			push({ favIcons: { [key]: typeof value === 'string' ? value : '' } })
			return next
		}

		// ===== 收藏用什么颜色 =====
		//
		// ⚠️ 这条推翻了原来"收藏恒为那个黄"的硬规矩。当初的理由是"颜色一旦可配，
		//    '哪个是收藏'这件一眼能扫出来的事就失效了"，现在仍然成立 —— 所以
		//    **默认还是那个黄**，这里存的只是用户显式改过的那几个。没改过的不在字典里。
		//
		// 和图标分开存，理由和图标当初从收藏清单里拆出来一样：一张字典存一件事。
		// 取消收藏同样**不删颜色**，收藏回来还是上次那个。

		/** 收藏颜色存哪。值是 `#rrggbb`。 */
		const FAVCOLORS_KEY = 'dsh-chat-tree.favcolors'

		/** 认不认这个颜色。只收六位十六进制 —— 它要直接进 CSS，认宽了等于开个注入口子。 */
		function isColor(value) {
			return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
		}

		/**
		 * 每个收藏点自己挑的颜色。
		 * @returns {Record<string,string>} 节点 key → `#rrggbb`；没改过的不在里面
		 */
		function readFavColors() {
			try {
				const raw = JSON.parse(localStorage.getItem(FAVCOLORS_KEY) || '{}')
				if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
				const out = {}
				for (const [key, value] of Object.entries(raw)) {
					if (isColor(value) && !isLegacyRoot(key)) out[key] = value.toLowerCase()
				}
				return out
			} catch {
				return {}
			}
		}

		/**
		 * 改一个 / 恢复默认之后的字典。**纯函数**，不碰 localStorage。
		 * @param current - 现在的字典
		 * @param key - 节点 key
		 * @param value - `#rrggbb`；空串 / 认不得的值 = 恢复默认，把这一条删掉
		 * @returns 新字典（不改原来那个）
		 */
		function nextFavColors(current, key, value) {
			const next = Object.assign({}, current || {})
			if (typeof key !== 'string' || key.length === 0) return next
			// ⚠️ 恢复默认是**删掉这一条**，不是存一个黄色。存进去的话，哪天默认色换了，
			//    所有"没改过"的点会被这条陈年记录钉在旧颜色上（和 nextFavIcons 同一条）。
			if (!isColor(value)) delete next[key]
			else next[key] = value.toLowerCase()
			return next
		}

		/**
		 * 挑颜色并存盘。
		 * @param key - 节点 key
		 * @param value - `#rrggbb`；空串 = 恢复默认
		 * @returns 新字典
		 */
		function writeFavColor(key, value) {
			const next = nextFavColors(readFavColors(), key, value)
			setItem(FAVCOLORS_KEY, next)
			push({ favColors: { [key]: typeof value === 'string' ? value : '' } })
			return next
		}

		// ===== tree.js =================================================

		/**
		 * 一棵树由哪些会话组成 —— 过滤、归组、以及节点上能做什么。
		 *
		 * 这里全是**纯函数**，不碰 react、不碰 fetch，离线测试直接 import 就能跑。
		 * 数据流：host 的 /outlines → visibleTree（扣归档）→ conversationOf（只留当前那棵树）
		 * → 交给 graph.js 摊成节点。
		 */


		// ===== 节点 key：全插件唯一的"一个节点"的写法 =====
		//
		// 一个节点 = (会话, 该会话自己的第几轮)，写成 `<sessionId>:<turn>`；树根那个空节点
		// 没有轮次，写成 `root:<树根会话 id>`。localStorage 的改名表、shape.json 的 detached 清单、
		// buildGraph 的 nodeOf 索引用的都是它，所以**只准从这几个函数里出**，
		// 别再有别处手拼 `${id}:${turn}`。
		//
		// ⚠️ 树根 key 曾经是常量 `root`，所有树共用 —— 给一棵树的空节点改名 / 收藏，
		//    别的树的空节点全跟着变（John 2026-10-04 报的）。现在按树区分，`ROOT_KEY` 只剩前缀的用处。

		/** 树根 key 的前缀。**不是**任何一个节点的 key —— 判"是不是树根"用 `isRootKey`。 */
		const ROOT_KEY = 'root'

		/**
		 * 沿父链往上走，能不能碰到一个在 `visible` 里的会话。
		 *
		 * 子代理分叉默认不在可见集里（它们不在侧栏列表里），但如果它的祖先会话可见，
		 * 整条子代理支线也要画出来（只读）。带防环 guard：手改坏的 shape / 循环 parentId
		 * 不能把建图或可见性判断挂死。
		 * @param session - 待检查的会话记录
		 * @param visible - 可见会话 id 集合
		 * @param byId - 会话 id → 会话记录
		 * @returns 自己或祖先在 visible 里就是 true
		 */
		function reachesVisibleAncestor(session, visible, byId) {
			if (session === null || typeof session !== 'object' || !(visible instanceof Set)) return false
			const lookup = (id) => {
				if (byId instanceof Map) return byId.get(id)
				if (byId !== null && typeof byId === 'object') return byId[id]
				return undefined
			}
			const seen = new Set()
			let at = session
			while (at !== null && at !== undefined && typeof at === 'object') {
				const id = at.id
				if (typeof id !== 'string' || seen.has(id)) return false
				seen.add(id)
				if (visible.has(id)) return true
				if (typeof at.parentId !== 'string') return false
				at = lookup(at.parentId)
			}
			return false
		}

		/**
		 * 某棵树的树根空节点 key。
		 * @param sessionId - 这棵树的树根会话 id（合并过的树用被并进去那棵的，即 `treeOf` 给的编号）
		 * @returns `root:<sessionId>`
		 */
		function rootKeyOf(sessionId) {
			return `${ROOT_KEY}:${sessionId}`
		}

		/**
		 * 是不是树根空节点的 key。
		 * @param key - 节点 key
		 * @returns 是 `rootKeyOf` 造出来的就 true；老数据里的裸 `root` 也算（读标注时靠它扔掉）
		 */
		function isRootKey(key) {
			return typeof key === 'string' && (key === ROOT_KEY || key.startsWith(`${ROOT_KEY}:`))
		}

		// ===== 会话列表：两代宿主的差异在这儿抹平 =====
		//
		// `ctx.sessions.list` 的快照 `{ids, byId}` 两代都有，差的是两件事：
		//   · 当前会话：0.1.5 直接给 `current`；0.2 没有这个字段，改成列表项上的
		//     `retainedBy.mainView > 0`（宿主自己的 ui-session 也是这么判的）。
		//   · 跑完未读：0.1.5 在列表项的 `completed`；0.2 挪到 `uiSession.sessionStatus`
		//     那张 `Map<id, {running, completionUnread}>` 里。
		// 下面两个函数把这些揉回 0.1.5 的形状，别处（rail / sidebar / graph）一律按老形状读。

		/**
		 * 当前会话 id。
		 * @param listState - `ctx.sessions.list` 的快照
		 * @returns 会话 id；没有当前会话就 undefined
		 */
		function currentOf(listState) {
			if (!listState) return undefined
			if (typeof listState.current === 'string') return listState.current
			const byId = listState.byId || {}
			for (const id of listState.ids || []) {
				const kept = byId[id] && byId[id].retainedBy
				if (kept && typeof kept === 'object' && kept.mainView > 0) return id
			}
			return undefined
		}

		/**
		 * 把 0.2 的状态表并进列表项：有表就按表填 `running` / `completed`，没有原样返回。
		 * @param listState - `ctx.sessions.list` 的快照
		 * @param statuses - `uiSession.sessionStatus` 的快照（Map），0.1.5 上是 undefined
		 * @returns 同形状的快照；没有状态表时**就是传进来的那个对象**（引用不变，别处的 memo 才不会白刷）
		 */
		function withStatus(listState, statuses) {
			if (!listState || !statuses || typeof statuses.get !== 'function' || statuses.size === 0) return listState
			const byId = Object.assign({}, listState.byId || {})
			let changed = false
			for (const [id, status] of statuses) {
				const item = byId[id]
				if (item === undefined || !status) continue
				// 宿主自己的写法是 `status.running ?? item.running`：状态表还没见过这条会话时不盖列表项
				const running = status.running === undefined ? item.running === true : status.running === true
				const completed = status.completionUnread === true
				if (item.running === running && (item.completed === true) === completed) continue
				byId[id] = Object.assign({}, item, { running }, completed ? { completed: true } : {})
				if (!completed) delete byId[id].completed
				changed = true
			}
			return changed ? Object.assign({}, listState, { byId }) : listState
		}

		/**
		 * 拼一个节点 key。
		 * @param sessionId - 会话 id
		 * @param turn - 会话内的轮次号
		 * @returns `<sessionId>:<turn>`
		 */
		function keyOf(sessionId, turn) {
			return `${sessionId}:${turn}`
		}

		// ===== 形状补丁：改树形只有这几种动作 =====
		//
		// host 的 `/shape` 收的是 `{session, group?, detach?, adopt?}`，其中 `session` 这个字段
		// **在不同动作里含义不同**（合并 / 认领时是会话 id，剪边时是节点 key）—— host 半刻意
		// 不解析它，好让 key 的格式将来能改。代价是调用方手拼补丁时很容易拼错，
		// 所以补丁一律由下面这张表造，Rail 里不许再出现字面量补丁。

		/** 改树形的几种动作。每一个都返回一个能直接喂给 `api.reshape` 的补丁。 */
		const shapeOps = {
			/**
			 * 把一棵树整个并进另一棵。
			 * @param treeRoot - 被合并那棵树的**树根会话 id**
			 * @param into - 目标树的编号
			 */
			merge: (treeRoot, into) => ({ session: treeRoot, group: into }),
			/**
			 * 把合进来的那棵树拆回独立的一棵。
			 * @param treeRoot - 它的树根会话 id
			 */
			unmerge: (treeRoot) => ({ session: treeRoot, group: '' }),
			/**
			 * 剪断一个节点和它父亲的连接，自成一棵树。
			 * @param nodeKey - 剪点的节点 key（必须是 `cutPointOf` 算出来的那个）
			 */
			cut: (nodeKey) => ({ session: nodeKey, detach: true }),
			/**
			 * 把剪出去的支线接回来。
			 * @param nodeKey - 剪缝所在的节点 key
			 */
			heal: (nodeKey) => ({ session: nodeKey, detach: false }),
			/**
			 * 让一条**新会话**归到某棵拆出去的树。
			 *
			 * 拆出去的树里，根到剪点父亲那段前缀是**照抄**的 —— 那几个节点仍然属于旧会话。
			 * 在前缀上按 ＋ 开出来的分支，父亲是旧会话、岔路点在前缀段，按血缘算自然落回旧树
			 * （youli42 报的 issue #4）。所以新会话一出生就要登记"我归剪点那棵"。
			 * @param sessionId - 新会话 id
			 * @param cutKey - 那棵树的剪点节点 key（`buildGraph` 返回的 `owner`）
			 */
			adopt: (sessionId, cutKey) => ({ session: sessionId, adopt: cutKey }),
			/**
			 * 撤销认领：这条会话回到按血缘算的那棵树。
			 * @param sessionId - 会话 id
			 */
			disown: (sessionId) => ({ session: sessionId, adopt: '' }),
		}

		/**
		 * 按可见集过滤，并把"父亲被归档"的孤儿重接到最近的可见祖先。
		 *
		 * 小例子：A ← B ← C，B 被归档 → 剩 {A, C}，C 沿原链上溯到 A → 重接成 A ← C。
		 * 树仍是一棵，而不是裂成两棵。
		 * @param all - host 返回的全部分支（含已归档）
		 * @param visible - 可见 sessionId 集合
		 */
		function visibleTree(all, visible) {
			const byId = indexOf(all)
			return all
				.filter((item) => visible.has(item.id))
				.map((item) => {
					let parent = item.parentId
					const guard = new Set()
					while (parent !== undefined && !visible.has(parent) && byId.has(parent) && !guard.has(parent)) {
						guard.add(parent)
						parent = byId.get(parent).parentId
					}
					return Object.assign({}, item, { parentId: parent !== undefined && visible.has(parent) ? parent : undefined })
				})
		}

		/**
		 * 某条会话所在那棵树的编号。
		 *
		 * 先顺着 parentId 爬到树根（被"分离"的会话在 visibleTree 里已经断了父链，
		 * 自然就是自己的根），再看这个根有没有被登记进别人的组。
		 * @param byId - id → 会话
		 * @param groupOf - 登记表 `{sessionId: groupId}`
		 * @param id - 会话 id
		 * @returns 树编号；查不到返回 undefined
		 */
		function treeOf(byId, groupOf, id) {
			let root
			const seen = new Set()
			for (let node = byId.get(id); node !== undefined && !seen.has(node.id); node = byId.get(node.parentId)) {
				seen.add(node.id)
				root = node
			}
			if (root === undefined) return undefined
			return (groupOf && groupOf[root.id]) || root.id
		}

		/**
		 * 把会话列表变成 `treeOf` 要的那张索引表。
		 *
		 * 单独抽出来是因为它在四个地方各建了一遍，其中两处还是直接写在渲染里的
		 * `new Map(all.map((item) => [item.id, item]))` —— 一眼看不出那是张什么表。
		 * @param sessions - 会话列表
		 * @returns id → 会话
		 */
		function indexOf(sessions) {
			return new Map((sessions || []).map((item) => [item.id, item]))
		}

		/**
		 * `treeOf` 的顺手版：直接给会话列表，不用自己建索引。
		 * 一次只问一个会话时用它；要连问很多个就自己 `indexOf` 一次再反复调 `treeOf`。
		 * @param sessions - 会话列表
		 * @param groupOf - 登记表
		 * @param id - 会话 id
		 * @returns 树编号
		 */
		function treeOfSession(sessions, groupOf, id) {
			return treeOf(indexOf(sessions), groupOf, id)
		}

		/**
		 * 本 cwd 下**别的**对话，供「合并」挑。
		 *
		 * 合并是整棵树对整棵树的，所以这里按树归并，一棵树只出现一次。
		 * 合并结果不需要指定"接到哪个节点"：两棵树的节点互不相同，合完就是
		 * 各自的链并排挂在同一个空根下 —— 谁合进谁，结果都是确定的。
		 * @param sessions - 本 cwd 下全部可见分支（已过 visibleTree）
		 * @param currentId - 当前会话
		 * @param groupOf - 登记表
		 * @returns `[{tree, root, title, turns, joined, blocked}]`，按创建时间排
		 */
		function mergeTargets(sessions, currentId, groupOf) {
			const byId = indexOf(sessions)
			const mine = treeOf(byId, groupOf, currentId)
			const own = (item) => (item.turns || []).filter((entry) => !entry.inherited).length
			const trees = new Map()
			// 一棵树只要有**任何一条分支**在跑就不能合并。整棵树是一起并过来的，
			// 只看被点中那条分支的话，"跑着的那条"照样会被顺手带进来。
			const running = new Set()
			for (const item of sessions) {
				const tree = treeOf(byId, groupOf, item.id)
				if (tree === undefined) continue
				if (item.running === true) running.add(tree)
			}
			for (const item of sessions) {
				const tree = treeOf(byId, groupOf, item.id)
				if (tree === undefined || tree === mine) continue
				const seat = trees.get(tree)
				if (seat === undefined) trees.set(tree, { tree, root: item.id, title: item.title, turns: own(item), at: item.createdAt || 0 })
				else {
					seat.turns += own(item)
					if ((item.createdAt || 0) < seat.at) Object.assign(seat, { root: item.id, title: item.title, at: item.createdAt || 0 })
				}
			}
			// 已经合进来的那些：登记表里指着我这棵树的，拆得回去
			const joined = []
			for (const [key, value] of Object.entries(groupOf || {})) {
				if (value !== mine || !byId.has(key)) continue
				const item = byId.get(key)
				joined.push({ tree: key, root: key, title: item.title, turns: own(item), at: item.createdAt || 0, joined: true })
			}
			const mineBusy = running.has(mine)
			return [...joined, ...trees.values()]
				.map((one) => Object.assign(one, { blocked: blockedWhy(mineBusy, running.has(one.tree)) }))
				.sort((left, right) => left.at - right.at)
		}

		/**
		 * 不能合并的话，原因是什么人话。
		 *
		 * 现在只有一种：有一头还在跑。**合并本身不危险**（只写 shape.json，不碰对话），
		 * 但正在跑的那棵树形状算不准 —— 它的撤回记录这会儿读不了（见 src/host/rewind.js），
		 * 刚合进来就画错更难解释。等跑完再合，一切都是确定的。
		 * @param mineBusy - 当前这棵树在跑
		 * @param theirsBusy - 对方那棵树在跑
		 * @returns 原因；能合并就是空串
		 */
		function blockedWhy(mineBusy, theirsBusy) {
			if (theirsBusy && mineBusy) return '两边都还在运行，跑完再合'
			if (theirsBusy) return '这条对话还在运行，跑完再合'
			if (mineBusy) return '当前对话还在运行，跑完再合'
			return ''
		}

		/**
		 * 当前该画出来的那棵树。
		 *
		 * 同一棵树 = 树根相同，**或者**树根被显式登记进了同一组。
		 *
		 * ⚠️ 别改成"整个 cwd 全要"。那样 a/b/c 三条互不相干的对话会挤在一个空节点下面，
		 *    实测 16 条对话把导轨撑到 326px。分组必须是**主动登记**的：
		 *    只有在空节点上按 ＋ 开出来的新对话才登记进当前这棵树（见 onFork）。
		 * @param sessions - 本 cwd 下全部可见分支（已过 visibleTree）
		 * @param currentId - 当前会话
		 * @param groupOf - 登记表
		 * @returns 这棵树里的分支
		 */
		function conversationOf(sessions, currentId, groupOf) {
			const byId = indexOf(sessions)
			const mine = treeOf(byId, groupOf, currentId)
			if (mine === undefined) return []
			return sessions.filter((item) => treeOf(byId, groupOf, item.id) === mine)
		}

		/**
		 * 某个会话属于哪个工作区。
		 *
		 * 侧栏的分组按 `workspace.sessionIds` 这张显式成员表算，不是按 cwd。
		 * @param state - `ctx.workspaces` 的快照 `{items, archivedSessionIds}`
		 * @param sessionId - 会话 id
		 * @returns workspaceId，查不到就 undefined
		 */
		function workspaceOf(state, sessionId) {
			const hit = ((state && state.items) || []).find((item) => (item.sessionIds || []).includes(sessionId))
			return hit === undefined ? undefined : hit.workspaceId
		}

		/**
		 * 在某个节点上点"分离"，实际该剪在哪。
		 *
		 * **不是剪在你点的那个节点上。** 一路往上走，只要父亲只有这一个孩子就继续往上，
		 * 直到撞见一个有多个孩子的父亲 —— 剪点就是它底下的那个节点。
		 *
		 * 小例子：1 → 2 → {3 → 5, 4 → 6}，在 6 上点分离。
		 *   6 的父亲 4 只有一个孩子 → 上移；4 的父亲 2 有两个孩子 → 停，剪点是 **4**。
		 *   新树 = 1-2-4-6，旧树 = 1-2-3-5。
		 * ⚠️ 剪在 6 上的话，4 会留在旧树里，两棵树看起来"没同步"（踩过）。
		 * @param node - 被点的节点
		 * @returns 该剪的节点；一路到根都没岔路就 undefined（这时也不该给按钮）
		 */
		function cutPointOf(node) {
			let at = node
			while (at.parent !== undefined && at.parent.children.length === 1) at = at.parent
			return at.parent === undefined ? undefined : at
		}

		/**
		 * 把存盘的 `detached` 翻成一组**节点 key**。
		 *
		 * 现在剪的是图上的边，所以记的是 `<会话>:<轮次>`。早先记的是纯会话 id
		 * （那一版只会剪"fork 出来的新会话"），遇到就翻成它第一个自有轮次的节点，
		 * 免得你之前拆过的东西悄悄失效。
		 * @param detached - 存盘的清单
		 * @param sessions - 本树的分支，用来给老格式找落点
		 * @returns 节点 key 集合
		 */
		function cutSet(detached, sessions) {
			const out = new Set()
			for (const item of detached || []) {
				if (typeof item !== 'string' || item.length === 0) continue
				if (item.includes(':')) {
					out.add(item)
					continue
				}
				const session = (sessions || []).find((one) => one.id === item)
				const first = session && (session.turns || []).find((entry) => !entry.inherited)
				if (first !== undefined) out.add(keyOf(item, first.turn))
			}
			return out
		}

		/**
		 * 在某个节点上按 ＋ 该干什么。
		 * **叶子节点不画 ＋**：后面什么都没有，复制一份只会多出一条内容重复的会话；
		 * 而"就在本会话接着问"等于什么都不做 —— 一颗按了没反应的按钮比没有更让人发毛
		 * （youli42 报的 issue #3：叶子上那颗 ＋ 写着"新开分支"，按下去却毫无动静）。
		 * **撤回掉的节点也不给**：见函数体。
		 * @param node - 被点的节点
		 * @returns 'none' 什么都不该做（也不画按钮） | 'fresh' 开新对话 | 'fork' 真的开岔路
		 */
		function branchAction(node) {
			// 追问 checkout 与 subagent 只读：不许改树形（＋ 一律不画）
			if (isTreeActionBlocked(node)) return 'none'
			// 撤回掉的轮次：claude 那边连锚点都一起删了（planRewind），
			// 从这儿开分支只会开出一条没有上下文的失忆分支，不如不给按钮。
			if (node.rewound === true) return 'none'
			// 根部那个空节点：底下已经有分支了才谈得上"再开一条"。
			// ⚠️ 刚建的对话只有这一个空节点，它自己就是"一条空对话"，
			//    再 fresh 一条只是多出一条一模一样的空会话（和叶子节点同一条道理）。
			if (node.entry === undefined) return node.children.length === 0 ? 'none' : 'fresh'
			return node.children.length === 0 ? 'none' : 'fork'
		}

		/**
		 * 从某一轮开岔路时，交给宿主 `fork({atSeq})` 的那个 seq —— **这一轮的 turn/end**，
		 * 不是 turn/start。
		 *
		 * 两代宿主对 `atSeq` 的解释不一样（NATIVE-BASELINE.md 末尾「fork 的 atSeq」）：
		 *   · 0.1.5：取"第一个 seq ≥ atSeq 的 turn/end"做边界，再一直抄到下一个 turn/start 之前。
		 *     传 turn/start 和传 turn/end 结果一样，都是整轮抄过去。
		 *   · 0.2（桌面版起）：atSeq 就是**精确的包含式切点**，切在哪就到哪为止；切进一轮中间
		 *     就补一条 `forked` 的 turn/end 把它合上。传 turn/start 的话，新分支只抄到这一轮的
		 *     turn/start —— 提问和回答都不在，模型只记得到上一轮。John 报的"分叉就失忆"
		 *     （deepseek 整轮丢、claude 少一轮）就是它；盘上 2026-10-01 的 TEST 桶里那条
		 *     `session-054a5154` 就长这样：继承段只有 turn/start，接着就是 end-seed 和 forked。
		 * 传 turn/end 两代都对：0.1.5 下"≥ 它的第一个 turn/end"就是它自己。
		 *
		 * 没有 turn/end（这一轮还在跑）就退回 turn/start —— 0.2 会把它切成空壳、0.1.5 会报
		 * fork-unavailable，两边都不会多抄一轮；`branchAction` 本来也不该在这种节点上给出 ＋。
		 * @param entry - 大纲里的一轮（host 半 foldOutline 的产物）
		 * @returns 交给 `fork` 的 atSeq
		 */
		function forkCutSeq(entry) {
			if (!entry) return undefined
			return Number.isFinite(entry.endSeq) ? entry.endSeq : entry.seq
		}

		/**
		 * 这个 ＋ 现在为什么按不了。**按不了就说清楚，别开出一条看着正常其实失忆的分支。**
		 *
		 * 只有一种情况：从一条**托管给外部引擎**（claude 这类）的会话上真的开岔路，
		 * 而它正在跑。新分支要继承上下文就得读它的记录，而读那个文件会打断它正在跑的那一轮
		 * （见 src/host/rewind.js 顶上的说明）—— 所以我们不读，也就接不上。
		 *
		 * 为什么不是"照开，只是没上下文"：那条分支看起来和别的一模一样，你发现不了它失忆，
		 * 直到它答得驴唇不对马嘴。为什么不是"先开着、等跑完再补"：那几秒里你看到的仍然是
		 * 一条看着正常的分支，而且你会以为卡住了去瞎点。
		 *
		 * 另外两种动作都不需要读它的记录，所以一律不拦：
		 *   · `fresh` —— 空节点上开一条全新对话，本来就没有上下文可继承；
		 *   · 普通 provider —— 对话原文就在 dsh 日志里，原生 fork 抄过去就够了。
		 * @param node - 被点的节点
		 * @returns 原因；能开就是空串
		 */
		function forkBlockedWhy(node) {
			if (branchAction(node) !== 'fork') return ''
			if (node.session.claude !== true || node.session.running !== true) return ''
			return '这条对话正在运行，现在读它的记录会打断那一轮，所以开不了分支 —— 跑完再开'
		}

		/**
		 * 这个节点是不是一条分支的头一个自有轮次。
		 *
		 * 「没继承到上下文」这件事是**整条分支**的属性，但挂在每个节点上会刷屏，
		 * 挂在岔路口那一个上最贴合"从这儿往后它就不记得前面了"。
		 * @param node - 节点
		 * @returns 是不是分支头
		 */
		function isBranchHead(node) {
			if (node.entry === undefined) return false
			const first = (node.session.turns || []).find((entry) => !entry.inherited)
			return first !== undefined && first.turn === node.entry.turn
		}

		/**
		 * 点一个节点时该在哪个会话里跳过去。**尽量不换路径**：节点若在当前路径上，
		 * 就留在当前会话里滚过去（fork 抄日志时 seq 没变，同一个 seq 就是同一轮）。
		 *
		 * ⚠️ 无脑切到"节点所属的会话"会把整条高亮路径换掉（DESIGN.md §5）。
		 * @param node - 被点的节点
		 * @param currentId - 当前会话
		 * @returns 要跳进去的会话 id
		 */
		function jumpTarget(node, currentId) {
			return node.active ? currentId : node.session.id
		}

		/**
		 * 该填实心蓝的是不是这一个。判据只有两条：在当前路径上 + 轮次号对得上
		 * （轮次号在一条路径上不重复，所以最多亮一个）。
		 *
		 * ⚠️ 别再加 `node.session.id === current`：继承来的那几轮画的是**父会话的节点**，
		 *    加了它往上滑到继承段就一个点都不亮。
		 * @param node - 节点
		 * @param activeTurn - 当前滑到的轮次
		 * @returns 是否该填实心蓝
		 */
		function isFocusedNode(node, activeTurn) {
			return node.entry !== undefined && node.active === true && node.entry.turn === activeTurn
		}

		// ===== 删除 = 归档整条支线 =====
		//
		// dsh 的会话日志**只追加**，没有"删一轮"的原语；宿主给的是**归档**（可逆，归档的会话树上已经不画）。
		// 所以"删一个节点"定义成：把它所在的整条支线 —— 它自己的会话，加上图上挂在它底下的全部子孙会话 ——
		// 一起归档。能删的只有**支线的头一个节点**：删它就是删整条会话；会话中间 / 末尾的一轮删不了半截，
		// 那是撤回的活（消息行上有）。整张表见 DESIGN.md「删除 = 归档整条支线」。

		/**
		 * 这个节点是不是它所在会话在图上的头一个节点。
		 *
		 * 判的是**图上的父亲**：父亲是树根空节点，或者属于别的会话，就是头。同一条会话的节点
		 * 串成一条链（撤回的那段除外），所以只有链头满足。和 `isBranchHead`（按大纲里第一个自有轮次判）
		 * 几乎总是一致，差别在"头一轮答到一半被撤回、节点没画"那种会话：大纲上的头一轮没有节点，
		 * 按 isBranchHead 这条会话就永远删不了，按图上的父亲仍然删得了。
		 * @param node - 节点
		 * @returns 是不是链头
		 */
		function isChainHead(node) {
			const parent = node.parent
			return parent === undefined || parent.entry === undefined || parent.session.id !== node.session.id
		}

		/**
		 * 在某个节点上按「删除」会归档哪些会话。
		 *
		 * 子孙按**图上**算（`node.children` 一路往下），不按 `parentId`：从继承段岔出去的分支在图上
		 * 挂在祖先那一轮底下、和这条支线并排，看着就不在它底下，自然不该跟着没；被拆到别的树上的子树
		 * 已经不在这张图里，同理。**所见即所删。**
		 *
		 * 轮数和"有没有在跑"按名单里的会话在**整张图**上数，不只数这棵子树：同一条会话撤回掉的那段
		 * 在图上是旁边一条废弃支线，归档时一样跟着没，确认文案里得把它算进去。
		 *
		 * 小例子：A 1-2-3-4，B 从 A:2 岔出自有 3-4，C 从 B:3 岔出自有 4-5，D 从 B 的第 2 轮（继承自 A）岔出。
		 *   删 B:3 → 归档 B、C（4 轮）；D 挂在 A:2 底下，不动。删 A:2 → 不行，那是 A 的中间一轮。
		 * @param node - 被点的节点
		 * @returns `{sessions, turns, running}`：要归档的会话 id（点的那条排头）、它们合起来有几轮、
		 *   有没有正在跑的；删不了就是 `{blocked: 原因}`
		 */
		function deletePlan(node) {
			if (!node || node.entry === undefined) return { blocked: '树根空节点不是哪一轮，删不了；要清掉整棵树，逐条删它底下的分支' }
			if (!isChainHead(node)) return { blocked: '只能删整条支线（从分支头那一轮起），日志删不了半截；要撤掉这几轮，用消息行上的撤回' }
			const sessions = []
			const seen = new Set()
			const collect = (at) => {
				if (!seen.has(at.session.id)) {
					seen.add(at.session.id)
					sessions.push(at.session.id)
				}
				for (const kid of at.children || []) collect(kid)
			}
			collect(node)
			let top = node
			while (top.parent !== undefined) top = top.parent
			let turns = 0
			let running = false
			const count = (at) => {
				if (at.entry !== undefined && seen.has(at.session.id)) {
					turns += 1
					if (at.session.running === true) running = true
				}
				for (const kid of at.children || []) count(kid)
			}
			count(top)
			return { sessions, turns, running }
		}

		/**
		 * 「删除这一轮」的计划：删掉某一轮对话（不是归档整条支线）。
		 *
		 * 宿主那边是往 surface 里追加一条 replace 标记，把这一轮的提问和回答一起遮掉，
		 * 模型下一轮起不再看到它；树图里这一轮直接消失。分支里自己的轮次全删完时，
		 * 宿主会把这条分支会话也归档（`willArchive` 用来提前告诉用户）。
		 * @param node - 被点的节点
		 * @returns `{turn, prompt, willArchive}`；不能删是 `{blocked: 原因}`
		 */
		function deleteTurnPlan(node) {
			if (!node || node.entry === undefined) return { blocked: '树根空节点不是哪一轮，删不了' }
			if (node.branchKind === 'subagent') return { blocked: '多智能体分叉是只读的，删不了' }
			if (node.session?.running === true) return { blocked: '这条会话正在运行，等它停下来再删' }
			const entry = node.entry
			if (entry.inherited === true) return { blocked: '这一轮是从父分支继承来的，只能去父分支里删' }
			if (entry.deleted === true) return { blocked: '这一轮已经删过了' }
			if (entry.rewound === true) return { blocked: '这一轮已经撤回了' }
			if (entry.compact === true) return { blocked: '压缩轮删不了；要清掉压缩前的对话，请删具体的轮次' }
			if (entry.promptSeq === undefined) return { blocked: '这一轮没有可删除的提问行' }
			const turns = Array.isArray(node.session?.turns) ? node.session.turns : []
			const ownAlive = turns.filter((item) => item.inherited !== true && item.rewound !== true && item.deleted !== true)
			const isBranch = node.session?.isSeeded === true || (node.branchKind !== undefined && node.branchKind !== 'main')
			const willArchive = isBranch && ownAlive.length === 1 && ownAlive[0].promptSeq === entry.promptSeq
			return {
				turn: entry.turn,
				prompt: typeof entry.prompt === 'string' && entry.prompt !== '' ? entry.prompt : '',
				willArchive,
			}
		}

		/**
		 * 删除一轮的确认文案。
		 * @param plan - `deleteTurnPlan` 的结果
		 * @returns 给用户看的一句话
		 */
		function deleteTurnAsk(plan) {
			const what = plan.prompt === '' ? `第 ${plan.turn} 轮` : `「${plan.prompt}」`
			return `删掉这一轮${what}？它会从这条会话的模型上下文里移除，之后模型不再记得它。${plan.willArchive === true ? '删完这条分支没有自己的轮次了，分支会一起归档。' : ''}`
		}

		/**
		 * 这个「删除」现在为什么按不了。和 `forkBlockedWhy` 同一套："按不了就说清楚"。
		 * @param node - 被点的节点
		 * @returns 原因；能删就是空串
		 */
		function deleteBlockedWhy(node) {
			const plan = deletePlan(node)
			return typeof plan.blocked === 'string' ? plan.blocked : ''
		}

		/**
		 * 删的名单里有正在看的那条会话时，归档前先切到哪儿去。
		 *
		 * 宿主的当前会话一归档就没了（主视图空掉），所以**先走再删**。先沿图往上找：父亲那一轮
		 * 所在的会话（分支头的父亲就是岔出来的那条）；一路到树根都在名单里（删的是树根底下最早的
		 * 那条，树根空节点挂的会话就是它）就从 `others` 里挑第一个不在名单里的。
		 * @param node - 被点的节点
		 * @param plan - `deletePlan` 的结果
		 * @param others - 备选会话 id（Rail 给的是可见会话列表）
		 * @returns 该先打开的会话 id；实在没有就 undefined（交给宿主自己处理）
		 */
		function escapeFrom(node, plan, others) {
			const gone = new Set((plan && plan.sessions) || [])
			for (let at = node === undefined || node === null ? undefined : node.parent; at !== undefined; at = at.parent) {
				if (at.session !== undefined && !gone.has(at.session.id)) return at.session.id
			}
			for (const id of others || []) if (!gone.has(id)) return id
			return undefined
		}

		// ===== fork-kind.js ============================================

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
		function isSubagentFork(session) {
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
		function branchKindOf(session) {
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
		function checkoutBadgeOf(node) {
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
		function branchBadgeOf(node) {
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
		function isTreeActionBlocked(node) {
			if (node === null || typeof node !== 'object') return false
			return node.branchKind === 'checkout' || node.branchKind === 'subagent'
		}

		// ===== graph.js ================================================

		/**
		 * 把一棵对话树摊成带 (column, depth) 坐标的节点图。
		 *
		 * 整个插件最核心的一步，也是唯一一处"图的形状"的定义。改之前先看 DESIGN.md §5，
		 * 尤其是"x 与当前在哪条分支无关"这一条。
		 */

		/**
		 * 把一棵对话树摊成带 (column, depth) 坐标的节点图。一个节点 = (会话, 自有轮次)。
		 *
		 * 四步：① 连节点 ② 算 depth ③ 定高亮范围 ④ 算 column。
		 *
		 * 小例子（父有 1-2-3-4，子从第 2 轮岔出、自有 3'-4'）：
		 *     column  1        0
		 *     depth2           2
		 *     depth3   3'      3      ← 同高度，这就是"两个 3 该并排"
		 *     depth4   4'      4
		 *   切到子分支时只有颜色变，列不动。
		 * @param sessions - 本对话的分支（已过滤）
		 * @param currentId - 当前会话
		 * @param cuts - 被"分离"的节点 key 集合（`cutSet` 的结果）
		 * @param adopted - 认领表 `{会话 id: 剪点 key}`：在拆出去那棵树的前缀上开出来的会话归哪棵
		 * @param tree - 这棵树的编号（`treeOf` 的结果，合并过的树就是被并进去那棵的树根会话 id）；
		 *   不给就取最早建的那条无父会话
		 * @returns {nodes, maxDepth, maxColumn, owner}；`owner` 是现在站着的这棵树的剪点 key，没拆过就是树根 key
		 */
		function buildGraph(sessions, currentId, cuts, adopted, tree) {
			const byId = indexOf(sessions)
			const ownTurns = (session) => (session.turns || []).filter((entry) => !entry.inherited)

			// 父在前、子在后，保证接线时父节点已经建好
			const ordered = []
			const emitted = new Set()
			const emit = (session) => {
				if (emitted.has(session.id)) return
				if (session.parentId !== undefined && byId.has(session.parentId)) emit(byId.get(session.parentId))
				emitted.add(session.id)
				ordered.push(session)
			}
			for (const session of sessions) emit(session)

			// 树根空节点的 key 按树区分（改名 / 收藏都按 key 存，共用一个 key 就是一改全改）。
			// 两条不变式：同一棵树站在哪条分支上看都一样；两棵不同的树不一样。
			// 所以认的是"这棵树是谁"，不是 ordered[0] —— 后者跟着传进来的顺序走；
			// 而且合并后要认**被并进去**的那棵（groupOf 的目标），否则把一棵更早的树并进来，
			// 原来给空节点起的名字就丢了。groupOf 只有调用方有，所以由它传 `tree`；
			// 没传就退到"最早建的那条无父会话"，单棵树上两者一致。
			const heads = ordered.filter((session) => session.parentId === undefined || !byId.has(session.parentId))
			const eldest = heads.reduce((best, session) => (best === undefined || (session.createdAt || 0) < (best.createdAt || 0) ? session : best), undefined)
			const treeId = typeof tree === 'string' && tree.length > 0 ? tree : eldest && eldest.id
			const root = { key: rootKeyOf(treeId), kind: 'empty', branchKind: 'main', session: ordered[0], entry: undefined, parent: undefined, children: [], depth: 0 }
			let nodes = [root]
			const nodeOf = new Map()
			const attachOf = new Map() // 会话 → 它挂在哪个节点下

			// ① 连节点 + ② 算 depth
			for (const session of ordered) {
				let anchor = root
				if (session.parentId !== undefined && byId.has(session.parentId)) {
					const hit = nodeOf.get(keyOf(session.parentId, session.forkTurn))
					// forkTurn 落在父分支的继承段里（爷爷辈岔出来的）→ 退到父分支自己的挂载点
					anchor = hit || attachOf.get(session.parentId) || root
				}
				attachOf.set(session.id, anchor)

				// 撤回过的轮次不能当"下一轮的父亲"：它已经不在对话里了。
				// previous = 上一个画出来的节点（含撤回的），live = 上一个**还在对话里**的节点。
				// 于是撤回的那一段自己串成一条支线，撤回之后新发的轮次接回 live —— 也就是
				// 1-2-3-4（撤回）-5 画成 1-2-3-4 和 1-2-3-5 两条，而不是一条 1-2-3-4-5。
				let previous = anchor
				let live = anchor
				for (const entry of ownTurns(session)) {
					const rewound = entry.rewound === true
					// 被「删除这一轮」删掉的：已经从模型可见对话里移除，图上也不画。
					if (entry.deleted === true) {
						nodeOf.set(keyOf(session.id, entry.turn), live)
						continue
					}
					// 答到一半被中止、然后撤回 —— 这一轮什么都没留下，节点直接不画。
					// key 仍指到最近还活着的祖先，免得有分支正好从这一轮岔出去、找不到挂载点。
					if (rewound && entry.done !== true) {
						nodeOf.set(keyOf(session.id, entry.turn), live)
						continue
					}
					const parent = rewound ? previous : live
					const node = {
						key: keyOf(session.id, entry.turn), kind: entry.compact ? 'compact' : 'normal',
						// 分叉种类与视觉角色 `kind` 分开：`kind` 是 empty/normal/compact/unread，
						// `branchKind` 是 main/fork/checkout/subagent（只读、徽标、并回面板看它）。
						branchKind: branchKindOf(session), checkout: session.checkout,
						session, entry, rewound, parent, children: [], depth: parent.depth + 1,
					}
					parent.children.push(node)
					nodes.push(node)
					nodeOf.set(node.key, node)
					previous = node
					if (!rewound) live = node
				}
				// 【未读】这条会话跑完了、而你当时没在看它（宿主会话列表里的 `completed`）：
				// 它最后一轮标成未读，树上是个绿点。打开这条会话宿主就清掉 completed，
				// 节点自然变回普通 —— "读过"的判据交给宿主，两边一致。压缩节点不盖：它自己的记号更要紧。
				if (session.completed === true && live !== anchor && live.kind === 'normal') live.kind = 'unread'
			}

			// ③ 剪边：被"分离"的节点断开与父亲的连接，自成一棵树。
			//
			// 判据是**图上的分叉**，不是会话边界 —— "会话自己的下一轮"和"fork 出来的新会话"
			// 在图上都只是某个节点的一个孩子，凭什么只准剪后者？
			//
			// 剪在 N：新树 = 根到 N 父亲那段路径（前缀，照抄）+ N 的整棵子树；
			//         旧树 = 原树扣掉 N 的子树。
			// 所以每个节点归属于"它头顶最近的那个被剪节点"，没有就归 root。
			const cutAt = cuts instanceof Set ? cuts : new Set(cuts || [])
			// 标出剪缝本身：分离完新树里照抄了根到剪点父亲的前缀，所以剪缝**看得见**，
			// 接回去接到哪一目了然 —— 这个标记就是给那个「接回去」按钮用的
			for (const node of nodes) if (node !== root) node.cut = cutAt.has(node.key)

			// 【认领】拆出去的树里，前缀那几个节点仍然属于旧会话。在前缀上按 ＋ 开出来的分支，
			// 父亲是旧会话、岔路点落在前缀段，按血缘算就掉回旧树 —— 用户在新树里开的分支，
			// 一按下去整棵树换成了旧的（youli42 报的 issue #4）。
			// 所以 shape.json 多记一张 `adopted`：{新会话: 剪点 key}。新会话的**头一个自有节点**
			// 归到剪点所在的那棵树，后面的节点照常跟着父亲走。
			//
			// ⚠️ 归的是"剪点所在的那棵"（`owner(剪点)`），不是剪点本身：剪缝要是后来又接回去了，
			//    剪点自己也归回旧树，认领的那条会话就该一起回去 —— 不然它会凭空消失。
			//    再拆一次，两边又一起出来。认领记录本身不用改。
			const adoptedBy = adopted !== null && typeof adopted === 'object' ? adopted : {}
			const headOf = new Map() // 会话 → 它画出来的头一个自有节点
			for (const node of nodes) if (node !== root && !headOf.has(node.session.id)) headOf.set(node.session.id, node)
			const ownerOf = new Map([[root, root]])
			/** 一个节点归哪棵树：头顶最近的那个剪点；认领过的会话头节点改看剪点那边。 */
			const owner = (node, seen) => {
				const hit = ownerOf.get(node)
				if (hit !== undefined) return hit
				const guard = seen || new Set()
				if (node === undefined || guard.has(node)) return root // 手改坏的 shape.json 不许把建图挂死
				guard.add(node)
				let out
				if (node.cut) out = node
				else {
					const want = adoptedBy[node.session.id]
					const target = typeof want === 'string' && headOf.get(node.session.id) === node ? nodeOf.get(want) : undefined
					out = target !== undefined && target !== node ? owner(target, guard) : owner(node.parent, guard)
				}
				ownerOf.set(node, out)
				return out
			}
			for (const node of nodes) owner(node)

			// 站在哪棵上：取当前会话最深的那个节点所属的那棵。
			// 这条会话一轮都还没有（刚 fork / 刚新建）就站在它**将要挂上去**的地方：
			// 认领过的看剪点，否则看挂载点 —— 不然刚开的分支在说第一句话之前会先显示成旧树。
			let here
			for (const node of nodes) if (node !== root && node.session.id === currentId && (here === undefined || node.depth > here.depth)) here = node
			let mine
			if (here !== undefined) mine = owner(here)
			else {
				const want = adoptedBy[currentId]
				const target = typeof want === 'string' ? nodeOf.get(want) : undefined
				mine = target !== undefined ? owner(target) : owner(attachOf.get(currentId) || root)
			}

			if (mine !== root || cutAt.size > 0) {
				const keep = new Set()
				for (const node of nodes) if (ownerOf.get(node) === mine) keep.add(node)
				// 前缀：从被剪点的父亲一路抄到根（只抄这条链，不带它身上挂的别的岔路）
				for (let node = mine.parent; node !== undefined; node = node.parent) keep.add(node)
				nodes = nodes.filter((node) => keep.has(node))
				for (const node of nodes) node.children = node.children.filter((kid) => keep.has(kid))
			}
			// 每个节点归哪棵（剪点 key；没拆过就是树根 key）。前缀节点的 `tree` 和整张图的 `owner`
			// 不一样 —— Rail 靠这个判断"在前缀上开的分支要不要认领"。
			for (const node of nodes) node.tree = (ownerOf.get(node) || root).key

			// ④ 高亮范围：给血缘链上每个会话记一个"轮次上限"，
			//    从当前会话往祖先走，上限取一路上岔路点的**最小值**。
			//    （A→B→C→D 时 D 只继承 C 的前 2 轮而 C 继承 B 的前 3 轮，
			//     那么 B 的第 3 轮不在 D 的对话里 —— 只看相邻一层会多算。）
			// ⚠️ 别改回"沿 node.parent 往上爬"，会跳过节点（DESIGN.md §5）。
			//    岔路点缺失时不设限，宁可多亮不要少亮。
			const limitOf = new Map()
			let running = Infinity
			for (let item = byId.get(currentId); item !== undefined && !limitOf.has(item.id); item = byId.get(item.parentId)) {
				limitOf.set(item.id, running) // 当前会话拿到 Infinity = 自有轮次全要
				if (item.forkTurn !== undefined) running = Math.min(running, item.forkTurn)
			}

			// ⑤ 算 column —— **刻意和 currentId 无关**，否则每切一次分支整张图就左右翻一遍。
			//    必须排在剪边**之后**：剪掉的子树不该再占着列宽。
			//
			// 【为什么不是"来一条新分支就发一个新列号"】那是最早的写法：深度优先走一遍，
			// 遇到岔路就 `nextColumn += 1`，发出去的号永不回收。它保证了一件要紧的事 ——
			// **一棵子树占一段连续的列**，于是连线永远不会从别的节点头顶压过去。
			// 但它从不回收，所以深处才出现的分支会先占掉小列号，把浅处那条挤到更外面，
			// 中间空出一整列。John 报的就是这个：
			//
			//     主干 1-2-3-4，5 从 1 岔出；然后在 3 后面再开一个 6
			//       col2 col1 col0            col1 col0
			//   d1     ·    ·    1        d1     ·    1
			//   d2     5    ·    2   →    d2     5    2     ← 5 不该被挤出去，
			//   d3     ·    ·    3        d3     ·    3        col1 那个洞底下还横穿着
			//   d4     ·    6    4        d4     6    4        一条 3→6 的线，很难看
			//
			// 【换成什么】Reingold–Tilford 那套**紧凑树**（tidy tree，1981 年那篇，
			// d3.tree / graphviz 用的都是它的后裔）。换掉的只是"往外挪多少"这一步：
			// 每棵子树先各自排好，再让兄弟子树**按轮廓**互相贴紧 —— 一条只有一行的短支线，
			// 可以整个嵌进旁边那棵子树空着的那几行里，而不是白占一整列。
			//
			// ⚠️ 试过 git 提交图那套泳道复用（`git log --graph` / GitKraken）。洞是没了，
			//    但它是给 **DAG** 用的，允许连线交叉；我们这儿有一条"连线不许压过任何节点"的
			//    硬约束（test.mjs 断言 5b），压测里它当场画出从别人头顶压过去的横线。
			//    树就该用树的算法。

			/**
			 * 一棵子树的**轮廓**：行 → 这一行用到的最外侧那一列（相对子树根那一列）。
			 *
			 * 这就是 Reingold–Tilford 紧凑树的核心数据。有了它，兄弟子树才能"贴着彼此的
			 * 凹凸互相嵌进去"，而不是各占一整段互不相让的列。
			 */
			const outline = (node) => {
				const edge = new Map([[node.depth, 0]])
				const kids = node.children.slice().sort((left, right) => (left.session.createdAt || 0) - (right.session.createdAt || 0))
				if (kids.length === 0) return edge
				// ⚠️ 撤回掉的那一轮虽然也是"本会话的延续"，但它是条废弃支线，
				//    让它占住主列的话，还活着的下一轮反而被挤到旁边去了。
				const same = (kid) => kid.session.id === node.session.id
				const trunk = kids.find((kid) => same(kid) && kid.rewound !== true) || kids.find(same) || kids[0]

				const shape = new Map()
				for (const kid of kids) shape.set(kid, outline(kid))
				const paste = (from, shift) => {
					for (const [row, at] of from) edge.set(row, Math.max(edge.get(row) ?? -1, at + shift))
				}

				trunk.column = 0 // 延续那条继承本列，主干天然是直线
				paste(shape.get(trunk), 0)
				for (const kid of kids) {
					if (kid === trunk) continue
					// 挪到刚好躲开已经放好的那些兄弟：它子树用到的每一行都要让开，
					// **外加父节点那一行** —— 拐进来的那一下会占住那一格（先横后竖）。
					let shift = (edge.get(node.depth) ?? -1) + 1
					for (const [row] of shape.get(kid)) shift = Math.max(shift, (edge.get(row) ?? -1) + 1)
					kid.column = Math.max(shift, 1) // 岔路只许往外长，不许压回主干那一列
					paste(shape.get(kid), kid.column)
					edge.set(node.depth, Math.max(edge.get(node.depth) ?? -1, kid.column)) // 拐弯那一格也占着
				}
				return edge
			}
			outline(root)

			// 上面算的是**相对父亲**的列，从根往下累加成绝对列
			root.column = 0
			const settle = (node) => {
				for (const kid of node.children) {
					kid.column += node.column
					settle(kid)
				}
			}
			settle(root)

			// 全局编号按时间排：每条分支各自从 1 数会撞车（父的 #3 和子的 #3 是两个节点）
			const timed = nodes.filter((node) => node.entry !== undefined).sort((left, right) => (left.entry.time || 0) - (right.entry.time || 0))
			timed.forEach((node, index) => {
				node.no = index + 1
			})

			let maxDepth = 0
			let maxColumn = 0
			for (const node of nodes) {
				// 根部那个空节点永远算在路径上
				// 撤回掉的轮次恒不在路径上——它就在当前会话里，limitOf 是 Infinity，
				// 不挡一下的话整条废弃支线会跟着亮成"当前路径"。
				node.active =
					node.entry === undefined
						? true
						: node.rewound !== true && node.entry.turn <= (limitOf.has(node.session.id) ? limitOf.get(node.session.id) : -1)
				// 能不能分离：一路往上只要有哪个祖先有多个孩子就能。
				// 父在前子在后遍历，所以这里可以直接吃父亲算好的结果 —— O(1)，
				// 不用点击时再回溯，也不会因为别处新增/分离而过期。
				node.canDetach = node.parent !== undefined && (node.parent.children.length > 1 || node.parent.canDetach === true)
				maxDepth = Math.max(maxDepth, node.depth)
				maxColumn = Math.max(maxColumn, node.column || 0)
			}
			return { nodes, maxDepth, maxColumn, owner: mine.key }
		}

		// ===== elide.js ================================================

		/**
		 * 省略：只画离你正在看的那一轮足够近的节点，最外两圈鱼眼淡出。
		 *
		 * 「足够近」有两种量法，二选一（设置里那一排左右两半）：
		 *   · `'depth'` 按**层高差**：|自己的 depth − 基准点的 depth| ≤ N。一横排要么整排都在，
		 *     要么整排都不在。这是默认。
		 *   · `'step'`  按**树上无向步数**：父节点 1 步，父节点的另一个孩子 2 步。
		 */

		/**
		 * 鱼眼淡出：最外 `rings` 圈越画越小、越画越淡，到边界正好消失。
		 *
		 * 这是给"省略"收尾用的。以前是在剪断处画一个「⋯」，两个毛病：`⋯` 是**文字**，
		 * 和整张图的几何语言（点＋线）不是一套，糊在一堆小圆点里很扎眼；而且它只说"这里断了"，
		 * 不说断得有多软。现在换成不硬切 —— 树自己淡下去，边界处没有任何新元素。
		 *
		 * ⚠️ 淡出圈吃的是**半径自己的最外层**，不是额外往外多画两圈。
		 *    「12 步」说的就是最远画到 12 步：第 10 步以内正常，第 11 / 12 步淡出。
		 *    反过来（radius + rings）会让设置说谎，还凭空多占两行 —— 导轨本来就在压行高。
		 *
		 * 代价说清楚：一棵正好长到第 12 步就到头的树，末端也会淡，看着像"后面还有"。
		 *    换成"只有真被砍了才淡"的话，同一行里会出现一个亮叶子挨着一个淡节点，更怪。
		 *    按距离淡是鱼眼的本义（远＝不重要），不是"外面还有东西"的信号。
		 */
		const FADE = { rings: 2, scale: [1, 0.74, 0.52], alpha: [1, 0.66, 0.4] }

		/**
		 * 第 level 圈画多小、多淡。
		 * @param level - 0 = 正常，往外每圈 +1；超出 rings 的一律按最外圈算
		 * @returns `{scale, alpha}`，两者都 ∈ (0, 1]
		 */
		function fisheye(level) {
			const at = Math.min(Math.max(Math.trunc(level) || 0, 0), FADE.rings)
			return { scale: FADE.scale[at], alpha: FADE.alpha[at] }
		}

		/**
		 * 量法一：树上的无向步数，BFS 到 `limit` 为止。
		 * @param nodes - 全部节点（只用来兜底，真正走的是 parent/children）
		 * @param anchor - 起点
		 * @param limit - 最远走几步
		 * @returns Map<node, 步数>
		 */
		function stepsAway(nodes, anchor, limit) {
			const step = new Map([[anchor, 0]])
			const queue = [anchor]
			for (let head = 0; head < queue.length; head += 1) {
				const node = queue[head]
				const walked = step.get(node)
				if (walked >= limit) continue
				for (const near of [node.parent].concat(node.children)) {
					if (near === undefined || step.has(near)) continue
					step.set(near, walked + 1)
					queue.push(near)
				}
			}
			return step
		}

		/**
		 * 量法二：层高差。不看连通性 —— 同一层的节点整排一起去留，这正是这一档的意义。
		 * @param nodes - 全部节点
		 * @param anchor - 起点
		 * @param limit - 最多差几层
		 * @returns Map<node, 层高差>
		 */
		function layersAway(nodes, anchor, limit) {
			const out = new Map()
			for (const node of nodes) {
				const away = Math.abs(node.depth - anchor.depth)
				if (away <= limit) out.set(node, away)
			}
			return out
		}

		/**
		 * 按「离你正在看的那一轮多远」把太远的节点省略掉。
		 *
		 * 藏掉的行不留空档 —— depth 重新压实成连续的 row，否则省略了也腾不出地方。
		 *
		 * 小例子（线性 1..20，站在 10，limit 5）：两种量法在**一条直线**上是一样的 ——
		 *   留下 5..15；其中 7..13 正常画，6 和 14 缩到 74%、淡到 66%，5 和 15 缩到 52%、淡到 40%。
		 *   有岔路时才分家：B 分支上和你同层的那个节点，按层数算 0 层差（在），按步数可能差 20 步（不在）。
		 *
		 * @param nodes - buildGraph 出来的全部节点
		 * @param anchor - 从哪个节点量距离
		 * @param limit - 上限（步数 / 层高差）；<=0 表示不省略
		 * @param mode - `'depth'` 按层高差，其余（含省略不传）按步数
		 * @returns {shown, rowOf, dimOf, rows, hidden}
		 */
		function elide(nodes, anchor, limit, mode) {
			const shown = new Set()
			// 每个留下来的节点在第几圈淡出。0 = 正常画
			const dimOf = new Map()
			if (!(limit > 0) || anchor === undefined) {
				for (const node of nodes) {
					shown.add(node)
					dimOf.set(node, 0)
				}
			} else {
				for (const [node, away] of (mode === 'depth' ? layersAway(nodes, anchor, limit) : stepsAway(nodes, anchor, limit))) {
					shown.add(node)
					// 再套一层 min(away, …)：上限比 rings 还小时（配置文件里手改出来的），
					// 不加这层连基准点自己都会被淡掉 —— 你正看着的那一轮必须永远是实的。
					dimOf.set(node, Math.min(away, Math.max(0, FADE.rings - (limit - away))))
				}
			}

			const depths = [...new Set([...shown].map((node) => node.depth))].sort((left, right) => left - right)
			const rowOf = new Map(depths.map((depth, index) => [depth, index]))
			return { shown, rowOf, dimOf, rows: depths.length, hidden: nodes.length - shown.size }
		}

		/**
		 * 量距离的基准点：优先用正在看的那一轮，没有就退到当前路径最深的那个节点。
		 * @param nodes - 全部节点
		 * @param activeTurn - 现在滑到第几轮
		 */
		function anchorNode(nodes, activeTurn) {
			const focused = nodes.find((node) => isFocusedNode(node, activeTurn))
			if (focused !== undefined) return focused
			let deepest
			for (const node of nodes) if (node.active === true && (deepest === undefined || node.depth > deepest.depth)) deepest = node
			return deepest || nodes[0]
		}

		// ===== shapes.js ===============================================

		/**
		 * 节点长什么样：形状、颜色、描边、填充。
		 *
		 * 一个角色（普通 / 当前路径 / 压缩 / 空）对应一组颜色和形状，设置里改的就是这些。
		 * ⚠️ 形状归 kind/active，状态归 active/focused，两者**正交** —— 别把状态塞回 kind 里。
		 */

		/** 自定义形状的两个前缀：`char:★` = 画那个字；`img:<id>` = 画上传的那张图。 */
		const CUSTOM = 'char:'
		const PICTURE = 'img:'

		/** 上传的图落在 host 半，这是取它的路径（前缀另算，见 `iconUrl`）。 */
		const ICON_URL = `${API}/icon`

		/**
		 * 上传的图统一缩成 96×96 再存。
		 *
		 * 为什么是 96：点最大 `Z.dot(11) × 缩放 250% = 27.5px`，悬停再放大 1.4 倍 ≈ 38.5px，
		 * 二倍屏上 77 个物理像素 —— 96 够用且有余，再大纯属白存。
		 * （基准尺寸上调前这里是 64。改 Z.dot 时记得回来看一眼。）
		 */
		const ICON_EDGE = 96

		/**
		 * 自定义字**存**多少个字符封顶（按码点数，emoji 算一个）。
		 *
		 * ⚠️ 这不是给用户看的限制，是条**存储护栏** —— 设置值要进 JSON、进 URL、
		 *    每帧参与排版，不设上界等于允许往里粘一整篇文章。64 个码点谁也够不着。
		 *    真正决定"画出来几个字"的是 `glyphFit`（画不下就截断加省略号），
		 *    和这个数没关系：**能打多少和能画多少是两件事**，别再合成一件。
		 *    （以前合成一件，上限 5 个 —— John 要求去掉，就是去掉这条。）
		 */
		const GLYPH_STORE_MAX = 64

		/**
		 * 字最多摊到点的几倍宽（**只算字，不含外面那圈框**）。
		 *
		 * 以前封在 3 em，因为列距按画出来最宽的形状留（geometry.js 的 railLayout），不封的话一个
		 * 5 字标签会把整棵树的列距撑开。2026-10-05 起列距**不再**按字框全宽留（rail.js 的 widestOf
		 * 只算字框缩成方块的宽），字框的宽度由它那一行的空位决定（rowSlots），这个封顶就只剩
		 * "再长也别离谱"的兜底，放到 10 em。
		 */
		const GLYPH_SPAN = 10

		/**
		 * 字最多缩到基准字号的多少倍。
		 *
		 * 只有 `GLYPH_SPAN` 封顶、没有这条下限的话，字数一多就是"框不变、字越缩越小"，
		 * 二十个字挤进三个汉字宽 —— 画得出来，但没人认得出那是什么。所以缩到这儿为止，
		 * 剩下的交给 `glyphFit` 截断。
		 */
		const GLYPH_MIN_SCALE = 0.6

		/**
		 * 在那个字号下限上，一个框最多装得下几个全角宽。超出的由 `glyphFit` 截掉。
		 */
		const GLYPH_FIT_EM = GLYPH_SPAN / GLYPH_MIN_SCALE

		/**
		 * 字左右两边各留多少空，单位是点直径的倍数（也就是一个方块字的宽）。
		 *
		 * ⚠️ 这是个**定值**，不是比例 —— 这正是"框看起来统一"的全部来源：
		 *    不管框里是一个汉字、一个字母还是三个字，边上那圈空白一样宽。
		 *
		 * 两边加起来正好一个字符宽。**没做成"每边整整一个字符"**：高度这边被行高卡死
		 * （见 `GLYPH_PAD_Y`），横向再翻一倍的话，单字节点就成了一颗三倍宽的扁药丸，
		 * 横竖比例很难看。嫌窄就把这个数调大，别的全自动跟着走。
		 */
		const GLYPH_PAD_X = 0.5

		/**
		 * 字上下两边各留多少空。
		 *
		 * ⚠️ 比左右小，是因为竖向**被行高卡死**：一行只有 `Z.row`（24）那么高，
		 *    节点和连到下一行的那截线在里面分。给到这个数，节点连框一共 1.7 倍点直径 ——
		 *    正好和五角星（`grow` ≈ 1.67）一样高，也就是说树上早就有这么大的节点了，
		 *    行距不会被它撑到一个新的量级，只是线短了一截。
		 */
		const GLYPH_PAD_Y = 0.35

		/** 带框的字竖向占点直径的几倍。所有带框的字**高度一律相同**，一排看过去才齐。 */
		const GLYPH_BOX = 1 + 2 * GLYPH_PAD_Y

		/**
		 * 框的圆角占框高的几分之几。
		 *
		 * ⚠️ 别跟着描边宽度走。那样算出来的圆角在默认尺寸下只有 3px，放在一个十几像素
		 *    的框上几乎看不出是圆的 —— 远看就是个方框。跟着框高走才能一直圆得明显。
		 */
		const GLYPH_RADIUS = 0.3

		/**
		 * 一个码点横向占几个 em。
		 *
		 * 【为什么要分宽窄】以前一律按汉字算（一个码点 = 一个 em）。没有框的时候看不出来，
		 * 加了框之后立刻露馅：`A` 实际只有半个 em 宽，框却按一个 em 画，于是字两边空出一大片，
		 * 整个框又窄又长；而汉字的框就是贴着的。**同样是一个字，框的松紧差一倍** —— John
		 * 报的"有的空白特别多、不统一"就是这条。
		 *
		 * 判据只分两档，够用了：CJK / 全角 / emoji 这些是**方块字**，一个 em；
		 * 拉丁字母、数字、半角标点是**窄字**，按 0.6 em 算（常见无衬线字体里大写字母约
		 * 0.67、小写约 0.55、数字 0.56，取中间偏上，宁可框略松也不要字糊出去）。
		 * @param code - 码点
		 * @returns em 数
		 */
		function emWidth(code) {
			if (code === undefined) return 0
			// ASCII 可打印字符 + 拉丁扩展 + 音标：窄
			if (code >= 0x20 && code <= 0x2ff) return 0.6
			// 希腊 / 西里尔：也是窄字
			if (code >= 0x370 && code <= 0x4ff) return 0.6
			// 半角片假名 / 半角符号
			if (code >= 0xff61 && code <= 0xffdc) return 0.6
			// 其余（CJK、假名、全角、emoji、各种符号）一律按方块字算
			return 1
		}

		/**
		 * 一串字横向一共占几个 em。
		 * @param glyph - 那几个字
		 * @returns em 数；空串按 1 算（别把除法炸掉）
		 *
		 * ⚠️ 别写成 `Math.max(sum, 1)`。那样一个 `A` 会被当成一个汉字那么宽，
		 *    这个函数存在的唯一理由当场作废。兜底只该兜**空串**。
		 */
		function glyphEm(glyph) {
			let sum = 0
			for (const ch of String(glyph)) sum += emWidth(ch.codePointAt(0))
			return sum > 0 ? sum : 1
		}

		/**
		 * 这几个字该用多大的字号。
		 *
		 * 先按点的直径给满，**只有摊不下的时候才缩** —— 缩的判据是 `GLYPH_SPAN` 那个封顶，
		 * 所以一个字母和一个汉字用的是同一个字号（它俩只是占宽不同），不会出现"字母显得小一号"。
		 *
		 * 小例子（点直径 10，封顶 3 倍）：
		 *   `甲` → em 1，字号 10；`甲乙丙` → em 3，字号 10（正好顶到封顶）；
		 *   `一二三四五` → em 5，字号 10×3/5 = 6；
		 *   `Hello` → em 3，字号 10（五个字母才占三个汉字宽，不用缩）。
		 * @param glyph - 那几个字
		 * @param size - 点的直径
		 * @param span - 字最多摊到点的几倍宽；缺省 `GLYPH_SPAN`，列距被压过时给小一点（见 `glyphSpanFor`）
		 * @returns 字号（像素）
		 */
		function glyphFont(glyph, size, span) {
			return size * Math.min(1, spanOf(span) / glyphEm(glyph))
		}

		/**
		 * 把 `span` 收拾成一个能用的数：没给 / 不是数 → `GLYPH_SPAN`；给了就夹在
		 * `[GLYPH_BOX - 2·GLYPH_PAD_X, GLYPH_SPAN]` 之间 —— 下限是"框缩成一个正方块"时
		 * 字还剩多少地方（0.7 em），再小框也不会更窄了，压了也白压。
		 * @param span - 想要的倍数
		 * @returns 夹好的倍数
		 */
		function spanOf(span) {
			if (!Number.isFinite(span)) return GLYPH_SPAN
			return Math.max(GLYPH_BOX - 2 * GLYPH_PAD_X, Math.min(GLYPH_SPAN, span))
		}

		/**
		 * 列距被压过之后，带框的字还能摊多宽（点直径的倍数）。
		 *
		 * 【为什么要有这个】列距本来按"画出来最宽的那个形状"留（geometry.js 的 railLayout），
		 * 所以正常情况下字框之间不会碰。但横向放不下时列距会被**压**（同一个函数里的 `room`），
		 * 压的时候只保证两个圆点分得开，根本不看框有多宽 —— 于是相邻两列的字框叠在一起
		 * （youli42 报的 issue #1：「内容2」压在旁边的「1」上）。
		 *
		 * 修法不是不压（那样树会盖到正文上），而是**画的时候按压完的列距重截**：
		 * 框宽 ≤ 列距 − 间隙，字装不下就少画几个加省略号 —— 和"字太多"是同一条处理。
		 *
		 * 小例子（点 11px、间隙 5px）：
		 *   列距 44.6（没压）→ (44.6−5)/11 − 1 = 2.6 → 夹到 [0.7, 3] 还是 2.6，`甲乙丙` 3 em 略缩；
		 *   列距 25（压过）  → (25−5)/11 − 1 ≈ 0.82 → 只剩不到一个字的地方，`内容2` 画成 `…`
		 *                      再缩到 0.6 倍字号，框 = 20px ≤ 列距 25，不再叠上隔壁。
		 * @param lane - 压完的列距（像素）
		 * @param gap - 两列之间至少留多少（像素，通常 `Z.laneGap`）
		 * @param size - 点的直径（像素）
		 * @returns 倍数，已夹好
		 */
		function glyphSpanFor(lane, gap, size) {
			if (!Number.isFinite(lane) || !(size > 0)) return GLYPH_SPAN
			return spanOf((lane - (Number.isFinite(gap) ? gap : 0)) / size - 2 * GLYPH_PAD_X)
		}

		/**
		 * 带框的字横向占点直径的几倍（`shapeSpec` 把它塞进 `grow`，列距和连线让位自动跟着走）。
		 *
		 * = 字本身的宽 + 左右各一圈 `GLYPH_PAD_X`，**并且不许比高还窄**：
		 * 一个 `i` 只有 0.3 em，不兜底的话会画成一个瘦条；兜住之后它就是个圆角方块，
		 * 和预设里的"圆角方"一模一样 —— 这也是统一。
		 * @param glyph - 那几个字
		 * @returns 倍数
		 */
		/**
		 * 截到画得下为止，截了就加省略号。
		 *
		 * 【为什么是截断而不是"避免碰撞"】
		 * 横向正常不会碰撞 —— `glyphGrow` 的宽度被 `GLYPH_SPAN` 焊死在 3 em 以内，
		 * 而列距按"这棵树上画得最宽的那个形状"留（geometry.js 的 railLayout），
		 * 所以框再多字也只有那么宽，列距自动让开。纵向同理：框高恒为 `GLYPH_BOX`
		 * 倍点直径，而点直径本来就卡在 `rowH - dotPad` 以内。
		 * 唯一会叠的是**列距被压过**的时候（横向放不下），那也走同一条路：
		 * 按压完的列距给一个更小的 `fitEm`（见 `glyphSpanFor`），多截几个字，框就窄回去了。
		 * 所以真正的问题从来不是"要避让"，而是"缩到看不清"。
		 *
		 * 业界对"格子里塞不下的文本"就这一条成熟做法：**截断 + 省略号，全文放在
		 * 悬停出来的那张卡片里**（IDE 的面包屑、git 客户端的提交行、文件管理器的
		 * 长文件名，全是这么干的）。标签避让那一套是给地图用的 —— 那里标签可以挪，
		 * 这里标签就是节点本身，挪不了。
		 *
		 * 小例子（FIT_EM = 5）：
		 *   `甲乙丙` → 3 em，原样；
		 *   `甲乙丙丁戊己` → 6 em 放不下，留出省略号那 1 em → `甲乙丙丁…`；
		 *   `abcdefghij` → 6 em（字母各 0.6）→ `abcdefg…`。
		 * @param glyph - 原文
		 * @param fitEm - 最多装几个全角宽；缺省 `GLYPH_FIT_EM`（= 全宽下限字号能装的数）
		 * @returns 画出来的那几个字
		 */
		function glyphFit(glyph, fitEm) {
			const limit = Number.isFinite(fitEm) && fitEm > 0 ? fitEm : GLYPH_FIT_EM
			const chars = [...String(glyph === undefined || glyph === null ? '' : glyph)]
			const wide = (ch) => emWidth(ch.codePointAt(0))
			let sum = 0
			for (let at = 0; at < chars.length; at += 1) {
				if (sum + wide(chars[at]) <= limit + 1e-9) {
					sum += wide(chars[at])
					continue
				}
				// 放不下了：省略号自己也要占一格，所以往回吐到腾得出位置为止
				const kept = chars.slice(0, at)
				let width = sum
				while (kept.length > 0 && width + wide('…') > limit + 1e-9) {
					width -= wide(kept[kept.length - 1])
					kept.pop()
				}
				return `${kept.join('')}…`
			}
			return chars.join('')
		}

		function glyphGrow(glyph, span) {
			const em = glyphEm(glyph)
			const wide = (glyphFont(glyph, 1, span) * em) + 2 * GLYPH_PAD_X
			return Math.max(wide, GLYPH_BOX)
		}

		/**
		 * 预设形状。三种画法：
		 *   · `radius` + `spin` —— border-radius 画方/圆，`spin` 再转 45° 成菱形
		 *   · `poly` —— 单位框里的顶点，交给一个 `<svg><polygon>` 画。描边和填充和别的形状
		 *     **同一套**（同样的 ink / fill / 线宽），所以质感一致
		 *   · 表外的 `char:<字>` / `img:<id>` —— 见 shapeSpec
		 * 表里**不写中文名**：选择器上直接画出形状本身，不需要"圆形""菱形"这种字。
		 *
		 * ⚠️ 三角别用 `clip-path` 剪。剪出来的东西**斜边上没有描边**（border 被一起剪掉），
		 *    box-shadow 也整圈剪没 —— 只能整块填实，摆在一排空心圆里一眼就看得出格格不入。
		 *
		 * `grow` = 画多大。三角按**面积**配齐：底 1 高 0.87 的三角占单位框 0.435，
		 * 而正圆占 π/4 ≈ 0.785，所以要放大 √(0.785/0.435) ≈ 1.34 倍看着才一样大。
		 */
		const SHAPES = [
			{ value: 'circle', radius: '50%', spin: false },
			{ value: 'rounded', radius: '30%', spin: false },
			{ value: 'square', radius: 'px', spin: false },
			{ value: 'diamond', radius: 'px', spin: true },
			poly('triangle', [[0, 0.1], [1, 0.1], [0.5, 0.97]]),
			// 倒三角：和三角共用一套坐标上下翻过来。至今为止"压缩"用正三角，
			// 倒三角留给用户自己指派 —— 一正一倒在 11px 上也分得清，这是小尺寸下
			// 少数几对真的看得出区别的形状。
			poly('triangle-down', [[0, 0.9], [1, 0.9], [0.5, 0.03]]),
			poly('chevron', [[0.08, 0.05], [0.95, 0.5], [0.08, 0.95], [0.32, 0.5]]),
			poly('pentagon', regularPoly(5)),
			// 六边形取**平顶**那一版（转 30°）。尖顶六边形在 11px 上和圆几乎一样，
			// 平顶那条横边才是它在小尺寸下唯一的辨识点。
			poly('hexagon', regularPoly(6, Math.PI / 6)),
			poly('cross', crossPoly(0.4)),
			// 四角星。五角星留给"收藏"那层记号，这里用四角的，免得两件事撞脸。
			poly('sparkle', starPoly(4, 0.34)),
			// 沙漏。⚠️ 别写成"左上→右下→左下→右上"那个自交四边形：画出来是对的，
			// 但鞋带公式对自交图形给的是**带符号面积的净值**，上下两个三角朝向相反、
			// 正好抵成 0，`growOf` 于是除出一个天文数字（实测 2.4 亿倍）。
			// 老老实实带个腰画成简单多边形。
			poly('bowtie', [[0, 0.02], [1, 0.02], [0.58, 0.5], [1, 0.98], [0, 0.98], [0.42, 0.5]]),
		]

		/**
		 * 画得出来、但**不摆进选择器**的那几个。
		 *
		 * 它们仍然在 `SHAPES` 里 —— 存量设置、手填的值都照画，只是不占选择器的格子。
		 * 选择器是一排横着的小方块，格子一多就换行，而换行之后"一种节点一行"就散了。
		 * 判据是**小尺寸下认不认得出**：右箭头在 11px 上就是个歪三角，五边形和六边形
		 * 跟圆几乎没区别 —— 摆上去只是让人多扫三格。
		 *
		 * ⚠️ 加形状时想清楚要不要进这张单子；别反过来从 `SHAPES` 里删，删了存量设置会退回圆点。
		 */
		const RARE_SHAPES = ['chevron', 'pentagon', 'hexagon']

		/** 选择器里真正摆出来的那些。 */
		const PICK_SHAPES = SHAPES.filter((one) => !RARE_SHAPES.includes(one.value))

		/**
		 * 一个多边形形状的条目。`grow` 一律**算出来**，不手抄小数。
		 *
		 * ⚠️ 以前 `grow` 是注释里算一遍、代码里抄一个两位小数（三角 1.34、星星 1.67）。
		 *    加一个新形状就得再手算一次面积比，而算错的那个"看着小一圈"没有任何断言会响。
		 * @param value - 形状 id（存进设置里的就是它）
		 * @param points - 单位框（0..1）里的顶点
		 * @returns SHAPES 的一条
		 */
		function poly(value, points) {
			return { value, radius: 'px', spin: false, grow: growOf(points), poly: points }
		}

		/**
		 * 多边形面积（鞋带公式）。
		 *
		 * ⚠️ **只对简单多边形有效**。自交图形给的是带符号面积的**净值** —— 朝向相反的两块
		 *    会互相抵消。沙漏画成"左上→右下→左下→右上"的自交四边形时，这里算出来是 0
		 *    （浮点残渣 1.6e-17），`growOf` 除一下就是 2.4 亿倍。所以 SHAPES 里的顶点
		 *    必须首尾不交叉，test-highlight 用例 24 有一条专门盯着"每个形状面积都 > 0"。
		 * @param points - 单位框里的顶点
		 * @returns 面积，恒非负
		 */
		function polyArea(points) {
			let sum = 0
			for (let i = 0; i < points.length; i += 1) {
				const [x1, y1] = points[i]
				const [x2, y2] = points[(i + 1) % points.length]
				sum += x1 * y2 - x2 * y1
			}
			return Math.abs(sum) / 2
		}

		/**
		 * 这个多边形要放大多少，才和同边长的正圆**看着一样大**。
		 *
		 * ⚠️ 配的是**面积**不是边长。底 1 高 0.87 的三角只占单位框的 0.435，
		 *    正圆占 π/4 ≈ 0.785 —— 同边长画出来，三角明显小一号。
		 * @param points - 单位框里的顶点
		 * @returns 放大倍数，恒 >= 1（面积算不出来时退回 1）
		 */
		function growOf(points) {
			const area = polyArea(points)
			// ⚠️ 判的是"小到不像话"，不是 `<= 0`。自交图形抵消之后剩的是 1.6e-17 这种
			//    浮点残渣，它**大于 0** —— 放行的话 grow 会变成两亿多，那个点会占满整块屏。
			//    单位框里任何画得出来的形状面积都远大于 1e-6。
			return area <= 1e-6 ? 1 : Math.sqrt(Math.PI / 4 / area)
		}

		/**
		 * 正 n 边形的顶点，外接圆半径 0.5（顶格）。
		 *
		 * 和 `starPoly` 一个道理：算出来而不是抄一串小数，改边数只要改一个整数。
		 * @param sides - 几条边，至少 3
		 * @param turn - 整体再转多少弧度（六边形要转 30° 才是平顶）
		 * @returns 单位框（0..1）里的顶点
		 */
		function regularPoly(sides, turn) {
			const n = Math.max(3, Math.round(sides))
			const spin = turn === undefined ? 0 : turn
			const out = []
			for (let i = 0; i < n; i += 1) {
				// 从正上方开始（-90°），顺时针排
				const angle = (2 * Math.PI * i) / n - Math.PI / 2 + spin
				out.push([0.5 + 0.5 * Math.cos(angle), 0.5 + 0.5 * Math.sin(angle)])
			}
			return out
		}

		/**
		 * 十字（加号）的十二个顶点。
		 * @param thick - 横竖两臂占单位框的比例，0..1
		 * @returns 单位框（0..1）里的顶点
		 */
		function crossPoly(thick) {
			const t = Math.min(0.98, Math.max(0.02, thick === undefined ? 0.4 : thick))
			const lo = (1 - t) / 2
			const hi = 1 - lo
			return [
				[lo, 0], [hi, 0], [hi, lo], [1, lo], [1, hi], [hi, hi],
				[hi, 1], [lo, 1], [lo, hi], [0, hi], [0, lo], [lo, lo],
			]
		}

		/**
		 * 多边形顶点换算成 SVG 的 `points`。
		 *
		 * ⚠️ 要往里缩 `inset`（= 半条描边）。SVG 的描边是**骑在**路径上的，顶点落在画布
		 *    边缘的话外侧那半条会被切掉，三个角看着厚薄不均。
		 * @param points - 单位框（0..1）里的顶点
		 * @param edge - 画布边长（像素）
		 * @param inset - 四周留多少
		 * @returns `"x,y x,y …"`
		 */
		function polyPoints(points, edge, inset) {
			const span = Math.max(0, edge - inset * 2)
			return points.map(([x, y]) => `${(inset + x * span).toFixed(2)},${(inset + y * span).toFixed(2)}`).join(' ')
		}

		/**
		 * 一个形状画出来占多大。`grow` 是为了让不同形状的**面积**看齐，不是边长。
		 * @param shape - shapeSpec 的结果
		 * @param size - 点的直径
		 * @returns 边长（像素）
		 */
		function shapeBox(shape, size) {
			return size * (shape.grow === undefined ? 1 : shape.grow)
		}

		/**
		 * 一个形状在**屏幕上横向实际占多宽**。列距要按它来留，不能按 `shapeBox`。
		 *
		 * ⚠️ 和 `shapeBox` 的差别在菱形这类 `spin` 形状上：它是个正方形转了 45°，
		 *    边长还是 `shapeBox`，但**外接宽度是对角线**，多出 41%。
		 *    按边长留列距的话，两列菱形的尖角会正好戳到一起。
		 *    （`reachFor` 里那个 `size * 0.71` 就是这条的一半，两处是同一个事实。）
		 * @param shape - shapeSpec 的结果
		 * @param size - 点的直径
		 * @returns 横向占宽（像素）
		 */
		function drawnWidth(shape, size) {
			const edge = shapeBox(shape, size)
			return shape.spin ? edge * Math.SQRT2 : edge
		}

		/**
		 * 一个形状在**屏幕上竖向实际占多高**。连线在两端让位要按它来留。
		 *
		 * ⚠️ 只有自定义字和 `drawnWidth` 不对称：字是**横着摊开**的，`grow` 描述的是
		 *    它横向占几倍宽，竖直方向永远只有一个字那么高。按 `shapeBox` 让位的话，
		 *    挂了个 3 字标签的点上下会凭空空出两倍的缝。
		 * @param shape - shapeSpec 的结果
		 * @param size - 点的直径
		 * @returns 竖向占高（像素）
		 */
		function shapeHeight(shape, size) {
			// 字是横着摊开的：`grow` 说的是横向几倍宽，竖直方向永远只有一个字那么高，
			// 再加上外面那圈框 —— 所以是 `GLYPH_PAD`，不是 `grow`。
			if (shape.glyph !== undefined) return size * GLYPH_BOX
			return shapeBox(shape, size)
		}

		/**
		 * 上传的图的地址。
		 * @param id - 图片 id（内容哈希）
		 * @returns URL
		 */
		function iconUrl(id) {
			// ⚠️ 要带上 net.js 试出来的前缀：局域网页面走的是 /remote 通道，
			//    而这是 CSS background 里的 url()，被围栏拒了不会重试，图就那么空着了。
			return `${apiPrefix()}${ICON_URL}?id=${encodeURIComponent(id)}`
		}

		/**
		 * 收藏的黄。**全局只有这一个色值**，明暗两边都从它算出来。
		 *
		 * 【为什么不再手写两版】原来是 `{dark:'#e3b341', light:'#b8860b'}`。亮色那版是把
		 * 同一个黄压深到能在白底上读出来（对白底 3.25:1），代价是它**已经不像黄了** ——
		 * 深金 `#b8860b` 的相对亮度只有 0.27，摆在白底上眼睛读成的是"一圈黑线"
		 * （John 报的"浅色模式下特别黑"）。
		 *
		 * 【为什么是这个值】这是 Open Color 的 yellow-4。挑它的判据是可以量的：
		 *   · 亮度 0.69 —— 够亮，深底上 13.3:1，一眼是黄的
		 *   · 色相 47°  —— 暖金，不是 58° 那种发酸的柠檬黄
		 *   · 由它算出的描边 `#b88f00` 在白底上 3.01:1，对星身 2.11:1，两头都描得出边
		 * （老的 `#e3b341` 亮度只有 0.49，算出来的描边对星身才 1.54:1，边几乎看不见。）
		 *
		 * 【它怎么落到两种底色上】不靠"星身一个色、描边另一个色"那套分工了 —— 那正是
		 * "同一个色号，普通节点和收藏节点看起来不一样"的来源。现在和别的颜色走同一条路：
		 * 上屏前过一遍 `readable`，暗底上它自己就够亮（13.3:1，一个像素不变），
		 * 亮底上整体压深到 3:1。**描边和填充永远是这同一个颜色**，只差一个透明度。
		 */
		const STAR_COLOR = '#ffd43b'

		/**
		 * 算对比度用的参考底色。
		 *
		 * ⚠️ 真实底色是宿主的 CSS 变量（`--dsw-alias-bg-layer-1`），JS 读不到也算不了，
		 *    所以拿这两个当代表。偏一点无所谓：`fitContrast` 只用它定"往亮调还是往暗调、调到哪"。
		 */
		const BACKDROP = { dark: '#0d1117', light: '#ffffff' }

		/** 图形类元素的对比度下限（WCAG 1.4.11 非文本对比度就是 3:1）。 */
		const CONTRAST_MIN = 3

		/**
		 * 普通态下填充的不透明度。
		 *
		 * **全局只有这一个数**。以前四个角色各写一个（普通=不填、当前=0.18、压缩=0.3、
		 * 空=0.15），于是同一个色号挂到不同角色上深浅差一倍，谁都说不清"我设的颜色"
		 * 到底应该长什么样 —— John 报的"看起来有色差"就是这条。
		 */
		const FILL_ALPHA = 0.18

		/**
		 * 把一个颜色推到对当前底色**至少 3:1**，方向按明暗定。
		 *
		 * 【为什么要有这一步】用户挑的色号是个绝对值，而它要落在两种底色上。亮黄
		 * `#ffd43b` 对深底 13:1（好看），对白底只有 1.4:1（基本看不见）。业界的做法是
		 * **令牌随主题解析**（Material 的 tonal palette、Primer 的 functional color）：
		 * 同一个语义色在亮暗两套里本来就是两个不同的明度，而不是画的时候临时补救。
		 * 这里就是那一步 —— 一个颜色上屏前先过它，之后描边和填充都从结果派生。
		 *
		 * ⚠️ 只推明度，色相和饱和度不动（`fitContrast` 保证）。推的是"刚好够"的那一档，
		 *    不是推到底 —— 调过头只会离用户挑的那个颜色越来越远。
		 * @param hex - 用户挑的颜色 `#rrggbb`
		 * @param dark - 是不是暗色主题；省略按暗色算（`THEME` 就是暗色版）
		 * @returns `#rrggbb`
		 */
		function readable(hex, dark) {
			const light = dark === false
			const page = light ? BACKDROP.light : BACKDROP.dark
			if (contrastRatio(hex, page) >= CONTRAST_MIN - 1e-9) return hex
			// 亮底上往深里推，深底上往亮里推 —— 反过来推只会撞进底色里
			return fitContrast(hex, page, CONTRAST_MIN, light ? 'darker' : 'lighter')
		}

		/**
		 * 实心底上放什么颜色的内容（自定义的那个字）。
		 *
		 * 就是业界说的 on-color：底色实了之后，压在上面的字必须换成和底色对比最大的那个，
		 * 不然字会糊进底色里 —— **而且恰好是"正看着的这一轮"最糊**，因为它填得最实。
		 * @param hex - 底下那块实色
		 * @returns `#ffffff` 或 `#0d1117`
		 */
		function onAccent(hex) {
			return contrastRatio(hex, BACKDROP.light) >= contrastRatio(hex, BACKDROP.dark) ? BACKDROP.light : BACKDROP.dark
		}

		// ===== 配色：一套，亮色和暗色各一版 =====
		//
		// 为什么要分明暗两版：同一个色号在白底和深底上**观感完全不同**。亮蓝 `#58a6ff`
		// 在深底上清亮，糊到白底上就发飘、和灰的区分度掉一半。所以亮色版整体压了明度、
		// 提了饱和度（深一点才压得住白底），暗色版则相反。
		//
		// 只有这四个"角色色"是真实色值，因为它们要参与 `rgba()` 运算（路径垫色、外发光）；
		// 其余中性色全走宿主的 `--dsw-alias-*` 变量（见 const.js 的 C）。
		//
		// ⚠️ 改色值的时候**两版一起看**：亮版要压得住白底，暗版要在深底上亮得起来，
		//    只改一边必然有一个模式变难看。test-highlight 的用例 16 盯着这件事。

		/**
		 * 唯一那套配色。
		 *
		 * 空节点跟当前路径同色：它本来就永远在当前路径上，不该长得像另一种东西。
		 * 虚线边才是它自己的记号（在 ROLES 里），不跟着颜色走。
		 */
		const PALETTE = {
			normalColor: '#6e7681', currentColor: '#58a6ff', compactColor: '#ffa657',
			emptyColor: '#58a6ff', unreadColor: '#3fb950', favoriteColor: STAR_COLOR,
		}

		/**
		 * 形状默认值。颜色跟着 `PALETTE` 走，不写在这儿。
		 *
		 * `favoriteColor` **不在这儿，在 `PALETTE` 里**，和另外四个角色色一样分明暗两版 ——
		 * 明暗自适应属于"默认值"这一层。形状不分明暗，所以 `favoriteShape` 留在这儿。
		 */
		const SHAPE_DEFAULTS = {
			normalShape: 'circle',
			currentShape: 'circle',
			compactShape: 'triangle',
			emptyShape: 'circle',
			unreadShape: 'circle',
			favoriteShape: 'star',
		}

		/**
		 * 出厂默认的颜色 + 形状。
		 *
		 * ⚠️ **不分明暗，只有这一套。** 以前是 `{dark, light}` 两版，切主题时整棵树换色。
		 *    John 的原话："不需要明暗不一样了，全调成一样的" —— 起因是同一个收藏，暗色下量到
		 *    #ffd43b、浅色下量到 #b88f00，他要的是"一个颜色就是一个颜色"。
		 *    代价写明白：浅色主题下这几个色的对比度不再有人担保（当前色 #58a6ff 对白底只有
		 *    2.4:1）。这是**他明确要的取舍**，别哪天"顺手修一下"又给改回两版。
		 *
		 * @returns 四个角色的颜色 + 收藏色 + 各自的形状
		 */
		function paletteOf() {
			return Object.assign({}, SHAPE_DEFAULTS, PALETTE)
		}

		/**
		 * 默认主题。
		 *
		 * 留着它是因为一堆地方要一个"没有设置时也能画"的兜底（`shapeOf(kind, active)`
		 * 不传 theme 时用的就是它）。
		 */
		const THEME = paletteOf()


		// ===== 收藏：五角星 =====
		//
		// 收藏和「角色」（普通/当前/压缩/空）**正交** —— 它不是第五种节点，而是盖在任何一种
		// 节点上的一层记号，所以它既不进 ROLES，也不进 THEME / 设置卡。
		// （进了 THEME 就得在设置里给它配颜色和形状，而"收藏"的意思本来就钉死在
		//  "黄色五角星"这四个字上，可配等于可改坏。test-highlight 用例 15 那条
		//  「THEME 的每个键都要在设置里露面」的不变式也就自然保住了。）

		/**
		 * 五角星的顶点。外接圆半径 0.5（顶格），内角半径按正五角星的 1/φ² ≈ 0.382 收进去。
		 *
		 * 算出来而不是抄一串小数：改成六角星只要把 `points` 换成 6，
		 * 而一串手抄的坐标改错一个小数点是看不出来的。
		 * @param points - 几个角
		 * @param inner - 内角半径占外角的比例
		 * @returns 单位框（0..1）里的顶点，可直接交给 polyPoints
		 */
		function starPoly(points, inner) {
			const tips = points === undefined ? 5 : points
			const ratio = inner === undefined ? 0.382 : inner
			const out = []
			for (let i = 0; i < tips * 2; i += 1) {
				// 从正上方开始（-90°），外角内角交替
				const angle = (Math.PI / tips) * i - Math.PI / 2
				const r = 0.5 * (i % 2 === 0 ? 1 : ratio)
				out.push([0.5 + r * Math.cos(angle), 0.5 + r * Math.sin(angle)])
			}
			return out
		}

		/**
		 * 收藏节点的**默认**形状。
		 *
		 * `grow` 和别的多边形一样交给 `growOf` 算：正五角星（R=0.5, r=0.191）占单位框
		 * 约 0.281，正圆占 π/4 ≈ 0.785，所以放大 √(0.785/0.281) ≈ 1.67 倍看着才一样大。
		 * 直接和圆同边长的话，星星的五个角把面积摊开，看着会小一圈。
		 *
		 * ⚠️ 它**不在 `SHAPES` 里**，所以 `shapeSpec('star')` 认不得它（会退回圆）。
		 *    这是故意的：五角星是"收藏"这层记号的专属，进了 SHAPES 就会出现在四个角色的
		 *    形状选择器里，于是"哪个是收藏"当场失效。收藏自己那条路走 `favShape`。
		 */
		const STAR = poly('star', starPoly())

		/**
		 * 一个收藏节点该用哪个形状。
		 *
		 * 收藏**可以换图标**（详情卡里那一排）。颜色**默认**恒为那个黄 ——
		 * 那是"一眼能扫出来"的全部依据，所以不改的话谁都是黄的；
		 * 真要按点分色（比如红=待办、绿=已验证）也给得出，见 `want`。
		 * @param want - 用户挑的形状值：预设 id / `char:<字>` / `img:<id>`；空 = 默认
		 * @param span - 自定义字最多摊几倍宽（列距被压过时给小一点，见 `glyphSpanFor`）；缺省全宽
		 * @returns 画法；空或认不得一律退回五角星
		 */
		function favShape(want, span) {
			const text = typeof want === 'string' ? want.trim() : ''
			if (text === '' || text === STAR.value) return STAR
			const spec = shapeSpec(text, span)
			// ⚠️ `shapeSpec` 认不得的东西退回的是**圆**，而收藏的默认不是圆是星。
			//    不拦这一下的话，手改配置写错一个字，一屏收藏全变成普通圆点。
			return spec.value === text ? spec : STAR
		}


		/**
		 * WCAG 相对亮度。
		 * @param hex - `#rrggbb`
		 * @returns 0..1；认不出来的返回 0
		 */
		function relLuminance(hex) {
			const matched = /^#([0-9a-fA-F]{6})$/.exec(String(hex || ''))
			if (matched === null) return 0
			const parts = [0, 2, 4].map((at) => {
				const channel = Number.parseInt(matched[1].slice(at, at + 2), 16) / 255
				return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
			})
			return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]
		}

		/**
		 * 两个颜色的对比度，1..21。
		 * @param one - `#rrggbb`
		 * @param other - `#rrggbb`
		 * @returns 比值，恒 >= 1
		 */
		function contrastRatio(one, other) {
			const a = relLuminance(one)
			const b = relLuminance(other)
			return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
		}

		/**
		 * `#rrggbb` → HSL（h 0..360，s/l 0..1）。
		 * @param hex - `#rrggbb`
		 * @returns `{h, s, l}`
		 */
		function hexToHsl(hex) {
			const matched = /^#([0-9a-fA-F]{6})$/.exec(String(hex || ''))
			if (matched === null) return { h: 0, s: 0, l: 0 }
			const [r, g, b] = [0, 2, 4].map((at) => Number.parseInt(matched[1].slice(at, at + 2), 16) / 255)
			const high = Math.max(r, g, b)
			const low = Math.min(r, g, b)
			const span = high - low
			const l = (high + low) / 2
			if (span === 0) return { h: 0, s: 0, l }
			const s = span / (1 - Math.abs(2 * l - 1))
			const h = high === r
				? ((g - b) / span + (g < b ? 6 : 0))
				: high === g
					? (b - r) / span + 2
					: (r - g) / span + 4
			return { h: h * 60, s, l }
		}

		/**
		 * HSL → `#rrggbb`。
		 * @param hsl - `{h, s, l}`
		 * @returns `#rrggbb`
		 */
		function hslToHex(hsl) {
			const h = ((hsl.h % 360) + 360) % 360
			const s = Math.min(1, Math.max(0, hsl.s))
			const l = Math.min(1, Math.max(0, hsl.l))
			const c = (1 - Math.abs(2 * l - 1)) * s
			const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
			const m = l - c / 2
			const slot = Math.floor(h / 60) % 6
			const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][slot]
			return `#${rgb.map((one) => Math.round((one + m) * 255).toString(16).padStart(2, '0')).join('')}`
		}

		/**
		 * 把一个颜色**只调明度**，直到它对指定底色够 `target` 倍对比度。
		 *
		 * 色相和饱和度一个都不动 —— 所以调出来的还是"同一个颜色"，只是深浅换了。
		 * 已经够了就原样返回（暗色模式下那个黄走的就是这条：对深底 9.7:1，一个像素不变）。
		 * 那个提前返回只是**省一次二分**，不是行为保证 —— 二分本来也会收敛回原色。
		 *
		 * 往哪边调：缺省由底色决定（底色亮就往深里调，底色深就往亮里调）。
		 * `dir` 给 `'darker'` / `'lighter'` 可以钉死方向 —— `readable` 就钉死：
		 * 亮底往深里调、深底往亮里调，反过来只会撞进底色里。
		 * 调到 0 或 1 还够不着就交回能拿到的最好的那个 —— 纯黑纯白都够不着的目标不存在，
		 * 但传进来一个奇怪的 target 时不该死循环。
		 *
		 * 小例子（`#e3b341` 对白底，目标 3）：
		 *   原色亮度 0.49，对白底才 1.95:1 → 往深里二分，明度从 0.57 一路压到约 0.42，
		 *   得到一个更深的金色，对白底 3.0:1；色相仍是 42°、饱和度仍是 73%。
		 * @param hex - `#rrggbb`
		 * @param backdrop - 底色 `#rrggbb`
		 * @param target - 对比度目标，缺省 `CONTRAST_MIN`
		 * @param dir - `'darker'` / `'lighter'` 钉死方向；缺省看底色
		 * @returns `#rrggbb`；认不出来的原样返回
		 */
		function fitContrast(hex, backdrop, target, dir) {
			const want = Number.isFinite(target) && target > 1 ? target : CONTRAST_MIN
			if (!/^#[0-9a-fA-F]{6}$/.test(String(hex || ''))) return hex
			if (contrastRatio(hex, backdrop) >= want) return hex
			const hsl = hexToHsl(hex)
			// 缺省：底色亮 → 往深里调；底色深 → 往亮里调
			const down = dir === 'darker' ? true : dir === 'lighter' ? false : relLuminance(backdrop) > 0.5
			let lo = down ? 0 : hsl.l
			let hi = down ? hsl.l : 1
			let best = down ? hslToHex({ h: hsl.h, s: hsl.s, l: 0 }) : hslToHex({ h: hsl.h, s: hsl.s, l: 1 })
			// 二分 24 次，明度精度到 1e-7 —— 远超 8 位色深分得出的粒度
			for (let step = 0; step < 24; step += 1) {
				const mid = (lo + hi) / 2
				const tried = hslToHex({ h: hsl.h, s: hsl.s, l: mid })
				if (contrastRatio(tried, backdrop) >= want) {
					// 够了就往回收一点，取**刚好够**的那个（调过头只会更暗/更白，更不像原色）
					best = tried
					if (down) lo = mid
					else hi = mid
				} else if (down) hi = mid
				else lo = mid
			}
			return best
		}


		/**
		 * 收藏节点的颜色。
		 *
		 * **和普通节点同一条规则** —— 这正是它存在的全部意义：收藏只换「用哪个色号」和
		 * 「画成什么形状」，怎么上色一个字都不改。所以一个普通节点和一个收藏节点配同一个
		 * 色号时，它俩长得一模一样（只差形状），不会再出现 John 报的那种"同一个颜色，
		 * 看起来却有色差"。
		 *
		 * ⚠️ 别再给收藏开小灶。以前它是"星身填亮黄 + 描边另算一个压深的同色"，于是
		 *    同一个 `#ffd43b`，普通节点是"空心黄边"、收藏是"实心黄 + 暗黄边"——
		 *    三个颜色，用户设的只有一个，哪个都对不上。
		 * @param focused - 正看着这一轮（= 当前点）
		 * @param icon - 这个点自己挑的图标；空 = 跟着默认走
		 * @param want - 这个点自己挑的颜色；空 / 认不得 = 跟着默认走
		 * @param theme - 当前主题；收藏的默认色和默认图标在设置里可改，从这儿取
		 * @param span - 自定义字最多摊几倍宽（列距被压过时给小一点）；缺省全宽
		 * @returns 和 `inkOf` 一模一样的 `{accent, ink, fill, solid}`，外加一个 `shape`
		 */
		function starSkin(focused, icon, want, theme, span) {
			const skin = theme || paletteOf()
			// 用户改过这个点就用他挑的；没改过就用设置里的默认；设置也认不得就退回出厂那个黄。
			// 认得严一点：这个字符串要直接进 CSS。
			const ok = (value) => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
			const seed = (ok(want) ? want : ok(skin.favoriteColor) ? skin.favoriteColor : STAR_COLOR).toLowerCase()
			return Object.assign(paint(seed, focused), {
				shape: favShape(icon === undefined || icon === null || icon === '' ? skin.favoriteShape : icon, span),
			})
		}

		// ===== 角色表：一个节点长什么样，全从这里查 =====
		//
		// 四个角色，**不是**四种 kind：`normal` 这一种 kind 站在当前路径上时算 `current`。
		// 形状归 kind/active（角色），状态归 focused（实心填充 + 外发光），两者**正交** ——
		// 以前是 `kind = focused ? 'current' : node.kind`，压缩节点一滑到就变回蓝圆点，
		// "一眼看出是压缩节点"恰好在最该看清的时候失效。别再把状态塞回 kind 里。
		//
		// 加第五个角色（比如"出错的那一轮"）要动的地方：这张表 + THEME 的两个默认值 +
		// settings-model.js 的 ROWS + host 的 SETTINGS_SCHEMA。画的那三个函数一行都不用改。

		/**
		 * 角色表。
		 *   · `color` / `shape` —— 到主题里查哪两个字段（字段名必须和 host 的 schema 对得上）
		 *   · `own`  —— 自带颜色，不随"在不在当前路径上"变（靠颜色表明**自己是什么**，
		 *               而不是表明**自己在哪**）
		 *   · `dashed` —— 虚线边，"还没说话"的记号；不跟着配置走
		 *
		 * ⚠️ **这里不许再出现"描边多透明""填充多透明"这类数字。** 原来四个角色各写一份
		 *    （普通=不填、当前=0.18、压缩=0.3、空=0.15，描边还有 1 和 0.9 之分），
		 *    于是同一个色号挂到不同角色上深浅差一倍。深浅归 `paint`，那儿只有一个 `FILL_ALPHA`。
		 */
		const ROLES = {
			normal: { color: 'normalColor', shape: 'normalShape' },
			current: { color: 'currentColor', shape: 'currentShape' },
			compact: { color: 'compactColor', shape: 'compactShape', own: true },
			empty: { color: 'emptyColor', shape: 'emptyShape', own: true, dashed: true, plus: 2 },
			// 未读：别的分支跑完了你还没看（graph.js 按宿主的 completed 标）。绿色，自带颜色 ——
			// 它永远不在当前路径上（当前会话不会是"没在看"的），own 只是把这条说死。
			unread: { color: 'unreadColor', shape: 'unreadShape', own: true },
		}

		/**
		 * 一个节点此刻算哪个角色。
		 * @param kind - 节点形态（normal / compact / empty）
		 * @param active - 在当前路径上
		 * @returns ROLES 的键
		 */
		function roleOf(kind, active) {
			if (ROLES[kind] !== undefined && ROLES[kind].own === true) return kind
			return active ? 'current' : 'normal'
		}

		/**
		 * 这个角色画成虚线边吗。
		 * @param kind - 节点形态
		 * @returns 是否虚线
		 */
		function dashedOf(kind) {
			return ROLES[kind] !== undefined && ROLES[kind].dashed === true
		}

		/**
		 * 一个点实际画多大。
		 *
		 * 空节点比别人大 2px —— 它是个占位，和普通节点一样大就看不出"这儿还能开一条"。
		 * ⚠️ **两拨人要用同一个答案**：真正画点的 Rail，和算连线该在哪儿停的 `reachFor`。
		 *    以前各写一遍 `kind === 'empty' ? dotSize + 2 : dotSize`，改一处线就戳进点里。
		 * @param kind - 节点形态
		 * @param dotSize - 基准直径
		 * @param grow - 鱼眼缩放，缺省 1
		 * @returns 直径（像素）
		 */
		function dotSizeOf(kind, dotSize, grow) {
			const role = ROLES[kind]
			const plus = role !== undefined && role.plus !== undefined ? role.plus : 0
			return (dotSize + plus) * (grow === undefined ? 1 : grow)
		}


		/**
		 * 给颜色加透明度。主题色是 `#rrggbb`，但路径垫色 / 外发光 / 连线都要半透明，
		 * 所以统一在这里转成 rgba —— 用户换了主色，这些派生色自动跟着换。
		 * @param hex - `#rrggbb`
		 * @param alpha - 0..1
		 * @returns rgba() 字符串；认不出来就原样返回
		 */
		function fade(hex, alpha) {
			const matched = /^#([0-9a-fA-F]{6})$/.exec(String(hex || ''))
			if (matched === null) return hex
			const value = Number.parseInt(matched[1], 16)
			return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`
		}

		/**
		 * 一个形状值解析成画法。认不得的一律退回圆形 —— 存进设置的是任意字符串，
		 * 手改配置文件写错了不该把树画成空白。
		 * @param want - 预设 id，或 `char:<字>`
		 * @returns `{value, radius, spin, clip?, glyph?}`
		 */
		function shapeSpec(want, span) {
			const text = typeof want === 'string' ? want : ''
			if (text.startsWith(CUSTOM)) {
				const raw = text.slice(CUSTOM.length).trim()
				// ⚠️ `value` 一律是**原文**，不是截断后的那几个字 —— 它是存进设置里的那个值，
				//    截了就存不回去、`isShape` 也会当场认不得自己。截断只发生在 `glyph` 上。
				if (raw !== '' && [...raw].length <= GLYPH_STORE_MAX) {
					// `span` = 字最多摊几倍宽。不给就是全宽 `GLYPH_SPAN`；列距被压过时 Rail 会给小一点
					// （`glyphSpanFor`），那就多截几个字 —— 框跟着窄回去，不再叠到隔壁列上。
					const fit = spanOf(span)
					const glyph = glyphFit(raw, fit / GLYPH_MIN_SCALE)
					// grow = 横向占几倍宽。挂在 spec 上，列距和连线让位就自动跟着走了。
					// `grow` 是**连框在内**的占宽，`glyphGrow` 已经把那圈 `GLYPH_PAD` 算进去了
					return { value: text, radius: 'px', spin: false, glyph, grow: glyphGrow(glyph, fit), span: fit }
				}
			}
			if (text.startsWith(PICTURE)) {
				// id 是内容哈希，样子固定。不肯宽松认是因为它要拼进 URL —— 认宽了等于
				// 把一个用户可控的字符串塞进 src，越界读文件就是这么来的
				const id = text.slice(PICTURE.length)
				if (/^[0-9a-f]{32}$/.test(id)) return { value: text, radius: 'px', spin: false, image: id }
			}
			return SHAPES.find((one) => one.value === text) || SHAPES[0]
		}

		/**
		 * 设置里那颗小预览：按形状值画出形状本身。和树上的点共用 shapeSpec，
		 * 所以选择器上看到的就是节点将来长的样子 —— 不需要"圆形""菱形"这些字。
		 * @param want - 形状值
		 * @param color - 用什么颜色画
		 * @param size - 边长
		 * @param dashed - 画成虚线（空节点那一行用）
		 * @param override - 已经解析好的画法。收藏那排要用 `favShape` 解（`'star'` 在
		 *                   `shapeSpec` 眼里是认不得的，会退回圆），所以给个口子让调用方
		 *                   把解析权拿走 —— 而不是在这里再塞一个"是不是收藏"的开关。
		 * @returns 一个 <span>
		 */
		function preview(want, color, size, dashed, override) {
			const spec = override === undefined || override === null ? shapeSpec(want) : override
			// ⚠️ 选择器里看到的必须是**节点平时的样子**，所以走同一个 `paint`（非实心那一档）。
			//    以前这里写死 0.3、树上普通节点又是不填 —— 于是选择器里挑的和树上画出来的
			//    深浅对不上；收藏那排更离谱，选择器是半透明、树上是实心。
			const skin = paint(color, false)
			const drawn = spec.poly !== undefined || spec.glyph !== undefined || spec.image !== undefined
			return h('span', {
				style: {
					position: 'relative', display: 'inline-block', boxSizing: 'border-box',
					width: `${size}px`, height: `${size}px`,
					borderRadius: spec.radius === 'px' ? '2px' : spec.radius,
					borderWidth: drawn ? '0px' : '1.5px', borderStyle: dashed === true ? 'dashed' : 'solid', borderColor: color,
					background: spec.image !== undefined ? `center center / contain no-repeat url("${iconUrl(spec.image)}")` : drawn ? 'none' : skin.fill,
					color, fontSize: `${size}px`, lineHeight: `${size}px`, textAlign: 'center',
					transform: spec.spin ? 'rotate(45deg) scale(.78)' : 'none',
				},
				// ⚠️ 字要按 `size / GLYPH_PAD` 画：这里的外框是固定的 size×size 小方块，
				//    而带框的字占 `size × GLYPH_PAD`，照原尺寸画会从选择器按钮里溢出来。
				//    缩回去之后单字正好填满这颗预览，和别的形状一样齐。
			}, dotInside(spec, spec.glyph === undefined ? size : size / GLYPH_PAD, skin, 1.5, dashed))
		}

		/**
		 * 某个节点该用什么形状。
		 *
		 * ⚠️ 四个角色**各有各的形状**：压缩看 compactShape，树根空节点看 emptyShape，
		 *    在当前路径上看 currentShape，其余看 normalShape。以前这里把 current 和 normal
		 *    合成一个，于是设置里"当前路径形状"怎么改都没反应 —— John 报的"改了好像
		 *    没反应"就是这条。
		 * @param kind - 节点形态（normal / compact / empty）
		 * @param active - 在当前路径上
		 * @param theme - 主题
		 * @param span - 角色形状是自定义字时最多摊几倍宽（列距被压过时给小一点）；缺省全宽
		 * @returns 画法
		 */
		function shapeOf(kind, active, theme, span) {
			const role = ROLES[roleOf(kind, active)]
			return shapeSpec((theme || THEME)[role.shape], span)
		}

		/**
		 * **全树唯一的上色规则。** 一个颜色进来，描边和填充出去。
		 *
		 * ```
		 * 普通态：描边 = 这个色        填充 = 这个色 @ FILL_ALPHA
		 * 实心态：描边 = 这个色        填充 = 这个色（不透明）
		 * ```
		 *
		 * 描边和填充**永远是同一个颜色**，差别只有一个透明度 —— 所以"我设的那个颜色"
		 * 指的就是它，不存在第二个答案。这是 Material / Primer / Ant Design 这些成熟
		 * 设计系统的通行写法（一个 accent 令牌，填充是它的低透明度版，选中时填实）。
		 *
		 * 实心态**只有一个含义：正看着这一轮**。别再往里塞第二个含义 —— 收藏、压缩、
		 * 空节点靠颜色和形状表达自己，不靠填不填实。
		 * @param color - 用来画的颜色 `#rrggbb`，**原样使用**
		 * @param focused - 正看着这一轮
		 * @returns `{accent, ink, fill, solid}`
		 */
		function paint(color, focused) {
			// ⚠️ **颜色原样用，一个像素不动。** 这里一度会先过一遍 `readable`（对底色不足
			//    3:1 就推深/推亮），结果是用户在设置里挑了 `#fff833`、树上画出来却是
			//    `#9e9800` —— 设置卡和屏幕上两个色号对不上，John 当场就拿取色器抓到了。
			//    那违反了 `themeFrom` 早就立下的规矩：**没改过的跟着明暗走，改过的钉死。**
			//    明暗自适应属于"默认值"那一层（`PALETTE` 分两版），不属于"画"这一层。
			const ink = color
			const solid = focused === true
			// accent（外发光）就用同一个色。以前它另取"这个 kind 在当前路径上的颜色"，
			// 于是一个配成绿色的普通节点，滚到它那一轮时会发蓝光 —— 又一个对不上的颜色。
			return { accent: ink, ink, fill: solid ? ink : fade(ink, FILL_ALPHA), solid }
		}

		/**
		 * 一个节点该用哪个颜色，然后交给 `paint` 上色。
		 * @param kind - normal / compact / empty
		 * @param active - 在当前路径上
		 * @param focused - 正看着这一轮
		 * @param theme - 颜色与形状；设置里改过的从这儿来（见 `themeFrom`）
		 * @returns `{accent, ink, fill, solid}`
		 */
		function inkOf(kind, active, focused, theme) {
			const skin = theme || paletteOf()
			return paint(skin[ROLES[roleOf(kind, active)].color], focused)
		}

		/**
		 * 一个节点长什么样。
		 *
		 * ⚠️ 所有分支必须返回**相同的 key 集合**，边框只用 longhand，不许写 `border` 简写。
		 *    React 会把"上一帧有、这一帧没有"的属性置空，简写和 longhand 混用时
		 *    切回普通态会掉成白边框 —— 滑过一个点白一个（DESIGN.md §5）。
		 *
		 * ⚠️ 形状归 `kind`/`active`，状态归 `active`/`focused`，两者**正交**。
		 *    以前是 `kind = focused ? 'current' : node.kind`，压缩节点一滑到就变回蓝圆点 ——
		 *    "一眼看出是压缩节点"恰好在最该看清的时候失效。别再把状态塞回 kind 里。
		 * 描边和外发光都按直径同比例走，否则点放大后边框细得看不见。
		 * @param kind - normal / compact / empty
		 * @param active - 在当前路径上
		 * @param hover - 鼠标停在它上面
		 * @param size - 直径
		 * @param focused - 正看着这一轮
		 * @param theme - 颜色与形状，缺省用 THEME
		 * @param alpha - 鱼眼透明度，缺省 1；乘在原有透明度上，不是覆盖
		 * @param star - `starSkin()` 的结果；给了就整个换成五角星（收藏），不给就照角色画
		 * @returns 内联样式
		 */
		function dotStyle(kind, active, hover, size, focused, theme, alpha, star) {
			const k = size / Z.dot
			// 收藏过的点整个换成五角星：形状和颜色都由 `star` 说了算，角色那一套全部让位。
			// 之所以传进来一个**算好的 skin** 而不是一个 `starred` 布尔，是因为星星的黄
			// 要分明暗两版，而 dotStyle 手里只有 theme、不知道现在是明是暗。
			// 收藏的形状由 `starSkin` 一起带过来（用户能在详情卡里换图标）；
			// 老调用方只传 `{accent, ink, fill}` 的话退回五角星。
			const shape = star === undefined ? shapeOf(kind, active, theme) : star.shape || STAR
			const { accent, ink, fill } = star === undefined ? inkOf(kind, active, focused, theme) : star
			// 多边形 / 字 / 图片都不靠这个 <span> 的 border+background 成形：
			// 方框会在图形外面套一圈，所以这三类一律把方框关掉，由里面的内容自己画。
			// 外发光也得换 —— box-shadow 画的是**方框**的光晕，套在三角外面就是个方的光。
			const drawn = shape.poly !== undefined || shape.glyph !== undefined || shape.image !== undefined
			return {
				width: `${size}px`, height: `${size}px`,
				borderRadius: shape.radius === 'px' ? `${1.5 * k}px` : shape.radius,
				borderWidth: drawn ? '0px' : `${1.5 * k}px`,
				// 星星不画虚线：它自己就是记号了，再虚一圈只会看不清那五个角
				borderStyle: star === undefined && dashedOf(kind) ? 'dashed' : 'solid',
				borderColor: ink,
				background: shape.image !== undefined ? `center center / contain no-repeat url("${iconUrl(shape.image)}")` : drawn ? 'none' : fill,
				color: ink,
				fontSize: `${size}px`,
				lineHeight: `${size}px`,
				textAlign: 'center',
				boxShadow: focused && !drawn ? `0 0 0 ${3 * k}px ${fade(accent, 0.22)}` : 'none',
				filter: focused && drawn ? `drop-shadow(0 0 ${2 * k}px ${fade(accent, 0.75)})` : 'none',
				boxSizing: 'border-box',
				// 鱼眼的淡是**乘**上去的：路径外的点本来就只有 0.4，再乘一次才是"更远更淡"。
				// 直接赋值的话最外圈反而比路径外的普通点更亮，越远越显眼，正好反了。
				// 收藏过的点**不跟着路径外那一档淡**（0.4 → 0.85）：收藏的意思就是"待会儿
				// 我要回来找它"，而它多半不在当前路径上 —— 淡到看不见就白收藏了。
				opacity: (focused || active ? 1 : star === undefined ? 0.4 : 0.85) * (alpha === undefined ? 1 : alpha),
				transition: 'transform .12s ease, opacity .12s ease',
				transform: `${hover ? 'scale(1.4)' : 'scale(1)'}${shape.spin ? ' rotate(45deg)' : ''}`,
			}
		}

		/**
		 * 方框画不出来的那部分内容：多边形交给 `<svg><polygon>`，自定义字就是那个字。
		 * 圆/方/菱/图片靠 `dotStyle` 的 border+background 就够了，这里返回 null。
		 *
		 * ⚠️ polygon 的描边宽度、描边色、填充色和别的形状**用同一套**（`inkOf` + `1.5k`），
		 *    不然一排空心圆里混一个实心三角，一眼就看得出是两拨人画的。
		 * @param shape - shapeSpec 的结果
		 * @param size - 点的直径
		 * @param skin - `inkOf` 的结果
		 * @param stroke - 描边宽度，和同尺寸下方框类形状的边框一样粗
		 * @returns 子节点，或 null
		 */
		function dotInside(shape, size, skin, stroke, dashed) {
			// ⚠️ 字**不能**直接当 <span> 的文本内容返回。那个 span 是 size×size 的方框，
			//    两个字以上就会从右边糊出去（不是居中溢出）—— 这就是"超过 2 个字就不对劲"的
			//    另一半。和多边形一样绝对居中，字号按字数自己缩，横向往两边等量溢出。
			if (shape.glyph !== undefined) return h('span', { style: glyphBoxStyle(shape, size, skin, stroke, dashed) }, shape.glyph)
			if (shape.poly === undefined) return null
			const edge = shapeBox(shape, size)
			return h(
				'svg',
				{
					width: edge, height: edge, 'aria-hidden': true,
					// 比 <span> 大一圈，所以绝对定位居中，别把自己挤进方框里
					style: { position: 'absolute', left: '50%', top: '50%', marginLeft: `${-edge / 2}px`, marginTop: `${-edge / 2}px`, overflow: 'visible', pointerEvents: 'none' },
				},
				h('polygon', polyProps(shape, size, skin, stroke, dashed)),
			)
		}

		/**
		 * 自定义字外面那个框的内联样式。
		 *
		 * 单独抽出来是为了**能测**（和 `polyProps` 同一个理由）：描边色、填充色、线宽
		 * 必须和方框类形状同源，藏在渲染函数里的话，哪天有人把边去掉或者换个颜色，
		 * 一条断言都不会响 —— 而一排节点里混一个"没有边、直接浮着的字"，一眼就看得出
		 * 是两拨人画的。
		 *
		 * ⚠️ 盒子的大小必须正好是布局给它留的那块（`drawnWidth` × `shapeHeight`）。
		 *    画小了框和字之间空一圈，画大了就糊到隔壁列上 —— 两边都只会在真机上才看见。
		 * @param shape - shapeSpec 的结果，要有 `glyph`
		 * @param size - 点的直径
		 * @param skin - `inkOf` 的结果
		 * @param stroke - 描边宽度，和同尺寸下方框类形状的边框一样粗
		 * @param dashed - 画成虚线（空节点的记号）
		 * @returns 内联样式
		 */
		function glyphBoxStyle(shape, size, skin, stroke, dashed) {
			// `shift`：框在它那一行分到的地盘里不一定居中（贴着导轨右缘、或者被邻居挤了一边），
			// Rail 算好往哪边挪多少（geometry.js 的 boxShift）塞在 spec 上。没有就是居中。
			const shift = Number.isFinite(shape.shift) ? shape.shift : 0
			return {
				position: 'absolute', left: shift === 0 ? '50%' : `calc(50% + ${shift}px)`, top: '50%', transform: 'translate(-50%, -50%)',
				width: `${drawnWidth(shape, size)}px`, height: `${shapeHeight(shape, size)}px`,
				display: 'flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box',
				borderWidth: `${stroke}px`, borderStyle: dashed === true ? 'dashed' : 'solid', borderColor: skin.ink,
				borderRadius: `${shapeHeight(shape, size) * GLYPH_RADIUS}px`,
				// 填充和别的形状同一条规则（`paint`）：平时是主色的 18%，压不住字；
				// 实心时才填满，而那时字会换成 `onAccent` 的对比色，见下面那行。
				background: skin.fill,
				whiteSpace: 'nowrap', pointerEvents: 'none',
				// ⚠️ 实心底上必须换对比色。不换的话字和底同色 —— 而**恰好是"正看着的这一轮"
				//    最看不清**，因为它填得最实。这就是设计系统里的 on-color。
				// 字号按这个 spec 自己的 `span` 算：列距被压过时 spec 是按窄一点的 span 造的，字号要跟上
				fontSize: `${glyphFont(shape.glyph, size, shape.span)}px`, lineHeight: 1,
				color: skin.solid === true ? onAccent(skin.ink) : skin.ink,
			}
		}

		/**
		 * `<polygon>` 上挂的那堆属性。
		 *
		 * 单独抽出来是为了**能测**：描边色、填充色、线宽必须和方框类形状同源，
		 * 藏在渲染函数里的话，哪天有人把 `fill` 改成 `skin.ink`（= 整块填实）
		 * 一条断言都不会响 —— 而那正是 John 说的"质感明显和其他图案不一样"。
		 * @param shape - shapeSpec 的结果，要有 `poly`
		 * @param size - 点的直径
		 * @param skin - `inkOf` 的结果
		 * @param stroke - 描边宽度
		 * @param dashed - 画成虚线（空节点的记号）
		 * @returns polygon 的属性
		 */
		function polyProps(shape, size, skin, stroke, dashed) {
			return {
				points: polyPoints(shape.poly, shapeBox(shape, size), stroke / 2),
				fill: skin.fill,
				stroke: skin.ink,
				strokeWidth: stroke,
				strokeLinejoin: 'round',
				// 虚线是空节点的记号。方框类靠 borderStyle: dashed，多边形只能自己描
				strokeDasharray: dashed === true ? `${(stroke * 2).toFixed(2)} ${(stroke * 1.5).toFixed(2)}` : 'none',
			}
		}

		// ===== geometry.js =============================================

		/**
		 * 导轨上的几何：连线怎么拐、线在哪儿停、鼠标压着哪个点。
		 *
		 * 全是纯函数，坐标系一律是"导轨内"（左上角为原点）。
		 */

		/**
		 * 导轨的一整套尺寸：行高、列宽、点多大、(列,行) 怎么换算成像素。
		 *
		 * 从渲染里抽出来是因为它**全是纯算术**，却是最容易出"差半个像素"那类毛病的地方；
		 * 留在组件里的话，只能靠人眼在浏览器里比对。
		 *
		 * 小例子（聊天区高 600、缩放 100%、12 行、最宽 2 列、全是圆点）：
		 *   available = 600 - 16×2 = 568；rowH = min(24, 568/12) = 24；树高 288；
		 *   dotSize = min(11, 24-6) = 11；最宽形状就是圆点本身 11，
		 *   lane = max(17, 11+5) = 17（下限说了算）；edge = max(22, 16) = 22；
		 *   railWidth = 22 + 2×17 = 56；第 0 列的圆心 x = 56 - 11 = 45。
		 *
		 * 同一棵树，把其中一个点收藏成五角星（1.67 倍）之后：
		 *   最宽形状 = 11 × 1.67 = 18.4；lane = max(17, 23.4) = 23.4；edge = max(22, 23.4) = 23.4；
		 *   railWidth = 23.4 + 2×23.4 = 70.2 —— 列自己撑开了，星星不再和隔壁贴脸。
		 *
		 * 横向也有"放不下就压"这一档，和行高一个道理（见下面的 `room`）。
		 *
		 * @param box - 聊天区的位置和大小
		 * @param scale - 节点缩放百分比
		 * @param rows - 省略之后实际要画几行
		 * @param maxColumn - 导轨要占几列（rail.js 传这一屏实际画出来的最大列，不传整棵树；纯函数本身不关心来源）
		 * @param widestOf - `(dotSize) => 这棵树上画得最宽的那个形状占多少像素`；
		 *                   省略就按"最宽的就是点本身"算（退回老几何）
		 * @param room - 横向最多能占多宽（`railRoom` 算的）。省略 = 不设限
		 * @returns 尺寸表 + 两个换算函数
		 */
		function railLayout(box, scale, rows, maxColumn, widestOf, room, minLane = 0) {
			const z = scaleZ(scale)
			const available = box.height - z.pad * 2
			// 放不下就压行高（下限 rowMin）。鱼眼不额外占行：淡出的那两圈本来就在半径里面，
			// 顶底不再留"放省略号"的空行。
			const rowH = Math.max(z.rowMin, Math.min(z.row, available / Math.max(1, rows)))
			const dotSize = Math.max(z.dotMin, Math.min(z.dot, rowH - z.dotPad))
			// ⚠️ 列距按**这棵树上真画出来最宽的那个形状**留，不能按点的直径留。
			//    `Z.lane` 是圆点时代定的，只够放下 11px 的圆；收藏的五角星要 18.4px，
			//    四角星（sparkle）更要 19.9px —— 硬塞进 17px 的列里，相邻两列就贴在一起。
			//    这里只认"画多宽"，所以以后再加什么形状、用户传什么图标都自动跟着让。
			const widest = Math.max(dotSize, typeof widestOf === 'function' ? widestOf(dotSize) : 0)
			// 第 0 列靠着导轨右缘，留的宽度同理要够它自己画完，否则星星的右半边会探到导轨外面
			let edge = Math.max(z.hit, widest + z.laneGap)
			let lane = Math.max(z.lane, widest + z.laneGap, minLane)
			let railWidth = edge + maxColumn * lane
			// ⚠️ 横向也得有"放不下就压"这一档，和上面的行高一模一样的道理。
			//    列距现在跟着最宽的形状长，岔路一多、再挂几个宽图标，整棵树能一路长到
			//    盖住聊天正文、甚至从屏幕左边出去。`room` 是量出来的剩余空间（见 railRoom）。
			//
			//    压到底为止：`floor` 是"两个点还分得开"的最小列距，比这更窄就是叠在一起，
			//    压了也白压。真到了连 floor 都塞不下的地步（屏幕特别窄 + 树特别宽），
			//    那就让它超出去 —— 这时候把树画糊比画到界外更糟。
			const floor = Math.min(lane, Math.max(z.dotMin + 2, dotSize + 2))
			if (Number.isFinite(room) && room > 0 && railWidth > room) {
				if (maxColumn > 0) {
					lane = Math.max(floor, (room - edge) / maxColumn)
					railWidth = edge + maxColumn * lane
				}
				// 列压到底还超，就只能动第 0 列那格（下限是命中区宽度，再窄就点不中了）
				if (railWidth > room) {
					edge = Math.max(z.hit, edge - (railWidth - room))
					railWidth = edge + maxColumn * lane
				}
			}
			return {
				z,
				available,
				rowH,
				treeHeight: rows * rowH,
				railWidth,
				lane,
				edge,
				dotSize,
				/** 第 column 列的圆心 x。列号从右往左长，所以是减。 */
				xOf: (column) => railWidth - edge / 2 - column * lane,
				/** 第 row 行的圆心 y。 */
				yOf: (row) => row * rowH + rowH / 2,
			}
		}

		/**
		 * 列距压到比一个形状还窄时，这个形状该等比缩到几分之几。
		 *
		 * `railLayout` 压列距的下限是"两个圆点分得开"（`dotSize + 2`），不看形状有多宽：
		 * 星星（1.67 倍）、菱形（1.41 倍）、带框的字（最窄也是 1.7 倍）在那种列距下都会
		 * 叠到隔壁列上（youli42 报的 issue #1 的极端情形：窄到普通圆点都快贴上的时候）。
		 * 修法：画的时候把它**整个等比缩小**到塞得进 `列距 − 间隙`，但**最小缩到一个圆点那么大**
		 * —— 这时它和普通圆点一样只剩两像素缝，看得清是个星星就够了，再小就认不出来了。
		 *
		 * 没压的时候列距本来就按最宽的形状留，算出来恒为 1，画法一个像素都不变。
		 *
		 * 小例子（点 11px、间隙 5px）：
		 *   星星 18.4px、列距 23.4（没压）→ 房间 max(11, 18.4) = 18.4 → 1，原样；
		 *   星星 18.4px、列距 13（压到底）→ 房间 max(11, 8) = 11 → 11/18.4 = 0.6，星星画成 11px。
		 * @param wide - 这个形状按当前点直径画出来多宽（`drawnWidth`）
		 * @param lane - 压完的列距
		 * @param gap - 两列之间至少留多少（`Z.laneGap`）
		 * @param dotSize - 点的直径 —— 缩的下限
		 * @returns 0..1 的倍数
		 */
		function shrinkToLane(wide, lane, gap, dotSize) {
			if (!(wide > 0) || !Number.isFinite(lane)) return 1
			const room = Math.max(dotSize > 0 ? dotSize : 0, lane - (Number.isFinite(gap) ? gap : 0))
			return room > 0 ? Math.min(1, room / wide) : 1
		}

		/**
		 * 同一行上每个节点能摊多宽：自定义字的框向**这一行**的空位借地方（BACKLOG T2）。
		 *
		 * 【为什么】老规则按列距一刀切：列距一压，每个字框都只剩"列距 − 间隙"那么宽，
		 * 2~4 个字的名字全画成「…」。可同一行上往往只有一两格有东西 —— 左右的空位白空着。
		 * 这里把一行当成一条线段来分：每个节点圈一块地盘 `[x − left, x + right]`，
		 * 相邻两块之间留 `gap`，字框就画在自己的地盘里（不一定居中，见 `boxShift`）。
		 *
		 * 规矩：
		 *   · 每块地盘至少盖住自己的**核心** `[x − coreL, x + coreR]`。圆点 / 星星的核心就是
		 *     它自己（半个画宽）；字框的核心是"线从框的平边进出、不戳在圆角上"那么宽。
		 *     核心可以不对称：一个节点自己的岔路拐角（横段拐下去的那一列）也算进它的核心 ——
		 *     自己的字框可以盖住自己的拐角（线从框底下出去），邻居借不过来。
		 *   · 两边都要不够时**公平分**（按宽度对半，谁要的少谁先满足）；一边有富余就让给另一边。
		 *     来回扫几遍，富余会顺着一行传过去 —— 夹在中间的那个不会被两头挤成「…」。
		 *   · 两边都够时分界线尽量落在"两个框都居中"的位置，空间够的场面一个像素都不挪。
		 *   · 连线**不算**占位（别人的拐角除外，见上）。
		 *
		 * 小例子（三列全是字、每个想要 44px、导轨 [0, 100]、间隙 5、列在 x = 24.5 / 50 / 75.5）：
		 *   一刀切的老规则：每个框 ≤ 列距 25.5 − 5 = 20.5px → 只剩「…」；
		 *   这里：先按"居中"分出 34.75 / 20.5 / 34.75，再来回扫：两头分给中间，收敛到约 30 / 30 / 30。
		 *
		 * @param items - 这一行的节点（任意顺序），形如 `{x, coreL, coreR, want}`；
		 *                `want` = 它最多想要多宽（字框 = 全宽，圆点 = 自己的宽）
		 * @param lo - 左边最远借到哪（导轨坐标，可以是负数 = 借到导轨外的空当里）
		 * @param hi - 右边最远借到哪
		 * @param gap - 相邻两块地盘之间留多少
		 * @returns 和 `items` 同序的 `{left, right}`：地盘从 x 往左 / 往右各多远（恒非负）
		 */
		function rowSlots(items, lo, hi, gap) {
			const g = Number.isFinite(gap) ? gap : 0
			const num = (value) => (Number.isFinite(value) ? value : 0)
			const order = items.map((item, at) => ({ item, at })).sort((a, b) => a.item.x - b.item.x)
			const n = order.length
			const x = (k) => order[k].item.x
			const want = (k) => num(order[k].item.want)
			const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
			// 第 k 条分界线（夹在第 k 和第 k+1 个之间）能落的范围：两边的核心都得留住
			const lowOf = (k) => x(k) + num(order[k].item.coreR) + g / 2
			const highOf = (k) => x(k + 1) - num(order[k + 1].item.coreL) - g / 2
			const cut = []
			const stuck = []
			for (let k = 0; k + 1 < n; k += 1) {
				// 两个核心已经挤在一起了（列距压到底）：分界线钉在中间，谁也别借
				stuck[k] = lowOf(k) > highOf(k)
				// 起点：两个框都居中时，它们外缘的中点
				const natural = (x(k) + want(k) / 2 + x(k + 1) - want(k + 1) / 2) / 2
				cut[k] = stuck[k] ? (lowOf(k) + highOf(k)) / 2 : clamp(natural, lowOf(k), highOf(k))
			}
			const from = (k) => (k === 0 ? lo : cut[k - 1] + g / 2)
			const to = (k) => (k === n - 1 ? hi : cut[k] - g / 2)
			// 来回扫：每次只动一条分界线，看它两边那两块地盘该怎么分。
			// 扫的遍数和节点数同阶就够让富余从一头传到另一头。
			for (let sweep = 0; sweep < 2 * n + 2; sweep += 1) {
				for (let step = 0; step + 1 < n; step += 1) {
					const k = sweep % 2 === 0 ? step : n - 2 - step
					if (stuck[k]) continue
					const a = from(k)
					const b = to(k + 1)
					const total = b - a - g
					let next
					// 两个都够：分界线别动，除非动了才能两个都装下
					if (want(k) + want(k + 1) <= total) next = clamp(cut[k], a + want(k) + g / 2, b - want(k + 1) - g / 2)
					// 不够：对半分，谁要的少谁先满足、剩下的归另一个
					else next = a + Math.min(want(k), Math.max(total - want(k + 1), total / 2)) + g / 2
					cut[k] = clamp(next, lowOf(k), highOf(k))
				}
			}
			const out = new Array(n)
			for (let k = 0; k < n; k += 1) out[order[k].at] = { left: Math.max(0, x(k) - from(k)), right: Math.max(0, to(k) - x(k)) }
			return out
		}

		/**
		 * 一个宽 `width` 的框在地盘 `[x − left, x + right]` 里该往哪边挪多少（正 = 往右）。
		 *
		 * 能居中就居中（返回 0）；居中会出界就贴着那一边，往另一边挪。
		 * 比地盘还宽（只在压到底时发生）就居中在地盘里。
		 *
		 * 小例子（框 44、地盘往左 60、往右 12 —— 第 0 列贴着导轨右缘）：
		 *   居中的话右边要 22 > 12 → 往左挪 10，框 = [x − 32, x + 12]。
		 * @param width - 框宽
		 * @param left - 地盘从 x 往左多远
		 * @param right - 地盘从 x 往右多远
		 * @returns 框中心相对 x 的偏移
		 */
		function boxShift(width, left, right) {
			if (width >= left + right) return (right - left) / 2
			return Math.min(Math.max(0, width / 2 - left), right - width / 2)
		}

		/**
		 * 给树留的带子实际多宽：设置里要多少就多少，但不许超过聊天区的 80%（`BAND.share`），
		 * 也不许超过 `BAND.max`（设置/存储的硬上限），不许是负的 / 认不得的值。
		 *
		 * 小例子：设置 240、聊天区 1200 宽 → 240；设置 750、聊天区 900 宽 → 720（80% 上限）；
		 * 设置 600、聊天区 900 宽 → 600；设置 'x' → 默认 BAND.fallback。
		 * @param want - 设置或拖动给的宽度
		 * @param boxWidth - 聊天区宽度；不知道就只按 BAND.max 夹
		 * @returns 像素，恒在 [0, min(BAND.max, boxWidth * BAND.share)] 内
		 */
		function bandWidth(want, boxWidth) {
			const value = Number.isFinite(want) ? want : BAND.fallback
			const cap = Number.isFinite(boxWidth) && boxWidth > 0 ? Math.min(BAND.max, boxWidth * BAND.share) : BAND.max
			return Math.max(0, Math.min(cap, value))
		}

		/**
		 * 导轨离视口右缘多远（CSS 的 `right`，**值越大越靠左**）。
		 *
		 * **就是贴着聊天区右缘**，一个像素都不挪。
		 *
		 * ⚠️ 中间试过"在空当里居中"，John 试完说还是靠右好，撤回了。别再改回去：
		 *    居中会让树的横坐标随树宽（岔路数、有没有宽图标）浮动，眼睛得重新找一遍它在哪；
		 *    靠右则是钉死的，扫一眼就知道往哪看。空间不够是**压列距**解决的（见 railRoom），
		 *    不是靠挪位置解决。
		 *
		 * 参数留着 `railWidth` 没用上，是为了调用方不用记"这个函数现在不需要宽度了"——
		 * 将来真要按宽度调整位置，签名不用再动一次。
		 *
		 * @param box - 聊天区的位置和大小
		 * @param railWidth - 导轨宽度（当前不参与计算）
		 * @param viewWidth - 视口宽度
		 * @param gap - 树和聊天区右缘之间留多少，缺省 `Z.gap`
		 * @returns CSS 的 `right`，像素
		 */
		function railRight(box, railWidth, viewWidth, gap) {
			const pad = Number.isFinite(gap) ? gap : Z.gap
			return Math.max(0, viewWidth - box.right) + pad
		}

		/** 详情卡和树盒之间留多少空白（px）。 */
		const CARD_GAP = 8

		/** 有分支列时的最小列距：给右侧面板留足识别度，也避免节点挤成一团。 */
		const MIN_BRANCH_LANE = 26

		/** 带分支时右侧面板的期望最小宽度。 */
		const PANE_MIN = 240

		/** 面板再窄就没有意义，不予显示。 */
		const PANE_EMPTY_MIN = 120

		/**
		 * 详情卡的 `right`（离树盒右缘多远，值越大越靠左）。
		 *
		 * 规矩：**固定贴在树盒左侧**，伸进带子/面板区，不再按点的列号漂移、
		 * 也不盖住任何树节点。面板出现时卡片会盖住面板右侧一小块，可接受。
		 *
		 * @param railWidth - 导轨宽
		 * @returns CSS `right` 的像素值
		 */
		function cardAnchor(railWidth) {
			return railWidth + CARD_GAP
		}

		/**
		 * 导轨横向最多能占多宽。
		 *
		 * 就是「聊天正文右缘 ～ 聊天区右缘」那条空当，两头各让 `gap`。
		 * 树贴着聊天区右缘往左长，长到这个数就该开始压列距了（见 railLayout 的 `room`）。
		 *
		 * ⚠️ 量不到正文右缘时**不能当作"随便长"**，要退回"到聊天区左缘为止"
		 *    （`content = 0`）—— 那至少挡住了"从屏幕左边长出去"这一半。
		 *
		 * 小例子（聊天区右缘 1600、正文右缘 1100、gap 20）：
		 *   room = 1600 - 20 - 1100 - 20 = 460，树最宽长到 460 就开始压。
		 * @param box - 聊天区的位置和大小，`contentRight` = 正文栏右缘
		 * @param gap - 两头各让多少，缺省 `Z.gap`
		 * @returns 像素，恒非负
		 */
		function railRoom(box, gap) {
			const pad = Number.isFinite(gap) ? gap : Z.gap
			const content = Number.isFinite(box.contentRight) ? box.contentRight : 0
			return Math.max(0, box.right - pad - content - pad)
		}

		/**
		 * 一个节点在竖直方向要让开多少。
		 *
		 * ⚠️ 线必须在节点**边缘**停住，不能画到圆心：节点填充是半透明的（路径上垫一层淡色），
		 *    画到圆心的话线会从圆环 / 菱形正中间透出来，很难看。
		 *    菱形是正方形转 45°，半高是半边长的 √2 倍，得多让一点。
		 * @param kind - 节点形态
		 * @param active - 在当前路径上（形状可能和路径外不同）
		 * @param dotSize - 当前点的直径
		 * @param theme - 主题（形状会影响让开量）
		 * @param grow - 鱼眼缩放，缺省 1；淡出圈的点画得小，线就得多连一截过去
		 * @param starred - 这个点被收藏了。`true` = 默认的五角星；也可以直接给一个算好的
		 *                  shapeSpec（用户在详情卡里换过收藏图标）
		 * @returns 像素，恒大于 0
		 */
		function reachFor(kind, active, dotSize, theme, grow, starred) {
			const size = dotSizeOf(kind, dotSize, grow)
			// ⚠️ 收藏的点也得按**它实际画多大**让，不然收藏一个点，连线立刻戳进它下面那两个角里。
			//    收藏图标可换，所以这里认两种写法：true（默认星）和一个具体的 shapeSpec。
			const shape = starred === true
				? STAR
				: starred !== undefined && starred !== null && starred !== false && starred.value !== undefined
					? starred
					: shapeOf(kind, active, theme)
			// 多边形按它实际画多大让（三角放大了 1.34 倍），不然尖角会戳到线上。
			// 走 shapeHeight 而不是 shapeBox：自定义字横着摊开，竖直方向还是一个字高。
			return (shape.spin ? size * 0.71 : shapeHeight(shape, size) / 2) + 1
		}

		/**
		 * 一条折线拆成几段矩形（导轨内坐标系）。
		 *
		 * 走法是**先横后竖**：先在父节点那一行横向挪到自己那一列，再往下走。
		 * ⚠️ 反过来（先竖后横）的话，从节点 2 岔到节点 4 的竖线会一路压过节点 3 再拐弯，
		 *    看着像"经过 3 之后转个弯到 4"。
		 *
		 * 两端各让开 gapFrom / gapTo；折角处不让（那里没有节点）。
		 *
		 * ⚠️ 线是 1px 宽的方块，**要把它的中心压在节点中心上**，所以 left/top 各减半个线宽。
		 *    不减的话线占的是 [x, x+1)，中心在 x+0.5，而点的中心在 x —— 整条线整体偏右
		 *    半个像素，线性的树看着就是"一段线一个点"左右不对称（John 报的）。
		 * @param xFrom - 父节点圆心 x
		 * @param xTo - 子节点圆心 x
		 * @param yFrom - 父节点圆心 y
		 * @param yTo - 子节点圆心 y
		 * @param gapFrom - 父这端让开多少
		 * @param gapTo - 子这端让开多少
		 * @param sideFrom - 父这端**横向**让开多少（朝孩子那一侧）。缺省 = `gapFrom`。
		 *                   父节点是个横着摊开的字框时，横段得从框边起，不然线从字中间穿过去；
		 *                   框一直盖到孩子那一列的话横段整个不画，竖段从框的下沿起。
		 * @returns 若干段 `{tag, left, top, width, height}`，长度为 0 的段不返回
		 */
		function segments(xFrom, xTo, yFrom, yTo, gapFrom, gapTo, sideFrom) {
			const out = []
			const half = 0.5 // 线宽的一半：把线的中心对齐到节点中心
			const side = Number.isFinite(sideFrom) ? sideFrom : gapFrom
			// 孩子那一列被父节点的框盖住了：当成"不拐弯"，竖段从框的下沿直接下去
			const bent = xTo !== xFrom && side < Math.abs(xTo - xFrom)
			if (bent) {
				const near = xFrom + (xTo > xFrom ? side : -side)
				// 横段往折角那头多伸半个线宽，好和竖段的笔画严丝合缝（否则拐角缺个小口）
				const width = Math.abs(near - xTo)
				if (width > 0) out.push({ tag: 'hz', left: Math.min(xTo, near) - half, top: yFrom - half, width: width + 2 * half, height: 1 })
			}
			const down = yTo > yFrom
			const top = yFrom + (bent ? 0 : down ? gapFrom : -gapFrom)
			const bottom = yTo + (down ? -gapTo : gapTo)
			const height = Math.abs(bottom - top)
			if (height > 0) out.push({ tag: 'v', left: xTo - half, top: Math.min(top, bottom), width: 1, height })
			return out
		}

		/** 短到这个地步的残段直接丢掉：浮点减法留下的渣，画出来只是一个更黑的像素。 */
		const MIN_RUN = 0.5

		/**
		 * 同一行上重复画的横段，**一像素只许画一次**。
		 *
		 * 【症状】一个父节点有好几个孩子时，横线一会儿粗一会儿细、还上下起伏（John 报的）。
		 *
		 * 【为什么】走法是先横后竖，于是同一个父节点的每个孩子**各画一条横段**，
		 * 它们都贴在父节点那一行、右端都停在父节点边上，只是往左伸的长度不同 ——
		 * 换句话说是一组**同心嵌套**的线段。靠父节点那一截于是被画了 N 遍：
		 *   · 每条 span 带着自己的 `opacity`（鱼眼淡出用的），叠 N 层就比别处黑一截 → 忽粗忽细
		 *   · `top` 是 `yFrom - 0.5`，通常是小数，浏览器把这 1px 抹到**两行**物理像素上；
		 *     叠几层之后那两行都被填实 → 看着就是上下起伏
		 *
		 * 【怎么修】不靠"谁后画谁赢"，直接让这些横段**互不重叠**：
		 * 按优先级挨个来，每条只画还没被占掉的那截，画完把自己占的区间记下。
		 * 嵌套的那几条里，第一条占完，剩下的整条都被盖住，自然一条都不画。
		 *
		 * 优先级：**蓝的（当前路径）先占**，同色里**长的先占**。
		 * 蓝的先占 = 靠父节点那一截归蓝线，和原来"蓝线压在最上面"看到的是同一个结果；
		 * 区别是现在每个像素只被画一次，所以既不依赖 DOM 顺序，也不会叠出更黑的一段。
		 *
		 * @param runs - 横段，形如 `{left, top, width, active, ...}`，其余字段原样带过去
		 * @returns 互不重叠的横段；被完全盖住的那些不出现。多出一个 `part` 字段用来配 key
		 */
		function trimRuns(runs) {
			const claimed = new Map()
			const out = []
			// 稳定排序：优先级一样时保持原来的先后，免得同一棵树每次重画挑中的是不同那条
			const ranked = runs.map((run, seat) => ({ run, seat })).sort((a, b) => {
				if (a.run.active !== b.run.active) return a.run.active === true ? -1 : 1
				if (b.run.width !== a.run.width) return b.run.width - a.run.width
				return a.seat - b.seat
			})
			for (const { run } of ranked) {
				// 同一行（= 同一个树深度）的横段才会撞上。父节点不同也照样撞，所以按 top 分组，
				// 不是按父节点分组。
				const lane = run.top.toFixed(2)
				const taken = claimed.get(lane) || []
				let pieces = [[run.left, run.left + run.width]]
				for (const [from, to] of taken) {
					const next = []
					for (const [a, b] of pieces) {
						if (to <= a || from >= b) { next.push([a, b]); continue } // 不相交
						if (a < from) next.push([a, from]) // 左边露出来的一截
						if (to < b) next.push([to, b]) // 右边露出来的一截
					}
					pieces = next
				}
				let part = 0
				for (const [a, b] of pieces) {
					if (b - a < MIN_RUN) continue
					out.push(Object.assign({}, run, { left: a, width: b - a, part }))
					part += 1
				}
				// ⚠️ 记下的是**原来那整条**，不是画出来的那几截。被当成残渣丢掉的那点宽度
				//    也得算占过，否则后面每一条都会在同一个位置再补一根发丝线。
				taken.push([run.left, run.left + run.width])
				claimed.set(lane, taken)
			}
			return out
		}

		/**
		 * 连线的绘制顺序：灰的在前，蓝的在后。
		 *
		 * 横段的压盖关系现在归 `trimRuns` 管（它让那些线压根不重叠），这里只剩两件事：
		 * 给 `trimRuns` 一个稳定的输入顺序，以及决定竖段的 DOM 先后 —— 竖段各在各的列上，
		 * 本来就不会互相盖，所以先后无所谓。
		 * @param nodes - 图上全部节点
		 * @returns 有父节点的那些，灰的在前蓝的在后
		 */
		function edgeOrder(nodes) {
			const linked = nodes.filter((node) => node.parent !== undefined)
			return [...linked.filter((node) => !node.active), ...linked.filter((node) => node.active)]
		}

		/**
		 * hover intent 的决策：鼠标现在压着 `at`，卡片当前停在 `hover`，该怎么办？
		 *
		 * ⚠️ 这是 ＋ 够不够得着的**唯一**关键。卡片开着时换目标一律返回 'rest'
		 *    （= 等鼠标停下来），绝不能图省事返回 'now'：从点走到卡片上的 ＋ 要横穿
		 *    左边每一列（列挨着列，命中区还互相重叠），沿途每个点都会抢走卡片，
		 *    ＋ 就永远够不着。改成 'now' 等于退回挂 onMouseEnter 的老做法。
		 * @param hover - 当前停着的点，null = 还没开卡片
		 * @param at - 鼠标正压着的点，undefined = 没压着
		 * @returns 'keep' 不动 / 'now' 立刻换 / 'rest' 等停下来再换
		 */
		function hoverNext(hover, at) {
			if (at === undefined || at === hover) return 'keep'
			return hover === null ? 'now' : 'rest'
		}

		/**
		 * 鼠标正压着哪个点（导轨内坐标系）。
		 *
		 * 命中区是每个点周围的一个矩形；重叠时取圆心最近的那个。
		 * @param seats - 可见的点，形如 {x, y, node}
		 * @param x - 鼠标横坐标
		 * @param y - 鼠标纵坐标
		 * @param w - 命中区宽
		 * @param hgt - 命中区高
		 * @returns 压着的点，没压着就 undefined
		 */
		function nodeAt(seats, x, y, w, hgt) {
			let best
			for (const seat of seats) {
				const dx = Math.abs(seat.x - x)
				const dy = Math.abs(seat.y - y)
				if (dx > w / 2 || dy > hgt / 2) continue
				const far = dx * dx + dy * dy
				if (best === undefined || far < best.far) best = { far, node: seat.node }
			}
			return best === undefined ? undefined : best.node
		}

		// ===== icon-upload.js ==========================================

		/**
		 * 自定义节点图片：浏览器里先光栅化成 PNG，再交给 host 存。
		 *
		 * ⚠️ 绝不能把用户原文件直接传上去（SVG 里能写脚本）—— 过一遍 canvas 就只剩像素了。
		 */

		/** 上传前的原图最大多少字节。太大的图光解码就能卡一下。 */
		const ICON_SOURCE_MAX = 4 * 1024 * 1024

		/**
		 * 把任意图片文件**光栅化**成 `ICON_EDGE` 见方的 PNG。
		 *
		 * 为什么不原样存用户的文件：
		 *   · SVG 里可以写脚本。把它原样挂到同源地址上再当图片引，等于给自己开了个后门 ——
		 *     过一遍 canvas 就只剩像素了。
		 *   · 节点最大也就 32px 左右，存张 4000×3000 的原图纯属拿内存换零收益。
		 * 尺寸**不限制，自动换算**：等比缩放塞进方框（contain），空出来的地方透明补齐，
		 * 所以竖图横图都不会被拉变形。
		 * @param file - 用户选的文件
		 * @param edge - 目标边长
		 * @returns PNG 的 base64（不带 `data:` 前缀）
		 */
		function shrink(file, edge) {
			return new Promise((resolve, reject) => {
				if (file.size > ICON_SOURCE_MAX) {
					reject(new Error(`图太大了（${Math.round(file.size / 1024 / 1024)}MB），换张 ${ICON_SOURCE_MAX / 1024 / 1024}MB 以内的`))
					return
				}
				const source = URL.createObjectURL(file)
				const image = new Image()
				image.onload = () => {
					URL.revokeObjectURL(source)
					try {
						const canvas = document.createElement('canvas')
						canvas.width = edge
						canvas.height = edge
						const pen = canvas.getContext('2d')
						const zoom = Math.min(edge / image.width, edge / image.height)
						const w = Math.max(1, Math.round(image.width * zoom))
						const hgt = Math.max(1, Math.round(image.height * zoom))
						pen.drawImage(image, Math.round((edge - w) / 2), Math.round((edge - hgt) / 2), w, hgt)
						resolve(canvas.toDataURL('image/png').slice('data:image/png;base64,'.length))
					} catch (error) {
						reject(error)
					}
				}
				image.onerror = () => {
					URL.revokeObjectURL(source)
					reject(new Error('这个文件浏览器读不出来，换个 png / jpg / svg 试试'))
				}
				image.src = source
			})
		}

		/**
		 * 把一张图传给 host 半存起来。
		 * @param file - 用户选的文件
		 * @returns 形状值 `img:<id>`
		 */
		async function upload(file) {
			const data = await shrink(file, ICON_EDGE)
			// 这里**故意不吞异常**：传图是用户按下去的动作，失败了要在卡片上说一句
			// （SettingsCard 的 write() 会把 message 显示出来），而不是悄悄没反应。
			const body = await postJson('/icon', { data })
			if (body === undefined || typeof body.id !== 'string') throw new Error('host 没给回图片 id')
			return PICTURE + body.id
		}

		// ===== diagnose.js =============================================

		/**
		 * 自诊断：在浏览器控制台敲 `__dshTree()`，把这一帧的真实状态倒出来。
		 *
		 * 【为什么值得留着】"某些点莫名变白""这条分支怎么不见了"这类症状，光看代码猜不出来，
		 * 而每猜错一轮都要重启一次 dsh。把当时的真实数据一次性打出来，通常一眼就能定位。
		 *
		 * 【为什么单独一个文件】它是**调试设施**，不是功能。塞在 Rail 里的时候，
		 * 一坨中文字段名夹在渲染逻辑中间，读渲染的人得先跳过它。
		 */

		/**
		 * 挂上 `window.__dshTree`。每帧覆盖一次，所以敲出来的永远是最新那一帧。
		 *
		 * ⚠️ 这里存的是**闭包**不是快照：敲下去那一刻才求值，拿到的是最后一次渲染的数据。
		 * @param facts - 这一帧的各路状态，见下面的字段名
		 */
		function installDiagnostics(facts) {
			if (typeof window === 'undefined') return
			window.__dshTree = () => {
				const { current, cwd, activeTurn, radiusText, view, scale, tuned, settings, picked, nodes, archived, sessionCount, sidebar } = facts
				return {
					当前会话: current,
					// 侧栏分支行隐藏诊断：认出 0 行 = 宿主的行结构变了（看 sidebar.js 的 foldReport / sessionIdOf）
					侧栏折叠: typeof sidebar === 'function' ? sidebar() : sidebar,
					工作目录: cwd,
					滑到第几轮: activeTurn,
					显示范围: radiusText,
					省掉几个: view.hidden,
					淡出几个: [...view.shown].filter((node) => view.dimOf.get(node) > 0).length,
					缩放: `${scale}%`,
					设置: `量法=${tuned.visibleMode} 层=${tuned.visibleDepth} 步=${tuned.visibleRadius} 缩放=${tuned.nodeScale} 可写=${settings.writable} 状态=${settings.status} 模式=${settings.mode}`,
					分支: picked.map(
						(item) =>
							`${shortId(item.id)} ← ${item.parentId ? shortId(item.parentId) : '根'} 岔路点=${item.forkTurn} 自有轮=${(item.turns || [])
								.filter((entry) => !entry.inherited)
								.map((entry) => entry.turn)
								.join(',')}`,
					),
					节点: nodes
						.filter((node) => node.entry !== undefined)
						.map((node) => `#${node.no} ${shortId(node.session.id)}轮${node.entry.turn} ${node.active ? '蓝' : '白'} 列${node.column}深${node.depth}`),
					归档: [...archived].map(shortId),
					列表里有几条会话: sessionCount,
				}
			}
		}

		/**
		 * 会话 id 只取中间六位 —— 全写出来一行放不下三条分支，而这六位在一个 cwd 里够认人了。
		 * @param id - 会话 id
		 */
		function shortId(id) {
			return String(id).slice(8, 14)
		}

		// ===== checkout-store.js =======================================

		/**
		 * 追问分支的共享刷新信号 + 最近一次 `/outlines` 快照。
		 *
		 * 【为什么是模块级 store】尾部条目（`conversation.chat.turnTail`）挂在聊天区里，
		 * 和 Rail 不在同一棵 React 子树。并回 / 丢弃 / 重新打开都**不改变会话列表**，
		 * `listStamp` 不变 → `useOutlines` 不会重拉 → 占位行永远不出现。所以写操作成功后
		 * 必须 `bump()` 一次，让 `useOutlines` 重新拉 `/outlines`；拉回来的结果 `publish`
		 * 到这里，尾部条目只读这里，不自己发请求。
		 */

		const state = {
			outlines: undefined,
			cwd: undefined,
			error: undefined,
			version: 0,
			nonce: 0,
		}

		/** 订阅者集合（Rail 的 useOutlines、尾部组件等）。 */
		const listeners = new Set()

		/** 通知所有订阅者。单个回调抛错不拦别的（一个组件坏了不能拖死整条刷新链）。 */
		function notify() {
			state.version += 1
			for (const listener of [...listeners]) {
				try {
					listener()
				} catch {
					// 单个订阅者出错不打断其余刷新；浏览器半不许 console.*（lint 规矩）
				}
			}
		}

		/** 顶层 `branches` 可能是数组（`/outlines` 现在的形状）也可能是对象（账本原样），统一成数组。 */
		function branchesList(outlines) {
			const branches = outlines && outlines.branches
			if (Array.isArray(branches)) return branches.filter((branch) => branch !== null && typeof branch === 'object')
			if (branches !== null && typeof branches === 'object') {
				return Object.entries(branches).map(([id, branch]) => Object.assign({ id }, branch)).filter((branch) => typeof branch.id === 'string')
			}
			return []
		}

		/** 顶层 `merges`（只该带 pending 的）统一成数组。 */
		function mergesList(outlines) {
			const merges = outlines && outlines.merges
			if (Array.isArray(merges)) return merges.filter((merge) => merge !== null && typeof merge === 'object')
			if (merges !== null && typeof merges === 'object') {
				return Object.entries(merges).map(([id, merge]) => Object.assign({ id }, merge)).filter((merge) => typeof merge.id === 'string')
			}
			return []
		}

		const checkoutStore = {
			/** 共享刷新信号：nonce +1，通知所有订阅者（useOutlines 会重拉）。 */
			bump() {
				state.nonce += 1
				notify()
			},
			/** 当前 nonce（测试 / 调试用）。 */
			getNonce() {
				return state.nonce
			},
			/** 订阅刷新；返回退订函数。 */
			subscribe(listener) {
				if (typeof listener !== 'function') return () => {}
				listeners.add(listener)
				return () => listeners.delete(listener)
			},
			/** 最新快照（新对象，React 靠它判断要重画）。 */
			getSnapshot() {
				return { outlines: state.outlines, cwd: state.cwd, error: state.error, nonce: state.nonce, version: state.version }
			},
			/** useOutlines 每次成功拉取后调用：记下最新大纲。 */
			publish(outlines, cwd) {
				state.outlines = outlines
				state.cwd = cwd
				state.error = undefined
				notify()
			},
			/** useOutlines 拉取失败时调用：记下错误，但保留上一次的大纲。 */
			setError(error) {
				state.error = error
				notify()
			},
			/** 测试用：清空 store。 */
			reset() {
				state.outlines = undefined
				state.cwd = undefined
				state.error = undefined
				state.nonce = 0
				notify()
			},
		}

		// ===== pane-store.js ===========================================

		/**
		 * 右侧分支面板的选中状态（纯 JS，无 React）。
		 *
		 * 结构是固定的：`{sessionId, turn, hidden}`。只有这三项真的变了才通知订阅者，
		 * 避免同一次点击/同一条广播让面板白重画一轮。
		 */

		const paneInitial = () => ({ sessionId: null, turn: null, hidden: false })

		let paneState = paneInitial()
		const paneListeners = new Set()

		function paneSame(a, b) {
			return a.sessionId === b.sessionId && a.turn === b.turn && a.hidden === b.hidden
		}

		function paneNotify() {
			for (const listener of [...paneListeners]) {
				try {
					listener(paneState)
				} catch {
					// 单个订阅者出错不打断其余订阅者
				}
			}
		}

		const paneStore = {
			/** 当前状态。 */
			getState() {
				return paneState
			},
			/**
			 * 订阅状态变化。
			 * @param fn - 回调 `(state) => void`
			 * @returns 退订函数
			 */
			subscribe(fn) {
				if (typeof fn !== 'function') return () => {}
				paneListeners.add(fn)
				return () => paneListeners.delete(fn)
			},
			/**
			 * 选中一条分支（或其中某一轮）。
			 * @param sessionId - 分支会话 id
			 * @param turn - 要定位的轮次；可为 null
			 */
			select(sessionId, turn) {
				const next = { sessionId: sessionId ?? null, turn: turn ?? null, hidden: false }
				if (paneSame(paneState, next)) return
				paneState = next
				paneNotify()
			},
			/** 关闭面板：记住隐藏意愿，保留选中的会话。 */
			dismiss() {
				if (paneState.hidden) return
				paneState = { sessionId: paneState.sessionId, turn: paneState.turn, hidden: true }
				paneNotify()
			},
			/** 回到初始状态（切换当前会话时用）。 */
			reset() {
				const next = paneInitial()
				if (paneSame(paneState, next)) return
				paneState = next
				paneNotify()
			},
		}

		// ===== pane.js =================================================

		/**
		 * 右侧缩略面板：显示选中节点所在会话的完整对话（提问 + 最终回答）。
		 *
		 * 选中的可以是分支会话，也可以是当前会话本身（点主树节点时不直接跳，先在面板里定位轮次）。
		 * 面板只在有分支、用户没关掉、带子够宽时出现在树左边（几何由 rail.js 算好传进来）。
		 * 面板不参与 tree 的 hover / 鱼眼 / nodeAt，点击它与 tree 互不影响。
		 */

		/** 面板内容缓存：key = `${sessionId}::${revision}`。 */
		const cache = new Map()
		/** 缓存上限：每个会话只留最新 revision，全会话最多留 20 条（防止长时间挂着的页面无限长）。 */
		const CONVERSATION_CACHE_MAX = 20

		function sessionOfKey(key) {
			const at = key.lastIndexOf('::')
			return at < 0 ? key : key.slice(0, at)
		}

		/** 记一条正文：同会话的旧 revision 立刻淘汰，总条数超上限时淘汰最旧。 */
		function remember(key, body) {
			const session = sessionOfKey(key)
			for (const oldKey of [...cache.keys()]) {
				if (oldKey !== key && sessionOfKey(oldKey) === session) cache.delete(oldKey)
			}
			cache.delete(key)
			cache.set(key, body)
			while (cache.size > CONVERSATION_CACHE_MAX) {
				const oldest = cache.keys().next().value
				cache.delete(oldest)
			}
		}

		/** 测试用：清空面板内容缓存。 */
		function clearConversationCache() {
			cache.clear()
		}

		/**
		 * 把一段正文按搜索词切成高亮 / 非高亮片段（不区分大小写，保留原文大小写）。
		 * @param text - 正文
		 * @param query - 用户输入；空或只有空白时返回整段原文
		 * @returns `{text, hit}[]`
		 */
		function highlightParts(text, query) {
			const value = typeof text === 'string' ? text : ''
			const needle = typeof query === 'string' ? query.trim() : ''
			if (needle === '') return [{ text: value, hit: false }]
			const lower = value.toLowerCase()
			const target = needle.toLowerCase()
			const parts = []
			let from = 0
			for (;;) {
				const at = lower.indexOf(target, from)
				if (at === -1) break
				if (at > from) parts.push({ text: value.slice(from, at), hit: false })
				parts.push({ text: value.slice(at, at + needle.length), hit: true })
				from = at + needle.length
			}
			if (from < value.length) parts.push({ text: value.slice(from), hit: false })
			if (parts.length === 0) parts.push({ text: value, hit: false })
			return parts
		}

		/**
		 * 在面板的轮次里搜提问 / 回答：返回命中的轮次和带高亮片段的正文。
		 * 空白搜索词视为没在搜，返回全部轮次；不区分大小写。
		 * @param turns - `/conversation` 的轮次列表
		 * @param query - 用户输入
		 * @returns `{query, hits, total, matchedTurns}`；`hits` 每项 `{item, prompt, prompts, answer, matches}`
		 */
		function searchTurns(turns, query) {
			const needle = typeof query === 'string' ? query.trim() : ''
			const source = Array.isArray(turns) ? turns : []
			const hits = []
			let total = 0
			for (const item of source) {
				const rawPrompts = Array.isArray(item && item.prompts) && item.prompts.length > 0
					? item.prompts
					: [item && item.prompt]
				const prompts = rawPrompts.map((text) => highlightParts(text, needle))
				const answer = highlightParts(item && item.answer, needle)
				const matches = prompts.reduce((sum, parts) => sum + parts.filter((part) => part.hit).length, 0)
					+ answer.filter((part) => part.hit).length
				if (needle !== '' && matches === 0) continue
				if (needle !== '') total += matches
				hits.push({ item, prompt: prompts[0] || [], prompts, answer, matches })
			}
			return { query: needle, hits, total, matchedTurns: needle === '' ? source.length : hits.length }
		}

		/**
		 * 订阅 paneStore 的 React 钩子（仓库没有依赖 useSyncExternalStore，沿用 useState+useEffect）。
		 * @returns 当前 `{sessionId, turn, hidden}`
		 */
		function usePane() {
			const [state, setState] = react.useState(() => paneStore.getState())
			react.useEffect(() => {
				setState(paneStore.getState())
				return paneStore.subscribe(setState)
			}, [])
			return state
		}

		/**
		 * 拉一条分支的完整对话。
		 * @param api - 客户端 API（`api.conversation(id)`）
		 * @param sessionId - 分支会话 id，null 表示没有选中
		 * @param revision - 大纲 revision；变化即重新拉取
		 * @returns `{data, error, loading, retry}`；`retry()` 会丢掉缓存、强制重拉
		 */
		function useConversation(api, sessionId, revision) {
			const key = sessionId === null || sessionId === undefined ? null : `${sessionId}::${revision === undefined || revision === null ? '' : revision}`
			const cached = key !== null ? cache.get(key) : undefined
			const [state, setState] = react.useState(() => ({
				key,
				data: cached,
				error: undefined,
				loading: key !== null && cached === undefined,
			}))
			const [nonce, setNonce] = react.useState(0)
			const seq = react.useRef(0)
			// 重拉（轮询 / retry / revision 变化）时保留上一条已显示的数据：否则每 1.5s 轮询都会
			// 把「载入中…」闪出来一下（缩略图回答过程中一闪一闪的根因）。只有同一个会话第一次
			// 还没有任何数据时才显示 loading；换会话则清空。
			const sameSession = (a, b) => a !== null && b !== null && a.slice(0, a.indexOf('::')) === b.slice(0, b.indexOf('::'))
			const keepData = (previous, next) => previous.data !== undefined && (previous.key === next || sameSession(previous.key, next))
			const current = state.key === key
				? state
				: keepData(state, key)
					? { key, data: state.data, error: undefined, loading: false }
					: { key, data: undefined, error: undefined, loading: key !== null }

			react.useEffect(() => {
				if (key === null) {
					setState({ key: null, data: undefined, error: undefined, loading: false })
					return undefined
				}
				const hit = cache.get(key)
				const ticket = seq.current + 1
				seq.current = ticket
				if (hit !== undefined) {
					setState({ key, data: hit, error: undefined, loading: false })
					return undefined
				}
				let alive = true
				setState((previous) => {
					if (keepData(previous, key)) return { key, data: previous.data, error: undefined, loading: false }
					return { key, data: undefined, error: undefined, loading: true }
				})
				const ask = api && typeof api.conversation === 'function'
					? api.conversation(sessionId)
					: Promise.reject(new Error('没有可用的对话接口'))
				Promise.resolve(ask).then((body) => {
					if (!alive || seq.current !== ticket) return
					remember(key, body)
					setState({ key, data: body, error: undefined, loading: false })
				}).catch((error) => {
					if (!alive || seq.current !== ticket) return
					warn('拉取分支对话失败', error)
					setState((previous) => {
						// 刷新失败时保留已经展示的旧内容，只在第一次就没有数据时显示错误页。
						if (keepData(previous, key)) return { key, data: previous.data, error: undefined, loading: false }
						return { key, data: undefined, error: String((error && error.message) || error), loading: false }
					})
				})
				return () => { alive = false }
			}, [key, nonce])

			return {
				data: current.data,
				error: current.error,
				loading: current.loading,
				retry: () => {
					// 不能只加 nonce：effect 里命中缓存会直接 return，永远不再发请求；重试/轮询必须清掉这条缓存。
					if (key !== null) cache.delete(key)
					setNonce((value) => value + 1)
				},
			}
		}

		function titleOf(record, title, badge) {
			if (record && typeof record.question === 'string' && record.question.trim() !== '') {
				return record.question.replace(/\s+/g, ' ').trim().slice(0, 40)
			}
			if (typeof title === 'string' && title.trim() !== '') return title.trim()
			return badge
		}

		function statusTextOf(record) {
			if (record === undefined || record === null) return ''
			if (record.status === 'merged') return '已并回'
			if (record.status === 'discarded') return '已丢弃'
			return ''
		}

		/**
		 * 右侧缩略面板。
		 * @param props - `{api, sessionId, turn, meta, title, revision, isCurrent, left, top, width, height}`
		 */
		function BranchPane(props) {
			const { api, sessionId, turn, meta, title, revision, running, isCurrent = false, left, top, width, height } = props
			const canHover = useHover()
			const conv = useConversation(api, sessionId, revision)
			const [query, setQuery] = react.useState('')
			const listRef = react.useRef(null)
			const record = meta && meta.record
			const badge = (meta && meta.badge) || '分支'
			const heading = titleOf(record, title, badge)
			const statusText = statusTextOf(record)
			const turns = conv.data && Array.isArray(conv.data.turns) ? conv.data.turns : []
			// 追问分支刚创建时 /conversation 里的这一轮还是 done:false；宿主 agent 从 running 变 idle 时重拉一次
			// （拿到完整回答）；状态还不知道（undefined）或仍在跑时，只要还有没答完的轮就 1.5s 轮询兜底。
			// 状态明确为 false 且轮次仍未答完（中止/失败的那轮）不再轮询。
			// 优先级：/conversation 响应里宿主实时查的 `running` > Rail 从 api.status 快照传来的 `running`
			// （api.status 对刚 fork 的分支可能是过期 false，会导致轮询被误停——真浏览器里踩过）。
			const liveRunning = conv.data && typeof conv.data.running === 'boolean' ? conv.data.running : running
			const incomplete = turns.some((item) => item !== null && item !== undefined && item.done === false)
			const seenRunning = react.useRef(undefined)
			react.useEffect(() => {
				seenRunning.current = undefined
			}, [sessionId])
			react.useEffect(() => {
				const previous = seenRunning.current
				seenRunning.current = liveRunning
				if (incomplete && liveRunning === false && previous !== false) conv.retry()
				// 面板显示的是旧数据（比如缩略图里的 genui 动作刚发了一轮，轮次还没拉进来）时，
				// 状态从「没在跑」变成「在跑」也补拉一次。已经看到未答完的轮次时不补：那会
				// 多打一次同样的请求，抢在「先显示未答完」的第一次渲染前把测试期望冲掉。
				if (turns.length > 0 && !incomplete && liveRunning === true && previous !== true) conv.retry()
			}, [liveRunning, incomplete, sessionId])
			const unknownPolls = react.useRef(0)
			react.useEffect(() => {
				if (!incomplete) {
					unknownPolls.current = 0
					return undefined
				}
				if (liveRunning === false) return undefined
				if (liveRunning === undefined) {
					unknownPolls.current += 1
					if (unknownPolls.current > 40) return undefined
				}
				const timer = setTimeout(() => conv.retry(), 1500)
				return () => clearTimeout(timer)
			}, [incomplete, liveRunning, sessionId, conv.data, conv.error])
			const searched = searchTurns(turns, query)
			const shown = searched.hits
			const searching = searched.query !== ''
			const activeRef = react.useRef(null)
			// 头部按钮跳到当前选中轮；选中轮不在自己的会话列表里（例如继承轮/图外分支）时只打开会话。
			const selectedTurn = Number.isInteger(turn) ? turns.find((item) => item !== null && item !== undefined && item.turn === turn) : undefined
			const selectedSeq = selectedTurn !== undefined && Number.isFinite(selectedTurn.seq) ? selectedTurn.seq : undefined
			const jumpOrOpen = (targetTurn, targetSeq) => {
				if (api && typeof api.jump === 'function' && Number.isInteger(targetTurn) && Number.isFinite(targetSeq)) {
					api.jump(sessionId, targetTurn, targetSeq)
					return
				}
				if (api && typeof api.open === 'function') api.open(sessionId)
			}

			react.useEffect(() => {
				const node = activeRef.current
				if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' })
			}, [turn, selectedSeq, query])

			// 换搜索词时结果回到列表顶部，避免停在上一轮的滚动位置。
			react.useEffect(() => {
				if (listRef.current && typeof listRef.current === 'object' && 'scrollTop' in listRef.current) listRef.current.scrollTop = 0
			}, [query])

			const pill = {
				fontSize: '10px', lineHeight: '16px', padding: '0 6px', borderRadius: '8px',
				background: 'var(--dsw-alias-bg-layer-3)', color: C.muted, flexShrink: 0,
			}
			const button = {
				background: 'transparent', border: '1px solid transparent', borderRadius: '6px',
				fontSize: '11px', lineHeight: '18px', padding: '2px 6px', cursor: 'pointer',
				fontFamily: 'inherit', flexShrink: 0,
			}
			const label = { fontSize: '10px', color: C.muted, marginTop: '6px' }
			const body = { fontSize: '12px', lineHeight: '1.6', color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }
			const turnTitle = { fontSize: '14px', fontWeight: 700, color: C.text, lineHeight: '20px' }
			const mark = { background: 'rgba(255,196,0,.35)', color: 'inherit', borderRadius: '2px', padding: '0 1px' }
			// genui 动作的回传口：发进当前分支会话，并立刻重拉一次面板（发完可能马上又出新轮）。
			const sendAnswer = (text) => {
				if (!api || typeof api.sendTo !== 'function') return Promise.reject(new Error('当前宿主没有会话发送接口'))
				return Promise.resolve(api.sendTo(sessionId, text)).then(() => {
					conv.retry()
					return undefined
				})
			}
			const renderParts = (parts, prefix) => parts.map((part, index) => h('span', {
				key: `${prefix}${index}`,
				'data-dsh-chat-tree-hit': part.hit ? '1' : undefined,
				style: part.hit ? mark : undefined,
			}, part.text))

			const header = h('div', {
				style: {
					display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px',
					padding: '10px 12px', borderBottom: `1px solid ${C.line}`, flexShrink: 0,
				},
			},
			h('div', { style: { minWidth: 0, flex: 1 } },
				h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
					h('span', { style: pill }, badge),
					h('span', {
						style: { fontSize: '12px', fontWeight: 600, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
						title: heading,
					}, heading),
					statusText === '' ? null : h('span', { style: { fontSize: '10px', color: C.muted, flexShrink: 0 } }, statusText),
				),
				h('div', { style: { fontSize: '10px', color: C.muted, marginTop: '4px' } }, `共 ${turns.length} 轮 · ${isCurrent ? '当前会话' : '仅这条分支自己的对话'}`),
			),
			h('div', { style: { display: 'flex', alignItems: 'center', gap: '2px', flexShrink: 0 } },
				h('button', {
					title: selectedSeq === undefined ? '打开这条分支的会话' : '在对话中打开并跳到选中的这一轮',
					style: Object.assign({}, button, { color: C.accent }),
					onClick: () => jumpOrOpen(selectedSeq === undefined ? undefined : turn, selectedSeq),
				}, selectedSeq === undefined ? '打开会话' : '跳到对话'),
				h('button', {
					title: '关闭面板',
					style: Object.assign({}, button, { color: C.muted, fontSize: '14px' }),
					onClick: () => paneStore.dismiss(),
				}, '×'),
			))

			let contentState = 'ready'
			let content
			if (conv.loading) {
				contentState = 'loading'
				content = h('div', { style: { fontSize: '12px', color: C.muted } }, '载入中…')
			} else if (conv.error !== undefined) {
				contentState = 'error'
				content = h('div', null,
					h('div', { style: { fontSize: '12px', color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, conv.error),
					h('button', {
						style: Object.assign({}, button, { color: C.accent, marginTop: '6px', padding: '2px 0' }),
						onClick: () => conv.retry(),
					}, '重试'),
				)
			} else if (turns.length === 0) {
				contentState = 'empty'
				content = h('div', { style: { fontSize: '12px', color: C.muted } }, isCurrent ? '当前会话还没有对话内容' : '这条分支还没有对话内容')
			} else if (searching && shown.length === 0) {
				contentState = 'empty'
				content = h('div', { 'data-dsh-chat-tree-search-empty': '1', style: { fontSize: '12px', color: C.muted, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, `没有找到匹配「${query.trim()}」的对话内容`)
			} else {
				content = shown.map((match) => {
					const item = match.item || {}
					const active = turn !== null && turn !== undefined && item.turn === turn
					return h('div', {
						key: `turn${item.turn}`,
						ref: active ? activeRef : null,
						'data-dsh-chat-tree-turn': String(item.turn),
						'data-dsh-chat-tree-turn-active': active ? 'true' : undefined,
						style: {
							padding: '10px 8px 12px', marginBottom: '14px', borderRadius: '8px',
							background: active ? 'var(--dsw-alias-bg-layer-3)' : 'transparent',
						},
					},
					h('div', { style: { display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: '6px', fontSize: '10px', color: C.muted, marginBottom: '12px' } },
						h('span', null),
						h('span', { style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px', minWidth: 0 } },
							h('span', { style: turnTitle }, `第 ${item.turn} 轮${item.compact === true ? ' · 已压缩' : ''}`),
							searching ? h('span', { style: pill }, `命中 ${match.matches} 处`) : null),
						Number.isFinite(item.seq) && api && typeof api.jump === 'function' ? h('button', {
							title: `跳到第 ${item.turn} 轮`,
							style: Object.assign({}, button, { color: C.accent, fontSize: '10px', lineHeight: '16px', padding: '0 4px', justifySelf: 'end' }),
							onClick: () => api.jump(sessionId, item.turn, item.seq),
						}, '跳到这轮') : h('span', null)),
					...(match.prompts || [match.prompt]).flatMap((parts, index) => [
						h('div', {
							key: `pl${item.turn}-${index}`,
							style: index === 0 ? label : Object.assign({}, label, { marginTop: '10px' }),
						}, index === 0 ? '你' : '你 · 插话'),
						h('div', {
							key: `p${item.turn}-${index}`,
							style: body,
						}, renderParts(parts || [{ text: '', hit: false }], `p${item.turn}-${index}-`)),
					]),
					h('div', { style: label }, '回答'),
					!searching && item.done !== false && markdownAvailable
						? h(RichAnswer, {
							key: `rich${item.turn}`,
							text: typeof item.answer === 'string' ? item.answer : '',
							sessionId,
							eventSeq: Number.isFinite(item.seq) ? item.seq : Number.isFinite(item.endSeq) ? item.endSeq : item.turn,
							send: sendAnswer,
							style: { marginTop: '2px' },
						})
						: h('div', { style: body }, renderParts(match.answer || [{ text: typeof item.answer === 'string' ? item.answer : '', hit: false }], `a${item.turn}-`)),
					item.done === false ? h('div', { style: { fontSize: '10px', color: C.muted, marginTop: '4px' } }, '（这一轮没有答完）') : null)
				})
			}

			return h('div', {
				'data-dsh-chat-tree-pane': '1',
				style: {
					position: 'fixed', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
					zIndex: 39, pointerEvents: 'auto', display: 'flex', flexDirection: 'column', overflow: 'hidden',
					boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)',
					border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '10px',
					boxShadow: '0 4px 16px rgba(0,0,0,.08)',
					font: '12px/1.5 -apple-system,"Segoe UI","PingFang SC",sans-serif', color: C.text,
				},
			},
			header,
			conv.error !== undefined || conv.loading || turns.length === 0 ? null : h('div', {
				'data-dsh-chat-tree-search': '1',
				style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderBottom: `1px solid ${C.line}`, flexShrink: 0 },
			},
			h('input', {
				type: 'search', value: query, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
				placeholder: '搜索对话内容…', 'aria-label': '搜索对话内容',
				'data-dsh-chat-tree-search-input': '1',
				style: {
					flex: 1, minWidth: 0, boxSizing: 'border-box', background: C.input, color: C.text,
					border: `1px solid ${C.line}`, borderRadius: '6px', outline: 'none',
					font: 'inherit', fontSize: canHover ? '12px' : '16px', padding: '5px 8px',
				},
				onClick: (event) => event.stopPropagation(),
				onKeyDown: (event) => {
					event.stopPropagation()
					if (event.key === 'Escape' && query !== '') {
						event.preventDefault()
						setQuery('')
					}
				},
				onChange: (event) => setQuery(String((event.target && event.target.value) || '')),
			}),
			searching ? h('span', {
				'data-dsh-chat-tree-search-count': '1',
				style: { fontSize: '10px', color: C.muted, flexShrink: 0, whiteSpace: 'nowrap' },
			}, `命中 ${searched.matchedTurns} 轮 / ${searched.total} 处`) : null,
			searching ? h('button', {
				title: '清空搜索', 'aria-label': '清空搜索',
				style: Object.assign({}, button, { color: C.muted, fontSize: '12px', padding: '0 4px' }),
				onClick: () => setQuery(''),
			}, '×') : null),
			h('div', {
				ref: listRef,
				'data-dsh-chat-tree-pane-state': contentState,
				style: { flex: 1, overflowY: 'auto', padding: '8px 12px' },
			}, content))
		}

		// ===== genui-host.js ===========================================

		/**
		 * 接住 genui 的「通用 sidechat surface」适配器（纯逻辑，不碰 react）。
		 *
		 * genui 插件（`@changfenhuang/dsh-genui`）对任何提供了 `genuiSidechat` 服务的插件都会
		 * 调 `registerSidechatSurfaceAdapter({ id, mount })`。本插件的浏览器半在 apply 里
		 * provide 这个服务；缩略面板则把每一轮「已完成」的回答做成一块 surface 交给这些
		 * adapter 挂载 —— 复用 genui 对 `dsh-ui` 代码块的渲染与动作回传，不去碰它内部实现。
		 *
		 * 为什么只能走这个口：主聊天的 genui 是按 `[data-chat-flow-kind="assistant-step"]`
		 * 行找会话节点的，形状与右侧面板无关；伪造聊天行会把动作发到错误的会话。
		 *
		 * 这里的服务对象在没装 genui 时也安全：adapter 集合为空，`mountAll` 什么都不做。
		 */

		/** 本插件交给 genui 的 surface 来源标记；必须与 root 上的 `data-genui-surface` 一致。 */
		const GENUI_SURFACE = 'dsh-chat-tree/pane'

		/**
		 * 造一份 genui host：管理 adapter 登记 + 给每块 surface 调 mount。
		 * @returns host 对象；`service` 是 provide 给 genui 的形状
		 */
		function createGenuiHost() {
			const adapters = new Set()
			const fans = new Set()
			const tell = () => {
				for (const fn of [...fans]) {
					try {
						fn()
					} catch (error) {
						warn('genui adapter 变更通知失败', error)
					}
				}
			}
			return {
				service: {
					/**
					 * genui 的 installSidechatAdapter 会调这个。返回注销函数（Cordis effect 清理用）。
					 * @param adapter - `{ id: string, mount(surface): (() => void) | void }`
					 */
					registerSidechatSurfaceAdapter(adapter) {
						if (!adapter || typeof adapter !== 'object' || typeof adapter.id !== 'string' || adapter.id.trim() === ''
							|| typeof adapter.mount !== 'function') {
							throw new Error('registerSidechatSurfaceAdapter 需要 { id, mount }')
						}
						adapters.add(adapter)
						tell()
						return () => {
							if (adapters.delete(adapter)) tell()
						}
					},
				},
				/** 订阅 adapter 数量变化（组件在 genui 晚加载时重新挂）。 */
				subscribe(fn) {
					if (typeof fn !== 'function') return () => {}
					fans.add(fn)
					return () => fans.delete(fn)
				},
				/** 已登记的 adapter 数量。 */
				size() {
					return adapters.size
				},
				/**
				 * 把一块 surface 交给所有 adapter；返回统一清理函数。
				 * @param surface - genui 的 SidechatSurface（见 genuiSurface）
				 */
				mountAll(surface) {
					const cleanups = []
					for (const adapter of [...adapters]) {
						try {
							const cleanup = adapter.mount(surface)
							if (typeof cleanup === 'function') cleanups.push(cleanup)
						} catch (error) {
							warn('genui 缩略图挂载失败', error)
						}
					}
					return () => {
						for (const cleanup of cleanups) {
							try {
								cleanup()
							} catch (error) {
								warn('genui 缩略图卸载失败', error)
							}
						}
					}
				},
			}
		}

		/** 本插件的全局 genui host（apply 把它 service provide 出去，面板拿同一个对象挂 adapter）。 */
		const genuiHost = createGenuiHost()

		/**
		 * 给一块缩略图回答造 genui surface。
		 * @param options - `{ root, sessionId, eventSeq, text, sendPrompt }`
		 * @returns SidechatSurface；eventSeq 保证是非负安全整数
		 */
		function genuiSurface(options) {
			const { root, sessionId, eventSeq, text, sendPrompt } = options || {}
			const seq = Number.isFinite(eventSeq) ? Math.max(0, Math.trunc(eventSeq)) : 0
			return {
				root,
				source: GENUI_SURFACE,
				threadId: typeof sessionId === 'string' ? sessionId : '',
				eventSeq: seq,
				contentBlockIndex: 0,
				text: typeof text === 'string' ? text : '',
				sendPrompt: typeof sendPrompt === 'function' ? sendPrompt : () => Promise.resolve(),
			}
		}

		// ===== markdown.js =============================================

		/**
		 * 缩略面板复用宿主 Markdown 渲染器时，对 `@deepseek-ai/dsh-client-ui-primitives`
		 * 的导出做类型判定。
		 *
		 * ⚠️ 宿主的 MarkdownText 是 `React.memo(...)` 包出来的组件对象，`typeof` 是
		 * `object` 不是 `function`。不能按 `typeof === 'function'` 猜组件 —— 那会让
		 * 真宿主里永远拿不到 MarkdownText，缩略图全退回纯文本。
		 */

		/**
		 * 从宿主 primitives 模块里挑出 MarkdownText。
		 * @param module - `@deepseek-ai/dsh-client-ui-primitives` 的导出对象
		 * @returns MarkdownText 组件（函数、memo 对象或未定义的任何非空组件），或 undefined
		 */
		function markdownComponentOf(module) {
			const component = module && typeof module === 'object' ? module.MarkdownText : undefined
			return component === undefined || component === null ? undefined : component
		}

		// ===== rich.js =================================================

		/**
		 * 缩略面板里的「富回答」：用宿主主聊天同一个 MarkdownText 渲染，并把它交给
		 * genui 的 sidechat adapter 接管 `dsh-ui` 围栏。纯 Markdown 渲染不依赖 genui；
		 * 只有装了 genui 且回答里有 `dsh-ui` 围栏时，adapter 才会替换对应代码块。
		 */

		/** 宿主主聊天的 MarkdownText（`@deepseek-ai/dsh-client-ui-primitives`）。 */
		const MarkdownText = markdownComponentOf(primitives)

		/** 是否拿到了 MarkdownText —— 没拿到时面板仍走纯文本。 */
		const markdownAvailable = MarkdownText !== undefined

		/**
		 * MarkdownText 的界面标签。模块级冻结常量保持身份稳定，否则 MarkdownText 的
		 * 组件表会随每次渲染重建（主聊天的 markdownLabels 也为此做了缓存）。
		 */
		const MARKDOWN_LABELS = Object.freeze({
			code: Object.freeze({
				copyLabel: '复制',
				copiedLabel: '已复制',
				toolbarLabels: Object.freeze({
					codeLabel: '代码',
					wrapLabel: '换行',
					unwrapLabel: '不换行',
				}),
			}),
			footnotes: '脚注',
		})

		const RICH_STYLE = Object.freeze({
			fontSize: '12px',
			lineHeight: '1.6',
			color: 'var(--dsw-alias-label-primary)',
			wordBreak: 'break-word',
			minWidth: 0,
		})

		/**
		 * 渲染一轮已完成回答（Markdown + genui）。
		 * @param props - `{ text, sessionId, eventSeq, send, style }`
		 *   `send` 为把 genui 动作消息发回该分支会话的函数；不参与 surface 身份。
		 */
		function RichAnswer(props) {
			const { text, sessionId, eventSeq, send, style } = props
			const rootRef = react.useRef(null)
			const sendRef = react.useRef(send)
			sendRef.current = send
			const [version, setVersion] = react.useState(0)
			react.useEffect(() => genuiHost.subscribe(() => setVersion((value) => value + 1)), [])
			react.useEffect(() => {
				const root = rootRef.current
				if (!root || genuiHost.size() === 0) return undefined
				const surface = genuiSurface({
					root,
					sessionId,
					eventSeq,
					text: typeof text === 'string' ? text : '',
					sendPrompt: (message) => {
						const runner = sendRef.current
						if (typeof runner !== 'function') return Promise.reject(new Error('缩略图没有可用的追问通道'))
						return Promise.resolve(runner(message))
					},
				})
				return genuiHost.mountAll(surface)
			}, [text, sessionId, eventSeq, version])

			if (MarkdownText === undefined) {
				return h('div', { style: Object.assign({}, RICH_STYLE, { whiteSpace: 'pre-wrap' }, style) }, typeof text === 'string' ? text : '')
			}
			return h('div', {
				ref: rootRef,
				'data-genui-surface': GENUI_SURFACE,
				'data-dsh-chat-tree-markdown': '1',
				style: Object.assign({}, RICH_STYLE, style),
			}, h(MarkdownText, { text: typeof text === 'string' ? text : '', labels: MARKDOWN_LABELS }))
		}

		// ===== hooks.js ================================================

		/**
		 * 副作用钩子：量聊天区、跟踪当前轮次、订阅宿主快照、拉大纲。
		 *
		 * 这里是插件与"宿主 DOM / 宿主服务"的全部接触面。宿主改了版式，先来这儿找。
		 */

		/**
		 * 藏掉宿主自带的轮次导轨（否则两条叠一起谁也看不清）。
		 * 类名带构建哈希，所以从它自己注入的 <style data-plugin-css> 里正则出前缀。
		 * @returns 卸载函数
		 */
		function hideNativeRail() {
			try {
				const source = document.querySelector('style[data-plugin-css*="TurnNavigator.module.css"]')
				if (source === null) return () => {}
				const matched = /\.([A-Za-z0-9]+)_slot\b/.exec(source.textContent || '')
				if (matched === null) return () => {}
				const tag = document.createElement('style')
				tag.dataset.dshTree = 'hide-native-rail'
				tag.textContent = `.${matched[1]}_slot{display:none !important}`
				document.head.appendChild(tag)
				return () => tag.remove()
			} catch {
				return () => {}
			}
		}

		/**
		 * 往聊天区右侧垫一条给树的带子：正文栏在剩下的宽度里重新居中，右边就空出整条带子。
		 *
		 * 【为什么这么做】宿主的正文栏是 `max-width + margin: 0 auto` 居中在滚动容器里的，
		 * 屏幕越宽两边空得越多，可树只能用右边那一条（railRoom）。把容器右侧 padding 掉 `px`，
		 * 居中算的是剩下的宽度，两边仍对称、正文不变窄，树那边却多出整条带子。
		 * ⚠️ **只垫滚动容器**。输入框那一格（`[data-composer-seat]`）是滚动容器里 `position: sticky` 的
		 *    孩子，已经在垫过的内容盒里居中了；再给它垫一次就是垫两遍 —— 2026-10-05 John 截图里输入框
		 *    比正文还靠左一截就是这么来的。样式表摘掉就一切恢复，不碰宿主别的布局。
		 * @param px - 带子宽度
		 * @returns 卸载函数
		 */
		function installBand(px) {
			try {
				const tag = document.createElement('style')
				tag.dataset.dshTree = 'band'
				tag.textContent = `[data-conversation-scroll]{padding-right:${Math.round(px)}px !important;box-sizing:border-box}`
				document.head.appendChild(tag)
				return () => tag.remove()
			} catch {
				return () => {}
			}
		}

		/**
		 * 视口变了就重量一次 —— 但盯的是**视觉视口**，不是 `window.resize`。
		 *
		 * ⚠️ 这条只在 iOS / iPadOS 上看得出来，而那正是我们够不着的机器：
		 *    Safari 的地址栏会随滚动收起/展开，双指还能把页面整个放大。这两下都只动
		 *    **visual viewport**，`window` 的 `resize` 一声不吭，`innerWidth` 也纹丝不动。
		 *    导轨是 `position: fixed` + 按 `getBoundingClientRect()` 算出来的坐标，
		 *    于是它会悬在原地不动，直到 800ms / 400ms 那个轮询兜底才跟上来 ——
		 *    表现就是"手一松，树晚半拍才挪过去"。订上 visualViewport 就跟手了。
		 *
		 * 桌面浏览器上这两个事件基本不发，所以**对 Windows / macOS 没有任何影响**，
		 * 纯粹是给触摸设备补的一条。老浏览器没有 visualViewport，返回空函数即可。
		 * @param schedule - 重量一次（已经是 rAF 节流过的）
		 * @returns 退订函数
		 */
		function watchViewport(schedule) {
			const port = typeof window === 'undefined' ? undefined : window.visualViewport
			if (port === undefined || port === null || typeof port.addEventListener !== 'function') return () => {}
			port.addEventListener('resize', schedule)
			port.addEventListener('scroll', schedule)
			return () => {
				port.removeEventListener('resize', schedule)
				port.removeEventListener('scroll', schedule)
			}
		}

		/**
		 * 聊天**正文栏**的右缘在哪儿。
		 *
		 * 宿主把正文排成一根定宽的居中栏（`.column{max-width:var(--dsh-chat-content-width);margin:0 auto}`），
		 * 所以聊天区右缘和正文右缘之间有一条空当 —— 屏幕越宽越宽。导轨要落在那条空当里，
		 * 就得先知道正文到哪儿为止，光有滚动容器的 `right` 是不够的。
		 *
		 * 量法是取所有聊天行里**最靠右的那条**：行本身是正文栏的 flex 子元素，
		 * 撑满栏宽；万一有个宽代码块溢出去了，取 max 也能跟着让。
		 *
		 * ⚠️ 一行都量不到（空会话 / 刚切过去还没挂上）就返回 `undefined`，让调用方退回
		 *    "贴着聊天区右缘"的老位置。**别返回 0 或者容器左缘** —— 那会让树一头扎进正文里。
		 * @param el - 聊天区滚动容器
		 * @returns 正文右缘的视口坐标；量不到就 undefined
		 */
		function contentRightOf(el) {
			let most
			for (const row of el.querySelectorAll('[data-chat-turn]')) {
				const rect = row.getBoundingClientRect()
				if (rect.width < 1) continue
				if (most === undefined || rect.right > most) most = rect.right
			}
			return most
		}

		/** 导轨最外层那个 div 身上的记号。`isCovered` 靠它认出"这是我自己"。 */
		const RAIL_MARK = 'data-dsh-chat-tree-rail'

		/**
		 * 聊天区是不是被别的东西整个盖住了。
		 *
		 * 【为什么要有这条】导轨是 `position: fixed` 的全局浮层，它只认聊天容器的
		 * `getBoundingClientRect()`。别的插件（`better-sidebar` 这类）把侧栏**盖**在聊天上面时，
		 * 聊天容器还老老实实待在原地、尺寸一点没变 —— 于是屏幕上已经看不见一句对话了，
		 * 却还有一棵树孤零零挂在那儿（John 报的就是这个）。
		 *
		 * 判法不认任何具体插件，只问一句"**这块地方现在谁在最上面**"：
		 * 在聊天区里打几个点，`elementFromPoint` 回来的要么是聊天区自己（或它的子孙），
		 * 要么是它的祖先（= 点落在空白处，上面没人）。**两样都不是**就说明有个兄弟子树压在上面。
		 *
		 * ⚠️ 必须**每个点都被盖住**才算盖住。只挑一个点的话，一个气泡提示、一个下拉菜单
		 *    飘过去就会把整棵树闪掉。
		 * @param el - 聊天区滚动容器
		 * @param probe - `(x, y) => 那个位置最上面的元素`，一般就是 document.elementFromPoint
		 * @returns 是否被盖住
		 */
		// 自家浮层的标记：`isCovered` 打探针时认出"压在上面的是我自己"，不算被别的插件盖住。
		// ⚠️ 必须包含树、详情卡、分支面板和分隔线手柄全部几层：只豁免树的话，带子拖宽到
		//    面板盖住 0.35/0.65 探针时，`useChatBox` 会判成"聊天被盖住"→ 卸载树和面板 →
		//    下一帧又判没盖住 → 装回来，界面就以轮询节奏来回闪。
		const OWN_SELECTOR = `[${RAIL_MARK}],[data-dsh-chat-tree-pane],[data-dsh-chat-tree-card],[data-dsh-chat-tree-handle]`

		function isCovered(el, probe) {
			const rect = el.getBoundingClientRect()
			if (rect.width < 1 || rect.height < 1) return true
			for (const fx of [0.35, 0.65]) {
				for (const fy of [0.3, 0.7]) {
					const hit = probe(rect.left + rect.width * fx, rect.top + rect.height * fy)
					if (hit === null || hit === undefined) continue // 点落到视口外了，这一枪不算数
					// 自己人不算遮挡：导轨/面板/卡片/手柄可能正好压在探针上，判成遮挡会来回闪
					if (typeof hit.closest === 'function' && hit.closest(OWN_SELECTOR) !== null) return false
					if (el.contains(hit) || hit.contains(el)) return false
				}
			}
			return true
		}

		/**
		 * 聊天区里现在挂的是不是**别的页签**（Trajectory 那类），而不是聊天。
		 *
		 * 【为什么要有这条】宿主把「聊天 / Trajectory」做成同一块滚动容器里的页签
		 * （`conversation.view` 插槽，同一时刻只挂一个）。滚动容器 `[data-conversation-scroll]`
		 * 是常驻的，切到 Trajectory 之后它还在、尺寸也没变 —— 于是"量得到聊天区"这条开关照样
		 * 是开的，一整屏 trajectory 上面还叠着一棵树（John 提的）。
		 *
		 * 判法不认 Trajectory，只认聊天自己：聊天页签的正文栏带 `[data-chat-flow]`
		 * （ui-chat 的 ChatView，一轮都没有它也在）。容器里**找得到**它 → 聊天在，露着；
		 * 找不到、但容器里除了输入框（`[data-composer-seat]`）之外**还挂着别的东西** → 那是别的页签，收起。
		 *
		 * ⚠️ 两样都没有（只剩输入框）**不算别的页签**：那是空白会话的欢迎页，或者切会话时聊天子树
		 *    刚卸掉还没挂上 —— 这两种时候树都该照常在（新开的空分支就靠它认路）。
		 * @param el - 聊天区滚动容器
		 * @returns 是否挂着别的页签
		 */
		function otherViewShown(el) {
			if (el.querySelector('[data-chat-flow]') !== null) return false
			for (const child of el.children) {
				if (typeof child.hasAttribute === 'function' && child.hasAttribute('data-composer-seat')) continue
				return true
			}
			return false
		}

		/**
		 * 量聊天区滚动容器；量不到退回视口右缘。
		 *
		 * 返回 `{top, height, right, contentRight}`。`contentRight` 是**正文栏**的右缘，
		 * 导轨靠它算自己该落在空当的哪儿（见 geometry.js 的 railRight）。
		 * 返回 `undefined` 表示"现在不该露面"：不在会话界面，聊天被别的插件整个盖住了，
		 * 或者容器里挂的是别的页签（Trajectory）。
		 */
		function useChatBox() {
			const [box, setBox] = react.useState(undefined)
			react.useEffect(() => {
				let raf = 0
				let observed
				let observer
				let watched = []
				let mutant
				let goneAt = 0
				let graceTimer = 0
				const measure = () => {
					const el = document.querySelector('[data-conversation-scroll]')
					// ⚠️ 量不到**先别清空**。切会话时宿主会把聊天区卸了重挂，中间有几帧找不到容器；
					//    一清空导轨就掉到另一套几何、rowH 重算，整棵树跳一下再跳回来。
					//    但"一直找不到"是另一回事（用户开了设置页/全局面板），那时候得真的收起来。
					//    用 graceMs 区分这两种：短暂消失＝切会话，持续消失＝不在会话界面。
					if (el === null) {
						if (goneAt === 0) goneAt = Date.now()
						if (Date.now() - goneAt >= Z.graceMs) return setBox(undefined)
						clearTimeout(graceTimer)
						graceTimer = setTimeout(measure, Z.graceMs)
						return
					}
					goneAt = 0
					// ⚠️ 容器被换过就改盯新的：ResizeObserver 绑的是元素实例，旧元素卸载后它再也不会响，
					//    聊天区再变宽变高就只能等 800ms 的轮询兜底。
					if (observer !== undefined && el !== observed) {
						if (observed !== undefined) observer.unobserve(observed)
						observer.observe(el)
						observed = el
					}
					// 页签切换只是换掉容器里的子树，容器尺寸纹丝不动，ResizeObserver 不响，光靠 800ms
					// 轮询会让树在 trajectory 上多挂快一秒。所以盯着容器和它每个直接子代的 childList：
					// 页签本体挂在子代（viewArea）里面，一换就重量；空白页变成有页签是容器自己的子代变了。
					if (mutant !== undefined) {
						const targets = [el, ...el.children]
						if (targets.length !== watched.length || targets.some((item, index) => item !== watched[index])) {
							mutant.disconnect()
							for (const item of targets) mutant.observe(item, { childList: true })
							watched = targets
						}
					}
					// 容器还在，里面挂的却是别的页签（Trajectory）→ 整屏都是它，树收起来别挡着。
					// 判法见 otherViewShown，不认任何具体页签。
					if (otherViewShown(el)) return setBox(undefined)
					// 聊天被别的插件的浮层整个盖住了（侧栏全屏那种）→ 这时候树该收起来，
					// 不然屏幕上一句对话都没有，却还挂着一棵树。判法见 isCovered，不认任何具体插件。
					if (typeof document.elementFromPoint === 'function' && isCovered(el, (x, y) => document.elementFromPoint(x, y))) {
						return setBox(undefined)
					}
					const rect = el.getBoundingClientRect()
					const content = contentRightOf(el)
					setBox((prev) =>
						prev &&
						Math.abs(prev.top - rect.top) < 1 &&
						Math.abs(prev.height - rect.height) < 1 &&
						Math.abs(prev.right - rect.right) < 1 &&
						Math.abs(prev.width - rect.width) < 1 &&
						// ⚠️ 正文右缘用 4px 的迟滞，不是 1px。聊天行的宽度会被滚动条、
						//    一张图加载完这类事顶来顶去差个一两像素 —— 按 1px 比的话，
						//    整棵树会跟着做肉眼可见的左右微抖。
						Math.abs((prev.contentRight === undefined ? -1e9 : prev.contentRight) - (content === undefined ? -1e9 : content)) < 4
							? prev
							: { top: rect.top, height: rect.height, right: rect.right, width: rect.width, contentRight: content },
					)
				}
				const schedule = () => {
					cancelAnimationFrame(raf)
					raf = requestAnimationFrame(measure)
				}
				observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule)
				mutant = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(schedule)
				measure()
				window.addEventListener('resize', schedule)
				const offViewport = watchViewport(schedule)
				const timer = setInterval(measure, 800)
				return () => {
					cancelAnimationFrame(raf)
					clearTimeout(graceTimer)
					if (observer) observer.disconnect()
					if (mutant) mutant.disconnect()
					window.removeEventListener('resize', schedule)
					offViewport()
					clearInterval(timer)
				}
			}, [])
			return box
		}

		/**
		 * 「你现在看到的是第几轮」怎么挑。**纯函数**，好把边界情形离线钉住。
		 *
		 * 两条规矩：
		 *   1. 取聊天区顶部往下 25%（最多 140px）的探针线，找最后一个顶边还在线以上的聊天行；
		 *      线以上一个都没有就拿第一个露头的。
		 *   2. **末尾那一轮整个都在屏幕里，就是它。** 不加这条的话，最后一轮只要比探针线以下那段短，
		 *      就永远轮不到它 —— 滚到底了树上还亮着倒数第二个点（John 报的：线性 1-2-3-4，
		 *      4 很短，滑到底树上停在 3）。只对末尾那轮开这个口子：中间的轮次滚过去自然会碰到探针线。
		 *      整段对话都装得下一屏时，这条让它恒指最新一轮 —— 反正没得滚，最新的那轮就是注意力所在；
		 *      点了树上别的点想看哪轮就钉哪轮（见 pinActiveTurn）。
		 * @param rows - 聊天行，按 DOM 顺序：`{turn, top, bottom}`
		 * @param box - 聊天区：`{top, bottom}`
		 * @returns 轮次号；一行都没有就 undefined
		 */
		function pickActiveTurn(rows, box) {
			const probe = box.top + Math.min(140, (box.bottom - box.top) * 0.25)
			let best
			let tail
			for (const row of rows || []) {
				if (!row || !Number.isFinite(row.turn)) continue
				tail = row
				if (row.bottom < box.top) continue // 整行都滚过去了
				if (row.top <= probe) best = row.turn // 顶边还在线以上：候选，后面的会盖掉前面的
				else if (best === undefined) best = row.turn // 线以上一个都没有：拿第一个露头的
			}
			if (tail !== undefined && tail.bottom > box.top && tail.top < box.bottom && tail.bottom <= box.bottom + 2) best = tail.turn
			return best
		}

		// ===== 点击跳转之后"钉住"那一轮 =====
		//
		// 跳转把那一轮的提问滚到屏幕顶上。但末尾几轮都短的时候滚不到那么远（容器到底了），
		// 于是屏幕上同时露着 3 和 4：按上面第 2 条会判成 4，可你明明点的是 3。
		// 所以点过之后先**钉住**你点的那轮，直到你自己再滚动：
		//   · 钉上之后先等滚动停稳（平滑滚动要几百毫秒），记下那一行当时在屏幕上的位置；
		//   · 之后这一行的位置挪了超过 PIN_SLACK 像素 = 你自己滚了，解钉，回到按位置算。
		// 记的是**那一行在屏幕上的位置**而不是 scrollTop：不用管到底是哪个元素在滚，
		// 而且底下正在流式输出、往下长内容时那一行不动，钉着不松 —— 宿主要是自动滚到底了它才松。
		// 切会话也解钉（rail.js 里 current 一变就叫 unpinActiveTurn）。

		/** 钉住之后，多少毫秒没有 scroll 事件算"停稳了"。 */
		const PIN_SETTLE_MS = 250

		/** 停稳之后，那一行在屏幕上挪了几像素以上算"用户自己滚了"。 */
		const PIN_SLACK = 3

		/** 现在钉着的：`{turn, settled}`，`settled` 是停稳时那一行的 top（还没停稳是 undefined）。 */
		let pinned

		const pinWatchers = new Set()

		/**
		 * 钉住某一轮。`api.jump` 滚过去之后调。
		 * @param turn - 轮次号
		 */
		function pinActiveTurn(turn) {
			if (!Number.isFinite(turn)) return
			pinned = { turn, settled: undefined }
			for (const fn of pinWatchers) fn()
		}

		/** 解钉。切会话时调；用户自己滚了由 useActiveTurn 自己解。 */
		function unpinActiveTurn() {
			if (pinned === undefined) return
			pinned = undefined
			for (const fn of pinWatchers) fn()
		}

		/**
		 * 现在钉着哪一轮（自诊断用）。
		 * @returns 轮次号；没钉就 undefined
		 */
		function pinnedTurn() {
			return pinned === undefined ? undefined : pinned.turn
		}

		/**
		 * 停稳了：记下那一行现在的位置。**纯函数**。
		 * @param pin - 现在钉着的
		 * @param top - 那一行现在的 top
		 * @returns 记好位置的钉
		 */
		function settlePin(pin, top) {
			if (pin === undefined) return undefined
			return { turn: pin.turn, settled: Number.isFinite(top) ? top : undefined }
		}

		/**
		 * 那一行挪到了 `top`，钉还钉不钉得住。**纯函数**。
		 * @param pin - 现在钉着的
		 * @param top - 那一行现在的 top
		 * @param slack - 容许挪几像素
		 * @returns 还钉着就原样返回；该解了就 undefined
		 */
		function nudgePin(pin, top, slack) {
			if (pin === undefined) return undefined
			if (pin.settled === undefined || !Number.isFinite(top)) return pin // 还没停稳，不算用户动的
			return Math.abs(top - pin.settled) > slack ? undefined : pin
		}

		/**
		 * 跟踪「你现在看到的是第几轮」。挑法见 pickActiveTurn，点击之后的钉住见上面那段。
		 * scroll 不冒泡，所以在 document 上用捕获阶段监听。
		 */
		function useActiveTurn() {
			const [turn, setTurn] = react.useState(undefined)
			react.useEffect(() => {
				let raf = 0
				let settleTimer = 0
				/** 量一遍聊天行：`{turn, top, bottom}`，按 DOM 顺序。量不到容器就 undefined。 */
				const scan = () => {
					const el = document.querySelector('[data-conversation-scroll]')
					if (el === null) return undefined
					const box = el.getBoundingClientRect()
					const rows = []
					for (const row of el.querySelectorAll('[data-chat-turn]')) {
						const rect = row.getBoundingClientRect()
						rows.push({ turn: Number(row.getAttribute('data-chat-turn')), top: rect.top, bottom: rect.bottom })
					}
					return { rows, box: { top: box.top, bottom: box.bottom } }
				}
				const measure = () => {
					const seen = scan()
					if (seen === undefined) return
					if (pinned !== undefined) {
						const row = seen.rows.find((one) => one.turn === pinned.turn)
						if (row !== undefined) pinned = nudgePin(pinned, row.top, PIN_SLACK)
					}
					const best = pinned !== undefined ? pinned.turn : pickActiveTurn(seen.rows, seen.box)
					// ⚠️ 没量到任何一轮就保留上一次。切会话中间有几帧聊天行还没挂上，
					//    清成 undefined 的话 anchorNode 会退到“当前路径最深的点”，
					//    elide 的可视窗口跳到末端再跳回来 —— 又是一闪。
					if (best === undefined) return
					setTurn((previous) => (previous === best ? previous : best))
				}
				const schedule = () => {
					cancelAnimationFrame(raf)
					raf = requestAnimationFrame(measure)
				}
				// 钉上之后等滚动停稳再记位置；每来一个 scroll 事件就重新等
				const settle = () => {
					clearTimeout(settleTimer)
					if (pinned === undefined || pinned.settled !== undefined) return
					settleTimer = setTimeout(() => {
						const seen = scan()
						const row = seen === undefined ? undefined : seen.rows.find((one) => one.turn === (pinned || {}).turn)
						if (pinned !== undefined && pinned.settled === undefined && row !== undefined) pinned = settlePin(pinned, row.top)
					}, PIN_SETTLE_MS)
				}
				const onScroll = () => {
					settle()
					schedule()
				}
				const onPin = () => {
					settle()
					schedule()
				}
				pinWatchers.add(onPin)
				measure()
				document.addEventListener('scroll', onScroll, true)
				const offViewport = watchViewport(schedule)
				const timer = setInterval(measure, 400)
				return () => {
					pinWatchers.delete(onPin)
					cancelAnimationFrame(raf)
					clearTimeout(settleTimer)
					document.removeEventListener('scroll', onScroll, true)
					offViewport()
					clearInterval(timer)
				}
			}, [])
			return turn
		}

		/** 订阅宿主 ObservableSnapshot。 */
		function useObservable(observable) {
			const valid = !!observable && typeof observable.getSnapshot === 'function' && typeof observable.subscribe === 'function'
			const [snapshot, setSnapshot] = react.useState(() => (valid ? observable.getSnapshot() : undefined))
			react.useEffect(() => {
				if (!valid) return undefined
				const update = () => setSnapshot(observable.getSnapshot())
				update()
				return observable.subscribe(update)
			}, [observable, valid])
			return snapshot
		}

		/**
		 * 拉大纲；拉取期间保留旧数据，图不会闪空。
		 *
		 * ⚠️ `nonce` 不能省。重拉的条件里只有 cwd 和会话列表，而**改树形（分组/分离）
		 *    不会动这两样** —— 没有它的话，分离要等到下一次发消息或切会话才顺带刷出来，
		 *    用起来就是"点了没反应，过几秒突然全生效"。
		 * @param cwd - 工作目录
		 * @param listState - 会话列表快照
		 * @param nonce - 手动催一次重拉
		 * @returns 大纲，还没到就是 undefined
		 */
		function useOutlines(cwd, listState, nonce) {
			const [data, setData] = react.useState(undefined)
			const [again, setAgain] = react.useState(0)
			// 共享刷新信号（checkoutStore.bump）：并回 / 丢弃 / 重新打开不改会话列表，stamp 不变，
			// 只有这里订阅了 nonce 才能在写操作成功后重拉。
			const [shared, setShared] = react.useState(() => checkoutStore.getNonce())
			react.useEffect(() => checkoutStore.subscribe(() => setShared(checkoutStore.getNonce())), [])
			const stamp = listStamp(listState)
			// 有会话从 running 变回 idle：让尾部条目重拉一次，把已经消费的 pending merge 换掉。
			const runningIds = () => {
				const ids = []
				for (const id of (listState && listState.ids) || []) {
					const item = listState.byId && listState.byId[id]
					if (item && item.running === true) ids.push(id)
				}
				return ids
			}
			const runningSeen = react.useRef(new Set(runningIds()))
			react.useEffect(() => {
				const next = new Set(runningIds())
				let settled = false
				for (const id of runningSeen.current) if (!next.has(id)) settled = true
				runningSeen.current = next
				if (settled) checkoutStore.bump()
			}, [stamp])
			// 有会话从"在跑"变成"跑完"：跑完那一刻列表先变、日志后落盘，紧跟着的那次重拉可能
			// 还读到旧 revision；隔一会儿再拉一次兜底（settleDelay 的说明）。
			const runningNow = runningCount(listState)
			const runningBefore = react.useRef(runningNow)
			react.useEffect(() => {
				const wait = settleDelay(runningBefore.current, runningNow)
				runningBefore.current = runningNow
				if (wait === 0) return undefined
				const timer = setTimeout(() => setAgain((value) => value + 1), wait)
				return () => clearTimeout(timer)
			}, [runningNow])
			react.useEffect(() => {
				if (!cwd) return undefined
				let alive = true
				const timer = setTimeout(() => {
					getJson('/outlines', { cwd })
						.then((body) => {
							if (!alive) return
							adoptLabels(body && body.labels) // 标注以宿主为准，本地只是缓存
							// 盖上"这是哪个目录的"：拉取期间保留旧数据，Rail 靠这个字段分清手里那份是不是当前目录的
							// （切目录后、新数据到之前拿旧目录的树顶着，就是"另一组对话了树还是原来的"）。
							const tagged = tagOutlines(body, cwd)
							// 尾部条目（占位行 / 追问入口）读的是这里发布出去的大纲，不自己发请求。
							checkoutStore.publish(tagged, cwd)
							setData(tagged)
						})
						.catch((error) => {
							warn('拉大纲失败，树停在上一帧', error)
							const message = String((error && error.message) || error)
							checkoutStore.setError(message)
							// 拉不到也要让界面知道为什么：以前这里静悄悄，整条树直接消失。
							// 出错那份也盖上目录：旧目录的数据带着新目录的错，Rail 才知道该报错而不是顶旧树。
							if (alive) setData((previous) => tagOutlines(Object.assign({}, previous || { sessions: [] }, { error: message }), cwd))
						})
				}, 120)
				return () => {
					alive = false
					clearTimeout(timer)
				}
			}, [cwd, stamp, nonce, shared, again])

			// host 说"这条会话正在跑，这次没敢读它的撤回记录"（读旁车会打断那一轮，见 src/host/rewind.js）。
			// 撤回不写 dsh 日志，会话列表一点动静都没有，**不自己回来拉就永远等不到**：
			// 撤回完紧接着发的那一轮会一直画着撤回前的形状。跑完自然就读到了。
			react.useEffect(() => {
				const wait = rewindRetryDelay(data)
				if (wait === 0) return undefined
				const timer = setTimeout(() => setAgain((value) => value + 1), wait)
				return () => clearTimeout(timer)
			}, [data])
			return data
		}

		/**
		 * 会话列表的"指纹"：它一变就重拉大纲。**纯函数**。
		 *
		 * 【为什么要把 running 算进去】两代宿主的 `updatedAt` 含义不一样：
		 *   · 0.1.5 跟着日志走，一轮答完它就动，树自然跟着刷；
		 *   · 0.2 只在**用户发一条消息**时推进（`api-session/activity`，宿主注释原话：
		 *     "from one user-authored durable message"）。回答结束、标题生成、压缩完成
		 *     一概不动它 —— 于是桌面版上一轮答完了，树要等到你发下一句才补画
		 *     （John 报的"树画出来有明显延迟"）。
		 * 0.2 把"在跑 / 跑完未读"放在另一张状态表里（tree.js 的 withStatus 已经并回列表项），
		 * 所以把每条会话的 `running` / `completed` 也算进指纹：一轮开始、一轮结束各刷一次。
		 * 0.1.5 上 `running` 本来就在列表项上，多算一遍无害。
		 * @param listState - `ctx.sessions.list` 的快照（已 withStatus）
		 * @returns 字符串；没有快照就空串
		 */
		function listStamp(listState) {
			if (!listState) return ''
			const ids = listState.ids || []
			const byId = listState.byId || {}
			const rows = ids.map((id) => {
				const item = byId[id] || {}
				return `${item.updatedAt}${item.running === true ? 'r' : ''}${item.completed === true ? 'c' : ''}`
			})
			return `${ids.length}:${listState.current}:${rows.join(',')}`
		}

		/**
		 * 列表里有几条会话正在跑。**纯函数**。
		 * @param listState - 会话列表快照
		 * @returns 条数
		 */
		function runningCount(listState) {
			if (!listState) return 0
			const byId = listState.byId || {}
			let count = 0
			for (const id of listState.ids || []) if ((byId[id] || {}).running === true) count += 1
			return count
		}

		/**
		 * 有会话刚跑完时，隔多久再补拉一次。**纯函数**。
		 *
		 * 跑完那一刻的顺序是：宿主先把状态表翻成"不在跑"（列表指纹变了，useOutlines 立刻重拉），
		 * 日志的 turn/end 可能还在往盘上落。host 半的大纲按文件 revision 缓存，这次重拉读到的
		 * 还是旧 revision 就还是旧大纲 —— 最后一轮的"答完了"标记、生成的标题要等下一次机会。
		 * 所以跑的条数**减少**时再补一拉。只看减少：开始跑那一下日志已经写了 turn/start，不用等。
		 * @param before - 上一帧在跑的条数
		 * @param after - 这一帧在跑的条数
		 * @returns 毫秒；0 = 不用补
		 */
		function settleDelay(before, after) {
			return Number.isFinite(before) && Number.isFinite(after) && after < before ? Z.settleMs : 0
		}

		/**
		 * 给一份大纲盖上"它是哪个目录的"。**纯函数**，不改传入的对象。
		 *
		 * 【为什么要盖】`useOutlines` 在拉取期间保留旧数据（图不闪空），而旧数据可能是**上一个目录**的。
		 * Rail 以前拿它当当前目录的数据用：当前会话在里面找不到 → 以为是"刚开的分支还没进大纲" →
		 * 拿上一棵树顶着 —— 于是切到另一组对话之后，旧目录的树一直挂着，直到新数据回来；
		 * 拉取慢或者出错，就一直是旧的。盖上目录之后 Rail 能分清"没数据"和"数据是别人的"。
		 * @param body - `/outlines` 的响应体（或拉失败时拼出来的那份）
		 * @param cwd - 这次是替哪个目录拉的
		 * @returns 带 `cwd` 字段的新对象；body 不是对象就原样返回
		 */
		function tagOutlines(body, cwd) {
			if (body === null || typeof body !== 'object') return body
			return Object.assign({}, body, { cwd })
		}

		/**
		 * 这次答复里有没有"撤回记录没读到"的会话。
		 * @param outlines - /outlines 的响应体
		 * @returns 是否还欠着
		 */
		function isRewindPending(outlines) {
			return ((outlines && outlines.sessions) || []).some((item) => item.rewindPending === true)
		}

		/**
		 * 隔多久回来再拉一次。
		 *
		 * 抽出来是为了能测：藏在 useEffect 里的话，改成"从不重拉"一条断言都不会响，
		 * 而症状（撤回完那一轮的形状一直不更正）要人肉点半天才看得出来。
		 * @param outlines - /outlines 的响应体
		 * @returns 毫秒；0 = 不用再拉
		 */
		function rewindRetryDelay(outlines) {
			return isRewindPending(outlines) ? Z.rewindMs : 0
		}

		// ===== 收藏那一下的动画 =====
		//
		// 为什么非得用 `@keyframes` 而不是 transition：收藏会把这个点**整个换一种形状**
		//（圆 → 五角星），而 transition 只能在同一个属性的两个值之间过渡，换形状那一下
		// 是个瞬变，补不出任何动画。所以用一次性的关键帧：形状瞬间换掉，星星自己转出来。
		//
		// ⚠️ 动画期间 `transform` 归关键帧管，inline 那个 `scale(1.4)`（悬停）和
		//    `rotate(45deg)`（菱形）会被压住 340ms。只影响**刚被点的那一个点**，
		//    播完立刻交还，比为了这 0.34 秒把 transform 拆成 CSS 变量划算。

		/** 动画播多久（毫秒）。Rail 用它决定什么时候把动画标记摘掉。 */
		const STAR_ANIM_MS = 340

		/** 关键帧的名字。收藏和取消各一条 —— 取消那下要"缩回去"，不是把收藏倒放。 */
		const STAR_ANIM = { on: 'dsh-chat-tree-star-on', off: 'dsh-chat-tree-star-off' }

		/**
		 * 把那两条关键帧塞进页面。整页只需要一份，Rail 挂载时调一次。
		 * @returns 卸载函数
		 */
		function installStarAnimation() {
			try {
				if (document.querySelector('style[data-dsh-chat-tree="star-anim"]') !== null) return () => {}
				const tag = document.createElement('style')
				tag.dataset.dshTree = 'star-anim'
				tag.textContent =
					`@keyframes ${STAR_ANIM.on}{` +
					'0%{transform:scale(.3) rotate(-150deg);opacity:.15}' +
					'55%{transform:scale(1.5) rotate(10deg);opacity:1}' +
					'100%{transform:scale(1) rotate(0)}}' +
					`@keyframes ${STAR_ANIM.off}{` +
					'0%{transform:scale(1.45) rotate(0);opacity:.9}' +
					'45%{transform:scale(.75) rotate(-18deg);opacity:.5}' +
					'100%{transform:scale(1) rotate(0);opacity:1}}' +
					// 未读读过之后的"要变了"：鼓一下 + 一圈同色的涟漪散开（box-shadow 不写颜色就是 currentColor，
					// 跟用户配的未读色走）。菱形要保住 45° 的旋转；多边形 / 字 / 图片没有方框，只鼓不散圈。
					`@keyframes ${READ_ANIM.ring}{` +
					'0%{transform:scale(1);box-shadow:0 0 0 0 currentColor}' +
					'35%{transform:scale(1.3)}' +
					'100%{transform:scale(1);box-shadow:0 0 0 9px transparent}}' +
					`@keyframes ${READ_ANIM.spin}{` +
					'0%{transform:scale(1) rotate(45deg);box-shadow:0 0 0 0 currentColor}' +
					'35%{transform:scale(1.3) rotate(45deg)}' +
					'100%{transform:scale(1) rotate(45deg);box-shadow:0 0 0 9px transparent}}' +
					`@keyframes ${READ_ANIM.flat}{` +
					'0%{transform:scale(1)}' +
					'35%{transform:scale(1.3)}' +
					'100%{transform:scale(1)}}'
				document.head.appendChild(tag)
				return () => tag.remove()
			} catch {
				return () => {}
			}
		}

		/**
		 * 这一帧某个点该挂什么 `animation`。
		 *
		 * 抽成纯函数是为了能测：藏在渲染里的话，改成"永远 none"一条断言都不会响，
		 * 而症状（点了收藏，星星直接蹦出来没有动画）只有人眼盯着才看得出来。
		 * @param flash - `{key, on}`，刚被点的那个点；没有就是 null
		 * @param key - 当前这个点的 key
		 * @returns CSS 的 `animation` 值
		 */
		function starAnimation(flash, key) {
			if (flash === null || flash === undefined || flash.key !== key) return 'none'
			return `${flash.on ? STAR_ANIM.on : STAR_ANIM.off} ${STAR_ANIM_MS}ms cubic-bezier(.34,1.4,.64,1)`
		}

		// ===== 未读节点读过之后：先不动、再提示、再变普通 =====
		//
		// 宿主一打开那条会话就清掉 completed，节点按理当场变回普通 —— 但那样用户根本
		// 意识不到"我刚才看的就是那个新节点"（John 提的）。所以分三段：
		//   hold  先原样绿着（READ_HOLD_MS）：让人看清"哦，我在看的就是它"；
		//   fade  鼓一下、散一圈涟漪（READ_FADE_MS）："这个点要变普通了哦"；
		//   melt  换成普通配色，但颜色用 transition 化过去（READ_MELT_MS），不是硬切；
		//   done  彻底和别的普通节点一样，记录也删掉。
		// 时刻由 Rail 自己记（谁从 unread 变成了 normal、什么时候），不落盘 —— 刷新页面就没了，
		// 而刷新之后本来也没什么"刚读过"可言。

		/** 读过之后先原样绿着多久。 */
		const READ_HOLD_MS = 1200

		/** "要变了"的提示动画播多久。 */
		const READ_FADE_MS = 800

		/** 换成普通配色之后颜色化过去要多久。 */
		const READ_MELT_MS = 400

		/** 三套关键帧：圆/方/菱形 → 鼓一下 + 散圈；菱形另配一套保住 45°；多边形/字/图片只鼓不散圈。 */
		const READ_ANIM = { ring: 'dsh-chat-tree-read', spin: 'dsh-chat-tree-read-spin', flat: 'dsh-chat-tree-read-flat' }

		/**
		 * 读过之后走到哪一段了。**纯函数**。
		 * @param since - 变成"读过"的时刻（ms）
		 * @param now - 现在
		 * @returns 'hold' | 'fade' | 'melt' | 'done'
		 */
		function readPhase(since, now) {
			const gone = now - since
			if (!Number.isFinite(gone) || gone < 0) return 'done'
			if (gone < READ_HOLD_MS) return 'hold'
			if (gone < READ_HOLD_MS + READ_FADE_MS) return 'fade'
			if (gone < READ_HOLD_MS + READ_FADE_MS + READ_MELT_MS) return 'melt'
			return 'done'
		}

		/**
		 * 这一段该挂什么 `animation`。只有 fade 那一段有动画。
		 * @param phase - `readPhase` 的结果
		 * @param flat - 这个形状没有方框（多边形 / 字 / 图片），散圈会散成方的，所以只鼓不散
		 * @param spin - 这个形状是转了 45° 画的（菱形），关键帧里要保住
		 * @returns CSS 的 `animation` 值
		 */
		function readAnimation(phase, flat, spin) {
			if (phase !== 'fade') return 'none'
			const name = flat ? READ_ANIM.flat : spin ? READ_ANIM.spin : READ_ANIM.ring
			return `${name} ${READ_FADE_MS}ms cubic-bezier(.34,1.3,.64,1)`
		}

		/**
		 * 离下一次该重画还有多久：所有"读过"记录里最近的那个段落边界。**纯函数**，顺手把 done 的删掉。
		 * @param readAt - key → 变成"读过"的时刻
		 * @param now - 现在
		 * @returns 毫秒；没有待播的就 undefined
		 */
		function nextReadBoundary(readAt, now) {
			let soonest
			for (const [key, since] of readAt) {
				const gone = now - since
				if (!Number.isFinite(gone) || gone >= READ_HOLD_MS + READ_FADE_MS + READ_MELT_MS) {
					readAt.delete(key)
					continue
				}
				for (const edge of [READ_HOLD_MS, READ_HOLD_MS + READ_FADE_MS, READ_HOLD_MS + READ_FADE_MS + READ_MELT_MS]) {
					if (edge > gone) {
						const wait = edge - gone
						if (soonest === undefined || wait < soonest) soonest = wait
						break
					}
				}
			}
			return soonest
		}

		/**
		 * 订阅 checkoutStore 里的最新 `/outlines` 快照（尾部条目用）。
		 * @returns `{outlines, cwd, error, nonce, version}`
		 */
		function useCheckout() {
			const [snapshot, setSnapshot] = react.useState(() => checkoutStore.getSnapshot())
			react.useEffect(() => checkoutStore.subscribe(() => setSnapshot(checkoutStore.getSnapshot())), [])
			return snapshot
		}

		// ===== bs-branches.js ==========================================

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
		function subViewOf(outlines, listState, workspaceState, current, workdir) {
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
		function subConversationsOf(graph, outlines, listState, current) {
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
		function openTargetOf(item, current) {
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
		function BranchesTab(props) {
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

		// ===== sidebar.js ==============================================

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

		/** 旧的容器记号（只用于清除，不再写入）。 */
		const FOLD_ATTR = 'data-dsht-fold'

		/** 旧的箭头按钮类名（只用于清除，不再插入）。 */
		const FOLD_BUTTON = 'dsht-fold'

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
		function unitOf(row) {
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
		function sessionIdOf(el) {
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
		function branchIdsOf(outlines) {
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
		function clearFold() {
			if (typeof document === 'undefined') return
			stripLegacy(false, true)
		}

		/** 最近一次贴完的账。`__dshTree()` 里看。 */
		let lastFold = { rows: 0, known: 0, hidden: 0, ledger: false }

		/**
		 * 把样式表塞进页面。整页只要一份。
		 * @returns 卸载函数
		 */
		function installSidebarStyle() {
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
		function applyFold(input) {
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
		function foldReport() {
			const { rows, known, hidden, ledger } = lastFold
			if (!ledger) return `分支账本还没到：会话行 ${rows} 行，认出 ${known} 行，暂不隐藏`
			return `已隐藏 ${hidden} 条 checkout 分支行（会话行 ${rows} 行，认出 ${known} 行）`
		}

		/**
		 * 挂在 Rail 上的钩子：盯着宿主侧栏，分支账本到没到 / 宿主重画都会重新贴一遍。
		 * Rail 是常驻组件（shell.overlay），不在会话界面时左边的列表照样在。
		 */
		function useSidebarHide() {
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

		// ===== settings-model.js =======================================

		/**
		 * 设置项总表 + 设置 store。
		 *
		 * **加一项设置只动三个地方**：host 的 SETTINGS_SCHEMA、这里的 FIELDS、以及（外观类的）ROWS。
		 * 卡片和 store 都是按表渲染的，不用改。
		 */

		/** 「按步数」的档位：10..60，最后一格是"不省略"。 */
		const STEPS = Array.from({ length: RADIUS.max - RADIUS.min + 1 }, (_, i) => RADIUS.min + i).concat([RADIUS.off])

		/** 「按层数」的档位：1..30，最后一格是"不省略"。 */
		const LAYERS = Array.from({ length: DEPTH.max - DEPTH.min + 1 }, (_, i) => DEPTH.min + i).concat([DEPTH.off])

		/** 占位带子的档位：0..BAND.max px，每档 20；实际生效宽度还会按聊天区 80% 夹。 */
		const BANDS = Array.from({ length: (BAND.max - BAND.min) / BAND.step + 1 }, (_, i) => BAND.min + i * BAND.step)

		/**
		 * 占位宽度一档的人话。
		 * @param step - 像素
		 */
		function bandText(step) {
			return step === 0 ? '不占位' : `${step}px`
		}

		/** 缩放的档位：50%..250%，每档 10。 */
		const SCALES = Array.from({ length: (SCALE.max - SCALE.min) / SCALE.step + 1 }, (_, i) => SCALE.min + i * SCALE.step)

		/**
		 * 一档的人话。
		 * @param step - 档位值
		 */
		function stepText(step) {
			return step === RADIUS.off ? '不省略' : `${step} 步`
		}

		/**
		 * 「按层数」一档的人话。
		 * @param step - 档位值
		 */
		function layerText(step) {
			return step === DEPTH.off ? '不省略' : `${step} 层`
		}

		/**
		 * 显示范围的两种量法。**二选一**，`visibleMode` 说了算，两边各记各的档位，
		 * 来回切换不会把对方的值冲掉。设置卡里左右各画一半（左 = 默认的按层数）。
		 */
		const VISIBLE = [
			{
				mode: 'depth', field: 'visibleDepth', label: '按层数', steps: LAYERS, text: layerText, fallback: DEPTH.fallback,
				hint: '只画与当前这一轮相差指定层数以内的节点。同一层要么都画，要么都不画。',
			},
			{
				mode: 'step', field: 'visibleRadius', label: '按步数', steps: STEPS, text: stepText, fallback: RADIUS.fallback,
				hint: '只画与当前这一轮相距指定步数以内的节点。父节点算 1 步，父节点的另一个孩子算 2 步。',
			},
		]

		/** `visibleMode` 认的值。 */
		const isMode = (value) => VISIBLE.some((one) => one.mode === value)

		/**
		 * 这一帧到底画多大一片：量法 + 上限 + 读数。**rail 和设置卡共用这一个出口**，
		 * 免得两边各自兜底、各兜各的。
		 * @param values - 设置里存的值
		 * @returns `{mode, limit, text, spec}`
		 */
		function visibleRange(values) {
			const tuned = values || {}
			const spec = VISIBLE.find((one) => one.mode === tuned.visibleMode) || VISIBLE[0]
			const limit = Number.isFinite(tuned[spec.field]) ? tuned[spec.field] : spec.fallback
			return { mode: spec.mode, limit, text: spec.text(limit), spec }
		}

		/**
		 * 缩放档位的人话。
		 * @param step - 百分比
		 */
		function scaleText(step) {
			return `${step}%`
		}

		const isHex = (value) => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)

		/**
		 * 把人手敲的色值归一成 `#rrggbb`，敲不成样子就 `undefined`。
		 *
		 * 比 `isHex` 宽的地方只有三处，全是"人会那么打"：前面的 `#` 可有可无、
		 * 大小写不论、两头允许有空格（从别处复制过来几乎必带）。
		 * 位数**不放宽** —— 三位缩写（#fd3）不收：收了就得替用户猜 `#ffdd33`，
		 * 而他可能是打到一半。宁可不动，也不要自作主张填一个他没打的颜色。
		 *
		 * @param text - 输入框里的原文
		 * @returns `#rrggbb`（小写），认不得就 undefined
		 */
		const hexOf = (text) => {
			const raw = String(text === undefined || text === null ? '' : text).trim().replace(/^#/, '')
			return /^[0-9a-fA-F]{6}$/.test(raw) ? `#${raw.toLowerCase()}` : undefined
		}

		const isShape = (value) => typeof value === 'string' && shapeSpec(value).value === value

		/**
		 * 收藏图标认的值比节点形状多一个 `'star'`。
		 *
		 * ⚠️ 别图省事用 `isShape`：`shapeSpec('star')` 认不得五角星（它**故意**不在 SHAPES 里，
		 *    免得五角星出现在四个角色的形状选择器里，"哪个是收藏"当场失效），会退回圆 ——
		 *    于是"收藏默认形状"存成 star 之后读出来不合法，设置里改了跟没改一样。
		 */
		const isFavShape = (value) => typeof value === 'string' && favShape(value).value === value

		/**
		 * 卡片上的外观分组：一个角色一行，**左边颜色右边形状**，不再一项占一行。
		 * 颜色和形状是同一个角色的两面，拆成两行既浪费竖直空间又要来回对照。
		 */
		const ROWS = [
			{ key: 'normal', label: '普通节点', hint: '不在当前路径上的节点。' },
			{ key: 'current', label: '当前路径', hint: '当前路径上的节点与连线，以及正在看的那一轮。' },
			{ key: 'compact', label: '压缩节点', hint: '被 /compact 压缩掉的那一轮。' },
			{ key: 'unread', label: '未读节点', hint: '别的分支跑完了、你还没去看的那一轮。点开那条分支就变回普通节点。' },
			{
				key: 'empty',
				label: '空节点',
				hint: '树根的"新对话"占位节点，边框恒为虚线。',
			},
			// 收藏**不是第五个角色**（它是盖在任何一种节点上的一层记号，所以不在 ROLES 里），
			// 但它确实有一对"颜色 + 形状"要给用户调，所以字段名直接写出来。
			{
				key: 'favorite',
				label: '收藏',
				color: 'favoriteColor',
				shape: 'favoriteShape',
				extra: ['star'],
				hint: '收藏节点的默认样式。在单个节点的卡片里单独挑过的，按它自己的来。',
			},
			// `key` 就是 shapes.js 里的角色名（收藏除外），所以改哪两个设置字段、要不要画虚线，
			// 一律从 ROLES 查，不在这儿重写一遍
		].map((row) =>
			Object.assign(
				{},
				ROLES[row.key] === undefined
					? {}
					: { color: ROLES[row.key].color, shape: ROLES[row.key].shape, dashed: ROLES[row.key].dashed === true },
				row,
			),
		)

		/**
		 * 设置项总表。卡片按表渲染、store 按表取值 —— 加一项只改这张表和 host 的 schema。
		 * `kind` 决定用哪种控件；`accept` 决定什么样的值算数（host 那边存的是任意 JSON）。
		 */
		const FIELDS = [
			// 显示范围是**一项设置、三个字段**：一个量法 + 两个各自的上限。
			// `group: 'visible'` 让设置卡把它们收进同一个方框里左右排开，别一项一行 ——
			// 二选一的东西分成三行，看着就像三项互不相干的设置。
			{ field: 'visibleMode', kind: 'mode', group: 'visible', label: '显示范围', fallback: VISIBLE[0].mode, accept: isMode, hint: '' },
			...VISIBLE.map((one) => ({
				field: one.field, kind: 'range', group: 'visible', label: `显示范围（${one.label}）`,
				steps: one.steps, text: one.text, fallback: one.fallback, accept: Number.isFinite, hint: one.hint,
			})),
			{ field: 'nodeScale', kind: 'range', label: '节点大小', steps: SCALES, text: scaleText, fallback: SCALE.fallback, accept: Number.isFinite,
				hint: '点、连线、列间距、命中区一起等比例缩放。' },
			// 聊天区右侧给树垫出来的带子。拖树左边那条分隔线也能改，存的是任意像素，滑杆只给整档。
			{ field: 'railBand', kind: 'range', label: '对话树占位宽度', steps: BANDS, text: bandText, fallback: BAND.fallback, accept: Number.isFinite,
				hint: '在聊天区右侧给树留一条带子，正文栏在剩下的宽度里居中。也可以直接拖树左边那条分隔线，最大占对话区域的 80%。0 = 不留，树只用正文旁边本来的空当。' },
			// 左侧会话列表折叠已退役：字段保留只为兼容旧配置 / 宿主 schema，设置页不再显示。
			{ field: 'sidebarFold', kind: 'switch', label: '侧栏按对话折叠', fallback: true, accept: (value) => typeof value === 'boolean', retired: true,
				hint: '已停用。左侧会话列表不再折叠追问分支。' },
			// 外观那八项是**算出来的**：每个角色两项（颜色 + 形状），字段名从 ROLES 查。
			// 以前这八行是手写的，于是同一个字段名在 ROLES / FIELDS / ROWS 里各写一遍，
			// 加第五个角色要改三处还不报错 —— 漏掉哪一处都是"设置里改了没反应"。
			...ROWS.flatMap((row) => [
				{ field: row.color, kind: 'color', label: `${row.label}颜色`, fallback: THEME[row.color], accept: isHex, hint: '' },
				// 收藏那一行的形状多认一个 'star'，见 isFavShape
				{ field: row.shape, kind: 'shape', label: `${row.label}形状`, fallback: THEME[row.shape], accept: row.key === 'favorite' ? isFavShape : isShape, hint: '' },
			]),
		]

		/**
		 * 这一帧该用哪套颜色和形状。
		 *
		 * 规矩只有一条：**没被用户亲手改过的，用出厂默认；改过的就钉死。**
		 * 用户自己挑的那个色不会被悄悄改掉 —— 不换算、不按主题调、一个像素不动。
		 * （卡片上按「重置」清掉 user 标记，那一项就退回默认。）
		 *
		 * ⚠️ 默认色**不再分明暗**（见 `paletteOf`），所以这里也不再需要知道明暗。
		 *
		 * @param values - 设置里存的值
		 * @param user - 哪些字段是用户亲手改过的（宿主快照里的 `user`）
		 * @returns 四个角色的颜色与形状
		 */
		function themeFrom(values, user) {
			const base = paletteOf()
			const theme = Object.assign({}, base)
			for (const spec of FIELDS) {
				if (spec.kind !== 'color' && spec.kind !== 'shape') continue
				const touched = (user || {})[spec.field] === true
				if (touched && spec.accept((values || {})[spec.field])) theme[spec.field] = values[spec.field]
			}
			return theme
		}

		/**
		 * 半径的唯一来源。host 注册了 namespace 就跟着设置走，没有就用默认值。
		 * 快照形状和宿主的 ObservableSnapshot 一样，好直接喂给 useObservable。
		 *
		 * ⚠️ 别在 `writable === false` 时把 `set` 删掉：第一帧几乎必然是
		 *    `status:'loading'` + `writable:false`，删了就再也加不回来，滑杆永远是灰的。
		 *    可写与否交给快照逐帧说了算，别做成一次性的。
		 *
		 * 两代宿主给的是**同一个形状**的东西（`getSnapshot / subscribe / set / unset`，
		 * 快照里 `value / user / writable / status / mode`），只是拿法不同：
		 *   · 0.1.5：`settingsScope.bind({namespace})`
		 *   · 0.2（桌面版起）：`configForms.get(entryId)`，entryId 就是 SETTINGS_NS
		 * 两条 `ctx.inject` 都挂上，宿主有哪个服务哪条就跑；先到的算数。
		 * @param ctx - 浏览器根 context
		 */
		function settingsStore(ctx) {
			let scope
			const blank = () => {
				const values = {}
				const user = {}
				for (const spec of FIELDS) {
					values[spec.field] = spec.fallback
					user[spec.field] = false
				}
				return { values, user, writable: false, status: undefined, mode: undefined }
			}
			let state = blank()
			const listeners = new Set()
			const need = () => (scope === undefined ? Promise.reject(new Error('设置服务还没就绪')) : undefined)
			const store = {
				getSnapshot: () => state,
				subscribe: (fn) => {
					listeners.add(fn)
					return () => listeners.delete(fn)
				},
				set: (field, next) => need() || scope.set(field, next),
				reset: (field) => need() || scope.unset(field),
			}
			const same = (a, b) =>
				a.writable === b.writable && a.status === b.status && a.mode === b.mode &&
				FIELDS.every((spec) => a.values[spec.field] === b.values[spec.field] && a.user[spec.field] === b.user[spec.field])
			/**
			 * 接上一个宿主给的 scope，从此快照跟着它走。
			 * @param scoped - 带 effect 的 context
			 * @param found - 宿主的 scope（两代形状一样）
			 */
			const attach = (scoped, found) => {
				if (scope !== undefined || found === undefined || found === null) return
				scope = found
				const pull = () => {
					const snapshot = scope.getSnapshot() || {}
					const from = snapshot.value !== null && typeof snapshot.value === 'object' ? snapshot.value : {}
					const raw = snapshot.user !== null && typeof snapshot.user === 'object' ? snapshot.user : {}
					// 继承层（0.2 的 `base`：默认值那一层，宿主每次都现算，不会过期）。
					// 用户层里没有的字段先看它再看 `value`：重置一项之后 `value` 可能还停在重启前的旧值。
					const under = snapshot.base !== null && typeof snapshot.base === 'object' ? snapshot.base : {}
					const next = blank()
					next.writable = snapshot.writable === true
					next.status = snapshot.status
					next.mode = snapshot.mode
					for (const spec of FIELDS) {
						// ⚠️ 用户层（`user`）压在生效值（`value`）上面，不能只读 `value`。
						//    0.2 的宿主写完设置只刷新用户层：`value` 是从插件 fiber 的 config 投影的，
						//    而 volatile 改动不重挂插件、fiber 的 config 也不重算（我们的 schema 没有
						//    volatile 引用可供它原地更新），于是 `value` 要到下次重启才追上 ——
						//    John 报的"设置里调了没反应"就是它：卡片标着"已修改"，树却纹丝不动。
						//    用户亲手写的值本来就该赢过任何一层，所以先看它；`accept` 照样把关。
						if (spec.accept(raw[spec.field])) next.values[spec.field] = raw[spec.field]
						else if (spec.accept(under[spec.field])) next.values[spec.field] = under[spec.field]
						else if (spec.accept(from[spec.field])) next.values[spec.field] = from[spec.field]
						next.user[spec.field] = spec.field in raw
					}
					if (same(next, state)) return
					state = next
					for (const fn of listeners) fn()
				}
				pull()
				// 订阅要挂在 fiber 的 effect 上 —— ctx.inject 的回调返回值不当 disposer 用
				scoped.effect(() => scope.subscribe(pull), 'dsh-chat-tree: 设置订阅')
			}
			try {
				ctx.inject(['settingsScope'], (scoped) => attach(scoped, scoped.settingsScope.bind({ namespace: SETTINGS_NS })))
				ctx.inject(['configForms'], (scoped) => attach(scoped, scoped.configForms.get(SETTINGS_NS)))
			} catch (error) {
				warn('设置服务不可用，按默认值画', error)
			}
			return store
		}

		// ===== ui-detail.js ============================================

		/**
		 * 悬停详情卡，以及挂在它上面的「合并」清单。
		 *
		 * 卡片有**两档**：
		 *   · 收起（鼠标停在点上就是这档）—— 一行：信息 + ＋ + ☆，**就这两个动作**。
		 *   · 展开（在卡片上双击）—— 第一行左边多出改树形那三颗（⇤ / ⇥ / ⊕），最右多出红色的删除（✕），
		 *     底下多出名字框和收藏图标那排。
		 *
		 * ⚠️ 全部动作按钮都在**第一行**，包括只有展开才露面的那三颗。
		 *    它们本来整个收在展开档的第二行，跟名字框挤在一起 —— 那是"改结构"和"改标注"
		 *    两回事摞成一摞。现在按钮归第一行、输入归下面，两档之间只有"多不多三颗"的差别。
		 *
		 * ⚠️ 卡片里**不写操作说明**（"双击收起""单击改名""名字改过了"这类）。
		 *    双击、单击、框变蓝都是一眼就懂的事，写出来只是占地方。
		 */

		/**
		 * 草稿和现名比，算不算"改过了"。
		 *
		 * `draft === null` = 还没动过文本框。**这和"改成空串"是两回事**：
		 * 空串的意思是"把名字清掉，回到默认"，那是一次真实的修改。
		 * @param draft - 文本框里的草稿；null 表示没动过
		 * @param text - 现在显示的名字
		 * @returns 是否改过
		 */
		function isDirty(draft, text) {
			return draft !== null && draft !== undefined && draft.trim() !== String(text === undefined ? '' : text).trim()
		}

		/**
		 * 这个键盘事件是不是**中文输入法正在拼字**的那一下。
		 *
		 * ⚠️ 这就是 John 报的"双击改名时，中文输入法打两个字卡片就自己关了"：
		 *    微软拼音选词是按**空格或回车**确认的，而那一下会先派发一个
		 *    `keydown{key:'Enter'}`（`isComposing: true`）—— 老写法看见 Enter 就
		 *    "确认改名并收起卡片"，于是你才打了两个拼音字母，卡片没了。
		 *    Esc 同理：它在输入法里是"取消候选词"，不是"放弃改名"。
		 *
		 * 两条判据都要：`isComposing` 是标准写法，但 Safari 和几个国产输入法只给
		 * composition 事件不给这个标志，所以再用 compositionstart/end 自己兜一层。
		 * @param event - react 的键盘事件
		 * @param composing - 我们自己用 composition 事件记的状态
		 * @returns 是不是拼字中途
		 */
		function isComposingKey(event, composing) {
			if (composing === true) return true
			const native = event === undefined || event === null ? undefined : event.nativeEvent
			if (native !== undefined && native !== null && native.isComposing === true) return true
			return event !== undefined && event !== null && event.isComposing === true
		}

		/**
		 * 焦点从我们的输入框上掉了，该不该抢回来。
		 *
		 * 【症状】在卡片里打字，打到一半字就跑进聊天框了；按 Ctrl+A 想全选节点描述，
		 * 结果全选的是聊天区。两个都是同一件事：**焦点被别人悄悄拿走了**。
		 * 宿主那边会在某些时刻重挂组件 / 让 Lexical 编辑器取回焦点，我们拦不住它。
		 *
		 * 拦不住就抢回来 —— 但**只抢"没有理由"的那一次**：
		 *   · 用户自己点了别处（最近 `LEAVE_MS` 毫秒内有过 pointerdown）→ 他真的想走，不抢
		 *   · 用户按了 Tab / Esc / 回车 → 他真的想走，不抢
		 *   · 焦点落在卡片里的别的东西上 → 本来就是自己人，不抢
		 *   · 以上都不是，也就是**谁都没动，焦点自己没的** → 抢回来
		 *
		 * ⚠️ 少一条"用户自己点了别处"就会变成焦点陷阱：点哪儿都跳回这个框，
		 *    连关卡片都做不到。这条是整个机制能不能上线的分界线。
		 * @param inside - 焦点现在落在卡片里面吗
		 * @param byUser - 这次失焦有用户动作能解释吗（点了别处 / 按了 Tab-Esc-回车）
		 * @param wanted - 这个框此刻还想要焦点吗（组件还在、还没提交）
		 * @returns 是否抢回来
		 */
		function shouldRefocus(inside, byUser, wanted) {
			return wanted === true && byUser !== true && inside !== true
		}

		/** 用户动作之后多久之内的失焦都算"他自己要走的"。 */
		const LEAVE_MS = 350

		/**
		 * 一串字裁到最多 `GLYPH_MAX` 个**码点**。
		 *
		 * ⚠️ 按码点数不按 `.length`：`'🙂'` 的 `.length` 是 2，按它算的话一个 emoji
		 *    就吃掉两格配额。展开成数组才是"用户眼里的几个字"。
		 *
		 * ⚠️ 这条**只能在拼字落地之后调**。中文输入法打字时框里躺的是一串拼音
		 *    （"zhongguo" 八个字符才换来两个汉字），中途裁一刀就再也打不出字了 ——
		 *    调用方必须先看 `compositionstart/end`，见 FavIconRow。
		 * @param text - 框里的字
		 * @returns 裁过的字；最多 GLYPH_MAX 个码点
		 */
		function clampGlyph(text) {
			return [...String(text === undefined || text === null ? '' : text)].slice(0, GLYPH_STORE_MAX).join('')
		}

		/**
		 * 这张卡现在该不该按住不放（不许关、不许换点）。
		 *
		 * ⚠️ 判据是「框里有光标 **或** 名字改过了」，**不能只看后者**。只看"改过了"的话，
		 *    从点进框到敲出第一个不一样的字之间是一段没上锁的真空期：鼠标稍微飘出卡片，
		 *    `onMouseLeave` 就把整张卡关了，输入框跟着卸载 —— 焦点掉回宿主那个 Lexical
		 *    编辑器，**后面敲的字全进了聊天框**（John 报的就是这条）。
		 *    删回原样时 `dirty` 会翻回 false，可光标还在框里，那一下同理也得按住。
		 *
		 * 抽成纯函数是为了能测：藏在组件里的话，改回"只看 dirty"一条断言都不会响，
		 * 而症状要人肉边敲边把鼠标挪出去才复现得出来。
		 * @param dirty - 名字改过了还没定夺
		 * @param typing - 名字框里有光标
		 * @returns 是否按住
		 */
		function keepsCard(dirty, typing) {
			return dirty === true || typing === true
		}

		/** 详情卡最外层那个 div 身上的记号。焦点守卫靠它判断"焦点还在不在卡片里"。 */
		const CARD_MARK = 'data-dsh-chat-tree-card'

		/**
		 * 「删除」那颗和确认行里那个「删除」字的颜色。宿主的 CSS 变量里没找到一个稳定的"危险色"，
		 * 所以写死 —— 这个红在深底和白底上都压得住（和 FAV_COLORS 里那个是同一个）。
		 */
		const DANGER = '#f85149'

		/** 删除按钮的 title。写明是归档、可恢复：归档是宿主的"软删"，不说清楚用户会以为是硬删。 */
		const DELETE_TITLE = '删除这条支线：归档它和底下的全部分支（可在宿主的归档列表里恢复）'

		/**
		 * 确认行上问的那句话。抽成纯函数好测：N 条会话、M 轮、有没有在跑的，三样都得对。
		 * @param plan - `deletePlan` 的结果（能删的那种）
		 * @returns 一句话
		 */
		function deleteAsk(plan) {
			const n = plan && Array.isArray(plan.sessions) ? plan.sessions.length : 0
			const turns = plan && Number.isFinite(plan.turns) ? plan.turns : 0
			return `归档这 ${n} 条会话（${turns} 轮）？${plan && plan.running === true ? '其中有正在运行的，会停掉正在跑的回答。' : ''}删掉的进宿主的归档列表，可以恢复。`
		}

		/**
		 * 六位色值输入框。取色盘旁边那个能直接打 `#FFD43B` 的小框。
		 *
		 * 为什么要它：`<input type="color">` 只给取色盘和三个十进制数字，
		 * 而人手里的颜色几乎都是从别处复制来的六位十六进制 —— 没有这个框就只能
		 * 把色值拆成 R/G/B 三个十进制自己换算一遍。
		 *
		 * 两条规矩：
		 *   · **边打边生效，但只在认得出来的时候。** 打到 `#ff` 时什么都不做，
		 *     不去猜他要的是 `#ffffff` 还是 `#ff0000`。
		 *   · **离开焦点就把草稿丢掉**，显示回真实值。否则框里会永远留着一串
		 *     没生效的半截字符，而树上是另一个颜色 —— 又一个"看到的和画的不一样"。
		 *
		 * ⚠️ 键盘事件必须逐个 stopPropagation：这个框浮在宿主的聊天界面上，
		 *    不拦住的话敲的字会漏进聊天输入框（和 NameField 同一个坑）。
		 */
		function HexField(props) {
			const [draft, setDraft] = react.useState(null)
			const real = String(props.value === undefined || props.value === null ? '' : props.value).toUpperCase()
			const shown = draft === null ? real : draft
			const good = hexOf(shown) !== undefined
			return h('input', {
				type: 'text', value: shown, spellCheck: false, maxLength: 7,
				placeholder: '#RRGGBB',
				title: '直接填六位色值，比如 #FFD43B（# 可省、大小写不论）',
				disabled: props.disabled === true,
				style: {
					width: '84px', flex: '0 0 auto', boxSizing: 'border-box',
					padding: '0 6px', height: `${props.size || 22}px`,
					background: C.input, color: good ? C.text : C.muted,
					border: `1px solid ${good && draft !== null ? C.accent : C.line}`,
					borderRadius: '6px', outline: 'none',
					font: '11.5px/1 ui-monospace,SFMono-Regular,Consolas,monospace',
					fontVariantNumeric: 'tabular-nums',
					cursor: props.disabled === true ? 'not-allowed' : 'text',
					opacity: props.disabled === true ? 0.45 : 1,
				},
				onChange: (event) => {
					const next = event.target.value
					setDraft(next)
					const ok = hexOf(next)
					if (ok !== undefined && typeof props.onPick === 'function') props.onPick(ok)
				},
				// 走开就把没打完的草稿丢掉，显示回真实值
				onBlur: () => setDraft(null),
				onClick: (event) => event.stopPropagation(),
				onDoubleClick: (event) => event.stopPropagation(),
				onKeyDown: (event) => {
					event.stopPropagation()
					if (event.key === 'Enter' || event.key === 'Escape') {
						setDraft(null)
						event.currentTarget.blur()
					}
				},
				onKeyUp: (event) => event.stopPropagation(),
				onKeyPress: (event) => event.stopPropagation(),
			})
		}

		/**
		 * 焦点守卫：把 `shouldRefocus` 那条规矩挂到一个真的输入框上。
		 *
		 * 返回一组直接摊进 `h('input', {...})` 的属性 + 一个 `leave()`（自己主动要走时先喊一声）。
		 *
		 * ⚠️ 抢回焦点必须排到**下一帧**。`blur` 事件派发的当口 `document.activeElement`
		 *    还没落定，当场 `focus()` 会被紧跟着的那一手再抢走一次，两边来回弹。
		 * @param wanted - 这个框此刻还想要焦点吗
		 * @returns `{props, leave}`
		 */
		function useFocusGuard(wanted) {
			const box = react.useRef(null)
			// 最近一次"用户自己要走"的时刻。pointerdown 记在 document 上（捕获阶段），
			// 因为点的很可能是卡片外面的东西，冒泡到不了我们这儿。
			const left = react.useRef(0)
			const alive = react.useRef(false)
			alive.current = wanted === true
			react.useEffect(() => {
				if (typeof document === 'undefined') return undefined
				const mark = () => { left.current = Date.now() }
				document.addEventListener('pointerdown', mark, true)
				document.addEventListener('wheel', mark, true)
				return () => {
					document.removeEventListener('pointerdown', mark, true)
					document.removeEventListener('wheel', mark, true)
				}
			}, [])
			const leave = react.useCallback(() => { left.current = Date.now() }, [])
			return {
				leave,
				props: {
					ref: (node) => { box.current = node },
					onBlur: () => {
						const el = box.current
						if (el === null || el === undefined) return
						const byUser = Date.now() - left.current < LEAVE_MS
						setTimeout(() => {
							if (!alive.current) return
							const now = typeof document === 'undefined' ? null : document.activeElement
							const card = typeof el.closest === 'function' ? el.closest(`[${CARD_MARK}]`) : null
							const inside = card !== null && card !== undefined && now !== null && card.contains(now)
							if (!shouldRefocus(inside, byUser, alive.current)) return
							// ⚠️ preventScroll：不加的话，抢回焦点会把聊天区滚到导轨那一行去
							if (typeof el.focus === 'function') el.focus({ preventScroll: true })
						}, 0)
					},
				},
			}
		}

		/**
		 * 展开档里那个名字框。单击即可改，**不自动聚焦** ——
		 * 双击展开卡片时就把光标抢走的话，想按 ＋ 还得先点一下别处。
		 *
		 * ⚠️ 这个框**必须把自己的聚焦状态报上去**（`onHold` / `onDrop`）。
		 *    卡片原来只在"名字改过了"时才锁住，于是从点进框到敲出第一个不一样的字之间
		 *    有一段真空期：鼠标稍微飘出卡片，`onMouseLeave` 就把整张卡关了，
		 *    输入框跟着卸载 —— 焦点掉回宿主那个 Lexical 编辑器，**后面敲的字全进了聊天框**
		 *    （John 报的就是这条）。改成"框里有光标就锁住"，真空期整个没了。
		 */
		function NameField(props) {
			const composing = react.useRef(false)
			const canHover = useHover()
			// 只要这个框现在有光标，就一直想要焦点 —— 被谁抢走都抢回来（见 useFocusGuard）
			const [held, setHeld] = react.useState(false)
			const guard = useFocusGuard(held)
			return h('input', Object.assign({}, guard.props, {
				style: {
					width: '100%', boxSizing: 'border-box',
					background: C.input, color: C.text, border: `1px solid ${C.line}`, borderRadius: '4px',
					// 两行那么高。名字常常比框长，矮框里改字要一路盲敲；
					// 而且框越大，光标在里面时鼠标越不容易蹭出卡片。
					padding: '8px', minHeight: '48px', lineHeight: '18px',
					font: 'inherit', outline: 'none',
					// ⚠️ iOS Safari 的死规矩：聚焦一个**字号小于 16px** 的输入框，它会把整个页面
					//    放大过去。宿主的 viewport meta 不归我们管，改不了 user-scalable，
					//    所以只能把字号顶到 16px —— 这是唯一不靠 meta 的解法。
					//    放大之后页面不会自己缩回来，而导轨是 position:fixed 的，
					//    结果就是"改了个名字，树跑到屏幕外面去了"。
					//    能悬停的机器上不动它，免得桌面上这个框忽然比周围字大一圈。
					fontSize: canHover ? undefined : '16px',
				},
				value: props.value,
				placeholder: props.placeholder,
				spellCheck: false,
				// iOS 的键盘默认会把第一个字母自动大写、还会自作主张改拼写。
				// 这是**节点名**，不是句子，两样都不要。
				autoCapitalize: 'off',
				autoCorrect: 'off',
				onClick: (event) => event.stopPropagation(),
				onDoubleClick: (event) => event.stopPropagation(),
				onFocus: (event) => {
					event.currentTarget.style.borderColor = C.accent
					setHeld(true)
					if (typeof props.onHold === 'function') props.onHold()
				},
				onBlur: (event) => {
					event.currentTarget.style.borderColor = C.line
					guard.props.onBlur(event)
					if (typeof props.onDrop === 'function') props.onDrop()
				},
				onChange: (event) => props.onChange(event.target.value),
				onCompositionStart: () => { composing.current = true },
				onCompositionEnd: () => { composing.current = false },
				// ⚠️ 键盘事件到此为止，**不许冒泡出去**。宿主在上层挂着自己的快捷键
				//    （Ctrl+A 全选、回车发送这类），不拦的话在这个框里敲的每一下都会被它
				//    当成"在聊天界面上按的"—— John 报的"Ctrl+A 把聊天全选了"就是这条。
				onKeyDown: (event) => {
					event.stopPropagation()
					// 拼字中途的 Enter / Esc 是输入法的，不是我们的（见 isComposingKey）
					if (isComposingKey(event, composing.current)) return
					// 这三下是"我自己要走"，别让焦点守卫再把光标抢回来
					if (event.key === 'Enter' || event.key === 'Escape' || event.key === 'Tab') {
						setHeld(false)
						guard.leave()
					}
					if (event.key === 'Enter') { event.preventDefault(); props.onSave() }
					if (event.key === 'Escape') { event.preventDefault(); props.onCancel() }
				},
				onKeyUp: (event) => event.stopPropagation(),
				onKeyPress: (event) => event.stopPropagation(),
			}))
		}

		/**
		 * 收藏颜色的几个预设。第一格是空串 = 恢复默认（那个黄）。
		 *
		 * 挑的是**在深底和白底上都压得住**的六个色相，两两之间在 18px 的小圆点上也分得开；
		 * 再多就不是"一眼认出"而是"逐个辨认"了，那正是这一排最该避免的下场。
		 */
		const FAV_COLORS = ['', '#f85149', '#ffa657', '#56d364', '#58a6ff', '#bc8cff', '#ff7bb0']

		/**
		 * 色板上一格该画成什么样。
		 *
		 * 单独抽出来是为了**能测**（和 `polyProps` / `glyphBoxStyle` 同一个理由）：
		 * 第一格是「恢复默认」，它必须把**默认那个色本身**画出来。以前它是个空心虚线圈
		 * 加个 ×，于是一排七个格子里看不到默认的黄 —— John 报的"颜色选项里竟然没有默认
		 * 收藏的那个黄色"。藏在渲染函数里的话，改回去一条断言都不会响。
		 * @param hex - 这一格的值；空串 = 恢复默认
		 * @param defaultInk - 当前默认的收藏色
		 * @param ownColor - 这个点自己挑过的色；没挑过是 undefined
		 * @returns `{shown, picked, reset}`
		 */
		function favSwatch(hex, defaultInk, ownColor) {
			const reset = hex === ''
			return {
				// 恢复默认那格画默认色；给不出默认色时宁可画成透明，也别画一个骗人的颜色
				shown: reset ? defaultInk || 'none' : hex,
				picked: reset ? ownColor === undefined : ownColor === hex,
				reset,
			}
		}

		/** 收藏选择器里每一格多大、格与格之间留多少。全在一行里挤，所以比设置卡那排小一圈。 */
		const PICK = 24
		const GAP = 5

		/**
		 * 收藏图标能挑哪几种形状。
		 *
		 * ⚠️ **不是 `SHAPES` 全量**。挑剩下这几种的判据是"在 11px 上分得出来"：
		 *    右箭头（chevron）、五边形、六边形在这个尺寸下和圆几乎没差别，
		 *    占着格子却提供不了区分度 —— 而这一排要和颜色挤在同一行里，格子很贵。
		 *    设置卡那边**不删**：那是给节点配形状的，格子宽松，而且删掉会让已经
		 *    存了 hexagon 的设置读出来不合法。
		 */
		const FAV_DROP = RARE_SHAPES

		/** 实际列出来的那几格。`'star'` 排头 —— 它是默认，也是"恢复默认"那一格。 */
		const FAV_SHAPES = ['star', ...SHAPES.map((one) => one.value).filter((one) => !FAV_DROP.includes(one))]

		/**
		 * 收藏图标选择器。挂在展开档里，只有**收藏过的点**才露面。
		 *
		 * 【为什么收藏能换图标，而四个角色的形状只能在设置里改】
		 * 角色形状是"这一类节点长什么样"，全局一份；收藏是**按点**贴的记号 ——
		 * 一屏里收藏了七八个点，全长一个样等于没标。所以它天然是每个点自己的事，
		 * 也就只能在这个点自己的卡片里改。
		 *
		 * ⚠️ **只给形状，不给颜色**。收藏恒为那个黄，颜色一旦可配，"哪个是收藏"
		 *    这件一眼能扫出来的事就当场失效了 —— 那是收藏存在的全部理由。
		 *
		 * 形状词汇和设置卡里那排完全一样（预设 id / `char:<字>` / `img:<id>`），
		 * 所以 emoji 和自己传的图都能当收藏图标用。
		 */
		function FavIconRow(props) {
			const { value, color, onPick, onFail, onColor } = props
			const canHover = useHover()
			const [held, setHeld] = react.useState(false)
			const guard = useFocusGuard(held)
			const now = typeof value === 'string' && value.length > 0 ? value : 'star'
			// 「字」那一格自己拿着草稿。**不能直接把存起来的值当 value 用**：
			// 那样每敲一下都要走「onPick → 写 localStorage → 整条导轨重画 → 值再绕回来」，
			// 而那一圈落在中文输入法的拼字中途，拼一半的候选就被冲掉了 ——
			// John 报的"自定义图标里一输中文就退出"就是这条。
			const [draft, setDraft] = react.useState(null)
			const composing = react.useRef(false)
			const stored = String(now).startsWith(CUSTOM) ? String(now).slice(CUSTOM.length) : ''
			// 落地：裁到上限再存。裁的动作只发生在这里，所以拼音中途永远碰不到它。
			const land = (raw) => {
				const cut = clampGlyph(raw)
				setDraft(cut)
				onPick(cut.trim() === '' ? '' : CUSTOM + cut)
			}
			// ⚠️ 传图那一格必须是 <label>，不能是 <span>：里面藏着的 file input 靠 label
			//    的"点我等于点它"才点得动。所以这里把标签名开成参数。
			const cell = (tag, key, picked, extra, child) =>
				h(tag, Object.assign({
					key,
					style: Object.assign({
						display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
						width: PICK + 'px', height: PICK + 'px', boxSizing: 'border-box', flex: '0 0 auto',
						borderWidth: '1px', borderStyle: 'solid', borderColor: picked ? color : C.line,
						borderRadius: '5px', cursor: 'pointer', overflow: 'hidden',
					}, TAPPABLE),
				}, extra), child)

			// 形状、字、传图、颜色**全在同一个 flex 里**，挤不下就自己换行。
			// 拆成"图标一排、颜色一排"的话，光两个标题就占掉两行 —— 而卡片总共才十几行高。
			return h('div', {
				style: { display: 'flex', alignItems: 'center', gap: GAP + 'px', flexWrap: 'wrap', width: '100%', marginTop: '10px' },
			}, [
				// ⚠️ 预览一律走 `favShape` 解，不走 `shapeSpec`：`'star'` 不在 SHAPES 里，
				//    交给 shapeSpec 会退回圆 —— 那一格就成了"默认是个圆点"，正好说反。
				...FAV_SHAPES.map((want) =>
					cell('span', want, now === want, {
						title: want === 'star' ? '恢复默认（五角星）' : want,
						onClick: (event) => { event.stopPropagation(); onPick(want === 'star' ? '' : want) },
					}, preview(want, color, PICK - 6, false, favShape(want))),
				),
				// 填字：emoji 也行，于是"图标库"实际上是无限的。
				// ⚠️ 它和这一排里所有格子**一样高**。以前特意做成两行高，结果整排被它撑起来、
				//    白占一行 —— 而它最多只放 5 个字，一行绰绰有余。
				//    真正需要两行的是名字框（那儿才写长句子），不是这个。
				h('input', Object.assign({}, guard.props, {
					key: 'char', type: 'text',
					// ⚠️ 这里**不能挂 `maxLength`**。中文输入法是先把拼音打进框里再换成汉字的，
					//    "zhongguo" 八个字符才换来两个字 —— 挂上 5 的上限，拼音打到第六个字母
					//    就被截断，汉字根本拼不出来。上限改成在拼字**落地之后**裁（见 land）。
					value: draft === null ? stored : draft,
					placeholder: '字', title: '填字当图标，emoji 也行，多少个都收 —— 画不下的会截断加省略号，全文在这个框里',
					spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
					style: {
						width: '40px', height: PICK + 'px', boxSizing: 'border-box', flex: '0 0 auto',
						background: C.input, color: C.text, textAlign: 'center',
						borderWidth: '1px', borderStyle: 'solid',
						borderColor: String(now).startsWith(CUSTOM) ? color : C.line,
						borderRadius: '5px', outline: 'none', font: 'inherit', padding: 0,
						// 和 NameField 同一条 iOS 规矩：小于 16px 的输入框一聚焦就把整页放大
						fontSize: canHover ? '11px' : '16px',
					},
					onClick: (event) => event.stopPropagation(),
					onDoubleClick: (event) => event.stopPropagation(),
					// 和名字框同一条规矩：框里有光标就把整张卡按住，不然鼠标一飘出去卡片就关了，
					// 焦点掉回宿主的输入框，接着敲的字全进聊天框（见 keepsCard / useFocusGuard）。
					onFocus: () => {
						setHeld(true)
						if (typeof props.onHold === 'function') props.onHold()
					},
					onBlur: (event) => {
						composing.current = false
						setDraft(null) // 交还给存起来的值，省得草稿和真值各说各话
						guard.props.onBlur(event)
						if (typeof props.onDrop === 'function') props.onDrop()
					},
					// 键盘到此为止，理由和名字框那条一模一样（宿主的 Ctrl+A / 回车会抢走）
					onKeyDown: (event) => {
						event.stopPropagation()
						// ⚠️ 拼字中途的按键**一个都不许动**。微软拼音选词按的就是空格或回车，
						//    那一下会先派发一个 `keydown{key:'Enter', isComposing:true}` ——
						//    老写法看见 Enter 就 blur()，浏览器当场把这次合成掐掉、把**拼音原文**
						//    当结果落进框里。于是打完 "ceshiyixia" 还没选词，框里就成了那串英文
						//    （John 报的）。名字框早就有这道闸，这个框当初漏了。
						if (isComposingKey(event, composing.current)) return
						if (event.key === 'Enter' || event.key === 'Escape' || event.key === 'Tab') {
							setHeld(false)
							guard.leave()
							if (typeof event.currentTarget.blur === 'function') event.currentTarget.blur()
						}
					},
					onKeyUp: (event) => event.stopPropagation(),
					onKeyPress: (event) => event.stopPropagation(),
					onCompositionStart: () => { composing.current = true },
					// 拼字落地那一下才裁、才存。Chrome 是 compositionend 在前、Firefox 在后，
					// 两边都覆盖到：这里存一次，下面那个 onChange 看 composing 再存一次。
					onCompositionEnd: (event) => {
						composing.current = false
						land(event.target.value)
					},
					onChange: (event) => {
						const raw = event.target.value
						// 拼音还在框里躺着，长度先不管，也别写进存储
						if (composing.current) return setDraft(raw)
						land(raw)
					},
				})),
				// 传图：和设置卡里那颗同一套 —— 浏览器里先光栅化成 PNG 再交给 host（见 shrink()）
				cell('label', 'img', String(now).startsWith(PICTURE), { title: '传一张图当图标。png / jpg / webp / svg 都行，尺寸不限' }, [
					String(now).startsWith(PICTURE)
						? preview(now, color, PICK - 4, false, favShape(now))
						// ⚠️ 别再放 emoji。这里一度是 🖼，而它在 John 这台 Windows 上渲染成豆腐块
						//    —— 图标格子里摆一个认不出的字符，比什么都不摆更糟。
						//    `+` 是"加一个"的通用写法，任何字体都有。
						: h('span', { key: 'p', style: { fontSize: `${Math.round(PICK * 0.72)}px`, lineHeight: 1, color: C.muted } }, '+'),
					h('input', {
						key: 'f', type: 'file', accept: 'image/*', style: { display: 'none' },
						onChange: (event) => {
							const file = event.target.files && event.target.files[0]
							event.target.value = '' // 同一个文件再传一次也要触发
							if (file === undefined || file === null) return
							// 传图是用户按下去的动作，失败了要说一句（摊在卡片下面那行），
							// 不能悄悄没反应 —— 和 icon-upload.js 里那条注释同一个道理。
							upload(file).then(onPick, (error) => onFail(String((error && error.message) || error)))
						},
					}),
				]),
				// ===== 颜色 =====
				// ⚠️ 这几个色点推翻了原来"收藏恒为那个黄"的硬规矩。当初的理由现在仍然成立 ——
				//    所以**默认还是黄的**，这里改的只是这一个点。真要按点分色（红=待办、
				//    绿=已验证）给得出，但一屏里七八种颜色之后，"哪个是收藏"就得靠形状认了。
				// 不写"收藏颜色"四个字，也不另起一行：圆的是颜色、方的是形状，一眼就分得开。
				...FAV_COLORS.map((hex) => {
					// ⚠️ 第一格是「恢复默认」，但它**必须把默认那个色本身画出来**。
					//    以前它是个空心虚线圈加个 ×，于是一排七个格子里**看不到默认的黄**——
					//    John 报的"颜色选项里竟然没有默认收藏的那个黄色"就是这条。
					//    虚线边继续留着当"这格是恢复默认"的记号，颜色照画。
					const { shown, picked, reset } = favSwatch(hex, props.defaultInk || color, props.ownColor)
					return h('span', {
						key: 'c' + hex,
						title: reset ? `恢复默认颜色（${shown}）` : hex,
						style: Object.assign({
							display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
							width: PICK + 'px', height: PICK + 'px', boxSizing: 'border-box', flex: '0 0 auto',
							background: shown,
							borderWidth: '2px', borderStyle: reset ? 'dashed' : 'solid',
							// 选中的那颗描一圈亮边；没选中的用中性描边，免得每颗都在抢注意力
							borderColor: picked ? C.text : C.line,
							// ⚠️ 颜色一律画成**圆**、形状一律画成**方**。两组挤在同一行里，
							//    不靠外框区分的话，"这一格是选形状还是选颜色"得逐个试。
							borderRadius: '50%', cursor: 'pointer',
						}, TAPPABLE),
						onClick: (event) => { event.stopPropagation(); if (typeof onColor === 'function') onColor(hex) },
					})
				}),
				// 取色盘：预设不够时自己挑。`type=color` 原生就给 `#rrggbb`，正好是我们收的格式。
				h('input', {
					key: 'pick', type: 'color',
					value: typeof props.ownColor === 'string' ? props.ownColor : color,
					title: '自己挑一个颜色',
					style: {
						width: (PICK + 4) + 'px', height: PICK + 'px', boxSizing: 'border-box', flex: '0 0 auto',
						padding: 0, background: 'none', border: '1px solid ' + C.line, borderRadius: '9px', cursor: 'pointer',
					},
					onClick: (event) => event.stopPropagation(),
					onChange: (event) => { if (typeof onColor === 'function') onColor(event.target.value) },
				}),
				// 取色盘旁边再给一个能直接打六位色值的框
				h(HexField, {
					key: 'hex',
					value: typeof props.ownColor === 'string' ? props.ownColor : color,
					size: PICK,
					onPick: (value) => { if (typeof onColor === 'function') onColor(value) },
				}),
			])
		}

		/**
		 * 详情条：鼠标停在某个点上时从旁边平移淡入。
		 *
		 * 向左滑出（导轨贴着聊天区右缘，右边没有空间）。常驻挂载，否则过渡播不出来。
		 * 自带 onMouseEnter 取消关闭计时，不然鼠标还没走到 ＋ 就消失了。
		 */
		/**
		 * 并回 / 丢弃 / 重新打开的错误码 → 一句人话（详情卡里用）。
		 * @param error - Error 或字符串
		 * @returns 文案
		 */
		function checkoutErrorText(error) {
			const code = String((error && error.message) || error || '')
			const map = {
				'merge/main-busy': '主会话在跑，稍后再并回',
				'merge/stale': '界面数据旧了，刷新页面后再试',
				'merge/no-nodes': '请至少选一个可并回的轮次',
				'merge/branch-closed': '分支已关闭，先重新打开',
				'merge/parent-gone': '父会话不存在了',
				'merge/inject-unavailable': '当前环境不支持并回注入',
			}
			if (map[code] !== undefined) return map[code]
			return code !== '' ? `并回失败：${code}` : '并回失败'
		}

		/**
		 * 并回面板：列出这条追问分支里能并回的自有轮次，勾选后并回父会话。
		 *
		 * 只列 `!inherited && !rewound` 的轮次（设计稿 §2.4）。已并回的项不可再选，
		 * 已丢弃的项灰显。没有「立即消化」选项 —— 并回只在下一次起轮时延迟注入。
		 * @param props - `{node, parentTitle, mainBusy, onMerge(turns)}`
		 */
		function BranchMergePanel(props) {
			const node = props.node
			const turns = (node && node.session && Array.isArray(node.session.turns) ? node.session.turns : [])
				.filter((entry) => entry && entry.inherited !== true && entry.rewound !== true)
			const marks = node && node.session && node.session.checkout && node.session.checkout.nodes ? node.session.checkout.nodes : {}
			const [picked, setPicked] = react.useState({})
			const [busy, setBusy] = react.useState(false)
			const [error, setError] = react.useState(null)

			const toggle = (turn) => {
				if (marks[turn] === 'merged' || marks[turn] === 'discarded') return
				setPicked((previous) => {
					const next = Object.assign({}, previous)
					if (next[turn] === true) delete next[turn]
					else next[turn] = true
					return next
				})
			}
			const selected = turns.filter((entry) => picked[entry.turn] === true && marks[entry.turn] !== 'merged' && marks[entry.turn] !== 'discarded').map((entry) => entry.turn)
			const blocked = props.mainBusy === true
			const submit = async () => {
				if (busy || blocked || selected.length === 0) return
				setBusy(true)
				setError(null)
				try {
					await props.onMerge(selected)
					setBusy(false)
					setPicked({})
				} catch (failure) {
					setBusy(false)
					setError(checkoutErrorText(failure))
				}
			}

			return h('div', {
				key: 'branch-merge',
				'data-dsh-chat-tree-merge-panel': '1',
				style: {
					display: 'flex', flexDirection: 'column', gap: '4px', width: '100%', marginTop: '8px',
					paddingTop: '6px', borderTop: `1px dashed ${C.line}`,
				},
			}, [
				h('div', { key: 'target', style: { fontSize: '11px', color: C.text } }, `并回：${props.parentTitle || '父会话'}`),
				h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: '2px', maxHeight: '32vh', overflowY: 'auto' } },
					turns.length === 0
						? h('div', { key: 'none', style: { fontSize: '11px', color: C.muted } }, '没有可并回的轮次')
						: turns.map((entry) => {
							const mark = marks[entry.turn]
							const done = mark === 'merged'
							const dropped = mark === 'discarded'
							const on = picked[entry.turn] === true && !done && !dropped
							const previewRaw = typeof entry.answer === 'string' && entry.answer !== '' ? entry.answer : (entry.prompt || '')
							const preview = previewRaw.length > 22 ? `${previewRaw.slice(0, 22)}…` : previewRaw
							return h('div', {
								key: `turn-${entry.turn}`,
								title: done ? '已并回' : dropped ? '已丢弃' : '勾选这一轮并回',
								style: {
									display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 4px', borderRadius: '4px',
									cursor: done || dropped ? 'not-allowed' : 'pointer', opacity: done || dropped ? 0.5 : 1,
									fontSize: '11.5px',
								},
								onClick: () => toggle(entry.turn),
							}, [
								h('span', { key: 'box', style: { flex: '0 0 auto', color: on ? C.accent : C.muted } }, on ? '☑' : done ? '✔' : '☐'),
								h('span', { key: 'no', style: { flex: '0 0 auto', color: C.muted, fontVariantNumeric: 'tabular-nums' } }, `#${entry.turn}`),
								h('span', { key: 'preview', style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, done ? `已并回 · ${preview}` : dropped ? `已丢弃 · ${preview}` : preview),
							])
						})),
				blocked
					? h('div', { key: 'busy', style: { fontSize: '11px', color: C.muted } }, '主会话在跑，稍后再并回')
					: null,
				error === null ? null : h('div', { key: 'error', style: { fontSize: '11px', color: DANGER } }, error),
				h('div', { key: 'go', style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px' } }, [
					h('span', {
						key: 'submit',
						role: 'button',
						style: Object.assign({
							flex: '0 0 auto', cursor: busy || blocked || selected.length === 0 ? 'not-allowed' : 'pointer',
							fontSize: '11.5px', lineHeight: '20px', padding: '0 9px', borderRadius: '4px',
							border: `1px solid ${busy || blocked || selected.length === 0 ? C.line : C.accent}`,
							color: busy || blocked || selected.length === 0 ? C.muted : C.accent,
							opacity: busy || blocked || selected.length === 0 ? 0.5 : 1,
						}, TAPPABLE),
						onClick: (event) => { if (event && event.stopPropagation) event.stopPropagation(); submit() },
					}, busy ? '并回中…' : `并回所选（${selected.length}）`),
				]),
			])
		}

		function Detail(props) {
			const { node, y, railWidth, labels, hold, release } = props
			// 卡片锚点由 cardAnchor(railWidth) 固定给出（树右缘 + CARD_GAP，不随面板移动），不再锚在节点圆点上。
			// 没人悬停时退回老位置，免得淡出那一下横向滑一段。
			const anchor = Number.isFinite(props.anchor) ? props.anchor : railWidth + 4
			const [expanded, setExpanded] = react.useState(false)
			const [draft, setDraft] = react.useState(null)
			const [merging, setMerging] = react.useState(false)
			// 并回面板（追问分支）：展开档点「并回主分支」才露面
			const [mergingBranch, setMergingBranch] = react.useState(false)
			// 删除按了第一下、正在等第二下。是"对**这个**节点"的第一下：换节点、收起卡片都要清。
			const [confirming, setConfirming] = react.useState(false)
			// 删除某一轮按了第一下，等第二下
			const [confirmingTurn, setConfirmingTurn] = react.useState(false)
			// 名字框里有没有光标。和 `dirty` 一起决定"这张卡现在不许关、也不许换点"。
			const [typing, setTyping] = react.useState(false)
			// 灰掉的按钮、小牌子上那些理由全写在 `title` 里，而 **title 在触摸设备上
			// 永远不会出现**（手指没有"停在上面"这个状态）。iPad 上看到的就成了一个
			// 按不动、也不说为什么的 ＋ —— 比没有这个按钮更让人发毛。
			// 所以这些地方一律再挂一条 onClick，把同一句话摊在卡片里。
			const [note, setNote] = react.useState(null)
			react.useEffect(() => {
				setExpanded(false)
				setMerging(false)
				setMergingBranch(false)
				setConfirming(false)
				setConfirmingTurn(false)
				setDraft(null)
				setNote(null)
				setTyping(false)
			}, [node])
			// 卡片一收起（双击、点外面、保存），还没按第二下的删除就作废
			react.useEffect(() => {
				if (!expanded) setConfirming(false)
				if (!expanded) setConfirmingTurn(false)
				if (!expanded) setMergingBranch(false)
			}, [expanded])

			const shown = node !== null
			const isEmpty = shown && node.kind === 'empty'
			// 节点 key 只从 node 上拿（树根那个的 key 由 graph.js 用 ROOT_KEY 造），这里不许再手写字面量
			const key = !shown ? '' : node.key
			const fallback = !shown ? '' : isEmpty ? node.session.title || '未命名对话' : node.entry.prompt || `第 ${node.entry.turn} 轮`
			const text = labels[key] || fallback
			const dirty = isDirty(draft, text)
			const starred = shown && (props.favorites || new Set()).has(key)
			// 多智能体分叉只读（不渲染改树形 / 开分支 / 删除 / 并回 / 丢弃）
			const readonly = shown && node.branchKind === 'subagent'
			// checkout / subagent 的树形动作冻结（checkout 仍保留下面的并回 / 丢弃 / 重新打开）
			const structureLocked = shown && isTreeActionBlocked(node)
			// 追问 checkout 分支：账本摘要挂在 session.checkout 上（collect 给的）
			const isCheckout = shown && node.branchKind === 'checkout' && node.session.checkout !== null && typeof node.session.checkout === 'object'
			const checkoutStatus = isCheckout ? node.session.checkout.status : undefined
			const checkoutQuestion = isCheckout && typeof node.session.checkout.question === 'string' ? node.session.checkout.question.replace(/\s+/g, ' ').trim() : ''
			const mergedNodes = isCheckout ? Object.values(node.session.checkout.nodes || {}).filter((value) => value === 'merged').length : 0
			const runBranch = (action) => Promise.resolve().then(action).catch((failure) => setNote(checkoutErrorText(failure)))

			// 正在改名时，**整张卡锁住**：鼠标走开不关、换点不换。
			// 否则手一滑划过别的点，刚敲的名字就没了 —— 而它连个"没保存"的提示都来不及给。
			//
			// 判据见 keepsCard：光标在框里就算，不必等到真改出不一样的字。
			const busy = keepsCard(dirty, typing)
			const onLock = props.onLock
			react.useEffect(() => {
				if (typeof onLock === 'function') onLock(busy)
			}, [busy, onLock])
			react.useEffect(() => () => { if (typeof onLock === 'function') onLock(false) }, [onLock])

			// 展开着时点卡片外面任何地方 → **整张卡消失**（`onDismiss`，Rail 那边清掉悬停）。
			// 一开始做成"收回收起档"，John 试完说点了外面就是不想要这张卡了，收起档还杵在那儿反而碍事。
			// 没给 onDismiss（离线测试、老调用方）就退回收起档。
			// 鼠标设备也没有触摸那条"戳到导轨外面关卡片"（rail.js 的 away）。
			// 捕获阶段挂：点的多半是聊天区，冒泡不到导轨。
			// 改名中（busy）不收 —— 和 onMouseLeave 同一条规矩，否则草稿跟着名字框一起没了。
			// ⚠️ 别和 useFocusGuard 的 pointerdown 合并：那个只记时刻，两件事。
			const self = react.useRef(null)
			const onDismiss = props.onDismiss
			react.useEffect(() => {
				if (!expanded || busy || typeof document === 'undefined') return undefined
				const away = (event) => {
					const el = self.current
					if (el !== null && el !== undefined && el.contains(event.target)) return
					setExpanded(false)
					setMerging(false)
					setNote(null)
					if (typeof onDismiss === 'function') onDismiss()
				}
				document.addEventListener('pointerdown', away, true)
				return () => document.removeEventListener('pointerdown', away, true)
			}, [expanded, busy, onDismiss])

			const commit = (value) => {
				props.onRename(key, value === null || value === undefined ? '' : value.trim())
				setDraft(null)
			}

			const button = (glyph, title, action, color) =>
				h('span', {
					key: glyph, title,
					style: Object.assign({ flex: '0 0 auto', cursor: 'pointer', color: color || C.muted, padding: '0 4px', fontSize: '13px' }, TAPPABLE),
					onClick: (event) => { event.stopPropagation(); action() },
				}, glyph)

			// 按不了的按钮**留在原地**灰掉，鼠标停上去说原因 —— 和合并单子里被拦下的那几行
			// 同一套语言。直接藏起来的话，用户只会觉得"按钮怎么没了"，比看到理由更慌。
			const blocked = (glyph, why) =>
				h('span', {
					key: glyph, title: why,
					style: Object.assign({ flex: '0 0 auto', cursor: 'not-allowed', color: C.muted, opacity: 0.4, padding: '0 4px', fontSize: '13px' }, TAPPABLE),
					// 按不动，但**戳得动** —— 戳一下把理由摊到下面那行。桌面上多这一下无害
					// （title 本来就会出来），触摸设备上这是唯一的知情途径。
					onClick: (event) => { event.stopPropagation(); setNote(why) },
				}, glyph)

			// 保存 / 不保存那两颗。写成字而不是符号：这是**会丢东西**的抉择，
			// 得让人一眼读懂，不能让他去猜 ✓ 和 ✗ 各是什么意思。
			// `accent`：true = 强调色；给一个色值就用那个色（删除那颗是红的）。
			const word = (label, title, action, accent) => {
				const ink = accent === true ? C.accent : typeof accent === 'string' ? accent : C.muted
				return h('span', {
					key: label, title,
					style: Object.assign({
						flex: '0 0 auto', cursor: 'pointer', fontSize: '11.5px', lineHeight: '18px',
						padding: '0 8px', borderRadius: '4px',
						borderWidth: '1px', borderStyle: 'solid', borderColor: accent ? ink : C.line,
						color: ink,
					}, TAPPABLE),
					onClick: (event) => { event.stopPropagation(); action() },
				}, label)
			}

			// 「撤回」「无上下文」这类小牌子共用一套样子
			const tag = (slot, label, why) =>
				h('span', {
					key: slot, title: why,
					style: Object.assign({
						flex: '0 0 auto', color: C.muted, fontSize: '10px', lineHeight: '14px',
						border: `1px solid ${C.line}`, borderRadius: '3px', padding: '0 3px', cursor: 'help',
					}, TAPPABLE),
					// 同上：「撤回」「无上下文」这两块牌子的全部信息量都在 title 里
					onClick: (event) => { event.stopPropagation(); setNote(why) },
				}, label)

			// 摊开的那句理由。再戳一下收起 —— 不然它会一直占着卡片下沿。
			const noteLine = note === null ? null : h('div', {
				key: 'note',
				style: Object.assign({
					width: '100%', marginTop: '5px', color: C.muted, fontSize: '11px', lineHeight: 1.5,
					whiteSpace: 'pre-wrap', cursor: 'pointer',
				}, TAPPABLE),
				onClick: (event) => { event.stopPropagation(); setNote(null) },
			}, note)

			// ===== 第一行：信息 + 动作 =====
			// 顺序是按"多重"排的，从左到右越来越轻：改树形（⇤ ⇥ ⊕）→ 开分支（＋）→ 收藏（☆）。
			//
			// ⚠️ 改树形那三颗**只在展开档露面**，收起档就只有 ＋ 和 ☆。
			//    收起档是鼠标划过导轨时跟着走的那一档，手还在动，按钮又小又挨着 ——
			//    这时候摆出"把这条支线拆出去"这种改结构的动作，迟早点错。
			//    展开是一次明确的双击，相当于"我确实要动这个节点"。
			const head = !shown ? null : h('div', {
				key: 'head',
				style: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%' },
			}, [
				h('span', {
					key: 'n',
					title: isEmpty ? '' : `会话内第 ${node.entry.turn} 轮`,
					style: { flex: '0 0 auto', color: C.muted, fontSize: '11px', fontVariantNumeric: 'tabular-nums' },
				}, isEmpty ? '对话' : `#${node.no}`),
				// 撤回过的那一轮还画在树上（答完了才留），但它已经不在对话里，
				// 不挂个牌子的话点开只会看到一条"怎么滚不过去"的旧提问。
				node.rewound !== true ? null : tag('r', '撤回', '这一轮已被撤回，不在对话里了'),
				// 这条分支开出来的时候没能继承 Claude 那边的上下文。不说一声的话，
				// 它看起来和别的分支一模一样，直到答得驴唇不对马嘴才发现。
				node.session.contextMissing !== true || !isBranchHead(node)
					? null
					: tag('c', '无上下文', '开这条分支时没能继承 Claude 那边的记忆，所以它不记得岔路点之前的对话。\n（多半是开分支那一刻父对话正在运行 —— 读它的记录会打断那一轮。）'),
				readonly ? tag('ro', '只读', '多智能体分叉（只读）') : null,
				!isCheckout ? null : tag('q', `追问 · ${checkoutQuestion.length > 12 ? `${checkoutQuestion.slice(0, 12)}…` : checkoutQuestion || '分支'}`, checkoutQuestion || '追问分支'),
				!isCheckout || checkoutStatus !== 'merged' ? null : tag('mg', `已并回 ${mergedNodes} 个节点`, '已并回主会话，在下一次起轮时注入'),
				!isCheckout || checkoutStatus !== 'discarded' ? null : tag('dc', '已丢弃', '已丢弃，可重新打开'),
				// 展开档里名字搬进了下面那个框，这里就淡下去 —— 同一个名字摆两遍没必要抢眼。
				h('span', {
					key: 't',
					style: {
						flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
						fontWeight: isEmpty ? 600 : 400, opacity: expanded ? 0.45 : 1,
					},
				}, text),
				// 改树形那三颗：只有展开档才露面，但露面时和 ＋ / ☆ 并排在这一行。
				// ⚠️ 有未保存的草稿时一律灰掉：它们每一个都会触发重画，而重画就意味着草稿悄悄没了。
				//    只是光标停在框里、还没改动的话不灰 —— 那会儿没东西可丢，灰掉纯属碍事。
				structureLocked || !expanded || node.cut !== true
					? null
					: dirty
						? blocked('⇤', '先保存或放弃这次改名')
						: button('⇤', '把这条支线接回原来那棵树', () => props.onJoin(node)),
				structureLocked || !expanded || !props.detachable
					? null
					: dirty
						? blocked('⇥', '先保存或放弃这次改名')
						: button('⇥', '把这条支线拆成独立的一棵树', () => props.onDetach(node)),
				// 合并整棵对话。挂在树根那个空节点上：合并是**整棵树对整棵树**的，
				// 不是某个节点对某个节点，挂在中间任何一个节点上都会让人以为"接到这儿"。
				structureLocked || !expanded || !isEmpty || (props.targets || []).length === 0
					? null
					: dirty
						? blocked('⊕', '先保存或放弃这次改名')
						: button(merging ? '×' : '⊕', merging ? '收起' : '把别的对话合并进这棵树', () => setMerging(!merging)),
				structureLocked || branchAction(node) === 'none'
					? null
					: dirty
						? blocked('＋', '先保存或放弃这次改名')
						: forkBlockedWhy(node) !== ''
							? blocked('＋', forkBlockedWhy(node))
							: button('＋', '从这之后新开分支', () => props.onFork(node)),
				dirty
					? blocked(starred ? '★' : '☆', '先保存或放弃这次改名')
					: button(
						starred ? '★' : '☆',
						starred ? '取消收藏' : '收藏这个节点（树上变成黄色五角星）',
						() => props.onFavorite(key, !starred),
						starred ? props.starInk : C.muted,
					),
				// 删除：只在展开档，排最右、红色。能不能删、删哪些由 tree.js 的 deletePlan 定
				// （只有支线头一个节点能删，删的是整条支线 = 归档）。**第一下不删**，摊开下面那行确认，
				// 第二下才叫 onDelete —— 这是全卡片唯一会让东西从树上消失的动作。
				// 宿主没有归档服务（canDelete 为 false）就整颗不画：画一颗永远灰的只会招来"为什么按不了"。
				structureLocked || !expanded || props.canDelete !== true
					? null
					: dirty
						? blocked('✕', '先保存或放弃这次改名')
						: deleteBlockedWhy(node) !== ''
							? blocked('✕', deleteBlockedWhy(node))
							: button('✕', DELETE_TITLE, () => { setConfirmingTurn(false); setConfirming(!confirming) }, DANGER),
			])

			// 收藏图标那一排。**只在收藏过的点上露面** —— 没收藏的话它改的是个看不见的东西。
			// 改名改到一半时也收起来：那会儿只剩"保存 / 不保存"两条出路（见下面那段注释）。
			const favIcons = props.favIcons || {}
			const iconRow = !starred || dirty || !expanded ? null : h(FavIconRow, {
				key: 'favicon',
				value: favIcons[key],
				color: props.starInk || C.muted,
				// 「恢复默认」那一格要画出默认色本身，而 starInk 已经是"这个点自己的色"了
				defaultInk: props.defaultInk,
				ownColor: (props.favColors || {})[key],
				onColor: (want) => props.onFavColor(key, want),
				onHold: () => setTyping(true),
				onDrop: () => setTyping(false),
				onPick: (want) => props.onFavIcon(key, want),
				onFail: (why) => setNote(`图标没换成：${why}`),
			})

			// ===== 展开档：名字框 + 收藏图标 =====
			//
			// ⚠️ 展开档的留白**故意比收起时大一截**。收起的那条是扫一眼就走的，挤是对的；
			//    而双击展开是个明确动作，这时候注意力全在卡片上，还按"别占地方"的尺寸排，
			//    就成了 John 说的"畏手畏脚" —— 输入框、图标格子挤成一堆，反倒更难点中。
			//    浮层一旦被用户主动打开，就该给足操作空间。
			const ROOM = 10
			// 动作按钮不在这儿 —— 它们全在第一行，展开与否都不动。
			const body = !shown || !expanded ? null : [
				h('div', { key: 'name', style: { display: 'flex', width: '100%', marginTop: `${ROOM}px` } },
					h(NameField, {
						value: draft === null ? text : draft,
						placeholder: fallback,
						onChange: setDraft,
						onHold: () => setTyping(true),
						onDrop: () => setTyping(false),
						onSave: () => { commit(draft); setExpanded(false) },
						onCancel: () => setDraft(null),
					}),
				),
				// 改过之后**只剩这两条出路**（别的按钮这会儿全灰着，见第一行那几个 `dirty`）。
				// 不写"名字改过了"：框变蓝、这两颗冒出来，已经把话说完了。
				!dirty ? null : h('div', {
					key: 'acts',
					style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: `${ROOM}px`, width: '100%', marginTop: `${ROOM}px` },
				}, [
					word('不保存', '丢掉这次改名', () => { setDraft(null); setTyping(false); setExpanded(false) }),
					word('保存', '保存这个名字（回车也行）', () => { commit(draft); setTyping(false); setExpanded(false) }, true),
				]),
				iconRow,
				!isCheckout || !expanded || dirty
					? null
					: h('div', {
						key: 'checkout',
						style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: `${ROOM}px`, width: '100%', marginTop: `${ROOM}px` },
					}, checkoutStatus === 'open'
						? [
							word(mergingBranch ? '收起' : '并回主分支', '把选中的追问轮次并回父会话（下一次起轮时注入）', () => setMergingBranch(!mergingBranch), true),
							word('丢弃', '丢弃整条追问分支（不删会话，可重新打开）', () => { runBranch(() => props.onDiscardBranch(node)) }, DANGER),
						]
						: [
							word('重新打开', '重新打开这条分支', () => { runBranch(() => props.onReopenBranch(node)) }, true),
						]),
				!isCheckout || !expanded || !mergingBranch || dirty
					? null
					: h(BranchMergePanel, {
						key: 'branch-merge-panel',
						node,
						parentTitle: props.parentTitle,
						mainBusy: props.mainBusy === true,
						onMerge: (turns) => props.onMergeBranch(node, turns),
					}),
				!expanded || dirty || readonly || props.canDeleteTurn !== true
					? null
					: h('div', {
						key: 'turn-del',
						style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: `${ROOM}px`, width: '100%', marginTop: `${ROOM}px` },
					}, [
						word('删除这一轮', '删掉这一轮：从会话的模型上下文里移除，之后模型不再记得它', () => {
							const plan = deleteTurnPlan(node)
							if (plan.blocked !== undefined) {
								setNote(plan.blocked)
								return
							}
							setConfirming(false)
							setConfirmingTurn(!confirmingTurn)
						}, DANGER),
					]),
			]

			// ===== 删除的确认行 =====
			// 只在"展开 + 按过第一下 + 没有草稿"时露面，摊在卡片最下沿。问的话说清楚三样：
			// 归档几条会话、几轮、有没有在跑的；再说一遍是归档、能恢复。两颗字按钮：取消 / 删除（红）。
			const plan = shown && expanded && confirming && !dirty && props.canDelete === true ? deletePlan(node) : undefined
			const confirmLine = plan === undefined || plan.blocked !== undefined ? null : h('div', {
				key: 'confirm',
				style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: `${ROOM}px`, width: '100%', marginTop: `${ROOM}px` },
			}, [
				h('span', { key: 'ask', style: { flex: '1 1 100%', fontSize: '11.5px', lineHeight: 1.5, color: C.text } }, deleteAsk(plan)),
				word('取消', '不删了', () => setConfirming(false)),
				word('删除', '确认归档这条支线（可在宿主的归档列表里恢复）', () => {
					setConfirming(false)
					setExpanded(false)
					if (typeof props.onDelete === 'function') props.onDelete(node, plan)
				}, DANGER),
			])

			// ===== 删除一轮的确认行 =====
			const turnPlan = shown && expanded && confirmingTurn && !dirty && props.canDeleteTurn === true ? deleteTurnPlan(node) : undefined
			const turnConfirmLine = turnPlan === undefined ? null : h('div', {
				key: 'confirm-turn',
				style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: `${ROOM}px`, width: '100%', marginTop: `${ROOM}px` },
			}, turnPlan.blocked !== undefined
				? [
					h('span', { key: 'ask', style: { flex: '1 1 100%', fontSize: '11.5px', lineHeight: 1.5, color: C.text } }, `这一轮现在删不了：${turnPlan.blocked}`),
					word('知道了', '收起', () => setConfirmingTurn(false)),
				]
				: [
					h('span', { key: 'ask', style: { flex: '1 1 100%', fontSize: '11.5px', lineHeight: 1.5, color: C.text } }, deleteTurnAsk(turnPlan)),
					word('取消', '不删了', () => setConfirmingTurn(false)),
					word('删除', '确认删除这一轮', async () => {
						if (typeof props.onDeleteTurn !== 'function') return
						try {
							await props.onDeleteTurn(node, turnPlan)
							setConfirmingTurn(false)
							setExpanded(false)
						} catch (error) {
							setConfirmingTurn(false)
							setNote(`删除失败：${error?.message || error}`)
						}
					}, DANGER),
				])

			return h(
				'div',
				{
					// 焦点守卫靠这个记号判断"焦点还落在卡片里（点了卡片上别的东西），
					// 还是被外人抢走了"。见 useFocusGuard。
					[CARD_MARK]: '1',
					ref: self,
					style: {
						position: 'absolute', right: `${anchor}px`, top: `${y}px`,
						transform: `translateY(-50%) translateX(${shown ? 0 : 8}px)`,
						opacity: shown ? 1 : 0,
						pointerEvents: shown ? 'auto' : 'none',
						// 展开时加宽加厚（见上面 ROOM 那段）；收起时维持原来的紧凑尺寸
						width: `${expanded ? Z.cardOpen : Z.card}px`, maxWidth: '72vw',
						transition: 'opacity .14s ease, transform .14s ease, width .14s ease, padding .14s ease',
						display: 'flex', flexDirection: 'column', alignItems: 'stretch',
						background: C.card, borderWidth: '1px', borderStyle: 'solid', borderColor: dirty ? C.accent : C.line, borderRadius: '7px',
						boxShadow: '0 6px 20px rgba(0,0,0,.45)', padding: expanded ? '11px 13px' : '6px 8px',
						font: '12.5px/1.45 -apple-system,"Segoe UI","PingFang SC",sans-serif', color: C.text,
						// ⚠️ 这里只能上 NO_ZOOM，不能上整套 TAPPABLE：卡片里有改名输入框，
						//    祖先一旦 user-select:none，iOS 上那个框里的字就选不中、放不了光标。
						//    manipulation 还顺手救了"双击展开"—— 否则那两下被 Safari
						//    当成缩放手势吃掉，dblclick 压根不发，展开档在 iPad 上打不开。
						...NO_ZOOM,
					},
					onMouseEnter: hold,
					// ⚠️ 卡片是**导轨那个 div 的子元素**，而导轨上挂着 hover intent 的 mousemove。
					//    不拦住的话，鼠标在卡片里动一下就会冒泡下去，被当成"你正压着卡片底下那个点"，
					//    restMs 一到目标就换走、卡片跟着挪位置，于是永远点不到它（见 rail.js 的 hold）。
					//    浮层里的指针位置不是导轨的事，这里断掉是本分，不是权宜。
					onMouseMove: (event) => event.stopPropagation(),
					// 锁住的时候连"鼠标走了就关"都不许 —— 草稿还在里面
					onMouseLeave: () => { if (!busy) release() },
					// 双击开合。⚠️ 改过名之后不许用双击收起：那条路不经过保存/不保存，
					//    等于给了第三个出口，而它是个**静默丢弃**。
					onDoubleClick: () => { if (!dirty) setExpanded(!expanded) },
				},
				head,
				noteLine,
				body,
				confirmLine,
				turnConfirmLine,
				!shown || !expanded || !merging || dirty ? null : h(MergeList, {
					key: 'merge',
					targets: props.targets || [],
					onPick: (target) => {
						setMerging(false)
						props.onMerge(target)
					},
				}),
			)
		}

		/**
		 * 「把哪棵树合进来」的清单。
		 *
		 * 为什么不需要问"合到树里的哪个位置"：两棵树的节点互不相同（同一个问题重问一遍，
		 * 答案也不会一样），合完就是两条链并排挂在同一个空根下 —— 只要知道是**哪两棵树**，
		 * 结果就唯一确定了。所以这里只列树，不列节点。
		 *
		 * 列表是我们自己渲染的：宿主的会话列表既没有 `data-session-*`，也没有留给单行的 slot
		 * （只有 sidebar.brand / footer / settings / workspaces 那几个），拖不了它的行。
		 * 好在本 cwd 的全部对话本来就在 `/outlines` 的答复里，自己列就是了。
		 */
		function MergeList(props) {
			const { targets, onPick } = props
			return h(
				'div',
				{
					style: {
						// ⚠️ 这张单子是**卡片的子元素**，包含块就是卡片本身 —— 所以是 `right: 0`
						//    贴着卡片右缘挂在它下面，不是 `railWidth + 4`。后者是卡片自己相对
						//    导轨的偏移，抄到这儿等于把单子又往左甩了一整条导轨那么宽。
						position: 'absolute', right: 0, top: '100%', marginTop: '4px',
						width: '100%', maxHeight: '40vh', overflowY: 'auto',
						// 单子滑到头之后别把滚动传给底下的聊天区（iOS 上那一下是整页橡皮筋回弹，
						// 手一松单子自己弹没了）；WebkitOverflowScrolling 给老 iOS 补惯性滚动。
						overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch',
						background: C.card, border: `1px solid ${C.line}`, borderRadius: '7px',
						boxShadow: '0 6px 20px rgba(0,0,0,.45)', padding: '4px',
						font: '12.5px/1.45 -apple-system,"Segoe UI","PingFang SC",sans-serif', color: C.text,
					},
				},
				targets.map((target) => {
					// 不能合并的那几条**留在单子里**，灰掉并把原因写在右边。
					// 直接不显示的话，用户只会觉得"我那条对话怎么不见了"，反而更慌。
					const stop = target.blocked !== undefined && target.blocked !== ''
					return h('div', {
						key: target.tree,
						title: stop ? target.blocked : target.joined ? '拆回独立的一棵树' : '合并进当前这棵树',
						style: {
							display: 'flex', alignItems: 'center', gap: '6px',
							padding: '4px 6px', borderRadius: '5px',
							cursor: stop ? 'not-allowed' : 'pointer',
							opacity: stop ? 0.45 : 1,
							...TAPPABLE,
						},
						onMouseEnter: (event) => { if (!stop) event.currentTarget.style.background = C.hover },
						onMouseLeave: (event) => { event.currentTarget.style.background = 'transparent' },
						onClick: () => { if (!stop) onPick(target) },
					},
					h('span', { key: 'g', style: { flex: '0 0 auto', color: C.muted, fontSize: '12px' } }, stop ? '⏳' : target.joined ? '⊖' : '⊕'),
					h('span', { key: 't', style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, target.title || '未命名对话'),
					h('span', { key: 'n', style: { flex: '0 0 auto', color: C.muted, fontSize: '11px', fontVariantNumeric: 'tabular-nums' } }, stop ? target.blocked : `${target.turns} 轮`))
				}),
			)
		}

		// ===== ui-settings.js ==========================================

		/**
		 * 设置 → 插件 → 插件配置 里的那张卡。
		 *
		 * 容器归我们自己画：宿主只铺一个 `<ul>` 再按 namespace 派发，所以根元素**必须是 `<li>`**。
		 */

		/**
		 * 宿主设置卡片的设计令牌，照抄 ui-settings-plugins 的 PluginCard / fields。
		 * 值全是 `--dsw-alias-*` 变量而不是写死的色号 —— 换主题时跟着一起变。
		 */
		const S = {
			card: (open, hover) => ({
				listStyle: 'none', borderWidth: '.5px', borderStyle: 'solid',
				borderColor: open || hover ? 'var(--dsw-alias-label-dimmed)' : 'var(--dsw-alias-border-l4)',
				background: open ? 'var(--dsw-alias-bg-layer-2)' : 'var(--dsw-alias-bg-layer-3)',
				borderRadius: '16px', transition: 'border-color .16s, background .16s',
			}),
			header: {
				appearance: 'none', width: '100%', font: 'inherit', color: 'inherit', textAlign: 'left',
				cursor: 'pointer', background: 'none', border: 0, borderRadius: '12px',
				display: 'flex', alignItems: 'center', gap: '12px', padding: '14px 16px',
			},
			headText: { display: 'flex', flexDirection: 'column', flex: 1, gap: '4px', minWidth: 0 },
			name: { color: 'var(--dsw-alias-label-primary)', fontSize: '15px', fontWeight: 600, lineHeight: 1.4 },
			description: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', lineHeight: 1.5 },
			chevron: (open) => ({ flex: 'none', color: 'var(--dsw-alias-label-tertiary)', transition: 'transform .16s', transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }),
			body: { borderTop: '.5px solid var(--dsw-alias-border-l2)', margin: '0 16px', paddingBottom: '8px' },
			field: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '12px 0' },
			fieldHead: { display: 'flex', alignItems: 'center', gap: '8px' },
			label: { flex: 1, minWidth: 0, color: 'var(--dsw-alias-label-primary)', fontSize: '13px', fontWeight: 500, lineHeight: 1.5 },
			value: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px', fontVariantNumeric: 'tabular-nums' },
			tag: { border: '.5px solid var(--dsw-alias-border-l4)', borderRadius: '6px', padding: '0 6px', fontSize: '11px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
			reset: { font: 'inherit', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', background: 'none', border: 'none', padding: 0, fontSize: '12px', lineHeight: 1.5 },
			range: (on) => ({ width: '100%', height: '34px', accentColor: 'var(--dsw-alias-brand-primary)', cursor: on ? 'pointer' : 'default' }),
			// 开关：一条 34×20 的轨道，圆钮左右滑。开着用品牌色，关着用宿主的"压暗"灰。
			toggle: (checked, on) => ({
				flex: 'none', width: '34px', height: '20px', padding: '2px', boxSizing: 'border-box', border: 0, borderRadius: '10px',
				display: 'flex', alignItems: 'center', cursor: on ? 'pointer' : 'default', transition: 'background .16s',
				background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-dimmed)', opacity: on ? 1 : 0.6,
			}),
			knob: (checked) => ({
				display: 'block', width: '16px', height: '16px', borderRadius: '50%', background: '#fff',
				boxShadow: '0 1px 2px rgba(0,0,0,.25)', transition: 'transform .16s', transform: checked ? 'translateX(14px)' : 'translateX(0)',
			}),
			// 显示范围那一排：两种量法各占一半，左右并排。**二选一**要一眼看得出来 ——
			// 选中的那半有亮边框，没选中的那半整体压暗；滑杆两边都能拖，拖谁就选谁。
			two: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' },
			half: (picked) => ({
				display: 'flex', flexDirection: 'column', gap: '2px', padding: '6px 8px 2px', minWidth: 0,
				borderWidth: '.5px', borderStyle: 'solid', borderRadius: '10px',
				borderColor: picked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l4)',
				background: picked ? 'var(--dsw-alias-bg-layer-2)' : 'none',
				opacity: picked ? 1 : 0.62, transition: 'opacity .16s, border-color .16s, background .16s',
			}),
			mode: (on) => ({
				appearance: 'none', font: 'inherit', fontSize: '12px', lineHeight: 1.5, textAlign: 'left',
				display: 'flex', alignItems: 'center', gap: '6px', padding: 0, border: 0, background: 'none',
				color: 'var(--dsw-alias-label-primary)', cursor: on ? 'pointer' : 'default',
			}),
			tick: (picked) => ({
				flex: 'none', width: '10px', height: '10px', borderRadius: '50%', boxSizing: 'border-box',
				borderWidth: picked ? '3px' : '1px', borderStyle: 'solid',
				borderColor: picked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-dimmed)',
			}),
			read: { marginLeft: 'auto', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' },
			pair: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
			swatch: (on) => ({ flex: '0 0 56px', height: '26px', padding: 0, border: 'none', background: 'none', cursor: on ? 'pointer' : 'default' }),
			picks: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
			// 形状按钮：里面画的就是那个形状本身，所以按钮上不写任何字
			chip: (picked, on) => ({
				appearance: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
				width: '28px', height: '28px', padding: 0, cursor: on ? 'pointer' : 'default', overflow: 'hidden',
				borderWidth: '.5px', borderStyle: 'solid',
				borderColor: picked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l4)',
				background: picked ? 'var(--dsw-alias-bg-layer-2)' : 'none',
				borderRadius: '6px',
			}),
			own: (picked, on) => ({
				width: '58px', height: '26px', boxSizing: 'border-box', font: 'inherit', fontSize: '12px',
				textAlign: 'center', color: 'var(--dsw-alias-label-primary)', background: 'none',
				borderWidth: '.5px', borderStyle: 'solid',
				borderColor: picked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l4)',
				borderRadius: '6px', cursor: on ? 'text' : 'default',
			}),
			hint: { color: 'var(--dsw-alias-label-tertiary)', margin: 0, fontSize: '12px', lineHeight: 1.5 },
			note: { color: 'var(--dsw-alias-label-tertiary)', margin: '12px 0 0', fontSize: '12px', lineHeight: 1.5 },
		}

		/** 和宿主同款的 14px 折角箭头（IconChevronDownOutline14）。 */
		function Chevron(props) {
			return h(
				'svg',
				{ width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': true, style: S.chevron(props.open) },
				h('path', { d: 'M3.5 5.5 L7 9 L10.5 5.5', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round' }),
			)
		}

		/**
		 * 设置 → 插件 → 插件配置 里的那张卡。
		 *
		 * 容器归我们自己画 —— 宿主的契约是"带前端的插件自己拥有自己的卡"，它只铺一个
		 * `<ul>` 再按 namespace 派发，所以这里**必须是 `<li>`**，样式也照抄 PluginCard：
		 * 收起时只有标题+说明+箭头，点开才露出控件。
		 *
		 * 0.2 起的宿主没有那个 `<ul>`：这张卡自己占设置导航里的一节（`settings.section`），
		 * 那时 `props.section` 为真 —— 根元素换成 `<div>`（`<li>` 不能没有列表），
		 * 而且一进来就是展开的：整节就这一张卡，还要人再点一下才露控件就多余了。
		 * @param props.store - 半径 store
		 * @param props.section - 是不是独占一节（0.2 的宿主）
		 */
		function SettingsCard(props) {
			const store = props.store || {}
			const state = useObservable(store) || {}
			const section = props.section === true
			const [open, setOpen] = react.useState(section)
			const [hover, setHover] = react.useState(false)
			const [failed, setFailed] = react.useState('')
			const dark = useColorScheme()
			// 只为一件事：iOS 上聚焦小于 16px 的输入框会把整页放大过去（见 NameField 那条注释）。
			const canHover = useHover()

			const on = state.writable === true
			const values = state.values || {}
			const user = state.user || {}
			const write = (run) => {
				setFailed('')
				Promise.resolve()
					.then(run)
					.catch((error) => setFailed(String((error && error.message) || error)))
			}

			// 本地回显。写设置要绕 host 转一圈，拖色板时那一圈跟不上手 ——
			// 读数和预览会一直停在旧值上，看着就是"调完下面没跟着变"。
			// 所以先本地记一份立刻画上，等设置真的回到这个值再撤掉。
			const [draft, setDraft] = react.useState({})
			react.useEffect(() => {
				setDraft((now) => {
					const next = {}
					let dirty = false
					for (const field of Object.keys(now)) {
						if (values[field] === now[field]) dirty = true
						else next[field] = now[field]
					}
					return dirty ? next : now
				})
			}, [values])

			/** 取一项的当前值：优先本地回显，其次设置，存的认不得就用默认。 */
			const valueOf = (field) => {
				if (draft[field] !== undefined) return draft[field]
				const spec = FIELDS.find((one) => one.field === field)
				// 颜色和形状没被亲手改过时，实际画上去的是**方案色**（themeFrom 的规矩），
				// 这里也得显示方案色 —— 否则色板上写着 A、树上画的是 B，还以为坏了
				if (spec.kind === 'color' || spec.kind === 'shape') return themeFrom(values, user)[field]
				return spec.accept(values[field]) ? values[field] : spec.fallback
			}

			/**
			 * 改一项：立刻回显，再写进设置。写失败就把回显撤掉，别让界面撒谎。
			 * @param field - 字段名
			 * @param next - 新值
			 */
			const put = (field, next) => {
				setDraft((now) => Object.assign({}, now, { [field]: next }))
				write(() =>
					Promise.resolve(store.set(field, next)).catch((error) => {
						setDraft((now) => {
							const back = Object.assign({}, now)
							delete back[field]
							return back
						})
						throw error
					}),
				)
			}

			/**
			 * 还原一项：回显也一起清掉。
			 * @param fields - 字段名
			 */
			const clear = (fields) => {
				setDraft((now) => {
					const back = Object.assign({}, now)
					for (const field of fields) delete back[field]
					return back
				})
				write(() => Promise.all(fields.map((field) => store.reset(field))))
			}

			/** 标题那一行：名字 + 读数 + 已修改 / 重置。`fields` 里任意一项被改过就算改过。 */
			const head = (label, text, fields) => {
				const changed = fields.some((field) => user[field] === true)
				return h('div', { key: 'hd', style: S.fieldHead }, [
					h('label', { key: 'l', style: S.label }, label),
					// 空字符串 = 这一项的值已经在控件里看得见了，标题栏不再重复一遍。
					// 颜色行就是这种：右边那个框里写着 #FFD43B，标题栏再写一遍纯属冗余（John 提的）。
					text === '' ? null : h('span', { key: 'v', style: S.value }, text),
					changed ? h('span', { key: 'g', style: S.tag }, '已修改') : null,
					changed
						? h('button', {
								key: 'r', type: 'button', style: S.reset, disabled: !on,
								onClick: () => clear(fields),
							}, '重置')
						: null,
				])
			}

			/**
			 * 显示范围：一个方框里左右两半，左边按层数（默认）右边按步数，**只有一个生效**。
			 *
			 * 两半各记各的档位，来回切不会把对方的值冲掉。没选中那半的滑杆**照样能拖** ——
			 * 禁用掉的话，想改另一种量法就得先点标题再回来拖，白多一步；拖谁就顺手选谁。
			 */
			const visible = () => {
				const now = visibleRange({
					visibleMode: valueOf('visibleMode'),
					visibleDepth: valueOf('visibleDepth'),
					visibleRadius: valueOf('visibleRadius'),
				})
				const fields = ['visibleMode', ...VISIBLE.map((one) => one.field)]
				return h('div', { key: 'visible', style: S.field }, [
					head('显示范围', now.text, fields),
					h('div', { key: 'tw', style: S.two }, VISIBLE.map((one) => {
						const picked = one.mode === now.mode
						const at = Math.max(0, one.steps.indexOf(valueOf(one.field)))
						return h('div', { key: one.mode, style: S.half(picked) }, [
							h('button', {
								key: 'm', type: 'button', disabled: !on, style: S.mode(on),
								onClick: () => put('visibleMode', one.mode),
							}, [
								h('span', { key: 't', style: S.tick(picked) }),
								h('span', { key: 'l' }, one.label),
								h('span', { key: 'v', style: S.read }, one.text(one.steps[at])),
							]),
							h('input', {
								key: 'i', type: 'range', min: 0, max: one.steps.length - 1, step: 1, value: at,
								disabled: !on, style: S.range(on),
								onChange: (event) => {
									put(one.field, one.steps[Number(event.target.value)])
									if (!picked) put('visibleMode', one.mode)
								},
							}),
						])
					})),
					h('p', { key: 'p', style: S.hint }, now.spec.hint),
				])
			}

			/** 剩下的滑杆项（节点大小、占位宽度），仍然一项一行。 */
			const row = (spec) => {
				const now = valueOf(spec.field)
				// 拖分隔线存的是任意像素，不一定是 20 的整数倍；滑杆停到最近的一档，
				// 读数仍显示真实值（否则 indexOf=-1 会把滑杆和读数都错显示成第 0 档）。
				const at = spec.steps.reduce((best, step, index) => (Math.abs(step - now) < Math.abs(spec.steps[best] - now) ? index : best), 0)
				return h('div', { key: spec.field, style: S.field }, [
					head(spec.label, spec.text(now), [spec.field]),
					h('input', {
						key: 'i', type: 'range', min: 0, max: spec.steps.length - 1, step: 1, value: at,
						disabled: !on, style: S.range(on),
						onChange: (event) => put(spec.field, spec.steps[Number(event.target.value)]),
					}),
					spec.hint === '' ? null : h('p', { key: 'p', style: S.hint }, spec.hint),
				])
			}

			/** 开关项：标题一行，开关就在这一行右边（没有读数，开关本身就是读数）。 */
			const flag = (spec) => {
				const now = valueOf(spec.field) === true
				const changed = user[spec.field] === true
				return h('div', { key: spec.field, style: S.field }, [
					h('div', { key: 'hd', style: S.fieldHead }, [
						h('label', { key: 'l', style: S.label }, spec.label),
						changed ? h('span', { key: 'g', style: S.tag }, '已修改') : null,
						changed
							? h('button', { key: 'r', type: 'button', style: S.reset, disabled: !on, onClick: () => clear([spec.field]) }, '重置')
							: null,
						h('button', {
							key: 's', type: 'button', role: 'switch', 'aria-checked': now, 'aria-label': spec.label,
							disabled: !on, style: S.toggle(now, on),
							onClick: () => put(spec.field, !now),
						}, h('span', { style: S.knob(now) })),
					]),
					spec.hint === '' ? null : h('p', { key: 'p', style: S.hint }, spec.hint),
				])
			}

			/**
			 * 形状选择器：按钮里**画出形状本身**，不写"圆形""菱形"这种字，
			 * 而且跟着这一行选的颜色走 —— 按钮上看到的就是节点将来的样子。
			 * 预设后面跟两格自定义：传图片，或者填一个字符。
			 */
			// 「填字」那个框自己拿草稿 + 认拼字，理由见下面那段 ⚠️
			// ⚠️ 名字别和上面那个色值回显用的 `draft` 撞 —— 两件事，两份状态。
			const [glyph, setGlyph] = react.useState(null)
			const composing = react.useRef(false)
			/** 拼字落地：按码点裁到上限再写进设置。空了就清掉这一项，回到默认。 */
			const land = (field, raw) => {
				const cut = [...String(raw)].slice(0, GLYPH_STORE_MAX).join('').trim()
				setGlyph(cut)
				if (cut === '') clear([field])
				else put(field, CUSTOM + cut)
			}

			const shapes = (field, now, color, dashed, extra) =>
				h('div', { key: 'sp', style: S.picks }, [
					// 额外那几格：目前只有收藏那一行的五角星。它**故意不在 SHAPES 里**
					// （进了就会出现在四个角色的选择器里，"哪个是收藏"当场失效），
					// 所以预览得走 favShape 解，不然画出来是个圆。
					...(extra || []).map((one) =>
						h('button', {
							key: one, type: 'button', disabled: !on, title: one,
							style: S.chip(now === one, on),
							onClick: () => put(field, one),
						}, preview(one, color, 13, dashed, favShape(one))),
					),
					...PICK_SHAPES.map((one) =>
						h('button', {
							key: one.value, type: 'button', disabled: !on, title: one.value,
							style: S.chip(now === one.value, on),
							onClick: () => put(field, one.value),
						}, preview(one.value, color, 13, dashed)),
					),
					// 传图：选完立刻在浏览器里缩成 ICON_EDGE 见方的 PNG 再上传，见 shrink()
					h('label', {
						key: 'img',
						title: `传一张图当节点。png / jpg / webp / svg 都行，会等比缩到 ${ICON_EDGE}×${ICON_EDGE}`,
						style: S.chip(String(now).startsWith(PICTURE), on),
					}, [
						String(now).startsWith(PICTURE)
							? preview(now, color, 15, dashed)
							// ⚠️ 别放 emoji —— 这里一度是 🖼，在 John 那台 Windows 上是个豆腐块。
							//    详情卡里那颗同理，两处要一起改。
							: h('span', { key: 'p', style: { fontSize: '13px', lineHeight: 1, color: 'var(--dsw-alias-label-secondary)' } }, '+'),
						h('input', {
							key: 'f', type: 'file', accept: 'image/*', disabled: !on,
							style: { display: 'none' },
							onChange: (event) => {
								const file = event.target.files && event.target.files[0]
								event.target.value = '' // 同一个文件再传一次也要触发
								if (file === undefined || file === null) return
								write(() => upload(file).then((value) => put(field, value)))
							},
						}),
					]),
					// 填字：emoji 也行。
					// ⚠️ 这个框和详情卡里那个「字」框是**同一套规矩**，别只改一边：
					//    · 不挂 maxLength —— 中文是先把拼音打进框里再换成汉字的，
					//      "zhongguo" 八个字符才换来两个字，挂上限就永远拼不出来
					//    · 拼字期间只改草稿，一个字节都不写设置（写一次就整棵树重画，
					//      那一圈落在拼字中途会把候选冲掉 —— John 在详情卡那个框里报过）
					//    · 上限在**落地之后**按码点裁，见 clampGlyph
					h('input', {
						key: 'own', type: 'text', disabled: !on,
						value: glyph === null ? (String(now).startsWith(CUSTOM) ? String(now).slice(CUSTOM.length) : '') : glyph,
						placeholder: '填字', title: '填字当节点，emoji 也行；画不下会截断。',
						autoCapitalize: 'off', autoCorrect: 'off',
						style: Object.assign({}, S.own(String(now).startsWith(CUSTOM), on), canHover ? {} : { fontSize: '16px' }),
						onCompositionStart: () => { composing.current = true },
						onCompositionEnd: (event) => {
							composing.current = false
							land(field, event.target.value)
						},
						onBlur: () => { composing.current = false; setGlyph(null) },
						onChange: (event) => {
							if (composing.current) return setGlyph(event.target.value)
							land(field, event.target.value)
						},
					}),
				])

			/** 一个角色一行：左边颜色，右边形状。 */
			const pair = (spot) => {
				const color = valueOf(spot.color)
				return h('div', { key: spot.key, style: S.field }, [
					head(spot.label, '', [spot.color, spot.shape]),
					h('div', { key: 'bd', style: S.pair }, [
						h('input', {
							key: 'c', type: 'color', value: color, disabled: !on, style: S.swatch(on),
							onChange: (event) => put(spot.color, event.target.value),
						}),
						// 取色盘只给三个十进制数字，而人手里的色值都是六位十六进制
						h(HexField, { key: 'hex', value: color, disabled: !on, onPick: (value) => put(spot.color, value) }),
						shapes(spot.shape, valueOf(spot.shape), color, spot.dashed === true, spot.extra),
					]),
					h('p', { key: 'p', style: S.hint }, spot.hint),
				])
			}

			return h(section ? 'div' : 'li', {
				style: S.card(open, hover),
				onMouseEnter: () => setHover(true),
				onMouseLeave: () => setHover(false),
			}, [
				h('button', { key: 'h', type: 'button', style: S.header, 'aria-expanded': open, onClick: () => setOpen(!open) }, [
					h('span', { key: 't', style: S.headText }, [
						h('span', { key: 'n', style: S.name }, '对话树'),
						h('span', { key: 'd', style: S.description }, '聊天区旁边那棵分支树的显示范围、大小与配色'),
					]),
					h(Chevron, { key: 'c', open }),
				]),
				open
					? h('div', { key: 'b', style: S.body }, [
							visible(),
							...FIELDS.filter((spec) => spec.kind === 'range' && spec.group !== 'visible').map(row),
							...FIELDS.filter((spec) => spec.kind === 'switch' && spec.retired !== true).map(flag),
							...ROWS.map(pair),
							failed === '' ? null : h('p', { key: 'e', style: S.note, role: 'status' }, `保存失败：${failed}`),
							on ? null : h('p', { key: 'w', style: S.note, role: 'status' }, `设置暂时不可写（状态 ${state.status || '未连接'}，模式 ${state.mode || '未知'}）。树按默认值画。`),
						])
					: null,
			])
		}

		// ===== pending-row.js ==========================================

		/**
		 * 并回占位行：主会话聊天记录尾部的「⏳ 待注入 · 来自分支「…」· N 个节点」。
		 *
		 * 数据只来自最近一次 `/outlines` 的顶层 pending `merges`（checkoutStore），
		 * 纯前端投影：不写日志、不触发起轮、不新增状态通道。它是否真的被注入，
		 * 只由下一次 `/outlines` 里那条 merge 是否消失决定。
		 */

		/** 追问摘要最多显示几个字（太长会把一行撑爆）。 */
		const QUESTION_PREVIEW = 24

		/**
		 * 从槽位 owner 里取数字轮次。真实宿主的 `owner.turn` 是 `TurnLocation` 对象
		 * （`{turn: number, start, end, status, steps, data}`），不是数字；只在拿不到
		 * `owner.seq` 或兼容旧测试时作退路。
		 * @param owner - 槽位 owner
		 * @returns 数字轮次或 undefined
		 */
		function ownerTurnNumber(owner) {
			if (owner === null || typeof owner !== 'object') return undefined
			const turn = owner.turn
			if (typeof turn === 'number') return turn
			if (turn !== null && typeof turn === 'object' && typeof turn.turn === 'number') return turn.turn
			return undefined
		}

		/**
		 * 找到 owner 指向的大纲轮次。优先用 `owner.seq` 对 `closingSeq`（设计稿 §7.1：
		 * 只用 `owner.seq`；它是收尾助手消息的 seq），找不到再用数字轮次兜底。
		 * @param session - 大纲里的会话记录
		 * @param owner - 槽位 owner
		 * @returns 轮次条目或 undefined
		 */
		function turnOfOwner(session, owner) {
			if (session === null || typeof session !== 'object' || owner === null || typeof owner !== 'object') return undefined
			const turns = Array.isArray(session.turns) ? session.turns : []
			if (typeof owner.seq === 'number') {
				const bySeq = turns.find((entry) => entry !== null && typeof entry === 'object' && entry.closingSeq === owner.seq)
				if (bySeq !== undefined) return bySeq
			}
			const turn = ownerTurnNumber(owner)
			if (turn === undefined) return undefined
			return turns.find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
		}

		/**
		 * 这一轮是不是 `owner` 指向的那个"最后一个已完成轮"。
		 *
		 * owner 来自宿主 `conversation.chat.turnTail`：`{turn: TurnLocation, seq, openFile}`。
		 * 优先用 `owner.seq` 比 `closingSeq`（foldOutline 记的收尾助手消息 seq），
		 * 拿不到时退回 `owner.turn?.turn`（或旧测试的直接数字）。
		 * @param entry - 大纲里的一轮
		 * @param owner - 槽位 owner
		 * @returns 命中 true
		 */
		function ownsLastTurn(entry, owner) {
			if (entry === null || typeof entry !== 'object' || owner === null || typeof owner !== 'object') return false
			if (typeof owner.seq === 'number' && typeof entry.closingSeq === 'number' && owner.seq === entry.closingSeq) return true
			const turn = ownerTurnNumber(owner)
			if (turn !== undefined) return turn === entry.turn
			return false
		}

		/**
		 * 当前会话在 `owner` 这一轮尾部该显示哪些 pending merge。
		 * 三条同时成立才显示：有 target 为当前会话的 pending merge；会话空闲且最后一轮已完成；
		 * owner 属于最后一个已完成轮。否则空数组（fail-quiet）。追问分支本身也可能成为并回目标（嵌套追问）。
		 * @param outlines - `/outlines` 答复
		 * @param sessionId - 当前会话 id
		 * @param owner - 槽位 owner
		 * @returns 命中的 pending merge 列表
		 */
		function pendingRowsFor(outlines, sessionId, owner) {
			if (!outlines || typeof sessionId !== 'string') return []
			const pending = mergesList(outlines).filter((merge) => merge.target === sessionId && (merge.consumedAt === undefined || merge.consumedAt === null))
			if (pending.length === 0) return []
			const sessions = Array.isArray(outlines.sessions) ? outlines.sessions : []
			const session = sessions.find((item) => item && item.id === sessionId)
			if (session === undefined || session.running === true) return []
			const turns = Array.isArray(session.turns) ? session.turns : []
			const last = turns[turns.length - 1]
			if (last === undefined || last.done !== true) return []
			if (!ownsLastTurn(last, owner)) return []
			return pending
		}

		/**
		 * 占位行文案。
		 * @param merge - pending merge
		 * @param outlines - `/outlines` 答复（用来查来源分支摘要）
		 * @returns 一行文案
		 */
		function pendingText(merge, outlines) {
			const branch = branchesList(outlines).find((item) => item.id === merge.branch)
			const raw = branch && typeof branch.question === 'string' ? branch.question.replace(/\s+/g, ' ').trim() : ''
			const question = raw.length > QUESTION_PREVIEW ? `${raw.slice(0, QUESTION_PREVIEW)}…` : raw || '（无摘要）'
			const nodes = Array.isArray(merge.nodes) ? merge.nodes.length : 0
			return `⏳ 待注入 · 来自分支「${question}」· ${nodes} 个节点`
		}

		/**
		 * 占位行组件。多条 pending 时逐条显示；点一下展开注入文本预览。
		 * @param props - `{outlines, merges}`
		 */
		function PendingRow(props) {
			const outlines = props.outlines
			const merges = Array.isArray(props.merges) ? props.merges : []
			const [open, setOpen] = react.useState({})
			if (merges.length === 0) return null
			return h('div', {
				'data-dsh-chat-tree-pending': '1',
				style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' },
			}, merges.map((merge) => {
				const id = typeof merge.id === 'string' ? merge.id : 'pending'
				const text = pendingText(merge, outlines)
				const expanded = open[id] === true
				return h('div', {
					key: `pending-${id}`,
					style: {
						borderWidth: '1px', borderStyle: 'dashed', borderColor: C.line, borderRadius: '6px',
						padding: '4px 8px', color: C.muted, fontSize: '11.5px', lineHeight: 1.5,
						background: 'transparent', cursor: 'pointer',
					},
					...TAPPABLE,
					onClick: (event) => {
						if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
						setOpen((previous) => Object.assign({}, previous, { [id]: !expanded }))
					},
				}, [
					h('div', {
						key: 'line',
						style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
					}, [
						h('span', {
							key: 'tag',
							style: {
								flex: '0 0 auto', fontSize: '10px', lineHeight: '14px', padding: '0 4px',
								border: `1px solid ${C.line}`, borderRadius: '3px', color: C.muted,
							},
						}, '插件'),
						h('span', { key: 'text', style: { flex: '1 1 auto', minWidth: 0 } }, text),
						h('span', { key: 'hint', style: { flex: '0 0 auto', fontSize: '10.5px' } }, expanded ? '收起' : '预览'),
					]),
					!expanded ? null : h('div', {
						key: 'preview',
						style: {
							marginTop: '4px', paddingTop: '4px', borderTop: `1px dashed ${C.line}`,
							whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '11px', color: C.text,
						},
					}, typeof merge.text === 'string' && merge.text.length > 0 ? merge.text : '（没有注入文本）'),
				])
			}))
		}

		// ===== tail-ask.js =============================================

		/**
		 * 回答尾部的「追问」入口 + 并回占位行（同一个 turnTail 槽位条目）。
		 *
		 * 挂载点：`conversation.chat.turnTail`（宿主给 owner `{turn, seq, openFile}`，
		 * inject 给 sessionId / api）。只读 checkoutStore 里最近一次 `/outlines`，不自己发请求；
		 * 追问成功后由 api 那层 `checkoutStore.bump()` 触发重拉。
		 */

		/**
		 * 错误码 → 给用户看的一句话。
		 * @param error - Error 或字符串
		 * @returns 文案
		 */
		function askErrorText(error) {
			const code = String((error && error.message) || error || '')
			const map = {
				'checkout/parent-is-branch': '继承来的轮次不能再开追问，去原对话里问',
				'checkout/parent-is-subagent': '多智能体分叉不能追问',
				'checkout/turn-not-complete': '这一轮还没正常答完，不能从这儿追问',
				'checkout/turn-rewound': '这一轮已被撤回，不能从这儿追问',
				'checkout/no-answer': '这一轮没有可用的文字回答',
				'checkout/anchor-not-found': '没找到这一轮的结束位置，刷新后再试',
				'checkout/session-not-found': '会话不存在了，刷新页面',
				'checkout/fork-failed': '开分支失败，稍后重试',
				'checkout/bad-request': '追问内容不合要求（太长或为空）',
				'checkout/overlay-write-failed': '分支记录没写进去，稍后重试',
			}
			if (map[code] !== undefined) return map[code]
			return code !== '' ? `追问失败：${code}` : '追问失败'
		}

		/**
		 * 某个父会话某一轮下已经并回的子对话（分支记录里 `nodes[turn] === 'merged'` 的轮次）。
		 * 用于把子对话插回主对话的分叉点下面（只读 `/outlines` 里的分支账本）。
		 * @param branches - `branchesList(outlines)`
		 * @param sessionId - 当前会话 id
		 * @param turn - 当前轮次
		 * @returns `[{branch, turns:[...]}]`
		 */
		function mergedTailItems(branches, sessionId, turn) {
			if (!Array.isArray(branches) || typeof sessionId !== 'string' || !Number.isSafeInteger(turn)) return []
			const items = []
			for (const branch of branches) {
				if (branch === null || typeof branch !== 'object') continue
				if (branch.parent !== sessionId || branch.cutTurn !== turn) continue
				const nodes = branch.nodes
				if (nodes === null || typeof nodes !== 'object') continue
				const turns = Object.keys(nodes)
					.filter((key) => nodes[key] === 'merged' && /^[1-9]\d*$/.test(key))
					.map((key) => Number(key))
					.sort((left, right) => left - right)
				if (turns.length === 0) continue
				items.push({ branch, turns })
			}
			return items
		}

		/** 分支摘要（header 里用）。 */
		function branchPreview(branch) {
			const raw = branch && typeof branch.question === 'string' ? branch.question.replace(/\s+/g, ' ').trim() : ''
			if (raw === '') return '追问'
			return raw.length > QUESTION_PREVIEW ? `${raw.slice(0, QUESTION_PREVIEW)}…` : raw
		}

		/**
		 * 并回子对话的内联块：把选中的子会话轮次按原文插到父会话的岔路点下面。
		 * 子会话正文按需读 `/conversation`（只读、不写日志）；拉不到时只显示错误，不影响其它内容。
		 * @param props - `{api, items}`，items 来自 `mergedTailItems`
		 */
		function MergedTail(props) {
			const api = props.api || {}
			const items = Array.isArray(props.items) ? props.items : []
			const [fetchedTurns, setFetchedTurns] = react.useState({})
			const signature = items.map((item) => `${item.branch.id}#${item.turns.join(',')}`).join('|')

			react.useEffect(() => {
				let alive = true
				for (const item of items) {
					const id = item.branch.id
					if (typeof api.conversation !== 'function') {
						setFetchedTurns((previous) => Object.assign({}, previous, { [id]: { error: '会话内容接口不可用' } }))
						continue
					}
					Promise.resolve()
						.then(() => api.conversation(id))
						.then((result) => {
							if (!alive) return
							setFetchedTurns((previous) => Object.assign({}, previous, {
								[id]: { turns: Array.isArray(result && result.turns) ? result.turns : [] },
							}))
						})
						.catch((error) => {
							if (!alive) return
							setFetchedTurns((previous) => Object.assign({}, previous, {
								[id]: { error: String((error && error.message) || error || '读取失败') },
							}))
						})
				}
				return () => { alive = false }
			}, [signature])

			if (items.length === 0) return null
			return h('div', {
				'data-dsh-chat-tree-merged-tail': '1',
				style: { display: 'flex', flexDirection: 'column', gap: '6px', width: '100%', marginTop: '4px' },
			}, items.map((item) => {
				const id = item.branch.id
				const record = fetchedTurns[id]
				const turns = record && Array.isArray(record.turns) ? record.turns : []
				const body = []
				if (record === undefined) {
					body.push(h('div', { key: 'loading', style: { fontSize: '11.5px', color: C.muted } }, '正在读取已并回的对话…'))
				} else if (typeof record.error === 'string') {
					body.push(h('div', { key: 'error', style: { fontSize: '11.5px', color: C.muted } }, `已并回的子对话读不出来：${record.error}`))
				} else {
					for (const turn of item.turns) {
						const data = turns.find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
						if (data === undefined) continue
						const prompt = typeof data.prompt === 'string' ? data.prompt : ''
						const answer = typeof data.answer === 'string' ? data.answer : ''
						body.push(h('div', {
							key: `turn-${turn}`,
							'data-dsh-chat-tree-merged-turn': String(turn),
							style: {
								border: `1px solid ${C.line}`, borderRadius: '6px', padding: '5px 8px',
								background: C.card, display: 'flex', flexDirection: 'column', gap: '3px',
							},
						}, [
							h('div', {
								key: 'label',
								style: { fontSize: '11.5px', fontWeight: 600, color: C.accent },
							}, `第 ${turn} 轮`),
							prompt === '' ? null : h('div', {
								key: 'q',
								style: { fontSize: '12.5px', lineHeight: 1.6, color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
							}, `问：${prompt}`),
							h('div', {
								key: 'a',
								style: { fontSize: '12.5px', lineHeight: 1.6, color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
							}, `答：${answer === '' ? '（无回答）' : answer}`),
						]))
					}
					if (body.length === 0) {
						body.push(h('div', { key: 'empty', style: { fontSize: '11.5px', color: C.muted } }, '已并回的轮次在子对话里找不到了'))
					}
				}
				return h('div', {
					key: `merged-${id}`,
					'data-dsh-chat-tree-merged': '1',
					'data-dsh-chat-tree-merged-branch': id,
					style: {
						borderLeft: `3px solid ${C.accent}`, padding: '2px 0 2px 9px',
						display: 'flex', flexDirection: 'column', gap: '4px',
					},
				}, [
					h('div', {
						key: 'head',
						style: { fontSize: '11px', color: C.muted },
					}, `已并回 · 来自追问「${branchPreview(item.branch)}」· ${item.turns.length} 轮`),
					...body,
				])
			}))
		}

		/** 生成一次请求的幂等 id。 */
		function newRequestId() {
			try {
				if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
			} catch {
				// 没有就退回时间戳
			}
			return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
		}

		/** 这条分支的会话现在算「运行中」还是「已回答」。 */
		function branchState(outlines, branch) {
			if (branch === null || typeof branch !== 'object') return '已回答'
			if (branch.status !== undefined && branch.status !== 'open') return '已关闭'
			const sessions = (outlines && outlines.sessions) || []
			const session = sessions.find((item) => item && item.id === branch.id)
			if (session === undefined) return '运行中'
			if (session.running === true) return '运行中'
			const turns = Array.isArray(session.turns) ? session.turns : []
			const last = turns[turns.length - 1]
			return last !== undefined && last.done === true ? '已回答' : '运行中'
		}

		/**
		 * 尾部条目组件（占位行 + 追问入口）。
		 * @param props - `{sessionId, api, turn, seq, openFile}`
		 */
		function AskTail(props) {
			const snapshot = useCheckout()
			const [open, setOpen] = react.useState(false)
			const [draft, setDraft] = react.useState('')
			const [busy, setBusy] = react.useState(false)
			const [error, setError] = react.useState(null)
			const [requestId, setRequestId] = react.useState(null)
			const [failedBranchId, setFailedBranchId] = react.useState(null)
			const [listOpen, setListOpen] = react.useState(false)

			const outlines = snapshot.outlines
			const sessionId = props.sessionId
			const sessions = (outlines && outlines.sessions) || []
			const session = sessions.find((item) => item && item.id === sessionId)
			const branchList = branchesList(outlines)
			const hidden = !outlines || session === undefined || isSubagentFork(session)
			const pending = hidden ? [] : pendingRowsFor(outlines, sessionId, props)
			// 宿主 turnTail 槽位的 owner.seq 是收尾助手消息 seq；真实 owner.turn 是
			// TurnLocation 对象而不是数字。按设计稿用 owner.seq 找轮次，必要时才读 owner.turn?.turn。
			const ownerEntry = hidden ? undefined : turnOfOwner(session, props)
			const turn = ownerEntry !== undefined ? ownerEntry.turn : ownerTurnNumber(props)
			const knownTurn = hidden || turn === undefined
				? undefined
				: (Array.isArray(session.turns) ? session.turns : []).find((entry) => entry !== null && typeof entry === 'object' && entry.turn === turn)
			const canAsk = knownTurn !== undefined && knownTurn.done === true && knownTurn.inherited !== true
			const merged = hidden || turn === undefined ? [] : mergedTailItems(branchList, sessionId, turn)
			const related = !canAsk
				? []
				: branchList.filter((branch) => branch.parent === sessionId && branch.cutTurn === turn)

			// 输入框收起 / 换到别的轮次时，把错误和未用的 requestId 清掉
			react.useEffect(() => {
				setOpen(false)
				setError(null)
				setRequestId(null)
				setFailedBranchId(null)
				setBusy(false)
				setListOpen(false)
			}, [props.seq, sessionId])

			if (hidden && pending.length === 0 && merged.length === 0) return null

			const promptFailed = (result) =>
				result?.warning === 'checkout/prompt-failed' || result?.branch?.questionSent === false

			const submit = async () => {
				const question = draft.trim()
				if (question === '' || busy) return
				const rid = requestId || newRequestId()
				setRequestId(rid)
				setFailedBranchId(null)
				setBusy(true)
				setError(null)
				const api = props.api || {}
				if (typeof api.checkout !== 'function') {
					setBusy(false)
					setError('追问接口不可用')
					return
				}
				try {
					const result = await api.checkout({ sessionId, anchorSeq: props.seq, question, requestId: rid })
					setBusy(false)
					if (promptFailed(result)) {
						// 分支已经建好了，只是追问没发出去：留着输入和同一个 requestId，
						// 给一个「重发」按钮，别再走一次 checkout（那只会幂等命中旧分支）
						setFailedBranchId(typeof result?.branch?.id === 'string' ? result.branch.id : null)
						if (typeof result?.branch?.id === 'string') paneStore.select(result.branch.id, null)
						setError('分支已建，追问未发出')
						return
					}
					if (typeof result?.branch?.id === 'string') paneStore.select(result.branch.id, null)
					setDraft('')
					setOpen(false)
					setRequestId(null)
					setFailedBranchId(null)
				} catch (failure) {
					// 失败保留输入和 requestId：点「重试」用的是同一个 id，宿主那边幂等
					await Promise.resolve()
					setBusy(false)
					setError(askErrorText(failure))
				}
			}

			const resend = async () => {
				if (failedBranchId === null || requestId === null || busy) return
				const api = props.api || {}
				if (typeof api.resend !== 'function') {
					setError('重发接口不可用')
					return
				}
				setBusy(true)
				setError(null)
				try {
					const result = await api.resend({ branchId: failedBranchId, requestId })
					setBusy(false)
					if (promptFailed(result)) {
						setError('分支已建，追问未发出')
						return
					}
					paneStore.select(failedBranchId, null)
					setDraft('')
					setOpen(false)
					setRequestId(null)
					setFailedBranchId(null)
				} catch (failure) {
					await Promise.resolve()
					setBusy(false)
					setError(askErrorText(failure))
				}
			}

			const cancel = () => {
				setOpen(false)
				setError(null)
				setRequestId(null)
				setFailedBranchId(null)
				setDraft('')
			}

			const askPart = !canAsk
				? null
				: h('div', {
					key: 'ask',
					'data-dsh-chat-tree-ask': '1',
					style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%', marginTop: '4px' },
				}, [
					h('div', {
						key: 'row',
						style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
					}, [
						related.length === 0
							? null
							: h('span', {
								key: 'badges',
								role: 'button',
								'data-dsh-chat-tree-ask-badges': '1',
								style: Object.assign({
									flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', lineHeight: '18px',
									padding: '0 7px', borderRadius: '4px', border: `1px solid ${C.line}`, color: C.accent,
								}, TAPPABLE),
								onClick: (event) => {
									event.stopPropagation()
									if (related.length === 1) {
										paneStore.select(related[0].id, null)
										return
									}
									setListOpen(!listOpen)
								},
							}, related.length === 1
								? `分支 · ${branchState(outlines, related[0])}`
								: `${related.length} 条追问`),
						open
							? null
							: h('span', {
								key: 'askbtn',
								role: 'button',
								'data-dsh-chat-tree-ask-start': '1',
								style: Object.assign({
									flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', lineHeight: '18px',
									padding: '0 7px', borderRadius: '4px', border: `1px solid ${C.line}`, color: C.muted,
								}, TAPPABLE),
								onClick: (event) => { event.stopPropagation(); setOpen(true) },
							}, related.length === 0 ? '追问' : '再追问'),
						open
							? h('span', {
								key: 'cancel',
								role: 'button',
								style: Object.assign({ flex: '0 0 auto', cursor: 'pointer', fontSize: '11px', color: C.muted }, TAPPABLE),
								onClick: (event) => { event.stopPropagation(); cancel() },
							}, '取消')
							: null,
						open ? null : h('span', {
							key: 'hint',
							style: { flex: '0 0 auto', fontSize: '10.5px', color: C.muted },
						}, '从这条回答另开一条分支继续问，不动当前对话'),
					]),
					open
						? h('div', {
							key: 'editor',
							style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' },
						}, [
							h('textarea', {
								key: 'input',
								'data-dsh-chat-tree-ask-input': '1',
								value: draft,
								rows: 2,
								placeholder: '想问的追问…（Enter 提交，Shift+Enter 换行，Esc 取消）',
								style: {
									width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: '38px',
									fontSize: '12px', lineHeight: 1.5, padding: '4px 6px', borderRadius: '5px',
									border: `1px solid ${C.line}`, background: C.card, color: C.text,
									fontFamily: 'inherit',
								},
								onChange: (event) => {
									setDraft(String((event && event.target && event.target.value) || ''))
									setRequestId(null)
									setFailedBranchId(null)
								},
								onKeyDown: (event) => {
									if (event === null || event === undefined) return
									if (event.isComposing === true || event.keyCode === 229) return
									if (event.key === 'Escape') {
										if (typeof event.preventDefault === 'function') event.preventDefault()
										cancel()
										return
									}
									if (event.key === 'Enter' && event.shiftKey !== true) {
										if (typeof event.preventDefault === 'function') event.preventDefault()
										if (failedBranchId !== null) resend()
										else submit()
									}
								},
							}),
							h('div', {
								key: 'actions',
								style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
							}, [
								h('span', {
									key: 'send',
									role: 'button',
									style: Object.assign({
										flex: '0 0 auto', cursor: busy ? 'default' : 'pointer', fontSize: '11.5px', lineHeight: '20px',
										padding: '0 9px', borderRadius: '4px', border: `1px solid ${C.accent}`,
										color: busy ? C.muted : C.accent, opacity: busy ? 0.5 : 1,
									}, TAPPABLE),
									onClick: (event) => {
										event.stopPropagation()
										if (busy) return
										if (failedBranchId !== null) resend()
										else submit()
									},
								}, failedBranchId !== null ? (busy ? '重发中…' : '重发') : (busy ? '追问中…' : (requestId ? '重试' : '发送追问'))),
								error === null
									? null
									: h('span', {
										key: 'err',
										style: { flex: '1 1 auto', minWidth: 0, fontSize: '11px', color: C.muted },
									}, error),
							]),
						])
						: error === null
							? null
							: h('span', {
								key: 'err-closed',
								style: { flex: '1 1 auto', fontSize: '11px', color: C.muted },
							}, error),
					related.length <= 1 || !listOpen
						? null
						: h('div', {
							key: 'list',
							style: {
								display: 'flex', flexDirection: 'column', gap: '2px', padding: '4px 6px',
								border: `1px dashed ${C.line}`, borderRadius: '5px',
							},
						}, related.map((branch) => h('div', {
							key: `branch-${branch.id}`,
							role: 'button',
							style: Object.assign({
								cursor: 'pointer', fontSize: '11px', color: C.muted, padding: '1px 0',
								overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
							}, TAPPABLE),
							onClick: (event) => {
								event.stopPropagation()
								paneStore.select(branch.id, null)
							},
						}, `「${typeof branch.question === 'string' ? branch.question.slice(0, 20) : '追问'}」· ${branchState(outlines, branch)}`))),
				])

			const body = []
			if (merged.length > 0) body.push(h(MergedTail, { key: 'merged', api: props.api, items: merged }))
			if (pending.length > 0) body.push(h(PendingRow, { key: 'pending', outlines, merges: pending }))
			if (askPart !== null) body.push(askPart)
			if (body.length === 0) return null
			return h('div', {
				'data-dsh-chat-tree-tail': '1',
				style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%', marginTop: '4px' },
			}, body)
		}

		// ===== quote-ask.js ============================================

		/**
		 * 选中助手回复文字后的「引用文本追问」：向原生选区浮层注入第二个动作，
		 * 弹出小编辑框写追问，后端按「同一条回复 = 同一个子会话」开/复用分支。
		 *
		 * 原生 `dsh-message-quotes` 的 `uiConversation.interactions` 是按首个认领者
		 * 渲染单动作浮层（只渲染 active.id），没有多动作 API，所以只能挂在
		 * `[data-text-interaction-surface]` 的 DOM 上，和原生「引用文本」并排。
		 *
		 * 只有助手正文（`data-chat-flow-kind="assistant-step"`、排除含 reasoning 的
		 * anchorKey）可触发；目标范围会带上 `[data-chat-turn]` 与
		 * `[data-conversation-session]`。纯函数 `quoteTargetOf` / `quoteAskErrorText`
		 * 从 `pure.js` 暴露给离线测试。
		 */

		const BUTTON_ATTR = 'data-dsh-quote-ask-button'
		const EDITOR_MARK = 'data-dsh-quote-ask-editor'
		const STYLE_MARK = 'data-dsh-quote-ask-style'

		/**
		 * 给一段选中的文字算它属于哪条会话的哪一轮；不是助手正文就返回 null。
		 * @param info - `{flowKind, turn, anchorKey, sessionId, inherited}`
		 * @returns `{sessionId, turn}` 或 null
		 */
		function quoteTargetOf(info) {
			if (info === null || typeof info !== 'object') return null
			if (info.flowKind !== 'assistant-step') return null
			if (typeof info.anchorKey === 'string' && info.anchorKey.includes('reasoning')) return null
			if (!Number.isSafeInteger(info.turn) || info.turn < 1) return null
			if (typeof info.sessionId !== 'string' || info.sessionId === '') return null
			if (info.inherited === true) return null
			return { sessionId: info.sessionId, turn: info.turn }
		}

		/** 引用追问的错误码 → 给用户看的一句话。 */
		function quoteAskErrorText(error) {
			const code = String((error && error.message) || error || '')
			const map = {
				'checkout/parent-is-branch': '继承来的轮次不能再开追问，去原对话里问',
				'checkout/parent-is-subagent': '多智能体分叉不能追问',
				'checkout/turn-not-complete': '这一轮还没正常答完，不能从这儿追问',
				'checkout/turn-rewound': '这一轮已被撤回，不能从这儿追问',
				'checkout/no-answer': '这一轮没有可用的文字回答',
				'checkout/anchor-not-found': '没找到这一轮的结束位置，刷新后再试',
				'checkout/session-not-found': '会话不存在了，刷新页面',
				'checkout/fork-failed': '开分支失败，稍后重试',
				'checkout/bad-request': '追问内容不合要求（太长或为空）',
				'checkout/overlay-write-failed': '分支记录没写进去，稍后重试',
				'checkout/branch-closed': '这条追问分支已合并或丢弃，先在分支面板重新打开',
				'checkout/prompt-failed': '追问没发出去，点发送再试一次',
			}
			if (map[code] !== undefined) return map[code]
			return code !== '' ? `追问失败：${code}` : '追问失败'
		}

		function newRequestId() {
			try {
				if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
			} catch {
				// 没有就退回时间戳
			}
			return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
		}

		/** 在文档里注入一次样式（引用追问按钮 + 浮层）。 */
		function ensureStyle() {
			if (typeof document === 'undefined') return null
			if (document.querySelector(`style[${STYLE_MARK}]`) !== null) return null
			const style = document.createElement('style')
			style.setAttribute(STYLE_MARK, '1')
			style.textContent = `
		.${BUTTON_ATTR.replace(/^data-/, '')}, [${BUTTON_ATTR}] { padding:5px 10px; border:none; border-radius:999px; background:var(--dsw-alias-button-floating-fill, rgba(127,127,127,.18)); box-shadow:var(--dsw-elevation-panel, 0 2px 8px rgba(0,0,0,.18)); color:var(--dsw-alias-label-primary, inherit); font:var(--dsw-font-xs-13, 13px/1.4 system-ui, sans-serif); cursor:pointer; margin-left:6px; white-space:nowrap; }
		[${BUTTON_ATTR}]:hover { background:var(--dsw-alias-button-floating-hover, rgba(127,127,127,.28)); }
		[${EDITOR_MARK}] { position:fixed; z-index:80; width:360px; max-width:calc(100vw - 16px); box-sizing:border-box; padding:12px; border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35)); border-radius:12px; background:var(--dsw-alias-bg-elevated, #1f1f24); color:var(--dsw-alias-label-primary, #f2f2f2); box-shadow:var(--dsw-elevation-panel, 0 8px 28px rgba(0,0,0,.35)); font:var(--dsw-font-s-13, 13px/1.5 system-ui, sans-serif); }
		[${EDITOR_MARK}] .dsht-qa-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; font-weight:600; }
		[${EDITOR_MARK}] .dsht-qa-close { border:none; background:transparent; color:inherit; cursor:pointer; font-size:16px; line-height:1; padding:2px 5px; opacity:.7; }
		[${EDITOR_MARK}] .dsht-qa-close:hover { opacity:1; }
		[${EDITOR_MARK}] .dsht-qa-quote { margin:0 0 8px; padding:6px 9px; border-left:3px solid var(--dsw-alias-border-l2, rgba(127,127,127,.45)); background:rgba(127,127,127,.10); border-radius:4px; white-space:pre-wrap; max-height:92px; overflow:auto; font:inherit; opacity:.9; }
		[${EDITOR_MARK}] textarea { width:100%; box-sizing:border-box; min-height:72px; max-height:180px; resize:vertical; border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35)); border-radius:8px; padding:8px 9px; background:transparent; color:inherit; font:inherit; outline:none; }
		[${EDITOR_MARK}] textarea:focus { border-color:var(--dsw-alias-border-focus, #6aa6ff); }
		[${EDITOR_MARK}] .dsht-qa-error { min-height:18px; margin-top:6px; color:var(--dsw-alias-label-danger, #ff7a7a); font-size:12px; }
		[${EDITOR_MARK}] .dsht-qa-foot { display:flex; align-items:center; justify-content:flex-end; gap:8px; margin-top:8px; }
		[${EDITOR_MARK}] .dsht-qa-foot button { border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35)); border-radius:8px; padding:5px 12px; background:transparent; color:inherit; cursor:pointer; font:inherit; }
		[${EDITOR_MARK}] .dsht-qa-foot button.dsht-qa-send { background:var(--dsw-alias-button-primary-fill, #4d7cff); border-color:transparent; color:var(--dsw-alias-label-primary-foreground, #fff); }
		[${EDITOR_MARK}] .dsht-qa-foot button:disabled { opacity:.5; cursor:default; }
		`
			;(document.head || document.documentElement).appendChild(style)
			return style
		}

		/** 从当前选区读出一段合法目标（或 null）。 */
		function selectionInfo() {
			if (typeof window === 'undefined' || typeof document === 'undefined') return null
			const selection = window.getSelection ? window.getSelection() : null
			if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null
			const range = selection.getRangeAt(0)
			const quote = String(range.toString() || '').trim()
			if (quote === '') return null
			const node = range.commonAncestorContainer
			const element = node !== null && node.nodeType === 1 ? node : node?.parentElement
			const source = element?.closest?.('[data-text-interaction-source]')
			if (!source) return null
			if (!source.contains(range.startContainer) || !source.contains(range.endContainer)) return null
			const flowBox = source.closest('[data-chat-flow-kind]')
			const flowKind = flowBox ? flowBox.getAttribute('data-chat-flow-kind') : null
			const turnBox = source.closest('[data-chat-turn]')
			const turn = turnBox ? Number(turnBox.getAttribute('data-chat-turn')) : Number.NaN
			const sessionBox = source.closest('[data-conversation-session]')
			const sessionId = sessionBox ? sessionBox.getAttribute('data-conversation-session') : null
			const anchorBox = source.closest('[data-chat-anchor-key]')
			const anchorKey = anchorBox ? anchorBox.getAttribute('data-chat-anchor-key') : ''
			const outlines = checkoutStore.getSnapshot().outlines
			const session = (outlines && Array.isArray(outlines.sessions) ? outlines.sessions : []).find((item) => item && item.id === sessionId)
			const entry = session && Array.isArray(session.turns) ? session.turns.find((item) => item && item.turn === turn) : undefined
			const target = quoteTargetOf({ flowKind, turn, anchorKey, sessionId, inherited: entry !== undefined && entry.inherited === true })
			if (target === null) return null
			let rect
			try {
				rect = range.getBoundingClientRect()
			} catch {
				rect = null
			}
			return { quote, target, rect }
		}

		/** 挂载：注入样式、观察选区浮层、管理按钮与编辑框。返回清理函数。 */
		function installQuoteAsk(api) {
			if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}
			let style = ensureStyle()
			let observer = null
			let frame = null
			let button = null
			let lastInfo = null
			let state = null
			let disposed = false

			const schedule = () => {
				if (disposed || frame !== null) return
				const run = () => {
					frame = null
					sync()
				}
				if (typeof window.requestAnimationFrame === 'function') {
					frame = window.requestAnimationFrame(run)
				} else {
					frame = setTimeout(run, 0)
				}
			}

			const removeButton = () => {
				if (button !== null && button.parentElement) button.parentElement.removeChild(button)
				button = null
			}

			const onButtonDown = (event) => {
				event.preventDefault()
				event.stopPropagation()
			}
			const onButtonClick = (event) => {
				event.preventDefault()
				event.stopPropagation()
				const info = selectionInfo() ?? lastInfo
				if (info === null) return
				openEditor(info)
			}
			const createButton = () => {
				const el = document.createElement('button')
				el.type = 'button'
				el.setAttribute(BUTTON_ATTR, '1')
				el.textContent = '引用文本追问'
				el.title = '把选中的文字作为引用，追问这条回复（同一回复的多次追问在同一个子会话）'
				el.addEventListener('pointerdown', onButtonDown)
				el.addEventListener('click', onButtonClick)
				return el
			}

			const sync = () => {
				if (disposed) return
				const surfaces = [...document.querySelectorAll('[data-text-interaction-surface]')]
				const activeSurface = surfaces.find((el) => el.getAttribute('aria-hidden') !== 'true')
				const info = activeSurface ? selectionInfo() : null
				if (activeSurface === undefined || info === null) {
					removeButton()
					return
				}
				lastInfo = info
				if (button === null || button.parentElement !== activeSurface) {
					removeButton()
					button = createButton()
					activeSurface.appendChild(button)
				}
			}

			const onOutside = (event) => {
				if (state === null) return
				if (state.editor.contains(event.target)) return
				closeEditor()
			}
			const onKey = (event) => {
				if (state === null) return
				if (event.key === 'Escape') {
					event.preventDefault()
					closeEditor()
					return
				}
				if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
					event.preventDefault()
					sendDraft()
				}
			}

			const showError = (message) => {
				if (state === null) return
				state.error.textContent = message || ''
			}
			const refreshButtons = () => {
				if (state === null) return
				state.send.disabled = state.busy
				state.cancel.disabled = state.busy
				state.close.disabled = state.busy
				state.textarea.disabled = state.busy
				state.send.textContent = state.busy ? '发送中…' : '发送'
			}
			const closeEditor = () => {
				if (state === null) return
				document.removeEventListener('pointerdown', onOutside, true)
				document.removeEventListener('keydown', onKey, true)
				if (state.editor.parentElement) state.editor.parentElement.removeChild(state.editor)
				state = null
			}
			const placeEditor = (editor, rect) => {
				const vw = window.innerWidth || 1200
				const vh = window.innerHeight || 800
				const margin = 8
				const height = editor.offsetHeight || 240
				let left = rect && Number.isFinite(rect.left) ? rect.left : vw / 2 - 180
				left = Math.min(Math.max(margin, left), Math.max(margin, vw - 360 - margin))
				let top = rect && Number.isFinite(rect.bottom) ? rect.bottom + 8 : vh / 2 - height / 2
				if (rect && top + height > vh - margin) top = Math.max(margin, rect.top - height - 8)
				top = Math.min(Math.max(margin, top), Math.max(margin, vh - height - margin))
				editor.style.left = `${Math.round(left)}px`
				editor.style.top = `${Math.round(top)}px`
			}

			const openEditor = (info) => {
				closeEditor()
				const editor = document.createElement('div')
				editor.setAttribute(EDITOR_MARK, '1')
				editor.setAttribute('role', 'dialog')
				editor.setAttribute('aria-label', '引用文本追问')

				const head = document.createElement('div')
				head.className = 'dsht-qa-head'
				const title = document.createElement('span')
				title.textContent = '引用文本追问'
				head.appendChild(title)
				const close = document.createElement('button')
				close.type = 'button'
				close.className = 'dsht-qa-close'
				close.textContent = '×'
				close.setAttribute('aria-label', '关闭')
				head.appendChild(close)

				const quoteBox = document.createElement('blockquote')
				quoteBox.className = 'dsht-qa-quote'
				quoteBox.textContent = info.quote

				const textarea = document.createElement('textarea')
				textarea.rows = 3
				textarea.placeholder = '针对这段文字追问…'
				textarea.setAttribute('aria-label', '追问内容')

				const error = document.createElement('div')
				error.className = 'dsht-qa-error'

				const foot = document.createElement('div')
				foot.className = 'dsht-qa-foot'
				const cancel = document.createElement('button')
				cancel.type = 'button'
				cancel.textContent = '取消'
				const send = document.createElement('button')
				send.type = 'button'
				send.className = 'dsht-qa-send'
				send.textContent = '发送'
				foot.appendChild(cancel)
				foot.appendChild(send)

				editor.appendChild(head)
				editor.appendChild(quoteBox)
				editor.appendChild(textarea)
				editor.appendChild(error)
				editor.appendChild(foot)

				state = {
					editor,
					quote: info.quote,
					target: info.target,
					requestId: null,
					attemptedText: null,
					busy: false,
					error,
					textarea,
					send,
					cancel,
					close,
				}
				document.body.appendChild(editor)
				placeEditor(editor, info.rect)
				document.addEventListener('pointerdown', onOutside, true)
				document.addEventListener('keydown', onKey, true)
				close.addEventListener('click', closeEditor)
				cancel.addEventListener('click', closeEditor)
				send.addEventListener('click', sendDraft)
				textarea.addEventListener('input', () => {
					showError('')
					if (state !== null && state.attemptedText !== null && textarea.value.trim() !== state.attemptedText) state.requestId = null
				})
				textarea.focus()
				try {
					const selection = window.getSelection ? window.getSelection() : null
					selection?.removeAllRanges?.()
				} catch {
					// 清不掉选区也不耽误写追问
				}
			}

			function sendDraft() {
				if (state === null || state.busy) return
				const text = state.textarea.value.trim()
				if (text === '') {
					showError('先写一句追问')
					state.textarea.focus()
					return
				}
				if (state.requestId === null) state.requestId = newRequestId()
				state.attemptedText = text
				state.busy = true
				showError('')
				refreshButtons()
				const current = state
				api.quoteAsk({
					sessionId: current.target.sessionId,
					turn: current.target.turn,
					quote: current.quote,
					question: text,
					requestId: current.requestId,
				}).then((reply) => {
					if (state !== current) return
					if (reply !== null && typeof reply === 'object' && reply.warning === 'checkout/prompt-failed') {
						const failedId = reply.branch && typeof reply.branch.id === 'string' ? reply.branch.id : null
						if (failedId !== null) paneStore.select(failedId, null)
						current.busy = false
						refreshButtons()
						showError(quoteAskErrorText('checkout/prompt-failed'))
						return
					}
					const branchId = reply && reply.branch && typeof reply.branch.id === 'string' ? reply.branch.id : null
					if (branchId === null) {
						current.busy = false
						refreshButtons()
						showError(quoteAskErrorText(''))
						return
					}
					closeEditor()
					paneStore.select(branchId, null)
				}).catch((error) => {
					if (state !== current) return
					current.busy = false
					refreshButtons()
					showError(quoteAskErrorText(error))
				})
			}

			if (typeof MutationObserver === 'function') {
				observer = new MutationObserver(schedule)
				observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-hidden'] })
			}
			document.addEventListener('selectionchange', schedule)
			window.addEventListener('resize', schedule)
			schedule()

			return () => {
				disposed = true
				if (frame !== null) {
					if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
					else clearTimeout(frame)
					frame = null
				}
				if (observer !== null) observer.disconnect()
				document.removeEventListener('selectionchange', schedule)
				window.removeEventListener('resize', schedule)
				closeEditor()
				removeButton()
				if (style !== null && style.parentElement) style.parentElement.removeChild(style)
				style = null
				lastInfo = null
			}
		}

		// ===== rail.js =================================================

		/**
		 * 树本体：把 graph + elide 的结果画成一条贴着聊天区右缘的导轨。
		 */

		/** 树本体。 */
		function Rail(props) {
			const api = (props && props.api) || {}
			const rawList = useObservable(api.list)
			// 0.2 宿主把"在跑 / 跑完未读"挪到了一张单独的状态表；并回列表项，下面全按老形状读（tree.js 的 withStatus）
			const statuses = useObservable(api.status)
			const listState = react.useMemo(() => withStatus(rawList, statuses), [rawList, statuses])
			const workspaceState = useObservable(api.workspaces)
			const box = useChatBox()
			const activeTurn = useActiveTurn()
			const settings = useObservable(api.settings) || {}
			const dark = useColorScheme()
			// 这块屏能不能悬停。能 → 原样走 hover intent；不能（iPad / iPhone / 触摸屏本）
			// → 换成"点一下开卡片，再点一下才跳"。判据和切换时机见 pointer.js。
			const canHover = useHover()
			const tuned = settings.values || {}
			// 画多大一片：量法（按层数 / 按步数）+ 上限，兜底也在里面，见 visibleRange
			const range = visibleRange(tuned)
			// 主题：每个字段各自回退，缺一项不影响其他项
			// 没改过的颜色跟着配色方案 + 明暗走，改过的钉死（见 themeFrom）
			const theme = themeFrom(tuned, settings.user)
			const scale = Number.isFinite(tuned.nodeScale) ? tuned.nodeScale : SCALE.fallback

			// 0.1.5 直接给 current，0.2 要从列表项的 retainedBy 里找（tree.js 的 currentOf）
			const current = currentOf(listState)
			const cwd = current && listState.byId[current] ? listState.byId[current].cwd : undefined
			// 左栏：只把 checkout 分支会话行藏起来（不折叠、不插箭头）
			useSidebarHide()
			// 右侧分支面板的选中状态
			const pane = usePane()
			// 点击跳转钉住的那一轮只在本会话里有意义：换了会话就解钉。
			// （jump 自己也会换会话：它是 open 之后隔了 loadThrough + 60ms 才钉，这条效果早就跑完了，不会把它解掉。）
			react.useEffect(() => unpinActiveTurn(), [current])
			// 换了当前会话：面板的自动选中也要清掉，让下面那条效果按新树重新选。
			react.useEffect(() => paneStore.reset(), [current])
			// 纵向滚动：换了会话先回到树的顶部（头），别把上一条会话滚到的位置带过来。
			const [railScroll, setRailScroll] = react.useState(0)
			react.useEffect(() => { setRailScroll(0) }, [current])
			const [echo, setEcho] = react.useState(undefined)
			// 共享刷新信号（checkoutStore.bump）：树和尾部条目走同一次重拉
			const outlines = useOutlines(cwd, listState, 0)
			// 服务端答复一到就让位给它；回显只用来填补这一两百毫秒
			react.useEffect(() => setEcho(undefined), [outlines])
			// 这一帧树上的分支摘要（在早退之后填）。effect 放在早退之前，所以用 ref 把最新的递过去。
			const branchInfo = react.useRef(null)
			branchInfo.current = null
			react.useEffect(() => {
				const info = branchInfo.current
				const st = paneStore.getState()
				if (info === null || st.hidden) return
				// 只有还没选过（刚切进这个会话，reset 已把它清成 null）才替用户选默认分支；
				// 用户已经选过（tail-ask 刚 select 的新分支还没进旧大纲也算）就绝不改回去。
				if (st.sessionId !== null) return
				if (info.defaultId === null) return
				paneStore.select(info.defaultId, info.defaultTurn)
			}, [pane.sessionId, pane.hidden, outlines, echo, current, listState])
			/**
			 * 改树形：先本地回显（点下去立刻见效），再催一次重拉对齐服务端。
			 * 重复点是安全的 —— host 那边 detached 是个集合，同一个节点加两次等于加一次。
			 * @param patch - `{session, group?, detach?}`
			 */
			const reshape = (patch) =>
				api.reshape(patch).then((next) => {
					if (next !== undefined) setEcho(next)
					checkoutStore.bump()
				})

			const [hover, setHover] = react.useState(null)
			const [tick, setTick] = react.useState(0)
			const lastGraph = react.useRef(undefined) // 数据空窗期顶上去的那棵树，见下面 ⚠️
			// 标注随 tick（本地改了）和 outlines（宿主那份到了）刷新
			const labels = react.useMemo(() => readLabels(), [tick, outlines])
			// 收藏清单和改名共用一个 `tick`：两者都存在 localStorage，都只在用户点了之后才变，
			// 各自开一个计数器只会让"点了收藏，名字也跟着重读一遍"这种无害的事看起来像 bug。
			const favorites = react.useMemo(() => readFavorites(), [tick, outlines])
			// 每个收藏点自己挑的图标（没挑过的不在里面，画默认的五角星）。
			// 跟着同一个 `tick` 重读，理由同上。
			const favIcons = react.useMemo(() => readFavIcons(), [tick, outlines])
			// 每个收藏点自己挑的颜色（没改过的不在里面，画默认的那个黄）。同一个 `tick`，理由同上。
			const favColors = react.useMemo(() => readFavColors(), [tick, outlines])
			// 刚被点的那颗星，用来播一次性动画（见 hooks.js 的 starAnimation）
			const [flash, setFlash] = react.useState(null)
			// 未读节点读过之后的三段式（hooks.js 的 readPhase）：上一帧哪些点是未读、哪些点什么时候变成了读过。
			// 都是 ref：这是"这一帧和上一帧比"的账，不该触发重画；到点重画由下面那个定时器管。
			const wasUnread = react.useRef(new Set())
			const readAt = react.useRef(new Map())
			const [readTick, setReadTick] = react.useState(0)
			// 到下一个段落边界就重画一次（hold → fade → melt → done）。每次渲染都重算一遍
			// 离边界还有多久，所以别的原因引起的重画不会把节奏打乱。
			react.useEffect(() => {
				const wait = nextReadBoundary(readAt.current, Date.now())
				if (wait === undefined) return undefined
				const timer = setTimeout(() => setReadTick((value) => value + 1), wait)
				return () => clearTimeout(timer)
			})

			// 换悬停目标用 hover intent：卡片开着时，鼠标**停下来**才换目标，一直在动就什么都不抢。
			// 这样从点走到卡片上的 ＋ 全程安全 —— 赶路途中压过多少个点都无所谓。
			const restTimer = react.useRef(0)

			const closeTimer = react.useRef(0)
			// 鼠标此刻真正在哪。关卡片前拿它复核一次 —— 见下面 release 那段。
			const pointer = react.useRef(null)
			// 纵向滚动相关的 ref：滚轮监听只挂一次，靠 ref 读最新的可滚距离/视口高度；
			// panRef 装着正在拖树的 pointer 手势（pointerdown 在树上，move/up 挂 document）。
			const railScrollMaxRef = react.useRef(0)
			const railViewportRef = react.useRef(0)
			const panRef = react.useRef(null)
			const suppressClick = react.useRef(false)
			const suppressTimer = react.useRef(0)
			const panStopRef = react.useRef(null)
			// 导轨最外层。触摸设备判"戳到外面了吗"和上面那次复核都要用它。
			const shellRef = react.useRef(null)
			// 卡片自己说"现在锁住"（名字改了还没定夺）。锁住期间**既不关也不换点** ——
			// 手一滑划过别的点就把刚敲的名字吞掉，是最气人的那种 bug。
			// 用 ref 不用 state：release 是个 useCallback([])，state 会让它一直拿到旧值。
			const locked = react.useRef(false)
			// 同理：release 是个 useCallback([])，直接闭包 canHover 会永远拿到第一帧那个值。
			const hoverable = react.useRef(true)
			hoverable.current = canHover
			const onLock = react.useCallback((value) => { locked.current = value === true }, [])
			// 「按住」= 别关卡片，**也别换目标**。
			//
			// ⚠️ restTimer 这一下是后补的，别删。卡片现在画在文档层（portal，见 cardAnchor），
			//    但鼠标从点走向卡片时仍会经过导轨的横向范围；卡片那边有 onMouseMove 阻止冒泡，
			//    这条管住"还没进卡片之前已经起了的表"——指针离开节点后 hover intent 不该换目标。
			//    John 报的原话是"鼠标已经在卡片上了，结果点到了卡片下的另一个结点，永远点不到卡片"。
			const hold = react.useCallback(() => {
				clearTimeout(closeTimer.current)
				clearTimeout(restTimer.current)
			}, [])
			// 卡片说"我不要了"（展开着点了外面）：计时器全撤、悬停清掉，整张卡当场消失
			const dismiss = react.useCallback(() => {
				clearTimeout(closeTimer.current)
				clearTimeout(restTimer.current)
				locked.current = false
				setHover(null)
			}, [])
			// ===== 给树留的那条带子（BAND）=====
			// 宿主把正文栏居中在聊天区里，两边各空一条；树只能挤在右边那条里。这里往聊天区右侧
			// 垫一段 padding（installBand），正文栏在剩下的宽度里重新居中 —— 右边就多出整条带子给树。
			// 宽度来自设置 railBand；拖分隔线时先用本地值跟手，松手才写设置。
			const [bandDrag, setBandDrag] = react.useState(null)
			// 松手后设置要绕宿主一圈才回来；这段时间本地值继续顶着，等设置真的变成那个数再放手 ——
			// 否则会先闪回旧宽度再跳到新的（John 报的）。宿主一直不回（写失败）就 3s 后放手。
			const [bandPending, setBandPending] = react.useState(null)
			react.useEffect(() => {
				if (bandPending === null) return undefined
				if (Math.round(Number(tuned.railBand)) === bandPending) {
					setBandPending(null)
					setBandDrag(null)
					return undefined
				}
				const timer = setTimeout(() => { setBandPending(null); setBandDrag(null) }, 3000)
				return () => clearTimeout(timer)
			}, [bandPending, tuned.railBand])
			const bandWant = bandDrag !== null ? bandDrag : Number.isFinite(tuned.railBand) ? tuned.railBand : BAND.fallback
			const band = bandWidth(bandWant, box === undefined ? undefined : box.width)
			const bandOn = box !== undefined && !!listState && !!current
			// 实际垫给宿主的宽度（带面板时比 band 更宽，见下面 bandEff）。同样用 ref 把早退之后算出的值递出来。
			const bandEffRef = react.useRef(0)
			bandEffRef.current = 0
			react.useEffect(() => {
				const px = bandEffRef.current
				return bandOn && px > 0 ? installBand(px) : undefined
			}, [bandOn, band, pane.hidden, pane.sessionId, outlines, echo, current, tick, readTick, box, scale, activeTurn, tuned])
			const release = react.useCallback(() => {
				if (locked.current) return
				// ⚠️ 触摸设备上这条**整个不能跑**。手指没有"移开"这个状态，可 iOS 在别处一戳
				//    会补发一串合成鼠标事件（含 mouseleave），计时器一旦起来，卡片会在手指
				//    还没够到 ＋ 的时候自己关掉。那边的关法是下面那个"戳到导轨外面去"。
				if (!hoverable.current) return
				clearTimeout(closeTimer.current)
				// ⚠️ 到点了**先复核鼠标到底在不在导轨上**，别一见 mouseleave 就关。
				//
				//    症状（John 报的）：卡片展开着，点一下"取消收藏"，卡片自己收起来了，有时还不收。
				//    原因：那一下会改版式 —— 收藏图标那排整个消失、导轨宽度也跟着变，
				//    而卡片是 translateY(-50%) 竖直居中的，变矮就意味着**内容在鼠标底下挪走了**。
				//    鼠标一动没动，浏览器照样派一个 mouseleave 过来，老写法当场起表、280ms 后关掉。
				//    这一类"自己点自己引发的布局跳动"在改图标、改颜色、拆支线时全都会发生。
				//
				//    复核要等到计时器到点再做：点击那一帧版式还没落定，当场量到的是旧的。
				//    还在导轨上就**接着等**（自己续一次表）—— 这样鼠标真走的时候照样关得掉，
				//    不会因为漏了一次 mouseleave 就永远挂在那儿。
				const tick = () => {
					if (locked.current) return
					if (overRail(shellRef.current, pointer.current)) {
						closeTimer.current = setTimeout(tick, 280)
						return
					}
					setHover(null)
				}
				closeTimer.current = setTimeout(tick, 280)
			}, [])
			// 只记鼠标位置，不做别的。被动监听，整页一个。
			react.useEffect(() => {
				if (typeof document === 'undefined') return undefined
				const track = (event) => { pointer.current = { x: event.clientX, y: event.clientY } }
				document.addEventListener('mousemove', track, { passive: true, capture: true })
				return () => document.removeEventListener('mousemove', track, true)
			}, [])
			// 滚轮滚树：只有鼠标在导轨里、而且树确实超出一屏时才拦（否则让滚轮照常滚聊天）。
			// 挂 document 捕获阶段，避免被 React 的 passive wheel 监听抢在前面滚走聊天区；
			// 行数/视口高度每次渲染写进 ref，所以监听只挂一次也不会读到旧值。
			react.useEffect(() => {
				if (typeof document === 'undefined') return undefined
				const onWheel = (event) => {
					const shell = shellRef.current
					const max = railScrollMaxRef.current
					if (shell === null || !(max > 0)) return
					const target = event.target
					if (target === null || target === undefined || typeof shell.contains !== 'function' || !shell.contains(target)) return
					event.preventDefault()
					const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? railViewportRef.current || 1 : 1
					const delta = Number.isFinite(event.deltaY) ? event.deltaY * unit : 0
					if (delta === 0) return
					clearTimeout(closeTimer.current)
					setHover(null)
					setRailScroll((value) => Math.max(0, Math.min(max, value + delta)))
				}
				document.addEventListener('wheel', onWheel, { passive: false, capture: true })
				return () => document.removeEventListener('wheel', onWheel, true)
			}, [])
			// 正在拖树/拖滚动条时组件被卸掉，要把 document 上的监听和 click 抑制计时器一起收掉。
			react.useEffect(() => () => {
				clearTimeout(suppressTimer.current)
				if (typeof panStopRef.current === 'function') panStopRef.current()
			}, [])
			react.useEffect(() => () => clearTimeout(closeTimer.current), [])
			react.useEffect(() => hideNativeRail(), [])
			react.useEffect(() => installStarAnimation(), [])
			// 动画只播一次：播完把标记摘掉，否则这颗星每重画一次就重播一次
			react.useEffect(() => {
				if (flash === null) return undefined
				const timer = setTimeout(() => setFlash(null), STAR_ANIM_MS)
				return () => clearTimeout(timer)
			}, [flash])
			react.useEffect(() => () => clearTimeout(restTimer.current), [])

			// 触摸设备上卡片怎么关：戳导轨以外的任何地方。
			// （鼠标那边靠 onMouseLeave + 280ms 计时器，手指上没有对应的东西。）
			// 锁住时不关 —— 名字改了还没定夺，和 release 一个规矩。
			react.useEffect(() => {
				if (canHover || typeof document === 'undefined') return undefined
				const away = (event) => {
					if (locked.current) return
					const shell = shellRef.current
					if (shell && typeof shell.contains === 'function' && shell.contains(event.target)) return
					clearTimeout(closeTimer.current)
					setHover(null)
				}
				// 捕获阶段：卡片里的按钮会 stopPropagation，冒泡阶段收不到。
				document.addEventListener('pointerdown', away, true)
				return () => document.removeEventListener('pointerdown', away, true)
			}, [canHover])

			// 导轨现在是全局常驻的（shell.overlay），所以必须自己判断"该不该露面"：
			// 量不到聊天区 = 用户不在会话界面（设置页/全局面板），收起来。
			// 组件本身不卸载，hover / box / 上一棵树都还在，切回来是瞬时的。
			if (!listState || !current || box === undefined) return null

			// 可见集 = 会话列表 减去 归档集（归档的会话仍留在 sessions.list 里，必须显式扣）
			const archived = new Set((workspaceState && workspaceState.archivedSessionIds) || [])
			const visible = new Set((listState.ids || []).filter((id) => !archived.has(id)))
			if (!visible.has(current)) visible.add(current)

			const shape = echo || (outlines && outlines.shape) || {}
			// ⚠️ 手里这份大纲是不是**这个目录**的。切到别的目录后、新数据到之前，`outlines` 还是上一个
			//    目录的（useOutlines 拉取期间保留旧数据，图才不闪空）——那份里当然找不到当前会话，
			//    不能拿它当"当前会话没有轮次"，更不能拿它建图。
			const fresh = outlines !== undefined && outlines.cwd === cwd
			// 子代理分叉的可见性：它自己不在侧栏可见集里，但父链上能到一个可见会话时要画出来（只读）。
			// 带防环 guard，手改坏的 parentId 不会在这里转圈。
			if (fresh && Array.isArray(outlines.sessions)) {
				const sessionById = indexOf(outlines.sessions)
				for (const session of outlines.sessions) {
					if (session === null || typeof session !== 'object' || visible.has(session.id)) continue
					if (isSubagentFork(session) && reachesVisibleAncestor(session, visible, sessionById)) visible.add(session.id)
				}
			}
			const picked = fresh ? conversationOf(visibleTree(outlines.sessions || [], visible), current, shape.groupOf) : []

			// ⚠️ 新分支会先出现在会话列表里、后出现在 /outlines 里（拉取有 120ms 防抖），
			//    这中间 picked 是空的。直接 return null 会让整条导轨**整个消失再冒出来**，
			//    比"颜色晚 100ms 更新"难看得多 —— 所以拿上一棵树顶着，数据到了自然换掉。
			//    但只许拿**同一个目录**的上一棵顶：切到别的目录（另一组对话）还顶着旧树，就是
			//    John 报的"完全是另一组对话了，树还显示着原来的那颗"。而且拉取**出了错**也不许顶 ——
			//    顶着的话错误被整棵旧树盖住，看起来像树卡住了，其实是 host 那边一直在报错。
			// 「跑完了你没在看」是宿主会话列表上的事（completed），大纲里没有 —— 建图前抄一份过去，
			// graph.js 据此把那条分支的最后一轮标成未读（绿点）。
			// 「在跑」host 的大纲里有一份（collect.js），但 0.2 宿主的实时状态在会话列表那张表上（withStatus 并进去的）——
			// 两边取或，开岔路要不要拦、删除要不要带 stopActivity 看的都是它。
			const marked = picked.map((item) => Object.assign({}, item, {
				completed: (listState.byId[item.id] || {}).completed === true,
				running: item.running === true || (listState.byId[item.id] || {}).running === true,
			}))
			let graph
			try {
				graph = picked.length > 0 ? buildGraph(marked, current, cutSet(shape.detached, picked), shape.adopted, treeOfSession(picked, shape.groupOf, current)) : undefined
			} catch (error) {
				warn('建图失败，先拿上一棵顶着', error)
			}
			const failed = outlines !== undefined && outlines.error !== undefined
			if (graph !== undefined) lastGraph.current = { cwd, graph }
			else if (!failed && lastGraph.current !== undefined && lastGraph.current.cwd === cwd) graph = lastGraph.current.graph
			// 一棵树都没有、而且宿主那边报了错 → 说一声，别整条导轨静悄悄消失
			if (graph === undefined) {
				if (!failed) return null
				return h('div', {
					style: { position: 'fixed', right: '14px', top: `${box.top + Z.pad}px`, zIndex: 40, maxWidth: '220px', pointerEvents: 'none',
						font: '11px/1.5 -apple-system,"Segoe UI","PingFang SC",sans-serif', color: C.muted, whiteSpace: 'pre-wrap' },
				}, `对话树拉不到数据：${outlines.error}`)
			}

			// ===== 右侧分支面板要展示的分支（节点 = 非当前会话的节点）=====
			// 同一会话可能在一棵树上出现多次：只认第一次，保持图序。
			const branchRecords = branchesList(outlines)
			const recordOf = new Map(branchRecords.map((record) => [record.id, record]))
			const branchBySession = new Map()
			for (const node of graph.nodes) {
				if (node.session === undefined || node.session === null || node.session.id === current) continue
				const id = node.session.id
				if (branchBySession.has(id)) continue
				const record = recordOf.get(id)
				const subagent = isSubagentFork(node.session) && record === undefined
				branchBySession.set(id, {
					sessionId: id,
					badge: record !== undefined ? '追问' : subagent ? '子对话' : '分支',
					record,
					title: node.session.title,
					isSubagent: subagent,
				})
			}
			const hasBranches = branchBySession.size > 0
			const branchOrder = [...branchBySession.values()]
			// 默认选中：优先 open 的追问，按切点/轮次倒序；其次是别的追问；最后是图序最后一个普通/子代理分支。
			const openCheckouts = branchRecords
				.filter((record) => branchBySession.has(record.id) && (record.status === undefined || record.status === 'open'))
				.sort((a, b) => {
					const turnOf = (record) => (Number.isInteger(record.anchorTurn) ? record.anchorTurn : Number.isInteger(record.cutTurn) ? record.cutTurn : -1)
					return turnOf(b) - turnOf(a)
				})
			const otherCheckouts = branchRecords.filter((record) => branchBySession.has(record.id) && !openCheckouts.includes(record))
			const others = branchOrder.filter((item) => !recordOf.has(item.sessionId))
			let defaultId = null
			let defaultTurn = null
			if (openCheckouts.length > 0) {
				defaultId = openCheckouts[0].id
				defaultTurn = Number.isInteger(openCheckouts[0].anchorTurn) ? openCheckouts[0].anchorTurn : Number.isInteger(openCheckouts[0].cutTurn) ? openCheckouts[0].cutTurn : null
			} else if (otherCheckouts.length > 0) {
				const record = otherCheckouts[otherCheckouts.length - 1]
				defaultId = record.id
			} else if (others.length > 0) {
				defaultId = others[others.length - 1].sessionId
			}
			branchInfo.current = {
				ids: new Set(branchBySession.keys()),
				defaultId,
				defaultTurn,
			}

			// 【未读 → 读过】和上一帧比：上一帧还是 unread、这一帧成了 normal 的点，记下时刻。
			// 之后 READ_HOLD_MS 内照旧画成未读，再播一段"要变了"，最后颜色化成普通（见 hooks.js）。
			{
				const now = Date.now()
				const seen = new Set()
				for (const node of graph.nodes) {
					if (node.kind === 'unread') seen.add(node.key)
					else if (node.kind === 'normal' && wasUnread.current.has(node.key) && !readAt.current.has(node.key)) readAt.current.set(node.key, now)
				}
				wasUnread.current = seen
			}
			const phaseOf = (node) => (readAt.current.has(node.key) ? readPhase(readAt.current.get(node.key), Date.now()) : 'done')
			/** 这一帧该按什么角色画：读过没多久的仍按未读画。**画点的每一处都得用它**，别直接读 node.kind。 */
			const kindOf = (node) => {
				const phase = phaseOf(node)
				return phase === 'hold' || phase === 'fade' ? 'unread' : node.kind
			}
			void readTick // 只为让到点的那次 setReadTick 触发重画；值本身不用

			// 省略太远的节点。上限 = 0 时 elide 全留，下面这一整套退化成原来的画法。
			// 放在自诊断钩子前面，好让钩子能把"到底省了几个"一起倒出来。
			const view = elide(graph.nodes, anchorNode(graph.nodes, activeTurn), range.limit, range.mode)
			const rowOfNode = (node) => view.rowOf.get(node.depth)

			// 自诊断钩子：症状出现时在浏览器控制台敲 __dshTree() 就能把当时的真实状态倒出来。
			// 加这个是因为"某些点莫名变白"这类问题光看代码猜不出来，
			// 而每猜错一轮都要 John 重启一次。
			installDiagnostics({
				current, cwd, activeTurn, view, scale, tuned, settings, picked, archived,
				radiusText: `${range.text}（${range.spec.label}）`,
				nodes: graph.nodes,
				sessionCount: (listState.ids || []).length,
				sidebar: foldReport,
			})

			// 这棵树上画出来最宽的那个形状占多少像素 —— 列距按它留（见 railLayout）。
			// ⚠️ 扫的是**整棵树**，不是这一屏画出来的那几个。只扫可见的话，一颗星星滚进
			//    省略窗口、又滚出去，列距就会跟着变，所有节点的横坐标都跟着跳。
			// ⚠️ 鱼眼的缩放不算进来：它只会把点画小，撑宽列的永远是没被淡化的那个。
			// ⚠️ 自定义字**不按全宽算**，只按它缩成一个方块时的宽（= 框高）。按全宽算的话，一个节点
			//    挂个四字标签，整棵树每一列都跟着撑到那么宽（John 说的"像 Excel 改一格宽整列跟着改"），
			//    而字框真正的宽度由它那一行的空位决定（下面的 rowSlots），和列距无关。
			const widestOf = (size) => {
				let most = 0
				for (const node of graph.nodes) {
					const star = favorites.has(node.key) ? favShape(favIcons[node.key]) : undefined
					const shape = star === undefined ? shapeOf(kindOf(node), node.active, theme) : star
					const drawn = dotSizeOf(kindOf(node), size, 1)
					most = Math.max(most, shape.glyph !== undefined ? shapeHeight(shape, drawn) : drawnWidth(shape, drawn))
				}
				return most
			}
			// 树壳宽度只算**这一屏真画出来的节点**占到的列（`view.shown`）：省略窗口之外的分支列
			// 不占宽度。否则明明只画了 2 列，树壳还按整棵树的 7 列宽，节点贴着右缘、左边几列全空，
			// 面板/卡片与可见树之间就空出一大块（2026-12-18 用户报"缩略框和对话树之间有空隙"）。
			// 节点横坐标以右缘为锚（`railRight + railWidth - edge/2 - column*lane`），所以缩树壳
			// 不改任何节点的横坐标，动的只是树壳左边、面板和卡片；省略窗口随滚动变时树会"变宽/变窄"，
			// 面板跟着左/右让位 —— 这正是用户要的"对话树变宽的时候再往左挪缩略图"。
			const shownMaxColumn = [...view.shown].reduce((most, node) => Math.max(most, node.column || 0), 0)
			// 有分支时给列距一个下限，并把右侧面板的宽度一起算进带子。
			// 没有分支时保持旧布局：带宽、列距、命中区与原来逐像素一致。
			const minLane = hasBranches ? MIN_BRANCH_LANE : 0
			// 本屏可见树自身的宽度：无面板时带子按它 + 左右各一个 gap 收缩。
			const naturalRail = railLayout(box, scale, view.rows, shownMaxColumn, widestOf, Infinity, minLane).railWidth
			const paneWanted = hasBranches && bandWant > 0 && !pane.hidden
			// 面板宽度跟着带子自适应：带子越宽面板越宽。左右各留一个 gap，面板正好居中在
			// 分隔线与树之间。带子至少要装下 树 + 面板最小宽 + 左右留边 + 树左 gap。
			// 没有面板（没有分支，或面板被关掉）时对话区要铺满（用户 2026-12-19）：带子缩到
			// 只够树本身 + 左右留边，而不是继续按 railBand 占着几百像素的空带。
			const bandEff = paneWanted
				? bandWidth(Math.max(bandWant, naturalRail + PANE_MIN + 3 * Z.gap), box.width)
				: bandWidth(Math.min(bandWant, naturalRail + 2 * Z.gap), box.width)
			// 留了带子就只许在带子里长（John：树不在分隔线右边 = 没意义）；没留才用正文旁边的空当
			const room = paneWanted
				? Math.max(0, bandEff - 3 * Z.gap - PANE_MIN)
				: bandEff > 0 ? Math.max(0, bandEff - 2 * Z.gap) : railRoom(box)
			const { z, available, rowH, treeHeight, railWidth, lane, dotSize, xOf, yOf } = railLayout(box, scale, view.rows, shownMaxColumn, widestOf, room, minLane)
			bandEffRef.current = bandEff
			// 面板吃掉带子里除树和左右 gap 外的全部宽度（bandEff = railWidth + paneW + 3gap），
			// 所以带子一拖宽面板就跟着变宽，并且左右留白相等、位置恒居中。
			const paneW = paneWanted ? Math.max(0, bandEff - railWidth - 3 * Z.gap) : 0
			const paneShown = paneWanted && bandEff > 0 && paneW >= PANE_EMPTY_MIN
			// 选中的分支可能暂时不在图上（tail-ask 刚建、或大纲/列表先回来）：回退到账本与会话列表，
			// 保住标题、状态和「打开会话」；否则面板只能显示一个光秃秃的「分支」。
			const paneMetaOf = (id) => {
				if (id === null) return undefined
				const fromGraph = branchBySession.get(id)
				if (fromGraph !== undefined) return fromGraph
				const record = recordOf.get(id)
				const fromOutline = ((outlines && outlines.sessions) || []).find((item) => item !== null && item !== undefined && item.id === id)
				const fromList = (listState.byId && listState.byId[id]) || undefined
				const session = fromOutline !== undefined ? fromOutline : fromList
				const listed = session !== undefined || (Array.isArray(listState.ids) && listState.ids.includes(id))
				if (record === undefined && !listed) return undefined
				const subagent = session !== undefined && isSubagentFork(session)
				return {
					sessionId: id,
					// 当前会话自己也可以被选中（点主树节点先在这里定位轮次），它的徽标不叫「分支」。
					badge: id === current ? '当前' : record !== undefined ? '追问' : subagent ? '子对话' : '分支',
					record,
					title: session && typeof session.title === 'string' ? session.title : undefined,
					isSubagent: subagent,
				}
			}
			const paneBranch = paneMetaOf(pane.sessionId)
			// 列距被压过之后（横向放不下，见 railLayout 的 `room`），带框的字**按压完的列距重截**：
			// 框不许比列距宽，字装不下就少画几个加省略号。不这么做的话相邻两列的字框会叠在一起
			// （youli42 报的 issue #1）。布局那边（widestOf）仍按全宽算，空间够了列距自然会撑回去。
			// ⚠️ 这只是**不在这一屏上的字框**的退路；画出来的字框按下面 slotOf 给的那一行的空位截（T2）。
			const spanAt = (size) => glyphSpanFor(lane, z.laneGap, size)
			// 命中区宽度 = 列距：列被宽形状撑开时跟着撑，列距比 Z.hit 窄时也跟着收窄。
			const hitW = lane

			const parts = []

			// 先铺线。跨列的折角**必须先横后竖**：反过来的话从节点 2 岔到 4 的竖线
			// 会一路压过节点 3 再拐弯，看着像"经过 3 转个弯到 4"。
			const bar = (part, key) => h('span', {
				key,
				style: { position: 'absolute', left: `${part.left}px`, top: `${part.top}px`, width: `${part.width}px`, height: `${part.height}px`, background: part.color, opacity: part.alpha },
			})
			// ⚠️ 横段**先攒着**，等所有边都算完再交给 trimRuns 去重。
			//    同一个父节点的几个孩子，横段是一组同心嵌套的线段，靠父节点那一截会被画 N 遍 ——
			//    每层各带一个 opacity，叠出来就比别处黑，看着就是"横线一会粗一会细还上下起伏"
			//    （John 报的）。竖段各在各的列上，不会撞，直接画。
			const runs = []
			const line = (key, xFrom, xTo, yFrom, yTo, color, gapFrom, gapTo, alpha, active, sideFrom) => {
				const cut = segments(xFrom, xTo, yFrom, yTo, gapFrom, gapTo, sideFrom)
				for (const part of cut) {
					const piece = Object.assign({ key, color, alpha, active }, part)
					if (part.tag === 'hz') runs.push(piece)
					else parts.push(bar(piece, `${part.tag}${key}`))
				}
			}

			// 鱼眼：越靠近半径边界的点画得越小越淡
			const eyeOf = (node) => fisheye(view.dimOf.get(node))
			// 收藏的图标可换，所以让位量得按**它实际挑的那个形状**算，不能一律按五角星。
			// 挑了个十字（1.11 倍）却按星星（1.67 倍）让位，连线会在点外面凭空断一截。
			const starOf = (node) => (favorites.has(node.key) ? favShape(favIcons[node.key]) : false)
			// 极端压缩：列距压到比最窄的框 / 星星还窄时（railLayout 的下限只管圆点分得开），把整个
			// 形状**等比缩小**到塞得进列距，最小缩到一个普通圆点那么大 —— 这时它和圆点一样只剩
			// 两像素缝，但不再叠上隔壁列（issue #1 的极端情形）。没压时恒为 1，见 shrinkToLane。
			/** 这个点按什么形状画（`span` 只影响自定义字截到多宽）。 */
			const shapeAt = (node, span) => (favorites.has(node.key) ? favShape(favIcons[node.key], span) : shapeOf(kindOf(node), node.active, theme, span))
			/** 这一帧画多大（鱼眼缩过的直径）。 */
			const sizeOf = (node) => dotSizeOf(kindOf(node), dotSize, eyeOf(node).scale)

			// ===== 自定义字按"这一行"的空位摊开（BACKLOG T2，规则见 geometry.js 的 rowSlots）=====
			// 老规则按列距一刀切：列距一压，每个字框都只剩"列距 − 间隙"，2~4 个字全成「…」。
			// 这里把每一行当一条线段分给这一行上的节点：字框能向空着的格子借地方，
			// 但不压到同一行的邻居（圆点 / 星星原样留住自己那块）、不压到别人的岔路拐角。
			// 左边最远借到 railRoom 的边上（树没占满那条空当时，最左那列能往导轨外面借一点）。
			const slotOf = new Map()
			{
				const rows = new Map()
				const itemOf = new Map()
				for (const node of graph.nodes) {
					if (!view.shown.has(node)) continue
					const size = sizeOf(node)
					const base = shapeAt(node)
					const item = base.glyph !== undefined
						// 字框的核心：线从框的平边进出、不戳在圆角上
						? { glyph: true, x: xOf(node.column), core: shapeHeight(base, size) * GLYPH_RADIUS + 1, want: drawnWidth(base, size) }
						: { glyph: false, x: xOf(node.column), core: (drawnWidth(base, size) * shrinkToLane(drawnWidth(base, size), lane, z.laneGap, dotSize)) / 2 }
					item.coreL = item.core
					item.coreR = item.core
					if (item.want === undefined) item.want = 2 * item.core
					itemOf.set(node, item)
					const row = rowOfNode(node)
					if (!rows.has(row)) rows.set(row, [])
					rows.get(row).push({ node, item })
				}
				// 从这一行**经过**的竖线也算占位（1px 的核心）：不算的话字框会盖到别的分支的连线上，
				// 看着像线断在框里。只算竖线；横线只在父节点那一行，由上面"拐角"那条管。
				for (const node of graph.nodes) {
					if (!itemOf.has(node) || node.parent === undefined || !itemOf.has(node.parent)) continue
					const from = rowOfNode(node.parent)
					const to = rowOfNode(node)
					for (let row = from + 1; row < to; row += 1) {
						if (!rows.has(row)) continue // 这一行什么节点都没有，没人要借地方
						rows.get(row).push({ node: null, item: { glyph: false, x: xOf(node.column), core: 1, coreL: 1, coreR: 1, want: 2 } })
					}
				}
				// 自己的岔路拐角并进自己的核心：自己的框可以盖住它（线从框底下出去），邻居借不过来
				for (const node of graph.nodes) {
					const item = itemOf.get(node.parent)
					if (item === undefined || !itemOf.has(node) || node.column === node.parent.column) continue
					const corner = xOf(node.column)
					if (corner < item.x) item.coreL = Math.max(item.coreL, item.x - corner + 0.5)
					else item.coreR = Math.max(item.coreR, corner - item.x + 0.5)
				}
				const lo = Math.min(0, railWidth - room)
				for (const list of rows.values()) {
					if (!list.some((entry) => entry.item.glyph)) continue // 这一行没有字框，一切照旧
					const slots = rowSlots(list.map((entry) => entry.item), lo, railWidth, z.laneGap)
					list.forEach((entry, at) => {
						if (entry.node !== null && entry.item.glyph) slotOf.set(entry.node, slots[at])
					})
				}
			}
			/** 字最多摊几倍宽：画在这一屏上的字框按它那一行的空位算，别的退回按列距算。 */
			const spanFor = (node, size) => {
				const slot = slotOf.get(node)
				return slot === undefined ? spanAt(size) : glyphSpanFor(slot.left + slot.right, 0, size)
			}
			const fitOf = (node, size) => {
				const wide = drawnWidth(shapeAt(node, spanFor(node, size)), size)
				const slot = slotOf.get(node)
				return slot === undefined ? shrinkToLane(wide, lane, z.laneGap, dotSize) : shrinkToLane(wide, slot.left + slot.right, 0, dotSize)
			}
			/** 字框画出来多宽、相对圆心往哪边挪了多少（不是字框 → undefined）。连线的横段要从框边起。 */
			const boxOf = (node) => {
				const slot = slotOf.get(node)
				if (slot === undefined) return undefined
				const size = sizeOf(node)
				const width = drawnWidth(shapeAt(node, spanFor(node, size)), size) * fitOf(node, size)
				return { width, shift: boxShift(width, slot.left, slot.right) }
			}
			const reachOf = (node) => {
				const eye = eyeOf(node)
				// 缩小过的形状，连线也要多连一截过去 —— 缩放走 `grow` 那个口子，和鱼眼是同一回事
				return reachFor(kindOf(node), node.active, dotSize, theme, eye.scale * fitOf(node, sizeOf(node)), starOf(node))
			}

			const edge = (node) => {
				// 两头都在才连。只剩一头的那条边整个不画 —— 鱼眼的收尾靠点自己淡掉，
				// 再拖一截"通向空处"的线出来反而是个新的硬边界。
				if (!view.shown.has(node) || !view.shown.has(node.parent)) return
				const color = node.active ? fade(theme.currentColor, 0.6) : C.line
				// 线按**淡的那一头**走：亮点连着淡点时，线跟着亮会显得那个淡点还没退场
				const alpha = Math.min(eyeOf(node).alpha, eyeOf(node.parent).alpha)
				const xFrom = xOf(node.parent.column)
				const xTo = xOf(node.column)
				// 父节点是个摊开的字框：横段从框朝孩子那一侧的边起（不然线从字中间穿过去）
				const owner = boxOf(node.parent)
				const side = owner === undefined ? undefined : owner.width / 2 + (xTo < xFrom ? -owner.shift : owner.shift) + 1
				line(node.key, xFrom, xTo, yOf(rowOfNode(node.parent)), yOf(rowOfNode(node)), color, reachOf(node.parent), reachOf(node), alpha, node.active === true, side)
			}
			for (const node of edgeOrder(graph.nodes)) edge(node)
			// 去重之后再画。出来的横段互不重叠，所以 DOM 先后不再影响观感。
			for (const run of trimRuns(runs)) parts.push(bar(run, `hz${run.key}~${run.part}`))

			// 再画点
			for (const node of graph.nodes) {
				if (!view.shown.has(node)) continue
				const x = xOf(node.column)
				const y = yOf(rowOfNode(node))
				const isFocused = isFocusedNode(node, activeTurn)
				const isHover = hover !== null && hover.node === node
				// 选中高亮：分支选中时高亮整条分支（旧行为，默认选中的切点轮在分支自己图上可能没有节点）；
				// 当前会话选中时只高亮被点的那一个节点（主树整条路径都同属当前会话，不能全亮）。
				const turnMatches = pane.turn === null || pane.turn === undefined
					? node.entry === undefined
					: node.entry !== undefined && node.entry.turn === pane.turn
				const isSelected = !pane.hidden && pane.sessionId !== null && node.session !== undefined && node.session.id === pane.sessionId
					&& (pane.sessionId !== current || turnMatches)
				const eye = eyeOf(node)
				const size = dotSizeOf(kindOf(node), dotSize, eye.scale)
				// 追问分支的树徽标：问 / 并 / 丢 + 追问摘要（title）；已并回 / 已丢弃整体灰显。
				const badge = branchBadgeOf(node)
				const closedBranch = badge !== undefined && badge.dimmed === true
				// 滑上去就把淡出撤掉，但**不改尺寸** —— size 决定 left/top，一变就整个点跳一下，
				// transition 只过渡 transform/opacity，拦不住这种位移。放大交给已有的 scale(1.4)。
				const alpha = (isHover ? 1 : eye.alpha) * (closedBranch ? 0.45 : 1)
				// ⚠️ 点上**不再**挂 onMouseEnter。换目标一律走容器那一个 mousemove 做 hover intent，
				//    否则赶路途中压过的每个点都会抢走卡片 —— ＋ 就永远够不着（DESIGN.md §6）。
				const jump = () => (node.entry === undefined ? api.open(node.session.id) : api.jump(jumpTarget(node, current), node.entry.turn, node.entry.seq))
				// 点任意节点都先在右侧面板里定位（面板有分支才存在；当前会话的节点也进面板，
				// 面板显示当前会话的完整对话并高亮那一轮），再由面板的「跳到这轮/跳到对话」触发左侧 jump。
				// 没有分支 / 带子为 0 时右侧压根没有面板，保留原来的直接 jump（主节点）与两下点规则。
				const go = () => {
					// 拖树看头尾而已，松手后浏览器可能补一个 click —— 这一下不能当成点节点。
					if (suppressClick.current) {
						suppressClick.current = false
						clearTimeout(suppressTimer.current)
						return undefined
					}
					if (hasBranches && bandWant > 0) {
						paneStore.select(node.session.id, node.entry !== undefined && Number.isInteger(node.entry.turn) ? node.entry.turn : null)
						return undefined
					}
					if (canHover || tapNext(hover === null ? null : hover.node, node) === 'go') return jump()
					clearTimeout(restTimer.current)
					clearTimeout(closeTimer.current)
					setHover({ node, y })
					return undefined
				}
				// 收藏过的点整个换成黄色五角星。收藏和"角色"（普通/当前/压缩/空）正交，
				// 所以这里是**盖在上面**的一层：形状和颜色都让给 star，别的一概不动。
				const star = favorites.has(node.key) ? starSkin(isFocused, favIcons[node.key], favColors[node.key], theme, spanFor(node, size)) : undefined
				// 三角这类多边形、以及自定义的字，方框画不出来，得往里放东西
				const drawnShape = star === undefined ? shapeOf(kindOf(node), node.active, theme, spanFor(node, size)) : star.shape
				// 字框在自己那块地盘里可能不居中（贴着导轨右缘、或者邻居那边挤）：挪多少交给 glyphBoxStyle
				const placed = boxOf(node)
				const shape = placed === undefined || placed.shift === 0 ? drawnShape : Object.assign({}, drawnShape, { shift: placed.shift })
				const skin = star === undefined ? inkOf(kindOf(node), node.active, isFocused, theme) : star
				// 列距压到比这个形状还窄时等比缩小（见上面 fitOf）；没压时 drawn === size
				const drawn = size * fitOf(node, size)
				const badgeSize = Math.max(10, drawn * 0.7)
				parts.push(h('span', {
					key: `d${node.key}`,
					// 多智能体分叉只读 / 追问摘要：悬停文案说清楚分叉种类与状态
					...(badge === undefined ? {} : { title: badge.title }),
					...(isSelected ? { 'data-dsh-chat-tree-selected': '1' } : {}),
					style: Object.assign(
						{ position: 'absolute', left: `${x - drawn / 2}px`, top: `${y - drawn / 2}px`, cursor: 'pointer' },
						TAPPABLE,
						dotStyle(kindOf(node), node.active, isHover, drawn, isFocused, theme, alpha, star),
						// ⚠️ 这个键**每一帧都要在**（哪怕是 'none'）。只在播动画那一帧才加的话，
						//    下一帧 React 会把它当"属性没了"清空，而清空和赋 none 的时机差一帧，
						//    星星会抖一下（DESIGN.md §5 那条"key 集合必须恒定"的同一个坑）。
						//    收藏那一下的动画优先；没有的话看"读过之后要变了"那一段（readAnimation）。
						{ animation: starAnimation(flash, node.key) !== 'none' ? starAnimation(flash, node.key) : readAnimation(phaseOf(node), shape.poly !== undefined || shape.glyph !== undefined || shape.image !== undefined, shape.spin === true) },
						// melt 那一段：配色已经是普通的了，但让颜色化过去，别硬切。`transition` 本来就在 dotStyle 里，只是换值，key 集合不变。
						phaseOf(node) === 'melt' ? { transition: 'border-color .4s ease, background .4s ease, color .4s ease, transform .12s ease, opacity .12s ease' } : {},
						isSelected ? { boxShadow: '0 0 0 2px var(--dsw-alias-brand-primary)' } : {},
					),
					onClick: go,
				}, dotInside(shape, drawn, skin, (1.5 * drawn) / Z.dot, star === undefined && dashedOf(kindOf(node))), badge === undefined ? null : h('span', {
					key: 'badge',
					title: badge.title,
					style: {
						position: 'absolute', top: `${-badgeSize * 0.35}px`, right: `${-badgeSize * 0.45}px`,
						width: `${badgeSize}px`, height: `${badgeSize}px`, borderRadius: `${badgeSize / 2}px`,
						background: C.bg, border: `1px solid ${skin.ink}`, color: skin.ink, boxSizing: 'border-box',
						fontSize: `${Math.max(7, badgeSize * 0.6)}px`, lineHeight: `${badgeSize - 2}px`, textAlign: 'center',
						fontWeight: 600, pointerEvents: 'none', textDecoration: badge.struck ? 'line-through' : 'none',
					},
				}, badge.label)))
				// 透明加宽命中区：点很小，直接点很难中
				parts.push(h('span', {
					key: `hit${node.key}`,
					style: Object.assign({ position: 'absolute', left: `${x - hitW / 2}px`, top: `${y - rowH / 2}px`, width: `${hitW}px`, height: `${rowH}px`, cursor: 'pointer' }, TAPPABLE),
					onClick: go,
				}))
			}

			// 能合并进来的 / 已经合进来的别的对话。整棵树对整棵树，所以这里按树列。
			const all = visibleTree((outlines && outlines.sessions) || [], visible)
			const targets = mergeTargets(all, current, shape.groupOf)
			const here = treeOfSession(all, shape.groupOf, current)
			// 悬停的追问分支记录（找它的父会话，给并回面板明示目标）
			const hoverBranch = hover === null || hover.node.session === undefined
				? undefined
				: branchesList(outlines).find((branch) => branch.id === hover.node.session.id)
			const hoverBranchParent = hoverBranch === undefined
				? undefined
				: (outlines.sessions || []).find((session) => session.id === hoverBranch.parent)

			// 鼠标能落在哪些点上 —— 交给容器的 mousemove 做命中测试（见下面 hover intent）。
			const seats = graph.nodes
				.filter((node) => view.shown.has(node))
				.map((node) => ({ x: xOf(node.column), y: yOf(rowOfNode(node)), node }))
			const top = box.top + Z.pad
			// 贴着聊天区右缘。空间不够是靠上面压列距解决的（railRoom），不是靠挪位置。
			const right = railRight(box, railWidth, window.innerWidth)
			const height = available
			// 纵向滚动：行多到超过一屏（treeHeight > height）时能上下拖 / 滚轮看到头尾；
			// 不到一屏时保持原来的垂直居中。滚动只动树的内容层，详情卡跟着节点一起挪。
			const scrollMax = Math.max(0, treeHeight - height)
			const scrollY = Math.max(0, Math.min(scrollMax, railScroll))
			const treeTop = scrollMax > 0 ? -scrollY : Math.max(0, (height - treeHeight) / 2)
			railScrollMaxRef.current = scrollMax
			railViewportRef.current = height
			// 字框允许借到树左缘外（rowSlots 的 lo）；滚动裁切框也得跟着放宽左边，别把借出来的字裁掉。
			const viewLo = Math.min(0, railWidth - room)
			const thumbH = scrollMax > 0 ? Math.max(24, Math.min(height, (height * height) / treeHeight)) : 0
			const thumbTop = scrollMax > 0 ? (scrollY / scrollMax) * Math.max(0, height - thumbH) : 0
			// 树的纵向滚动条：贴在树左缘外侧，细轨 + 可拖的滑块；点轨道也能直接跳到那个位置。
			const scrollbar = scrollMax > 0 ? h('div', {
				key: 'scrollbar',
				'data-dsh-chat-tree-scroll': '1',
				title: '上下拖动查看对话树',
				style: { position: 'absolute', left: '-7px', top: 0, width: '6px', height: `${height}px`, pointerEvents: 'auto', cursor: 'pointer' },
				onPointerDown: (event) => {
					if (event.target !== event.currentTarget) return
					event.preventDefault()
					const rect = event.currentTarget.getBoundingClientRect()
					const travel = Math.max(1, height - thumbH)
					const want = ((event.clientY - rect.top - thumbH / 2) / travel) * scrollMax
					setRailScroll(Math.max(0, Math.min(scrollMax, want)))
				},
			}, h('div', {
				key: 'thumb',
				'data-dsh-chat-tree-thumb': '1',
				style: { position: 'absolute', left: '1px', top: `${thumbTop}px`, width: '4px', height: `${thumbH}px`, borderRadius: '2px', background: C.line, opacity: 0.9 },
				onPointerDown: (event) => {
					if (event.button !== undefined && event.button !== 0) return
					event.preventDefault()
					event.stopPropagation()
					const startY = event.clientY
					const startScroll = scrollY
					const travel = Math.max(1, height - thumbH)
					const move = (ev) => {
						const dy = ev.clientY - startY
						setRailScroll(Math.max(0, Math.min(scrollMax, startScroll + (dy / travel) * scrollMax)))
					}
					const up = () => {
						document.removeEventListener('pointermove', move)
						document.removeEventListener('pointerup', up)
						document.removeEventListener('pointercancel', up)
						panStopRef.current = null
					}
					document.addEventListener('pointermove', move)
					document.addEventListener('pointerup', up)
					document.addEventListener('pointercancel', up)
					panStopRef.current = up
				},
			})) : null

			const shell = h(
				'div',
				{
					// 这个记号只有一个用处：`isCovered` 打探针时认出"压在上面的是我自己"，
					// 否则导轨一压到探针上就会把自己判成被遮挡，然后来回闪。
					// ⚠️ 这个 ref **一定要挂上**。触摸设备上「戳到导轨外面去才关卡片」那条靠它认边界，
					//    ref 为 null 时那个判断整条落空，等于戳哪儿都算外面 —— 卡片上的 ＋ 永远按不出结果。
					ref: shellRef,
					[RAIL_MARK]: '1',
					style: { position: 'fixed', top: `${top}px`, height: `${height}px`, right: `${right}px`, width: `${railWidth}px`, zIndex: 40, pointerEvents: 'none' },
					onMouseLeave: release,
				},
				// 会话跑着时撤回记录读不了（见 src/host/rewind.js），树先按上一次读到的画，
				// 跑完自动重拉更正（hooks.js 的 rewindRetryDelay）。以前这里挂一个 ⏳ 提示，已去掉。
				// 树内容层的滚动裁切框：只截纵向溢出；横向放宽到字框允许借出去的最左位置。
				h(
					'div',
					{
						key: 'viewport',
						'data-dsh-chat-tree-viewport': '1',
						style: {
							position: 'absolute', left: `${viewLo}px`, top: 0,
							width: `${railWidth - viewLo}px`, height: `${height}px`,
							overflowY: scrollMax > 0 ? 'hidden' : 'visible',
							overflowX: scrollMax > 0 ? 'hidden' : 'visible',
							pointerEvents: 'none',
						},
					},
					h(
						'div',
						{
							key: 'tree',
							'data-dsh-chat-tree-content': '1',
							style: { position: 'absolute', right: 0, top: `${treeTop}px`, width: `${railWidth}px`, height: `${treeHeight}px`, pointerEvents: 'auto', cursor: scrollMax > 0 ? 'grab' : undefined },
							// 超过一屏时按住树内容上下拖（滚轮见上面的 wheel 监听）；详情卡在可视框外，不会被一起截走。
							onPointerDown: (event) => {
								if (event.button !== undefined && event.button !== 0) return
								if (!(scrollMax > 0) || panRef.current !== null) return
								const target = event.target
								if (target && typeof target.closest === 'function' && target.closest('[data-dsh-chat-tree-card]') !== null) return
								const startY = event.clientY
								const startScroll = scrollY
								const pan = { startY, startScroll, moved: false }
								panRef.current = pan
								const move = (ev) => {
									const dy = ev.clientY - startY
									if (!pan.moved && Math.abs(dy) <= 4) return
									pan.moved = true
									const max = railScrollMaxRef.current
									setRailScroll(Math.max(0, Math.min(max, startScroll - dy)))
								}
								const stop = () => {
									document.removeEventListener('pointermove', move)
									document.removeEventListener('pointerup', up)
									document.removeEventListener('pointercancel', up)
									panRef.current = null
									panStopRef.current = null
									if (pan.moved) {
										suppressClick.current = true
										clearTimeout(suppressTimer.current)
										suppressTimer.current = setTimeout(() => { suppressClick.current = false }, 250)
									}
								}
								const up = () => stop()
								document.addEventListener('pointermove', move)
								document.addEventListener('pointerup', up)
								document.addEventListener('pointercancel', up)
								panStopRef.current = stop
							},
							// 拖完松手，浏览器还会补一个 click；捕获阶段吞掉它，别点开某个节点。
							onClickCapture: (event) => {
								if (!suppressClick.current) return
								suppressClick.current = false
								clearTimeout(suppressTimer.current)
								event.preventDefault()
								event.stopPropagation()
							},
							// hover intent：整条导轨只有这一个 mousemove 在做命中。
							//   · 还没开卡片 → 碰到点就立刻开（要跟手）
							//   · 已经开着  → 每次移动都把计时器清掉；只有**停住** restMs 才换目标
							// 所以从点走到卡片上的 ＋ 全程不会被抢：只要手还在动，谁都抢不走。
							onMouseMove: (event) => {
								// ⚠️ 触摸设备上这个 handler 必须整个歇着。iOS 为了兼容老页面，会在每次
								//    点击**之前合成一个 mousemove**；它会当场把卡片开在被戳的那个点上，
								//    紧接着的 click 一看"卡片已经停在我身上"就直接跳走了 ——
								//    两下点的规矩当场作废，等于什么都没改。
								if (!canHover) return
								// 卡片锁住时谁都别想换点，但计时器还是要按住（不然它自己会关）
								if (locked.current) return hold()
								const rect = event.currentTarget.getBoundingClientRect()
								const at = nodeAt(seats, event.clientX - rect.left, event.clientY - rect.top, hitW, rowH)
								hold()   // 连"换目标"的表一起撤（见上面 hold 的注释）
								const want = hoverNext(hover === null ? null : hover.node, at)
								if (want === 'keep') return
								// ⚠️ x 也要记：详情卡的 x 仍沿用节点位置，但卡片锚点由 cardAnchor(railWidth) 固定（树右缘 + CARD_GAP，不随面板移动）
								const seat = () => setHover({ node: at, x: xOf(at.column), y: yOf(rowOfNode(at)) })
								if (want === 'now') seat()
								else restTimer.current = setTimeout(seat, Z.restMs)
							},
						},
						parts,
					),
				),
				scrollbar,
				h(Detail, {
						node: hover ? hover.node : null,
						y: hover ? hover.y + treeTop : 0,
						detachable: hover !== null && hover.node.canDetach === true,
						targets,
						// 合并：只要知道是哪两棵树就够了，不用指定接到哪个节点。
						// `group` 记在**被合并那棵树的树根会话**上，host 会顺带把指着它的人一起改指过来。
						onMerge: (target) => reshape(target.joined ? shapeOps.unmerge(target.root) : shapeOps.merge(target.root, here)),
						// 追问分支：并回 / 丢弃 / 重新打开；以及父会话标题与忙碌态（并回目标恒为父会话）
						parentTitle: hoverBranchParent ? hoverBranchParent.title || '未命名对话' : '主会话',
						mainBusy: hoverBranchParent ? hoverBranchParent.running === true : false,
						onMergeBranch: (node, turns) => api.mergeBranch({ branchId: node.session.id, nodes: turns, revision: (outlines && outlines.revision) || 0 }),
						onDiscardBranch: (node) => api.discardBranch({ branchId: node.session.id, revision: (outlines && outlines.revision) || 0 }),
						onReopenBranch: (node) => api.reopenBranch({ branchId: node.session.id, revision: (outlines && outlines.revision) || 0 }),
						// 接回去：撤销一次分离。剪点本身就是被剪的那个节点，原样发回去即可。
						onJoin: (node) => reshape(shapeOps.heal(node.key)),
						onDetach: (node) => {
							const at = cutPointOf(node)
							if (at !== undefined) reshape(shapeOps.cut(at.key))
						},
						// 删除 = 归档整条支线（tree.js 的 deletePlan）。宿主没有归档服务就不给按钮。
						canDelete: api.canArchive === true,
						// 删除一轮：不是归档整条分支，而是把这一轮从模型可见历史里遮掉。
						// 分支里最后一轮删完时服务端会顺手归档这条分支；当前正看着它的话先切走。
						canDeleteTurn: typeof api.deleteTurn === 'function',
						onDeleteTurn: async (node, plan) => {
							if (!plan || plan.blocked !== undefined) return undefined
							if (plan.willArchive === true && node.session.id === current) {
								const to = escapeFrom(node, { sessions: [node.session.id] }, (listState.ids || []).filter((id) => !archived.has(id)))
								if (to !== undefined) await api.open(to)
							}
							await api.deleteTurn({ id: node.session.id, turn: plan.turn })
							clearTimeout(closeTimer.current)
							setHover(null)
							checkoutStore.bump()
							return undefined
						},
						// 名单里有正在看的这条时**先切走**：宿主的当前会话一归档主视图就空了（escapeFrom 挑去处）。
						// 然后一条条归档（失败只告警），最后清掉悬停、催一次重拉。树上消失靠的是归档集
						// （archivedSessionIds）跟着宿主变，不用自己回显。
						onDelete: async (node, plan) => {
							if (!plan || plan.blocked !== undefined || !Array.isArray(plan.sessions)) return undefined
							if (plan.sessions.includes(current)) {
								const to = escapeFrom(node, plan, (listState.ids || []).filter((id) => !archived.has(id)))
								if (to !== undefined) await api.open(to)
							}
							await api.archive(plan.sessions, { stopActivity: plan.running === true })
							clearTimeout(closeTimer.current)
							setHover(null)
							checkoutStore.bump()
							return undefined
						},
						// 卡片贴着那个点放，不贴整棵树的左边 —— 岔路一多，主干那列的卡片会被甩出去老远
						anchor: cardAnchor(railWidth),
						railWidth, labels, hold, release, onLock, onDismiss: dismiss,
						favorites, favIcons, favColors,
						// 卡片上那颗 ☆ 用**这个点自己的**颜色，不是全局那个黄 ——
						// 不然改完颜色，树上变了、卡片上没变，看着像没生效。
						starInk: starSkin(false, undefined, hover === null ? undefined : favColors[hover.node.key], theme).ink,
						// 色板里「恢复默认」那一格画的就是它 —— 不给的话那一格是个看不出颜色的空圈
						defaultInk: starSkin(false, undefined, undefined, theme).ink,
						onRename: (key, value) => { writeLabel(key, value); setTick((value2) => value2 + 1) },
						onFavorite: (key, on) => {
							writeFavorite(key, on)
							setFlash({ key, on })
							setTick((value2) => value2 + 1)
						},
						onFavIcon: (key, want) => {
							writeFavIcon(key, want)
							setTick((value2) => value2 + 1)
						},
						onFavColor: (key, want) => {
							writeFavColor(key, want)
							setTick((value2) => value2 + 1)
						},
						onFork: (node) => {
							const action = branchAction(node)
							if (action === 'none') return undefined
							// 按钮那边已经灰掉了，这里再挡一次：键盘、脚本、以后加的别的入口都走这条路
							if (forkBlockedWhy(node) !== '') return undefined
							// 站在拆出去的树上、点的又是**前缀**上的节点（它仍属旧会话）：新会话按血缘会
							// 掉回旧树，得认领到这棵（issue #4，见 graph.js 的【认领】）。
							// 点的是子树里的节点就不用：它的父亲本来就在这棵树里。
							const claim = !isRootKey(graph.owner) && node.tree !== graph.owner ? shapeOps.adopt : undefined
							if (action === 'fresh') {
								// 新对话没有血缘，得登记进当前这棵树（merge）；站在拆出去的树上还要认领（adopt）
								return api.fresh(workspaceOf(workspaceState, node.session.id), node.session.cwd, (id) => {
									const patch = Object.assign({}, here ? shapeOps.merge(id, here) : {}, claim ? claim(id, graph.owner) : {})
									return patch.session === undefined ? undefined : reshape(patch)
								})
							}
							// ⚠️ 切点传这一轮的 turn/end，不是 turn/start（forkCutSeq 的说明）：0.2 宿主按精确切点抄，
							//    传 turn/start 新分支就只剩一个空壳轮，模型从上一轮接着记。
							return api.fork(node.session.id, forkCutSeq(node.entry), claim ? (id) => reshape(claim(id, graph.owner)) : undefined)
						},
					}),
			)
			// 右侧分支面板：居中在分隔线与树之间，宽度随带子（railBand）自适应。zIndex 39，压在树和卡片下面。
			const paneLive = pane.sessionId !== null && statuses && typeof statuses.get === 'function' ? statuses.get(pane.sessionId) : undefined
			const paneEl = paneShown && pane.sessionId !== null ? h(BranchPane, {
				key: 'branch-pane',
				api,
				sessionId: pane.sessionId,
				turn: pane.turn,
				running: paneLive === undefined ? undefined : paneLive.running === true,
				isCurrent: pane.sessionId === current,
				meta: paneBranch,
				title: paneBranch === undefined ? undefined : paneBranch.title,
				revision: (outlines && outlines.revision) || 0,
				left: box.right - bandEff + Z.gap,
				top: top,
				width: paneW,
				height: height,
			}) : null

			// 分隔线：带子的左缘，一条细线，按住左右拖。松手把宽度写进设置（railBand）。
			// 平时就画一根淡线（不然找不到 —— John 找了半天）；压上去变实，拖的时候变强调色。
			// ⚠️ 只在子对话面板真的显示时画（或正在拖时）：没有分支/面板关掉/窄到放不下面板时，
			//    带子还在、树还在，但这条线不画 —— 不妨碍布局，少一条看着像面板边框的线。
			// ⚠️ zIndex 要压在导轨（40）上面：树宽到带子左缘时，导轨那层 pointerEvents:auto 会把它整个盖住。
			const handleLine = (color, alpha) => `linear-gradient(to right, transparent 3px, ${color} 3px, ${color} 4px, transparent 4px)`
			const handle = paneShown || bandDrag !== null ? h('div', {
				key: 'band-handle',
				'data-dsh-chat-tree-handle': '1',
				title: `对话树占位 ${Math.round(bandEff)}px，拖动调整`,
				style: Object.assign({
					position: 'fixed', top: `${box.top}px`, height: `${box.height}px`, left: `${box.right - bandEff - 3}px`, width: '7px',
					zIndex: 41, cursor: 'col-resize', pointerEvents: 'auto',
					background: handleLine(bandDrag !== null ? C.accent : C.line), opacity: bandDrag !== null ? 1 : 0.45,
					transition: 'opacity .12s ease',
				}, TAPPABLE),
				onPointerEnter: (event) => { event.currentTarget.style.opacity = '1' },
				onPointerLeave: (event) => { if (bandDrag === null) event.currentTarget.style.opacity = '0.45' },
				onPointerDown: (event) => {
					event.preventDefault()
					const right = box.right
					const width = box.width
					const move = (ev) => setBandDrag(bandWidth(right - ev.clientX, width))
					const up = (ev) => {
						document.removeEventListener('pointermove', move)
						document.removeEventListener('pointerup', up)
						const final = Math.round(bandWidth(right - ev.clientX, width))
						setBandDrag(final)
						setBandPending(final)
						if (api.settings && typeof api.settings.set === 'function') {
							Promise.resolve(api.settings.set('railBand', final)).catch((error) => warn('占位宽度没存进设置', error))
						}
					}
					document.addEventListener('pointermove', move)
					document.addEventListener('pointerup', up)
				},
			}) : null
			return typeof document === 'undefined' ? null : portal(h('div', { key: 'dsh-chat-tree-root' }, paneEl, shell, handle), document.body)
		}

		// ===== pure.js =================================================

		/**
		 * 离线测试的出口。
		 *
		 * 浏览器半是个 `__ModuleLoader__` bundle，node 里没法直接 import，所以测试是这么干的：
		 * 塞一个假的 loader 和假的 react 骗 factory 跑完，再从 `exports.__pure` 把函数拿出来
		 * （见 test-kit.mjs）—— **测的是真代码，不是复制品**。
		 *
		 * 【加了新纯函数怎么办】往这张表里加一行。不加也能跑，只是测不到；
		 * 而测不到的代码，改坏了没有任何一条断言会响。
		 *
		 * 【组件也在这张表里】Detail / SettingsCard / Rail 这些画界面的也挂出去了 —— 测试用
		 * tests/kit/react-lite.mjs 那份极简 react 把它们真的挂起来、派事件、看结果
		 * （test-kit.mjs 的 `mount`）。所以"碰 react"不再是进不了这张表的理由；
		 * 真进不来的只剩直接 fetch 的那几处（net.js 会在 node 里没有 fetch 时抛）。
		 */

		const __pure = {
			// 选树、归组、节点上能做什么
			visibleTree, conversationOf, treeOf, treeOfSession, indexOf, keyOf, ROOT_KEY, rootKeyOf, isRootKey, shapeOps, reachesVisibleAncestor,
			// 两代宿主的会话列表差异：当前会话在哪、跑完未读在哪
			currentOf, withStatus,
			cutPointOf, cutSet, branchAction, forkBlockedWhy, forkCutSeq, isBranchHead, mergeTargets, blockedWhy, jumpTarget, isFocusedNode, workspaceOf,
			// 删除 = 归档整条支线：删哪些、为什么删不了、删之前先切到哪
			deletePlan, deleteBlockedWhy, deleteTurnPlan, deleteTurnAsk, escapeFrom,
			// 图
			buildGraph, elide, fisheye, FADE, anchorNode,
			// 追问分支：分叉种类、共享刷新 store、占位行 / 尾部入口
			branchKindOf, isSubagentFork, checkoutBadgeOf, branchBadgeOf, isTreeActionBlocked, branchesList, mergesList, checkoutStore, ownsLastTurn, pendingRowsFor, pendingText, PendingRow, AskTail, MergedTail, askErrorText, mergedTailItems,
			// 选中文字引用追问：目标判定与错误文案
			quoteTargetOf, quoteAskErrorText,
			// 左侧会话列表怎么折：算座位的纯函数，以及往宿主行上贴记号的那半（测试用假 DOM 喂它）
			applyFold, clearFold, foldReport, FOLD_ATTR, FOLD_BUTTON, branchIdsOf, sessionIdOf, unitOf, useSidebarHide,
			// 画
			dotStyle, inkOf, fade, shapeSpec, shapeOf, shapeBox, drawnWidth, shapeHeight, polyPoints, polyProps, roleOf, dashedOf, dotSizeOf,
			// 形状怎么算出来的：面积、按面积配齐的放大倍数、正 n 边形、十字
			polyArea, growOf, regularPoly, crossPoly,
			SHAPES, THEME, ROLES, CUSTOM, PICTURE, ICON_EDGE,
			// 自定义字：上限、占几倍宽、该用多大字号
			GLYPH_STORE_MAX, GLYPH_MIN_SCALE, GLYPH_FIT_EM, glyphFit, glyphSpanFor, spanOf, RARE_SHAPES, PICK_SHAPES, GLYPH_SPAN, GLYPH_PAD_X, GLYPH_PAD_Y, GLYPH_BOX, GLYPH_RADIUS, glyphGrow, glyphFont, emWidth, glyphEm, glyphBoxStyle,
			// 收藏：五角星的形状、配色、以及点下去那一下的动画
			STAR, STAR_COLOR, starPoly, starSkin, starAnimation, STAR_ANIM, STAR_ANIM_MS, favShape,
			// 一个色值，按底色自己调明度 —— 明暗两边不再各写一版
			BACKDROP, CONTRAST_MIN, FILL_ALPHA, readable, onAccent, paint, relLuminance, contrastRatio, hexToHsl, hslToHex, fitContrast,
			// 节点上的用户标注（改名 / 收藏）
			readLabels, writeLabel, readFavorites, writeFavorite, nextFavorites,
			readFavIcons, writeFavIcon, nextFavIcons,
			readFavColors, writeFavColor, nextFavColors, isColor,
			// 详情卡里能离线测的那两件事：改没改过、这一下是不是输入法在拼字
			isDirty, isComposingKey, keepsCard, clampGlyph,
			// 焦点被宿主抢走时抢不抢回来
			shouldRefocus, LEAVE_MS, CARD_MARK, FAV_COLORS, FAV_SHAPES, FAV_DROP, PICK, GAP, favSwatch,
			// 配色与明暗
			PALETTE, paletteOf, themeFrom, isDark, isHex, hexOf,
			// 几何
			reachFor, segments, edgeOrder, nodeAt, hoverNext, railLayout, railRight, railRoom, shrinkToLane, trimRuns, MIN_RUN, cardAnchor, CARD_GAP, rowSlots, boxShift,
			// 版式上的共处：正文栏右缘在哪、聊天是不是被别的插件盖住了、容器里挂的是不是别的页签
			contentRightOf, isCovered, otherViewShown, RAIL_MARK,
			// 指针：能不能悬停、手指戳一下算什么、WebKit 上必须补的那几条样式
			tapNext, hasHover, overRail, watchViewport, TAPPABLE, NO_ZOOM,
			// 撤回的重拉节奏；会话列表的指纹（0.2 宿主上 updatedAt 不跟回答走，得把 running 算进去）；跑完之后的补拉
			isRewindPending, rewindRetryDelay, listStamp, runningCount, settleDelay, tagOutlines,
			// 现在看到的是第几轮：按位置挑，以及点击之后的钉住
			pickActiveTurn, pinActiveTurn, unpinActiveTurn, pinnedTurn, settlePin, nudgePin, PIN_SLACK, PIN_SETTLE_MS,
			// 未读节点读过之后的三段式节奏
			readPhase, readAnimation, nextReadBoundary, READ_ANIM, READ_HOLD_MS, READ_FADE_MS, READ_MELT_MS,
			// 设置（SETTINGS_NS 同时是 0.2 宿主眼里的 entry id，测试要核它）
			SETTINGS_NS, settingsStore, stepText, layerText, scaleText, scaleZ, STEPS, LAYERS, SCALES, RADIUS, DEPTH, SCALE, FIELDS, ROWS, Z, C,
			// 给树留的带子：档位、读数、实际宽度的夹法、往宿主 DOM 上垫 padding 的那段样式
			BAND, BANDS, bandText, bandWidth, installBand,
			VISIBLE, isMode, visibleRange, stepsAway, layersAway,
			// 组件：离线测试用 react-lite 挂起来测交互（tests/test-card.mjs 是例子）
			Detail, BranchMergePanel, checkoutErrorText, NameField, FavIconRow, HexField, MergeList, SettingsCard, Rail,
			// genui 缩略图适配口：adapter 登记、surface 构造
			GENUI_SURFACE, createGenuiHost, genuiHost, genuiSurface,
			// 缩略图富回答：宿主 MarkdownText 是 memo 组件对象，不能按 typeof function 认
			markdownComponentOf,
			// 右侧分支面板
			BranchPane, highlightParts, searchTurns, useConversation, usePane, clearConversationCache, CONVERSATION_CACHE_MAX, paneStore,
			subViewOf, subConversationsOf, openTargetOf, BranchesTab,
			MIN_BRANCH_LANE, PANE_MIN, PANE_EMPTY_MIN,
		}

		// ===== apply.js ================================================

		/**
		 * 装配：宿主 API 的转调层 + 往 slot 上挂组件。
		 *
		 * 这是浏览器半唯一碰宿主服务（`ctx.sessions` / `ctx.slots` / `ctx.workspaces`）的地方，
		 * 别处一律只用下面这个 `api` 对象。插件自己不碰会话数据，全是转调。
		 */

		const inject = ['slots', 'sessions', 'workspaces']

		/**
		 * 转调宿主 API 的统一外壳：**出了事只告警，绝不让异常冒到 React 渲染里去**。
		 *
		 * 导轨是常驻组件，一个没接住的异常就是整条导轨白屏 —— 而它只是个旁观者，
		 * 宿主 API 哪次抽风都不该由它来陪葬。
		 * @param what - 人话，说清楚是哪件事没成
		 * @param run - 真正要干的事
		 * @returns run 的结果；失败就是 undefined
		 */
		async function attempt(what, run) {
			try {
				return await run()
			} catch (error) {
				warn(what, error)
				return undefined
			}
		}

		/**
		 * 插件体。
		 * @param ctx - 浏览器根 context
		 */
		// 追问分支写操作成功后统一 bump 共享刷新信号（失败不 bump，错误原样抛给调用方）
		const bumped = (reply) => {
			checkoutStore.bump()
			return reply
		}

		function apply(ctx) {
			// ===== 两代宿主在浏览器半的三处分岔（DESIGN.md「宿主 0.2：浏览器半的三处搬家」）=====
			//
			// 0.1.5 的"当前会话 / 打开会话 / 跑完未读"全在 `ctx.sessions` 上；0.2（桌面版起）
			// 拆到了三个服务：当前会话看列表项的 `retainedBy.mainView`（tree.js 的 currentOf），
			// 打开会话是 `uiWorkspace.openSession`，跑完未读是 `uiSession.sessionStatus`。
			// 这两个服务都用 `ctx.inject` 可选地接：0.1.5 没有它们，回调永远不跑，走老路。
			// **认服务，不认版本号** —— 宿主哪天把这几样搬回来，这里一行都不用改。
			const hosted = { open: undefined, status: undefined }
			// 状态表的订阅者。Rail 装上时服务可能还没到，所以订阅先记在这儿，服务到了再接过去并通知一次。
			const statusFans = new Set()
			const tellStatusFans = () => {
				for (const fn of [...statusFans]) fn()
			}
			try {
				ctx.inject(['uiWorkspace'], (scoped) => {
					hosted.open = (id) => scoped.uiWorkspace.openSession(id)
				})
				ctx.inject(['uiSession'], (scoped) => {
					hosted.status = scoped.uiSession.sessionStatus
					scoped.effect(() => hosted.status.subscribe(tellStatusFans), 'dsh-chat-tree: 会话状态转发')
					tellStatusFans()
				})
			} catch (error) {
				warn('接 0.2 宿主的会话服务失败，按 0.1.5 的路走', error)
			}
			// 把通用 sidechat 服务挂给 genui：缩略面板里声明的 surface 由 genui 的
			// SidechatSurface adapter 接管（dsh-ui 围栏 → 交互组件，动作经 api.sendTo 发回分支）。
			// 没装 genui 时没人调 registerSidechatSurfaceAdapter，服务对象无害；测试假 ctx 没 provide。
			if (typeof ctx.provide === 'function') {
				try {
					ctx.provide('genuiSidechat', genuiHost.service)
				} catch (error) {
					warn('提供 genuiSidechat 服务失败，缩略图将不接管 dsh-ui 围栏', error)
				}
			}
			/**
			 * 切到某条会话：有 `uiWorkspace` 就走它，否则走 0.1.5 的 `sessions.open`。
			 * @param id - 会话 id
			 */
			const open = (id) => (hosted.open !== undefined ? hosted.open(id) : ctx.sessions.open(id))

			const api = {
				list: ctx.sessions.list,
				workspaces: ctx.workspaces.list,

				/**
				 * 每条会话的实时状态（0.2 宿主：`Map<id, {running, completionUnread}>`），
				 * 用来标"别的分支跑完了你还没看"。0.1.5 没有这张表（那时 `completed` 就在列表项上），
				 * 快照永远 undefined。做成转发器而不是直接放服务：Rail 拿到 api 时服务可能还没到。
				 */
				status: {
					getSnapshot: () => (hosted.status === undefined ? undefined : hosted.status.getSnapshot()),
					subscribe: (fn) => {
						statusFans.add(fn)
						return () => statusFans.delete(fn)
					},
				},

				/** 切到某条会话。 */
				open: (id) => attempt('打开会话失败', () => open(id)),

				/** 切到某条会话并滚到第 `turn` 轮。 */
				jump: (id, turn, seq) =>
					attempt('跳转失败', async () => {
						open(id)
						const binding = ctx.sessions.binding(id)
						if (binding && binding.session && typeof binding.session.loadThrough === 'function') {
							await binding.session.loadThrough(seq)
						}
						await new Promise((resolve) => setTimeout(resolve, 60))
						const row = document.querySelector(`[data-chat-turn="${turn}"]`)
						if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'start', behavior: 'smooth' })
						// 末尾几轮都短时滚不到那么远（容器到底了），按位置算会判成更靠后的那轮 ——
						// 你点的是哪轮树上就亮哪轮，直到你自己再滚动（见 hooks.js 的钉住那段）。
						pinActiveTurn(turn)
					}),

				/**
				 * 在某一轮之后开岔路。**故意只有一行有效逻辑** —— 原生 fork 的两个缺陷
				 * 由 host 半在 `agent/created` 里接管，在这儿补会被原生分支按钮绕过。
				 *
				 * `born(id)` 在新会话建好、**切过去之前**跑：Rail 用它把"在拆出去那棵树的前缀上
				 * 开的分支"认领到那棵树。要赶在 open 之前 —— open 之后导轨立刻按新会话重画，
				 * 认领还没落地的那一帧画的就是旧树。
				 * @returns 新会话 id
				 */
				fork: (id, atSeq, born) =>
					attempt('开分支失败', async () => {
						const made = await ctx.sessions.fork({ sessionId: id, atSeq, increaseTitle: true })
						if (typeof born === 'function') await born(made)
						open(made)
						return made
					}),

				/**
				 * 在同一棵树里新开一条对话。
				 *
				 * ⚠️ 新会话归到哪个工作区看的是 `workspaceId`，**不是 cwd**：侧栏按
				 *    workspace.sessionIds 这张显式成员表分组，只传 cwd 建出来的会话谁都不认领，
				 *    于是掉进"未分组"。宿主自己的新建按钮就是 create({ workspaceId })。
				 *    查不到归属时才退回 cwd（至少工作目录是对的）。
				 *
				 * `born(id)` 同 fork：登记进当前这棵树 —— 这是"空节点底下能有好几条对话"的唯一来源。
				 * dsh 不给新建会话任何父子关系，不自己记就永远各自成树。补丁由 Rail 拼
				 * （`shapeOps.merge`，站在拆出去的树上时再加一条 `shapeOps.adopt`）。
				 * @returns 新会话 id
				 */
				fresh: (workspaceId, cwd, born) =>
					attempt('新建对话失败', async () => {
						const id = await ctx.sessions.create(workspaceId ? { workspaceId } : cwd ? { cwd } : {})
						if (typeof born === 'function') await born(id)
						open(id)
						return id
					}),

				/**
				 * 宿主有没有"归档会话"这个服务。两代都有 `ctx.workspaces.archiveSession`，但认服务不认版本号：
				 * 没有它卡片就整个不画删除按钮（删除 = 归档整条支线，见 tree.js 的 deletePlan）。
				 */
				canArchive: typeof ctx.workspaces.archiveSession === 'function',

				/**
				 * 归档一批会话（卡片上的「删除」）。**一条条归，哪条失败只告警、不拦后面的** ——
				 * 删一条支线删到一半停下来，比全删了或全没删更难解释。
				 *
				 * `stopActivity`：0.2 宿主上归档正在跑的会话会被拒（`workspace/session-active`），
				 * 带上它宿主先停掉那一轮；0.1.5 没有这个选项，多传一个参数无害。
				 * @param ids - 会话 id（`deletePlan` 给的名单）
				 * @param options - `{stopActivity}`
				 * @returns 真归档掉的条数
				 */
				archive: async (ids, options) => {
					let done = 0
					for (const id of ids || []) {
						const ok = await attempt(`归档会话 ${id} 失败`, async () => {
							await ctx.workspaces.archiveSession(id, options && options.stopActivity === true ? { stopActivity: true } : {})
							return true
						})
						if (ok === true) done += 1
					}
					return done
				},

				/**
				 * 删除某一轮对话。宿主会在 surface 里遮掉这一轮，并返回是否顺手归档了空分支。
				 * @param payload - `{id, turn}`
				 * @returns `{id, turn, deleted, archived, remaining}`
				 */
				deleteTurn: (payload) => postJson('/turn/delete', payload),

				/**
				 * 改树形关系。补丁一律由 `shapeOps` 造（见 tree.js），别自己拼字段。
				 * @param patch - `shapeOps.*` 的产物
				 * @returns 打完补丁的完整形状；失败是 undefined（调用方据此决定要不要回显）
				 */
				reshape: (patch) => attempt('改树形失败', () => postJson('/shape', patch)),

				/** 右侧面板：读一条分支自己的完整对话。 */
				conversation: (id) => getJson('/conversation', { id }),

				/**
				 * 把一条消息发进某条会话（缩略图里 genui 组件的动作回传用）。
				 * 走宿主 0.2 的会话上下文 `sessions.scope(id).get('conversation').send(text)`，
				 * 与 genui 自己往 sidechat 发消息是同一条路；老宿主没有 scope 就直接报错。
				 */
				sendTo: async (id, text) => {
					const scoped = typeof ctx.sessions.scope === 'function' ? ctx.sessions.scope(id) : undefined
					const conversation = scoped && typeof scoped.get === 'function' ? scoped.get('conversation') : undefined
					if (!conversation || typeof conversation.send !== 'function') throw new Error('当前宿主没有会话发送接口')
					await conversation.send(text)
				},

				/**
				 * 追问分支的写接口。成功即 checkoutStore.bump()（共享刷新信号）——
				 * 并回 / 丢弃 / 重新打开不改会话列表，不 bump 的话 /outlines 不会重拉。
				 * 失败原样抛给调用方（界面要在原地显示错误码），不吞。
				 */
				checkout: (body) => postJson('/checkout', body).then(bumped),
				quoteAsk: (body) => postJson('/quote-ask', body).then(bumped),
				resend: (body) => postJson('/checkout/resend', body).then(bumped),
				mergeBranch: (body) => postJson('/branch/merge', body).then(bumped),
				discardBranch: (body) => postJson('/branch/discard', body).then(bumped),
				reopenBranch: (body) => postJson('/branch/reopen', body).then(bumped),
			}

			api.settings = settingsStore(ctx)

			// 自诊断钩子（window.__dshTree）是 Rail 每帧覆盖上去的，**它是个全局变量，
			// 没人替我们收**。插件被停用之后还留在那儿的话，敲出来的是停用那一刻的陈年数据，
			// 而看的人完全不知道它已经不更新了 —— 调试工具骗人比没有更糟。
			ctx.effect(() => () => {
				if (typeof window !== 'undefined') delete window.__dshTree
			}, 'dsh-chat-tree: 自诊断钩子')

			// ⚠️ 必须挂 `shell.overlay`，**不能**挂 `conversation.session.*`。
			//    宿主把 conversation.session.header.utilities 声明成 `scope: 'session'`
			//    （见 dsh-client-ui-conversation 的 slot 注册），切会话时整个 session 子树
			//    连同我们的组件一起卸载重挂：box / activeTurn / 缓存的树全部清零，outlines
			//    还要重新 fetch —— 导轨真的会"消失再出现"，机器越卡越明显。
			//    shell.overlay 是 `scope: 'root'`，由 AppFrame 常驻渲染，切会话只是 current 变了。
			ctx.effect(
				() =>
					ctx.slots.inject('shell.overlay', () =>
						ctx.slots.register({ name: 'shell.overlay', id: 'dsh-chat-tree', order: 90, inject: () => ({ api }) }, Rail),
					),
				'dsh-chat-tree: rail',
			)

			// 回答尾部：追问入口 + 并回占位行（同一个 turnTail 槽位条目）。
			ctx.effect(
				() =>
					ctx.slots.inject('conversation.chat.turnTail', () =>
						ctx.slots.register({ name: 'conversation.chat.turnTail', id: 'dsh-chat-tree/ask', inject: (sessionId) => ({ sessionId, api }) }, AskTail),
					),
				'dsh-chat-tree: ask',
			)

			// 选中助手回复后的「引用文本追问」。原生选区浮层没有多动作 API，只能挂 DOM。
			ctx.effect(() => installQuoteAsk(api), 'dsh-chat-tree: quote-ask')

			// 设置卡片。两代宿主挂的地方不同（DESIGN.md「设置：两代宿主」）：
			//   · 0.1.5：设置 → 插件 → 插件配置，一个 `<ul>` 按 namespace 派发
			//     `settings.plugin.item`。host 没注册 namespace 的话宿主根本不会派发这个 key，静默缺席。
			//   · 0.2（桌面版起）：那个插槽没了，宿主按 Config 在插件管理页自动出一张表单（能用，
			//     但没有色板和形状预览）。我们另外在设置导航里挂一节「对话树」（`settings.section`），
			//     还是原来那张卡。哪代宿主就走哪条：认服务，不认版本号。
			try {
				ctx.inject(['settingsScope'], (scoped) =>
					scoped.slots.inject('settings.plugin.item', () =>
						scoped.slots.register({ name: 'settings.plugin.item', key: SETTINGS_NS, inject: () => ({ store: api.settings }) }, SettingsCard),
					),
				)
				ctx.inject(['configForms'], (scoped) =>
					scoped.slots.inject('settings.section', () =>
						scoped.slots.register(
							{ name: 'settings.section', id: SETTINGS_NS, order: 60, label: () => '对话树', inject: () => ({ store: api.settings, section: true }) },
							SettingsCard,
						),
					),
				)
			} catch (error) {
				warn('设置卡片注册失败', error)
			}

			// better-sidebar（可选插件，装了才露面）的「子对话」页签：把当前会话所在树的
			// 追问 / 普通分支 / 多智能体子对话列出来，点一条直接跳过去。
			// `betterSidebar` 服务晚到也没关系（cordis inject 等它）；没装这个插件就永远不触发。
			// 注册失败只告警，绝不能让 dsh-chat-tree 自己起不来。
			try {
				ctx.inject(['betterSidebar'], (scoped) => {
					scoped.effect(() => {
						try {
							return scoped.betterSidebar.registerTab({
								id: 'dsh-chat-tree:branches',
								title: () => '子对话',
								description: () => '当前会话的追问分支、普通分支和多智能体子对话，点一条直接跳过去',
								order: 50,
								single: true,
								// 一棵小树：一个根、三条分支，中间一个亮着的当前点。
								icon: (size) => h('svg', {
									width: size || 14, height: size || 14, viewBox: '0 0 16 16',
									fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
									strokeLinecap: 'round', strokeLinejoin: 'round',
								},
									h('path', { d: 'M8 1.5v3.2' }),
									h('path', { d: 'M8 4.7 3.6 8M8 4.7 12.4 8' }),
									h('circle', { cx: '8', cy: '1.8', r: '1.3', fill: 'currentColor', stroke: 'none' }),
									h('circle', { cx: '3.6', cy: '10.2', r: '2.1' }),
									h('circle', { cx: '12.4', cy: '10.2', r: '2.1' }),
									h('path', { d: 'M3.6 12.3v2.2M12.4 12.3v2.2' }),
								),
								component: (props) => h(BranchesTab, Object.assign({}, props, { api })),
							})
						} catch (error) {
							warn('子对话页签注册失败（better-sidebar）', error)
							return () => {}
						}
					}, 'dsh-chat-tree: better-sidebar 子对话页')
				})
			} catch (error) {
				warn('better-sidebar 接入失败', error)
			}
		}

		exports.apply = apply
		exports.inject = inject
		// 纯函数出口，仅供离线测试（cordis 只读 apply/inject）
		exports.__pure = __pure
		return module.exports
	},
})
