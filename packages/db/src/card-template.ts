import { query } from "./client";

export async function getCardTemplate(userId: string) {
  const result = await query<{card_template: string | null}>(
    "SELECT card_template FROM user_preferences WHERE user_id=$1", [userId]
  );
  return result.rows[0]?.card_template ?? null;
}
