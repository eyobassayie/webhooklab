import { prepareTestDatabase } from "@webhooklab/db/testing";
import { loadTestEnv } from "./load-env";

/** Creates/syncs the test database schema (plain db push, no reset) and empties it. */
export default async function setup() {
  loadTestEnv();
  await prepareTestDatabase(process.env.DATABASE_URL!);
}
