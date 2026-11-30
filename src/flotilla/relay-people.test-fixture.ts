// The relay's people tables, in memory: every relay built in a test needs them (02.9a made `deps.people` required).
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const fn = new URL("../../cloud/catalyst-relay/functions/squeak_relay/", import.meta.url).pathname;
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const schema = require(`${fn}people-schema.json`);

export const memoryPeople = () => createPeople({ tables: createMemoryTables(schema) });
