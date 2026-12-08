import type { SqlHandle } from "../db/migrations";
import { chunkIds } from "../db/sql-batch";

/**
 * SQLite 向量儲存（v1.3.0）：沒有 Vectorize 繫結時，向量以 Float32 BLOB 存在使用者自己的 DO 裡。
 * 每個分塊至多一行（主鍵 chunk_id）；`sig` 是建向量時的 embedding 簽名，檢索只讀當前簽名的行。
 */
export type KbVectorRow = { chunk_id: number; dims: number; vec: unknown };

export function upsert(sql: SqlHandle, row: { chunkId: number; sig: string; dims: number; vec: Uint8Array }): void {
	sql.exec(
		"INSERT INTO kb_vectors (chunk_id, sig, dims, vec) VALUES (?, ?, ?, ?) ON CONFLICT(chunk_id) DO UPDATE SET sig = excluded.sig, dims = excluded.dims, vec = excluded.vec",
		row.chunkId,
		row.sig,
		row.dims,
		row.vec,
	);
}

export function deleteByChunkIds(sql: SqlHandle, ids: number[]): void {
	for (const batch of chunkIds(ids)) {
		sql.exec(`DELETE FROM kb_vectors WHERE chunk_id IN (${batch.map(() => "?").join(",")})`, ...batch);
	}
}

/** 當前簽名 + 維度的全部向量；維度不同的行（理論上不會出現）也在 SQL 側排除。 */
export function listBySig(sql: SqlHandle, sig: string, dims: number): KbVectorRow[] {
	return sql.exec("SELECT chunk_id, dims, vec FROM kb_vectors WHERE sig = ? AND dims = ?", sig, dims).toArray() as KbVectorRow[];
}

export function countBySig(sql: SqlHandle, sig: string): number {
	return Number((sql.exec("SELECT COUNT(*) AS n FROM kb_vectors WHERE sig = ?", sig).toArray() as { n: number }[])[0]?.n ?? 0);
}

/** 刪掉不是當前簽名的舊向量（重建完成後回收空間）。 */
export function deleteStale(sql: SqlHandle, sig: string): void {
	sql.exec("DELETE FROM kb_vectors WHERE sig != ?", sig);
}
