import type { SqlHandle } from "../db/migrations";
import { chunkIds } from "../db/sql-batch";
import type { KbHit } from "../lib/kb";

/** 知識庫倉儲（ADR-0001 §3）：只做 `kb_docs` / `kb_chunks` / `kb_fts` 的 SQL，返回型別化記錄。 */
export type KbDocRow = {
	id: number;
	title: string;
	source: string;
	tags: string;
	size: number;
	chunks: number;
	createdAt: string;
	updatedAt: string;
};

export type KbDocDetail = {
	id: number;
	title: string;
	source: string;
	tags: string;
	content: string;
	createdAt: string;
	updatedAt: string;
};

export type KbChunkRow = { id: number; doc_id: number; seq: number; text: string };

export type KbBackupDoc = {
	id: number;
	title: string;
	source: string;
	tags: string;
	content: string;
	created_at: string;
	updated_at: string;
};

/** 向量命中回讀的片段列（score 由 Service 按向量得分回填）。 */
export type KbChunkText = Omit<KbHit, "score">;

function lastInsertRowid(sql: SqlHandle): number {
	return Number((sql.exec("SELECT last_insert_rowid() AS id").toArray() as { id: number }[])[0]?.id ?? 0);
}

export function listDocs(sql: SqlHandle): KbDocRow[] {
	return sql
		.exec(
			"SELECT id, title, source, tags, length(content) AS size, created_at AS createdAt, updated_at AS updatedAt, " +
				"(SELECT COUNT(*) FROM kb_chunks WHERE kb_chunks.doc_id = kb_docs.id) AS chunks FROM kb_docs ORDER BY updated_at DESC",
		)
		.toArray() as KbDocRow[];
}

export function getDoc(sql: SqlHandle, id: number): KbDocDetail | undefined {
	const rows = sql
		.exec(
			"SELECT id, title, source, tags, content, created_at AS createdAt, updated_at AS updatedAt FROM kb_docs WHERE id = ?",
			id,
		)
		.toArray() as KbDocDetail[];
	return rows[0];
}

export function docExists(sql: SqlHandle, id: number): boolean {
	return sql.exec("SELECT id FROM kb_docs WHERE id = ?", id).toArray().length > 0;
}

/** 恢復備份時的去重：同標題同正文視為同一篇。 */
export function docExistsByContent(sql: SqlHandle, title: string, content: string): boolean {
	return sql.exec("SELECT id FROM kb_docs WHERE title = ? AND content = ?", title, content).toArray().length > 0;
}

/** 匯入去重的身份鍵：非空 source 對應唯一一篇文件（歷史重複時取最近更新的一篇）。 */
export type KbDocIdentity = { id: number; content: string };

export function findDocBySource(sql: SqlHandle, source: string): KbDocIdentity | undefined {
	const rows = sql
		.exec("SELECT id, content FROM kb_docs WHERE source = ? ORDER BY updated_at DESC, id DESC LIMIT 1", source)
		.toArray() as KbDocIdentity[];
	return rows[0];
}

export function countChunksForDoc(sql: SqlHandle, docId: number): number {
	return Number(
		(sql.exec("SELECT COUNT(*) AS n FROM kb_chunks WHERE doc_id = ?", docId).toArray() as { n: number }[])[0]?.n ?? 0,
	);
}

/** 版本替換：保留 id 與 created_at，重新整理標題、來源、標籤、正文與更新時間。 */
export function updateDoc(
	sql: SqlHandle,
	id: number,
	doc: { title: string; source: string; tags: string; content: string; now: string },
): void {
	sql.exec(
		"UPDATE kb_docs SET title = ?, source = ?, tags = ?, content = ?, updated_at = ? WHERE id = ?",
		doc.title,
		doc.source,
		doc.tags,
		doc.content,
		doc.now,
		id,
	);
}

export function insertDoc(
	sql: SqlHandle,
	doc: { title: string; source: string; tags: string; content: string; now: string },
): number {
	sql.exec(
		"INSERT INTO kb_docs (title, source, tags, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
		doc.title,
		doc.source,
		doc.tags,
		doc.content,
		doc.now,
		doc.now,
	);
	return lastInsertRowid(sql);
}

/** 寫入一個分塊，返回其 id（同時就是 kb_fts 的 rowid）。 */
export function insertChunk(sql: SqlHandle, docId: number, seq: number, text: string): number {
	sql.exec("INSERT INTO kb_chunks (doc_id, seq, text) VALUES (?, ?, ?)", docId, seq, text);
	return lastInsertRowid(sql);
}

export function insertFts(sql: SqlHandle, chunkId: number, titleTokens: string, bodyTokens: string): void {
	sql.exec("INSERT INTO kb_fts (rowid, title_tokens, body_tokens) VALUES (?, ?, ?)", chunkId, titleTokens, bodyTokens);
}

export function deleteFts(sql: SqlHandle, chunkId: number): void {
	sql.exec("DELETE FROM kb_fts WHERE rowid = ?", chunkId);
}

export function listChunkIds(sql: SqlHandle, docId: number): number[] {
	return (sql.exec("SELECT id FROM kb_chunks WHERE doc_id = ?", docId).toArray() as { id: number }[]).map((row) => row.id);
}

export function deleteChunks(sql: SqlHandle, docId: number): void {
	sql.exec("DELETE FROM kb_chunks WHERE doc_id = ?", docId);
}

export function deleteDoc(sql: SqlHandle, id: number): void {
	sql.exec("DELETE FROM kb_docs WHERE id = ?", id);
}

/** 備份匯出：列名沿用備份 JSON 的 snake_case，按 id 升序。 */
export function listBackupDocs(sql: SqlHandle): KbBackupDoc[] {
	return sql
		.exec("SELECT id, title, source, tags, content, created_at, updated_at FROM kb_docs ORDER BY id")
		.toArray() as KbBackupDoc[];
}

export function searchFts(sql: SqlHandle, expression: string, limit: number): KbHit[] {
	return sql
		.exec(
			"SELECT kb_fts.rowid AS chunkId, kb_chunks.doc_id AS docId, kb_chunks.seq AS chunkSeq, kb_chunks.text AS text, " +
				"kb_docs.title AS title, kb_docs.source AS source, bm25(kb_fts, 6.0, 1.0) AS score " +
				"FROM kb_fts JOIN kb_chunks ON kb_chunks.id = kb_fts.rowid JOIN kb_docs ON kb_docs.id = kb_chunks.doc_id " +
				"WHERE kb_fts MATCH ? ORDER BY score LIMIT ?",
			expression,
			limit,
		)
		.toArray() as KbHit[];
}

/** FTS 不可用或沒有二元組時的整篇 LIKE 回退；`like` 由呼叫方拼好。 */
export function searchLike(sql: SqlHandle, like: string, limit: number): KbHit[] {
	return sql
		.exec(
			"SELECT 0 AS chunkId, id AS docId, 0 AS chunkSeq, content AS text, title, source, 0 AS score " +
				"FROM kb_docs WHERE title LIKE ? OR content LIKE ? ORDER BY updated_at DESC LIMIT ?",
			like,
			like,
			limit,
		)
		.toArray() as KbHit[];
}

/**
 * 向量命中回讀；id 集合按繫結引數上限分批，避免大 topK 時單個查詢超限。
 * 傳 `sig` 時只返回以該 embedding 簽名建過向量的分塊：換模型 / 換維度後舊向量不會混進結果。
 */
export function chunksByIds(sql: SqlHandle, ids: number[], sig?: string): KbChunkText[] {
	const rows: KbChunkText[] = [];
	for (const batch of chunkIds(ids)) {
		const filter = sig === undefined ? "" : " AND c.embed_sig = ?";
		rows.push(
			...(sql
				.exec(
					`SELECT c.id AS chunkId, c.doc_id AS docId, c.seq AS chunkSeq, c.text AS text, d.title AS title, d.source AS source
			 FROM kb_chunks c JOIN kb_docs d ON d.id = c.doc_id WHERE c.id IN (${batch.map(() => "?").join(",")})${filter}`,
					...batch,
					...(sig === undefined ? [] : [sig]),
				)
				.toArray() as KbChunkText[]),
		);
	}
	return rows;
}

/*
 * 向量狀態（v1.3.0）：`embed_sig` 記錄分塊向量由哪個 embedding 簽名（儲存 / 供應商 / 模型 / 維度）建成。
 * 分塊對當前簽名「已索引」⇔ `embed_sig = 當前簽名`；空串 = 從未建過，其它值 = 過期（換了模型或維度）。
 * `vectorized` 列保留做相容：建過任何向量即為 1。
 */

/** 尚未以當前簽名建向量的分塊（含從未建過與過期的）；`docId` 為空時跨文件取。 */
export function listUnvectorized(sql: SqlHandle, limit: number, sig: string, docId?: number): KbChunkRow[] {
	if (docId === undefined) {
		return sql
			.exec("SELECT id, doc_id, seq, text FROM kb_chunks WHERE embed_sig != ? ORDER BY id LIMIT ?", sig, limit)
			.toArray() as KbChunkRow[];
	}
	return sql
		.exec("SELECT id, doc_id, seq, text FROM kb_chunks WHERE doc_id = ? AND embed_sig != ? ORDER BY seq LIMIT ?", docId, sig, limit)
		.toArray() as KbChunkRow[];
}

/** 一次重建最多 500 個分塊，必須分批：單個 `IN (?…)` 會超過 DO SQLite 的 100 個繫結引數。 */
export function markVectorized(sql: SqlHandle, ids: number[], sig: string): void {
	for (const batch of chunkIds(ids)) {
		sql.exec(
			`UPDATE kb_chunks SET vectorized = 1, embed_sig = ? WHERE id IN (${batch.map(() => "?").join(",")})`,
			sig,
			...batch,
		);
	}
}

function count(sql: SqlHandle, query: string, ...bindings: unknown[]): number {
	return Number((sql.exec(query, ...bindings).toArray() as { n: number }[])[0]?.n ?? 0);
}

export function countChunks(sql: SqlHandle): number {
	return count(sql, "SELECT COUNT(*) AS n FROM kb_chunks");
}

/** 以當前簽名建好向量的分塊數。 */
export function countVectorized(sql: SqlHandle, sig: string): number {
	return count(sql, "SELECT COUNT(*) AS n FROM kb_chunks WHERE embed_sig = ?", sig);
}

/** 尚未以當前簽名建向量的分塊數（含過期）。 */
export function countUnvectorized(sql: SqlHandle, sig: string): number {
	return count(sql, "SELECT COUNT(*) AS n FROM kb_chunks WHERE embed_sig != ?", sig);
}

/** 建過向量、但不是當前簽名的分塊數（換模型 / 維度 / 儲存後需要重建索引）。 */
export function countStale(sql: SqlHandle, sig: string): number {
	return count(sql, "SELECT COUNT(*) AS n FROM kb_chunks WHERE embed_sig != '' AND embed_sig != ?", sig);
}

/** 單篇文件尚未以當前簽名建向量的分塊數（入庫/補建後用於回報 pending）。 */
export function countUnvectorizedForDoc(sql: SqlHandle, docId: number, sig: string): number {
	return count(sql, "SELECT COUNT(*) AS n FROM kb_chunks WHERE doc_id = ? AND embed_sig != ?", docId, sig);
}
