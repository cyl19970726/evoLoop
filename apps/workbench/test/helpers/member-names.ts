import type { TestContext } from "node:test";
import { queryClient } from "../../src/app/queryClient.ts";
import { members } from "../../../../scripts/frontend/fixture/configuration.mjs";
import { configurationKeys } from "../../src/shared/projectConfiguration.ts";
import { queryKeys } from "../../src/shared/query.ts";

export function installNameFixture(t: TestContext) {
  const directory = members();
  const key = queryKeys.project(directory.projectId, ...configurationKeys.members);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://example.test/p/" + directory.projectId) });
  queryClient.setQueryData(key, directory);
  t.after(() => {
    queryClient.removeQueries({queryKey: key});
    if (previous) Object.defineProperty(globalThis, "location", previous);
    else Reflect.deleteProperty(globalThis, "location");
  });
}
