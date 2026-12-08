import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate, type SqlHandle } from "../../src/worker/db/migrations";
import * as providersRepo from "../../src/worker/repo/providers-repo";
import * as settingsRepo from "../../src/worker/repo/settings-repo";
import { buildBackup } from "../../src/worker/services/data-service";
import { createSettingsService, SettingsApiError, type SettingsEnv } from "../../src/worker/services/settings-service";

function sqlHandle(db: DatabaseSync): SqlHandle {
	return {
		exec(query, ...bindings) {
			if (!bindings.length && /^\s*(CREATE|ALTER|DROP)\b/i.test(query)) {
				db.exec(query);
				return { toArray: () => [] };
			}
			const rows = db.prepare(query).all(...(bindings as never[]));
			return { toArray: () => rows };
		},
	};
}

function setup(env: SettingsEnv = {}) {
	const db = new DatabaseSync(":memory:");
	const sql = sqlHandle(db);
	migrate(sql);
	let recovered = 0;
	const service = createSettingsService({ sql, env, runtime: { recover: async () => void recovered++ } });
	return { db, sql, service, recovered: () => recovered };
}

const fakeAiBinding = { run: async () => ({ data: [[1]] }) };

describe("embedding 設定（v1.3.0）", () => {
	it("預設關閉：沒有任何預設模型或供應商，向量檢索不可用", () => {
		const { db, service } = setup({ AI: fakeAiBinding, KB_VEC: {} });
		const view = service.view();
		expect(view.embedding).toMatchObject({ provider: "", model: "", configured: false, docConvert: "", store: "auto" });
		expect(view.kbVector).toEqual({ available: false, index: "", store: "" });
		expect(JSON.stringify(view)).not.toContain("@cf/");
		db.close();
	});

	it("OpenAI 相容：儲存後可用，金鑰只回傳提示，不回傳明文", async () => {
		const { db, sql, service } = setup();
		const view = await service.update({
			embedding: { provider: "openai", baseUrl: "https://llm.example.com/v1/", apiKey: "sk-secret-1234", model: "text-embedding-3-small" },
		});
		expect(view.embedding).toMatchObject({
			provider: "openai",
			baseUrl: "https://llm.example.com/v1",
			model: "text-embedding-3-small",
			hasKey: true,
			keyHint: "••••1234",
			configured: true,
			activeStore: "sqlite",
		});
		expect(JSON.stringify(view)).not.toContain("sk-secret");
		expect(view.kbVector).toEqual({ available: true, index: "sqlite", store: "sqlite" });
		expect(settingsRepo.get(sql, "embed_api_key", "")).toBe("sk-secret-1234");

		// 留空不改金鑰；clearKey 清掉
		await service.update({ embedding: { apiKey: "" } });
		expect(settingsRepo.get(sql, "embed_api_key", "")).toBe("sk-secret-1234");
		const cleared = await service.update({ embedding: { clearKey: true } });
		expect(cleared.embedding.hasKey).toBe(false);
		db.close();
	});

	it("可沿用 providers 表裡的端點與金鑰；供應商不存在時 404", async () => {
		const { db, sql, service } = setup();
		providersRepo.upsert(sql, {
			id: "my-llm",
			name: "My LLM",
			base_url: "https://llm.example.com/v1",
			api_key: "sk-provider-9999",
			models: "chat-model",
			createdAt: "2026-01-01T00:00:00Z",
		});
		const view = await service.update({ embedding: { provider: "openai", providerRef: "my-llm", model: "text-embedding-3-small" } });
		expect(view.embedding).toMatchObject({ providerRef: "my-llm", configured: true, hasKey: false });
		expect(JSON.stringify(view)).not.toContain("sk-provider");

		await expect(service.update({ embedding: { providerRef: "missing" } })).rejects.toMatchObject({ status: 404 });
		// 引用的供應商被刪掉後變為未設定，而不是回落到任何內建地址
		await service.removeProvider("my-llm");
		expect(service.view().embedding).toMatchObject({ configured: false, reason: "引用的模型供應商已不存在" });
		db.close();
	});

	it("沒有 AI 繫結時不能選 Workers AI 或啟用文件轉換；沒有 KB_VEC 時不能選 Vectorize", async () => {
		const { db, service } = setup();
		await expect(service.update({ embedding: { provider: "workers-ai" } })).rejects.toBeInstanceOf(SettingsApiError);
		await expect(service.update({ embedding: { docConvert: "workers-ai" } })).rejects.toMatchObject({ status: 400 });
		await expect(service.update({ embedding: { store: "vectorize" } })).rejects.toMatchObject({ status: 400 });
		await expect(service.update({ embedding: { provider: "deepmind" } })).rejects.toMatchObject({ status: 400 });
		await expect(service.update({ embedding: { baseUrl: "ftp://x" } })).rejects.toMatchObject({ status: 400 });
		db.close();
	});

	it("Workers AI：模型由使用者填寫；auto 儲存在有 KB_VEC 時用 Vectorize", async () => {
		const { db, service } = setup({ AI: fakeAiBinding, KB_VEC: {} });
		const noModel = await service.update({ embedding: { provider: "workers-ai" } });
		expect(noModel.embedding).toMatchObject({ configured: false, reason: "尚未填寫 embedding 模型" });

		const view = await service.update({ embedding: { model: "@cf/google/embeddinggemma-300m", docConvert: "workers-ai" } });
		expect(view.embedding).toMatchObject({ configured: true, activeStore: "vectorize", docConvert: "workers-ai" });
		expect(view.kbVector).toEqual({ available: true, index: "pi-kb", store: "vectorize" });

		const sqliteView = await service.update({ embedding: { store: "sqlite" } });
		expect(sqliteView.kbVector.store).toBe("sqlite");
		db.close();
	});

	it("改模型 / 供應商 / 儲存時清掉已偵測的維度與錯誤；關閉 embedding 時檢索模式退回關鍵詞", async () => {
		const { db, sql, service } = setup();
		await service.update({ embedding: { provider: "openai", baseUrl: "https://e.example", model: "model-a" }, kbRetrieval: "hybrid" });
		settingsRepo.set(sql, "embed_dims", "768");
		settingsRepo.set(sql, "embed_last_error", "boom");

		// 不相關的欄位不影響維度
		await service.update({ embedding: { docConvert: "" } });
		expect(settingsRepo.get(sql, "embed_dims", "")).toBe("768");

		await service.update({ embedding: { model: "model-b" } });
		expect(settingsRepo.get(sql, "embed_dims", "")).toBe("");
		expect(settingsRepo.get(sql, "embed_last_error", "")).toBe("");
		expect(service.view().kbRetrieval).toBe("hybrid");

		const off = await service.update({ embedding: { provider: "" } });
		expect(off.embedding.configured).toBe(false);
		expect(off.kbRetrieval).toBe("fts");
		db.close();
	});

	it("CF_DISABLE_VECTOR=1 時即使設定完整也不可用", async () => {
		const { db, service } = setup({ CF_DISABLE_VECTOR: "1" });
		const view = await service.update({ embedding: { provider: "openai", baseUrl: "https://e.example", model: "m" } });
		expect(view.embedding.configured).toBe(false);
		expect(view.kbVector.available).toBe(false);
		db.close();
	});

	it("備份包含 embedding 設定但不含金鑰明文", async () => {
		const { db, sql, service } = setup();
		await service.update({ embedding: { provider: "openai", baseUrl: "https://e.example", apiKey: "sk-backup-0000", model: "m", store: "sqlite" } });
		const backup = buildBackup({ sql, kbDocs: [], now: () => "2026-01-01T00:00:00Z" });
		const settings = backup.data.settings as { key: string; value: string }[];
		const keys = settings.map((row) => row.key);
		expect(keys).toEqual(expect.arrayContaining(["embed_provider", "embed_base_url", "embed_model", "kb_vector_store"]));
		expect(keys).not.toContain("embed_api_key");
		expect(JSON.stringify(backup)).not.toContain("sk-backup");
		db.close();
	});
});

describe("遷移 v12：存量向量標為過期", () => {
	it("已建向量的分塊標為 legacy，未建的保持空；kb_vectors 表存在", () => {
		const db = new DatabaseSync(":memory:");
		try {
			const sql = sqlHandle(db);
			migrate(sql);
			// 模擬升級前的狀態：去掉 v12 賬本與新列的值，再重跑
			db.exec("INSERT INTO kb_chunks (doc_id, seq, text, vectorized) VALUES (1, 0, 'old', 1), (1, 1, 'new', 0)");
			db.exec("UPDATE kb_chunks SET embed_sig = ''");
			db.exec("DELETE FROM schema_migrations WHERE version = 12");
			migrate(sql);
			expect(db.prepare("SELECT text, embed_sig FROM kb_chunks ORDER BY seq").all()).toEqual([
				{ text: "old", embed_sig: "legacy" },
				{ text: "new", embed_sig: "" },
			]);
			expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'kb_vectors'").all()).toHaveLength(1);
		} finally {
			db.close();
		}
	});
});
