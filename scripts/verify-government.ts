import { verifyGovernment } from "../worker/crawl";

const args = process.argv.slice(2);
const limit = args.find((arg) => arg.startsWith("--max-pages="));
const maxPages = limit ? Number(limit.split("=")[1]) : undefined;
if (maxPages !== undefined && (!Number.isInteger(maxPages) || maxPages < 1)) {
  throw new Error("--max-pages must be a positive integer");
}

const sourceIds = args.filter((arg) => arg.startsWith("--source=")).map((arg) => arg.slice("--source=".length));

verifyGovernment(args.includes("--backfill"), maxPages, sourceIds).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
