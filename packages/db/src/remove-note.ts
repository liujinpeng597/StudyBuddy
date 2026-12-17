import type { PoolClient } from "pg";
export async function removeNote(client: PoolClient, user: string, id: string, sourceId: string) {
  const detached = await client.query<{ node_id: string }>(
    "DELETE FROM source_node_links WHERE user_id = $1 AND source_asset_id = $2 RETURNING node_id",
    [user, sourceId],
  );
  if (detached.rows.length) {
    await client.query(
      `DELETE FROM knowledge_nodes k
            WHERE k.user_id = $1 AND k.id = ANY($2::uuid[])
              AND NOT EXISTS (SELECT 1 FROM source_node_links l WHERE l.node_id = k.id)
              AND NOT EXISTS (SELECT 1 FROM problem_node_links p WHERE p.node_id = k.id)
              AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.user_id = k.user_id
                                AND k.id = ANY(q.source_node_ids))`,
      [user, detached.rows.map((row) => row.node_id)],
    );
  }
  await client.query("DELETE FROM vault_notes WHERE id = $1 AND user_id = $2", [id, user]);
}
