import { expect, test, vi } from "vitest";
import { withTransaction } from "./client";

const connection = vi.hoisted(() => ({ query: vi.fn(), release: vi.fn() }));
vi.mock("pg", () => ({ default: { Pool: class {
  on() {}
  async connect() { return connection; }
} } }));
vi.mock("@studybuddy/core", () => ({ getServerEnv: () => ({}) }));

test.each([false, true])("transaction cleanup when rollback fails: %s", async (broken) => {
  const original = Error("write failed");
  connection.query.mockResolvedValueOnce({});
  if (broken) connection.query.mockRejectedValueOnce(Error("lost connection"));
  await expect(withTransaction(async () => { throw original; })).rejects.toBe(original);
  expect(connection.query).toHaveBeenLastCalledWith("ROLLBACK");
  expect(connection.release).toHaveBeenLastCalledWith(broken);
});
