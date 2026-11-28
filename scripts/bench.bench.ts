// Benchmarks hot proxy paths via vitest bench (tinybench engine underneath).
// Run: pnpm bench  →  vitest bench --run --config vitest.bench.config.ts scripts/bench.bench.ts
import { test } from "vitest";
import type { Bench, BenchRunOptions } from "vitest";
import { FlatUnstorage, FlatWebStorage, WebStorageItemStorage } from "../storage.js";
import { createStorage } from "unstorage";
import memory from "unstorage/drivers/memory";

// Every measured value lands here. The traps are side-effect free, so V8 may
// delete a whole `Object.keys(proxy)` whose result nothing reads — a discarded
// result can measure a fraction of the work actually being done.
let sink = 0;

// Sampling runs for the default 1000ms budget; warmup gets an explicit
// iteration floor (tinybench's own default is 250ms but only 16 iterations)
// so V8 has fully tiered up before the first measured sample.
const RUN: BenchRunOptions = { warmupIterations: 1000 };

// Registers one benchmark, runs it, and prints the min latency in full
// precision — vitest's table rounds milliseconds to 4 decimals, too coarse
// for the sub-µs fast paths. min is the headline number (the hand-rolled
// harness's best-of-5): the mean is skewed by GC pauses and scheduling noise,
// which is also what the reported ±rme quantifies.
async function benchNs(bench: Bench, name: string, fn: () => unknown, run: BenchRunOptions = RUN) {
	const result = await bench(name, fn).run(run);
	const { min, mean, rme, samplesCount } = result.latency;
	console.log(`${name.padEnd(50)} ${(min * 1e6).toFixed(1).padStart(9)} ns/op (min)  mean ${(mean * 1e6).toFixed(1)}  ±${rme.toFixed(1)}%  (${samplesCount.toLocaleString()} samples)`);
}

test("FlatUnstorage (memory driver)", async ({ bench }) => {
	const storage = new FlatUnstorage({ storage: createStorage({ driver: memory() }) });
	await storage.init();
	await storage.load("");
	storage.data.config = { display: { brightness: 80, volume: 50 } };
	storage.data.arr = [1, 2, 3, 4, 5];
	await new Promise((r) => setTimeout(r, 300));

	const d = storage.data;

	await benchNs(bench, "nested read  d.config.display.brightness", () => { sink += d.config.display.brightness; });
	await benchNs(bench, "shallow read d.arr", () => { sink += d.arr.length; });

	await benchNs(bench, "Object.keys(proxy)", () => { sink += Object.keys(d).length; });
	await benchNs(bench, "spread {...d}", () => { sink += Object.keys({ ...d }).length; });
	let enumWrite = 0;
	await benchNs(bench, "write then enumerate (caches invalidated)", () => { d.count = enumWrite++; sink += Object.keys(d).length; });

	// Writes must vary: assigning the same value every iteration hits the
	// identical-value fast path, which reports the no-op guard, not a write.
	let w = 0;
	await benchNs(bench, "shallow write d.count = w++", () => { d.count = w++; });
	await benchNs(bench, "  same, constant value (fast path)", () => { d.count = 1; });
	let n = 0;
	await benchNs(bench, "nested write d.config.display.brightness", () => { d.config.display.brightness = n++; });
});

test("FlatWebStorage (synchronous localStorage adapter)", async ({ bench }) => {
	const web = new FlatWebStorage({ instance: localStorage, namespace: "bench_web" });
	await web.init();
	await web.load("");
	web.data.config = { display: { brightness: 80 } };
	await new Promise((r) => setTimeout(r, 300));
	const wd = web.data;
	let v = 0;
	await benchNs(bench, "shallow write web.count = v++", () => { wd.count = v++; });
});

test("JSONDebounceStorage (whole-document, debounced)", async ({ bench }) => {
	const wst = new WebStorageItemStorage("bench_item", localStorage, 20);
	wst.data.user = { name: "alice", prefs: { theme: "dark" } };
	wst.data.a = {};
	const wd = wst.data;
	let k = 0;
	await benchNs(bench, "nested write wst.data.a.b = k++", () => { wd.a.b = k++; });
	await benchNs(bench, "  same, constant value (fast path)", () => { wd.a.b = 1; });
	await benchNs(bench, "nested read  wst.data.a.b", () => { sink += wd.a.b; });

	// Let pending debounced flushes land before the worker goes away.
	await new Promise((r) => setTimeout(r, 400));
	console.log(`done (sink: ${sink})`);
});

// Cold start + partial load — the capability `FlatJSONStorage` advertises:
// only the requested subtree is read from the backing store, whereas a
// whole-document store must parse everything up front.
//
// Ported from the deleted scripts/bench-quick.js, which reported a single
// wall-clock sample per size and claimed a ~1.8x win. Measuring the parts
// separately shows why that headline was misleading: `init()` alone parses the
// whole schema document, and for this many-small-keys shape the schema is
// about as large as the debounce blob (10k keys: ~995KB vs ~1297KB). The
// partial load itself is then nearly free. So the numbers below are broken out
// instead of collapsed into one ratio, and the init()-only baseline is
// measured explicitly.
//
// The headline statistic is min, not mean: each iteration allocates a fresh
// object graph (thousands of proxies), so GC pauses dominate the tail — mean
// and rme mostly report the collector's schedule, not the code. min is the
// pause-free cost, and it is stable to ~10% across runs; the mean is not.
const COLD_SIZES = [100, 1000, 5000];

// Cold-start ops cost milliseconds, not nanoseconds, so RUN's 1000-iteration
// warmup would spend minutes here. `iterations` is a *floor* (tinybench keeps
// going until both it and `time` are satisfied), so a small floor still yields
// the full 1000ms sampling budget for the fast sizes.
const COLD_RUN: BenchRunOptions = { warmupIterations: 3, iterations: 20 };

function makeTree(size: number) {
	const data: Record<string, any> = {};
	for (let i = 0; i < size; i++) {
		data[`k${i}`] = {
			id: i,
			name: `item_${i}`,
			config: { enabled: i % 2 === 0, priority: i % 10 },
			nested: { deep: { value: i * 42, label: `deep_${i}` } },
		};
	}
	return data;
}

test("cold start + partial load (real localStorage)", async ({ bench }) => {
	for (const size of COLD_SIZES) {
		const data = makeTree(size);
		const keys = Object.keys(data);
		const ns = `bench_cold_flat_${size}`;
		const itemKey = `bench_cold_item_${size}`;

		// localStorage caps out around 4.5MB and this shape needs ~2.8MB flat
		// plus ~1.3MB as one blob at 10k keys, so 10k sits at 91% of quota.
		// Clearing per size keeps each case self-contained (as the deleted
		// bench-quick.js did) and 5k stays comfortably under the cap.
		localStorage.clear();

		// Seed both backends once, outside the measured function. The Flat
		// writer needs its debounced schema flush to land first.
		const seed = new FlatWebStorage({ instance: localStorage, namespace: ns });
		await seed.init();
		await seed.load("");
		for (const key of keys) seed.data[key] = data[key];
		await new Promise((r) => setTimeout(r, 300));
		localStorage.setItem(itemKey, JSON.stringify(data));

		// Every fn is async: init()/load() return promises even on a
		// synchronous adapter, so the await is part of the API cost. tinybench
		// awaits each iteration sequentially, so the timings stay comparable.
		await benchNs(bench, `[${size} keys] Flat: init() only (schema parse)`, async () => {
			const flat = new FlatWebStorage({ instance: localStorage, namespace: ns });
			await flat.init();
			sink += flat.schema ? 1 : 0;
		}, COLD_RUN);

		await benchNs(bench, `[${size} keys] Flat: init + load one key`, async () => {
			const flat = new FlatWebStorage({ instance: localStorage, namespace: ns });
			await flat.init();
			await flat.load(keys[0]);
			sink += flat.data[keys[0]].nested.deep.value;
		}, COLD_RUN);

		await benchNs(bench, `[${size} keys] Debounce: init (whole blob)`, async () => {
			const whole = new WebStorageItemStorage(itemKey, localStorage, 200000);
			await whole.init();
			sink += whole.data[keys[0]].nested.deep.value;
		}, COLD_RUN);
	}

	console.log(`done (sink: ${sink})`);
});
