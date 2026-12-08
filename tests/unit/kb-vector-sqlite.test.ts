import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { migrate, type SqlHandle } from "../../src/worker/db/migrations";
import * as settingsRepo from "../../src/worker/repo/settings-repo";
import { createKbService, type KbEnv, type WebFetchResult } from "../../src/worker/services/kb-service";

/**
 * SQLite 向量儲存（v1.3.0）：沒有任何 Cloudflare 繫結，只靠 OpenAI 相容 embedding API
 * 也能做向量 / 混合檢索；換模型或維度後舊向量不混用，需重建索引。
 */
function sqlHandle(db: DatabaseSync): SqlHandle {
	return {
		exec(query, ...bindings) {
			if (bindings.length > 100) throw new Error(`too many SQL variables (max 100, got ${bindings.length})`);
			if (!bindings.length && /^\s*(CREATE|ALTER|DROP)\b/i.test(query)) {
				db.exec(query);
				return { toArray: () => [] };
			}
			const rows = db.prepare(query).all(...(bindings as never[]));
			return { toArray: () => rows };
		},
	};
}

function withDb(run: (sql: SqlHandle) => Promise<void>): () => Promise<void> {
	return async () => {
		const db = new DatabaseSync(":memory:");
		try {
			const sql = sqlHandle(db);
			migrate(sql);
			await run(sql);
		} finally {
			db.close();
		}
	};
}

/**
 * 假 embedding 端點：按主題詞產生向量，讓「語義」相近的文字向量接近。
 * dims 可切換，用來模擬換模型後維度改變。
 */
function fakeEmbeddingApi(options: { dims?: () => number; fail?: () => boolean } = {}) {
	const calls: { model: string; input: string[] }[] = [];
	const topics = ["利率", "天氣", "貓"];
	const vectorOf = (text: string, dims: number) => {
		const v = Array.from({ length: dims }, () => 0.01);
		topics.forEach((topic, i) => {
			if (text.includes(topic)) v[i % dims] = 1;
		});
		return v;
	};
	const impl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as { model: string; input: string[] };
		calls.push(body);
		if (options.fail?.()) return new Response("upstream down", { status: 503 });
		const dims = options.dims?.() ?? 3;
		return Response.json({ data: body.input.map((text, index) => ({ index, embedding: vectorOf(text, dims) })) });
	}) as typeof fetch;
	return { impl, calls };
}

const noFetch = async (): Promise<WebFetchResult> => ({ ok: false, kind: "error", message: "stub" });

function kbWith(sql: SqlHandle, values: Record<string, string>, fetchImpl: typeof fetch, env: KbEnv = {}) {
	return createKbService({
		sql,
		env,
		scopeId: "scope-a",
		settings: { get: (key, fallback) => values[key] ?? fallback },
		webFetch: noFetch,
		fetchImpl,
	});
}

const openai = (model: string, extra: Record<string, string> = {}) => ({
	kb_retrieval: "vector",
	embed_provider: "openai",
	embed_base_url: "https://embed.example/v1",
	embed_api_key: "sk-test",
	embed_model: model,
	...extra,
});

const DOCS = [
	{ title: "債券筆記", content: "利率上升時債券價格下跌。", source: "bond.md" },
	{ title: "出門須知", content: "明天天氣晴朗，適合散步。", source: "weather.md" },
	{ title: "寵物", content: "貓喜歡曬太陽。", source: "cat.md" },
];

describe("kb-service：SQLite 向量儲存", () => {
	it(
		"只有 OpenAI 相容 API、沒有任何繫結：入庫建向量，向量檢索按 cosine 排序",
		withDb(async (sql) => {
			const api = fakeEmbeddingApi();
			const kb = kbWith(sql, openai("text-embedding-3-small"), api.impl);
			expect(kb.vectorAvailable()).toBe(true);
			for (const doc of DOCS) {
				const added = await kb.addIndexed(doc);
				expect(added.vectorized).toBe(added.chunks);
				expect(added.pending).toBe(0);
			}
			expect(api.calls.every((call) => call.model === "text-embedding-3-small")).toBe(true);
			expect(kb.status()).toMatchObject({ available: true, store: "sqlite", index: "sqlite", dims: 3, total: 3, indexed: 3, pending: 0, stale: 0 });
			expect(settingsRepo.get(sql, "embed_dims", "")).toBe("3");
			expect(sql.exec("SELECT COUNT(*) AS n FROM kb_vectors").toArray()).toEqual([{ n: 3 }]);

			// 查詢裡沒有字面命中「貓喜歡曬太陽」，但向量相近
			const hits = await kb.searchAsync("貓", 2);
			expect(hits[0]!.title).toBe("寵物");
			expect(hits[0]!.score).toBeGreaterThan(0.9);

			// 混合：關鍵詞 + 向量 RRF
			const hybrid = await kb.searchAsync("利率", 3, "hybrid");
			expect(hybrid[0]!.title).toBe("債券筆記");

			// 刪除文件同時刪 SQLite 向量
			await kb.remove(kb.listDocs().find((doc) => doc.title === "寵物")!.id);
			expect(sql.exec("SELECT COUNT(*) AS n FROM kb_vectors").toArray()).toEqual([{ n: 2 }]);
		}),
	);

	it(
		"換模型 / 維度：舊向量過期且不混入檢索，重建索引後恢復，並回收舊向量",
		withDb(async (sql) => {
			let dims = 3;
			const api = fakeEmbeddingApi({ dims: () => dims });
			const first = kbWith(sql, openai("model-a"), api.impl);
			for (const doc of DOCS) await first.addIndexed(doc);
			expect(first.status()).toMatchObject({ indexed: 3, stale: 0 });

			// 使用者換了模型（設定頁會清掉偵測到的維度），新模型輸出 4 維
			settingsRepo.set(sql, "embed_dims", "");
			dims = 4;
			const second = kbWith(sql, openai("model-b"), api.impl);
			expect(second.status()).toMatchObject({ available: true, dims: 0, indexed: 0, pending: 3, stale: 3 });

			// 向量檢索：查詢是 4 維，3 維的舊向量絕不參與 → 純向量模式無結果
			expect(await second.searchAsync("貓", 3, "vector")).toEqual([]);
			expect(settingsRepo.get(sql, "embed_dims", "")).toBe("4");
			// 混合模式仍有關鍵詞結果
			expect((await second.searchAsync("貓", 3, "hybrid")).length).toBeGreaterThan(0);

			const rebuilt = await second.reindex();
			expect(rebuilt).toEqual({ indexed: 3, remaining: 0 });
			expect(second.status()).toMatchObject({ dims: 4, indexed: 3, pending: 0, stale: 0 });
			expect((await second.searchAsync("貓", 1, "vector"))[0]!.title).toBe("寵物");
			// 舊簽名的向量已回收，只剩 4 維
			expect(sql.exec("SELECT DISTINCT dims FROM kb_vectors").toArray()).toEqual([{ dims: 4 }]);
		}),
	);

	it(
		"同模型但輸出維度變了（偵測到）：自動更新維度，舊向量隨簽名過期",
		withDb(async (sql) => {
			let dims = 3;
			const api = fakeEmbeddingApi({ dims: () => dims });
			const kb = kbWith(sql, openai("model-a"), api.impl);
			await kb.addIndexed(DOCS[0]!);
			dims = 5;
			const test = await kb.testEmbedding();
			expect(test).toMatchObject({ ok: true, dims: 5, previousDims: 3, dimsChanged: true, store: "sqlite", model: "model-a" });
			expect(kb.status()).toMatchObject({ dims: 5, indexed: 0, stale: 1 });
		}),
	);

	it(
		"升級前的存量向量（legacy）：顯示為過期，不會在入庫其它文件時被靜默重新嵌入",
		withDb(async (sql) => {
			const api = fakeEmbeddingApi();
			// 升級前：未設定 embedding，用舊版寫入的分塊
			const before = kbWith(sql, {}, api.impl);
			const legacy = await before.add(DOCS[0]!);
			sql.exec("UPDATE kb_chunks SET vectorized = 1, embed_sig = 'legacy' WHERE doc_id = ?", legacy.id);
			expect(before.status()).toMatchObject({ available: false, indexed: 0, pending: 0, stale: 1 });
			expect(before.status().reason).toContain("embedding 供應商");

			// 使用者設定好模型，只入庫一篇新文件：只嵌入新文件，舊文件仍是過期
			const kb = kbWith(sql, openai("text-embedding-3-small"), api.impl);
			await kb.addIndexed(DOCS[1]!);
			expect(api.calls.flatMap((call) => call.input).some((text) => text.includes("利率"))).toBe(false);
			expect(kb.status()).toMatchObject({ indexed: 1, pending: 1, stale: 1 });

			// 使用者點「重建索引」後才重新嵌入
			expect(await kb.reindex()).toEqual({ indexed: 1, remaining: 0 });
			expect(kb.status()).toMatchObject({ indexed: 2, pending: 0, stale: 0 });
		}),
	);

	it(
		"embedding 失敗：檢索回退關鍵詞並記下最近錯誤；測試按鈕回報錯誤",
		withDb(async (sql) => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				let failing = false;
				const api = fakeEmbeddingApi({ fail: () => failing });
				const kb = kbWith(sql, openai("text-embedding-3-small", { kb_retrieval: "hybrid" }), api.impl);
				await kb.addIndexed(DOCS[0]!);
				failing = true;
				const hits = await kb.searchAsync("利率");
				expect(hits[0]!.title).toBe("債券筆記");
				expect(kb.status().lastError).toContain("HTTP 503");

				const test = await kb.testEmbedding();
				expect(test.ok).toBe(false);
				failing = false;
				expect((await kb.testEmbedding()).ok).toBe(true);
				expect(kb.status().lastError).toBe("");
			} finally {
				warn.mockRestore();
			}
		}),
	);

	it(
		"未設定：testEmbedding / reindex 給出原因，不發任何請求",
		withDb(async (sql) => {
			const api = fakeEmbeddingApi();
			const kb = kbWith(sql, { kb_retrieval: "hybrid" }, api.impl);
			expect(await kb.testEmbedding()).toEqual({ ok: false, error: "尚未設定 embedding 供應商" });
			await expect(kb.reindex()).rejects.toThrow(/尚未設定 embedding 供應商/);
			await kb.addIndexed(DOCS[0]!);
			expect((await kb.searchAsync("利率"))[0]!.title).toBe("債券筆記");
			expect(api.calls).toHaveLength(0);
		}),
	);

	it(
		"store=sqlite 時即使綁了 Vectorize 也不寫 Vectorize",
		withDb(async (sql) => {
			const api = fakeEmbeddingApi();
			const vec = { upserts: 0, upsert: async () => void vec.upserts++, deleteByIds: async () => {}, query: async () => ({ matches: [] }) };
			const kb = kbWith(sql, openai("m", { kb_vector_store: "sqlite" }), api.impl, { KB_VEC: vec });
			await kb.addIndexed(DOCS[0]!);
			expect(vec.upserts).toBe(0);
			expect(kb.status().store).toBe("sqlite");
		}),
	);
});

describe("kb-service：文件轉換需使用者啟用", () => {
	it(
		"有 AI 繫結但未啟用 doc_convert 時 PDF 返回 ai_unavailable；啟用後走 toMarkdown",
		withDb(async (sql) => {
			const ai = { toMarkdown: async () => ({ format: "markdown", data: "# 轉換結果\n\n正文內容" }), run: async () => ({}) };
			const pdf = new File(["%PDF-1.4"], "paper.pdf", { type: "application/pdf" });
			const off = kbWith(sql, {}, fakeEmbeddingApi().impl, { AI: ai });
			await expect(off.ingestFile(pdf)).rejects.toMatchObject({ status: 501, code: "ai_unavailable" });

			const on = kbWith(sql, { doc_convert: "workers-ai" }, fakeEmbeddingApi().impl, { AI: ai });
			expect(await on.ingestFile(pdf)).toMatchObject({ ok: true, title: "paper" });
		}),
	);
});
