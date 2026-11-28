import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// 与 vitest.config.ts 相同的进程约束：localStorage 是进程级全局状态，
		// 必须单 fork 顺序执行。后端文件用独立的 /tmp/bench.db，不污染测试的
		// test.db（与旧的手搓 bench.js 的约定一致）。
		pool: "forks",
		isolate: false,
		fileParallelism: false,
		execArgv: [
			"--experimental-webstorage",
			"--localstorage-file=/tmp/bench.db",
			// --trace-deopt 不允许通过 NODE_OPTIONS 传递，只能经 execArgv 进 fork。
			"--trace-deopt",
		],
	},
});
