import { measure, run } from "./measure.mjs";

await run(import.meta.url, measure);
